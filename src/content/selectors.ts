import { extractHashtagsFromText, sanitizeVideoTags } from '../shared/description-utils';
import type { SurfaceType, VideoCardInput } from '../shared/types';

export type PageRoute = 'feed' | 'watch' | 'shorts' | 'other';

/**
 * All YouTube DOM selectors isolated in a single module for easy maintenance
 * as YouTube evolves between legacy Polymer renderers and yt-lockup-view-model.
 */
export const YT_SELECTORS = {
  feedContainers: [
    'ytd-browse ytd-rich-grid-renderer',
    'ytd-search ytd-section-list-renderer',
    'ytd-browse ytd-section-list-renderer',
  ],
  feedCards: [
    'ytd-rich-item-renderer',
    'ytd-video-renderer',
    'ytd-grid-video-renderer',
    'ytd-playlist-video-renderer',
    'yt-lockup-view-model',
    'ytm-shorts-lockup-view-model',
    'ytd-reel-item-renderer',
  ].join(', '),

  sidebarContainer: '#related ytd-watch-next-secondary-results-renderer, #related',
  sidebarItemsRoot: '#related #items, ytd-watch-next-secondary-results-renderer #items',
  sidebarCards: [
    '#related ytd-compact-video-renderer',
    '#related yt-lockup-view-model',
    'ytd-watch-next-secondary-results-renderer ytd-compact-video-renderer',
    'ytd-watch-next-secondary-results-renderer yt-lockup-view-model',
  ].join(', '),

  shortsContainer: '#shorts-container, ytd-shorts',
  shortsRenderer: 'ytd-reel-video-renderer',

  watchPlayerContainer: '#movie_player',
  watchVideoElement: '#movie_player video.html5-main-video, ytd-watch-flexy video',
  watchTitle: 'ytd-watch-metadata h1 yt-formatted-string, #title h1 yt-formatted-string, h1.ytd-watch-metadata',
  watchChannel: 'ytd-watch-metadata ytd-channel-name a, #owner ytd-channel-name a',
} as const;

export function classifyYouTubeRoute(pathname: string): PageRoute {
  if (
    pathname === '/' ||
    pathname.startsWith('/feed/') ||
    pathname === '/results' ||
    pathname.startsWith('/results/')
  ) {
    return 'feed';
  }
  if (pathname === '/watch') {
    return 'watch';
  }
  if (pathname.startsWith('/shorts')) {
    return 'shorts';
  }
  return 'other';
}

export function extractVideoIdFromUrl(href: string | null | undefined): string | null {
  if (!href) return null;
  try {
    const url = new URL(href, 'https://www.youtube.com');
    const v = url.searchParams.get('v');
    if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
    const shortsMatch = /^\/shorts\/([a-zA-Z0-9_-]{11})/.exec(url.pathname);
    if (shortsMatch) return shortsMatch[1];
    if (url.hostname === 'youtu.be') {
      const id = url.pathname.slice(1, 12);
      if (/^[a-zA-Z0-9_-]{11}$/.test(id)) return id;
    }
  } catch {
    const fallback = /(?:v=|\/shorts\/)([a-zA-Z0-9_-]{11})/.exec(href);
    if (fallback) return fallback[1];
  }
  return null;
}

export function buildFallbackThumbnailUrl(videoId: string): string {
  // mqdefault.jpg (320x180) is native 16:9 with zero black letterbox bars (unlike 4:3 hqdefault.jpg)
  return `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`;
}

function getCleanText(el: Element | null | undefined): string {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

const AD_ELEMENT_SELECTOR = [
  'ytd-ad-slot-renderer',
  'ytd-in-feed-ad-layout-renderer',
  'ytd-promoted-video-renderer',
  'ytd-promoted-sparkles-web-renderer',
  'ytd-display-ad-renderer',
  'ad-badge-view-model',
  'feed-ad-metadata-view-model',
  '[class*="ad-badge"]',
  '[class*="AdBadge"]',
  '[aria-label="Sponsored"]',
  '[aria-label="Sponsorizzato"]',
].join(', ');

const MIX_OR_PLAYLIST_STACK_SELECTOR = [
  'yt-collections-stack',
  'yt-collection-thumbnail-view-model',
  'ytd-radio-renderer',
].join(', ');

const GENERIC_CTA_OR_MIX_TITLE_REGEX =
  /^(?:guarda|watch|play|riproduci|apri|open|sponsored|sponsorizzato|ad|annuncio|il mio mix|my mix|mix)$/i;

export function extractCardInput(
  cardEl: HTMLElement,
  surface: SurfaceType,
  priority: number
): VideoCardInput | null {
  // Ignore cards we ourselves rendered inside our Highlighted Shelf
  if (cardEl.closest('.ytai-shelf')) return null;

  // Never scan, filter, or highlight YouTube promoted ads or auto-generated Mix playlist stacks
  if (cardEl.matches(AD_ELEMENT_SELECTOR) || cardEl.querySelector(AD_ELEMENT_SELECTOR)) {
    return null;
  }
  if (
    cardEl.matches(MIX_OR_PLAYLIST_STACK_SELECTOR) ||
    cardEl.querySelector(MIX_OR_PLAYLIST_STACK_SELECTOR)
  ) {
    return null;
  }

  const anchor = cardEl.querySelector<HTMLAnchorElement>(
    'a#video-title-link, a#video-title, h3 a, a.yt-lockup-metadata-view-model__title, a.yt-lockup-metadata-view-model-wiz__title, a[class*="MetadataTitle"], a#thumbnail, a[href*="/watch?v="], a[href*="/shorts/"]'
  );
  const href = anchor?.getAttribute('href') ?? '';
  if (/[?&]list=RD|[?&]start_radio=1/i.test(href)) {
    return null;
  }

  const videoId = extractVideoIdFromUrl(href);
  if (!videoId) return null;

  const titleEl = cardEl.querySelector(
    '#video-title, #video-title-link, h3 a, h3, .yt-lockup-metadata-view-model__title, .yt-lockup-metadata-view-model-wiz__title, [class*="MetadataTitle"], [class*="metadata-view-model"] a[href*="/watch?v="], span#video-title'
  );
  const titledAnchor = cardEl.querySelector<HTMLAnchorElement>(
    'a[href*="/watch?v="][title], a[href*="/watch?v="][aria-label], a[href*="/shorts/"][title], a[href*="/shorts/"][aria-label]'
  );
  const rawTitle =
    titleEl?.getAttribute('title')?.trim() ||
    getCleanText(titleEl) ||
    titledAnchor?.getAttribute('title')?.trim() ||
    titledAnchor?.getAttribute('aria-label')?.trim() ||
    anchor?.getAttribute('title')?.trim() ||
    anchor?.getAttribute('aria-label')?.trim() ||
    '';

  // Reject generic ad CTA buttons ("Guarda", "Watch") or auto-Mix labels ("Il mio mix")
  if (rawTitle && GENERIC_CTA_OR_MIX_TITLE_REGEX.test(rawTitle)) {
    return null;
  }
  const title = rawTitle;

  const channelEl = cardEl.querySelector(
    [
      'ytd-channel-name a',
      'ytd-channel-name #text',
      '#channel-name #text',
      // Modern YouTube yt-lockup-view-model camelCase metadata rows (exclude views/date Wrap & Badges rows)
      'yt-content-metadata-view-model .ytContentMetadataViewModelMetadataRow:not(.ytContentMetadataViewModelMetadataRowWrap):not(.ytContentMetadataViewModelMetadataRowWrapBadges) a',
      'yt-content-metadata-view-model .ytContentMetadataViewModelMetadataRow:not(.ytContentMetadataViewModelMetadataRowWrap):not(.ytContentMetadataViewModelMetadataRowWrapBadges) span.ytAttributedStringHost',
      'yt-content-metadata-view-model .ytContentMetadataViewModelMetadataRow:not(.ytContentMetadataViewModelMetadataRowWrap):not(.ytContentMetadataViewModelMetadataRowWrapBadges)',
      // Legacy kebab-case / -wiz lockup metadata rows
      '.yt-content-metadata-view-model__metadata-row:first-of-type a',
      '.yt-content-metadata-view-model__metadata-row:first-of-type span',
      '.yt-content-metadata-view-model-wiz__metadata-row:first-of-type a',
      '.yt-content-metadata-view-model-wiz__metadata-row:first-of-type span',
      '[class*="content-metadata-view-model"] a',
    ].join(', ')
  );
  const channelName = getCleanText(channelEl);

  // Wait until YouTube hydrates at least the title or channel text before evaluating skeleton cards
  if (!title && !channelName) return null;

  const snippetEl = cardEl.querySelector(
    '.metadata-snippet-text, #description-text, ytd-video-renderer yt-formatted-string.metadata-snippet-text'
  );
  const snippet = getCleanText(snippetEl) || undefined;

  const imgEl = cardEl.querySelector<HTMLImageElement>('img#img, yt-image img, img.yt-core-image');
  const rawImgSrc = imgEl?.currentSrc || imgEl?.src || '';
  // Plain hqdefault.jpg without ?sqp= has 25% black letterbox bars -> prefer native 16:9 mqdefault.jpg
  const isUnpaddedThumb =
    rawImgSrc.startsWith('http') &&
    !rawImgSrc.includes('pixel') &&
    !/\/hqdefault\.jpg$/i.test(rawImgSrc);
  const thumbnailUrl = isUnpaddedThumb ? rawImgSrc : buildFallbackThumbnailUrl(videoId);

  const durationEl = cardEl.querySelector(
    'ytd-thumbnail-overlay-time-status-renderer #text, badge-shape .badge-shape-wiz__text, .yt-badge-shape__text, .ytBadgeShapeText'
  );
  const durationText = getCleanText(durationEl) || undefined;

  const metaEl = cardEl.querySelector(
    [
      '#metadata-line',
      'yt-content-metadata-view-model .ytContentMetadataViewModelMetadataRowWrap:not(.ytContentMetadataViewModelMetadataRowWrapBadges)',
      '.yt-content-metadata-view-model__metadata-row:nth-of-type(2)',
      '.yt-content-metadata-view-model-wiz__metadata-row:nth-of-type(2)',
    ].join(', ')
  );
  const metaText = getCleanText(metaEl) || undefined;

  const isShort = href.includes('/shorts/');
  const videoUrl = isShort
    ? `https://www.youtube.com/shorts/${videoId}`
    : `https://www.youtube.com/watch?v=${videoId}`;

  const cardTags = extractHashtagsFromText([title, snippet].filter(Boolean).join(' '));

  return {
    videoId,
    surface,
    title: title || videoId,
    channelName,
    snippet,
    description: snippet,
    tags: cardTags.length > 0 ? cardTags : undefined,
    thumbnailUrl,
    videoUrl,
    durationText,
    metaText,
    priority,
  };
}

const SHORTS_AD_ELEMENT_SELECTOR = [
  AD_ELEMENT_SELECTOR,
  '[is-ad]',
  'ytd-reel-video-ad-renderer',
  'reel-ad-overlay-renderer',
  'yt-ad-badge-view-model',
  'ytw-ad-badge-view-model',
  'ad-button-view-model',
  'yt-ad-button-view-model',
  'ytw-ad-button-view-model',
  'ad-avatar-lockup-view-model',
  'yt-ad-avatar-lockup-view-model',
  'ytw-ad-avatar-lockup-view-model',
  'ytw-ad-slot-renderer',
  'ad-details-line-view-model',
  'ad-metadata-view-model',
  'ad-player-overlay-view-model',
  'yt-ads-engagement-panel-content-renderer',
  'ytd-reel-player-overlay-renderer[is-ad]',
  'reel-player-overlay-renderer[is-ad]',
  'yt-shorts-ad-overlay',
  'shorts-ad-overlay',
  '[class*="shorts-ad"]',
  '[class*="ShortsAd"]',
  '[class*="reel-ad"]',
  '[class*="ReelAd"]',
  '[class*="ad-avatar"]',
  '[class*="AdAvatar"]',
  '[class*="ad-button"]',
  '[class*="AdButton"]',
  '[class*="ad-details-line"]',
  '[class*="AdDetailsLine"]',
  'a[href*="googleadservices.com"]',
  'a[href*="doubleclick.net"]',
  'a[href*="/pagead/"]',
  'a[href*="adurl="]',
  '[aria-label="Anzeige"]',
  '[aria-label="Gesponsert"]',
  '[aria-label="Gesponsord"]',
  '[aria-label="Sponsorisé"]',
  '[aria-label="Patrocinado"]',
  '[aria-label="Anuncio"]',
  '[aria-label="Annuncio"]',
  '[aria-label="Reklama"]',
  '[aria-label="Реклама"]',
  '[aria-label="スポンサー"]',
  '[aria-label="広告"]',
  '[aria-label="광고"]',
  '[aria-label="贊助"]',
  '[aria-label="赞助"]',
].join(', ');

const SPONSORED_BADGE_TEXT_REGEX =
  /^(?:sponsored|sponsorizzato|anzeige|gesponsert|gesponsord|sponsoris[eé]|patrocinado|anuncio|promoted|annuncio|sponsoreret|sponsrad|sponsorlu|sponsorowane|reklama|реклама|スポンサー|広告|광고|贊助|赞助|إعلان|ممول|प्रायोजित)(?:\s*[·•|—-].{0,24})?$/i;

export function isShortsAdElement(reelEl: HTMLElement): boolean {
  if (
    reelEl.hasAttribute('is-ad') ||
    reelEl.getAttribute('data-ytai-reel-ad') === 'true' ||
    reelEl.matches(SHORTS_AD_ELEMENT_SELECTOR)
  ) {
    return true;
  }
  // Ignore our own mask overlay and the shared #shorts-player so we never self-match or cross-match reels
  const adNodes = reelEl.querySelectorAll(SHORTS_AD_ELEMENT_SELECTOR);
  for (const adNode of adNodes) {
    if (adNode.closest('[data-ytai-role="mask-overlay"], #shorts-player')) continue;
    return true;
  }
  // Check lightweight badge/subtitle/metapanel nodes inside the reel overlay for localized "Sponsored"/"Sponsorizzato"
  const badgeNodes = reelEl.querySelectorAll(
    [
      'badge-shape',
      '.badge',
      '[class*="badge"]',
      '[class*="Badge"]',
      '[class*="sponsor"]',
      '[class*="Sponsor"]',
      '[class*="subtitle"]',
      '[class*="Subtitle"]',
      '[class*="subhead"]',
      '[class*="Subhead"]',
      'ytd-reel-player-header-renderer span',
      'yt-reel-channel-bar-view-model span',
      'yt-reel-metapanel-view-model span',
      '#metapanel span',
      'ytd-reel-player-overlay-renderer span',
      'reel-player-overlay-renderer span',
      'yt-formatted-string',
    ].join(', ')
  );
  for (const node of badgeNodes) {
    if (
      node.closest(
        '[data-ytai-role="mask-overlay"], #shorts-player, yt-shorts-video-title-view-model, h2'
      )
    ) {
      continue;
    }
    if (node.children.length > 2) continue;
    const txt = getCleanText(node);
    if (txt && txt.length <= 36 && SPONSORED_BADGE_TEXT_REGEX.test(txt)) {
      return true;
    }
  }
  return false;
}

/**
 * Extracts best-effort advertiser/channel name and caption from a Shorts Ad reel
 * (strictly excluding our own mask overlay and the shared #shorts-player).
 */
export function extractShortsAdMeta(
  reelEl: HTMLElement,
  metaFallback?: ShortMetaFallback
): { title: string; channelName: string } {
  const findOwnText = (selector: string): string => {
    const nodes = reelEl.querySelectorAll(selector);
    for (const node of nodes) {
      if (node.closest('[data-ytai-role="mask-overlay"], #shorts-player')) continue;
      const txt = getCleanText(node);
      if (txt && !SPONSORED_BADGE_TEXT_REGEX.test(txt)) {
        return txt;
      }
    }
    return '';
  };

  const domTitle = findOwnText(
    [
      'yt-shorts-video-title-view-model h2',
      'yt-shorts-video-title-view-model span.yt-core-attributed-string',
      '.ytShortsVideoTitleViewModelShortsVideoTitle',
      'h2.title',
      'ytd-reel-player-header-renderer h2',
      'reel-player-header-renderer h2',
      '#overlay h2',
    ].join(', ')
  );
  const domChannel = findOwnText(
    [
      'ad-avatar-lockup-view-model span',
      'yt-ad-avatar-lockup-view-model span',
      'ytw-ad-avatar-lockup-view-model span',
      'yt-reel-channel-bar-view-model a',
      '.ytReelChannelBarViewModelChannelName a',
      '.ytReelChannelBarViewModelChannelName span',
      'ytd-channel-name a',
      'ytd-channel-name #text',
      '#channel-name a',
    ].join(', ')
  );

  return {
    title: domTitle || metaFallback?.title?.trim() || '',
    channelName: domChannel || metaFallback?.channelName?.trim() || '',
  };
}

export interface ShortMetaFallback {
  title?: string;
  channelName?: string;
  description?: string;
  tags?: string[];
  isAd?: boolean;
}

function extractYouTubeThumbVideoId(urlOrStyle: string | null | undefined): string | null {
  if (!urlOrStyle) return null;
  const m = /\/vi(?:_webp)?\/([a-zA-Z0-9_-]{11})\//.exec(urlOrStyle);
  return m ? m[1] : null;
}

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
  if (reelEl.hasAttribute('is-active') && typeof window !== 'undefined') {
    const urlMatch = /^\/shorts\/([a-zA-Z0-9_-]{11})/.exec(window.location.pathname);
    if (urlMatch) return urlMatch[1];
  }

  return null;
}

export function extractPreloadedShortInput(
  reelEl: HTMLElement,
  metaFallback?: ShortMetaFallback,
  resolvedVideoId?: string
): VideoCardInput | null {
  // Never scan or block YouTube Shorts ads ("Sponsorizzato" / "Sponsored")
  if (metaFallback?.isAd || isShortsAdElement(reelEl)) {
    return null;
  }

  const videoId = resolvedVideoId || extractPreloadedShortVideoId(reelEl);
  if (!videoId) return null;
  const imgEl = findOwnReelThumbnailImg(reelEl);

  const titleEl = reelEl.querySelector(
    [
      'yt-shorts-video-title-view-model h2',
      'yt-shorts-video-title-view-model span.yt-core-attributed-string',
      '.ytShortsVideoTitleViewModelShortsVideoTitle',
      '.yt-shorts-video-title-view-model__shorts-video-title',
      'h2.title',
      'ytd-reel-player-header-renderer h2',
      'reel-player-header-renderer h2',
      'ytd-reel-player-overlay-renderer h2',
      '#overlay h2',
    ].join(', ')
  );
  const channelEl = reelEl.querySelector(
    [
      'yt-reel-channel-bar-view-model a',
      '.ytReelChannelBarViewModelChannelName a',
      '.ytReelChannelBarViewModelChannelName span',
      '.yt-reel-channel-bar-view-model__channel-name a',
      'ytd-channel-name a',
      'ytd-channel-name #text',
      '#channel-name a',
    ].join(', ')
  );

  const domTitle = getCleanText(titleEl);
  const domChannel = getCleanText(channelEl);
  const title = domTitle || metaFallback?.title?.trim() || '';
  const channelName = domChannel || metaFallback?.channelName?.trim() || '';
  const description = metaFallback?.description?.trim() || undefined;
  const combinedTags = sanitizeVideoTags(
    metaFallback?.tags,
    [title, description ?? ''].filter(Boolean).join('\n')
  );

  // Wait until real title, channel, description, or tags hydrate (DOM or MAIN-world videoDetails) —
  // NEVER fabricate synthetic "Short <videoId>" strings, which collide with alphanumeric rules like "gta 6"!
  if (!title && !channelName && !description && combinedTags.length === 0) return null;
  if (title && GENERIC_CTA_OR_MIX_TITLE_REGEX.test(title)) return null;

  const rawImgSrc = imgEl?.currentSrc || imgEl?.src || '';
  const isUnpaddedThumb =
    rawImgSrc.startsWith('http') &&
    !rawImgSrc.includes('pixel') &&
    !/\/hqdefault\.jpg$/i.test(rawImgSrc);
  const thumbnailUrl = isUnpaddedThumb ? rawImgSrc : buildFallbackThumbnailUrl(videoId);

  return {
    videoId,
    surface: 'shorts',
    title,
    channelName,
    description,
    tags: combinedTags.length > 0 ? combinedTags : undefined,
    thumbnailUrl,
    videoUrl: `https://www.youtube.com/shorts/${videoId}`,
    priority: 1,
  };
}

export function isInsideHiddenYouTubePage(el: Element): boolean {
  let cur: Element | null = el;
  while (cur) {
    if (cur.hasAttribute('hidden')) return true;
    const styleAttr = cur.getAttribute('style');
    if (styleAttr && /display\s*:\s*none/i.test(styleAttr)) return true;
    cur = cur.parentElement;
  }
  return false;
}

export function isSearchResultsPage(): boolean {
  if (typeof window === 'undefined') return false;
  const path = window.location.pathname;
  return path === '/results' || path.startsWith('/results/');
}

export interface ShelfMountPoint {
  parent: HTMLElement;
  insertBefore: Element | null;
}

export function findFeedScanRoot(): ParentNode | null {
  if (isSearchResultsPage()) {
    const searchCandidates = document.querySelectorAll('ytd-search:not([hidden])');
    for (const el of searchCandidates) {
      if (!isInsideHiddenYouTubePage(el)) return el;
    }
    // Wait for ytd-search instead of leaking cards from hidden ytd-browse
    if (document.querySelector('ytd-browse, ytd-search')) return null;
    return document;
  }

  const browseCandidates = document.querySelectorAll('ytd-browse:not([hidden])');
  for (const el of browseCandidates) {
    if (!isInsideHiddenYouTubePage(el)) return el;
  }
  if (document.querySelector('ytd-browse, ytd-search')) return null;
  return document;
}

export function findSidebarScanRoot(): ParentNode {
  return document.querySelector('#related') ?? document;
}

export function findFeedShelfMountTarget(): HTMLElement | null {
  const point = findFeedShelfMountPoint();
  return point ? point.parent : null;
}

export function findFeedShelfMountPoint(): ShelfMountPoint | null {
  if (isSearchResultsPage()) {
    // On /results, insert cleanly right below the filter-chips #header and BEFORE #contents
    // inside #primary so our shelf is always visible and never trapped in #secondary or a hidden container.
    for (const sel of [
      'ytd-search:not([hidden]) ytd-two-column-search-results-renderer #primary ytd-section-list-renderer > #contents',
      'ytd-search:not([hidden]) ytd-section-list-renderer > #contents',
    ]) {
      const candidates = document.querySelectorAll<HTMLElement>(sel);
      for (const el of candidates) {
        if (el.closest('#secondary')) continue;
        if (el.parentElement && !isInsideHiddenYouTubePage(el)) {
          return { parent: el.parentElement, insertBefore: el };
        }
      }
    }
    for (const sel of [
      'ytd-search:not([hidden]) ytd-two-column-search-results-renderer #primary',
      'ytd-search:not([hidden]) ytd-section-list-renderer',
      'ytd-search:not([hidden])',
    ]) {
      const candidates = document.querySelectorAll<HTMLElement>(sel);
      for (const el of candidates) {
        if (el.closest('#secondary')) continue;
        if (!isInsideHiddenYouTubePage(el)) {
          return { parent: el, insertBefore: el.firstElementChild };
        }
      }
    }
    return null;
  }

  for (const sel of [
    'ytd-browse:not([hidden]) ytd-rich-grid-renderer',
    'ytd-browse:not([hidden]) ytd-section-list-renderer',
  ]) {
    const candidates = document.querySelectorAll<HTMLElement>(sel);
    for (const el of candidates) {
      if (!isInsideHiddenYouTubePage(el)) {
        return { parent: el, insertBefore: el.firstElementChild };
      }
    }
  }
  return null;
}

export function findSidebarShelfMountTarget(): HTMLElement | null {
  const el = document.querySelector<HTMLElement>(YT_SELECTORS.sidebarItemsRoot);
  if (el && !isInsideHiddenYouTubePage(el)) return el;
  const fallback = document.querySelector<HTMLElement>(YT_SELECTORS.sidebarContainer);
  return fallback && !isInsideHiddenYouTubePage(fallback) ? fallback : null;
}
