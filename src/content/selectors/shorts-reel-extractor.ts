import { sanitizeVideoTags } from '../../shared/description-utils';
import type { VideoCardInput } from '../../shared/types';
import {
  extractYouTubeThumbVideoId,
  GENERIC_AD_CTA_TITLE_REGEX,
  getCleanText,
  isHiddenWithinCard,
} from './dom-helpers';
import { buildFallbackThumbnailUrl, extractVideoIdFromUrl } from './routes-and-roots';
import { isShortsAdElement, type ShortMetaFallback } from './shorts-ad-detector';

const SHORTS_NON_OWNER_ANCESTOR_SELECTOR = [
  '#shorts-player',
  '#overlay',
  '#actions',
  'ytd-reel-player-overlay-renderer',
  'reel-action-bar-view-model',
  'pivot-button-view-model',
  'reel-sound-metadata-view-model',
  'yt-shorts-suggested-action-view-model',
  'ytd-reel-player-header-renderer',
].join(', ');

function isOutsideReelOwnMedia(el: Element): boolean {
  return Boolean(el.closest(SHORTS_NON_OWNER_ANCESTOR_SELECTOR));
}

function findOwnReelThumbnailImg(reelEl: HTMLElement): HTMLImageElement | null {
  // Strictly search the Short's own poster/player area — NEVER inside #shorts-player
  // (which holds the previous Short's poster) and NEVER inside #actions/#overlay
  // (which hold Sound/Audio Pivot thumbnails belonging to DIFFERENT Shorts!).
  const selectors = [
    '.reel-video-in-sequence-thumbnail img[src*="i.ytimg.com"]',
    '#player-container img[src*="i.ytimg.com"]',
    '.player-container img[src*="i.ytimg.com"]',
    'img[src*="i.ytimg.com"]',
  ];
  for (const sel of selectors) {
    const imgs = reelEl.querySelectorAll<HTMLImageElement>(sel);
    for (const img of imgs) {
      if (isOutsideReelOwnMedia(img)) continue;
      return img;
    }
  }
  return null;
}

function findOwnReelThumbBgId(reelEl: HTMLElement): string | null {
  const selectors = [
    '.reel-video-in-sequence-thumbnail[style*="i.ytimg.com/vi"]',
    '.reel-video-in-sequence-thumbnail [style*="i.ytimg.com/vi"]',
    '#player-container [style*="i.ytimg.com/vi"]',
    '.player-container [style*="i.ytimg.com/vi"]',
    '[style*="i.ytimg.com/vi"]',
  ];
  for (const sel of selectors) {
    const nodes = reelEl.querySelectorAll<HTMLElement>(sel);
    for (const node of nodes) {
      if (isOutsideReelOwnMedia(node)) continue;
      const id = extractYouTubeThumbVideoId(node.getAttribute('style'));
      if (id) return id;
    }
  }
  return null;
}

/**
 * Extracts a Short's 11-char videoId strictly from DOM signals OWNED by this reel element.
 * Never reads inside the shared `#shorts-player` (which retains the previous Short's poster during scroll),
 * never reads `#actions`/`#overlay` (which contain Sound Pivot thumbnails & remix links for OTHER Shorts),
 * and never reads `window.location.pathname` (which lags behind `[is-active]` during scroll-snap).
 */
export function extractReelOwnVideoId(reelEl: HTMLElement): string | null {
  // 1. Live native YouTube explicit video-id attributes (ignore numeric indices like id="0", "1")
  const nativeExplicitId = reelEl.getAttribute('data-video-id') || reelEl.getAttribute('id');
  if (nativeExplicitId && /^[a-zA-Z0-9_-]{11}$/.test(nativeExplicitId)) {
    return nativeExplicitId;
  }

  // 2. Live native poster container (.reel-video-in-sequence-thumbnail) FIRST — updates at 0ms
  //    on DOM recycling even before MAIN-world Polymer attribute sync runs!
  const posterThumbImg = reelEl.querySelector<HTMLImageElement>(
    '.reel-video-in-sequence-thumbnail img[src*="i.ytimg.com"]'
  );
  if (posterThumbImg && !isOutsideReelOwnMedia(posterThumbImg)) {
    const id = extractYouTubeThumbVideoId(posterThumbImg.currentSrc || posterThumbImg.src);
    if (id) return id;
  }
  const posterBgEl = reelEl.querySelector<HTMLElement>(
    '.reel-video-in-sequence-thumbnail[style*="i.ytimg.com/vi"], .reel-video-in-sequence-thumbnail [style*="i.ytimg.com/vi"]'
  );
  if (posterBgEl && !isOutsideReelOwnMedia(posterBgEl)) {
    const id = extractYouTubeThumbVideoId(posterBgEl.getAttribute('style'));
    if (id) return id;
  }

  // 3. Authoritative Polymer-bridged reel ID stamped by MAIN world (immune to missing poster during playback)
  const polymerVid = reelEl.getAttribute('data-ytai-reel-vid');
  if (polymerVid && /^[a-zA-Z0-9_-]{11}$/.test(polymerVid)) {
    return polymerVid;
  }

  // 4. Other own-media thumbnail URL (/vi/<id>/ or /vi_webp/<id>/) strictly OUTSIDE #shorts-player & #actions/#overlay
  const posterImg = findOwnReelThumbnailImg(reelEl);
  const posterImgId = extractYouTubeThumbVideoId(posterImg?.currentSrc || posterImg?.src);
  if (posterImgId) return posterImgId;

  const bgThumbId = findOwnReelThumbBgId(reelEl);
  if (bgThumbId) return bgThumbId;

  // 5. Direct /shorts/<id> link strictly OUTSIDE #shorts-player & #actions/#overlay (never /watch?v= or remix links!)
  const shortAnchors = reelEl.querySelectorAll<HTMLAnchorElement>('a[href*="/shorts/"]');
  for (const anchor of shortAnchors) {
    if (isOutsideReelOwnMedia(anchor)) continue;
    const shortLinkId = extractVideoIdFromUrl(anchor.getAttribute('href'));
    if (shortLinkId) return shortLinkId;
  }

  return null;
}

/**
 * Returns true when a mounted `<ytd-reel-video-renderer>` has an authoritative preloaded media
 * or MAIN-world Polymer identity for `videoId` (own poster thumbnail outside `#shorts-player`/
 * `#overlay` or Polymer-verified non-ad `data-ytai-reel-vid`). Lets upcoming or freshly recycled
 * reels dispatch for Pass 2A metadata hydration before YouTube renders/updates their `<h2>` title.
 */
export function hasOwnReelPreloadSignal(reelEl: HTMLElement, videoId: string): boolean {
  if (!videoId || !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return false;
  if (reelEl.getAttribute('data-ytai-reel-vid') === videoId) {
    return true;
  }
  const posterImg = findOwnReelThumbnailImg(reelEl);
  if (posterImg && extractYouTubeThumbVideoId(posterImg.currentSrc || posterImg.src) === videoId) {
    return true;
  }
  return findOwnReelThumbBgId(reelEl) === videoId;
}

export function extractOwnReelThumbnailUrl(reelEl: HTMLElement, videoId: string): string {
  const imgEl = findOwnReelThumbnailImg(reelEl);
  const rawImgSrc = imgEl?.currentSrc || imgEl?.src || '';
  const isUnpaddedThumb =
    rawImgSrc.startsWith('http') &&
    !rawImgSrc.includes('pixel') &&
    !rawImgSrc.includes('/an_webp/') &&
    !/\/hqdefault\.jpg$/i.test(rawImgSrc);
  return isUnpaddedThumb ? rawImgSrc : buildFallbackThumbnailUrl(videoId);
}

export function extractPreloadedShortVideoId(reelEl: HTMLElement): string | null {
  // 1. Authoritative live signals owned by this reel (immune to #shorts-player & lagging URL)
  const ownId = extractReelOwnVideoId(reelEl);
  if (ownId) return ownId;

  // 2. Previously stamped ID for this exact reel element (takes priority over lagging URL!)
  const stampedId = reelEl.getAttribute('data-ytai-short-id');
  if (stampedId && /^[a-zA-Z0-9_-]{11}$/.test(stampedId)) {
    return stampedId;
  }

  // 3. Last-resort fallback: active /shorts/<id> pathname ONLY when this reel has no own or stamped ID
  if (
    (reelEl.hasAttribute('is-active') || Boolean(reelEl.querySelector('#shorts-player'))) &&
    typeof window !== 'undefined'
  ) {
    const urlMatch = /^\/shorts\/([a-zA-Z0-9_-]{11})/.exec(window.location.pathname);
    if (urlMatch) return urlMatch[1];
  }

  return null;
}

const SHORTS_OWN_TEXT_EXCLUDED_ANCESTORS =
  '[data-ytai-role="mask-overlay"], [data-ytai-role="revealed-shorts-frame"], [data-ytai-role="rehide-chip"], [data-ytai-role="revealed-filter-pills"], [data-ytai-role="highlighted-shorts-frame"], [data-ytai-role="highlighted-shorts-pills"], [data-ytai-role="shorts-highlight-queue"], #shorts-player, #ads-overlay';

const SHORTS_TITLE_SELECTORS = [
  'yt-shorts-video-title-view-model h2',
  'yt-shorts-video-title-view-model span.yt-core-attributed-string',
  '.ytShortsVideoTitleViewModelShortsVideoTitle',
  '.yt-shorts-video-title-view-model__shorts-video-title',
  'h2.title',
  'ytd-reel-player-header-renderer h2',
  'reel-player-header-renderer h2',
  'ytd-reel-player-overlay-renderer h2',
  '#overlay h2',
] as const;

const SHORTS_CHANNEL_SELECTORS = [
  'yt-reel-channel-bar-view-model a',
  '.ytReelChannelBarViewModelChannelName a',
  '.ytReelChannelBarViewModelChannelName span',
  '.yt-reel-channel-bar-view-model__channel-name a',
  'ytd-channel-name a',
  'ytd-channel-name #text',
  '#channel-name a',
] as const;

export function extractShortDomText(reelEl: HTMLElement): { title: string; channelName: string } {
  const findFirstOwn = (rootEl: HTMLElement, selectors: readonly string[]): string => {
    for (const sel of selectors) {
      for (const node of rootEl.querySelectorAll(sel)) {
        if (node.closest(SHORTS_OWN_TEXT_EXCLUDED_ANCESTORS)) continue;
        if (isHiddenWithinCard(node, rootEl)) continue;
        const txt = getCleanText(node);
        if (txt) return txt;
      }
    }
    return '';
  };

  let title = findFirstOwn(reelEl, SHORTS_TITLE_SELECTORS);
  let channelName = findFirstOwn(reelEl, SHORTS_CHANNEL_SELECTORS);
  if (
    (!title || !channelName) &&
    reelEl.matches('ytd-reel-video-renderer-cow') &&
    reelEl.parentElement?.id === 'reel-overlay-container'
  ) {
    if (!title) {
      title = findFirstOwn(reelEl.parentElement, SHORTS_TITLE_SELECTORS);
    }
    if (!channelName) {
      channelName = findFirstOwn(reelEl.parentElement, SHORTS_CHANNEL_SELECTORS);
    }
  }

  return {
    title,
    channelName,
  };
}

export interface ShortDomStaleGuard {
  ignoreTitles?: ReadonlySet<string>;
  ignoreChannels?: ReadonlySet<string>;
}

export function extractPreloadedShortInput(
  reelEl: HTMLElement,
  metaFallback?: ShortMetaFallback,
  resolvedVideoId?: string,
  staleGuard?: ShortDomStaleGuard
): VideoCardInput | null {
  // Never scan or block YouTube Shorts ads ("Sponsorizzato" / "Sponsored")
  if (metaFallback?.isAd || isShortsAdElement(reelEl)) {
    return null;
  }

  const videoId = resolvedVideoId || extractPreloadedShortVideoId(reelEl);
  if (!videoId) return null;

  const { title: rawDomTitle, channelName: rawDomChannel } = extractShortDomText(reelEl);
  const domTitle =
    rawDomTitle && staleGuard?.ignoreTitles?.has(rawDomTitle.toLocaleLowerCase())
      ? ''
      : rawDomTitle;
  const domChannel =
    rawDomChannel && staleGuard?.ignoreChannels?.has(rawDomChannel.toLocaleLowerCase())
      ? ''
      : rawDomChannel;
  // Prefer authoritative exact-videoId metadata from MAIN-world player/reel_item_watch/SW FIRST
  // because recycled <ytd-reel-video-renderer> overlay <h2> nodes often lag a frame behind poster/ID swaps!
  const authTitle =
    metaFallback?.title?.trim() && metaFallback.title.trim() !== videoId
      ? metaFallback.title.trim()
      : '';
  const authChannel = metaFallback?.channelName?.trim() || '';
  const title = authTitle || domTitle;
  const channelName = authChannel || domChannel;
  const description = metaFallback?.description?.trim() || undefined;
  const combinedTags = sanitizeVideoTags(
    metaFallback?.tags,
    [title, description ?? ''].filter(Boolean).join('\n')
  );

  // Wait until real title, channel, description, tags, category, or structured info hydrate —
  // NEVER fabricate synthetic "Short <videoId>" strings, which collide with alphanumeric rules like "gta 6"!
  if (
    !title &&
    !channelName &&
    !description &&
    combinedTags.length === 0 &&
    !metaFallback?.category &&
    !(metaFallback?.structuredInfo && metaFallback.structuredInfo.length > 0)
  ) {
    return null;
  }
  if (title && GENERIC_AD_CTA_TITLE_REGEX.test(title)) return null;

  const thumbnailUrl = extractOwnReelThumbnailUrl(reelEl, videoId);

  return {
    videoId,
    surface: 'shorts',
    title,
    channelName,
    description,
    tags: combinedTags.length > 0 ? combinedTags : undefined,
    category: metaFallback?.category,
    structuredInfo:
      metaFallback?.structuredInfo && metaFallback.structuredInfo.length > 0
        ? metaFallback.structuredInfo
        : undefined,
    isLive: metaFallback?.isLive,
    isAgeRestricted: metaFallback?.isAgeRestricted,
    metadataFromPage: metaFallback?.metadataFromPage || undefined,
    thumbnailUrl,
    videoUrl: `https://www.youtube.com/shorts/${videoId}`,
    priority: 1,
  };
}
