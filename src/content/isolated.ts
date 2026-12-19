import { computeEffectiveRuleSetHash, getEffectiveRules } from '../shared/builtin-rules';
import { classifyYouTubePageType, DiagnosticBuffer } from '../shared/diagnostics';
import { hasAcceptedConsent } from '../shared/legal';
import {
  MAIN_WORLD_CHANNEL,
  type MainWorldRequestPayload,
  type RulesUpdateReason,
  type SwToContentMessage,
} from '../shared/messages';
import {
  forgetRevealedVideosForRules,
  getRules,
  normalizeRules,
  rememberRevealedVideosForRules,
  STORAGE_KEYS,
} from '../shared/storage';
import {
  DEFAULT_SETTINGS,
  type ExtensionSettings,
  type RememberedRevealsByRule,
  type Rule,
} from '../shared/types';
import {
  createMainWorldBridgeCaches,
  handleMainWorldBridgeMessage,
  requestMainWorldCaptions,
  requestMainWorldOpenNativeMenu,
  requestMainWorldShortsControl,
  requestMainWorldShortsNavigate,
} from './isolated/main-world-bridge';
import { PageStatsPublisher } from './isolated/page-stats';
import {
  RememberedRevealsSyncState,
  type ClearedRememberedEntry,
} from './isolated/remembered-reveals-sync';
import { SwPortConnection } from './isolated/sw-connection';
import { CardSurfaceScanner } from './scanners/feed-scanner';
import { PreloadedShortsScanner } from './scanners/shorts-scanner';
import { WatchPageMonitor } from './scanners/watch-monitor';
import {
  classifyYouTubeRoute,
  findFeedScanRoot,
  findFeedShelfMountPoint,
  findSidebarScanRoot,
  findSidebarShelfMountTarget,
  findSidebarSponsoredScanRoot,
  isSearchResultsPage,
  YT_SELECTORS,
  type PageRoute,
} from './selectors';

let currentRoute: PageRoute = 'other';
let currentHref = '';
let currentRuleSetHash = '';
let currentUserRules: Rule[] = [];
let currentEffectiveRules: Rule[] = [];
const rememberedSync = new RememberedRevealsSyncState();
let rememberedStorageEpoch = 0;
let consentAccepted = false;
let isolatedRuntimeStarted = false;
let mainWorldListenerAttached = false;
let mainWorldActivationRequested = false;
let hasReceivedInitialRules = false;
let modelLoading = false;
let currentSettings: ExtensionSettings = { ...DEFAULT_SETTINGS };
let storageFallbackTimer: number | null = null;
let spaNavTimer: number | null = null;

const bridgeCaches = createMainWorldBridgeCaches();

function isScannerExecutionEnabled(): boolean {
  return (
    consentAccepted &&
    hasAcceptedConsent(currentSettings) &&
    hasReceivedInitialRules &&
    currentSettings.masterEnabled &&
    !modelLoading
  );
}

function isSponsoredRuleEnabled(): boolean {
  return (
    consentAccepted &&
    hasAcceptedConsent(currentSettings) &&
    hasReceivedInitialRules &&
    currentSettings.masterEnabled &&
    currentSettings.hideShortsAds
  );
}

const swConn = new SwPortConnection((msg) => handleSwMessage(msg));

const contentDiag = new DiagnosticBuffer({
  source: 'content',
  onFlush: (entries) => swConn.postToSw({ type: 'DIAGNOSTIC_LOG_BATCH', entries }),
  flushIntervalMs: 600,
  maxBatchSize: 20,
});

const feedScanner = new CardSurfaceScanner({
  surface: 'feed',
  cardSelector: YT_SELECTORS.feedCards,
  sponsoredCardSelector: YT_SELECTORS.feedSponsoredCards,
  scanRootResolver: findFeedScanRoot,
  mountResolver: findFeedShelfMountPoint,
  deduplicateOriginal: () => !isSearchResultsPage(),
  onRequestEvaluate: (videos) => swConn.sendVideoBatch(videos),
  onSponsoredCardBlocked: (adInfo) => {
    swConn.postToSw({
      type: 'RECORD_SHORTS_AD_BLOCKED',
      videoId: adInfo.videoId,
      title: adInfo.title,
      channelName: adInfo.channelName,
      surface: adInfo.surface,
      reason: adInfo.reason,
    });
  },
  onOpenNativeMenu: requestMainWorldOpenNativeMenu,
  onRememberRevealed: (videoId, ruleIds, aliasVideoIds) =>
    handleRememberRevealed([videoId, ...(aliasVideoIds ?? [])], ruleIds),
  onForgetRevealed: (videoId, ruleIds, aliasVideoIds) =>
    handleForgetRevealed([videoId, ...(aliasVideoIds ?? [])], ruleIds),
  onFilterChipChanged: () => {
    pageStatsPublisher.resetInferenceStats();
    swConn.postToSw({ type: 'FEED_VIEW_RESET', surface: 'feed' });
    pageStatsPublisher.schedulePublish();
  },
  onPageStatsChanged: () => pageStatsPublisher.schedulePublish(),
  onDiagnostic: (level, event, message, data) => contentDiag.log('dom', level, event, message, data),
});

const sidebarScanner = new CardSurfaceScanner({
  surface: 'sidebar',
  cardSelector: YT_SELECTORS.sidebarCards,
  sponsoredCardSelector: YT_SELECTORS.sidebarSponsoredCards,
  scanRootResolver: findSidebarScanRoot,
  sponsoredScanRootResolver: findSidebarSponsoredScanRoot,
  mountResolver: findSidebarShelfMountTarget,
  onRequestEvaluate: (videos) => swConn.sendVideoBatch(videos),
  onSponsoredCardBlocked: (adInfo) => {
    swConn.postToSw({
      type: 'RECORD_SHORTS_AD_BLOCKED',
      videoId: adInfo.videoId,
      title: adInfo.title,
      channelName: adInfo.channelName,
      surface: adInfo.surface,
      reason: adInfo.reason,
    });
  },
  onOpenNativeMenu: requestMainWorldOpenNativeMenu,
  onRememberRevealed: (videoId, ruleIds, aliasVideoIds) =>
    handleRememberRevealed([videoId, ...(aliasVideoIds ?? [])], ruleIds),
  onForgetRevealed: (videoId, ruleIds, aliasVideoIds) =>
    handleForgetRevealed([videoId, ...(aliasVideoIds ?? [])], ruleIds),
  onPageStatsChanged: () => pageStatsPublisher.schedulePublish(),
  onDiagnostic: (level, event, message, data) => contentDiag.log('dom', level, event, message, data),
});

const shortsScanner = new PreloadedShortsScanner(
  (videos) => swConn.sendVideoBatch(videos),
  requestMainWorldShortsControl,
  (adInfo) => {
    swConn.postToSw({
      type: 'RECORD_SHORTS_AD_BLOCKED',
      videoId: adInfo.videoId,
      title: adInfo.title,
      channelName: adInfo.channelName,
      reason: adInfo.reason,
      isCow: adInfo.isCow,
    });
  },
  () => pageStatsPublisher.schedulePublish(),
  requestMainWorldShortsNavigate,
  (level, event, message, data) => contentDiag.log('dom', level, event, message, data)
);

const watchMonitor = new WatchPageMonitor({
  onWatchContext: (context) => {
    swConn.postToSw({ type: 'WATCH_CONTEXT', context });
  },
  onEvaluateMetadata: (video) => {
    swConn.sendVideoBatch([video]);
  },
  onCaptionTracks: (videoId, tracks) => {
    swConn.postToSw({ type: 'WATCH_CAPTIONS_TRACKS', videoId, tracks });
  },
  onCaptionPayload: (videoId, rawPayload, format) => {
    swConn.postToSw({ type: 'WATCH_CAPTIONS_PAYLOAD', videoId, rawPayload, format });
  },
  onCaptionCues: (videoId, cues) => {
    swConn.postToSw({ type: 'WATCH_CAPTIONS_CUES', videoId, cues });
  },
  onRecheckCaptions: (videoId) => {
    swConn.postToSw({ type: 'WATCH_RECHECK_CAPTIONS', videoId });
    requestMainWorldCaptions(videoId);
  },
  onLiveCaptionText: (videoId, text, timestampSec) => {
    swConn.postToSw({ type: 'WATCH_LIVE_CAPTION', videoId, text, timestampSec });
  },
  onSampleFrame: (videoId, timestampSec, frameBase64) => {
    swConn.postToSw({ type: 'WATCH_FRAME', videoId, timestampSec, frameBase64 });
  },
  onRecordWatchPause: (videoId, title, channelName, match) => {
    swConn.postToSw({ type: 'RECORD_WATCH_PAUSE', videoId, title, channelName, match });
  },
  onRememberRevealed: (videoId, ruleId) => handleRememberRevealed([videoId], [ruleId]),
  onPageStatsChanged: () => pageStatsPublisher.schedulePublish(),
  onDiagnostic: (level, event, message, data) => contentDiag.log('dom', level, event, message, data),
});

const pageStatsPublisher = new PageStatsPublisher({
  getCurrentRoute: () => currentRoute,
  getCurrentRuleSetHash: () => currentRuleSetHash,
  isAnyScannerActive: () => isScannerExecutionEnabled() || isSponsoredRuleEnabled(),
  getFeedCounts: () => feedScanner.getLivePageCounts(),
  getWatchCounts: () => watchMonitor.getLivePageCounts(),
  getSidebarCounts: () => sidebarScanner.getLivePageCounts(),
  getShortsCounts: () => shortsScanner.getLivePageCounts(),
  postToSw: (msg) => swConn.postToSw(msg),
});

function getEnabledRememberRuleIds(rules: readonly Rule[] = currentUserRules): Set<string> {
  return new Set(
    rules
      .filter((r) => r.type === 'filter' && r.rememberRevealed === true)
      .map((r) => r.id)
  );
}

function syncRememberedRevealsToScanners(
  nextMap: RememberedRevealsByRule,
  clearedRuleIds: readonly string[] = [],
  clearedEntries: readonly ClearedRememberedEntry[] = []
): void {
  feedScanner.setRememberedReveals(nextMap, clearedRuleIds, clearedEntries);
  sidebarScanner.setRememberedReveals(nextMap, clearedRuleIds, clearedEntries);
  shortsScanner.setRememberedReveals(nextMap, clearedRuleIds, clearedEntries);
  watchMonitor.setRememberedReveals(nextMap, clearedRuleIds, clearedEntries);
}

function applyAuthoritativeRememberedReveals(
  rawSnapshot: unknown,
  opts?: { rawPreviousPersisted?: unknown; bumpEpoch?: boolean; rulesOverride?: readonly Rule[] }
): void {
  if (opts?.bumpEpoch !== false) {
    rememberedStorageEpoch++;
  }
  const rulesSource = opts?.rulesOverride ?? currentUserRules;
  const enabledRememberRuleIds =
    rulesSource.length > 0 ? getEnabledRememberRuleIds(rulesSource) : undefined;
  const { effective, clearedRuleIds, clearedEntries } = rememberedSync.applyPersistedSnapshot(
    rawSnapshot,
    {
      rawPreviousPersisted: opts?.rawPreviousPersisted,
      enabledRememberRuleIds,
    }
  );
  syncRememberedRevealsToScanners(effective, clearedRuleIds, clearedEntries);
}

function applyRememberedRulesFilter(prevUserRules: readonly Rule[], nextUserRules: readonly Rule[]): void {
  const nextEnabledRememberIds = getEnabledRememberRuleIds(nextUserRules);
  const disabledRememberRuleIds = prevUserRules
    .filter(
      (r) =>
        r.type === 'filter' &&
        r.rememberRevealed === true &&
        !nextEnabledRememberIds.has(r.id)
    )
    .map((r) => r.id);
  const { effective, clearedRuleIds } = rememberedSync.applyRulesFilter(
    nextEnabledRememberIds,
    disabledRememberRuleIds
  );
  if (clearedRuleIds.length > 0) {
    syncRememberedRevealsToScanners(effective, clearedRuleIds);
  }
}

function refreshRememberedRevealsFromStorage(): void {
  if (typeof chrome === 'undefined' || !chrome.storage?.local?.get) return;
  const startEpoch = rememberedStorageEpoch;
  void chrome.storage.local
    .get(STORAGE_KEYS.REMEMBERED_REVEALS)
    .then((data) => {
      if (rememberedStorageEpoch !== startEpoch) return;
      applyAuthoritativeRememberedReveals(data?.[STORAGE_KEYS.REMEMBERED_REVEALS], {
        bumpEpoch: false,
      });
    })
    .catch(() => {
      // Ignore storage read errors during unload/teardown
    });
}

function persistRememberRevealedViaSw(
  videoIds: string[],
  ruleIds: string[],
  timestamp: number
): void {
  const fallbackLocal = () => {
    void rememberRevealedVideosForRules(
      videoIds,
      ruleIds,
      () =>
        typeof chrome !== 'undefined' && typeof chrome.storage?.local?.get === 'function'
          ? getRules()
          : Promise.resolve(currentUserRules),
      timestamp
    );
  };
  if (
    typeof chrome !== 'undefined' &&
    chrome.runtime?.id &&
    typeof chrome.runtime.sendMessage === 'function'
  ) {
    try {
      const maybePromise = chrome.runtime.sendMessage({
        type: 'REMEMBER_REVEALED_VIDEOS',
        videoIds,
        ruleIds,
        timestamp,
      });
      if (maybePromise && typeof (maybePromise as Promise<unknown>).catch === 'function') {
        void (maybePromise as Promise<unknown>).catch(() => {
          fallbackLocal();
        });
      }
      return;
    } catch {
      // Fall back to direct storage write below
    }
  }
  fallbackLocal();
}

function persistForgetRevealedViaSw(videoIds: string[], ruleIds?: string[]): void {
  const fallbackLocal = () => {
    void forgetRevealedVideosForRules(videoIds, ruleIds);
  };
  if (
    typeof chrome !== 'undefined' &&
    chrome.runtime?.id &&
    typeof chrome.runtime.sendMessage === 'function'
  ) {
    try {
      const maybePromise = chrome.runtime.sendMessage({
        type: 'FORGET_REVEALED_VIDEOS',
        videoIds,
        ...(ruleIds ? { ruleIds } : {}),
      });
      if (maybePromise && typeof (maybePromise as Promise<unknown>).catch === 'function') {
        void (maybePromise as Promise<unknown>).catch(() => {
          fallbackLocal();
        });
      }
      return;
    } catch {
      // Fall back to direct storage write below
    }
  }
  fallbackLocal();
}

function handleRememberRevealed(videoIds: readonly string[], ruleIds: readonly string[]): void {
  const cleanVideos = [...new Set(videoIds.map((v) => v.trim()).filter(Boolean))];
  const cleanRuleIds = [
    ...new Set(
      ruleIds
        .map((id) => id.trim())
        .filter((id) => Boolean(id) && !id.startsWith('builtin:'))
    ),
  ];
  if (cleanVideos.length === 0 || cleanRuleIds.length === 0) return;
  const now = Date.now();
  const allowedRuleIds = cleanRuleIds.filter((id) =>
    currentUserRules.some((r) => r.id === id && r.type === 'filter' && r.rememberRevealed === true)
  );
  if (allowedRuleIds.length > 0) {
    const effective = rememberedSync.recordLocalRemember(cleanVideos, allowedRuleIds, now);
    syncRememberedRevealsToScanners(effective);
  }
  persistRememberRevealedViaSw(cleanVideos, cleanRuleIds, now);
}

function handleForgetRevealed(videoIds: readonly string[], ruleIds?: readonly string[]): void {
  const cleanVideos = [...new Set(videoIds.map((v) => v.trim()).filter(Boolean))];
  if (cleanVideos.length === 0) return;
  const cleanRuleIds = ruleIds
    ? [...new Set(ruleIds.map((id) => id.trim()).filter(Boolean))]
    : undefined;
  const effective = rememberedSync.recordLocalForget(cleanVideos, cleanRuleIds);
  syncRememberedRevealsToScanners(effective);
  persistForgetRevealedViaSw(cleanVideos, cleanRuleIds);
}

shortsScanner.setRememberedRevealHandlers({
  onRememberRevealed: (videoIds, ruleIds) => handleRememberRevealed(videoIds, ruleIds),
  onForgetRevealed: (videoIds, ruleIds) => handleForgetRevealed(videoIds, ruleIds),
});

function refreshActiveScannersForLocale(): void {
  if (!hasReceivedInitialRules || !consentAccepted) return;
  const effectiveEnabled = isScannerExecutionEnabled();
  const sponsoredEnabled = isSponsoredRuleEnabled();
  feedScanner.onRulesOrSettingsUpdated(currentRuleSetHash, effectiveEnabled, sponsoredEnabled);
  sidebarScanner.onRulesOrSettingsUpdated(currentRuleSetHash, effectiveEnabled, sponsoredEnabled);
  shortsScanner.onRulesOrSettingsUpdated(currentRuleSetHash, effectiveEnabled, sponsoredEnabled);
  watchMonitor.onRulesOrSettingsUpdated(
    { ...currentSettings, masterEnabled: effectiveEnabled },
    currentRuleSetHash,
    currentEffectiveRules
  );
}

function clearSpaNavTimer(): void {
  if (spaNavTimer !== null) {
    window.clearTimeout(spaNavTimer);
    spaNavTimer = null;
  }
}

function clearStorageFallbackTimer(): void {
  if (storageFallbackTimer !== null) {
    window.clearTimeout(storageFallbackTimer);
    storageFallbackTimer = null;
  }
}

function syncLocalFastPathConfigs(effectiveEnabled = isScannerExecutionEnabled()): void {
  const activeRules =
    effectiveEnabled && hasAcceptedConsent(currentSettings) ? currentEffectiveRules : [];
  const aiEnabled = Boolean(effectiveEnabled && currentSettings.aiEnabled);
  feedScanner.setLocalFastPathConfig(activeRules, aiEnabled);
  sidebarScanner.setLocalFastPathConfig(activeRules, aiEnabled);
  shortsScanner.setLocalFastPathConfig(activeRules, aiEnabled);
}

function attachMainWorldMessageListener(): void {
  if (mainWorldListenerAttached) return;
  mainWorldListenerAttached = true;
  window.addEventListener('message', (event: MessageEvent) => {
    handleMainWorldBridgeMessage(event, {
      caches: bridgeCaches,
      isConsentAccepted: () => consentAccepted,
      isIsolatedRuntimeStarted: () => isolatedRuntimeStarted,
      isScannerExecutionEnabled,
      getCurrentRoute: () => currentRoute,
      feedScanner,
      sidebarScanner,
      shortsScanner,
      watchMonitor,
      postToSw: (msg) => swConn.postToSw(msg),
      sendVideoBatch: (videos) => swConn.sendVideoBatch(videos),
    });
  });
}

function applyRulesOrSettingsUpdate(
  nextRuleSetHash: string,
  nextSettings: ExtensionSettings,
  reason?: RulesUpdateReason,
  nextModelLoading?: boolean
): void {
  clearStorageFallbackTimer();
  const prevRuleSetHash = currentRuleSetHash;
  const prevSettings = currentSettings;
  const prevModelLoading = modelLoading;
  const resolvedModelLoading = nextModelLoading ?? modelLoading;
  const nextConsented = hasAcceptedConsent(nextSettings);
  const prevConsented = hasAcceptedConsent(prevSettings);
  const isReconnectNoop =
    hasReceivedInitialRules &&
    reason === 'init' &&
    nextConsented === prevConsented &&
    resolvedModelLoading === prevModelLoading &&
    nextRuleSetHash === prevRuleSetHash &&
    nextSettings.masterEnabled === prevSettings.masterEnabled &&
    nextSettings.hideShortsAds === prevSettings.hideShortsAds &&
    nextSettings.hideNsfwContent === prevSettings.hideNsfwContent &&
    nextSettings.aiEnabled === prevSettings.aiEnabled &&
    nextSettings.modelPack === prevSettings.modelPack &&
    nextSettings.backendPreference === prevSettings.backendPreference &&
    nextSettings.watchSampleFps === prevSettings.watchSampleFps &&
    nextSettings.language === prevSettings.language;

  hasReceivedInitialRules = true;
  consentAccepted = nextConsented;
  modelLoading = resolvedModelLoading;
  currentSettings = nextSettings;
  currentRuleSetHash = nextRuleSetHash;
  contentDiag.setEnabled(nextConsented && (currentSettings.diagnosticLoggingEnabled ?? true));
  void swConn.syncContentLocale(currentSettings.language, refreshActiveScannersForLocale);

  const scannerEnabled = isScannerExecutionEnabled();
  syncLocalFastPathConfigs(scannerEnabled);
  if (isReconnectNoop) {
    if (nextConsented) {
      pageStatsPublisher.publishNow(true);
      rescanActiveRoute();
    }
    return;
  }

  const effectiveEnabled = scannerEnabled;
  const sponsoredEnabled = isSponsoredRuleEnabled();
  pageStatsPublisher.resetInferenceStats();
  feedScanner.onRulesOrSettingsUpdated(currentRuleSetHash, effectiveEnabled, sponsoredEnabled);
  sidebarScanner.onRulesOrSettingsUpdated(currentRuleSetHash, effectiveEnabled, sponsoredEnabled);
  shortsScanner.onRulesOrSettingsUpdated(currentRuleSetHash, effectiveEnabled, sponsoredEnabled);
  watchMonitor.onRulesOrSettingsUpdated(
    { ...currentSettings, masterEnabled: effectiveEnabled },
    currentRuleSetHash,
    hasReceivedInitialRules && nextConsented ? currentEffectiveRules : []
  );
  if (nextConsented) {
    pageStatsPublisher.publishNow(true);
  }
}

function handleSwMessage(msg: SwToContentMessage): void {
  switch (msg.type) {
    case 'RULES_OR_SETTINGS_UPDATED': {
      const prevUserRules = currentUserRules;
      currentEffectiveRules = msg.rules;
      currentUserRules = msg.rules.filter((r) => !r.id.startsWith('builtin:'));
      if (msg.rememberedReveals !== undefined) {
        applyAuthoritativeRememberedReveals(msg.rememberedReveals);
      }
      applyRememberedRulesFilter(prevUserRules, currentUserRules);
      applyRulesOrSettingsUpdate(msg.ruleSetHash, msg.settings, msg.reason, msg.modelLoading);
      break;
    }

    case 'VIDEO_EVALUATED': {
      if (modelLoading) break;
      const { result } = msg;
      if (!currentRuleSetHash || !result.ruleSetHash || result.ruleSetHash === currentRuleSetHash) {
        pageStatsPublisher.recordInference(result.inferenceMs);
      }
      if (result.surface === 'feed') {
        feedScanner.applyEvaluationResult(result, false, msg.meta);
      } else if (result.surface === 'sidebar') {
        sidebarScanner.applyEvaluationResult(result, false, msg.meta);
      } else if (result.surface === 'shorts') {
        shortsScanner.applyEvaluationResult(result, msg.meta);
      } else if (result.surface === 'watch') {
        watchMonitor.onMetadataEvaluationResult(result);
      }
      break;
    }

    case 'VIDEO_VISUAL_DONE': {
      if (modelLoading) break;
      feedScanner.markVisualEvaluated(msg.videoId, msg.ruleSetHash);
      sidebarScanner.markVisualEvaluated(msg.videoId, msg.ruleSetHash);
      break;
    }

    case 'WATCH_CAPTION_MATCHES': {
      if (modelLoading) break;
      watchMonitor.onCaptionMatchesReceived(msg.videoId, msg.matches);
      break;
    }

    case 'WATCH_FRAME_MATCH': {
      if (modelLoading) break;
      watchMonitor.onFrameMatchResult(msg.videoId, msg.match, {
        source: msg.source,
        noVisualVectors: msg.noVisualVectors,
      });
      break;
    }
  }
}

function rescanActiveRoute(): void {
  if (!isScannerExecutionEnabled() && !isSponsoredRuleEnabled()) return;
  if (currentRoute === 'feed') {
    feedScanner.refresh();
  } else if (currentRoute === 'watch') {
    watchMonitor.refresh();
    sidebarScanner.refresh();
  } else if (currentRoute === 'shorts') {
    shortsScanner.onShortsUrlChanged();
  }
}

function activateRoute(force = false): void {
  const href = window.location.href;
  const route = classifyYouTubeRoute(window.location.pathname);

  if (!force && href === currentHref && route === currentRoute) return;
  const prevRoute = currentRoute;
  currentHref = href;
  currentRoute = route;

  // Scrolling from one Short to another inside /shorts/* must NOT stop/restart shortsScanner,
  // otherwise pre-evaluated masks, tracked reels, and pause guards get wiped out!
  if (!force && prevRoute === 'shorts' && route === 'shorts') {
    refreshRememberedRevealsFromStorage();
    shortsScanner.onShortsUrlChanged();
    return;
  }

  refreshRememberedRevealsFromStorage();
  swConn.postToSw({ type: 'PAGE_NAVIGATED', url: href, surface: route });
  pageStatsPublisher.resetInferenceStats();
  const pageType = classifyYouTubePageType(window.location.pathname);
  contentDiag.log('dom', 'info', 'route_activated', `Activated YouTube route "${route}" (${pageType})`, {
    route,
    pageType,
    pathname: window.location.pathname,
  });

  feedScanner.stop();
  sidebarScanner.stop();
  shortsScanner.stop();
  watchMonitor.stop();
  if (prevRoute === 'shorts' && route !== 'shorts') {
    bridgeCaches.pendingShortsSequenceItems = [];
  }

  const scannerEnabled = isScannerExecutionEnabled();
  const sponsoredEnabled = isSponsoredRuleEnabled();
  syncLocalFastPathConfigs(scannerEnabled);
  if (route === 'feed') {
    feedScanner.start(currentRuleSetHash, scannerEnabled, sponsoredEnabled);
    if (bridgeCaches.pendingCardInteractionMetaByVideo.size > 0) {
      feedScanner.ingestCardInteractionMeta([...bridgeCaches.pendingCardInteractionMetaByVideo.values()]);
    }
  } else if (route === 'watch') {
    watchMonitor.start(
      { ...currentSettings, masterEnabled: scannerEnabled },
      currentRuleSetHash,
      hasReceivedInitialRules ? currentEffectiveRules : []
    );
    sidebarScanner.start(currentRuleSetHash, scannerEnabled, sponsoredEnabled);
    if (bridgeCaches.pendingCardInteractionMetaByVideo.size > 0) {
      sidebarScanner.ingestCardInteractionMeta([
        ...bridgeCaches.pendingCardInteractionMetaByVideo.values(),
      ]);
    }
    for (const [videoId, meta] of bridgeCaches.pendingVideoMetaByVideo) {
      watchMonitor.ingestVideoMeta(videoId, meta);
    }
    for (const [videoId, payload] of bridgeCaches.pendingCaptionPayloadByVideo) {
      watchMonitor.onCaptionPayloadReceived(videoId, payload.rawPayload, payload.format);
    }
    for (const [videoId, cues] of bridgeCaches.pendingCaptionCuesByVideo) {
      watchMonitor.onCaptionCuesReceived(videoId, cues);
    }
    for (const [videoId, tracks] of bridgeCaches.pendingCaptionTracksByVideo) {
      watchMonitor.onCaptionTracksReceived(videoId, tracks);
    }
  } else if (route === 'shorts') {
    for (const [videoId, meta] of bridgeCaches.pendingVideoMetaByVideo) {
      shortsScanner.ingestVideoMeta(videoId, meta);
    }
    shortsScanner.start(currentRuleSetHash, scannerEnabled, sponsoredEnabled);
    if (bridgeCaches.pendingShortsSequenceItems.length > 0) {
      shortsScanner.ingestSequenceShorts(bridgeCaches.pendingShortsSequenceItems);
    }
  }
  pageStatsPublisher.publishNow(true);
}

function handleSpaNavigation(triggerRescanIfUnchanged = false, delayMs = 30): void {
  if (!consentAccepted) return;
  if (currentRoute === 'shorts' && classifyYouTubeRoute(window.location.pathname) === 'shorts') {
    const prevHref = currentHref;
    activateRoute();
    if (triggerRescanIfUnchanged && currentHref === prevHref) {
      rescanActiveRoute();
    }
    return;
  }
  const run = () => {
    const prevHref = currentHref;
    const prevRoute = currentRoute;
    activateRoute();
    if (triggerRescanIfUnchanged && currentHref === prevHref && currentRoute === prevRoute) {
      rescanActiveRoute();
    }
  };
  clearSpaNavTimer();
  if (delayMs <= 0) {
    run();
    return;
  }
  spaNavTimer = window.setTimeout(() => {
    spaNavTimer = null;
    run();
  }, delayMs);
}

function requestMainWorldActivate(): void {
  if (mainWorldActivationRequested) return;
  mainWorldActivationRequested = true;
  window.postMessage(
    {
      channel: MAIN_WORLD_CHANNEL,
      type: 'BRIDGE_ACTIVATE',
    } satisfies MainWorldRequestPayload,
    window.location.origin
  );
}

function startIsolatedRuntime(): void {
  if (isolatedRuntimeStarted || !consentAccepted) return;
  isolatedRuntimeStarted = true;

  attachMainWorldMessageListener();

  window.addEventListener('yt-navigate-start', (event) => {
    const detail = (
      event as CustomEvent<{
        url?: string;
        endpoint?: { commandMetadata?: { webCommandMetadata?: { url?: string } } };
      }>
    ).detail;
    const rawNextUrl =
      detail?.url ?? detail?.endpoint?.commandMetadata?.webCommandMetadata?.url ?? '';
    if (rawNextUrl) {
      try {
        const nextUrl = new URL(rawNextUrl, window.location.origin);
        if (nextUrl.href !== currentHref && classifyYouTubeRoute(nextUrl.pathname) === currentRoute) {
          if (currentRoute === 'feed') {
            feedScanner.restoreRelocatedCards();
          } else if (currentRoute === 'watch') {
            sidebarScanner.restoreRelocatedCards();
          }
        }
      } catch {
        // Ignore malformed navigation URLs
      }
    }
  });
  window.addEventListener('yt-navigate-finish', () => handleSpaNavigation(true, 0));
  window.addEventListener('yt-page-data-updated', () => handleSpaNavigation(true, 0));
  window.addEventListener('popstate', () => handleSpaNavigation(true, 0));

  window.addEventListener('pagehide', () => {
    swConn.clearReconnectTimer();
    clearSpaNavTimer();
  });

  window.addEventListener('pageshow', (event: PageTransitionEvent) => {
    if (!event.persisted || !consentAccepted) return;
    const pageType = classifyYouTubePageType(window.location.pathname);
    contentDiag.log(
      'dom',
      'info',
      'bfcache_pageshow',
      `Page restored from BFCache (${pageType}); reconnecting port & reactivating route`,
      {
        pageType,
        pathname: window.location.pathname,
      }
    );
    swConn.forceReconnect();
    refreshRememberedRevealsFromStorage();
    activateRoute(true);
  });

  window.setInterval(() => {
    if (!consentAccepted) return;
    if (window.location.href !== currentHref) {
      activateRoute();
    }
  }, 250);

  document.addEventListener('visibilitychange', () => {
    if (!consentAccepted) return;
    if (!document.hidden) {
      if (!swConn.hasPort()) {
        swConn.connect();
      }
      refreshRememberedRevealsFromStorage();
      rescanActiveRoute();
    }
  });

  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener(
      (
        msg: { type?: string; message?: SwToContentMessage } | null,
        _sender,
        sendResponse: (res: unknown) => void
      ) => {
        if (msg?.type === 'YTAI_GET_PAGE_STATS') {
          sendResponse(consentAccepted ? pageStatsPublisher.collect() : null);
          return false;
        }
        if (msg?.type === 'YTAI_SW_BROADCAST' && msg.message) {
          handleSwMessage(msg.message);
          if (!document.hidden && !swConn.hasPort()) {
            swConn.connect();
          }
          return false;
        }
        return undefined;
      }
    );
  }

  swConn.connect();
  activateRoute();
  window.postMessage(
    {
      channel: MAIN_WORLD_CHANNEL,
      type: 'BRIDGE_READY',
    } satisfies MainWorldRequestPayload,
    window.location.origin
  );
}

function activateAfterConsent(): void {
  consentAccepted = true;
  attachMainWorldMessageListener();
  requestMainWorldActivate();
  swConn.connect();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => startIsolatedRuntime(), { once: true });
  } else {
    startIsolatedRuntime();
  }
}

// Keep diagnostic buffer disabled until consent is confirmed from chrome.storage.local
contentDiag.setEnabled(false);

if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    const rulesChange = changes[STORAGE_KEYS.RULES];
    const settingsChange = changes[STORAGE_KEYS.SETTINGS];
    const rememberedChange = changes[STORAGE_KEYS.REMEMBERED_REVEALS];
    if (!rulesChange && !settingsChange && !rememberedChange) return;

    if (rememberedChange) {
      const rulesForSync = rulesChange ? normalizeRules(rulesChange.newValue) : currentUserRules;
      applyAuthoritativeRememberedReveals(rememberedChange.newValue, {
        rawPreviousPersisted: rememberedChange.oldValue,
        rulesOverride: rulesForSync,
      });
      if (!rulesChange && !settingsChange) return;
    }

    const nextSettings: ExtensionSettings = settingsChange
      ? {
          ...DEFAULT_SETTINGS,
          ...((settingsChange.newValue as Partial<ExtensionSettings>) ?? {}),
        }
      : currentSettings;
    const nextConsented = hasAcceptedConsent(nextSettings);

    if (!consentAccepted) {
      if (nextConsented) {
        currentSettings = nextSettings;
        if (rulesChange) {
          currentUserRules = normalizeRules(rulesChange.newValue);
        }
        currentEffectiveRules = getEffectiveRules(currentUserRules, nextSettings);
        currentRuleSetHash = computeEffectiveRuleSetHash(currentUserRules, nextSettings);
        hasReceivedInitialRules = true;
        contentDiag.setEnabled(nextSettings.diagnosticLoggingEnabled ?? true);
        syncLocalFastPathConfigs();
        if (!rememberedChange) {
          refreshRememberedRevealsFromStorage();
        }
        activateAfterConsent();
      }
      return;
    }

    const prevUserRules = currentUserRules;
    const nextUserRules = rulesChange
      ? normalizeRules(rulesChange.newValue)
      : currentUserRules;
    if (rulesChange) {
      currentUserRules = nextUserRules;
      applyRememberedRulesFilter(prevUserRules, nextUserRules);
    }
    const nextHash =
      rulesChange ||
      (settingsChange && nextSettings.hideNsfwContent !== currentSettings.hideNsfwContent)
        ? computeEffectiveRuleSetHash(nextUserRules, nextSettings)
        : currentRuleSetHash;

    if (nextConsented && !swConn.hasPort()) {
      swConn.connect();
    }

    clearStorageFallbackTimer();
    storageFallbackTimer = window.setTimeout(() => {
      storageFallbackTimer = null;
      const hashDiffers = nextHash !== currentRuleSetHash;
      const settingsDiffer =
        nextConsented !== hasAcceptedConsent(currentSettings) ||
        nextSettings.masterEnabled !== currentSettings.masterEnabled ||
        nextSettings.hideShortsAds !== currentSettings.hideShortsAds ||
        nextSettings.hideNsfwContent !== currentSettings.hideNsfwContent ||
        nextSettings.aiEnabled !== currentSettings.aiEnabled ||
        nextSettings.modelPack !== currentSettings.modelPack ||
        nextSettings.backendPreference !== currentSettings.backendPreference ||
        nextSettings.watchSampleFps !== currentSettings.watchSampleFps ||
        nextSettings.language !== currentSettings.language;
      if (hashDiffers || settingsDiffer) {
        currentEffectiveRules = getEffectiveRules(nextUserRules, nextSettings);
        const triggersModelLoad =
          nextConsented &&
          nextSettings.aiEnabled &&
          (!currentSettings.aiEnabled ||
            nextSettings.modelPack !== currentSettings.modelPack ||
            nextSettings.backendPreference !== currentSettings.backendPreference);
        const nextModelLoading = !nextSettings.aiEnabled
          ? false
          : triggersModelLoad
            ? true
            : modelLoading;
        applyRulesOrSettingsUpdate(nextHash, nextSettings, undefined, nextModelLoading);
      }
    }, 150);
  });
}

// Fail-closed first-run consent check before reading or touching any YouTube page
if (typeof chrome !== 'undefined' && chrome.storage?.local?.get) {
  const initialRememberedEpoch = rememberedStorageEpoch;
  void chrome.storage.local
    .get([STORAGE_KEYS.SETTINGS, STORAGE_KEYS.RULES, STORAGE_KEYS.REMEMBERED_REVEALS])
    .then((data) => {
      const raw = data?.[STORAGE_KEYS.SETTINGS] as Partial<ExtensionSettings> | undefined;
      const loadedSettings: ExtensionSettings = { ...DEFAULT_SETTINGS, ...(raw ?? {}) };
      currentSettings = loadedSettings;
      if (hasAcceptedConsent(loadedSettings)) {
        currentUserRules = normalizeRules(data?.[STORAGE_KEYS.RULES]);
        currentEffectiveRules = getEffectiveRules(currentUserRules, loadedSettings);
        currentRuleSetHash = computeEffectiveRuleSetHash(currentUserRules, loadedSettings);
        if (rememberedStorageEpoch === initialRememberedEpoch) {
          applyAuthoritativeRememberedReveals(data?.[STORAGE_KEYS.REMEMBERED_REVEALS], {
            bumpEpoch: false,
          });
        }
        hasReceivedInitialRules = true;
        contentDiag.setEnabled(loadedSettings.diagnosticLoggingEnabled ?? true);
        void swConn.syncContentLocale(loadedSettings.language, refreshActiveScannersForLocale);
        syncLocalFastPathConfigs();
        activateAfterConsent();
      }
    })
    .catch(() => {
      // Fail closed if storage cannot be read
    });
}
