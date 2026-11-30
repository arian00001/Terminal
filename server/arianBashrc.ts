import fs from 'node:fs';
import path from 'node:path';
import { DATA_ROOT, WORKSPACE_ROOT, ensureRuntimeDirs } from './paths.ts';

export function ensureArianBashrc(): string {
  ensureRuntimeDirs();
  const rcPath = path.join(DATA_ROOT, 'arian_bashrc.sh');
  const cliBinDir = path.join(DATA_ROOT, 'cli-tools', 'node_modules', '.bin');

  const script = `# ARIAN TERMINAL Linux Shell Profile v1.0.0
export ARIAN_VERSION="1.0.0"
export ARIAN_WORKSPACE="${WORKSPACE_ROOT}"
if [ -d "${cliBinDir}" ]; then
  export PATH="${cliBinDir}:$PATH"
fi
export PS1='\\[\\e[1;32m\\]arian@linux\\[\\e[0m\\]:\\[\\e[1;32m\\]\\w\\[\\e[0m\\]\\$ '

alias c='clear'
alias cls='clear'
alias arian-clear='clear'

err() {
  printf '\\033[1;31mERROR: %s\\033[0m\\n' "$*" >&2
}

warn() {
  printf '\\033[1;33mWARN: %s\\033[0m\\n' "$*" >&2
}

command_not_found_handle() {
  printf '\\033[1;31mcommand not found: %s\\033[0m\\n' "$1" >&2
  return 127
}

arian_banner() {
  printf '\\033[1;32m'
  printf '    _    ____  ___    _    _   _ \\n'
  printf '   / \\\\  |  _ \\\\|_ _|  / \\\\  | \\\\ | |\\n'
  printf '  / _ \\\\ | |_) | | | / _ \\\\ |  \\\\| |\\n'
  printf ' / ___ \\\\|  _ <  | |/ ___ \\\\| |\\\\  |\\n'
  printf '/_/   \\\\_\\\\_| \\\\_\\\\___/_/   \\\\_\\\\_| \\\\_|\\n'
  printf '  ARIAN TERMINAL v%s | Local-first Linux Workstation\\n' "$ARIAN_VERSION"
  printf '\\033[0m'
}

arian_help() {
  printf '\\033[1;32mARIAN TERMINAL Smart Commands\\033[0m\\n'
  printf '  c / cls / arian-clear      Clear visible terminal output (preserves shell & history)\\n'
  printf '  arian-info                 Display environment, kernel, and runtime versions\\n'
  printf '  arian-version              Display ARIAN TERMINAL version\\n'
  printf '  arian-banner               Display ASCII startup banner\\n'
  printf '  arian-preview [dir] [port] Start localhost HTTP server for web preview\\n'
  printf '  codex / codex login        OpenAI Codex CLI (pre-installed, login to use)\\n'
  printf '  claude                     Anthropic Claude Code CLI (pre-installed, login to use)\\n'
  printf '  arian-help                 Show this help reference\\n'
  printf '  err TEXT                   Print formatted red error message\\n'
  printf '  warn TEXT                  Print formatted amber warning message\\n'
}

arian_version() {
  printf '\\033[1;32mARIAN TERMINAL v%s\\033[0m\\n' "$ARIAN_VERSION"
}

arian_info() {
  printf '\\033[1;32mARIAN TERMINAL v%s — Environment Info\\033[0m\\n' "$ARIAN_VERSION"
  printf '  Host Arch  : %s\\n' "$(uname -m)"
  printf '  Kernel     : %s\\n' "$(uname -sr)"
  printf '  Shell      : %s\\n' "$SHELL"
  printf '  Workspace  : %s\\n' "$ARIAN_WORKSPACE"
  printf '  Python     : %s\\n' "$(python3 --version 2>/dev/null || echo unavailable)"
  printf '  Node.js    : %s\\n' "$(node -v 2>/dev/null || echo unavailable)"
  printf '  Git        : %s\\n' "$(git --version 2>/dev/null || echo unavailable)"
  printf '  Codex CLI  : %s\\n' "$(codex --version 2>/dev/null || echo not installed)"
  printf '  Claude CLI : %s\\n' "$(claude --version 2>/dev/null || echo not installed)"
}

arian_preview() {
  local dir="\${1:-.}"
  local port="\${2:-4173}"
  printf '\\033[1;32mStarting localhost preview for "%s" on 127.0.0.1:%s ...\\033[0m\\n' "$dir" "$port"
  printf '\\033[1;33mOpen the Preview tab and select port %s (or /preview/%s/)\\033[0m\\n' "$port" "$port"
  python3 -m http.server "$port" --bind 127.0.0.1 --directory "$dir"
}

alias arian-help=arian_help
alias arian-info=arian_info
alias arian-version=arian_version
alias arian-banner=arian_banner
alias arian-preview=arian_preview

arian_banner
`;
  fs.writeFileSync(rcPath, script, { mode: 0o644 });
  return rcPath;
}
