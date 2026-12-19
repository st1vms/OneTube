import {
  MAIN_WORLD_CHANNEL,
  type CardInteractionMetaItem,
  type MainWorldBridgePayload,
  type ShortsSequenceItem,
} from '../../shared/messages';
import type { CaptionCue, CaptionTrackInfo } from '../../shared/types';

export interface RawCaptionTrack {
  baseUrl?: string;
  languageCode?: string;
  kind?: string;
  name?: {
    simpleText?: string;
    runs?: Array<{ text?: string }>;
  };
}

export interface RawPlayerResponse {
  playabilityStatus?: {
    status?: string;
    reason?: string;
    desktopLegacyAgeGateReason?: unknown;
  };
  videoDetails?: {
    videoId?: string;
    title?: string;
    author?: string;
    shortDescription?: string;
    keywords?: string[];
    musicVideoType?: string;
    isLive?: boolean;
    isLiveContent?: boolean;
  };
  microformat?: {
    playerMicroformatRenderer?: {
      description?: { simpleText?: string; runs?: Array<{ text?: string }> };
      category?: string;
      isFamilySafe?: boolean;
    };
  };
  captions?: {
    playerCaptionsTracklistRenderer?: {
      captionTracks?: RawCaptionTrack[];
    };
  };
}

export const VALID_YT_VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
export const SHORTS_PRIMARY_REEL_SELECTOR =
  'ytd-reel-video-renderer, ytd-reel-video-renderer-cow, ytd-reel-video-ad-renderer';
export const SHORTS_RENDERER_SELECTOR =
  'ytd-reel-video-renderer, ytd-reel-video-renderer-cow, ytd-reel-video-ad-renderer, .reel-video-in-sequence-new > ytd-ad-slot-renderer, .reel-video-in-sequence > ytd-ad-slot-renderer, #shorts-inner-container > ytd-ad-slot-renderer';
export const ACTIVE_SHORTS_RENDERER_SELECTOR =
  'ytd-reel-video-renderer[is-active], ytd-reel-video-renderer-cow[is-active], ytd-reel-video-ad-renderer[is-active], .reel-video-in-sequence-new > ytd-ad-slot-renderer[is-active], .reel-video-in-sequence > ytd-ad-slot-renderer[is-active]';
export const MAIN_WORLD_YTAI_OWN_ROLES_SELECTOR =
  '[data-ytai-role="mask-overlay"], [data-ytai-role="revealed-shorts-frame"], [data-ytai-role="rehide-chip"], [data-ytai-role="revealed-filter-pills"], [data-ytai-role="highlighted-shorts-frame"], [data-ytai-role="highlighted-shorts-pills"], [data-ytai-role="shorts-highlight-queue"], [data-ytai-role="tag-tooltip"]';
export const SKIP_POLYMER_REEL_KEY_RE =
  /watchEndpoint|pivot|sound|audio|remix|suggested|related|channel|avatar|comment|subscribe|share|playlist/i;

export const MAX_CACHED_SEQUENCE_BATCHES = 25;
export const MAX_TRACKED_MUSIC_IDS = 2000;
export const MAX_TRACKED_CARD_INTERACTION_META = 2000;
export const MAX_AUTHORITATIVE_SHORTS_IDS = 600;
export const MAX_CACHED_WATCH_CAPTIONS = 12;

export function setBoundedMainWorldEntry<K, V>(
  map: Map<K, V>,
  key: K,
  value: V,
  maxSize: number
): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= maxSize) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

export const mainWorldState = {
  bridgeActivated: false,
  originalFetch: window.fetch.bind(window) as typeof window.fetch,
  postedMetaSignatures: new Map<string, string>(),
  cachedVideoMetaPayloads: new Map<
    string,
    Extract<MainWorldBridgePayload, { type: 'SHORTS_VIDEO_META' }>
  >(),
  cachedShortsSequenceBatches: [] as ShortsSequenceItem[][],
  lastPostedSequenceSig: '',
  lastShortsSeqProbeAt: 0,
  hasSpaNavigated: false,
  initialPageLocationKey: `${window.location.pathname}${window.location.search}`,

  tracksByVideoId: new Map<string, CaptionTrackInfo[]>(),
  payloadByVideoId: new Map<string, { rawPayload: string; format: 'json3' | 'xml' }>(),
  cuesByVideoId: new Map<string, CaptionCue[]>(),
  transcriptParamsByVideoId: new Map<string, string>(),
  inFlightFetchByVideoId: new Set<string>(),

  trackedMusicVideoIds: new Set<string>(),
  cardMusicSyncTimer: null as number | null,
  lastBridgedInnertubeSig: '',
  cardInteractionMetaByVideoId: new Map<string, CardInteractionMetaItem>(),
  postedCardInteractionSigByVideoId: new Map<string, string>(),

  authoritativeOrganicVideoIds: new Set<string>(),
  authoritativeAdVideoIds: new Set<string>(),
  shortsSyncScheduled: false,

  // Late-bound acyclic hooks populated by shorts-polymer-bridge at module init
  probeGlobalPlayer: () => {},
  scheduleShortsReelSync: () => {},
};

export function postToIsolated(payload: MainWorldBridgePayload): void {
  if (!mainWorldState.bridgeActivated) return;
  window.postMessage(payload, window.location.origin);
}

export function getCurrentWatchVideoId(): string | null {
  try {
    const url = new URL(window.location.href);
    const v = url.searchParams.get('v');
    if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
    const liveMatch = /^\/live\/([a-zA-Z0-9_-]{11})/.exec(url.pathname);
    if (liveMatch) return liveMatch[1];
  } catch {
    // Ignore
  }
  return null;
}

export function bridgeInnertubeConfig(): void {
  const ytcfg = (
    window as unknown as {
      ytcfg?: { get?: (key: string) => unknown };
    }
  ).ytcfg;
  if (!ytcfg || typeof ytcfg.get !== 'function') return;
  const rawKey = ytcfg.get('INNERTUBE_API_KEY');
  const rawCtx = ytcfg.get('INNERTUBE_CONTEXT') as { client?: { clientVersion?: unknown } } | undefined;
  const apiKey = typeof rawKey === 'string' && rawKey.trim() ? rawKey.trim() : undefined;
  const clientVersion =
    typeof rawCtx?.client?.clientVersion === 'string' && rawCtx.client.clientVersion.trim()
      ? rawCtx.client.clientVersion.trim()
      : undefined;
  if (!apiKey && !clientVersion) return;
  const sig = `${apiKey ?? ''}|${clientVersion ?? ''}`;
  if (sig === mainWorldState.lastBridgedInnertubeSig) return;
  mainWorldState.lastBridgedInnertubeSig = sig;
  postToIsolated({
    channel: MAIN_WORLD_CHANNEL,
    type: 'YT_INNERTUBE_CONFIG',
    apiKey,
    clientVersion,
  });
}
