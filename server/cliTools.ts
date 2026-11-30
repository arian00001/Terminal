import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { DATA_ROOT, WORKSPACE_ROOT, ensureRuntimeDirs } from './paths.ts';
import { listVaultSecrets } from './vault.ts';

const execFileAsync = promisify(execFile);

export const CLI_TOOLS_DIR = path.join(DATA_ROOT, 'cli-tools');
export const CLI_TOOLS_BIN = path.join(CLI_TOOLS_DIR, 'node_modules', '.bin');

export interface CliToolStatus {
  id: 'codex' | 'claude';
  name: string;
  pkg: string;
  command: string;
  loginCommand: string;
  installed: boolean;
  version: string;
  authConfigured: boolean;
  authHint: string;
}

let installInFlight: Promise<void> | null = null;

async function readBinaryVersion(binName: string): Promise<{ installed: boolean; version: string }> {
  const binPath = path.join(CLI_TOOLS_BIN, binName);
  if (!fs.existsSync(binPath)) {
    return { installed: false, version: 'not installed' };
  }
  try {
    const { stdout, stderr } = await execFileAsync(binPath, ['--version'], {
      timeout: 5000,
      env: { ...process.env, HOME: WORKSPACE_ROOT },
    });
    const line = (stdout || stderr).trim().split('\n')[0] || 'installed';
    return { installed: true, version: line };
  } catch {
    return { installed: true, version: 'installed' };
  }
}

export async function getCliToolsStatus(): Promise<{
  tools: CliToolStatus[];
  installing: boolean;
  binDir: string;
}> {
  ensureRuntimeDirs();
  const vaultKeys = new Set(listVaultSecrets().map((s) => s.name));

  const [codexVer, claudeVer] = await Promise.all([
    readBinaryVersion('codex'),
    readBinaryVersion('claude'),
  ]);

  const codexAuthFile =
    fs.existsSync(path.join(WORKSPACE_ROOT, '.codex', 'auth.json')) ||
    fs.existsSync(path.join(os.homedir(), '.codex', 'auth.json'));
  const claudeAuthFile =
    fs.existsSync(path.join(WORKSPACE_ROOT, '.claude', '.credentials.json')) ||
    fs.existsSync(path.join(WORKSPACE_ROOT, '.claude.json')) ||
    fs.existsSync(path.join(os.homedir(), '.claude.json'));

  const codexAuth = Boolean(codexAuthFile || vaultKeys.has('OPENAI_API_KEY') || process.env.OPENAI_API_KEY);
  const claudeAuth = Boolean(claudeAuthFile || vaultKeys.has('ANTHROPIC_API_KEY') || process.env.ANTHROPIC_API_KEY);

  return {
    installing: Boolean(installInFlight),
    binDir: CLI_TOOLS_BIN,
    tools: [
      {
        id: 'codex',
        name: 'OpenAI Codex CLI',
        pkg: '@openai/codex',
        command: 'codex',
        loginCommand: 'codex login',
        installed: codexVer.installed,
        version: codexVer.version,
        authConfigured: codexAuth,
        authHint: 'Run "codex login" in terminal to sign in with ChatGPT / OpenAI, or store OPENAI_API_KEY in Vault.',
      },
      {
        id: 'claude',
        name: 'Claude Code CLI',
        pkg: '@anthropic-ai/claude-code',
        command: 'claude',
        loginCommand: 'claude',
        installed: claudeVer.installed,
        version: claudeVer.version,
        authConfigured: claudeAuth,
        authHint: 'Run "claude" in terminal to complete Anthropic login/sign up, or store ANTHROPIC_API_KEY in Vault.',
      },
    ],
  };
}

export async function ensureCliToolsInstalled(): Promise<void> {
  if (installInFlight) return installInFlight;
  const codexBin = path.join(CLI_TOOLS_BIN, 'codex');
  const claudeBin = path.join(CLI_TOOLS_BIN, 'claude');
  if (fs.existsSync(codexBin) && fs.existsSync(claudeBin)) {
    return;
  }

  installInFlight = (async () => {
    try {
      ensureRuntimeDirs();
      fs.mkdirSync(CLI_TOOLS_DIR, { recursive: true });
      await execFileAsync(
        'npm',
        ['install', '--prefix', CLI_TOOLS_DIR, '--no-audit', '--no-fund', '@openai/codex', '@anthropic-ai/claude-code'],
        { timeout: 120000 },
      );
    } finally {
      installInFlight = null;
    }
  })();

  return installInFlight;
}
