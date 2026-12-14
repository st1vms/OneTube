import {
  appendUniqueChaptersToDescription,
  extractCardInteractionMetaFromYouTubeData,
  extractHashtagsFromText,
  extractMusicVideoIdsFromYouTubeData,
  extractStructuredVideoInfoFromInitialData,
  extractVerifiedMusicCategoryFromInitialData,
  extractYouTubeResponseIdentity,
  mergeStructuredVideoInfo,
  normalizeYouTubeCategoryTag,
  titlesMatchForIdentity,
  verifyYouTubeResponseTarget,
} from '../shared/description-utils';
import {
  MAIN_WORLD_CHANNEL,
  type CardInteractionMetaItem,
  type MainWorldBridgePayload,
  type MainWorldRequestPayload,
  type ShortsSequenceItem,
} from '../shared/messages';
import type { CaptionCue, CaptionTrackInfo, StructuredVideoInfoItem } from '../shared/types';
import {
  findNativeMenuButtonInCard,
  notifyYouTubeFeedbackRequest,
  openNativeCardMenuForElements,
  watchNativeMenuDismissal,
} from './native-menu-anchor';
import { ShortsFeedNavigator } from './shorts-navigator';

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
const cachedVideoMetaPayloads = new Map<
  string,
  Extract<MainWorldBridgePayload, { type: 'SHORTS_VIDEO_META' }>
>();
const cachedShortsSequenceBatches: ShortsSequenceItem[][] = [];
const MAX_CACHED_SEQUENCE_BATCHES = 25;
let lastPostedSequenceSig = '';
let lastShortsSeqProbeAt = 0;
let hasSpaNavigated = false;
const initialPageLocationKey = `${window.location.pathname}${window.location.search}`;

const tracksByVideoId = new Map<string, CaptionTrackInfo[]>();
const payloadByVideoId = new Map<string, { rawPayload: string; format: 'json3' | 'xml' }>();
const cuesByVideoId = new Map<string, CaptionCue[]>();
const transcriptParamsByVideoId = new Map<string, string>();
const inFlightFetchByVideoId = new Set<string>();

let bridgeActivated = false;
let originalFetch: typeof window.fetch = window.fetch.bind(window);

function postToIsolated(payload: MainWorldBridgePayload): void {
  if (!bridgeActivated) return;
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
      if (!cardInteractionMetaByVideoId.has(vid)) {
        const metaMap = extractCardInteractionMetaFromYouTubeData(polymerData, vid);
        if (metaMap.size > 0) {
          rememberAndEmitCardInteractionMeta(metaMap);
        }
      }
    }

    setOrClearMusicAttr(card, 'data-ytai-music', isVerifiedMusic ? vid : null);
  }
}

const MAX_TRACKED_CARD_INTERACTION_META = 2000;
const cardInteractionMetaByVideoId = new Map<string, CardInteractionMetaItem>();
const postedCardInteractionSigByVideoId = new Map<string, string>();

function rememberAndEmitCardInteractionMeta(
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
    const prev = cardInteractionMetaByVideoId.get(videoId);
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
      cardInteractionMetaByVideoId.size >= MAX_TRACKED_CARD_INTERACTION_META &&
      !cardInteractionMetaByVideoId.has(videoId)
    ) {
      const oldest = cardInteractionMetaByVideoId.keys().next().value;
      if (oldest) {
        cardInteractionMetaByVideoId.delete(oldest);
        postedCardInteractionSigByVideoId.delete(oldest);
      }
    }
    cardInteractionMetaByVideoId.set(videoId, merged);
    const sig = `${merged.channelUrl ?? ''}|${merged.animatedPreviewUrl ?? ''}|${merged.descriptionSnippet ?? ''}|${merged.isLive ? '1' : '0'}|${merged.isAgeRestricted ? '1' : '0'}`;
    if (postedCardInteractionSigByVideoId.get(videoId) !== sig) {
      postedCardInteractionSigByVideoId.set(videoId, sig);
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

function openNativeCardMenu(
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
  const interactionMeta = extractCardInteractionMetaFromYouTubeData(data);
  if (interactionMeta.size > 0) {
    rememberAndEmitCardInteractionMeta(interactionMeta);
  }
}

function inspectNextData(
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
    transcriptParamsByVideoId.set(videoId, params);
  }

  // Extract verified Content-ID Music attribution (e.g. when upload category was "People & Blogs")
  // PLUS non-music structured video info (Game, Movie/Show, Podcast, Course, Location, Chapters,
  // superTitle hashtags) directly from in-page ytInitialData / /youtubei/v1/next with zero extra requests!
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

  const endpoint = `https://www.youtube.com/youtubei/v1/get_transcript?key=${encodeURIComponent(apiKey)}&prettyPrint=false`;
  // Prefer cookieless first; only fall back to session cookies for the actively watched video.
  for (const credentials of ['omit', 'include'] as const) {
    try {
      const res = await originalFetch(endpoint, {
        method: 'POST',
        credentials,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ context, params }),
      });
      if (!res.ok) continue;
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
      // Try next credentials mode
    }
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
      // Prefer cookieless first; only fall back to session cookies on active /watch if needed.
      for (const credentials of ['omit', 'include'] as const) {
        try {
          const res = await originalFetch(url, { credentials });
          if (!res.ok) continue;
          const text = (await res.text()).trim();
          if (text.startsWith('{') || text.startsWith('<')) {
            handleTimedtextBody(videoId, text);
            return true;
          }
        } catch {
          // Try next credentials mode or candidate
        }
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

const MAX_AUTHORITATIVE_SHORTS_IDS = 600;
const authoritativeOrganicVideoIds = new Set<string>();
const authoritativeAdVideoIds = new Set<string>();

function recordAuthoritativeShortsAdStatus(videoId: string, isAd: boolean): void {
  if (!videoId || !VALID_YT_VIDEO_ID_RE.test(videoId)) return;
  if (isAd) {
    authoritativeOrganicVideoIds.delete(videoId);
    if (
      authoritativeAdVideoIds.size >= MAX_AUTHORITATIVE_SHORTS_IDS &&
      !authoritativeAdVideoIds.has(videoId)
    ) {
      const oldest = authoritativeAdVideoIds.values().next().value;
      if (oldest) authoritativeAdVideoIds.delete(oldest);
    }
    authoritativeAdVideoIds.add(videoId);
  } else {
    authoritativeAdVideoIds.delete(videoId);
    if (
      authoritativeOrganicVideoIds.size >= MAX_AUTHORITATIVE_SHORTS_IDS &&
      !authoritativeOrganicVideoIds.has(videoId)
    ) {
      const oldest = authoritativeOrganicVideoIds.values().next().value;
      if (oldest) authoritativeOrganicVideoIds.delete(oldest);
    }
    authoritativeOrganicVideoIds.add(videoId);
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

function emitShortsVideoMeta(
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
  const cleanStructured = Array.isArray(structuredInfo) ? structuredInfo.filter((s) => Boolean(s?.label)) : [];
  const prevCached = cachedVideoMetaPayloads.get(videoId);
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
  if (postedMetaSignatures.get(videoId) === sig) return;
  if (postedMetaSignatures.size > 400) {
    const oldest = postedMetaSignatures.keys().next().value;
    if (oldest) postedMetaSignatures.delete(oldest);
  }
  postedMetaSignatures.set(videoId, sig);
  if (cachedVideoMetaPayloads.size >= 400 && !cachedVideoMetaPayloads.has(videoId)) {
    const oldest = cachedVideoMetaPayloads.keys().next().value;
    if (oldest) cachedVideoMetaPayloads.delete(oldest);
  }
  cachedVideoMetaPayloads.set(videoId, mergedPayload);
  postToIsolated(mergedPayload);
}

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

function inspectReelItemWatchResponse(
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
  // Verify `resp`'s own non-playerResponse identity (structuredDescriptionContentRenderer title,
  // overlay header/metapanel/menu video_id, currentVideoEndpoint) matches `pr` BEFORE extracting
  // overlay or structured Game/Video Info. When `obj.playerResponse` is absent (e.g. Shorts
  // `yt-navigate-finish` / `yt-page-data-updated` `detail.response` or `unserializedPrefetchData`),
  // require positive corroboration so a stale previous Short's Game NEVER leaks onto a new Short!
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

function extractShortsSequenceItemsFromData(root: unknown): ShortsSequenceItem[] {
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

    // Modern YouTube embeds full `playerResponse` + `reelItemWatchResponse` (including attached
    // Game / Movie / Location structured info!) directly in `unserializedPrefetchData` on the
    // next 1–3 prefetched entries of `reel_watch_sequence`, skipping a separate `reel_item_watch`!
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
    // Only trust prefetched playerResponse when its videoId matches `vid` (never cross-contaminate!)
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
  const cloned = items.map((it) => ({ ...it }));
  if (cachedShortsSequenceBatches.length >= MAX_CACHED_SEQUENCE_BATCHES) {
    cachedShortsSequenceBatches.shift();
  }
  cachedShortsSequenceBatches.push(cloned);
  postToIsolated({
    channel: MAIN_WORLD_CHANNEL,
    type: 'SHORTS_SEQUENCE_ITEMS',
    items: cloned,
  });
}

function replayCachedBridgeStateToIsolated(): void {
  lastBridgedInnertubeSig = '';
  bridgeInnertubeConfig();

  for (const metaPayload of cachedVideoMetaPayloads.values()) {
    postToIsolated(metaPayload);
  }
  if (cardInteractionMetaByVideoId.size > 0) {
    postToIsolated({
      channel: MAIN_WORLD_CHANNEL,
      type: 'CARD_INTERACTION_META',
      items: [...cardInteractionMetaByVideoId.values()],
    });
  }
  for (const [videoId, tracks] of tracksByVideoId) {
    postToIsolated({
      channel: MAIN_WORLD_CHANNEL,
      type: 'CAPTION_TRACKS',
      videoId,
      tracks,
    });
  }
  for (const [videoId, payload] of payloadByVideoId) {
    postToIsolated({
      channel: MAIN_WORLD_CHANNEL,
      type: 'CAPTION_PAYLOAD',
      videoId,
      rawPayload: payload.rawPayload,
      format: payload.format,
    });
  }
  for (const [videoId, cues] of cuesByVideoId) {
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
    for (const batch of cachedShortsSequenceBatches) {
      if (batch.length > 0) {
        postToIsolated({
          channel: MAIN_WORLD_CHANNEL,
          type: 'SHORTS_SEQUENCE_ITEMS',
          items: batch,
        });
      }
    }
    lastPostedSequenceSig = '';
    probeGlobalPlayer();
    syncShortsReelAttributes();
    probeShortsContainerSequence(true);
  } else {
    probeGlobalPlayer();
    syncCardMusicAttributes();
  }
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

const shortsFeedNavigator = new ShortsFeedNavigator({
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

function stopActiveShortStepSession(notifyFound?: boolean): void {
  shortsFeedNavigator.stop(notifyFound);
}

function navigateToShort(
  videoId: string,
  direction: 'prev' | 'next' = 'next',
  options?: { expectedHops?: number; beyondTargetIds?: string[] }
): void {
  shortsFeedNavigator.navigateTo(videoId, direction, options);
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
const SHORTS_PRIMARY_REEL_SELECTOR =
  'ytd-reel-video-renderer, ytd-reel-video-renderer-cow, ytd-reel-video-ad-renderer';
const SHORTS_RENDERER_SELECTOR =
  'ytd-reel-video-renderer, ytd-reel-video-renderer-cow, ytd-reel-video-ad-renderer, .reel-video-in-sequence-new > ytd-ad-slot-renderer, .reel-video-in-sequence > ytd-ad-slot-renderer, #shorts-inner-container > ytd-ad-slot-renderer';
const ACTIVE_SHORTS_RENDERER_SELECTOR =
  'ytd-reel-video-renderer[is-active], ytd-reel-video-renderer-cow[is-active], ytd-reel-video-ad-renderer[is-active], .reel-video-in-sequence-new > ytd-ad-slot-renderer[is-active], .reel-video-in-sequence > ytd-ad-slot-renderer[is-active]';
const MAIN_WORLD_YTAI_OWN_ROLES_SELECTOR =
  '[data-ytai-role="mask-overlay"], [data-ytai-role="revealed-shorts-frame"], [data-ytai-role="rehide-chip"], [data-ytai-role="revealed-filter-pills"], [data-ytai-role="highlighted-shorts-frame"], [data-ytai-role="highlighted-shorts-pills"], [data-ytai-role="shorts-highlight-queue"], [data-ytai-role="tag-tooltip"]';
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

    // Strictly inspect ONLY properties owned by THIS reel element — NEVER `__dataHost`
    // (which points to the parent `<ytd-shorts>` container and holds the PREVIOUS active Short's ID!).
    // Separate primary payload objects (`data`, `__data.data`) from secondary/internal Polymer bags
    // (`__data`, `tempData`, controller proxies) so recycled COW reels (`cowCount === 1`) never bleed
    // unstamped stale ad properties from a previous Sponsored Short onto a newly loaded organic Short.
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
      // Skip stale Polymer layers belonging to a different recycled Short!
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
      const isConfirmedOrganic = Boolean(videoId && authoritativeOrganicVideoIds.has(videoId));
      // Do not trust unstamped secondary internal bags (`anyEl.__data`, `tempData`) for `isAd`
      // once a primary source already resolved a `videoId`, preventing recycled-reel ad bleed.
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
      if (!isAd && !(videoId && authoritativeOrganicVideoIds.has(videoId))) {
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

    if (videoId && authoritativeOrganicVideoIds.has(videoId)) {
      isAd = false;
    }

    if (!isAd && !(videoId && authoritativeOrganicVideoIds.has(videoId))) {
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

function syncShortsReelAttributes(): void {
  if (!window.location.pathname.startsWith('/shorts')) return;
  const reels = [...document.querySelectorAll<HTMLElement>(SHORTS_RENDERER_SELECTOR)].filter((el) => {
    if (el.tagName.toLowerCase() !== 'ytd-ad-slot-renderer') return true;
    const slot = el.closest<HTMLElement>('.reel-video-in-sequence-new, .reel-video-in-sequence');
    return !slot || slot.querySelector(SHORTS_PRIMARY_REEL_SELECTOR) === null;
  });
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
    } else if (isDuplicateAcrossReels) {
      // Only preserve an existing stamp on the reel that already uniquely held it; never copy it to another reel
      if (reel.getAttribute('data-ytai-reel-vid') !== vid) {
        // Leave unstamped so isolated script won't mistake this reel for its neighbor
      }
    }

    const effectiveIsAd = Boolean(info.isAd && !(vid && authoritativeOrganicVideoIds.has(vid)));
    if (effectiveIsAd) {
      if (reel.getAttribute('data-ytai-reel-ad') !== 'true') {
        reel.setAttribute('data-ytai-reel-ad', 'true');
      }
    } else if (reel.hasAttribute('data-ytai-reel-ad')) {
      reel.removeAttribute('data-ytai-reel-ad');
    }
    // Never let heuristic Polymer DOM sync poison global `metaByVideoId.isAd = true` (the live
    // `data-ytai-reel-ad` attribute on the reel element already conveys Polymer ad state and
    // auto-clears on recycling; global `isAd` metadata is reserved for authoritative API responses).
    const authoritativeIsAd = vid && authoritativeAdVideoIds.has(vid) ? true : undefined;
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

function probeGlobalPlayer(): void {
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
    !hasSpaNavigated && `${window.location.pathname}${window.location.search}` === initialPageLocationKey;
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

function activateMainWorldBridge(): void {
  if (bridgeActivated) return;
  bridgeActivated = true;

  // 1. Observe fetch('/youtubei/v1/player', '/youtubei/v1/next', '/api/timedtext') non-invasively
  originalFetch = window.fetch.bind(window);
  window.fetch = async function ytaiFetch(...args: Parameters<typeof fetch>): Promise<Response> {
    let reqUrl = '';
    try {
      reqUrl =
        typeof args[0] === 'string'
          ? args[0]
          : args[0] instanceof Request
            ? args[0].url
            : String(args[0]);
      if (reqUrl.includes('/youtubei/v1/feedback')) {
        notifyYouTubeFeedbackRequest();
      }
    } catch {
      // Never interfere with YouTube's own requests
    }
    const response = await originalFetch(...args);
    try {
      if (reqUrl.includes('/youtubei/v1/feedback')) {
        void response
          .clone()
          .json()
          .then((json) => notifyYouTubeFeedbackRequest(json))
          .catch(() => {});
      } else if (reqUrl.includes('/youtubei/v1/player')) {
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
    if (url.includes('/youtubei/v1/feedback')) {
      try {
        notifyYouTubeFeedbackRequest();
      } catch {
        // Ignore
      }
    }
    if (
      url.includes('/youtubei/v1/player') ||
      url.includes('/youtubei/v1/reel/reel_item_watch') ||
      url.includes('/youtubei/v1/reel/reel_watch_sequence') ||
      url.includes('/youtubei/v1/next') ||
      url.includes('/youtubei/v1/search') ||
      url.includes('/youtubei/v1/browse') ||
      url.includes('/youtubei/v1/feedback') ||
      url.includes('/api/timedtext')
    ) {
      this.addEventListener('load', () => {
        try {
          if (url.includes('/api/timedtext')) {
            if (
              (this.responseType === '' || this.responseType === 'text') &&
              typeof this.responseText === 'string' &&
              this.responseText
            ) {
              handleTimedtextBody(extractVideoIdFromTimedtextUrl(url), this.responseText);
            }
            return;
          }
          let parsed: unknown = null;
          if (this.responseType === 'json') {
            if (this.response && typeof this.response === 'object') {
              parsed = this.response;
            }
          } else if (
            (this.responseType === '' || this.responseType === 'text') &&
            typeof this.responseText === 'string' &&
            this.responseText.startsWith('{')
          ) {
            parsed = JSON.parse(this.responseText);
          }
          if (!parsed || typeof parsed !== 'object') return;
          if (url.includes('/youtubei/v1/feedback')) {
            notifyYouTubeFeedbackRequest(parsed);
          } else if (url.includes('/youtubei/v1/reel/reel_item_watch')) {
            inspectReelItemWatchResponse(parsed);
          } else if (url.includes('/youtubei/v1/reel/reel_watch_sequence')) {
            inspectReelWatchSequenceResponse(parsed);
          } else if (url.includes('/youtubei/v1/player')) {
            inspectPlayerResponse(parsed);
          } else if (url.includes('/youtubei/v1/next')) {
            inspectNextData(parsed);
          } else if (url.includes('/youtubei/v1/search') || url.includes('/youtubei/v1/browse')) {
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

  // 4. Probe initial globals, sync Shorts Polymer reel IDs, and handle SPA navigation events
  const onDomContentLoaded = () => {
    probeGlobalPlayer();
    syncShortsReelAttributes();
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', onDomContentLoaded, { once: true });
  }
  window.addEventListener('yt-navigate-start', (event) => {
    hasSpaNavigated = true;
    // YouTube fires `yt-navigate-start` on EVERY Short-to-Short scroll transition inside `/shorts/*`!
    // Only cancel an active Prev/Next step session when actually LEAVING the Shorts surface.
    const detail = (
      event as CustomEvent<{
        url?: string;
        endpoint?: { commandMetadata?: { webCommandMetadata?: { url?: string } } };
      }>
    ).detail;
    const nextUrl =
      detail?.url ?? detail?.endpoint?.commandMetadata?.webCommandMetadata?.url ?? '';
    if (nextUrl && !nextUrl.startsWith('/shorts')) {
      cachedShortsSequenceBatches.length = 0;
      lastPostedSequenceSig = '';
      stopActiveShortStepSession(false);
    }
    scheduleCardMusicSync();
  });
  window.addEventListener('popstate', () => {
    syncCardMusicAttributes();
    setTimeout(() => {
      syncCardMusicAttributes();
    }, 150);
  });

  window.addEventListener('yt-navigate-finish', (event) => {
    if (!window.location.pathname.startsWith('/shorts')) {
      cachedShortsSequenceBatches.length = 0;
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
    const SHORTS_MOUNT_MUTATION_SELECTOR =
      '#shorts-container, ytd-shorts, ytd-reel-video-renderer, ytd-reel-video-renderer-cow, ytd-reel-video-ad-renderer';
    const MAX_SYNC_SHORTS_ATTR_PER_FRAME = 3;
    let shortsAttrBurstCount = 0;
    let shortsAttrTrailingPending = false;
    let shortsAttrFlushId: number | null = null;

    const triggerShortsReelSync = (): void => {
      if (shortsAttrBurstCount < MAX_SYNC_SHORTS_ATTR_PER_FRAME) {
        shortsAttrBurstCount++;
        syncShortsReelAttributes();
      } else {
        shortsAttrTrailingPending = true;
      }
      if (shortsAttrFlushId === null) {
        const flush = () => {
          shortsAttrFlushId = null;
          shortsAttrBurstCount = 0;
          const hadTrailing = shortsAttrTrailingPending;
          shortsAttrTrailingPending = false;
          if (hadTrailing && window.location.pathname.startsWith('/shorts')) {
            syncShortsReelAttributes();
          }
        };
        if (typeof window.requestAnimationFrame === 'function') {
          shortsAttrFlushId = window.requestAnimationFrame(flush);
        } else {
          shortsAttrFlushId = window.setTimeout(flush, 16);
        }
      }
    };

    const shortsAttrObserver = new MutationObserver((mutations) => {
      if (window.location.pathname.startsWith('/shorts')) {
        const hasRelevantMutation = mutations.some((m) => {
          const targetEl = m.target instanceof Element ? m.target : m.target.parentElement;
          if (!targetEl) return false;
          if (targetEl.closest(MAIN_WORLD_YTAI_OWN_ROLES_SELECTOR)) {
            return false;
          }
          if (m.type === 'childList') {
            const touched = [...m.addedNodes, ...m.removedNodes];
            if (
              touched.length > 0 &&
              touched.every(
                (n) =>
                  n instanceof Element &&
                  (n.matches(MAIN_WORLD_YTAI_OWN_ROLES_SELECTOR) ||
                    Boolean(n.closest(MAIN_WORLD_YTAI_OWN_ROLES_SELECTOR)))
              )
            ) {
              return false;
            }
            if (targetEl.closest('#shorts-player')) {
              return false;
            }
            if (!targetEl.closest('#shorts-container, ytd-shorts')) {
              return touched.some(
                (n) =>
                  n instanceof Element &&
                  (n.matches(SHORTS_MOUNT_MUTATION_SELECTOR) ||
                    Boolean(n.querySelector(SHORTS_MOUNT_MUTATION_SELECTOR)))
              );
            }
            return true;
          }
          if (m.type === 'attributes') {
            if (targetEl.closest('#shorts-player')) return false;
            if (m.attributeName === 'hidden') {
              return Boolean(
                targetEl.id === 'ads-overlay' ||
                  targetEl.closest(
                    '#ads-overlay, #reel-overlay-container, .reel-video-in-sequence-new, .reel-video-in-sequence, ytd-reel-video-renderer, ytd-reel-video-renderer-cow, ytd-reel-video-ad-renderer, ytd-ad-slot-renderer'
                  )
              );
            }
            if (m.attributeName === 'href') {
              return Boolean(targetEl.closest('#shorts-container, ytd-shorts'));
            }
            return Boolean(
              targetEl.closest('#shorts-container, ytd-shorts') ||
                targetEl.matches(SHORTS_RENDERER_SELECTOR)
            );
          }
          return true;
        });
        if (!hasRelevantMutation) return;
        // Sync synchronously (0ms) on leading edge and coalesce burst mutations to rAF
        triggerShortsReelSync();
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
        attributeFilter: ['is-active', 'is-ad', 'hidden', 'href'],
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
      'click',
      (event: Event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        const nativeHost = target.closest<HTMLElement>('.ytai-shelf-native-host');
        if (!nativeHost) return;
        const slotEl = nativeHost.closest<HTMLElement>('.ytai-shelf-card--native');
        const videoId = slotEl?.getAttribute('data-ytai-video-id');
        if (!slotEl || !videoId) return;
        const sourceCard = nativeHost.firstElementChild instanceof HTMLElement ? nativeHost.firstElementChild : null;
        if (!sourceCard) return;
        const menuBtn = findNativeMenuButtonInCard(sourceCard);
        if (!menuBtn || (target !== menuBtn && !menuBtn.contains(target))) return;

        watchNativeMenuDismissal(sourceCard, {
          cardMeta: {
            videoId,
            channelName: slotEl.getAttribute('data-ytai-channel-name') || undefined,
            channelUrl: slotEl.getAttribute('data-ytai-channel-url') || undefined,
          },
          onDismissed: (dismissEvent) => {
            postToIsolated({
              channel: MAIN_WORLD_CHANNEL,
              type: 'CARD_DISMISSED',
              videoId: dismissEvent.videoId,
              scope: dismissEvent.scope,
              channelName: dismissEvent.channelName,
              channelUrl: dismissEvent.channelUrl,
            });
          },
        });
      },
      { capture: true }
    );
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
}

function inspectYouTubeNavigationEvent(event: Event): void {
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

// 3. Wait passively until Isolated script verifies user consent before touching YouTube pages
window.addEventListener('message', (event: MessageEvent) => {
  if (event.source !== window || event.origin !== window.location.origin) return;
  const data = event.data as Partial<MainWorldRequestPayload> | null;
  if (!data || data.channel !== MAIN_WORLD_CHANNEL) return;
  if (data.type === 'BRIDGE_ACTIVATE') {
    activateMainWorldBridge();
    return;
  }
  if (data.type === 'BRIDGE_READY') {
    activateMainWorldBridge();
    replayCachedBridgeStateToIsolated();
    return;
  }
  if (!bridgeActivated) return;
  if (data.type === 'REQUEST_WATCH_CAPTIONS' && data.videoId) {
    void resolveCaptionsForVideo(data.videoId);
  } else if (data.type === 'SHORTS_PLAYER_CONTROL' && (data.action === 'pause' || data.action === 'play')) {
    controlShortsPlayer(data.action);
  } else if (data.type === 'SHORTS_NAVIGATE_TO_VIDEO' && data.videoId) {
    navigateToShort(data.videoId, data.direction === 'prev' ? 'prev' : 'next', {
      expectedHops: typeof data.expectedHops === 'number' ? data.expectedHops : undefined,
      beyondTargetIds: Array.isArray(data.beyondTargetIds) ? data.beyondTargetIds : undefined,
    });
  } else if (data.type === 'OPEN_NATIVE_CARD_MENU' && data.requestId) {
    openNativeCardMenu(data.requestId, {
      videoId: data.videoId,
      channelName: data.channelName,
      channelUrl: data.channelUrl,
    });
  }
});
