import {
  appendUniqueChaptersToDescription,
  extractHashtagsFromText,
  extractStructuredVideoInfoFromInitialData,
  extractVerifiedMusicCategoryFromInitialData,
  extractYouTubeResponseIdentity,
  mergeStructuredVideoInfo,
  normalizeYouTubeCategoryTag,
  titlesMatchForIdentity,
  verifyYouTubeResponseTarget,
} from '../../shared/description-utils';
import {
  MAIN_WORLD_CHANNEL,
  type MainWorldBridgePayload,
  type ShortsSequenceItem,
} from '../../shared/messages';
import type { StructuredVideoInfoItem } from '../../shared/types';
import {
  getCurrentWatchVideoId,
  mainWorldState,
  MAX_AUTHORITATIVE_SHORTS_IDS,
  MAX_CACHED_SEQUENCE_BATCHES,
  MAX_CACHED_WATCH_CAPTIONS,
  postToIsolated,
  setBoundedMainWorldEntry,
  SKIP_POLYMER_REEL_KEY_RE,
  VALID_YT_VIDEO_ID_RE,
  type RawPlayerResponse,
} from './bridge-channel';
import {
  extractWatchNextBasicMeta,
  findTranscriptParamsDeep,
  normalizeTracks,
  resolveCaptionsForVideo,
} from './captions-bridge';
import { ingestCardMusicData } from './card-interaction-bridge';

const SHORTS_AD_POLYMER_KEYS = new Set([
  'adBadge',
  'adSlotRenderer',
  'shortsAdRenderer',
  'shortsAdLayoutRenderer',
  'shortsAdOverlayRenderer',
  'shortsAdOverlayViewModel',
  'shortsAdsOverlayRenderer',
  'reelAdRenderer',
  'reelAdSlotRenderer',
  'reelAdOverlayRenderer',
  'adLayoutRenderer',
  'inFeedAdLayoutRenderer',
  'adOverlayRenderer',
  'adBadgeViewModel',
  'adButtonViewModel',
  'adCtaButtonViewModel',
  'adHoverTextButtonViewModel',
  'adAvatarLockupViewModel',
  'adDetailsLineViewModel',
  'adMetadataViewModel',
  'adPlayerOverlayViewModel',
  'adDurationRemainingViewModel',
  'adInfoViewModel',
  'adImageViewModel',
  'adTextViewModel',
  'feedAdMetadataViewModel',
  'promotedSparklesWebRenderer',
  'promotedVideoRenderer',
  'adInfoRenderer',
  'sponsoredBadge',
  'sponsoredLabel',
]);

// Skip playerResponse, embedded prefetch blobs, page chrome/navigation/engagement containers,
// and generic mid-roll slot fields that exist on normal organic videos/Shorts
const SKIP_AD_MARKER_SUBTREE_KEYS = new Set([
  'playerResponse',
  'unserializedPrefetchData',
  'adPlacements',
  'playerAds',
  'adSlots',
  'adBreakHeartbeatParams',
  'responseContext',
  'trackingParams',
  'loggingDirectives',
  'engagementPanels',
  'frameworkUpdates',
  'desktopTopbar',
  'topbar',
  // Sequence containers hold OTHER upcoming Shorts (some of which may be ads); an ad later in
  // the feed must never flag the Short currently being inspected.
  'entries',
  'contents',
  'sequenceContinuation',
  'replacementEndpoint',
  'currentEndpoint',
]);

export function hasShortsAdMarker(root: unknown, maxDepth = 6): boolean {
  if (!root || typeof root !== 'object') return false;
  const visited = new Set<object>();
  let inspected = 0;

  const walk = (node: unknown, depth: number): boolean => {
    if (!node || typeof node !== 'object' || depth > maxDepth || inspected > 160) return false;
    if (visited.has(node as object)) return false;
    visited.add(node as object);
    inspected++;

    if (Array.isArray(node)) {
      for (let i = 0; i < Math.min(node.length, 8); i++) {
        if (walk(node[i], depth + 1)) return true;
      }
      return false;
    }

    const rec = node as Record<string, unknown>;
    if (rec.isAd === true) return true;

    for (const key of Object.keys(rec)) {
      if (SKIP_AD_MARKER_SUBTREE_KEYS.has(key)) continue;
      const val = rec[key];
      if (!val) continue;
      if (SHORTS_AD_POLYMER_KEYS.has(key)) {
        return true;
      }
      if (typeof val === 'object' && walk(val, depth + 1)) {
        return true;
      }
    }
    return false;
  };

  return walk(root, 0);
}

export function extractDescriptionAndTagsFromPlayerResponse(pr?: RawPlayerResponse): {
  description: string;
  tags: string[];
  category?: string;
  isLive?: boolean;
  isAgeRestricted?: boolean;
} {
  if (!pr) return { description: '', tags: [] };
  const microDesc =
    pr.microformat?.playerMicroformatRenderer?.description?.simpleText ??
    pr.microformat?.playerMicroformatRenderer?.description?.runs
      ?.map((r) => r.text ?? '')
      .join('') ??
    '';
  const rawDesc = (pr.videoDetails?.shortDescription || microDesc || '').trim();
  const description = rawDesc.length > 2500 ? rawDesc.slice(0, 2500) : rawDesc;
  const rawKeywords = Array.isArray(pr.videoDetails?.keywords) ? pr.videoDetails.keywords : [];
  const tags: string[] = [];
  const seenTags = new Set<string>();
  const pushTag = (candidate: unknown) => {
    if (typeof candidate !== 'string' || tags.length >= 40) return;
    const t = candidate.trim();
    if (!t) return;
    const k = t.toLocaleLowerCase();
    if (seenTags.has(k)) return;
    seenTags.add(k);
    tags.push(t);
  };
  for (const k of rawKeywords) pushTag(k);
  if (rawDesc.length > 2500) {
    for (const ht of extractHashtagsFromText(rawDesc.slice(2500))) pushTag(ht);
  }
  const mvt = pr.videoDetails?.musicVideoType;
  const isMusicType = typeof mvt === 'string' && mvt.startsWith('MUSIC_VIDEO_TYPE_');
  const categoryTag =
    normalizeYouTubeCategoryTag(pr.microformat?.playerMicroformatRenderer?.category) ??
    (isMusicType ? 'Music' : null);
  if (categoryTag && !tags.some((t) => t.toLocaleLowerCase() === categoryTag.toLocaleLowerCase())) {
    tags.push(categoryTag);
  }
  const isLive = Boolean(pr.videoDetails?.isLive || pr.videoDetails?.isLiveContent);
  if (isLive && !tags.some((t) => t.toLocaleLowerCase() === 'live')) {
    tags.push('Live');
  }
  const playStatus = pr.playabilityStatus?.status;
  const isAgeRestricted = Boolean(
    pr.microformat?.playerMicroformatRenderer?.isFamilySafe === false ||
      playStatus === 'AGE_CHECK_REQUIRED' ||
      playStatus === 'CONTENT_CHECK_REQUIRED' ||
      pr.playabilityStatus?.desktopLegacyAgeGateReason ||
      (typeof pr.playabilityStatus?.reason === 'string' &&
        /confirm\s+your\s+age|age[- ]?restricted|inappropriate\s+for\s+some\s+users/i.test(
          pr.playabilityStatus.reason
        ))
  );
  return {
    description,
    tags,
    category: categoryTag ?? undefined,
    isLive: isLive || undefined,
    isAgeRestricted: isAgeRestricted || undefined,
  };
}

export function recordAuthoritativeShortsAdStatus(videoId: string, isAd: boolean): void {
  if (!videoId || !VALID_YT_VIDEO_ID_RE.test(videoId)) return;
  if (isAd) {
    mainWorldState.authoritativeOrganicVideoIds.delete(videoId);
    if (
      mainWorldState.authoritativeAdVideoIds.size >= MAX_AUTHORITATIVE_SHORTS_IDS &&
      !mainWorldState.authoritativeAdVideoIds.has(videoId)
    ) {
      const oldest = mainWorldState.authoritativeAdVideoIds.values().next().value;
      if (oldest) mainWorldState.authoritativeAdVideoIds.delete(oldest);
    }
    mainWorldState.authoritativeAdVideoIds.add(videoId);
  } else {
    mainWorldState.authoritativeAdVideoIds.delete(videoId);
    if (
      mainWorldState.authoritativeOrganicVideoIds.size >= MAX_AUTHORITATIVE_SHORTS_IDS &&
      !mainWorldState.authoritativeOrganicVideoIds.has(videoId)
    ) {
      const oldest = mainWorldState.authoritativeOrganicVideoIds.values().next().value;
      if (oldest) mainWorldState.authoritativeOrganicVideoIds.delete(oldest);
    }
    mainWorldState.authoritativeOrganicVideoIds.add(videoId);
    for (const reel of document.querySelectorAll<HTMLElement>('[data-ytai-reel-ad="true"]')) {
      if (
        reel.getAttribute('data-ytai-reel-vid') === videoId ||
        reel.getAttribute('data-ytai-short-id') === videoId
      ) {
        reel.removeAttribute('data-ytai-reel-ad');
      }
    }
  }
}

export function emitShortsVideoMeta(
  videoId: string,
  title: string,
  channelName: string,
  isAd?: boolean,
  description?: string,
  tags?: string[],
  category?: string,
  isLive?: boolean,
  isAgeRestricted?: boolean,
  structuredInfo?: StructuredVideoInfoItem[],
  metadataFromPage?: boolean
): void {
  const cleanDesc = (description ?? '').trim();
  const cleanTags = Array.isArray(tags) ? tags.filter(Boolean) : [];
  const cleanStructured = Array.isArray(structuredInfo)
    ? structuredInfo.filter((s) => Boolean(s?.label))
    : [];
  const prevCached = mainWorldState.cachedVideoMetaPayloads.get(videoId);
  const setsExplicitAdState = isAd !== undefined && prevCached?.isAd !== isAd;
  if (
    !videoId ||
    (!title &&
      !channelName &&
      !isAd &&
      !setsExplicitAdState &&
      !isAgeRestricted &&
      !cleanDesc &&
      cleanTags.length === 0 &&
      cleanStructured.length === 0)
  ) {
    return;
  }
  const mergedCachedTags = (() => {
    const out = [...(prevCached?.tags ?? [])];
    for (const t of cleanTags) {
      if (!out.some((x) => x.toLocaleLowerCase() === t.toLocaleLowerCase())) {
        out.push(t);
      }
    }
    return out.length > 0 ? out.slice(0, 40) : undefined;
  })();
  const mergedCachedStructured = mergeStructuredVideoInfo(
    prevCached?.structuredInfo,
    cleanStructured
  );
  const resolvedIsAd = isAd !== undefined ? isAd : prevCached?.isAd;
  const mergedPayload: Extract<MainWorldBridgePayload, { type: 'SHORTS_VIDEO_META' }> = {
    channel: MAIN_WORLD_CHANNEL,
    type: 'SHORTS_VIDEO_META',
    videoId,
    title: title || prevCached?.title || '',
    channelName: channelName || prevCached?.channelName || '',
    description:
      cleanDesc.length >= (prevCached?.description?.length ?? 0)
        ? cleanDesc || prevCached?.description
        : prevCached?.description,
    tags: mergedCachedTags,
    category: category || prevCached?.category,
    structuredInfo: mergedCachedStructured.length > 0 ? mergedCachedStructured : undefined,
    isLive: Boolean(isLive || prevCached?.isLive) || undefined,
    isAd: resolvedIsAd,
    isAgeRestricted: Boolean(isAgeRestricted || prevCached?.isAgeRestricted) || undefined,
    metadataFromPage: Boolean(metadataFromPage || prevCached?.metadataFromPage) || undefined,
  };
  const mergedStructuredSig = (mergedPayload.structuredInfo ?? [])
    .map((s) => `${s.kind}:${s.label}`)
    .join(',');
  const adSig = mergedPayload.isAd === true ? '1' : mergedPayload.isAd === false ? '0' : 'u';
  const sig = `${mergedPayload.title}|${mergedPayload.channelName}|${adSig}|${(mergedPayload.description ?? '').slice(0, 120)}|${(mergedPayload.tags ?? []).join(',')}|${mergedPayload.category ?? ''}|${mergedPayload.isLive ? '1' : '0'}|${mergedPayload.isAgeRestricted ? '1' : '0'}|${mergedPayload.metadataFromPage ? '1' : '0'}|${mergedStructuredSig}`;
  if (mainWorldState.postedMetaSignatures.get(videoId) === sig) return;
  if (mainWorldState.postedMetaSignatures.size > 400) {
    const oldest = mainWorldState.postedMetaSignatures.keys().next().value;
    if (oldest) mainWorldState.postedMetaSignatures.delete(oldest);
  }
  mainWorldState.postedMetaSignatures.set(videoId, sig);
  if (
    mainWorldState.cachedVideoMetaPayloads.size >= 400 &&
    !mainWorldState.cachedVideoMetaPayloads.has(videoId)
  ) {
    const oldest = mainWorldState.cachedVideoMetaPayloads.keys().next().value;
    if (oldest) mainWorldState.cachedVideoMetaPayloads.delete(oldest);
  }
  mainWorldState.cachedVideoMetaPayloads.set(videoId, mergedPayload);
  postToIsolated(mergedPayload);
}

export function inspectNextData(
  data: unknown,
  explicitVideoId?: string | null,
  fallbackCategory?: string | null,
  expectedTitle?: string | null
): void {
  if (!data || typeof data !== 'object') return;
  ingestCardMusicData(data);
  const identity = extractYouTubeResponseIdentity(data, { ignorePlayerResponse: true });
  const basic = extractWatchNextBasicMeta(data);
  const domTitle = document.title.replace(/ - YouTube$/, '').trim();
  const isShortsLikePayload = Boolean(
    window.location.pathname.startsWith('/shorts') ||
      (data as { overlay?: { reelPlayerOverlayRenderer?: unknown } }).overlay?.reelPlayerOverlayRenderer
  );

  let videoId: string | null = null;
  if (explicitVideoId) {
    const verdict = verifyYouTubeResponseTarget(
      data,
      { videoId: explicitVideoId, title: expectedTitle ?? (basic.title || null) },
      {
        ignorePlayerResponse: true,
        requirePositiveCorroboration: isShortsLikePayload,
      }
    );
    if (!verdict.ok) return;
    videoId = explicitVideoId;
  } else if (identity.videoId) {
    videoId = identity.videoId;
  } else if (!isShortsLikePayload) {
    const watchId = getCurrentWatchVideoId();
    if (watchId && basic.title && domTitle && titlesMatchForIdentity(basic.title, domTitle)) {
      videoId = watchId;
    }
  }
  if (!videoId) return;

  const params = findTranscriptParamsDeep(data);
  if (params) {
    setBoundedMainWorldEntry(
      mainWorldState.transcriptParamsByVideoId,
      videoId,
      params,
      MAX_CACHED_WATCH_CAPTIONS
    );
  }

  const effectiveTitle =
    expectedTitle?.trim() ||
    basic.title ||
    identity.title ||
    (domTitle && domTitle !== 'YouTube' ? domTitle : '');
  const musicCategory = extractVerifiedMusicCategoryFromInitialData(
    data,
    effectiveTitle,
    basic.channelName || identity.channelName || ''
  );
  const structured = extractStructuredVideoInfoFromInitialData(data, {
    category: fallbackCategory,
    expectedVideoId: videoId,
    expectedTitle: expectedTitle ?? (basic.title || null),
  });
  const resolvedCategory =
    musicCategory ?? fallbackCategory ?? structured.fallbackCategory ?? undefined;
  const mergedTags: string[] = [];
  for (const cand of [...structured.hashtags, ...(resolvedCategory ? [resolvedCategory] : [])]) {
    if (!mergedTags.some((t) => t.toLocaleLowerCase() === cand.toLocaleLowerCase())) {
      mergedTags.push(cand);
    }
  }
  const mergedDesc = appendUniqueChaptersToDescription(basic.description, structured.chapters, 2500);
  if (
    resolvedCategory ||
    structured.items.length > 0 ||
    structured.hashtags.length > 0 ||
    structured.chapters.length > 0
  ) {
    emitShortsVideoMeta(
      videoId,
      basic.title,
      basic.channelName,
      undefined,
      mergedDesc || undefined,
      mergedTags.length > 0 ? mergedTags : undefined,
      resolvedCategory,
      undefined,
      undefined,
      structured.items.length > 0 ? structured.items : undefined,
      Boolean(mergedDesc || resolvedCategory || structured.items.length > 0)
    );
  }
}

export function inspectPlayerResponse(resp: unknown): void {
  if (!resp || typeof resp !== 'object') return;
  const pr = resp as RawPlayerResponse;
  const videoId = pr.videoDetails?.videoId;
  const { description, tags, category, isLive, isAgeRestricted } =
    extractDescriptionAndTagsFromPlayerResponse(pr);
  if (
    videoId &&
    (pr.videoDetails?.title ||
      pr.videoDetails?.author ||
      description ||
      tags.length > 0 ||
      isAgeRestricted)
  ) {
    emitShortsVideoMeta(
      videoId,
      (pr.videoDetails?.title ?? '').trim(),
      (pr.videoDetails?.author ?? '').trim(),
      undefined,
      description,
      tags,
      category,
      isLive,
      isAgeRestricted,
      undefined,
      true
    );
  }
  const rawTracks = pr.captions?.playerCaptionsTracklistRenderer?.captionTracks;
  if (!videoId || !Array.isArray(rawTracks) || rawTracks.length === 0) return;

  const tracks = normalizeTracks(rawTracks);
  if (tracks.length === 0) return;

  setBoundedMainWorldEntry(
    mainWorldState.tracksByVideoId,
    videoId,
    tracks,
    MAX_CACHED_WATCH_CAPTIONS
  );
  postToIsolated({
    channel: MAIN_WORLD_CHANNEL,
    type: 'CAPTION_TRACKS',
    videoId,
    tracks,
  });

  if (videoId === getCurrentWatchVideoId()) {
    void resolveCaptionsForVideo(videoId);
  }
}

export function inspectReelItemWatchResponse(
  resp: unknown,
  fallbackPlayerResponse?: RawPlayerResponse,
  expectedVideoId?: string
): void {
  if (!resp || typeof resp !== 'object') return;
  const obj = resp as {
    playerResponse?: RawPlayerResponse;
    currentVideoEndpoint?: {
      watchEndpoint?: { videoId?: string };
      reelWatchEndpoint?: { videoId?: string };
    };
    replacementEndpoint?: {
      reelWatchEndpoint?: { videoId?: string };
    };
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
  const pr = obj.playerResponse ?? fallbackPlayerResponse;
  const videoId = pr?.videoDetails?.videoId;
  if (obj.playerResponse) {
    inspectPlayerResponse(obj.playerResponse);
  }
  if (!videoId) return;
  if (expectedVideoId && videoId !== expectedVideoId) return;
  const targetVerdict = verifyYouTubeResponseTarget(
    obj,
    {
      videoId,
      title: pr?.videoDetails?.title,
      channelName: pr?.videoDetails?.author,
    },
    {
      ignorePlayerResponse: true,
      requirePositiveCorroboration: !obj.playerResponse,
    }
  );
  if (!targetVerdict.ok) {
    return;
  }
  const overlay = obj.overlay?.reelPlayerOverlayRenderer;
  const topObj = obj as { isAd?: boolean; adSlotRenderer?: unknown };
  const isAd = Boolean(
    topObj.isAd === true ||
      topObj.adSlotRenderer ||
      overlay?.adBadge ||
      hasShortsAdMarker(obj)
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
  const title = (pr?.videoDetails?.title || overlayTitle).trim();
  const channelName = (pr?.videoDetails?.author || overlayChan).trim();
  const { description, tags, category, isLive, isAgeRestricted } =
    extractDescriptionAndTagsFromPlayerResponse(pr);
  const structured = extractStructuredVideoInfoFromInitialData(obj, {
    category,
    expectedVideoId: videoId,
    expectedTitle: pr?.videoDetails?.title,
  });
  const mergedCategory = category ?? structured.fallbackCategory ?? undefined;
  const mergedTags = [...tags];
  for (const ht of [...structured.hashtags, ...(mergedCategory ? [mergedCategory] : [])]) {
    if (mergedTags.length >= 40) break;
    if (!mergedTags.some((t) => t.toLocaleLowerCase() === ht.toLocaleLowerCase())) {
      mergedTags.push(ht);
    }
  }
  const mergedDesc = appendUniqueChaptersToDescription(description, structured.chapters, 2500);
  const resolvedAdState: boolean | undefined = isAd ? true : overlay ? false : undefined;
  if (resolvedAdState !== undefined) {
    recordAuthoritativeShortsAdStatus(videoId, resolvedAdState);
  }
  emitShortsVideoMeta(
    videoId,
    title,
    channelName,
    resolvedAdState,
    mergedDesc,
    mergedTags,
    mergedCategory,
    isLive,
    isAgeRestricted,
    structured.items.length > 0 ? structured.items : undefined,
    Boolean(pr?.videoDetails || mergedDesc || mergedCategory || mergedTags.length > 0 || structured.items.length > 0)
  );
  mainWorldState.scheduleShortsReelSync();
}

function extractTextFromYtRuns(raw: unknown): string {
  if (!raw || typeof raw !== 'object') return '';
  const obj = raw as { simpleText?: string; runs?: Array<{ text?: string }> };
  if (typeof obj.simpleText === 'string') return obj.simpleText.trim();
  if (Array.isArray(obj.runs)) {
    return obj.runs
      .map((r) => (typeof r?.text === 'string' ? r.text : ''))
      .join('')
      .trim();
  }
  return '';
}

function extractBestThumbnailUrl(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as { thumbnails?: Array<{ url?: string; width?: number }> };
  if (!Array.isArray(obj.thumbnails) || obj.thumbnails.length === 0) return undefined;
  for (let i = obj.thumbnails.length - 1; i >= 0; i--) {
    const url = obj.thumbnails[i]?.url;
    if (typeof url === 'string' && url.startsWith('http')) {
      return url;
    }
  }
  return undefined;
}

function extractMetapanelShortHeader(overlay: Record<string, unknown> | undefined): {
  title: string;
  channelName: string;
} {
  if (!overlay || typeof overlay !== 'object') return { title: '', channelName: '' };
  let title = '';
  let channelName = '';
  const visited = new Set<object>();
  let visitedNodes = 0;

  const readContent = (raw: unknown): string => {
    if (typeof raw === 'string') return raw.trim();
    if (!raw || typeof raw !== 'object') return '';
    const obj = raw as { content?: unknown; simpleText?: unknown; runs?: Array<{ text?: unknown }> };
    if (typeof obj.content === 'string' && obj.content.trim()) return obj.content.trim();
    if (typeof obj.simpleText === 'string' && obj.simpleText.trim()) return obj.simpleText.trim();
    if (Array.isArray(obj.runs)) {
      return obj.runs
        .map((r) => (typeof r?.text === 'string' ? r.text : ''))
        .join('')
        .trim();
    }
    return '';
  };

  const walk = (node: unknown, depth: number): void => {
    if (!node || typeof node !== 'object' || depth > 8 || visitedNodes > 180 || (title && channelName)) {
      return;
    }
    if (visited.has(node as object)) return;
    visited.add(node as object);
    visitedNodes++;
    if (Array.isArray(node)) {
      for (let i = 0; i < Math.min(node.length, 12); i++) {
        walk(node[i], depth + 1);
      }
      return;
    }
    const rec = node as Record<string, unknown>;
    if (!title && rec.shortsVideoTitleViewModel && typeof rec.shortsVideoTitleViewModel === 'object') {
      const vm = rec.shortsVideoTitleViewModel as { text?: unknown };
      title = readContent(vm.text);
    }
    if (!channelName && rec.reelChannelBarViewModel && typeof rec.reelChannelBarViewModel === 'object') {
      const vm = rec.reelChannelBarViewModel as { channelName?: unknown };
      channelName = readContent(vm.channelName);
    }
    for (const key of Object.keys(rec)) {
      if (key === 'trackingParams' || key === 'loggingDirectives') continue;
      const val = rec[key];
      if (val && typeof val === 'object') {
        walk(val, depth + 1);
      }
    }
  };

  walk(overlay.metapanel ?? overlay, 0);
  return { title, channelName };
}

export function extractShortsSequenceItemsFromData(root: unknown): ShortsSequenceItem[] {
  if (!root || typeof root !== 'object') return [];
  const items: ShortsSequenceItem[] = [];
  const seenIds = new Set<string>();
  const visited = new Set<object>();
  let visitedNodes = 0;

  const tryExtractEntry = (entry: Record<string, unknown>): boolean => {
    const cmd = (entry.command ?? entry) as Record<string, unknown>;
    const rwe = (cmd.reelWatchEndpoint ?? entry.reelWatchEndpoint) as
      | Record<string, unknown>
      | undefined;
    const rawVid = typeof rwe?.videoId === 'string' ? rwe.videoId : undefined;
    const validVid = rawVid && VALID_YT_VIDEO_ID_RE.test(rawVid) ? rawVid : undefined;

    if (entry.adSlotRenderer || entry.isAd || hasShortsAdMarker(entry)) {
      if (validVid) {
        recordAuthoritativeShortsAdStatus(validVid, true);
        emitShortsVideoMeta(validVid, '', '', true);
      }
      return true;
    }
    if (!validVid) return false;
    const vid = validVid;

    const overlay = (rwe?.overlay as Record<string, unknown> | undefined)
      ?.reelPlayerOverlayRenderer as Record<string, unknown> | undefined;
    if (overlay?.adBadge || hasShortsAdMarker(overlay)) {
      recordAuthoritativeShortsAdStatus(vid, true);
      emitShortsVideoMeta(vid, '', '', true);
      return true;
    }

    const prefetch = rwe?.unserializedPrefetchData as
      | {
          playerResponse?: RawPlayerResponse;
          reelItemWatchResponse?: Record<string, unknown>;
        }
      | undefined;
    const rawPrefetchPr =
      prefetch?.playerResponse && typeof prefetch.playerResponse === 'object'
        ? prefetch.playerResponse
        : undefined;
    const prefetchPr =
      rawPrefetchPr && (!rawPrefetchPr.videoDetails?.videoId || rawPrefetchPr.videoDetails.videoId === vid)
        ? rawPrefetchPr
        : undefined;
    const prefetchRiw =
      prefetch?.reelItemWatchResponse && typeof prefetch.reelItemWatchResponse === 'object'
        ? prefetch.reelItemWatchResponse
        : undefined;
    if (prefetchRiw) {
      const prefetchVerdict = verifyYouTubeResponseTarget(
        prefetchRiw,
        {
          videoId: vid,
          title: prefetchPr?.videoDetails?.title,
          channelName: prefetchPr?.videoDetails?.author,
        },
        {
          ignorePlayerResponse: false,
          requirePositiveCorroboration: false,
        }
      );
      if (prefetchVerdict.ok) {
        const prefetchOverlay = (
          prefetchRiw.overlay as { reelPlayerOverlayRenderer?: Record<string, unknown> } | undefined
        )?.reelPlayerOverlayRenderer;
        if (
          prefetchRiw.isAd === true ||
          prefetchRiw.adSlotRenderer ||
          prefetchOverlay?.adBadge ||
          hasShortsAdMarker(prefetchRiw)
        ) {
          recordAuthoritativeShortsAdStatus(vid, true);
          emitShortsVideoMeta(
            vid,
            (prefetchPr?.videoDetails?.title ?? '').trim(),
            (prefetchPr?.videoDetails?.author ?? '').trim(),
            true
          );
          return true;
        }
        inspectReelItemWatchResponse(prefetchRiw, prefetchPr, vid);
      } else if (prefetchPr) {
        inspectPlayerResponse(prefetchPr);
      }
    } else if (prefetchPr) {
      inspectPlayerResponse(prefetchPr);
    }

    if (seenIds.has(vid)) return true;
    seenIds.add(vid);

    const header = (
      overlay?.reelPlayerHeaderSupportedRenderers as Record<string, unknown> | undefined
    )?.reelPlayerHeaderRenderer as Record<string, unknown> | undefined;
    const prefetchOverlay = (
      prefetchRiw?.overlay as { reelPlayerOverlayRenderer?: Record<string, unknown> } | undefined
    )?.reelPlayerOverlayRenderer;
    const metapanelHeader =
      !header && !prefetchPr?.videoDetails?.title
        ? extractMetapanelShortHeader(prefetchOverlay ?? overlay)
        : { title: '', channelName: '' };
    const title = (
      prefetchPr?.videoDetails?.title ||
      extractTextFromYtRuns(header?.reelTitleText) ||
      metapanelHeader.title
    ).trim();
    const channelName = (
      prefetchPr?.videoDetails?.author ||
      extractTextFromYtRuns(header?.channelTitleText) ||
      metapanelHeader.channelName
    ).trim();
    const thumbnailUrl = extractBestThumbnailUrl(rwe?.thumbnail);

    recordAuthoritativeShortsAdStatus(vid, false);
    items.push({
      videoId: vid,
      title: title || undefined,
      channelName: channelName || undefined,
      thumbnailUrl,
    });
    if (!prefetchRiw && !prefetchPr && (title || channelName)) {
      emitShortsVideoMeta(vid, title, channelName, false);
    }
    return true;
  };

  if (Array.isArray(root)) {
    for (let i = 0; i < Math.min(root.length, 60); i++) {
      const rawEntry = root[i];
      if (rawEntry && typeof rawEntry === 'object') {
        tryExtractEntry(rawEntry as Record<string, unknown>);
      }
    }
    return items;
  }

  const walk = (node: unknown, depth: number): void => {
    if (!node || typeof node !== 'object' || depth > 5 || visitedNodes > 1200 || items.length >= 60) {
      return;
    }
    if (visited.has(node as object)) return;
    visited.add(node as object);
    visitedNodes++;

    if (Array.isArray(node)) {
      for (let i = 0; i < Math.min(node.length, 40); i++) {
        walk(node[i], depth + 1);
      }
      return;
    }

    const rec = node as Record<string, unknown>;
    if (rec.adSlotRenderer || rec.isAd) return;

    if (Array.isArray(rec.entries)) {
      for (const rawEntry of rec.entries) {
        if (rawEntry && typeof rawEntry === 'object') {
          tryExtractEntry(rawEntry as Record<string, unknown>);
        }
      }
    }

    for (const key of Object.keys(rec)) {
      if (
        key === 'entries' ||
        key === 'responseContext' ||
        key === 'trackingParams' ||
        key === 'loggingDirectives' ||
        key === 'topbar' ||
        key === 'microformat' ||
        key === 'playerOverlays' ||
        key === 'engagementPanels' ||
        key === 'overlay' ||
        SKIP_POLYMER_REEL_KEY_RE.test(key)
      ) {
        continue;
      }
      const val = rec[key];
      if (val && typeof val === 'object') {
        walk(val, depth + 1);
      }
    }
  };

  walk(root, 0);
  return items;
}

export function emitShortsSequenceItems(items: ShortsSequenceItem[]): void {
  if (items.length === 0) return;
  const sig = items.map((it) => `${it.videoId}:${it.title ?? ''}`).join('|');
  if (sig === mainWorldState.lastPostedSequenceSig) return;
  mainWorldState.lastPostedSequenceSig = sig;
  const cloned = items.map((it) => ({ ...it }));
  if (mainWorldState.cachedShortsSequenceBatches.length >= MAX_CACHED_SEQUENCE_BATCHES) {
    mainWorldState.cachedShortsSequenceBatches.shift();
  }
  mainWorldState.cachedShortsSequenceBatches.push(cloned);
  postToIsolated({
    channel: MAIN_WORLD_CHANNEL,
    type: 'SHORTS_SEQUENCE_ITEMS',
    items: cloned,
  });
}

export function inspectReelWatchSequenceResponse(resp: unknown): void {
  const items = extractShortsSequenceItemsFromData(resp);
  if (items.length > 0) {
    emitShortsSequenceItems(items);
  }
}

export function inspectYouTubeNavigationEvent(event: Event): void {
  if (!window.location.pathname.startsWith('/shorts')) return;
  const detail = (
    event as CustomEvent<{
      response?: unknown;
      playerResponse?: unknown;
      pageData?: { response?: unknown; playerResponse?: unknown };
    }>
  ).detail;
  if (!detail || typeof detail !== 'object') return;
  const topPlayer =
    detail.playerResponse && typeof detail.playerResponse === 'object'
      ? (detail.playerResponse as RawPlayerResponse)
      : undefined;
  const pagePlayer =
    detail.pageData?.playerResponse && typeof detail.pageData.playerResponse === 'object'
      ? (detail.pageData.playerResponse as RawPlayerResponse)
      : undefined;
  if (topPlayer) {
    inspectPlayerResponse(topPlayer);
  }
  if (pagePlayer) {
    inspectPlayerResponse(pagePlayer);
  }
  const pickMatchingNavPlayer = (
    resp: unknown,
    primary?: RawPlayerResponse,
    secondary?: RawPlayerResponse
  ): RawPlayerResponse | undefined => {
    for (const candidate of [primary, secondary]) {
      const vid = candidate?.videoDetails?.videoId;
      if (!vid) continue;
      if (
        verifyYouTubeResponseTarget(
          resp,
          {
            videoId: vid,
            title: candidate?.videoDetails?.title,
            channelName: candidate?.videoDetails?.author,
          },
          { ignorePlayerResponse: true, requirePositiveCorroboration: true }
        ).ok
      ) {
        return candidate;
      }
    }
    return undefined;
  };
  if (detail.response) {
    inspectReelItemWatchResponse(
      detail.response,
      pickMatchingNavPlayer(detail.response, topPlayer, pagePlayer)
    );
    inspectReelWatchSequenceResponse(detail.response);
  }
  if (detail.pageData?.response) {
    inspectReelItemWatchResponse(
      detail.pageData.response,
      pickMatchingNavPlayer(detail.pageData.response, pagePlayer, topPlayer)
    );
    inspectReelWatchSequenceResponse(detail.pageData.response);
  }
}
