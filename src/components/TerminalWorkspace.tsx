import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import {
  Download,
  FolderOpen,
  History,
  KeyRound,
  Languages,
  LogIn,
  Minus,
  Play,
  Plus,
  RotateCcw,
  Save,
  Settings2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { TerminalSession, WorkspaceSnapshot } from '../types';

const DEFAULT_KEY_ROW_1 = ['ESC', '/', '-', 'HOME', 'UP', 'END', 'PGUP'];
const DEFAULT_KEY_ROW_2 = ['TAB', 'CTRL', 'ALT', 'LEFT', 'DOWN', 'RIGHT', 'PGDN'];

const KEY_SEQUENCES: Record<string, string> = {
  ESC: '\x1b',
  '/': '/',
  '-': '-',
  HOME: '\x1b[H',
  UP: '\x1b[A',
  END: '\x1b[F',
  PGUP: '\x1b[5~',
  TAB: '\t',
  LEFT: '\x1b[D',
  DOWN: '\x1b[B',
  RIGHT: '\x1b[C',
  PGDN: '\x1b[6~',
};

function encodeBase64Utf8(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function decodeBase64Utf8(b64: string): string {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

interface Props {
  sessions: TerminalSession[];
  activeSessionId: string;
  drawerOpen: boolean;
  onCloseDrawer: () => void;
  onSelectSession: (id: string) => void;
  onCreateSession: (opts?: { name?: string; cwd?: string }) => Promise<TerminalSession | null>;
  onRenameSession: (id: string, name: string) => Promise<void>;
  onCloseSession: (id: string) => Promise<void>;
  onOpenFiles: () => void;
  onToast: (msg: string, tone?: 'info' | 'warn' | 'error') => void;
}

export const TerminalWorkspace: React.FC<Props> = ({
  sessions,
  activeSessionId,
  drawerOpen,
  onCloseDrawer,
  onSelectSession,
  onCreateSession,
  onRenameSession,
  onCloseSession,
  onOpenFiles,
  onToast,
}) => {
  const termHostRef = useRef<HTMLDivElement | null>(null);
  const xtermRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  const [fontSize, setFontSize] = useState<number>(() => {
    const saved = localStorage.getItem('arian_font_size');
    return saved ? Math.max(11, Math.min(20, Number(saved))) : 14;
  });
  const [ctrlActive, setCtrlActive] = useState(false);
  const [altActive, setAltActive] = useState(false);
  const ctrlRef = useRef(false);
  const altRef = useRef(false);
  ctrlRef.current = ctrlActive;
  altRef.current = altActive;

  const [snapshots, setSnapshots] = useState<WorkspaceSnapshot[]>([]);
  const [restoreModalOpen, setRestoreModalOpen] = useState(false);
  const [keyConfigOpen, setKeyConfigOpen] = useState(false);
  const [row1Keys, setRow1Keys] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('arian_extrakeys_1');
      return raw ? JSON.parse(raw) : DEFAULT_KEY_ROW_1;
    } catch {
      return DEFAULT_KEY_ROW_1;
    }
  });
  const [row2Keys, setRow2Keys] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('arian_extrakeys_2');
      return raw ? JSON.parse(raw) : DEFAULT_KEY_ROW_2;
    } catch {
      return DEFAULT_KEY_ROW_2;
    }
  });
  const [extraKeysVisible, setExtraKeysVisible] = useState(true);

  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editingSessionName, setEditingSessionName] = useState('');
  const [confirmCloseId, setConfirmCloseId] = useState<string | null>(null);

  const [explainOpen, setExplainOpen] = useState(false);
  const [explainLang, setExplainLang] = useState<'en' | 'bn'>('en');
  const [explainLoading, setExplainLoading] = useState(false);
  const [explainText, setExplainText] = useState('');
  const [explainQuery, setExplainQuery] = useState('');

  const backupInputRef = useRef<HTMLInputElement | null>(null);
  const [cliTools, setCliTools] = useState<
    Array<{
      id: 'codex' | 'claude';
      name: string;
      command: string;
      loginCommand: string;
      installed: boolean;
      version: string;
      authConfigured: boolean;
      authHint: string;
    }>
  >([]);

  const loadCliTools = useCallback(async () => {
    try {
      const res = await fetch('/api/cli-tools');
      if (res.ok) {
        const d = await res.json();
        if (Array.isArray(d.tools)) setCliTools(d.tools);
      }
    } catch {
      // ignore
    }
  }, []);

  const loadSnapshots = useCallback(async () => {
    try {
      const res = await fetch('/api/workspaces');
      const data = await res.json();
      if (Array.isArray(data.snapshots)) setSnapshots(data.snapshots);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    loadSnapshots();
    loadCliTools();
  }, [loadSnapshots, loadCliTools]);

  useEffect(() => {
    if (drawerOpen) loadCliTools();
  }, [drawerOpen, loadCliTools]);

  const handleLaunchCli = async (cmd: string, label: string) => {
    if (!activeSessionId) return;
    try {
      const res = await fetch(`/api/sessions/${activeSessionId}/exec`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: cmd }),
      });
      if (!res.ok) throw new Error('Could not send command to session');
      onCloseDrawer();
      xtermRef.current?.focus();
      onToast(`Running "${cmd}" for ${label}. Complete login/sign-up in terminal.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Launch failed', 'error');
    }
  };

  const sendInput = useCallback((rawText: string) => {
    let payload = rawText;
    if (ctrlRef.current && payload.length === 1) {
      const code = payload.toUpperCase().charCodeAt(0);
      if (code >= 64 && code <= 95) {
        payload = String.fromCharCode(code - 64);
      }
      setCtrlActive(false);
    }
    if (altRef.current) {
      payload = '\x1b' + payload;
      setAltActive(false);
    }
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'input', data: encodeBase64Utf8(payload) }));
    }
  }, []);

  // Initialize xterm and WebSocket whenever activeSessionId changes
  useEffect(() => {
    if (!activeSessionId || !termHostRef.current) return;

    const term = new Terminal({
      cursorBlink: true,
      fontSize,
      fontFamily: '"JetBrains Mono", ui-monospace, monospace',
      lineHeight: 1.25,
      scrollback: 3000,
      theme: {
        background: '#000000',
        foreground: '#00FF41',
        cursor: '#00FF41',
        cursorAccent: '#000000',
        selectionBackground: 'rgba(0, 255, 65, 0.28)',
        black: '#000000',
        red: '#FF3333',
        green: '#00FF41',
        yellow: '#FFB020',
        blue: '#38BDF8',
        magenta: '#E879F9',
        cyan: '#22D3EE',
        white: '#E2E8F0',
        brightBlack: '#475569',
        brightRed: '#FF5555',
        brightGreen: '#4ADE80',
        brightYellow: '#FBBF24',
        brightBlue: '#60A5FA',
        brightMagenta: '#F472B6',
        brightCyan: '#67E8F9',
        brightWhite: '#FFFFFF',
      },
    });

    const fit = new FitAddon();
    term.loadAddon(fit);
    termHostRef.current.innerHTML = '';
    term.open(termHostRef.current);
    fit.fit();
    term.focus();

    xtermRef.current = term;
    fitRef.current = fit;

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws/terminal?sessionId=${encodeURIComponent(activeSessionId)}`);
    wsRef.current = ws;

    ws.onopen = () => {
      fit.fit();
      ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'output' && msg.data) {
          term.write(decodeBase64Utf8(msg.data));
        } else if (msg.type === 'exit') {
          term.writeln(`\r\n\x1b[1;33m[Shell process exited with code ${msg.code ?? 0}]\x1b[0m`);
        }
      } catch {
        // ignore
      }
    };

    const dataDisp = term.onData((data) => {
      sendInput(data);
    });

    const resizeObserver = new ResizeObserver(() => {
      if (!fitRef.current || !xtermRef.current) return;
      fitRef.current.fit();
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'resize', cols: xtermRef.current.cols, rows: xtermRef.current.rows }));
      }
    });
    resizeObserver.observe(termHostRef.current);

    return () => {
      resizeObserver.disconnect();
      dataDisp.dispose();
      ws.close();
      term.dispose();
      xtermRef.current = null;
      fitRef.current = null;
      wsRef.current = null;
    };
  }, [activeSessionId, sendInput]);

  // Apply font size changes smoothly without recreating PTY
  useEffect(() => {
    localStorage.setItem('arian_font_size', String(fontSize));
    if (xtermRef.current && fitRef.current) {
      xtermRef.current.options.fontSize = fontSize;
      fitRef.current.fit();
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'resize',
            cols: xtermRef.current.cols,
            rows: xtermRef.current.rows,
          }),
        );
      }
    }
  }, [fontSize]);

  const handleClear = async () => {
    if (xtermRef.current) {
      xtermRef.current.clear();
    }
    if (activeSessionId) {
      await fetch(`/api/sessions/${activeSessionId}/clear`, { method: 'POST' }).catch(() => {});
    }
    xtermRef.current?.focus();
  };

  const handleSaveWorkspace = async () => {
    const active = sessions.find((s) => s.id === activeSessionId);
    try {
      const res = await fetch('/api/workspaces', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: active?.name || 'Workspace',
          cwd: active?.cwd || '.',
          sessionId: activeSessionId,
          settings: {
            fontSize,
            extraKeysOrder: [...row1Keys, '|', ...row2Keys],
          },
        }),
      });
      if (!res.ok) throw new Error('Save failed');
      await loadSnapshots();
      onToast('Workspace snapshot saved (secrets excluded).');
    } catch {
      onToast('Failed to save workspace snapshot.', 'error');
    }
  };

  const handleRestoreSnapshot = async (snap: WorkspaceSnapshot) => {
    const created = await onCreateSession({
      name: `${snap.name} (Restored)`,
      cwd: snap.cwd,
    });
    if (created) {
      if (snap.settings?.fontSize) setFontSize(snap.settings.fontSize);
      setRestoreModalOpen(false);
      onToast(
        `Restored workspace "${snap.name}" in ${snap.cwd}. Note: a fresh shell was started because terminated OS processes cannot be revived mid-execution.`,
      );
      if (snap.history.length > 0) {
        setTimeout(() => {
          xtermRef.current?.writeln(
            `\r\n\x1b[1;32m[Restored Workspace "${snap.name}" | cwd: ${snap.cwd} | ${snap.history.length} saved history entries]\x1b[0m`,
          );
        }, 350);
      }
    }
  };

  const handleDeleteSnapshot = async (id: string) => {
    await fetch(`/api/workspaces/${id}`, { method: 'DELETE' });
    await loadSnapshots();
  };

  const handleExtraKey = (label: string) => {
    if (label === 'CTRL') {
      setCtrlActive((v) => !v);
      xtermRef.current?.focus();
      return;
    }
    if (label === 'ALT') {
      setAltActive((v) => !v);
      xtermRef.current?.focus();
      return;
    }
    const seq = KEY_SEQUENCES[label];
    if (seq) {
      sendInput(seq);
    }
    xtermRef.current?.focus();
  };

  const handleExportBackup = async () => {
    try {
      const res = await fetch('/api/backup/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ includeProjects: true, preferences: { fontSize } }),
      });
      if (!res.ok) throw new Error('Export failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `arian-terminal-backup-${new Date().toISOString().slice(0, 10)}.zip`;
      a.click();
      URL.revokeObjectURL(url);
      onToast('Backup archive exported (secrets excluded by default).');
    } catch {
      onToast('Backup export failed.', 'error');
    }
  };

  const handleImportBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      const zipBase64 = btoa(bin);
      const res = await fetch('/api/backup/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ zipBase64, overwrite: false }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Import failed');
      await loadSnapshots();
      onToast(`Backup verified & restored: ${data.restoredFiles} files, ${data.restoredSnapshots} workspaces.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Backup import failed.', 'error');
    } finally {
      e.target.value = '';
    }
  };

  const handleExplainOpen = async () => {
    setExplainOpen(true);
    try {
      const res = await fetch(`/api/sessions/${activeSessionId}/history`);
      const data = await res.json();
      const snippet = (data.scrollbackText || '').replace(/\x1b\[[0-9;]*m/g, '').slice(-1200);
      setExplainQuery(snippet || 'arian-info');
    } catch {
      // ignore
    }
  };

  const runExplain = async (mode: 'command' | 'error' | 'code') => {
    if (!explainQuery.trim()) return;
    setExplainLoading(true);
    setExplainText('');
    try {
      const res = await fetch('/api/agent/explain', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: explainQuery, mode, language: explainLang }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Explain failed');
      setExplainText(data.explanation || '');
    } catch (err) {
      setExplainText(err instanceof Error ? err.message : 'Failed to explain.');
    } finally {
      setExplainLoading(false);
    }
  };

  const swapKeys = (row: 1 | 2, idx: number, dir: -1 | 1) => {
    const list = row === 1 ? [...row1Keys] : [...row2Keys];
    const target = idx + dir;
    if (target < 0 || target >= list.length) return;
    [list[idx], list[target]] = [list[target], list[idx]];
    if (row === 1) {
      setRow1Keys(list);
      localStorage.setItem('arian_extrakeys_1', JSON.stringify(list));
    } else {
      setRow2Keys(list);
      localStorage.setItem('arian_extrakeys_2', JSON.stringify(list));
    }
  };

  return (
    <div className="relative flex flex-1 min-h-0 overflow-hidden bg-black">
      {/* Slide Session & Workspace Drawer (overlay on mobile, docked on desktop) */}
      {drawerOpen && (
        <>
          <div
            onClick={onCloseDrawer}
            className="fixed inset-0 z-30 bg-black/75 md:hidden"
            aria-hidden="true"
          />
          <aside className="fixed inset-y-0 left-0 z-40 w-[84vw] max-w-72 md:static md:w-72 shrink-0 border-r border-[#183A25] bg-[#080C09] flex flex-col min-h-0">
            <div className="flex items-center justify-between px-4 py-3 border-b border-[#183A25]">
              <span className="text-xs font-mono font-semibold tracking-wide text-[#00FF41]">
                SESSIONS & WORKSPACES
              </span>
              <button
                onClick={onCloseDrawer}
                className="arian-btn w-9 h-9"
                aria-label="Close session drawer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-5">
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[11px] font-mono text-[#00CC33]/80">ACTIVE ({sessions.length})</span>
                  <button
                    onClick={() => onCreateSession()}
                    className="arian-btn px-3 min-h-[34px]"
                  >
                    + New
                  </button>
                </div>
              <div className="space-y-1.5">
                {sessions.map((s) => {
                  const isActive = s.id === activeSessionId;
                  return (
                    <div
                      key={s.id}
                      className={`group flex items-center justify-between gap-2 px-2.5 py-2 rounded border transition-colors ${
                        isActive
                          ? 'bg-[#00FF41]/10 border-[#00FF41]/60 text-[#00FF41]'
                          : 'bg-black/60 border-[#183A25] text-[#00CC33] hover:border-[#00CC33]/60'
                      }`}
                    >
                      {editingSessionId === s.id ? (
                        <form
                          className="flex-1 flex gap-1"
                          onSubmit={async (e) => {
                            e.preventDefault();
                            await onRenameSession(s.id, editingSessionName);
                            setEditingSessionId(null);
                          }}
                        >
                          <input
                            autoFocus
                            value={editingSessionName}
                            onChange={(e) => setEditingSessionName(e.target.value)}
                            className="w-full bg-black border border-[#00FF41] px-1.5 py-0.5 text-xs font-mono text-[#00FF41] rounded focus:outline-none"
                          />
                        </form>
                      ) : (
                        <button
                          onClick={() => onSelectSession(s.id)}
                          onDoubleClick={() => {
                            setEditingSessionId(s.id);
                            setEditingSessionName(s.name);
                          }}
                          className="flex-1 text-left min-w-0"
                        >
                          <div className="text-xs font-mono truncate">{s.name}</div>
                          <div className="text-[10px] font-mono text-[#00CC33]/70 truncate">
                            {s.alive ? 'running' : 'exited'} · {s.cwd}
                          </div>
                        </button>
                      )}
                      {sessions.length > 1 && (
                        <button
                          onClick={() => setConfirmCloseId(s.id)}
                          className="p-1 text-[#00CC33]/60 hover:text-[#FF3333] transition-colors"
                          title="Close session"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="border-t border-[#183A25] pt-4">
              <div className="flex items-center justify-between mb-2">
                <span className="text-[11px] font-mono text-[#00CC33]/80">SAVED WORKSPACES ({snapshots.length})</span>
                <button
                  onClick={handleSaveWorkspace}
                  className="text-xs font-mono px-2 py-0.5 border border-[#183A25] hover:border-[#00FF41] text-[#00FF41] rounded transition-colors"
                >
                  Save
                </button>
              </div>
              {snapshots.length === 0 ? (
                <p className="text-xs text-[#00CC33]/60 font-mono">No saved workspace snapshots yet.</p>
              ) : (
                <div className="space-y-1.5">
                  {snapshots.map((snap) => (
                    <div
                      key={snap.id}
                      className="flex items-center justify-between gap-2 px-2.5 py-2 rounded border border-[#183A25] bg-black/60"
                    >
                      <button onClick={() => handleRestoreSnapshot(snap)} className="flex-1 text-left min-w-0">
                        <div className="text-xs font-mono text-[#00FF41] truncate">{snap.name}</div>
                        <div className="text-[10px] font-mono text-[#00CC33]/70 truncate">
                          {snap.cwd} · {new Date(snap.savedAt).toLocaleDateString()}
                        </div>
                      </button>
                      <button
                        onClick={() => handleDeleteSnapshot(snap.id)}
                        className="p-1 text-[#00CC33]/60 hover:text-[#FF3333]"
                        title="Delete snapshot"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="border-t border-[#183A25] pt-4 space-y-2">
              <span className="block text-[11px] font-mono text-[#00CC33]/80">LOCAL BACKUP & RESTORE</span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={handleExportBackup}
                  className="arian-btn px-2.5 min-h-[40px]"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export ZIP
                </button>
                <button
                  onClick={() => backupInputRef.current?.click()}
                  className="arian-btn px-2.5 min-h-[40px]"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Import ZIP
                </button>
                <input
                  ref={backupInputRef}
                  type="file"
                  accept=".zip"
                  className="hidden"
                  onChange={handleImportBackupFile}
                />
              </div>
              <p className="text-[10px] font-mono text-[#00CC33]/70">
                SHA-256 verified archives. Vault secrets and .env files are excluded automatically.
              </p>
            </div>

            {/* Pre-Installed AI CLIs (Codex & Claude Code) */}
            <div className="border-t border-[#183A25] pt-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-mono text-[#00CC33]/80 flex items-center gap-1.5">
                  <KeyRound className="w-3.5 h-3.5 text-[#00FF41]" />
                  AI CLIs (AUTO-INSTALLED)
                </span>
              </div>
              <p className="text-[10px] font-mono text-[#00CC33]/70">
                Pre-downloaded in terminal PATH. Sign in / log in with your account to start.
              </p>
              <div className="space-y-2">
                {cliTools.map((tool) => (
                  <div
                    key={tool.id}
                    className="rounded-xl border border-[#183A25] bg-black p-2.5 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-mono font-semibold text-[#00FF41] truncate">
                          {tool.name}
                        </div>
                        <div className="text-[10px] font-mono text-[#00CC33]/75 truncate">
                          {tool.installed ? tool.version : 'Installing...'} ·{' '}
                          {tool.authConfigured ? 'Auth ready' : 'Login needed'}
                        </div>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        onClick={() => handleLaunchCli(tool.loginCommand, tool.name)}
                        disabled={!tool.installed}
                        className="arian-btn-primary px-2 min-h-[36px] text-[11px]"
                      >
                        <LogIn className="w-3 h-3" />
                        Login / Sign Up
                      </button>
                      <button
                        onClick={() => handleLaunchCli(tool.command, tool.name)}
                        disabled={!tool.installed}
                        className="arian-btn px-2 min-h-[36px] text-[11px]"
                      >
                        <Play className="w-3 h-3" />
                        Launch
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </aside>
        </>
      )}

      {/* Main Terminal Column */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        {/* Minimalist Action Toolbar */}
        <div className="flex items-center justify-between gap-2 px-2.5 sm:px-3 py-2 border-b border-[#183A25] bg-[#080C09] overflow-x-auto no-scrollbar">
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={handleClear}
              className="arian-btn px-2.5 min-h-[38px]"
              title="Clear visible terminal without terminating shell or history"
            >
              <Trash2 className="w-3.5 h-3.5" />
              CLEAR
            </button>
            <button
              onClick={onOpenFiles}
              className="arian-btn px-2.5 min-h-[38px]"
              title="Open file or project while preserving active session"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              OPEN
            </button>
            <button
              onClick={handleSaveWorkspace}
              className="arian-btn px-2.5 min-h-[38px]"
              title="Save workspace snapshot"
            >
              <Save className="w-3.5 h-3.5" />
              SAVE
            </button>
            <button
              onClick={() => {
                loadSnapshots();
                setRestoreModalOpen(true);
              }}
              className="arian-btn px-2.5 min-h-[38px]"
              title="Restore saved workspace"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              RESTORE
            </button>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={handleExplainOpen}
              className="arian-btn px-2.5 min-h-[38px]"
              title="Optional AI command & error explainer"
            >
              <Languages className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Explain (EN/BN)</span>
              <span className="sm:hidden">AI</span>
            </button>
            <div className="flex items-center rounded-xl border border-[#183A25] bg-[#0B120D] overflow-hidden min-h-[38px]">
              <button
                onClick={() => setFontSize((f) => Math.max(11, f - 1))}
                className="px-2.5 h-full text-xs font-mono text-[#00CC33] hover:text-[#00FF41] hover:bg-[#00FF41]/10"
                title="Decrease terminal font size"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <span className="px-2 text-[11px] font-mono tabular-nums text-[#00FF41] border-x border-[#183A25]">
                {fontSize}
              </span>
              <button
                onClick={() => setFontSize((f) => Math.min(20, f + 1))}
                className="px-2.5 h-full text-xs font-mono text-[#00CC33] hover:text-[#00FF41] hover:bg-[#00FF41]/10"
                title="Increase terminal font size"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
            <button
              onClick={() => setKeyConfigOpen((v) => !v)}
              className="arian-btn w-[38px] min-h-[38px]"
              title="Customize Extra Keys"
            >
              <Settings2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* XTerm Terminal Display */}
        <div
          ref={termHostRef}
          onClick={() => xtermRef.current?.focus()}
          className="flex-1 min-h-0 w-full bg-black px-2 py-1.5 overflow-hidden"
        />

        {/* Custom Terminal Extra-Key Bar (Mobile thumb friendly) */}
        {extraKeysVisible && (
          <div className="border-t border-[#183A25] bg-[#080C09] px-2 py-2 space-y-1.5 select-none">
            {[row1Keys, row2Keys].map((row, rIdx) => (
              <div key={rIdx} className="grid grid-cols-7 gap-1.5">
                {row.map((keyLabel) => {
                  const isModifierActive =
                    (keyLabel === 'CTRL' && ctrlActive) || (keyLabel === 'ALT' && altActive);
                  return (
                    <button
                      key={keyLabel}
                      type="button"
                      onClick={() => handleExtraKey(keyLabel)}
                      className={`h-10 text-[11px] font-mono font-semibold rounded-xl border transition-all active:scale-95 whitespace-nowrap ${
                        isModifierActive
                          ? 'bg-[#00FF41] text-black border-[#00FF41]'
                          : 'bg-[#0B120D] text-[#00FF41] border-[#183A25] hover:border-[#00CC33] active:bg-[#00FF41]/20'
                      }`}
                    >
                      {keyLabel}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Confirm Session Close Modal */}
      {confirmCloseId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <div className="w-full max-w-sm border border-[#183A25] bg-[#080C09] p-5 rounded-2xl space-y-4">
            <h3 className="text-sm font-mono font-semibold text-[#FFB020]">Close Terminal Session?</h3>
            <p className="text-xs font-mono text-[#00CC33]">
              Active foreground shell processes inside this session will be terminated. Unsaved workspace state will not be kept unless you click SAVE first.
            </p>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setConfirmCloseId(null)}
                className="arian-btn px-3.5 min-h-[40px]"
              >
                Cancel
              </button>
              <button
                onClick={async () => {
                  const target = confirmCloseId;
                  setConfirmCloseId(null);
                  await onCloseSession(target);
                }}
                className="min-h-[40px] px-3.5 text-xs font-mono bg-[#FF3333] text-black font-semibold rounded-xl"
              >
                Close Session
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Restore Workspace Modal */}
      {restoreModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <div className="w-full max-w-lg border border-[#183A25] bg-[#080C09] p-5 rounded-2xl space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-mono font-semibold text-[#00FF41]">
                <History className="w-4 h-4" />
                Restore Saved Workspace
              </div>
              <button onClick={() => setRestoreModalOpen(false)} className="arian-btn w-9 h-9">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs font-mono text-[#00CC33]/80">
              Restoring reopens your working directory, font preferences, and available history inside a fresh shell session.
            </p>
            <div className="max-h-64 overflow-y-auto space-y-2">
              {snapshots.length === 0 ? (
                <div className="p-4 border border-[#183A25] bg-black text-xs font-mono text-[#00CC33]/70 rounded-xl">
                  No saved workspaces found. Use SAVE on an active terminal to snapshot it.
                </div>
              ) : (
                snapshots.map((snap) => (
                  <div
                    key={snap.id}
                    className="flex items-center justify-between gap-3 p-3 border border-[#183A25] bg-black rounded-xl"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-mono font-semibold text-[#00FF41] truncate">{snap.name}</div>
                      <div className="text-[11px] font-mono text-[#00CC33]/70">
                        cwd: {snap.cwd} · {snap.history.length} cmds · {new Date(snap.savedAt).toLocaleString()}
                      </div>
                    </div>
                    <button
                      onClick={() => handleRestoreSnapshot(snap)}
                      className="arian-btn-primary px-3.5 min-h-[40px]"
                    >
                      Restore
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Extra-Key Config Modal */}
      {keyConfigOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <div className="w-full max-w-md border border-[#183A25] bg-[#080C09] p-5 rounded-2xl space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-sm font-mono font-semibold text-[#00FF41]">Configure Extra-Key Row</span>
              <button onClick={() => setKeyConfigOpen(false)} className="arian-btn w-9 h-9">
                <X className="w-4 h-4" />
              </button>
            </div>
            <label className="flex items-center gap-2.5 text-xs font-mono text-[#00FF41] min-h-[36px]">
              <input
                type="checkbox"
                checked={extraKeysVisible}
                onChange={(e) => setExtraKeysVisible(e.target.checked)}
                className="w-4 h-4 accent-[#00FF41]"
              />
              Show custom extra-key bar
            </label>
            <div className="space-y-3">
              {[
                { label: 'Row 1', keys: row1Keys, row: 1 as const },
                { label: 'Row 2', keys: row2Keys, row: 2 as const },
              ].map((group) => (
                <div key={group.label} className="space-y-1.5">
                  <div className="text-[11px] font-mono text-[#00CC33]">{group.label} Order</div>
                  <div className="flex flex-wrap gap-1.5">
                    {group.keys.map((k, idx) => (
                      <div key={k} className="flex items-center gap-1 border border-[#183A25] bg-black px-2 py-1 rounded-xl">
                        <button
                          onClick={() => swapKeys(group.row, idx, -1)}
                          className="text-xs font-mono text-[#00CC33] hover:text-[#00FF41] px-1"
                        >
                          ←
                        </button>
                        <span className="text-xs font-mono text-[#00FF41]">{k}</span>
                        <button
                          onClick={() => swapKeys(group.row, idx, 1)}
                          className="text-xs font-mono text-[#00CC33] hover:text-[#00FF41] px-1"
                        >
                          →
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Optional AI Explainer Modal (Never Auto-Executes) */}
      {explainOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <div className="w-full max-w-2xl border border-[#183A25] bg-[#080C09] p-5 rounded-2xl space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-sm font-mono font-semibold text-[#00FF41]">
                Optional AI Command & Error Assistant
              </span>
              <button onClick={() => setExplainOpen(false)} className="arian-btn w-9 h-9">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setExplainLang('en')}
                className={`min-h-[36px] px-3 text-xs font-mono rounded-xl border ${
                  explainLang === 'en'
                    ? 'bg-[#00FF41] text-black border-[#00FF41] font-semibold'
                    : 'border-[#183A25] bg-[#0B120D] text-[#00CC33]'
                }`}
              >
                English
              </button>
              <button
                onClick={() => setExplainLang('bn')}
                className={`min-h-[36px] px-3 text-xs font-mono rounded-xl border ${
                  explainLang === 'bn'
                    ? 'bg-[#00FF41] text-black border-[#00FF41] font-semibold'
                    : 'border-[#183A25] bg-[#0B120D] text-[#00CC33]'
                }`}
              >
                বাংলা (Bengali)
              </button>
            </div>
            <textarea
              value={explainQuery}
              onChange={(e) => setExplainQuery(e.target.value)}
              rows={5}
              placeholder="Paste a command, error traceback, or code snippet to explain..."
              className="w-full bg-black border border-[#183A25] p-3 text-xs font-mono text-[#00FF41] rounded-xl focus:outline-none focus:border-[#00FF41]"
            />
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => runExplain('command')}
                disabled={explainLoading}
                className="arian-btn-primary px-3.5 min-h-[40px]"
              >
                Explain Command
              </button>
              <button
                onClick={() => runExplain('error')}
                disabled={explainLoading}
                className="arian-btn px-3.5 min-h-[40px] !border-[#FF3333] !text-[#FF3333]"
              >
                Diagnose Error
              </button>
              <button
                onClick={() => runExplain('code')}
                disabled={explainLoading}
                className="arian-btn px-3.5 min-h-[40px]"
              >
                Explain Code
              </button>
            </div>
            {(explainLoading || explainText) && (
              <div className="max-h-64 overflow-y-auto border border-[#183A25] bg-black p-3 text-xs font-mono text-[#00FF41] whitespace-pre-wrap rounded-xl">
                {explainLoading ? 'Analyzing...' : explainText}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
