import {
  appendActivityLog,
  clearActivityLogs,
  clearEmbeddingCache,
  getActivityLogs,
  getCacheStats,
} from '../shared/idb';
import {
  PORT_NAMES,
  type ContentToSwMessage,
  type OffscreenToSwMessage,
  type SwToContentMessage,
  type SwToOffscreenMessage,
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
  STORAGE_KEYS,
} from '../shared/storage';
import {
  DEFAULT_SETTINGS,
  type CaptionCue,
  type CaptionTrackInfo,
  type ExtensionSettings,
  type ModelStatus,
  type Rule,
  type SessionStats,
  type VideoCardInput,
  type WatchContext,
} from '../shared/types';
import { fetchCaptionsPayload, fetchThumbnailAsBase64 } from './fetcher';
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
      currentRuleSetHash = computeRuleSetHash(rules);
      sessionCounters.videosScanned = totals.videosScanned;
      sessionCounters.videosBlocked = totals.videosBlocked;
      sessionCounters.videosHighlighted = totals.videosHighlighted;
      sessionCounters.watchPauses = totals.watchPauses;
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
  if (currentModelStatus.state !== 'ready') return false;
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

  const cached = watchCaptionsCache.get(videoId);
  if (!cached) return;

  if (!cached.cues && !cached.rawPayload && cached.tracks && cached.tracks.length > 0) {
    const fetched = await fetchCaptionsPayload(cached.tracks);
    if (fetched) {
      cached.rawPayload = fetched.rawPayload;
      cached.format = fetched.format;
    }
  }

  if (!cached.cues && !cached.rawPayload) return;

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

      const fetchVisual = msg.videos.length > 0 && needsVisualForSurface(msg.videos[0].surface);
      const CONCURRENCY = 6;
      for (let i = 0; i < msg.videos.length; i += CONCURRENCY) {
        // Abort batch early if rules changed while fetching thumbnails
        if (currentRuleSetHash !== jobHash) return;
        const chunk = msg.videos.slice(i, i + CONCURRENCY);
        const thumbs = await Promise.all(
          chunk.map((v) =>
            fetchVisual && needsVisualForSurface(v.surface)
              ? fetchThumbnailAsBase64(v.thumbnailUrl)
              : Promise.resolve(undefined)
          )
        );
        if (currentRuleSetHash !== jobHash) return;

        for (let j = 0; j < chunk.length; j++) {
          const video = chunk[j];
          videoMetaIndex.set(video.videoId, {
            title: video.title,
            channelName: video.channelName,
          });
          sendToOffscreen({
            type: 'EVALUATE_VIDEO_JOB',
            tabId,
            ruleSetHash: jobHash,
            video,
            thumbnailBase64: thumbs[j],
          });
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
      if (!cachedSettings.masterEnabled) return;
      const hasWatchVisualRule = cachedRules.some(
        (r) => r.enabled && r.type === 'filter' && r.surfaces.watch && r.modalities.visual
      );
      if (!hasWatchVisualRule) return;
      if (currentModelStatus.state !== 'ready') return;

      await ensureOffscreenDocument();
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
  }
}

function handleOffscreenMessage(msg: OffscreenToSwMessage): void {
  switch (msg.type) {
    case 'OFFSCREEN_READY': {
      offscreenReady = true;
      void loadInitialState().then(() => {
        lastOffscreenRuleSetHash = currentRuleSetHash;
        offscreenPort?.postMessage({
          type: 'INIT_ENGINE',
          settings: cachedSettings,
          rules: cachedRules,
          downloadIfMissing: false,
        } satisfies SwToOffscreenMessage);
        flushOffscreenQueue();
      });
      break;
    }

    case 'MODEL_STATUS': {
      currentModelStatus = msg.status;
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
      if (!loggedSessionEvents.has(scanKey)) {
        loggedSessionEvents.add(scanKey);
        sessionCounters.videosScanned++;
        let blockedDelta = 0;
        let highlightedDelta = 0;

        const meta = videoMetaIndex.get(result.videoId);
        const title = meta?.title ?? result.videoId;
        const channelName = meta?.channelName ?? '';

        if (result.topFilter) {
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
        if (result.topHighlighter) {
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

        void incrementPersistedTotals({
          videosScanned: 1,
          videosBlocked: blockedDelta,
          videosHighlighted: highlightedDelta,
        });

        if (loggedSessionEvents.size > 4000) {
          loggedSessionEvents.clear();
        }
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
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === PORT_NAMES.OFFSCREEN) {
    offscreenPort = port;
    offscreenReady = false;
    port.onMessage.addListener((msg: OffscreenToSwMessage) => {
      handleOffscreenMessage(msg);
    });
    port.onDisconnect.addListener(() => {
      if (offscreenPort === port) {
        offscreenPort = null;
        offscreenReady = false;
        lastOffscreenRuleSetHash = '';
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
  let settingsChanged = false;

  if (changes[STORAGE_KEYS.RULES]) {
    cachedRules = (changes[STORAGE_KEYS.RULES].newValue as Rule[]) ?? [];
    currentRuleSetHash = computeRuleSetHash(cachedRules);
    rulesChanged = true;
  }
  if (changes[STORAGE_KEYS.SETTINGS]) {
    cachedSettings = {
      ...DEFAULT_SETTINGS,
      ...((changes[STORAGE_KEYS.SETTINGS].newValue as Partial<ExtensionSettings>) ?? {}),
    };
    settingsChanged = true;
  }

  if (rulesChanged || settingsChanged) {
    // Reset per-tab counters when rules or masterEnabled change so counts recount cleanly
    if (rulesChanged || changes[STORAGE_KEYS.SETTINGS]?.newValue?.masterEnabled !== changes[STORAGE_KEYS.SETTINGS]?.oldValue?.masterEnabled) {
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
    if (settingsChanged) {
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

        case 'UI_CLEAR_EMBEDDINGS': {
          await clearEmbeddingCache();
          sendToOffscreen({ type: 'CLEAR_EMBEDDING_CACHE' });
          sendResponse({ ok: true });
          break;
        }

        case 'UI_DOWNLOAD_MODELS': {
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
          const resultPromise = new Promise<
            Extract<OffscreenToSwMessage, { type: 'TEST_RULE_RESULT' }>
          >((resolve) => {
            pendingRuleTests.set(requestId, resolve);
            setTimeout(() => {
              if (pendingRuleTests.has(requestId)) {
                pendingRuleTests.delete(requestId);
                resolve({
                  type: 'TEST_RULE_RESULT',
                  requestId,
                  match: null,
                  textScore: 0,
                  imageScore: null,
                  inferenceMs: 0,
                });
              }
            }, 15000);
          });
          sendToOffscreen({
            type: 'TEST_RULE_PREVIEW',
            requestId,
            rule: msg.rule,
            sampleText: msg.sampleText,
            sampleImageBase64: msg.sampleImageBase64,
          });
          const result = await resultPromise;
          sendResponse(result);
          break;
        }

        default:
          sendResponse({ error: 'Unknown message' });
      }
    })();
    return true;
  }
);

chrome.runtime.onInstalled.addListener(() => {
  void loadInitialState().then(() => ensureOffscreenDocument());
});

chrome.runtime.onStartup.addListener(() => {
  void loadInitialState().then(() => ensureOffscreenDocument());
});
