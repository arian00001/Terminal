import {
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileCode,
  Folder,
  KeyRound,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import type { FileEntry } from '../types';

interface Props {
  onToast: (msg: string, tone?: 'info' | 'warn' | 'error') => void;
}

interface PublicSigningKeyInfo {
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

interface SigningSecretsBundle {
  KEYSTORE_BASE64: string;
  KEYSTORE_PASSWORD: string;
  KEY_ALIAS: string;
  KEY_PASSWORD: string;
  fingerprintSha256: string;
}

export const AndroidStudioPanel: React.FC<Props> = ({ onToast }) => {
  const [cwd, setCwd] = useState('.');
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [selectedPath, setSelectedPath] = useState<string>('ARIAN-TERMINAL-SETUP.md');
  const [fileContent, setFileContent] = useState('');
  const [mobileView, setMobileView] = useState<'signing' | 'files' | 'code'>('signing');

  const [signingInfo, setSigningInfo] = useState<PublicSigningKeyInfo | null>(null);
  const [secretsBundle, setSecretsBundle] = useState<SigningSecretsBundle | null>(null);
  const [showSecrets, setShowSecrets] = useState(false);
  const [loadingSecrets, setLoadingSecrets] = useState(false);
  const [confirmRegen, setConfirmRegen] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const loadDir = useCallback(async (dirPath: string) => {
    const res = await fetch(`/api/android/list?path=${encodeURIComponent(dirPath)}`);
    if (res.ok) {
      const data = await res.json();
      setCwd(data.cwd || '.');
      setEntries(data.entries || []);
    }
  }, []);

  const openFile = useCallback(async (relPath: string) => {
    const res = await fetch(`/api/android/read?path=${encodeURIComponent(relPath)}`);
    if (res.ok) {
      const data = await res.json();
      setSelectedPath(data.path);
      setFileContent(data.content);
      setMobileView('code');
    }
  }, []);

  const loadSigningInfo = useCallback(async () => {
    try {
      const res = await fetch('/api/android/signing-key');
      if (res.ok) {
        setSigningInfo(await res.json());
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    loadDir('.');
    openFile('ARIAN-TERMINAL-SETUP.md');
    loadSigningInfo();
  }, [loadDir, openFile, loadSigningInfo]);

  const handleToggleSecrets = async () => {
    if (showSecrets) {
      setShowSecrets(false);
      return;
    }
    setLoadingSecrets(true);
    try {
      const res = await fetch('/api/android/signing-key/secrets');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load secrets');
      setSecretsBundle(data);
      setShowSecrets(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load secrets', 'error');
    } finally {
      setLoadingSecrets(false);
    }
  };

  const handleCopy = async (label: string, val: string) => {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedField(label);
      onToast(`Copied ${label} to clipboard.`);
      setTimeout(() => setCopiedField((prev) => (prev === label ? null : prev)), 1800);
    } catch {
      onToast('Clipboard copy failed.', 'error');
    }
  };

  const handleDownloadSecretsJson = async () => {
    try {
      let bundle = secretsBundle;
      if (!bundle) {
        const res = await fetch('/api/android/signing-key/secrets');
        if (!res.ok) throw new Error('Failed to fetch secrets');
        bundle = await res.json();
        setSecretsBundle(bundle);
      }
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'arian-release-github-secrets.json';
      a.click();
      URL.revokeObjectURL(url);
      onToast('Downloaded GitHub Actions signing secrets JSON. Store it securely!');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Download failed', 'error');
    }
  };

  const handleRegenerateKey = async () => {
    setRegenerating(true);
    try {
      const res = await fetch('/api/android/signing-key/regenerate', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Regenerate failed');
      setSigningInfo(data);
      setSecretsBundle(null);
      setShowSecrets(false);
      setConfirmRegen(false);
      onToast('Generated a new Android release signing key. Download and back up the new .jks file.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Regeneration failed', 'error');
    } finally {
      setRegenerating(false);
    }
  };

  const parentDir = cwd === '.' ? null : cwd.includes('/') ? cwd.slice(0, cwd.lastIndexOf('/')) : '.';

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-black overflow-y-auto lg:overflow-hidden">
      {/* Minimalist Action Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 px-3 sm:px-4 py-3 border-b border-[#183A25] bg-[#080C09] shrink-0">
        <div className="min-w-0">
          <h2 className="text-sm font-mono font-semibold text-[#00FF41] truncate">
            ARIAN Android Build & Signing Key
          </h2>
          <p className="text-[11px] font-mono text-[#00CC33]/80 truncate">
            Auto GitHub Actions APK (zero-config) · Foreground service · Top action bar
          </p>
        </div>

        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5 sm:pb-0">
          <button
            onClick={() => openFile('.github/workflows/arian-terminal-release.yml')}
            className="arian-btn px-3 min-h-[38px]"
          >
            CI Workflow
          </button>
          <button
            onClick={() => openFile('app/src/main/java/com/termux/app/TermuxActivity.java')}
            className="arian-btn px-3 min-h-[38px]"
          >
            Activity
          </button>
          <button
            onClick={() => openFile('app/src/main/java/com/termux/app/TermuxService.java')}
            className="arian-btn px-3 min-h-[38px]"
          >
            Foreground
          </button>
          <a
            href="/api/android/download-zip"
            className="arian-btn-primary px-3.5 min-h-[38px]"
          >
            <Download className="w-3.5 h-3.5" />
            Source (.zip)
          </a>
        </div>
      </div>

      {/* Mobile Sub-View Switcher */}
      <div className="grid grid-cols-3 gap-1.5 p-2.5 border-b border-[#183A25] bg-black lg:hidden shrink-0">
        <button
          onClick={() => setMobileView('signing')}
          className={`min-h-[40px] rounded-xl text-xs font-mono border transition-colors ${
            mobileView === 'signing'
              ? 'bg-[#00FF41]/15 border-[#00FF41] text-[#00FF41] font-semibold'
              : 'border-[#183A25] bg-[#080C09] text-[#00CC33]'
          }`}
        >
          Signing Key
        </button>
        <button
          onClick={() => setMobileView('files')}
          className={`min-h-[40px] rounded-xl text-xs font-mono border transition-colors ${
            mobileView === 'files'
              ? 'bg-[#00FF41]/15 border-[#00FF41] text-[#00FF41] font-semibold'
              : 'border-[#183A25] bg-[#080C09] text-[#00CC33]'
          }`}
        >
          Files
        </button>
        <button
          onClick={() => setMobileView('code')}
          className={`min-h-[40px] rounded-xl text-xs font-mono border transition-colors ${
            mobileView === 'code'
              ? 'bg-[#00FF41]/15 border-[#00FF41] text-[#00FF41] font-semibold'
              : 'border-[#183A25] bg-[#080C09] text-[#00CC33]'
          }`}
        >
          Viewer
        </button>
      </div>

      <div className="flex-1 min-h-0 flex flex-col lg:grid lg:grid-cols-12 lg:overflow-hidden">
        {/* Left Column: Signing Key Manager + File Browser */}
        <div
          className={`lg:col-span-5 lg:border-r border-[#183A25] bg-[#080C09] flex flex-col min-h-0 ${
            mobileView === 'code' ? 'hidden lg:flex' : 'flex'
          }`}
        >
          {/* Persistent Signing Key Card */}
          <div
            className={`p-3.5 border-b border-[#183A25] bg-black/70 space-y-3 ${
              mobileView === 'files' ? 'hidden lg:block' : 'block'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-xl border border-[#183A25] bg-[#0B120D] flex items-center justify-center shrink-0">
                  <KeyRound className="w-4 h-4 text-[#00FF41]" />
                </div>
                <div>
                  <h3 className="text-xs font-mono font-semibold text-[#00FF41]">
                    Release Signing Key (Persistent .JKS)
                  </h3>
                  <p className="text-[11px] font-mono text-[#00CC33]/75">
                    GitHub Actions auto-builds an APK on push even without secrets; add these 4 secrets to sign with your permanent key.
                  </p>
                </div>
              </div>
              <ShieldCheck className="w-4 h-4 text-[#00FF41] shrink-0" />
            </div>

            {signingInfo && (
              <div className="rounded-xl border border-[#183A25] bg-[#080C09] p-3 space-y-1.5 text-[11px] font-mono">
                <div className="flex justify-between gap-2">
                  <span className="text-[#00CC33]/75">Alias / Validity</span>
                  <span className="text-[#00FF41] tabular-nums">
                    {signingInfo.alias} · {signingInfo.validDays} days ({signingInfo.sizeBytes} B)
                  </span>
                </div>
                <div className="space-y-0.5">
                  <div className="text-[#00CC33]/75">SHA-256 Fingerprint</div>
                  <div className="text-[#00FF41] break-all select-all">{signingInfo.fingerprintSha256}</div>
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <a
                href="/api/android/signing-key/download"
                className="arian-btn-primary px-3 min-h-[42px]"
              >
                <Download className="w-3.5 h-3.5" />
                Download .jks
              </a>
              <button
                onClick={handleToggleSecrets}
                disabled={loadingSecrets}
                className="arian-btn px-3 min-h-[42px]"
              >
                {showSecrets ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                {loadingSecrets ? 'Loading...' : showSecrets ? 'Hide Secrets' : 'GitHub Secrets'}
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={handleDownloadSecretsJson}
                className="arian-btn px-3 min-h-[38px]"
              >
                <Download className="w-3.5 h-3.5" />
                Secrets JSON
              </button>
              <button
                onClick={() => setConfirmRegen(true)}
                className="arian-btn px-3 min-h-[38px] !text-[#FFB020] hover:!border-[#FFB020]"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Regenerate Key
              </button>
            </div>

            {showSecrets && secretsBundle && (
              <div className="rounded-xl border border-[#183A25] bg-[#080C09] p-3 space-y-2">
                <div className="text-[11px] font-mono text-[#FFB020]">
                  Add these 4 values to GitHub Repository Secrets (never commit inside the ZIP):
                </div>
                {(
                  [
                    ['KEY_ALIAS', secretsBundle.KEY_ALIAS],
                    ['KEYSTORE_PASSWORD', secretsBundle.KEYSTORE_PASSWORD],
                    ['KEY_PASSWORD', secretsBundle.KEY_PASSWORD],
                    ['KEYSTORE_BASE64', secretsBundle.KEYSTORE_BASE64],
                  ] as const
                ).map(([label, value]) => (
                  <div key={label} className="flex items-center justify-between gap-2 rounded-lg border border-[#183A25] bg-black px-2.5 py-2">
                    <div className="min-w-0">
                      <div className="text-[10px] font-mono text-[#00CC33]/75">{label}</div>
                      <div className="text-[11px] font-mono text-[#00FF41] truncate">
                        {label === 'KEYSTORE_BASE64' ? `${value.slice(0, 32)}... (${value.length} chars)` : value}
                      </div>
                    </div>
                    <button
                      onClick={() => handleCopy(label, value)}
                      className="arian-btn px-2.5 min-h-[34px]"
                    >
                      {copiedField === label ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedField === label ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Android Source File Tree */}
          <div
            className={`flex-1 min-h-0 flex flex-col ${
              mobileView === 'signing' ? 'hidden lg:flex' : 'flex'
            }`}
          >
            <div className="px-3.5 py-2.5 border-b border-[#183A25] text-xs font-mono text-[#00CC33] truncate">
              termux-app-master/{cwd === '.' ? '' : cwd}
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-[#183A25]/50">
              {parentDir !== null && (
                <button
                  onClick={() => loadDir(parentDir)}
                  className="w-full flex items-center gap-2.5 px-3.5 min-h-[44px] text-xs font-mono text-[#00CC33] hover:bg-[#00FF41]/5 text-left"
                >
                  <Folder className="w-4 h-4" />
                  ..
                </button>
              )}
              {entries.map((entry) => (
                <button
                  key={entry.path}
                  onClick={() => (entry.isDirectory ? loadDir(entry.path) : openFile(entry.path))}
                  className={`w-full flex items-center gap-2.5 px-3.5 min-h-[44px] text-xs font-mono text-left hover:bg-[#00FF41]/5 ${
                    selectedPath === entry.path ? 'bg-[#00FF41]/10 text-[#00FF41]' : 'text-[#00CC33]'
                  }`}
                >
                  {entry.isDirectory ? (
                    <Folder className="w-4 h-4 text-[#FFB020] shrink-0" />
                  ) : (
                    <FileCode className="w-4 h-4 text-[#00FF41] shrink-0" />
                  )}
                  <span className="truncate">{entry.name}</span>
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Right Column: File Viewer */}
        <div
          className={`lg:col-span-7 flex-1 flex flex-col min-h-0 bg-black ${
            mobileView === 'code' ? 'flex' : 'hidden lg:flex'
          }`}
        >
          <div className="px-4 py-2.5 border-b border-[#183A25] bg-[#080C09] text-xs font-mono text-[#00FF41] truncate">
            {selectedPath}
          </div>
          <pre className="flex-1 overflow-auto p-4 text-xs font-mono text-[#00FF41] leading-relaxed whitespace-pre">
            {fileContent}
          </pre>
        </div>
      </div>

      {/* Confirm Key Regeneration Modal */}
      {confirmRegen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-[#183A25] bg-[#080C09] p-5 space-y-4">
            <h3 className="text-sm font-mono font-semibold text-[#FFB020]">
              Regenerate Android Signing Key?
            </h3>
            <p className="text-xs font-mono text-[#00CC33] leading-relaxed">
              Generating a new keystore replaces your current signing identity. Future APKs will not install as an in-place update over APKs signed with the old key.
            </p>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setConfirmRegen(false)}
                className="arian-btn px-3.5 min-h-[40px]"
              >
                Cancel
              </button>
              <button
                onClick={handleRegenerateKey}
                disabled={regenerating}
                className="min-h-[40px] px-3.5 rounded-xl bg-[#FFB020] text-black font-mono text-xs font-semibold"
              >
                {regenerating ? 'Generating...' : 'Regenerate'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
