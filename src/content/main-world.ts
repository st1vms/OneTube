import {
  extractMusicVideoIdsFromYouTubeData,
  extractVerifiedMusicCategoryFromInitialData,
  normalizeYouTubeCategoryTag,
} from '../shared/description-utils';
import {
  MAIN_WORLD_CHANNEL,
  type MainWorldBridgePayload,
  type MainWorldRequestPayload,
  type ShortsSequenceItem,
} from '../shared/messages';
import type { CaptionCue, CaptionTrackInfo } from '../shared/types';

interface RawCaptionTrack {
  baseUrl?: string;
  languageCode?: string;
  kind?: string;
  name?: {
    simpleText?: string;
    runs?: Array<{ text?: string }>;
  };
}

interface RawPlayerResponse {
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

const postedMetaSignatures = new Map<string, string>();
let lastPostedSequenceSig = '';
let lastShortsSeqProbeAt = 0;
let hasSpaNavigated = false;
let activeShortStepSession: {
  targetVideoId: string;
  timer: number | null;
  savedMuteStates: Map<HTMLVideoElement, boolean>;
  cleanupUserListeners: () => void;
} | null = null;

const tracksByVideoId = new Map<string, CaptionTrackInfo[]>();
const payloadByVideoId = new Map<string, { rawPayload: string; format: 'json3' | 'xml' }>();
const cuesByVideoId = new Map<string, CaptionCue[]>();
const transcriptParamsByVideoId = new Map<string, string>();
const inFlightFetchByVideoId = new Set<string>();

function postToIsolated(payload: MainWorldBridgePayload): void {
  window.postMessage(payload, window.location.origin);
}

function getCurrentWatchVideoId(): string | null {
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

function normalizeTracks(rawTracks: RawCaptionTrack[]): CaptionTrackInfo[] {
  const out: CaptionTrackInfo[] = [];
  for (const t of rawTracks) {
    if (!t.baseUrl) continue;
    const name =
      t.name?.simpleText ??
      t.name?.runs?.map((r) => r.text ?? '').join('') ??
      t.languageCode ??
      'unknown';
    out.push({
      baseUrl: t.baseUrl,
      languageCode: t.languageCode ?? 'und',
      name,
      kind: t.kind,
    });
  }
  return out;
}

function extractVideoIdFromTimedtextUrl(urlStr: string): string | null {
  try {
    const url = new URL(urlStr, window.location.origin);
    const v = url.searchParams.get('v');
    if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
  } catch {
    // Ignore
  }
  return getCurrentWatchVideoId();
}

function handleTimedtextBody(videoId: string | null, rawBody: string): void {
  if (!videoId) return;
  const trimmed = rawBody.trim();
  if (!trimmed) return;

  let format: 'json3' | 'xml' | null = null;
  if (trimmed.startsWith('{')) format = 'json3';
  else if (trimmed.startsWith('<')) format = 'xml';
  if (!format) return;

  payloadByVideoId.set(videoId, { rawPayload: trimmed, format });
  postToIsolated({
    channel: MAIN_WORLD_CHANNEL,
    type: 'CAPTION_PAYLOAD',
    videoId,
    rawPayload: trimmed,
    format,
  });
}

function findTranscriptParamsDeep(node: unknown, depth = 0): string | null {
  if (!node || typeof node !== 'object' || depth > 14) return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findTranscriptParamsDeep(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  const obj = node as Record<string, unknown>;
  const endpoint = obj.getTranscriptEndpoint as { params?: unknown } | undefined;
  if (endpoint && typeof endpoint.params === 'string' && endpoint.params.length > 0) {
    return endpoint.params;
  }
  for (const key of Object.keys(obj)) {
    const val = obj[key];
    if (val && typeof val === 'object') {
      const found = findTranscriptParamsDeep(val, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function extractCuesFromTranscriptResponse(json: unknown): CaptionCue[] {
  const cues: CaptionCue[] = [];
  const walk = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 16) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    const obj = node as Record<string, unknown>;
    const seg = obj.transcriptSegmentRenderer as
      | {
          startMs?: string | number;
          endMs?: string | number;
          snippet?: { simpleText?: string; runs?: Array<{ text?: string }> };
        }
      | undefined;
    if (seg) {
      const startMs = Number(seg.startMs);
      const endMs = Number(seg.endMs);
      const text = (
        seg.snippet?.simpleText ??
        seg.snippet?.runs?.map((r) => r.text ?? '').join('') ??
        ''
      )
        .replace(/\s+/g, ' ')
        .trim();
      if (Number.isFinite(startMs) && text) {
        const startSec = startMs / 1000;
        const endSec =
          Number.isFinite(endMs) && endMs > startMs ? endMs / 1000 : startSec + 3.5;
        cues.push({ startSec, endSec, text });
      }
      return;
    }
    for (const key of Object.keys(obj)) {
      const val = obj[key];
      if (val && typeof val === 'object') walk(val, depth + 1);
    }
  };
  walk(json, 0);
  return cues;
}

function extractWatchNextBasicMeta(initialData: unknown): {
  title: string;
  channelName: string;
  description: string;
} {
  let title = '';
  let channelName = '';
  let description = '';

  const readText = (node: unknown): string => {
    if (!node || typeof node !== 'object') return '';
    const obj = node as {
      simpleText?: unknown;
      content?: unknown;
      runs?: Array<{ text?: unknown }>;
    };
    if (typeof obj.simpleText === 'string' && obj.simpleText.trim()) return obj.simpleText.trim();
    if (typeof obj.content === 'string' && obj.content.trim()) return obj.content.trim();
    if (Array.isArray(obj.runs)) {
      return obj.runs
        .map((r) => (typeof r?.text === 'string' ? r.text : ''))
        .join('')
        .trim();
    }
    return '';
  };

  const walk = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 14) return;
    if (title && channelName && description) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (!title && obj.videoPrimaryInfoRenderer && typeof obj.videoPrimaryInfoRenderer === 'object') {
      title = readText((obj.videoPrimaryInfoRenderer as { title?: unknown }).title);
    }
    if (obj.videoSecondaryInfoRenderer && typeof obj.videoSecondaryInfoRenderer === 'object') {
      const sec = obj.videoSecondaryInfoRenderer as {
        owner?: { videoOwnerRenderer?: { title?: unknown } };
        attributedDescription?: unknown;
        description?: unknown;
      };
      if (!channelName) channelName = readText(sec.owner?.videoOwnerRenderer?.title);
      if (!description) {
        description = readText(sec.attributedDescription) || readText(sec.description);
      }
    }
    for (const key of Object.keys(obj)) {
      const val = obj[key];
      if (val && typeof val === 'object') walk(val, depth + 1);
    }
  };

  walk(initialData, 0);
  return { title, channelName, description };
}

const MAX_TRACKED_MUSIC_IDS = 2000;
const trackedMusicVideoIds = new Set<string>();
let cardMusicSyncTimer: number | null = null;
let lastBridgedInnertubeSig = '';

const FEED_CARD_MUSIC_SELECTOR =
  'ytd-video-renderer, ytd-compact-video-renderer, yt-lockup-view-model, ytd-rich-item-renderer, ytd-grid-video-renderer, ytd-playlist-video-renderer, ytd-radio-renderer, ytd-grid-radio-renderer, ytd-compact-radio-renderer';

const COLLECTION_THUMB_SELECTOR =
  'yt-collection-thumbnail-view-model, yt-collections-stack, yt-collections-stack-view-model, [class*="CollectionThumbnailViewModel"], [class*="CollectionsStack"]';

function bridgeInnertubeConfig(): void {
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
  if (sig === lastBridgedInnertubeSig) return;
  lastBridgedInnertubeSig = sig;
  postToIsolated({
    channel: MAIN_WORLD_CHANNEL,
    type: 'YT_INNERTUBE_CONFIG',
    apiKey,
    clientVersion,
  });
}

function rememberMusicVideoIds(ids: Set<string>): number {
  let added = 0;
  for (const vid of ids) {
    if (trackedMusicVideoIds.has(vid)) continue;
    if (trackedMusicVideoIds.size >= MAX_TRACKED_MUSIC_IDS) {
      const oldest = trackedMusicVideoIds.values().next().value;
      if (oldest) trackedMusicVideoIds.delete(oldest);
    }
    trackedMusicVideoIds.add(vid);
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

function syncCardMusicAttributes(): void {
  if (window.location.pathname.startsWith('/shorts')) return;
  const cards = document.querySelectorAll<HTMLElement>(FEED_CARD_MUSIC_SELECTOR);
  for (const card of cards) {
    if (isCollectionMixCardEl(card)) {
      // Clear any leftover single-video music attribute from a recycled non-Mix card
      if (card.hasAttribute('data-ytai-music')) {
        card.removeAttribute('data-ytai-music');
      }
      const seedVid = resolveDomMixSeedVideoId(card);
      const verifiedMixSeed = seedVid && trackedMusicVideoIds.has(seedVid) ? seedVid : null;
      setOrClearMusicAttr(card, 'data-ytai-music-mix', verifiedMixSeed);
      continue;
    }

    // Clear any leftover Mix music attribute from a recycled Mix card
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

    let isVerifiedMusic = trackedMusicVideoIds.has(vid);
    if (!isVerifiedMusic) {
      const anyEl = card as HTMLElement & {
        data?: unknown;
        __data?: { data?: unknown };
      };
      const polymerData = anyEl.data ?? anyEl.__data?.data ?? anyEl.__data;
      if (polymerData) {
        const found = extractMusicVideoIdsFromYouTubeData(polymerData, vid);
        if (found.has(vid)) {
          rememberMusicVideoIds(found);
          isVerifiedMusic = true;
        }
      }
    }

    setOrClearMusicAttr(card, 'data-ytai-music', isVerifiedMusic ? vid : null);
  }
}

function scheduleCardMusicSync(): void {
  if (cardMusicSyncTimer !== null) return;
  cardMusicSyncTimer = window.setTimeout(() => {
    cardMusicSyncTimer = null;
    syncCardMusicAttributes();
  }, 80);
}

function ingestCardMusicData(data: unknown): void {
  if (!data || typeof data !== 'object') return;
  const ids = extractMusicVideoIdsFromYouTubeData(data);
  if (ids.size > 0) {
    rememberMusicVideoIds(ids);
    scheduleCardMusicSync();
  }
}

function inspectNextData(data: unknown, explicitVideoId?: string | null): void {
  if (!data || typeof data !== 'object') return;
  ingestCardMusicData(data);
  const videoId =
    explicitVideoId ??
    (data as { currentVideoEndpoint?: { watchEndpoint?: { videoId?: string } } })
      .currentVideoEndpoint?.watchEndpoint?.videoId ??
    getCurrentWatchVideoId();
  if (!videoId) return;

  const params = findTranscriptParamsDeep(data);
  if (params) {
    transcriptParamsByVideoId.set(videoId, params);
  }

  // Extract verified Content-ID Music attribution (e.g. when upload category was "People & Blogs")
  // directly from in-page ytInitialData / /youtubei/v1/next on /watch with zero extra requests!
  const basic = extractWatchNextBasicMeta(data);
  const domTitle = document.title.replace(/ - YouTube$/, '').trim();
  const effectiveTitle = basic.title || (domTitle && domTitle !== 'YouTube' ? domTitle : '');
  const musicCategory = extractVerifiedMusicCategoryFromInitialData(
    data,
    effectiveTitle,
    basic.channelName
  );
  if (musicCategory) {
    emitShortsVideoMeta(
      videoId,
      basic.title,
      basic.channelName,
      false,
      basic.description ? basic.description.slice(0, 2500) : undefined,
      [musicCategory],
      musicCategory
    );
  }
}

async function fetchTranscriptViaInnertube(videoId: string): Promise<CaptionCue[] | null> {
  const params = transcriptParamsByVideoId.get(videoId);
  if (!params) return null;

  const ytcfg = (
    window as unknown as {
      ytcfg?: { get?: (key: string) => unknown };
    }
  ).ytcfg;
  const apiKey = ytcfg?.get?.('INNERTUBE_API_KEY');
  const context = ytcfg?.get?.('INNERTUBE_CONTEXT');
  if (typeof apiKey !== 'string' || !context) return null;

  try {
    const res = await originalFetch(
      `https://www.youtube.com/youtubei/v1/get_transcript?key=${encodeURIComponent(apiKey)}&prettyPrint=false`,
      {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ context, params }),
      }
    );
    if (!res.ok) return null;
    const json = await res.json();
    const cues = extractCuesFromTranscriptResponse(json);
    if (cues.length > 0) {
      cuesByVideoId.set(videoId, cues);
      postToIsolated({
        channel: MAIN_WORLD_CHANNEL,
        type: 'CAPTION_CUES',
        videoId,
        cues,
      });
      return cues;
    }
  } catch {
    // Ignore transcript API errors
  }
  return null;
}

async function fetchTimedtextInPage(
  videoId: string,
  tracks: CaptionTrackInfo[]
): Promise<boolean> {
  const sorted = [...tracks].sort((a, b) => (a.kind === 'asr' ? 1 : 0) - (b.kind === 'asr' ? 1 : 0));
  for (const track of sorted.slice(0, 3)) {
    if (!track.baseUrl) continue;
    const hasFmt = /[?&]fmt=/.test(track.baseUrl);
    const candidates = hasFmt
      ? [track.baseUrl]
      : [`${track.baseUrl}&fmt=json3`, track.baseUrl];

    for (const url of candidates) {
      try {
        const res = await originalFetch(url, { credentials: 'include' });
        if (!res.ok) continue;
        const text = (await res.text()).trim();
        if (text.startsWith('{') || text.startsWith('<')) {
          handleTimedtextBody(videoId, text);
          return true;
        }
      } catch {
        // Try next candidate
      }
    }
  }
  return false;
}

async function resolveCaptionsForVideo(videoId: string): Promise<void> {
  // 1. Replay already-captured payload or cues immediately
  const cachedPayload = payloadByVideoId.get(videoId);
  if (cachedPayload) {
    postToIsolated({
      channel: MAIN_WORLD_CHANNEL,
      type: 'CAPTION_PAYLOAD',
      videoId,
      rawPayload: cachedPayload.rawPayload,
      format: cachedPayload.format,
    });
    return;
  }
  const cachedCues = cuesByVideoId.get(videoId);
  if (cachedCues && cachedCues.length > 0) {
    postToIsolated({
      channel: MAIN_WORLD_CHANNEL,
      type: 'CAPTION_CUES',
      videoId,
      cues: cachedCues,
    });
    return;
  }

  if (inFlightFetchByVideoId.has(videoId)) return;
  inFlightFetchByVideoId.add(videoId);

  try {
    probeGlobalPlayer();
    const tracks = tracksByVideoId.get(videoId);

    // 2. Try in-page timedtext fetch (same origin + cookies)
    if (tracks && tracks.length > 0) {
      const ok = await fetchTimedtextInPage(videoId, tracks);
      if (ok) return;
    }

    // 3. Fallback: YouTube Innertube get_transcript (works even when timedtext requires `pot` & CC is off!)
    const cues = await fetchTranscriptViaInnertube(videoId);
    if (cues && cues.length > 0) return;

    // 4. Emit raw tracks as final fallback for service worker fetcher
    if (tracks && tracks.length > 0) {
      postToIsolated({
        channel: MAIN_WORLD_CHANNEL,
        type: 'CAPTION_TRACKS',
        videoId,
        tracks,
      });
    }
  } finally {
    inFlightFetchByVideoId.delete(videoId);
  }
}

function extractDescriptionAndTagsFromPlayerResponse(pr?: RawPlayerResponse): {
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
  for (const k of rawKeywords) {
    if (typeof k === 'string') {
      const t = k.trim();
      if (t && tags.length < 40) tags.push(t);
    }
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

function emitShortsVideoMeta(
  videoId: string,
  title: string,
  channelName: string,
  isAd = false,
  description?: string,
  tags?: string[],
  category?: string,
  isLive?: boolean,
  isAgeRestricted?: boolean
): void {
  const cleanDesc = (description ?? '').trim();
  const cleanTags = Array.isArray(tags) ? tags.filter(Boolean) : [];
  if (
    !videoId ||
    (!title && !channelName && !isAd && !isAgeRestricted && !cleanDesc && cleanTags.length === 0)
  ) {
    return;
  }
  const sig = `${title}|${channelName}|${isAd ? '1' : '0'}|${cleanDesc.slice(0, 120)}|${cleanTags.join(',')}|${category ?? ''}|${isLive ? '1' : '0'}|${isAgeRestricted ? '1' : '0'}`;
  if (postedMetaSignatures.get(videoId) === sig) return;
  if (postedMetaSignatures.size > 400) {
    const oldest = postedMetaSignatures.keys().next().value;
    if (oldest) postedMetaSignatures.delete(oldest);
  }
  postedMetaSignatures.set(videoId, sig);
  postToIsolated({
    channel: MAIN_WORLD_CHANNEL,
    type: 'SHORTS_VIDEO_META',
    videoId,
    title,
    channelName,
    description: cleanDesc || undefined,
    tags: cleanTags.length > 0 ? cleanTags : undefined,
    category,
    isLive,
    isAd,
    isAgeRestricted: isAgeRestricted || undefined,
  });
}

const SHORTS_AD_POLYMER_KEYS = new Set([
  'adBadge',
  'adSlotRenderer',
  'shortsAdRenderer',
  'reelAdRenderer',
  'adLayoutRenderer',
  'inFeedAdLayoutRenderer',
  'shortsAdOverlayRenderer',
  'reelAdOverlayRenderer',
  'adBadgeViewModel',
  'adButtonViewModel',
  'adAvatarLockupViewModel',
  'adDetailsLineViewModel',
  'adMetadataViewModel',
  'adPlayerOverlayViewModel',
  'adClientParams',
  'adInfoRenderer',
  'sponsoredBadge',
  'sponsoredLabel',
]);

// Skip playerResponse & generic mid-roll slot fields that exist on normal organic videos/Shorts
const SKIP_AD_MARKER_SUBTREE_KEYS = new Set([
  'playerResponse',
  'adPlacements',
  'playerAds',
  'adSlots',
  'adBreakHeartbeatParams',
  'responseContext',
  'trackingParams',
  'loggingDirectives',
]);

function hasShortsAdMarker(root: unknown, maxDepth = 6): boolean {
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

function inspectReelItemWatchResponse(resp: unknown): void {
  if (!resp || typeof resp !== 'object') return;
  const obj = resp as {
    playerResponse?: RawPlayerResponse;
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
  const pr = obj.playerResponse;
  const videoId = pr?.videoDetails?.videoId;
  if (pr) {
    inspectPlayerResponse(pr);
  }
  if (!videoId) return;
  const overlay = obj.overlay?.reelPlayerOverlayRenderer;
  const isAd = Boolean(overlay?.adBadge || hasShortsAdMarker(obj));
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
  emitShortsVideoMeta(
    videoId,
    title,
    channelName,
    isAd,
    description,
    tags,
    category,
    isLive,
    isAgeRestricted
  );
  scheduleShortsReelSync();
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

function extractShortsSequenceItemsFromData(root: unknown): ShortsSequenceItem[] {
  if (!root || typeof root !== 'object') return [];
  const items: ShortsSequenceItem[] = [];
  const seenIds = new Set<string>();
  const visited = new Set<object>();
  let visitedNodes = 0;

  const tryExtractEntry = (entry: Record<string, unknown>): boolean => {
    if (entry.adSlotRenderer || entry.isAd || hasShortsAdMarker(entry)) {
      return true;
    }
    const cmd = (entry.command ?? entry) as Record<string, unknown>;
    const rwe = (cmd.reelWatchEndpoint ?? entry.reelWatchEndpoint) as
      | Record<string, unknown>
      | undefined;
    const vid = typeof rwe?.videoId === 'string' ? rwe.videoId : undefined;
    if (!vid || !VALID_YT_VIDEO_ID_RE.test(vid)) return false;

    const overlay = (rwe?.overlay as Record<string, unknown> | undefined)
      ?.reelPlayerOverlayRenderer as Record<string, unknown> | undefined;
    if (overlay?.adBadge || hasShortsAdMarker(overlay)) {
      return true;
    }

    if (seenIds.has(vid)) return true;
    seenIds.add(vid);

    const header = (
      overlay?.reelPlayerHeaderSupportedRenderers as Record<string, unknown> | undefined
    )?.reelPlayerHeaderRenderer as Record<string, unknown> | undefined;
    const title = extractTextFromYtRuns(header?.reelTitleText);
    const channelName = extractTextFromYtRuns(header?.channelTitleText);
    const thumbnailUrl = extractBestThumbnailUrl(rwe?.thumbnail);

    items.push({
      videoId: vid,
      title: title || undefined,
      channelName: channelName || undefined,
      thumbnailUrl,
    });
    if (title || channelName) {
      emitShortsVideoMeta(vid, title, channelName, false);
    }
    return true;
  };

  // Only inspect authoritative sequence arrays (`entries` or a direct array of reel sequence entries),
  // never stray pivot/remix/suggested/shelf `reelWatchEndpoint` objects that aren't part of the live feed!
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

function emitShortsSequenceItems(items: ShortsSequenceItem[]): void {
  if (items.length === 0) return;
  const sig = items.map((it) => `${it.videoId}:${it.title ?? ''}`).join('|');
  if (sig === lastPostedSequenceSig) return;
  lastPostedSequenceSig = sig;
  postToIsolated({
    channel: MAIN_WORLD_CHANNEL,
    type: 'SHORTS_SEQUENCE_ITEMS',
    items,
  });
}

function inspectReelWatchSequenceResponse(resp: unknown): void {
  const items = extractShortsSequenceItemsFromData(resp);
  if (items.length > 0) {
    emitShortsSequenceItems(items);
  }
}

function probeShortsContainerSequence(force = false): void {
  if (!window.location.pathname.startsWith('/shorts')) return;
  const now = Date.now();
  if (!force && now - lastShortsSeqProbeAt < 350) return;
  lastShortsSeqProbeAt = now;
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

function resolveMountedReelVideoId(reel: HTMLElement): string | null {
  const attrCandidates = [
    reel.getAttribute('data-ytai-short-id'),
    reel.getAttribute('data-ytai-reel-vid'),
    reel.getAttribute('data-video-id'),
    reel.getAttribute('id'),
  ];
  for (const cand of attrCandidates) {
    if (cand && VALID_YT_VIDEO_ID_RE.test(cand)) return cand;
  }
  const thumbImg = reel.querySelector<HTMLImageElement>(
    '.reel-video-in-sequence-thumbnail img[src*="i.ytimg.com"]'
  );
  if (thumbImg) {
    const m = /\/(?:vi(?:_webp)?|an_webp)\/([a-zA-Z0-9_-]{11})\//.exec(
      thumbImg.currentSrc || thumbImg.src
    );
    if (m) return m[1];
  }
  const polymerVid = readPolymerReelInfo(reel)?.videoId;
  return polymerVid && VALID_YT_VIDEO_ID_RE.test(polymerVid) ? polymerVid : null;
}

function findMountedShortReel(videoId: string): HTMLElement | null {
  const reels = document.querySelectorAll<HTMLElement>('ytd-reel-video-renderer');
  for (const reel of reels) {
    if (resolveMountedReelVideoId(reel) === videoId) {
      return reel;
    }
  }
  return null;
}

function findShortsScrollContainer(reel?: HTMLElement | null): HTMLElement | null {
  let cur: HTMLElement | null = reel?.parentElement ?? null;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    try {
      const style = window.getComputedStyle(cur);
      if (
        (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
        cur.scrollHeight > cur.clientHeight + 20
      ) {
        return cur;
      }
    } catch {
      // Ignore style read errors
    }
    cur = cur.parentElement;
  }
  const byId = document.getElementById('shorts-container');
  if (byId && byId.scrollHeight > byId.clientHeight + 20) {
    return byId;
  }
  return byId;
}

function getReelSnapSlot(reel: HTMLElement): HTMLElement {
  return reel.closest<HTMLElement>('.reel-video-in-sequence-new, .reel-video-in-sequence') ?? reel;
}

function scrollReelIntoView(reel: HTMLElement, behavior: ScrollBehavior): boolean {
  const slot = getReelSnapSlot(reel);
  const container = findShortsScrollContainer(slot);
  if (container && container.scrollHeight > container.clientHeight + 20) {
    const cRect = container.getBoundingClientRect();
    const sRect = slot.getBoundingClientRect();
    if (sRect.height > 0 && cRect.height > 0) {
      const targetTop = Math.max(0, Math.round(container.scrollTop + (sRect.top - cRect.top)));
      try {
        container.scrollTo({ top: targetTop, behavior });
      } catch {
        container.scrollTop = targetTop;
      }
      return true;
    }
  }
  try {
    slot.scrollIntoView({ behavior, block: 'start' });
    return true;
  } catch {
    slot.scrollIntoView();
    return true;
  }
}

function stopActiveShortStepSession(notifyFound?: boolean): void {
  const session = activeShortStepSession;
  if (!session) return;
  activeShortStepSession = null;
  document.documentElement.removeAttribute('data-ytai-shorts-stepping');
  if (session.timer !== null) {
    window.clearTimeout(session.timer);
    session.timer = null;
  }
  session.cleanupUserListeners();
  for (const [video, prevMuted] of session.savedMuteStates) {
    try {
      const hostReel = video.closest<HTMLElement>('ytd-reel-video-renderer');
      if (hostReel?.getAttribute('data-ytai-masked') === 'true') continue;
      video.muted = prevMuted;
    } catch {
      // Ignore detached video element
    }
  }
  session.savedMuteStates.clear();
  if (typeof notifyFound === 'boolean') {
    postToIsolated({
      channel: MAIN_WORLD_CHANNEL,
      type: 'SHORTS_NAVIGATE_DONE',
      videoId: session.targetVideoId,
      found: notifyFound,
    });
  }
}

function clickNativeShortsNavButton(direction: 'prev' | 'next'): boolean {
  const selectors =
    direction === 'prev'
      ? [
          '#navigation-button-up button',
          '#navigation-button-up yt-button-shape button',
          'ytd-shorts .navigation-button-up button',
        ]
      : [
          '#navigation-button-down button',
          '#navigation-button-down yt-button-shape button',
          'ytd-shorts .navigation-button-down button',
        ];
  for (const sel of selectors) {
    const btn = document.querySelector<HTMLButtonElement>(sel);
    if (!btn || btn.disabled || btn.getAttribute('aria-disabled') === 'true') continue;
    const rect = btn.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    btn.click();
    return true;
  }
  return false;
}

function getOrderedShortsReels(): HTMLElement[] {
  const allReels = [...document.querySelectorAll<HTMLElement>('ytd-reel-video-renderer')];
  const visibleReels = allReels.filter(
    (r) => !r.hasAttribute('hidden') && r.getBoundingClientRect().height > 0
  );
  return visibleReels.length > 0 ? visibleReels : allReels;
}

function advanceOneShortInFeed(direction: 'prev' | 'next'): boolean {
  // 1. Prefer YouTube's own visible Next/Previous Shorts navigation button (preserves native reel state)
  if (clickNativeShortsNavButton(direction)) {
    return true;
  }

  // 2. Scroll `#shorts-container` directly to the immediately adjacent reel slot (never overshooting!)
  const reels = getOrderedShortsReels();
  const activeIdx = reels.findIndex((r) => r.hasAttribute('is-active'));
  if (activeIdx !== -1) {
    const nextIdx = activeIdx + (direction === 'next' ? 1 : -1);
    if (nextIdx >= 0 && nextIdx < reels.length) {
      return scrollReelIntoView(reels[nextIdx], 'auto');
    }
  }

  // 3. Fallback: scroll container by one viewport height & dispatch ArrowDown/ArrowUp to <ytd-shorts>
  const container = findShortsScrollContainer(reels[0] ?? null);
  if (container && container.scrollHeight > container.clientHeight + 20) {
    const delta = (direction === 'next' ? 1 : -1) * Math.max(container.clientHeight, 600);
    try {
      container.scrollBy({ top: delta, behavior: 'auto' });
    } catch {
      container.scrollTop += delta;
    }
  }
  const keyTarget = document.querySelector('ytd-shorts') ?? document.body;
  try {
    keyTarget.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: direction === 'next' ? 'ArrowDown' : 'ArrowUp',
        code: direction === 'next' ? 'ArrowDown' : 'ArrowUp',
        keyCode: direction === 'next' ? 40 : 38,
        which: direction === 'next' ? 40 : 38,
        bubbles: true,
        cancelable: true,
      })
    );
  } catch {
    // Ignore key dispatch errors
  }
  return true;
}

function isReelActiveOrSnapped(reel: HTMLElement): boolean {
  if (reel.hasAttribute('is-active')) return true;
  const slot = getReelSnapSlot(reel);
  const container = findShortsScrollContainer(slot);
  if (!container) return false;
  const cRect = container.getBoundingClientRect();
  const sRect = slot.getBoundingClientRect();
  if (cRect.height <= 0 || sRect.height <= 0) return false;
  return Math.abs(sRect.top - cRect.top) <= Math.max(48, cRect.height * 0.15);
}

/**
 * Navigates to a highlighted Short strictly INSIDE YouTube's existing `#shorts-container` reel list
 * without ever firing `yt-navigate` or `window.location.assign`, so YouTube's original Shorts
 * feed order, scroll history, and continuation sequence are never replaced or reset.
 */
function navigateToShort(videoId: string, direction: 'prev' | 'next' = 'next'): void {
  if (!VALID_YT_VIDEO_ID_RE.test(videoId)) return;
  stopActiveShortStepSession();
  syncShortsReelAttributes();

  const savedMuteStates = new Map<HTMLVideoElement, boolean>();
  let mutedForStepping = false;
  const ensureSteppingMuted = () => {
    if (mutedForStepping) return;
    mutedForStepping = true;
    document.documentElement.setAttribute('data-ytai-shorts-stepping', 'true');
    const shortsVideos = document.querySelectorAll<HTMLVideoElement>(
      '#shorts-player video, ytd-shorts video.html5-main-video'
    );
    for (const v of shortsVideos) {
      savedMuteStates.set(v, v.muted);
      v.muted = true;
    }
  };

  const onUserInterrupt = (event: Event) => {
    if (!event.isTrusted) return;
    const target = event.target;
    if (target instanceof Element && target.closest('[data-ytai-role="shorts-highlight-queue"]')) {
      return;
    }
    stopActiveShortStepSession(false);
  };
  window.addEventListener('wheel', onUserInterrupt, { capture: true, passive: true });
  window.addEventListener('touchstart', onUserInterrupt, { capture: true, passive: true });
  window.addEventListener('keydown', onUserInterrupt, { capture: true });

  const session = {
    targetVideoId: videoId,
    timer: null as number | null,
    savedMuteStates,
    cleanupUserListeners: () => {
      window.removeEventListener('wheel', onUserInterrupt, true);
      window.removeEventListener('touchstart', onUserInterrupt, true);
      window.removeEventListener('keydown', onUserInterrupt, true);
    },
  };
  activeShortStepSession = session;

  const MAX_STEP_HOPS = 25;
  let hops = 0;
  let triedDirectScroll = false;
  let directScrollPrevTop: number | null = null;
  let lastProgressKey = '';
  let stagnantCount = 0;

  const stepTick = () => {
    if (activeShortStepSession !== session) return;
    if (!window.location.pathname.startsWith('/shorts')) {
      stopActiveShortStepSession(false);
      return;
    }

    syncShortsReelAttributes();
    const reels = getOrderedShortsReels();
    const activeIdx = reels.findIndex((r) => r.hasAttribute('is-active'));
    const activeReel = activeIdx !== -1 ? reels[activeIdx] : null;
    const activeId = activeReel ? resolveMountedReelVideoId(activeReel) : null;
    const container = findShortsScrollContainer(activeReel ?? reels[0] ?? null);

    // 1. Arrived on target Short!
    if (activeId === videoId) {
      stopActiveShortStepSession(true);
      return;
    }

    const mounted = findMountedShortReel(videoId);
    if (mounted) {
      if (isReelActiveOrSnapped(mounted)) {
        stopActiveShortStepSession(true);
        return;
      }
      if (!triedDirectScroll) {
        triedDirectScroll = true;
        directScrollPrevTop = container ? Math.round(container.scrollTop) : null;
        const mountedIdx = reels.indexOf(mounted);
        const reelDistance =
          mountedIdx !== -1 && activeIdx !== -1 ? Math.abs(mountedIdx - activeIdx) : 1;
        scrollReelIntoView(mounted, reelDistance <= 2 ? 'smooth' : 'auto');
        session.timer = window.setTimeout(stepTick, reelDistance <= 2 ? 420 : 240);
        return;
      }
      // If direct smooth scroll is still visibly progressing, let it finish before stepping
      if (
        directScrollPrevTop !== null &&
        container &&
        Math.abs(Math.round(container.scrollTop) - directScrollPrevTop) > 20
      ) {
        directScrollPrevTop = Math.round(container.scrollTop);
        session.timer = window.setTimeout(stepTick, 240);
        return;
      }
      // Direct scroll was ignored/stalled — step 1 reel toward the mounted target via native YouTube controls
      if (hops >= MAX_STEP_HOPS) {
        stopActiveShortStepSession(false);
        return;
      }
      hops++;
      ensureSteppingMuted();
      const mountedIdx = reels.indexOf(mounted);
      const stepDir: 'prev' | 'next' =
        mountedIdx !== -1 && activeIdx !== -1
          ? mountedIdx > activeIdx
            ? 'next'
            : 'prev'
          : direction;
      advanceOneShortInFeed(stepDir);
      session.timer = window.setTimeout(stepTick, 280);
      return;
    }

    // 2. Target Short is not hydrated in DOM yet — step 1 reel at a time inside the original feed
    //    so YouTube hydrates each upcoming reel in exact sequence order without overshooting!
    if (hops >= MAX_STEP_HOPS) {
      stopActiveShortStepSession(false);
      return;
    }
    hops++;

    const progressKey = `${activeIdx}:${activeId ?? ''}:${Math.round(container?.scrollTop ?? 0)}:${reels.length}`;
    if (progressKey === lastProgressKey) {
      stagnantCount++;
      if (stagnantCount >= 5) {
        stopActiveShortStepSession(false);
        return;
      }
    } else {
      lastProgressKey = progressKey;
      stagnantCount = 0;
    }

    ensureSteppingMuted();
    advanceOneShortInFeed(direction);
    session.timer = window.setTimeout(stepTick, 280);
  };

  stepTick();
}

function inspectPlayerResponse(resp: unknown): void {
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
      false,
      description,
      tags,
      category,
      isLive,
      isAgeRestricted
    );
  }
  const rawTracks = pr.captions?.playerCaptionsTracklistRenderer?.captionTracks;
  if (!videoId || !Array.isArray(rawTracks) || rawTracks.length === 0) return;

  const tracks = normalizeTracks(rawTracks);
  if (tracks.length === 0) return;

  tracksByVideoId.set(videoId, tracks);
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

const VALID_YT_VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const SKIP_POLYMER_REEL_KEY_RE =
  /watchEndpoint|pivot|sound|audio|remix|suggested|related|channel|avatar|comment|subscribe|share|playlist/i;

function findAuthoritativeReelVideoId(root: unknown, maxDepth = 5): string | undefined {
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

function readPolymerReelInfo(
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
      playerData?: PolymerReelData;
      inst?: { data?: PolymerReelData };
      controllerProxy?: { data?: PolymerReelData };
    };

    let videoId: string | undefined;
    if (typeof anyEl.reelWatchEndpoint?.videoId === 'string' && VALID_YT_VIDEO_ID_RE.test(anyEl.reelWatchEndpoint.videoId)) {
      videoId = anyEl.reelWatchEndpoint.videoId;
    } else if (typeof anyEl.videoId === 'string' && VALID_YT_VIDEO_ID_RE.test(anyEl.videoId)) {
      videoId = anyEl.videoId;
    }

    // Strictly inspect ONLY properties owned by THIS reel element — NEVER `__dataHost`
    // (which points to the parent `<ytd-shorts>` container and holds the PREVIOUS active Short's ID!).
    const sources = [
      anyEl.data,
      anyEl.__data?.data,
      anyEl.__data,
      anyEl.inst?.data,
      anyEl.controllerProxy?.data,
    ].filter((s): s is PolymerReelData => Boolean(s && typeof s === 'object'));

    let title = '';
    let channelName = '';
    let description = '';
    let tags: string[] = [];
    let isAd = false;

    for (const src of sources) {
      if (!videoId) {
        videoId = findAuthoritativeReelVideoId(src);
      }

      const overlay = src.reelWatchEndpoint?.overlay?.reelPlayerOverlayRenderer;
      if (src.isAd || src.adSlotRenderer || overlay?.adBadge || hasShortsAdMarker(src)) {
        isAd = true;
      }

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
          src.playerResponse?.videoDetails?.title ||
          src.videoDetails?.title ||
          overlayTitle
        ).trim();
      }
      if (!channelName) {
        channelName = (
          src.playerResponse?.videoDetails?.author ||
          src.videoDetails?.author ||
          overlayChan
        ).trim();
      }
      if (!description) {
        const rawDesc = (
          src.playerResponse?.videoDetails?.shortDescription ||
          src.videoDetails?.shortDescription ||
          ''
        ).trim();
        if (rawDesc) {
          description = rawDesc.length > 2500 ? rawDesc.slice(0, 2500) : rawDesc;
        }
      }
      if (tags.length === 0) {
        const rawKw = src.playerResponse?.videoDetails?.keywords ?? src.videoDetails?.keywords;
        if (Array.isArray(rawKw) && rawKw.length > 0) {
          tags = rawKw
            .filter((k): k is string => typeof k === 'string' && Boolean(k.trim()))
            .map((k) => k.trim())
            .slice(0, 40);
        }
      }
    }

    if (!isAd) {
      const overlayEl = reelEl.querySelector<
        HTMLElement & { data?: unknown; __data?: { data?: unknown } }
      >('ytd-reel-player-overlay-renderer, reel-player-overlay-renderer');
      if (overlayEl && !overlayEl.closest('#shorts-player')) {
        if (
          overlayEl.hasAttribute('is-ad') ||
          hasShortsAdMarker(overlayEl.data) ||
          hasShortsAdMarker(overlayEl.__data?.data ?? overlayEl.__data)
        ) {
          isAd = true;
        }
      }
    }

    if (!videoId && !isAd) return null;
    return { videoId, title, channelName, description, tags, isAd };
  } catch {
    return null;
  }
}

function syncShortsReelAttributes(): void {
  if (!window.location.pathname.startsWith('/shorts')) return;
  const reels = [...document.querySelectorAll<HTMLElement>('ytd-reel-video-renderer')];
  const infos = reels.map((reel) => ({ reel, info: readPolymerReelInfo(reel) }));

  // Count how many distinct reels reported each videoId so a shared/stale Polymer property
  // can NEVER stamp one Short's videoId onto a neighboring Short!
  const idCounts = new Map<string, number>();
  for (const { info } of infos) {
    if (info?.videoId) {
      idCounts.set(info.videoId, (idCounts.get(info.videoId) ?? 0) + 1);
    }
  }

  for (const { reel, info } of infos) {
    if (!info) continue;
    const vid = info.videoId;
    const isDuplicateAcrossReels = Boolean(vid && (idCounts.get(vid) ?? 0) > 1);

    if (vid && !isDuplicateAcrossReels) {
      if (reel.getAttribute('data-ytai-reel-vid') !== vid) {
        reel.setAttribute('data-ytai-reel-vid', vid);
      }
    } else if (isDuplicateAcrossReels) {
      // Only preserve an existing stamp on the reel that already uniquely held it; never copy it to another reel
      if (reel.getAttribute('data-ytai-reel-vid') !== vid) {
        // Leave unstamped so isolated script won't mistake this reel for its neighbor
      }
    }

    if (info.isAd) {
      if (reel.getAttribute('data-ytai-reel-ad') !== 'true') {
        reel.setAttribute('data-ytai-reel-ad', 'true');
      }
    } else if (reel.hasAttribute('data-ytai-reel-ad')) {
      reel.removeAttribute('data-ytai-reel-ad');
    }
    if (
      vid &&
      !isDuplicateAcrossReels &&
      (info.title || info.channelName || info.description || info.tags.length > 0 || info.isAd)
    ) {
      emitShortsVideoMeta(vid, info.title, info.channelName, info.isAd, info.description, info.tags);
    }
  }
  probeShortsContainerSequence();
}

let shortsSyncScheduled = false;
function scheduleShortsReelSync(): void {
  if (shortsSyncScheduled || !window.location.pathname.startsWith('/shorts')) return;
  shortsSyncScheduled = true;
  window.requestAnimationFrame(() => {
    shortsSyncScheduled = false;
    syncShortsReelAttributes();
  });
}

function controlShortsPlayer(action: 'pause' | 'play'): void {
  syncShortsReelAttributes();
  // Guard against stale async 'pause' messages arriving milliseconds after the user
  // already scrolled away from a blocked Short onto a clean unmasked Short!
  if (action === 'pause') {
    const sharedPlayer = document.getElementById('shorts-player');
    const playerReel = sharedPlayer?.closest<HTMLElement>('ytd-reel-video-renderer');
    if (playerReel && playerReel.getAttribute('data-ytai-masked') !== 'true') {
      const prRect = playerReel.getBoundingClientRect();
      if (prRect.height === 0 || prRect.bottom > 0) {
        return;
      }
    }
    const activeReel = document.querySelector<HTMLElement>('ytd-reel-video-renderer[is-active]');
    if (activeReel) {
      if (activeReel.getAttribute('data-ytai-masked') !== 'true') {
        return;
      }
      // If the masked active reel has already scrolled more than halfway off-screen,
      // don't pause the incoming Short while YouTube finishes scroll-snap!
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
  const candidates = [
    document.getElementById('shorts-player'),
    document.querySelector('ytd-shorts #shorts-player'),
    document.querySelector('ytd-reel-video-renderer[is-active] #shorts-player'),
  ];
  for (const el of candidates) {
    if (!el) continue;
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
    '#shorts-player video, ytd-shorts video.html5-main-video, ytd-reel-video-renderer[is-active] video'
  );
  for (const v of videos) {
    try {
      if (action === 'pause') {
        v.pause();
      } else {
        void v.play().catch(() => {});
      }
    } catch {
      // Ignore
    }
  }
}

function probeGlobalPlayer(): void {
  bridgeInnertubeConfig();
  const win = window as unknown as {
    ytInitialPlayerResponse?: unknown;
    ytInitialData?: unknown;
    ytplayer?: { config?: { args?: { raw_player_response?: unknown } } };
  };
  if (win.ytInitialData) {
    inspectNextData(win.ytInitialData);
    if (!hasSpaNavigated && window.location.pathname.startsWith('/shorts')) {
      inspectReelWatchSequenceResponse(win.ytInitialData);
    }
  }
  const watchFlexy = document.querySelector('ytd-watch-flexy') as
    | (HTMLElement & { data?: unknown; playerData?: unknown })
    | null;
  if (watchFlexy?.data) {
    inspectNextData(watchFlexy.data);
  }
  if (watchFlexy?.playerData) {
    inspectPlayerResponse(watchFlexy.playerData);
  }
  if (win.ytInitialPlayerResponse) {
    inspectPlayerResponse(win.ytInitialPlayerResponse);
  }
  if (win.ytplayer?.config?.args?.raw_player_response) {
    inspectPlayerResponse(win.ytplayer.config.args.raw_player_response);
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

// 1. Observe fetch('/youtubei/v1/player', '/youtubei/v1/next', '/api/timedtext') non-invasively
const originalFetch = window.fetch.bind(window);
window.fetch = async function ytaiFetch(...args: Parameters<typeof fetch>): Promise<Response> {
  const response = await originalFetch(...args);
  try {
    const reqUrl =
      typeof args[0] === 'string'
        ? args[0]
        : args[0] instanceof Request
          ? args[0].url
          : String(args[0]);

    if (reqUrl.includes('/youtubei/v1/player')) {
      void response
        .clone()
        .json()
        .then((json) => inspectPlayerResponse(json))
        .catch(() => {});
    } else if (reqUrl.includes('/youtubei/v1/reel/reel_item_watch')) {
      void response
        .clone()
        .json()
        .then((json) => inspectReelItemWatchResponse(json))
        .catch(() => {});
    } else if (reqUrl.includes('/youtubei/v1/reel/reel_watch_sequence')) {
      void response
        .clone()
        .json()
        .then((json) => inspectReelWatchSequenceResponse(json))
        .catch(() => {});
    } else if (reqUrl.includes('/youtubei/v1/next')) {
      void response
        .clone()
        .json()
        .then((json) => {
          inspectNextData(json);
          const curId = getCurrentWatchVideoId();
          if (curId && !payloadByVideoId.has(curId) && !cuesByVideoId.has(curId)) {
            void resolveCaptionsForVideo(curId);
          }
        })
        .catch(() => {});
    } else if (reqUrl.includes('/youtubei/v1/search') || reqUrl.includes('/youtubei/v1/browse')) {
      void response
        .clone()
        .json()
        .then((json) => {
          ingestCardMusicData(json);
          if (window.location.pathname.startsWith('/shorts')) {
            inspectReelWatchSequenceResponse(json);
          }
        })
        .catch(() => {});
    } else if (reqUrl.includes('/api/timedtext')) {
      const videoId = extractVideoIdFromTimedtextUrl(reqUrl);
      void response
        .clone()
        .text()
        .then((text) => handleTimedtextBody(videoId, text))
        .catch(() => {});
    }
  } catch {
    // Never interfere with YouTube's own requests
  }
  return response;
};

// 2. Observe XMLHttpRequest('/youtubei/v1/player', '/youtubei/v1/next', '/api/timedtext')
const origOpen = XMLHttpRequest.prototype.open;
const origSend = XMLHttpRequest.prototype.send;

XMLHttpRequest.prototype.open = function ytaiOpen(
  method: string,
  url: string | URL,
  ...rest: unknown[]
) {
  (this as XMLHttpRequest & { __ytaiUrl?: string }).__ytaiUrl = String(url);
  return (origOpen as (...a: unknown[]) => unknown).apply(this, [method, url, ...rest]);
};

XMLHttpRequest.prototype.send = function ytaiSend(body?: Document | XMLHttpRequestBodyInit | null) {
  const url = (this as XMLHttpRequest & { __ytaiUrl?: string }).__ytaiUrl ?? '';
  if (
    url.includes('/youtubei/v1/player') ||
    url.includes('/youtubei/v1/reel/reel_item_watch') ||
    url.includes('/youtubei/v1/reel/reel_watch_sequence') ||
    url.includes('/youtubei/v1/next') ||
    url.includes('/youtubei/v1/search') ||
    url.includes('/youtubei/v1/browse') ||
    url.includes('/api/timedtext')
  ) {
    this.addEventListener('load', () => {
      try {
        if (typeof this.responseText !== 'string' || !this.responseText) return;
        if (url.includes('/api/timedtext')) {
          handleTimedtextBody(extractVideoIdFromTimedtextUrl(url), this.responseText);
        } else if (url.includes('/youtubei/v1/reel/reel_item_watch') && this.responseText.startsWith('{')) {
          inspectReelItemWatchResponse(JSON.parse(this.responseText));
        } else if (url.includes('/youtubei/v1/reel/reel_watch_sequence') && this.responseText.startsWith('{')) {
          inspectReelWatchSequenceResponse(JSON.parse(this.responseText));
        } else if (url.includes('/youtubei/v1/player') && this.responseText.startsWith('{')) {
          inspectPlayerResponse(JSON.parse(this.responseText));
        } else if (url.includes('/youtubei/v1/next') && this.responseText.startsWith('{')) {
          inspectNextData(JSON.parse(this.responseText));
        } else if (
          (url.includes('/youtubei/v1/search') || url.includes('/youtubei/v1/browse')) &&
          this.responseText.startsWith('{')
        ) {
          const parsed = JSON.parse(this.responseText);
          ingestCardMusicData(parsed);
          if (window.location.pathname.startsWith('/shorts')) {
            inspectReelWatchSequenceResponse(parsed);
          }
        }
      } catch {
        // Ignore parse errors
      }
    });
  }
  return origSend.call(this, body as Parameters<typeof origSend>[0]);
};

// 3. Respond to on-demand caption & Shorts player control requests from Isolated content script
window.addEventListener('message', (event: MessageEvent) => {
  if (event.source !== window || event.origin !== window.location.origin) return;
  const data = event.data as Partial<MainWorldRequestPayload> | null;
  if (!data || data.channel !== MAIN_WORLD_CHANNEL) return;
  if (data.type === 'REQUEST_WATCH_CAPTIONS' && data.videoId) {
    void resolveCaptionsForVideo(data.videoId);
  } else if (data.type === 'SHORTS_PLAYER_CONTROL' && (data.action === 'pause' || data.action === 'play')) {
    controlShortsPlayer(data.action);
  } else if (data.type === 'SHORTS_NAVIGATE_TO_VIDEO' && data.videoId) {
    navigateToShort(data.videoId, data.direction === 'prev' ? 'prev' : 'next');
  }
});

// 4. Probe initial globals, sync Shorts Polymer reel IDs, and handle SPA navigation events
document.addEventListener('DOMContentLoaded', () => {
  probeGlobalPlayer();
  syncShortsReelAttributes();
});
window.addEventListener('yt-navigate-start', () => {
  hasSpaNavigated = true;
  stopActiveShortStepSession();
  scheduleCardMusicSync();
});
window.addEventListener('popstate', () => {
  syncCardMusicAttributes();
  setTimeout(() => {
    syncCardMusicAttributes();
  }, 150);
});
function inspectYouTubeNavigationEvent(event: Event): void {
  if (!window.location.pathname.startsWith('/shorts')) return;
  const detail = (event as CustomEvent<{ response?: unknown; pageData?: { response?: unknown; playerResponse?: unknown } }>).detail;
  if (!detail || typeof detail !== 'object') return;
  if (detail.response) {
    inspectReelItemWatchResponse(detail.response);
    inspectReelWatchSequenceResponse(detail.response);
  }
  if (detail.pageData?.playerResponse) {
    inspectPlayerResponse(detail.pageData.playerResponse);
  }
  if (detail.pageData?.response) {
    inspectReelItemWatchResponse(detail.pageData.response);
    inspectReelWatchSequenceResponse(detail.pageData.response);
  }
}

window.addEventListener('yt-navigate-finish', (event) => {
  if (!window.location.pathname.startsWith('/shorts')) {
    lastPostedSequenceSig = '';
  } else {
    inspectYouTubeNavigationEvent(event);
  }
  probeGlobalPlayer();
  syncShortsReelAttributes();
  syncCardMusicAttributes();
  setTimeout(() => {
    probeGlobalPlayer();
    syncShortsReelAttributes();
    syncCardMusicAttributes();
  }, 600);
});
window.addEventListener('yt-page-data-updated', (event) => {
  inspectYouTubeNavigationEvent(event);
  probeGlobalPlayer();
  syncShortsReelAttributes();
  syncCardMusicAttributes();
});

if (typeof MutationObserver !== 'undefined') {
  const shortsAttrObserver = new MutationObserver(() => {
    if (window.location.pathname.startsWith('/shorts')) {
      // Sync synchronously (0ms) on DOM/is-active mutations so recycled reels never keep a stale ID for a frame
      syncShortsReelAttributes();
    } else {
      scheduleCardMusicSync();
    }
  });
  const startShortsObserver = () => {
    const root = document.body || document.documentElement;
    if (!root) return;
    shortsAttrObserver.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['is-active', 'is-ad', 'href'],
    });
  };
  if (document.body) {
    startShortsObserver();
  } else {
    document.addEventListener('DOMContentLoaded', startShortsObserver, { once: true });
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener(
    'scroll',
    () => {
      if (window.location.pathname.startsWith('/shorts')) {
        scheduleShortsReelSync();
      } else {
        scheduleCardMusicSync();
      }
    },
    { capture: true, passive: true }
  );
}

probeGlobalPlayer();
syncShortsReelAttributes();
syncCardMusicAttributes();
setTimeout(() => {
  probeGlobalPlayer();
  syncShortsReelAttributes();
  syncCardMusicAttributes();
}, 1000);
