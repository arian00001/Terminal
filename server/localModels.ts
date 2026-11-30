import fs from 'node:fs';
import path from 'node:path';
import { WORKSPACE_ROOT, ensureRuntimeDirs, resolveInsideRoot } from './paths.ts';

export interface LocalModelCatalogItem {
  id: string;
  name: string;
  filename: string;
  sizeLabel: string;
  description: string;
  url: string;
  installed: boolean;
  installedBytes: number;
}

const MODELS_DIR = path.join(WORKSPACE_ROOT, '.models');

const MODEL_CATALOG: Array<Omit<LocalModelCatalogItem, 'installed' | 'installedBytes'>> = [
  {
    id: 'smollm2-135m',
    name: 'SmolLM2 135M Instruct (Q4_K_M)',
    filename: 'smollm2-135m-instruct-q4_k_m.gguf',
    sizeLabel: '~105 MB',
    description: 'Ultra-lightweight offline GGUF model for low-RAM devices and simple shell hints.',
    url: 'https://huggingface.co/bartowski/SmolLM2-135M-Instruct-GGUF/resolve/main/SmolLM2-135M-Instruct-Q4_K_M.gguf',
  },
  {
    id: 'qwen2.5-0.5b',
    name: 'Qwen 2.5 0.5B Instruct (Q4_K_M)',
    filename: 'qwen2.5-0.5b-instruct-q4_k_m.gguf',
    sizeLabel: '~397 MB',
    description: 'Compact local GGUF model for offline command & basic Python/Bash assistance.',
    url: 'https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/qwen2.5-0.5b-instruct-q4_k_m.gguf',
  },
];

const activeDownloads = new Map<string, AbortController>();

export function listLocalModels(): LocalModelCatalogItem[] {
  ensureRuntimeDirs();
  return MODEL_CATALOG.map((item) => {
    const target = path.join(MODELS_DIR, item.filename);
    const exists = fs.existsSync(target) && fs.statSync(target).isFile();
    return {
      ...item,
      installed: exists,
      installedBytes: exists ? fs.statSync(target).size : 0,
    };
  });
}

export function deleteLocalModel(filename: string): boolean {
  const safeName = path.basename(filename);
  const target = resolveInsideRoot(MODELS_DIR, safeName);
  if (!fs.existsSync(target)) return false;
  fs.unlinkSync(target);
  return true;
}

export function cancelModelDownload(modelId: string): boolean {
  const ctrl = activeDownloads.get(modelId);
  if (!ctrl) return false;
  ctrl.abort();
  activeDownloads.delete(modelId);
  return true;
}

export async function downloadLocalModel(
  modelId: string,
  onProgress: (ev: { status: string; downloadedBytes?: number; totalBytes?: number; percent?: number; error?: string }) => void,
): Promise<void> {
  const item = MODEL_CATALOG.find((m) => m.id === modelId);
  if (!item) {
    throw new Error(`Unknown model id: ${modelId}`);
  }
  ensureRuntimeDirs();
  fs.mkdirSync(MODELS_DIR, { recursive: true });
  const dest = path.join(MODELS_DIR, item.filename);
  const tmpDest = path.join(MODELS_DIR, `${item.filename}.part`);

  const ctrl = new AbortController();
  activeDownloads.set(modelId, ctrl);

  try {
    onProgress({ status: 'connecting', downloadedBytes: 0, totalBytes: 0, percent: 0 });
    const res = await fetch(item.url, {
      redirect: 'follow',
      signal: ctrl.signal,
      headers: { 'User-Agent': 'ARIAN-TERMINAL/1.0' },
    });
    if (!res.ok || !res.body) {
      throw new Error(`Download failed with HTTP ${res.status}`);
    }

    const totalBytes = Number(res.headers.get('content-length') || 0);
    let downloadedBytes = 0;
    const out = fs.createWriteStream(tmpDest);
    const reader = res.body.getReader();

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          out.write(Buffer.from(value));
          downloadedBytes += value.byteLength;
          const percent = totalBytes > 0 ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)) : 0;
          onProgress({ status: 'downloading', downloadedBytes, totalBytes, percent });
        }
      }
      await new Promise<void>((resolve, reject) => {
        out.end(() => resolve());
        out.on('error', reject);
      });
      fs.renameSync(tmpDest, dest);
      onProgress({ status: 'complete', downloadedBytes, totalBytes: totalBytes || downloadedBytes, percent: 100 });
    } catch (err) {
      out.destroy();
      if (fs.existsSync(tmpDest)) fs.unlinkSync(tmpDest);
      throw err;
    }
  } finally {
    activeDownloads.delete(modelId);
  }
}
