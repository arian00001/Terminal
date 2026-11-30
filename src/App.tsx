import {
  Activity,
  BookOpen,
  Bot,
  FolderOpen,
  Globe,
  MoreHorizontal,
  Package,
  PanelLeft,
  Plus,
  Smartphone,
  Terminal as TerminalIcon,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { AndroidStudioPanel } from './components/AndroidStudioPanel';
import { ArianAgentPanel } from './components/ArianAgentPanel';
import { DocsAboutPanel } from './components/DocsAboutPanel';
import { FileManagerPanel } from './components/FileManagerPanel';
import { LocalhostPreviewPanel } from './components/LocalhostPreviewPanel';
import { PackageManagerPanel } from './components/PackageManagerPanel';
import { SystemMonitorPanel } from './components/SystemMonitorPanel';
import { TerminalWorkspace } from './components/TerminalWorkspace';
import type { MainTab, TerminalSession } from './types';

export default function App() {
  const [activeTab, setActiveTab] = useState<MainTab>('terminal');
  const [sessions, setSessions] = useState<TerminalSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>('');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [fileToOpen, setFileToOpen] = useState<string | null>(null);
  const [previewProjectPath, setPreviewProjectPath] = useState<string | null>(null);
  const [toast, setToast] = useState<{ msg: string; tone?: 'info' | 'warn' | 'error' } | null>(null);

  const showToast = useCallback((msg: string, tone: 'info' | 'warn' | 'error' = 'info') => {
    setToast({ msg, tone });
    setTimeout(() => {
      setToast((cur) => (cur?.msg === msg ? null : cur));
    }, 4500);
  }, []);

  const loadSessions = useCallback(async () => {
    try {
      const res = await fetch('/api/sessions');
      const data = await res.json();
      if (Array.isArray(data.sessions) && data.sessions.length > 0) {
        setSessions(data.sessions);
        setActiveSessionId((cur) =>
          cur && data.sessions.some((s: TerminalSession) => s.id === cur) ? cur : data.sessions[0].id,
        );
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    loadSessions();
  }, [loadSessions]);

  const handleCreateSession = useCallback(
    async (opts?: { name?: string; cwd?: string }): Promise<TerminalSession | null> => {
      try {
        const res = await fetch('/api/sessions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(opts || {}),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to create session');
        await loadSessions();
        setActiveSessionId(data.session.id);
        setActiveTab('terminal');
        return data.session;
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Session error', 'error');
        return null;
      }
    },
    [loadSessions, showToast],
  );

  const handleRenameSession = useCallback(
    async (id: string, name: string) => {
      const res = await fetch(`/api/sessions/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      if (res.ok) await loadSessions();
    },
    [loadSessions],
  );

  const handleCloseSession = useCallback(
    async (id: string) => {
      await fetch(`/api/sessions/${id}`, { method: 'DELETE' });
      const res = await fetch('/api/sessions');
      const data = await res.json();
      if (Array.isArray(data.sessions)) {
        setSessions(data.sessions);
        if (activeSessionId === id && data.sessions.length > 0) {
          setActiveSessionId(data.sessions[0].id);
        }
      }
    },
    [activeSessionId],
  );

  const handleRunInTerminal = useCallback(
    async (command: string) => {
      let targetId = activeSessionId;
      if (!targetId) {
        const created = await handleCreateSession();
        if (!created) return;
        targetId = created.id;
      }
      const res = await fetch(`/api/sessions/${targetId}/exec`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command }),
      });
      if (res.ok) {
        setActiveTab('terminal');
        showToast(`Executed in terminal: ${command}`);
      } else {
        showToast('Failed to send command to terminal session.', 'error');
      }
    },
    [activeSessionId, handleCreateSession, showToast],
  );

  const handleOpenPreview = useCallback((folderPath: string) => {
    setPreviewProjectPath(folderPath);
    setActiveTab('preview');
  }, []);

  const activeSession = sessions.find((s) => s.id === activeSessionId);

  const desktopNavItems: Array<{ id: MainTab; label: string }> = [
    { id: 'terminal', label: 'Terminal' },
    { id: 'agent', label: 'ARIAN AI' },
    { id: 'files', label: 'Files' },
    { id: 'preview', label: 'Preview' },
    { id: 'packages', label: 'Packages' },
    { id: 'system', label: 'System' },
    { id: 'android', label: 'Android' },
    { id: 'docs', label: 'Docs' },
  ];

  const mobilePrimaryItems: Array<{ id: MainTab; shortLabel: string; Icon: typeof TerminalIcon }> = [
    { id: 'terminal', shortLabel: 'Shell', Icon: TerminalIcon },
    { id: 'agent', shortLabel: 'AI', Icon: Bot },
    { id: 'files', shortLabel: 'Files', Icon: FolderOpen },
    { id: 'preview', shortLabel: 'Preview', Icon: Globe },
    { id: 'android', shortLabel: 'APK', Icon: Smartphone },
  ];

  const isMoreActive = activeTab === 'packages' || activeTab === 'system' || activeTab === 'docs';

  return (
    <div className="h-[100dvh] w-screen flex flex-col bg-black text-[#00FF41] overflow-hidden">
      {/* Compact Minimalist Top Toolbar */}
      <header className="h-13 flex items-center justify-between gap-3 px-3 sm:px-5 border-b border-[#183A25] bg-[#080C09]/95 backdrop-blur-md shrink-0">
        {/* Zone 1: Drawer toggle + Uploaded ARIAN Logo + Wordmark */}
        <div className="flex items-center gap-2.5 min-w-0 shrink-0">
          <button
            onClick={() => {
              setActiveTab('terminal');
              setDrawerOpen((v) => !v);
            }}
            className="arian-btn min-h-[40px] min-w-[40px] p-0"
            title="Sessions, Workspaces & AI CLIs"
            aria-label="Toggle Session Drawer"
          >
            <PanelLeft className="w-4 h-4" />
          </button>
          <img
            src="/assets/aistudio/Screenshot_20261130-104500_ebad56e7.jpg"
            alt="ARIAN"
            className="w-7 h-7 rounded-lg border border-[#183A25] object-cover shrink-0 bg-black"
          />
          <span className="text-sm sm:text-base font-mono font-bold tracking-tight text-[#00FF41] whitespace-nowrap shrink-0">
            ARIAN TERMINAL
          </span>
          {activeSession && (
            <span className="hidden xl:inline text-xs font-mono text-[#00CC33]/75 whitespace-nowrap">
              · {activeSession.name} ({sessions.length})
            </span>
          )}
        </div>

        {/* Zone 2: Desktop Single-Line Navigation */}
        <nav className="hidden md:flex items-center gap-4 lg:gap-6 overflow-x-auto no-scrollbar">
          {desktopNavItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setActiveTab(item.id)}
                className={`text-xs lg:text-sm font-mono py-1.5 whitespace-nowrap shrink-0 border-b-2 transition-colors ${
                  active
                    ? 'text-[#00FF41] border-[#00FF41] font-semibold'
                    : 'text-[#00CC33]/70 border-transparent hover:text-[#00FF41]'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Primary New Session CTA */}
        <div className="flex items-center shrink-0">
          <button
            onClick={() => handleCreateSession()}
            className="arian-btn-primary px-3 min-h-[40px]"
            title="Create New Terminal Session"
          >
            <Plus className="w-4 h-4" />
            <span>New</span>
          </button>
        </div>
      </header>

      {/* Main Content Area — keep Terminal mounted & padded above mobile bottom nav */}
      <main className="flex-1 flex flex-col min-h-0 overflow-hidden relative pb-14 md:pb-0">
        <div className={activeTab === 'terminal' ? 'flex flex-1 min-h-0' : 'hidden'}>
          <TerminalWorkspace
            sessions={sessions}
            activeSessionId={activeSessionId}
            drawerOpen={drawerOpen}
            onCloseDrawer={() => setDrawerOpen(false)}
            onSelectSession={(id) => setActiveSessionId(id)}
            onCreateSession={handleCreateSession}
            onRenameSession={handleRenameSession}
            onCloseSession={handleCloseSession}
            onOpenFiles={() => setActiveTab('files')}
            onToast={showToast}
          />
        </div>

        {activeTab === 'agent' && (
          <ArianAgentPanel
            onOpenFileInEditor={(fp) => {
              setFileToOpen(fp);
              setActiveTab('files');
            }}
            onPreviewProject={handleOpenPreview}
            onToast={showToast}
          />
        )}

        {activeTab === 'files' && (
          <FileManagerPanel
            initialFileToOpen={fileToOpen}
            onClearInitialFile={() => setFileToOpen(null)}
            onPreviewFolder={handleOpenPreview}
            onToast={showToast}
          />
        )}

        {activeTab === 'preview' && (
          <LocalhostPreviewPanel
            initialProjectPath={previewProjectPath}
            onClearInitialTarget={() => setPreviewProjectPath(null)}
            onToast={showToast}
          />
        )}

        {activeTab === 'packages' && <PackageManagerPanel onToast={showToast} />}
        {activeTab === 'system' && <SystemMonitorPanel />}
        {activeTab === 'android' && <AndroidStudioPanel onToast={showToast} />}
        {activeTab === 'docs' && <DocsAboutPanel onRunInTerminal={handleRunInTerminal} />}

        {/* Mobile "More" Bottom Sheet for Packages / System / Docs */}
        {mobileMoreOpen && (
          <div className="md:hidden fixed inset-0 z-50 flex flex-col justify-end bg-black/75">
            <div className="flex-1" onClick={() => setMobileMoreOpen(false)} />
            <div className="bg-[#080C09] border-t border-[#183A25] rounded-t-2xl p-4 pb-6 space-y-2.5">
              <div className="flex items-center justify-between pb-1">
                <span className="text-xs font-mono font-semibold text-[#00FF41]">MORE TOOLS & DOCS</span>
                <button
                  onClick={() => setMobileMoreOpen(false)}
                  className="arian-btn w-9 h-9"
                  aria-label="Close menu"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <button
                  onClick={() => {
                    setActiveTab('packages');
                    setMobileMoreOpen(false);
                  }}
                  className={`min-h-[56px] rounded-xl border flex flex-col items-center justify-center gap-1 text-xs font-mono ${
                    activeTab === 'packages'
                      ? 'bg-[#00FF41]/15 border-[#00FF41] text-[#00FF41]'
                      : 'border-[#183A25] bg-black text-[#00CC33]'
                  }`}
                >
                  <Package className="w-4 h-4" />
                  Packages
                </button>
                <button
                  onClick={() => {
                    setActiveTab('system');
                    setMobileMoreOpen(false);
                  }}
                  className={`min-h-[56px] rounded-xl border flex flex-col items-center justify-center gap-1 text-xs font-mono ${
                    activeTab === 'system'
                      ? 'bg-[#00FF41]/15 border-[#00FF41] text-[#00FF41]'
                      : 'border-[#183A25] bg-black text-[#00CC33]'
                  }`}
                >
                  <Activity className="w-4 h-4" />
                  System
                </button>
                <button
                  onClick={() => {
                    setActiveTab('docs');
                    setMobileMoreOpen(false);
                  }}
                  className={`min-h-[56px] rounded-xl border flex flex-col items-center justify-center gap-1 text-xs font-mono ${
                    activeTab === 'docs'
                      ? 'bg-[#00FF41]/15 border-[#00FF41] text-[#00FF41]'
                      : 'border-[#183A25] bg-black text-[#00CC33]'
                  }`}
                >
                  <BookOpen className="w-4 h-4" />
                  Docs
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Non-blocking Toast Banner */}
        {toast && (
          <div
            className={`fixed bottom-16 md:bottom-4 right-3 left-3 sm:left-auto z-50 sm:max-w-md px-4 py-3 border rounded-xl font-mono text-xs shadow-lg ${
              toast.tone === 'error'
                ? 'bg-[#080C09] border-[#FF3333] text-[#FF3333]'
                : toast.tone === 'warn'
                  ? 'bg-[#080C09] border-[#FFB020] text-[#FFB020]'
                  : 'bg-[#080C09] border-[#00FF41] text-[#00FF41]'
            }`}
          >
            {toast.msg}
          </div>
        )}
      </main>

      {/* Mobile Thumb-Zone Bottom Navigation Bar */}
      <nav
        aria-label="Mobile Navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 h-14 grid grid-cols-6 items-center bg-[#080C09]/95 backdrop-blur-md border-t border-[#183A25]"
      >
        {mobilePrimaryItems.map(({ id, shortLabel, Icon }) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              onClick={() => {
                setMobileMoreOpen(false);
                setActiveTab(id);
              }}
              className={`min-h-[48px] flex flex-col items-center justify-center gap-0.5 transition-colors ${
                active ? 'text-[#00FF41]' : 'text-[#00CC33]/65 active:text-[#00FF41]'
              }`}
            >
              <Icon className="w-4.5 h-4.5" strokeWidth={active ? 2.4 : 1.8} />
              <span className={`text-[10px] font-mono leading-none ${active ? 'font-semibold' : ''}`}>
                {shortLabel}
              </span>
            </button>
          );
        })}
        <button
          onClick={() => setMobileMoreOpen((v) => !v)}
          className={`min-h-[48px] flex flex-col items-center justify-center gap-0.5 transition-colors ${
            isMoreActive || mobileMoreOpen ? 'text-[#00FF41]' : 'text-[#00CC33]/65 active:text-[#00FF41]'
          }`}
        >
          <MoreHorizontal className="w-4.5 h-4.5" strokeWidth={isMoreActive ? 2.4 : 1.8} />
          <span className={`text-[10px] font-mono leading-none ${isMoreActive ? 'font-semibold' : ''}`}>
            More
          </span>
        </button>
      </nav>
    </div>
  );
}
