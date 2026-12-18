import { getEffectiveRules } from '../../shared/builtin-rules';
import type { SupportedLocale } from '../../shared/i18n/locales';
import type {
  OffscreenToSwMessage,
  SwToOffscreenMessage,
  TestRuleResultPayload,
  TestVideoMeta,
  UiClassifyKeywordsVisualResponse,
  UiClearModelCacheResponse,
} from '../../shared/messages';
import { getModelPack } from '../../shared/model-catalog';
import { isEvaluationPausedForModelState } from '../../shared/model-lifecycle';
import {
  DEFAULT_SETTINGS,
  type ActivityLogEntry,
  type CaptionCue,
  type CaptionTrackInfo,
  type ExtensionSettings,
  type ModelStatus,
  type PageStats,
  type Rule,
  type SessionStats,
  type VideoCardInput,
  type VideoEvaluationResult,
  type WatchContext,
} from '../../shared/types';
import type { CardVideoMetadata, fetchYouTubeVideoBundle } from '../fetcher';

export interface TabPageStats {
  ruleSetHash: string;
  scannedIds: Set<string>;
  blockedIds: Set<string>;
  highlightedIds: Set<string>;
  watchPauses: number;
  inferences: number;
  inferenceMsTotal: number;
  cacheHits: number;
}

export interface CachedWatchCaptions {
  tracks?: CaptionTrackInfo[];
  rawPayload?: string;
  format?: 'json3' | 'xml';
  cues?: CaptionCue[];
}

export interface QueuedPass2Item {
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

export interface PendingPass2EvalJob {
  tabId: number;
  ruleSetHash: string;
  video: VideoCardInput;
  workerPriority: number;
  enqueueSeq: number;
  resetSettled?: boolean;
}

export type SandboxBundleData = Exclude<
  Awaited<ReturnType<typeof fetchYouTubeVideoBundle>>,
  { error: string }
>;

export interface CachedSandboxBundle {
  bundle: SandboxBundleData;
  includedCaptions: boolean;
  cachedAt: number;
}

export interface ActiveTabInfo {
  tabId: number;
  url?: string;
  isYouTube: boolean;
}

export const MAX_SETTLED_CARD_TRACK = 2500;
export const MAX_VIDEO_META_INDEX = 2500;
export const MAX_WATCH_CAPTIONS_CACHE = 24;
export const MAX_IN_FLIGHT_VISUAL_JOBS = 4;
export const IN_FLIGHT_VISUAL_TIMEOUT_MS = 45000;
export const MAX_IN_FLIGHT_CAPTION_JOBS = 6;
export const IN_FLIGHT_CAPTION_TIMEOUT_MS = 45000;
export const WATCH_PASSIVE_CAPTION_GRACE_MS = 1500;
export const SANDBOX_BUNDLE_CACHE_TTL_MS = 5 * 60 * 1000;
export const SANDBOX_BUNDLE_CACHE_MAX = 8;

export const swState = {
  contentLocaleBundleCache: new Map<SupportedLocale, Record<string, string>>(),
  contentPorts: new Map<number, Set<chrome.runtime.Port>>(),
  tabDisconnectTimers: new Map<number, ReturnType<typeof setTimeout>>(),
  activeWatchContexts: new Map<number, WatchContext>(),
  videoMetaIndex: new Map<string, { title: string; channelName: string; channelUrl?: string }>(),
  loggedSessionEvents: new Set<string>(),
  tabPageStats: new Map<number, TabPageStats>(),
  tabReportedPageStats: new Map<number, PageStats>(),
  tabNavGeneration: new Map<number, number>(),

  // Per-card Pass 1 / Pass 2A / Pass 2B / Pass 2C tracking
  settledCardRulesByKey: new Map<string, Set<string>>(),
  matchedCardRulesByKey: new Map<string, Set<string>>(),
  maskedCardKeys: new Set<string>(),
  cardInputSigByKey: new Map<string, string>(),
  pass1DispatchedCardKeys: new Set<string>(),
  pass1CompletedCardKeys: new Set<string>(),
  visualCompletedCardKeys: new Set<string>(),
  inFlightVisualJobs: new Map<string, number>(),
  captionCompletedCardKeys: new Set<string>(),
  inFlightCaptionJobs: new Map<string, number>(),
  dispatchedWatchCaptionSigByKey: new Map<string, string>(),

  watchCaptionsCache: new Map<string, CachedWatchCaptions>(),
  watchCaptionFallbackInFlight: new Map<string, Promise<void>>(),
  watchCaptionGraceTimers: new Map<string, ReturnType<typeof setTimeout>>(),

  // Offscreen port & liveness state
  offscreenPort: null as chrome.runtime.Port | null,
  offscreenReady: false,
  offscreenBootInFlight: null as Promise<void> | null,
  offscreenRecoveryTimer: null as ReturnType<typeof setTimeout> | null,
  offscreenRecoveryInFlight: false,
  needsTabReevalAfterRecovery: false,
  lastWorkerActivityAt: Date.now(),
  awaitingWorkerResponseSince: null as number | null,
  lastObservedWorkerCompletedJobs: -1,
  lastObservedWorkerProgressAt: Date.now(),
  workerLivenessTimer: null as ReturnType<typeof setTimeout> | null,
  workerPingTimeoutTimer: null as ReturnType<typeof setTimeout> | null,
  activeWorkerPingId: null as string | null,
  consecutiveWorkerPingTimeouts: 0,
  offscreenRecoveryRetrySent: false,
  pendingOffscreenQueue: [] as SwToOffscreenMessage[],

  // Rules, settings & model lifecycle
  cachedRules: [] as Rule[],
  cachedSettings: { ...DEFAULT_SETTINGS } as ExtensionSettings,
  currentRuleSetHash: '',
  lastOffscreenRuleSetHash: '',
  currentModelStatus: {
    state: 'uninitialized',
    buildMode: __BUILD_MODE__,
    modelPack: DEFAULT_SETTINGS.modelPack,
    modelId: getModelPack(DEFAULT_SETTINGS.modelPack).repoId,
    activeBackend: 'keyword-only',
    webgpuAvailable: false,
    downloadProgress: 0,
    bundledModels: [],
  } as ModelStatus,
  lastAppliedActionIconKey: '',
  modelInitSyncPending: false,
  tabsPausedForModelBusy: false,
  initialModelStatusWaiters: [] as Array<() => void>,

  // Rolling session telemetry
  totalInferences: 0,
  totalInferenceMs: 0,
  totalCacheHits: 0,
  sessionCounters: {
    videosScanned: 0,
    videosBlocked: 0,
    videosHighlighted: 0,
    watchPauses: 0,
  },

  // Pending UI / Sandbox requests
  pendingRuleTests: new Map<
    string,
    (result: Extract<OffscreenToSwMessage, { type: 'TEST_RULE_RESULT' }>) => void
  >(),
  pendingRuleTestPayloads: new Map<
    string,
    Extract<SwToOffscreenMessage, { type: 'TEST_RULE_PREVIEW' }>
  >(),
  pendingRuleTestTimers: new Map<string, ReturnType<typeof setTimeout>>(),
  latestSandboxTestSeq: 0,
  pendingVisualClassifications: new Map<
    string,
    (result: UiClassifyKeywordsVisualResponse) => void
  >(),
  pendingModelCacheClears: new Map<string, (result: UiClearModelCacheResponse) => void>(),
  sandboxVideoBundleCache: new Map<string, CachedSandboxBundle>(),

  stateLoadedPromise: null as Promise<void> | null,

  // Coalesced telemetry queues
  pendingActivityLogQueue: [] as Array<Omit<ActivityLogEntry, 'id'>>,
  activityLogFlushTimer: null as ReturnType<typeof setTimeout> | null,
  activityLogFlushPromise: Promise.resolve(),
  pendingTotalsDelta: {
    videosScanned: 0,
    videosBlocked: 0,
    videosHighlighted: 0,
    watchPauses: 0,
  },
  totalsFlushTimer: null as ReturnType<typeof setTimeout> | null,
  totalsFlushPromise: Promise.resolve(),

  // Pass-2 priority queues
  nextPass2EnqueueSeq: 1,
  pass2MetaQueue: [] as QueuedPass2Item[],
  pass2AttrQueue: [] as QueuedPass2Item[],
  pass2VisualQueue: [] as QueuedPass2Item[],
  pass2CaptionQueue: [] as QueuedPass2Item[],
  activePass2MetaWorkers: 0,
  activePass2AttrWorkers: 0,
  activePass2VisualWorkers: 0,
  activePass2CaptionWorkers: 0,
  pendingPass2EvalJobs: [] as PendingPass2EvalJob[],
  pass2EvalFlushTimer: null as ReturnType<typeof setTimeout> | null,
};

export function makeSwCardKey(
  tabId: number,
  navGen: number,
  ruleSetHash: string,
  videoId: string
): string {
  return `${tabId}:${navGen}:${ruleSetHash}:${videoId}`;
}

export function updateVideoMetaIndex(
  videoId: string,
  title?: string,
  channelName?: string,
  channelUrl?: string
): void {
  const prev = swState.videoMetaIndex.get(videoId);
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
  if (swState.videoMetaIndex.has(videoId)) {
    swState.videoMetaIndex.delete(videoId);
  } else if (swState.videoMetaIndex.size >= MAX_VIDEO_META_INDEX) {
    const oldest = swState.videoMetaIndex.keys().next().value;
    if (oldest) swState.videoMetaIndex.delete(oldest);
  }
  swState.videoMetaIndex.set(videoId, {
    title: nextTitle,
    channelName: nextChannel,
    channelUrl: nextChannelUrl,
  });
}

export function setSwWatchCaptionsCache(videoId: string, entry: CachedWatchCaptions): void {
  if (swState.watchCaptionsCache.has(videoId)) {
    swState.watchCaptionsCache.delete(videoId);
  } else if (swState.watchCaptionsCache.size >= MAX_WATCH_CAPTIONS_CACHE) {
    const oldest = swState.watchCaptionsCache.keys().next().value;
    if (oldest) swState.watchCaptionsCache.delete(oldest);
  }
  swState.watchCaptionsCache.set(videoId, entry);
}

export function removeCardFromPass2VisualQueue(
  tabId: number,
  ruleSetHash: string,
  videoId: string
): void {
  for (let i = swState.pass2VisualQueue.length - 1; i >= 0; i--) {
    const item = swState.pass2VisualQueue[i];
    if (
      item.tabId === tabId &&
      item.video.videoId === videoId &&
      (!ruleSetHash || item.jobHash === ruleSetHash)
    ) {
      swState.pass2VisualQueue.splice(i, 1);
    }
  }
}

export function removeCardFromPass2CaptionQueue(
  tabId: number,
  ruleSetHash: string,
  videoId: string
): void {
  for (let i = swState.pass2CaptionQueue.length - 1; i >= 0; i--) {
    const item = swState.pass2CaptionQueue[i];
    if (
      item.tabId === tabId &&
      item.video.videoId === videoId &&
      (!ruleSetHash || item.jobHash === ruleSetHash)
    ) {
      swState.pass2CaptionQueue.splice(i, 1);
    }
  }
}

export function removeCardFromAllPass2Queues(
  tabId: number,
  ruleSetHash: string,
  videoId: string
): void {
  for (const queue of [
    swState.pass2MetaQueue,
    swState.pass2AttrQueue,
    swState.pass2VisualQueue,
    swState.pass2CaptionQueue,
  ]) {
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

export function pruneStaleInFlightVisualJobs(now = Date.now()): void {
  for (const [key, startedAt] of swState.inFlightVisualJobs) {
    if (now - startedAt >= IN_FLIGHT_VISUAL_TIMEOUT_MS) {
      swState.inFlightVisualJobs.delete(key);
    }
  }
}

export function pruneStaleInFlightCaptionJobs(now = Date.now()): void {
  for (const [key, startedAt] of swState.inFlightCaptionJobs) {
    if (now - startedAt >= IN_FLIGHT_CAPTION_TIMEOUT_MS) {
      swState.inFlightCaptionJobs.delete(key);
    }
  }
}

export function recordSwCardResult(
  tabId: number,
  navGen: number,
  result: VideoEvaluationResult
): void {
  const key = makeSwCardKey(tabId, navGen, result.ruleSetHash, result.videoId);
  if (
    swState.pass1CompletedCardKeys.size >= MAX_SETTLED_CARD_TRACK &&
    !swState.pass1CompletedCardKeys.has(key)
  ) {
    swState.pass1CompletedCardKeys.clear();
  }
  swState.pass1CompletedCardKeys.add(key);
  if (result.visualEvaluated) {
    if (
      swState.visualCompletedCardKeys.size >= MAX_SETTLED_CARD_TRACK &&
      !swState.visualCompletedCardKeys.has(key)
    ) {
      swState.visualCompletedCardKeys.clear();
    }
    swState.visualCompletedCardKeys.add(key);
    swState.inFlightVisualJobs.delete(key);
    removeCardFromPass2VisualQueue(tabId, result.ruleSetHash, result.videoId);
  }
  if (result.topFilter) {
    if (
      swState.maskedCardKeys.size >= MAX_SETTLED_CARD_TRACK &&
      !swState.maskedCardKeys.has(key)
    ) {
      swState.maskedCardKeys.clear();
    }
    swState.maskedCardKeys.add(key);
    // Stop further Pass 2 background lookups once a Filter rule already hides this card.
    removeCardFromAllPass2Queues(tabId, result.ruleSetHash, result.videoId);
  }
  if (result.allMatches.length === 0) return;
  let matchedSet = swState.matchedCardRulesByKey.get(key);
  if (!matchedSet) {
    if (swState.matchedCardRulesByKey.size >= MAX_SETTLED_CARD_TRACK) {
      const oldest = swState.matchedCardRulesByKey.keys().next().value;
      if (oldest) swState.matchedCardRulesByKey.delete(oldest);
    }
    matchedSet = new Set();
    swState.matchedCardRulesByKey.set(key, matchedSet);
  }
  let set = swState.settledCardRulesByKey.get(key);
  if (!set) {
    if (swState.settledCardRulesByKey.size >= MAX_SETTLED_CARD_TRACK) {
      const oldest = swState.settledCardRulesByKey.keys().next().value;
      if (oldest) swState.settledCardRulesByKey.delete(oldest);
    }
    set = new Set();
    swState.settledCardRulesByKey.set(key, set);
  }
  for (const m of result.allMatches) {
    matchedSet.add(m.ruleId);
    if (m.ruleType === 'filter' || m.score >= 0.9) {
      set.add(m.ruleId);
    }
  }
}

export function clearSwCardProgressForTab(tabId: number): void {
  const prefix = `${tabId}:`;
  for (const key of swState.settledCardRulesByKey.keys()) {
    if (key.startsWith(prefix)) swState.settledCardRulesByKey.delete(key);
  }
  for (const key of swState.matchedCardRulesByKey.keys()) {
    if (key.startsWith(prefix)) swState.matchedCardRulesByKey.delete(key);
  }
  for (const key of swState.maskedCardKeys) {
    if (key.startsWith(prefix)) swState.maskedCardKeys.delete(key);
  }
  for (const key of swState.cardInputSigByKey.keys()) {
    if (key.startsWith(prefix)) swState.cardInputSigByKey.delete(key);
  }
  for (const key of swState.pass1DispatchedCardKeys) {
    if (key.startsWith(prefix)) swState.pass1DispatchedCardKeys.delete(key);
  }
  for (const key of swState.pass1CompletedCardKeys) {
    if (key.startsWith(prefix)) swState.pass1CompletedCardKeys.delete(key);
  }
  for (const key of swState.visualCompletedCardKeys) {
    if (key.startsWith(prefix)) swState.visualCompletedCardKeys.delete(key);
  }
  for (const key of swState.inFlightVisualJobs.keys()) {
    if (key.startsWith(prefix)) swState.inFlightVisualJobs.delete(key);
  }
  for (const key of swState.captionCompletedCardKeys) {
    if (key.startsWith(prefix)) swState.captionCompletedCardKeys.delete(key);
  }
  for (const key of swState.inFlightCaptionJobs.keys()) {
    if (key.startsWith(prefix)) swState.inFlightCaptionJobs.delete(key);
  }
  for (const key of swState.dispatchedWatchCaptionSigByKey.keys()) {
    if (key.startsWith(prefix)) swState.dispatchedWatchCaptionSigByKey.delete(key);
  }
  for (const [key, timer] of swState.watchCaptionGraceTimers) {
    if (key.startsWith(prefix)) {
      clearTimeout(timer);
      swState.watchCaptionGraceTimers.delete(key);
    }
  }
}

export function clearAllSwCardProgress(): void {
  swState.settledCardRulesByKey.clear();
  swState.matchedCardRulesByKey.clear();
  swState.maskedCardKeys.clear();
  swState.cardInputSigByKey.clear();
  swState.pass1DispatchedCardKeys.clear();
  swState.pass1CompletedCardKeys.clear();
  swState.visualCompletedCardKeys.clear();
  swState.inFlightVisualJobs.clear();
  swState.captionCompletedCardKeys.clear();
  swState.inFlightCaptionJobs.clear();
  swState.dispatchedWatchCaptionSigByKey.clear();
  for (const timer of swState.watchCaptionGraceTimers.values()) {
    clearTimeout(timer);
  }
  swState.watchCaptionGraceTimers.clear();
}

export function clearPass2QueueForTab(tabId: number): void {
  for (const queue of [
    swState.pass2MetaQueue,
    swState.pass2AttrQueue,
    swState.pass2VisualQueue,
    swState.pass2CaptionQueue,
  ]) {
    for (let i = queue.length - 1; i >= 0; i--) {
      if (queue[i].tabId === tabId) {
        queue.splice(i, 1);
      }
    }
  }
  for (let i = swState.pendingPass2EvalJobs.length - 1; i >= 0; i--) {
    if (swState.pendingPass2EvalJobs[i].tabId === tabId) {
      swState.pendingPass2EvalJobs.splice(i, 1);
    }
  }
}

export function clearAllPass2Queue(): void {
  swState.pass2MetaQueue.length = 0;
  swState.pass2AttrQueue.length = 0;
  swState.pass2VisualQueue.length = 0;
  swState.pass2CaptionQueue.length = 0;
  swState.pendingPass2EvalJobs.length = 0;
  if (swState.pass2EvalFlushTimer !== null) {
    clearTimeout(swState.pass2EvalFlushTimer);
    swState.pass2EvalFlushTimer = null;
  }
}

export function getEffectiveActiveRules(): Rule[] {
  return getEffectiveRules(swState.cachedRules, swState.cachedSettings);
}

export function ruleAppliesToSurface(r: Rule, surface: VideoCardInput['surface']): boolean {
  return r.enabled && r.surfaces[surface] && (surface !== 'watch' || r.type === 'filter');
}

export function isSwCardFullySatisfied(
  tabId: number,
  navGen: number,
  ruleSetHash: string,
  videoId: string,
  surface: VideoCardInput['surface']
): boolean {
  const key = makeSwCardKey(tabId, navGen, ruleSetHash, videoId);
  const settled = swState.settledCardRulesByKey.get(key);
  if (!settled || settled.size === 0) return false;
  const surfaceRules = getEffectiveActiveRules().filter((r) => ruleAppliesToSurface(r, surface));
  return surfaceRules.length > 0 && surfaceRules.every((r) => settled.has(r.id));
}

export function isSwCardSkipPass2(
  tabId: number,
  navGen: number,
  ruleSetHash: string,
  videoId: string,
  surface: VideoCardInput['surface']
): boolean {
  const key = makeSwCardKey(tabId, navGen, ruleSetHash, videoId);
  if (swState.maskedCardKeys.has(key)) return true;
  return isSwCardFullySatisfied(tabId, navGen, ruleSetHash, videoId, surface);
}

export function hasUnsatisfiedCaptionRule(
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
  const matched = swState.matchedCardRulesByKey.get(key);
  if (!matched || matched.size === 0) return true;
  return captionRules.some((r) => !matched.has(r.id));
}

export function createEmptyTabStats(ruleSetHash: string): TabPageStats {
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

export function getOrCreateTabStats(tabId: number): TabPageStats {
  let stats = swState.tabPageStats.get(tabId);
  if (!stats || stats.ruleSetHash !== swState.currentRuleSetHash) {
    stats = createEmptyTabStats(swState.currentRuleSetHash);
    swState.tabPageStats.set(tabId, stats);
  }
  return stats;
}

export function clearTabSessionLogKeys(tabId: number): void {
  const prefix = `${tabId}:`;
  for (const key of swState.loggedSessionEvents) {
    if (key.startsWith(prefix)) {
      swState.loggedSessionEvents.delete(key);
    }
  }
}

export function resetTabStats(tabId: number): void {
  swState.tabPageStats.set(tabId, createEmptyTabStats(swState.currentRuleSetHash));
  swState.tabReportedPageStats.delete(tabId);
  clearTabSessionLogKeys(tabId);
}

export function resetAllTabStats(): void {
  for (const tabId of swState.contentPorts.keys()) {
    swState.tabPageStats.set(tabId, createEmptyTabStats(swState.currentRuleSetHash));
  }
  swState.tabReportedPageStats.clear();
  swState.loggedSessionEvents.clear();
}

export function isEvaluationPausedForModelLoad(): boolean {
  return isEvaluationPausedForModelState({
    state: swState.currentModelStatus.state,
    aiEnabled: swState.cachedSettings.aiEnabled,
    initSyncPending: swState.modelInitSyncPending,
  });
}

export function resolveInitialModelStatusWaiters(): void {
  if (swState.initialModelStatusWaiters.length === 0) return;
  const waiters = swState.initialModelStatusWaiters.splice(
    0,
    swState.initialModelStatusWaiters.length
  );
  for (const resolve of waiters) {
    resolve();
  }
}

export function clearPendingRuleTest(requestId: string): void {
  swState.pendingRuleTests.delete(requestId);
  swState.pendingRuleTestPayloads.delete(requestId);
  const timer = swState.pendingRuleTestTimers.get(requestId);
  if (timer !== undefined) {
    clearTimeout(timer);
    swState.pendingRuleTestTimers.delete(requestId);
  }
}

export function buildSupersededSandboxResult(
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

export function supersedePendingRuleTests(): void {
  if (swState.pendingRuleTests.size === 0 && swState.pendingRuleTestPayloads.size === 0) return;
  const oldIds = new Set<string>([
    ...swState.pendingRuleTests.keys(),
    ...swState.pendingRuleTestPayloads.keys(),
  ]);
  for (let i = swState.pendingOffscreenQueue.length - 1; i >= 0; i--) {
    const queued = swState.pendingOffscreenQueue[i];
    if (queued.type === 'TEST_RULE_PREVIEW' && oldIds.has(queued.requestId)) {
      swState.pendingOffscreenQueue.splice(i, 1);
    }
  }
  for (const oldId of oldIds) {
    const resolve = swState.pendingRuleTests.get(oldId);
    const meta = swState.pendingRuleTestPayloads.get(oldId)?.videoMeta;
    clearPendingRuleTest(oldId);
    if (resolve) {
      resolve(buildSupersededSandboxResult(oldId, meta));
    }
  }
}

export function buildSessionStats(): SessionStats {
  return {
    videosScanned: swState.sessionCounters.videosScanned,
    videosBlocked: swState.sessionCounters.videosBlocked,
    videosHighlighted: swState.sessionCounters.videosHighlighted,
    watchPauses: swState.sessionCounters.watchPauses,
    avgInferenceMs:
      swState.totalInferences > 0
        ? Math.round(swState.totalInferenceMs / swState.totalInferences)
        : 0,
    cacheHitRate:
      swState.totalInferences > 0
        ? Math.round((swState.totalCacheHits / swState.totalInferences) * 100)
        : 0,
    activeBackend: swState.currentModelStatus.activeBackend,
    modelState: swState.currentModelStatus.state,
  };
}
