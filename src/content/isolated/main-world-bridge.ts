import { mergeStructuredVideoInfo } from '../../shared/description-utils';
import {
  MAIN_WORLD_CHANNEL,
  type CardInteractionMetaItem,
  type ContentToSwMessage,
  type MainWorldBridgePayload,
  type MainWorldRequestPayload,
  type ShortsSequenceItem,
} from '../../shared/messages';
import type {
  CaptionCue,
  CaptionTrackInfo,
  StructuredVideoInfoItem,
  VideoCardInput,
} from '../../shared/types';
import { sanitizeYouTubeMediaUrl, sanitizeYouTubeNavigationUrl } from '../../shared/url-safety';
import type { CardSurfaceScanner } from '../scanners/feed-scanner';
import type { PreloadedShortsScanner } from '../scanners/shorts-scanner';
import type { WatchPageMonitor } from '../scanners/watch-monitor';
import { classifyYouTubeRoute, type PageRoute } from '../selectors';

export interface PendingVideoMeta {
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

export interface MainWorldBridgeCaches {
  pendingCaptionTracksByVideo: Map<string, CaptionTrackInfo[]>;
  pendingCaptionPayloadByVideo: Map<string, { rawPayload: string; format: 'json3' | 'xml' }>;
  pendingCaptionCuesByVideo: Map<string, CaptionCue[]>;
  pendingShortsSequenceItems: ShortsSequenceItem[];
  pendingVideoMetaByVideo: Map<string, PendingVideoMeta>;
  pendingCardInteractionMetaByVideo: Map<string, CardInteractionMetaItem>;
  preDispatchedEarlyShortIds: Set<string>;
}

export function createMainWorldBridgeCaches(): MainWorldBridgeCaches {
  return {
    pendingCaptionTracksByVideo: new Map(),
    pendingCaptionPayloadByVideo: new Map(),
    pendingCaptionCuesByVideo: new Map(),
    pendingShortsSequenceItems: [],
    pendingVideoMetaByVideo: new Map(),
    pendingCardInteractionMetaByVideo: new Map(),
    preDispatchedEarlyShortIds: new Set(),
  };
}

let nativeMenuRequestSeq = 0;

export function requestMainWorldOpenNativeMenu(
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

export function requestMainWorldCaptions(videoId: string): void {
  const req: MainWorldRequestPayload = {
    channel: MAIN_WORLD_CHANNEL,
    type: 'REQUEST_WATCH_CAPTIONS',
    videoId,
  };
  window.postMessage(req, window.location.origin);
}

export function requestMainWorldShortsControl(action: 'pause' | 'play'): void {
  const req: MainWorldRequestPayload = {
    channel: MAIN_WORLD_CHANNEL,
    type: 'SHORTS_PLAYER_CONTROL',
    action,
  };
  window.postMessage(req, window.location.origin);
}

export function requestMainWorldShortsNavigate(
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

const MAX_PENDING_WATCH_CAPTIONS = 12;
const MAX_PRE_DISPATCHED_EARLY_SHORTS = 200;

function setBoundedCacheEntry<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= maxSize) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

export function handleMainWorldBridgeMessage(
  event: MessageEvent,
  deps: {
    caches: MainWorldBridgeCaches;
    isConsentAccepted: () => boolean;
    isIsolatedRuntimeStarted: () => boolean;
    isScannerExecutionEnabled: () => boolean;
    getCurrentRoute: () => PageRoute;
    feedScanner: CardSurfaceScanner;
    sidebarScanner: CardSurfaceScanner;
    shortsScanner: PreloadedShortsScanner;
    watchMonitor: WatchPageMonitor;
    postToSw: (msg: ContentToSwMessage) => void;
    sendVideoBatch: (videos: VideoCardInput[]) => void;
  }
): void {
  if (!deps.isConsentAccepted()) return;
  if (event.source !== window || event.origin !== window.location.origin) return;
  const data = event.data as Partial<MainWorldBridgePayload> | null;
  if (!data || data.channel !== MAIN_WORLD_CHANNEL) return;

  const { caches, feedScanner, sidebarScanner, shortsScanner, watchMonitor } = deps;

  if (data.type === 'CAPTION_TRACKS' && data.videoId && Array.isArray(data.tracks)) {
    setBoundedCacheEntry(
      caches.pendingCaptionTracksByVideo,
      data.videoId,
      data.tracks,
      MAX_PENDING_WATCH_CAPTIONS
    );
    watchMonitor.onCaptionTracksReceived(data.videoId, data.tracks);
  } else if (data.type === 'CAPTION_PAYLOAD' && data.videoId && data.rawPayload && data.format) {
    setBoundedCacheEntry(
      caches.pendingCaptionPayloadByVideo,
      data.videoId,
      {
        rawPayload: data.rawPayload,
        format: data.format,
      },
      MAX_PENDING_WATCH_CAPTIONS
    );
    watchMonitor.onCaptionPayloadReceived(data.videoId, data.rawPayload, data.format);
  } else if (data.type === 'CAPTION_CUES' && data.videoId && Array.isArray(data.cues)) {
    setBoundedCacheEntry(
      caches.pendingCaptionCuesByVideo,
      data.videoId,
      data.cues,
      MAX_PENDING_WATCH_CAPTIONS
    );
    watchMonitor.onCaptionCuesReceived(data.videoId, data.cues);
  } else if (data.type === 'SHORTS_VIDEO_META' && data.videoId) {
    const prev = caches.pendingVideoMetaByVideo.get(data.videoId);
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
    const mergedMeta: PendingVideoMeta = {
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
    if (caches.pendingVideoMetaByVideo.size >= 250 && !caches.pendingVideoMetaByVideo.has(data.videoId)) {
      const oldest = caches.pendingVideoMetaByVideo.keys().next().value;
      if (oldest) caches.pendingVideoMetaByVideo.delete(oldest);
    }
    caches.pendingVideoMetaByVideo.set(data.videoId, mergedMeta);
    shortsScanner.ingestVideoMeta(data.videoId, mergedMeta);
    watchMonitor.ingestVideoMeta(data.videoId, mergedMeta);
    if (
      !deps.isIsolatedRuntimeStarted() &&
      deps.isScannerExecutionEnabled() &&
      classifyYouTubeRoute(window.location.pathname) === 'shorts' &&
      !mergedMeta.isAd &&
      !caches.preDispatchedEarlyShortIds.has(data.videoId)
    ) {
      const urlShortMatch = /^\/shorts\/([a-zA-Z0-9_-]{11})/.exec(window.location.pathname);
      if (urlShortMatch?.[1] === data.videoId) {
        if (caches.preDispatchedEarlyShortIds.size >= MAX_PRE_DISPATCHED_EARLY_SHORTS) {
          const oldest = caches.preDispatchedEarlyShortIds.values().next().value;
          if (oldest) caches.preDispatchedEarlyShortIds.delete(oldest);
        }
        caches.preDispatchedEarlyShortIds.add(data.videoId);
        deps.sendVideoBatch([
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
    const byId = new Map(caches.pendingShortsSequenceItems.map((it) => [it.videoId, it]));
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
        caches.pendingShortsSequenceItems.push(copy);
      }
    }
    if (caches.pendingShortsSequenceItems.length > 150) {
      caches.pendingShortsSequenceItems = caches.pendingShortsSequenceItems.slice(-150);
    }
    if (deps.getCurrentRoute() === 'shorts') {
      shortsScanner.ingestSequenceShorts(data.items);
    }
  } else if (data.type === 'SHORTS_NAVIGATE_DONE' && data.videoId) {
    shortsScanner.onShortsNavigateDone(data.videoId, Boolean(data.found));
  } else if (data.type === 'YT_INNERTUBE_CONFIG' && (data.apiKey || data.clientVersion)) {
    deps.postToSw({
      type: 'YT_INNERTUBE_CONFIG',
      apiKey: data.apiKey,
      clientVersion: data.clientVersion,
    });
  } else if (data.type === 'CARD_INTERACTION_META' && Array.isArray(data.items)) {
    const sanitizedItems: CardInteractionMetaItem[] = [];
    for (const item of data.items) {
      if (!item?.videoId) continue;
      const safeChannelUrl = sanitizeYouTubeNavigationUrl(item.channelUrl) ?? undefined;
      const safeAnimatedPreviewUrl = sanitizeYouTubeMediaUrl(item.animatedPreviewUrl) ?? undefined;
      const sanitizedItem: CardInteractionMetaItem = {
        ...item,
        channelUrl: safeChannelUrl,
        animatedPreviewUrl: safeAnimatedPreviewUrl,
      };
      sanitizedItems.push(sanitizedItem);
      const prev = caches.pendingCardInteractionMetaByVideo.get(item.videoId);
      const merged: CardInteractionMetaItem = {
        videoId: item.videoId,
        channelUrl:
          safeChannelUrl?.includes('/@')
            ? safeChannelUrl
            : prev?.channelUrl || safeChannelUrl,
        animatedPreviewUrl: safeAnimatedPreviewUrl || prev?.animatedPreviewUrl,
        descriptionSnippet:
          (item.descriptionSnippet?.length ?? 0) > (prev?.descriptionSnippet?.length ?? 0)
            ? item.descriptionSnippet
            : prev?.descriptionSnippet,
        isLive: Boolean(prev?.isLive || item.isLive) || undefined,
        isAgeRestricted: Boolean(prev?.isAgeRestricted || item.isAgeRestricted) || undefined,
      };
      if (
        caches.pendingCardInteractionMetaByVideo.size >= 1500 &&
        !caches.pendingCardInteractionMetaByVideo.has(item.videoId)
      ) {
        const oldest = caches.pendingCardInteractionMetaByVideo.keys().next().value;
        if (oldest) caches.pendingCardInteractionMetaByVideo.delete(oldest);
      }
      caches.pendingCardInteractionMetaByVideo.set(item.videoId, merged);
    }
    feedScanner.ingestCardInteractionMeta(sanitizedItems);
    sidebarScanner.ingestCardInteractionMeta(sanitizedItems);
  } else if (
    data.type === 'CARD_DISMISSED' &&
    data.videoId &&
    (data.scope === 'video' || data.scope === 'channel')
  ) {
    const dismissal = {
      videoId: data.videoId,
      scope: data.scope,
      channelName: data.channelName,
      channelUrl: sanitizeYouTubeNavigationUrl(data.channelUrl) ?? undefined,
    };
    feedScanner.dismissVideoOrChannel(dismissal);
    sidebarScanner.dismissVideoOrChannel(dismissal);
  }
}
