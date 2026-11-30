import { BookOpen, Play, ShieldCheck, Terminal } from 'lucide-react';
import React from 'react';

interface Props {
  onRunInTerminal: (command: string) => void;
}

const TERMUX_TASKS: Array<{
  title: string;
  command: string;
  note: string;
}> = [
  {
    title: 'Environment Info',
    command: 'arian-info',
    note: 'Check OS arch, kernel, Python, Node, Git, Codex & Claude CLI status',
  },
  {
    title: 'Login to OpenAI Codex CLI',
    command: 'codex login',
    note: 'Pre-installed — sign in with your OpenAI / ChatGPT account',
  },
  {
    title: 'Login to Claude Code CLI',
    command: 'claude',
    note: 'Pre-installed — sign in with your Anthropic account',
  },
  {
    title: 'Python Virtualenv Setup',
    command: 'python3 -m venv .venv && source .venv/bin/activate && python3 --version',
    note: 'Create & activate isolated Python 3 environment inside workspace',
  },
  {
    title: 'Localhost Web Preview Server',
    command: 'arian-preview . 4173',
    note: 'Serve current directory on 127.0.0.1:4173 for the Preview tab',
  },
  {
    title: 'Generate SSH Ed25519 Key',
    command: 'mkdir -p ~/.ssh && chmod 700 ~/.ssh && ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519 -N "" -C "arian@terminal" && cat ~/.ssh/id_ed25519.pub',
    note: 'Create SSH key for GitHub / remote VPS connections',
  },
  {
    title: 'Process & Memory Table',
    command: 'ps aux --sort=-%mem | head -n 15',
    note: 'Inspect running Linux processes and RAM usage',
  },
  {
    title: 'Git Global Identity',
    command: 'git status 2>/dev/null || git init',
    note: 'Inspect or initialize a Git repository in your workspace',
  },
];

export const DocsAboutPanel: React.FC<Props> = ({ onRunInTerminal }) => {
  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-black p-3 sm:p-4">
      <div className="max-w-5xl mx-auto space-y-4">
        {/* Brand Identity & About Card */}
        <section className="rounded-2xl border border-[#183A25] bg-[#080C09] p-4 sm:p-5 flex flex-col sm:flex-row items-start sm:items-center gap-4">
          <img
            src="/assets/aistudio/Screenshot_20261130-104500_ebad56e7.jpg"
            alt="ARIAN TERMINAL Logo"
            className="w-16 h-16 rounded-2xl border border-[#183A25] object-cover shrink-0 bg-black"
          />
          <div className="space-y-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-mono font-bold text-[#00FF41]">ARIAN TERMINAL v1.0.0</h2>
              <span className="text-[11px] font-mono text-[#00CC33] border border-[#183A25] bg-black px-2 py-0.5 rounded-lg">
                Local-First Linux Workstation
              </span>
            </div>
            <p className="text-xs font-mono text-[#00CC33]/85 leading-relaxed">
              Minimalist Linux terminal emulator, multi-session workspace manager, pre-installed AI CLI host (Codex & Claude Code), localhost preview proxy, and Android Termux GPL-3.0 fork studio.
            </p>
            <p className="text-[11px] font-mono text-[#00CC33]/70">
              Application ID: site.arian00001.terminal · Upstream engine attribution: Termux Open Source Project (GPLv3).
            </p>
          </div>
        </section>

        {/* One-Tap Termux & Linux Task Launchers */}
        <section className="rounded-2xl border border-[#183A25] bg-[#080C09] p-4 sm:p-5 space-y-3">
          <div className="flex items-center gap-2 text-sm font-mono font-semibold text-[#00FF41]">
            <Terminal className="w-4 h-4" />
            Quick Termux & Linux Task Launchers
          </div>
          <p className="text-xs font-mono text-[#00CC33]/80">
            Tap any task below to execute it directly in your active Bash PTY session.
          </p>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {TERMUX_TASKS.map((task) => (
              <div
                key={task.title}
                className="rounded-xl border border-[#183A25] bg-black p-3 flex flex-col justify-between gap-2.5"
              >
                <div className="space-y-1">
                  <div className="text-xs font-mono font-semibold text-[#00FF41]">{task.title}</div>
                  <div className="text-[11px] font-mono text-[#00CC33]/75">{task.note}</div>
                  <code className="block text-[11px] font-mono text-[#00FF41]/90 bg-[#080C09] border border-[#183A25] px-2 py-1 rounded-lg truncate">
                    $ {task.command}
                  </code>
                </div>
                <button
                  onClick={() => onRunInTerminal(task.command)}
                  className="arian-btn px-3 min-h-[38px] self-start"
                >
                  <Play className="w-3.5 h-3.5" />
                  Run in Terminal
                </button>
              </div>
            ))}
          </div>
        </section>

        {/* Documentation & Shortcuts */}
        <section className="rounded-2xl border border-[#183A25] bg-[#080C09] p-4 sm:p-5 space-y-3">
          <div className="flex items-center gap-2 text-sm font-mono font-semibold text-[#00FF41]">
            <BookOpen className="w-4 h-4" />
            Command Reference & Android Termux Parity
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs font-mono">
            {[
              ['c / cls / arian-clear', 'Clear visible terminal without closing shell or history'],
              ['SAVE / RESTORE', 'Snapshot working directory, font size, and command history'],
              ['codex / codex login', 'Pre-installed OpenAI Codex CLI (login with ChatGPT/OpenAI)'],
              ['claude', 'Pre-installed Claude Code CLI (login with Anthropic account)'],
              ['arian-preview [dir] [port]', 'Start local HTTP server and open it in the Preview tab'],
              ['arian-info / arian-help', 'Inspect system arch, Python, Node, Git, and CLI versions'],
              ['Android Foreground Mode', 'TermuxService runs as foreground service with ARIAN green bar'],
              ['Signing Key (.jks)', 'Download & reuse your persistent release keystore in Android tab'],
            ].map(([cmd, desc]) => (
              <div key={cmd} className="rounded-xl border border-[#183A25] bg-black p-3 space-y-1">
                <div className="text-[#00FF41] font-semibold">{cmd}</div>
                <div className="text-[11px] text-[#00CC33]/80">{desc}</div>
              </div>
            ))}
          </div>
          <div className="flex items-center gap-2 text-[11px] font-mono text-[#00CC33]/80 pt-1">
            <ShieldCheck className="w-4 h-4 text-[#00FF41] shrink-0" />
            <span>
              Vault secrets are encrypted with AES-256-GCM on the server, masked in the UI, redacted from terminal logs, and never transmitted to AI models.
            </span>
          </div>
        </section>
      </div>
    </div>
  );
};
