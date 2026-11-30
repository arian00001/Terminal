import {
  Archive,
  Copy,
  Download,
  FileCode,
  FilePlus,
  Folder,
  FolderPlus,
  Globe,
  MoveRight,
  Pencil,
  Save,
  Search,
  Trash2,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import type { FileEntry } from '../types';

interface Props {
  initialFileToOpen?: string | null;
  onClearInitialFile?: () => void;
  onPreviewFolder?: (folderPath: string) => void;
  onToast: (msg: string, tone?: 'info' | 'warn' | 'error') => void;
}

export const FileManagerPanel: React.FC<Props> = ({
  initialFileToOpen,
  onClearInitialFile,
  onPreviewFolder,
  onToast,
}) => {
  const [cwd, setCwd] = useState('.');
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<FileEntry[] | null>(null);

  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState('');
  const [dirty, setDirty] = useState(false);

  const [zipEntries, setZipEntries] = useState<Array<{ entryName: string; size: number }> | null>(null);
  const [zipPath, setZipPath] = useState<string | null>(null);

  const [actionModal, setActionModal] = useState<{
    mode: 'new-file' | 'new-dir' | 'rename' | 'copy' | 'move' | 'delete';
    target?: string;
    value: string;
  } | null>(null);

  const loadDir = useCallback(async (dirPath: string) => {
    try {
      const res = await fetch(`/api/files/list?path=${encodeURIComponent(dirPath)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to list directory');
      setCwd(data.cwd || '.');
      setEntries(data.entries || []);
      setSearchResults(null);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Directory error', 'error');
    }
  }, [onToast]);

  const openFile = useCallback(async (relPath: string) => {
    if (relPath.toLowerCase().endsWith('.zip')) {
      try {
        const res = await fetch(`/api/files/zip/list?path=${encodeURIComponent(relPath)}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Invalid ZIP');
        setZipPath(relPath);
        setZipEntries(data.entries || []);
        setSelectedFile(null);
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'ZIP inspect failed', 'error');
      }
      return;
    }

    try {
      const res = await fetch(`/api/files/read?path=${encodeURIComponent(relPath)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to read file');
      setSelectedFile(data.path);
      setFileContent(data.content);
      setDirty(false);
      setZipEntries(null);
      setZipPath(null);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Read error', 'error');
    }
  }, [onToast]);

  useEffect(() => {
    loadDir('.');
  }, [loadDir]);

  useEffect(() => {
    if (initialFileToOpen) {
      openFile(initialFileToOpen);
      onClearInitialFile?.();
    }
  }, [initialFileToOpen, openFile, onClearInitialFile]);

  const handleSaveFile = async () => {
    if (!selectedFile) return;
    try {
      const res = await fetch('/api/files/write', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: selectedFile, content: fileContent }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Save failed');
      setDirty(false);
      await loadDir(cwd);
      onToast(`Saved ${selectedFile}`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Save failed', 'error');
    }
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) {
      setSearchResults(null);
      return;
    }
    const res = await fetch(`/api/files/search?q=${encodeURIComponent(searchQuery)}&path=${encodeURIComponent(cwd)}`);
    const data = await res.json();
    setSearchResults(data.results || []);
  };

  const handleExtractZip = async () => {
    if (!zipPath) return;
    const destDir = cwd === '.' ? zipPath.replace(/\.zip$/i, '') : `${cwd}/${zipPath.split('/').pop()?.replace(/\.zip$/i, '')}`;
    const res = await fetch('/api/files/zip/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ zipPath, destDir }),
    });
    const data = await res.json();
    if (!res.ok) {
      onToast(data.error || 'Extraction failed', 'error');
      return;
    }
    onToast(`Extracted ${data.extracted} files into ${destDir}`);
    await loadDir(cwd);
  };

  const submitAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!actionModal) return;
    const { mode, target, value } = actionModal;
    const prefix = cwd === '.' ? '' : `${cwd}/`;

    try {
      if (mode === 'new-file') {
        const p = value.includes('/') ? value : `${prefix}${value}`;
        await fetch('/api/files/write', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: p, content: '' }),
        });
        await loadDir(cwd);
        await openFile(p);
      } else if (mode === 'new-dir') {
        const p = value.includes('/') ? value : `${prefix}${value}`;
        await fetch('/api/files/mkdir', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: p }),
        });
        await loadDir(cwd);
      } else if (mode === 'rename' && target) {
        const dirPart = target.includes('/') ? target.slice(0, target.lastIndexOf('/') + 1) : '';
        const to = value.includes('/') ? value : `${dirPart}${value}`;
        await fetch('/api/files/rename', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ from: target, to }),
        });
        await loadDir(cwd);
      } else if (mode === 'copy' && target) {
        await fetch('/api/files/copy', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ from: target, to: value }),
        });
        await loadDir(cwd);
      } else if (mode === 'move' && target) {
        await fetch('/api/files/move', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ from: target, to: value }),
        });
        await loadDir(cwd);
      } else if (mode === 'delete' && target) {
        await fetch(`/api/files/delete?path=${encodeURIComponent(target)}`, { method: 'DELETE' });
        if (selectedFile === target) {
          setSelectedFile(null);
          setFileContent('');
        }
        await loadDir(cwd);
      }
      setActionModal(null);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Operation failed', 'error');
    }
  };

  const parentDir = cwd === '.' ? null : cwd.includes('/') ? cwd.slice(0, cwd.lastIndexOf('/')) : '.';
  const visibleEntries = searchResults ?? entries;

  return (
    <div className="flex-1 min-h-0 flex flex-col lg:grid lg:grid-cols-12 bg-black overflow-y-auto lg:overflow-hidden">
      {/* Left: File Browser */}
      <div className="lg:col-span-5 lg:border-r border-b lg:border-b-0 border-[#183A25] bg-[#080C09] flex flex-col min-h-[260px] lg:min-h-0">
        <div className="p-3 border-b border-[#183A25] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-mono font-semibold text-[#00FF41] truncate">
              ~/workspace/{cwd === '.' ? '' : cwd}
            </span>
            <div className="flex items-center gap-1.5">
              {onPreviewFolder && (
                <button
                  onClick={() => onPreviewFolder(cwd)}
                  className="arian-btn w-9 h-9"
                  title="Preview folder on Localhost"
                >
                  <Globe className="w-4 h-4" />
                </button>
              )}
              <a
                href={`/api/files/download-zip?path=${encodeURIComponent(cwd)}`}
                download
                className="arian-btn w-9 h-9"
                title="Download folder as ZIP"
              >
                <Download className="w-4 h-4" />
              </a>
              <button
                onClick={() => setActionModal({ mode: 'new-file', value: '' })}
                className="arian-btn w-9 h-9"
                title="New File"
              >
                <FilePlus className="w-4 h-4" />
              </button>
              <button
                onClick={() => setActionModal({ mode: 'new-dir', value: '' })}
                className="arian-btn w-9 h-9"
                title="New Folder"
              >
                <FolderPlus className="w-4 h-4" />
              </button>
            </div>
          </div>

          <form onSubmit={handleSearch} className="flex gap-2">
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search workspace files..."
              className="flex-1 bg-black border border-[#183A25] px-3 min-h-[40px] text-xs font-mono text-[#00FF41] rounded-xl focus:outline-none focus:border-[#00FF41]"
            />
            <button
              type="submit"
              className="arian-btn w-10 min-h-[40px]"
              aria-label="Search files"
            >
              <Search className="w-4 h-4" />
            </button>
          </form>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-[#183A25]/60">
          {parentDir !== null && !searchResults && (
            <button
              onClick={() => loadDir(parentDir)}
              className="w-full flex items-center gap-2 px-3 py-2 text-xs font-mono text-[#00CC33] hover:bg-[#00FF41]/5 text-left"
            >
              <Folder className="w-4 h-4 shrink-0" />
              .. (Parent Directory)
            </button>
          )}

          {visibleEntries.length === 0 ? (
            <div className="p-4 text-xs font-mono text-[#00CC33]/60">Directory is empty.</div>
          ) : (
            visibleEntries.map((item) => (
              <div
                key={item.path}
                className={`group flex items-center justify-between gap-2 px-3 py-2 hover:bg-[#00FF41]/5 ${
                  selectedFile === item.path ? 'bg-[#00FF41]/10' : ''
                }`}
              >
                <button
                  onClick={() => (item.isDirectory ? loadDir(item.path) : openFile(item.path))}
                  className="flex items-center gap-2 flex-1 min-w-0 text-left"
                >
                  {item.isDirectory ? (
                    <Folder className="w-4 h-4 text-[#FFB020] shrink-0" />
                  ) : item.name.endsWith('.zip') ? (
                    <Archive className="w-4 h-4 text-[#00CC33] shrink-0" />
                  ) : (
                    <FileCode className="w-4 h-4 text-[#00FF41] shrink-0" />
                  )}
                  <span className="text-xs font-mono text-[#00FF41] truncate">{item.name || item.path}</span>
                  {!item.isDirectory && (
                    <span className="text-[10px] font-mono tabular-nums text-[#00CC33]/70 shrink-0">
                      {item.size}B
                    </span>
                  )}
                </button>

                <div className="flex items-center gap-1 opacity-85 group-hover:opacity-100">
                  {!item.isDirectory && (
                    <a
                      href={`/api/files/download?path=${encodeURIComponent(item.path)}`}
                      download
                      className="p-1 text-[#00CC33] hover:text-[#00FF41]"
                      title="Download File"
                    >
                      <Download className="w-3.5 h-3.5" />
                    </a>
                  )}
                  <button
                    onClick={() => setActionModal({ mode: 'rename', target: item.path, value: item.name })}
                    className="p-1 text-[#00CC33] hover:text-[#00FF41]"
                    title="Rename"
                  >
                    <Pencil className="w-3 h-3" />
                  </button>
                  <button
                    onClick={() => setActionModal({ mode: 'copy', target: item.path, value: `${item.path}.copy` })}
                    className="p-1 text-[#00CC33] hover:text-[#00FF41]"
                    title="Copy"
                  >
                    <Copy className="w-3 h-3" />
                  </button>
                  <button
                    onClick={() => setActionModal({ mode: 'move', target: item.path, value: item.path })}
                    className="p-1 text-[#00CC33] hover:text-[#00FF41]"
                    title="Move"
                  >
                    <MoveRight className="w-3 h-3" />
                  </button>
                  <button
                    onClick={() => setActionModal({ mode: 'delete', target: item.path, value: item.path })}
                    className="p-1 text-[#00CC33] hover:text-[#FF3333]"
                    title="Delete"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Right: Code Editor or ZIP Inspector */}
      <div className="lg:col-span-7 flex-1 flex flex-col min-h-[280px] lg:min-h-0 bg-black">
        {zipEntries ? (
          <div className="flex-1 flex flex-col min-h-0 p-4 space-y-3">
            <div className="flex items-center justify-between border-b border-[#183A25] pb-3">
              <div>
                <h3 className="text-sm font-mono font-semibold text-[#00FF41]">ZIP Archive: {zipPath}</h3>
                <p className="text-xs font-mono text-[#00CC33]/80">{zipEntries.length} entries</p>
              </div>
              <button
                onClick={handleExtractZip}
                className="arian-btn-primary px-3.5 min-h-[40px]"
              >
                Extract Archive
              </button>
            </div>
            <div className="flex-1 overflow-y-auto border border-[#183A25] bg-[#080C09] rounded-xl divide-y divide-[#183A25]/60">
              {zipEntries.map((ze) => (
                <div key={ze.entryName} className="flex items-center justify-between px-3 py-2 text-xs font-mono">
                  <span className="text-[#00FF41] truncate">{ze.entryName}</span>
                  <span className="tabular-nums text-[#00CC33]/75">{ze.size} B</span>
                </div>
              ))}
            </div>
          </div>
        ) : selectedFile ? (
          <>
            <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-[#183A25] bg-[#080C09]">
              <span className="text-xs font-mono text-[#00FF41] truncate">
                {selectedFile} {dirty ? '(modified)' : ''}
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <a
                  href={`/api/files/download?path=${encodeURIComponent(selectedFile)}`}
                  download
                  className="arian-btn px-3 min-h-[38px]"
                  title="Download this file"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download
                </a>
                <button
                  onClick={handleSaveFile}
                  className="arian-btn-primary px-3.5 min-h-[38px]"
                >
                  <Save className="w-3.5 h-3.5" />
                  Save
                </button>
              </div>
            </div>
            <textarea
              value={fileContent}
              onChange={(e) => {
                setFileContent(e.target.value);
                setDirty(true);
              }}
              spellCheck={false}
              className="flex-1 w-full min-h-[240px] bg-black p-4 text-xs font-mono text-[#00FF41] leading-relaxed focus:outline-none resize-none"
            />
          </>
        ) : (
          <div className="flex-1 flex items-center justify-center p-8 text-center">
            <div className="space-y-2 max-w-sm">
              <FileCode className="w-8 h-8 text-[#00CC33]/60 mx-auto" />
              <p className="text-xs font-mono text-[#00CC33]">
                Select any text, source file, or ZIP archive from the workspace browser to inspect or edit.
              </p>
            </div>
          </div>
        )}
      </div>

      {/* File Operation Modal */}
      {actionModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <form
            onSubmit={submitAction}
            className="w-full max-w-sm border border-[#183A25] bg-[#080C09] p-5 rounded-2xl space-y-4"
          >
            <h3 className="text-sm font-mono font-semibold text-[#00FF41]">
              {actionModal.mode === 'new-file' && 'Create New File'}
              {actionModal.mode === 'new-dir' && 'Create New Folder'}
              {actionModal.mode === 'rename' && `Rename ${actionModal.target}`}
              {actionModal.mode === 'copy' && `Copy ${actionModal.target}`}
              {actionModal.mode === 'move' && `Move ${actionModal.target}`}
              {actionModal.mode === 'delete' && `Delete ${actionModal.target}?`}
            </h3>
            {actionModal.mode === 'delete' ? (
              <p className="text-xs font-mono text-[#FF3333]">
                This permanently removes the selected file or directory from the workspace.
              </p>
            ) : (
              <input
                autoFocus
                value={actionModal.value}
                onChange={(e) => setActionModal({ ...actionModal, value: e.target.value })}
                placeholder="Enter name or path..."
                className="w-full bg-black border border-[#183A25] px-3 min-h-[42px] text-xs font-mono text-[#00FF41] rounded-xl focus:outline-none focus:border-[#00FF41]"
              />
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setActionModal(null)}
                className="arian-btn px-3.5 min-h-[40px]"
              >
                Cancel
              </button>
              <button
                type="submit"
                className={`min-h-[40px] px-3.5 text-xs font-mono font-semibold rounded-xl ${
                  actionModal.mode === 'delete' ? 'bg-[#FF3333] text-black' : 'bg-[#00FF41] text-black'
                }`}
              >
                Confirm
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
