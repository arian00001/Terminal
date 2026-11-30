import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { GoogleGenAI, Type, type Content, type FunctionDeclaration } from '@google/genai';
import { BACKUPS_ROOT, WORKSPACE_ROOT, ensureRuntimeDirs, resolveInsideRoot } from './paths.ts';
import { startManagedProject, stopManagedProject } from './processManager.ts';
import { redactSecrets } from './vault.ts';

const execFileAsync = promisify(execFile);

let aiClient: GoogleGenAI | null = null;
function getAI(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured. Please check Settings > Secrets.');
  }
  if (!aiClient) {
    aiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return aiClient;
}

export interface AgentEvent {
  type:
    | 'status'
    | 'plan'
    | 'step_start'
    | 'step_done'
    | 'step_error'
    | 'file_created'
    | 'file_modified'
    | 'test_result'
    | 'approval_required'
    | 'token'
    | 'done'
    | 'error';
  message?: string;
  step?: string;
  tool?: string;
  args?: Record<string, unknown>;
  result?: unknown;
  path?: string;
  approvalId?: string;
  preview?: string;
  passed?: boolean;
  details?: string;
  text?: string;
}

interface PendingApproval {
  resolve: (approved: boolean) => void;
  timeout: NodeJS.Timeout;
}

const pendingApprovals = new Map<string, PendingApproval>();
const activeRuns = new Map<string, AbortController>();
const openWebPages = new Map<string, string>();

export function resolveAgentApproval(approvalId: string, approved: boolean): boolean {
  const pending = pendingApprovals.get(approvalId);
  if (!pending) return false;
  clearTimeout(pending.timeout);
  pendingApprovals.delete(approvalId);
  pending.resolve(approved);
  return true;
}

export function stopAgentRun(runId: string): boolean {
  const ctrl = activeRuns.get(runId);
  if (!ctrl) return false;
  ctrl.abort();
  activeRuns.delete(runId);
  return true;
}

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 0) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const low = ip.toLowerCase();
    return low === '::1' || low.startsWith('fe80:') || low.startsWith('fc') || low.startsWith('fd');
  }
  return true;
}

async function safeFetchUrl(rawUrl: string): Promise<{ url: string; status: number; contentType: string; text: string }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are permitted.');
  }
  const hostname = parsed.hostname.toLowerCase();
  if (hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw new Error(`Blocked restricted host: ${hostname}`);
  }
  if (net.isIP(hostname) && isPrivateIp(hostname)) {
    throw new Error(`Blocked private IP host: ${hostname}`);
  }
  try {
    const records = await dns.lookup(hostname, { all: true });
    for (const r of records) {
      if (isPrivateIp(r.address)) {
        throw new Error(`Blocked private IP resolution for ${hostname}`);
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Blocked')) throw err;
  }

  const res = await fetch(parsed.toString(), {
    headers: { 'User-Agent': 'ARIAN-TERMINAL-DocReader/1.0' },
    signal: AbortSignal.timeout(10000),
  });
  const contentType = res.headers.get('content-type') || 'text/plain';
  const rawText = await res.text();
  const stripped = contentType.includes('html')
    ? rawText
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    : rawText;

  return {
    url: parsed.toString(),
    status: res.status,
    contentType,
    text: redactSecrets(stripped.slice(0, 12000)),
  };
}

function backupExistingFile(fullPath: string): void {
  if (!fs.existsSync(fullPath)) return;
  ensureRuntimeDirs();
  const rel = path.relative(WORKSPACE_ROOT, fullPath).replace(/[\\/]/g, '__');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(BACKUPS_ROOT, `${stamp}_${rel}`);
  fs.copyFileSync(fullPath, backupPath);
}

const DESTRUCTIVE_CMD_RE = /(\brm\b|\brmdir\b|\bmkfs\b|\bdd\b|\bshutdown\b|\breboot\b|\bkill\b|\bpkill\b|\bchmod\s+777\b|\bchown\b|git\s+reset\s+--hard|git\s+clean\s+-f|>\s*\/)/i;

const toolDeclarations: FunctionDeclaration[] = [
  {
    name: 'list_files',
    description: 'List files and directories inside a workspace path.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        dirPath: { type: Type.STRING, description: 'Relative path inside workspace (default ".")' },
        recursive: { type: Type.BOOLEAN, description: 'Whether to list recursively (max 200 entries)' },
      },
    },
  },
  {
    name: 'read_file',
    description: 'Read a text/source file from the workspace.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        filePath: { type: Type.STRING, description: 'Relative path to file inside workspace' },
      },
      required: ['filePath'],
    },
  },
  {
    name: 'create_file',
    description: 'Create a new file (or overwrite with backup) inside the workspace. Never write real secret tokens into files.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        filePath: { type: Type.STRING, description: 'Relative path inside workspace' },
        content: { type: Type.STRING, description: 'Full file contents' },
      },
      required: ['filePath', 'content'],
    },
  },
  {
    name: 'edit_file',
    description: 'Replace an exact text snippet inside an existing workspace file.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        filePath: { type: Type.STRING, description: 'Relative path to existing file' },
        oldText: { type: Type.STRING, description: 'Exact text to replace' },
        newText: { type: Type.STRING, description: 'Replacement text' },
      },
      required: ['filePath', 'oldText', 'newText'],
    },
  },
  {
    name: 'search_files',
    description: 'Search for a text pattern across workspace files.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: { type: Type.STRING, description: 'Case-insensitive substring or regex pattern' },
        dirPath: { type: Type.STRING, description: 'Relative directory to search (default ".")' },
      },
      required: ['query'],
    },
  },
  {
    name: 'create_directory',
    description: 'Create a directory (and parent directories) inside the workspace.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        dirPath: { type: Type.STRING, description: 'Relative directory path to create' },
      },
      required: ['dirPath'],
    },
  },
  {
    name: 'run_terminal_command',
    description: 'Run a shell command inside the workspace with timeout and output capture.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        command: { type: Type.STRING, description: 'Shell command to execute' },
        cwd: { type: Type.STRING, description: 'Relative working directory (default ".")' },
      },
      required: ['command'],
    },
  },
  {
    name: 'install_dependency',
    description: 'Install Python or Node.js dependencies for a project directory.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        ecosystem: { type: Type.STRING, description: '"npm" or "pip"' },
        packages: { type: Type.ARRAY, items: { type: Type.STRING }, description: 'Package names to install' },
        cwd: { type: Type.STRING, description: 'Relative project directory' },
      },
      required: ['ecosystem', 'packages'],
    },
  },
  {
    name: 'run_tests',
    description: 'Run real syntax validation and automated unit tests in a project directory.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        projectPath: { type: Type.STRING, description: 'Relative project directory' },
        runtime: { type: Type.STRING, description: '"python" or "node"' },
      },
      required: ['projectPath'],
    },
  },
  {
    name: 'inspect_error',
    description: 'Inspect a file or error traceback by reading relevant lines and checking syntax.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        filePath: { type: Type.STRING, description: 'Relative file path to inspect' },
        line: { type: Type.NUMBER, description: 'Optional 1-indexed error line number' },
        errorText: { type: Type.STRING, description: 'Error text to analyze' },
      },
      required: ['filePath'],
    },
  },
  {
    name: 'browser_search',
    description: 'Search the web or package documentation for accurate technical information.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: { type: Type.STRING, description: 'Search query' },
      },
      required: ['query'],
    },
  },
  {
    name: 'browser_open',
    description: 'Fetch a public documentation webpage and cache its readable text.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        url: { type: Type.STRING, description: 'HTTP/HTTPS URL to open' },
      },
      required: ['url'],
    },
  },
  {
    name: 'browser_read',
    description: 'Read previously opened webpage text (or fetch URL directly).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        url: { type: Type.STRING, description: 'HTTP/HTTPS URL' },
      },
      required: ['url'],
    },
  },
  {
    name: 'start_project',
    description: 'Start a persistent project process (like a Python Telegram bot or Node server) with encrypted Vault env injection.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING, description: 'Short process display name' },
        command: { type: Type.STRING, description: 'Command to run, e.g. "python3 bot.py"' },
        cwd: { type: Type.STRING, description: 'Relative project directory' },
      },
      required: ['name', 'command', 'cwd'],
    },
  },
  {
    name: 'stop_project',
    description: 'Stop a running managed project process by its process ID.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        processId: { type: Type.STRING, description: 'Managed process ID' },
      },
      required: ['processId'],
    },
  },
];

export async function runAutonomousAgent(params: {
  runId: string;
  prompt: string;
  projectPath?: string;
  language?: 'en' | 'bn';
  requireApproval?: boolean;
  emit: (event: AgentEvent) => void;
}): Promise<void> {
  ensureRuntimeDirs();
  const controller = new AbortController();
  activeRuns.set(params.runId, controller);

  const requestApproval = async (title: string, preview: string): Promise<boolean> => {
    const approvalId = crypto.randomUUID().slice(0, 10);
    params.emit({
      type: 'approval_required',
      approvalId,
      step: title,
      preview,
    });
    return new Promise<boolean>((resolve) => {
      const timeout = setTimeout(() => {
        pendingApprovals.delete(approvalId);
        resolve(false);
      }, 120_000);
      pendingApprovals.set(approvalId, { resolve, timeout });
    });
  };

  const executeTool = async (name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    if (controller.signal.aborted) {
      throw new Error('Execution aborted by user.');
    }

    switch (name) {
      case 'list_files': {
        const rel = String(args.dirPath || '.');
        const dir = resolveInsideRoot(WORKSPACE_ROOT, rel);
        if (!fs.existsSync(dir)) return { error: `Directory not found: ${rel}` };
        const items: Array<{ path: string; type: string; size: number }> = [];
        const walk = (cur: string, depth: number) => {
          if (items.length >= 200) return;
          for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
            if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '__pycache__') continue;
            const full = path.join(cur, entry.name);
            const r = path.relative(WORKSPACE_ROOT, full).replace(/\\/g, '/');
            items.push({
              path: r,
              type: entry.isDirectory() ? 'dir' : 'file',
              size: entry.isFile() ? fs.statSync(full).size : 0,
            });
            if (args.recursive && entry.isDirectory() && depth < 4) {
              walk(full, depth + 1);
            }
          }
        };
        walk(dir, 0);
        return { cwd: rel, entries: items };
      }

      case 'read_file': {
        const rel = String(args.filePath || '');
        const full = resolveInsideRoot(WORKSPACE_ROOT, rel);
        if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
          return { error: `File not found: ${rel}` };
        }
        const content = fs.readFileSync(full, 'utf8').slice(0, 24000);
        return { filePath: rel, content: redactSecrets(content) };
      }

      case 'create_directory': {
        const rel = String(args.dirPath || '');
        const full = resolveInsideRoot(WORKSPACE_ROOT, rel);
        fs.mkdirSync(full, { recursive: true });
        return { created: rel };
      }

      case 'create_file': {
        const rel = String(args.filePath || '');
        const content = String(args.content ?? '');
        const full = resolveInsideRoot(WORKSPACE_ROOT, rel);
        const existed = fs.existsSync(full);

        if (existed && params.requireApproval) {
          const ok = await requestApproval(
            `Overwrite existing file: ${rel}`,
            `File ${rel} already exists (${fs.statSync(full).size} bytes). Approve overwrite with ${content.length} bytes? (Automatic backup will be saved.)`,
          );
          if (!ok) return { rejected: true, reason: 'User rejected file overwrite.' };
        }

        if (existed) backupExistingFile(full);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content, 'utf8');
        params.emit({ type: existed ? 'file_modified' : 'file_created', path: rel });
        return { ok: true, filePath: rel, bytes: Buffer.byteLength(content, 'utf8'), overwritten: existed };
      }

      case 'edit_file': {
        const rel = String(args.filePath || '');
        const oldText = String(args.oldText ?? '');
        const newText = String(args.newText ?? '');
        const full = resolveInsideRoot(WORKSPACE_ROOT, rel);
        if (!fs.existsSync(full)) return { error: `File not found: ${rel}` };
        const current = fs.readFileSync(full, 'utf8');
        if (!current.includes(oldText)) {
          return { error: `oldText not found in ${rel}` };
        }
        if (params.requireApproval) {
          const ok = await requestApproval(
            `Edit file: ${rel}`,
            `--- ${rel}\n- ${oldText.slice(0, 300)}\n+ ${newText.slice(0, 300)}`,
          );
          if (!ok) return { rejected: true, reason: 'User rejected file edit.' };
        }
        backupExistingFile(full);
        const updated = current.replace(oldText, newText);
        fs.writeFileSync(full, updated, 'utf8');
        params.emit({ type: 'file_modified', path: rel });
        return { ok: true, filePath: rel };
      }

      case 'search_files': {
        const query = String(args.query || '');
        const rel = String(args.dirPath || '.');
        const dir = resolveInsideRoot(WORKSPACE_ROOT, rel);
        const matches: Array<{ file: string; line: number; text: string }> = [];
        const walk = (cur: string) => {
          if (matches.length >= 60) return;
          for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
            if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '__pycache__') continue;
            const full = path.join(cur, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.isFile() && fs.statSync(full).size < 256 * 1024) {
              const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
              lines.forEach((lineText, idx) => {
                if (matches.length < 60 && lineText.toLowerCase().includes(query.toLowerCase())) {
                  matches.push({
                    file: path.relative(WORKSPACE_ROOT, full).replace(/\\/g, '/'),
                    line: idx + 1,
                    text: redactSecrets(lineText.slice(0, 160)),
                  });
                }
              });
            }
          }
        };
        walk(dir);
        return { query, matches };
      }

      case 'run_terminal_command': {
        const command = String(args.command || '').trim();
        const cwdRel = String(args.cwd || '.');
        const cwd = resolveInsideRoot(WORKSPACE_ROOT, cwdRel);
        if (!command) return { error: 'Empty command' };

        if (DESTRUCTIVE_CMD_RE.test(command) || params.requireApproval) {
          const ok = await requestApproval(
            `Execute terminal command`,
            `cwd: ${cwdRel}\n$ ${command}`,
          );
          if (!ok) return { rejected: true, reason: 'User rejected command execution.' };
        }

        try {
          const { stdout, stderr } = await execFileAsync('/bin/bash', ['-lc', command], {
            cwd,
            timeout: 30000,
            maxBuffer: 512 * 1024,
            env: {
              ...process.env,
              HOME: WORKSPACE_ROOT,
              PYTHONUNBUFFERED: '1',
            },
          });
          return {
            exitCode: 0,
            stdout: redactSecrets(stdout.slice(0, 8000)),
            stderr: redactSecrets(stderr.slice(0, 4000)),
          };
        } catch (err: unknown) {
          const e = err as { code?: number; stdout?: string; stderr?: string; message?: string };
          return {
            exitCode: typeof e.code === 'number' ? e.code : 1,
            stdout: redactSecrets((e.stdout || '').slice(0, 6000)),
            stderr: redactSecrets((e.stderr || e.message || 'Command failed').slice(0, 4000)),
          };
        }
      }

      case 'install_dependency': {
        const ecosystem = String(args.ecosystem || 'pip').toLowerCase();
        const packages = Array.isArray(args.packages) ? args.packages.map(String).filter((p) => /^[a-zA-Z0-9_.\-\[\]>=<]+$/.test(p)) : [];
        const cwdRel = String(args.cwd || '.');
        const cwd = resolveInsideRoot(WORKSPACE_ROOT, cwdRel);
        if (packages.length === 0) return { error: 'No valid package names provided.' };

        if (params.requireApproval) {
          const ok = await requestApproval(
            `Install ${ecosystem} dependencies`,
            `Directory: ${cwdRel}\nPackages: ${packages.join(', ')}`,
          );
          if (!ok) return { rejected: true, reason: 'User rejected dependency installation.' };
        }

        if (ecosystem === 'npm') {
          try {
            const { stdout, stderr } = await execFileAsync('npm', ['install', '--no-audit', '--no-fund', ...packages], {
              cwd,
              timeout: 45000,
            });
            return { ok: true, ecosystem: 'npm', stdout: redactSecrets(stdout.slice(0, 4000)), stderr: redactSecrets(stderr.slice(0, 2000)) };
          } catch (err: unknown) {
            const e = err as { message?: string; stderr?: string };
            return { ok: false, ecosystem: 'npm', error: redactSecrets(e.stderr || e.message || 'npm install failed') };
          }
        }

        // Python pip check
        try {
          const { stdout, stderr } = await execFileAsync('python3', ['-m', 'pip', 'install', ...packages], {
            cwd,
            timeout: 45000,
          });
          return { ok: true, ecosystem: 'pip', stdout: redactSecrets(stdout.slice(0, 4000)), stderr: redactSecrets(stderr.slice(0, 2000)) };
        } catch (err: unknown) {
          const e = err as { message?: string; stderr?: string };
          return {
            ok: false,
            ecosystem: 'pip',
            pipUnavailable: true,
            error: redactSecrets(e.stderr || e.message || 'pip is not installed in this runtime.'),
            hint: 'Keep requirements.txt accurate for Android/Termux, and use Python 3 standard library (urllib.request, json, asyncio, unittest) so the project runs cleanly in this container without external pip wheels.',
          };
        }
      }

      case 'run_tests': {
        const rel = String(args.projectPath || '.');
        const projDir = resolveInsideRoot(WORKSPACE_ROOT, rel);
        if (!fs.existsSync(projDir)) return { passed: false, error: `Project directory not found: ${rel}` };

        const runtime = String(args.runtime || '').toLowerCase();
        const hasPy = fs.readdirSync(projDir).some((f) => f.endsWith('.py'));
        const usePython = runtime === 'python' || (!runtime && hasPy);

        if (usePython) {
          const pyFiles: string[] = [];
          const collectPy = (d: string) => {
            for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
              if (ent.name === '__pycache__' || ent.name === '.venv') continue;
              const p = path.join(d, ent.name);
              if (ent.isDirectory()) collectPy(p);
              else if (ent.isFile() && ent.name.endsWith('.py')) pyFiles.push(path.relative(projDir, p));
            }
          };
          collectPy(projDir);
          if (pyFiles.length === 0) return { passed: false, error: 'No Python files found to test.' };

          try {
            await execFileAsync('python3', ['-m', 'py_compile', ...pyFiles], { cwd: projDir, timeout: 15000 });
          } catch (err: unknown) {
            const e = err as { stderr?: string; message?: string };
            const details = redactSecrets(e.stderr || e.message || 'Syntax check failed');
            params.emit({ type: 'test_result', passed: false, details });
            return { passed: false, stage: 'syntax', error: details };
          }

          // Run unittest discovery if tests exist
          try {
            const { stdout, stderr } = await execFileAsync(
              'python3',
              ['-m', 'unittest', 'discover', '-s', '.', '-p', 'test_*.py', '-v'],
              { cwd: projDir, timeout: 25000 },
            );
            const combined = redactSecrets(`${stdout}\n${stderr}`.trim());
            params.emit({ type: 'test_result', passed: true, details: `py_compile (${pyFiles.length} files) + unittest passed.\n${combined}` });
            return { passed: true, stage: 'unittest', filesChecked: pyFiles.length, output: combined };
          } catch (err: unknown) {
            const e = err as { stdout?: string; stderr?: string; message?: string };
            const combined = redactSecrets(`${e.stdout || ''}\n${e.stderr || e.message || ''}`.trim());
            params.emit({ type: 'test_result', passed: false, details: combined });
            return { passed: false, stage: 'unittest', filesChecked: pyFiles.length, output: combined };
          }
        }

        // Node syntax / npm test
        const jsFiles = fs.readdirSync(projDir).filter((f) => f.endsWith('.js') || f.endsWith('.mjs'));
        for (const jf of jsFiles) {
          await execFileAsync('node', ['--check', jf], { cwd: projDir, timeout: 10000 });
        }
        const pkgPath = path.join(projDir, 'package.json');
        if (fs.existsSync(pkgPath)) {
          try {
            const { stdout, stderr } = await execFileAsync('npm', ['test'], { cwd: projDir, timeout: 25000 });
            const out = redactSecrets(`${stdout}\n${stderr}`.trim());
            params.emit({ type: 'test_result', passed: true, details: out });
            return { passed: true, output: out };
          } catch (err: unknown) {
            const e = err as { stdout?: string; stderr?: string; message?: string };
            const out = redactSecrets(`${e.stdout || ''}\n${e.stderr || e.message || ''}`.trim());
            params.emit({ type: 'test_result', passed: false, details: out });
            return { passed: false, output: out };
          }
        }
        params.emit({ type: 'test_result', passed: true, details: `node --check passed (${jsFiles.length} files)` });
        return { passed: true, filesChecked: jsFiles.length };
      }

      case 'inspect_error': {
        const rel = String(args.filePath || '');
        const full = resolveInsideRoot(WORKSPACE_ROOT, rel);
        if (!fs.existsSync(full)) return { error: `File not found: ${rel}` };
        const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
        const targetLine = Number(args.line || 1);
        const start = Math.max(0, targetLine - 15);
        const end = Math.min(lines.length, targetLine + 15);
        const snippet = lines.slice(start, end).map((l, idx) => `${start + idx + 1}: ${l}`).join('\n');
        return { filePath: rel, snippet: redactSecrets(snippet), errorText: redactSecrets(String(args.errorText || '')) };
      }

      case 'browser_search': {
        const query = String(args.query || '').trim();
        if (!query) return { error: 'Empty search query' };
        const ai = getAI();
        const res = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: `Provide concise technical documentation summary and official references for: ${query}`,
          config: {
            tools: [{ googleSearch: {} }],
          },
        });
        const chunks = res.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
        return {
          summary: redactSecrets(res.text || ''),
          sources: chunks.slice(0, 6),
        };
      }

      case 'browser_open': {
        const url = String(args.url || '').trim();
        const page = await safeFetchUrl(url);
        openWebPages.set(page.url, page.text);
        return { url: page.url, status: page.status, contentType: page.contentType, length: page.text.length };
      }

      case 'browser_read': {
        const url = String(args.url || '').trim();
        if (openWebPages.has(url)) {
          return { url, text: openWebPages.get(url) };
        }
        const page = await safeFetchUrl(url);
        openWebPages.set(page.url, page.text);
        return { url: page.url, text: page.text };
      }

      case 'start_project': {
        const info = startManagedProject({
          name: String(args.name || 'Project'),
          command: String(args.command || ''),
          cwd: String(args.cwd || '.'),
        });
        return { started: true, process: info };
      }

      case 'stop_project': {
        const info = stopManagedProject(String(args.processId || ''));
        return { stopped: true, process: info };
      }

      default:
        return { error: `Unknown tool: ${name}` };
    }
  };

  const ai = getAI();
  const langNote = params.language === 'bn'
    ? 'Respond to the user in clear Bengali with technical identifiers in English.'
    : 'Respond concisely in clear English (or Bengali if the user writes in Bengali).';

  const systemInstruction = `You are ARIAN AI, an autonomous senior software engineer integrated into ARIAN TERMINAL.
You work inside the real Linux workspace root (${WORKSPACE_ROOT}).
Current selected project path: ${params.projectPath || '.'}.
${langNote}

CRITICAL ENGINEERING RULES:
1. Never simulate terminal execution or fabricate test results. Use the real tools (list_files, create_directory, create_file, edit_file, run_terminal_command, run_tests, start_project).
2. Security & Token Management:
   - NEVER hardcode API keys, Telegram bot tokens, or secrets in any source file.
   - Read secrets strictly from environment variables (e.g. os.environ.get("TELEGRAM_BOT_TOKEN")).
   - Never print or log secret values.
3. Telegram Bot Projects:
   - When asked to create a Telegram bot, build a clean modular project structure (e.g. telegram-bot/bot.py, config.py, handlers/start.py, handlers/help.py, handlers/admin.py, tests/test_config.py, requirements.txt, .env.example, .gitignore, README.md).
   - IMPORTANT: In this Linux container, pip may not be preinstalled. Write bot.py and handlers so they use python-telegram-bot if available OR fall back seamlessly to a built-in pure Python 3 asyncio/urllib.request Telegram Bot API long-polling client so the bot AND unit tests run immediately with zero missing wheel errors! Still include python-telegram-bot>=21.0 in requirements.txt for full Android/Termux compatibility.
   - Include /start, /help, automatic replies, admin commands (/status, /broadcast or /stats with ADMIN_IDS support), logging (never logging tokens), and graceful SIGTERM/SIGINT shutdown.
   - Always include comprehensive unit tests in tests/test_config.py and run run_tests to verify syntax (py_compile) and unit tests actually pass!
   - Do NOT call start_project for a Telegram bot unless the user asks to launch it or confirms a token is configured in the Vault (otherwise remind the user to store TELEGRAM_BOT_TOKEN in the Secure Token Vault and click Start Bot).
4. Always observe -> plan -> execute -> test -> inspect/fix -> report strictly what succeeded or failed.`;

  const contents: Content[] = [
    {
      role: 'user',
      parts: [{ text: params.prompt }],
    },
  ];

  params.emit({ type: 'status', message: 'Planning workflow with Gemini 4 Hydrogen...' });

  try {
    for (let step = 0; step < 14; step++) {
      if (controller.signal.aborted) {
        params.emit({ type: 'error', message: 'Agent execution stopped by user.' });
        return;
      }

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents,
        config: {
          systemInstruction,
          tools: [{ functionDeclarations: toolDeclarations }],
        },
      });

      const candidateContent = response.candidates?.[0]?.content;
      if (candidateContent) {
        contents.push(candidateContent);
      }

      const calls = response.functionCalls;
      if (!calls || calls.length === 0) {
        const finalText = redactSecrets(response.text || 'Completed.');
        params.emit({ type: 'done', text: finalText });
        return;
      }

      const responseParts: Array<{ functionResponse: { id?: string; name: string; response: Record<string, unknown> } }> = [];

      for (const call of calls) {
        const toolName = call.name || 'unknown';
        const args = (call.args as Record<string, unknown>) || {};
        params.emit({ type: 'step_start', tool: toolName, args });

        try {
          const result = await executeTool(toolName, args);
          params.emit({ type: 'step_done', tool: toolName, args, result });
          responseParts.push({
            functionResponse: {
              id: call.id,
              name: toolName,
              response: result,
            },
          });
        } catch (err) {
          const msg = redactSecrets(err instanceof Error ? err.message : String(err));
          params.emit({ type: 'step_error', tool: toolName, message: msg });
          responseParts.push({
            functionResponse: {
              id: call.id,
              name: toolName,
              response: { error: msg },
            },
          });
        }
      }

      contents.push({
        role: 'user',
        parts: responseParts,
      });
    }

    params.emit({ type: 'done', text: 'Reached maximum autonomous steps (14). Review workspace files and test output above.' });
  } catch (err) {
    const msg = redactSecrets(err instanceof Error ? err.message : String(err));
    params.emit({ type: 'error', message: msg });
  } finally {
    activeRuns.delete(params.runId);
  }
}

export async function explainWithArianAI(params: {
  input: string;
  mode: 'command' | 'error' | 'code';
  language: 'en' | 'bn';
}): Promise<string> {
  const ai = getAI();
  const safeInput = redactSecrets(params.input.slice(0, 8000));
  const langPrompt =
    params.language === 'bn'
      ? 'Explain clearly in Bengali (বাংলা) with Linux commands and technical terms kept in English.'
      : 'Explain clearly and concisely in English.';

  const res = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: `Mode: ${params.mode}\n${langPrompt}\n\nSafety rules:\n- Never auto-execute commands.\n- Explicitly warn if any suggested command is destructive (e.g., rm -rf, chmod, overwriting files).\n- Provide clear troubleshooting steps or suggested safe commands.\n\nInput:\n${safeInput}`,
    config: {
      systemInstruction: 'You are the ARIAN TERMINAL Assistant. Be concise, accurate, and Linux/Android-aware.',
    },
  });

  return redactSecrets(res.text || 'No explanation generated.');
}
