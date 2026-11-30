import { CheckCircle2, Download, Package, Search, XCircle } from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';

interface Props {
  onToast: (msg: string, tone?: 'info' | 'warn' | 'error') => void;
}

export const PackageManagerPanel: React.FC<Props> = ({ onToast }) => {
  const [ecosystem, setEcosystem] = useState<'npm' | 'pypi'>('npm');
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<
    Array<{ name: string; version: string; description: string; homepage?: string }>
  >([]);
  const [installed, setInstalled] = useState<{
    aptPackages: Array<{ name: string; version: string; description: string }>;
    npmPackages: Array<{ name: string; version: string }>;
  }>({ aptPackages: [], npmPackages: [] });
  const [diagnostics, setDiagnostics] = useState<{
    arch: string;
    platform: string;
    compatibilityNote: string;
    checks: Array<{ tool: string; available: boolean; detail: string }>;
  } | null>(null);
  const [installingPkg, setInstallingPkg] = useState<string | null>(null);
  const [installLog, setInstallLog] = useState('');

  const loadData = useCallback(async () => {
    try {
      const [instRes, diagRes] = await Promise.all([
        fetch('/api/packages/installed'),
        fetch('/api/packages/diagnostics'),
      ]);
      if (instRes.ok) setInstalled(await instRes.json());
      if (diagRes.ok) setDiagnostics(await diagRes.json());
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return;
    setSearching(true);
    try {
      const res = await fetch(
        `/api/packages/search?ecosystem=${ecosystem}&q=${encodeURIComponent(query.trim())}`,
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Search failed');
      setSearchResults(data.results || []);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Package search error', 'error');
    } finally {
      setSearching(false);
    }
  };

  const handleInstall = async (pkgName: string) => {
    setInstallingPkg(pkgName);
    setInstallLog('');
    try {
      const res = await fetch('/api/packages/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ecosystem, packageName: pkgName, projectPath: '.' }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Install failed');
      setInstallLog(data.output || `Installed ${pkgName}`);
      onToast(`Installed ${pkgName} into workspace.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Install failed';
      setInstallLog(msg);
      onToast(msg, 'error');
    } finally {
      setInstallingPkg(null);
    }
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-black p-3 sm:p-4">
      <div className="max-w-7xl mx-auto space-y-4">
        {/* Runtime & Repository Diagnostics */}
        {diagnostics && (
          <div className="border border-[#183A25] bg-[#080C09] p-4 rounded-2xl space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-mono font-semibold text-[#00FF41]">
                Toolchain & Package Compatibility Diagnostics
              </h2>
              <span className="text-xs font-mono text-[#00CC33]">
                {diagnostics.platform} · {diagnostics.arch}
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
              {diagnostics.checks.map((c) => (
                <div key={c.tool} className="border border-[#183A25] bg-black p-2.5 rounded-xl space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-mono font-semibold text-[#00FF41]">{c.tool}</span>
                    {c.available ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-[#00FF41]" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5 text-[#FF3333]" />
                    )}
                  </div>
                  <div className="text-[10px] font-mono text-[#00CC33]/75 truncate" title={c.detail}>
                    {c.detail}
                  </div>
                </div>
              ))}
            </div>
            <p className="text-xs font-mono text-[#FFB020]/90">{diagnostics.compatibilityNote}</p>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Live Registry Search */}
          <section className="lg:col-span-7 border border-[#183A25] bg-[#080C09] p-4 rounded-2xl space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-mono font-semibold text-[#00FF41]">Search Package Registries</h3>
              <div className="flex gap-1.5">
                <button
                  onClick={() => setEcosystem('npm')}
                  className={`min-h-[36px] px-3 text-xs font-mono rounded-xl border ${
                    ecosystem === 'npm'
                      ? 'bg-[#00FF41] text-black border-[#00FF41] font-semibold'
                      : 'border-[#183A25] bg-[#0B120D] text-[#00CC33]'
                  }`}
                >
                  npm
                </button>
                <button
                  onClick={() => setEcosystem('pypi')}
                  className={`min-h-[36px] px-3 text-xs font-mono rounded-xl border ${
                    ecosystem === 'pypi'
                      ? 'bg-[#00FF41] text-black border-[#00FF41] font-semibold'
                      : 'border-[#183A25] bg-[#0B120D] text-[#00CC33]'
                  }`}
                >
                  PyPI
                </button>
              </div>
            </div>

            <form onSubmit={handleSearch} className="flex gap-2">
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={ecosystem === 'npm' ? 'Search npm packages (e.g. telegraf)...' : 'Exact PyPI package...'}
                className="flex-1 bg-black border border-[#183A25] px-3 min-h-[42px] text-xs font-mono text-[#00FF41] rounded-xl focus:outline-none focus:border-[#00FF41]"
              />
              <button
                type="submit"
                disabled={searching}
                className="arian-btn-primary px-4 min-h-[42px]"
              >
                <Search className="w-3.5 h-3.5" />
                {searching ? '...' : 'Search'}
              </button>
            </form>

            {installLog && (
              <pre className="border border-[#183A25] bg-black p-2.5 text-[11px] font-mono text-[#00FF41] rounded-xl max-h-32 overflow-y-auto whitespace-pre-wrap">
                {installLog}
              </pre>
            )}

            <div className="space-y-2 max-h-96 overflow-y-auto">
              {searchResults.length === 0 ? (
                <p className="text-xs font-mono text-[#00CC33]/60">
                  Query live npm or PyPI registries to inspect versions, metadata, and install packages.
                </p>
              ) : (
                searchResults.map((pkg) => (
                  <div
                    key={pkg.name}
                    className="flex items-start justify-between gap-3 p-3 border border-[#183A25] bg-black rounded-xl"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-mono font-semibold text-[#00FF41]">
                        {pkg.name} <span className="text-[#00CC33]">v{pkg.version}</span>
                      </div>
                      <p className="text-[11px] font-mono text-[#00CC33]/80 mt-0.5">{pkg.description}</p>
                    </div>
                    <button
                      onClick={() => handleInstall(pkg.name)}
                      disabled={installingPkg === pkg.name}
                      className="arian-btn px-3 min-h-[38px]"
                    >
                      <Download className="w-3.5 h-3.5" />
                      {installingPkg === pkg.name ? 'Installing...' : 'Install'}
                    </button>
                  </div>
                ))
              )}
            </div>
          </section>

          {/* Installed System & Project Packages */}
          <section className="lg:col-span-5 border border-[#183A25] bg-[#080C09] p-4 rounded-2xl space-y-3">
            <div className="flex items-center gap-2 text-sm font-mono font-semibold text-[#00FF41]">
              <Package className="w-4 h-4" />
              Installed Packages ({installed.aptPackages.length + installed.npmPackages.length})
            </div>

            <div className="space-y-2 max-h-[28rem] overflow-y-auto">
              <div className="text-[11px] font-mono text-[#00CC33]">RUNTIME NPM DEPENDENCIES</div>
              {installed.npmPackages.map((p) => (
                <div key={p.name} className="flex justify-between px-3 py-2 border border-[#183A25] bg-black rounded-xl text-xs font-mono">
                  <span className="text-[#00FF41]">{p.name}</span>
                  <span className="tabular-nums text-[#00CC33]">{p.version}</span>
                </div>
              ))}

              <div className="text-[11px] font-mono text-[#00CC33] pt-2">SYSTEM DPKG PACKAGES (SAMPLE)</div>
              {installed.aptPackages.map((p) => (
                <div key={p.name} className="px-3 py-2 border border-[#183A25] bg-black rounded-xl">
                  <div className="flex justify-between text-xs font-mono">
                    <span className="text-[#00FF41]">{p.name}</span>
                    <span className="tabular-nums text-[#00CC33]/75">{p.version}</span>
                  </div>
                  <div className="text-[10px] font-mono text-[#00CC33]/65 truncate">{p.description}</div>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
