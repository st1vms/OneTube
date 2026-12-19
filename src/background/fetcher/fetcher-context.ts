import type {
  CaptionCue,
  CaptionTrackInfo,
  CardCaptionSegment,
  DiagnosticCategory,
  DiagnosticLevel,
  StructuredVideoInfoItem,
} from '../../shared/types';

export type FetcherDiagLogger = (
  category: DiagnosticCategory,
  level: DiagnosticLevel,
  event: string,
  message: string,
  data?: Record<string, unknown>
) => void;

let diagLog: FetcherDiagLogger | null = null;

export function setFetcherDiagnosticLogger(logger: FetcherDiagLogger | null): void {
  diagLog = logger;
}

export function logFetcherDiag(
  category: DiagnosticCategory,
  level: DiagnosticLevel,
  event: string,
  message: string,
  data?: Record<string, unknown>
): void {
  diagLog?.(category, level, event, message, data);
}

export interface CardVideoMetadata {
  title: string;
  channelName: string;
  channelUrl?: string;
  description: string;
  tags: string[];
  category: string | null;
  structuredInfo?: StructuredVideoInfoItem[];
  isLive: boolean;
  isOfficialMusicTrack?: boolean;
  isAgeRestricted?: boolean;
  /** Transient signed caption track descriptors extracted for free during Pass 2A (RAM-only, never persisted) */
  captionTracks?: CaptionTrackInfo[];
  musicAttributionChecked?: boolean;
  structuredAttrChecked?: boolean;
  resolvedVia?:
    | 'web_player'
    | 'watch_html'
    | 'web_plus_watch_html'
    | 'watch_next'
    | 'oembed';
}

export interface CardStructuredAttributionResult {
  promotedCategory: string | null;
  structuredInfo: StructuredVideoInfoItem[];
  tagsAdded: string[];
  descriptionWithChapters?: string;
}

export interface CardCaptionsData {
  segments: CardCaptionSegment[];
  languageCode?: string;
}

export interface FetchedCaptions {
  rawPayload: string;
  format: 'json3' | 'xml';
  languageCode: string;
}

export type BundleCaptionsStatus = 'fetched' | 'no_tracks' | 'fetch_blocked';

export interface PreCapturedWatchCaptions {
  tracks?: CaptionTrackInfo[];
  rawPayload?: string;
  format?: 'json3' | 'xml';
  cues?: CaptionCue[];
  languageCode?: string;
}

export interface FetchedYouTubeVideoBundle {
  videoId: string;
  title: string;
  channelName: string;
  description?: string;
  tags?: string[];
  category?: string;
  structuredInfo?: StructuredVideoInfoItem[];
  isLive?: boolean;
  isOfficialMusicTrack?: boolean;
  isAgeRestricted?: boolean;
  thumbnailUrl: string;
  thumbnailBase64?: string;
  thumbnailFramesBase64?: string[];
  rawCaptionPayload?: string;
  captionFormat?: 'json3' | 'xml';
  captionCues?: CaptionCue[];
  captionLanguage?: string;
  captionsStatus?: BundleCaptionsStatus;
  availableCaptionLangs?: string[];
}

export interface FetchVideoBundleOptions {
  /** Whether to fetch timedtext/Innertube captions (skip when rule does not scan watch captions) */
  includeCaptions?: boolean;
  /** Optional already-captured live /watch captions from sw cache to avoid duplicate/blocked network fetches */
  preCapturedCaptions?: PreCapturedWatchCaptions;
}

const AGE_RESTRICTED_PLAYABILITY_REASON_RE =
  /confirm\s+your\s+age|age[- ]?restricted|inappropriate\s+for\s+some\s+users/i;

export function isAgeRestrictedFromPlayerResponse(data?: {
  playabilityStatus?: {
    status?: string;
    reason?: string;
    desktopLegacyAgeGateReason?: unknown;
  };
  microformat?: {
    playerMicroformatRenderer?: {
      isFamilySafe?: boolean;
    };
  };
} | null): boolean {
  if (!data) return false;
  if (data.microformat?.playerMicroformatRenderer?.isFamilySafe === false) {
    return true;
  }
  const status = data.playabilityStatus?.status;
  if (status === 'AGE_CHECK_REQUIRED' || status === 'CONTENT_CHECK_REQUIRED') {
    return true;
  }
  if (data.playabilityStatus?.desktopLegacyAgeGateReason) {
    return true;
  }
  if (
    typeof data.playabilityStatus?.reason === 'string' &&
    AGE_RESTRICTED_PLAYABILITY_REASON_RE.test(data.playabilityStatus.reason)
  ) {
    return true;
  }
  return false;
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

export async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 10000
): Promise<Response> {
  if (typeof AbortController === 'undefined') {
    return fetch(url, init);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}
