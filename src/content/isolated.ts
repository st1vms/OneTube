import { computeEffectiveRuleSetHash, getEffectiveRules } from '../shared/builtin-rules';
import { mergeStructuredVideoInfo } from '../shared/description-utils';
import { classifyYouTubePageType, DiagnosticBuffer } from '../shared/diagnostics';
import {
  getContentLocale,
  setContentLocaleBundle,
  type ContentLocaleBundle,
} from '../shared/i18n/content-runtime';
import { resolveLocalePreference, type LocalePreference } from '../shared/i18n/locales';
import { hasAcceptedConsent } from '../shared/legal';
import {
  MAIN_WORLD_CHANNEL,
  PORT_NAMES,
  type CardInteractionMetaItem,
  type ContentToSwMessage,
  type MainWorldBridgePayload,
  type MainWorldRequestPayload,
  type RulesUpdateReason,
  type ShortsSequenceItem,
  type SwToContentMessage,
} from '../shared/messages';
import { normalizeRules, STORAGE_KEYS } from '../shared/storage';
import {
  DEFAULT_SETTINGS,
  type CaptionCue,
  type CaptionTrackInfo,
  type ExtensionSettings,
  type PageStats,
  type Rule,
  type StructuredVideoInfoItem,
  type VideoCardInput,
} from '../shared/types';
import { CardSurfaceScanner } from './scanners/feed-scanner';
import { PreloadedShortsScanner } from './scanners/shorts-scanner';
import { WatchPageMonitor } from './scanners/watch-monitor';
import {
  classifyYouTubeRoute,
  findFeedScanRoot,
  findFeedShelfMountPoint,
  findSidebarScanRoot,
  findSidebarSponsoredScanRoot,
  findSidebarShelfMountTarget,
  isSearchResultsPage,
  YT_SELECTORS,
  type PageRoute,
} from './selectors';

let port: chrome.runtime.Port | null = null;
let currentRoute: PageRoute = 'other';
let currentHref = '';
let currentRuleSetHash = '';
let currentUserRules: Rule[] = [];
let currentEffectiveRules: Rule[] = [];
let consentAccepted = false;
let isolatedRuntimeStarted = false;
let mainWorldListenerAttached = false;
let mainWorldActivationRequested = false;
let hasReceivedInitialRules = false;
let modelLoading = false;
let currentSettings: ExtensionSettings = { ...DEFAULT_SETTINGS };
const preDispatchedEarlyShortIds = new Set<string>();
let contentLocaleSyncSeq = 0;

function refreshActiveScannersForLocale(): void {
  if (!hasReceivedInitialRules || !consentAccepted) return;
  const effectiveEnabled = isScannerExecutionEnabled();
  const sponsoredEnabled = isSponsoredRuleEnabled();
  feedScanner.onRulesOrSettingsUpdated(
    currentRuleSetHash,
    effectiveEnabled,
    sponsoredEnabled
  );
  sidebarScanner.onRulesOrSettingsUpdated(
    currentRuleSetHash,
    effectiveEnabled,
    sponsoredEnabled
  );
  shortsScanner.onRulesOrSettingsUpdated(
    currentRuleSetHash,
    effectiveEnabled,
    sponsoredEnabled
  );
  watchMonitor.onRulesOrSettingsUpdated(
    { ...currentSettings, masterEnabled: effectiveEnabled },
    currentRuleSetHash,
    currentEffectiveRules
  );
}

async function syncContentLocale(preference: LocalePreference | undefined): Promise<void> {
  const target = resolveLocalePreference(preference);
  if (target === getContentLocale()) return;
  const seq = ++contentLocaleSyncSeq;
  if (target === 'en') {
    setContentLocaleBundle('en', null);
    refreshActiveScannersForLocale();
    return;
  }
  try {
    if (typeof chrome !== 'undefined' && typeof chrome.runtime?.sendMessage === 'function') {
      const resp = (await chrome.runtime.sendMessage({
        type: 'GET_CONTENT_LOCALE_BUNDLE',
        locale: target,
      })) as { locale?: string; bundle?: ContentLocaleBundle | null } | undefined;
      if (seq !== contentLocaleSyncSeq) return;
      if (resp && resp.bundle) {
        setContentLocaleBundle(target, resp.bundle);
        refreshActiveScannersForLocale();
        return;
      }
    }
  } catch {
    // Fall back to English bundle if service worker is unavailable
  }
  if (seq === contentLocaleSyncSeq) {
    setContentLocaleBundle(target, null);
    refreshActiveScannersForLocale();
  }
}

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
let pageInferences = 0;
let pageInferenceMsTotal = 0;
let pageStatsPublishTimer: number | null = null;
let lastPublishedPageStatsSig = '';

// Cache intercepted caption & video metadata in case MAIN world fires before route handler finishes
const pendingCaptionTracksByVideo = new Map<string, CaptionTrackInfo[]>();
const pendingCaptionPayloadByVideo = new Map<
  string,
  { rawPayload: string; format: 'json3' | 'xml' }
>();
const pendingCaptionCuesByVideo = new Map<string, CaptionCue[]>();
let pendingShortsSequenceItems: ShortsSequenceItem[] = [];
const pendingVideoMetaByVideo = new Map<
  string,
  {
    title?: string;
    channelName?: string;
    description?: string;
    tags?: string[];
    category?: string;
    structuredInfo?: StructuredVideoInfoItem[];
    isLive?: boolean;
    isAd?: boolean;
    isAgeRestricted?: boolean;
    metadataFromPage?: boolean;
  }
>();

const pendingCardInteractionMetaByVideo = new Map<string, CardInteractionMetaItem>();
let nativeMenuRequestSeq = 0;

function requestMainWorldOpenNativeMenu(
  sourceCard: HTMLElement,
  anchorBtn: HTMLElement,
  card?: { videoId?: string; channelName?: string; channelUrl?: string }
): void {
  if (!sourceCard.isConnected || !anchorBtn.isConnected) return;
  const requestId = `menu-${++nativeMenuRequestSeq}-${Date.now().toString(36)}`;
  sourceCard.setAttribute('data-ytai-menu-source', requestId);
  anchorBtn.setAttribute('data-ytai-menu-anchor', requestId);
  const req: MainWorldRequestPayload = {
    channel: MAIN_WORLD_CHANNEL,
    type: 'OPEN_NATIVE_CARD_MENU',
    requestId,
    videoId: card?.videoId,
    channelName: card?.channelName,
    channelUrl: card?.channelUrl,
  };
  window.postMessage(req, window.location.origin);
}

function requestMainWorldCaptions(videoId: string): void {
  const req: MainWorldRequestPayload = {
    channel: MAIN_WORLD_CHANNEL,
    type: 'REQUEST_WATCH_CAPTIONS',
    videoId,
  };
  window.postMessage(req, window.location.origin);
}

function requestMainWorldShortsControl(action: 'pause' | 'play'): void {
  const req: MainWorldRequestPayload = {
    channel: MAIN_WORLD_CHANNEL,
    type: 'SHORTS_PLAYER_CONTROL',
    action,
  };
  window.postMessage(req, window.location.origin);
}

function requestMainWorldShortsNavigate(
  videoId: string,
  direction: 'prev' | 'next',
  hint?: { expectedHops?: number; beyondTargetIds?: string[] }
): void {
  const req: MainWorldRequestPayload = {
    channel: MAIN_WORLD_CHANNEL,
    type: 'SHORTS_NAVIGATE_TO_VIDEO',
    videoId,
    direction,
    expectedHops: hint?.expectedHops,
    beyondTargetIds: hint?.beyondTargetIds,
  };
  window.postMessage(req, window.location.origin);
}

function getActivePort(): chrome.runtime.Port | null {
  if (!port) {
    connectPort();
  }
  return port;
}

function postToSw(msg: ContentToSwMessage): void {
  const firstPort = getActivePort();
  try {
    firstPort?.postMessage(msg);
  } catch {
    port = null;
    const retryPort = getActivePort();
    try {
      retryPort?.postMessage(msg);
    } catch {
      // Extension context may have reloaded
    }
  }
}

function sendVideoBatch(videos: VideoCardInput[]): void {
  if (videos.length === 0) return;
  postToSw({
    type: 'EVALUATE_VIDEOS',
    requestId: crypto.randomUUID(),
    videos,
  });
}

const contentDiag = new DiagnosticBuffer({
  source: 'content',
  onFlush: (entries) => postToSw({ type: 'DIAGNOSTIC_LOG_BATCH', entries }),
  flushIntervalMs: 600,
  maxBatchSize: 20,
});

function resetPageInferenceStats(): void {
  pageInferences = 0;
  pageInferenceMsTotal = 0;
}

function collectLivePageStats(): PageStats {
  const pageType = classifyYouTubePageType(window.location.pathname);
  const scannedIds = new Set<string>();
  const blockedIds = new Set<string>();
  const highlightedIds = new Set<string>();

  const mergeCounts = (counts: {
    scannedIds: Set<string>;
    blockedIds: Set<string>;
    highlightedIds: Set<string>;
  }) => {
    for (const id of counts.scannedIds) scannedIds.add(id);
    for (const id of counts.blockedIds) blockedIds.add(id);
    for (const id of counts.highlightedIds) highlightedIds.add(id);
  };

  if (isScannerExecutionEnabled() || isSponsoredRuleEnabled()) {
    if (currentRoute === 'feed') {
      mergeCounts(feedScanner.getLivePageCounts());
    } else if (currentRoute === 'watch') {
      mergeCounts(watchMonitor.getLivePageCounts());
      mergeCounts(sidebarScanner.getLivePageCounts());
    } else if (currentRoute === 'shorts') {
      mergeCounts(shortsScanner.getLivePageCounts());
    }
  }

  // Ensure Hide takes precedence over Highlight if a video appeared in both Watch & Sidebar
  for (const id of blockedIds) {
    highlightedIds.delete(id);
  }

  return {
    route: currentRoute,
    pageType,
    videosBlocked: blockedIds.size,
    videosHighlighted: highlightedIds.size,
    videosScanned: scannedIds.size,
    avgInferenceMs: pageInferences > 0 ? Math.round(pageInferenceMsTotal / pageInferences) : 0,
    ruleSetHash: currentRuleSetHash,
  };
}

function publishLivePageStatsNow(force = false): void {
  if (pageStatsPublishTimer !== null) {
    window.clearTimeout(pageStatsPublishTimer);
    pageStatsPublishTimer = null;
  }
  const stats = collectLivePageStats();
  const sig = `${stats.route}|${stats.pageType}|${stats.videosBlocked}|${stats.videosHighlighted}|${stats.videosScanned}|${stats.avgInferenceMs}|${stats.ruleSetHash}`;
  if (!force && sig === lastPublishedPageStatsSig) return;
  lastPublishedPageStatsSig = sig;
  postToSw({ type: 'PAGE_STATS_UPDATED', stats });
}

function schedulePublishLivePageStats(): void {
  if (pageStatsPublishTimer !== null) return;
  pageStatsPublishTimer = window.setTimeout(() => {
    pageStatsPublishTimer = null;
    publishLivePageStatsNow(false);
  }, 80);
}

const feedScanner = new CardSurfaceScanner({
  surface: 'feed',
  cardSelector: YT_SELECTORS.feedCards,
  sponsoredCardSelector: YT_SELECTORS.feedSponsoredCards,
  scanRootResolver: findFeedScanRoot,
  mountResolver: findFeedShelfMountPoint,
  deduplicateOriginal: () => !isSearchResultsPage(),
  onRequestEvaluate: sendVideoBatch,
  onSponsoredCardBlocked: (adInfo) => {
    postToSw({
      type: 'RECORD_SHORTS_AD_BLOCKED',
      videoId: adInfo.videoId,
      title: adInfo.title,
      channelName: adInfo.channelName,
      surface: adInfo.surface,
      reason: adInfo.reason,
    });
  },
  onOpenNativeMenu: requestMainWorldOpenNativeMenu,
  onFilterChipChanged: () => {
    resetPageInferenceStats();
    postToSw({ type: 'FEED_VIEW_RESET', surface: 'feed' });
    schedulePublishLivePageStats();
  },
  onPageStatsChanged: () => schedulePublishLivePageStats(),
  onDiagnostic: (level, event, message, data) => contentDiag.log('dom', level, event, message, data),
});

const sidebarScanner = new CardSurfaceScanner({
  surface: 'sidebar',
  cardSelector: YT_SELECTORS.sidebarCards,
  sponsoredCardSelector: YT_SELECTORS.sidebarSponsoredCards,
  scanRootResolver: findSidebarScanRoot,
  sponsoredScanRootResolver: findSidebarSponsoredScanRoot,
  mountResolver: findSidebarShelfMountTarget,
  onRequestEvaluate: sendVideoBatch,
  onSponsoredCardBlocked: (adInfo) => {
    postToSw({
      type: 'RECORD_SHORTS_AD_BLOCKED',
      videoId: adInfo.videoId,
      title: adInfo.title,
      channelName: adInfo.channelName,
      surface: adInfo.surface,
      reason: adInfo.reason,
    });
  },
  onOpenNativeMenu: requestMainWorldOpenNativeMenu,
  onPageStatsChanged: () => schedulePublishLivePageStats(),
  onDiagnostic: (level, event, message, data) => contentDiag.log('dom', level, event, message, data),
});

const shortsScanner = new PreloadedShortsScanner(
  sendVideoBatch,
  requestMainWorldShortsControl,
  (adInfo) => {
    postToSw({
      type: 'RECORD_SHORTS_AD_BLOCKED',
      videoId: adInfo.videoId,
      title: adInfo.title,
      channelName: adInfo.channelName,
      reason: adInfo.reason,
      isCow: adInfo.isCow,
    });
  },
  () => schedulePublishLivePageStats(),
  requestMainWorldShortsNavigate,
  (level, event, message, data) => contentDiag.log('dom', level, event, message, data)
);

const watchMonitor = new WatchPageMonitor({
  onWatchContext: (context) => {
    postToSw({ type: 'WATCH_CONTEXT', context });
  },
  onEvaluateMetadata: (video) => {
    sendVideoBatch([video]);
  },
  onCaptionTracks: (videoId, tracks) => {
    postToSw({ type: 'WATCH_CAPTIONS_TRACKS', videoId, tracks });
  },
  onCaptionPayload: (videoId, rawPayload, format) => {
    postToSw({ type: 'WATCH_CAPTIONS_PAYLOAD', videoId, rawPayload, format });
  },
  onCaptionCues: (videoId, cues) => {
    postToSw({ type: 'WATCH_CAPTIONS_CUES', videoId, cues });
  },
  onRecheckCaptions: (videoId) => {
    postToSw({ type: 'WATCH_RECHECK_CAPTIONS', videoId });
    requestMainWorldCaptions(videoId);
  },
  onLiveCaptionText: (videoId, text, timestampSec) => {
    postToSw({ type: 'WATCH_LIVE_CAPTION', videoId, text, timestampSec });
  },
  onSampleFrame: (videoId, timestampSec, frameBase64) => {
    postToSw({ type: 'WATCH_FRAME', videoId, timestampSec, frameBase64 });
  },
  onRecordWatchPause: (videoId, title, channelName, match) => {
    postToSw({ type: 'RECORD_WATCH_PAUSE', videoId, title, channelName, match });
  },
  onPageStatsChanged: () => schedulePublishLivePageStats(),
  onDiagnostic: (level, event, message, data) => contentDiag.log('dom', level, event, message, data),
});

let reconnectTimer: number | null = null;
let storageFallbackTimer: number | null = null;
let spaNavTimer: number | null = null;

function clearReconnectTimer(): void {
  if (reconnectTimer !== null) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function clearSpaNavTimer(): void {
  if (spaNavTimer !== null) {
    window.clearTimeout(spaNavTimer);
    spaNavTimer = null;
  }
}

function syncLocalFastPathConfigs(effectiveEnabled = isScannerExecutionEnabled()): void {
  const activeRules = effectiveEnabled && hasAcceptedConsent(currentSettings) ? currentEffectiveRules : [];
  const aiEnabled = Boolean(effectiveEnabled && currentSettings.aiEnabled);
  feedScanner.setLocalFastPathConfig(activeRules, aiEnabled);
  sidebarScanner.setLocalFastPathConfig(activeRules, aiEnabled);
  shortsScanner.setLocalFastPathConfig(activeRules, aiEnabled);
}

function attachMainWorldMessageListener(): void {
  if (mainWorldListenerAttached) return;
  mainWorldListenerAttached = true;
  window.addEventListener('message', handleMainWorldMessage);
}

function clearStorageFallbackTimer(): void {
  if (storageFallbackTimer !== null) {
    window.clearTimeout(storageFallbackTimer);
    storageFallbackTimer = null;
  }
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
  void syncContentLocale(currentSettings.language);

  const scannerEnabled = isScannerExecutionEnabled();
  syncLocalFastPathConfigs(scannerEnabled);
  if (isReconnectNoop) {
    // Port reconnected after MV3 service worker idle sleep with unchanged rules/settings:
    // avoid resetting already-evaluated masks/shelves (prevents periodic unhide flicker),
    // re-push live current-page stats to the freshly woken SW, and scan any newly hydrated cards.
    if (nextConsented) {
      publishLivePageStatsNow(true);
      rescanActiveRoute();
    }
    return;
  }

  const effectiveEnabled = scannerEnabled;
  const sponsoredEnabled = isSponsoredRuleEnabled();
  resetPageInferenceStats();
  feedScanner.onRulesOrSettingsUpdated(
    currentRuleSetHash,
    effectiveEnabled,
    sponsoredEnabled
  );
  sidebarScanner.onRulesOrSettingsUpdated(
    currentRuleSetHash,
    effectiveEnabled,
    sponsoredEnabled
  );
  shortsScanner.onRulesOrSettingsUpdated(
    currentRuleSetHash,
    effectiveEnabled,
    sponsoredEnabled
  );
  watchMonitor.onRulesOrSettingsUpdated(
    { ...currentSettings, masterEnabled: effectiveEnabled },
    currentRuleSetHash,
    hasReceivedInitialRules && nextConsented ? currentEffectiveRules : []
  );
  if (nextConsented) {
    publishLivePageStatsNow(true);
  }
}

function handleSwMessage(msg: SwToContentMessage): void {
  switch (msg.type) {
    case 'RULES_OR_SETTINGS_UPDATED': {
      currentEffectiveRules = msg.rules;
      currentUserRules = msg.rules.filter((r) => !r.id.startsWith('builtin:'));
      applyRulesOrSettingsUpdate(msg.ruleSetHash, msg.settings, msg.reason, msg.modelLoading);
      break;
    }

    case 'VIDEO_EVALUATED': {
      if (modelLoading) break;
      const { result } = msg;
      if (!currentRuleSetHash || !result.ruleSetHash || result.ruleSetHash === currentRuleSetHash) {
        if (result.inferenceMs >= 0) {
          pageInferences++;
          pageInferenceMsTotal += result.inferenceMs;
        }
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

function scheduleReconnect(delayMs = 1000): void {
  if (reconnectTimer !== null) return;
  if (!chrome.runtime?.id) return;
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = null;
    connectPort();
  }, delayMs);
}

function connectPort(): void {
  if (port) return;
  if (!chrome.runtime?.id) return;
  clearReconnectTimer();
  try {
    const nextPort = chrome.runtime.connect({ name: PORT_NAMES.CONTENT });
    port = nextPort;
    nextPort.onMessage.addListener((msg: SwToContentMessage) => {
      handleSwMessage(msg);
    });
    nextPort.onDisconnect.addListener(() => {
      // Guard against an older port's delayed disconnect clobbering a freshly reconnected port.
      // Leave idle/suspended MV3 ports closed until this tab becomes visible or sends a message,
      // preventing an endless 30s SW wake/sleep refresh loop.
      if (port === nextPort) {
        port = null;
      }
    });
  } catch {
    port = null;
    scheduleReconnect(1500);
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
    shortsScanner.onShortsUrlChanged();
    return;
  }

  postToSw({ type: 'PAGE_NAVIGATED', url: href, surface: route });
  resetPageInferenceStats();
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
    pendingShortsSequenceItems = [];
  }

  const scannerEnabled = isScannerExecutionEnabled();
  const sponsoredEnabled = isSponsoredRuleEnabled();
  syncLocalFastPathConfigs(scannerEnabled);
  if (route === 'feed') {
    feedScanner.start(
      currentRuleSetHash,
      scannerEnabled,
      sponsoredEnabled
    );
    if (pendingCardInteractionMetaByVideo.size > 0) {
      feedScanner.ingestCardInteractionMeta([...pendingCardInteractionMetaByVideo.values()]);
    }
  } else if (route === 'watch') {
    watchMonitor.start(
      { ...currentSettings, masterEnabled: scannerEnabled },
      currentRuleSetHash,
      hasReceivedInitialRules ? currentEffectiveRules : []
    );
    sidebarScanner.start(
      currentRuleSetHash,
      scannerEnabled,
      sponsoredEnabled
    );
    if (pendingCardInteractionMetaByVideo.size > 0) {
      sidebarScanner.ingestCardInteractionMeta([...pendingCardInteractionMetaByVideo.values()]);
    }
    // Replay any caption & video metadata that MAIN world intercepted slightly earlier
    for (const [videoId, meta] of pendingVideoMetaByVideo) {
      watchMonitor.ingestVideoMeta(videoId, meta);
    }
    for (const [videoId, payload] of pendingCaptionPayloadByVideo) {
      watchMonitor.onCaptionPayloadReceived(videoId, payload.rawPayload, payload.format);
    }
    for (const [videoId, cues] of pendingCaptionCuesByVideo) {
      watchMonitor.onCaptionCuesReceived(videoId, cues);
    }
    for (const [videoId, tracks] of pendingCaptionTracksByVideo) {
      watchMonitor.onCaptionTracksReceived(videoId, tracks);
    }
  } else if (route === 'shorts') {
    for (const [videoId, meta] of pendingVideoMetaByVideo) {
      shortsScanner.ingestVideoMeta(videoId, meta);
    }
    shortsScanner.start(
      currentRuleSetHash,
      scannerEnabled,
      sponsoredEnabled
    );
    if (pendingShortsSequenceItems.length > 0) {
      shortsScanner.ingestSequenceShorts(pendingShortsSequenceItems);
    }
  }
  publishLivePageStatsNow(true);
}

function handleMainWorldMessage(event: MessageEvent): void {
  if (!consentAccepted) return;
  if (event.source !== window || event.origin !== window.location.origin) return;
  const data = event.data as Partial<MainWorldBridgePayload> | null;
  if (!data || data.channel !== MAIN_WORLD_CHANNEL) return;
  if (data.type === 'CAPTION_TRACKS' && data.videoId && Array.isArray(data.tracks)) {
    pendingCaptionTracksByVideo.set(data.videoId, data.tracks);
    watchMonitor.onCaptionTracksReceived(data.videoId, data.tracks);
  } else if (data.type === 'CAPTION_PAYLOAD' && data.videoId && data.rawPayload && data.format) {
    pendingCaptionPayloadByVideo.set(data.videoId, {
      rawPayload: data.rawPayload,
      format: data.format,
    });
    watchMonitor.onCaptionPayloadReceived(data.videoId, data.rawPayload, data.format);
  } else if (data.type === 'CAPTION_CUES' && data.videoId && Array.isArray(data.cues)) {
    pendingCaptionCuesByVideo.set(data.videoId, data.cues);
    watchMonitor.onCaptionCuesReceived(data.videoId, data.cues);
  } else if (data.type === 'SHORTS_VIDEO_META' && data.videoId) {
    const prev = pendingVideoMetaByVideo.get(data.videoId);
    const mergedTags = (() => {
      const out = [...(prev?.tags ?? [])];
      for (const t of data.tags ?? []) {
        const clean = t.trim();
        if (clean && !out.some((x) => x.toLocaleLowerCase() === clean.toLocaleLowerCase())) {
          out.push(clean);
        }
      }
      return out.length > 0 ? out.slice(0, 40) : undefined;
    })();
    const mergedStructured = mergeStructuredVideoInfo(prev?.structuredInfo, data.structuredInfo);
    const mergedMeta = {
      title: data.title || prev?.title,
      channelName: data.channelName || prev?.channelName,
      description:
        (data.description?.length ?? 0) >= (prev?.description?.length ?? 0)
          ? data.description || prev?.description
          : prev?.description,
      tags: mergedTags,
      category: data.category || prev?.category,
      structuredInfo: mergedStructured.length > 0 ? mergedStructured : undefined,
      isLive: Boolean(data.isLive || prev?.isLive) || undefined,
      isAd: data.isAd !== undefined ? Boolean(data.isAd) : Boolean(prev?.isAd),
      isAgeRestricted: Boolean(data.isAgeRestricted || prev?.isAgeRestricted) || undefined,
      metadataFromPage: Boolean(data.metadataFromPage || prev?.metadataFromPage) || undefined,
    };
    if (pendingVideoMetaByVideo.size >= 250 && !pendingVideoMetaByVideo.has(data.videoId)) {
      const oldest = pendingVideoMetaByVideo.keys().next().value;
      if (oldest) pendingVideoMetaByVideo.delete(oldest);
    }
    pendingVideoMetaByVideo.set(data.videoId, mergedMeta);
    shortsScanner.ingestVideoMeta(data.videoId, mergedMeta);
    watchMonitor.ingestVideoMeta(data.videoId, mergedMeta);
    if (
      !isolatedRuntimeStarted &&
      isScannerExecutionEnabled() &&
      classifyYouTubeRoute(window.location.pathname) === 'shorts' &&
      !mergedMeta.isAd &&
      !preDispatchedEarlyShortIds.has(data.videoId)
    ) {
      const urlShortMatch = /^\/shorts\/([a-zA-Z0-9_-]{11})/.exec(window.location.pathname);
      if (urlShortMatch?.[1] === data.videoId) {
        preDispatchedEarlyShortIds.add(data.videoId);
        sendVideoBatch([
          {
            videoId: data.videoId,
            surface: 'shorts',
            title: mergedMeta.title || '',
            channelName: mergedMeta.channelName || '',
            description: mergedMeta.description,
            tags: mergedMeta.tags,
            category: mergedMeta.category,
            structuredInfo: mergedMeta.structuredInfo,
            isLive: mergedMeta.isLive,
            isAgeRestricted: mergedMeta.isAgeRestricted,
            metadataFromPage: mergedMeta.metadataFromPage,
            thumbnailUrl: `https://i.ytimg.com/vi/${data.videoId}/hqdefault.jpg`,
            videoUrl: `https://www.youtube.com/shorts/${data.videoId}`,
            priority: 0,
            visualOrder: 0,
            scanGen: 0,
          },
        ]);
      }
    }
  } else if (data.type === 'SHORTS_SEQUENCE_ITEMS' && Array.isArray(data.items)) {
    const byId = new Map(pendingShortsSequenceItems.map((it) => [it.videoId, it]));
    for (const item of data.items) {
      if (!item?.videoId) continue;
      const existing = byId.get(item.videoId);
      if (existing) {
        existing.title = item.title || existing.title;
        existing.channelName = item.channelName || existing.channelName;
        existing.thumbnailUrl = item.thumbnailUrl || existing.thumbnailUrl;
      } else {
        const copy = { ...item };
        byId.set(item.videoId, copy);
        pendingShortsSequenceItems.push(copy);
      }
    }
    if (pendingShortsSequenceItems.length > 150) {
      pendingShortsSequenceItems = pendingShortsSequenceItems.slice(-150);
    }
    if (currentRoute === 'shorts') {
      shortsScanner.ingestSequenceShorts(data.items);
    }
  } else if (data.type === 'SHORTS_NAVIGATE_DONE' && data.videoId) {
    shortsScanner.onShortsNavigateDone(data.videoId, Boolean(data.found));
  } else if (data.type === 'YT_INNERTUBE_CONFIG' && (data.apiKey || data.clientVersion)) {
    postToSw({
      type: 'YT_INNERTUBE_CONFIG',
      apiKey: data.apiKey,
      clientVersion: data.clientVersion,
    });
  } else if (data.type === 'CARD_INTERACTION_META' && Array.isArray(data.items)) {
    for (const item of data.items) {
      if (!item?.videoId) continue;
      const prev = pendingCardInteractionMetaByVideo.get(item.videoId);
      const merged: CardInteractionMetaItem = {
        videoId: item.videoId,
        channelUrl:
          item.channelUrl?.includes('/@')
            ? item.channelUrl
            : prev?.channelUrl || item.channelUrl,
        animatedPreviewUrl: item.animatedPreviewUrl || prev?.animatedPreviewUrl,
        descriptionSnippet:
          (item.descriptionSnippet?.length ?? 0) > (prev?.descriptionSnippet?.length ?? 0)
            ? item.descriptionSnippet
            : prev?.descriptionSnippet,
        isLive: Boolean(prev?.isLive || item.isLive) || undefined,
        isAgeRestricted: Boolean(prev?.isAgeRestricted || item.isAgeRestricted) || undefined,
      };
      if (
        pendingCardInteractionMetaByVideo.size >= 1500 &&
        !pendingCardInteractionMetaByVideo.has(item.videoId)
      ) {
        const oldest = pendingCardInteractionMetaByVideo.keys().next().value;
        if (oldest) pendingCardInteractionMetaByVideo.delete(oldest);
      }
      pendingCardInteractionMetaByVideo.set(item.videoId, merged);
    }
    feedScanner.ingestCardInteractionMeta(data.items);
    sidebarScanner.ingestCardInteractionMeta(data.items);
  } else if (data.type === 'CARD_DISMISSED' && data.videoId && (data.scope === 'video' || data.scope === 'channel')) {
    const dismissal = {
      videoId: data.videoId,
      scope: data.scope,
      channelName: data.channelName,
      channelUrl: data.channelUrl,
    };
    feedScanner.dismissVideoOrChannel(dismissal);
    sidebarScanner.dismissVideoOrChannel(dismissal);
  }
}

// Listen for YouTube SPA navigation lifecycle (including Back/Forward history transitions)
function handleSpaNavigation(triggerRescanIfUnchanged = false, delayMs = 30): void {
  if (!consentAccepted) return;
  // Inside /shorts/*, react synchronously (0ms) so Shorts scroll transitions are silky smooth
  if (currentRoute === 'shorts' && classifyYouTubeRoute(window.location.pathname) === 'shorts') {
    const prevHref = currentHref;
    activateRoute();
    // If history.pushState updated URL before YouTube finished mounting <ytd-shorts> on SPA entry,
    // still trigger a rescan when yt-navigate-finish / yt-page-data-updated arrives!
    if (triggerRescanIfUnchanged && currentHref === prevHref) {
      rescanActiveRoute();
    }
    return;
  }
  const run = () => {
    const prevHref = currentHref;
    const prevRoute = currentRoute;
    activateRoute();
    // On Back/Forward (`popstate` / 250ms poll), `currentHref` often updates BEFORE YouTube's
    // Polymer router unhides the destination page; when `yt-navigate-finish` or
    // `yt-page-data-updated` fires next, force an immediate rescan of the now-visible page!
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

  // Ensure MAIN-world listener is attached (may already be listening from document_start)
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

  // Handle Chrome BFCache (Back/Forward Cache) restore when navigating Back/Forward across pages
  window.addEventListener('pagehide', () => {
    clearReconnectTimer();
    clearSpaNavTimer();
  });

  window.addEventListener('pageshow', (event: PageTransitionEvent) => {
    if (!event.persisted || !consentAccepted) return;
    const pageType = classifyYouTubePageType(window.location.pathname);
    contentDiag.log('dom', 'info', 'bfcache_pageshow', `Page restored from BFCache (${pageType}); reconnecting port & reactivating route`, {
      pageType,
      pathname: window.location.pathname,
    });
    // Force a fresh runtime Port because Chrome disconnects ports upon entering BFCache
    const stalePort = port;
    port = null;
    try {
      stalePort?.disconnect();
    } catch {
      // Ignore already-disconnected port
    }
    connectPort();
    activateRoute(true);
  });

  // Lightweight URL change guard in case YouTube updates history silently
  window.setInterval(() => {
    if (!consentAccepted) return;
    if (window.location.href !== currentHref) {
      activateRoute();
    }
  }, 250);

  document.addEventListener('visibilitychange', () => {
    if (!consentAccepted) return;
    if (!document.hidden) {
      if (!port) {
        connectPort();
      }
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
          sendResponse(consentAccepted ? collectLivePageStats() : null);
          return false;
        }
        if (msg?.type === 'YTAI_SW_BROADCAST' && msg.message) {
          handleSwMessage(msg.message);
          if (!document.hidden && !port) {
            connectPort();
          }
          return false;
        }
        return undefined;
      }
    );
  }

  connectPort();
  activateRoute();
  // Ask MAIN world to replay any Shorts sequence, video metadata, captions, or Innertube config
  // intercepted after BRIDGE_ACTIVATE while waiting for DOM readiness.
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
  // Attach listener, activate MAIN-world bridge, and pre-warm SW/offscreen port at document_start
  // so SW initialization & early metadata capture run in parallel with YouTube HTML parsing.
  attachMainWorldMessageListener();
  requestMainWorldActivate();
  connectPort();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => startIsolatedRuntime(), { once: true });
  } else {
    startIsolatedRuntime();
  }
}

// Keep diagnostic buffer disabled until consent is confirmed from chrome.storage.local
contentDiag.setEnabled(false);

// Direct chrome.storage.onChanged listener:
// - Before consent: waits passively with zero DOM/YouTube activity until consentAccepted becomes true.
// - After consent: provides MV3 service-worker wake resilience so rule/setting edits apply live.
if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    const rulesChange = changes[STORAGE_KEYS.RULES];
    const settingsChange = changes[STORAGE_KEYS.SETTINGS];
    if (!rulesChange && !settingsChange) return;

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
        activateAfterConsent();
      }
      return;
    }

    const nextUserRules = rulesChange
      ? normalizeRules(rulesChange.newValue)
      : currentUserRules;
    if (rulesChange) {
      currentUserRules = nextUserRules;
    }
    const nextHash =
      rulesChange ||
      (settingsChange && nextSettings.hideNsfwContent !== currentSettings.hideNsfwContent)
        ? computeEffectiveRuleSetHash(nextUserRules, nextSettings)
        : currentRuleSetHash;

    if (nextConsented && !port) {
      connectPort();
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
  void chrome.storage.local
    .get([STORAGE_KEYS.SETTINGS, STORAGE_KEYS.RULES])
    .then((data) => {
      const raw = data?.[STORAGE_KEYS.SETTINGS] as Partial<ExtensionSettings> | undefined;
      const loadedSettings: ExtensionSettings = { ...DEFAULT_SETTINGS, ...(raw ?? {}) };
      currentSettings = loadedSettings;
      if (hasAcceptedConsent(loadedSettings)) {
        currentUserRules = normalizeRules(data?.[STORAGE_KEYS.RULES]);
        currentEffectiveRules = getEffectiveRules(currentUserRules, loadedSettings);
        currentRuleSetHash = computeEffectiveRuleSetHash(currentUserRules, loadedSettings);
        hasReceivedInitialRules = true;
        contentDiag.setEnabled(loadedSettings.diagnosticLoggingEnabled ?? true);
        void syncContentLocale(loadedSettings.language);
        syncLocalFastPathConfigs();
        activateAfterConsent();
      }
    })
    .catch(() => {
      // Fail closed if storage cannot be read
    });
}
