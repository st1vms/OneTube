import {
  buildTagsSemanticText,
  computeDescriptionCacheHash,
  sanitizeVideoDescription,
  sanitizeVideoTags,
  stripCaptionStageCues,
} from '../shared/description-utils';
import { DiagnosticBuffer } from '../shared/diagnostics';
import {
  clearEmbeddingCache,
  getRuleEmbedding,
  getVideoEmbedding,
  putRuleEmbedding,
  putVideoEmbedding,
} from '../shared/idb';
import type { OffscreenToSwMessage, SwToOffscreenMessage } from '../shared/messages';
import { getModelPack } from '../shared/model-catalog';
import { computeKeywordsHash, computeRuleSetHash } from '../shared/storage';
import { meetsThreshold } from '../shared/text-matcher';
import {
  DEFAULT_SETTINGS,
  type ExtensionSettings,
  type ModelPackId,
  type ModelStatus,
  type Rule,
  type VideoCardInput,
  type WatchCaptionMatch,
} from '../shared/types';
import { buildCaptionWindows, parseCaptions } from './caption-parser';
import {
  clearTransformersBrowserCache,
  inspectCachedModelPacks,
  isClipCompatibleKeyword,
  loadInferenceEngine,
  type LoadedEngine,
  type LoaderPaths,
} from './model-loader';
import {
  cosineSimilarity,
  evaluateRulesHybrid,
  evaluateSingleModality,
  type RuleEmbeddingBundle,
  type TextCalibrationContext,
  type VisualDomainContext,
} from './scorer';

type WorkerBootMessage = {
  type: 'WORKER_BOOT';
  paths: LoaderPaths;
  silent?: boolean;
};

type WorkerInbound = WorkerBootMessage | SwToOffscreenMessage;

interface QueuedJob {
  priority: number;
  tabId: number;
  enqueuedAt: number;
  message:
    | Extract<SwToOffscreenMessage, { type: 'EVALUATE_VIDEO_JOB' }>
    | Extract<SwToOffscreenMessage, { type: 'EVALUATE_VIDEO_VISUAL_JOB' }>
    | Extract<SwToOffscreenMessage, { type: 'EVALUATE_CAPTIONS_JOB' }>
    | Extract<SwToOffscreenMessage, { type: 'EVALUATE_LIVE_CAPTION_JOB' }>
    | Extract<SwToOffscreenMessage, { type: 'EVALUATE_FRAME_JOB' }>
    | Extract<SwToOffscreenMessage, { type: 'TEST_RULE_PREVIEW' }>;
}

function safeIdb<T>(promise: Promise<T>, fallback: T, timeoutMs = 4000): Promise<T> {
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

let loaderPaths: LoaderPaths | null = null;
let engine: LoadedEngine | null = null;
let loadGeneration = 0;

let currentSettings: ExtensionSettings = { ...DEFAULT_SETTINGS };
let currentRules: Rule[] = [];
let currentRuleSetHash = '';
let currentStatus: ModelStatus = {
  state: 'uninitialized',
  buildMode: __BUILD_MODE__,
  modelPack: DEFAULT_SETTINGS.modelPack,
  modelId: getModelPack(DEFAULT_SETTINGS.modelPack).repoId,
  activeBackend: 'keyword-only',
  webgpuAvailable: false,
  downloadProgress: 0,
  bundledModels: [],
};

// In-memory rule embedding cache:
// ruleEmbeddingsByCacheKey stores `${ruleId}:${kwHash}:${cacheModelId}` -> RuleEmbeddingBundle
// ruleEmbeddingsMemory maps active ruleId -> RuleEmbeddingBundle for fast scoring
const ruleEmbeddingsByCacheKey = new Map<string, RuleEmbeddingBundle>();
const ruleEmbeddingsMemory = new Map<string, RuleEmbeddingBundle>();
const channelEmbeddingsMemory = new Map<string, Float32Array>();
const MAX_CHANNEL_EMBEDDINGS = 500;
const MAX_TRACKED_CARD_MATCHES = 2000;
const MICRO_BATCH_MAX_JOBS = 8;
const MICRO_BATCH_MAX_TEXTS = 24;
let ruleEmbeddingMutex: Promise<void> | null = null;
const jobQueue: QueuedJob[] = [];
let processingQueue = false;
let completedJobsCount = 0;
const tabJobGeneration = new Map<number, number>();
let globalJobGeneration = 0;
// Tracks ruleIds already decisively matched for (tabId, tabGen, ruleSetHash, videoId) so
// redundant Pass 2A/2B work (including heavy CLIP vision) is skipped on already-matched cards!
const settledRuleIdsByCard = new Map<string, Set<string>>();

function makeCardMatchKey(
  tabId: number,
  tabGen: number,
  ruleSetHash: string,
  videoId: string
): string {
  return `${tabId}:${tabGen}:${ruleSetHash}:${videoId}`;
}

function recordSettledRuleMatches(
  cardKey: string,
  matches: ReadonlyArray<{ ruleId: string; ruleType: 'filter' | 'highlighter'; score: number }>
): void {
  if (matches.length === 0) return;
  let set = settledRuleIdsByCard.get(cardKey);
  if (!set) {
    if (settledRuleIdsByCard.size >= MAX_TRACKED_CARD_MATCHES) {
      const oldest = settledRuleIdsByCard.keys().next().value;
      if (oldest) settledRuleIdsByCard.delete(oldest);
    }
    set = new Set();
    settledRuleIdsByCard.set(cardKey, set);
  }
  for (const m of matches) {
    // Filter matches are binary (masked) once triggered; Highlighter matches keep AI refinement if < 0.90
    if (m.ruleType === 'filter' || m.score >= 0.9) {
      set.add(m.ruleId);
    }
  }
}

function clearSettledMatchesForTab(tabId: number): void {
  const prefix = `${tabId}:`;
  for (const key of settledRuleIdsByCard.keys()) {
    if (key.startsWith(prefix)) {
      settledRuleIdsByCard.delete(key);
    }
  }
}

function getTextCalibrationContext(): TextCalibrationContext | undefined {
  if (!engine) return undefined;
  return {
    uiAnchorVectors: engine.textAnchorVectors,
    topicAnchorVectors: engine.textTopicAnchorVectors,
    referenceVectors: engine.textReferenceVectors,
    centroidVector: engine.textCentroidVector,
    geoAnchorVectors: engine.textGeoAnchorVectors,
    codeAnchorVectors: engine.textCodeAnchorVectors,
  };
}

function getVisualDomainContext(): VisualDomainContext | undefined {
  if (!engine) return undefined;
  return {
    domainVisualVectors: engine.visualDomainAnchorVectors,
    domainTextVectors: engine.visualDomainTextVectors,
    geoVisualVectors: engine.visualGeoAnchorVectors,
    geoTextVectors: engine.visualGeoTextVectors,
  };
}

function emit(msg: OffscreenToSwMessage): void {
  self.postMessage(msg);
}

const workerDiag = new DiagnosticBuffer({
  source: 'worker',
  onFlush: (entries) => emit({ type: 'DIAGNOSTIC_LOG_BATCH', entries }),
  flushIntervalMs: 350,
  maxBatchSize: 25,
});

function updateStatus(status: ModelStatus): void {
  currentStatus = status;
  emit({ type: 'MODEL_STATUS', status });
}

async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const match = /^data:([^;,]+)?(?:;base64)?,(.*)$/i.exec(dataUrl);
  if (match && /;base64,/i.test(dataUrl.slice(0, 64))) {
    const mime = match[1] || 'image/jpeg';
    const binary = atob(match[2]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mime });
  }
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 5000) : null;
  try {
    const res = await fetch(dataUrl, controller ? { signal: controller.signal } : undefined);
    return await res.blob();
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function ensureRuleEmbeddings(): Promise<void> {
  if (!engine) return;
  while (ruleEmbeddingMutex) {
    await ruleEmbeddingMutex;
  }
  const run = (async () => {
    const activeEngine = engine;
    if (!activeEngine) return;
    const modelId = activeEngine.cacheModelId;
    const activeIds = new Set<string>();
    // Snapshot rules so concurrent UPDATE_RULES mid-await can't tear iteration
    const rulesSnapshot = [...currentRules];
    const needVisualRules: Array<{
      rule: Rule;
      cacheKey: string;
      textVectors: Float32Array[];
    }> = [];

    for (const rule of rulesSnapshot) {
      if (!rule.enabled || rule.keywords.length === 0) continue;
      activeIds.add(rule.id);

      const kwHash = computeKeywordsHash(rule.keywords);
      const cacheKey = `${rule.id}:${kwHash}:${modelId}`;
      const expectsVisual = Boolean(activeEngine.encodeVisualPrompts);

      const inMem = ruleEmbeddingsByCacheKey.get(cacheKey);
      if (inMem && (!expectsVisual || inMem.visualVectors.length === rule.keywords.length)) {
        ruleEmbeddingsMemory.set(rule.id, inMem);
        continue;
      }

      const cached = await safeIdb(getRuleEmbedding(cacheKey), null);
      const cachedHasVisual = Boolean(
        cached?.visualVectors && cached.visualVectors.length === rule.keywords.length
      );
      if (
        cached &&
        cached.vectors.length === rule.keywords.length &&
        (!expectsVisual || cachedHasVisual)
      ) {
        const bundle: RuleEmbeddingBundle = {
          textVectors: cached.vectors,
          visualVectors: cached.visualVectors ?? [],
        };
        ruleEmbeddingsByCacheKey.set(cacheKey, bundle);
        ruleEmbeddingsMemory.set(rule.id, bundle);
        continue;
      }

      try {
        const textVectors =
          inMem?.textVectors ??
          (cached && cached.vectors.length === rule.keywords.length
            ? cached.vectors
            : await activeEngine.encodeText(rule.keywords));

        // Immediately publish MiniLM text vectors so Pass 1 text semantic matching works right away
        const provisionalBundle: RuleEmbeddingBundle = { textVectors, visualVectors: [] };
        ruleEmbeddingsByCacheKey.set(cacheKey, provisionalBundle);
        ruleEmbeddingsMemory.set(rule.id, provisionalBundle);

        if (expectsVisual) {
          // Check if Step 2 already pre-encoded every CLIP-compatible keyword for this rule!
          const preMap = activeEngine.preEncodedVisualPrompts;
          const allPreEncoded =
            preMap &&
            rule.keywords.every((k) => {
              const norm = k.trim().toLowerCase();
              return !norm || !isClipCompatibleKeyword(norm) || preMap.has(norm);
            });

          if (allPreEncoded && preMap) {
            const visualVectors = rule.keywords.map((kw) => {
              const norm = kw.trim().toLowerCase();
              if (!norm || !isClipCompatibleKeyword(norm)) return new Float32Array(0);
              return preMap.get(norm) ?? new Float32Array(0);
            });
            const bundle: RuleEmbeddingBundle = { textVectors, visualVectors };
            ruleEmbeddingsByCacheKey.set(cacheKey, bundle);
            ruleEmbeddingsMemory.set(rule.id, bundle);
            await safeIdb(
              putRuleEmbedding({
                cacheKey,
                ruleId: rule.id,
                modelId,
                vectors: textVectors,
                visualVectors,
                updatedAt: Date.now(),
              }),
              undefined
            );
          } else {
            needVisualRules.push({ rule, cacheKey, textVectors });
          }
        } else {
          await safeIdb(
            putRuleEmbedding({
              cacheKey,
              ruleId: rule.id,
              modelId,
              vectors: textVectors,
              visualVectors: [],
              updatedAt: Date.now(),
            }),
            undefined
          );
        }
      } catch (err) {
        workerDiag.log('eval', 'warn', 'rule_text_encode_error', `Failed encoding rule keywords`, {
          ruleName: rule.name,
          keywordCount: rule.keywords.length,
          error: err instanceof Error ? err : String(err),
        });
        console.warn('[ytai-worker] Failed encoding rule keywords:', rule.name, err);
      }
    }

    // Batch-encode ALL rules missing CLIP visual prompt vectors in ONE single pass
    if (needVisualRules.length > 0 && activeEngine.encodeVisualPrompts) {
      const visStart = performance.now();
      try {
        const flatKeywords: string[] = [];
        const counts: number[] = [];
        for (const item of needVisualRules) {
          counts.push(item.rule.keywords.length);
          flatKeywords.push(...item.rule.keywords);
        }
        const totalKw = flatKeywords.length;
        // encodeVisualPrompts returns 1 ensembled vector per keyword (or empty sentinel for non-Latin)
        const allVisualVecs = await activeEngine.encodeVisualPrompts(flatKeywords);
        let offset = 0;
        for (let i = 0; i < needVisualRules.length; i++) {
          const item = needVisualRules[i];
          const count = counts[i];
          const visualVectors = allVisualVecs.slice(offset, offset + count);
          offset += count;

          const bundle: RuleEmbeddingBundle = {
            textVectors: item.textVectors,
            visualVectors,
          };
          ruleEmbeddingsByCacheKey.set(item.cacheKey, bundle);
          ruleEmbeddingsMemory.set(item.rule.id, bundle);
          await safeIdb(
            putRuleEmbedding({
              cacheKey: item.cacheKey,
              ruleId: item.rule.id,
              modelId,
              vectors: item.textVectors,
              visualVectors,
              updatedAt: Date.now(),
            }),
            undefined
          );
        }
        workerDiag.log('eval', 'info', 'rule_visual_prompts_encoded', `Encoded visual prompts for ${needVisualRules.length} rule(s)`, {
          ruleCount: needVisualRules.length,
          keywordCount: totalKw,
          elapsedMs: Math.round(performance.now() - visStart),
        });
      } catch (err) {
        workerDiag.log('eval', 'warn', 'rule_visual_encode_error', 'Failed batch-encoding CLIP visual rule prompts', {
          ruleCount: needVisualRules.length,
          error: err instanceof Error ? err : String(err),
        });
        console.warn('[ytai-worker] Failed batch-encoding CLIP visual rule prompts:', err);
      }
    }

    for (const key of ruleEmbeddingsMemory.keys()) {
      if (!activeIds.has(key)) {
        ruleEmbeddingsMemory.delete(key);
      }
    }
  })();

  ruleEmbeddingMutex = run;
  try {
    await run;
  } finally {
    if (ruleEmbeddingMutex === run) {
      ruleEmbeddingMutex = null;
    }
  }
}

async function disposeEngineSafely(
  target: LoadedEngine | null,
  timeoutMs = 4000
): Promise<void> {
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

async function initEngine(downloadIfMissing: boolean): Promise<void> {
  if (!loaderPaths) return;
  const myGen = ++loadGeneration;

  if (!currentSettings.aiEnabled) {
    if (engine) {
      const prevEngine = engine;
      engine = null;
      await disposeEngineSafely(prevEngine);
    }
    const inventory = await inspectCachedModelPacks({
      preferWebGpuFp16: currentSettings.backendPreference !== 'wasm' && currentStatus.webgpuAvailable,
    });
    if (myGen !== loadGeneration) return;
    updateStatus({
      ...currentStatus,
      state: 'ready',
      modelPack: currentSettings.modelPack,
      modelId: getModelPack(currentSettings.modelPack).repoId,
      activeBackend: 'keyword-only',
      visionReady: false,
      downloadProgress: 100,
      downloadFile: undefined,
      warning: undefined,
      error: undefined,
      cachedPacks: inventory.cachedPacks,
      cacheFileCount: inventory.fileCount,
      cacheTotalBytes: inventory.totalBytes,
    });
    return;
  }

  if (engine) {
    const prevEngine = engine;
    engine = null;
    await disposeEngineSafely(prevEngine);
  }
  ruleEmbeddingsMemory.clear();

  const activeKeywords = currentRules
    .filter((r) => r.enabled)
    .flatMap((r) => r.keywords);

  const { engine: loaded, status } = await loadInferenceEngine({
    packId: currentSettings.modelPack,
    backendPreference: currentSettings.backendPreference,
    paths: loaderPaths,
    downloadIfMissing,
    initialVisualKeywords: activeKeywords,
    deferReadyStatus: true,
    isCancelled: () => myGen !== loadGeneration,
    onTextEngineReady: (partialEngine) => {
      if (myGen !== loadGeneration) return;
      engine = partialEngine;
      // Pre-encode MiniLM rule vectors immediately while visual encoder loads
      void ensureRuleEmbeddings();
    },
    onStatus: (st) => {
      if (myGen !== loadGeneration) return;
      updateStatus(st);
    },
    onDiagnostic: (level, event, message, data) => {
      workerDiag.log('model', level, event, message, data);
    },
  });

  if (myGen !== loadGeneration) {
    await loaded?.dispose();
    return;
  }

  engine = loaded;
  if (engine) {
    // Populate rule embeddings (using Step 2 pre-encoded visual vectors with zero reload!)
    // BEFORE emitting MODEL_STATUS: ready so Pass 2 thumbnail jobs never race empty visualVectors!
    // Existing MiniLM text vectors stay available in ruleEmbeddingsMemory while visual vectors fill in.
    await ensureRuleEmbeddings();
  }
  if (myGen === loadGeneration && status.state === 'ready') {
    updateStatus(status);
  }
}

const MAX_VISUAL_QUEUE_PER_TAB = 48;

function mergeQueuedVideoInputs(prev: VideoCardInput, next: VideoCardInput): VideoCardInput {
  const mergedTags =
    (next.tags?.length ?? 0) >= (prev.tags?.length ?? 0) ? next.tags : prev.tags;
  return {
    ...prev,
    ...next,
    title: next.title || prev.title,
    channelName: next.channelName || prev.channelName,
    description:
      (next.description?.length ?? 0) >= (prev.description?.length ?? 0)
        ? next.description
        : prev.description,
    tags: mergedTags,
    category: next.category ?? prev.category,
    isLive: Boolean(prev.isLive || next.isLive) || undefined,
    isMix: Boolean(prev.isMix || next.isMix) || undefined,
    priority: Math.min(prev.priority, next.priority),
  };
}

function sortJobQueue(): void {
  jobQueue.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    // Within the same card priority band, evaluate the newest scrolled-into-view batch first (LIFO)
    // while keeping cards dispatched inside the same ~120ms batch in natural top-to-bottom order!
    const aBatch = Math.floor(a.enqueuedAt / 120);
    const bBatch = Math.floor(b.enqueuedAt / 120);
    if (a.priority >= 2 && aBatch !== bBatch) {
      return bBatch - aBatch;
    }
    return a.enqueuedAt - b.enqueuedAt;
  });
}

function enqueueJob(job: QueuedJob): void {
  // Drop stale duplicate live frame jobs for same videoId so live sampling never backs up
  if (job.message.type === 'EVALUATE_FRAME_JOB') {
    for (let i = jobQueue.length - 1; i >= 0; i--) {
      const existing = jobQueue[i].message;
      if (
        existing.type === 'EVALUATE_FRAME_JOB' &&
        existing.tabId === job.tabId &&
        existing.videoId === job.message.videoId
      ) {
        jobQueue.splice(i, 1);
      }
    }
  } else if (job.message.type === 'EVALUATE_VIDEO_JOB') {
    const incoming = job.message;
    for (let i = 0; i < jobQueue.length; i++) {
      const existingJob = jobQueue[i];
      const existing = existingJob.message;
      if (
        existing.type === 'EVALUATE_VIDEO_JOB' &&
        existing.tabId === incoming.tabId &&
        existing.video.videoId === incoming.video.videoId &&
        existing.ruleSetHash === incoming.ruleSetHash
      ) {
        existingJob.message = {
          ...incoming,
          video: mergeQueuedVideoInputs(existing.video, incoming.video),
          thumbnailBase64: incoming.thumbnailBase64 ?? existing.thumbnailBase64,
        };
        existingJob.priority = Math.min(existingJob.priority, job.priority);
        existingJob.enqueuedAt = job.enqueuedAt;
        sortJobQueue();
        void drainQueue();
        return;
      }
    }
  } else if (job.message.type === 'EVALUATE_VIDEO_VISUAL_JOB') {
    const incoming = job.message;
    for (let i = 0; i < jobQueue.length; i++) {
      const existingJob = jobQueue[i];
      const existing = existingJob.message;
      if (
        existing.type === 'EVALUATE_VIDEO_VISUAL_JOB' &&
        existing.tabId === incoming.tabId &&
        existing.video.videoId === incoming.video.videoId &&
        existing.ruleSetHash === incoming.ruleSetHash
      ) {
        existingJob.message = {
          ...incoming,
          video: mergeQueuedVideoInputs(existing.video, incoming.video),
          thumbnailBase64: incoming.thumbnailBase64 || existing.thumbnailBase64,
        };
        existingJob.priority = Math.min(existingJob.priority, job.priority);
        existingJob.enqueuedAt = job.enqueuedAt;
        sortJobQueue();
        void drainQueue();
        return;
      }
    }
  }

  jobQueue.push(job);
  sortJobQueue();

  // Bound per-tab queued CLIP visual jobs so scrolling past hundreds of results never builds up
  // a multi-minute off-screen ViT backlog behind the user's current viewport.
  if (job.message.type === 'EVALUATE_VIDEO_VISUAL_JOB') {
    let tabVisualCount = 0;
    for (let i = 0; i < jobQueue.length; i++) {
      if (
        jobQueue[i].tabId === job.tabId &&
        jobQueue[i].message.type === 'EVALUATE_VIDEO_VISUAL_JOB'
      ) {
        tabVisualCount++;
        if (tabVisualCount > MAX_VISUAL_QUEUE_PER_TAB) {
          jobQueue.splice(i, 1);
          i--;
        }
      }
    }
  }

  void drainQueue();
}

async function drainQueue(): Promise<void> {
  if (processingQueue) return;
  processingQueue = true;

  try {
    while (jobQueue.length > 0) {
      const next = jobQueue.shift()!;
      if (next.message.type === 'EVALUATE_VIDEO_JOB') {
        const batch: Array<
          QueuedJob & { message: Extract<SwToOffscreenMessage, { type: 'EVALUATE_VIDEO_JOB' }> }
        > = [
          next as QueuedJob & {
            message: Extract<SwToOffscreenMessage, { type: 'EVALUATE_VIDEO_JOB' }>;
          },
        ];
        // Coalesce up to 8 compatible video metadata jobs in the same priority band into one
        // batched ONNX MiniLM call & parallel IDB pass while never delaying Sandbox/Watch jobs!
        while (batch.length < MICRO_BATCH_MAX_JOBS && jobQueue.length > 0) {
          const head = jobQueue[0];
          if (
            head.message.type === 'EVALUATE_VIDEO_JOB' &&
            head.priority <= next.priority + 1 &&
            head.message.ruleSetHash === next.message.ruleSetHash
          ) {
            batch.push(
              jobQueue.shift()! as QueuedJob & {
                message: Extract<SwToOffscreenMessage, { type: 'EVALUATE_VIDEO_JOB' }>;
              }
            );
          } else {
            break;
          }
        }

        let processedCount = 0;
        try {
          processedCount = await processVideoJobBatch(batch);
        } catch (err) {
          workerDiag.log('eval', 'warn', 'worker_job_error', `Job EVALUATE_VIDEO_JOB batch failed`, {
            jobType: 'EVALUATE_VIDEO_JOB',
            batchSize: batch.length,
            error: err instanceof Error ? err : String(err),
          });
          console.warn('[ytai-worker] Video job batch error:', err);
          processedCount = batch.length;
        } finally {
          completedJobsCount += Math.max(1, processedCount);
        }
      } else {
        try {
          await processJob(next);
        } catch (err) {
          workerDiag.log('eval', 'warn', 'worker_job_error', `Job ${next.message.type} failed`, {
            jobType: next.message.type,
            tabId: next.tabId,
            error: err instanceof Error ? err : String(err),
          });
          console.warn('[ytai-worker] Job processing error:', next.message.type, err);
        } finally {
          completedJobsCount++;
        }
      }
      // Yield a macrotask between batches so high-priority Sandbox previews, cancellations,
      // and rule updates are ingested by self.onmessage immediately without waiting on backlog.
      if (jobQueue.length > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }
  } finally {
    processingQueue = false;
    if (jobQueue.length > 0) {
      void drainQueue();
    }
  }
}

function logPass1VideoEval(
  result: import('../shared/types').VideoEvaluationResult,
  inferenceMs: number,
  fromCache: boolean,
  hasTextVec: boolean,
  hasChannelVec: boolean,
  hasImageVec: boolean
): void {
  workerDiag.log('eval', 'debug', 'video_pass1_evaluated', `Pass 1 evaluated (${inferenceMs}ms)`, {
    videoId: result.videoId,
    surface: result.surface,
    fromCache,
    inferenceMs,
    hasTextVec,
    hasChannelVec,
    hasImageVec,
    queueDepth: jobQueue.length,
    topFilter: result.topFilter
      ? {
          ruleName: result.topFilter.ruleName,
          modality: result.topFilter.modality,
          score: Number(result.topFilter.score.toFixed(3)),
        }
      : null,
    topHighlighter: result.topHighlighter
      ? {
          ruleName: result.topHighlighter.ruleName,
          modality: result.topHighlighter.modality,
          score: Number(result.topHighlighter.score.toFixed(3)),
        }
      : null,
  });
}

async function processVideoJobBatch(
  batch: Array<
    QueuedJob & { message: Extract<SwToOffscreenMessage, { type: 'EVALUATE_VIDEO_JOB' }> }
  >
): Promise<number> {
  interface PreparedItem {
    message: Extract<SwToOffscreenMessage, { type: 'EVALUATE_VIDEO_JOB' }>;
    detResult: import('../shared/types').VideoEvaluationResult;
    emittedPreliminary: boolean;
    start: number;
    startTabGen: number;
    cardKey: string;
    titleOnly: string;
    combinedText: string;
    sanitizedDesc: ReturnType<typeof sanitizeVideoDescription>;
    cleanTags: string[];
    tagsSemanticText: string;
    descHash: string;
    wantTextVec: boolean;
    wantDescVec: boolean;
    wantImageVec: boolean;
    trimmedChannel: string;
    channelKey: string;
    cached: Awaited<ReturnType<typeof getVideoEmbedding>> | null;
    textVec?: Float32Array;
    channelVec?: Float32Array;
    descVec?: Float32Array;
    tagsVec?: Float32Array;
    imageVec?: Float32Array;
    imageVecs?: Float32Array[];
    fromCache: boolean;
    cacheMutated: boolean;
    needTitleEncode: boolean;
    needChannelEncode: boolean;
    needDescEncode: boolean;
    needTagsEncode: boolean;
  }

  const aiQueue: PreparedItem[] = [];
  const activeEngineStart = engine;
  const aiEnabled = Boolean(activeEngineStart && currentSettings.aiEnabled);
  const effectiveHash = currentRuleSetHash;
  const emptyRuleEmbeddings = new Map<string, RuleEmbeddingBundle>();

  for (const job of batch) {
    const { message } = job;
    if (message.ruleSetHash && currentRuleSetHash && message.ruleSetHash !== currentRuleSetHash) {
      continue;
    }
    const start = performance.now();
    const { video, thumbnailBase64, tabId } = message;
    const startTabGen = tabJobGeneration.get(tabId) ?? 0;
    const cardKey = makeCardMatchKey(tabId, startTabGen, effectiveHash, video.videoId);
    const surfaceRules = currentRules.filter((r) => r.enabled && r.surfaces[video.surface]);
    if (surfaceRules.length === 0) {
      const emptyResult: import('../shared/types').VideoEvaluationResult = {
        videoId: video.videoId,
        surface: video.surface,
        ruleSetHash: effectiveHash,
        topFilter: null,
        topHighlighter: null,
        allMatches: [],
        inferenceMs: 0,
        fromCache: false,
      };
      emit({ type: 'VIDEO_RESULT', tabId, result: emptyResult });
      continue;
    }

    const settledIds = settledRuleIdsByCard.get(cardKey);
    const remainingRules = settledIds
      ? surfaceRules.filter((r) => !settledIds.has(r.id))
      : surfaceRules;
    if (remainingRules.length === 0) {
      // Every enabled rule for this surface already matched this card in an earlier pass!
      continue;
    }

    const titleOnly = video.title.trim();
    const combinedText = [titleOnly, video.channelName].filter(Boolean).join(' — ');
    const sanitizedDesc = sanitizeVideoDescription(video.description);
    const cleanTags = sanitizeVideoTags(video.tags, video.description);

    // Stage 0 fast path BEFORE IDB or MiniLM inference!
    const detResult = evaluateRulesHybrid({
      videoId: video.videoId,
      surface: video.surface,
      ruleSetHash: effectiveHash,
      combinedText,
      titleText: titleOnly,
      channelText: video.channelName,
      descriptionLines: sanitizedDesc.lines,
      tags: cleanTags,
      category: video.category,
      isLive: video.isLive,
      isMix: video.isMix,
      rules: surfaceRules,
      ruleEmbeddingsMap: emptyRuleEmbeddings,
      inferenceMs: Math.max(0, Math.round(performance.now() - start)),
      fromCache: false,
    });

    if (detResult.allMatches.length > 0) {
      recordSettledRuleMatches(cardKey, detResult.allMatches);
    }

    const settledAfterDet = settledRuleIdsByCard.get(cardKey);
    const remainingAfterDet = settledAfterDet
      ? surfaceRules.filter((r) => !settledAfterDet.has(r.id))
      : surfaceRules;

    const emittedPreliminary = Boolean(detResult.topFilter || detResult.topHighlighter);
    if (emittedPreliminary) {
      emit({ type: 'VIDEO_RESULT', tabId, result: detResult });
      if (remainingAfterDet.length === 0 || !aiEnabled) {
        logPass1VideoEval(detResult, detResult.inferenceMs, false, false, false, false);
        continue;
      }
    }

    const wantTextVec = remainingAfterDet.some((r) => r.modalities.text && r.threshold < 0.96);
    const wantDescVec = remainingAfterDet.some(
      (r) => r.modalities.description !== false && r.threshold < 0.96
    );
    const wantImageVec = remainingAfterDet.some((r) => r.modalities.visual && r.threshold < 0.95);

    if (!aiEnabled || (!wantTextVec && !wantDescVec && !wantImageVec)) {
      if (!emittedPreliminary) {
        emit({ type: 'VIDEO_RESULT', tabId, result: detResult });
        logPass1VideoEval(detResult, detResult.inferenceMs, false, false, false, false);
      }
      continue;
    }

    const tagsSemanticText = buildTagsSemanticText(cleanTags);
    const descHash = computeDescriptionCacheHash(sanitizedDesc.summaryText, tagsSemanticText);
    const trimmedChannel = video.channelName.trim();
    const modelId = activeEngineStart!.cacheModelId;
    const channelKey = trimmedChannel ? `${trimmedChannel.toLowerCase()}:${modelId}` : '';

    aiQueue.push({
      message,
      detResult,
      emittedPreliminary,
      start,
      startTabGen,
      cardKey,
      titleOnly,
      combinedText,
      sanitizedDesc,
      cleanTags,
      tagsSemanticText,
      descHash,
      wantTextVec,
      wantDescVec,
      wantImageVec: Boolean(wantImageVec && thumbnailBase64),
      trimmedChannel,
      channelKey,
      cached: null,
      fromCache: false,
      cacheMutated: false,
      needTitleEncode: false,
      needChannelEncode: false,
      needDescEncode: false,
      needTagsEncode: false,
    });
  }

  if (aiQueue.length === 0) return batch.length;

  await ensureRuleEmbeddings();
  const activeEngine = engine;
  if (!activeEngine) {
    for (const item of aiQueue) {
      if (!item.emittedPreliminary) {
        emit({ type: 'VIDEO_RESULT', tabId: item.message.tabId, result: item.detResult });
        logPass1VideoEval(item.detResult, item.detResult.inferenceMs, false, false, false, false);
      }
    }
    return batch.length;
  }

  const modelId = activeEngine.cacheModelId;
  // Parallel IndexedDB lookups across the micro-batch
  const cachedRecords = await Promise.all(
    aiQueue.map((item) => safeIdb(getVideoEmbedding(item.message.video.videoId, modelId), null))
  );

  // Deduplicate strings within the micro-batch so repeated channel names / texts encode once
  const stringToBatchIdx = new Map<string, number>();
  const batchStrings: string[] = [];
  const registerText = (txt: string): number => {
    const existingIdx = stringToBatchIdx.get(txt);
    if (existingIdx !== undefined) return existingIdx;
    const idx = batchStrings.length;
    stringToBatchIdx.set(txt, idx);
    batchStrings.push(txt);
    return idx;
  };

  const titleIdxByItem = new Array<number>(aiQueue.length).fill(-1);
  const channelIdxByItem = new Array<number>(aiQueue.length).fill(-1);
  const descIdxByItem = new Array<number>(aiQueue.length).fill(-1);
  const tagsIdxByItem = new Array<number>(aiQueue.length).fill(-1);

  for (let i = 0; i < aiQueue.length; i++) {
    const item = aiQueue[i];
    const cached = cachedRecords[i];
    item.cached = cached;
    item.textVec = cached?.textVec;
    item.imageVec = cached?.imageVec;
    item.imageVecs = cached?.imageVecs;
    const cachedDescValid = Boolean(item.descHash && cached?.descriptionHash === item.descHash);
    if (cachedDescValid) {
      item.descVec = cached?.descriptionVec;
      item.tagsVec = cached?.tagsVec;
    }
    if (item.wantTextVec && item.channelKey) {
      item.channelVec = channelEmbeddingsMemory.get(item.channelKey);
    }

    item.needTitleEncode =
      item.wantTextVec && (!item.textVec || item.textVec.length === 0) && Boolean(item.titleOnly);
    item.needChannelEncode =
      item.wantTextVec && Boolean(item.trimmedChannel) && !item.channelVec;
    item.needDescEncode =
      item.wantDescVec &&
      Boolean(item.sanitizedDesc.summaryText) &&
      (!item.descVec || item.descVec.length === 0);
    item.needTagsEncode =
      item.wantDescVec &&
      Boolean(item.tagsSemanticText) &&
      (!item.tagsVec || item.tagsVec.length === 0);

    if (cached && !item.needTitleEncode && !item.needDescEncode && !item.needTagsEncode) {
      item.fromCache = true;
    }

    if (item.needTitleEncode) titleIdxByItem[i] = registerText(item.titleOnly);
    if (item.needChannelEncode) channelIdxByItem[i] = registerText(item.trimmedChannel);
    if (item.needDescEncode) descIdxByItem[i] = registerText(item.sanitizedDesc.summaryText);
    if (item.needTagsEncode) tagsIdxByItem[i] = registerText(item.tagsSemanticText);
  }

  if (batchStrings.length > 0) {
    try {
      const allEncoded: Float32Array[] = [];
      for (let offset = 0; offset < batchStrings.length; offset += MICRO_BATCH_MAX_TEXTS) {
        const chunk = batchStrings.slice(offset, offset + MICRO_BATCH_MAX_TEXTS);
        const vecs = await activeEngine.encodeText(chunk);
        allEncoded.push(...vecs);
      }

      for (let i = 0; i < aiQueue.length; i++) {
        const item = aiQueue[i];
        const tIdx = titleIdxByItem[i];
        if (tIdx >= 0 && allEncoded[tIdx] && allEncoded[tIdx].length > 0) {
          item.textVec = allEncoded[tIdx];
          item.cacheMutated = true;
        }
        const cIdx = channelIdxByItem[i];
        if (cIdx >= 0 && allEncoded[cIdx] && allEncoded[cIdx].length > 0) {
          const cv = allEncoded[cIdx];
          item.channelVec = cv;
          if (channelEmbeddingsMemory.size >= MAX_CHANNEL_EMBEDDINGS) {
            const oldest = channelEmbeddingsMemory.keys().next().value;
            if (oldest) channelEmbeddingsMemory.delete(oldest);
          }
          channelEmbeddingsMemory.set(item.channelKey, cv);
        }
        const dIdx = descIdxByItem[i];
        if (dIdx >= 0 && allEncoded[dIdx] && allEncoded[dIdx].length > 0) {
          item.descVec = allEncoded[dIdx];
          item.cacheMutated = true;
        }
        const gIdx = tagsIdxByItem[i];
        if (gIdx >= 0 && allEncoded[gIdx] && allEncoded[gIdx].length > 0) {
          item.tagsVec = allEncoded[gIdx];
          item.cacheMutated = true;
        }
      }
    } catch (err) {
      console.warn('[ytai-worker] Batched text encode error:', err);
    }
  }

  const textCalCtx = getTextCalibrationContext();
  const visDomCtx = getVisualDomainContext();
  const dirtyWrites: Array<Promise<void>> = [];

  for (const item of aiQueue) {
    const { message } = item;
    if (
      (message.ruleSetHash && currentRuleSetHash && message.ruleSetHash !== currentRuleSetHash) ||
      (tabJobGeneration.get(message.tabId) ?? 0) !== item.startTabGen
    ) {
      continue;
    }

    if (
      item.wantImageVec &&
      (!item.imageVec || item.imageVec.length === 0) &&
      (message.thumbnailFramesBase64?.length || message.thumbnailBase64) &&
      (activeEngine.encodeImages || activeEngine.encodeImage)
    ) {
      try {
        const frames =
          message.thumbnailFramesBase64 && message.thumbnailFramesBase64.length > 0
            ? message.thumbnailFramesBase64
            : message.thumbnailBase64
              ? [message.thumbnailBase64]
              : [];
        const blobs = await Promise.all(frames.map((f) => dataUrlToBlob(f)));
        const encodedVecs = activeEngine.encodeImages
          ? await activeEngine.encodeImages(blobs)
          : [await activeEngine.encodeImage!(blobs[0])];
        const validVecs = encodedVecs.filter((v) => v && v.length > 0);
        if (validVecs.length > 0) {
          item.imageVec = validVecs[0];
          item.imageVecs = validVecs;
          item.cacheMutated = true;
        }
      } catch (err) {
        console.warn('[ytai-worker] Thumbnail encode error:', err);
      }
    }

    if (item.cacheMutated) {
      dirtyWrites.push(
        safeIdb(
          putVideoEmbedding(
            {
              videoId: message.video.videoId,
              modelId,
              textVec: item.textVec,
              descriptionVec: item.descVec ?? item.cached?.descriptionVec,
              tagsVec: item.tagsVec ?? item.cached?.tagsVec,
              descriptionHash: item.descHash || item.cached?.descriptionHash,
              imageVec: item.imageVec ?? item.cached?.imageVec,
              imageVecs: item.imageVecs ?? item.cached?.imageVecs,
              updatedAt: Date.now(),
            },
            currentSettings.maxCachedVideos
          ),
          undefined
        )
      );
    }

    const inferenceMs = Math.max(0, Math.round(performance.now() - item.start));
    const result = evaluateRulesHybrid({
      videoId: message.video.videoId,
      surface: message.video.surface,
      ruleSetHash: currentRuleSetHash,
      combinedText: item.combinedText,
      titleText: item.titleOnly,
      channelText: message.video.channelName,
      descriptionLines: item.sanitizedDesc.lines,
      tags: item.cleanTags,
      category: message.video.category,
      isLive: message.video.isLive,
      isMix: message.video.isMix,
      rules: currentRules,
      textEmbedding: item.textVec,
      channelEmbedding: item.channelVec,
      descriptionEmbedding: item.descVec,
      tagsEmbedding: item.tagsVec,
      imageEmbedding: item.imageVec,
      imageEmbeddings: item.imageVecs,
      textAnchorVectors: activeEngine.textAnchorVectors,
      textCalibrationContext: textCalCtx,
      visualDomainContext: visDomCtx,
      ruleEmbeddingsMap: ruleEmbeddingsMemory,
      inferenceMs,
      fromCache: item.fromCache,
    });

    if (result.allMatches.length > 0) {
      recordSettledRuleMatches(item.cardKey, result.allMatches);
    }
    emit({ type: 'VIDEO_RESULT', tabId: message.tabId, result });
    logPass1VideoEval(
      result,
      inferenceMs,
      item.fromCache,
      Boolean(item.textVec?.length),
      Boolean(item.channelVec?.length),
      Boolean(item.imageVec?.length)
    );
  }

  if (dirtyWrites.length > 0) {
    await Promise.all(dirtyWrites);
  }
  return batch.length;
}

async function processJob(job: QueuedJob): Promise<void> {
  const { message } = job;

  if (message.type === 'TEST_RULE_PREVIEW') {
    await handleRuleTest(message);
    return;
  }

  if (message.type === 'EVALUATE_VIDEO_JOB') {
    await processVideoJobBatch([
      job as QueuedJob & {
        message: Extract<SwToOffscreenMessage, { type: 'EVALUATE_VIDEO_JOB' }>;
      },
    ]);
    return;
  }

  if (message.type === 'EVALUATE_VIDEO_VISUAL_JOB') {
    if (message.ruleSetHash && currentRuleSetHash && message.ruleSetHash !== currentRuleSetHash) {
      return;
    }
    if (!engine || !engine.encodeImage || !currentSettings.aiEnabled) return;

    const start = performance.now();
    const { video, thumbnailBase64, tabId } = message;
    const startTabGen = tabJobGeneration.get(tabId) ?? 0;
    const surfaceRules = currentRules.filter(
      (r) => r.enabled && r.surfaces[video.surface] && r.modalities.visual && r.threshold < 0.95
    );
    if (surfaceRules.length === 0) return;

    const cardKey = makeCardMatchKey(tabId, startTabGen, currentRuleSetHash, video.videoId);
    const settledIds = settledRuleIdsByCard.get(cardKey);
    if (settledIds && surfaceRules.every((r) => settledIds.has(r.id))) {
      // Every visual rule for this surface already matched in Pass 1 / Pass 2A — skip expensive CLIP encode!
      return;
    }

    await ensureRuleEmbeddings();
    const activeEngine = engine;
    if (!activeEngine || !activeEngine.encodeImage) return;
    const modelId = activeEngine.cacheModelId;
    const cached = await safeIdb(getVideoEmbedding(video.videoId, modelId), null);
    const textVec = cached?.textVec;
    const sanitizedDesc = sanitizeVideoDescription(video.description);
    const cleanTags = sanitizeVideoTags(video.tags, video.description);
    const descHash = computeDescriptionCacheHash(
      sanitizedDesc.summaryText,
      buildTagsSemanticText(cleanTags)
    );
    const descVec = descHash && cached?.descriptionHash === descHash ? cached.descriptionVec : undefined;
    const tagsVec = descHash && cached?.descriptionHash === descHash ? cached.tagsVec : undefined;
    const trimmedChannel = video.channelName.trim();
    const channelVec = trimmedChannel
      ? channelEmbeddingsMemory.get(`${trimmedChannel.toLowerCase()}:${modelId}`)
      : undefined;
    const candidateFrames =
      message.thumbnailFramesBase64 && message.thumbnailFramesBase64.length > 0
        ? message.thumbnailFramesBase64
        : [thumbnailBase64];
    let imageVec = cached?.imageVec;
    let imageVecs = cached?.imageVecs;
    const hasFullMultiFrameCache = Boolean(
      imageVecs &&
        imageVecs.length > 0 &&
        (candidateFrames.length <= 1 || imageVecs.length >= candidateFrames.length)
    );
    let fromCache = hasFullMultiFrameCache;

    if (!hasFullMultiFrameCache) {
      try {
        const reusePrimary = Boolean(imageVec && imageVec.length > 0 && (!imageVecs || imageVecs.length === 0));
        const framesToEncode = reusePrimary ? candidateFrames.slice(1) : candidateFrames;
        let newlyEncoded: Float32Array[] = [];
        if (framesToEncode.length > 0) {
          const blobs = await Promise.all(framesToEncode.map((f) => dataUrlToBlob(f)));
          newlyEncoded = activeEngine.encodeImages
            ? await activeEngine.encodeImages(blobs)
            : await Promise.all(blobs.map((b) => activeEngine.encodeImage!(b)));
        }
        const combinedVecs = [
          ...(reusePrimary && imageVec ? [imageVec] : []),
          ...newlyEncoded.filter((v) => v && v.length > 0),
        ];
        if (combinedVecs.length > 0) {
          imageVec = combinedVecs[0];
          imageVecs = combinedVecs;
          await safeIdb(
            putVideoEmbedding(
              {
                videoId: video.videoId,
                modelId,
                textVec,
                descriptionVec: cached?.descriptionVec,
                tagsVec: cached?.tagsVec,
                descriptionHash: cached?.descriptionHash,
                imageVec,
                imageVecs,
                updatedAt: Date.now(),
              },
              currentSettings.maxCachedVideos
            ),
            undefined
          );
        }
      } catch (err) {
        workerDiag.log('eval', 'warn', 'visual_pass2_encode_error', 'Visual pass thumbnail encode error', {
          videoId: video.videoId,
          surface: video.surface,
          error: err instanceof Error ? err : String(err),
        });
        console.warn('[ytai-worker] Visual pass encode error:', err);
        return;
      }
    }

    if (!imageVec || imageVec.length === 0) return;

    const titleOnly = video.title.trim();
    const combinedText = [titleOnly, video.channelName].filter(Boolean).join(' — ');
    // Re-check staleness after async encoding so a job from a previous ruleset or abandoned
    // Back/Forward route never emits a stale result onto the newly navigated page!
    if (
      (message.ruleSetHash && currentRuleSetHash && message.ruleSetHash !== currentRuleSetHash) ||
      (tabJobGeneration.get(tabId) ?? 0) !== startTabGen
    ) {
      return;
    }

    const titleText = titleOnly;
    const inferenceMs = Math.max(0, Math.round(performance.now() - start));
    const result = evaluateRulesHybrid({
      videoId: video.videoId,
      surface: video.surface,
      ruleSetHash: currentRuleSetHash,
      combinedText,
      titleText,
      channelText: video.channelName,
      descriptionLines: sanitizedDesc.lines,
      tags: cleanTags,
      category: video.category,
      isLive: video.isLive,
      isMix: video.isMix,
      rules: currentRules,
      textEmbedding: textVec,
      channelEmbedding: channelVec,
      descriptionEmbedding: descVec,
      tagsEmbedding: tagsVec,
      imageEmbedding: imageVec,
      imageEmbeddings: imageVecs,
      textAnchorVectors: engine?.textAnchorVectors,
      textCalibrationContext: getTextCalibrationContext(),
      visualDomainContext: getVisualDomainContext(),
      ruleEmbeddingsMap: ruleEmbeddingsMemory,
      inferenceMs,
      fromCache,
    });

    // Only emit Pass 2 update if visual or cross-modal fusion produced a match
    const emittedUpdate = Boolean(result.topFilter || result.topHighlighter);
    if (emittedUpdate) {
      if (result.allMatches.length > 0) {
        recordSettledRuleMatches(cardKey, result.allMatches);
      }
      emit({ type: 'VIDEO_RESULT', tabId, result });
    }
    workerDiag.log('eval', 'debug', 'video_pass2_visual_evaluated', `Pass 2 visual evaluated (${inferenceMs}ms)`, {
      videoId: video.videoId,
      surface: video.surface,
      fromCache,
      inferenceMs,
      emittedUpdate,
      topFilter: result.topFilter
        ? {
            ruleName: result.topFilter.ruleName,
            modality: result.topFilter.modality,
            score: Number(result.topFilter.score.toFixed(3)),
          }
        : null,
      topHighlighter: result.topHighlighter
        ? {
            ruleName: result.topHighlighter.ruleName,
            modality: result.topHighlighter.modality,
            score: Number(result.topHighlighter.score.toFixed(3)),
          }
        : null,
    });
    return;
  }

  if (message.type === 'EVALUATE_CAPTIONS_JOB') {
    const { tabId, videoId, rawCaptionPayload, format, cues: preParsedCues } = message;
    const watchCaptionRules = currentRules.filter(
      (r) => r.enabled && r.type === 'filter' && r.surfaces.watch && r.modalities.captions
    );
    if (watchCaptionRules.length === 0) return;

    const cues =
      preParsedCues && preParsedCues.length > 0
        ? preParsedCues
        : rawCaptionPayload && format
          ? parseCaptions(rawCaptionPayload, format)
          : [];
    const windows = buildCaptionWindows(cues, 8, 4);
    const matches: WatchCaptionMatch[] = [];

    const needSemantic = Boolean(
      engine && currentSettings.aiEnabled && watchCaptionRules.some((r) => r.threshold < 0.96)
    );
    if (needSemantic) {
      await ensureRuleEmbeddings();
    }

    const startRuleHash = currentRuleSetHash;
    const startTabGen = tabJobGeneration.get(tabId) ?? 0;
    const startGlobalGen = globalJobGeneration;
    const textCalCtx = getTextCalibrationContext();

    // Batch-encode caption windows if semantic AI is needed, checking for cancellation between batches
    const batchSize = 16;
    let aborted = false;
    for (let i = 0; i < windows.length; i += batchSize) {
      if (
        currentRuleSetHash !== startRuleHash ||
        (tabJobGeneration.get(tabId) ?? 0) !== startTabGen ||
        globalJobGeneration !== startGlobalGen
      ) {
        aborted = true;
        break;
      }
      const slice = windows.slice(i, i + batchSize);
      let vectors: Float32Array[] = [];
      if (needSemantic && engine) {
        try {
          vectors = await engine.encodeText(slice.map((w) => w.text));
        } catch (err) {
          console.warn('[ytai-worker] Caption batch encode error:', err);
        }
      }
      for (let j = 0; j < slice.length; j++) {
        const win = slice[j];
        const match = evaluateSingleModality(
          currentRules,
          'watch',
          'caption',
          vectors[j],
          win.text,
          ruleEmbeddingsMemory,
          true,
          undefined,
          engine?.textAnchorVectors,
          undefined,
          textCalCtx
        );
        if (match) {
          matches.push({
            startSec: win.startSec,
            endSec: win.endSec,
            match: {
              ...match,
              matchedExcerpt: match.matchedExcerpt
                ? `${match.matchedExcerpt} ("${win.text.slice(0, 60)}")`
                : win.text.slice(0, 60),
            },
          });
        }
      }
    }

    if (aborted) return;

    emit({ type: 'CAPTIONS_RESULT', tabId, videoId, matches });
    workerDiag.log('eval', 'info', 'watch_captions_evaluated', `Evaluated ${windows.length} caption window(s), ${matches.length} match(es)`, {
      videoId,
      format: format ?? (preParsedCues ? 'cues' : 'none'),
      cueCount: cues.length,
      windowCount: windows.length,
      matchCount: matches.length,
    });
    return;
  }

  if (message.type === 'EVALUATE_LIVE_CAPTION_JOB') {
    const start = performance.now();
    const { tabId, videoId, timestampSec } = message;
    const text = stripCaptionStageCues(message.text);
    if (!text) {
      emit({
        type: 'FRAME_RESULT',
        tabId,
        videoId,
        timestampSec,
        match: null,
        inferenceMs: 0,
      });
      return;
    }
    let vec: Float32Array | undefined;

    const needSemantic = currentRules.some(
      (r) =>
        r.enabled &&
        r.type === 'filter' &&
        r.surfaces.watch &&
        r.modalities.captions &&
        r.threshold < 0.96
    );
    if (engine && currentSettings.aiEnabled && needSemantic && text.trim()) {
      await ensureRuleEmbeddings();
      try {
        [vec] = await engine.encodeText([text]);
      } catch (err) {
        console.warn('[ytai-worker] Live caption encode error:', err);
      }
    }

    const rawMatch = evaluateSingleModality(
      currentRules,
      'watch',
      'caption',
      vec,
      text,
      ruleEmbeddingsMemory,
      true,
      undefined,
      engine?.textAnchorVectors,
      undefined,
      getTextCalibrationContext()
    );

    const match = rawMatch
      ? {
          ...rawMatch,
          matchedExcerpt: rawMatch.matchedExcerpt
            ? `${rawMatch.matchedExcerpt} ("${text.slice(0, 60)}")`
            : text.slice(0, 60),
        }
      : null;

    emit({
      type: 'FRAME_RESULT',
      tabId,
      videoId,
      timestampSec,
      match,
      inferenceMs: Math.max(0, Math.round(performance.now() - start)),
    });
    return;
  }

  if (message.type === 'EVALUATE_FRAME_JOB') {
    const start = performance.now();
    const { tabId, videoId, timestampSec, frameBase64 } = message;
    let frameVec: Float32Array | undefined;

    const needSemanticFrame = currentRules.some(
      (r) =>
        r.enabled &&
        r.type === 'filter' &&
        r.surfaces.watch &&
        r.modalities.visual &&
        r.threshold < 0.95
    );
    if (engine && engine.encodeImage && currentSettings.aiEnabled && needSemanticFrame) {
      await ensureRuleEmbeddings();
      try {
        const blob = await dataUrlToBlob(frameBase64);
        frameVec = await engine.encodeImage(blob);
      } catch (err) {
        console.warn('[ytai-worker] Frame encode error:', err);
      }
    }

    const match = evaluateSingleModality(
      currentRules,
      'watch',
      'video_frame',
      frameVec,
      undefined,
      ruleEmbeddingsMemory,
      true,
      undefined,
      engine?.textAnchorVectors,
      getVisualDomainContext()
    );

    // Persist matched live /watch frame embedding into cached `imageVecs` (up to 6 frames)
    // so navigating Back to /results or Home immediately reflects the exact /watch visual score!
    if (match && frameVec && frameVec.length > 0 && engine) {
      const modelId = engine.cacheModelId;
      const cached = await safeIdb(getVideoEmbedding(videoId, modelId), null);
      const existingVecs =
        cached?.imageVecs && cached.imageVecs.length > 0
          ? cached.imageVecs
          : cached?.imageVec && cached.imageVec.length > 0
            ? [cached.imageVec]
            : [];
      const isDuplicate = existingVecs.some(
        (v) => v.length === frameVec!.length && cosineSimilarity(v, frameVec!) >= 0.992
      );
      if (!isDuplicate) {
        const nextVecs =
          existingVecs.length < 6
            ? [...existingVecs, frameVec]
            : [...existingVecs.slice(0, 5), frameVec];
        await safeIdb(
          putVideoEmbedding(
            {
              videoId,
              modelId,
              textVec: cached?.textVec,
              descriptionVec: cached?.descriptionVec,
              tagsVec: cached?.tagsVec,
              descriptionHash: cached?.descriptionHash,
              imageVec: nextVecs[0],
              imageVecs: nextVecs,
              updatedAt: Date.now(),
            },
            currentSettings.maxCachedVideos
          ),
          undefined
        );
      }
    }

    emit({
      type: 'FRAME_RESULT',
      tabId,
      videoId,
      timestampSec,
      match,
      inferenceMs: Math.max(0, Math.round(performance.now() - start)),
    });
  }
}

async function handleRuleTest(
  msg: Extract<SwToOffscreenMessage, { type: 'TEST_RULE_PREVIEW' }>
): Promise<void> {
  const start = performance.now();
  try {
    await runRuleTestInternal(msg, start);
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    workerDiag.log('eval', 'error', 'sandbox_rule_test_error', `Live Rule Sandbox error: ${errMsg}`, {
      videoId: msg.videoMeta?.videoId ?? '__manual__',
      error: err instanceof Error ? err : errMsg,
    });
    emit({
      type: 'TEST_RULE_RESULT',
      requestId: msg.requestId,
      match: null,
      textScore: 0,
      titleScore: null,
      channelScore: null,
      descriptionScore: null,
      imageScore: null,
      captionsScore: null,
      captionsAvailable: false,
      videoMeta: msg.videoMeta,
      error: `Evaluation error: ${errMsg}`,
      inferenceMs: Math.max(0, Math.round(performance.now() - start)),
    });
  }
}

async function runRuleTestInternal(
  msg: Extract<SwToOffscreenMessage, { type: 'TEST_RULE_PREVIEW' }>,
  start: number
): Promise<void> {
  const tempRule: Rule = {
    ...msg.rule,
    enabled: true,
    surfaces: { feed: true, sidebar: true, shorts: true, watch: true },
  };
  const tempMap = new Map<string, RuleEmbeddingBundle>();

  const titleInput = (msg.sampleTitle ?? msg.sampleText ?? '').trim();
  const channelInput = (msg.sampleChannel ?? '').trim();
  const sanitizedDesc = sanitizeVideoDescription(msg.sampleDescription);
  const cleanTags = sanitizeVideoTags(msg.sampleTags, msg.sampleDescription);
  const tagsSemanticText = buildTagsSemanticText(cleanTags);
  const hasDescriptionOrTags =
    sanitizedDesc.lines.length > 0 ||
    cleanTags.length > 0 ||
    Boolean(msg.sampleCategory) ||
    Boolean(msg.sampleIsLive);
  const descriptionEnabled = msg.rule.modalities.description !== false;
  const combinedText = [titleInput, channelInput].filter(Boolean).join(' — ');
  const captionsApplyToRule =
    msg.rule.type === 'filter' && msg.rule.surfaces.watch && msg.rule.modalities.captions;

  let titleVec: Float32Array | undefined;
  let channelVec: Float32Array | undefined;
  let descVec: Float32Array | undefined;
  let tagsVec: Float32Array | undefined;
  let imageVec: Float32Array | undefined;
  let imageVecs: Float32Array[] | undefined;
  let hasVisualKeywords = false;
  let visionEncodeError: string | undefined;

  if (engine && currentSettings.aiEnabled && tempRule.keywords.length > 0) {
    let textVectors: Float32Array[] = [];
    let visualVectors: Float32Array[] = [];

    try {
      textVectors = await engine.encodeText(tempRule.keywords);
      const textsToEncode: string[] = [];
      if (titleInput) textsToEncode.push(titleInput);
      if (channelInput) textsToEncode.push(channelInput);
      if (sanitizedDesc.summaryText) textsToEncode.push(sanitizedDesc.summaryText);
      if (tagsSemanticText) textsToEncode.push(tagsSemanticText);
      if (textsToEncode.length > 0) {
        const encoded = await engine.encodeText(textsToEncode);
        let idx = 0;
        if (titleInput) titleVec = encoded[idx++];
        if (channelInput) channelVec = encoded[idx++];
        if (sanitizedDesc.summaryText) descVec = encoded[idx++];
        if (tagsSemanticText) tagsVec = encoded[idx++];
      }
    } catch (err) {
      console.warn('[ytai-worker] Test rule text error:', err);
    }

    if (engine.encodeVisualPrompts && engine.encodeImage) {
      try {
        visualVectors = await engine.encodeVisualPrompts(tempRule.keywords);
        hasVisualKeywords = visualVectors.some((v) => v.length > 0);
        const sampleFrames =
          msg.sampleImagesBase64 && msg.sampleImagesBase64.length > 0
            ? msg.sampleImagesBase64
            : msg.sampleImageBase64
              ? [msg.sampleImageBase64]
              : [];
        if (sampleFrames.length > 0 && hasVisualKeywords) {
          const blobs = await Promise.all(sampleFrames.map((f) => dataUrlToBlob(f)));
          const encodedVecs = engine.encodeImages
            ? await engine.encodeImages(blobs)
            : await Promise.all(blobs.map((b) => engine!.encodeImage!(b)));
          const validVecs = encodedVecs.filter((v) => v && v.length > 0);
          if (validVecs.length > 0) {
            imageVec = validVecs[0];
            imageVecs = validVecs;
          } else {
            visionEncodeError = 'Vision encoder returned empty embedding';
            imageVec = undefined;
          }
        }
      } catch (err) {
        visionEncodeError = err instanceof Error ? err.message : String(err);
        console.warn('[ytai-worker] Test rule vision error:', err);
      }
    }

    tempMap.set(tempRule.id, { textVectors, visualVectors });
  }

  let visionDetail: string;
  if (imageVec && imageVec.length > 0 && hasVisualKeywords) {
    const frameCount = imageVecs?.length ?? 1;
    visionDetail =
      frameCount > 1
        ? `CLIP ViT-B/16 visual (${engine?.backend ?? 'wasm'} · ${frameCount} keyframes)`
        : `CLIP ViT-B/16 visual (${engine?.backend ?? 'wasm'})`;
  } else if (msg.sampleImageBase64 && engine?.encodeVisualPrompts && !hasVisualKeywords) {
    visionDetail = 'CLIP visual matches Latin/English keywords (text AI active in all languages)';
  } else if (!msg.sampleImageBase64) {
    visionDetail = 'No thumbnail fetched';
  } else if (!currentSettings.aiEnabled) {
    visionDetail = 'Smart AI is turned off';
  } else if (currentStatus.state === 'not_downloaded') {
    visionDetail = 'Download Recommended mode in Smart AI to enable vision';
  } else if (currentStatus.state === 'downloading' || currentStatus.state === 'loading') {
    visionDetail = `Smart AI is loading (${currentStatus.downloadProgress}%)...`;
  } else if (!getModelPack(currentSettings.modelPack).supportsVision) {
    visionDetail = 'Text-Only mode active — switch to Recommended in Smart AI';
  } else if (visionEncodeError) {
    visionDetail = `Vision error: ${visionEncodeError}`;
  } else if (currentStatus.warning) {
    visionDetail = currentStatus.warning;
  } else {
    visionDetail = 'Vision AI inactive';
  }

  const textCalibrationContext = getTextCalibrationContext();
  const visualDomainContext = getVisualDomainContext();

  // 1. Individual Title score (Stage 0 + MiniLM semantic with hubness/geo calibration, threshold=0)
  const titleEval = titleInput
    ? evaluateRulesHybrid({
        videoId: '__preview__',
        surface: 'feed',
        ruleSetHash: 'preview',
        combinedText: titleInput,
        titleText: titleInput,
        rules: [
          {
            ...tempRule,
            threshold: 0,
            modalities: { text: true, description: false, visual: false, captions: false },
          },
        ],
        textEmbedding: titleVec,
        textAnchorVectors: engine?.textAnchorVectors,
        textCalibrationContext,
        ruleEmbeddingsMap: tempMap,
        inferenceMs: 0,
        fromCache: false,
      })
    : null;
  const titleBest = titleEval?.allMatches[0] ?? null;

  // 2. Individual Channel Name score (evaluated as channelText + channelEmbedding to match production scoring)
  const channelEval = channelInput
    ? evaluateRulesHybrid({
        videoId: '__preview__',
        surface: 'feed',
        ruleSetHash: 'preview',
        combinedText: channelInput,
        channelText: channelInput,
        rules: [
          {
            ...tempRule,
            threshold: 0,
            modalities: { text: true, description: false, visual: false, captions: false },
          },
        ],
        channelEmbedding: channelVec,
        textAnchorVectors: engine?.textAnchorVectors,
        textCalibrationContext,
        ruleEmbeddingsMap: tempMap,
        inferenceMs: 0,
        fromCache: false,
      })
    : null;
  const channelBest = channelEval?.allMatches[0] ?? null;

  // 2B. Individual Description & Tags score (sanitized lines + tags + category, with Title/Channel corroboration)
  const sandboxCorroboration =
    titleVec || channelVec
      ? Math.max(titleBest?.score ?? 0, channelBest?.score ?? 0)
      : undefined;
  const descEval =
    descriptionEnabled && hasDescriptionOrTags
      ? evaluateRulesHybrid({
          videoId: '__preview__',
          surface: 'feed',
          ruleSetHash: 'preview',
          combinedText: '',
          descriptionLines: sanitizedDesc.lines,
          tags: cleanTags,
          category: msg.sampleCategory,
          isLive: msg.sampleIsLive,
          corroborationScore: sandboxCorroboration,
          rules: [
            {
              ...tempRule,
              threshold: 0,
              modalities: { text: false, description: true, visual: false, captions: false },
            },
          ],
          descriptionEmbedding: descVec,
          tagsEmbedding: tagsVec,
          textAnchorVectors: engine?.textAnchorVectors,
          textCalibrationContext,
          ruleEmbeddingsMap: tempMap,
          inferenceMs: 0,
          fromCache: false,
        })
      : null;
  const descBest = descEval?.allMatches[0] ?? null;
  const descriptionScoreVal =
    !descriptionEnabled || !hasDescriptionOrTags ? null : (descBest?.score ?? 0);
  let descriptionDetail: string | undefined;
  if (!descriptionEnabled) {
    descriptionDetail = 'Descriptions & Tags unchecked';
  } else if (!hasDescriptionOrTags) {
    descriptionDetail = 'No description or tags available';
  } else if (descBest?.matchSource === 'category' && descBest.matchedExcerpt) {
    descriptionDetail = `Category: ${descBest.matchedExcerpt}`;
  } else if (descBest?.matchedExcerpt) {
    const tagSuffix = descBest.matchDetail
      ? ` · ${descBest.matchDetail}`
      : cleanTags.length > 0
        ? ` · ${cleanTags.length} tag${cleanTags.length === 1 ? '' : 's'}`
        : '';
    descriptionDetail = `${descBest.matchedExcerpt}${tagSuffix}`;
  } else {
    descriptionDetail =
      cleanTags.length > 0
        ? `Scanned description & ${cleanTags.length} tag${cleanTags.length === 1 ? '' : 's'}`
        : 'Scanned description';
  }

  // 3. Individual Thumbnail visual score (CLIP ViT-B/16 + symmetric competing-domain & geo guard)
  const imageEval =
    imageVec && hasVisualKeywords
      ? evaluateRulesHybrid({
          videoId: '__preview__',
          surface: 'feed',
          ruleSetHash: 'preview',
          combinedText: '',
          rules: [
            {
              ...tempRule,
              threshold: 0,
              modalities: { text: false, description: false, visual: true, captions: false },
            },
          ],
          imageEmbedding: imageVec,
          imageEmbeddings: imageVecs,
          visualDomainContext,
          ruleEmbeddingsMap: tempMap,
          inferenceMs: 0,
          fromCache: false,
        })
      : null;
  const imageBest = imageEval?.allMatches[0] ?? null;

  // 4. Captions score (only runs heavy MiniLM semantic scan when rule actually scans watch captions)
  const rawCues =
    msg.captionCues && msg.captionCues.length > 0
      ? msg.captionCues
      : msg.rawCaptionPayload && msg.captionFormat
        ? parseCaptions(msg.rawCaptionPayload, msg.captionFormat)
        : [];
  const allWindows = buildCaptionWindows(rawCues, 8, 4);
  const captionsAvailable = allWindows.length > 0;
  let captionsScore: number | null = null;
  let captionsDetail: string | undefined;
  let captionExcerpt: string | undefined;
  let captionTimestampSec: number | null = null;
  let bestCaptionMatch: ReturnType<typeof evaluateSingleModality> = null;

  if (!captionsApplyToRule) {
    if (!msg.rule.modalities.captions) {
      captionsDetail = 'Watch Captions unchecked';
    } else if (msg.rule.type === 'highlighter') {
      captionsDetail = 'Not used for Highlighters (filters /watch only)';
    } else {
      captionsDetail = 'Watch Playback (/watch) unchecked';
    }
  } else if (!captionsAvailable) {
    const status = msg.videoMeta?.captionsStatus;
    const langs = msg.videoMeta?.availableCaptionLangs;
    if (status === 'fetch_blocked' && langs && langs.length > 0) {
      captionsDetail = `YouTube listed tracks (${langs.join(', ')}) but blocked offline fetch — still evaluates live on /watch`;
    } else if (status === 'no_tracks') {
      captionsDetail = 'Video has no YouTube caption tracks (burnt-in screen text is not CC)';
    }
  } else if (captionsAvailable) {
    const probeCaptionRule: Rule = {
      ...tempRule,
      threshold: 0,
      modalities: { text: false, visual: false, captions: true },
    };

    let bestScore = 0;
    // Fast Stage 0 exact/fuzzy scan over 100% of caption windows (<1ms)
    for (const win of allWindows) {
      const detHit = evaluateSingleModality(
        [probeCaptionRule],
        'watch',
        'caption',
        undefined,
        win.text,
        tempMap,
        false
      );
      if (detHit && detHit.score > bestScore) {
        bestScore = detHit.score;
        captionExcerpt = win.text.slice(0, 120);
        captionTimestampSec = Math.round(win.startSec);
        if (meetsThreshold(detHit.score, tempRule.threshold)) {
          bestCaptionMatch = {
            ...detHit,
            matchedExcerpt: win.text.slice(0, 80),
          };
        }
      }
    }

    // Run semantic MiniLM caption scan only if Stage 0 didn't already find an exact hit
    if (bestScore < 0.97 && engine && currentSettings.aiEnabled && tempRule.threshold < 0.96) {
      const MAX_TEST_WINDOWS = 48;
      const windows =
        allWindows.length <= MAX_TEST_WINDOWS
          ? allWindows
          : Array.from({ length: MAX_TEST_WINDOWS }, (_, idx) => {
              const pos = Math.floor((idx / MAX_TEST_WINDOWS) * allWindows.length);
              return allWindows[pos];
            });

      const batchSize = 16;
      for (let i = 0; i < windows.length; i += batchSize) {
        const slice = windows.slice(i, i + batchSize);
        let vectors: Float32Array[] = [];
        try {
          vectors = await engine.encodeText(slice.map((w) => w.text));
        } catch (err) {
          console.warn('[ytai-worker] Test caption batch encode error:', err);
        }
        for (let j = 0; j < slice.length; j++) {
          const win = slice[j];
          const hit = evaluateSingleModality(
            [probeCaptionRule],
            'watch',
            'caption',
            vectors[j],
            win.text,
            tempMap,
            false,
            undefined,
            engine.textAnchorVectors,
            undefined,
            textCalibrationContext
          );
          if (hit && hit.score > bestScore) {
            bestScore = hit.score;
            captionExcerpt = win.text.slice(0, 120);
            captionTimestampSec = Math.round(win.startSec);
            if (meetsThreshold(hit.score, tempRule.threshold)) {
              bestCaptionMatch = {
                ...hit,
                matchedExcerpt: win.text.slice(0, 80),
              };
            }
          }
        }
      }
    }
    captionsScore = bestScore;
  }

  // 5. Overall verdict strictly respecting tempRule.threshold & tempRule.modalities
  const evalRes = evaluateRulesHybrid({
    videoId: msg.videoMeta?.videoId ?? '__preview__',
    surface: 'feed',
    ruleSetHash: 'preview',
    combinedText,
    titleText: titleInput,
    channelText: channelInput,
    descriptionLines: sanitizedDesc.lines,
    tags: cleanTags,
    category: msg.sampleCategory,
    isLive: msg.sampleIsLive,
    rules: [tempRule],
    textEmbedding: titleVec,
    channelEmbedding: channelVec,
    descriptionEmbedding: descVec,
    tagsEmbedding: tagsVec,
    imageEmbedding: imageVec,
    imageEmbeddings: imageVecs,
    textAnchorVectors: engine?.textAnchorVectors,
    textCalibrationContext,
    visualDomainContext,
    ruleEmbeddingsMap: tempMap,
    inferenceMs: Math.max(0, Math.round(performance.now() - start)),
    fromCache: false,
  });

  let bestMatch = evalRes.allMatches[0] ?? null;
  if (bestCaptionMatch && (!bestMatch || bestCaptionMatch.score > bestMatch.score)) {
    bestMatch = bestCaptionMatch;
  }

  const titleScoreVal = titleBest ? titleBest.score : titleInput ? 0 : null;
  const channelScoreVal = channelBest ? channelBest.score : channelInput ? 0 : null;

  const totalMs = Math.max(0, Math.round(performance.now() - start));
  const imageScoreVal = imageVec && hasVisualKeywords ? (imageBest?.score ?? 0) : null;
  workerDiag.log('eval', 'info', 'sandbox_rule_tested', `Live Rule Sandbox evaluated in ${totalMs}ms`, {
    videoId: msg.videoMeta?.videoId ?? '__manual__',
    ruleName: tempRule.name,
    threshold: tempRule.threshold,
    titleScore: titleScoreVal !== null ? Number(titleScoreVal.toFixed(3)) : null,
    titleModality: titleBest?.modality ?? null,
    channelScore: channelScoreVal !== null ? Number(channelScoreVal.toFixed(3)) : null,
    channelModality: channelBest?.modality ?? null,
    descriptionScore: descriptionScoreVal !== null ? Number(descriptionScoreVal.toFixed(3)) : null,
    descriptionModality: descBest?.modality ?? null,
    tagsCount: cleanTags.length,
    imageScore: imageScoreVal !== null ? Number(imageScoreVal.toFixed(3)) : null,
    visionDetail,
    captionsAvailable,
    captionsApplyToRule,
    captionCueCount: rawCues.length,
    captionWindowCount: allWindows.length,
    captionsScore: captionsScore !== null ? Number(captionsScore.toFixed(3)) : null,
    triggered: Boolean(bestMatch),
    triggeredModality: bestMatch?.modality ?? null,
    inferenceMs: totalMs,
  });

  emit({
    type: 'TEST_RULE_RESULT',
    requestId: msg.requestId,
    match: bestMatch,
    textScore: Math.max(titleScoreVal ?? 0, channelScoreVal ?? 0, descriptionScoreVal ?? 0),
    titleScore: titleScoreVal,
    titleModality: titleBest?.modality,
    channelScore: channelScoreVal,
    channelModality: channelBest?.modality,
    descriptionScore: descriptionScoreVal,
    descriptionModality: descBest?.modality,
    descriptionDetail,
    imageScore: imageScoreVal,
    visionDetail,
    captionsScore,
    captionsAvailable,
    captionsDetail,
    captionExcerpt,
    captionTimestampSec,
    videoMeta: msg.videoMeta,
    inferenceMs: totalMs,
  });
}

self.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason;
  const msg = reason instanceof Error ? reason.message : String(reason ?? 'Unknown worker error');
  workerDiag.log('lifecycle', 'error', 'worker_unhandled_rejection', msg, {
    error: reason instanceof Error ? reason : msg,
    modelState: currentStatus.state,
  });
  workerDiag.flush();
  console.error('[ytai-worker] Unhandled rejection:', reason);
  if (currentStatus.state === 'downloading' || currentStatus.state === 'loading') {
    updateStatus({
      ...currentStatus,
      state: 'error',
      activeBackend: engine ? engine.backend : 'keyword-only',
      error: msg,
    });
  }
});

self.onmessage = (event: MessageEvent<WorkerInbound>) => {
  const msg = event.data;

  switch (msg.type) {
    case 'WORKER_BOOT': {
      loaderPaths = msg.paths;
      workerDiag.log('lifecycle', 'info', 'worker_boot', 'Inference worker booted', {
        silent: Boolean(msg.silent),
      });
      if (!msg.silent) {
        emit({ type: 'OFFSCREEN_READY' });
      }
      break;
    }

    case 'INIT_ENGINE': {
      const sameModelConfig =
        msg.settings.modelPack === currentSettings.modelPack &&
        msg.settings.backendPreference === currentSettings.backendPreference &&
        msg.settings.aiEnabled === currentSettings.aiEnabled;
      currentSettings = msg.settings;
      workerDiag.setEnabled(currentSettings.diagnosticLoggingEnabled ?? true);
      currentRules = msg.rules;
      currentRuleSetHash = computeRuleSetHash(msg.rules);

      // Never cancel an in-flight download/load or tear down a ready engine when the MV3
      // service worker wakes up and reconnects to the offscreen document.
      const alreadyActiveOrLoading =
        sameModelConfig &&
        currentStatus.modelPack === currentSettings.modelPack &&
        (currentStatus.state === 'downloading' ||
          currentStatus.state === 'loading' ||
          (currentStatus.state === 'ready' && (engine !== null || !currentSettings.aiEnabled)));

      if (alreadyActiveOrLoading && !msg.downloadIfMissing) {
        emit({ type: 'MODEL_STATUS', status: currentStatus, reconnected: true });
        break;
      }
      void initEngine(msg.downloadIfMissing);
      break;
    }

    case 'UPDATE_RULES': {
      currentRules = msg.rules;
      currentRuleSetHash = msg.ruleSetHash || computeRuleSetHash(msg.rules);
      settledRuleIdsByCard.clear();
      // Drop queued jobs belonging to the previous ruleSetHash or pre-update watch checks
      for (let i = jobQueue.length - 1; i >= 0; i--) {
        const queued = jobQueue[i].message;
        if (
          ((queued.type === 'EVALUATE_VIDEO_JOB' || queued.type === 'EVALUATE_VIDEO_VISUAL_JOB') &&
            queued.ruleSetHash !== currentRuleSetHash) ||
          queued.type === 'EVALUATE_FRAME_JOB' ||
          queued.type === 'EVALUATE_CAPTIONS_JOB' ||
          queued.type === 'EVALUATE_LIVE_CAPTION_JOB'
        ) {
          jobQueue.splice(i, 1);
        }
      }
      // Do NOT run ensureRuleEmbeddings() concurrently with drainQueue() —
      // processJob() calls ensureRuleEmbeddings() serialized inside the queue.
      break;
    }

    case 'UPDATE_SETTINGS': {
      const packChanged = msg.settings.modelPack !== currentSettings.modelPack;
      const backendChanged = msg.settings.backendPreference !== currentSettings.backendPreference;
      const aiToggled = msg.settings.aiEnabled !== currentSettings.aiEnabled;
      currentSettings = msg.settings;
      workerDiag.setEnabled(currentSettings.diagnosticLoggingEnabled ?? true);
      if (packChanged || backendChanged || aiToggled) {
        void initEngine(false);
      }
      break;
    }

    case 'DOWNLOAD_MODEL_PACK': {
      currentSettings = {
        ...currentSettings,
        modelPack: msg.modelPack as ModelPackId,
        aiEnabled: true,
      };
      void initEngine(true);
      break;
    }

    case 'CLEAR_MODEL_CACHE': {
      const requestId = msg.requestId;
      void (async () => {
        // Cancel any in-flight model download/init and drain queued jobs immediately
        const clearGen = ++loadGeneration;
        globalJobGeneration++;
        jobQueue.length = 0;

        let deletedFiles = 0;
        let freedBytes = 0;
        let clearError: string | undefined;

        try {
          updateStatus({
            ...currentStatus,
            state: 'deleting',
            activeBackend: 'keyword-only',
            visionReady: false,
            downloadProgress: 8,
            downloadFile: 'Stopping active AI models...',
            warning: undefined,
            error: undefined,
          });

          if (engine) {
            const prevEngine = engine;
            engine = null;
            await disposeEngineSafely(prevEngine);
          }
          ruleEmbeddingsByCacheKey.clear();
          ruleEmbeddingsMemory.clear();
          channelEmbeddingsMemory.clear();

          updateStatus({
            ...currentStatus,
            state: 'deleting',
            activeBackend: 'keyword-only',
            visionReady: false,
            downloadProgress: 15,
            downloadFile: 'Scanning downloaded model files...',
          });

          const res = await clearTransformersBrowserCache((prog) => {
            if (clearGen !== loadGeneration) return;
            updateStatus({
              ...currentStatus,
              state: 'deleting',
              activeBackend: 'keyword-only',
              visionReady: false,
              downloadProgress: prog.progress,
              downloadFile:
                prog.totalFiles > 0
                  ? `Deleting ${prog.currentFile} (${prog.deletedFiles}/${prog.totalFiles})...`
                  : prog.currentFile,
              cachedPacks: [],
              cacheFileCount: Math.max(0, prog.totalFiles - prog.deletedFiles),
            });
          });
          deletedFiles = res.deletedFiles;
          freedBytes = res.freedBytes;

          workerDiag.log(
            'model',
            'info',
            'model_cache_cleared',
            `Deleted ${deletedFiles} cached model file(s) (${(freedBytes / (1024 * 1024)).toFixed(1)} MB freed)`,
            { deletedFiles, freedBytes }
          );

          if (clearGen === loadGeneration) {
            if (loaderPaths) {
              await initEngine(false);
            } else {
              updateStatus({
                ...currentStatus,
                state: 'not_downloaded',
                activeBackend: 'keyword-only',
                visionReady: false,
                downloadProgress: 0,
                downloadFile: undefined,
                warning: undefined,
                error: undefined,
                cachedPacks: [],
                cacheFileCount: 0,
                cacheTotalBytes: 0,
              });
            }
          }
        } catch (err) {
          clearError = err instanceof Error ? err.message : String(err);
          workerDiag.log('model', 'error', 'model_cache_clear_error', clearError, {
            error: err instanceof Error ? err : clearError,
          });
          if (clearGen === loadGeneration) {
            updateStatus({
              ...currentStatus,
              state: 'error',
              activeBackend: 'keyword-only',
              visionReady: false,
              downloadProgress: 0,
              downloadFile: undefined,
              error: `Failed to delete models: ${clearError}`,
            });
          }
        } finally {
          emit({
            type: 'MODEL_CACHE_CLEARED',
            requestId,
            deletedFiles,
            freedBytes,
            error: clearError,
          });
        }
      })();
      break;
    }

    case 'CLEAR_EMBEDDING_CACHE': {
      ruleEmbeddingsByCacheKey.clear();
      ruleEmbeddingsMemory.clear();
      channelEmbeddingsMemory.clear();
      void clearEmbeddingCache();
      break;
    }

    case 'GET_STATUS': {
      emit({ type: 'MODEL_STATUS', status: currentStatus });
      break;
    }

    case 'WORKER_PING': {
      emit({
        type: 'WORKER_PONG',
        pingId: msg.pingId,
        queueDepth: jobQueue.length,
        processingQueue,
        completedJobsCount,
        modelState: currentStatus.state,
      });
      break;
    }

    case 'CANCEL_ALL_VIDEO_JOBS': {
      globalJobGeneration++;
      settledRuleIdsByCard.clear();
      for (let i = jobQueue.length - 1; i >= 0; i--) {
        const t = jobQueue[i].message.type;
        if (
          t === 'EVALUATE_VIDEO_JOB' ||
          t === 'EVALUATE_VIDEO_VISUAL_JOB' ||
          t === 'EVALUATE_FRAME_JOB' ||
          t === 'EVALUATE_CAPTIONS_JOB' ||
          t === 'EVALUATE_LIVE_CAPTION_JOB'
        ) {
          jobQueue.splice(i, 1);
        }
      }
      break;
    }

    case 'CANCEL_TAB_JOBS': {
      tabJobGeneration.set(msg.tabId, (tabJobGeneration.get(msg.tabId) ?? 0) + 1);
      clearSettledMatchesForTab(msg.tabId);
      for (let i = jobQueue.length - 1; i >= 0; i--) {
        if (jobQueue[i].tabId === msg.tabId) {
          jobQueue.splice(i, 1);
        }
      }
      break;
    }

    case 'EVALUATE_VIDEO_JOB': {
      enqueueJob({
        priority: msg.video.priority,
        tabId: msg.tabId,
        enqueuedAt: Date.now(),
        message: msg,
      });
      break;
    }

    case 'EVALUATE_VIDEO_VISUAL_JOB': {
      // Lower priority (+10) so ALL fast Pass-1 text evaluations finish first (<300ms!)
      // before background ViT thumbnail inference runs.
      enqueueJob({
        priority: msg.video.priority + 10,
        tabId: msg.tabId,
        enqueuedAt: Date.now(),
        message: msg,
      });
      break;
    }

    case 'EVALUATE_CAPTIONS_JOB': {
      enqueueJob({
        priority: 0,
        tabId: msg.tabId,
        enqueuedAt: Date.now(),
        message: msg,
      });
      break;
    }

    case 'EVALUATE_LIVE_CAPTION_JOB': {
      enqueueJob({
        priority: 0,
        tabId: msg.tabId,
        enqueuedAt: Date.now(),
        message: msg,
      });
      break;
    }

    case 'EVALUATE_FRAME_JOB': {
      enqueueJob({
        priority: 0,
        tabId: msg.tabId,
        enqueuedAt: Date.now(),
        message: msg,
      });
      break;
    }

    case 'TEST_RULE_PREVIEW': {
      // Highest priority (-100) so Live Rule Sandbox runs immediately ahead of background
      // YouTube feed/thumbnail jobs while remaining serialized with ONNX Runtime inference!
      enqueueJob({
        priority: -100,
        tabId: -1,
        enqueuedAt: Date.now(),
        message: msg,
      });
      break;
    }
  }
};
