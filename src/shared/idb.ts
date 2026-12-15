import type { ActivityLogEntry, CacheStats, DiagnosticLogEntry } from './types';

const DB_NAME = 'yt_local_ai_db';
const DB_VERSION = 4;

const STORES = {
  VIDEO_EMBEDDINGS: 'videoEmbeddings',
  RULE_EMBEDDINGS: 'ruleEmbeddings',
  CHANNEL_EMBEDDINGS: 'channelEmbeddings',
  MODEL_ANCHORS: 'modelAnchors',
  ACTIVITY_LOG: 'activityLog',
  DIAGNOSTIC_LOGS: 'diagnosticLogs',
} as const;

export interface VideoEmbeddingRecord {
  videoId: string;
  modelId: string;
  textVec?: Float32Array;
  titleHash?: string;
  descriptionVec?: Float32Array;
  tagsVec?: Float32Array;
  descriptionHash?: string;
  imageVec?: Float32Array;
  imageVecs?: Float32Array[];
  captionVecs?: Float32Array[];
  captionHash?: string;
  updatedAt: number;
}

export interface RuleEmbeddingRecord {
  cacheKey: string; // `${ruleId}:${keywordsHash}:${modelId}`
  ruleId: string;
  modelId: string;
  vectors: Float32Array[];
  visualVectors?: Float32Array[];
  updatedAt: number;
}

export interface ChannelEmbeddingRecord {
  cacheKey: string; // `${channelLower}:${modelId}`
  modelId: string;
  vector: Float32Array;
  updatedAt: number;
}

export interface ModelAnchorRecord {
  cacheKey: string; // e.g. `text:${repoId}:${dtype}:${backend}:${promptHash}`
  modelId: string;
  vectors: Float32Array[];
  updatedAt: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;
let videoEmbeddingWriteCount = 0;
let channelEmbeddingWriteCount = 0;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORES.VIDEO_EMBEDDINGS)) {
        const store = db.createObjectStore(STORES.VIDEO_EMBEDDINGS, { keyPath: 'videoId' });
        store.createIndex('byUpdatedAt', 'updatedAt');
      }
      if (!db.objectStoreNames.contains(STORES.RULE_EMBEDDINGS)) {
        const store = db.createObjectStore(STORES.RULE_EMBEDDINGS, { keyPath: 'cacheKey' });
        store.createIndex('byRuleId', 'ruleId');
      }
      if (!db.objectStoreNames.contains(STORES.CHANNEL_EMBEDDINGS)) {
        const store = db.createObjectStore(STORES.CHANNEL_EMBEDDINGS, { keyPath: 'cacheKey' });
        store.createIndex('byUpdatedAt', 'updatedAt');
      }
      if (!db.objectStoreNames.contains(STORES.MODEL_ANCHORS)) {
        const store = db.createObjectStore(STORES.MODEL_ANCHORS, { keyPath: 'cacheKey' });
        store.createIndex('byUpdatedAt', 'updatedAt');
      }
      if (!db.objectStoreNames.contains(STORES.ACTIVITY_LOG)) {
        const store = db.createObjectStore(STORES.ACTIVITY_LOG, {
          keyPath: 'id',
          autoIncrement: true,
        });
        store.createIndex('byTimestamp', 'timestamp');
      }
      if (!db.objectStoreNames.contains(STORES.DIAGNOSTIC_LOGS)) {
        const store = db.createObjectStore(STORES.DIAGNOSTIC_LOGS, {
          keyPath: 'id',
          autoIncrement: true,
        });
        store.createIndex('byTimestamp', 'timestamp');
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onblocked = () => {
      dbPromise = null;
      reject(new Error('IndexedDB upgrade blocked by another open extension context'));
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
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

export async function getVideoEmbedding(
  videoId: string,
  modelId: string
): Promise<VideoEmbeddingRecord | null> {
  const db = await openDb();
  const tx = db.transaction(STORES.VIDEO_EMBEDDINGS, 'readonly');
  const rec = (await reqToPromise(
    tx.objectStore(STORES.VIDEO_EMBEDDINGS).get(videoId)
  )) as VideoEmbeddingRecord | undefined;
  if (!rec || rec.modelId !== modelId) return null;
  return rec;
}

export async function putVideoEmbedding(
  record: VideoEmbeddingRecord,
  maxCachedVideos = 5000
): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORES.VIDEO_EMBEDDINGS, 'readwrite');
  const store = tx.objectStore(STORES.VIDEO_EMBEDDINGS);
  store.put(record);
  await txDone(tx);

  // Periodic LRU prune when exceeding budget (skip recounting on every single card during large bursts)
  videoEmbeddingWriteCount++;
  if (maxCachedVideos <= 50 || videoEmbeddingWriteCount % 20 === 0) {
    const count = await countStore(db, STORES.VIDEO_EMBEDDINGS);
    if (count > maxCachedVideos) {
      await pruneOldest(db, STORES.VIDEO_EMBEDDINGS, 'byUpdatedAt', count - maxCachedVideos);
    }
  }
}

export async function getRuleEmbedding(cacheKey: string): Promise<RuleEmbeddingRecord | null> {
  const db = await openDb();
  const tx = db.transaction(STORES.RULE_EMBEDDINGS, 'readonly');
  const rec = (await reqToPromise(
    tx.objectStore(STORES.RULE_EMBEDDINGS).get(cacheKey)
  )) as RuleEmbeddingRecord | undefined;
  return rec ?? null;
}

export async function putRuleEmbedding(record: RuleEmbeddingRecord): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORES.RULE_EMBEDDINGS, 'readwrite');
  tx.objectStore(STORES.RULE_EMBEDDINGS).put(record);
  await txDone(tx);
}

export async function getChannelEmbeddingsBatch(
  cacheKeys: string[]
): Promise<Map<string, Float32Array>> {
  const uniqueKeys = [...new Set(cacheKeys.filter(Boolean))];
  const out = new Map<string, Float32Array>();
  if (uniqueKeys.length === 0) return out;

  const db = await openDb();
  const tx = db.transaction(STORES.CHANNEL_EMBEDDINGS, 'readonly');
  const store = tx.objectStore(STORES.CHANNEL_EMBEDDINGS);
  const recs = await Promise.all(
    uniqueKeys.map((key) => reqToPromise(store.get(key)) as Promise<ChannelEmbeddingRecord | undefined>)
  );
  for (let i = 0; i < uniqueKeys.length; i++) {
    const rec = recs[i];
    if (rec?.vector && rec.vector.length > 0) {
      out.set(uniqueKeys[i], rec.vector);
    }
  }
  return out;
}

export async function putChannelEmbedding(
  record: ChannelEmbeddingRecord,
  maxCachedChannels = 2000
): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORES.CHANNEL_EMBEDDINGS, 'readwrite');
  tx.objectStore(STORES.CHANNEL_EMBEDDINGS).put(record);
  await txDone(tx);

  channelEmbeddingWriteCount++;
  if (maxCachedChannels <= 50 || channelEmbeddingWriteCount % 20 === 0) {
    const count = await countStore(db, STORES.CHANNEL_EMBEDDINGS);
    if (count > maxCachedChannels) {
      await pruneOldest(db, STORES.CHANNEL_EMBEDDINGS, 'byUpdatedAt', count - maxCachedChannels);
    }
  }
}

export async function getModelAnchors(cacheKey: string): Promise<ModelAnchorRecord | null> {
  const db = await openDb();
  const tx = db.transaction(STORES.MODEL_ANCHORS, 'readonly');
  const rec = (await reqToPromise(
    tx.objectStore(STORES.MODEL_ANCHORS).get(cacheKey)
  )) as ModelAnchorRecord | undefined;
  return rec ?? null;
}

export async function putModelAnchors(
  record: ModelAnchorRecord,
  maxEntries = 12
): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORES.MODEL_ANCHORS, 'readwrite');
  tx.objectStore(STORES.MODEL_ANCHORS).put(record);
  await txDone(tx);

  const count = await countStore(db, STORES.MODEL_ANCHORS);
  if (count > maxEntries) {
    await pruneOldest(db, STORES.MODEL_ANCHORS, 'byUpdatedAt', count - maxEntries);
  }
}

export async function clearEmbeddingCache(): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(
    [
      STORES.VIDEO_EMBEDDINGS,
      STORES.RULE_EMBEDDINGS,
      STORES.CHANNEL_EMBEDDINGS,
      STORES.MODEL_ANCHORS,
    ],
    'readwrite'
  );
  tx.objectStore(STORES.VIDEO_EMBEDDINGS).clear();
  tx.objectStore(STORES.RULE_EMBEDDINGS).clear();
  tx.objectStore(STORES.CHANNEL_EMBEDDINGS).clear();
  tx.objectStore(STORES.MODEL_ANCHORS).clear();
  await txDone(tx);
}

export async function appendActivityLogs(
  entries: Array<Omit<ActivityLogEntry, 'id'>>,
  maxLogEntries = 1000
): Promise<void> {
  if (entries.length === 0) return;
  const db = await openDb();
  const tx = db.transaction(STORES.ACTIVITY_LOG, 'readwrite');
  const store = tx.objectStore(STORES.ACTIVITY_LOG);
  for (const entry of entries) {
    store.add(entry);
  }
  await txDone(tx);

  const count = await countStore(db, STORES.ACTIVITY_LOG);
  if (count > maxLogEntries) {
    await pruneOldest(db, STORES.ACTIVITY_LOG, 'byTimestamp', count - maxLogEntries);
  }
}

export async function appendActivityLog(
  entry: Omit<ActivityLogEntry, 'id'>,
  maxLogEntries = 1000
): Promise<void> {
  await appendActivityLogs([entry], maxLogEntries);
}

export async function getActivityLogs(limit = 200): Promise<ActivityLogEntry[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.ACTIVITY_LOG, 'readonly');
    const index = tx.objectStore(STORES.ACTIVITY_LOG).index('byTimestamp');
    const results: ActivityLogEntry[] = [];
    const cursorReq = index.openCursor(null, 'prev');
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (!cursor || results.length >= limit) {
        resolve(results);
        return;
      }
      results.push(cursor.value as ActivityLogEntry);
      cursor.continue();
    };
    cursorReq.onerror = () => reject(cursorReq.error);
  });
}

export async function clearActivityLogs(): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORES.ACTIVITY_LOG, 'readwrite');
  tx.objectStore(STORES.ACTIVITY_LOG).clear();
  await txDone(tx);
}

export async function appendDiagnosticLogs(
  entries: Array<Omit<DiagnosticLogEntry, 'id'>>,
  maxEntries = 4000
): Promise<void> {
  if (entries.length === 0) return;
  const db = await openDb();
  const tx = db.transaction(STORES.DIAGNOSTIC_LOGS, 'readwrite');
  const store = tx.objectStore(STORES.DIAGNOSTIC_LOGS);
  for (const entry of entries) {
    store.add(entry);
  }
  await txDone(tx);

  const count = await countStore(db, STORES.DIAGNOSTIC_LOGS);
  if (count > maxEntries) {
    await pruneOldest(db, STORES.DIAGNOSTIC_LOGS, 'byTimestamp', count - maxEntries);
  }
}

export async function getDiagnosticLogs(limit = 500): Promise<DiagnosticLogEntry[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.DIAGNOSTIC_LOGS, 'readonly');
    const index = tx.objectStore(STORES.DIAGNOSTIC_LOGS).index('byTimestamp');
    const results: DiagnosticLogEntry[] = [];
    const cursorReq = index.openCursor(null, 'prev');
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (!cursor || results.length >= limit) {
        resolve(results);
        return;
      }
      results.push(cursor.value as DiagnosticLogEntry);
      cursor.continue();
    };
    cursorReq.onerror = () => reject(cursorReq.error);
  });
}

export async function clearDiagnosticLogs(): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORES.DIAGNOSTIC_LOGS, 'readwrite');
  tx.objectStore(STORES.DIAGNOSTIC_LOGS).clear();
  await txDone(tx);
}

export async function getCacheStats(): Promise<CacheStats> {
  const db = await openDb();
  const [cachedVideos, cachedRules, logEntries, diagnosticLogEntries] = await Promise.all([
    countStore(db, STORES.VIDEO_EMBEDDINGS),
    countStore(db, STORES.RULE_EMBEDDINGS),
    countStore(db, STORES.ACTIVITY_LOG),
    countStore(db, STORES.DIAGNOSTIC_LOGS),
  ]);
  return { cachedVideos, cachedRules, logEntries, diagnosticLogEntries };
}

async function countStore(db: IDBDatabase, storeName: string): Promise<number> {
  const tx = db.transaction(storeName, 'readonly');
  return reqToPromise(tx.objectStore(storeName).count());
}

async function pruneOldest(
  db: IDBDatabase,
  storeName: string,
  indexName: string,
  deleteCount: number
): Promise<void> {
  if (deleteCount <= 0) return;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const index = tx.objectStore(storeName).index(indexName);
    let deleted = 0;
    const req = index.openCursor(null, 'next');
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor || deleted >= deleteCount) {
        resolve();
        return;
      }
      cursor.delete();
      deleted++;
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

export function resetDbConnectionForTests(): void {
  dbPromise = null;
}
