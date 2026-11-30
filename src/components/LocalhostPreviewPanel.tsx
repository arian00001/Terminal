import {
  Folder,
  Globe,
  Monitor,
  Play,
  RefreshCw,
  Smartphone,
  Square,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import type { FileEntry, ManagedProcess } from '../types';

interface Props {
  initialProjectPath?: string | null;
  initialPort?: number | null;
  onClearInitialTarget?: () => void;
  onToast: (msg: string, tone?: 'info' | 'warn' | 'error') => void;
}

export const LocalhostPreviewPanel: React.FC<Props> = ({
  initialProjectPath,
  initialPort,
  onClearInitialTarget,
  onToast,
}) => {
  const [portInput, setPortInput] = useState<string>('4173');
  const [subPath, setSubPath] = useState<string>('/');
  const [activePort, setActivePort] = useState<number>(4173);
  const [reloadNonce, setReloadNonce] = useState<number>(0);
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop');

  const [listeningPorts, setListeningPorts] = useState<number[]>([]);
  const [managedServers, setManagedServers] = useState<ManagedProcess[]>([]);
  const [folders, setFolders] = useState<string[]>(['.']);
  const [selectedFolder, setSelectedFolder] = useState<string>('.');
  const [starting, setStarting] = useState<boolean>(false);

  const loadServers = useCallback(async () => {
    try {
      const [srvRes, dirRes] = await Promise.all([
        fetch('/api/preview/servers'),
        fetch('/api/files/list?path=.'),
      ]);
      if (srvRes.ok) {
        const d = await srvRes.json();
        setListeningPorts(Array.isArray(d.listeningPorts) ? d.listeningPorts : []);
        setManagedServers(Array.isArray(d.managed) ? d.managed : []);
      }
      if (dirRes.ok) {
        const fd = await dirRes.json();
        const dirs = (Array.isArray(fd.entries) ? fd.entries : [])
          .filter((e: FileEntry) => e.isDirectory && !e.name.startsWith('.'))
          .map((e: FileEntry) => e.path);
        setFolders(['.', ...dirs]);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    loadServers();
    const timer = setInterval(loadServers, 4000);
    return () => clearInterval(timer);
  }, [loadServers]);

  const handleStartStatic = useCallback(
    async (folderToServe: string) => {
      setStarting(true);
      try {
        const res = await fetch('/api/preview/start-static', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ projectPath: folderToServe }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not start preview server');
        setActivePort(data.port);
        setPortInput(String(data.port));
        setSubPath('/');
        setTimeout(() => {
          setReloadNonce((n) => n + 1);
          loadServers();
        }, 400);
        onToast(`Localhost preview active on port ${data.port} (${folderToServe}).`);
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Preview error', 'error');
      } finally {
        setStarting(false);
      }
    },
    [loadServers, onToast],
  );

  useEffect(() => {
    if (initialPort && initialPort >= 1024) {
      setActivePort(initialPort);
      setPortInput(String(initialPort));
      setReloadNonce((n) => n + 1);
      onClearInitialTarget?.();
    } else if (initialProjectPath) {
      setSelectedFolder(initialProjectPath);
      handleStartStatic(initialProjectPath);
      onClearInitialTarget?.();
    }
  }, [initialPort, initialProjectPath, onClearInitialTarget, handleStartStatic]);

  const handleConnectPort = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = Number(portInput.trim());
    if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535 || parsed === 3000) {
      onToast('Enter a valid port between 1024 and 65535 (excluding 3000).', 'error');
      return;
    }
    setActivePort(parsed);
    setReloadNonce((n) => n + 1);
  };

  const handleStopManaged = async (id: string) => {
    await fetch(`/api/processes/${id}/stop`, { method: 'POST' });
    setTimeout(loadServers, 350);
  };

  const normalizedSubPath = subPath.startsWith('/') ? subPath : `/${subPath}`;
  const iframeSrc = `/preview/${activePort}${normalizedSubPath}${normalizedSubPath.includes('?') ? '&' : '?'}_arian=${reloadNonce}`;

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-black overflow-hidden">
      {/* Top Preview Controls */}
      <div className="border-b border-[#183A25] bg-[#080C09] p-3 space-y-2.5 shrink-0">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
          {/* Connect to any Localhost Port */}
          <form onSubmit={handleConnectPort} className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5 text-xs font-mono text-[#00FF41]">
              <Globe className="w-4 h-4 shrink-0" />
              <span>127.0.0.1:</span>
            </div>
            <input
              value={portInput}
              onChange={(e) => setPortInput(e.target.value)}
              placeholder="4173"
              inputMode="numeric"
              className="w-20 bg-black border border-[#183A25] px-2.5 min-h-[38px] text-xs font-mono tabular-nums text-[#00FF41] rounded-xl focus:outline-none focus:border-[#00FF41]"
            />
            <input
              value={subPath}
              onChange={(e) => setSubPath(e.target.value)}
              placeholder="/"
              className="w-28 sm:w-40 bg-black border border-[#183A25] px-2.5 min-h-[38px] text-xs font-mono text-[#00FF41] rounded-xl focus:outline-none focus:border-[#00FF41]"
            />
            <button type="submit" className="arian-btn px-3 min-h-[38px]">
              Load Port
            </button>
            <button
              type="button"
              onClick={() => setReloadNonce((n) => n + 1)}
              className="arian-btn w-[38px] min-h-[38px]"
              title="Reload Preview"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </form>

          {/* One-Tap Folder Static Server + Viewport Switcher */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5">
              <Folder className="w-3.5 h-3.5 text-[#FFB020] shrink-0" />
              <select
                value={selectedFolder}
                onChange={(e) => setSelectedFolder(e.target.value)}
                className="bg-black border border-[#183A25] px-2.5 min-h-[38px] text-xs font-mono text-[#00FF41] rounded-xl focus:outline-none focus:border-[#00FF41]"
              >
                {folders.map((f) => (
                  <option key={f} value={f}>
                    {f === '.' ? '~/workspace' : f}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              onClick={() => handleStartStatic(selectedFolder)}
              disabled={starting}
              className="arian-btn-primary px-3.5 min-h-[38px]"
            >
              <Play className="w-3.5 h-3.5" />
              {starting ? 'Starting...' : 'Serve Folder'}
            </button>

            <div className="hidden sm:flex items-center rounded-xl border border-[#183A25] bg-[#0B120D] overflow-hidden min-h-[38px]">
              <button
                type="button"
                onClick={() => setViewport('desktop')}
                className={`px-2.5 h-full flex items-center gap-1 text-xs font-mono ${
                  viewport === 'desktop' ? 'bg-[#00FF41] text-black font-semibold' : 'text-[#00CC33]'
                }`}
                title="Full Width Preview"
              >
                <Monitor className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setViewport('mobile')}
                className={`px-2.5 h-full flex items-center gap-1 text-xs font-mono ${
                  viewport === 'mobile' ? 'bg-[#00FF41] text-black font-semibold' : 'text-[#00CC33]'
                }`}
                title="Mobile Phone Viewport (390px)"
              >
                <Smartphone className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Active Localhost Ports Strip */}
        {(listeningPorts.length > 0 || managedServers.length > 0) && (
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pt-0.5">
            <span className="text-[11px] font-mono text-[#00CC33]/75 shrink-0">Active ports:</span>
            {listeningPorts.map((p) => (
              <button
                key={p}
                onClick={() => {
                  setActivePort(p);
                  setPortInput(String(p));
                  setReloadNonce((n) => n + 1);
                }}
                className={`min-h-[32px] px-2.5 rounded-xl text-[11px] font-mono tabular-nums border shrink-0 transition-colors ${
                  activePort === p
                    ? 'bg-[#00FF41] text-black border-[#00FF41] font-semibold'
                    : 'bg-[#0B120D] border-[#183A25] text-[#00FF41] hover:border-[#00FF41]'
                }`}
              >
                :{p}
              </button>
            ))}
            {managedServers
              .filter((m) => m.command.includes('http.server'))
              .map((m) => (
                <button
                  key={m.id}
                  onClick={() => handleStopManaged(m.id)}
                  className="min-h-[32px] px-2.5 rounded-xl text-[11px] font-mono border border-[#183A25] text-[#FF3333] hover:border-[#FF3333] flex items-center gap-1 shrink-0"
                  title={`Stop ${m.name}`}
                >
                  <Square className="w-3 h-3" />
                  Stop {m.cwd}
                </button>
              ))}
          </div>
        )}
      </div>

      {/* Live Preview Canvas */}
      <div className="flex-1 min-h-0 bg-[#050806] flex items-center justify-center p-2 sm:p-3 overflow-auto">
        <div
          className={`h-full bg-white rounded-2xl border border-[#183A25] overflow-hidden shadow-2xl transition-all ${
            viewport === 'mobile' ? 'w-[390px] max-w-full' : 'w-full'
          }`}
        >
          <iframe
            key={iframeSrc}
            src={iframeSrc}
            title={`Localhost Preview :${activePort}`}
            className="w-full h-full border-0 bg-black"
          />
        </div>
      </div>
    </div>
  );
};
