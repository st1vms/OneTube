import {
  detectCachedPacksFromUrls,
  isPackCachedInUrls,
  type ModelPackDescriptor,
} from '../../shared/model-catalog';
import type { ModelPackId } from '../../shared/types';
import { clearAllPartialDownloads } from '../model-downloader';
import type { BuildMeta } from './anchor-prompts';

const TRANSFORMERS_CACHE_NAME = 'transformers-cache';

export async function readBuildMeta(buildMetaUrl: string): Promise<BuildMeta> {
  try {
    const expectedOrigin = typeof self !== 'undefined' && self.location ? self.location.origin : '';
    const parsed = new URL(buildMetaUrl, expectedOrigin || undefined);
    if (!expectedOrigin || parsed.origin !== expectedOrigin || parsed.pathname !== '/build-meta.json') {
      return { mode: __BUILD_MODE__, bundledModels: [] };
    }
    const safeUrl = new URL('/build-meta.json', expectedOrigin);
    const res = await fetch(safeUrl);
    if (res.ok) {
      const data = (await res.json()) as Partial<BuildMeta>;
      return {
        mode: data.mode === 'bundled' ? 'bundled' : 'cws',
        bundledModels: Array.isArray(data.bundledModels) ? data.bundledModels : [],
      };
    }
  } catch {
    // Fallback to compile-time flag
  }
  return { mode: __BUILD_MODE__, bundledModels: [] };
}

export function isPackBundled(pack: ModelPackDescriptor, bundledModels: string[]): boolean {
  const hasText = bundledModels.includes(pack.textRepoId);
  if (!pack.visionRepoId) return hasText;
  return hasText && bundledModels.includes(pack.visionRepoId);
}

export interface CachedModelInventory {
  cachedPacks: ModelPackId[];
  fileCount: number;
  totalBytes: number;
}

export interface CacheDeleteProgress {
  deletedFiles: number;
  totalFiles: number;
  freedBytes: number;
  currentFile: string;
  progress: number; // 0 - 100
}

function extractReadableCacheFilename(url: string): string {
  try {
    const u = new URL(url);
    const parts = u.pathname.split('/').filter(Boolean);
    return parts[parts.length - 1] || u.pathname;
  } catch {
    const parts = url.split('/').filter(Boolean);
    return parts[parts.length - 1] || 'model file';
  }
}

export async function readCachedModelUrls(): Promise<string[]> {
  if (typeof caches === 'undefined') return [];
  try {
    const exists = await caches.has(TRANSFORMERS_CACHE_NAME);
    if (!exists) return [];
    const cache = await caches.open(TRANSFORMERS_CACHE_NAME);
    const keys = await cache.keys();
    return keys.map((req) => req.url);
  } catch {
    return [];
  }
}

export async function inspectCachedModelPacks(options?: {
  preferWebGpuFp16?: boolean;
}): Promise<CachedModelInventory> {
  if (typeof caches === 'undefined') {
    return { cachedPacks: [], fileCount: 0, totalBytes: 0 };
  }
  try {
    const exists = await caches.has(TRANSFORMERS_CACHE_NAME);
    if (!exists) {
      return { cachedPacks: [], fileCount: 0, totalBytes: 0 };
    }
    const cache = await caches.open(TRANSFORMERS_CACHE_NAME);
    const keys = await cache.keys();
    const urls = keys.map((req) => req.url);
    let totalBytes = 0;
    for (const req of keys) {
      try {
        const resp = await cache.match(req);
        const cl = resp?.headers.get('content-length');
        if (cl && /^\d+$/.test(cl)) {
          totalBytes += parseInt(cl, 10);
        }
      } catch {
        // Ignore individual header read failure
      }
    }
    return {
      cachedPacks: detectCachedPacksFromUrls(urls, options),
      fileCount: keys.length,
      totalBytes,
    };
  } catch {
    return { cachedPacks: [], fileCount: 0, totalBytes: 0 };
  }
}

export async function isPackCachedInBrowser(
  pack: ModelPackDescriptor,
  options?: { preferWebGpuFp16?: boolean }
): Promise<boolean> {
  if (typeof caches === 'undefined') return false;
  try {
    const exists = await caches.has(TRANSFORMERS_CACHE_NAME);
    if (!exists) return false;
    const cache = await caches.open(TRANSFORMERS_CACHE_NAME);
    const keys = await cache.keys();
    return isPackCachedInUrls(
      pack,
      keys.map((req) => req.url),
      options
    );
  } catch {
    return false;
  }
}

export async function clearTransformersBrowserCache(
  onProgress?: (info: CacheDeleteProgress) => void
): Promise<{ deletedFiles: number; freedBytes: number }> {
  if (typeof caches === 'undefined') {
    return { deletedFiles: 0, freedBytes: 0 };
  }

  let deletedFiles = 0;
  let freedBytes = 0;

  try {
    const cacheNames = await caches.keys();
    const targetNames = cacheNames.filter(
      (name) => name === TRANSFORMERS_CACHE_NAME || name.toLowerCase().includes('transformers')
    );

    const entries: Array<{ cacheName: string; cache: Cache; req: Request }> = [];
    for (const name of targetNames) {
      try {
        const cache = await caches.open(name);
        const keys = await cache.keys();
        for (const req of keys) {
          entries.push({ cacheName: name, cache, req });
        }
      } catch {
        // Continue clearing remaining caches
      }
    }

    const totalFiles = entries.length;
    for (let i = 0; i < totalFiles; i++) {
      const { cache, req } = entries[i];
      const currentFile = extractReadableCacheFilename(req.url);
      try {
        const resp = await cache.match(req);
        const cl = resp?.headers.get('content-length');
        if (cl && /^\d+$/.test(cl)) {
          freedBytes += parseInt(cl, 10);
        }
      } catch {
        // Ignore header inspection failure
      }
      try {
        await cache.delete(req);
      } catch {
        // Cache bucket deletion below will clean up any stragglers
      }
      deletedFiles++;
      const progress = 18 + Math.round((deletedFiles / Math.max(1, totalFiles)) * 74);
      onProgress?.({
        deletedFiles,
        totalFiles,
        freedBytes,
        currentFile,
        progress,
      });
    }

    for (const name of targetNames) {
      try {
        await caches.delete(name);
      } catch {
        // Ignore bucket delete error
      }
    }
    // Always attempt explicit deletion of primary cache bucket as well
    try {
      await caches.delete(TRANSFORMERS_CACHE_NAME);
    } catch {
      // Ignore
    }

    onProgress?.({
      deletedFiles,
      totalFiles,
      freedBytes,
      currentFile: 'Finalizing storage cleanup',
      progress: 96,
    });
  } catch {
    try {
      await caches.delete(TRANSFORMERS_CACHE_NAME);
    } catch {
      // Ignore
    }
  }

  await clearAllPartialDownloads();
  return { deletedFiles, freedBytes };
}
