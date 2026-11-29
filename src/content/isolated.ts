import { DiagnosticBuffer } from '../shared/diagnostics';
import {
  MAIN_WORLD_CHANNEL,
  PORT_NAMES,
  type ContentToSwMessage,
  type MainWorldBridgePayload,
  type MainWorldRequestPayload,
  type SwToContentMessage,
} from '../shared/messages';
import {
  DEFAULT_SETTINGS,
  type CaptionCue,
  type CaptionTrackInfo,
  type ExtensionSettings,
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
  findSidebarShelfMountTarget,
  isSearchResultsPage,
  YT_SELECTORS,
  type PageRoute,
} from './selectors';

let port: chrome.runtime.Port | null = null;
let currentRoute: PageRoute = 'other';
let currentHref = '';
let currentRuleSetHash = '';
let currentSettings: ExtensionSettings = { ...DEFAULT_SETTINGS };

// Cache intercepted caption & video metadata in case MAIN world fires before route handler finishes
const pendingCaptionTracksByVideo = new Map<string, CaptionTrackInfo[]>();
const pendingCaptionPayloadByVideo = new Map<
  string,
  { rawPayload: string; format: 'json3' | 'xml' }
>();
const pendingCaptionCuesByVideo = new Map<string, CaptionCue[]>();
const pendingVideoMetaByVideo = new Map<
  string,
  { title?: string; channelName?: string; description?: string; tags?: string[]; isAd?: boolean }
>();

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

const feedScanner = new CardSurfaceScanner({
  surface: 'feed',
  cardSelector: YT_SELECTORS.feedCards,
  scanRootResolver: findFeedScanRoot,
  mountResolver: findFeedShelfMountPoint,
  deduplicateOriginal: () => !isSearchResultsPage(),
  maxShelfItems: () => (isSearchResultsPage() ? 12 : Number.POSITIVE_INFINITY),
  onRequestEvaluate: sendVideoBatch,
  onDiagnostic: (level, event, message, data) => contentDiag.log('dom', level, event, message, data),
});

const sidebarScanner = new CardSurfaceScanner({
  surface: 'sidebar',
  cardSelector: YT_SELECTORS.sidebarCards,
  scanRootResolver: findSidebarScanRoot,
  mountResolver: findSidebarShelfMountTarget,
  onRequestEvaluate: sendVideoBatch,
  onDiagnostic: (level, event, message, data) => contentDiag.log('dom', level, event, message, data),
});

const shortsScanner = new PreloadedShortsScanner(sendVideoBatch, requestMainWorldShortsControl);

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
});

function handleSwMessage(msg: SwToContentMessage): void {
  switch (msg.type) {
    case 'RULES_OR_SETTINGS_UPDATED': {
      currentSettings = msg.settings;
      currentRuleSetHash = msg.ruleSetHash;
      contentDiag.setEnabled(currentSettings.diagnosticLoggingEnabled ?? true);
      feedScanner.onRulesOrSettingsUpdated(currentRuleSetHash, currentSettings.masterEnabled);
      sidebarScanner.onRulesOrSettingsUpdated(currentRuleSetHash, currentSettings.masterEnabled);
      shortsScanner.onRulesOrSettingsUpdated(currentRuleSetHash, currentSettings.masterEnabled);
      watchMonitor.onRulesOrSettingsUpdated(currentSettings, currentRuleSetHash);
      break;
    }

    case 'VIDEO_EVALUATED': {
      const { result } = msg;
      if (result.surface === 'feed') {
        feedScanner.applyEvaluationResult(result);
      } else if (result.surface === 'sidebar') {
        sidebarScanner.applyEvaluationResult(result);
      } else if (result.surface === 'shorts') {
        shortsScanner.applyEvaluationResult(result);
      } else if (result.surface === 'watch') {
        watchMonitor.onMetadataEvaluationResult(result);
      }
      break;
    }

    case 'WATCH_CAPTION_MATCHES': {
      watchMonitor.onCaptionMatchesReceived(msg.videoId, msg.matches);
      break;
    }

    case 'WATCH_FRAME_MATCH': {
      watchMonitor.onFrameMatchResult(msg.videoId, msg.match);
      break;
    }
  }
}

function connectPort(): void {
  if (port) return;
  try {
    port = chrome.runtime.connect({ name: PORT_NAMES.CONTENT });
    port.onMessage.addListener((msg: SwToContentMessage) => {
      handleSwMessage(msg);
    });
    port.onDisconnect.addListener(() => {
      port = null;
      setTimeout(() => {
        connectPort();
      }, 1000);
    });
  } catch {
    port = null;
  }
}

function activateRoute(): void {
  const href = window.location.href;
  const route = classifyYouTubeRoute(window.location.pathname);

  if (href === currentHref && route === currentRoute) return;
  const prevRoute = currentRoute;
  currentHref = href;
  currentRoute = route;

  // Scrolling from one Short to another inside /shorts/* must NOT stop/restart shortsScanner,
  // otherwise pre-evaluated masks, tracked reels, and pause guards get wiped out!
  if (prevRoute === 'shorts' && route === 'shorts') {
    shortsScanner.onShortsUrlChanged();
    return;
  }

  postToSw({ type: 'PAGE_NAVIGATED', url: href, surface: route });
  contentDiag.log('dom', 'info', 'route_activated', `Activated YouTube route "${route}" (${window.location.pathname})`, {
    route,
    pathname: window.location.pathname,
  });

  feedScanner.stop();
  sidebarScanner.stop();
  shortsScanner.stop();
  watchMonitor.stop();

  if (route === 'feed') {
    feedScanner.start(currentRuleSetHash, currentSettings.masterEnabled);
  } else if (route === 'watch') {
    watchMonitor.start(currentSettings, currentRuleSetHash);
    sidebarScanner.start(currentRuleSetHash, currentSettings.masterEnabled);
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
    shortsScanner.start(currentRuleSetHash, currentSettings.masterEnabled);
  }
}

// Listen for caption tracks, payloads & transcripts posted from MAIN world bridge
window.addEventListener('message', (event: MessageEvent) => {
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
    const mergedMeta = {
      title: data.title || prev?.title,
      channelName: data.channelName || prev?.channelName,
      description: data.description || prev?.description,
      tags: data.tags && data.tags.length > 0 ? data.tags : prev?.tags,
      isAd: Boolean(data.isAd || prev?.isAd),
    };
    if (pendingVideoMetaByVideo.size >= 250 && !pendingVideoMetaByVideo.has(data.videoId)) {
      const oldest = pendingVideoMetaByVideo.keys().next().value;
      if (oldest) pendingVideoMetaByVideo.delete(oldest);
    }
    pendingVideoMetaByVideo.set(data.videoId, mergedMeta);
    shortsScanner.ingestVideoMeta(data.videoId, mergedMeta);
    watchMonitor.ingestVideoMeta(data.videoId, mergedMeta);
  }
});

// Listen for YouTube SPA navigation lifecycle
function handleSpaNavigation(): void {
  // Inside /shorts/*, react synchronously (0ms) so Shorts scroll transitions are silky smooth
  if (currentRoute === 'shorts' && classifyYouTubeRoute(window.location.pathname) === 'shorts') {
    activateRoute();
    return;
  }
  setTimeout(activateRoute, 120);
}

window.addEventListener('yt-navigate-finish', handleSpaNavigation);
window.addEventListener('popstate', handleSpaNavigation);

// Lightweight URL change guard in case YouTube updates history silently
window.setInterval(() => {
  if (window.location.href !== currentHref) {
    activateRoute();
  }
}, 250);

connectPort();
activateRoute();
