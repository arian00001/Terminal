import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_ROOT, ensureRuntimeDirs } from './paths.ts';

interface VaultEntry {
  iv: string;
  tag: string;
  ciphertext: string;
  updatedAt: string;
}

type VaultDisk = Record<string, VaultEntry>;

export interface MaskedSecret {
  name: string;
  maskedPreview: string;
  length: number;
  updatedAt: string;
}

const VAULT_FILE = path.join(DATA_ROOT, 'vault.enc.json');
const KEY_FILE = path.join(DATA_ROOT, '.vault.key');

let cachedKey: Buffer | null = null;

function getMasterKey(): Buffer {
  if (cachedKey) return cachedKey;
  ensureRuntimeDirs();

  const envSecret = process.env.SESSION_SECRET || process.env.ARIAN_VAULT_KEY;
  if (envSecret && envSecret.trim().length > 0) {
    cachedKey = crypto.scryptSync(envSecret, 'arian-terminal-vault-v1', 32);
    return cachedKey;
  }

  if (fs.existsSync(KEY_FILE)) {
    const raw = fs.readFileSync(KEY_FILE, 'utf8').trim();
    if (/^[0-9a-f]{64}$/i.test(raw)) {
      cachedKey = Buffer.from(raw, 'hex');
      return cachedKey;
    }
  }

  const generated = crypto.randomBytes(32);
  fs.writeFileSync(KEY_FILE, generated.toString('hex'), { mode: 0o600 });
  cachedKey = generated;
  return cachedKey;
}

function readDiskVault(): VaultDisk {
  ensureRuntimeDirs();
  if (!fs.existsSync(VAULT_FILE)) return {};
  try {
    const raw = fs.readFileSync(VAULT_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

function writeDiskVault(vault: VaultDisk): void {
  ensureRuntimeDirs();
  fs.writeFileSync(VAULT_FILE, JSON.stringify(vault, null, 2), { mode: 0o600 });
}

function encryptSecret(plaintext: string): VaultEntry {
  const key = getMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
    updatedAt: new Date().toISOString(),
  };
}

function decryptSecret(entry: VaultEntry): string {
  const key = getMasterKey();
  const iv = Buffer.from(entry.iv, 'base64');
  const tag = Buffer.from(entry.tag, 'base64');
  const ciphertext = Buffer.from(entry.ciphertext, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plain.toString('utf8');
}

export function maskValue(val: string): string {
  if (!val) return '••••';
  if (val.length <= 8) return '••••••••';
  return `${val.slice(0, 4)}••••••••${val.slice(-4)}`;
}

export function setVaultSecret(name: string, value: string): MaskedSecret {
  const cleanName = name.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(cleanName)) {
    throw new Error('Secret name must be uppercase letters, numbers, and underscores (e.g. TELEGRAM_BOT_TOKEN).');
  }
  if (!value || value.trim().length === 0) {
    throw new Error('Secret value cannot be empty.');
  }
  const cleanValue = value.trim();
  const vault = readDiskVault();
  const entry = encryptSecret(cleanValue);
  vault[cleanName] = entry;
  writeDiskVault(vault);
  return {
    name: cleanName,
    maskedPreview: maskValue(cleanValue),
    length: cleanValue.length,
    updatedAt: entry.updatedAt,
  };
}

export function deleteVaultSecret(name: string): boolean {
  const cleanName = name.trim().toUpperCase();
  const vault = readDiskVault();
  if (!(cleanName in vault)) return false;
  delete vault[cleanName];
  writeDiskVault(vault);
  return true;
}

export function listVaultSecrets(): MaskedSecret[] {
  const vault = readDiskVault();
  const result: MaskedSecret[] = [];
  for (const [name, entry] of Object.entries(vault)) {
    try {
      const plain = decryptSecret(entry);
      result.push({
        name,
        maskedPreview: maskValue(plain),
        length: plain.length,
        updatedAt: entry.updatedAt,
      });
    } catch {
      result.push({
        name,
        maskedPreview: '[ENCRYPTED]',
        length: 0,
        updatedAt: entry.updatedAt,
      });
    }
  }
  return result.sort((a, b) => a.name.localeCompare(b.name));
}

export function getAllVaultPlaintextForInjection(): Record<string, string> {
  const vault = readDiskVault();
  const envMap: Record<string, string> = {};
  for (const [name, entry] of Object.entries(vault)) {
    try {
      envMap[name] = decryptSecret(entry);
    } catch {
      // skip unreadable entries
    }
  }
  return envMap;
}

export function redactSecrets(input: string): string {
  if (!input) return input;
  let output = input;
  const secrets = getAllVaultPlaintextForInjection();
  for (const [name, val] of Object.entries(secrets)) {
    if (val && val.length >= 6) {
      output = output.split(val).join(`[REDACTED:${name}]`);
    }
  }
  // Also scrub common Telegram bot token patterns if accidentally echoed
  output = output.replace(/\b\d{8,12}:[A-Za-z0-9_-]{30,}\b/g, '[REDACTED:TELEGRAM_TOKEN]');
  return output;
}
