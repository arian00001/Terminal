import 'dotenv/config';
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import AdmZip from 'adm-zip';
import express from 'express';
import { WebSocketServer, type WebSocket } from 'ws';
import { explainWithArianAI, resolveAgentApproval, runAutonomousAgent, stopAgentRun } from './server/agent.ts';
import { ensureArianBashrc } from './server/arianBashrc.ts';
import { ANDROID_ROOT, APPLET_ROOT, WORKSPACE_ROOT, ensureRuntimeDirs, resolveInsideRoot, toRelativePath } from './server/paths.ts';
import {
  getManagedProcessLogs,
  listManagedProcesses,
  restartManagedProject,
  startManagedProject,
  stopManagedProject,
  verifyTelegramTokenConnection,
} from './server/processManager.ts';
import { deleteVaultSecret, listVaultSecrets, redactSecrets, setVaultSecret } from './server/vault.ts';
import {
  createBackupZipBuffer,
  deleteSnapshot,
  listSnapshots,
  saveSnapshot,
  validateAndRestoreBackupZip,
} from './server/workspaceStore.ts';
import {
  ensureSigningKey,
  getKeystoreFileBuffer,
  getPublicSigningKeyInfo,
  getSigningSecretsBundle,
} from './server/signingKey.ts';
import {
  cancelModelDownload,
  deleteLocalModel,
  downloadLocalModel,
  listLocalModels,
} from './server/localModels.ts';
import { ensureCliToolsInstalled, getCliToolsStatus } from './server/cliTools.ts';

const execFileAsync = promisify(execFile);

ensureRuntimeDirs();
const ARIAN_RC_PATH = ensureArianBashrc();
ensureSigningKey(false).catch(() => {});
ensureCliToolsInstalled().catch(() => {});

// Seed a clean starter README in workspace if completely empty
const starterReadme = path.join(WORKSPACE_ROOT, 'README.md');
if (!fs.existsSync(starterReadme) && fs.readdirSync(WORKSPACE_ROOT).length === 0) {
  fs.writeFileSync(
    starterReadme,
    '# ARIAN TERMINAL Workspace\n\nLocal-first Linux workspace for scripts, Python/Node projects, and ARIAN AI builds.\n',
    'utf8',
  );
}

interface PtySession {
  id: string;
  name: string;
  cwd: string;
  createdAt: string;
  alive: boolean;
  child: ChildProcessWithoutNullStreams;
  scrollback: string[];
  commandHistory: string[];
  currentLineBuf: string;
  clients: Set<WebSocket>;
  lastOutputAt: number;
}

const sessions = new Map<string, PtySession>();
let sessionCounter = 1;

function sendToPty(session: PtySession, payload: Record<string, unknown>): void {
  if (!session.alive || session.child.stdin.destroyed) return;
  try {
    session.child.stdin.write(JSON.stringify(payload) + '\n');
  } catch {
    // ignore closed pipe
  }
}

function createPtySession(options: { name?: string; cwd?: string; cols?: number; rows?: number } = {}): PtySession {
  const id = crypto.randomUUID().slice(0, 8);
  const safeCwd = resolveInsideRoot(WORKSPACE_ROOT, options.cwd || '.');
  if (!fs.existsSync(safeCwd)) {
    fs.mkdirSync(safeCwd, { recursive: true });
  }
  const cols = Math.max(20, Math.min(Number(options.cols || 100), 400));
  const rows = Math.max(6, Math.min(Number(options.rows || 28), 200));
  const bridgePath = path.resolve(APPLET_ROOT, 'server', 'pty_bridge.py');

  const child = spawn('python3', [bridgePath, safeCwd, ARIAN_RC_PATH, String(cols), String(rows)], {
    cwd: safeCwd,
    env: {
      ...process.env,
      HOME: WORKSPACE_ROOT,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const session: PtySession = {
    id,
    name: (options.name || `Session ${sessionCounter++}`).trim().slice(0, 48),
    cwd: path.relative(WORKSPACE_ROOT, safeCwd) || '.',
    createdAt: new Date().toISOString(),
    alive: true,
    child,
    scrollback: [],
    commandHistory: [],
    currentLineBuf: '',
    clients: new Set<WebSocket>(),
    lastOutputAt: Date.now(),
  };

  let stdoutBuf = '';
  child.stdout.on('data', (chunk: Buffer) => {
    stdoutBuf += chunk.toString('utf8');
    let nl = stdoutBuf.indexOf('\n');
    while (nl !== -1) {
      const line = stdoutBuf.slice(0, nl).trim();
      stdoutBuf = stdoutBuf.slice(nl + 1);
      nl = stdoutBuf.indexOf('\n');
      if (!line) continue;
      try {
        const msg = JSON.parse(line) as { t: string; d?: string; code?: number };
        if (msg.t === 'o' && msg.d) {
          const decoded = redactSecrets(Buffer.from(msg.d, 'base64').toString('utf8'));
          session.lastOutputAt = Date.now();
          session.scrollback.push(decoded);
          if (session.scrollback.length > 600) {
            session.scrollback.shift();
          }
          const safeB64 = Buffer.from(decoded, 'utf8').toString('base64');
          const frame = JSON.stringify({ type: 'output', data: safeB64 });
          for (const ws of session.clients) {
            if (ws.readyState === 1) ws.send(frame);
          }
        } else if (msg.t === 'e') {
          session.alive = false;
          const frame = JSON.stringify({ type: 'exit', code: msg.code ?? 0 });
          for (const ws of session.clients) {
            if (ws.readyState === 1) ws.send(frame);
          }
        }
      } catch {
        // ignore malformed bridge frame
      }
    }
  });

  child.on('exit', () => {
    session.alive = false;
  });

  sessions.set(id, session);
  return session;
}

function serializeSession(s: PtySession) {
  return {
    id: s.id,
    name: s.name,
    cwd: s.cwd,
    createdAt: s.createdAt,
    alive: s.alive,
    historyCount: s.commandHistory.length,
    recentOutputMs: Date.now() - s.lastOutputAt,
  };
}

const app = express();

// --- Localhost Preview Reverse Proxy (mounted before express.json so bodies stream intact) ---
function handleLocalhostProxy(req: express.Request, res: express.Response): void {
  const port = Number(req.params.port);
  const controlPort = Number(process.env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === controlPort) {
    res.status(400).send('Invalid preview port.');
    return;
  }

  const baseNoSlash = `/preview/${port}`;
  if (req.path === baseNoSlash) {
    res.redirect(302, `${baseNoSlash}/`);
    return;
  }

  const upstreamPath = req.originalUrl.replace(new RegExp(`^/preview/${port}`), '') || '/';
  const forwardHeaders: http.OutgoingHttpHeaders = {};
  for (const [k, v] of Object.entries(req.headers)) {
    const lower = k.toLowerCase();
    if (lower === 'host' || lower === 'connection' || lower === 'content-length') continue;
    if (v !== undefined) forwardHeaders[k] = v;
  }
  forwardHeaders.host = `127.0.0.1:${port}`;

  const proxyReq = http.request(
    {
      hostname: '127.0.0.1',
      port,
      path: upstreamPath,
      method: req.method,
      headers: forwardHeaders,
      timeout: 15000,
    },
    (proxyRes) => {
      const respHeaders: http.OutgoingHttpHeaders = {};
      for (const [k, v] of Object.entries(proxyRes.headers)) {
        const lower = k.toLowerCase();
        if (lower === 'x-frame-options') continue;
        if (lower === 'location' && typeof v === 'string' && v.startsWith('/')) {
          respHeaders[k] = `/preview/${port}${v}`;
          continue;
        }
        if (v !== undefined) respHeaders[k] = v;
      }
      res.writeHead(proxyRes.statusCode || 200, respHeaders);
      proxyRes.pipe(res);
    },
  );

  proxyReq.on('error', () => {
    if (!res.headersSent) {
      res
        .status(502)
        .setHeader('Content-Type', 'text/html; charset=utf-8')
        .send(
          `<!doctype html><html><body style="background:#000;color:#00FF41;font-family:monospace;padding:24px;"><h3>ARIAN Localhost Preview — Port ${port} Offline</h3><p style="color:#00CC33;">No server is currently listening on 127.0.0.1:${port}. Start a server or click "Start Static Server" in Preview.</p></body></html>`,
        );
    }
  });

  req.pipe(proxyReq);
}

app.all('/preview/:port', handleLocalhostProxy);
app.all('/preview/:port/*', handleLocalhostProxy);

app.use(express.json({ limit: '16mb' }));

// --- Sessions API ---
app.get('/api/sessions', (_req, res) => {
  if (sessions.size === 0) {
    createPtySession({ name: 'Main Shell' });
  }
  res.json({ sessions: Array.from(sessions.values()).map(serializeSession) });
});

app.post('/api/sessions', (req, res) => {
  try {
    const { name, cwd, cols, rows } = req.body || {};
    const s = createPtySession({ name, cwd, cols, rows });
    res.status(201).json({ session: serializeSession(s) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create session' });
  }
});

app.patch('/api/sessions/:id', (req, res) => {
  const s = sessions.get(req.params.id);
  if (!s) return res.status(404).json({ error: 'Session not found' });
  const name = String(req.body?.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Name is required' });
  s.name = name.slice(0, 48);
  res.json({ session: serializeSession(s) });
});

app.post('/api/sessions/:id/clear', (req, res) => {
  const s = sessions.get(req.params.id);
  if (!s) return res.status(404).json({ error: 'Session not found' });
  s.scrollback = [];
  res.json({ ok: true });
});

app.get('/api/sessions/:id/history', (req, res) => {
  const s = sessions.get(req.params.id);
  if (!s) return res.status(404).json({ error: 'Session not found' });
  res.json({ history: s.commandHistory, scrollbackText: s.scrollback.slice(-40).join('') });
});

app.post('/api/sessions/:id/exec', (req, res) => {
  const s = sessions.get(req.params.id);
  if (!s) return res.status(404).json({ error: 'Session not found' });
  const command = String(req.body?.command || '').replace(/[\r\n]+/g, ' ').trim();
  if (!command) return res.status(400).json({ error: 'command is required' });
  if (!s.alive) return res.status(400).json({ error: 'Session shell has exited' });
  s.commandHistory.push(command);
  if (s.commandHistory.length > 200) s.commandHistory.shift();
  const payload = Buffer.from(`${command}\n`, 'utf8').toString('base64');
  sendToPty(s, { t: 'i', d: payload });
  res.json({ ok: true });
});

app.delete('/api/sessions/:id', (req, res) => {
  const s = sessions.get(req.params.id);
  if (!s) return res.status(404).json({ error: 'Session not found' });
  if (s.alive) {
    sendToPty(s, { t: 'k', sig: 'SIGTERM' });
    setTimeout(() => {
      if (!s.child.killed) s.child.kill('SIGKILL');
    }, 500);
  }
  sessions.delete(req.params.id);
  res.json({ ok: true });
});

// --- Workspaces & Backup API ---
app.get('/api/workspaces', (_req, res) => {
  res.json({ snapshots: listSnapshots() });
});

app.post('/api/workspaces', (req, res) => {
  try {
    const { name, cwd, projectPath, sessionId, settings } = req.body || {};
    const liveSession = sessionId ? sessions.get(String(sessionId)) : undefined;
    const snap = saveSnapshot({
      name: String(name || liveSession?.name || 'Workspace Snapshot'),
      cwd: String(cwd || liveSession?.cwd || '.'),
      projectPath: projectPath ? String(projectPath) : undefined,
      history: liveSession ? liveSession.commandHistory : [],
      settings,
    });
    res.status(201).json({ snapshot: snap });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save workspace' });
  }
});

app.delete('/api/workspaces/:id', (req, res) => {
  const ok = deleteSnapshot(req.params.id);
  res.json({ ok });
});

app.post('/api/backup/export', (req, res) => {
  try {
    const { includeProjects, projectPath, preferences } = req.body || {};
    const buf = createBackupZipBuffer({
      includeProjects: includeProjects !== false,
      projectRelPath: projectPath ? String(projectPath) : undefined,
      preferences,
    });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="arian-terminal-backup-${Date.now()}.zip"`);
    res.send(buf);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Backup export failed' });
  }
});

app.post('/api/backup/import', (req, res) => {
  try {
    const { zipBase64, overwrite } = req.body || {};
    if (!zipBase64 || typeof zipBase64 !== 'string') {
      return res.status(400).json({ error: 'zipBase64 payload is required' });
    }
    const buf = Buffer.from(zipBase64, 'base64');
    const result = validateAndRestoreBackupZip(buf, Boolean(overwrite));
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Backup restore failed' });
  }
});

// --- File Manager API (confined to WORKSPACE_ROOT) ---
app.get('/api/files/list', (req, res) => {
  try {
    const rel = String(req.query.path || '.');
    const dir = resolveInsideRoot(WORKSPACE_ROOT, rel);
    if (!fs.existsSync(dir)) return res.status(404).json({ error: 'Directory not found' });
    const stat = fs.statSync(dir);
    if (!stat.isDirectory()) return res.status(400).json({ error: 'Not a directory' });
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.name !== '.git' && e.name !== '__pycache__')
      .map((entry) => {
        const full = path.join(dir, entry.name);
        const st = fs.statSync(full);
        return {
          name: entry.name,
          path: toRelativePath(WORKSPACE_ROOT, full),
          isDirectory: entry.isDirectory(),
          size: entry.isFile() ? st.size : 0,
          modifiedAt: st.mtime.toISOString(),
        };
      })
      .sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name));
    res.json({ cwd: toRelativePath(WORKSPACE_ROOT, dir), entries });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to list files' });
  }
});

app.get('/api/files/read', (req, res) => {
  try {
    const rel = String(req.query.path || '');
    const full = resolveInsideRoot(WORKSPACE_ROOT, rel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      return res.status(404).json({ error: 'File not found' });
    }
    const stat = fs.statSync(full);
    if (stat.size > 1024 * 1024) {
      return res.status(400).json({ error: 'File exceeds 1MB preview limit' });
    }
    const content = fs.readFileSync(full, 'utf8');
    res.json({ path: toRelativePath(WORKSPACE_ROOT, full), size: stat.size, content: redactSecrets(content) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to read file' });
  }
});

app.post('/api/files/write', (req, res) => {
  try {
    const { path: rel, content } = req.body || {};
    if (!rel) return res.status(400).json({ error: 'path is required' });
    const full = resolveInsideRoot(WORKSPACE_ROOT, String(rel));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, String(content ?? ''), 'utf8');
    res.json({ ok: true, path: toRelativePath(WORKSPACE_ROOT, full) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save file' });
  }
});

app.post('/api/files/mkdir', (req, res) => {
  try {
    const full = resolveInsideRoot(WORKSPACE_ROOT, String(req.body?.path || ''));
    fs.mkdirSync(full, { recursive: true });
    res.json({ ok: true, path: toRelativePath(WORKSPACE_ROOT, full) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create directory' });
  }
});

app.post('/api/files/rename', (req, res) => {
  try {
    const src = resolveInsideRoot(WORKSPACE_ROOT, String(req.body?.from || ''));
    const dst = resolveInsideRoot(WORKSPACE_ROOT, String(req.body?.to || ''));
    if (!fs.existsSync(src)) return res.status(404).json({ error: 'Source not found' });
    if (src === WORKSPACE_ROOT) return res.status(400).json({ error: 'Cannot rename workspace root' });
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.renameSync(src, dst);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Rename failed' });
  }
});

app.post('/api/files/copy', (req, res) => {
  try {
    const src = resolveInsideRoot(WORKSPACE_ROOT, String(req.body?.from || ''));
    const dst = resolveInsideRoot(WORKSPACE_ROOT, String(req.body?.to || ''));
    if (!fs.existsSync(src)) return res.status(404).json({ error: 'Source not found' });
    fs.cpSync(src, dst, { recursive: true });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Copy failed' });
  }
});

app.post('/api/files/move', (req, res) => {
  try {
    const src = resolveInsideRoot(WORKSPACE_ROOT, String(req.body?.from || ''));
    const dst = resolveInsideRoot(WORKSPACE_ROOT, String(req.body?.to || ''));
    if (!fs.existsSync(src)) return res.status(404).json({ error: 'Source not found' });
    if (src === WORKSPACE_ROOT) return res.status(400).json({ error: 'Cannot move workspace root' });
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.renameSync(src, dst);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Move failed' });
  }
});

app.delete('/api/files/delete', (req, res) => {
  try {
    const rel = String(req.query.path || '');
    const full = resolveInsideRoot(WORKSPACE_ROOT, rel);
    if (full === WORKSPACE_ROOT) return res.status(400).json({ error: 'Cannot delete workspace root' });
    if (!fs.existsSync(full)) return res.status(404).json({ error: 'Target not found' });
    fs.rmSync(full, { recursive: true, force: true });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Delete failed' });
  }
});

app.get('/api/files/search', (req, res) => {
  try {
    const q = String(req.query.q || '').trim().toLowerCase();
    const rel = String(req.query.path || '.');
    const dir = resolveInsideRoot(WORKSPACE_ROOT, rel);
    if (!q) return res.json({ results: [] });
    const results: Array<{ path: string; isDirectory: boolean; size: number }> = [];
    const walk = (cur: string) => {
      if (results.length >= 100) return;
      for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '__pycache__') continue;
        const full = path.join(cur, entry.name);
        if (entry.name.toLowerCase().includes(q)) {
          results.push({
            path: toRelativePath(WORKSPACE_ROOT, full),
            isDirectory: entry.isDirectory(),
            size: entry.isFile() ? fs.statSync(full).size : 0,
          });
        }
        if (entry.isDirectory()) walk(full);
      }
    };
    walk(dir);
    res.json({ results });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Search failed' });
  }
});

app.get('/api/files/zip/list', (req, res) => {
  try {
    const full = resolveInsideRoot(WORKSPACE_ROOT, String(req.query.path || ''));
    if (!fs.existsSync(full)) return res.status(404).json({ error: 'ZIP file not found' });
    const zip = new AdmZip(full);
    const entries = zip.getEntries().slice(0, 300).map((e) => ({
      entryName: e.entryName,
      isDirectory: e.isDirectory,
      size: e.header.size,
      compressedSize: e.header.compressedSize,
    }));
    res.json({ entries });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid ZIP archive' });
  }
});

app.post('/api/files/zip/extract', (req, res) => {
  try {
    const zipFull = resolveInsideRoot(WORKSPACE_ROOT, String(req.body?.zipPath || ''));
    const destFull = resolveInsideRoot(WORKSPACE_ROOT, String(req.body?.destDir || '.'));
    if (!fs.existsSync(zipFull)) return res.status(404).json({ error: 'ZIP file not found' });
    const zip = new AdmZip(zipFull);
    let extracted = 0;
    for (const entry of zip.getEntries()) {
      if (entry.isDirectory) continue;
      const out = resolveInsideRoot(destFull, entry.entryName);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, entry.getData());
      extracted++;
    }
    res.json({ ok: true, extracted });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'ZIP extraction failed' });
  }
});

app.get('/api/files/download', (req, res) => {
  try {
    const rel = String(req.query.path || '');
    const full = resolveInsideRoot(WORKSPACE_ROOT, rel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      return res.status(404).json({ error: 'File not found' });
    }
    const base = path.basename(full);
    if (base === '.env' || base.startsWith('.env.') || base === '.vault.key') {
      return res.status(403).json({ error: 'Sensitive env/key files cannot be exported directly' });
    }
    res.download(full, base);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Download failed' });
  }
});

app.get('/api/files/download-zip', (req, res) => {
  try {
    const rel = String(req.query.path || '.');
    const dir = resolveInsideRoot(WORKSPACE_ROOT, rel);
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      return res.status(404).json({ error: 'Directory not found' });
    }
    const zip = new AdmZip();
    const folderName = rel === '.' ? 'arian-workspace' : path.basename(dir);
    const walk = (cur: string) => {
      for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
        if (
          entry.name === 'node_modules' ||
          entry.name === '.git' ||
          entry.name === '__pycache__' ||
          entry.name === '.models' ||
          entry.name === '.env' ||
          entry.name.startsWith('.env.')
        ) {
          continue;
        }
        const full = path.join(cur, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile()) {
          const entryRel = path.relative(dir, full).replace(/\\/g, '/');
          zip.addFile(`${folderName}/${entryRel}`, fs.readFileSync(full));
        }
      }
    };
    walk(dir);
    const buf = zip.toBuffer();
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${folderName}.zip"`);
    res.send(buf);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Project ZIP export failed' });
  }
});

// --- Packages API ---
app.get('/api/packages/diagnostics', async (_req, res) => {
  const checks: Array<{ tool: string; available: boolean; detail: string }> = [];
  const checkCmd = async (tool: string, bin: string, args: string[]) => {
    try {
      const { stdout, stderr } = await execFileAsync(bin, args, { timeout: 5000 });
      checks.push({ tool, available: true, detail: (stdout || stderr).trim().split('\n')[0] || 'available' });
    } catch {
      checks.push({ tool, available: false, detail: 'Not installed in runtime container' });
    }
  };
  await Promise.all([
    checkCmd('bash', 'bash', ['--version']),
    checkCmd('python3', 'python3', ['--version']),
    checkCmd('pip', 'python3', ['-m', 'pip', '--version']),
    checkCmd('node', 'node', ['-v']),
    checkCmd('npm', 'npm', ['--version']),
    checkCmd('git', 'git', ['--version']),
    checkCmd('dpkg', 'dpkg', ['--version']),
  ]);
  res.json({
    arch: os.arch(),
    platform: os.platform(),
    release: os.release(),
    checks,
    compatibilityNote:
      'Desktop x86_64 Linux packages may differ from Android Termux aarch64/arm binaries. Standard Python stdlib, Node.js, Git, and Bash workflows run natively.',
  });
});

app.get('/api/packages/installed', async (_req, res) => {
  try {
    let aptPackages: Array<{ name: string; version: string; description: string }> = [];
    try {
      const { stdout } = await execFileAsync(
        'dpkg-query',
        ['-W', '-f=${Package}\t${Version}\t${binary:Summary}\n'],
        { timeout: 6000, maxBuffer: 2 * 1024 * 1024 },
      );
      aptPackages = stdout
        .split('\n')
        .filter(Boolean)
        .slice(0, 120)
        .map((line) => {
          const [name, version, description] = line.split('\t');
          return { name: name || '', version: version || '', description: description || '' };
        });
    } catch {
      aptPackages = [];
    }

    let npmPackages: Array<{ name: string; version: string }> = [];
    try {
      const pkgJson = JSON.parse(fs.readFileSync(path.join(APPLET_ROOT, 'package.json'), 'utf8')) as {
        dependencies?: Record<string, string>;
      };
      npmPackages = Object.entries(pkgJson.dependencies || {}).map(([name, version]) => ({ name, version }));
    } catch {
      npmPackages = [];
    }

    res.json({ aptPackages, npmPackages });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to inspect packages' });
  }
});

app.get('/api/packages/search', async (req, res) => {
  try {
    const ecosystem = String(req.query.ecosystem || 'npm');
    const q = String(req.query.q || '').trim();
    if (!q) return res.json({ results: [] });

    if (ecosystem === 'pypi') {
      const r = await fetch(`https://pypi.org/pypi/${encodeURIComponent(q)}/json`, {
        signal: AbortSignal.timeout(7000),
      });
      if (r.status === 404) return res.json({ results: [] });
      if (!r.ok) throw new Error(`PyPI returned HTTP ${r.status}`);
      const data = (await r.json()) as {
        info?: { name?: string; version?: string; summary?: string; home_page?: string; license?: string };
      };
      return res.json({
        results: data.info
          ? [
              {
                name: data.info.name || q,
                version: data.info.version || '',
                description: data.info.summary || '',
                homepage: data.info.home_page || '',
                license: data.info.license || '',
              },
            ]
          : [],
      });
    }

    const r = await fetch(`https://registry.npmjs.org/-/v1/search?text=${encodeURIComponent(q)}&size=15`, {
      signal: AbortSignal.timeout(7000),
    });
    if (!r.ok) throw new Error(`npm registry returned HTTP ${r.status}`);
    const data = (await r.json()) as {
      objects?: Array<{ package: { name: string; version: string; description?: string; links?: { npm?: string } } }>;
    };
    const results = (data.objects || []).map((o) => ({
      name: o.package.name,
      version: o.package.version,
      description: o.package.description || '',
      homepage: o.package.links?.npm || '',
    }));
    res.json({ results });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Package registry lookup failed' });
  }
});

app.post('/api/packages/install', async (req, res) => {
  try {
    const ecosystem = String(req.body?.ecosystem || 'npm');
    const pkgName = String(req.body?.packageName || '').trim();
    const projectRel = String(req.body?.projectPath || '.');
    if (!/^[a-zA-Z0-9_@./-]+$/.test(pkgName)) {
      return res.status(400).json({ error: 'Invalid package name' });
    }
    const cwd = resolveInsideRoot(WORKSPACE_ROOT, projectRel);
    if (ecosystem === 'npm') {
      if (!fs.existsSync(path.join(cwd, 'package.json'))) {
        fs.writeFileSync(
          path.join(cwd, 'package.json'),
          JSON.stringify({ name: 'arian-project', version: '1.0.0', private: true }, null, 2),
        );
      }
      const { stdout, stderr } = await execFileAsync('npm', ['install', '--no-audit', '--no-fund', pkgName], {
        cwd,
        timeout: 45000,
      });
      return res.json({ ok: true, output: `${stdout}\n${stderr}`.trim() });
    }
    return res.status(400).json({
      error: 'pip is not preinstalled in this container. Add the package to requirements.txt for Termux/Android or use Python 3 stdlib.',
    });
  } catch (err: unknown) {
    const e = err as { stderr?: string; message?: string };
    res.status(400).json({ error: e.stderr || e.message || 'Install failed' });
  }
});

// --- System Monitor API ---
app.get('/api/system', async (_req, res) => {
  const cpus = os.cpus();
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  let disk = { totalKb: 0, usedKb: 0, availKb: 0, usePercent: '0%' };
  try {
    const { stdout } = await execFileAsync('df', ['-k', WORKSPACE_ROOT], { timeout: 3000 });
    const lines = stdout.trim().split('\n');
    if (lines.length >= 2) {
      const cols = lines[1].trim().split(/\s+/);
      disk = {
        totalKb: Number(cols[1] || 0),
        usedKb: Number(cols[2] || 0),
        availKb: Number(cols[3] || 0),
        usePercent: cols[4] || '0%',
      };
    }
  } catch {
    // ignore
  }

  let pythonVersion = 'unavailable';
  try {
    const { stdout } = await execFileAsync('python3', ['--version'], { timeout: 2000 });
    pythonVersion = stdout.trim();
  } catch {
    // ignore
  }

  res.json({
    hostname: os.hostname(),
    platform: os.platform(),
    release: os.release(),
    arch: os.arch(),
    uptimeSeconds: Math.floor(os.uptime()),
    nodeVersion: process.version,
    pythonVersion,
    cpuModel: cpus[0]?.model || 'Unknown CPU',
    cpuCores: cpus.length,
    loadAvg: os.loadavg(),
    memory: {
      totalBytes: totalMem,
      freeBytes: freeMem,
      usedBytes: totalMem - freeMem,
    },
    disk,
    activeSessions: Array.from(sessions.values()).map(serializeSession),
    managedProcesses: listManagedProcesses(),
  });
});

// --- Secure Token Vault API ---
app.get('/api/vault', (_req, res) => {
  res.json({ secrets: listVaultSecrets() });
});

app.post('/api/vault', (req, res) => {
  try {
    const { name, value } = req.body || {};
    const saved = setVaultSecret(String(name || ''), String(value || ''));
    res.status(201).json({ secret: saved });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to store secret' });
  }
});

app.delete('/api/vault/:name', (req, res) => {
  const ok = deleteVaultSecret(req.params.name);
  res.json({ ok });
});

// --- Managed Processes / Bot Lifecycle API ---
app.get('/api/processes', (_req, res) => {
  res.json({ processes: listManagedProcesses() });
});

app.post('/api/processes/start', (req, res) => {
  try {
    const { name, command, cwd } = req.body || {};
    const proc = startManagedProject({
      name: String(name || 'Project'),
      command: String(command || ''),
      cwd: String(cwd || '.'),
    });
    res.status(201).json({ process: proc });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to start process' });
  }
});

app.post('/api/processes/:id/stop', (req, res) => {
  try {
    const proc = stopManagedProject(req.params.id);
    res.json({ process: proc });
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Process not found' });
  }
});

app.post('/api/processes/:id/restart', (req, res) => {
  try {
    const proc = restartManagedProject(req.params.id);
    res.json({ process: proc });
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Process not found' });
  }
});

app.get('/api/processes/:id/logs', (req, res) => {
  try {
    const logs = getManagedProcessLogs(req.params.id);
    res.json({ logs });
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Process not found' });
  }
});

app.post('/api/processes/telegram-check', async (_req, res) => {
  const result = await verifyTelegramTokenConnection();
  res.json(result);
});

// --- Autonomous AI Coding Agent API ---
app.post('/api/agent/run', async (req, res) => {
  const { runId, prompt, projectPath, language, requireApproval } = req.body || {};
  if (!prompt || typeof prompt !== 'string') {
    return res.status(400).json({ error: 'prompt is required' });
  }
  const activeRunId = String(runId || crypto.randomUUID().slice(0, 10));

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const emit = (ev: unknown) => {
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify(ev)}\n\n`);
    }
  };

  await runAutonomousAgent({
    runId: activeRunId,
    prompt,
    projectPath: projectPath ? String(projectPath) : '.',
    language: language === 'bn' ? 'bn' : 'en',
    requireApproval: Boolean(requireApproval),
    emit,
  });

  if (!res.writableEnded) {
    res.end();
  }
});

app.post('/api/agent/approve', (req, res) => {
  const { approvalId, approved } = req.body || {};
  const ok = resolveAgentApproval(String(approvalId || ''), Boolean(approved));
  res.json({ ok });
});

app.post('/api/agent/stop', (req, res) => {
  const ok = stopAgentRun(String(req.body?.runId || ''));
  res.json({ ok });
});

app.post('/api/agent/explain', async (req, res) => {
  try {
    const { input, mode, language } = req.body || {};
    if (!input) return res.status(400).json({ error: 'input is required' });
    const explanation = await explainWithArianAI({
      input: String(input),
      mode: mode === 'error' || mode === 'code' ? mode : 'command',
      language: language === 'bn' ? 'bn' : 'en',
    });
    res.json({ explanation });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Explain failed' });
  }
});

// --- Android Termux Fork Explorer & Exporter API ---
app.get('/api/android/list', (req, res) => {
  try {
    if (!fs.existsSync(ANDROID_ROOT)) {
      return res.status(404).json({ error: 'Android source directory not found' });
    }
    const rel = String(req.query.path || '.');
    const dir = resolveInsideRoot(ANDROID_ROOT, rel);
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .map((entry) => {
        const full = path.join(dir, entry.name);
        const st = fs.statSync(full);
        return {
          name: entry.name,
          path: toRelativePath(ANDROID_ROOT, full),
          isDirectory: entry.isDirectory(),
          size: entry.isFile() ? st.size : 0,
        };
      })
      .sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name));
    res.json({ cwd: toRelativePath(ANDROID_ROOT, dir), entries });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to list Android source' });
  }
});

app.get('/api/android/read', (req, res) => {
  try {
    const rel = String(req.query.path || '');
    const full = resolveInsideRoot(ANDROID_ROOT, rel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      return res.status(404).json({ error: 'File not found' });
    }
    const content = fs.readFileSync(full, 'utf8').slice(0, 120000);
    res.json({ path: toRelativePath(ANDROID_ROOT, full), content });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to read Android source file' });
  }
});

app.get('/api/android/download-zip', (_req, res) => {
  try {
    if (!fs.existsSync(ANDROID_ROOT)) {
      return res.status(404).json({ error: 'Android source directory not found' });
    }
    const zip = new AdmZip();
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === 'build' || entry.name === '.gradle') continue;
          walk(full);
        } else if (entry.isFile()) {
          const rel = path.relative(ANDROID_ROOT, full).replace(/\\/g, '/');
          const isExec = entry.name === 'gradlew' || entry.name.endsWith('.sh');
          zip.addFile(rel, fs.readFileSync(full), '', isExec ? 0o100755 : 0o100644);
        }
      }
    };
    walk(ANDROID_ROOT);
    const buf = zip.toBuffer();
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="ARIAN-TERMINAL-source-updated.zip"');
    res.send(buf);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to package Android source' });
  }
});

// --- Android Release Signing Key API ---
app.get('/api/android/signing-key', async (_req, res) => {
  try {
    const info = await getPublicSigningKeyInfo();
    res.json(info);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load signing key info' });
  }
});

app.post('/api/android/signing-key/regenerate', async (_req, res) => {
  try {
    await ensureSigningKey(true);
    const info = await getPublicSigningKeyInfo();
    res.json(info);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to regenerate signing key' });
  }
});

app.get('/api/android/signing-key/secrets', async (_req, res) => {
  try {
    const bundle = await getSigningSecretsBundle();
    res.json(bundle);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to export signing secrets' });
  }
});

app.get('/api/android/signing-key/download', async (_req, res) => {
  try {
    const buf = await getKeystoreFileBuffer();
    res.setHeader('Content-Type', 'application/x-java-keystore');
    res.setHeader('Content-Disposition', 'attachment; filename="arian-release.jks"');
    res.send(buf);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to download keystore' });
  }
});

// --- Optional Local AI Models API ---
app.get('/api/models/local', (_req, res) => {
  res.json({ models: listLocalModels() });
});

app.post('/api/models/local/download', async (req, res) => {
  const modelId = String(req.body?.modelId || '');
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const sendEv = (ev: unknown) => {
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify(ev)}\n\n`);
    }
  };

  try {
    await downloadLocalModel(modelId, sendEv);
  } catch (err) {
    sendEv({
      status: 'error',
      error: err instanceof Error ? err.message : 'Model download failed',
    });
  } finally {
    if (!res.writableEnded) res.end();
  }
});

app.post('/api/models/local/cancel', (req, res) => {
  const ok = cancelModelDownload(String(req.body?.modelId || ''));
  res.json({ ok });
});

app.delete('/api/models/local/:filename', (req, res) => {
  try {
    const ok = deleteLocalModel(req.params.filename);
    res.json({ ok });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Delete failed' });
  }
});

// --- Pre-Installed AI CLIs (Codex & Claude Code) API ---
app.get('/api/cli-tools', async (_req, res) => {
  try {
    const status = await getCliToolsStatus();
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to inspect CLI tools' });
  }
});

app.post('/api/cli-tools/install', async (_req, res) => {
  try {
    await ensureCliToolsInstalled();
    const status = await getCliToolsStatus();
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to install CLI tools' });
  }
});

// --- Localhost Preview Server Manager API ---
function detectListeningLocalPorts(): number[] {
  const ports = new Set<number>();
  const controlPort = Number(process.env.PORT || 3000);
  for (const procFile of ['/proc/net/tcp', '/proc/net/tcp6']) {
    if (!fs.existsSync(procFile)) continue;
    try {
      const lines = fs.readFileSync(procFile, 'utf8').split('\n').slice(1);
      for (const line of lines) {
        const cols = line.trim().split(/\s+/);
        if (cols.length < 4 || cols[3] !== '0A') continue; // 0A = TCP_LISTEN
        const hexPort = cols[1]?.split(':')[1];
        if (!hexPort) continue;
        const p = parseInt(hexPort, 16);
        if (p >= 1024 && p <= 65000 && p !== controlPort) {
          ports.add(p);
        }
      }
    } catch {
      // ignore
    }
  }
  return Array.from(ports).sort((a, b) => a - b);
}

app.get('/api/preview/servers', (_req, res) => {
  const listeningPorts = detectListeningLocalPorts();
  const managed = listManagedProcesses().filter((p) => p.status === 'running');
  res.json({ listeningPorts, managed });
});

app.post('/api/preview/start-static', (req, res) => {
  try {
    const rel = String(req.body?.projectPath || '.');
    const dir = resolveInsideRoot(WORKSPACE_ROOT, rel);
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      return res.status(404).json({ error: 'Project directory not found' });
    }
    const existingPorts = new Set(detectListeningLocalPorts());
    let chosenPort = Number(req.body?.port || 0);
    if (!Number.isInteger(chosenPort) || chosenPort < 3001 || chosenPort > 59999) {
      chosenPort = 4173;
      while (existingPorts.has(chosenPort) && chosenPort < 4999) {
        chosenPort++;
      }
    }
    const relLabel = toRelativePath(WORKSPACE_ROOT, dir);
    const runningAlready = listManagedProcesses().find(
      (p) => p.status === 'running' && p.cwd === relLabel && p.command.includes('http.server'),
    );
    if (runningAlready) {
      const match = runningAlready.command.match(/http\.server\s+(\d+)/);
      const port = match ? Number(match[1]) : chosenPort;
      return res.json({ port, previewUrl: `/preview/${port}/`, process: runningAlready });
    }
    const proc = startManagedProject({
      name: `Preview (${relLabel === '.' ? 'workspace' : relLabel})`,
      command: `python3 -m http.server ${chosenPort} --bind 127.0.0.1`,
      cwd: relLabel,
    });
    res.status(201).json({ port: chosenPort, previewUrl: `/preview/${chosenPort}/`, process: proc });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to start static preview server' });
  }
});

async function startServer(): Promise<void> {
  const server = http.createServer(app);

  // WebSocket server for real PTY terminal sessions
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
    if (url.pathname === '/ws/terminal') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    } else {
      // Let Vite handle other upgrades or ignore
    }
  });

  wss.on('connection', (ws, request) => {
    const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
    const requestedId = url.searchParams.get('sessionId') || '';
    let session = sessions.get(requestedId);
    if (!session) {
      session = sessions.values().next().value || createPtySession({ name: 'Main Shell' });
    }

    session.clients.add(ws);
    ws.send(JSON.stringify({ type: 'attached', session: serializeSession(session) }));

    if (session.scrollback.length > 0) {
      const replay = session.scrollback.join('');
      ws.send(
        JSON.stringify({
          type: 'output',
          data: Buffer.from(replay, 'utf8').toString('base64'),
        }),
      );
    }

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as { type: string; data?: string; cols?: number; rows?: number };
        if (!session) return;
        if (msg.type === 'input' && typeof msg.data === 'string') {
          const text = Buffer.from(msg.data, 'base64').toString('utf8');
          for (const ch of text) {
            if (ch === '\r' || ch === '\n') {
              const cmd = session.currentLineBuf.trim();
              if (cmd) {
                session.commandHistory.push(cmd);
                if (session.commandHistory.length > 200) session.commandHistory.shift();
              }
              session.currentLineBuf = '';
            } else if (ch === '\x7f' || ch === '\b') {
              session.currentLineBuf = session.currentLineBuf.slice(0, -1);
            } else if (ch >= ' ') {
              session.currentLineBuf += ch;
            }
          }
          sendToPty(session, { t: 'i', d: msg.data });
        } else if (msg.type === 'resize' && msg.cols && msg.rows) {
          sendToPty(session, { t: 'r', cols: msg.cols, rows: msg.rows });
        }
      } catch {
        // ignore invalid WS frame
      }
    });

    ws.on('close', () => {
      session?.clients.delete(ws);
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(APPLET_ROOT, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  server.listen(port, '0.0.0.0', () => {
    console.log(`ARIAN TERMINAL server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start ARIAN TERMINAL server:', err);
  process.exit(1);
});
