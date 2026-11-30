import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { WORKSPACE_ROOT, resolveInsideRoot } from './paths.ts';
import { getAllVaultPlaintextForInjection, redactSecrets } from './vault.ts';

export interface ManagedProcessInfo {
  id: string;
  name: string;
  command: string;
  cwd: string;
  pid: number | null;
  status: 'running' | 'stopped' | 'error';
  startedAt: string;
  stoppedAt: string | null;
  exitCode: number | null;
  logCount: number;
}

interface InternalProcess {
  info: ManagedProcessInfo;
  child: ChildProcessWithoutNullStreams | null;
  logs: string[];
  args: string[];
  bin: string;
}

const processes = new Map<string, InternalProcess>();
const MAX_LOG_LINES = 400;

function appendLog(proc: InternalProcess, prefix: string, chunk: Buffer): void {
  const text = redactSecrets(chunk.toString('utf8'));
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    if (line.length === 0) continue;
    const stamped = `[${new Date().toISOString().slice(11, 19)}] ${prefix}${line}`;
    proc.logs.push(stamped);
    if (proc.logs.length > MAX_LOG_LINES) {
      proc.logs.shift();
    }
  }
  proc.info.logCount = proc.logs.length;
}

function parseCommandArgs(command: string): { bin: string; args: string[] } {
  const parts = command.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [];
  const cleaned = parts.map((p) => p.replace(/^['"]|['"]$/g, ''));
  if (cleaned.length === 0) {
    throw new Error('Command cannot be empty.');
  }
  const allowedBins = new Set(['python3', 'python', 'node', 'npm', 'npx', 'bash', 'sh']);
  const bin = path.basename(cleaned[0]);
  if (!allowedBins.has(bin)) {
    throw new Error(`Unsupported executable "${bin}". Allowed project runners: python3, node, npm, bash.`);
  }
  return { bin: cleaned[0], args: cleaned.slice(1) };
}

function spawnManaged(proc: InternalProcess): void {
  const vaultEnv = getAllVaultPlaintextForInjection();
  const child = spawn(proc.bin, proc.args, {
    cwd: proc.info.cwd,
    env: {
      ...process.env,
      ...vaultEnv,
      PYTHONUNBUFFERED: '1',
      ARIAN_MANAGED_PROCESS: proc.info.id,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  proc.child = child;
  proc.info.pid = child.pid ?? null;
  proc.info.status = 'running';
  proc.info.startedAt = new Date().toISOString();
  proc.info.stoppedAt = null;
  proc.info.exitCode = null;

  appendLog(proc, '[SYSTEM] ', Buffer.from(`Started ${proc.info.command} (PID ${child.pid ?? 'unknown'}) with encrypted vault environment injection.`));

  child.stdout.on('data', (d: Buffer) => appendLog(proc, '', d));
  child.stderr.on('data', (d: Buffer) => appendLog(proc, '[ERR] ', d));

  child.on('error', (err) => {
    proc.info.status = 'error';
    proc.info.stoppedAt = new Date().toISOString();
    appendLog(proc, '[ERR] ', Buffer.from(err.message));
  });

  child.on('exit', (code) => {
    proc.child = null;
    proc.info.pid = null;
    proc.info.exitCode = code;
    proc.info.stoppedAt = new Date().toISOString();
    proc.info.status = code === 0 || code === null ? 'stopped' : 'error';
    appendLog(proc, '[SYSTEM] ', Buffer.from(`Process exited with code ${code ?? 'signal'}.`));
  });
}

export function startManagedProject(params: {
  name: string;
  command: string;
  cwd?: string;
}): ManagedProcessInfo {
  const safeCwd = resolveInsideRoot(WORKSPACE_ROOT, params.cwd || '.');
  if (!fs.existsSync(safeCwd) || !fs.statSync(safeCwd).isDirectory()) {
    throw new Error(`Working directory does not exist: ${params.cwd || '.'}`);
  }
  const { bin, args } = parseCommandArgs(params.command.trim());

  // Stop existing process with same name/cwd if running
  for (const existing of processes.values()) {
    if (existing.info.name === params.name && existing.info.status === 'running') {
      stopManagedProject(existing.info.id);
    }
  }

  const id = crypto.randomUUID().slice(0, 8);
  const proc: InternalProcess = {
    info: {
      id,
      name: params.name.trim().slice(0, 64) || 'Project',
      command: params.command.trim(),
      cwd: safeCwd,
      pid: null,
      status: 'stopped',
      startedAt: new Date().toISOString(),
      stoppedAt: null,
      exitCode: null,
      logCount: 0,
    },
    child: null,
    logs: [],
    bin,
    args,
  };
  processes.set(id, proc);
  spawnManaged(proc);
  return { ...proc.info };
}

export function stopManagedProject(id: string): ManagedProcessInfo {
  const proc = processes.get(id);
  if (!proc) throw new Error(`Process ${id} not found`);
  if (proc.child && proc.info.status === 'running') {
    proc.child.kill('SIGTERM');
    setTimeout(() => {
      if (proc.child && !proc.child.killed) {
        proc.child.kill('SIGKILL');
      }
    }, 1500);
    proc.info.status = 'stopped';
    proc.info.stoppedAt = new Date().toISOString();
  }
  return { ...proc.info };
}

export function restartManagedProject(id: string): ManagedProcessInfo {
  const proc = processes.get(id);
  if (!proc) throw new Error(`Process ${id} not found`);
  if (proc.child && proc.info.status === 'running') {
    proc.child.kill('SIGTERM');
  }
  setTimeout(() => {
    spawnManaged(proc);
  }, 250);
  return { ...proc.info };
}

export function listManagedProcesses(): ManagedProcessInfo[] {
  return Array.from(processes.values()).map((p) => ({
    ...p.info,
    cwd: path.relative(WORKSPACE_ROOT, p.info.cwd) || '.',
  }));
}

export function getManagedProcessLogs(id: string): string[] {
  const proc = processes.get(id);
  if (!proc) throw new Error(`Process ${id} not found`);
  return [...proc.logs];
}

export async function verifyTelegramTokenConnection(): Promise<{
  ok: boolean;
  username?: string;
  firstName?: string;
  botId?: number;
  error?: string;
}> {
  const vault = getAllVaultPlaintextForInjection();
  const token = vault.TELEGRAM_BOT_TOKEN;
  if (!token) {
    return { ok: false, error: 'No TELEGRAM_BOT_TOKEN found in the encrypted Vault.' };
  }
  try {
    const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/getMe`, {
      method: 'GET',
      signal: AbortSignal.timeout(8000),
    });
    const data = (await res.json()) as {
      ok?: boolean;
      description?: string;
      result?: { id?: number; username?: string; first_name?: string };
    };
    if (!data.ok || !data.result) {
      return { ok: false, error: redactSecrets(data.description || `Telegram API returned HTTP ${res.status}`) };
    }
    return {
      ok: true,
      botId: data.result.id,
      username: data.result.username,
      firstName: data.result.first_name,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Network error connecting to api.telegram.org';
    return { ok: false, error: redactSecrets(msg) };
  }
}
