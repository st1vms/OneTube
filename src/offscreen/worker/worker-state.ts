import { DiagnosticBuffer } from '../../shared/diagnostics';
import type { OffscreenToSwMessage, SwToOffscreenMessage } from '../../shared/messages';
import { getModelPack } from '../../shared/model-catalog';
import { isEvaluationPausedForModelState } from '../../shared/model-lifecycle';
import {
  DEFAULT_SETTINGS,
  type CaptionWindow,
  type ExtensionSettings,
  type ModelPackId,
  type ModelStatus,
  type Rule,
  type RuleMatch,
  type WatchCaptionMatch,
} from '../../shared/types';
import type { ModelPackDownloader } from '../model-downloader';
import type { LoadedEngine, LoaderPaths } from '../model-loader';
import type {
  RuleEmbeddingBundle,
  TextCalibrationContext,
  VisualDomainContext,
} from '../scorer';

export type WorkerBootMessage = {
  type: 'WORKER_BOOT';
  paths: LoaderPaths;
  silent?: boolean;
  forceWasmBackend?: boolean;
};

export type WorkerInbound = WorkerBootMessage | SwToOffscreenMessage;

export interface WatchCaptionSemanticChunkMessage {
  type: 'WATCH_CAPTION_SEMANTIC_CHUNK';
  tabId: number;
  videoId: string;
  ruleSetHash: string;
  cacheKey: string;
  formatLabel: string;
  cueCount: number;
  detWindowCount: number;
  totalSemanticWindows: number;
  windows: CaptionWindow[];
  offset: number;
  matches: WatchCaptionMatch[];
  tabGen: number;
  globalGen: number;
}

export interface QueuedJob {
  priority: number;
  tabId: number;
  enqueuedAt: number;
  enqueueSeq?: number;
  scanGen?: number;
  visualOrder?: number;
  sandboxGen?: number;
  message:
    | Extract<SwToOffscreenMessage, { type: 'EVALUATE_VIDEO_JOB' }>
    | Extract<SwToOffscreenMessage, { type: 'EVALUATE_VIDEO_VISUAL_JOB' }>
    | Extract<SwToOffscreenMessage, { type: 'EVALUATE_VIDEO_CAPTIONS_JOB' }>
    | Extract<SwToOffscreenMessage, { type: 'EVALUATE_CAPTIONS_JOB' }>
    | Extract<SwToOffscreenMessage, { type: 'EVALUATE_LIVE_CAPTION_JOB' }>
    | Extract<SwToOffscreenMessage, { type: 'EVALUATE_FRAME_JOB' }>
    | Extract<SwToOffscreenMessage, { type: 'TEST_RULE_PREVIEW' }>
    | WatchCaptionSemanticChunkMessage;
}

export interface SandboxEmbedCache {
  contentKey: string;
  titleVec?: Float32Array;
  channelVec?: Float32Array;
  tagsVec?: Float32Array;
  descVec?: Float32Array;
  framesKey?: string;
  imageVec?: Float32Array;
  imageVecs?: Float32Array[];
  captionsKey?: string;
  captionChunkVecs?: Float32Array[];
  keywordTextVecs: Map<string, Float32Array[]>;
  keywordVisualCache: Map<
    string,
    {
      visualVectors: Float32Array[];
      visualKeywordNames: string[];
      skippedNonVisualNames: string[];
    }
  >;
}

export const MAX_CHANNEL_EMBEDDINGS = 500;
export const MAX_WATCH_CAPTION_RESULTS_CACHE = 24;
export const MAX_LIVE_CAPTION_VEC_CACHE = 32;
export const MAX_TRACKED_CARD_MATCHES = 2000;
export const MICRO_BATCH_MAX_JOBS = 4;
export const MAX_VISUAL_QUEUE_PER_TAB = 300;

export const workerState = {
  sandboxEmbedCache: null as SandboxEmbedCache | null,
  latestSandboxGen: 0,
  nextWorkerEnqueueSeq: 1,

  loaderPaths: null as LoaderPaths | null,
  engine: null as LoadedEngine | null,
  loadGeneration: 0,
  activeInitPromise: null as Promise<void> | null,
  isEngineInitializing: false,
  activeDownloader: null as ModelPackDownloader | null,
  previousReadyPackId: null as ModelPackId | null,
  forcedWasmForWorkerSession: false,

  currentSettings: { ...DEFAULT_SETTINGS } as ExtensionSettings,
  currentRules: [] as Rule[],
  currentRuleSetHash: '',
  currentStatus: {
    state: 'uninitialized',
    buildMode: __BUILD_MODE__,
    modelPack: DEFAULT_SETTINGS.modelPack,
    modelId: getModelPack(DEFAULT_SETTINGS.modelPack).repoId,
    activeBackend: 'keyword-only',
    webgpuAvailable: false,
    downloadProgress: 0,
    bundledModels: [],
  } as ModelStatus,

  // In-memory rule embedding cache:
  // ruleEmbeddingsByCacheKey stores `${ruleId}:${kwHash}:${cacheModelId}` -> RuleEmbeddingBundle
  // ruleEmbeddingsMemory maps active ruleId -> RuleEmbeddingBundle for fast scoring
  ruleEmbeddingsByCacheKey: new Map<string, RuleEmbeddingBundle>(),
  ruleEmbeddingsMemory: new Map<string, RuleEmbeddingBundle>(),
  channelEmbeddingsMemory: new Map<string, Float32Array>(),
  watchCaptionResultsCache: new Map<string, WatchCaptionMatch[]>(),
  liveCaptionVecCache: new Map<string, Float32Array>(),

  ruleEmbeddingMutex: null as Promise<void> | null,
  jobQueue: [] as QueuedJob[],
  processingQueue: false,
  completedJobsCount: 0,
  inferenceProgressCounter: 0,
  tabJobGeneration: new Map<number, number>(),
  globalJobGeneration: 0,
  // Tracks ruleIds already decisively matched for (tabId, tabGen, ruleSetHash, videoId) so
  // redundant Pass 2A/2B work (including heavy CLIP vision) is skipped on already-matched cards!
  settledRuleIdsByCard: new Map<string, Set<string>>(),
};

export function safeIdb<T>(promise: Promise<T>, fallback: T, timeoutMs = 4000): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(fallback);
      }
    }, timeoutMs);
    promise.then(
      (val) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(val);
        }
      },
      () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(fallback);
        }
      }
    );
  });
}

export function isVideoEvalBlockedByModelLoad(): boolean {
  return isEvaluationPausedForModelState({
    state: workerState.currentStatus.state,
    aiEnabled: workerState.currentSettings.aiEnabled,
    initSyncPending: workerState.isEngineInitializing,
  });
}

export function purgeVideoEvaluationJobs(): void {
  workerState.globalJobGeneration++;
  workerState.settledRuleIdsByCard.clear();
  for (let i = workerState.jobQueue.length - 1; i >= 0; i--) {
    const t = workerState.jobQueue[i].message.type;
    if (
      t === 'EVALUATE_VIDEO_JOB' ||
      t === 'EVALUATE_VIDEO_VISUAL_JOB' ||
      t === 'EVALUATE_VIDEO_CAPTIONS_JOB' ||
      t === 'EVALUATE_FRAME_JOB' ||
      t === 'EVALUATE_CAPTIONS_JOB' ||
      t === 'WATCH_CAPTION_SEMANTIC_CHUNK' ||
      t === 'EVALUATE_LIVE_CAPTION_JOB'
    ) {
      workerState.jobQueue.splice(i, 1);
    }
  }
}

export function makeCardMatchKey(
  tabId: number,
  tabGen: number,
  ruleSetHash: string,
  videoId: string
): string {
  return `${tabId}:${tabGen}:${ruleSetHash}:${videoId}`;
}

export function recordSettledRuleMatches(
  cardKey: string,
  matches: ReadonlyArray<{ ruleId: string; ruleType: 'filter' | 'highlighter'; score: number }>
): void {
  if (matches.length === 0) return;
  let set = workerState.settledRuleIdsByCard.get(cardKey);
  if (!set) {
    if (workerState.settledRuleIdsByCard.size >= MAX_TRACKED_CARD_MATCHES) {
      const oldest = workerState.settledRuleIdsByCard.keys().next().value;
      if (oldest) workerState.settledRuleIdsByCard.delete(oldest);
    }
    set = new Set();
    workerState.settledRuleIdsByCard.set(cardKey, set);
  }
  for (const m of matches) {
    // Filter matches are binary (masked) once triggered; Highlighter matches keep AI refinement if < 0.90
    if (m.ruleType === 'filter' || m.score >= 0.9) {
      set.add(m.ruleId);
    }
  }
}

export function clearSettledMatchesForTab(tabId: number): void {
  const prefix = `${tabId}:`;
  for (const key of workerState.settledRuleIdsByCard.keys()) {
    if (key.startsWith(prefix)) {
      workerState.settledRuleIdsByCard.delete(key);
    }
  }
}

export function getTextCalibrationContext(): TextCalibrationContext | undefined {
  const eng = workerState.engine;
  if (!eng) return undefined;
  return {
    uiAnchorVectors: eng.textAnchorVectors,
    topicAnchorVectors: eng.textTopicAnchorVectors,
    referenceVectors: eng.textReferenceVectors,
    centroidVector: eng.textCentroidVector,
    geoAnchorVectors: eng.textGeoAnchorVectors,
    codeAnchorVectors: eng.textCodeAnchorVectors,
  };
}

export function getVisualDomainContext(): VisualDomainContext | undefined {
  const eng = workerState.engine;
  if (!eng) return undefined;
  return {
    domainVisualVectors: eng.visualDomainAnchorVectors,
    domainTextVectors: eng.visualDomainTextVectors,
    geoVisualVectors: eng.visualGeoAnchorVectors,
    geoTextVectors: eng.visualGeoTextVectors,
  };
}

export function emit(msg: OffscreenToSwMessage): void {
  self.postMessage(msg);
}

export const workerDiag = new DiagnosticBuffer({
  source: 'worker',
  onFlush: (entries) => emit({ type: 'DIAGNOSTIC_LOG_BATCH', entries }),
  flushIntervalMs: 350,
  maxBatchSize: 25,
});

export function updateStatus(status: ModelStatus): void {
  workerState.currentStatus = status;
  emit({ type: 'MODEL_STATUS', status });
}

export async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  if (!dataUrl.startsWith('data:')) {
    throw new Error('Expected a data: URL');
  }
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) {
    throw new Error('Malformed data: URL');
  }
  const header = dataUrl.slice(5, commaIdx);
  const payload = dataUrl.slice(commaIdx + 1);
  const parts = header.split(';');
  const mime = parts[0] || 'image/jpeg';
  const isBase64 = parts.slice(1).some((p) => p.toLowerCase() === 'base64');
  if (isBase64) {
    const binary = atob(payload);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mime });
  }
  return new Blob([decodeURIComponent(payload)], { type: mime });
}

export function formatDiagnosticRuleMatch(match: RuleMatch | null) {
  if (!match) return null;
  return {
    ruleId: match.ruleId,
    ruleName: match.ruleName,
    modality: match.modality,
    matchSource: match.matchSource ?? null,
    matchedExcerpt: match.matchedExcerpt ?? null,
    matchDetail: match.matchDetail ?? null,
    score: Number(match.score.toFixed(3)),
  };
}

export async function disposeEngineSafely(
  target: LoadedEngine | null,
  timeoutMs = 4000
): Promise<void> {
  workerState.sandboxEmbedCache = null;
  if (!target) return;
  try {
    await Promise.race([
      target.dispose(),
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  } catch (err) {
    console.warn('[ytai-worker] Engine dispose warning:', err);
  }
}
