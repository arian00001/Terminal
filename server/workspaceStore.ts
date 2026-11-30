import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { DATA_ROOT, WORKSPACE_ROOT, ensureRuntimeDirs, resolveInsideRoot } from './paths.ts';

export interface WorkspaceSnapshot {
  id: string;
  name: string;
  cwd: string;
  projectPath: string;
  history: string[];
  settings: {
    fontSize: number;
    extraKeysOrder?: string[];
  };
  savedAt: string;
}

const SNAPSHOTS_FILE = path.join(DATA_ROOT, 'workspaces.json');

const SECRET_LINE_PATTERN = /(TOKEN|SECRET|PASSWORD|PRIVATE_KEY|API_KEY|BOT_TOKEN|BEGIN\s+.*PRIVATE\s+KEY)/i;

export function filterSafeHistory(lines: string[]): string[] {
  return lines
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !SECRET_LINE_PATTERN.test(l))
    .slice(-150);
}

export function listSnapshots(): WorkspaceSnapshot[] {
  ensureRuntimeDirs();
  if (!fs.existsSync(SNAPSHOTS_FILE)) return [];
  try {
    const raw = fs.readFileSync(SNAPSHOTS_FILE, 'utf8');
    const data = JSON.parse(raw);
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function writeSnapshots(list: WorkspaceSnapshot[]): void {
  ensureRuntimeDirs();
  fs.writeFileSync(SNAPSHOTS_FILE, JSON.stringify(list, null, 2));
}

export function saveSnapshot(input: {
  id?: string;
  name: string;
  cwd: string;
  projectPath?: string;
  history?: string[];
  settings?: { fontSize: number; extraKeysOrder?: string[] };
}): WorkspaceSnapshot {
  const snapshots = listSnapshots();
  const safeCwd = resolveInsideRoot(WORKSPACE_ROOT, input.cwd || '.');
  const safeProj = input.projectPath ? resolveInsideRoot(WORKSPACE_ROOT, input.projectPath) : safeCwd;
  const relCwd = path.relative(WORKSPACE_ROOT, safeCwd) || '.';
  const relProj = path.relative(WORKSPACE_ROOT, safeProj) || '.';

  const snap: WorkspaceSnapshot = {
    id: input.id || crypto.randomUUID(),
    name: (input.name || 'Workspace').trim().slice(0, 80),
    cwd: relCwd,
    projectPath: relProj,
    history: filterSafeHistory(input.history || []),
    settings: {
      fontSize: typeof input.settings?.fontSize === 'number' ? input.settings.fontSize : 14,
      extraKeysOrder: input.settings?.extraKeysOrder,
    },
    savedAt: new Date().toISOString(),
  };

  const idx = snapshots.findIndex((s) => s.id === snap.id);
  if (idx >= 0) {
    snapshots[idx] = snap;
  } else {
    snapshots.unshift(snap);
  }
  writeSnapshots(snapshots);
  return snap;
}

export function deleteSnapshot(id: string): boolean {
  const snapshots = listSnapshots();
  const next = snapshots.filter((s) => s.id !== id);
  if (next.length === snapshots.length) return false;
  writeSnapshots(next);
  return true;
}

const EXCLUDED_FILES = new Set(['.env', '.vault.key', 'vault.enc.json']);
const EXCLUDED_DIRS = new Set(['node_modules', '.git', '__pycache__', '.venv', 'venv', 'dist']);

function collectFilesForBackup(dir: string, base: string, zip: AdmZip, manifestEntries: Array<{ path: string; sha256: string; size: number }>): void {
  if (!fs.existsSync(dir)) return;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (EXCLUDED_FILES.has(entry.name) || entry.name.endsWith('.pem') || entry.name.endsWith('.key')) {
      continue;
    }
    const full = path.join(dir, entry.name);
    const rel = path.relative(base, full).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      if (EXCLUDED_DIRS.has(entry.name)) continue;
      collectFilesForBackup(full, base, zip, manifestEntries);
    } else if (entry.isFile()) {
      const stat = fs.statSync(full);
      if (stat.size > 5 * 1024 * 1024) continue; // skip >5MB binaries
      const buf = fs.readFileSync(full);
      const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
      zip.addFile(`workspace/${rel}`, buf);
      manifestEntries.push({ path: `workspace/${rel}`, sha256, size: buf.length });
    }
  }
}

export function createBackupZipBuffer(options: { includeProjects?: boolean; projectRelPath?: string; preferences?: Record<string, unknown> }): Buffer {
  ensureRuntimeDirs();
  const zip = new AdmZip();
  const snapshots = listSnapshots();
  const manifestEntries: Array<{ path: string; sha256: string; size: number }> = [];

  const configPayload = JSON.stringify(
    {
      version: '1.0.0',
      exportedAt: new Date().toISOString(),
      secretsExcluded: true,
      snapshots,
      preferences: options.preferences || {},
    },
    null,
    2,
  );
  const configBuf = Buffer.from(configPayload, 'utf8');
  zip.addFile('arian-config.json', configBuf);
  manifestEntries.push({
    path: 'arian-config.json',
    sha256: crypto.createHash('sha256').update(configBuf).digest('hex'),
    size: configBuf.length,
  });

  if (options.includeProjects !== false) {
    const rootToBackup = options.projectRelPath
      ? resolveInsideRoot(WORKSPACE_ROOT, options.projectRelPath)
      : WORKSPACE_ROOT;
    collectFilesForBackup(rootToBackup, WORKSPACE_ROOT, zip, manifestEntries);
  }

  const manifest = {
    format: 'arian-terminal-backup-v1',
    createdAt: new Date().toISOString(),
    fileCount: manifestEntries.length,
    files: manifestEntries,
  };
  zip.addFile('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'));
  return zip.toBuffer();
}

export function validateAndRestoreBackupZip(zipBuffer: Buffer, overwriteExisting: boolean): {
  restoredFiles: number;
  skippedFiles: number;
  restoredSnapshots: number;
  warnings: string[];
} {
  ensureRuntimeDirs();
  const zip = new AdmZip(zipBuffer);
  const manifestEntry = zip.getEntry('manifest.json');
  if (!manifestEntry) {
    throw new Error('Invalid backup archive: missing manifest.json');
  }
  const manifest = JSON.parse(manifestEntry.getData().toString('utf8')) as {
    format?: string;
    files?: Array<{ path: string; sha256: string; size: number }>;
  };
  if (manifest.format !== 'arian-terminal-backup-v1' || !Array.isArray(manifest.files)) {
    throw new Error('Unsupported or corrupted backup manifest');
  }

  // Verify SHA-256 integrity of every file in manifest before writing anything
  for (const item of manifest.files) {
    const entry = zip.getEntry(item.path);
    if (!entry) {
      throw new Error(`Backup integrity check failed: missing ${item.path}`);
    }
    const data = entry.getData();
    const actualHash = crypto.createHash('sha256').update(data).digest('hex');
    if (actualHash !== item.sha256) {
      throw new Error(`Backup integrity check failed: checksum mismatch for ${item.path}`);
    }
  }

  let restoredSnapshots = 0;
  let restoredFiles = 0;
  let skippedFiles = 0;
  const warnings: string[] = [];

  const configEntry = zip.getEntry('arian-config.json');
  if (configEntry) {
    const parsed = JSON.parse(configEntry.getData().toString('utf8')) as { snapshots?: WorkspaceSnapshot[] };
    if (Array.isArray(parsed.snapshots)) {
      const existing = listSnapshots();
      const map = new Map(existing.map((s) => [s.id, s]));
      for (const s of parsed.snapshots) {
        if (overwriteExisting || !map.has(s.id)) {
          map.set(s.id, s);
          restoredSnapshots++;
        }
      }
      writeSnapshots(Array.from(map.values()));
    }
  }

  for (const item of manifest.files) {
    if (!item.path.startsWith('workspace/')) continue;
    const rel = item.path.slice('workspace/'.length);
    if (!rel || EXCLUDED_FILES.has(path.basename(rel))) continue;
    const dest = resolveInsideRoot(WORKSPACE_ROOT, rel);
    if (fs.existsSync(dest) && !overwriteExisting) {
      skippedFiles++;
      continue;
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const entry = zip.getEntry(item.path)!;
    fs.writeFileSync(dest, entry.getData());
    restoredFiles++;
  }

  if (skippedFiles > 0) {
    warnings.push(`${skippedFiles} existing file(s) were skipped because overwrite was disabled.`);
  }

  return { restoredFiles, skippedFiles, restoredSnapshots, warnings };
}
