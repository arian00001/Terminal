export type MainTab = 'terminal' | 'agent' | 'files' | 'preview' | 'packages' | 'system' | 'android' | 'docs';

export interface TerminalSession {
  id: string;
  name: string;
  cwd: string;
  createdAt: string;
  alive: boolean;
  historyCount: number;
  recentOutputMs: number;
}

export interface WorkspaceSnapshot {
  id: string;
  name: string;
  cwd: string;
  projectPath: string;
  history: string[];
  settings: {
    fontSize: number;
    extraKeysOrder?: string[];
  };
  savedAt: string;
}

export interface FileEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
  modifiedAt?: string;
}

export interface MaskedSecret {
  name: string;
  maskedPreview: string;
  length: number;
  updatedAt: string;
}

export interface ManagedProcess {
  id: string;
  name: string;
  command: string;
  cwd: string;
  pid: number | null;
  status: 'running' | 'stopped' | 'error';
  startedAt: string;
  stoppedAt: string | null;
  exitCode: number | null;
  logCount: number;
}

export interface AgentStepItem {
  id: string;
  tool: string;
  label: string;
  status: 'running' | 'done' | 'error';
  detail?: string;
}

export interface PendingApproval {
  approvalId: string;
  step: string;
  preview: string;
}
