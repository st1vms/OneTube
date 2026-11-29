import {
  buildDiagnosticExportBundle,
  buildDiagnosticExportFilename,
  DiagnosticBuffer,
} from '../shared/diagnostics';
import {
  appendActivityLog,
  appendDiagnosticLogs,
  clearActivityLogs,
  clearDiagnosticLogs,
  clearEmbeddingCache,
  getActivityLogs,
  getCacheStats,
  getDiagnosticLogs,
} from '../shared/idb';
import {
  PORT_NAMES,
  type ContentToSwMessage,
  type OffscreenToSwMessage,
  type SwToContentMessage,
  type SwToOffscreenMessage,
  type TestRuleResultPayload,
  type UiDiagnosticLogsResponse,
  type UiExportDiagnosticsResponse,
  type UiLogsResponse,
  type UiRequestMessage,
  type UiSnapshotResponse,
} from '../shared/messages';
import { getModelPack } from '../shared/model-catalog';
import {
  computeRuleSetHash,
  getPersistedTotals,
  getRules,
  getSettings,
  incrementPersistedTotals,
  resetPersistedTotals,
  saveSettings,
  STORAGE_KEYS,
} from '../shared/storage';
import {
  DEFAULT_SETTINGS,
  type CaptionCue,
  type CaptionTrackInfo,
  type DiagnosticCacheInventoryItem,
  type DiagnosticLogEntry,
  type ExtensionSettings,
  type ModelStatus,
  type Rule,
  type SessionStats,
  type VideoCardInput,
  type WatchContext,
} from '../shared/types';
import {
  ensureYouTubeInnertubeHeaderRule,
  fetchCaptionsPayload,
  fetchThumbnailAsBase64,
  fetchWatchCaptionsFallback,
  fetchYouTubeVideoBundle,
  setFetcherDiagnosticLogger,
} from './fetcher';
import { ensureOffscreenDocument } from './offscreen-manager';

interface TabPageStats {
  ruleSetHash: string;
  scannedIds: Set<string>;
  blockedIds: Set<string>;
  highlightedIds: Set<string>;
  watchPauses: number;
  inferences: number;
  inferenceMsTotal: number;
  cacheHits: number;
}

const contentPorts = new Map<number, chrome.runtime.Port>();
const activeWatchContexts = new Map<number, WatchContext>();
const videoMetaIndex = new Map<string, { title: string; channelName: string }>();
const loggedSessionEvents = new Set<string>();
const tabPageStats = new Map<number, TabPageStats>();

interface CachedWatchCaptions {
  tracks?: CaptionTrackInfo[];
  rawPayload?: string;
  format?: 'json3' | 'xml';
  cues?: CaptionCue[];
}
const watchCaptionsCache = new Map<string, CachedWatchCaptions>();
const watchCaptionFallbackInFlight = new Map<string, Promise<void>>();

function createEmptyTabStats(ruleSetHash: string): TabPageStats {
  return {
    ruleSetHash,
    scannedIds: new Set(),
    blockedIds: new Set(),
    highlightedIds: new Set(),
    watchPauses: 0,
    inferences: 0,
    inferenceMsTotal: 0,
    cacheHits: 0,
  };
}

function getOrCreateTabStats(tabId: number): TabPageStats {
  let stats = tabPageStats.get(tabId);
  if (!stats || stats.ruleSetHash !== currentRuleSetHash) {
    stats = createEmptyTabStats(currentRuleSetHash);
    tabPageStats.set(tabId, stats);
  }
  return stats;
}

function clearTabSessionLogKeys(tabId: number): void {
  const prefix = `${tabId}:`;
  for (const key of loggedSessionEvents) {
    if (key.startsWith(prefix)) {
      loggedSessionEvents.delete(key);
    }
  }
}

function resetTabStats(tabId: number): void {
  tabPageStats.set(tabId, createEmptyTabStats(currentRuleSetHash));
  clearTabSessionLogKeys(tabId);
}

function resetAllTabStats(): void {
  for (const tabId of contentPorts.keys()) {
    tabPageStats.set(tabId, createEmptyTabStats(currentRuleSetHash));
  }
  loggedSessionEvents.clear();
}

let offscreenPort: chrome.runtime.Port | null = null;
let offscreenReady = false;
const pendingOffscreenQueue: SwToOffscreenMessage[] = [];

let cachedRules: Rule[] = [];
let cachedSettings: ExtensionSettings = { ...DEFAULT_SETTINGS };
let currentRuleSetHash = '';
let lastOffscreenRuleSetHash = '';

let currentModelStatus: ModelStatus = {
  state: 'uninitialized',
  buildMode: __BUILD_MODE__,
  modelPack: DEFAULT_SETTINGS.modelPack,
  modelId: getModelPack(DEFAULT_SETTINGS.modelPack).repoId,
  activeBackend: 'keyword-only',
  webgpuAvailable: false,
  downloadProgress: 0,
  bundledModels: [],
};

// Rolling session telemetry
let totalInferences = 0;
let totalInferenceMs = 0;
let totalCacheHits = 0;
const sessionCounters = {
  videosScanned: 0,
  videosBlocked: 0,
  videosHighlighted: 0,
  watchPauses: 0,
};

const pendingRuleTests = new Map<
  string,
  (result: Extract<OffscreenToSwMessage, { type: 'TEST_RULE_RESULT' }>) => void
>();

let stateLoadedPromise: Promise<void> | null = null;

async function persistDiagnosticEntries(entries: Array<Omit<DiagnosticLogEntry, 'id'>>): Promise<void> {
  if (entries.length === 0) return;
  if (!(cachedSettings.diagnosticLoggingEnabled ?? true)) return;
  try {
    await appendDiagnosticLogs(entries, cachedSettings.maxDiagnosticEntries ?? 4000);
  } catch {
    // Ignore IDB write failures so telemetry never blocks extension logic
  }
}

const swDiag = new DiagnosticBuffer({
  source: 'sw',
  onFlush: (entries) => {
    void persistDiagnosticEntries(entries);
  },
  flushIntervalMs: 300,
  maxBatchSize: 25,
});

setFetcherDiagnosticLogger((category, level, event, message, data) => {
  swDiag.log(category, level, event, message, data);
});

async function inspectTransformersCache(): Promise<{
  fileCount: number;
  totalBytes: number;
  files: DiagnosticCacheInventoryItem[];
}> {
  if (typeof caches === 'undefined') {
    return { fileCount: 0, totalBytes: 0, files: [] };
  }
  try {
    const cache = await caches.open('transformers-cache');
    const keys = await cache.keys();
    const files: DiagnosticCacheInventoryItem[] = [];
    let totalBytes = 0;
    for (const req of keys) {
      let repo = 'unknown';
      let file = req.url;
      try {
        const u = new URL(req.url);
        const m = /^\/([^/]+\/[^/]+)\/resolve\/[^/]+\/(.+)$/.exec(u.pathname);
        if (m) {
          repo = m[1];
          file = m[2];
        } else {
          file = u.pathname;
        }
      } catch {
        // Keep fallback
      }
      let sizeBytes: number | null = null;
      try {
        const resp = await cache.match(req);
        const cl = resp?.headers.get('content-length');
        if (cl && /^\d+$/.test(cl)) {
          sizeBytes = parseInt(cl, 10);
        }
      } catch {
        // Ignore single entry error (never read multi-100MB ONNX blobs into SW RAM)
      }
      if (typeof sizeBytes === 'number' && Number.isFinite(sizeBytes)) {
        totalBytes += sizeBytes;
      }
      files.push({ repo, file, sizeBytes });
    }
    return { fileCount: files.length, totalBytes, files };
  } catch {
    return { fileCount: 0, totalBytes: 0, files: [] };
  }
}

async function loadInitialState(): Promise<void> {
  if (!stateLoadedPromise) {
    stateLoadedPromise = (async () => {
      const [rules, settings, totals] = await Promise.all([
        getRules(),
        getSettings(),
        getPersistedTotals(),
      ]);
      cachedRules = rules;
      cachedSettings = settings;
      swDiag.setEnabled(cachedSettings.diagnosticLoggingEnabled ?? true);
      currentRuleSetHash = computeRuleSetHash(rules);
      sessionCounters.videosScanned = totals.videosScanned;
      sessionCounters.videosBlocked = totals.videosBlocked;
      sessionCounters.videosHighlighted = totals.videosHighlighted;
      sessionCounters.watchPauses = totals.watchPauses;
      swDiag.log('lifecycle', 'info', 'sw_state_loaded', 'Service worker loaded persisted state', {
        ruleCount: rules.length,
        enabledRuleCount: rules.filter((r) => r.enabled).length,
        modelPack: settings.modelPack,
        backendPreference: settings.backendPreference,
        aiEnabled: settings.aiEnabled,
        masterEnabled: settings.masterEnabled,
        buildMode: __BUILD_MODE__,
      });
    })();
  }
  return stateLoadedPromise;
}

function sendToOffscreen(msg: SwToOffscreenMessage): void {
  if (offscreenPort && offscreenReady) {
    try {
      offscreenPort.postMessage(msg);
      return;
    } catch {
      offscreenPort = null;
      offscreenReady = false;
    }
  }
  pendingOffscreenQueue.push(msg);
  void bootOffscreen(false);
}

async function bootOffscreen(downloadIfMissing: boolean): Promise<void> {
  await loadInitialState();
  await ensureOffscreenDocument();
  if (offscreenPort && offscreenReady) {
    offscreenPort.postMessage({
      type: 'INIT_ENGINE',
      settings: cachedSettings,
      rules: cachedRules,
      downloadIfMissing,
    } satisfies SwToOffscreenMessage);
  }
}

function flushOffscreenQueue(): void {
  if (!offscreenPort || !offscreenReady) return;
  while (pendingOffscreenQueue.length > 0) {
    const next = pendingOffscreenQueue.shift();
    if (next) {
      offscreenPort.postMessage(next);
    }
  }
}

function sendToTab(tabId: number, msg: SwToContentMessage): void {
  const port = contentPorts.get(tabId);
  if (!port) return;
  try {
    port.postMessage(msg);
  } catch {
    contentPorts.delete(tabId);
  }
}

function broadcastToAllTabs(msg: SwToContentMessage): void {
  for (const [tabId] of contentPorts) {
    sendToTab(tabId, msg);
  }
}

function buildSessionStats(): SessionStats {
  return {
    videosScanned: sessionCounters.videosScanned,
    videosBlocked: sessionCounters.videosBlocked,
    videosHighlighted: sessionCounters.videosHighlighted,
    watchPauses: sessionCounters.watchPauses,
    avgInferenceMs: totalInferences > 0 ? Math.round(totalInferenceMs / totalInferences) : 0,
    cacheHitRate: totalInferences > 0 ? Math.round((totalCacheHits / totalInferences) * 100) : 0,
    activeBackend: currentModelStatus.activeBackend,
    modelState: currentModelStatus.state,
  };
}

function buildTabStatsSnapshot(tabId: number): SessionStats | null {
  if (!contentPorts.has(tabId)) return null;
  const stats = getOrCreateTabStats(tabId);
  return {
    videosScanned: stats.scannedIds.size,
    videosBlocked: stats.blockedIds.size,
    videosHighlighted: stats.highlightedIds.size,
    watchPauses: stats.watchPauses,
    avgInferenceMs:
      stats.inferences > 0 ? Math.round(stats.inferenceMsTotal / stats.inferences) : 0,
    cacheHitRate:
      stats.inferences > 0 ? Math.round((stats.cacheHits / stats.inferences) * 100) : 0,
    activeBackend: currentModelStatus.activeBackend,
    modelState: currentModelStatus.state,
  };
}

function needsVisualForSurface(surface: VideoCardInput['surface']): boolean {
  if (!cachedSettings.aiEnabled) return false;
  // Allow dispatch when 'uninitialized' or 'loading' after MV3 SW cold wake so Pass 2 thumbnails
  // aren't silently dropped before MODEL_STATUS syncs back from the already-ready offscreen worker.
  if (
    currentModelStatus.state === 'not_downloaded' ||
    currentModelStatus.state === 'error'
  ) {
    return false;
  }
  const pack = getModelPack(cachedSettings.modelPack);
  if (!pack.supportsVision) return false;
  return cachedRules.some((r) => r.enabled && r.surfaces[surface] && r.modalities.visual);
}

async function dispatchCachedWatchCaptions(tabId: number, videoId: string): Promise<void> {
  if (!cachedSettings.masterEnabled) return;
  const hasWatchCaptionRule = cachedRules.some(
    (r) => r.enabled && r.type === 'filter' && r.surfaces.watch && r.modalities.captions
  );
  if (!hasWatchCaptionRule) return;

  let cached = watchCaptionsCache.get(videoId);

  if (!cached || (!cached.cues && !cached.rawPayload)) {
    // First try signed tracks if already captured from MAIN world
    if (cached?.tracks && cached.tracks.length > 0) {
      const fetched = await fetchCaptionsPayload(cached.tracks);
      if (fetched) {
        cached.rawPayload = fetched.rawPayload;
        cached.format = fetched.format;
      }
    }

    // If still missing (e.g. brand-new /watch load before player fetched timedtext),
    // immediately run service-worker-side fallback so watch caption filtering activates right away!
    if (!cached?.cues && !cached?.rawPayload) {
      let pending = watchCaptionFallbackInFlight.get(videoId);
      if (!pending) {
        pending = (async () => {
          const fallback = await fetchWatchCaptionsFallback(videoId);
          if (fallback) {
            const entry = watchCaptionsCache.get(videoId) ?? {};
            if (fallback.tracks) entry.tracks = fallback.tracks;
            if (fallback.rawPayload) entry.rawPayload = fallback.rawPayload;
            if (fallback.format) entry.format = fallback.format;
            if (fallback.cues) entry.cues = fallback.cues;
            watchCaptionsCache.set(videoId, entry);
          }
        })().finally(() => {
          watchCaptionFallbackInFlight.delete(videoId);
        });
        watchCaptionFallbackInFlight.set(videoId, pending);
      }
      await pending;
      cached = watchCaptionsCache.get(videoId);
    }
  }

  if (!cached || (!cached.cues && !cached.rawPayload)) return;

  await ensureOffscreenDocument();
  if (lastOffscreenRuleSetHash !== currentRuleSetHash) {
    lastOffscreenRuleSetHash = currentRuleSetHash;
    sendToOffscreen({
      type: 'UPDATE_RULES',
      rules: cachedRules,
      ruleSetHash: currentRuleSetHash,
    });
  }

  sendToOffscreen({
    type: 'EVALUATE_CAPTIONS_JOB',
    tabId,
    videoId,
    rawCaptionPayload: cached.rawPayload,
    format: cached.format,
    cues: cached.cues,
  });
}

async function handleContentMessage(tabId: number, msg: ContentToSwMessage): Promise<void> {
  await loadInitialState();

  switch (msg.type) {
    case 'PAGE_NAVIGATED': {
      resetTabStats(tabId);
      sendToOffscreen({ type: 'CANCEL_TAB_JOBS', tabId });
      if (msg.surface !== 'watch') {
        activeWatchContexts.delete(tabId);
      }
      break;
    }

    case 'WATCH_CONTEXT': {
      if (msg.context) {
        activeWatchContexts.set(tabId, msg.context);
        videoMetaIndex.set(msg.context.videoId, {
          title: msg.context.title,
          channelName: msg.context.channelName,
        });
      } else {
        activeWatchContexts.delete(tabId);
      }
      break;
    }

    case 'EVALUATE_VIDEOS': {
      if (!cachedSettings.masterEnabled) return;
      const activeRules = cachedRules.filter((r) => r.enabled);
      if (activeRules.length === 0) {
        const tabStat = getOrCreateTabStats(tabId);
        for (const video of msg.videos) {
          tabStat.scannedIds.add(video.videoId);
          tabStat.blockedIds.delete(video.videoId);
          tabStat.highlightedIds.delete(video.videoId);
          sendToTab(tabId, {
            type: 'VIDEO_EVALUATED',
            result: {
              videoId: video.videoId,
              surface: video.surface,
              ruleSetHash: currentRuleSetHash,
              topFilter: null,
              topHighlighter: null,
              allMatches: [],
              inferenceMs: 0,
              fromCache: false,
            },
          });
        }
        return;
      }

      await ensureOffscreenDocument();
      const jobHash = currentRuleSetHash;
      if (lastOffscreenRuleSetHash !== jobHash) {
        lastOffscreenRuleSetHash = jobHash;
        sendToOffscreen({
          type: 'UPDATE_RULES',
          rules: cachedRules,
          ruleSetHash: jobHash,
        });
      }

      // Pass 1 (Instant, zero thumbnail network wait): dispatch fast text + cached-embedding jobs immediately!
      for (const video of msg.videos) {
        videoMetaIndex.set(video.videoId, {
          title: video.title,
          channelName: video.channelName,
        });
        sendToOffscreen({
          type: 'EVALUATE_VIDEO_JOB',
          tabId,
          ruleSetHash: jobHash,
          video,
        });
      }

      // Pass 2 (Background visual refinement): fetch thumbnails concurrently and queue lower-priority visual jobs
      const visualVideos = msg.videos.filter((v) => needsVisualForSurface(v.surface));
      if (visualVideos.length > 0) {
        const CONCURRENCY = 6;
        for (let i = 0; i < visualVideos.length; i += CONCURRENCY) {
          if (currentRuleSetHash !== jobHash) return;
          const chunk = visualVideos.slice(i, i + CONCURRENCY);
          const thumbs = await Promise.all(
            chunk.map((v) => fetchThumbnailAsBase64(v.thumbnailUrl, v.videoId))
          );
          if (currentRuleSetHash !== jobHash) return;

          for (let j = 0; j < chunk.length; j++) {
            const thumb = thumbs[j];
            if (!thumb) continue;
            sendToOffscreen({
              type: 'EVALUATE_VIDEO_VISUAL_JOB',
              tabId,
              ruleSetHash: jobHash,
              video: chunk[j],
              thumbnailBase64: thumb,
            });
          }
        }
      }
      break;
    }

    case 'WATCH_CAPTIONS_TRACKS': {
      const existing = watchCaptionsCache.get(msg.videoId) ?? {};
      existing.tracks = msg.tracks;
      watchCaptionsCache.set(msg.videoId, existing);
      await dispatchCachedWatchCaptions(tabId, msg.videoId);
      break;
    }

    case 'WATCH_CAPTIONS_PAYLOAD': {
      const existing = watchCaptionsCache.get(msg.videoId) ?? {};
      existing.rawPayload = msg.rawPayload;
      existing.format = msg.format;
      watchCaptionsCache.set(msg.videoId, existing);
      await dispatchCachedWatchCaptions(tabId, msg.videoId);
      break;
    }

    case 'WATCH_CAPTIONS_CUES': {
      const existing = watchCaptionsCache.get(msg.videoId) ?? {};
      existing.cues = msg.cues;
      watchCaptionsCache.set(msg.videoId, existing);
      await dispatchCachedWatchCaptions(tabId, msg.videoId);
      break;
    }

    case 'WATCH_RECHECK_CAPTIONS': {
      await dispatchCachedWatchCaptions(tabId, msg.videoId);
      break;
    }

    case 'WATCH_LIVE_CAPTION': {
      if (!cachedSettings.masterEnabled) return;
      const hasWatchCaptionRule = cachedRules.some(
        (r) => r.enabled && r.type === 'filter' && r.surfaces.watch && r.modalities.captions
      );
      if (!hasWatchCaptionRule) return;

      await ensureOffscreenDocument();
      if (lastOffscreenRuleSetHash !== currentRuleSetHash) {
        lastOffscreenRuleSetHash = currentRuleSetHash;
        sendToOffscreen({
          type: 'UPDATE_RULES',
          rules: cachedRules,
          ruleSetHash: currentRuleSetHash,
        });
      }
      sendToOffscreen({
        type: 'EVALUATE_LIVE_CAPTION_JOB',
        tabId,
        videoId: msg.videoId,
        timestampSec: msg.timestampSec,
        text: msg.text,
      });
      break;
    }

    case 'WATCH_FRAME': {
      if (!cachedSettings.masterEnabled || !cachedSettings.aiEnabled) return;
      const hasWatchVisualRule = cachedRules.some(
        (r) => r.enabled && r.type === 'filter' && r.surfaces.watch && r.modalities.visual
      );
      if (!hasWatchVisualRule) return;
      if (
        currentModelStatus.state === 'not_downloaded' ||
        currentModelStatus.state === 'error'
      ) {
        return;
      }

      await ensureOffscreenDocument();
      if (lastOffscreenRuleSetHash !== currentRuleSetHash) {
        lastOffscreenRuleSetHash = currentRuleSetHash;
        sendToOffscreen({
          type: 'UPDATE_RULES',
          rules: cachedRules,
          ruleSetHash: currentRuleSetHash,
        });
      }
      sendToOffscreen({
        type: 'EVALUATE_FRAME_JOB',
        tabId,
        videoId: msg.videoId,
        timestampSec: msg.timestampSec,
        frameBase64: msg.frameBase64,
      });
      break;
    }

    case 'RECORD_WATCH_PAUSE': {
      getOrCreateTabStats(tabId).watchPauses++;
      sessionCounters.watchPauses++;
      void incrementPersistedTotals({ watchPauses: 1 });
      void appendActivityLog(
        {
          timestamp: Date.now(),
          videoId: msg.videoId,
          title: msg.title,
          channelName: msg.channelName,
          surface: 'watch',
          action: 'watch_paused',
          ruleId: msg.match.ruleId,
          ruleName: msg.match.ruleName,
          modality: msg.match.modality,
          score: msg.match.score,
        },
        cachedSettings.maxLogEntries
      );
      break;
    }

    case 'DIAGNOSTIC_LOG_BATCH': {
      void persistDiagnosticEntries(msg.entries);
      break;
    }
  }
}

function handleOffscreenMessage(msg: OffscreenToSwMessage): void {
  switch (msg.type) {
    case 'OFFSCREEN_READY': {
      offscreenReady = true;
      swDiag.log('lifecycle', 'info', 'offscreen_ready', 'Offscreen document & worker signaled ready');
      void loadInitialState().then(() => {
        lastOffscreenRuleSetHash = currentRuleSetHash;
        let hasQueuedDownload = false;
        for (let i = pendingOffscreenQueue.length - 1; i >= 0; i--) {
          if (pendingOffscreenQueue[i].type === 'DOWNLOAD_MODEL_PACK') {
            hasQueuedDownload = true;
            pendingOffscreenQueue.splice(i, 1);
          }
        }
        offscreenPort?.postMessage({
          type: 'INIT_ENGINE',
          settings: cachedSettings,
          rules: cachedRules,
          downloadIfMissing: hasQueuedDownload,
        } satisfies SwToOffscreenMessage);
        flushOffscreenQueue();
      });
      break;
    }

    case 'MODEL_STATUS': {
      const prevState = currentModelStatus.state;
      const prevVisionReady = Boolean(currentModelStatus.visionReady);
      const prevBackend = currentModelStatus.activeBackend;
      const prevError = currentModelStatus.error;
      const prevWarning = currentModelStatus.warning;
      currentModelStatus = msg.status;

      if (
        prevState !== msg.status.state ||
        prevVisionReady !== Boolean(msg.status.visionReady) ||
        prevBackend !== msg.status.activeBackend ||
        prevError !== msg.status.error ||
        prevWarning !== msg.status.warning
      ) {
        swDiag.log(
          'model',
          msg.status.state === 'error' ? 'error' : msg.status.warning ? 'warn' : 'info',
          'model_status_changed',
          `Model status: ${msg.status.state} (backend=${msg.status.activeBackend}, vision=${Boolean(msg.status.visionReady)})`,
          {
            modelPack: msg.status.modelPack,
            state: msg.status.state,
            activeBackend: msg.status.activeBackend,
            webgpuAvailable: msg.status.webgpuAvailable,
            visionReady: Boolean(msg.status.visionReady),
            downloadProgress: msg.status.downloadProgress,
            warning: msg.status.warning ?? null,
            error: msg.status.error ?? null,
          }
        );
      }
      // When Smart AI (or Vision AI) finishes loading/downloading, automatically re-evaluate open YouTube tabs
      // so videos previously scanned in keyword-only or text-only mode get full semantic + visual matching!
      if (
        msg.status.state === 'ready' &&
        (prevState !== 'ready' || (!prevVisionReady && Boolean(msg.status.visionReady))) &&
        cachedSettings.masterEnabled
      ) {
        resetAllTabStats();
        broadcastToAllTabs({
          type: 'RULES_OR_SETTINGS_UPDATED',
          rules: cachedRules,
          settings: cachedSettings,
          ruleSetHash: currentRuleSetHash,
        });
      }
      break;
    }

    case 'VIDEO_RESULT': {
      const { tabId, result } = msg;
      sendToTab(tabId, { type: 'VIDEO_EVALUATED', result });

      if (result.ruleSetHash && currentRuleSetHash && result.ruleSetHash !== currentRuleSetHash) {
        break;
      }

      const tabStat = getOrCreateTabStats(tabId);
      tabStat.scannedIds.add(result.videoId);
      if (result.topFilter) {
        tabStat.blockedIds.add(result.videoId);
      } else {
        tabStat.blockedIds.delete(result.videoId);
      }
      if (result.topHighlighter) {
        tabStat.highlightedIds.add(result.videoId);
      } else {
        tabStat.highlightedIds.delete(result.videoId);
      }
      tabStat.inferences++;
      tabStat.inferenceMsTotal += result.inferenceMs;
      if (result.fromCache) tabStat.cacheHits++;

      totalInferences++;
      totalInferenceMs += result.inferenceMs;
      if (result.fromCache) totalCacheHits++;

      const scanKey = `${tabId}:${result.videoId}:${result.ruleSetHash}:scan`;
      let scannedDelta = 0;
      let blockedDelta = 0;
      let highlightedDelta = 0;

      if (!loggedSessionEvents.has(scanKey)) {
        loggedSessionEvents.add(scanKey);
        sessionCounters.videosScanned++;
        scannedDelta = 1;
      }

      const meta = videoMetaIndex.get(result.videoId);
      const title = meta?.title ?? result.videoId;
      const channelName = meta?.channelName ?? '';

      if (result.topFilter) {
        const blockKey = `${tabId}:${result.videoId}:${result.ruleSetHash}:blocked:${result.topFilter.ruleId}`;
        if (!loggedSessionEvents.has(blockKey)) {
          loggedSessionEvents.add(blockKey);
          sessionCounters.videosBlocked++;
          blockedDelta = 1;
          void appendActivityLog(
            {
              timestamp: Date.now(),
              videoId: result.videoId,
              title,
              channelName,
              surface: result.surface,
              action: 'blocked',
              ruleId: result.topFilter.ruleId,
              ruleName: result.topFilter.ruleName,
              modality: result.topFilter.modality,
              score: result.topFilter.score,
            },
            cachedSettings.maxLogEntries
          );
        }
      }
      if (result.topHighlighter) {
        const hlKey = `${tabId}:${result.videoId}:${result.ruleSetHash}:highlighted:${result.topHighlighter.ruleId}`;
        if (!loggedSessionEvents.has(hlKey)) {
          loggedSessionEvents.add(hlKey);
          sessionCounters.videosHighlighted++;
          highlightedDelta = 1;
          void appendActivityLog(
            {
              timestamp: Date.now(),
              videoId: result.videoId,
              title,
              channelName,
              surface: result.surface,
              action: 'highlighted',
              ruleId: result.topHighlighter.ruleId,
              ruleName: result.topHighlighter.ruleName,
              modality: result.topHighlighter.modality,
              score: result.topHighlighter.score,
            },
            cachedSettings.maxLogEntries
          );
        }
      }

      if (scannedDelta > 0 || blockedDelta > 0 || highlightedDelta > 0) {
        void incrementPersistedTotals({
          videosScanned: scannedDelta,
          videosBlocked: blockedDelta,
          videosHighlighted: highlightedDelta,
        });
      }

      if (loggedSessionEvents.size > 4000) {
        loggedSessionEvents.clear();
      }
      break;
    }

    case 'CAPTIONS_RESULT': {
      sendToTab(msg.tabId, {
        type: 'WATCH_CAPTION_MATCHES',
        videoId: msg.videoId,
        matches: msg.matches,
      });
      break;
    }

    case 'FRAME_RESULT': {
      totalInferences++;
      totalInferenceMs += msg.inferenceMs;
      sendToTab(msg.tabId, {
        type: 'WATCH_FRAME_MATCH',
        videoId: msg.videoId,
        timestampSec: msg.timestampSec,
        match: msg.match,
      });
      break;
    }

    case 'TEST_RULE_RESULT': {
      const resolver = pendingRuleTests.get(msg.requestId);
      if (resolver) {
        pendingRuleTests.delete(msg.requestId);
        resolver(msg);
      }
      break;
    }

    case 'DIAGNOSTIC_LOG_BATCH': {
      void persistDiagnosticEntries(msg.entries);
      break;
    }
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === PORT_NAMES.OFFSCREEN) {
    offscreenPort = port;
    offscreenReady = false;
    swDiag.log('lifecycle', 'info', 'offscreen_connected', 'Offscreen document connected to SW');
    port.onMessage.addListener((msg: OffscreenToSwMessage) => {
      handleOffscreenMessage(msg);
    });
    port.onDisconnect.addListener(() => {
      if (offscreenPort === port) {
        offscreenPort = null;
        offscreenReady = false;
        lastOffscreenRuleSetHash = '';
        swDiag.log('lifecycle', 'warn', 'offscreen_disconnected', 'Offscreen document disconnected from SW');
      }
    });
    return;
  }

  if (port.name === PORT_NAMES.CONTENT) {
    const tabId = port.sender?.tab?.id;
    if (typeof tabId !== 'number') return;

    contentPorts.set(tabId, port);
    resetTabStats(tabId);
    void loadInitialState().then(() => {
      sendToTab(tabId, {
        type: 'RULES_OR_SETTINGS_UPDATED',
        rules: cachedRules,
        settings: cachedSettings,
        ruleSetHash: currentRuleSetHash,
      });
    });

    port.onMessage.addListener((msg: ContentToSwMessage) => {
      void handleContentMessage(tabId, msg);
    });
    port.onDisconnect.addListener(() => {
      if (contentPorts.get(tabId) === port) {
        contentPorts.delete(tabId);
        tabPageStats.delete(tabId);
        clearTabSessionLogKeys(tabId);
        activeWatchContexts.delete(tabId);
        sendToOffscreen({ type: 'CANCEL_TAB_JOBS', tabId });
      }
    });
  }
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;
  let rulesChanged = false;
  let anySettingsChanged = false;
  let modelSettingsChanged = false;
  let masterToggled = false;

  if (changes[STORAGE_KEYS.RULES]) {
    cachedRules = (changes[STORAGE_KEYS.RULES].newValue as Rule[]) ?? [];
    currentRuleSetHash = computeRuleSetHash(cachedRules);
    rulesChanged = true;
  }
  if (changes[STORAGE_KEYS.SETTINGS]) {
    const prevPack = cachedSettings.modelPack;
    const prevBackend = cachedSettings.backendPreference;
    const prevAi = cachedSettings.aiEnabled;
    const prevMaster = cachedSettings.masterEnabled;
    const prevDiag = cachedSettings.diagnosticLoggingEnabled;
    cachedSettings = {
      ...DEFAULT_SETTINGS,
      ...((changes[STORAGE_KEYS.SETTINGS].newValue as Partial<ExtensionSettings>) ?? {}),
    };
    swDiag.setEnabled(cachedSettings.diagnosticLoggingEnabled ?? true);
    anySettingsChanged = true;
    masterToggled = cachedSettings.masterEnabled !== prevMaster;
    modelSettingsChanged =
      cachedSettings.modelPack !== prevPack ||
      cachedSettings.backendPreference !== prevBackend ||
      cachedSettings.aiEnabled !== prevAi ||
      cachedSettings.diagnosticLoggingEnabled !== prevDiag;
    swDiag.log('settings', 'info', 'settings_updated', 'Extension settings updated', {
      masterEnabled: cachedSettings.masterEnabled,
      aiEnabled: cachedSettings.aiEnabled,
      modelPack: cachedSettings.modelPack,
      backendPreference: cachedSettings.backendPreference,
      diagnosticLoggingEnabled: cachedSettings.diagnosticLoggingEnabled,
      watchSampleFps: cachedSettings.watchSampleFps,
    });
  }

  if (rulesChanged || anySettingsChanged) {
    // Reset per-tab counters when rules or masterEnabled change so counts recount cleanly
    if (rulesChanged || masterToggled) {
      resetAllTabStats();
    }
    // Always sync Offscreen worker BEFORE telling tabs to re-evaluate!
    if (rulesChanged) {
      lastOffscreenRuleSetHash = currentRuleSetHash;
      sendToOffscreen({ type: 'CANCEL_ALL_VIDEO_JOBS' });
      sendToOffscreen({
        type: 'UPDATE_RULES',
        rules: cachedRules,
        ruleSetHash: currentRuleSetHash,
      });
    }
    if (modelSettingsChanged) {
      sendToOffscreen({
        type: 'UPDATE_SETTINGS',
        settings: cachedSettings,
      });
    }
    broadcastToAllTabs({
      type: 'RULES_OR_SETTINGS_UPDATED',
      rules: cachedRules,
      settings: cachedSettings,
      ruleSetHash: currentRuleSetHash,
    });
  }
});

async function getActiveTabId(): Promise<number | null> {
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (activeTab?.id !== undefined) {
      return activeTab.id;
    }
  } catch {
    // Fallback if tabs query unavailable
  }
  return null;
}

async function getActiveTabWatchContext(activeTabId: number | null): Promise<WatchContext | null> {
  if (activeTabId !== null && activeWatchContexts.has(activeTabId)) {
    return activeWatchContexts.get(activeTabId) ?? null;
  }
  const values = [...activeWatchContexts.values()];
  return values.length > 0 ? values[values.length - 1] : null;
}

chrome.runtime.onMessage.addListener(
  (msg: UiRequestMessage, _sender, sendResponse: (response: unknown) => void) => {
    void (async () => {
      try {
        await loadInitialState();
        switch (msg.type) {
        case 'UI_GET_SNAPSHOT': {
          const [freshRules, freshSettings, cacheStats, activeTabId] = await Promise.all([
            getRules(),
            getSettings(),
            getCacheStats(),
            getActiveTabId(),
          ]);
          cachedRules = freshRules;
          cachedSettings = freshSettings;
          currentRuleSetHash = computeRuleSetHash(freshRules);

          const activeWatchContext = await getActiveTabWatchContext(activeTabId);
          const pageStats = activeTabId !== null ? buildTabStatsSnapshot(activeTabId) : null;

          await ensureOffscreenDocument();
          sendToOffscreen({ type: 'GET_STATUS' });
          const response: UiSnapshotResponse = {
            rules: freshRules,
            settings: freshSettings,
            stats: buildSessionStats(),
            pageStats,
            modelStatus: currentModelStatus,
            cacheStats,
            activeWatchContext,
          };
          sendResponse(response);
          break;
        }

        case 'UI_GET_LOGS': {
          const logs = await getActivityLogs(msg.limit ?? 200);
          sendResponse({ logs } satisfies UiLogsResponse);
          break;
        }

        case 'UI_CLEAR_LOGS': {
          await Promise.all([clearActivityLogs(), resetPersistedTotals()]);
          sessionCounters.videosScanned = 0;
          sessionCounters.videosBlocked = 0;
          sessionCounters.videosHighlighted = 0;
          sessionCounters.watchPauses = 0;
          totalInferences = 0;
          totalInferenceMs = 0;
          totalCacheHits = 0;
          loggedSessionEvents.clear();
          sendResponse({ ok: true });
          break;
        }

        case 'UI_GET_DIAGNOSTIC_LOGS': {
          swDiag.flush();
          const [logs, cacheStats] = await Promise.all([
            getDiagnosticLogs(msg.limit ?? 500),
            getCacheStats(),
          ]);
          sendResponse({
            logs,
            totalCount: cacheStats.diagnosticLogEntries ?? logs.length,
          } satisfies UiDiagnosticLogsResponse);
          break;
        }

        case 'UI_CLEAR_DIAGNOSTIC_LOGS': {
          swDiag.flush();
          await clearDiagnosticLogs();
          sendResponse({ ok: true });
          break;
        }

        case 'UI_EXPORT_DIAGNOSTICS': {
          swDiag.flush();
          const [rules, settings, cacheStats, recentActivity, events, transformersCache] =
            await Promise.all([
              getRules(),
              getSettings(),
              getCacheStats(),
              getActivityLogs(300),
              getDiagnosticLogs(cachedSettings.maxDiagnosticEntries ?? 4000),
              inspectTransformersCache(),
            ]);

          const manifest = chrome.runtime.getManifest?.();
          const clientEnv = msg.clientEnvironment;
          const bundle = buildDiagnosticExportBundle({
            redactionMode: msg.redactionMode,
            rules,
            recentActivity,
            eventsNewestFirst: events,
            environment: {
              extensionName: manifest?.name ?? 'YoutubeOne',
              extensionVersion: manifest?.version ?? '0.1.0',
              buildMode: __BUILD_MODE__,
              userAgent: clientEnv?.userAgent ?? navigator.userAgent ?? 'unknown',
              platform:
                clientEnv?.platform ??
                (navigator as Navigator & { platform?: string }).platform ??
                'unknown',
              language: clientEnv?.language ?? navigator.language ?? 'unknown',
              hardwareConcurrency:
                clientEnv?.hardwareConcurrency ?? navigator.hardwareConcurrency ?? null,
              deviceMemoryGb: clientEnv?.deviceMemoryGb ?? null,
              crossOriginIsolated:
                typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated,
              webgpu: {
                available: clientEnv?.webgpuAvailable ?? currentModelStatus.webgpuAvailable,
                hasShaderF16: clientEnv?.hasShaderF16,
                adapterInfo: clientEnv?.adapterInfo,
              },
              modelStatus: currentModelStatus,
              settings,
              cacheStats,
              transformersCache,
            },
          });

          sendResponse({
            filename: buildDiagnosticExportFilename(msg.redactionMode),
            bundle,
          } satisfies UiExportDiagnosticsResponse);
          break;
        }

        case 'UI_CLEAR_EMBEDDINGS': {
          await clearEmbeddingCache();
          sendToOffscreen({ type: 'CLEAR_EMBEDDING_CACHE' });
          sendResponse({ ok: true });
          break;
        }

        case 'UI_DOWNLOAD_MODELS': {
          // Update cachedSettings BEFORE saveSettings() so chrome.storage.onChanged
          // does not fire a competing UPDATE_SETTINGS -> initEngine(false) call.
          cachedSettings = {
            ...cachedSettings,
            modelPack: msg.modelPack,
            aiEnabled: true,
          };
          const nextSettings = await saveSettings({
            modelPack: msg.modelPack,
            aiEnabled: true,
          });
          cachedSettings = nextSettings;
          currentModelStatus = {
            ...currentModelStatus,
            state: 'downloading',
            modelPack: msg.modelPack,
            modelId: getModelPack(msg.modelPack).repoId,
            downloadProgress: 1,
            downloadFile: 'Starting Smart AI setup...',
            error: undefined,
          };
          await ensureOffscreenDocument();
          sendToOffscreen({ type: 'DOWNLOAD_MODEL_PACK', modelPack: msg.modelPack });
          sendResponse({ ok: true });
          break;
        }

        case 'UI_CLEAR_MODEL_CACHE': {
          await ensureOffscreenDocument();
          sendToOffscreen({ type: 'CLEAR_MODEL_CACHE' });
          sendResponse({ ok: true });
          break;
        }

        case 'UI_TEST_RULE': {
          await ensureOffscreenDocument();
          const requestId = crypto.randomUUID();

          let sampleText = msg.sampleText;
          let sampleTitle: string | undefined;
          let sampleChannel: string | undefined;
          let sampleDescription: string | undefined;
          let sampleTags: string[] | undefined;
          let sampleImageBase64 = msg.sampleImageBase64;
          let rawCaptionPayload: string | undefined;
          let captionFormat: 'json3' | 'xml' | undefined;
          let captionCues: CaptionCue[] | undefined;
          let videoMeta:
            | {
                videoId: string;
                title: string;
                channelName: string;
                thumbnailUrl: string;
                captionLanguage?: string;
                descriptionPreview?: string;
                tagsCount?: number;
              }
            | undefined;

          if (msg.sampleUrl && msg.sampleUrl.trim()) {
            const includeCaptions =
              msg.rule.type === 'filter' &&
              msg.rule.surfaces.watch &&
              msg.rule.modalities.captions;
            const fetched = await fetchYouTubeVideoBundle(msg.sampleUrl.trim(), {
              includeCaptions,
            });
            if ('error' in fetched) {
              const errResp: TestRuleResultPayload = {
                type: 'TEST_RULE_RESULT',
                requestId,
                match: null,
                textScore: 0,
                titleScore: null,
                channelScore: null,
                descriptionScore: null,
                imageScore: null,
                captionsScore: null,
                captionsAvailable: false,
                error: fetched.error,
                inferenceMs: 0,
              };
              sendResponse(errResp);
              break;
            }
            sampleTitle = fetched.title;
            sampleChannel = fetched.channelName;
            sampleDescription = fetched.description;
            sampleTags = fetched.tags;
            sampleText = [fetched.title, fetched.channelName].filter(Boolean).join(' — ');
            sampleImageBase64 = fetched.thumbnailBase64 ?? sampleImageBase64;
            rawCaptionPayload = fetched.rawCaptionPayload;
            captionFormat = fetched.captionFormat;
            captionCues = fetched.captionCues;
            videoMeta = {
              videoId: fetched.videoId,
              title: fetched.title,
              channelName: fetched.channelName,
              thumbnailUrl: fetched.thumbnailUrl,
              captionLanguage: fetched.captionLanguage,
              descriptionPreview: fetched.description
                ? fetched.description.replace(/\s+/g, ' ').slice(0, 140)
                : undefined,
              tagsCount: fetched.tags?.length ?? 0,
            };
          }

          const resultPromise = new Promise<TestRuleResultPayload>((resolve) => {
            pendingRuleTests.set(requestId, resolve);
            setTimeout(() => {
              if (pendingRuleTests.has(requestId)) {
                pendingRuleTests.delete(requestId);
                resolve({
                  type: 'TEST_RULE_RESULT',
                  requestId,
                  match: null,
                  textScore: 0,
                  titleScore: null,
                  channelScore: null,
                  descriptionScore: null,
                  imageScore: null,
                  captionsScore: null,
                  videoMeta,
                  error: 'Evaluation timed out — ensure Smart AI finished loading.',
                  inferenceMs: 0,
                });
              }
            }, 45000);
          });
          sendToOffscreen({
            type: 'TEST_RULE_PREVIEW',
            requestId,
            rule: msg.rule,
            sampleText,
            sampleTitle,
            sampleChannel,
            sampleDescription,
            sampleTags,
            sampleImageBase64,
            rawCaptionPayload,
            captionFormat,
            captionCues,
            videoMeta,
          });
          const result = await resultPromise;
          sendResponse(result);
          break;
        }

          default:
            sendResponse({ error: `Unknown message: ${(msg as { type?: string }).type ?? 'invalid'}` });
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        swDiag.log('lifecycle', 'error', 'ui_message_handler_error', `UI message "${msg.type}" failed: ${errMsg}`, {
          messageType: msg.type,
          error: err instanceof Error ? err : errMsg,
        });
        sendResponse({ error: errMsg });
      }
    })();
    return true;
  }
);

chrome.runtime.onInstalled.addListener((details) => {
  void ensureYouTubeInnertubeHeaderRule();
  swDiag.log('lifecycle', 'info', 'sw_installed', `Extension installed/updated (${details.reason})`, {
    reason: details.reason,
    previousVersion: details.previousVersion ?? null,
  });
  void loadInitialState().then(() => ensureOffscreenDocument());
});

chrome.runtime.onStartup.addListener(() => {
  void ensureYouTubeInnertubeHeaderRule();
  swDiag.log('lifecycle', 'info', 'sw_startup', 'Browser started; booting service worker');
  void loadInitialState().then(() => ensureOffscreenDocument());
});
