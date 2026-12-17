import { isSupportedLocale, resolveLocalePreference, type SupportedLocale } from '../shared/i18n/locales';
import {
  computeEffectiveRuleSetHash,
  getEffectiveRules,
} from '../shared/builtin-rules';
import {
  isRichStructuredInfoCategory,
  mergeStructuredVideoInfo,
} from '../shared/description-utils';
import {
  buildDiagnosticExportBundle,
  buildDiagnosticExportFilename,
  classifyYouTubePageType,
  DiagnosticBuffer,
} from '../shared/diagnostics';
import {
  compareEvalQueueItems,
  mapPass2MetaWorkerPriority,
  mapPass2SecondaryWorkerPriority,
  mergeVisibilityRank,
} from '../shared/eval-priority';
import { hasAcceptedConsent } from '../shared/legal';
import {
  appendActivityLogs,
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
  type TestVideoMeta,
  type UiClassifyKeywordsVisualResponse,
  type UiClearModelCacheResponse,
  type UiDiagnosticLogsResponse,
  type UiExportDiagnosticsResponse,
  type UiLogsResponse,
  type UiRequestMessage,
  type UiSnapshotResponse,
} from '../shared/messages';
import { detectCachedPacksFromUrls, getModelPack } from '../shared/model-catalog';
import {
  formatSandboxTimeoutMessage,
  isSandboxBundleCacheValid,
  resolveSandboxTimeoutMs,
} from '../shared/sandbox';
import {
  getActionIconDescriptor,
  isEvaluationPausedForModelState,
  resolveActionIconMode,
} from '../shared/model-lifecycle';
import {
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
  type DiagnosticRuntimeState,
  type ExtensionSettings,
  type ModelStatus,
  type PageStats,
  type Rule,
  type SessionStats,
  type StructuredVideoInfoItem,
  type VideoCardInput,
  type WatchContext,
} from '../shared/types';
import { APP_VERSION } from '../shared/version';
import { fallbackClassifyKeywordsVisual } from '../shared/visualizability';
import {
  areYouTubeDnrRulesRegistered,
  configureYouTubeRequestLimiter,
  ensureYouTubeInnertubeHeaderRule,
  extractVideoIdFromInput,
  fetchCaptionsPayload,
  fetchCardCaptionsForVideo,
  fetchCardStructuredAttribution,
  fetchThumbnailAsBase64,
  fetchVideoMetadataForCard,
  fetchVideoThumbnailsAsBase64,
  fetchWatchCaptionsFallback,
  fetchYouTubeVideoBundle,
  getCachedCardMetadata,
  getYouTubeRateLimitState,
  isCardTimedtextCooldownActive,
  removeYouTubeDnrRules,
  resetTabNavigationBudget,
  setFetcherDiagnosticLogger,
  setInnertubeClientConfig,
  type CardVideoMetadata,
} from './fetcher';
import {
  ensureOffscreenDocument,
  hasOffscreenDocument,
  recreateOffscreenDocument,
} from './offscreen-manager';
import {
  OFFSCREEN_READY_RECOVERY_MS,
  OFFSCREEN_READY_RETRY_MS,
  WORKER_LIVENESS_INITIAL_DELAY_MS,
  WORKER_PING_RETRY_DELAY_MS,
  WORKER_PING_TIMEOUT_MS,
  decideWorkerPingTimeout,
  decideWorkerPongStall,
} from './offscreen-liveness';

const contentLocaleBundleCache = new Map<SupportedLocale, Record<string, string>>();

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

const contentPorts = new Map<number, Set<chrome.runtime.Port>>();
const tabDisconnectTimers = new Map<number, ReturnType<typeof setTimeout>>();
const activeWatchContexts = new Map<number, WatchContext>();
const videoMetaIndex = new Map<string, { title: string; channelName: string; channelUrl?: string }>();
const loggedSessionEvents = new Set<string>();
const tabPageStats = new Map<number, TabPageStats>();
const tabReportedPageStats = new Map<number, PageStats>();
const tabNavGeneration = new Map<number, number>();
// Tracks per-card Pass 1 / Pass 2A / Pass 2B resolution state so Pass 2 skips redundant metadata &
// CLIP fetches when all active surface rules already matched, bounds in-flight worker visual jobs,
// and prioritizes unmasked viewport cards first.
const settledCardRulesByKey = new Map<string, Set<string>>();
const matchedCardRulesByKey = new Map<string, Set<string>>();
const maskedCardKeys = new Set<string>();
const cardInputSigByKey = new Map<string, string>();
const pass1DispatchedCardKeys = new Set<string>();
const pass1CompletedCardKeys = new Set<string>();
const visualCompletedCardKeys = new Set<string>();
const inFlightVisualJobs = new Map<string, number>();
const captionCompletedCardKeys = new Set<string>();
const inFlightCaptionJobs = new Map<string, number>();
const dispatchedWatchCaptionSigByKey = new Map<string, string>();
const MAX_SETTLED_CARD_TRACK = 2500;
const MAX_IN_FLIGHT_VISUAL_JOBS = 4;
const IN_FLIGHT_VISUAL_TIMEOUT_MS = 45000;
const MAX_IN_FLIGHT_CAPTION_JOBS = 6;
const IN_FLIGHT_CAPTION_TIMEOUT_MS = 45000;

function makeSwCardKey(tabId: number, navGen: number, ruleSetHash: string, videoId: string): string {
  return `${tabId}:${navGen}:${ruleSetHash}:${videoId}`;
}

function updateVideoMetaIndex(
  videoId: string,
  title?: string,
  channelName?: string,
  channelUrl?: string
): void {
  const prev = videoMetaIndex.get(videoId);
  const nextTitle = title?.trim() || prev?.title || '';
  const prevCh = prev?.channelName?.trim() || '';
  const candCh = channelName?.trim() || '';
  const nextChannel =
    /-\s*topic\s*$/i.test(candCh) && !/-\s*topic\s*$/i.test(prevCh)
      ? candCh
      : /-\s*topic\s*$/i.test(prevCh)
        ? prevCh
        : candCh || prevCh;
  const nextChannelUrl =
    channelUrl?.includes('/@')
      ? channelUrl
      : prev?.channelUrl || channelUrl;
  videoMetaIndex.set(videoId, {
    title: nextTitle,
    channelName: nextChannel,
    channelUrl: nextChannelUrl,
  });
}

function removeCardFromPass2VisualQueue(
  tabId: number,
  ruleSetHash: string,
  videoId: string
): void {
  for (let i = pass2VisualQueue.length - 1; i >= 0; i--) {
    const item = pass2VisualQueue[i];
    if (
      item.tabId === tabId &&
      item.video.videoId === videoId &&
      (!ruleSetHash || item.jobHash === ruleSetHash)
    ) {
      pass2VisualQueue.splice(i, 1);
    }
  }
}

function removeCardFromAllPass2Queues(
  tabId: number,
  ruleSetHash: string,
  videoId: string
): void {
  for (const queue of [pass2MetaQueue, pass2AttrQueue, pass2VisualQueue, pass2CaptionQueue]) {
    for (let i = queue.length - 1; i >= 0; i--) {
      const item = queue[i];
      if (
        item.tabId === tabId &&
        item.video.videoId === videoId &&
        (!ruleSetHash || item.jobHash === ruleSetHash)
      ) {
        queue.splice(i, 1);
      }
    }
  }
}

function pruneStaleInFlightVisualJobs(now = Date.now()): void {
  for (const [key, startedAt] of inFlightVisualJobs) {
    if (now - startedAt >= IN_FLIGHT_VISUAL_TIMEOUT_MS) {
      inFlightVisualJobs.delete(key);
    }
  }
}

function removeCardFromPass2CaptionQueue(
  tabId: number,
  ruleSetHash: string,
  videoId: string
): void {
  for (let i = pass2CaptionQueue.length - 1; i >= 0; i--) {
    const item = pass2CaptionQueue[i];
    if (
      item.tabId === tabId &&
      item.video.videoId === videoId &&
      (!ruleSetHash || item.jobHash === ruleSetHash)
    ) {
      pass2CaptionQueue.splice(i, 1);
    }
  }
}

function pruneStaleInFlightCaptionJobs(now = Date.now()): void {
  for (const [key, startedAt] of inFlightCaptionJobs) {
    if (now - startedAt >= IN_FLIGHT_CAPTION_TIMEOUT_MS) {
      inFlightCaptionJobs.delete(key);
    }
  }
}

function recordSwCardResult(
  tabId: number,
  navGen: number,
  result: import('../shared/types').VideoEvaluationResult
): void {
  const key = makeSwCardKey(tabId, navGen, result.ruleSetHash, result.videoId);
  if (pass1CompletedCardKeys.size >= MAX_SETTLED_CARD_TRACK && !pass1CompletedCardKeys.has(key)) {
    pass1CompletedCardKeys.clear();
  }
  pass1CompletedCardKeys.add(key);
  if (result.visualEvaluated) {
    if (visualCompletedCardKeys.size >= MAX_SETTLED_CARD_TRACK && !visualCompletedCardKeys.has(key)) {
      visualCompletedCardKeys.clear();
    }
    visualCompletedCardKeys.add(key);
    inFlightVisualJobs.delete(key);
    removeCardFromPass2VisualQueue(tabId, result.ruleSetHash, result.videoId);
  }
  if (result.topFilter) {
    if (maskedCardKeys.size >= MAX_SETTLED_CARD_TRACK && !maskedCardKeys.has(key)) {
      maskedCardKeys.clear();
    }
    maskedCardKeys.add(key);
    // Stop further Pass 2 background lookups once a Filter rule already hides this card.
    removeCardFromAllPass2Queues(tabId, result.ruleSetHash, result.videoId);
  }
  if (result.allMatches.length === 0) return;
  let matchedSet = matchedCardRulesByKey.get(key);
  if (!matchedSet) {
    if (matchedCardRulesByKey.size >= MAX_SETTLED_CARD_TRACK) {
      const oldest = matchedCardRulesByKey.keys().next().value;
      if (oldest) matchedCardRulesByKey.delete(oldest);
    }
    matchedSet = new Set();
    matchedCardRulesByKey.set(key, matchedSet);
  }
  let set = settledCardRulesByKey.get(key);
  if (!set) {
    if (settledCardRulesByKey.size >= MAX_SETTLED_CARD_TRACK) {
      const oldest = settledCardRulesByKey.keys().next().value;
      if (oldest) settledCardRulesByKey.delete(oldest);
    }
    set = new Set();
    settledCardRulesByKey.set(key, set);
  }
  for (const m of result.allMatches) {
    matchedSet.add(m.ruleId);
    if (m.ruleType === 'filter' || m.score >= 0.9) {
      set.add(m.ruleId);
    }
  }
}

function clearSwCardProgressForTab(tabId: number): void {
  const prefix = `${tabId}:`;
  for (const key of settledCardRulesByKey.keys()) {
    if (key.startsWith(prefix)) settledCardRulesByKey.delete(key);
  }
  for (const key of matchedCardRulesByKey.keys()) {
    if (key.startsWith(prefix)) matchedCardRulesByKey.delete(key);
  }
  for (const key of maskedCardKeys) {
    if (key.startsWith(prefix)) maskedCardKeys.delete(key);
  }
  for (const key of cardInputSigByKey.keys()) {
    if (key.startsWith(prefix)) cardInputSigByKey.delete(key);
  }
  for (const key of pass1DispatchedCardKeys) {
    if (key.startsWith(prefix)) pass1DispatchedCardKeys.delete(key);
  }
  for (const key of pass1CompletedCardKeys) {
    if (key.startsWith(prefix)) pass1CompletedCardKeys.delete(key);
  }
  for (const key of visualCompletedCardKeys) {
    if (key.startsWith(prefix)) visualCompletedCardKeys.delete(key);
  }
  for (const key of inFlightVisualJobs.keys()) {
    if (key.startsWith(prefix)) inFlightVisualJobs.delete(key);
  }
  for (const key of captionCompletedCardKeys) {
    if (key.startsWith(prefix)) captionCompletedCardKeys.delete(key);
  }
  for (const key of inFlightCaptionJobs.keys()) {
    if (key.startsWith(prefix)) inFlightCaptionJobs.delete(key);
  }
  for (const key of dispatchedWatchCaptionSigByKey.keys()) {
    if (key.startsWith(prefix)) dispatchedWatchCaptionSigByKey.delete(key);
  }
  for (const [key, timer] of watchCaptionGraceTimers) {
    if (key.startsWith(prefix)) {
      clearTimeout(timer);
      watchCaptionGraceTimers.delete(key);
    }
  }
}

function clearAllSwCardProgress(): void {
  settledCardRulesByKey.clear();
  matchedCardRulesByKey.clear();
  maskedCardKeys.clear();
  cardInputSigByKey.clear();
  pass1DispatchedCardKeys.clear();
  pass1CompletedCardKeys.clear();
  visualCompletedCardKeys.clear();
  inFlightVisualJobs.clear();
  captionCompletedCardKeys.clear();
  inFlightCaptionJobs.clear();
  dispatchedWatchCaptionSigByKey.clear();
  for (const timer of watchCaptionGraceTimers.values()) {
    clearTimeout(timer);
  }
  watchCaptionGraceTimers.clear();
}

function getEffectiveActiveRules(): Rule[] {
  return getEffectiveRules(cachedRules, cachedSettings);
}

function ruleAppliesToSurface(r: Rule, surface: VideoCardInput['surface']): boolean {
  return r.enabled && r.surfaces[surface] && (surface !== 'watch' || r.type === 'filter');
}

function isSwCardFullySatisfied(
  tabId: number,
  navGen: number,
  ruleSetHash: string,
  videoId: string,
  surface: VideoCardInput['surface']
): boolean {
  const key = makeSwCardKey(tabId, navGen, ruleSetHash, videoId);
  const settled = settledCardRulesByKey.get(key);
  if (!settled || settled.size === 0) return false;
  const surfaceRules = getEffectiveActiveRules().filter((r) => ruleAppliesToSurface(r, surface));
  return surfaceRules.length > 0 && surfaceRules.every((r) => settled.has(r.id));
}

function isSwCardSkipPass2(
  tabId: number,
  navGen: number,
  ruleSetHash: string,
  videoId: string,
  surface: VideoCardInput['surface']
): boolean {
  const key = makeSwCardKey(tabId, navGen, ruleSetHash, videoId);
  if (maskedCardKeys.has(key)) return true;
  return isSwCardFullySatisfied(tabId, navGen, ruleSetHash, videoId, surface);
}

function hasUnsatisfiedCaptionRule(
  tabId: number,
  navGen: number,
  ruleSetHash: string,
  videoId: string,
  surface: VideoCardInput['surface']
): boolean {
  if (surface === 'watch') return false;
  const captionRules = getEffectiveActiveRules().filter(
    (r) => ruleAppliesToSurface(r, surface) && r.modalities.captions
  );
  if (captionRules.length === 0) return false;
  const key = makeSwCardKey(tabId, navGen, ruleSetHash, videoId);
  const matched = matchedCardRulesByKey.get(key);
  if (!matched || matched.size === 0) return true;
  return captionRules.some((r) => !matched.has(r.id));
}

interface CachedWatchCaptions {
  tracks?: CaptionTrackInfo[];
  rawPayload?: string;
  format?: 'json3' | 'xml';
  cues?: CaptionCue[];
}
const watchCaptionsCache = new Map<string, CachedWatchCaptions>();
const watchCaptionFallbackInFlight = new Map<string, Promise<void>>();
const WATCH_PASSIVE_CAPTION_GRACE_MS = 1500;
const watchCaptionGraceTimers = new Map<string, ReturnType<typeof setTimeout>>();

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
  tabReportedPageStats.delete(tabId);
  clearTabSessionLogKeys(tabId);
}

function resetAllTabStats(): void {
  for (const tabId of contentPorts.keys()) {
    tabPageStats.set(tabId, createEmptyTabStats(currentRuleSetHash));
  }
  tabReportedPageStats.clear();
  loggedSessionEvents.clear();
}

let offscreenPort: chrome.runtime.Port | null = null;
let offscreenReady = false;
let offscreenBootInFlight: Promise<void> | null = null;
let offscreenRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
let offscreenRecoveryInFlight = false;
let needsTabReevalAfterRecovery = false;
let lastWorkerActivityAt = Date.now();
let awaitingWorkerResponseSince: number | null = null;
let lastObservedWorkerCompletedJobs = -1;
let lastObservedWorkerProgressAt = Date.now();
let workerLivenessTimer: ReturnType<typeof setTimeout> | null = null;
let workerPingTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
let activeWorkerPingId: string | null = null;
let consecutiveWorkerPingTimeouts = 0;
let offscreenRecoveryRetrySent = false;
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

let lastAppliedActionIconKey = '';
let modelInitSyncPending = false;
let tabsPausedForModelBusy = false;
const initialModelStatusWaiters: Array<() => void> = [];

function syncActionIcon(): void {
  if (typeof chrome === 'undefined' || !chrome.action) return;
  const consented = hasAcceptedConsent(cachedSettings);
  const mode = resolveActionIconMode({
    consentAccepted: consented,
    masterEnabled: cachedSettings.masterEnabled,
    aiEnabled: cachedSettings.aiEnabled,
    modelState: currentModelStatus.state,
  });
  const descriptor = getActionIconDescriptor(mode, currentModelStatus.state, consented);
  const key = `${mode}:${descriptor.title}`;
  if (key === lastAppliedActionIconKey) return;
  lastAppliedActionIconKey = key;
  try {
    void chrome.action.setIcon?.({ path: descriptor.path })?.catch?.((err) => {
      if (lastAppliedActionIconKey === key) {
        lastAppliedActionIconKey = '';
      }
      swDiag.log('lifecycle', 'warn', 'action_icon_update_failed', 'Failed to update toolbar icon', {
        mode,
        error: err instanceof Error ? err.message : String(err),
      });
    });
    void chrome.action.setTitle?.({ title: descriptor.title })?.catch?.(() => {});
  } catch {
    // Ignore action API availability issues in restricted/test contexts
  }
}

function isEvaluationPausedForModelLoad(): boolean {
  return isEvaluationPausedForModelState({
    state: currentModelStatus.state,
    aiEnabled: cachedSettings.aiEnabled,
    initSyncPending: modelInitSyncPending,
  });
}

function resolveInitialModelStatusWaiters(): void {
  if (initialModelStatusWaiters.length === 0) return;
  const waiters = initialModelStatusWaiters.splice(0, initialModelStatusWaiters.length);
  for (const resolve of waiters) {
    resolve();
  }
}

function waitForInitialModelStatus(timeoutMs = 250): Promise<void> {
  if (!cachedSettings.aiEnabled || currentModelStatus.state !== 'uninitialized') {
    return Promise.resolve();
  }
  void bootOffscreen(false);
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const idx = initialModelStatusWaiters.indexOf(finish);
      if (idx !== -1) initialModelStatusWaiters.splice(idx, 1);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    initialModelStatusWaiters.push(finish);
  });
}

function applyModelStatusUpdate(
  nextStatus: ModelStatus,
  opts?: {
    reconnected?: boolean;
    fromWorker?: boolean;
    suppressBroadcast?: boolean;
  }
): void {
  const prevState = currentModelStatus.state;
  const prevVisionReady = Boolean(currentModelStatus.visionReady);
  const prevBackend = currentModelStatus.activeBackend;
  const prevError = currentModelStatus.error;
  const prevWarning = currentModelStatus.warning;
  const prevPausedForModel = isEvaluationPausedForModelLoad();

  if (opts?.fromWorker) {
    modelInitSyncPending = false;
    resolveInitialModelStatusWaiters();
  }

  currentModelStatus = nextStatus;
  syncActionIcon();
  const nextPausedForModel = isEvaluationPausedForModelLoad();

  if (
    nextStatus.state === 'ready' &&
    nextStatus.modelPack !== cachedSettings.modelPack &&
    cachedSettings.aiEnabled
  ) {
    cachedSettings = { ...cachedSettings, modelPack: nextStatus.modelPack };
    void saveSettings({ modelPack: nextStatus.modelPack });
  }

  if (
    prevState !== nextStatus.state ||
    prevVisionReady !== Boolean(nextStatus.visionReady) ||
    prevBackend !== nextStatus.activeBackend ||
    prevError !== nextStatus.error ||
    prevWarning !== nextStatus.warning
  ) {
    swDiag.log(
      'model',
      nextStatus.state === 'error' ? 'error' : nextStatus.warning ? 'warn' : 'info',
      'model_status_changed',
      `Model status: ${nextStatus.state} (backend=${nextStatus.activeBackend}, vision=${Boolean(nextStatus.visionReady)})`,
      {
        modelPack: nextStatus.modelPack,
        state: nextStatus.state,
        activeBackend: nextStatus.activeBackend,
        webgpuAvailable: nextStatus.webgpuAvailable,
        visionReady: Boolean(nextStatus.visionReady),
        downloadProgress: nextStatus.downloadProgress,
        warning: nextStatus.warning ?? null,
        error: nextStatus.error ?? null,
      }
    );
  }

  if (nextPausedForModel) {
    const enteringBusy = !prevPausedForModel || !tabsPausedForModelBusy;
    if (enteringBusy) {
      tabsPausedForModelBusy = true;
      clearAllSwCardProgress();
      clearAllPass2Queue();
      sendToOffscreen({ type: 'CANCEL_ALL_VIDEO_JOBS' });
      if (pendingRuleTests.size === 0) {
        awaitingWorkerResponseSince = null;
        clearWorkerLivenessTimers();
      }
      if (cachedSettings.masterEnabled && !opts?.suppressBroadcast) {
        broadcastToAllTabs({
          type: 'RULES_OR_SETTINGS_UPDATED',
          rules: getEffectiveActiveRules(),
          settings: cachedSettings,
          ruleSetHash: currentRuleSetHash,
          reason: 'model_loading',
          modelLoading: true,
        });
      }
    }
    return;
  }

  const exitedBusyGate = tabsPausedForModelBusy || (prevPausedForModel && !opts?.reconnected);
  const becameReady =
    !opts?.reconnected &&
    nextStatus.state === 'ready' &&
    (prevState !== 'ready' || (!prevVisionReady && Boolean(nextStatus.visionReady)));

  if (exitedBusyGate || becameReady) {
    tabsPausedForModelBusy = false;
    if (cachedSettings.masterEnabled && !opts?.suppressBroadcast) {
      resetAllTabStats();
      clearAllSwCardProgress();
      clearAllPass2Queue();
      broadcastToAllTabs({
        type: 'RULES_OR_SETTINGS_UPDATED',
        rules: getEffectiveActiveRules(),
        settings: cachedSettings,
        ruleSetHash: currentRuleSetHash,
        reason: nextStatus.state === 'ready' ? 'ai_ready' : 'settings_changed',
        modelLoading: false,
      });
    }
  }
}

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
const pendingRuleTestPayloads = new Map<
  string,
  Extract<SwToOffscreenMessage, { type: 'TEST_RULE_PREVIEW' }>
>();
const pendingRuleTestTimers = new Map<string, ReturnType<typeof setTimeout>>();
let latestSandboxTestSeq = 0;

function clearPendingRuleTest(requestId: string): void {
  pendingRuleTests.delete(requestId);
  pendingRuleTestPayloads.delete(requestId);
  const timer = pendingRuleTestTimers.get(requestId);
  if (timer !== undefined) {
    clearTimeout(timer);
    pendingRuleTestTimers.delete(requestId);
  }
}

function buildSupersededSandboxResult(
  requestId: string,
  videoMeta?: TestVideoMeta
): TestRuleResultPayload {
  return {
    type: 'TEST_RULE_RESULT',
    requestId,
    match: null,
    textScore: 0,
    titleScore: null,
    channelScore: null,
    categoryScore: null,
    descriptionScore: null,
    imageScore: null,
    captionsScore: null,
    videoMeta,
    superseded: true,
    inferenceMs: 0,
  };
}

function supersedePendingRuleTests(): void {
  if (pendingRuleTests.size === 0 && pendingRuleTestPayloads.size === 0) return;
  const oldIds = new Set<string>([
    ...pendingRuleTests.keys(),
    ...pendingRuleTestPayloads.keys(),
  ]);
  for (let i = pendingOffscreenQueue.length - 1; i >= 0; i--) {
    const queued = pendingOffscreenQueue[i];
    if (queued.type === 'TEST_RULE_PREVIEW' && oldIds.has(queued.requestId)) {
      pendingOffscreenQueue.splice(i, 1);
    }
  }
  for (const oldId of oldIds) {
    const resolve = pendingRuleTests.get(oldId);
    const meta = pendingRuleTestPayloads.get(oldId)?.videoMeta;
    clearPendingRuleTest(oldId);
    if (resolve) {
      resolve(buildSupersededSandboxResult(oldId, meta));
    }
  }
}
const pendingVisualClassifications = new Map<
  string,
  (result: UiClassifyKeywordsVisualResponse) => void
>();
const pendingModelCacheClears = new Map<string, (result: UiClearModelCacheResponse) => void>();

type SandboxBundleData = Exclude<Awaited<ReturnType<typeof fetchYouTubeVideoBundle>>, { error: string }>;
interface CachedSandboxBundle {
  bundle: SandboxBundleData;
  includedCaptions: boolean;
  cachedAt: number;
}
const sandboxVideoBundleCache = new Map<string, CachedSandboxBundle>();
const SANDBOX_BUNDLE_CACHE_TTL_MS = 5 * 60 * 1000;
const SANDBOX_BUNDLE_CACHE_MAX = 8;

let stateLoadedPromise: Promise<void> | null = null;

// Coalesce bursty IndexedDB activity log writes & chrome.storage.local total counter updates
// when a broad rule blocks dozens of videos simultaneously, avoiding IDB lock contention with the worker.
const pendingActivityLogQueue: Array<Omit<import('../shared/types').ActivityLogEntry, 'id'>> = [];
let activityLogFlushTimer: ReturnType<typeof setTimeout> | null = null;
let activityLogFlushPromise: Promise<void> = Promise.resolve();

function queueActivityLog(entry: Omit<import('../shared/types').ActivityLogEntry, 'id'>): void {
  pendingActivityLogQueue.push(entry);
  if (pendingActivityLogQueue.length >= 25) {
    void flushActivityLogQueue();
    return;
  }
  if (activityLogFlushTimer === null) {
    activityLogFlushTimer = setTimeout(() => {
      activityLogFlushTimer = null;
      void flushActivityLogQueue();
    }, 120);
  }
}

async function flushActivityLogQueue(): Promise<void> {
  if (activityLogFlushTimer !== null) {
    clearTimeout(activityLogFlushTimer);
    activityLogFlushTimer = null;
  }
  if (pendingActivityLogQueue.length === 0) {
    await activityLogFlushPromise;
    return;
  }
  const batch = pendingActivityLogQueue.splice(0, pendingActivityLogQueue.length);
  const run = activityLogFlushPromise.then(async () => {
    try {
      await appendActivityLogs(batch, cachedSettings.maxLogEntries);
    } catch {
      // Ignore IDB write failures so telemetry never blocks filtering
    }
  });
  activityLogFlushPromise = run;
  await run;
}

const pendingTotalsDelta = {
  videosScanned: 0,
  videosBlocked: 0,
  videosHighlighted: 0,
  watchPauses: 0,
};
let totalsFlushTimer: ReturnType<typeof setTimeout> | null = null;
let totalsFlushPromise: Promise<void> = Promise.resolve();

function queueTotalsIncrement(delta: Partial<typeof pendingTotalsDelta>): void {
  pendingTotalsDelta.videosScanned += delta.videosScanned ?? 0;
  pendingTotalsDelta.videosBlocked += delta.videosBlocked ?? 0;
  pendingTotalsDelta.videosHighlighted += delta.videosHighlighted ?? 0;
  pendingTotalsDelta.watchPauses += delta.watchPauses ?? 0;
  if (totalsFlushTimer === null) {
    totalsFlushTimer = setTimeout(() => {
      totalsFlushTimer = null;
      void flushPersistedTotals();
    }, 150);
  }
}

async function flushPersistedTotals(): Promise<void> {
  if (totalsFlushTimer !== null) {
    clearTimeout(totalsFlushTimer);
    totalsFlushTimer = null;
  }
  const hasDelta =
    pendingTotalsDelta.videosScanned > 0 ||
    pendingTotalsDelta.videosBlocked > 0 ||
    pendingTotalsDelta.videosHighlighted > 0 ||
    pendingTotalsDelta.watchPauses > 0;
  if (!hasDelta) {
    await totalsFlushPromise;
    return;
  }
  const snapshot = { ...pendingTotalsDelta };
  pendingTotalsDelta.videosScanned = 0;
  pendingTotalsDelta.videosBlocked = 0;
  pendingTotalsDelta.videosHighlighted = 0;
  pendingTotalsDelta.watchPauses = 0;
  const run = totalsFlushPromise.then(async () => {
    try {
      await incrementPersistedTotals(snapshot);
    } catch {
      // Ignore storage failures
    }
  });
  totalsFlushPromise = run;
  await run;
}

async function persistDiagnosticEntries(entries: Array<Omit<DiagnosticLogEntry, 'id'>>): Promise<void> {
  if (entries.length === 0) return;
  if (!hasAcceptedConsent(cachedSettings)) return;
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
swDiag.setEnabled(false);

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

function syncYouTubeRequestPolicy(): void {
  configureYouTubeRequestLimiter({ lowTrafficMode: Boolean(cachedSettings.lowTrafficMode) });
  if (
    !hasAcceptedConsent(cachedSettings) ||
    !cachedSettings.masterEnabled ||
    cachedSettings.pageDataOnlyMode
  ) {
    void removeYouTubeDnrRules();
  } else {
    void ensureYouTubeInnertubeHeaderRule();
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
      const consented = hasAcceptedConsent(cachedSettings);
      swDiag.setEnabled(consented && (cachedSettings.diagnosticLoggingEnabled ?? true));
      currentRuleSetHash = computeEffectiveRuleSetHash(rules, settings);
      syncYouTubeRequestPolicy();
      syncActionIcon();
      sessionCounters.videosScanned = totals.videosScanned;
      sessionCounters.videosBlocked = totals.videosBlocked;
      sessionCounters.videosHighlighted = totals.videosHighlighted;
      sessionCounters.watchPauses = totals.watchPauses;
      if (consented) {
        swDiag.log('lifecycle', 'info', 'sw_state_loaded', 'Service worker loaded persisted state', {
          version: APP_VERSION,
          ruleCount: rules.length,
          enabledRuleCount: rules.filter((r) => r.enabled).length,
          modelPack: settings.modelPack,
          backendPreference: settings.backendPreference,
          aiEnabled: settings.aiEnabled,
          masterEnabled: settings.masterEnabled,
          hideShortsAds: settings.hideShortsAds,
          hideNsfwContent: settings.hideNsfwContent,
          pageDataOnlyMode: settings.pageDataOnlyMode,
          lowTrafficMode: settings.lowTrafficMode,
          watchSampleFps: settings.watchSampleFps,
          advancedMode: settings.advancedMode,
          buildMode: __BUILD_MODE__,
        });
      }
    })().catch((err) => {
      stateLoadedPromise = null;
      throw err;
    });
  }
  return stateLoadedPromise;
}

function clearOffscreenRecoveryTimer(): void {
  if (offscreenRecoveryTimer !== null) {
    clearTimeout(offscreenRecoveryTimer);
    offscreenRecoveryTimer = null;
  }
  offscreenRecoveryRetrySent = false;
}

function clearWorkerLivenessTimers(): void {
  if (workerLivenessTimer !== null) {
    clearTimeout(workerLivenessTimer);
    workerLivenessTimer = null;
  }
  if (workerPingTimeoutTimer !== null) {
    clearTimeout(workerPingTimeoutTimer);
    workerPingTimeoutTimer = null;
  }
  activeWorkerPingId = null;
  consecutiveWorkerPingTimeouts = 0;
}

function noteWorkerActivity(clearAwaiting: boolean): void {
  lastWorkerActivityAt = Date.now();
  lastObservedWorkerProgressAt = lastWorkerActivityAt;
  consecutiveWorkerPingTimeouts = 0;
  if (clearAwaiting) {
    awaitingWorkerResponseSince = null;
    clearWorkerLivenessTimers();
  }
}

function requeuePendingRuleTests(): void {
  for (const [reqId, payload] of pendingRuleTestPayloads) {
    const alreadyQueued = pendingOffscreenQueue.some(
      (q) => q.type === 'TEST_RULE_PREVIEW' && q.requestId === reqId
    );
    if (!alreadyQueued) {
      pendingOffscreenQueue.push(payload);
    }
  }
}

function recoverStalledOffscreen(reason: string, extra?: Record<string, unknown>): void {
  if (offscreenRecoveryInFlight) return;
  offscreenRecoveryInFlight = true;
  clearOffscreenRecoveryTimer();
  clearWorkerLivenessTimers();
  awaitingWorkerResponseSince = null;
  needsTabReevalAfterRecovery = true;

  const prevPort = offscreenPort;
  offscreenPort = null;
  offscreenReady = false;
  lastOffscreenRuleSetHash = '';
  inFlightVisualJobs.clear();
  try {
    prevPort?.disconnect();
  } catch {
    // Ignore
  }

  requeuePendingRuleTests();
  swDiag.log(
    'lifecycle',
    'error',
    'offscreen_stall_recovery',
    `Recreating offscreen worker after stall (${reason})`,
    {
      reason,
      queuedCount: pendingOffscreenQueue.length,
      pendingRuleTests: pendingRuleTests.size,
      modelState: currentModelStatus.state,
      activeBackend: currentModelStatus.activeBackend,
      ...extra,
    }
  );

  void recreateOffscreenDocument()
    .catch((err) => {
      swDiag.log('lifecycle', 'error', 'offscreen_recovery_failed', 'Failed recreating offscreen document', {
        reason,
        error: err instanceof Error ? err : String(err),
      });
    })
    .finally(() => {
      offscreenRecoveryInFlight = false;
      if (!offscreenReady && (pendingOffscreenQueue.length > 0 || pendingRuleTests.size > 0 || contentPorts.size > 0)) {
        scheduleOffscreenRecoveryWatchdog();
      }
    });
}

function scheduleWorkerLivenessCheck(delayMs = WORKER_LIVENESS_INITIAL_DELAY_MS): void {
  if (!offscreenReady || !offscreenPort || awaitingWorkerResponseSince === null) return;
  if (workerLivenessTimer !== null || workerPingTimeoutTimer !== null) return;
  workerLivenessTimer = setTimeout(() => {
    workerLivenessTimer = null;
    if (!offscreenReady || !offscreenPort || awaitingWorkerResponseSince === null) return;

    const now = Date.now();
    const isBusyLifecycle =
      currentModelStatus.state === 'downloading' ||
      currentModelStatus.state === 'loading' ||
      currentModelStatus.state === 'deleting';
    if (isBusyLifecycle && now - lastWorkerActivityAt < 45000) {
      scheduleWorkerLivenessCheck(WORKER_PING_RETRY_DELAY_MS);
      return;
    }

    const pingId = crypto.randomUUID();
    activeWorkerPingId = pingId;
    try {
      offscreenPort.postMessage({ type: 'WORKER_PING', pingId } satisfies SwToOffscreenMessage);
    } catch {
      offscreenPort = null;
      offscreenReady = false;
      clearWorkerLivenessTimers();
      void bootOffscreen(false);
      return;
    }

    workerPingTimeoutTimer = setTimeout(() => {
      workerPingTimeoutTimer = null;
      if (activeWorkerPingId !== pingId) return;
      activeWorkerPingId = null;
      consecutiveWorkerPingTimeouts++;
      const awaitingMs = awaitingWorkerResponseSince
        ? Date.now() - awaitingWorkerResponseSince
        : 0;
      if (decideWorkerPingTimeout(consecutiveWorkerPingTimeouts) === 'retry') {
        swDiag.log(
          'lifecycle',
          'warn',
          'worker_ping_slow',
          `Inference worker ping #${consecutiveWorkerPingTimeouts} timed out; waiting before recovery`,
          {
            missedPings: consecutiveWorkerPingTimeouts,
            awaitingMs,
            modelState: currentModelStatus.state,
            activeBackend: currentModelStatus.activeBackend,
          }
        );
        scheduleWorkerLivenessCheck(WORKER_PING_RETRY_DELAY_MS);
        return;
      }
      recoverStalledOffscreen('worker_ping_timeout', {
        missedPings: consecutiveWorkerPingTimeouts,
        awaitingMs,
      });
    }, WORKER_PING_TIMEOUT_MS);
  }, delayMs);
}

function isResponseExpectedJob(msg: SwToOffscreenMessage): boolean {
  return (
    msg.type === 'EVALUATE_VIDEO_JOB' ||
    msg.type === 'TEST_RULE_PREVIEW' ||
    msg.type === 'EVALUATE_LIVE_CAPTION_JOB' ||
    msg.type === 'EVALUATE_FRAME_JOB'
  );
}

function markJobDispatchedToWorker(msg: SwToOffscreenMessage): void {
  if (!isResponseExpectedJob(msg)) return;
  if (awaitingWorkerResponseSince === null) {
    awaitingWorkerResponseSince = Date.now();
  }
  scheduleWorkerLivenessCheck(WORKER_LIVENESS_INITIAL_DELAY_MS);
}

function scheduleOffscreenRecoveryWatchdog(): void {
  if (offscreenReady || offscreenRecoveryTimer !== null) return;
  offscreenRecoveryTimer = setTimeout(() => {
    offscreenRecoveryTimer = null;
    if (offscreenReady || offscreenRecoveryInFlight) return;
    if (pendingOffscreenQueue.length === 0 && pendingRuleTests.size === 0) return;

    if (!offscreenRecoveryRetrySent) {
      offscreenRecoveryRetrySent = true;
      if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        void chrome.runtime
          .sendMessage({ type: 'YTAI_OFFSCREEN_PING', forceReconnect: true })
          .catch(() => {});
      }
      swDiag.log(
        'lifecycle',
        'warn',
        'offscreen_ready_retry_ping',
        'Nudging offscreen document to reconnect before recovery'
      );
      offscreenRecoveryTimer = setTimeout(() => {
        offscreenRecoveryTimer = null;
        if (offscreenReady || offscreenRecoveryInFlight) return;
        if (pendingOffscreenQueue.length === 0 && pendingRuleTests.size === 0) return;
        recoverStalledOffscreen('offscreen_ready_timeout');
      }, OFFSCREEN_READY_RECOVERY_MS - OFFSCREEN_READY_RETRY_MS);
      return;
    }

    recoverStalledOffscreen('offscreen_ready_timeout');
  }, OFFSCREEN_READY_RETRY_MS);
}

function sendToOffscreen(msg: SwToOffscreenMessage): void {
  if (offscreenPort && offscreenReady) {
    try {
      offscreenPort.postMessage(msg);
      markJobDispatchedToWorker(msg);
      return;
    } catch {
      offscreenPort = null;
      offscreenReady = false;
      clearWorkerLivenessTimers();
    }
  }
  pendingOffscreenQueue.push(msg);
  void bootOffscreen(false);
}

async function bootOffscreen(downloadIfMissing: boolean): Promise<void> {
  await loadInitialState();
  if (!hasAcceptedConsent(cachedSettings)) return;

  if (offscreenPort && offscreenReady) {
    if (downloadIfMissing) {
      offscreenPort.postMessage({
        type: 'INIT_ENGINE',
        settings: cachedSettings,
        rules: getEffectiveActiveRules(),
        downloadIfMissing: true,
      } satisfies SwToOffscreenMessage);
    }
    return;
  }

  scheduleOffscreenRecoveryWatchdog();

  if (offscreenBootInFlight && !downloadIfMissing) {
    return offscreenBootInFlight;
  }

  const run = (async () => {
    await loadInitialState();
    const alreadyOpen = await hasOffscreenDocument();
    await ensureOffscreenDocument();
    if (alreadyOpen && !offscreenReady && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      // Nudge already-open offscreen page after MV3 SW cold wake so it reconnects immediately
      try {
        await chrome.runtime.sendMessage({
          type: 'YTAI_OFFSCREEN_PING',
          forceReconnect: !offscreenPort,
        });
      } catch {
        // Offscreen may still be initializing; watchdog handles recovery if needed
      }
    }
    if (offscreenPort && offscreenReady && downloadIfMissing) {
      offscreenPort.postMessage({
        type: 'INIT_ENGINE',
        settings: cachedSettings,
        rules: getEffectiveActiveRules(),
        downloadIfMissing: true,
      } satisfies SwToOffscreenMessage);
    }
  })().finally(() => {
    if (offscreenBootInFlight === run) {
      offscreenBootInFlight = null;
    }
  });

  offscreenBootInFlight = run;
  return run;
}

function flushOffscreenQueue(): void {
  if (!offscreenPort || !offscreenReady) return;
  while (pendingOffscreenQueue.length > 0) {
    const next = pendingOffscreenQueue.shift();
    if (next) {
      try {
        offscreenPort.postMessage(next);
        markJobDispatchedToWorker(next);
      } catch {
        pendingOffscreenQueue.unshift(next);
        offscreenPort = null;
        offscreenReady = false;
        clearWorkerLivenessTimers();
        void bootOffscreen(false);
        return;
      }
    }
  }
}

function registerContentPort(tabId: number, port: chrome.runtime.Port): void {
  const pendingTimer = tabDisconnectTimers.get(tabId);
  if (pendingTimer !== undefined) {
    clearTimeout(pendingTimer);
    tabDisconnectTimers.delete(tabId);
  }
  let set = contentPorts.get(tabId);
  if (!set) {
    set = new Set();
    contentPorts.set(tabId, set);
  }
  set.add(port);
}

function removeContentPort(tabId: number, port: chrome.runtime.Port): boolean {
  const set = contentPorts.get(tabId);
  if (!set) return false;
  set.delete(port);
  if (set.size === 0) {
    contentPorts.delete(tabId);
    return true;
  }
  return false;
}

function hasLiveContentPort(tabId: number): boolean {
  const set = contentPorts.get(tabId);
  return Boolean(set && set.size > 0);
}

function hasActiveOrGraceTab(tabId: number): boolean {
  return hasLiveContentPort(tabId) || tabDisconnectTimers.has(tabId);
}

function sendToTab(tabId: number, msg: SwToContentMessage): void {
  const ports = contentPorts.get(tabId);
  if (!ports || ports.size === 0) return;
  for (const port of [...ports]) {
    try {
      port.postMessage(msg);
    } catch {
      removeContentPort(tabId, port);
    }
  }
}

function broadcastToAllTabs(msg: SwToContentMessage): void {
  const deliveredTabIds = new Set<number>();
  for (const [tabId] of contentPorts) {
    sendToTab(tabId, msg);
    deliveredTabIds.add(tabId);
  }
  if (
    typeof chrome !== 'undefined' &&
    chrome.tabs?.query &&
    chrome.tabs?.sendMessage
  ) {
    void chrome.tabs
      .query({ url: 'https://www.youtube.com/*' })
      .then((tabs) => {
        for (const tab of tabs) {
          if (typeof tab.id !== 'number' || deliveredTabIds.has(tab.id)) continue;
          try {
            void Promise.resolve(
              chrome.tabs.sendMessage(tab.id, {
                type: 'YTAI_SW_BROADCAST',
                message: msg,
              })
            ).catch(() => {});
          } catch {
            // Tab may not have content script loaded or may be discarded
          }
        }
      })
      .catch(() => {});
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

function classifyRouteFromPathname(pathname: string): PageStats['route'] {
  const clean = (pathname || '/').trim();
  if (clean.startsWith('/watch')) return 'watch';
  if (clean.startsWith('/shorts')) return 'shorts';
  if (
    clean === '/' ||
    clean === '' ||
    clean.startsWith('/results') ||
    clean.startsWith('/feed') ||
    clean.startsWith('/@') ||
    clean.startsWith('/channel/') ||
    clean.startsWith('/c/') ||
    clean.startsWith('/user/') ||
    clean.startsWith('/gaming') ||
    clean.startsWith('/playlist')
  ) {
    return 'feed';
  }
  return 'other';
}

function buildTabStatsSnapshot(tabId: number, tabUrl?: string): PageStats | null {
  const swAvgMs = (() => {
    const swStat = tabPageStats.get(tabId);
    return swStat && swStat.inferences > 0
      ? Math.round(swStat.inferenceMsTotal / swStat.inferences)
      : 0;
  })();

  const reported = tabReportedPageStats.get(tabId);
  if (
    reported &&
    (!currentRuleSetHash || !reported.ruleSetHash || reported.ruleSetHash === currentRuleSetHash)
  ) {
    return {
      ...reported,
      avgInferenceMs: reported.avgInferenceMs > 0 ? reported.avgInferenceMs : swAvgMs,
    };
  }

  if (!hasLiveContentPort(tabId)) return null;
  const stats = getOrCreateTabStats(tabId);
  let pathname = '/';
  if (tabUrl) {
    try {
      pathname = new URL(tabUrl).pathname;
    } catch {
      pathname = '/';
    }
  }
  let highlightedOnlyCount = 0;
  for (const id of stats.highlightedIds) {
    if (!stats.blockedIds.has(id)) highlightedOnlyCount++;
  }
  return {
    route: classifyRouteFromPathname(pathname),
    pageType: classifyYouTubePageType(pathname),
    videosScanned: stats.scannedIds.size,
    videosBlocked: stats.blockedIds.size,
    videosHighlighted: highlightedOnlyCount,
    avgInferenceMs: swAvgMs,
    ruleSetHash: currentRuleSetHash,
  };
}

function needsVisualForSurface(surface: VideoCardInput['surface']): boolean {
  if (!cachedSettings.aiEnabled) return false;
  // Allow dispatch when 'uninitialized' or 'loading' after MV3 SW cold wake so Pass 2 thumbnails
  // aren't silently dropped before MODEL_STATUS syncs back from the already-ready offscreen worker.
  if (
    currentModelStatus.state === 'not_downloaded' ||
    currentModelStatus.state === 'paused' ||
    currentModelStatus.state === 'deleting' ||
    currentModelStatus.state === 'error'
  ) {
    return false;
  }
  const pack = getModelPack(cachedSettings.modelPack);
  if (!pack.supportsVision) return false;
  return getEffectiveActiveRules().some(
    (r) => ruleAppliesToSurface(r, surface) && r.modalities.visual
  );
}

function needsDescriptionForSurface(surface: VideoCardInput['surface']): boolean {
  return getEffectiveActiveRules().some(
    (r) =>
      ruleAppliesToSurface(r, surface) &&
      (r.modalities.description !== false || r.modalities.category !== false)
  );
}

function needsCaptionsForSurface(surface: VideoCardInput['surface']): boolean {
  if (surface === 'watch') return false;
  return getEffectiveActiveRules().some(
    (r) => ruleAppliesToSurface(r, surface) && Boolean(r.modalities.captions)
  );
}

function needsPlayerMetaForSurface(surface: VideoCardInput['surface']): boolean {
  return needsDescriptionForSurface(surface) || needsCaptionsForSurface(surface);
}

function mergeCardMetadata(video: VideoCardInput, meta: CardVideoMetadata): VideoCardInput {
  const hasExplicitNonMusicMetaCategory = Boolean(
    meta.category && meta.category.trim().toLocaleLowerCase() !== 'music'
  );
  const filteredCardTags = hasExplicitNonMusicMetaCategory
    ? (video.tags ?? []).filter((t) => t.trim().toLocaleLowerCase() !== 'music')
    : (video.tags ?? []);

  const mergedTags: string[] = [];
  const seenTags = new Set<string>();
  for (const tag of [...filteredCardTags, ...meta.tags]) {
    const clean = tag.trim();
    if (!clean) continue;
    const key = clean.toLocaleLowerCase();
    if (!seenTags.has(key)) {
      seenTags.add(key);
      mergedTags.push(clean);
    }
  }

  const hasRealCardTitle = Boolean(
    video.title.trim() && video.title.trim() !== video.videoId
  );
  const isShortsCard =
    video.surface === 'shorts' &&
    !video.isMix &&
    !video.videoId.startsWith('mix:') &&
    !video.videoId.startsWith('pl:');
  // On Shorts, YouTube's authoritative `/player` `meta.title` for the exact videoId always beats
  // a potentially stale recycled DOM overlay `<h2>` title!
  const resolvedTitle =
    isShortsCard && meta.title.trim()
      ? meta.title.trim()
      : hasRealCardTitle
        ? video.title
        : meta.title || video.title;

  const descParts: string[] = [];
  // For Mix / Playlist cards (or shortened card titles), include the seed track's title & artist
  // inside description so rules matching the song/artist/genre catch the Mix card cleanly!
  const normCardTitle = resolvedTitle.trim().toLocaleLowerCase();
  const normMetaTitle = meta.title.trim().toLocaleLowerCase();
  if (
    !isShortsCard &&
    hasRealCardTitle &&
    meta.title &&
    normMetaTitle !== normCardTitle &&
    !normCardTitle.includes(normMetaTitle)
  ) {
    descParts.push(meta.channelName ? `${meta.title} — ${meta.channelName}` : meta.title);
  }
  if (meta.description) {
    descParts.push(meta.description);
  } else if (video.description) {
    descParts.push(video.description);
  }

  // Preserve YouTube's authoritative "- Topic" suffix from Innertube/watch metadata when a Home/Search
  // card DOM stripped it (e.g. "OctoSound" on card vs "OctoSound - Topic" in videoDetails.author).
  // On Shorts, prefer authoritative `meta.channelName` over a potentially stale recycled DOM channel.
  const resolvedChannelName =
    isShortsCard && meta.channelName.trim()
      ? meta.channelName.trim()
      : meta.channelName &&
          /-\s*topic\s*$/i.test(meta.channelName) &&
          !/-\s*topic\s*$/i.test(video.channelName)
        ? meta.channelName
        : video.channelName || meta.channelName;

  // Preserve verified card-level Music identity (exact-ID data-ytai-music, visible Music-note
  // badge, or single-track list=RD<videoId>&start_radio=1 URL) even when the uploader categorized
  // an anime OP / AMV / game OST under "Film & Animation" or "Gaming".
  const preservedOfficialMusic = Boolean(video.isOfficialMusicTrack || meta.isOfficialMusicTrack);
  const shortsTitleCorrected = Boolean(
    isShortsCard &&
      hasRealCardTitle &&
      meta.title.trim() &&
      video.title.trim() !== meta.title.trim()
  );
  const mergedStructuredInfo = shortsTitleCorrected
    ? mergeStructuredVideoInfo(undefined, meta.structuredInfo)
    : mergeStructuredVideoInfo(video.structuredInfo, meta.structuredInfo);

  return {
    ...video,
    title: resolvedTitle,
    channelName: resolvedChannelName,
    channelUrl: video.channelUrl?.includes('/@')
      ? video.channelUrl
      : video.channelUrl || meta.channelUrl,
    description: descParts.join('\n') || video.description,
    tags: mergedTags.length > 0 ? mergedTags : filteredCardTags.length > 0 ? filteredCardTags : undefined,
    category: meta.category || video.category || undefined,
    structuredInfo: mergedStructuredInfo.length > 0 ? mergedStructuredInfo : undefined,
    isLive: Boolean(video.isLive || meta.isLive) || undefined,
    isOfficialMusicTrack: preservedOfficialMusic || undefined,
    isAgeRestricted: Boolean(video.isAgeRestricted || meta.isAgeRestricted) || undefined,
  };
}

async function dispatchCachedWatchCaptions(
  tabId: number,
  videoId: string,
  options?: { allowFallbackAfterGrace?: boolean }
): Promise<void> {
  if (!cachedSettings.masterEnabled || isEvaluationPausedForModelLoad()) return;
  const hasWatchCaptionRule = getEffectiveActiveRules().some(
    (r) => r.enabled && r.type === 'filter' && r.surfaces.watch && r.modalities.captions
  );
  if (!hasWatchCaptionRule) return;

  const navGen = tabNavGeneration.get(tabId) ?? 0;
  const isStaleWatch = () =>
    (tabNavGeneration.get(tabId) ?? 0) !== navGen || !hasLiveContentPort(tabId);
  const graceKey = `${tabId}:${navGen}:${videoId}`;
  const clearGraceTimer = () => {
    const existingTimer = watchCaptionGraceTimers.get(graceKey);
    if (existingTimer) {
      clearTimeout(existingTimer);
      watchCaptionGraceTimers.delete(graceKey);
    }
  };

  let cached = watchCaptionsCache.get(videoId);

  if (cached && (cached.cues || cached.rawPayload)) {
    clearGraceTimer();
  } else {
    // In Page-Data-Only mode, never send background SW requests for /watch captions;
    // rely strictly on passive MAIN-world capture and the live CC DOM observer.
    if (cachedSettings.pageDataOnlyMode) {
      clearGraceTimer();
      return;
    }

    // 1. If MAIN world already captured signed caption tracks passively, fetch timedtext
    //    directly (cookieless first) without downloading /watch HTML!
    if (cached?.tracks && cached.tracks.length > 0) {
      clearGraceTimer();
      const fetched = await fetchCaptionsPayload(cached.tracks, 'omit', {
        allowCookieFallback: true,
      });
      if (fetched) {
        cached.rawPayload = fetched.rawPayload;
        cached.format = fetched.format;
      }
      if (isStaleWatch()) return;
    }

    // 2. Give passive MAIN-world capture a ~1.5s grace window before running the SW
    //    /watch HTML fallback so YouTube's own player data satisfies most loads with zero extra calls.
    if (!cached?.cues && !cached?.rawPayload) {
      if (!options?.allowFallbackAfterGrace) {
        if (!watchCaptionGraceTimers.has(graceKey)) {
          const timer = setTimeout(() => {
            watchCaptionGraceTimers.delete(graceKey);
            if (isStaleWatch()) return;
            void dispatchCachedWatchCaptions(tabId, videoId, { allowFallbackAfterGrace: true });
          }, WATCH_PASSIVE_CAPTION_GRACE_MS);
          watchCaptionGraceTimers.set(graceKey, timer);
        }
        return;
      }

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
      if (isStaleWatch()) return;
      cached = watchCaptionsCache.get(videoId);
    }
  }

  if (!cached || (!cached.cues && !cached.rawPayload)) return;

  const captionSig = cached.cues
    ? `cues:${cached.cues.length}:${cached.cues[0]?.startSec ?? 0}:${cached.cues[cached.cues.length - 1]?.endSec ?? 0}`
    : `${cached.format ?? 'none'}:${cached.rawPayload?.length ?? 0}:${cached.rawPayload?.slice(0, 64) ?? ''}`;
  const dispatchKey = makeSwCardKey(tabId, navGen, currentRuleSetHash, videoId);
  if (dispatchedWatchCaptionSigByKey.get(dispatchKey) === captionSig) return;

  await ensureOffscreenDocument();
  if (isStaleWatch()) return;
  const activeDispatchKey = makeSwCardKey(tabId, navGen, currentRuleSetHash, videoId);
  if (dispatchedWatchCaptionSigByKey.get(activeDispatchKey) === captionSig) return;
  if (
    dispatchedWatchCaptionSigByKey.size >= MAX_SETTLED_CARD_TRACK &&
    !dispatchedWatchCaptionSigByKey.has(activeDispatchKey)
  ) {
    dispatchedWatchCaptionSigByKey.clear();
  }
  dispatchedWatchCaptionSigByKey.set(activeDispatchKey, captionSig);

  if (lastOffscreenRuleSetHash !== currentRuleSetHash) {
    lastOffscreenRuleSetHash = currentRuleSetHash;
    sendToOffscreen({
      type: 'UPDATE_RULES',
      rules: getEffectiveActiveRules(),
      ruleSetHash: currentRuleSetHash,
    });
  }

  sendToOffscreen({
    type: 'EVALUATE_CAPTIONS_JOB',
    tabId,
    videoId,
    ruleSetHash: currentRuleSetHash,
    rawCaptionPayload: cached.rawPayload,
    format: cached.format,
    cues: cached.cues,
  });
}

interface QueuedPass2Item {
  tabId: number;
  navGen: number;
  jobHash: string;
  video: VideoCardInput;
  fetchVid: string | null;
  needVisual: boolean;
  needDesc: boolean;
  needMusicAttr: boolean;
  needCaptions?: boolean;
  resolvedMeta?: CardVideoMetadata | null;
  enqueuedAt: number;
  enqueueSeq: number;
}

let nextPass2EnqueueSeq = 1;

function getPass2Limits() {
  if (cachedSettings.pageDataOnlyMode) {
    return {
      metaConcurrency: 0,
      attrConcurrency: 0,
      visualConcurrency: 2,
      captionConcurrency: 0,
      maxMetaPerTab: 0,
      maxAttrPerTab: 0,
      maxVisualPerTab: 50,
      maxCaptionPerTab: 0,
    };
  }
  if (cachedSettings.lowTrafficMode) {
    return {
      metaConcurrency: 1,
      attrConcurrency: 0,
      visualConcurrency: 2,
      captionConcurrency: 1,
      maxMetaPerTab: 24,
      maxAttrPerTab: 0,
      maxVisualPerTab: 40,
      maxCaptionPerTab: 16,
    };
  }
  return {
    metaConcurrency: 2,
    attrConcurrency: 1,
    visualConcurrency: 2,
    captionConcurrency: 1,
    maxMetaPerTab: 40,
    maxAttrPerTab: 20,
    maxVisualPerTab: 50,
    maxCaptionPerTab: 25,
  };
}

const pass2MetaQueue: QueuedPass2Item[] = [];
const pass2AttrQueue: QueuedPass2Item[] = [];
const pass2VisualQueue: QueuedPass2Item[] = [];
const pass2CaptionQueue: QueuedPass2Item[] = [];
let activePass2MetaWorkers = 0;
let activePass2AttrWorkers = 0;
let activePass2VisualWorkers = 0;
let activePass2CaptionWorkers = 0;

function resolveCardFetchVideoId(video: VideoCardInput): string | null {
  if (video.seedVideoId && /^[a-zA-Z0-9_-]{11}$/.test(video.seedVideoId)) {
    return video.seedVideoId;
  }
  if (/^[a-zA-Z0-9_-]{11}$/.test(video.videoId)) {
    return video.videoId;
  }
  const mixSeed = /^mix:RD([a-zA-Z0-9_-]{11})$/.exec(video.videoId);
  return mixSeed ? mixSeed[1] : null;
}

function computeCardInputSig(video: VideoCardInput): string {
  const structuredSig =
    video.structuredInfo?.map((s) => `${s.kind}:${s.label}`).join(',') ?? '';
  return `${video.title}\u0000${video.channelName}\u0000${video.category ?? ''}\u0000${structuredSig}`;
}

function mergeVideoCardInputs(prev: VideoCardInput, next: VideoCardInput): VideoCardInput {
  const mergedTags: string[] = [];
  const seen = new Set<string>();
  for (const t of [...(prev.tags ?? []), ...(next.tags ?? [])]) {
    const clean = t.trim();
    if (!clean) continue;
    const k = clean.toLocaleLowerCase();
    if (!seen.has(k)) {
      seen.add(k);
      mergedTags.push(clean);
    }
  }
  const channelName =
    /-\s*topic\s*$/i.test(next.channelName) && !/-\s*topic\s*$/i.test(prev.channelName)
      ? next.channelName
      : /-\s*topic\s*$/i.test(prev.channelName)
        ? prev.channelName
        : next.channelName || prev.channelName;
  const mergedStructuredInfo = mergeStructuredVideoInfo(prev.structuredInfo, next.structuredInfo);
  const rank = mergeVisibilityRank(prev, next);
  return {
    ...prev,
    ...next,
    seedVideoId: next.seedVideoId ?? prev.seedVideoId,
    title: next.title || prev.title,
    channelName,
    description:
      (next.description?.length ?? 0) >= (prev.description?.length ?? 0)
        ? next.description
        : prev.description,
    tags: mergedTags.length > 0 ? mergedTags : undefined,
    category: next.category ?? prev.category,
    structuredInfo: mergedStructuredInfo.length > 0 ? mergedStructuredInfo : undefined,
    isLive: Boolean(prev.isLive || next.isLive) || undefined,
    isMix: Boolean(prev.isMix || next.isMix) || undefined,
    isOfficialMusicTrack:
      Boolean(prev.isOfficialMusicTrack || next.isOfficialMusicTrack) || undefined,
    priority: rank.priority,
    visualOrder: rank.visualOrder,
    scanGen: rank.scanGen,
  };
}

const pendingPass2EvalJobs: Array<{
  tabId: number;
  ruleSetHash: string;
  video: VideoCardInput;
  workerPriority: number;
  enqueueSeq: number;
  resetSettled?: boolean;
}> = [];
let pass2EvalFlushTimer: ReturnType<typeof setTimeout> | null = null;

function flushPass2EvalJobs(): void {
  if (pass2EvalFlushTimer !== null) {
    clearTimeout(pass2EvalFlushTimer);
    pass2EvalFlushTimer = null;
  }
  if (pendingPass2EvalJobs.length === 0) return;
  if (isEvaluationPausedForModelLoad()) {
    pendingPass2EvalJobs.length = 0;
    return;
  }
  const jobs = pendingPass2EvalJobs.splice(0, pendingPass2EvalJobs.length);
  jobs.sort((a, b) =>
    compareEvalQueueItems(
      {
        priority: a.workerPriority,
        scanGen: a.video.scanGen,
        visualOrder: a.video.visualOrder,
        enqueueSeq: a.enqueueSeq,
      },
      {
        priority: b.workerPriority,
        scanGen: b.video.scanGen,
        visualOrder: b.video.visualOrder,
        enqueueSeq: b.enqueueSeq,
      },
      { alwaysPreferNewerScanGen: true }
    )
  );
  for (const job of jobs) {
    if (currentRuleSetHash && job.ruleSetHash && job.ruleSetHash !== currentRuleSetHash) {
      continue;
    }
    sendToOffscreen({
      type: 'EVALUATE_VIDEO_JOB',
      tabId: job.tabId,
      ruleSetHash: job.ruleSetHash,
      video: job.video,
      workerPriority: job.workerPriority,
      resetSettled: job.resetSettled,
    });
  }
}

function queuePass2EvalVideoJob(job: {
  tabId: number;
  ruleSetHash: string;
  video: VideoCardInput;
  workerPriority: number;
  resetSettled?: boolean;
}): void {
  if (currentRuleSetHash && job.ruleSetHash && job.ruleSetHash !== currentRuleSetHash) {
    return;
  }
  const existing = pendingPass2EvalJobs.find(
    (entry) =>
      entry.tabId === job.tabId &&
      entry.ruleSetHash === job.ruleSetHash &&
      entry.video.videoId === job.video.videoId
  );
  if (existing) {
    existing.video = mergeVideoCardInputs(existing.video, job.video);
    existing.workerPriority = Math.min(existing.workerPriority, job.workerPriority);
    existing.enqueueSeq = nextPass2EnqueueSeq++;
    existing.resetSettled = Boolean(existing.resetSettled || job.resetSettled) || undefined;
  } else {
    pendingPass2EvalJobs.push({
      ...job,
      enqueueSeq: nextPass2EnqueueSeq++,
    });
  }

  if (
    job.video.priority <= 1 ||
    pendingPass2EvalJobs.length >= 4 ||
    (activePass2MetaWorkers + activePass2AttrWorkers <= 1 &&
      pass2MetaQueue.length === 0 &&
      pass2AttrQueue.length === 0)
  ) {
    flushPass2EvalJobs();
    return;
  }

  if (pass2EvalFlushTimer === null) {
    pass2EvalFlushTimer = setTimeout(() => {
      pass2EvalFlushTimer = null;
      flushPass2EvalJobs();
    }, 20);
  }
}

function clearPass2QueueForTab(tabId: number): void {
  for (const queue of [pass2MetaQueue, pass2AttrQueue, pass2VisualQueue, pass2CaptionQueue]) {
    for (let i = queue.length - 1; i >= 0; i--) {
      if (queue[i].tabId === tabId) {
        queue.splice(i, 1);
      }
    }
  }
  for (let i = pendingPass2EvalJobs.length - 1; i >= 0; i--) {
    if (pendingPass2EvalJobs[i].tabId === tabId) {
      pendingPass2EvalJobs.splice(i, 1);
    }
  }
}

function clearAllPass2Queue(): void {
  pass2MetaQueue.length = 0;
  pass2AttrQueue.length = 0;
  pass2VisualQueue.length = 0;
  pass2CaptionQueue.length = 0;
  pendingPass2EvalJobs.length = 0;
  if (pass2EvalFlushTimer !== null) {
    clearTimeout(pass2EvalFlushTimer);
    pass2EvalFlushTimer = null;
  }
}

function isPass2ItemStale(item: QueuedPass2Item): boolean {
  return (
    !cachedSettings.masterEnabled ||
    currentRuleSetHash !== item.jobHash ||
    (tabNavGeneration.get(item.tabId) ?? 0) !== item.navGen ||
    !hasActiveOrGraceTab(item.tabId)
  );
}

function popBestPass2Item(
  queue: QueuedPass2Item[],
  mode: 'default' | 'visual' | 'caption' = 'default'
): QueuedPass2Item | null {
  let bestIdx = -1;
  let bestKey: ReturnType<typeof toPass2SortKey> | null = null;

  function toPass2SortKey(cand: QueuedPass2Item, masked: boolean) {
    return {
      priority: cand.video.priority,
      masked,
      scanGen: cand.video.scanGen,
      visualOrder: cand.video.visualOrder,
      enqueueSeq: cand.enqueueSeq,
    };
  }

  for (let i = queue.length - 1; i >= 0; i--) {
    const cand = queue[i];
    const cardKey = makeSwCardKey(cand.tabId, cand.navGen, cand.jobHash, cand.video.videoId);
    if (
      isPass2ItemStale(cand) ||
      isSwCardSkipPass2(
        cand.tabId,
        cand.navGen,
        cand.jobHash,
        cand.video.videoId,
        cand.video.surface
      ) ||
      (mode === 'visual' && visualCompletedCardKeys.has(cardKey)) ||
      (mode === 'caption' &&
        (captionCompletedCardKeys.has(cardKey) ||
          !hasUnsatisfiedCaptionRule(
            cand.tabId,
            cand.navGen,
            cand.jobHash,
            cand.video.videoId,
            cand.video.surface
          )))
    ) {
      queue.splice(i, 1);
    }
  }

  for (let i = 0; i < queue.length; i++) {
    const cand = queue[i];
    const cardKey = makeSwCardKey(cand.tabId, cand.navGen, cand.jobHash, cand.video.videoId);
    if (mode === 'visual' && inFlightVisualJobs.has(cardKey)) {
      continue;
    }
    if (mode === 'caption' && inFlightCaptionJobs.has(cardKey)) {
      continue;
    }
    const candKey = toPass2SortKey(cand, maskedCardKeys.has(cardKey));
    if (
      bestKey === null ||
      compareEvalQueueItems(candKey, bestKey, { alwaysPreferNewerScanGen: true }) < 0
    ) {
      bestIdx = i;
      bestKey = candKey;
    }
  }

  if (bestIdx === -1) return null;
  return queue.splice(bestIdx, 1)[0] ?? null;
}

function upsertQueueItems(
  queue: QueuedPass2Item[],
  items: QueuedPass2Item[],
  maxPerTab: number
): void {
  if (items.length === 0) return;
  for (const incoming of items) {
    let merged = false;
    for (let i = 0; i < queue.length; i++) {
      const existing = queue[i];
      if (
        existing.tabId === incoming.tabId &&
        existing.jobHash === incoming.jobHash &&
        existing.video.videoId === incoming.video.videoId
      ) {
        const prevPriority = existing.video.priority;
        const prevScanGen = existing.video.scanGen ?? 0;
        existing.video = mergeVideoCardInputs(existing.video, incoming.video);
        existing.fetchVid = existing.fetchVid || incoming.fetchVid;
        existing.needVisual = existing.needVisual || incoming.needVisual;
        existing.needDesc = existing.needDesc || incoming.needDesc;
        existing.needMusicAttr = existing.needMusicAttr || incoming.needMusicAttr;
        existing.needCaptions = Boolean(existing.needCaptions || incoming.needCaptions);
        existing.resolvedMeta = incoming.resolvedMeta ?? existing.resolvedMeta;
        existing.enqueuedAt = incoming.enqueuedAt;
        if (
          (incoming.video.scanGen ?? 0) > prevScanGen ||
          incoming.video.priority < prevPriority
        ) {
          existing.enqueueSeq = incoming.enqueueSeq;
        }
        merged = true;
        break;
      }
    }
    if (!merged) {
      queue.push(incoming);
    }
  }

  // Bound per-tab pending items, evicting worst-ranked scrolled-past/off-screen entries first
  const tabId = items[0].tabId;
  const tabIndices: number[] = [];
  for (let i = 0; i < queue.length; i++) {
    if (queue[i].tabId === tabId) tabIndices.push(i);
  }
  if (tabIndices.length > maxPerTab) {
    const excess = tabIndices.length - maxPerTab;
    const sortedToEvict = [...tabIndices]
      .sort((idxA, idxB) =>
        compareEvalQueueItems(
          {
            priority: queue[idxB].video.priority,
            scanGen: queue[idxB].video.scanGen,
            visualOrder: queue[idxB].video.visualOrder,
            enqueueSeq: queue[idxB].enqueueSeq,
          },
          {
            priority: queue[idxA].video.priority,
            scanGen: queue[idxA].video.scanGen,
            visualOrder: queue[idxA].video.visualOrder,
            enqueueSeq: queue[idxA].enqueueSeq,
          },
          { alwaysPreferNewerScanGen: true }
        )
      )
      .slice(0, excess)
      .sort((a, b) => b - a);
    for (const removeIdx of sortedToEvict) {
      queue.splice(removeIdx, 1);
    }
  }
}

async function processPass2MetaItem(item: QueuedPass2Item): Promise<void> {
  if (isPass2ItemStale(item) || !item.fetchVid || cachedSettings.pageDataOnlyMode) return;
  const { tabId, navGen, jobHash } = item;
  if (isSwCardSkipPass2(tabId, navGen, jobHash, item.video.videoId, item.video.surface)) {
    return;
  }

  let latestVideo = item.video;
  const tabBudgetKey = `${tabId}:${navGen}`;
  const meta = await fetchVideoMetadataForCard(item.fetchVid, {
    priority: 'background',
    tabBudgetKey,
  });
  if (isPass2ItemStale(item)) return;

  swDiag.log(
    'network',
    'debug',
    'pass2_card_meta_resolved',
    `Pass 2A metadata ${meta ? 'resolved' : 'empty'}`,
    {
      videoId: item.video.videoId,
      fetchVid: item.fetchVid,
      surface: item.video.surface,
      hasMeta: Boolean(meta),
      resolvedVia: meta?.resolvedVia ?? null,
      category: meta?.category ?? null,
      structuredInfoCount: meta?.structuredInfo?.length ?? 0,
      isMix: Boolean(item.video.isMix),
      isLive: Boolean(meta?.isLive || item.video.isLive),
      isOfficialMusicTrack: Boolean(meta?.isOfficialMusicTrack || item.video.isOfficialMusicTrack),
      tagsCount: meta?.tags.length ?? 0,
      descLen: meta?.description.length ?? 0,
    }
  );

  if (
    meta &&
    (meta.description ||
      meta.tags.length > 0 ||
      meta.title ||
      meta.category ||
      (meta.structuredInfo && meta.structuredInfo.length > 0))
  ) {
    latestVideo = mergeCardMetadata(item.video, meta);
    updateVideoMetaIndex(
      latestVideo.videoId,
      latestVideo.title,
      latestVideo.channelName,
      latestVideo.channelUrl
    );
    const metaCardKey = makeSwCardKey(tabId, navGen, jobHash, latestVideo.videoId);
    const prevTrimmedTitle = item.video.title.trim();
    const nextTrimmedTitle = latestVideo.title.trim();
    const titleCorrected = Boolean(
      prevTrimmedTitle &&
        prevTrimmedTitle !== item.video.videoId &&
        nextTrimmedTitle &&
        prevTrimmedTitle !== nextTrimmedTitle
    );
    const normalizeChanKey = (raw: string) =>
      raw.trim().replace(/^@+/, '').replace(/\s+/g, '').toLocaleLowerCase();
    const prevChanKey = normalizeChanKey(item.video.channelName);
    const nextChanKey = normalizeChanKey(latestVideo.channelName);
    const channelCorrected = Boolean(
      item.video.surface === 'shorts' &&
        prevChanKey &&
        nextChanKey &&
        prevChanKey !== nextChanKey
    );
    const identityCorrected = titleCorrected || channelCorrected;
    if (identityCorrected) {
      settledCardRulesByKey.delete(metaCardKey);
      matchedCardRulesByKey.delete(metaCardKey);
      maskedCardKeys.delete(metaCardKey);
    }
    cardInputSigByKey.set(metaCardKey, computeCardInputSig(latestVideo));
    pass1DispatchedCardKeys.add(metaCardKey);
    if (
      identityCorrected ||
      !isSwCardFullySatisfied(tabId, navGen, jobHash, latestVideo.videoId, latestVideo.surface)
    ) {
      const alreadyMasked = maskedCardKeys.has(metaCardKey);
      const pass2MetaPriority = mapPass2MetaWorkerPriority(item.video.priority, alreadyMasked);
      // Fast Pass 2A: evaluate description/tags/category immediately without waiting for thumbnails or /next
      queuePass2EvalVideoJob({
        tabId,
        ruleSetHash: jobHash,
        video: latestVideo,
        workerPriority: pass2MetaPriority,
        resetSettled: identityCorrected || undefined,
      });
    }
  }

  if (isPass2ItemStale(item)) return;
  if (isSwCardSkipPass2(tabId, navGen, jobHash, latestVideo.videoId, latestVideo.surface)) {
    return;
  }

  const limits = getPass2Limits();

  // Queue background `/youtubei/v1/next` attribution in its own decoupled pool (disabled in Page-Data-Only and Low-Traffic modes):
  // - Generic ("People & Blogs" / "Entertainment") cards check Content-ID Music + structured video info.
  // - Rich-entity categories (Gaming, Film & Animation, Movies, Shows, Sports, Education, Travel & Events)
  //   check structured video info (e.g. attached Game like "Grand Theft Auto V", Location, Chapters).
  const shouldCheckMusicAttr = Boolean(
    !cachedSettings.pageDataOnlyMode &&
      !cachedSettings.lowTrafficMode &&
      limits.maxAttrPerTab > 0 &&
      item.fetchVid &&
      needsDescriptionForSurface(latestVideo.surface) &&
      ((!latestVideo.category && (!meta || (!meta.category && !meta.musicAttributionChecked))) ||
        (isRichStructuredInfoCategory(latestVideo.category) &&
          !(latestVideo.structuredInfo && latestVideo.structuredInfo.length > 0) &&
          !meta?.structuredAttrChecked))
  );
  if (shouldCheckMusicAttr) {
    upsertQueueItems(
      pass2AttrQueue,
      [
        {
          ...item,
          video: latestVideo,
          needDesc: false,
          needMusicAttr: true,
          resolvedMeta: meta,
          enqueuedAt: Date.now(),
          enqueueSeq: nextPass2EnqueueSeq++,
        },
      ],
      limits.maxAttrPerTab
    );
    drainPass2AttrQueue();
  }

  // Queue Pass 2B visual thumbnail fetch AFTER Pass 2A metadata resolved so visual jobs always
  // carry the enriched Category/Description/Tags metadata and never overwrite Pass 2A matches.
  const visualCardKey = makeSwCardKey(tabId, navGen, jobHash, latestVideo.videoId);
  if (
    item.needVisual &&
    !visualCompletedCardKeys.has(visualCardKey) &&
    !inFlightVisualJobs.has(visualCardKey)
  ) {
    upsertQueueItems(
      pass2VisualQueue,
      [
        {
          ...item,
          video: latestVideo,
          needDesc: false,
          needMusicAttr: false,
          needVisual: true,
          needCaptions: false,
          resolvedMeta: meta,
          enqueuedAt: Date.now(),
          enqueueSeq: nextPass2EnqueueSeq++,
        },
      ],
      limits.maxVisualPerTab
    );
    drainPass2VisualQueue();
  }

  // Queue decoupled Pass 2C card caption fetch ONLY when the video has caption tracks (or cached
  // /watch captions) AND at least one caption-enabled rule on this surface is still unsatisfied.
  const hasTracksOrPreCaptured = Boolean(
    (meta?.captionTracks && meta.captionTracks.length > 0) ||
      (item.fetchVid && watchCaptionsCache.has(item.fetchVid))
  );
  if (
    !cachedSettings.pageDataOnlyMode &&
    limits.maxCaptionPerTab > 0 &&
    item.fetchVid &&
    hasTracksOrPreCaptured &&
    needsCaptionsForSurface(latestVideo.surface) &&
    hasUnsatisfiedCaptionRule(tabId, navGen, jobHash, latestVideo.videoId, latestVideo.surface) &&
    !captionCompletedCardKeys.has(visualCardKey) &&
    !inFlightCaptionJobs.has(visualCardKey) &&
    !isCardTimedtextCooldownActive()
  ) {
    upsertQueueItems(
      pass2CaptionQueue,
      [
        {
          ...item,
          video: latestVideo,
          needDesc: false,
          needMusicAttr: false,
          needVisual: false,
          needCaptions: true,
          resolvedMeta: meta,
          enqueuedAt: Date.now(),
          enqueueSeq: nextPass2EnqueueSeq++,
        },
      ],
      limits.maxCaptionPerTab
    );
    drainPass2CaptionQueue();
  }
}

async function processPass2AttrItem(item: QueuedPass2Item): Promise<void> {
  if (
    isPass2ItemStale(item) ||
    !item.fetchVid ||
    cachedSettings.pageDataOnlyMode ||
    cachedSettings.lowTrafficMode
  ) {
    return;
  }
  const { tabId, navGen, jobHash } = item;
  if (isSwCardSkipPass2(tabId, navGen, jobHash, item.video.videoId, item.video.surface)) {
    return;
  }
  const wantsMusic = !item.video.category;
  const wantsStructured =
    isRichStructuredInfoCategory(item.video.category) &&
    !(item.video.structuredInfo && item.video.structuredInfo.length > 0);
  if (!wantsMusic && !wantsStructured) return;

  const baseMeta =
    item.resolvedMeta ??
    getCachedCardMetadata(item.fetchVid) ??
    (item.video.category
      ? {
          title: item.video.title,
          channelName: item.video.channelName,
          description: item.video.description ?? '',
          tags: item.video.tags ?? [],
          category: item.video.category,
          structuredInfo: item.video.structuredInfo,
          isLive: Boolean(item.video.isLive),
          isOfficialMusicTrack: item.video.isOfficialMusicTrack,
          isAgeRestricted: item.video.isAgeRestricted,
        }
      : null);
  const attrRes = await fetchCardStructuredAttribution(item.fetchVid, baseMeta, {
    tabBudgetKey: `${tabId}:${navGen}`,
  });
  if (
    !attrRes ||
    isPass2ItemStale(item) ||
    isSwCardSkipPass2(tabId, navGen, jobHash, item.video.videoId, item.video.surface)
  ) {
    return;
  }

  const promotedCategory = attrRes.promotedCategory;
  const mergedStructuredInfo = mergeStructuredVideoInfo(
    item.video.structuredInfo,
    attrRes.structuredInfo
  );
  const prevStructuredSig =
    item.video.structuredInfo?.map((s) => `${s.kind}:${s.label}`).join('|') ?? '';
  const nextStructuredSig = mergedStructuredInfo.map((s) => `${s.kind}:${s.label}`).join('|');
  const structuredAdded = nextStructuredSig !== prevStructuredSig;
  const updatedTags = item.video.tags ? [...item.video.tags] : [];
  let tagsAddedCount = 0;
  for (const cand of [
    ...attrRes.tagsAdded,
    ...(promotedCategory ? [promotedCategory] : []),
  ]) {
    const clean = cand.trim();
    if (clean && !updatedTags.some((t) => t.toLocaleLowerCase() === clean.toLocaleLowerCase())) {
      updatedTags.push(clean);
      tagsAddedCount++;
    }
  }
  const hasChaptersAdded = Boolean(
    attrRes.descriptionWithChapters &&
      attrRes.descriptionWithChapters !== (item.video.description ?? '')
  );

  if (!promotedCategory && !structuredAdded && tagsAddedCount === 0 && !hasChaptersAdded) {
    return;
  }

  swDiag.log(
    'network',
    'debug',
    'pass2_card_attr_resolved',
    'Resolved card attribution & structured video info via /next',
    {
      videoId: item.video.videoId,
      fetchVid: item.fetchVid,
      surface: item.video.surface,
      promotedCategory: promotedCategory ?? null,
      structuredInfoCount: mergedStructuredInfo.length,
      structuredInfoKinds: Array.from(new Set(mergedStructuredInfo.map((s) => s.kind))),
      tagsAddedCount,
      hasChaptersAdded,
    }
  );

  const enrichedVideo: VideoCardInput = {
    ...item.video,
    description: hasChaptersAdded ? attrRes.descriptionWithChapters : item.video.description,
    category: item.video.category ?? promotedCategory ?? undefined,
    structuredInfo: mergedStructuredInfo.length > 0 ? mergedStructuredInfo : undefined,
    tags: updatedTags.length > 0 ? updatedTags.slice(0, 40) : undefined,
    isOfficialMusicTrack:
      Boolean(item.video.isOfficialMusicTrack || promotedCategory === 'Music') || undefined,
  };
  const attrCardKey = makeSwCardKey(tabId, navGen, jobHash, enrichedVideo.videoId);
  cardInputSigByKey.set(attrCardKey, computeCardInputSig(enrichedVideo));
  const alreadyMasked = maskedCardKeys.has(attrCardKey);
  const attrPriority = mapPass2MetaWorkerPriority(item.video.priority, alreadyMasked);
  queuePass2EvalVideoJob({
    tabId,
    ruleSetHash: jobHash,
    video: enrichedVideo,
    workerPriority: attrPriority,
  });
}

async function processPass2VisualItem(item: QueuedPass2Item): Promise<void> {
  if (isPass2ItemStale(item)) return;
  const { tabId, navGen, jobHash } = item;
  const cardKey = makeSwCardKey(tabId, navGen, jobHash, item.video.videoId);
  if (
    isSwCardSkipPass2(tabId, navGen, jobHash, item.video.videoId, item.video.surface) ||
    visualCompletedCardKeys.has(cardKey) ||
    inFlightVisualJobs.has(cardKey)
  ) {
    return;
  }

  const thumbFrames =
    item.video.surface === 'watch'
      ? await fetchThumbnailAsBase64(item.video.thumbnailUrl, item.fetchVid ?? undefined).then((f) =>
          f ? [f] : []
        )
      : await fetchVideoThumbnailsAsBase64(item.video.thumbnailUrl, item.fetchVid ?? undefined, {
          singleCoverOnly: Boolean(cachedSettings.lowTrafficMode),
        });
  const thumb = thumbFrames[0];
  if (!thumb) {
    if (!isPass2ItemStale(item)) {
      swDiag.log(
        'network',
        'debug',
        'pass2_thumbnail_fetch_empty',
        'Pass 2B thumbnail fetch returned no usable image frames',
        {
          videoId: item.video.videoId,
          fetchVid: item.fetchVid,
          surface: item.video.surface,
        }
      );
    }
    return;
  }
  if (isPass2ItemStale(item)) return;
  if (
    isSwCardSkipPass2(tabId, navGen, jobHash, item.video.videoId, item.video.surface) ||
    visualCompletedCardKeys.has(cardKey) ||
    inFlightVisualJobs.has(cardKey)
  ) {
    return;
  }

  // Merge any freshly promoted cached metadata (e.g. Music attribution) right before dispatching visual job
  const cachedMeta = item.fetchVid ? getCachedCardMetadata(item.fetchVid) : undefined;
  const latestVideo =
    cachedMeta &&
    (cachedMeta.description ||
      cachedMeta.tags.length > 0 ||
      cachedMeta.title ||
      cachedMeta.category ||
      (cachedMeta.structuredInfo && cachedMeta.structuredInfo.length > 0))
      ? mergeCardMetadata(item.video, cachedMeta)
      : item.video;

  const alreadyMasked = maskedCardKeys.has(cardKey);
  inFlightVisualJobs.set(cardKey, Date.now());
  sendToOffscreen({
    type: 'EVALUATE_VIDEO_VISUAL_JOB',
    tabId,
    ruleSetHash: jobHash,
    video: latestVideo,
    workerPriority: mapPass2SecondaryWorkerPriority(item.video.priority, alreadyMasked),
    thumbnailBase64: thumb,
    thumbnailFramesBase64: thumbFrames,
  });
}

function drainPass2MetaQueue(): void {
  if (isEvaluationPausedForModelLoad() || cachedSettings.pageDataOnlyMode) return;
  const { metaConcurrency } = getPass2Limits();
  while (activePass2MetaWorkers < metaConcurrency && pass2MetaQueue.length > 0) {
    const next = popBestPass2Item(pass2MetaQueue);
    if (!next) break;
    activePass2MetaWorkers++;
    void processPass2MetaItem(next).finally(() => {
      activePass2MetaWorkers--;
      if (pass2MetaQueue.length > 0) {
        drainPass2MetaQueue();
      }
    });
  }
}

function drainPass2AttrQueue(): void {
  if (
    isEvaluationPausedForModelLoad() ||
    cachedSettings.pageDataOnlyMode ||
    cachedSettings.lowTrafficMode
  ) {
    return;
  }
  const { attrConcurrency } = getPass2Limits();
  while (activePass2AttrWorkers < attrConcurrency && pass2AttrQueue.length > 0) {
    const next = popBestPass2Item(pass2AttrQueue);
    if (!next) break;
    activePass2AttrWorkers++;
    void processPass2AttrItem(next).finally(() => {
      activePass2AttrWorkers--;
      if (pass2AttrQueue.length > 0) {
        drainPass2AttrQueue();
      }
    });
  }
}

async function processPass2CaptionItem(item: QueuedPass2Item): Promise<void> {
  if (isPass2ItemStale(item) || !item.fetchVid || cachedSettings.pageDataOnlyMode) return;
  const { tabId, navGen, jobHash } = item;
  const cardKey = makeSwCardKey(tabId, navGen, jobHash, item.video.videoId);
  if (
    isSwCardSkipPass2(tabId, navGen, jobHash, item.video.videoId, item.video.surface) ||
    captionCompletedCardKeys.has(cardKey) ||
    inFlightCaptionJobs.has(cardKey) ||
    !hasUnsatisfiedCaptionRule(tabId, navGen, jobHash, item.video.videoId, item.video.surface)
  ) {
    return;
  }

  const cachedMeta = getCachedCardMetadata(item.fetchVid) ?? item.resolvedMeta ?? null;
  const preCaptured = watchCaptionsCache.get(item.fetchVid);
  const tracks = cachedMeta?.captionTracks ?? preCaptured?.tracks;

  if (!preCaptured && (!tracks || tracks.length === 0)) {
    captionCompletedCardKeys.add(cardKey);
    return;
  }

  const captionData = await fetchCardCaptionsForVideo(item.fetchVid, tracks, preCaptured, {
    tabBudgetKey: `${tabId}:${navGen}`,
  });
  if (isPass2ItemStale(item)) return;

  if (!captionData || captionData.segments.length === 0) {
    if (!isCardTimedtextCooldownActive()) {
      if (
        captionCompletedCardKeys.size >= MAX_SETTLED_CARD_TRACK &&
        !captionCompletedCardKeys.has(cardKey)
      ) {
        captionCompletedCardKeys.clear();
      }
      captionCompletedCardKeys.add(cardKey);
    }
    return;
  }

  if (
    isSwCardSkipPass2(tabId, navGen, jobHash, item.video.videoId, item.video.surface) ||
    captionCompletedCardKeys.has(cardKey) ||
    inFlightCaptionJobs.has(cardKey) ||
    !hasUnsatisfiedCaptionRule(tabId, navGen, jobHash, item.video.videoId, item.video.surface)
  ) {
    return;
  }

  const latestMeta = getCachedCardMetadata(item.fetchVid) ?? cachedMeta;
  const latestVideo =
    latestMeta &&
    (latestMeta.description ||
      latestMeta.tags.length > 0 ||
      latestMeta.title ||
      latestMeta.category ||
      (latestMeta.structuredInfo && latestMeta.structuredInfo.length > 0))
      ? mergeCardMetadata(item.video, latestMeta)
      : item.video;

  const alreadyMasked = maskedCardKeys.has(cardKey);
  inFlightCaptionJobs.set(cardKey, Date.now());
  sendToOffscreen({
    type: 'EVALUATE_VIDEO_CAPTIONS_JOB',
    tabId,
    ruleSetHash: jobHash,
    video: latestVideo,
    workerPriority: mapPass2SecondaryWorkerPriority(item.video.priority, alreadyMasked),
    captionSegments: captionData.segments,
    captionLanguage: captionData.languageCode,
  });
}

function drainPass2VisualQueue(): void {
  if (isEvaluationPausedForModelLoad()) return;
  pruneStaleInFlightVisualJobs();
  const { visualConcurrency } = getPass2Limits();
  while (
    activePass2VisualWorkers < visualConcurrency &&
    activePass2VisualWorkers + inFlightVisualJobs.size < MAX_IN_FLIGHT_VISUAL_JOBS &&
    pass2VisualQueue.length > 0
  ) {
    const next = popBestPass2Item(pass2VisualQueue, 'visual');
    if (!next) break;
    activePass2VisualWorkers++;
    void processPass2VisualItem(next).finally(() => {
      activePass2VisualWorkers--;
      if (pass2VisualQueue.length > 0) {
        drainPass2VisualQueue();
      }
    });
  }
}

function drainPass2CaptionQueue(): void {
  if (isEvaluationPausedForModelLoad() || cachedSettings.pageDataOnlyMode) return;
  pruneStaleInFlightCaptionJobs();
  if (isCardTimedtextCooldownActive()) return;
  const { captionConcurrency } = getPass2Limits();
  while (
    activePass2CaptionWorkers < captionConcurrency &&
    activePass2CaptionWorkers + inFlightCaptionJobs.size < MAX_IN_FLIGHT_CAPTION_JOBS &&
    pass2CaptionQueue.length > 0
  ) {
    const next = popBestPass2Item(pass2CaptionQueue, 'caption');
    if (!next) break;
    activePass2CaptionWorkers++;
    void processPass2CaptionItem(next).finally(() => {
      activePass2CaptionWorkers--;
      if (pass2CaptionQueue.length > 0 && !isCardTimedtextCooldownActive()) {
        drainPass2CaptionQueue();
      }
    });
  }
}

function enqueuePass2Items(items: QueuedPass2Item[]): void {
  if (items.length === 0) return;
  const limits = getPass2Limits();
  const metaItems: QueuedPass2Item[] = [];
  const attrItems: QueuedPass2Item[] = [];
  const visualItems: QueuedPass2Item[] = [];
  const captionItems: QueuedPass2Item[] = [];

  for (const item of items) {
    if (item.needDesc && item.fetchVid && limits.maxMetaPerTab > 0) {
      metaItems.push(item);
      // For currently visible viewport cards & active/next Shorts, run thumbnail visual AI
      // (i.ytimg.com, cookieless) in parallel with rate-limited /player metadata lookups so the
      // top-most thumbnails never stall behind sequential 1.5 req/s metadata API fetches.
      if (item.video.priority <= 1 && item.needVisual && limits.maxVisualPerTab > 0) {
        visualItems.push({
          ...item,
          needDesc: false,
          needMusicAttr: false,
          needVisual: true,
          needCaptions: false,
          enqueueSeq: nextPass2EnqueueSeq++,
        });
      }
    } else {
      if (item.needMusicAttr && item.fetchVid && limits.maxAttrPerTab > 0) {
        attrItems.push(item);
      }
      if (item.needVisual && limits.maxVisualPerTab > 0) {
        visualItems.push(item);
      }
      if (item.needCaptions && item.fetchVid && limits.maxCaptionPerTab > 0) {
        captionItems.push(item);
      }
    }
  }

  if (metaItems.length > 0) {
    upsertQueueItems(pass2MetaQueue, metaItems, limits.maxMetaPerTab);
    drainPass2MetaQueue();
  }
  if (attrItems.length > 0) {
    upsertQueueItems(pass2AttrQueue, attrItems, limits.maxAttrPerTab);
    drainPass2AttrQueue();
  }
  if (visualItems.length > 0) {
    upsertQueueItems(pass2VisualQueue, visualItems, limits.maxVisualPerTab);
    drainPass2VisualQueue();
  }
  if (captionItems.length > 0) {
    upsertQueueItems(pass2CaptionQueue, captionItems, limits.maxCaptionPerTab);
    drainPass2CaptionQueue();
  }
}

async function handleContentMessage(tabId: number, msg: ContentToSwMessage): Promise<void> {
  await loadInitialState();
  if (!hasAcceptedConsent(cachedSettings)) return;

  switch (msg.type) {
    case 'PAGE_NAVIGATED': {
      tabNavGeneration.set(tabId, (tabNavGeneration.get(tabId) ?? 0) + 1);
      resetTabNavigationBudget(tabId);
      resetTabStats(tabId);
      clearSwCardProgressForTab(tabId);
      clearPass2QueueForTab(tabId);
      sendToOffscreen({ type: 'CANCEL_TAB_JOBS', tabId });
      drainPass2VisualQueue();
      drainPass2CaptionQueue();
      if (msg.surface !== 'watch') {
        activeWatchContexts.delete(tabId);
      }
      let navPathname = '';
      try {
        navPathname = new URL(msg.url, 'https://www.youtube.com').pathname;
      } catch {
        navPathname = '';
      }
      const pageType = classifyYouTubePageType(navPathname);
      swDiag.log('dom', 'debug', 'page_navigated', `Tab navigated to ${msg.surface} (${pageType})`, {
        tabId,
        surface: msg.surface,
        pageType,
        pathname: navPathname || undefined,
      });
      break;
    }

    case 'FEED_VIEW_RESET': {
      if (msg.surface !== 'feed') break;
      tabNavGeneration.set(tabId, (tabNavGeneration.get(tabId) ?? 0) + 1);
      resetTabNavigationBudget(tabId);
      resetTabStats(tabId);
      clearSwCardProgressForTab(tabId);
      clearPass2QueueForTab(tabId);
      sendToOffscreen({ type: 'CANCEL_TAB_JOBS', tabId });
      drainPass2VisualQueue();
      drainPass2CaptionQueue();
      swDiag.log(
        'dom',
        'debug',
        'feed_view_reset',
        'Feed filter chip switched; cleared stale off-chip evaluation backlog',
        {
          tabId,
          surface: msg.surface,
        }
      );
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
      if (!cachedSettings.masterEnabled || isEvaluationPausedForModelLoad()) return;
      const effectiveRules = getEffectiveActiveRules();
      const activeRules = effectiveRules.filter((r) => r.enabled);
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
              visualEvaluated: true,
            },
          });
        }
        return;
      }

      // Capture navigation generation & rule hash BEFORE awaiting offscreen creation so rapid
      // Back/Forward clicks never dispatch stale jobs from an abandoned page after CANCEL_TAB_JOBS!
      const navGen = tabNavGeneration.get(tabId) ?? 0;
      const jobHash = currentRuleSetHash;
      await ensureOffscreenDocument();
      if (
        isEvaluationPausedForModelLoad() ||
        currentRuleSetHash !== jobHash ||
        (tabNavGeneration.get(tabId) ?? 0) !== navGen ||
        !hasLiveContentPort(tabId)
      ) {
        return;
      }
      if (lastOffscreenRuleSetHash !== jobHash) {
        lastOffscreenRuleSetHash = jobHash;
        sendToOffscreen({
          type: 'UPDATE_RULES',
          rules: getEffectiveActiveRules(),
          ruleSetHash: jobHash,
        });
      }

      // Pass 1 (Instant, zero network wait): merge any RAM-cached metadata synchronously so
      // navigating Back to /results evaluates in a single pass with zero mask flicker!
      const pass2Items: QueuedPass2Item[] = [];
      const batchNow = Date.now();

      for (const video of msg.videos) {
        const fetchVid = resolveCardFetchVideoId(video);
        const hasAuthoritativeMeta =
          Boolean(video.metadataFromPage) ||
          (video.surface === 'watch'
            ? Boolean(
                video.category ||
                  (video.description && video.tags && video.tags.length > 0)
              )
            : video.surface === 'shorts' &&
              Boolean(video.category && video.tags && video.tags.length > 0 && video.description));
        const isUnhydratedShort =
          video.surface === 'shorts' &&
          (!video.title.trim() || video.title.trim() === video.videoId);
        const wantsPlayerMeta = Boolean(
          fetchVid &&
            (needsPlayerMetaForSurface(video.surface) || isUnhydratedShort) &&
            !hasAuthoritativeMeta
        );
        const wantsDesc = Boolean(
          fetchVid && needsDescriptionForSurface(video.surface) && !hasAuthoritativeMeta
        );
        const wantsCaptions = Boolean(fetchVid && needsCaptionsForSurface(video.surface));

        const cardKey = makeSwCardKey(tabId, navGen, jobHash, video.videoId);
        const cachedMeta =
          fetchVid && (wantsPlayerMeta || needsDescriptionForSurface(video.surface))
            ? getCachedCardMetadata(fetchVid)
            : undefined;
        const pass1Video =
          cachedMeta &&
          (cachedMeta.description ||
            cachedMeta.tags.length > 0 ||
            cachedMeta.title ||
            cachedMeta.category ||
            (cachedMeta.structuredInfo && cachedMeta.structuredInfo.length > 0))
            ? mergeCardMetadata(video, cachedMeta)
            : video;

        const inputSig = computeCardInputSig(pass1Video);
        const prevInputSig = cardInputSigByKey.get(cardKey);
        const inputMetadataChanged = prevInputSig !== undefined && prevInputSig !== inputSig;
        if (cardInputSigByKey.size >= MAX_SETTLED_CARD_TRACK && !cardInputSigByKey.has(cardKey)) {
          const oldest = cardInputSigByKey.keys().next().value;
          if (oldest) cardInputSigByKey.delete(oldest);
        }
        cardInputSigByKey.set(cardKey, inputSig);
        if (inputMetadataChanged) {
          const prevTitle = prevInputSig?.split('\u0000', 1)[0] ?? '';
          const nextTitle = pass1Video.title;
          const preserveWatchVisual = Boolean(
            video.surface === 'watch' &&
              !(
                prevTitle &&
                prevTitle !== video.videoId &&
                nextTitle &&
                nextTitle !== video.videoId &&
                prevTitle !== nextTitle
              )
          );
          settledCardRulesByKey.delete(cardKey);
          matchedCardRulesByKey.delete(cardKey);
          maskedCardKeys.delete(cardKey);
          pass1DispatchedCardKeys.delete(cardKey);
          pass1CompletedCardKeys.delete(cardKey);
          if (!preserveWatchVisual) {
            visualCompletedCardKeys.delete(cardKey);
            inFlightVisualJobs.delete(cardKey);
          }
          captionCompletedCardKeys.delete(cardKey);
          inFlightCaptionJobs.delete(cardKey);
        }

        updateVideoMetaIndex(
          pass1Video.videoId,
          pass1Video.title,
          pass1Video.channelName,
          pass1Video.channelUrl
        );

        // Viewport-only Pass 2 gating: off-screen feed/sidebar cards (priority > 2) stay on Pass 1
        // passive page data until scrolled near the viewport. Also skip Pass 2 once a Filter hides the card.
        const isViewportEligibleForPass2 =
          video.priority <= 2 || video.surface === 'shorts' || video.surface === 'watch';
        const allowBackgroundYouTubeApi = !cachedSettings.pageDataOnlyMode;
        const skipAllPass2ForCard =
          !isViewportEligibleForPass2 ||
          isSwCardSkipPass2(tabId, navGen, jobHash, video.videoId, video.surface);

        const needVisual =
          !skipAllPass2ForCard &&
          needsVisualForSurface(video.surface) &&
          !visualCompletedCardKeys.has(cardKey) &&
          !inFlightVisualJobs.has(cardKey);
        const needDesc =
          !skipAllPass2ForCard &&
          allowBackgroundYouTubeApi &&
          wantsPlayerMeta &&
          cachedMeta === undefined;
        const deferPass1ForShortMeta =
          isUnhydratedShort &&
          needDesc &&
          !pass1Video.title.trim() &&
          !pass1Video.channelName.trim();

        const isAlreadyPass1Evaluated =
          !inputMetadataChanged &&
          prevInputSig === inputSig &&
          pass1DispatchedCardKeys.has(cardKey);
        const isPromotedInFlightPass1 = Boolean(
          isAlreadyPass1Evaluated &&
            pass1Video.priority <= 1 &&
            !pass1CompletedCardKeys.has(cardKey)
        );

        if ((!isAlreadyPass1Evaluated || isPromotedInFlightPass1) && !deferPass1ForShortMeta) {
          if (
            pass1DispatchedCardKeys.size >= MAX_SETTLED_CARD_TRACK &&
            !pass1DispatchedCardKeys.has(cardKey)
          ) {
            pass1DispatchedCardKeys.clear();
          }
          pass1DispatchedCardKeys.add(cardKey);
          sendToOffscreen({
            type: 'EVALUATE_VIDEO_JOB',
            tabId,
            ruleSetHash: jobHash,
            video: pass1Video,
            resetSettled: inputMetadataChanged || undefined,
          });
        }

        const needMusicAttr = Boolean(
          !skipAllPass2ForCard &&
            allowBackgroundYouTubeApi &&
            !cachedSettings.lowTrafficMode &&
            fetchVid &&
            needsDescriptionForSurface(video.surface) &&
            !needDesc &&
            ((wantsDesc &&
              !pass1Video.category &&
              cachedMeta &&
              !cachedMeta.category &&
              !cachedMeta.musicAttributionChecked) ||
              (isRichStructuredInfoCategory(pass1Video.category) &&
                !(pass1Video.structuredInfo && pass1Video.structuredInfo.length > 0) &&
                !cachedMeta?.structuredAttrChecked))
        );
        const needCaptions = Boolean(
          !skipAllPass2ForCard &&
            allowBackgroundYouTubeApi &&
            wantsCaptions &&
            !needDesc &&
            fetchVid &&
            ((cachedMeta?.captionTracks && cachedMeta.captionTracks.length > 0) ||
              watchCaptionsCache.has(fetchVid)) &&
            !captionCompletedCardKeys.has(cardKey) &&
            !inFlightCaptionJobs.has(cardKey) &&
            hasUnsatisfiedCaptionRule(tabId, navGen, jobHash, video.videoId, video.surface)
        );
        if (needVisual || needDesc || needMusicAttr || needCaptions) {
          pass2Items.push({
            tabId,
            navGen,
            jobHash,
            video: pass1Video,
            fetchVid,
            needVisual,
            needDesc,
            needMusicAttr,
            needCaptions,
            resolvedMeta: cachedMeta ?? undefined,
            enqueuedAt: batchNow,
            enqueueSeq: nextPass2EnqueueSeq++,
          });
        }
      }

      if (pass2Items.length > 0) {
        enqueuePass2Items(pass2Items);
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
      sandboxVideoBundleCache.delete(msg.videoId);
      await dispatchCachedWatchCaptions(tabId, msg.videoId);
      break;
    }

    case 'WATCH_CAPTIONS_CUES': {
      const existing = watchCaptionsCache.get(msg.videoId) ?? {};
      existing.cues = msg.cues;
      watchCaptionsCache.set(msg.videoId, existing);
      sandboxVideoBundleCache.delete(msg.videoId);
      await dispatchCachedWatchCaptions(tabId, msg.videoId);
      break;
    }

    case 'WATCH_RECHECK_CAPTIONS': {
      await dispatchCachedWatchCaptions(tabId, msg.videoId);
      break;
    }

    case 'WATCH_LIVE_CAPTION': {
      if (!cachedSettings.masterEnabled || isEvaluationPausedForModelLoad()) return;
      const hasWatchCaptionRule = getEffectiveActiveRules().some(
        (r) => r.enabled && r.type === 'filter' && r.surfaces.watch && r.modalities.captions
      );
      if (!hasWatchCaptionRule) return;

      const navGen = tabNavGeneration.get(tabId) ?? 0;
      await ensureOffscreenDocument();
      if (
        isEvaluationPausedForModelLoad() ||
        (tabNavGeneration.get(tabId) ?? 0) !== navGen ||
        !hasLiveContentPort(tabId)
      ) {
        return;
      }
      if (lastOffscreenRuleSetHash !== currentRuleSetHash) {
        lastOffscreenRuleSetHash = currentRuleSetHash;
        sendToOffscreen({
          type: 'UPDATE_RULES',
          rules: getEffectiveActiveRules(),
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
      if (!cachedSettings.masterEnabled || !cachedSettings.aiEnabled || isEvaluationPausedForModelLoad()) return;
      const hasWatchVisualRule = getEffectiveActiveRules().some(
        (r) => r.enabled && r.type === 'filter' && r.surfaces.watch && r.modalities.visual
      );
      if (!hasWatchVisualRule) return;
      if (
        currentModelStatus.state === 'not_downloaded' ||
        currentModelStatus.state === 'paused' ||
        currentModelStatus.state === 'deleting' ||
        currentModelStatus.state === 'error'
      ) {
        return;
      }

      const navGen = tabNavGeneration.get(tabId) ?? 0;
      await ensureOffscreenDocument();
      if (
        isEvaluationPausedForModelLoad() ||
        (tabNavGeneration.get(tabId) ?? 0) !== navGen ||
        !hasLiveContentPort(tabId)
      ) {
        return;
      }
      if (lastOffscreenRuleSetHash !== currentRuleSetHash) {
        lastOffscreenRuleSetHash = currentRuleSetHash;
        sendToOffscreen({
          type: 'UPDATE_RULES',
          rules: getEffectiveActiveRules(),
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
      queueTotalsIncrement({ watchPauses: 1 });
      queueActivityLog({
        timestamp: Date.now(),
        videoId: msg.videoId,
        title: msg.title,
        channelName: msg.channelName,
        surface: 'watch',
        action: 'watch_paused',
        ruleId: msg.match.ruleId,
        ruleName: msg.match.ruleName,
        modality: msg.match.modality,
        matchSource: msg.match.matchSource,
        matchedExcerpt: msg.match.matchedExcerpt,
        matchDetail: msg.match.matchDetail,
        score: msg.match.score,
      });
      swDiag.log('eval', 'info', 'watch_pause_triggered', 'Paused Watch playback on filter rule match', {
        tabId,
        videoId: msg.videoId,
        ruleId: msg.match.ruleId,
        ruleName: msg.match.ruleName,
        modality: msg.match.modality,
        matchSource: msg.match.matchSource ?? null,
        matchedExcerpt: msg.match.matchedExcerpt ?? null,
        matchDetail: msg.match.matchDetail ?? null,
        score: Number(msg.match.score.toFixed(3)),
      });
      break;
    }

    case 'RECORD_SHORTS_AD_BLOCKED': {
      if (
        !hasAcceptedConsent(cachedSettings) ||
        !cachedSettings.masterEnabled ||
        !cachedSettings.hideShortsAds
      ) {
        break;
      }
      const surface = msg.surface ?? 'shorts';
      const adKey = `${tabId}:${msg.videoId}:${SHORTS_AD_RULE_ID}`;
      if (loggedSessionEvents.has(adKey)) break;
      loggedSessionEvents.add(adKey);
      const tabStat = getOrCreateTabStats(tabId);
      tabStat.scannedIds.add(msg.videoId);
      tabStat.blockedIds.add(msg.videoId);
      sessionCounters.videosScanned++;
      sessionCounters.videosBlocked++;
      queueTotalsIncrement({ videosScanned: 1, videosBlocked: 1 });
      queueActivityLog({
        timestamp: Date.now(),
        videoId: msg.videoId,
        title: msg.title || (surface === 'shorts' ? 'Sponsored Short' : 'Sponsored Video'),
        channelName: msg.channelName || 'Sponsored',
        surface,
        action: 'blocked',
        ruleId: SHORTS_AD_RULE_ID,
        ruleName: SHORTS_AD_RULE_NAME,
        modality: 'shorts_ad',
        matchSource: 'shorts_ad',
        score: 1,
      });
      swDiag.log(
        'dom',
        'info',
        'shorts_ad_blocked',
        `Blocked sponsored ${surface === 'shorts' ? 'Short' : 'video'} via Hide Sponsored Videos`,
        {
          tabId,
          videoId: msg.videoId,
          surface,
          ...(msg.reason ? { reason: msg.reason } : {}),
          ...(typeof msg.isCow === 'boolean' ? { isCow: msg.isCow } : {}),
        }
      );
      if (loggedSessionEvents.size > 4000) {
        loggedSessionEvents.clear();
      }
      break;
    }

    case 'YT_INNERTUBE_CONFIG': {
      setInnertubeClientConfig({
        apiKey: msg.apiKey,
        clientVersion: msg.clientVersion,
      });
      break;
    }

    case 'PAGE_STATS_UPDATED': {
      tabReportedPageStats.set(tabId, msg.stats);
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
      clearOffscreenRecoveryTimer();
      lastObservedWorkerCompletedJobs = -1;
      noteWorkerActivity(true);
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
          if (
            queued.type === 'DOWNLOAD_MODEL_PACK' ||
            queued.type === 'RESUME_MODEL_DOWNLOAD'
          ) {
            hasQueuedDownload = true;
            pendingOffscreenQueue.splice(i, 1);
          } else if (
            // INIT_ENGINE already pushes the latest rules & settings to a fresh worker;
            // drop redundant pre-boot cancels/rule-syncs and stale-hash video jobs!
            queued.type === 'CANCEL_ALL_VIDEO_JOBS' ||
            queued.type === 'UPDATE_RULES' ||
            queued.type === 'UPDATE_SETTINGS' ||
            ((queued.type === 'EVALUATE_VIDEO_JOB' ||
              queued.type === 'EVALUATE_VIDEO_VISUAL_JOB' ||
              queued.type === 'EVALUATE_VIDEO_CAPTIONS_JOB') &&
              queued.ruleSetHash &&
              currentRuleSetHash &&
              queued.ruleSetHash !== currentRuleSetHash)
          ) {
            pendingOffscreenQueue.splice(i, 1);
          }
        }
        try {
          offscreenPort.postMessage({
            type: 'INIT_ENGINE',
            settings: cachedSettings,
            rules: getEffectiveActiveRules(),
            downloadIfMissing: hasQueuedDownload,
          } satisfies SwToOffscreenMessage);
        } catch {
          offscreenPort = null;
          offscreenReady = false;
          clearWorkerLivenessTimers();
          void bootOffscreen(hasQueuedDownload);
          return;
        }
        offscreenReady = true;
        inFlightVisualJobs.clear();
        inFlightCaptionJobs.clear();
        flushOffscreenQueue();
        drainPass2VisualQueue();
        drainPass2CaptionQueue();
        if (needsTabReevalAfterRecovery) {
          needsTabReevalAfterRecovery = false;
          if (cachedSettings.masterEnabled) {
            resetAllTabStats();
            clearAllSwCardProgress();
            clearAllPass2Queue();
            const pausedForModel = isEvaluationPausedForModelLoad();
            tabsPausedForModelBusy = pausedForModel;
            broadcastToAllTabs({
              type: 'RULES_OR_SETTINGS_UPDATED',
              rules: getEffectiveActiveRules(),
              settings: cachedSettings,
              ruleSetHash: currentRuleSetHash,
              reason: pausedForModel ? 'model_loading' : 'recovery',
              modelLoading: pausedForModel,
            });
          }
        }
      });
      break;
    }

    case 'WORKER_PONG': {
      if (workerPingTimeoutTimer !== null) {
        clearTimeout(workerPingTimeoutTimer);
        workerPingTimeoutTimer = null;
      }
      if (activeWorkerPingId && msg.pingId !== activeWorkerPingId) {
        break;
      }
      activeWorkerPingId = null;
      consecutiveWorkerPingTimeouts = 0;

      if (awaitingWorkerResponseSince === null) {
        break;
      }

      const observedProgress = msg.progressCounter ?? msg.completedJobsCount;

      if (!msg.processingQueue && msg.queueDepth === 0 && pendingRuleTests.size === 0) {
        // Worker already finished or dropped stale/cancelled jobs cleanly
        lastObservedWorkerCompletedJobs = observedProgress;
        lastObservedWorkerProgressAt = Date.now();
        awaitingWorkerResponseSince = null;
        clearWorkerLivenessTimers();
        break;
      }

      const now = Date.now();
      if (observedProgress !== lastObservedWorkerCompletedJobs) {
        // Worker is actively finishing jobs (or advancing sub-job WASM chunks):
        // update progress timestamp and never falsely restart a healthy busy worker!
        lastObservedWorkerCompletedJobs = observedProgress;
        lastObservedWorkerProgressAt = now;
        scheduleWorkerLivenessCheck(WORKER_PING_RETRY_DELAY_MS);
        break;
      }

      const stalledMs = now - Math.max(awaitingWorkerResponseSince, lastObservedWorkerProgressAt);
      if (
        decideWorkerPongStall({
          processingQueue: msg.processingQueue,
          stalledMs,
          modelState: msg.modelState,
        }) === 'recover'
      ) {
        recoverStalledOffscreen('worker_queue_stalled', {
          stalledMs,
          queueDepth: msg.queueDepth,
          processingQueue: msg.processingQueue,
          completedJobsCount: msg.completedJobsCount,
          workerModelState: msg.modelState,
        });
      } else {
        scheduleWorkerLivenessCheck(WORKER_PING_RETRY_DELAY_MS);
      }
      break;
    }

    case 'MODEL_STATUS': {
      noteWorkerActivity(false);
      applyModelStatusUpdate(msg.status, {
        reconnected: msg.reconnected,
        fromWorker: true,
      });
      break;
    }

    case 'VIDEO_RESULT': {
      noteWorkerActivity(true);
      const { tabId, result } = msg;
      const resolvedMeta = videoMetaIndex.get(result.videoId);
      sendToTab(tabId, {
        type: 'VIDEO_EVALUATED',
        result,
        meta:
          resolvedMeta && (resolvedMeta.title || resolvedMeta.channelName || resolvedMeta.channelUrl)
            ? {
                title: resolvedMeta.title,
                channelName: resolvedMeta.channelName,
                channelUrl: resolvedMeta.channelUrl,
              }
            : undefined,
      });

      if (result.ruleSetHash && currentRuleSetHash && result.ruleSetHash !== currentRuleSetHash) {
        break;
      }

      recordSwCardResult(tabId, tabNavGeneration.get(tabId) ?? 0, result);
      if (result.visualEvaluated) {
        drainPass2VisualQueue();
      }

      const tabStat = getOrCreateTabStats(tabId);
      tabStat.scannedIds.add(result.videoId);
      if (result.topFilter) {
        tabStat.blockedIds.add(result.videoId);
        tabStat.highlightedIds.delete(result.videoId);
      } else {
        tabStat.blockedIds.delete(result.videoId);
        if (result.topHighlighter) {
          tabStat.highlightedIds.add(result.videoId);
        } else {
          tabStat.highlightedIds.delete(result.videoId);
        }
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
      const filterMatchCount = result.allMatches.filter((m) => m.ruleType === 'filter').length;
      const highlighterMatchCount = result.allMatches.filter(
        (m) => m.ruleType === 'highlighter'
      ).length;

      if (result.topFilter) {
        const blockKey = `${tabId}:${result.videoId}:${result.ruleSetHash}:blocked:${result.topFilter.ruleId}`;
        if (!loggedSessionEvents.has(blockKey)) {
          loggedSessionEvents.add(blockKey);
          sessionCounters.videosBlocked++;
          blockedDelta = 1;
          queueActivityLog({
            timestamp: Date.now(),
            videoId: result.videoId,
            title,
            channelName,
            surface: result.surface,
            action: 'blocked',
            ruleId: result.topFilter.ruleId,
            ruleName: result.topFilter.ruleName,
            modality: result.topFilter.modality,
            matchSource: result.topFilter.matchSource,
            matchedExcerpt: result.topFilter.matchedExcerpt,
            matchDetail: result.topFilter.matchDetail,
            matchedRuleCount: filterMatchCount > 1 ? filterMatchCount : undefined,
            score: result.topFilter.score,
          });
        }
      } else if (result.topHighlighter) {
        const hlKey = `${tabId}:${result.videoId}:${result.ruleSetHash}:highlighted:${result.topHighlighter.ruleId}`;
        if (!loggedSessionEvents.has(hlKey)) {
          loggedSessionEvents.add(hlKey);
          sessionCounters.videosHighlighted++;
          highlightedDelta = 1;
          queueActivityLog({
            timestamp: Date.now(),
            videoId: result.videoId,
            title,
            channelName,
            surface: result.surface,
            action: 'highlighted',
            ruleId: result.topHighlighter.ruleId,
            ruleName: result.topHighlighter.ruleName,
            modality: result.topHighlighter.modality,
            matchSource: result.topHighlighter.matchSource,
            matchedExcerpt: result.topHighlighter.matchedExcerpt,
            matchDetail: result.topHighlighter.matchDetail,
            matchedRuleCount: highlighterMatchCount > 1 ? highlighterMatchCount : undefined,
            score: result.topHighlighter.score,
          });
        }
      }

      if (scannedDelta > 0 || blockedDelta > 0 || highlightedDelta > 0) {
        queueTotalsIncrement({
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

    case 'VISUAL_JOB_DONE': {
      noteWorkerActivity(true);
      const navGen = tabNavGeneration.get(msg.tabId) ?? 0;
      const cardKey = makeSwCardKey(msg.tabId, navGen, msg.ruleSetHash, msg.videoId);
      if (!inFlightVisualJobs.delete(cardKey)) {
        const prefix = `${msg.tabId}:`;
        const suffix = `:${msg.ruleSetHash}:${msg.videoId}`;
        for (const key of inFlightVisualJobs.keys()) {
          if (key.startsWith(prefix) && key.endsWith(suffix)) {
            inFlightVisualJobs.delete(key);
          }
        }
      }
      if (msg.evaluated && (!currentRuleSetHash || msg.ruleSetHash === currentRuleSetHash)) {
        if (
          visualCompletedCardKeys.size >= MAX_SETTLED_CARD_TRACK &&
          !visualCompletedCardKeys.has(cardKey)
        ) {
          visualCompletedCardKeys.clear();
        }
        visualCompletedCardKeys.add(cardKey);
        removeCardFromPass2VisualQueue(msg.tabId, msg.ruleSetHash, msg.videoId);
        sendToTab(msg.tabId, {
          type: 'VIDEO_VISUAL_DONE',
          videoId: msg.videoId,
          ruleSetHash: msg.ruleSetHash,
        });
      }
      drainPass2VisualQueue();
      break;
    }

    case 'CAPTIONS_JOB_DONE': {
      noteWorkerActivity(true);
      const navGen = tabNavGeneration.get(msg.tabId) ?? 0;
      const cardKey = makeSwCardKey(msg.tabId, navGen, msg.ruleSetHash, msg.videoId);
      if (!inFlightCaptionJobs.delete(cardKey)) {
        const prefix = `${msg.tabId}:`;
        const suffix = `:${msg.ruleSetHash}:${msg.videoId}`;
        for (const key of inFlightCaptionJobs.keys()) {
          if (key.startsWith(prefix) && key.endsWith(suffix)) {
            inFlightCaptionJobs.delete(key);
          }
        }
      }
      if (msg.evaluated && (!currentRuleSetHash || msg.ruleSetHash === currentRuleSetHash)) {
        if (
          captionCompletedCardKeys.size >= MAX_SETTLED_CARD_TRACK &&
          !captionCompletedCardKeys.has(cardKey)
        ) {
          captionCompletedCardKeys.clear();
        }
        captionCompletedCardKeys.add(cardKey);
        removeCardFromPass2CaptionQueue(msg.tabId, msg.ruleSetHash, msg.videoId);
      }
      drainPass2CaptionQueue();
      break;
    }

    case 'CAPTIONS_RESULT': {
      noteWorkerActivity(true);
      sendToTab(msg.tabId, {
        type: 'WATCH_CAPTION_MATCHES',
        videoId: msg.videoId,
        matches: msg.matches,
      });
      break;
    }

    case 'FRAME_RESULT': {
      noteWorkerActivity(true);
      if (!msg.skipped) {
        totalInferences++;
        totalInferenceMs += msg.inferenceMs;
      }
      sendToTab(msg.tabId, {
        type: 'WATCH_FRAME_MATCH',
        videoId: msg.videoId,
        timestampSec: msg.timestampSec,
        match: msg.match,
        source: msg.source,
        noVisualVectors: msg.noVisualVectors,
      });
      break;
    }

    case 'TEST_RULE_RESULT': {
      noteWorkerActivity(true);
      const resolver = pendingRuleTests.get(msg.requestId);
      clearPendingRuleTest(msg.requestId);
      if (resolver) {
        resolver(msg);
      }
      break;
    }

    case 'KEYWORDS_VISUAL_CLASSIFIED': {
      noteWorkerActivity(true);
      const resolver = pendingVisualClassifications.get(msg.requestId);
      if (resolver) {
        pendingVisualClassifications.delete(msg.requestId);
        resolver({
          anyVisual: msg.anyVisual,
          perKeyword: msg.perKeyword,
          source: msg.source,
        });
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
    clearWorkerLivenessTimers();
    swDiag.log('lifecycle', 'info', 'offscreen_connected', 'Offscreen document connected to SW');
    port.onMessage.addListener((msg: OffscreenToSwMessage) => {
      handleOffscreenMessage(msg);
    });
    port.onDisconnect.addListener(() => {
      if (offscreenPort === port) {
        offscreenPort = null;
        offscreenReady = false;
        lastOffscreenRuleSetHash = '';
        inFlightVisualJobs.clear();
        clearWorkerLivenessTimers();
        awaitingWorkerResponseSince = null;
        swDiag.log('lifecycle', 'warn', 'offscreen_disconnected', 'Offscreen document disconnected from SW');
        // Re-queue any in-flight Sandbox tests so they auto-resume once the worker reconnects
        requeuePendingRuleTests();
        if (pendingOffscreenQueue.length > 0 || pendingRuleTests.size > 0) {
          void bootOffscreen(false);
        }
      }
    });
    return;
  }

  if (port.name === PORT_NAMES.CONTENT) {
    const tabId = port.sender?.tab?.id;
    if (typeof tabId !== 'number') return;
    const docLifecycle = (
      port.sender as (chrome.runtime.MessageSender & { documentLifecycle?: string }) | undefined
    )?.documentLifecycle;
    const isPrerender = docLifecycle === 'prerender';

    registerContentPort(tabId, port);
    if (!isPrerender) {
      resetTabStats(tabId);
    }
    swDiag.log('lifecycle', 'debug', 'content_port_connected', 'YouTube content port connected', {
      tabId,
      docLifecycle: docLifecycle ?? 'active',
      portCountForTab: contentPorts.get(tabId)?.size ?? 0,
    });

    void loadInitialState().then(async () => {
      syncActionIcon();
      if (!hasAcceptedConsent(cachedSettings)) {
        if (!contentPorts.get(tabId)?.has(port)) return;
        try {
          port.postMessage({
            type: 'RULES_OR_SETTINGS_UPDATED',
            rules: [],
            settings: cachedSettings,
            ruleSetHash: '',
            reason: 'init',
            modelLoading: false,
          } satisfies SwToContentMessage);
        } catch {
          removeContentPort(tabId, port);
        }
        return;
      }
      if (
        cachedSettings.masterEnabled &&
        cachedSettings.aiEnabled &&
        currentModelStatus.state === 'uninitialized'
      ) {
        await waitForInitialModelStatus(250);
      }
      if (!contentPorts.get(tabId)?.has(port)) return;
      const pausedForModel = isEvaluationPausedForModelLoad();
      if (pausedForModel) {
        tabsPausedForModelBusy = true;
      }
      try {
        port.postMessage({
          type: 'RULES_OR_SETTINGS_UPDATED',
          rules: getEffectiveActiveRules(),
          settings: cachedSettings,
          ruleSetHash: currentRuleSetHash,
          reason: pausedForModel ? 'model_loading' : 'init',
          modelLoading: pausedForModel,
        } satisfies SwToContentMessage);
      } catch {
        removeContentPort(tabId, port);
      }
    });

    port.onMessage.addListener((msg: ContentToSwMessage) => {
      // Self-heal registration in case a sibling port (BFCache/prerender/reload) disconnected earlier
      registerContentPort(tabId, port);
      void handleContentMessage(tabId, msg);
    });
    port.onDisconnect.addListener(() => {
      const wasLastPort = removeContentPort(tabId, port);
      swDiag.log('lifecycle', 'debug', 'content_port_disconnected', 'YouTube content port disconnected', {
        tabId,
        wasLastPort,
        remainingPortsForTab: contentPorts.get(tabId)?.size ?? 0,
      });
      if (wasLastPort && !tabDisconnectTimers.has(tabId)) {
        // Grace period (1.5s) before cancelling in-flight Pass-2/worker jobs so transient MV3
        // port reconnects (500ms) while scrolling never wipe active evaluations or tab stats.
        const cleanupTimer = setTimeout(() => {
          tabDisconnectTimers.delete(tabId);
          if (hasLiveContentPort(tabId)) return;
          tabPageStats.delete(tabId);
          tabReportedPageStats.delete(tabId);
          tabNavGeneration.delete(tabId);
          clearSwCardProgressForTab(tabId);
          clearPass2QueueForTab(tabId);
          clearTabSessionLogKeys(tabId);
          activeWatchContexts.delete(tabId);
          sendToOffscreen({ type: 'CANCEL_TAB_JOBS', tabId });
          drainPass2VisualQueue();
        }, 1500);
        tabDisconnectTimers.set(tabId, cleanupTimer);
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
    let engineConfigChanged = false;
    let masterToggled = false;
    let consentNewlyAccepted = false;

    if (changes[STORAGE_KEYS.RULES]) {
      cachedRules = normalizeRules(changes[STORAGE_KEYS.RULES].newValue);
      currentRuleSetHash = computeEffectiveRuleSetHash(cachedRules, cachedSettings);
      rulesChanged = true;
      swDiag.log('settings', 'info', 'rules_updated', 'Active ruleset updated', {
        ruleCount: cachedRules.length,
        enabledRuleCount: cachedRules.filter((r) => r.enabled).length,
        filterCount: cachedRules.filter((r) => r.enabled && r.type === 'filter').length,
        highlighterCount: cachedRules.filter((r) => r.enabled && r.type === 'highlighter').length,
        ruleSetHash: currentRuleSetHash,
      });
    }
    if (changes[STORAGE_KEYS.SETTINGS]) {
      const prevConsent = hasAcceptedConsent(cachedSettings);
      const prevPack = cachedSettings.modelPack;
      const prevBackend = cachedSettings.backendPreference;
      const prevAi = cachedSettings.aiEnabled;
      const prevMaster = cachedSettings.masterEnabled;
      const prevHideShortsAds = cachedSettings.hideShortsAds;
      const prevHideNsfwContent = cachedSettings.hideNsfwContent;
      const prevPageDataOnly = cachedSettings.pageDataOnlyMode;
      const prevLowTraffic = cachedSettings.lowTrafficMode;
      const prevDiag = cachedSettings.diagnosticLoggingEnabled;
      cachedSettings = {
        ...DEFAULT_SETTINGS,
        ...((changes[STORAGE_KEYS.SETTINGS].newValue as Partial<ExtensionSettings>) ?? {}),
      };
      const nextConsent = hasAcceptedConsent(cachedSettings);
      consentNewlyAccepted = !prevConsent && nextConsent;
      swDiag.setEnabled(nextConsent && (cachedSettings.diagnosticLoggingEnabled ?? true));
      anySettingsChanged = true;
      const builtInEngineToggled = cachedSettings.hideNsfwContent !== prevHideNsfwContent;
      const requestModeToggled =
        cachedSettings.pageDataOnlyMode !== prevPageDataOnly ||
        cachedSettings.lowTrafficMode !== prevLowTraffic;
      if (builtInEngineToggled) {
        currentRuleSetHash = computeEffectiveRuleSetHash(cachedRules, cachedSettings);
        rulesChanged = true;
      }
      masterToggled =
        consentNewlyAccepted ||
        cachedSettings.masterEnabled !== prevMaster ||
        cachedSettings.hideShortsAds !== prevHideShortsAds ||
        builtInEngineToggled ||
        requestModeToggled;
      engineConfigChanged =
        cachedSettings.modelPack !== prevPack ||
        cachedSettings.backendPreference !== prevBackend ||
        cachedSettings.aiEnabled !== prevAi;
      modelSettingsChanged =
        engineConfigChanged ||
        cachedSettings.diagnosticLoggingEnabled !== prevDiag;
      syncYouTubeRequestPolicy();
      if (cachedSettings.pageDataOnlyMode) {
        pass2MetaQueue.length = 0;
        pass2AttrQueue.length = 0;
        pass2CaptionQueue.length = 0;
      } else if (cachedSettings.lowTrafficMode) {
        pass2AttrQueue.length = 0;
      }
      if (nextConsent) {
        swDiag.log('settings', 'info', 'settings_updated', 'Extension settings updated', {
          consentAccepted: nextConsent,
          masterEnabled: cachedSettings.masterEnabled,
          hideShortsAds: cachedSettings.hideShortsAds,
          hideNsfwContent: cachedSettings.hideNsfwContent,
          pageDataOnlyMode: cachedSettings.pageDataOnlyMode,
          lowTrafficMode: cachedSettings.lowTrafficMode,
          aiEnabled: cachedSettings.aiEnabled,
          modelPack: cachedSettings.modelPack,
          backendPreference: cachedSettings.backendPreference,
          diagnosticLoggingEnabled: cachedSettings.diagnosticLoggingEnabled,
          watchSampleFps: cachedSettings.watchSampleFps,
          advancedMode: cachedSettings.advancedMode,
        });
      }
    }

    if (rulesChanged || anySettingsChanged) {
      const consented = hasAcceptedConsent(cachedSettings);
      if (!consented) {
        syncYouTubeRequestPolicy();
        syncActionIcon();
        broadcastToAllTabs({
          type: 'RULES_OR_SETTINGS_UPDATED',
          rules: [],
          settings: cachedSettings,
          ruleSetHash: '',
          reason: 'settings_changed',
          modelLoading: false,
        });
        return;
      }
      if (consentNewlyAccepted) {
        syncYouTubeRequestPolicy();
        void bootOffscreen(false);
      }
      if (anySettingsChanged) {
        if (!cachedSettings.aiEnabled) {
          modelInitSyncPending = false;
        }
        if (engineConfigChanged && cachedSettings.aiEnabled) {
          modelInitSyncPending = true;
          tabsPausedForModelBusy = true;
          const targetPack = getModelPack(cachedSettings.modelPack);
          const isBundledPack =
            currentModelStatus.bundledModels.includes(targetPack.textRepoId) &&
            (!targetPack.visionRepoId ||
              currentModelStatus.bundledModels.includes(targetPack.visionRepoId));
          const isAlreadyCached =
            isBundledPack ||
            Boolean(currentModelStatus.cachedPacks?.includes(cachedSettings.modelPack));
          if (isAlreadyCached) {
            applyModelStatusUpdate(
              {
                ...currentModelStatus,
                state: 'loading',
                modelPack: cachedSettings.modelPack,
                modelId: targetPack.repoId,
                activeBackend: 'keyword-only',
                visionReady: false,
                downloadProgress: 2,
                downloadFile: `Loading ${targetPack.label}...`,
                loadPhase: 'initializing_text',
                warning: undefined,
                error: undefined,
              },
              { suppressBroadcast: true }
            );
          } else {
            syncActionIcon();
            clearAllSwCardProgress();
            clearAllPass2Queue();
            sendToOffscreen({ type: 'CANCEL_ALL_VIDEO_JOBS' });
          }
        } else {
          syncActionIcon();
        }
      }
      const effectiveRules = getEffectiveActiveRules();
      // Reset per-tab counters when rules or masterEnabled change so counts recount cleanly
      if (rulesChanged || masterToggled) {
        resetAllTabStats();
        clearAllSwCardProgress();
        clearAllPass2Queue();
      }
      // Always sync Offscreen worker BEFORE telling tabs to re-evaluate!
      if (rulesChanged) {
        if (offscreenPort && offscreenReady) {
          lastOffscreenRuleSetHash = currentRuleSetHash;
          sendToOffscreen({ type: 'CANCEL_ALL_VIDEO_JOBS' });
          sendToOffscreen({
            type: 'UPDATE_RULES',
            rules: effectiveRules,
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
              t === 'EVALUATE_VIDEO_VISUAL_JOB' ||
              t === 'EVALUATE_VIDEO_CAPTIONS_JOB'
            ) {
              pendingOffscreenQueue.splice(i, 1);
            }
          }
          lastOffscreenRuleSetHash = '';
          if (effectiveRules.some((r) => r.enabled)) {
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
      const pausedForModel = isEvaluationPausedForModelLoad();
      if (!pausedForModel) {
        tabsPausedForModelBusy = false;
      }
      broadcastToAllTabs({
        type: 'RULES_OR_SETTINGS_UPDATED',
        rules: effectiveRules,
        settings: cachedSettings,
        ruleSetHash: currentRuleSetHash,
        reason: pausedForModel ? 'model_loading' : rulesChanged ? 'rules_changed' : 'settings_changed',
        modelLoading: pausedForModel,
      });
    }
  })();
});

interface ActiveTabInfo {
  tabId: number;
  url?: string;
  isYouTube: boolean;
}

function isYouTubePageUrl(url?: string): boolean {
  if (!url) return false;
  return /^https:\/\/(?:www\.|m\.)?youtube\.com(?:\/|$)/i.test(url);
}

async function getActiveTabInfo(): Promise<ActiveTabInfo | null> {
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (activeTab?.id !== undefined) {
      return {
        tabId: activeTab.id,
        url: activeTab.url,
        isYouTube: hasLiveContentPort(activeTab.id) || isYouTubePageUrl(activeTab.url),
      };
    }
  } catch {
    // Fallback if tabs query unavailable
  }
  return null;
}

async function queryLivePageStatsFromTab(tabId: number): Promise<PageStats | null> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.sendMessage) {
    return null;
  }
  return new Promise<PageStats | null>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, 300);
    try {
      void Promise.resolve(chrome.tabs.sendMessage(tabId, { type: 'YTAI_GET_PAGE_STATS' }))
        .then((res) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (
            res &&
            typeof res === 'object' &&
            typeof (res as Partial<PageStats>).videosBlocked === 'number' &&
            typeof (res as Partial<PageStats>).videosHighlighted === 'number' &&
            typeof (res as Partial<PageStats>).videosScanned === 'number'
          ) {
            resolve(res as PageStats);
          } else {
            resolve(null);
          }
        })
        .catch(() => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(null);
          }
        });
    } catch {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(null);
      }
    }
  });
}

async function resolveActiveTabPageStats(activeTab: ActiveTabInfo | null): Promise<PageStats | null> {
  if (!activeTab || !activeTab.isYouTube) return null;

  const existing = tabReportedPageStats.get(activeTab.tabId);
  if (
    existing &&
    hasLiveContentPort(activeTab.tabId) &&
    (!currentRuleSetHash || !existing.ruleSetHash || existing.ruleSetHash === currentRuleSetHash)
  ) {
    return buildTabStatsSnapshot(activeTab.tabId, activeTab.url);
  }

  // Pull live stats directly from the active YouTube tab (recovers instantly after MV3 SW cold start!)
  const pulled = await queryLivePageStatsFromTab(activeTab.tabId);
  if (pulled) {
    tabReportedPageStats.set(activeTab.tabId, pulled);
    return buildTabStatsSnapshot(activeTab.tabId, activeTab.url);
  }

  return buildTabStatsSnapshot(activeTab.tabId, activeTab.url);
}

function getActiveTabWatchContext(activeTab: ActiveTabInfo | null): WatchContext | null {
  if (!activeTab || !activeTab.isYouTube) return null;
  return activeWatchContexts.get(activeTab.tabId) ?? null;
}

chrome.runtime.onMessage.addListener(
  (msg: UiRequestMessage, _sender, sendResponse: (response: unknown) => void) => {
    void (async () => {
      try {
        await loadInitialState();
        switch (msg.type) {
        case 'UI_GET_SNAPSHOT': {
          const [freshRules, freshSettings, cacheStats, cacheInventory] = await Promise.all([
            getRules(),
            getSettings(),
            getCacheStats(),
            currentModelStatus.state === 'deleting' || currentModelStatus.state === 'downloading'
              ? Promise.resolve(null)
              : inspectTransformersCache(),
          ]);
          cachedRules = freshRules;
          cachedSettings = freshSettings;
          currentRuleSetHash = computeEffectiveRuleSetHash(freshRules, freshSettings);
          const consented = hasAcceptedConsent(freshSettings);

          let activeWatchContext: WatchContext | null = null;
          let pageStats: PageStats | null = null;
          if (consented) {
            const activeTab = await getActiveTabInfo();
            activeWatchContext = getActiveTabWatchContext(activeTab);
            pageStats = await resolveActiveTabPageStats(activeTab);
            await ensureOffscreenDocument();
            if (currentModelStatus.state !== 'deleting') {
              sendToOffscreen({ type: 'GET_STATUS' });
            }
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
          await flushActivityLogQueue();
          const logs = await getActivityLogs(msg.limit ?? 200);
          sendResponse({ logs } satisfies UiLogsResponse);
          break;
        }

        case 'UI_CLEAR_LOGS': {
          pendingActivityLogQueue.length = 0;
          pendingTotalsDelta.videosScanned = 0;
          pendingTotalsDelta.videosBlocked = 0;
          pendingTotalsDelta.videosHighlighted = 0;
          pendingTotalsDelta.watchPauses = 0;
          await Promise.all([
            flushActivityLogQueue(),
            flushPersistedTotals(),
            clearActivityLogs(),
            resetPersistedTotals(),
          ]);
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
          await Promise.all([flushActivityLogQueue(), flushPersistedTotals()]);
          pruneStaleInFlightVisualJobs();
          pruneStaleInFlightCaptionJobs();
          const [rules, settings, cacheStats, recentActivity, events, transformersCache, dnrActive] =
            await Promise.all([
              getRules(),
              getSettings(),
              getCacheStats(),
              getActivityLogs(300),
              getDiagnosticLogs(cachedSettings.maxDiagnosticEntries ?? 4000),
              inspectTransformersCache(),
              areYouTubeDnrRulesRegistered(),
            ]);

          const activeTabs: NonNullable<DiagnosticRuntimeState['activeTabs']> = [];
          let tabIndex = 1;
          for (const [tabId] of contentPorts) {
            if (!hasLiveContentPort(tabId)) continue;
            const st = getOrCreateTabStats(tabId);
            const reported = tabReportedPageStats.get(tabId);
            activeTabs.push({
              tabIndex: tabIndex++,
              hasWatchContext: activeWatchContexts.has(tabId),
              scanned: reported ? reported.videosScanned : st.scannedIds.size,
              blocked: reported ? reported.videosBlocked : st.blockedIds.size,
              highlighted: reported ? reported.videosHighlighted : st.highlightedIds.size,
              watchPauses: st.watchPauses,
              inferences: st.inferences,
              cacheHits: st.cacheHits,
            });
          }

          const rateLimitState = getYouTubeRateLimitState();
          const runtimeState: DiagnosticRuntimeState = {
            offscreenReady,
            hasOffscreenPort: Boolean(offscreenPort),
            connectedYouTubeTabs: activeTabs.length,
            dnrHeaderRulesRegistered: dnrActive,
            pendingOffscreenQueueDepth: pendingOffscreenQueue.length,
            inFlightVisualJobs: inFlightVisualJobs.size,
            inFlightCaptionJobs: inFlightCaptionJobs.size,
            timedtextCooldownActive: isCardTimedtextCooldownActive(),
            youtubeRateLimitBackoffActive: rateLimitState.backoffActive,
            youtubeRateLimitBackoffRemainingMs: rateLimitState.backoffRemainingMs,
            pageDataOnlyMode: Boolean(settings.pageDataOnlyMode),
            lowTrafficMode: Boolean(settings.lowTrafficMode),
            languagePreference: settings.language ?? 'auto',
            resolvedLocale: resolveLocalePreference(settings.language),
            pass2Queues: {
              meta: pass2MetaQueue.length,
              attr: pass2AttrQueue.length,
              visual: pass2VisualQueue.length,
              captions: pass2CaptionQueue.length,
            },
            activeTabs,
          };

          const manifest = chrome.runtime.getManifest?.();
          const clientEnv = msg.clientEnvironment;
          const bundle = buildDiagnosticExportBundle({
            redactionMode: msg.redactionMode,
            rules,
            recentActivity,
            eventsNewestFirst: events,
            environment: {
              extensionName: manifest?.name ?? 'Picalu',
              extensionVersion: APP_VERSION,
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
              sessionStats: buildSessionStats(),
              runtimeState,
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
          swDiag.log('model', 'info', 'embeddings_cache_cleared', 'Cleared IndexedDB video & rule embedding caches');
          sendResponse({ ok: true });
          break;
        }

        case 'UI_DOWNLOAD_MODELS': {
          if (!hasAcceptedConsent(cachedSettings)) {
            sendResponse({ ok: false, error: 'Please accept the Picalu privacy notice first.' });
            break;
          }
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
          modelInitSyncPending = true;
          applyModelStatusUpdate({
            ...currentModelStatus,
            state: isAlreadyCached ? 'loading' : 'downloading',
            modelPack: msg.modelPack,
            modelId: targetPack.repoId,
            activeBackend: 'keyword-only',
            visionReady: false,
            downloadProgress: isAlreadyCached ? 2 : 1,
            downloadFile: isAlreadyCached
              ? `Switching to ${targetPack.label}...`
              : 'Starting Smart AI download...',
            loadPhase: isAlreadyCached ? 'initializing_text' : 'preparing',
            downloadDetails: undefined,
            warning: undefined,
            error: undefined,
          });
          await ensureOffscreenDocument();
          sendToOffscreen({ type: 'DOWNLOAD_MODEL_PACK', modelPack: msg.modelPack });
          sendResponse({ ok: true });
          break;
        }

        case 'UI_PAUSE_MODEL_DOWNLOAD': {
          modelInitSyncPending = false;
          if (currentModelStatus.state === 'downloading') {
            applyModelStatusUpdate({
              ...currentModelStatus,
              state: 'paused',
              loadPhase: 'paused',
              downloadDetails: currentModelStatus.downloadDetails
                ? {
                    ...currentModelStatus.downloadDetails,
                    phase: 'paused',
                    speedBytesPerSec: 0,
                    etaSeconds: null,
                    activeConnections: 0,
                    canPause: false,
                    canResume: true,
                    canCancel: true,
                  }
                : undefined,
            });
          }
          await ensureOffscreenDocument();
          sendToOffscreen({ type: 'PAUSE_MODEL_DOWNLOAD' });
          sendResponse({ ok: true });
          break;
        }

        case 'UI_RESUME_MODEL_DOWNLOAD': {
          if (!hasAcceptedConsent(cachedSettings)) {
            sendResponse({ ok: false, error: 'Please accept the Picalu privacy notice first.' });
            break;
          }
          const packId = msg.modelPack ?? currentModelStatus.modelPack ?? cachedSettings.modelPack;
          const targetPack = getModelPack(packId);
          cachedSettings = {
            ...cachedSettings,
            modelPack: packId,
            aiEnabled: true,
          };
          const nextSettings = await saveSettings({
            modelPack: packId,
            aiEnabled: true,
          });
          cachedSettings = nextSettings;
          modelInitSyncPending = true;
          applyModelStatusUpdate({
            ...currentModelStatus,
            state: 'downloading',
            modelPack: packId,
            modelId: targetPack.repoId,
            activeBackend: 'keyword-only',
            visionReady: false,
            downloadFile: 'Resuming Smart AI download...',
            loadPhase: 'downloading',
            downloadDetails: currentModelStatus.downloadDetails
              ? {
                  ...currentModelStatus.downloadDetails,
                  phase: 'downloading',
                  canPause: true,
                  canResume: false,
                  canCancel: true,
                }
              : undefined,
            warning: undefined,
            error: undefined,
          });
          await ensureOffscreenDocument();
          sendToOffscreen({ type: 'RESUME_MODEL_DOWNLOAD', modelPack: packId });
          sendResponse({ ok: true });
          break;
        }

        case 'UI_CANCEL_MODEL_DOWNLOAD': {
          modelInitSyncPending = false;
          await ensureOffscreenDocument();
          sendToOffscreen({ type: 'CANCEL_MODEL_DOWNLOAD' });
          sendResponse({ ok: true });
          break;
        }

        case 'UI_CLEAR_MODEL_CACHE': {
          const requestId = crypto.randomUUID();
          modelInitSyncPending = false;
          applyModelStatusUpdate({
            ...currentModelStatus,
            state: 'deleting',
            activeBackend: 'keyword-only',
            visionReady: false,
            downloadProgress: 5,
            downloadFile: 'Preparing to delete downloaded models...',
            loadPhase: undefined,
            downloadDetails: undefined,
            warning: undefined,
            error: undefined,
          });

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
              applyModelStatusUpdate({
                ...currentModelStatus,
                state: 'not_downloaded',
                activeBackend: 'keyword-only',
                visionReady: false,
                downloadProgress: 0,
                downloadFile: undefined,
                loadPhase: undefined,
                downloadDetails: undefined,
                warning: undefined,
                error: undefined,
                cachedPacks: [],
                cacheFileCount: 0,
                cacheTotalBytes: 0,
              });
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
          const requestId = crypto.randomUUID();
          const sandboxSeq = ++latestSandboxTestSeq;
          supersedePendingRuleTests();
          if (!hasAcceptedConsent(cachedSettings)) {
            sendResponse({
              type: 'TEST_RULE_RESULT',
              requestId,
              match: null,
              textScore: 0,
              titleScore: null,
              channelScore: null,
              categoryScore: null,
              descriptionScore: null,
              imageScore: null,
              captionsScore: null,
              error: 'Please accept the Picalu privacy notice before testing rules.',
              inferenceMs: 0,
            } satisfies TestRuleResultPayload);
            break;
          }
          await ensureOffscreenDocument();
          if (sandboxSeq !== latestSandboxTestSeq) {
            sendResponse(buildSupersededSandboxResult(requestId));
            break;
          }

          let sampleText = msg.sampleText;
          let sampleTitle: string | undefined;
          let sampleChannel: string | undefined;
          let sampleDescription: string | undefined;
          let sampleTags: string[] | undefined;
          let sampleCategory: string | undefined;
          let sampleStructuredInfo: StructuredVideoInfoItem[] | undefined;
          let sampleIsLive: boolean | undefined;
          let sampleIsOfficialMusicTrack: boolean | undefined;
          let sampleImageBase64 = msg.sampleImageBase64;
          let sampleImagesBase64: string[] | undefined;
          let rawCaptionPayload: string | undefined;
          let captionFormat: 'json3' | 'xml' | undefined;
          let captionCues: CaptionCue[] | undefined;
          let videoMeta: TestVideoMeta | undefined;

          if (msg.sampleUrl && msg.sampleUrl.trim()) {
            const includeCaptions = Boolean(msg.rule.modalities.captions);
            const parsedSampleId = extractVideoIdFromInput(msg.sampleUrl.trim());
            const preCaptured =
              includeCaptions && parsedSampleId
                ? watchCaptionsCache.get(parsedSampleId)
                : undefined;
            const hasPreCapturedWatchCaptions = Boolean(
              preCaptured &&
                ((preCaptured.cues && preCaptured.cues.length > 0) ||
                  (preCaptured.rawPayload && preCaptured.format))
            );
            const cachedEntry = parsedSampleId ? sandboxVideoBundleCache.get(parsedSampleId) : undefined;
            const cacheValid = Boolean(
              cachedEntry &&
                isSandboxBundleCacheValid({
                  cachedAt: cachedEntry.cachedAt,
                  now: Date.now(),
                  ttlMs: SANDBOX_BUNDLE_CACHE_TTL_MS,
                  includeCaptions,
                  cachedIncludedCaptions: cachedEntry.includedCaptions,
                  captionsStatus: cachedEntry.bundle.captionsStatus,
                  hasPreCapturedWatchCaptions,
                })
            );
            let fetched: Awaited<ReturnType<typeof fetchYouTubeVideoBundle>>;
            if (cacheValid && cachedEntry) {
              fetched = cachedEntry.bundle;
            } else {
              try {
                fetched = await fetchYouTubeVideoBundle(msg.sampleUrl.trim(), {
                  includeCaptions,
                  preCapturedCaptions: preCaptured,
                });
              } finally {
                // Immediately clean up temporary DNR header rules if paused or in Page-Data-Only mode
                if (cachedSettings.pageDataOnlyMode || !cachedSettings.masterEnabled) {
                  void removeYouTubeDnrRules();
                }
              }
              if (!('error' in fetched)) {
                if (sandboxVideoBundleCache.size >= SANDBOX_BUNDLE_CACHE_MAX) {
                  const oldestKey = sandboxVideoBundleCache.keys().next().value;
                  if (oldestKey) sandboxVideoBundleCache.delete(oldestKey);
                }
                sandboxVideoBundleCache.set(fetched.videoId, {
                  bundle: fetched,
                  includedCaptions: includeCaptions,
                  cachedAt: Date.now(),
                });
              }
            }
            if ('error' in fetched) {
              const errResp: TestRuleResultPayload = {
                type: 'TEST_RULE_RESULT',
                requestId,
                match: null,
                textScore: 0,
                titleScore: null,
                channelScore: null,
                categoryScore: null,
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
            sampleStructuredInfo = fetched.structuredInfo;
            sampleIsLive = fetched.isLive;
            sampleIsOfficialMusicTrack = fetched.isOfficialMusicTrack;
            if (!sampleIsOfficialMusicTrack && msg.sampleUrl) {
              try {
                const parsedSampleUrl = new URL(msg.sampleUrl);
                const listParam = parsedSampleUrl.searchParams.get('list') ?? '';
                if (
                  listParam === `RD${fetched.videoId}` ||
                  (parsedSampleUrl.searchParams.get('start_radio') === '1' && /^RD/.test(listParam))
                ) {
                  sampleIsOfficialMusicTrack = true;
                }
              } catch {
                // Ignore malformed sampleUrl
              }
            }
            sampleText = [fetched.title, fetched.channelName].filter(Boolean).join(' — ');
            sampleImageBase64 = fetched.thumbnailBase64 ?? sampleImageBase64;
            sampleImagesBase64 = fetched.thumbnailFramesBase64;
            rawCaptionPayload = includeCaptions ? fetched.rawCaptionPayload : undefined;
            captionFormat = includeCaptions ? fetched.captionFormat : undefined;
            captionCues = includeCaptions ? fetched.captionCues : undefined;
            videoMeta = {
              videoId: fetched.videoId,
              title: fetched.title,
              channelName: fetched.channelName,
              thumbnailUrl: fetched.thumbnailUrl,
              captionLanguage: includeCaptions ? fetched.captionLanguage : undefined,
              captionsStatus: includeCaptions ? fetched.captionsStatus : undefined,
              availableCaptionLangs: includeCaptions ? fetched.availableCaptionLangs : undefined,
              descriptionPreview: fetched.description
                ? fetched.description.replace(/\s+/g, ' ').slice(0, 140)
                : undefined,
              tagsCount: fetched.tags?.length ?? 0,
              category: fetched.category,
              structuredInfo: fetched.structuredInfo,
              hasDescription: Boolean(fetched.description?.trim()),
            };
          }

          if (sandboxSeq !== latestSandboxTestSeq) {
            sendResponse(buildSupersededSandboxResult(requestId, videoMeta));
            break;
          }
          supersedePendingRuleTests();

          const previewMsg: Extract<SwToOffscreenMessage, { type: 'TEST_RULE_PREVIEW' }> = {
            type: 'TEST_RULE_PREVIEW',
            requestId,
            rule: msg.rule,
            sampleText,
            sampleTitle,
            sampleChannel,
            sampleDescription,
            sampleTags,
            sampleCategory,
            sampleStructuredInfo,
            sampleIsLive,
            sampleIsOfficialMusicTrack,
            sampleImageBase64,
            sampleImagesBase64,
            rawCaptionPayload,
            captionFormat,
            captionCues,
            videoMeta,
          };
          pendingRuleTestPayloads.set(requestId, previewMsg);
          const timeoutMs = resolveSandboxTimeoutMs(currentModelStatus.activeBackend);
          const resultPromise = new Promise<TestRuleResultPayload>((resolve) => {
            pendingRuleTests.set(requestId, resolve);
            const timer = setTimeout(() => {
              if (pendingRuleTests.has(requestId)) {
                clearPendingRuleTest(requestId);
                const timeoutSec = Math.round(timeoutMs / 1000);
                swDiag.log(
                  'eval',
                  'error',
                  'sandbox_eval_timeout',
                  `Live Rule Sandbox evaluation timed out after ${timeoutSec}s`,
                  {
                    timeoutMs,
                    offscreenReady,
                    hasOffscreenPort: Boolean(offscreenPort),
                    queuedCount: pendingOffscreenQueue.length,
                    modelState: currentModelStatus.state,
                    activeBackend: currentModelStatus.activeBackend,
                    visionReady: Boolean(currentModelStatus.visionReady),
                  }
                );
                if (!offscreenReady) {
                  void bootOffscreen(false);
                }
                resolve({
                  type: 'TEST_RULE_RESULT',
                  requestId,
                  match: null,
                  textScore: 0,
                  titleScore: null,
                  channelScore: null,
                  categoryScore: null,
                  descriptionScore: null,
                  imageScore: null,
                  captionsScore: null,
                  videoMeta,
                  error: formatSandboxTimeoutMessage(currentModelStatus),
                  inferenceMs: 0,
                });
              }
            }, timeoutMs);
            pendingRuleTestTimers.set(requestId, timer);
          });
          sendToOffscreen(previewMsg);
          const result = await resultPromise;
          sendResponse(result);
          break;
        }

        case 'UI_CLASSIFY_KEYWORDS_VISUAL': {
          const cleaned = (msg.keywords ?? []).map((k) => k.trim()).filter(Boolean);
          if (cleaned.length === 0) {
            sendResponse({ anyVisual: true, perKeyword: [], source: 'fallback' } satisfies UiClassifyKeywordsVisualResponse);
            break;
          }
          if (
            !cachedSettings.aiEnabled ||
            currentModelStatus.state === 'not_downloaded' ||
            currentModelStatus.state === 'paused'
          ) {
            sendResponse(fallbackClassifyKeywordsVisual(cleaned));
            break;
          }
          await ensureOffscreenDocument();
          const requestId = crypto.randomUUID();
          const resultPromise = new Promise<UiClassifyKeywordsVisualResponse>((resolve) => {
            pendingVisualClassifications.set(requestId, resolve);
            setTimeout(() => {
              if (pendingVisualClassifications.has(requestId)) {
                pendingVisualClassifications.delete(requestId);
                resolve(fallbackClassifyKeywordsVisual(cleaned));
              }
            }, 3500);
          });
          sendToOffscreen({
            type: 'CLASSIFY_KEYWORDS_VISUAL',
            requestId,
            keywords: cleaned,
          });
          const classified = await resultPromise;
          sendResponse(classified);
          break;
        }

        case 'GET_CONTENT_LOCALE_BUNDLE': {
          const targetLocale: SupportedLocale = isSupportedLocale(msg.locale) ? msg.locale : 'en';
          if (targetLocale === 'en') {
            sendResponse({ locale: 'en', bundle: null });
            break;
          }
          let bundle = contentLocaleBundleCache.get(targetLocale);
          if (!bundle) {
            try {
              const url = chrome.runtime.getURL(`locales/${targetLocale}/content-bundle.json`);
              const resp = await fetch(url);
              if (resp.ok) {
                bundle = (await resp.json()) as Record<string, string>;
                contentLocaleBundleCache.set(targetLocale, bundle);
              }
            } catch {
              // Fall back to English bundle
            }
          }
          sendResponse({ locale: targetLocale, bundle: bundle ?? null });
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
  void loadInitialState().then(async () => {
    syncActionIcon();
    syncYouTubeRequestPolicy();
    if (!hasAcceptedConsent(cachedSettings)) {
      if (details.reason === 'install' && chrome.tabs?.create) {
        try {
          await chrome.tabs.create({ url: chrome.runtime.getURL('ui/dashboard/index.html') });
        } catch {
          // Ignore tab-open failures in restricted browser contexts
        }
      }
      return;
    }
    swDiag.log('lifecycle', 'info', 'sw_installed', `Extension installed/updated (${details.reason})`, {
      reason: details.reason,
      previousVersion: details.previousVersion ?? null,
    });
    await ensureOffscreenDocument();
  });
});

chrome.runtime.onStartup.addListener(() => {
  void loadInitialState().then(async () => {
    syncActionIcon();
    syncYouTubeRequestPolicy();
    if (!hasAcceptedConsent(cachedSettings)) return;
    swDiag.log('lifecycle', 'info', 'sw_startup', 'Browser started; booting service worker');
    await ensureOffscreenDocument();
  });
});
