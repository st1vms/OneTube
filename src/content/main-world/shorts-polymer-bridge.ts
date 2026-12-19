import { MAIN_WORLD_CHANNEL } from '../../shared/messages';
import { ShortsFeedNavigator } from '../shorts-navigator';
import {
  ACTIVE_SHORTS_RENDERER_SELECTOR,
  bridgeInnertubeConfig,
  mainWorldState,
  postToIsolated,
  SHORTS_PRIMARY_REEL_SELECTOR,
  SHORTS_RENDERER_SELECTOR,
  SKIP_POLYMER_REEL_KEY_RE,
  VALID_YT_VIDEO_ID_RE,
  type RawPlayerResponse,
} from './bridge-channel';
import { syncCardMusicAttributes } from './card-interaction-bridge';
import {
  emitShortsSequenceItems,
  emitShortsVideoMeta,
  extractDescriptionAndTagsFromPlayerResponse,
  extractShortsSequenceItemsFromData,
  hasShortsAdMarker,
  inspectNextData,
  inspectPlayerResponse,
  inspectReelWatchSequenceResponse,
} from './shorts-data-bridge';

interface PolymerReelData {
  videoId?: string;
  isAd?: boolean;
  reelWatchEndpoint?: {
    videoId?: string;
    overlay?: {
      reelPlayerOverlayRenderer?: {
        adBadge?: unknown;
        reelPlayerHeaderSupportedRenderers?: {
          reelPlayerHeaderRenderer?: {
            reelTitleText?: { simpleText?: string; runs?: Array<{ text?: string }> };
            channelTitleText?: { simpleText?: string; runs?: Array<{ text?: string }> };
          };
        };
      };
    };
  };
  command?: {
    reelWatchEndpoint?: {
      videoId?: string;
    };
  };
  playerResponse?: {
    videoDetails?: {
      videoId?: string;
      title?: string;
      author?: string;
      shortDescription?: string;
      keywords?: string[];
    };
  };
  videoDetails?: {
    videoId?: string;
    title?: string;
    author?: string;
    shortDescription?: string;
    keywords?: string[];
  };
  adSlotRenderer?: unknown;
}

export function findAuthoritativeReelVideoId(root: unknown, maxDepth = 5): string | undefined {
  if (!root || typeof root !== 'object') return undefined;
  const visited = new Set<object>();
  let inspected = 0;

  const walk = (node: unknown, depth: number): string | undefined => {
    if (!node || typeof node !== 'object' || depth > maxDepth || inspected > 120) return undefined;
    if (visited.has(node as object)) return undefined;
    visited.add(node as object);
    inspected++;

    const rec = node as Record<string, unknown>;

    // Highest-confidence authoritative Short identity fields
    const rwe = rec.reelWatchEndpoint as Record<string, unknown> | undefined;
    if (rwe && typeof rwe.videoId === 'string' && VALID_YT_VIDEO_ID_RE.test(rwe.videoId)) {
      return rwe.videoId;
    }
    const vd = rec.videoDetails as Record<string, unknown> | undefined;
    if (vd && typeof vd.videoId === 'string' && VALID_YT_VIDEO_ID_RE.test(vd.videoId)) {
      return vd.videoId;
    }
    const likeTarget = (rec.likeTarget ?? (rec.likeButtonRenderer as Record<string, unknown> | undefined)?.target) as
      | Record<string, unknown>
      | undefined;
    if (likeTarget && typeof likeTarget.videoId === 'string' && VALID_YT_VIDEO_ID_RE.test(likeTarget.videoId)) {
      return likeTarget.videoId;
    }
    if (depth <= 1 && typeof rec.videoId === 'string' && VALID_YT_VIDEO_ID_RE.test(rec.videoId)) {
      return rec.videoId;
    }

    for (const key of Object.keys(rec)) {
      if (SKIP_POLYMER_REEL_KEY_RE.test(key)) continue;
      const val = rec[key];
      if (!val || typeof val !== 'object') continue;
      if (Array.isArray(val)) {
        for (let i = 0; i < Math.min(val.length, 4); i++) {
          const found = walk(val[i], depth + 1);
          if (found) return found;
        }
      } else {
        const found = walk(val, depth + 1);
        if (found) return found;
      }
    }
    return undefined;
  };

  return walk(root, 0);
}

export function readPolymerReelInfo(
  reelEl: HTMLElement
): {
  videoId?: string;
  title: string;
  channelName: string;
  description: string;
  tags: string[];
  isAd: boolean;
} | null {
  try {
    const anyEl = reelEl as HTMLElement & {
      videoId?: string;
      reelWatchEndpoint?: { videoId?: string };
      data?: PolymerReelData;
      __data?: PolymerReelData & { data?: PolymerReelData };
      __dataHost?: { data?: PolymerReelData };
      __templatizeInstance?: {
        __data?: PolymerReelData & {
          data?: PolymerReelData;
          currentEndpoint?: PolymerReelData['reelWatchEndpoint'];
        };
      };
      playerData?: PolymerReelData;
      inst?: { data?: PolymerReelData };
      controllerProxy?: { data?: PolymerReelData };
    };

    const tempData = anyEl.__templatizeInstance?.__data;
    let videoId: string | undefined;
    if (typeof anyEl.reelWatchEndpoint?.videoId === 'string' && VALID_YT_VIDEO_ID_RE.test(anyEl.reelWatchEndpoint.videoId)) {
      videoId = anyEl.reelWatchEndpoint.videoId;
    } else if (typeof anyEl.videoId === 'string' && VALID_YT_VIDEO_ID_RE.test(anyEl.videoId)) {
      videoId = anyEl.videoId;
    }

    const primarySources = [anyEl.data, anyEl.__data?.data].filter(
      (s): s is PolymerReelData => Boolean(s && typeof s === 'object')
    );
    const secondarySources = [
      anyEl.__data,
      tempData?.data,
      tempData,
      anyEl.inst?.data,
      anyEl.controllerProxy?.data,
    ].filter((s): s is PolymerReelData => Boolean(s && typeof s === 'object'));

    let hasPrimaryVideoId = Boolean(videoId);
    let title = '';
    let channelName = '';
    let description = '';
    let tags: string[] = [];
    let isAd = false;

    const inspectSource = (src: PolymerReelData, isPrimary: boolean): void => {
      const srcVideoId = findAuthoritativeReelVideoId(src);
      if (!videoId && srcVideoId) {
        videoId = srcVideoId;
        if (isPrimary) {
          hasPrimaryVideoId = true;
        }
      } else if (isPrimary && srcVideoId) {
        hasPrimaryVideoId = true;
      }
      if (videoId && srcVideoId && srcVideoId !== videoId) {
        return;
      }

      const endpointVid =
        typeof src.reelWatchEndpoint?.videoId === 'string' &&
        VALID_YT_VIDEO_ID_RE.test(src.reelWatchEndpoint.videoId)
          ? src.reelWatchEndpoint.videoId
          : undefined;
      const overlayMatchesVid = !videoId || !endpointVid || endpointVid === videoId;
      const overlay = overlayMatchesVid
        ? src.reelWatchEndpoint?.overlay?.reelPlayerOverlayRenderer
        : undefined;
      const isConfirmedOrganic = Boolean(
        videoId && mainWorldState.authoritativeOrganicVideoIds.has(videoId)
      );
      const allowAdHeuristicOnLayer =
        !isConfirmedOrganic && (isPrimary || !hasPrimaryVideoId || srcVideoId === videoId);
      if (
        allowAdHeuristicOnLayer &&
        (src.isAd || src.adSlotRenderer || overlay?.adBadge || hasShortsAdMarker(src))
      ) {
        isAd = true;
      }

      const prVd = src.playerResponse?.videoDetails;
      const prMatchesVid = Boolean(
        prVd && (!videoId || (typeof prVd.videoId === 'string' && prVd.videoId === videoId))
      );
      const directVd = src.videoDetails;
      const directMatchesVid = Boolean(
        directVd && (!videoId || (typeof directVd.videoId === 'string' && directVd.videoId === videoId))
      );

      const header = overlay?.reelPlayerHeaderSupportedRenderers?.reelPlayerHeaderRenderer;
      const overlayTitle =
        header?.reelTitleText?.simpleText ??
        header?.reelTitleText?.runs?.map((r) => r.text ?? '').join('') ??
        '';
      const overlayChan =
        header?.channelTitleText?.simpleText ??
        header?.channelTitleText?.runs?.map((r) => r.text ?? '').join('') ??
        '';

      if (!title) {
        title = (
          (prMatchesVid ? prVd?.title : '') ||
          (directMatchesVid ? directVd?.title : '') ||
          overlayTitle
        ).trim();
      }
      if (!channelName) {
        channelName = (
          (prMatchesVid ? prVd?.author : '') ||
          (directMatchesVid ? directVd?.author : '') ||
          overlayChan
        ).trim();
      }
      if (!description) {
        const rawDesc = (
          (prMatchesVid ? prVd?.shortDescription : '') ||
          (directMatchesVid ? directVd?.shortDescription : '') ||
          ''
        ).trim();
        if (rawDesc) {
          description = rawDesc.length > 2500 ? rawDesc.slice(0, 2500) : rawDesc;
        }
      }
      if (tags.length === 0) {
        const rawKw =
          (prMatchesVid ? prVd?.keywords : undefined) ??
          (directMatchesVid ? directVd?.keywords : undefined);
        if (Array.isArray(rawKw) && rawKw.length > 0) {
          tags = rawKw
            .filter((k): k is string => typeof k === 'string' && Boolean(k.trim()))
            .map((k) => k.trim())
            .slice(0, 40);
        }
      }
    };

    for (const src of primarySources) {
      inspectSource(src, true);
    }
    for (const src of secondarySources) {
      inspectSource(src, false);
    }

    const endpointCandidates = [
      tempData?.currentEndpoint,
      (anyEl.data as (PolymerReelData & { currentEndpoint?: unknown }) | undefined)?.currentEndpoint,
      (anyEl.__data as (PolymerReelData & { currentEndpoint?: unknown }) | undefined)?.currentEndpoint,
    ].filter((ep): ep is Record<string, unknown> => Boolean(ep && typeof ep === 'object'));

    for (const ep of endpointCandidates) {
      const nestedRwe = ep.reelWatchEndpoint as Record<string, unknown> | undefined;
      const ceVid =
        typeof ep.videoId === 'string' && VALID_YT_VIDEO_ID_RE.test(ep.videoId)
          ? ep.videoId
          : typeof nestedRwe?.videoId === 'string' && VALID_YT_VIDEO_ID_RE.test(nestedRwe.videoId)
            ? nestedRwe.videoId
            : undefined;
      if (!videoId && ceVid) {
        videoId = ceVid;
      }
      if (!isAd && !(videoId && mainWorldState.authoritativeOrganicVideoIds.has(videoId))) {
        const ceMatches = hasPrimaryVideoId
          ? Boolean(ceVid && ceVid === videoId)
          : !videoId || !ceVid || ceVid === videoId;
        const epOverlay = (ep.overlay ?? nestedRwe?.overlay) as
          | { reelPlayerOverlayRenderer?: { adBadge?: unknown } }
          | undefined;
        if (
          ceMatches &&
          (epOverlay?.reelPlayerOverlayRenderer?.adBadge || hasShortsAdMarker(ep))
        ) {
          isAd = true;
        }
      }
    }

    if (videoId && mainWorldState.authoritativeOrganicVideoIds.has(videoId)) {
      isAd = false;
    }

    if (!isAd && !(videoId && mainWorldState.authoritativeOrganicVideoIds.has(videoId))) {
      const overlayTargets: HTMLElement[] = [reelEl];
      const slotScope = reelEl.closest<HTMLElement>(
        '.reel-video-in-sequence-new, .reel-video-in-sequence'
      );
      if (slotScope) {
        const primaryCount = slotScope.querySelectorAll(SHORTS_PRIMARY_REEL_SELECTOR).length;
        if (
          primaryCount === 1 ||
          (primaryCount === 0 && slotScope.querySelectorAll(SHORTS_RENDERER_SELECTOR).length === 1)
        ) {
          overlayTargets.push(slotScope);
        }
      } else if (reelEl.parentElement?.id === 'reel-overlay-container') {
        const primaryCount = reelEl.parentElement.querySelectorAll(SHORTS_PRIMARY_REEL_SELECTOR).length;
        if (
          primaryCount === 1 ||
          (primaryCount === 0 &&
            reelEl.parentElement.querySelectorAll(SHORTS_RENDERER_SELECTOR).length === 1)
        ) {
          overlayTargets.push(reelEl.parentElement);
        }
      }

      const overlaySelector = [
        'ytd-reel-player-overlay-renderer',
        'reel-player-overlay-renderer',
        '#ads-overlay > *',
        '#ads-overlay ytd-ad-slot-renderer',
        '#ads-overlay ytw-ad-slot-renderer',
        '#ads-overlay ad-player-overlay-view-model',
        '#ads-overlay reel-ad-overlay-renderer',
      ].join(', ');
      const checkVisualHidden = reelEl.getAttribute('data-ytai-masked') !== 'true';
      const isOverlayHiddenInScope = (el: HTMLElement, scopeRoot: HTMLElement): boolean => {
        let cur: Element | null = el;
        while (cur && cur.nodeType === 1) {
          if (cur.hasAttribute('hidden') || cur.getAttribute('aria-hidden') === 'true') {
            return true;
          }
          const styleAttr = cur.getAttribute('style');
          if (
            styleAttr &&
            (/display\s*:\s*none/i.test(styleAttr) ||
              (checkVisualHidden &&
                /visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0+)?(?:\s*;|\s*$)/i.test(styleAttr)))
          ) {
            return true;
          }
          if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
            try {
              const cs = window.getComputedStyle(cur);
              if (
                cs.display === 'none' ||
                (checkVisualHidden && (cs.visibility === 'hidden' || cs.opacity === '0'))
              ) {
                return true;
              }
            } catch {
              // Ignore computed style errors
            }
          }
          if (cur === scopeRoot) break;
          cur = cur.parentElement;
        }
        return false;
      };
      const seenOverlays = new Set<HTMLElement>();
      for (const scope of overlayTargets) {
        for (const overlayEl of scope.querySelectorAll<
          HTMLElement & { data?: unknown; __data?: { data?: unknown } }
        >(overlaySelector)) {
          if (seenOverlays.has(overlayEl)) continue;
          seenOverlays.add(overlayEl);
          if (overlayEl.closest('#shorts-player') || isOverlayHiddenInScope(overlayEl, scope)) {
            continue;
          }
          const isInsideAdsOverlay = Boolean(overlayEl.closest('#ads-overlay'));
          const overlayPayload = overlayEl.data ?? overlayEl.__data?.data ?? overlayEl.__data;
          const overlayVid = findAuthoritativeReelVideoId(overlayPayload);
          const sameTargetOrUnstamped = isInsideAdsOverlay
            ? !videoId || !overlayVid || overlayVid === videoId
            : overlayEl.hasAttribute('is-ad') || !videoId || overlayVid === videoId;
          if (
            sameTargetOrUnstamped &&
            (overlayEl.hasAttribute('is-ad') ||
              hasShortsAdMarker(overlayEl.data) ||
              hasShortsAdMarker(overlayEl.__data?.data ?? overlayEl.__data))
          ) {
            isAd = true;
            break;
          }
        }
        if (isAd) break;
      }
    }

    if (!videoId && !isAd) return null;
    return { videoId, title, channelName, description, tags, isAd };
  } catch {
    return null;
  }
}

export function probeShortsContainerSequence(force = false): void {
  if (!window.location.pathname.startsWith('/shorts')) return;
  const now = Date.now();
  if (!force && now - mainWorldState.lastShortsSeqProbeAt < 350) return;
  mainWorldState.lastShortsSeqProbeAt = now;
  const ytdShorts = document.querySelector('ytd-shorts') as
    | (HTMLElement & {
        reelWatchSequence?: unknown;
        reelItems?: unknown;
        data?: unknown;
        __data?: Record<string, unknown>;
      })
    | null;
  if (!ytdShorts) return;
  const candidates = [
    ytdShorts.reelWatchSequence,
    ytdShorts.reelItems,
    ytdShorts.__data?.reelWatchSequence,
    ytdShorts.__data?.reelItems,
    ytdShorts.data,
  ];
  for (const cand of candidates) {
    if (!cand || typeof cand !== 'object') continue;
    const items = extractShortsSequenceItemsFromData(cand);
    if (items.length > 0) {
      emitShortsSequenceItems(items);
      break;
    }
  }
}

export function syncShortsReelAttributes(): void {
  if (!window.location.pathname.startsWith('/shorts')) return;
  const reels = [...document.querySelectorAll<HTMLElement>(SHORTS_RENDERER_SELECTOR)].filter((el) => {
    if (el.tagName.toLowerCase() !== 'ytd-ad-slot-renderer') return true;
    const slot = el.closest<HTMLElement>('.reel-video-in-sequence-new, .reel-video-in-sequence');
    return !slot || slot.querySelector(SHORTS_PRIMARY_REEL_SELECTOR) === null;
  });
  const infos = reels.map((reel) => ({ reel, info: readPolymerReelInfo(reel) }));

  const idCounts = new Map<string, number>();
  for (const { info } of infos) {
    if (info?.videoId) {
      idCounts.set(info.videoId, (idCounts.get(info.videoId) ?? 0) + 1);
    }
  }

  for (const { reel, info } of infos) {
    if (!info) {
      if (reel.hasAttribute('data-ytai-reel-ad')) {
        reel.removeAttribute('data-ytai-reel-ad');
      }
      continue;
    }
    const vid = info.videoId;
    const isDuplicateAcrossReels = Boolean(vid && (idCounts.get(vid) ?? 0) > 1);

    if (vid && !isDuplicateAcrossReels) {
      if (reel.getAttribute('data-ytai-reel-vid') !== vid) {
        reel.setAttribute('data-ytai-reel-vid', vid);
      }
    }

    const effectiveIsAd = Boolean(
      info.isAd && !(vid && mainWorldState.authoritativeOrganicVideoIds.has(vid))
    );
    if (effectiveIsAd) {
      if (reel.getAttribute('data-ytai-reel-ad') !== 'true') {
        reel.setAttribute('data-ytai-reel-ad', 'true');
      }
    } else if (reel.hasAttribute('data-ytai-reel-ad')) {
      reel.removeAttribute('data-ytai-reel-ad');
    }

    const authoritativeIsAd = vid && mainWorldState.authoritativeAdVideoIds.has(vid) ? true : undefined;
    if (
      vid &&
      !isDuplicateAcrossReels &&
      (info.title || info.channelName || info.description || info.tags.length > 0 || authoritativeIsAd)
    ) {
      emitShortsVideoMeta(
        vid,
        info.title,
        info.channelName,
        authoritativeIsAd,
        info.description,
        info.tags,
        undefined,
        undefined,
        undefined,
        undefined,
        Boolean(info.description || info.tags.length > 0)
      );
    }
  }
  probeShortsContainerSequence();
}

export function scheduleShortsReelSync(): void {
  if (mainWorldState.shortsSyncScheduled || !window.location.pathname.startsWith('/shorts')) return;
  mainWorldState.shortsSyncScheduled = true;
  window.requestAnimationFrame(() => {
    mainWorldState.shortsSyncScheduled = false;
    syncShortsReelAttributes();
  });
}

export function controlShortsPlayer(action: 'pause' | 'play'): void {
  syncShortsReelAttributes();
  if (action === 'pause') {
    const sharedPlayer = document.getElementById('shorts-player');
    const playerReel = sharedPlayer?.closest<HTMLElement>(SHORTS_RENDERER_SELECTOR);
    if (playerReel && playerReel.getAttribute('data-ytai-masked') !== 'true') {
      const prRect = playerReel.getBoundingClientRect();
      if (prRect.height === 0 || prRect.bottom > 0) {
        return;
      }
    }
    const activeReel =
      document.querySelector<HTMLElement>(ACTIVE_SHORTS_RENDERER_SELECTOR) ?? playerReel;
    if (activeReel) {
      if (activeReel.getAttribute('data-ytai-masked') !== 'true') {
        return;
      }
      const rect = activeReel.getBoundingClientRect();
      const vh = window.innerHeight || document.documentElement.clientHeight || 0;
      if (rect.height >= 200 && vh > 0) {
        const visible = Math.max(0, Math.min(vh, rect.bottom) - Math.max(0, rect.top));
        if (visible < rect.height * 0.45) {
          return;
        }
      }
    }
  }
  const candidates = new Set<HTMLElement>();
  for (const cand of [
    document.getElementById('shorts-player'),
    document.querySelector<HTMLElement>('ytd-shorts #shorts-player'),
    document.querySelector<HTMLElement>(
      'ytd-reel-video-renderer[is-active] #shorts-player, ytd-reel-video-renderer-cow[is-active] #shorts-player, ytd-reel-video-renderer-cow #shorts-player'
    ),
  ]) {
    if (cand) candidates.add(cand);
  }
  for (const el of candidates) {
    const player = el as HTMLElement & {
      pauseVideo?: () => void;
      playVideo?: () => void;
    };
    try {
      if (action === 'pause') {
        player.pauseVideo?.();
      } else {
        player.playVideo?.();
      }
    } catch {
      // Ignore player state errors
    }
  }
  const videos = document.querySelectorAll<HTMLVideoElement>(
    '#shorts-player video, ytd-shorts video.html5-main-video, ytd-reel-video-renderer[is-active] video, ytd-reel-video-renderer-cow video'
  );
  for (const v of videos) {
    try {
      if (action === 'pause') {
        if (!v.paused) {
          v.pause();
        }
      } else {
        void v.play().catch(() => {});
      }
    } catch {
      // Ignore
    }
  }
}

export function probeGlobalPlayer(): void {
  bridgeInnertubeConfig();
  const win = window as unknown as {
    ytInitialPlayerResponse?: unknown;
    ytInitialData?: unknown;
    ytplayer?: { config?: { args?: { raw_player_response?: unknown } } };
  };
  const initialPlayerResp =
    win.ytInitialPlayerResponse && typeof win.ytInitialPlayerResponse === 'object'
      ? (win.ytInitialPlayerResponse as RawPlayerResponse)
      : undefined;
  const initialVideoId = initialPlayerResp?.videoDetails?.videoId ?? null;
  const initialCategory = initialPlayerResp
    ? extractDescriptionAndTagsFromPlayerResponse(initialPlayerResp).category ?? null
    : null;
  const isStillInitialPageLoad =
    !mainWorldState.hasSpaNavigated &&
    `${window.location.pathname}${window.location.search}` === mainWorldState.initialPageLocationKey;
  if (isStillInitialPageLoad) {
    if (win.ytInitialData) {
      inspectNextData(
        win.ytInitialData,
        initialVideoId,
        initialCategory,
        initialPlayerResp?.videoDetails?.title ?? null
      );
      if (window.location.pathname.startsWith('/shorts')) {
        inspectReelWatchSequenceResponse(win.ytInitialData);
      }
    }
    if (win.ytInitialPlayerResponse) {
      inspectPlayerResponse(win.ytInitialPlayerResponse);
    }
    if (win.ytplayer?.config?.args?.raw_player_response) {
      inspectPlayerResponse(win.ytplayer.config.args.raw_player_response);
    }
  }
  if (!window.location.pathname.startsWith('/shorts')) {
    const watchFlexy = document.querySelector('ytd-watch-flexy') as
      | (HTMLElement & { data?: unknown; playerData?: unknown })
      | null;
    const watchFlexyPlayer =
      watchFlexy?.playerData && typeof watchFlexy.playerData === 'object'
        ? (watchFlexy.playerData as RawPlayerResponse)
        : undefined;
    if (watchFlexy?.data) {
      inspectNextData(
        watchFlexy.data,
        watchFlexyPlayer?.videoDetails?.videoId ?? null,
        watchFlexyPlayer
          ? extractDescriptionAndTagsFromPlayerResponse(watchFlexyPlayer).category ?? null
          : null,
        watchFlexyPlayer?.videoDetails?.title ?? null
      );
    }
    if (watchFlexy?.playerData) {
      inspectPlayerResponse(watchFlexy.playerData);
    }
  }
  const moviePlayer = document.getElementById('movie_player') as
    | (HTMLElement & { getPlayerResponse?: () => unknown })
    | null;
  if (moviePlayer && typeof moviePlayer.getPlayerResponse === 'function') {
    try {
      inspectPlayerResponse(moviePlayer.getPlayerResponse());
    } catch {
      // Player not initialized yet
    }
  }
}

export function replayCachedBridgeStateToIsolated(): void {
  mainWorldState.lastBridgedInnertubeSig = '';
  bridgeInnertubeConfig();

  for (const metaPayload of mainWorldState.cachedVideoMetaPayloads.values()) {
    postToIsolated(metaPayload);
  }
  if (mainWorldState.cardInteractionMetaByVideoId.size > 0) {
    postToIsolated({
      channel: MAIN_WORLD_CHANNEL,
      type: 'CARD_INTERACTION_META',
      items: [...mainWorldState.cardInteractionMetaByVideoId.values()],
    });
  }
  for (const [videoId, tracks] of mainWorldState.tracksByVideoId) {
    postToIsolated({
      channel: MAIN_WORLD_CHANNEL,
      type: 'CAPTION_TRACKS',
      videoId,
      tracks,
    });
  }
  for (const [videoId, payload] of mainWorldState.payloadByVideoId) {
    postToIsolated({
      channel: MAIN_WORLD_CHANNEL,
      type: 'CAPTION_PAYLOAD',
      videoId,
      rawPayload: payload.rawPayload,
      format: payload.format,
    });
  }
  for (const [videoId, cues] of mainWorldState.cuesByVideoId) {
    if (cues.length > 0) {
      postToIsolated({
        channel: MAIN_WORLD_CHANNEL,
        type: 'CAPTION_CUES',
        videoId,
        cues,
      });
    }
  }

  if (window.location.pathname.startsWith('/shorts')) {
    for (const batch of mainWorldState.cachedShortsSequenceBatches) {
      if (batch.length > 0) {
        postToIsolated({
          channel: MAIN_WORLD_CHANNEL,
          type: 'SHORTS_SEQUENCE_ITEMS',
          items: batch,
        });
      }
    }
    mainWorldState.lastPostedSequenceSig = '';
    probeGlobalPlayer();
    syncShortsReelAttributes();
    probeShortsContainerSequence(true);
  } else {
    probeGlobalPlayer();
    syncCardMusicAttributes();
  }
}

export const shortsFeedNavigator = new ShortsFeedNavigator({
  syncReelAttributes: () => syncShortsReelAttributes(),
  readPolymerVideoId: (reel) => readPolymerReelInfo(reel)?.videoId,
  onDone: (videoId, found) => {
    postToIsolated({
      channel: MAIN_WORLD_CHANNEL,
      type: 'SHORTS_NAVIGATE_DONE',
      videoId,
      found,
    });
  },
  openShortLink: (videoId) => {
    if (VALID_YT_VIDEO_ID_RE.test(videoId)) {
      window.location.assign(`/shorts/${videoId}`);
    }
  },
});

// Wire late-bound acyclic hooks so bridge-channel & shorts-data-bridge can trigger probes/syncs
mainWorldState.probeGlobalPlayer = probeGlobalPlayer;
mainWorldState.scheduleShortsReelSync = scheduleShortsReelSync;
