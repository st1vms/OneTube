import {
  extractCardInteractionMetaFromYouTubeData,
  extractMusicVideoIdsFromYouTubeData,
} from '../../shared/description-utils';
import {
  MAIN_WORLD_CHANNEL,
  type CardInteractionMetaItem,
} from '../../shared/messages';
import { openNativeCardMenuForElements } from '../native-menu-anchor';
import {
  mainWorldState,
  MAX_TRACKED_CARD_INTERACTION_META,
  MAX_TRACKED_MUSIC_IDS,
  postToIsolated,
  VALID_YT_VIDEO_ID_RE,
} from './bridge-channel';

const FEED_CARD_MUSIC_SELECTOR =
  'ytd-video-renderer, ytd-compact-video-renderer, yt-lockup-view-model, ytd-rich-item-renderer, ytd-grid-video-renderer, ytd-playlist-video-renderer, ytd-radio-renderer, ytd-grid-radio-renderer, ytd-compact-radio-renderer';

const COLLECTION_THUMB_SELECTOR =
  'yt-collection-thumbnail-view-model, yt-collections-stack, yt-collections-stack-view-model, [class*="CollectionThumbnailViewModel"], [class*="CollectionsStack"]';

export function rememberMusicVideoIds(ids: Set<string>): number {
  let added = 0;
  for (const vid of ids) {
    if (mainWorldState.trackedMusicVideoIds.has(vid)) continue;
    if (mainWorldState.trackedMusicVideoIds.size >= MAX_TRACKED_MUSIC_IDS) {
      const oldest = mainWorldState.trackedMusicVideoIds.values().next().value;
      if (oldest) mainWorldState.trackedMusicVideoIds.delete(oldest);
    }
    mainWorldState.trackedMusicVideoIds.add(vid);
    added++;
  }
  return added;
}

function isCollectionMixCardEl(cardEl: HTMLElement): boolean {
  return (
    cardEl.matches('ytd-radio-renderer, ytd-grid-radio-renderer, ytd-compact-radio-renderer') ||
    Boolean(cardEl.querySelector(COLLECTION_THUMB_SELECTOR))
  );
}

function resolveDomMixSeedVideoId(cardEl: HTMLElement): string | null {
  const anyEl = cardEl as HTMLElement & {
    data?: { contentId?: unknown; playlistId?: unknown };
    __data?: {
      data?: { contentId?: unknown; playlistId?: unknown };
      contentId?: unknown;
      playlistId?: unknown;
    };
  };
  for (const d of [anyEl.data, anyEl.__data?.data, anyEl.__data]) {
    if (!d || typeof d !== 'object') continue;
    for (const candidate of [d.contentId, d.playlistId]) {
      if (typeof candidate === 'string') {
        const rdMatch = /^RD([a-zA-Z0-9_-]{11})$/.exec(candidate);
        if (rdMatch) return rdMatch[1];
      }
    }
  }
  const link = cardEl.querySelector<HTMLAnchorElement>('a[href*="/watch?v="]');
  if (link) {
    try {
      const u = new URL(link.href, 'https://www.youtube.com');
      const list = u.searchParams.get('list') ?? '';
      const rdMatch = /^RD([a-zA-Z0-9_-]{11})$/.exec(list);
      if (rdMatch) return rdMatch[1];
      const v = u.searchParams.get('v');
      if (v && VALID_YT_VIDEO_ID_RE.test(v)) return v;
    } catch {
      // Ignore malformed href
    }
  }
  return null;
}

function resolveDomCardVideoId(cardEl: HTMLElement): string | null {
  if (isCollectionMixCardEl(cardEl)) {
    return null;
  }
  // Prefer the live DOM anchor href FIRST (exact match with extractCardInput) so recycled Polymer
  // elements whose `anyEl.data` lags a frame behind DOM binding never stamp a previous video's ID.
  const link = cardEl.querySelector<HTMLAnchorElement>('a[href*="/watch?v="]');
  if (link) {
    try {
      const u = new URL(link.href, 'https://www.youtube.com');
      const v = u.searchParams.get('v');
      if (v && VALID_YT_VIDEO_ID_RE.test(v)) return v;
    } catch {
      // Ignore malformed href
    }
  }
  const anyEl = cardEl as HTMLElement & {
    data?: { videoId?: unknown; contentId?: unknown };
    __data?: {
      data?: { videoId?: unknown; contentId?: unknown };
      videoId?: unknown;
      contentId?: unknown;
    };
  };
  const dataCandidates = [anyEl.data, anyEl.__data?.data, anyEl.__data];
  for (const d of dataCandidates) {
    if (!d || typeof d !== 'object') continue;
    if (typeof d.videoId === 'string' && VALID_YT_VIDEO_ID_RE.test(d.videoId)) return d.videoId;
    if (typeof d.contentId === 'string' && VALID_YT_VIDEO_ID_RE.test(d.contentId)) return d.contentId;
  }
  return null;
}

function setOrClearMusicAttr(
  card: HTMLElement,
  attrName: 'data-ytai-music' | 'data-ytai-music-mix',
  verifiedId: string | null
): void {
  if (verifiedId) {
    if (card.getAttribute(attrName) !== verifiedId) {
      card.setAttribute(attrName, verifiedId);
    }
    const parentRichItem = card.parentElement?.closest<HTMLElement>('ytd-rich-item-renderer');
    if (parentRichItem && parentRichItem.getAttribute(attrName) !== verifiedId) {
      if (attrName === 'data-ytai-music-mix' || !isCollectionMixCardEl(parentRichItem)) {
        parentRichItem.setAttribute(attrName, verifiedId);
      }
    }
  } else {
    if (card.hasAttribute(attrName)) {
      card.removeAttribute(attrName);
    }
  }
}

export function rememberAndEmitCardInteractionMeta(
  extracted: Map<
    string,
    {
      channelUrl?: string;
      animatedPreviewUrl?: string;
      descriptionSnippet?: string;
      isLive?: boolean;
      isAgeRestricted?: boolean;
    }
  >
): void {
  if (extracted.size === 0) return;
  const toEmit: CardInteractionMetaItem[] = [];
  for (const [videoId, incoming] of extracted) {
    if (
      !incoming.channelUrl &&
      !incoming.animatedPreviewUrl &&
      !incoming.descriptionSnippet &&
      !incoming.isLive &&
      !incoming.isAgeRestricted
    ) {
      continue;
    }
    const prev = mainWorldState.cardInteractionMetaByVideoId.get(videoId);
    const nextChannelUrl =
      incoming.channelUrl?.includes('/@')
        ? incoming.channelUrl
        : prev?.channelUrl || incoming.channelUrl;
    const nextPreviewUrl = incoming.animatedPreviewUrl || prev?.animatedPreviewUrl;
    const nextSnippet =
      (incoming.descriptionSnippet?.length ?? 0) > (prev?.descriptionSnippet?.length ?? 0)
        ? incoming.descriptionSnippet
        : prev?.descriptionSnippet;
    const nextIsLive = Boolean(prev?.isLive || incoming.isLive) || undefined;
    const nextIsAgeRestricted =
      Boolean(prev?.isAgeRestricted || incoming.isAgeRestricted) || undefined;
    const merged: CardInteractionMetaItem = {
      videoId,
      channelUrl: nextChannelUrl,
      animatedPreviewUrl: nextPreviewUrl,
      descriptionSnippet: nextSnippet,
      isLive: nextIsLive,
      isAgeRestricted: nextIsAgeRestricted,
    };
    if (
      mainWorldState.cardInteractionMetaByVideoId.size >= MAX_TRACKED_CARD_INTERACTION_META &&
      !mainWorldState.cardInteractionMetaByVideoId.has(videoId)
    ) {
      const oldest = mainWorldState.cardInteractionMetaByVideoId.keys().next().value;
      if (oldest) {
        mainWorldState.cardInteractionMetaByVideoId.delete(oldest);
        mainWorldState.postedCardInteractionSigByVideoId.delete(oldest);
      }
    }
    mainWorldState.cardInteractionMetaByVideoId.set(videoId, merged);
    const sig = `${merged.channelUrl ?? ''}|${merged.animatedPreviewUrl ?? ''}|${merged.descriptionSnippet ?? ''}|${merged.isLive ? '1' : '0'}|${merged.isAgeRestricted ? '1' : '0'}`;
    if (mainWorldState.postedCardInteractionSigByVideoId.get(videoId) !== sig) {
      mainWorldState.postedCardInteractionSigByVideoId.set(videoId, sig);
      toEmit.push(merged);
    }
  }
  if (toEmit.length > 0) {
    postToIsolated({
      channel: MAIN_WORLD_CHANNEL,
      type: 'CARD_INTERACTION_META',
      items: toEmit,
    });
  }
}

export function syncCardMusicAttributes(): void {
  if (window.location.pathname.startsWith('/shorts')) return;
  const cards = document.querySelectorAll<HTMLElement>(FEED_CARD_MUSIC_SELECTOR);
  for (const card of cards) {
    if (isCollectionMixCardEl(card)) {
      if (card.hasAttribute('data-ytai-music')) {
        card.removeAttribute('data-ytai-music');
      }
      const seedVid = resolveDomMixSeedVideoId(card);
      const verifiedMixSeed =
        seedVid && mainWorldState.trackedMusicVideoIds.has(seedVid) ? seedVid : null;
      setOrClearMusicAttr(card, 'data-ytai-music-mix', verifiedMixSeed);
      continue;
    }

    if (card.hasAttribute('data-ytai-music-mix')) {
      card.removeAttribute('data-ytai-music-mix');
    }
    const vid = resolveDomCardVideoId(card);
    if (!vid) {
      if (card.hasAttribute('data-ytai-music')) {
        card.removeAttribute('data-ytai-music');
      }
      continue;
    }

    let isVerifiedMusic = mainWorldState.trackedMusicVideoIds.has(vid);
    const anyEl = card as HTMLElement & {
      data?: unknown;
      __data?: { data?: unknown };
    };
    const polymerData = anyEl.data ?? anyEl.__data?.data ?? anyEl.__data;
    if (polymerData) {
      if (!isVerifiedMusic) {
        const found = extractMusicVideoIdsFromYouTubeData(polymerData, vid);
        if (found.has(vid)) {
          rememberMusicVideoIds(found);
          isVerifiedMusic = true;
        }
      }
      if (!mainWorldState.cardInteractionMetaByVideoId.has(vid)) {
        const metaMap = extractCardInteractionMetaFromYouTubeData(polymerData, vid);
        if (metaMap.size > 0) {
          rememberAndEmitCardInteractionMeta(metaMap);
        }
      }
    }

    setOrClearMusicAttr(card, 'data-ytai-music', isVerifiedMusic ? vid : null);
  }
}

export function openNativeCardMenu(
  requestId: string,
  cardMeta?: { videoId?: string; channelName?: string; channelUrl?: string }
): void {
  if (!requestId) return;
  const escaped =
    typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(requestId)
      : requestId.replace(/[^a-zA-Z0-9_-]/g, '');
  const sourceCard = document.querySelector<HTMLElement>(`[data-ytai-menu-source="${escaped}"]`);
  const anchorBtn = document.querySelector<HTMLElement>(`[data-ytai-menu-anchor="${escaped}"]`);
  sourceCard?.removeAttribute('data-ytai-menu-source');
  anchorBtn?.removeAttribute('data-ytai-menu-anchor');
  if (!sourceCard || !sourceCard.isConnected || !anchorBtn || !anchorBtn.isConnected) return;
  openNativeCardMenuForElements(sourceCard, anchorBtn, {
    cardMeta: cardMeta?.videoId
      ? {
          videoId: cardMeta.videoId,
          channelName: cardMeta.channelName,
          channelUrl: cardMeta.channelUrl,
        }
      : undefined,
    onDismissed: (event) => {
      postToIsolated({
        channel: MAIN_WORLD_CHANNEL,
        type: 'CARD_DISMISSED',
        videoId: event.videoId,
        scope: event.scope,
        channelName: event.channelName,
        channelUrl: event.channelUrl,
      });
    },
  });
}

export function scheduleCardMusicSync(): void {
  if (mainWorldState.cardMusicSyncTimer !== null) return;
  mainWorldState.cardMusicSyncTimer = window.setTimeout(() => {
    mainWorldState.cardMusicSyncTimer = null;
    syncCardMusicAttributes();
  }, 80);
}

export function ingestCardMusicData(data: unknown): void {
  if (!data || typeof data !== 'object') return;
  const ids = extractMusicVideoIdsFromYouTubeData(data);
  if (ids.size > 0) {
    rememberMusicVideoIds(ids);
    scheduleCardMusicSync();
  }
  const interactionMeta = extractCardInteractionMetaFromYouTubeData(data);
  if (interactionMeta.size > 0) {
    rememberAndEmitCardInteractionMeta(interactionMeta);
  }
}
