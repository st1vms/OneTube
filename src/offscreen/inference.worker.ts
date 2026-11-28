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
import {
  DEFAULT_SETTINGS,
  type ExtensionSettings,
  type ModelPackId,
  type ModelStatus,
  type Rule,
  type WatchCaptionMatch,
} from '../shared/types';
import { buildCaptionWindows, parseCaptions } from './caption-parser';
import {
  clearTransformersBrowserCache,
  loadInferenceEngine,
  type LoadedEngine,
  type LoaderPaths,
} from './model-loader';
import { evaluateRulesHybrid, evaluateSingleModality } from './scorer';

type WorkerBootMessage = {
  type: 'WORKER_BOOT';
  paths: LoaderPaths;
};

type WorkerInbound = WorkerBootMessage | SwToOffscreenMessage;

interface QueuedJob {
  priority: number;
  tabId: number;
  enqueuedAt: number;
  message:
    | Extract<SwToOffscreenMessage, { type: 'EVALUATE_VIDEO_JOB' }>
    | Extract<SwToOffscreenMessage, { type: 'EVALUATE_CAPTIONS_JOB' }>
    | Extract<SwToOffscreenMessage, { type: 'EVALUATE_LIVE_CAPTION_JOB' }>
    | Extract<SwToOffscreenMessage, { type: 'EVALUATE_FRAME_JOB' }>;
}

let loaderPaths: LoaderPaths | null = null;
let engine: LoadedEngine | null = null;
let engineLoadingPromise: Promise<void> | null = null;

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
// ruleEmbeddingsByCacheKey stores `${ruleId}:${kwHash}:${modelId}` -> Float32Array[]
// ruleEmbeddingsMemory maps active ruleId -> Float32Array[] for fast scoring
const ruleEmbeddingsByCacheKey = new Map<string, Float32Array[]>();
const ruleEmbeddingsMemory = new Map<string, Float32Array[]>();
let ruleEmbeddingMutex: Promise<void> | null = null;
const jobQueue: QueuedJob[] = [];
let processingQueue = false;

function emit(msg: OffscreenToSwMessage): void {
  self.postMessage(msg);
}

function updateStatus(status: ModelStatus): void {
  currentStatus = status;
  emit({ type: 'MODEL_STATUS', status });
}

async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const res = await fetch(dataUrl);
  return res.blob();
}

async function ensureRuleEmbeddings(): Promise<void> {
  if (!engine) return;
  if (ruleEmbeddingMutex) {
    await ruleEmbeddingMutex;
  }
  const run = (async () => {
    if (!engine) return;
    const modelId = engine.pack.repoId;
    const activeIds = new Set<string>();
    // Snapshot rules so concurrent UPDATE_RULES mid-await can't tear iteration
    const rulesSnapshot = [...currentRules];

    for (const rule of rulesSnapshot) {
      if (!rule.enabled || rule.keywords.length === 0) continue;
      activeIds.add(rule.id);

      const kwHash = computeKeywordsHash(rule.keywords);
      const cacheKey = `${rule.id}:${kwHash}:${modelId}`;

      const inMem = ruleEmbeddingsByCacheKey.get(cacheKey);
      if (inMem) {
        ruleEmbeddingsMemory.set(rule.id, inMem);
        continue;
      }

      const cached = await getRuleEmbedding(cacheKey);
      if (cached && cached.vectors.length === rule.keywords.length) {
        ruleEmbeddingsByCacheKey.set(cacheKey, cached.vectors);
        ruleEmbeddingsMemory.set(rule.id, cached.vectors);
        continue;
      }

      try {
        const vectors = await engine.encodeText(rule.keywords);
        ruleEmbeddingsByCacheKey.set(cacheKey, vectors);
        ruleEmbeddingsMemory.set(rule.id, vectors);
        await putRuleEmbedding({
          cacheKey,
          ruleId: rule.id,
          modelId,
          vectors,
          updatedAt: Date.now(),
        });
      } catch (err) {
        console.warn('[ytai-worker] Failed encoding rule keywords:', rule.name, err);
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

async function initEngine(downloadIfMissing: boolean): Promise<void> {
  if (!loaderPaths) return;
  if (!currentSettings.aiEnabled) {
    if (engine) {
      await engine.dispose();
      engine = null;
    }
    updateStatus({
      ...currentStatus,
      state: 'ready',
      activeBackend: 'keyword-only',
    });
    return;
  }

  if (engineLoadingPromise) {
    await engineLoadingPromise;
    if (engine || !downloadIfMissing) return;
  }

  engineLoadingPromise = (async () => {
    if (engine) {
      await engine.dispose();
      engine = null;
    }
    ruleEmbeddingsMemory.clear();

    const { engine: loaded } = await loadInferenceEngine({
      packId: currentSettings.modelPack,
      backendPreference: currentSettings.backendPreference,
      paths: loaderPaths!,
      downloadIfMissing,
      onStatus: updateStatus,
    });
    engine = loaded;
    if (engine) {
      await ensureRuleEmbeddings();
    }
  })().finally(() => {
    engineLoadingPromise = null;
  });

  await engineLoadingPromise;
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
  }

  jobQueue.push(job);
  jobQueue.sort((a, b) => a.priority - b.priority || a.enqueuedAt - b.enqueuedAt);
  void drainQueue();
}

async function drainQueue(): Promise<void> {
  if (processingQueue) return;
  processingQueue = true;

  try {
    while (jobQueue.length > 0) {
      const next = jobQueue.shift()!;
      await processJob(next);
    }
  } finally {
    processingQueue = false;
  }
}

async function processJob(job: QueuedJob): Promise<void> {
  const { message } = job;

  if (message.type === 'EVALUATE_VIDEO_JOB') {
    // Skip stale jobs queued before a ruleset update
    if (message.ruleSetHash && currentRuleSetHash && message.ruleSetHash !== currentRuleSetHash) {
      return;
    }
    const start = performance.now();
    const { video, thumbnailBase64, tabId } = message;
    const combinedText = [video.title, video.channelName, video.snippet ?? '']
      .filter(Boolean)
      .join(' — ');

    let textVec: Float32Array | undefined;
    let imageVec: Float32Array | undefined;
    let fromCache = false;

    const surfaceRules = currentRules.filter((r) => r.enabled && r.surfaces[video.surface]);
    const wantTextVec = surfaceRules.some((r) => r.modalities.text);
    const wantImageVec =
      Boolean(thumbnailBase64) && surfaceRules.some((r) => r.modalities.visual);

    if (engine && currentSettings.aiEnabled && (wantTextVec || wantImageVec)) {
      await ensureRuleEmbeddings();
      const modelId = engine.pack.repoId;
      const cached = await getVideoEmbedding(video.videoId, modelId);
      textVec = cached?.textVec;
      imageVec = cached?.imageVec;

      let cacheMutated = false;
      const hadAllNeeded =
        (!wantTextVec || Boolean(textVec)) &&
        (!wantImageVec || !engine.encodeImage || Boolean(imageVec));

      if (hadAllNeeded && cached) {
        fromCache = true;
      }

      if (wantTextVec && !textVec && combinedText) {
        try {
          const [encoded] = await engine.encodeText([combinedText]);
          textVec = encoded;
          cacheMutated = true;
        } catch (err) {
          console.warn('[ytai-worker] Text encode error:', err);
        }
      }

      if (wantImageVec && !imageVec && thumbnailBase64 && engine.encodeImage) {
        try {
          const blob = await dataUrlToBlob(thumbnailBase64);
          imageVec = await engine.encodeImage(blob);
          cacheMutated = true;
        } catch (err) {
          console.warn('[ytai-worker] Thumbnail encode error:', err);
        }
      }

      if (cacheMutated) {
        await putVideoEmbedding(
          {
            videoId: video.videoId,
            modelId,
            textVec,
            imageVec,
            updatedAt: Date.now(),
          },
          currentSettings.maxCachedVideos
        );
      }
    }

    const inferenceMs = Math.max(0, Math.round(performance.now() - start));
    const result = evaluateRulesHybrid({
      videoId: video.videoId,
      surface: video.surface,
      ruleSetHash: currentRuleSetHash,
      combinedText,
      rules: currentRules,
      textEmbedding: textVec,
      imageEmbedding: imageVec,
      ruleEmbeddingsMap: ruleEmbeddingsMemory,
      inferenceMs,
      fromCache,
    });

    emit({ type: 'VIDEO_RESULT', tabId, result });
    return;
  }

  if (message.type === 'EVALUATE_CAPTIONS_JOB') {
    const { tabId, videoId, rawCaptionPayload, format, cues: preParsedCues } = message;
    const cues =
      preParsedCues && preParsedCues.length > 0
        ? preParsedCues
        : rawCaptionPayload && format
          ? parseCaptions(rawCaptionPayload, format)
          : [];
    const windows = buildCaptionWindows(cues, 8, 4);
    const matches: WatchCaptionMatch[] = [];

    if (engine && currentSettings.aiEnabled) {
      await ensureRuleEmbeddings();
    }

    // Batch-encode caption windows if AI engine is active
    const batchSize = 16;
    for (let i = 0; i < windows.length; i += batchSize) {
      const slice = windows.slice(i, i + batchSize);
      let vectors: Float32Array[] = [];
      if (engine && currentSettings.aiEnabled) {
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
          true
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

    emit({ type: 'CAPTIONS_RESULT', tabId, videoId, matches });
    return;
  }

  if (message.type === 'EVALUATE_LIVE_CAPTION_JOB') {
    const start = performance.now();
    const { tabId, videoId, timestampSec, text } = message;
    let vec: Float32Array | undefined;

    if (engine && currentSettings.aiEnabled && text.trim()) {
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
      true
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

    if (engine && engine.encodeImage && currentSettings.aiEnabled) {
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
      true
    );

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
  const tempRule: Rule = {
    ...msg.rule,
    enabled: true,
    surfaces: { feed: true, sidebar: true, shorts: true, watch: true },
  };
  const tempMap = new Map<string, Float32Array[]>();
  let textVec: Float32Array | undefined;
  let imageVec: Float32Array | undefined;

  if (engine && currentSettings.aiEnabled && tempRule.keywords.length > 0) {
    try {
      const kwVecs = await engine.encodeText(tempRule.keywords);
      tempMap.set(tempRule.id, kwVecs);
      if (msg.sampleText.trim()) {
        [textVec] = await engine.encodeText([msg.sampleText]);
      }
      if (msg.sampleImageBase64 && engine.encodeImage) {
        const blob = await dataUrlToBlob(msg.sampleImageBase64);
        imageVec = await engine.encodeImage(blob);
      }
    } catch (err) {
      console.warn('[ytai-worker] Test rule error:', err);
    }
  }

  const evalRes = evaluateRulesHybrid({
    videoId: '__preview__',
    surface: 'feed',
    ruleSetHash: 'preview',
    combinedText: msg.sampleText,
    rules: [tempRule],
    textEmbedding: textVec,
    imageEmbedding: imageVec,
    ruleEmbeddingsMap: tempMap,
    inferenceMs: Math.max(0, Math.round(performance.now() - start)),
    fromCache: false,
  });

  const bestMatch = evalRes.allMatches[0] ?? null;
  const textOnly = evaluateRulesHybrid({
    videoId: '__preview__',
    surface: 'feed',
    ruleSetHash: 'preview',
    combinedText: msg.sampleText,
    rules: [{ ...tempRule, threshold: 0, modalities: { ...tempRule.modalities, visual: false } }],
    textEmbedding: textVec,
    ruleEmbeddingsMap: tempMap,
    inferenceMs: 0,
    fromCache: false,
  });
  const imageOnly = imageVec
    ? evaluateRulesHybrid({
        videoId: '__preview__',
        surface: 'feed',
        ruleSetHash: 'preview',
        combinedText: '',
        rules: [
          { ...tempRule, threshold: 0, modalities: { ...tempRule.modalities, text: false } },
        ],
        imageEmbedding: imageVec,
        ruleEmbeddingsMap: tempMap,
        inferenceMs: 0,
        fromCache: false,
      })
    : null;

  emit({
    type: 'TEST_RULE_RESULT',
    requestId: msg.requestId,
    match: bestMatch,
    textScore: textOnly.allMatches[0]?.score ?? 0,
    imageScore: imageOnly ? (imageOnly.allMatches[0]?.score ?? 0) : null,
    inferenceMs: evalRes.inferenceMs,
  });
}

self.onmessage = (event: MessageEvent<WorkerInbound>) => {
  const msg = event.data;

  switch (msg.type) {
    case 'WORKER_BOOT': {
      loaderPaths = msg.paths;
      emit({ type: 'OFFSCREEN_READY' });
      break;
    }

    case 'INIT_ENGINE': {
      currentSettings = msg.settings;
      currentRules = msg.rules;
      currentRuleSetHash = computeRuleSetHash(msg.rules);
      void initEngine(msg.downloadIfMissing);
      break;
    }

    case 'UPDATE_RULES': {
      currentRules = msg.rules;
      currentRuleSetHash = msg.ruleSetHash;
      // Drop queued jobs belonging to the previous ruleSetHash
      for (let i = jobQueue.length - 1; i >= 0; i--) {
        const queued = jobQueue[i].message;
        if (queued.type === 'EVALUATE_VIDEO_JOB' && queued.ruleSetHash !== currentRuleSetHash) {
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
      if (packChanged || backendChanged || aiToggled) {
        void initEngine(false);
      }
      break;
    }

    case 'DOWNLOAD_MODEL_PACK': {
      currentSettings = { ...currentSettings, modelPack: msg.modelPack as ModelPackId };
      void initEngine(true);
      break;
    }

    case 'CLEAR_MODEL_CACHE': {
      void (async () => {
        if (engine) {
          await engine.dispose();
          engine = null;
        }
        ruleEmbeddingsMemory.clear();
        await clearTransformersBrowserCache();
        await initEngine(false);
      })();
      break;
    }

    case 'CLEAR_EMBEDDING_CACHE': {
      ruleEmbeddingsByCacheKey.clear();
      ruleEmbeddingsMemory.clear();
      void clearEmbeddingCache();
      break;
    }

    case 'GET_STATUS': {
      emit({ type: 'MODEL_STATUS', status: currentStatus });
      break;
    }

    case 'CANCEL_ALL_VIDEO_JOBS': {
      for (let i = jobQueue.length - 1; i >= 0; i--) {
        if (jobQueue[i].message.type === 'EVALUATE_VIDEO_JOB') {
          jobQueue.splice(i, 1);
        }
      }
      break;
    }

    case 'CANCEL_TAB_JOBS': {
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
      void handleRuleTest(msg);
      break;
    }
  }
};
