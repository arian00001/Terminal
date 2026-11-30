import {
  Check,
  Cpu,
  Download,
  FolderOpen,
  Globe,
  HardDriveDownload,
  KeyRound,
  Play,
  PowerOff,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentStepItem, ManagedProcess, MaskedSecret, PendingApproval } from '../types';

interface Props {
  onOpenFileInEditor: (filePath: string) => void;
  onPreviewProject?: (projectPath: string) => void;
  onToast: (msg: string, tone?: 'info' | 'warn' | 'error') => void;
}

type AiMode = 'off' | 'online' | 'local';

interface LocalModelItem {
  id: string;
  name: string;
  filename: string;
  sizeLabel: string;
  description: string;
  installed: boolean;
  installedBytes: number;
}

interface DownloadProgress {
  modelId: string;
  status: string;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const ArianAgentPanel: React.FC<Props> = ({
  onOpenFileInEditor,
  onPreviewProject,
  onToast,
}) => {
  const [aiMode, setAiMode] = useState<AiMode>(() => {
    const saved = localStorage.getItem('arian_ai_mode');
    if (saved === 'off' || saved === 'online' || saved === 'local') return saved;
    return 'online';
  });

  const [prompt, setPrompt] = useState(
    'Create a Telegram bot using Python in workspace folder "telegram-bot". Add /start, /help, automatic replies, admin commands (/status, /stats), logging, unit tests, and run syntax + unit tests.',
  );
  const [language, setLanguage] = useState<'en' | 'bn'>('en');
  const [requireApproval, setRequireApproval] = useState(false);
  const [running, setRunning] = useState(false);
  const [runId, setRunId] = useState<string | null>(null);
  const [statusLine, setStatusLine] = useState('Ready');
  const [steps, setSteps] = useState<AgentStepItem[]>([]);
  const [filesCreated, setFilesCreated] = useState<string[]>([]);
  const [filesModified, setFilesModified] = useState<string[]>([]);
  const [testResult, setTestResult] = useState<{ passed: boolean; details: string } | null>(null);
  const [finalReport, setFinalReport] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [pendingApproval, setPendingApproval] = useState<PendingApproval | null>(null);

  // Optional Local GGUF Models
  const [localModels, setLocalModels] = useState<LocalModelItem[]>([]);
  const [downloadProgress, setDownloadProgress] = useState<DownloadProgress | null>(null);
  const modelDownloadAbortRef = useRef<AbortController | null>(null);

  // Vault state
  const [secrets, setSecrets] = useState<MaskedSecret[]>([]);
  const [secretName, setSecretName] = useState('TELEGRAM_BOT_TOKEN');
  const [secretValue, setSecretValue] = useState('');

  // Managed process / Bot lifecycle state
  const [processes, setProcesses] = useState<ManagedProcess[]>([]);
  const [procName, setProcName] = useState('Telegram Bot');
  const [procCommand, setProcCommand] = useState('python3 bot.py');
  const [procCwd, setProcCwd] = useState('telegram-bot');
  const [selectedProcId, setSelectedProcId] = useState<string | null>(null);
  const [procLogs, setProcLogs] = useState<string[]>([]);
  const [telegramCheck, setTelegramCheck] = useState<{
    ok: boolean;
    username?: string;
    firstName?: string;
    error?: string;
  } | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const handleSelectMode = (mode: AiMode) => {
    setAiMode(mode);
    localStorage.setItem('arian_ai_mode', mode);
  };

  const refreshLocalModels = useCallback(async () => {
    try {
      const r = await fetch('/api/models/local');
      if (r.ok) {
        const d = await r.json();
        if (Array.isArray(d.models)) setLocalModels(d.models);
      }
    } catch {
      // ignore
    }
  }, []);

  const refreshVault = useCallback(async () => {
    try {
      const r = await fetch('/api/vault');
      const d = await r.json();
      if (Array.isArray(d.secrets)) setSecrets(d.secrets);
    } catch {
      // ignore
    }
  }, []);

  const refreshProcesses = useCallback(async () => {
    try {
      const r = await fetch('/api/processes');
      const d = await r.json();
      if (Array.isArray(d.processes)) {
        setProcesses(d.processes);
        if (!selectedProcId && d.processes.length > 0) {
          setSelectedProcId(d.processes[0].id);
        }
      }
    } catch {
      // ignore
    }
  }, [selectedProcId]);

  const refreshLogs = useCallback(async (id: string) => {
    try {
      const r = await fetch(`/api/processes/${id}/logs`);
      const d = await r.json();
      if (Array.isArray(d.logs)) setProcLogs(d.logs);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    refreshVault();
    refreshProcesses();
    refreshLocalModels();
  }, [refreshVault, refreshProcesses, refreshLocalModels]);

  useEffect(() => {
    if (!selectedProcId) return;
    refreshLogs(selectedProcId);
    const timer = setInterval(() => {
      refreshProcesses();
      refreshLogs(selectedProcId);
    }, 2500);
    return () => clearInterval(timer);
  }, [selectedProcId, refreshLogs, refreshProcesses]);

  const handleDownloadLocalModel = async (modelId: string) => {
    if (downloadProgress) return;
    const ctrl = new AbortController();
    modelDownloadAbortRef.current = ctrl;
    setDownloadProgress({ modelId, status: 'connecting', downloadedBytes: 0, totalBytes: 0, percent: 0 });

    try {
      const res = await fetch('/api/models/local/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modelId }),
        signal: ctrl.signal,
      });
      if (!res.body) throw new Error('No response stream');

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const chunks = buf.split('\n\n');
        buf = chunks.pop() || '';
        for (const chunk of chunks) {
          const line = chunk.split('\n').find((l) => l.startsWith('data: '));
          if (!line) continue;
          const ev = JSON.parse(line.slice(6));
          if (ev.status === 'error') {
            throw new Error(ev.error || 'Model download failed');
          }
          setDownloadProgress({
            modelId,
            status: ev.status || 'downloading',
            downloadedBytes: Number(ev.downloadedBytes || 0),
            totalBytes: Number(ev.totalBytes || 0),
            percent: Number(ev.percent || 0),
          });
          if (ev.status === 'complete') {
            onToast(`Downloaded optional local model to workspace/.models.`);
            await refreshLocalModels();
          }
        }
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        onToast(err instanceof Error ? err.message : 'Download failed', 'error');
      }
    } finally {
      modelDownloadAbortRef.current = null;
      setDownloadProgress(null);
      await refreshLocalModels();
    }
  };

  const handleCancelModelDownload = async (modelId: string) => {
    await fetch('/api/models/local/cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ modelId }),
    }).catch(() => {});
    modelDownloadAbortRef.current?.abort();
    setDownloadProgress(null);
    onToast('Model download cancelled.', 'warn');
  };

  const handleDeleteLocalModel = async (filename: string) => {
    const res = await fetch(`/api/models/local/${encodeURIComponent(filename)}`, { method: 'DELETE' });
    if (res.ok) {
      await refreshLocalModels();
      onToast(`Removed local model ${filename}.`);
    }
  };

  const handleRunAgent = async () => {
    if (!prompt.trim() || running) return;
    const newRunId = Math.random().toString(36).slice(2, 10);
    setRunId(newRunId);
    setRunning(true);
    setStatusLine('Starting ARIAN AI agent...');
    setSteps([]);
    setFilesCreated([]);
    setFilesModified([]);
    setTestResult(null);
    setFinalReport('');
    setErrorMsg('');
    setPendingApproval(null);

    const ctrl = new AbortController();
    abortRef.current = ctrl;

    try {
      const response = await fetch('/api/agent/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          runId: newRunId,
          prompt,
          projectPath: '.',
          language,
          requireApproval,
        }),
        signal: ctrl.signal,
      });

      if (!response.body) throw new Error('No response stream from agent');

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split('\n\n');
        buffer = events.pop() || '';

        for (const rawEv of events) {
          const line = rawEv.split('\n').find((l) => l.startsWith('data: '));
          if (!line) continue;
          const ev = JSON.parse(line.slice(6));

          if (ev.type === 'status') {
            setStatusLine(ev.message || '');
          } else if (ev.type === 'step_start') {
            const label = formatStepLabel(ev.tool, ev.args);
            setStatusLine(label);
            setSteps((prev) => [
              ...prev,
              { id: `${Date.now()}-${prev.length}`, tool: ev.tool, label, status: 'running' },
            ]);
          } else if (ev.type === 'step_done') {
            setSteps((prev) => {
              const next = [...prev];
              for (let i = next.length - 1; i >= 0; i--) {
                if (next[i].tool === ev.tool && next[i].status === 'running') {
                  const rejected = Boolean(ev.result?.rejected);
                  const failed = ev.result?.passed === false || ev.result?.ok === false || Boolean(ev.result?.error);
                  next[i] = {
                    ...next[i],
                    status: rejected || failed ? 'error' : 'done',
                    detail: rejected
                      ? String(ev.result?.reason || 'Rejected')
                      : ev.result?.error
                        ? String(ev.result.error)
                        : undefined,
                  };
                  break;
                }
              }
              return next;
            });
          } else if (ev.type === 'step_error') {
            setSteps((prev) => {
              const next = [...prev];
              for (let i = next.length - 1; i >= 0; i--) {
                if (next[i].tool === ev.tool && next[i].status === 'running') {
                  next[i] = { ...next[i], status: 'error', detail: ev.message };
                  break;
                }
              }
              return next;
            });
          } else if (ev.type === 'file_created' && ev.path) {
            setFilesCreated((prev) => (prev.includes(ev.path) ? prev : [...prev, ev.path]));
          } else if (ev.type === 'file_modified' && ev.path) {
            setFilesModified((prev) => (prev.includes(ev.path) ? prev : [...prev, ev.path]));
          } else if (ev.type === 'test_result') {
            setTestResult({ passed: Boolean(ev.passed), details: String(ev.details || '') });
          } else if (ev.type === 'approval_required') {
            setPendingApproval({
              approvalId: ev.approvalId,
              step: ev.step,
              preview: ev.preview,
            });
          } else if (ev.type === 'done') {
            setStatusLine('Completed');
            setFinalReport(ev.text || '');
            refreshProcesses();
          } else if (ev.type === 'error') {
            setStatusLine('Failed');
            setErrorMsg(ev.message || 'Execution error');
          }
        }
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setErrorMsg(err instanceof Error ? err.message : 'Agent stream failed');
        setStatusLine('Error');
      }
    } finally {
      setRunning(false);
      abortRef.current = null;
    }
  };

  const handleStopAgent = async () => {
    if (runId) {
      await fetch('/api/agent/stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ runId }),
      }).catch(() => {});
    }
    abortRef.current?.abort();
    setRunning(false);
    setStatusLine('Stopped by user');
  };

  const handleApproval = async (approved: boolean) => {
    if (!pendingApproval) return;
    const id = pendingApproval.approvalId;
    setPendingApproval(null);
    await fetch('/api/agent/approve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approvalId: id, approved }),
    });
  };

  const handleSaveSecret = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await fetch('/api/vault', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: secretName, value: secretValue }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to store token');
      setSecretValue('');
      await refreshVault();
      onToast(`Encrypted ${data.secret.name} stored in Vault.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Vault error', 'error');
    }
  };

  const handleDeleteSecret = async (name: string) => {
    await fetch(`/api/vault/${encodeURIComponent(name)}`, { method: 'DELETE' });
    await refreshVault();
    onToast(`Revoked ${name} from Vault.`);
  };

  const handleStartProcess = async () => {
    try {
      const res = await fetch('/api/processes/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: procName, command: procCommand, cwd: procCwd }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to start process');
      setSelectedProcId(data.process.id);
      await refreshProcesses();
      await refreshLogs(data.process.id);
      onToast(`Started ${data.process.name} (PID ${data.process.pid ?? 'active'}).`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Start failed', 'error');
    }
  };

  const handleProcAction = async (id: string, action: 'stop' | 'restart') => {
    await fetch(`/api/processes/${id}/${action}`, { method: 'POST' });
    setTimeout(() => {
      refreshProcesses();
      refreshLogs(id);
    }, 350);
  };

  const handleCheckTelegram = async () => {
    setTelegramCheck(null);
    const res = await fetch('/api/processes/telegram-check', { method: 'POST' });
    const data = await res.json();
    setTelegramCheck(data);
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-black p-3 sm:p-4">
      <div className="max-w-7xl mx-auto space-y-4">
        {/* Optional AI Mode Bar */}
        <div className="rounded-2xl border border-[#183A25] bg-[#080C09] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="text-xs font-mono font-semibold text-[#00FF41]">
              AI Runtime Mode (Optional — No Forced Downloads)
            </div>
            <div className="text-[11px] font-mono text-[#00CC33]/75">
              Keep AI turned off, use online Gemini, or optionally download a local GGUF model.
            </div>
          </div>

          <div className="grid grid-cols-3 gap-1.5 sm:flex sm:items-center">
            <button
              onClick={() => handleSelectMode('off')}
              className={`min-h-[40px] px-3 rounded-xl text-xs font-mono border flex items-center justify-center gap-1.5 transition-colors ${
                aiMode === 'off'
                  ? 'bg-[#00FF41] text-black border-[#00FF41] font-semibold'
                  : 'bg-[#0B120D] border-[#183A25] text-[#00CC33] hover:border-[#00FF41]'
              }`}
            >
              <PowerOff className="w-3.5 h-3.5 shrink-0" />
              Off
            </button>
            <button
              onClick={() => handleSelectMode('online')}
              className={`min-h-[40px] px-3 rounded-xl text-xs font-mono border flex items-center justify-center gap-1.5 transition-colors ${
                aiMode === 'online'
                  ? 'bg-[#00FF41] text-black border-[#00FF41] font-semibold'
                  : 'bg-[#0B120D] border-[#183A25] text-[#00CC33] hover:border-[#00FF41]'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              Online AI
            </button>
            <button
              onClick={() => handleSelectMode('local')}
              className={`min-h-[40px] px-3 rounded-xl text-xs font-mono border flex items-center justify-center gap-1.5 transition-colors ${
                aiMode === 'local'
                  ? 'bg-[#00FF41] text-black border-[#00FF41] font-semibold'
                  : 'bg-[#0B120D] border-[#183A25] text-[#00CC33] hover:border-[#00FF41]'
              }`}
            >
              <HardDriveDownload className="w-3.5 h-3.5 shrink-0" />
              Local GGUF
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Left Column: AI Mode Workspace */}
          <section className="lg:col-span-7">
            {aiMode === 'off' && (
              <div className="rounded-2xl border border-[#183A25] bg-[#080C09] p-6 space-y-3">
                <div className="flex items-center gap-2.5 text-sm font-mono font-semibold text-[#00FF41]">
                  <PowerOff className="w-4 h-4 text-[#00CC33]" />
                  AI Disabled — Pure Local Terminal Mode
                </div>
                <p className="text-xs font-mono text-[#00CC33]/85 leading-relaxed">
                  ARIAN TERMINAL is running without AI downloads or LLM requests. Your shell, file editor, package manager, Token Vault, and Bot Process Manager on the right remain 100% active.
                </p>
                <div className="flex flex-wrap gap-2 pt-1">
                  <button onClick={() => handleSelectMode('online')} className="arian-btn px-3.5 min-h-[40px]">
                    Enable Online AI
                  </button>
                  <button onClick={() => handleSelectMode('local')} className="arian-btn px-3.5 min-h-[40px]">
                    Browse Optional Local Models
                  </button>
                </div>
              </div>
            )}

            {aiMode === 'local' && (
              <div className="rounded-2xl border border-[#183A25] bg-[#080C09] p-4 space-y-4">
                <div className="flex items-start justify-between gap-2 border-b border-[#183A25] pb-3">
                  <div>
                    <h2 className="text-sm font-mono font-semibold text-[#00FF41] flex items-center gap-2">
                      <Cpu className="w-4 h-4" />
                      Optional Local GGUF Models
                    </h2>
                    <p className="text-[11px] font-mono text-[#00CC33]/80 mt-0.5">
                      Download only if you want offline weights inside workspace/.models. Never required.
                    </p>
                  </div>
                </div>

                <div className="space-y-3">
                  {localModels.map((model) => {
                    const isDownloading = downloadProgress?.modelId === model.id;
                    return (
                      <div
                        key={model.id}
                        className="rounded-xl border border-[#183A25] bg-black p-3.5 space-y-2.5"
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-xs font-mono font-semibold text-[#00FF41]">
                              {model.name}
                            </div>
                            <div className="text-[11px] font-mono text-[#00CC33]/75">
                              {model.sizeLabel} · {model.filename}
                            </div>
                          </div>

                          {model.installed ? (
                            <div className="flex items-center gap-2 shrink-0">
                              <span className="text-[11px] font-mono text-[#00FF41] tabular-nums">
                                Saved ({formatMb(model.installedBytes)})
                              </span>
                              <button
                                onClick={() => handleDeleteLocalModel(model.filename)}
                                className="arian-btn px-3 min-h-[38px] !text-[#FF3333] hover:!border-[#FF3333]"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                Delete
                              </button>
                            </div>
                          ) : isDownloading ? (
                            <button
                              onClick={() => handleCancelModelDownload(model.id)}
                              className="arian-btn px-3.5 min-h-[40px] !text-[#FFB020] hover:!border-[#FFB020]"
                            >
                              <X className="w-3.5 h-3.5" />
                              Cancel
                            </button>
                          ) : (
                            <button
                              onClick={() => handleDownloadLocalModel(model.id)}
                              disabled={Boolean(downloadProgress)}
                              className="arian-btn-primary px-3.5 min-h-[40px]"
                            >
                              <Download className="w-3.5 h-3.5" />
                              Download (Optional)
                            </button>
                          )}
                        </div>

                        <p className="text-[11px] font-mono text-[#00CC33]/80">{model.description}</p>

                        {isDownloading && downloadProgress && (
                          <div className="space-y-1.5 pt-1">
                            <div className="flex justify-between text-[11px] font-mono tabular-nums text-[#00FF41]">
                              <span>Status: {downloadProgress.status}</span>
                              <span>
                                {formatMb(downloadProgress.downloadedBytes)}
                                {downloadProgress.totalBytes > 0
                                  ? ` / ${formatMb(downloadProgress.totalBytes)} (${downloadProgress.percent}%)`
                                  : ''}
                              </span>
                            </div>
                            <div className="w-full h-2 rounded-full bg-[#080C09] border border-[#183A25] overflow-hidden">
                              <div
                                className="h-full bg-[#00FF41] transition-all duration-150"
                                style={{ width: `${downloadProgress.percent}%` }}
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {aiMode === 'online' && (
              <div className="rounded-2xl border border-[#183A25] bg-[#080C09] flex flex-col">
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-[#183A25]">
                  <div>
                    <h2 className="text-sm font-mono font-semibold text-[#00FF41]">
                      ARIAN AI — Autonomous Engineer
                    </h2>
                    <p className="text-[11px] font-mono text-[#00CC33]/75">
                      Observe · Plan · Execute · Test · Fix · Report
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => setLanguage('en')}
                      className={`min-h-[36px] px-3 text-xs font-mono rounded-xl border ${
                        language === 'en'
                          ? 'bg-[#00FF41] text-black border-[#00FF41] font-semibold'
                          : 'border-[#183A25] bg-[#0B120D] text-[#00CC33]'
                      }`}
                    >
                      EN
                    </button>
                    <button
                      onClick={() => setLanguage('bn')}
                      className={`min-h-[36px] px-3 text-xs font-mono rounded-xl border ${
                        language === 'bn'
                          ? 'bg-[#00FF41] text-black border-[#00FF41] font-semibold'
                          : 'border-[#183A25] bg-[#0B120D] text-[#00CC33]'
                      }`}
                    >
                      বাংলা
                    </button>
                  </div>
                </div>

                <div className="p-4 space-y-4">
                  <textarea
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    rows={4}
                    placeholder="Describe the software, Telegram bot, CLI tool, or debugging workflow..."
                    className="w-full bg-black border border-[#183A25] p-3 text-xs font-mono text-[#00FF41] rounded-xl focus:outline-none focus:border-[#00FF41]"
                  />

                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <label className="flex items-center gap-2.5 text-xs font-mono text-[#00CC33] min-h-[36px]">
                      <input
                        type="checkbox"
                        checked={requireApproval}
                        onChange={(e) => setRequireApproval(e.target.checked)}
                        className="w-4 h-4 accent-[#00FF41]"
                      />
                      Require approval before edits & commands
                    </label>

                    <div className="flex items-center gap-2">
                      {running ? (
                        <button
                          onClick={handleStopAgent}
                          className="min-h-[42px] px-4 rounded-xl bg-[#FF3333] text-black font-mono text-xs font-semibold flex items-center gap-1.5"
                        >
                          <Square className="w-3.5 h-3.5" />
                          Stop Execution
                        </button>
                      ) : (
                        <button
                          onClick={handleRunAgent}
                          className="arian-btn-primary px-4 min-h-[42px] w-full sm:w-auto"
                        >
                          <Play className="w-3.5 h-3.5" />
                          Execute Workflow
                        </button>
                      )}
                    </div>
                  </div>

                  {pendingApproval && (
                    <div className="border border-[#FFB020] bg-black p-3.5 rounded-xl space-y-2.5">
                      <div className="flex items-center gap-2 text-xs font-mono font-semibold text-[#FFB020]">
                        <ShieldAlert className="w-4 h-4" />
                        Approval Required: {pendingApproval.step}
                      </div>
                      <pre className="text-[11px] font-mono text-[#00FF41] bg-[#080C09] p-2.5 rounded-lg overflow-x-auto max-h-40">
                        {pendingApproval.preview}
                      </pre>
                      <div className="flex gap-2">
                        <button
                          onClick={() => handleApproval(true)}
                          className="arian-btn-primary px-3.5 min-h-[40px]"
                        >
                          Approve
                        </button>
                        <button
                          onClick={() => handleApproval(false)}
                          className="arian-btn px-3.5 min-h-[40px] !border-[#FF3333] !text-[#FF3333]"
                        >
                          Reject
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="border border-[#183A25] bg-black p-3 rounded-xl space-y-2">
                    <div className="flex items-center justify-between text-xs font-mono">
                      <span className="text-[#00CC33]">Status: {statusLine}</span>
                      <span className="tabular-nums text-[#00CC33]/75">{steps.length} ops</span>
                    </div>
                    {steps.length > 0 && (
                      <div className="space-y-1 max-h-56 overflow-y-auto pt-1">
                        {steps.map((s) => (
                          <div key={s.id} className="flex items-start gap-2 text-xs font-mono">
                            <span
                              className={`shrink-0 ${
                                s.status === 'done'
                                  ? 'text-[#00FF41]'
                                  : s.status === 'error'
                                    ? 'text-[#FF3333]'
                                    : 'text-[#FFB020]'
                              }`}
                            >
                              {s.status === 'done' ? '[✓]' : s.status === 'error' ? '[✗]' : '[…]'}
                            </span>
                            <div className="min-w-0">
                              <div className={s.status === 'error' ? 'text-[#FF3333]' : 'text-[#00FF41]'}>
                                {s.label}
                              </div>
                              {s.detail && <div className="text-[11px] text-[#FF3333]/90">{s.detail}</div>}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {(filesCreated.length > 0 || filesModified.length > 0) && (() => {
                    const samplePath = filesCreated[0] || filesModified[0] || '.';
                    const projectFolder = samplePath.includes('/') ? samplePath.split('/')[0] : '.';
                    return (
                      <div className="space-y-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <a
                            href={`/api/files/download-zip?path=${encodeURIComponent(projectFolder)}`}
                            download
                            className="arian-btn-primary px-3.5 min-h-[38px]"
                          >
                            <Download className="w-3.5 h-3.5" />
                            Download Project (.zip)
                          </a>
                          {onPreviewProject && (
                            <button
                              type="button"
                              onClick={() => onPreviewProject(projectFolder)}
                              className="arian-btn px-3.5 min-h-[38px]"
                            >
                              <Globe className="w-3.5 h-3.5" />
                              Preview on Localhost
                            </button>
                          )}
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div className="border border-[#183A25] bg-black p-3 rounded-xl">
                            <div className="text-[11px] font-mono text-[#00CC33] mb-1.5">
                              CREATED ({filesCreated.length})
                            </div>
                            <div className="space-y-1 max-h-36 overflow-y-auto">
                              {filesCreated.map((fp) => (
                                <div key={fp} className="flex items-center justify-between gap-2 min-h-[34px]">
                                  <button
                                    onClick={() => onOpenFileInEditor(fp)}
                                    className="flex items-center gap-1.5 text-xs font-mono text-[#00FF41] hover:underline truncate flex-1 text-left"
                                  >
                                    <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                                    <span className="truncate">{fp}</span>
                                  </button>
                                  <a
                                    href={`/api/files/download?path=${encodeURIComponent(fp)}`}
                                    download
                                    className="arian-btn w-8 h-8 shrink-0"
                                    title={`Download ${fp}`}
                                  >
                                    <Download className="w-3.5 h-3.5" />
                                  </a>
                                </div>
                              ))}
                            </div>
                          </div>
                          <div className="border border-[#183A25] bg-black p-3 rounded-xl">
                            <div className="text-[11px] font-mono text-[#00CC33] mb-1.5">
                              MODIFIED ({filesModified.length})
                            </div>
                            <div className="space-y-1 max-h-36 overflow-y-auto">
                              {filesModified.map((fp) => (
                                <div key={fp} className="flex items-center justify-between gap-2 min-h-[34px]">
                                  <button
                                    onClick={() => onOpenFileInEditor(fp)}
                                    className="flex items-center gap-1.5 text-xs font-mono text-[#00FF41] hover:underline truncate flex-1 text-left"
                                  >
                                    <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                                    <span className="truncate">{fp}</span>
                                  </button>
                                  <a
                                    href={`/api/files/download?path=${encodeURIComponent(fp)}`}
                                    download
                                    className="arian-btn w-8 h-8 shrink-0"
                                    title={`Download ${fp}`}
                                  >
                                    <Download className="w-3.5 h-3.5" />
                                  </a>
                                </div>
                              ))}
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })()}

                  {testResult && (
                    <div
                      className={`border p-3 rounded-xl ${
                        testResult.passed ? 'border-[#00FF41]/60 bg-black' : 'border-[#FF3333] bg-black'
                      }`}
                    >
                      <div
                        className={`flex items-center gap-1.5 text-xs font-mono font-semibold mb-1.5 ${
                          testResult.passed ? 'text-[#00FF41]' : 'text-[#FF3333]'
                        }`}
                      >
                        {testResult.passed ? <Check className="w-4 h-4" /> : <X className="w-4 h-4" />}
                        Automated Syntax & Unit Tests {testResult.passed ? 'Passed' : 'Failed'}
                      </div>
                      <pre className="text-[11px] font-mono text-[#00CC33] whitespace-pre-wrap max-h-40 overflow-y-auto">
                        {testResult.details}
                      </pre>
                    </div>
                  )}

                  {errorMsg && (
                    <div className="border border-[#FF3333] bg-black p-3 rounded-xl text-xs font-mono text-[#FF3333]">
                      {errorMsg}
                    </div>
                  )}

                  {finalReport && (
                    <div className="border border-[#183A25] bg-black p-3 rounded-xl space-y-1">
                      <div className="text-[11px] font-mono text-[#00CC33]">AGENT REPORT</div>
                      <div className="text-xs font-mono text-[#00FF41] whitespace-pre-wrap">{finalReport}</div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>

          {/* Right Column: Secure Token Vault & Bot / Project Lifecycle */}
          <section className="lg:col-span-5 space-y-4">
            <div className="rounded-2xl border border-[#183A25] bg-[#080C09] p-4 space-y-3">
              <div className="flex items-center gap-2 text-sm font-mono font-semibold text-[#00FF41]">
                <KeyRound className="w-4 h-4" />
                Secure Token Vault (AES-256-GCM)
              </div>
              <p className="text-[11px] font-mono text-[#00CC33]/80">
                Encrypted on server, redacted from logs, never sent to AI models, injected only into child process env vars.
              </p>

              <form onSubmit={handleSaveSecret} className="space-y-2.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    value={secretName}
                    onChange={(e) => setSecretName(e.target.value)}
                    placeholder="TELEGRAM_BOT_TOKEN"
                    className="bg-black border border-[#183A25] px-3 min-h-[42px] text-xs font-mono text-[#00FF41] rounded-xl focus:outline-none focus:border-[#00FF41]"
                  />
                  <input
                    type="password"
                    value={secretValue}
                    onChange={(e) => setSecretValue(e.target.value)}
                    placeholder="Paste secret token..."
                    autoComplete="off"
                    className="bg-black border border-[#183A25] px-3 min-h-[42px] text-xs font-mono text-[#00FF41] rounded-xl focus:outline-none focus:border-[#00FF41]"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button type="submit" className="arian-btn-primary px-3 min-h-[40px]">
                    Save Token
                  </button>
                  <button
                    type="button"
                    onClick={handleCheckTelegram}
                    className="arian-btn px-3 min-h-[40px]"
                  >
                    Verify Bot
                  </button>
                </div>
              </form>

              {telegramCheck && (
                <div
                  className={`text-xs font-mono p-2.5 rounded-xl border ${
                    telegramCheck.ok
                      ? 'border-[#00FF41]/60 text-[#00FF41] bg-black'
                      : 'border-[#FF3333] text-[#FF3333] bg-black'
                  }`}
                >
                  {telegramCheck.ok
                    ? `Connected: @${telegramCheck.username} (${telegramCheck.firstName})`
                    : telegramCheck.error}
                </div>
              )}

              <div className="space-y-1.5">
                {secrets.length === 0 ? (
                  <div className="text-xs font-mono text-[#00CC33]/60">No stored secrets.</div>
                ) : (
                  secrets.map((s) => (
                    <div
                      key={s.name}
                      className="flex items-center justify-between px-3 py-2 border border-[#183A25] bg-black rounded-xl"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-mono text-[#00FF41]">{s.name}</div>
                        <div className="text-[11px] font-mono text-[#00CC33]/75">{s.maskedPreview}</div>
                      </div>
                      <button
                        onClick={() => handleDeleteSecret(s.name)}
                        className="arian-btn w-9 h-9 !text-[#00CC33] hover:!text-[#FF3333] hover:!border-[#FF3333]"
                        title="Revoke secret"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="rounded-2xl border border-[#183A25] bg-[#080C09] p-4 space-y-3">
              <div className="flex items-center gap-2 text-sm font-mono font-semibold text-[#00FF41]">
                <Terminal className="w-4 h-4" />
                Project & Bot Lifecycle
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  value={procName}
                  onChange={(e) => setProcName(e.target.value)}
                  placeholder="Name"
                  className="bg-black border border-[#183A25] px-3 min-h-[42px] text-xs font-mono text-[#00FF41] rounded-xl focus:outline-none focus:border-[#00FF41]"
                />
                <input
                  value={procCwd}
                  onChange={(e) => setProcCwd(e.target.value)}
                  placeholder="Folder"
                  className="bg-black border border-[#183A25] px-3 min-h-[42px] text-xs font-mono text-[#00FF41] rounded-xl focus:outline-none focus:border-[#00FF41]"
                />
                <input
                  value={procCommand}
                  onChange={(e) => setProcCommand(e.target.value)}
                  placeholder="python3 bot.py"
                  className="bg-black border border-[#183A25] px-3 min-h-[42px] text-xs font-mono text-[#00FF41] rounded-xl focus:outline-none focus:border-[#00FF41]"
                />
              </div>
              <button
                onClick={handleStartProcess}
                className="arian-btn-primary px-4 min-h-[42px] w-full sm:w-auto"
              >
                <Play className="w-3.5 h-3.5" />
                Start Project Process
              </button>

              <div className="space-y-1.5">
                {processes.map((p) => (
                  <div
                    key={p.id}
                    onClick={() => setSelectedProcId(p.id)}
                    className={`flex items-center justify-between gap-2 p-3 rounded-xl border cursor-pointer ${
                      selectedProcId === p.id ? 'border-[#00FF41] bg-black' : 'border-[#183A25] bg-black/60'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-mono text-[#00FF41] truncate">
                        {p.name} ({p.status})
                      </div>
                      <div className="text-[11px] font-mono text-[#00CC33]/75 truncate">
                        {p.command} · {p.cwd}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                      <button
                        onClick={() => handleProcAction(p.id, 'restart')}
                        className="arian-btn w-9 h-9"
                        title="Restart"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => handleProcAction(p.id, 'stop')}
                        className="arian-btn w-9 h-9 !text-[#FF3333] hover:!border-[#FF3333]"
                        title="Stop"
                      >
                        <Square className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {selectedProcId && (
                <div className="border border-[#183A25] bg-black p-3 rounded-xl">
                  <div className="text-[11px] font-mono text-[#00CC33] mb-1">PROCESS LOGS (REDACTED)</div>
                  <pre className="text-[11px] font-mono text-[#00FF41] max-h-48 overflow-y-auto whitespace-pre-wrap">
                    {procLogs.length > 0 ? procLogs.join('\n') : 'No log output yet.'}
                  </pre>
                </div>
              )}

              <p className="text-[11px] font-mono text-[#FFB020]/90">
                Note: Android OS foreground services keep sessions alive while open/backgrounded, though strict vendor battery savers may throttle heavy 24/7 bots compared to a dedicated VPS.
              </p>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};

function formatStepLabel(tool: string, args?: Record<string, unknown>): string {
  switch (tool) {
    case 'create_directory':
      return `Create directory ${args?.dirPath || ''}`;
    case 'create_file':
      return `Create file ${args?.filePath || ''}`;
    case 'edit_file':
      return `Edit file ${args?.filePath || ''}`;
    case 'read_file':
      return `Read ${args?.filePath || ''}`;
    case 'list_files':
      return `List files in ${args?.dirPath || '.'}`;
    case 'install_dependency':
      return `Install ${args?.ecosystem || ''} packages`;
    case 'run_tests':
      return `Run syntax & unit tests in ${args?.projectPath || '.'}`;
    case 'run_terminal_command':
      return `Run: ${args?.command || ''}`;
    case 'start_project':
      return `Start project: ${args?.command || ''}`;
    case 'browser_search':
      return `Search docs: ${args?.query || ''}`;
    default:
      return `${tool}`;
  }
}
