import type { ShortsSequenceItem } from '../../../shared/messages';
import type {
  RuleMatch,
  VideoCardInput,
  VideoEvaluationResult,
} from '../../../shared/types';
import type { ShortsHighlightNavHint } from '../../renderers/shorts-highlight';
import {
  isStandaloneShortsReelElement,
  type ShortMetaFallback,
  type ShortsAdDetectionReason,
  YT_SELECTORS,
} from '../../selectors';

export interface TrackedShort {
  videoId: string;
  element: HTMLElement;
  input: VideoCardInput;
  lastEvaluatedHash: string;
  blockedResult?: VideoEvaluationResult;
  lastResult?: VideoEvaluationResult;
  isAdBlock?: boolean;
  adMatch?: RuleMatch;
}

export interface SequenceShortRecord {
  videoId: string;
  sequenceOrder: number;
  input: VideoCardInput;
  lastEvaluatedHash: string;
  lastResult?: VideoEvaluationResult;
}

export interface RevealedOnElementRecord {
  videoId: string;
  hadAuthoritativeId: boolean;
  title: string;
  channelName: string;
  ruleSetHash: string;
  ruleIds: string[];
}

export interface RecycledStaleDomRecord {
  outgoingVideoId: string;
  staleTitles: Set<string>;
  staleChannels: Set<string>;
}

export interface ShortsAdBlockedInfo {
  videoId: string;
  title: string;
  channelName: string;
  reason?: ShortsAdDetectionReason | 'meta_is_ad';
  isCow?: boolean;
}

export type ShortsNavigateCallback = (
  videoId: string,
  direction: 'prev' | 'next',
  hint?: ShortsHighlightNavHint
) => void;

export type ShortsDiagnosticCallback = (
  level: 'debug' | 'info' | 'warn',
  event: string,
  message: string,
  data?: Record<string, unknown>
) => void;

export const CAPTURE_MEDIA_EVENTS = ['play', 'playing', 'loadeddata', 'canplay', 'timeupdate'] as const;
export const MAX_CACHED_META = 400;
export const MAX_STORED_SEQUENCE = 150;
export const MAX_SEQUENCE_LOOKAHEAD = 15;
export const VALID_SHORT_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
export const YTAI_OWN_ROLES_SELECTOR =
  '[data-ytai-role="mask-overlay"], [data-ytai-role="revealed-shorts-frame"], [data-ytai-role="rehide-chip"], [data-ytai-role="revealed-filter-pills"], [data-ytai-role="highlighted-shorts-frame"], [data-ytai-role="highlighted-shorts-pills"], [data-ytai-role="shorts-highlight-queue"], [data-ytai-role="tag-tooltip"]';
export const PLAYER_AD_OVERLAY_MUTATION_SELECTOR =
  '.ytp-ad-player-overlay, .ytp-ad-player-overlay-layout, .ytp-ad-badge, .ytp-ad-simple-ad-badge, .ytp-ad-visit-advertiser-button';
export const SHORTS_MOUNT_MUTATION_SELECTOR =
  '#shorts-container, ytd-shorts, ytd-reel-video-renderer, ytd-reel-video-renderer-cow, ytd-reel-video-ad-renderer, #shorts-player';
export const MAX_SYNC_MUTATIONS_PER_FRAME = 3;
export const PAUSE_CONTROL_COOLDOWN_MS = 150;
export const MEDIA_PAUSE_BURST_WINDOW_MS = 200;
export const MAX_SYNC_MEDIA_PAUSES_PER_WINDOW = 3;
export const POST_AD_PLAYER_STATE_COOLDOWN_MS = 1200;
export const SHORTS_FRAME_SELECTORS = [
  '#shorts-player',
  'ytd-player#player',
  '#player-container',
  '#short-video-container',
  '.player-container',
  '.player-wrapper',
  '.reel-video-in-sequence-thumbnail',
  'video.html5-main-video',
] as const;

export function normalizeShortsChannelKey(raw: string): string {
  return raw.trim().replace(/^@+/, '').replace(/\s+/g, '').toLocaleLowerCase();
}

export function getCurrentUrlShortId(): string | null {
  const m = /^\/shorts\/([a-zA-Z0-9_-]{11})/.exec(window.location.pathname);
  return m ? m[1] : null;
}

export function getShortsReels(): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (const el of document.querySelectorAll<HTMLElement>(YT_SELECTORS.shortsRenderer)) {
    if (isStandaloneShortsReelElement(el)) {
      out.push(el);
    }
  }
  return out;
}

export function getFirstActiveShortsReel(): HTMLElement | null {
  for (const el of document.querySelectorAll<HTMLElement>(YT_SELECTORS.activeShortsRenderer)) {
    if (isStandaloneShortsReelElement(el)) return el;
  }
  return null;
}

export function getVisibleOverlapPx(el: HTMLElement): { height: number; visible: number } {
  const rect = el.getBoundingClientRect();
  if (rect.width < 150 || rect.height < 200) {
    return { height: 0, visible: 0 };
  }
  const vh = window.innerHeight || document.documentElement.clientHeight || 0;
  if (vh <= 0) return { height: rect.height, visible: rect.height };
  const visibleTop = Math.max(0, rect.top);
  const visibleBottom = Math.min(vh, rect.bottom);
  return { height: rect.height, visible: Math.max(0, visibleBottom - visibleTop) };
}

/**
 * Returns the reel occupying the largest visible area in the viewport when real layout geometry
 * is available. Allows releasing playback lock mid-scroll as soon as the user scrolls past a
 * blocked Short — even before YouTube flips `[is-active]` or finishes loading the next Short!
 */
export function getViewportDominantReel(): {
  reel: HTMLElement;
  visible: number;
  height: number;
} | null {
  const reels = getShortsReels();
  let best: { reel: HTMLElement; visible: number; height: number } | null = null;
  for (const reel of reels) {
    const { height, visible } = getVisibleOverlapPx(reel);
    if (height < 200 || visible <= 0) continue;
    if (!best || visible > best.visible) {
      best = { reel, visible, height };
    }
  }
  return best;
}

export function getActiveReelElement(): HTMLElement | null {
  const attrActive = getFirstActiveShortsReel();
  const dominant = getViewportDominantReel();
  if (dominant) {
    if (!attrActive) {
      return dominant.reel;
    }
    if (dominant.reel !== attrActive) {
      const activeOverlap = getVisibleOverlapPx(attrActive);
      if (activeOverlap.height >= 200 && dominant.visible > activeOverlap.visible) {
        return dominant.reel;
      }
    }
  }
  if (attrActive) {
    return attrActive;
  }
  const playerHostReel =
    document.querySelector<HTMLElement>('#shorts-player')?.closest<HTMLElement>(
      YT_SELECTORS.shortsRenderer
    ) ?? null;
  if (playerHostReel?.isConnected) {
    return playerHostReel;
  }
  const cowReels = document.querySelectorAll<HTMLElement>('ytd-reel-video-renderer-cow');
  if (cowReels.length === 1 && cowReels[0].isConnected) {
    return cowReels[0];
  }
  return null;
}

export function isRelevantShortsMutation(mutations: MutationRecord[]): boolean {
  return mutations.some((m) => {
    const targetEl = m.target instanceof Element ? m.target : m.target.parentElement;
    if (!targetEl) return false;
    if (targetEl.closest(YTAI_OWN_ROLES_SELECTOR)) {
      return false;
    }
    if (m.type === 'childList') {
      const touched = [...m.addedNodes, ...m.removedNodes];
      if (
        touched.length > 0 &&
        touched.every(
          (n) =>
            n instanceof Element &&
            (n.matches(YTAI_OWN_ROLES_SELECTOR) ||
              Boolean(n.closest(YTAI_OWN_ROLES_SELECTOR)))
        )
      ) {
        return false;
      }
      // Ignore noisy non-ad childList churn inside #shorts-player (progress bars, timers,
      // spinners, captions); only react if an ad overlay element was added/removed.
      if (targetEl.closest('#shorts-player')) {
        return touched.some(
          (n) =>
            n instanceof Element &&
            (n.matches(PLAYER_AD_OVERLAY_MUTATION_SELECTOR) ||
              Boolean(n.querySelector(PLAYER_AD_OVERLAY_MUTATION_SELECTOR)))
        );
      }
      // Ignore unrelated SPA childList mutations outside #shorts-container / ytd-shorts
      // unless Shorts itself or a reel/player element is being mounted or removed.
      if (!targetEl.closest(YT_SELECTORS.shortsContainer)) {
        return touched.some(
          (n) =>
            n instanceof Element &&
            (n.matches(SHORTS_MOUNT_MUTATION_SELECTOR) ||
              Boolean(n.querySelector(SHORTS_MOUNT_MUTATION_SELECTOR)))
        );
      }
      return true;
    }
    if (m.type === 'attributes' && m.attributeName === 'hidden') {
      // Ignore noisy `hidden` toggles outside Shorts or on unrelated #shorts-player UI chrome;
      // only react to #ads-overlay, Shorts reel overlays, or player ad overlays.
      if (targetEl.closest('#shorts-player')) {
        return targetEl.matches(PLAYER_AD_OVERLAY_MUTATION_SELECTOR);
      }
      return Boolean(
        targetEl.id === 'ads-overlay' ||
          targetEl.closest(
            '#ads-overlay, #reel-overlay-container, .reel-video-in-sequence-new, .reel-video-in-sequence, ytd-reel-video-renderer, ytd-reel-video-renderer-cow, ytd-reel-video-ad-renderer, ytd-ad-slot-renderer'
          )
      );
    }
    return true;
  });
}

export function buildSequenceVideoInputFromMeta(
  metaByVideoId: Map<string, ShortMetaFallback>,
  videoId: string,
  item?: Partial<ShortsSequenceItem>
): VideoCardInput {
  const meta = metaByVideoId.get(videoId);
  const title = (item?.title || meta?.title || '').trim();
  const channelName = (item?.channelName || meta?.channelName || '').trim();
  const thumbnailUrl =
    item?.thumbnailUrl || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  return {
    videoId,
    surface: 'shorts',
    title,
    channelName,
    description: meta?.description || undefined,
    tags: meta?.tags && meta.tags.length > 0 ? meta.tags : undefined,
    category: meta?.category || undefined,
    structuredInfo:
      meta?.structuredInfo && meta.structuredInfo.length > 0 ? meta.structuredInfo : undefined,
    isLive: meta?.isLive || undefined,
    isAgeRestricted: meta?.isAgeRestricted || undefined,
    metadataFromPage: meta?.metadataFromPage || undefined,
    thumbnailUrl,
    videoUrl: `https://www.youtube.com/shorts/${videoId}`,
    priority: 2,
  };
}
