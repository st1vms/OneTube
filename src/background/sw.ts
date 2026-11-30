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
  type UiClearModelCacheResponse,
  type UiDiagnosticLogsResponse,
  type UiExportDiagnosticsResponse,
  type UiLogsResponse,
  type UiRequestMessage,
  type UiSnapshotResponse,
} from '../shared/messages';
import { detectCachedPacksFromUrls, getModelPack } from '../shared/model-catalog';
import {
  computeRuleSetHash,
  getPersistedTotals,
  getRules,
  getSettings,
  incrementPersistedTotals,
  normalizeRules,
  resetPersistedTotals,
  saveSettings,
  STORAGE_KEYS,
} from '../shared/storage';
import {
  DEFAULT_SETTINGS,
  SHORTS_AD_RULE_ID,
  SHORTS_AD_RULE_NAME,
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
  fetchVideoMetadataForCard,
  fetchWatchCaptionsFallback,
  fetchYouTubeVideoBundle,
  setFetcherDiagnosticLogger,
  type CardVideoMetadata,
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
const tabNavGeneration = new Map<number, number>();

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
const pendingModelCacheClears = new Map<string, (result: UiClearModelCacheResponse) => void>();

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
  urls: string[];
}> {
  if (typeof caches === 'undefined') {
    return { fileCount: 0, totalBytes: 0, files: [], urls: [] };
  }
  try {
    const exists = await caches.has('transformers-cache');
    if (!exists) {
      return { fileCount: 0, totalBytes: 0, files: [], urls: [] };
    }
    const cache = await caches.open('transformers-cache');
    const keys = await cache.keys();
    const files: DiagnosticCacheInventoryItem[] = [];
    const urls: string[] = [];
    let totalBytes = 0;
    for (const req of keys) {
      urls.push(req.url);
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
    return { fileCount: files.length, totalBytes, files, urls };
  } catch {
    return { fileCount: 0, totalBytes: 0, files: [], urls: [] };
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
    currentModelStatus.state === 'deleting' ||
    currentModelStatus.state === 'error'
  ) {
    return false;
  }
  const pack = getModelPack(cachedSettings.modelPack);
  if (!pack.supportsVision) return false;
  return cachedRules.some((r) => r.enabled && r.surfaces[surface] && r.modalities.visual);
}

function needsDescriptionForSurface(surface: VideoCardInput['surface']): boolean {
  return cachedRules.some(
    (r) => r.enabled && r.surfaces[surface] && r.modalities.description !== false
  );
}

function mergeCardMetadata(video: VideoCardInput, meta: CardVideoMetadata): VideoCardInput {
  const mergedTags: string[] = [];
  const seenTags = new Set<string>();
  for (const tag of [...(video.tags ?? []), ...meta.tags]) {
    const clean = tag.trim();
    if (!clean) continue;
    const key = clean.toLocaleLowerCase();
    if (!seenTags.has(key)) {
      seenTags.add(key);
      mergedTags.push(clean);
    }
  }

  const descParts: string[] = [];
  // For Mix / Playlist cards (or shortened card titles), include the seed track's title & artist
  // inside description so rules matching the song/artist/genre catch the Mix card cleanly!
  const normCardTitle = video.title.trim().toLocaleLowerCase();
  const normMetaTitle = meta.title.trim().toLocaleLowerCase();
  if (meta.title && normMetaTitle !== normCardTitle && !normCardTitle.includes(normMetaTitle)) {
    descParts.push(meta.channelName ? `${meta.title} — ${meta.channelName}` : meta.title);
  }
  if (meta.description) {
    descParts.push(meta.description);
  } else if (video.description) {
    descParts.push(video.description);
  }

  return {
    ...video,
    channelName: video.channelName || meta.channelName,
    description: descParts.join('\n') || video.description,
    tags: mergedTags.length > 0 ? mergedTags : video.tags,
    category: meta.category ?? video.category,
    isLive: Boolean(video.isLive || meta.isLive) || undefined,
  };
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
      tabNavGeneration.set(tabId, (tabNavGeneration.get(tabId) ?? 0) + 1);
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

      // Pass 2 (Background visual + YouTube description/tags/category enrichment):
      // Fetch thumbnails & lightweight cached player metadata concurrently so Mix, music,
      // and live cards match consistently with Live Rule Sandbox without delaying Pass 1!
      const navGen = tabNavGeneration.get(tabId) ?? 0;
      const pass2Items = msg.videos
        .map((video) => {
          const fetchVid =
            video.seedVideoId || (/^[a-zA-Z0-9_-]{11}$/.test(video.videoId) ? video.videoId : null);
          const needVisual = needsVisualForSurface(video.surface);
          // Feed & Sidebar DOM cards never expose YouTube's authoritative microformat category (e.g. "Music")
          // or hidden video tags — even when a /results snippet has a #hashtag or Mix/Live badge!
          // Always enrich feed/sidebar cards (cached 30 min in RAM); only skip watch/shorts that already hydrated full metadata.
          const hasAuthoritativeMeta =
            (video.surface === 'watch' || video.surface === 'shorts') &&
            Boolean(
              video.tags &&
                video.tags.length > 0 &&
                video.description &&
                video.description.length >= 120
            );
          const needDesc = Boolean(
            fetchVid && needsDescriptionForSurface(video.surface) && !hasAuthoritativeMeta
          );
          return { video, fetchVid, needVisual, needDesc };
        })
        .filter((item) => item.needVisual || item.needDesc);

      if (pass2Items.length > 0) {
        // Stream Pass 2 results through a bounded worker pool so each card highlights immediately
        // when its metadata & thumbnail resolve (no head-of-line blocking if one card uses watch fallback).
        const CONCURRENCY = 4;
        let nextIndex = 0;
        const isStale = () =>
          currentRuleSetHash !== jobHash ||
          (tabNavGeneration.get(tabId) ?? 0) !== navGen ||
          !contentPorts.has(tabId);

        const worker = async () => {
          while (nextIndex < pass2Items.length) {
            if (isStale()) return;
            const item = pass2Items[nextIndex++];
            const [thumb, meta] = await Promise.all([
              item.needVisual
                ? fetchThumbnailAsBase64(item.video.thumbnailUrl, item.fetchVid ?? undefined)
                : Promise.resolve(undefined),
              item.needDesc && item.fetchVid
                ? fetchVideoMetadataForCard(item.fetchVid)
                : Promise.resolve(null),
            ]);
            if (isStale()) return;
            if (meta && (meta.description || meta.tags.length > 0 || meta.title || meta.category)) {
              const enriched = mergeCardMetadata(item.video, meta);
              sendToOffscreen({
                type: 'EVALUATE_VIDEO_JOB',
                tabId,
                ruleSetHash: jobHash,
                video: { ...enriched, priority: item.video.priority + 5 },
                thumbnailBase64: thumb,
              });
            } else if (thumb) {
              sendToOffscreen({
                type: 'EVALUATE_VIDEO_VISUAL_JOB',
                tabId,
                ruleSetHash: jobHash,
                video: item.video,
                thumbnailBase64: thumb,
              });
            }
          }
        };

        await Promise.all(
          Array.from({ length: Math.min(CONCURRENCY, pass2Items.length) }, () => worker())
        );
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
        currentModelStatus.state === 'deleting' ||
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

    case 'RECORD_SHORTS_AD_BLOCKED': {
      if (!cachedSettings.masterEnabled || !cachedSettings.hideShortsAds) break;
      const adKey = `${tabId}:${msg.videoId}:${SHORTS_AD_RULE_ID}`;
      if (loggedSessionEvents.has(adKey)) break;
      loggedSessionEvents.add(adKey);
      const tabStat = getOrCreateTabStats(tabId);
      tabStat.scannedIds.add(msg.videoId);
      tabStat.blockedIds.add(msg.videoId);
      sessionCounters.videosScanned++;
      sessionCounters.videosBlocked++;
      void incrementPersistedTotals({ videosScanned: 1, videosBlocked: 1 });
      void appendActivityLog(
        {
          timestamp: Date.now(),
          videoId: msg.videoId,
          title: msg.title || 'Sponsored Short',
          channelName: msg.channelName || 'Sponsored',
          surface: 'shorts',
          action: 'blocked',
          ruleId: SHORTS_AD_RULE_ID,
          ruleName: SHORTS_AD_RULE_NAME,
          modality: 'shorts_ad',
          score: 1,
        },
        cachedSettings.maxLogEntries
      );
      if (loggedSessionEvents.size > 4000) {
        loggedSessionEvents.clear();
      }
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
      swDiag.log('lifecycle', 'info', 'offscreen_ready', 'Offscreen document & worker signaled ready');
      // Keep offscreenReady = false until INIT_ENGINE is posted AND pendingOffscreenQueue is drained,
      // so new EVALUATE_VIDEO_JOB messages can NEVER jump ahead of INIT_ENGINE or get cancelled by a
      // queued CANCEL_ALL_VIDEO_JOBS!
      void loadInitialState().then(() => {
        if (!offscreenPort) return;
        lastOffscreenRuleSetHash = currentRuleSetHash;
        let hasQueuedDownload = false;
        for (let i = pendingOffscreenQueue.length - 1; i >= 0; i--) {
          const queued = pendingOffscreenQueue[i];
          if (queued.type === 'DOWNLOAD_MODEL_PACK') {
            hasQueuedDownload = true;
            pendingOffscreenQueue.splice(i, 1);
          } else if (
            // INIT_ENGINE already pushes the latest rules & settings to a fresh worker;
            // drop redundant pre-boot cancels/rule-syncs and stale-hash video jobs!
            queued.type === 'CANCEL_ALL_VIDEO_JOBS' ||
            queued.type === 'UPDATE_RULES' ||
            queued.type === 'UPDATE_SETTINGS' ||
            ((queued.type === 'EVALUATE_VIDEO_JOB' ||
              queued.type === 'EVALUATE_VIDEO_VISUAL_JOB') &&
              queued.ruleSetHash &&
              currentRuleSetHash &&
              queued.ruleSetHash !== currentRuleSetHash)
          ) {
            pendingOffscreenQueue.splice(i, 1);
          }
        }
        offscreenPort.postMessage({
          type: 'INIT_ENGINE',
          settings: cachedSettings,
          rules: cachedRules,
          downloadIfMissing: hasQueuedDownload,
        } satisfies SwToOffscreenMessage);
        offscreenReady = true;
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

    case 'MODEL_CACHE_CLEARED': {
      if (msg.requestId) {
        const resolver = pendingModelCacheClears.get(msg.requestId);
        if (resolver) {
          pendingModelCacheClears.delete(msg.requestId);
          resolver({
            ok: !msg.error,
            deletedFiles: msg.deletedFiles,
            freedBytes: msg.freedBytes,
            error: msg.error,
          });
        }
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
        tabNavGeneration.delete(tabId);
        clearTabSessionLogKeys(tabId);
        activeWatchContexts.delete(tabId);
        sendToOffscreen({ type: 'CANCEL_TAB_JOBS', tabId });
      }
    });
  }
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;
  if (!changes[STORAGE_KEYS.RULES] && !changes[STORAGE_KEYS.SETTINGS]) return;

  void (async () => {
    await loadInitialState();

    let rulesChanged = false;
    let anySettingsChanged = false;
    let modelSettingsChanged = false;
    let masterToggled = false;

    if (changes[STORAGE_KEYS.RULES]) {
      cachedRules = normalizeRules(changes[STORAGE_KEYS.RULES].newValue);
      currentRuleSetHash = computeRuleSetHash(cachedRules);
      rulesChanged = true;
    }
    if (changes[STORAGE_KEYS.SETTINGS]) {
      const prevPack = cachedSettings.modelPack;
      const prevBackend = cachedSettings.backendPreference;
      const prevAi = cachedSettings.aiEnabled;
      const prevMaster = cachedSettings.masterEnabled;
      const prevHideShortsAds = cachedSettings.hideShortsAds;
      const prevDiag = cachedSettings.diagnosticLoggingEnabled;
      cachedSettings = {
        ...DEFAULT_SETTINGS,
        ...((changes[STORAGE_KEYS.SETTINGS].newValue as Partial<ExtensionSettings>) ?? {}),
      };
      swDiag.setEnabled(cachedSettings.diagnosticLoggingEnabled ?? true);
      anySettingsChanged = true;
      masterToggled =
        cachedSettings.masterEnabled !== prevMaster ||
        cachedSettings.hideShortsAds !== prevHideShortsAds;
      modelSettingsChanged =
        cachedSettings.modelPack !== prevPack ||
        cachedSettings.backendPreference !== prevBackend ||
        cachedSettings.aiEnabled !== prevAi ||
        cachedSettings.diagnosticLoggingEnabled !== prevDiag;
      swDiag.log('settings', 'info', 'settings_updated', 'Extension settings updated', {
        masterEnabled: cachedSettings.masterEnabled,
        hideShortsAds: cachedSettings.hideShortsAds,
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
        if (offscreenPort && offscreenReady) {
          lastOffscreenRuleSetHash = currentRuleSetHash;
          sendToOffscreen({ type: 'CANCEL_ALL_VIDEO_JOBS' });
          sendToOffscreen({
            type: 'UPDATE_RULES',
            rules: cachedRules,
            ruleSetHash: currentRuleSetHash,
          });
        } else {
          // Purge stale queued jobs so a pre-boot queue never cancels newly scheduled jobs
          for (let i = pendingOffscreenQueue.length - 1; i >= 0; i--) {
            const t = pendingOffscreenQueue[i].type;
            if (
              t === 'CANCEL_ALL_VIDEO_JOBS' ||
              t === 'UPDATE_RULES' ||
              t === 'EVALUATE_VIDEO_JOB' ||
              t === 'EVALUATE_VIDEO_VISUAL_JOB'
            ) {
              pendingOffscreenQueue.splice(i, 1);
            }
          }
          lastOffscreenRuleSetHash = '';
          if (cachedRules.some((r) => r.enabled)) {
            void bootOffscreen(false);
          }
        }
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
  })();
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
          const [freshRules, freshSettings, cacheStats, activeTabId, cacheInventory] =
            await Promise.all([
              getRules(),
              getSettings(),
              getCacheStats(),
              getActiveTabId(),
              currentModelStatus.state === 'deleting' || currentModelStatus.state === 'downloading'
                ? Promise.resolve(null)
                : inspectTransformersCache(),
            ]);
          cachedRules = freshRules;
          cachedSettings = freshSettings;
          currentRuleSetHash = computeRuleSetHash(freshRules);

          const activeWatchContext = await getActiveTabWatchContext(activeTabId);
          const pageStats = activeTabId !== null ? buildTabStatsSnapshot(activeTabId) : null;

          await ensureOffscreenDocument();
          if (currentModelStatus.state !== 'deleting') {
            sendToOffscreen({ type: 'GET_STATUS' });
          }

          let enrichedModelStatus = currentModelStatus;
          if (cacheInventory) {
            const cachedPacks =
              currentModelStatus.cachedPacks !== undefined &&
              currentModelStatus.cacheFileCount === cacheInventory.fileCount
                ? currentModelStatus.cachedPacks
                : detectCachedPacksFromUrls(cacheInventory.urls);
            enrichedModelStatus = {
              ...currentModelStatus,
              cachedPacks,
              cacheFileCount: cacheInventory.fileCount,
              cacheTotalBytes: cacheInventory.totalBytes,
            };
          }

          const response: UiSnapshotResponse = {
            rules: freshRules,
            settings: freshSettings,
            stats: buildSessionStats(),
            pageStats,
            modelStatus: enrichedModelStatus,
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
              transformersCache: {
                fileCount: transformersCache.fileCount,
                totalBytes: transformersCache.totalBytes,
                files: transformersCache.files,
              },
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
          const targetPack = getModelPack(msg.modelPack);
          const isBundledPack =
            currentModelStatus.bundledModels.includes(targetPack.textRepoId) &&
            (!targetPack.visionRepoId ||
              currentModelStatus.bundledModels.includes(targetPack.visionRepoId));
          const isAlreadyCached =
            isBundledPack || Boolean(currentModelStatus.cachedPacks?.includes(msg.modelPack));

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
            state: isAlreadyCached ? 'loading' : 'downloading',
            modelPack: msg.modelPack,
            modelId: targetPack.repoId,
            visionReady: false,
            downloadProgress: isAlreadyCached ? 15 : 1,
            downloadFile: isAlreadyCached
              ? `Switching to ${targetPack.label}...`
              : 'Starting Smart AI download...',
            warning: undefined,
            error: undefined,
          };
          await ensureOffscreenDocument();
          sendToOffscreen({ type: 'DOWNLOAD_MODEL_PACK', modelPack: msg.modelPack });
          sendResponse({ ok: true });
          break;
        }

        case 'UI_CLEAR_MODEL_CACHE': {
          const requestId = crypto.randomUUID();
          currentModelStatus = {
            ...currentModelStatus,
            state: 'deleting',
            activeBackend: 'keyword-only',
            visionReady: false,
            downloadProgress: 5,
            downloadFile: 'Preparing to delete downloaded models...',
            warning: undefined,
            error: undefined,
          };

          const clearPromise = new Promise<UiClearModelCacheResponse>((resolve) => {
            const fallbackTimer = setTimeout(async () => {
              if (!pendingModelCacheClears.has(requestId)) return;
              pendingModelCacheClears.delete(requestId);
              // Safety fallback: delete Cache Storage directly in SW if offscreen worker stalled
              let deletedFiles = 0;
              let freedBytes = 0;
              try {
                const inv = await inspectTransformersCache();
                deletedFiles = inv.fileCount;
                freedBytes = inv.totalBytes;
                if (typeof caches !== 'undefined') {
                  await caches.delete('transformers-cache');
                }
              } catch {
                // Ignore fallback error
              }
              currentModelStatus = {
                ...currentModelStatus,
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
              };
              resolve({ ok: true, deletedFiles, freedBytes });
            }, 15000);

            pendingModelCacheClears.set(requestId, (result) => {
              clearTimeout(fallbackTimer);
              resolve(result);
            });
          });

          await ensureOffscreenDocument();
          sendToOffscreen({ type: 'CLEAR_MODEL_CACHE', requestId });
          const clearResult = await clearPromise;
          sendResponse(clearResult);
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
          let sampleCategory: string | undefined;
          let sampleIsLive: boolean | undefined;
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
            sampleCategory = fetched.category;
            sampleIsLive = fetched.isLive;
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
            sampleCategory,
            sampleIsLive,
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
