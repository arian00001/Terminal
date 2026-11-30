import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { DATA_ROOT, ensureRuntimeDirs } from './paths.ts';

const execFileAsync = promisify(execFile);

const SIGNING_DIR = path.join(DATA_ROOT, 'signing');
const KEYSTORE_PATH = path.join(SIGNING_DIR, 'arian-release.jks');
const META_PATH = path.join(SIGNING_DIR, 'signing-meta.json');

export interface SigningKeyMeta {
  alias: string;
  password: string;
  subject: string;
  validDays: number;
  fingerprintSha256: string;
  fingerprintSha1: string;
  createdAt: string;
  format: string;
}

export interface PublicSigningKeyInfo {
  exists: boolean;
  alias: string;
  subject: string;
  validDays: number;
  fingerprintSha256: string;
  fingerprintSha1: string;
  createdAt: string;
  format: string;
  sizeBytes: number;
}

async function generateNewSigningKey(): Promise<SigningKeyMeta> {
  ensureRuntimeDirs();
  fs.mkdirSync(SIGNING_DIR, { recursive: true, mode: 0o700 });

  const alias = 'arian';
  const password = crypto.randomBytes(18).toString('base64url');
  const subject = '/CN=ARIAN TERMINAL/O=ARIAN/C=BD';
  const validDays = 10000;

  const tmpKey = path.join(SIGNING_DIR, '.tmp-key.pem');
  const tmpCert = path.join(SIGNING_DIR, '.tmp-cert.pem');
  const tmpPass = path.join(SIGNING_DIR, '.tmp-pass.txt');

  try {
    fs.writeFileSync(tmpPass, password, { mode: 0o600 });

    await execFileAsync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        tmpKey,
        '-out',
        tmpCert,
        '-days',
        String(validDays),
        '-subj',
        subject,
      ],
      { timeout: 15000 },
    );

    await execFileAsync(
      'openssl',
      [
        'pkcs12',
        '-export',
        '-in',
        tmpCert,
        '-inkey',
        tmpKey,
        '-out',
        KEYSTORE_PATH,
        '-name',
        alias,
        '-passout',
        `file:${tmpPass}`,
      ],
      { timeout: 15000 },
    );
    fs.chmodSync(KEYSTORE_PATH, 0o600);

    const { stdout: fp256Out } = await execFileAsync(
      'openssl',
      ['x509', '-in', tmpCert, '-noout', '-fingerprint', '-sha256'],
      { timeout: 5000 },
    );
    const { stdout: fp1Out } = await execFileAsync(
      'openssl',
      ['x509', '-in', tmpCert, '-noout', '-fingerprint', '-sha1'],
      { timeout: 5000 },
    );

    const meta: SigningKeyMeta = {
      alias,
      password,
      subject: 'CN=ARIAN TERMINAL, O=ARIAN, C=BD',
      validDays,
      fingerprintSha256: fp256Out.replace(/^.*=/, '').trim(),
      fingerprintSha1: fp1Out.replace(/^.*=/, '').trim(),
      createdAt: new Date().toISOString(),
      format: 'PKCS12 (.jks compatible with Gradle & apksigner)',
    };

    fs.writeFileSync(META_PATH, JSON.stringify(meta, null, 2), { mode: 0o600 });
    return meta;
  } finally {
    for (const f of [tmpKey, tmpCert, tmpPass]) {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
  }
}

export async function ensureSigningKey(forceRegenerate = false): Promise<SigningKeyMeta> {
  if (!forceRegenerate && fs.existsSync(KEYSTORE_PATH) && fs.existsSync(META_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(META_PATH, 'utf8')) as SigningKeyMeta;
      if (parsed.alias && parsed.password && parsed.fingerprintSha256) {
        return parsed;
      }
    } catch {
      // regenerate below
    }
  }
  return generateNewSigningKey();
}

export async function getPublicSigningKeyInfo(): Promise<PublicSigningKeyInfo> {
  const meta = await ensureSigningKey(false);
  const stat = fs.statSync(KEYSTORE_PATH);
  return {
    exists: true,
    alias: meta.alias,
    subject: meta.subject,
    validDays: meta.validDays,
    fingerprintSha256: meta.fingerprintSha256,
    fingerprintSha1: meta.fingerprintSha1,
    createdAt: meta.createdAt,
    format: meta.format,
    sizeBytes: stat.size,
  };
}

export async function getSigningSecretsBundle(): Promise<{
  KEYSTORE_BASE64: string;
  KEYSTORE_PASSWORD: string;
  KEY_ALIAS: string;
  KEY_PASSWORD: string;
  fingerprintSha256: string;
}> {
  const meta = await ensureSigningKey(false);
  const keystoreBuf = fs.readFileSync(KEYSTORE_PATH);
  return {
    KEYSTORE_BASE64: keystoreBuf.toString('base64'),
    KEYSTORE_PASSWORD: meta.password,
    KEY_ALIAS: meta.alias,
    KEY_PASSWORD: meta.password,
    fingerprintSha256: meta.fingerprintSha256,
  };
}

export async function getKeystoreFileBuffer(): Promise<Buffer> {
  await ensureSigningKey(false);
  return fs.readFileSync(KEYSTORE_PATH);
}
