import { Cpu, HardDrive, RefreshCw } from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import type { ManagedProcess, TerminalSession } from '../types';

interface SystemSnapshot {
  hostname: string;
  platform: string;
  release: string;
  arch: string;
  uptimeSeconds: number;
  nodeVersion: string;
  pythonVersion: string;
  cpuModel: string;
  cpuCores: number;
  loadAvg: number[];
  memory: { totalBytes: number; freeBytes: number; usedBytes: number };
  disk: { totalKb: number; usedKb: number; availKb: number; usePercent: string };
  activeSessions: TerminalSession[];
  managedProcesses: ManagedProcess[];
}

function fmtMb(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

export const SystemMonitorPanel: React.FC = () => {
  const [data, setData] = useState<SystemSnapshot | null>(null);

  const fetchMetrics = useCallback(async () => {
    try {
      const res = await fetch('/api/system');
      if (res.ok) setData(await res.json());
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    fetchMetrics();
    const id = setInterval(fetchMetrics, 3000);
    return () => clearInterval(id);
  }, [fetchMetrics]);

  if (!data) {
    return (
      <div className="flex-1 flex items-center justify-center bg-black text-xs font-mono text-[#00CC33]">
        Reading Linux system telemetry...
      </div>
    );
  }

  const memPct = Math.round((data.memory.usedBytes / data.memory.totalBytes) * 100);

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-black p-3 sm:p-4">
      <div className="max-w-7xl mx-auto space-y-4">
        <div className="flex items-center justify-between gap-3 border border-[#183A25] bg-[#080C09] px-4 py-3 rounded-2xl">
          <div className="min-w-0">
            <h2 className="text-sm font-mono font-semibold text-[#00FF41] truncate">
              System Monitor — {data.hostname}
            </h2>
            <p className="text-xs font-mono text-[#00CC33]/80 truncate">
              {data.platform} {data.release} · {data.arch} · {data.nodeVersion} · {data.pythonVersion}
            </p>
          </div>
          <button
            onClick={fetchMetrics}
            className="arian-btn px-3.5 min-h-[38px]"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="border border-[#183A25] bg-[#080C09] p-4 rounded-2xl space-y-2">
            <div className="flex items-center gap-2 text-xs font-mono text-[#00CC33]">
              <Cpu className="w-4 h-4 text-[#00FF41]" />
              CPU & LOAD
            </div>
            <div className="text-sm font-mono font-semibold text-[#00FF41] truncate">{data.cpuModel}</div>
            <div className="text-xs font-mono tabular-nums text-[#00CC33]">
              Cores: {data.cpuCores} · Load: {data.loadAvg.map((n) => n.toFixed(2)).join(' / ')}
            </div>
          </div>

          <div className="border border-[#183A25] bg-[#080C09] p-4 rounded-2xl space-y-2">
            <div className="text-xs font-mono text-[#00CC33]">MEMORY USAGE</div>
            <div className="text-sm font-mono font-semibold tabular-nums text-[#00FF41]">
              {fmtMb(data.memory.usedBytes)} / {fmtMb(data.memory.totalBytes)} ({memPct}%)
            </div>
            <div className="w-full h-2 bg-black border border-[#183A25] rounded-full overflow-hidden">
              <div className="h-full bg-[#00FF41]" style={{ width: `${memPct}%` }} />
            </div>
          </div>

          <div className="border border-[#183A25] bg-[#080C09] p-4 rounded-2xl space-y-2">
            <div className="flex items-center gap-2 text-xs font-mono text-[#00CC33]">
              <HardDrive className="w-4 h-4 text-[#00FF41]" />
              WORKSPACE STORAGE
            </div>
            <div className="text-sm font-mono font-semibold tabular-nums text-[#00FF41]">
              {Math.round(data.disk.usedKb / 1024)} MB used · {Math.round(data.disk.availKb / 1024)} MB free ({data.disk.usePercent})
            </div>
            <div className="text-xs font-mono tabular-nums text-[#00CC33]">
              System uptime: {Math.floor(data.uptimeSeconds / 60)} min
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="border border-[#183A25] bg-[#080C09] p-4 rounded-2xl space-y-2">
            <h3 className="text-xs font-mono font-semibold text-[#00FF41]">
              ACTIVE TERMINAL SESSIONS ({data.activeSessions.length})
            </h3>
            <div className="space-y-1.5">
              {data.activeSessions.map((s) => (
                <div key={s.id} className="flex justify-between px-3 py-2.5 border border-[#183A25] bg-black rounded-xl text-xs font-mono">
                  <span className="text-[#00FF41]">{s.name}</span>
                  <span className="text-[#00CC33]/80">
                    {s.alive ? 'running' : 'stopped'} · {s.cwd}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="border border-[#183A25] bg-[#080C09] p-4 rounded-2xl space-y-2">
            <h3 className="text-xs font-mono font-semibold text-[#00FF41]">
              MANAGED PROJECT PROCESSES ({data.managedProcesses.length})
            </h3>
            {data.managedProcesses.length === 0 ? (
              <p className="text-xs font-mono text-[#00CC33]/60">No background bot or project processes running.</p>
            ) : (
              <div className="space-y-1.5">
                {data.managedProcesses.map((p) => (
                  <div key={p.id} className="flex justify-between px-3 py-2.5 border border-[#183A25] bg-black rounded-xl text-xs font-mono">
                    <span className="text-[#00FF41]">{p.name} ({p.command})</span>
                    <span className="tabular-nums text-[#00CC33]">
                      {p.status} · PID {p.pid ?? '-'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
