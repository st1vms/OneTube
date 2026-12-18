import {
  getPackDownloadFiles,
  type ModelPackDescriptor,
} from '../../shared/model-catalog';
import type {
  DownloadFileProgress,
  ModelDownloadDetails,
  ModelPackId,
} from '../../shared/types';

export const TRANSFORMERS_CACHE_NAME = 'transformers-cache';
const DOWNLOAD_DB_NAME = 'yt_model_downloads_db';
const DOWNLOAD_DB_VERSION = 1;
const META_STORE = 'meta';
const CHUNKS_STORE = 'chunks';

export interface PartialDownloadMeta {
  url: string;
  packId: ModelPackId;
  totalBytes: number;
  downloadedBytes: number;
  chunkCount: number;
  etag?: string;
  contentType?: string;
  updatedAt: number;
}

interface PartialDownloadChunkRecord {
  key: string;
  url: string;
  chunkIndex: number;
  data: ArrayBuffer;
}

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

// In-memory fallback used only if IndexedDB is unavailable in a test/restricted context
const memMetaStore = new Map<string, PartialDownloadMeta>();
const memChunksStore = new Map<string, PartialDownloadChunkRecord[]>();
let downloadDbPromise: Promise<IDBDatabase> | null = null;

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openDownloadDb(): Promise<IDBDatabase> {
  if (downloadDbPromise) return downloadDbPromise;
  downloadDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DOWNLOAD_DB_NAME, DOWNLOAD_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(META_STORE)) {
        db.createObjectStore(META_STORE, { keyPath: 'url' });
      }
      if (!db.objectStoreNames.contains(CHUNKS_STORE)) {
        const chunks = db.createObjectStore(CHUNKS_STORE, { keyPath: 'key' });
        chunks.createIndex('byUrl', 'url');
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        downloadDbPromise = null;
      };
      resolve(db);
    };
    req.onblocked = () => {
      downloadDbPromise = null;
      reject(new Error('IndexedDB download store upgrade blocked'));
    };
    req.onerror = () => {
      downloadDbPromise = null;
      reject(req.error);
    };
  });
  return downloadDbPromise;
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Transaction aborted'));
  });
}

export async function getPartialDownloadMeta(url: string): Promise<PartialDownloadMeta | null> {
  if (!hasIndexedDb()) {
    return memMetaStore.get(url) ?? null;
  }
  try {
    const db = await openDownloadDb();
    const tx = db.transaction(META_STORE, 'readonly');
    const rec = (await reqToPromise(
      tx.objectStore(META_STORE).get(url)
    )) as PartialDownloadMeta | undefined;
    return rec ?? null;
  } catch {
    return memMetaStore.get(url) ?? null;
  }
}

export async function appendPartialDownloadChunk(
  meta: PartialDownloadMeta,
  chunkIndex: number,
  data: ArrayBuffer
): Promise<void> {
  const key = `${meta.url}#${chunkIndex}`;
  const chunkRecord: PartialDownloadChunkRecord = {
    key,
    url: meta.url,
    chunkIndex,
    data,
  };
  if (!hasIndexedDb()) {
    memMetaStore.set(meta.url, meta);
    const list = memChunksStore.get(meta.url) ?? [];
    list[chunkIndex] = chunkRecord;
    memChunksStore.set(meta.url, list);
    return;
  }
  const db = await openDownloadDb();
  const tx = db.transaction([META_STORE, CHUNKS_STORE], 'readwrite');
  tx.objectStore(META_STORE).put(meta);
  tx.objectStore(CHUNKS_STORE).put(chunkRecord);
  await txDone(tx);
}

export async function readPartialDownloadChunks(url: string): Promise<ArrayBuffer[]> {
  if (!hasIndexedDb()) {
    const list = memChunksStore.get(url) ?? [];
    return list
      .filter((r): r is PartialDownloadChunkRecord => Boolean(r))
      .sort((a, b) => a.chunkIndex - b.chunkIndex)
      .map((r) => r.data);
  }
  const db = await openDownloadDb();
  const tx = db.transaction(CHUNKS_STORE, 'readonly');
  const index = tx.objectStore(CHUNKS_STORE).index('byUrl');
  const rows = (await reqToPromise(
    index.getAll(IDBKeyRange.only(url))
  )) as PartialDownloadChunkRecord[];
  rows.sort((a, b) => a.chunkIndex - b.chunkIndex);
  return rows.map((r) => r.data);
}

export async function clearPartialDownloadsForUrls(urls: readonly string[]): Promise<void> {
  if (urls.length === 0) return;
  for (const url of urls) {
    memMetaStore.delete(url);
    memChunksStore.delete(url);
  }
  if (!hasIndexedDb()) return;
  try {
    const db = await openDownloadDb();
    const tx = db.transaction([META_STORE, CHUNKS_STORE], 'readwrite');
    const metaStore = tx.objectStore(META_STORE);
    const chunksStore = tx.objectStore(CHUNKS_STORE);
    const byUrl = chunksStore.index('byUrl');
    for (const url of urls) {
      metaStore.delete(url);
      const keys = (await reqToPromise(byUrl.getAllKeys(IDBKeyRange.only(url)))) as IDBValidKey[];
      for (const k of keys) {
        chunksStore.delete(k);
      }
    }
    await txDone(tx);
  } catch {
    // Ignore IDB cleanup failures
  }
}

export async function clearAllPartialDownloads(): Promise<void> {
  memMetaStore.clear();
  memChunksStore.clear();
  if (!hasIndexedDb()) return;
  try {
    const db = await openDownloadDb();
    const tx = db.transaction([META_STORE, CHUNKS_STORE], 'readwrite');
    tx.objectStore(META_STORE).clear();
    tx.objectStore(CHUNKS_STORE).clear();
    await txDone(tx);
  } catch {
    // Ignore IDB clear failures
  }
}

export async function openTransformersCache(): Promise<Cache | null> {
  if (typeof caches === 'undefined') return null;
  try {
    return await caches.open(TRANSFORMERS_CACHE_NAME);
  } catch {
    return null;
  }
}

export async function readCachedAssetSize(cache: Cache | null, url: string): Promise<number | null> {
  if (!cache) return null;
  try {
    const match = await cache.match(url);
    if (!match) return null;
    const cl = match.headers.get('content-length');
    if (cl && /^\d+$/.test(cl)) {
      return parseInt(cl, 10);
    }
    return 0;
  } catch {
    return null;
  }
}

export function concatUint8Arrays(parts: readonly Uint8Array[], totalLength: number): Uint8Array {
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

export function parseContentRangeHeader(
  header: string | null
): { start: number; end: number; total: number } | null {
  if (!header) return null;
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(header.trim());
  if (!match) return null;
  const start = parseInt(match[1], 10);
  const end = parseInt(match[2], 10);
  const total = match[3] === '*' ? -1 : parseInt(match[3], 10);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return { start, end, total };
}

export function inferContentType(url: string, headerType: string | null): string {
  if (headerType && headerType.trim()) return headerType;
  if (url.endsWith('.json')) return 'application/json';
  return 'application/octet-stream';
}

export function computeFilePercent(
  loaded: number,
  total: number,
  status: DownloadFileProgress['status']
): number {
  if (status === 'cached' || status === 'done') return 100;
  if (total <= 0) return loaded > 0 ? 10 : 0;
  return Math.max(0, Math.min(99, Math.round((loaded / total) * 100)));
}

/**
 * Inspects `transformers-cache` + `yt_model_downloads_db` for a pack that has partial
 * progress saved locally (either from an explicit Pause or an interrupted download),
 * returning a paused `ModelDownloadDetails` snapshot when resumable progress exists.
 */
export async function inspectResumablePackProgress(
  pack: ModelPackDescriptor,
  options?: { preferWebGpuFp16?: boolean }
): Promise<ModelDownloadDetails | null> {
  const assets = getPackDownloadFiles(pack, options);
  const cache = await openTransformersCache();

  let hasPartialMeta = false;
  let loadedBytes = 0;
  let totalBytes = 0;
  let networkLoadedBytes = 0;
  let networkTotalBytes = 0;
  let completedFiles = 0;
  let cachedFiles = 0;

  const files: DownloadFileProgress[] = [];

  for (const asset of assets) {
    const cachedSize = await readCachedAssetSize(cache, asset.url);
    if (cachedSize !== null) {
      const size = cachedSize > 0 ? cachedSize : asset.expectedBytes;
      cachedFiles++;
      completedFiles++;
      loadedBytes += size;
      totalBytes += size;
      files.push({
        id: asset.id,
        file: asset.file,
        label: asset.label,
        stage: asset.stage,
        loadedBytes: size,
        totalBytes: size,
        progress: 100,
        status: 'cached',
      });
      continue;
    }

    const partial = await getPartialDownloadMeta(asset.url);
    const fileTotal =
      partial && partial.totalBytes > 0 ? partial.totalBytes : asset.expectedBytes;
    const fileLoaded = partial ? Math.min(fileTotal, partial.downloadedBytes) : 0;
    if (partial && partial.downloadedBytes > 0) {
      hasPartialMeta = true;
    }

    totalBytes += fileTotal;
    networkTotalBytes += fileTotal;
    loadedBytes += fileLoaded;
    networkLoadedBytes += fileLoaded;

    files.push({
      id: asset.id,
      file: asset.file,
      label: asset.label,
      stage: asset.stage,
      loadedBytes: fileLoaded,
      totalBytes: fileTotal,
      progress: computeFilePercent(fileLoaded, fileTotal, 'paused'),
      status: fileLoaded > 0 ? 'paused' : 'queued',
    });
  }

  // Only treat as resumable/paused when partial IDB chunk metadata exists from a paused/interrupted run
  if (!hasPartialMeta || completedFiles === assets.length) {
    return null;
  }

  return {
    packId: pack.id,
    phase: 'paused',
    loadedBytes,
    totalBytes,
    networkLoadedBytes,
    networkTotalBytes,
    speedBytesPerSec: 0,
    etaSeconds: null,
    completedFiles,
    totalFiles: assets.length,
    cachedFiles,
    activeConnections: 0,
    startedAt: Date.now(),
    files,
    canPause: false,
    canResume: true,
    canCancel: true,
  };
}
