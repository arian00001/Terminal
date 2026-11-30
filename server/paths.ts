import fs from 'node:fs';
import path from 'node:path';

export const APPLET_ROOT = process.cwd();
export const WORKSPACE_ROOT = path.resolve(APPLET_ROOT, 'workspace');
export const ANDROID_ROOT = path.resolve(APPLET_ROOT, 'arian-terminal-android', 'termux-app-master');
export const DATA_ROOT = path.resolve(APPLET_ROOT, '.arian-data');
export const BACKUPS_ROOT = path.resolve(DATA_ROOT, 'file-backups');

export function ensureRuntimeDirs(): void {
  fs.mkdirSync(WORKSPACE_ROOT, { recursive: true });
  fs.mkdirSync(DATA_ROOT, { recursive: true });
  fs.mkdirSync(BACKUPS_ROOT, { recursive: true });
}

export function resolveInsideRoot(baseDir: string, targetPath = '.'): string {
  const normalizedBase = path.resolve(baseDir);
  const cleaned = targetPath.trim() === '' || targetPath === '/' ? '.' : targetPath.replace(/^\/+/, '');
  const resolved = path.resolve(normalizedBase, cleaned);
  if (resolved !== normalizedBase && !resolved.startsWith(normalizedBase + path.sep)) {
    throw new Error(`Access denied: path escapes root (${targetPath})`);
  }
  return resolved;
}

export function toRelativePath(baseDir: string, fullPath: string): string {
  const rel = path.relative(path.resolve(baseDir), path.resolve(fullPath));
  return rel === '' ? '.' : rel.replace(/\\/g, '/');
}
