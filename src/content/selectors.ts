import {
  extractHashtagsFromText,
  normalizeYouTubeAnimatedPreviewUrl,
  normalizeYouTubeChannelUrl,
  sanitizeVideoTags,
} from '../shared/description-utils';
import type { SurfaceType, VideoCardInput } from '../shared/types';
import { findNativeMenuButtonInCard } from './native-menu-anchor';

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
    'ytd-radio-renderer',
    'ytd-playlist-renderer',
    'ytd-grid-video-renderer',
    'ytd-grid-radio-renderer',
    'ytd-grid-playlist-renderer',
    'ytd-playlist-video-renderer',
    'ytd-watch-card-compact-video-renderer',
    'yt-lockup-view-model',
    'ytm-shorts-lockup-view-model',
    'ytd-reel-item-renderer',
  ].join(', '),
  feedSponsoredCards: [
    'ytd-rich-item-renderer',
    'ytd-ad-slot-renderer',
    'ytw-ad-slot-renderer',
    'ytd-in-feed-ad-layout-renderer',
    'ytd-promoted-video-renderer',
    'ytd-promoted-sparkles-web-renderer',
    'ytd-promoted-sparkles-text-search-renderer',
    'ytd-text-image-no-button-layout-renderer',
    'ytd-display-ad-renderer',
    'ytd-search-pyv-renderer',
    'ytd-brand-video-singleton-renderer',
    'ytd-video-display-full-buttoned-layout-renderer',
    'ytd-video-renderer',
    'yt-lockup-view-model',
    'ytm-shorts-lockup-view-model',
    'ytd-reel-item-renderer',
  ].join(', '),

  sidebarContainer: '#related ytd-watch-next-secondary-results-renderer, #related',
  sidebarItemsRoot: '#related #items, ytd-watch-next-secondary-results-renderer #items',
  sidebarCards: [
    '#related ytd-compact-video-renderer',
    '#related ytd-compact-radio-renderer',
    '#related ytd-compact-playlist-renderer',
    '#related yt-lockup-view-model',
    '#related ytd-rich-item-renderer',
    '#related ytd-video-renderer',
    '#related ytm-shorts-lockup-view-model',
    '#related ytd-reel-item-renderer',
    'ytd-watch-next-secondary-results-renderer ytd-compact-video-renderer',
    'ytd-watch-next-secondary-results-renderer ytd-compact-radio-renderer',
    'ytd-watch-next-secondary-results-renderer ytd-compact-playlist-renderer',
    'ytd-watch-next-secondary-results-renderer yt-lockup-view-model',
    'ytd-watch-next-secondary-results-renderer ytd-rich-item-renderer',
    'ytd-watch-next-secondary-results-renderer ytd-video-renderer',
    'ytd-watch-next-secondary-results-renderer ytm-shorts-lockup-view-model',
    'ytd-watch-next-secondary-results-renderer ytd-reel-item-renderer',
  ].join(', '),
  sidebarSponsoredCards: [
    '#related ytd-ad-slot-renderer',
    '#related ytw-ad-slot-renderer',
    '#related ytd-in-feed-ad-layout-renderer',
    '#related ytd-compact-promoted-video-renderer',
    '#related ytd-compact-promoted-item-renderer',
    '#related ytd-promoted-sparkles-web-renderer',
    '#related ytd-promoted-sparkles-text-search-renderer',
    '#related ytd-promoted-video-renderer',
    '#related ytd-display-ad-renderer',
    '#related ytd-companion-slot-renderer',
    '#related ytd-action-companion-ad-renderer',
    '#related ytd-image-companion-ad-renderer',
    '#related ytd-text-image-no-button-layout-renderer',
    '#related ytd-compact-video-renderer',
    '#related yt-lockup-view-model',
    '#related ytd-rich-item-renderer',
    'ytd-watch-next-secondary-results-renderer ytd-ad-slot-renderer',
    'ytd-watch-next-secondary-results-renderer ytw-ad-slot-renderer',
    'ytd-watch-next-secondary-results-renderer ytd-in-feed-ad-layout-renderer',
    'ytd-watch-next-secondary-results-renderer ytd-compact-promoted-video-renderer',
    'ytd-watch-next-secondary-results-renderer ytd-compact-promoted-item-renderer',
    'ytd-watch-next-secondary-results-renderer ytd-promoted-sparkles-web-renderer',
    'ytd-watch-next-secondary-results-renderer ytd-promoted-sparkles-text-search-renderer',
    'ytd-watch-next-secondary-results-renderer ytd-promoted-video-renderer',
    'ytd-watch-next-secondary-results-renderer ytd-display-ad-renderer',
    'ytd-watch-next-secondary-results-renderer ytd-companion-slot-renderer',
    'ytd-watch-next-secondary-results-renderer ytd-action-companion-ad-renderer',
    'ytd-watch-next-secondary-results-renderer ytd-image-companion-ad-renderer',
    'ytd-watch-next-secondary-results-renderer ytd-text-image-no-button-layout-renderer',
    'ytd-watch-next-secondary-results-renderer ytd-compact-video-renderer',
    'ytd-watch-next-secondary-results-renderer yt-lockup-view-model',
    'ytd-watch-next-secondary-results-renderer ytd-rich-item-renderer',
    '#player-ads ytd-ad-slot-renderer',
    '#player-ads ytw-ad-slot-renderer',
    '#player-ads ytd-in-feed-ad-layout-renderer',
    '#player-ads ytd-compact-promoted-video-renderer',
    '#player-ads ytd-compact-promoted-item-renderer',
    '#player-ads ytd-promoted-sparkles-web-renderer',
    '#player-ads ytd-promoted-sparkles-text-search-renderer',
    '#player-ads ytd-promoted-video-renderer',
    '#player-ads ytd-display-ad-renderer',
    '#player-ads ytd-companion-slot-renderer',
    '#player-ads ytd-action-companion-ad-renderer',
    '#player-ads ytd-image-companion-ad-renderer',
    '#player-ads ytd-text-image-no-button-layout-renderer',
    '#secondary ytd-ad-slot-renderer',
    '#secondary ytw-ad-slot-renderer',
    '#secondary ytd-in-feed-ad-layout-renderer',
    '#secondary ytd-compact-promoted-video-renderer',
    '#secondary ytd-compact-promoted-item-renderer',
    '#secondary ytd-promoted-sparkles-web-renderer',
    '#secondary ytd-promoted-sparkles-text-search-renderer',
    '#secondary ytd-promoted-video-renderer',
    '#secondary ytd-display-ad-renderer',
    '#secondary ytd-companion-slot-renderer',
    '#secondary ytd-action-companion-ad-renderer',
    '#secondary ytd-image-companion-ad-renderer',
    '#secondary ytd-text-image-no-button-layout-renderer',
  ].join(', '),

  shortsContainer: '#shorts-container, ytd-shorts',
  shortsRenderer: [
    'ytd-reel-video-renderer',
    'ytd-reel-video-renderer-cow',
    'ytd-reel-video-ad-renderer',
    '.reel-video-in-sequence-new > ytd-ad-slot-renderer',
    '.reel-video-in-sequence > ytd-ad-slot-renderer',
    '#shorts-inner-container > ytd-ad-slot-renderer',
  ].join(', '),
  activeShortsRenderer: [
    'ytd-reel-video-renderer[is-active]',
    'ytd-reel-video-renderer-cow[is-active]',
    'ytd-reel-video-ad-renderer[is-active]',
    '.reel-video-in-sequence-new > ytd-ad-slot-renderer[is-active]',
    '.reel-video-in-sequence > ytd-ad-slot-renderer[is-active]',
  ].join(', '),
  highlightedShortsRenderer:
    'ytd-reel-video-renderer[data-ytai-highlighted-short="true"], ytd-reel-video-renderer-cow[data-ytai-highlighted-short="true"]',

  watchPlayerContainer: '#movie_player',
  watchVideoElement: '#movie_player video.html5-main-video, ytd-watch-flexy video',
  watchTitle: 'ytd-watch-metadata h1 yt-formatted-string, #title h1 yt-formatted-string, h1.ytd-watch-metadata',
  watchChannel: 'ytd-watch-metadata ytd-channel-name a, #owner ytd-channel-name a',
} as const;

const EXPLORE_OR_CHANNEL_PATH_RE =
  /^\/(?:channel\/|@|c\/|user\/|gaming(?:\/|$)|podcasts(?:\/|$)|news(?:\/|$)|sports(?:\/|$)|fashion(?:\/|$)|learning(?:\/|$)|courses(?:\/|$)|explore(?:\/|$)|trending(?:\/|$))/i;

export function classifyYouTubeRoute(pathname: string): PageRoute {
  if (
    pathname === '/' ||
    pathname.startsWith('/feed/') ||
    pathname === '/results' ||
    pathname.startsWith('/results/') ||
    EXPLORE_OR_CHANNEL_PATH_RE.test(pathname)
  ) {
    return 'feed';
  }
  if (pathname === '/watch' || pathname.startsWith('/live/')) {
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
    const pathMatch = /^\/(?:shorts|live|embed)\/([a-zA-Z0-9_-]{11})/.exec(url.pathname);
    if (pathMatch) return pathMatch[1];
    if (url.hostname === 'youtu.be') {
      const id = url.pathname.slice(1, 12);
      if (/^[a-zA-Z0-9_-]{11}$/.test(id)) return id;
    }
  } catch {
    const fallback = /(?:v=|\/(?:shorts|live|embed)\/)([a-zA-Z0-9_-]{11})/.exec(href);
    if (fallback) return fallback[1];
  }
  return null;
}

export function extractPlaylistIdFromUrl(href: string | null | undefined): string | null {
  if (!href) return null;
  try {
    const url = new URL(href, 'https://www.youtube.com');
    const list = url.searchParams.get('list');
    if (list && /^[a-zA-Z0-9_-]{4,80}$/.test(list)) return list;
  } catch {
    const fallback = /[?&]list=([a-zA-Z0-9_-]{4,80})/.exec(href);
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

function isHiddenWithinCard(node: Element, cardEl: Element): boolean {
  let cur: Element | null = node;
  while (cur && cur !== cardEl) {
    if (cur.hasAttribute('hidden')) return true;
    const styleAttr = cur.getAttribute('style');
    if (styleAttr && /display\s*:\s*none/i.test(styleAttr)) return true;
    cur = cur.parentElement;
  }
  return false;
}

function hasVisibleCardBadge(cardEl: HTMLElement, selector: string): boolean {
  const matches = cardEl.querySelectorAll(selector);
  for (const m of matches) {
    if (!isHiddenWithinCard(m, cardEl)) return true;
  }
  return false;
}

function hasStampedMusicId(
  cardEl: HTMLElement,
  attrName: 'data-ytai-music' | 'data-ytai-music-mix',
  expectedId: string | undefined,
  checkDescendants: boolean
): boolean {
  if (!expectedId) return false;
  if (cardEl.getAttribute(attrName) === expectedId) return true;
  if (!checkDescendants) return false;
  const nodes = cardEl.querySelectorAll(`[${attrName}]`);
  for (const node of nodes) {
    if (node.getAttribute(attrName) === expectedId && !isHiddenWithinCard(node, cardEl)) {
      return true;
    }
  }
  return false;
}

const MUSIC_CARD_BADGE_SELECTOR =
  'ytd-thumbnail-overlay-time-status-renderer[overlay-style="MUSIC"], [data-icon-name="MUSIC"], yt-icon[icon="music" i], ytd-badge-supported-renderer [aria-label*="Official Artist" i], [aria-label*="Official Artist Channel" i]';

const AD_STRUCTURAL_ELEMENT_SELECTOR = [
  'ytd-ad-slot-renderer',
  'ytw-ad-slot-renderer',
  'ytd-in-feed-ad-layout-renderer',
  'ytd-promoted-video-renderer',
  'ytd-compact-promoted-video-renderer',
  'ytd-compact-promoted-item-renderer',
  'ytd-promoted-sparkles-web-renderer',
  'ytd-promoted-sparkles-text-search-renderer',
  'ytd-text-image-no-button-layout-renderer',
  'ytd-display-ad-renderer',
  'ytd-companion-slot-renderer',
  'ytd-action-companion-ad-renderer',
  'ytd-image-companion-ad-renderer',
  'ytd-brand-video-singleton-renderer',
  'ytd-video-display-full-buttoned-layout-renderer',
  'ytd-search-pyv-renderer',
  'ytd-ad-inline-playback-meta-block',
  'ad-badge-view-model',
  'yt-ad-badge-view-model',
  'ytw-ad-badge-view-model',
  'feed-ad-metadata-view-model',
  'ytw-feed-ad-metadata-view-model',
  'video-display-full-layout-view-model',
  'video-display-full-buttoned-layout-view-model',
  '[typography="ad-badge-view-model"]',
  '.badge-style-type-ad',
  '#ad-badge',
  '[class^="ad-badge"]',
  '[class*=" ad-badge"]',
  '[class*="yt-ad-badge"]',
  '[class*="ytAdBadge"]',
  '[class*="AdBadgeViewModel"]',
].join(', ');

const AD_ELEMENT_SELECTOR = [
  AD_STRUCTURAL_ELEMENT_SELECTOR,
  '[aria-label="Sponsored" i]',
  '[aria-label="Sponsorizzato" i]',
  '[aria-label="Patrocinado" i]',
  '[aria-label="Sponsorisé" i]',
  '[aria-label="Anzeige" i]',
  '[aria-label="Gesponsert" i]',
  '[aria-label="スポンサー" i]',
  '[aria-label="광고" i]',
  '[aria-label="赞助" i]',
  '[aria-label="贊助" i]',
  '[aria-label="إعلان" i]',
  '[aria-label="ממומן" i]',
].join(', ');

const MIX_OR_COLLECTION_CARD_SELECTOR = [
  'yt-collections-stack',
  'yt-collections-stack-view-model',
  'yt-collection-thumbnail-view-model',
  '[class*="CollectionThumbnailViewModel"]',
  '[class*="CollectionsStack"]',
  'ytd-radio-renderer',
  'ytd-grid-radio-renderer',
  'ytd-playlist-renderer',
  'ytd-grid-playlist-renderer',
  'ytd-compact-radio-renderer',
  'ytd-compact-playlist-renderer',
].join(', ');

const LIVE_BADGE_SELECTOR = [
  'ytd-thumbnail-overlay-time-status-renderer[overlay-style="LIVE"]',
  '.badge-style-type-live-now',
  '.badge-style-type-live-now-alternate',
  '.yt-badge-shape--live',
  '.yt-badge-shape--thumbnail-live',
  '[class*="BadgeShapeLive"]',
  '[class*="badge-shape--live"]',
].join(', ');

const LIVE_BADGE_TEXT_REGEX = /^(?:live|dal vivo|en vivo|en direct|ao vivo|ライブ|라이브|直播)$/i;

const GENERIC_AD_CTA_TITLE_REGEX =
  /^(?:guarda|watch|play|riproduci|apri|open|sponsored|sponsorizzato|ad|annuncio)$/i;

const CHANNEL_NAME_TIER_SELECTORS = [
  'ytd-channel-name a',
  'ytd-channel-name #text',
  '#channel-name #text',
  '#byline-container a',
  '#byline-container yt-formatted-string',
  '#subtitle.ytd-watch-card-compact-video-renderer',
  // Explicit channel links inside modern yt-lockup-view-model (even when wrapped in MetadataRowWrap)
  'yt-content-metadata-view-model a[href^="/@"]',
  'yt-content-metadata-view-model a[href^="/channel/"]',
  'yt-content-metadata-view-model a[href^="/c/"]',
  'yt-content-metadata-view-model a[href^="/user/"]',
  'yt-lockup-metadata-view-model a[href^="/@"]',
  'yt-lockup-metadata-view-model a[href^="/channel/"]',
  'yt-lockup-metadata-view-model a[href^="/c/"]',
  'yt-lockup-metadata-view-model a[href^="/user/"]',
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
  '[class*="content-metadata-view-model"] span.yt-core-attributed-string',
] as const;

const CHANNEL_FALLBACK_LINK_SELECTOR =
  'a[href^="/@"], a[href^="/channel/"], a[href^="/c/"], a[href^="/user/"]';
const DESCRIPTION_SNIPPET_ANCESTOR_SELECTOR =
  '.metadata-snippet-text, .metadata-snippet-container, #description-text';
const VIEWS_OR_DATE_ROW_REGEX =
  /^\d[\d.,\s]*(?:[KMB]|mln|mila|mil|mio|mrd|views?|visualizzazioni|aufrufe|vues|vistas|watching|spettatori)\b/i;

function extractCardChannelName(cardEl: HTMLElement): string {
  for (const selector of CHANNEL_NAME_TIER_SELECTORS) {
    for (const el of cardEl.querySelectorAll(selector)) {
      const text = getCleanText(el);
      if (text) return text;
    }
  }

  // Modern Home yt-lockup-view-model where both rows use MetadataRowWrap (e.g. collaborator/verified
  // channels without <a> tags): only inspect row 0 when >= 2 non-badge rows exist so single-row
  // channel-page cards (views + date only) still return ''.
  const nonBadgeRows = cardEl.querySelectorAll(
    'yt-content-metadata-view-model .ytContentMetadataViewModelMetadataRow:not(.ytContentMetadataViewModelMetadataRowWrapBadges)'
  );
  if (nonBadgeRows.length >= 2) {
    const firstRow = nonBadgeRows[0];
    const candidateEl =
      firstRow.querySelector('a, span.ytAttributedStringHost, span.yt-core-attributed-string') ??
      firstRow;
    const text = getCleanText(candidateEl);
    if (text && !VIEWS_OR_DATE_ROW_REGEX.test(text)) {
      return text;
    }
  }

  for (const el of cardEl.querySelectorAll(CHANNEL_FALLBACK_LINK_SELECTOR)) {
    if (el.closest(DESCRIPTION_SNIPPET_ANCESTOR_SELECTOR)) continue;
    const text = getCleanText(el);
    if (text) return text;
  }

  return '';
}

const CHANNEL_URL_TIER_SELECTORS = [
  'ytd-channel-name a[href]',
  '#byline-container a[href]',
  'yt-content-metadata-view-model a[href^="/@"]',
  'yt-content-metadata-view-model a[href^="/channel/"]',
  'yt-content-metadata-view-model a[href^="/c/"]',
  'yt-content-metadata-view-model a[href^="/user/"]',
  'yt-lockup-metadata-view-model a[href^="/@"]',
  'yt-lockup-metadata-view-model a[href^="/channel/"]',
  'yt-lockup-metadata-view-model a[href^="/c/"]',
  'yt-lockup-metadata-view-model a[href^="/user/"]',
  'a#avatar-link[href]',
  'yt-decorated-avatar-view-model a[href]',
  'yt-avatar-shape a[href]',
  '#channel-thumbnail[href]',
  '#channel-thumbnail a[href]',
  CHANNEL_FALLBACK_LINK_SELECTOR,
] as const;

function isInsideCustomShelfCard(el: Element): boolean {
  return Boolean(el.closest('.ytai-shelf') && !el.closest('.ytai-shelf-native-host'));
}

export function isYouTubeShortCardElement(
  el: HTMLElement | null | undefined,
  videoUrl?: string
): boolean {
  if (videoUrl?.includes('/shorts/')) return true;
  if (!el) return false;
  if (el.matches('ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2, ytd-reel-item-renderer')) {
    return true;
  }
  if (el.querySelector('ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2, ytd-reel-item-renderer')) {
    return true;
  }
  if (el.closest('ytd-rich-shelf-renderer[is-shorts], ytd-reel-shelf-renderer')) return true;
  return false;
}

export function extractCardChannelUrl(cardEl: HTMLElement): string | undefined {
  for (const selector of CHANNEL_URL_TIER_SELECTORS) {
    for (const el of cardEl.querySelectorAll<HTMLAnchorElement>(selector)) {
      if (el.closest(DESCRIPTION_SNIPPET_ANCESTOR_SELECTOR)) continue;
      if (isInsideCustomShelfCard(el) || el.closest('.ytai-shelf-native-footer, [data-ytai-role]')) {
        continue;
      }
      const normalized = normalizeYouTubeChannelUrl(el.getAttribute('href'));
      if (normalized) return normalized;
    }
  }
  return undefined;
}

export function extractCardAnimatedPreviewUrl(cardEl: HTMLElement): string | undefined {
  for (const img of cardEl.querySelectorAll<HTMLImageElement>('img')) {
    if (isInsideCustomShelfCard(img) || img.closest('.ytai-shelf-native-footer, [data-ytai-role]')) {
      continue;
    }
    const candidate =
      normalizeYouTubeAnimatedPreviewUrl(img.currentSrc) ??
      normalizeYouTubeAnimatedPreviewUrl(img.getAttribute('src'));
    if (candidate) return candidate;
  }
  return undefined;
}

export function findNativeCardMenuButton(
  cardEl: HTMLElement | null | undefined
): HTMLElement | null {
  return findNativeMenuButtonInCard(cardEl);
}

export function extractCardInput(
  cardEl: HTMLElement,
  surface: SurfaceType,
  priority: number
): VideoCardInput | null {
  // Ignore custom fallback cards we ourselves rendered inside our Highlighted Shelf,
  // while still allowing relocated native YouTube cards inside `.ytai-shelf-native-host` to be re-scanned.
  if (isInsideCustomShelfCard(cardEl)) return null;

  // Never scan, filter, or highlight YouTube promoted ads (Mixes, playlists, music, and live videos ARE scanned!)
  if (
    isSponsoredVideoCardElement(cardEl) ||
    cardEl.matches(AD_ELEMENT_SELECTOR) ||
    cardEl.querySelector(AD_ELEMENT_SELECTOR)
  ) {
    return null;
  }

  const anchor = cardEl.querySelector<HTMLAnchorElement>(
    [
      'a#video-title-link',
      'a#video-title',
      'h3 a',
      'a.yt-lockup-metadata-view-model__title',
      'a.yt-lockup-metadata-view-model-wiz__title',
      'a[class*="MetadataTitle"]',
      'a[class*="LockupMetadataViewModelTitle"]',
      'a#thumbnail',
      'a[href*="/watch?v="]',
      'a[href*="/shorts/"]',
      'a[href*="/live/"]',
      'a[href*="/playlist?list="]',
    ].join(', ')
  );
  const href = anchor?.getAttribute('href') ?? '';

  const imgEl = cardEl.querySelector<HTMLImageElement>('img#img, yt-image img, img.yt-core-image');
  const rawImgSrc = imgEl?.currentSrc || imgEl?.src || '';

  // Resolve the underlying 11-char videoId (supporting watch, shorts, live, Mix seed links, and thumbnail URLs)
  let rawVideoId = extractVideoIdFromUrl(href);
  if (!rawVideoId) {
    const videoAnchor = cardEl.querySelector<HTMLAnchorElement>(
      'a[href*="/watch?v="], a[href*="/shorts/"], a[href*="/live/"]'
    );
    rawVideoId = extractVideoIdFromUrl(videoAnchor?.getAttribute('href'));
  }
  if (!rawVideoId && rawImgSrc) {
    rawVideoId = extractYouTubeThumbVideoId(rawImgSrc);
  }

  const listId =
    extractPlaylistIdFromUrl(href) ??
    extractPlaylistIdFromUrl(
      cardEl.querySelector<HTMLAnchorElement>('a[href*="list="]')?.getAttribute('href')
    );
  const rdSeedMatch = listId ? /^RD([a-zA-Z0-9_-]{11})$/.exec(listId) : null;
  const rdSeedVideoId = rdSeedMatch ? rdSeedMatch[1] : null;
  const isRadioRenderer = Boolean(
    cardEl.matches('ytd-radio-renderer, ytd-grid-radio-renderer, ytd-compact-radio-renderer') ||
      cardEl.querySelector('ytd-radio-renderer, ytd-grid-radio-renderer, ytd-compact-radio-renderer')
  );
  const isCollectionCard =
    cardEl.matches(MIX_OR_COLLECTION_CARD_SELECTOR) ||
    Boolean(cardEl.querySelector(MIX_OR_COLLECTION_CARD_SELECTOR)) ||
    href.includes('/playlist?list=');
  // Only classify actual collection/radio cards as Mixes — single-video music cards frequently carry
  // `&list=RD<videoId>&start_radio=1` links without being Mix collection cards!
  const isMixCard = Boolean(
    isRadioRenderer ||
      (isCollectionCard && ((listId && /^RD/i.test(listId)) || /[?&]start_radio=1/i.test(href)))
  );

  if (!rawVideoId && isMixCard && rdSeedVideoId) {
    rawVideoId = rdSeedVideoId;
  }

  // Use a dedicated collection key (`mix:<listId>` / `pl:<listId>`) for Mix & Playlist cards
  // so they never collide with a standalone video sharing the same seed track, while preserving
  // `seedVideoId` for thumbnail fallback and Pass 2 YouTube metadata/category enrichment!
  const videoId =
    isCollectionCard && listId
      ? `${isMixCard ? 'mix' : 'pl'}:${listId}`
      : rawVideoId ?? (listId ? `pl:${listId}` : null);
  if (!videoId) return null;
  const canonicalSeedId = isMixCard && rdSeedVideoId ? rdSeedVideoId : rawVideoId;
  const seedVideoId = canonicalSeedId && videoId !== canonicalSeedId ? canonicalSeedId : undefined;

  const titleEl = cardEl.querySelector(
    [
      '#video-title',
      '#video-title-link',
      'h3 a',
      'h3 span.yt-core-attributed-string',
      'h3',
      '.yt-lockup-metadata-view-model__title',
      '.yt-lockup-metadata-view-model-wiz__title',
      '[class*="MetadataTitle"]',
      '[class*="LockupMetadataViewModelTitle"]',
      '[class*="metadata-view-model"] a[href*="/watch?v="]',
      '[class*="metadata-view-model"] a[href*="/live/"]',
      '[class*="metadata-view-model"] a[href*="/playlist?list="]',
      'span#video-title',
      '#title.ytd-watch-card-compact-video-renderer',
    ].join(', ')
  );
  const titledAnchor = cardEl.querySelector<HTMLAnchorElement>(
    [
      'a[href*="/watch?v="][title]',
      'a[href*="/watch?v="][aria-label]',
      'a[href*="/shorts/"][title]',
      'a[href*="/shorts/"][aria-label]',
      'a[href*="/live/"][title]',
      'a[href*="/live/"][aria-label]',
      'a[href*="/playlist?list="][title]',
      'a[href*="/playlist?list="][aria-label]',
    ].join(', ')
  );
  const rawTitle =
    titleEl?.getAttribute('title')?.trim() ||
    getCleanText(titleEl) ||
    titledAnchor?.getAttribute('title')?.trim() ||
    titledAnchor?.getAttribute('aria-label')?.trim() ||
    anchor?.getAttribute('title')?.trim() ||
    anchor?.getAttribute('aria-label')?.trim() ||
    '';

  // Reject generic ad CTA buttons ("Guarda", "Watch") — NEVER reject Mix or Live titles!
  if (rawTitle && GENERIC_AD_CTA_TITLE_REGEX.test(rawTitle)) {
    return null;
  }
  const title = rawTitle;

  const channelName = extractCardChannelName(cardEl);
  const channelUrl = isCollectionCard ? undefined : extractCardChannelUrl(cardEl);
  const animatedPreviewUrl =
    normalizeYouTubeAnimatedPreviewUrl(rawImgSrc) ?? extractCardAnimatedPreviewUrl(cardEl);

  // Wait until YouTube hydrates at least the title or channel text before evaluating skeleton cards
  if (!title && !channelName) return null;

  const snippetEl = cardEl.querySelector(
    [
      '.metadata-snippet-text',
      '.metadata-snippet-text-navigation',
      '.metadata-snippet-container',
      '.metadata-snippet-container-one-line',
      '#description-text',
      'ytd-video-renderer yt-formatted-string.metadata-snippet-text',
    ].join(', ')
  );
  const snippet = getCleanText(snippetEl) || undefined;

  // Plain hqdefault.jpg without ?sqp= has 25% black letterbox bars and /an_webp/ is a transient hover preview
  const isUnpaddedThumb =
    rawImgSrc.startsWith('http') &&
    !rawImgSrc.includes('pixel') &&
    !rawImgSrc.includes('/an_webp/') &&
    !/\/hqdefault\.jpg$/i.test(rawImgSrc);
  const thumbVideoId = rawVideoId ?? (seedVideoId || undefined);
  const thumbnailUrl = isUnpaddedThumb
    ? rawImgSrc
    : thumbVideoId
      ? buildFallbackThumbnailUrl(thumbVideoId)
      : '';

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
  const rawMetaText = getCleanText(metaEl);
  const metaText =
    rawMetaText && !/^[·•|,:\-\s]+$/.test(rawMetaText)
      ? rawMetaText.replace(/^[·•\s]+|[·•\s]+$/g, '').trim() || undefined
      : undefined;

  const isShort = href.includes('/shorts/');
  const isLiveUrl = href.includes('/live/');
  const isLiveCard =
    isLiveUrl ||
    Boolean(cardEl.querySelector(LIVE_BADGE_SELECTOR)) ||
    Boolean(durationText && LIVE_BADGE_TEXT_REGEX.test(durationText));

  let videoUrl: string;
  if (isShort && rawVideoId) {
    videoUrl = `https://www.youtube.com/shorts/${rawVideoId}`;
  } else if (isLiveUrl && rawVideoId) {
    videoUrl = `https://www.youtube.com/live/${rawVideoId}`;
  } else if (href.includes('/playlist?list=') && listId) {
    videoUrl = `https://www.youtube.com/playlist?list=${encodeURIComponent(listId)}`;
  } else if (rawVideoId && listId) {
    videoUrl = `https://www.youtube.com/watch?v=${rawVideoId}&list=${encodeURIComponent(listId)}`;
  } else if (rawVideoId) {
    videoUrl = `https://www.youtube.com/watch?v=${rawVideoId}`;
  } else {
    videoUrl = `https://www.youtube.com/playlist?list=${encodeURIComponent(listId!)}`;
  }

  const cardTags = extractHashtagsFromText([title, snippet].filter(Boolean).join(' '));
  if (isLiveCard && !cardTags.some((t) => t.toLowerCase() === 'live')) {
    cardTags.push('Live');
  }
  if (isMixCard && !cardTags.some((t) => t.toLowerCase() === 'mix')) {
    cardTags.push('Mix');
  }

  // Strictly verify stamped music attributes against THIS card's exact videoId / seedVideoId so
  // recycled YouTube Polymer DOM nodes after Back/Forward navigation NEVER inherit a previous video's
  // Music category! Also ignore hidden/recycled native badge overlays inside the card.
  let hasMusicCardBadge =
    (!isCollectionCard && hasStampedMusicId(cardEl, 'data-ytai-music', videoId, true)) ||
    (isMixCard && hasStampedMusicId(cardEl, 'data-ytai-music-mix', seedVideoId, true)) ||
    (!isCollectionCard && hasVisibleCardBadge(cardEl, MUSIC_CARD_BADGE_SELECTOR));
  if (!hasMusicCardBadge && !isMixCard && !seedVideoId) {
    const candidateHref =
      href && href.includes('list=RD')
        ? href
        : cardEl.querySelector<HTMLAnchorElement>('a[href*="/watch?v="][href*="list=RD"]')?.getAttribute('href');
    if (candidateHref) {
      try {
        const u = new URL(candidateHref, 'https://www.youtube.com');
        const listParam = u.searchParams.get('list') ?? '';
        const vParam = u.searchParams.get('v') ?? '';
        if (
          vParam === videoId &&
          (listParam === `RD${videoId}` ||
            (u.searchParams.get('start_radio') === '1' && /^RD/.test(listParam)))
        ) {
          hasMusicCardBadge = true;
        }
      } catch {
        // Ignore invalid URL
      }
    }
  }
  if (hasMusicCardBadge && !cardTags.some((t) => t.toLowerCase() === 'music')) {
    cardTags.push('Music');
  }

  return {
    videoId,
    seedVideoId,
    surface,
    title,
    channelName,
    channelUrl,
    animatedPreviewUrl,
    snippet,
    description: snippet,
    tags: cardTags.length > 0 ? cardTags : undefined,
    category: hasMusicCardBadge ? 'Music' : undefined,
    isLive: isLiveCard || undefined,
    isMix: isMixCard || undefined,
    isOfficialMusicTrack: hasMusicCardBadge || undefined,
    thumbnailUrl,
    videoUrl,
    durationText: durationText || (isLiveCard ? 'LIVE' : undefined),
    metaText,
    priority,
  };
}

export type SponsoredCardDetectionReason =
  | 'ad_renderer'
  | 'ad_badge_selector'
  | 'ad_aria_label'
  | 'ad_badge_text';

const NON_VIDEO_AD_BANNER_SELECTOR = [
  'ytd-banner-promo-renderer',
  'ytd-primetime-promo-renderer',
  'ytd-statement-banner-renderer',
  'ytd-brand-video-shelf-renderer',
  'ytd-page-top-ad-layout-renderer',
].join(', ');

const POPULATED_SPONSORED_RENDERER_SELECTOR = [
  'ytd-in-feed-ad-layout-renderer',
  'ytd-promoted-video-renderer',
  'ytd-compact-promoted-video-renderer',
  'ytd-compact-promoted-item-renderer',
  'ytd-promoted-sparkles-web-renderer',
  'ytd-promoted-sparkles-text-search-renderer',
  'ytd-text-image-no-button-layout-renderer',
  'ytd-display-ad-renderer',
  'ytd-companion-slot-renderer',
  'ytd-action-companion-ad-renderer',
  'ytd-image-companion-ad-renderer',
  'ytd-brand-video-singleton-renderer',
  'ytd-video-display-full-buttoned-layout-renderer',
  'ytd-search-pyv-renderer',
  'ytw-ad-slot-renderer',
].join(', ');

const SPONSORED_VIDEO_CONTENT_SELECTOR = [
  POPULATED_SPONSORED_RENDERER_SELECTOR,
  'ytd-ad-inline-playback-meta-block',
  'video-display-full-layout-view-model',
  'video-display-full-buttoned-layout-view-model',
  'video-display-compact-buttoned-layout-view-model',
  'video-display-carousel-buttoned-layout-view-model',
  'ytw-feed-ad-metadata-view-model',
  'ytw-top-landscape-image-layout-view-model',
  'ytw-top-banner-image-text-icon-buttoned-layout-view-model',
  'ytw-square-image-layout-view-model',
  'ad-badge-view-model',
  'yt-ad-badge-view-model',
  'ytw-ad-badge-view-model',
  'feed-ad-metadata-view-model',
  'ad-details-line-view-model',
  'yt-ad-details-line-view-model',
  'ytw-ad-details-line-view-model',
  'ad-avatar-lockup-view-model',
  'yt-ad-avatar-lockup-view-model',
  'ytw-ad-avatar-lockup-view-model',
  'ad-button-view-model',
  'yt-ad-button-view-model',
  'ytw-ad-button-view-model',
  'ad-image-view-model',
  'ytw-ad-image-view-model',
  'ad-metadata-view-model',
  'yt-ad-metadata-view-model',
  'ytw-ad-metadata-view-model',
  'ad-lockup-view-model',
  '[typography="ad-badge-view-model"]',
  '.badge-style-type-ad',
  '#ad-badge',
  '[id*="ad-badge" i]',
  '[class^="ad-badge"]',
  '[class*=" ad-badge"]',
  '[class*="yt-ad-badge"]',
  '[class*="ytAdBadge"]',
  '[class*="AdBadgeViewModel"]',
  'a[href*="googleadservices.com"]',
  'a[href*="doubleclick.net"]',
  'a[href*="/pagead/"]',
  'a[href*="adurl="]',
].join(', ');

const SPONSORED_BADGE_EXCLUSION_SELECTOR = [
  '[data-ytai-role]',
  '#video-title',
  'a#video-title-link',
  'h3',
  'ytd-channel-name',
  'a[href^="/@"]',
  'a[href^="/channel/"]',
  '.yt-lockup-metadata-view-model__title',
  '[class*="MetadataTitle"]',
  '[class*="LockupMetadataViewModelTitle"]',
  '#description-text',
  '.metadata-snippet-text',
].join(', ');

const EXPLICIT_SPONSORED_BADGE_SELECTOR = [
  'badge-shape',
  '.badge',
  '[class*="badge" i]',
  'yt-badge-view-model',
  'ytd-badge-supported-renderer',
  '#ad-badge',
  '[id*="ad-badge" i]',
  '.badge-style-type-ad',
].join(', ');

const SPONSORED_CARD_BADGE_SELECTOR = [
  EXPLICIT_SPONSORED_BADGE_SELECTOR,
  '[role="text"]',
  'span.yt-core-attributed-string',
  'span.ytAttributedStringHost',
  'yt-formatted-string',
].join(', ');

const AD_VIEW_MODEL_TAG_RE = /^(?:ad|yt-ad|ytw-|video-display-)/i;

function isPopulatedAdSlotRenderer(slotEl: Element, scopeRoot: Element): boolean {
  if (!isNodeVisibleWithinScope(slotEl, scopeRoot, false)) return false;
  if (
    slotEl.matches(NON_VIDEO_AD_BANNER_SELECTOR) ||
    (slotEl.querySelector(NON_VIDEO_AD_BANNER_SELECTOR) &&
      !slotEl.querySelector(POPULATED_SPONSORED_RENDERER_SELECTOR))
  ) {
    return false;
  }
  for (const child of slotEl.querySelectorAll('*')) {
    if (child.closest('[data-ytai-role]')) continue;
    if (!isNodeVisibleWithinScope(child, slotEl, false)) continue;
    if (
      child.matches(POPULATED_SPONSORED_RENDERER_SELECTOR) ||
      child.matches('a, button, img, video') ||
      AD_VIEW_MODEL_TAG_RE.test(child.tagName)
    ) {
      return true;
    }
    for (const node of child.childNodes) {
      if (node.nodeType === 3 && node.textContent && node.textContent.trim().length > 0) {
        return true;
      }
    }
  }
  for (const node of slotEl.childNodes) {
    if (node.nodeType === 3 && node.textContent && node.textContent.trim().length > 0) {
      return true;
    }
  }
  return false;
}

export function detectSponsoredVideoCard(
  cardEl: HTMLElement | null | undefined
): SponsoredCardDetectionReason | null {
  if (!cardEl || !cardEl.isConnected) return null;
  if (isInsideCustomShelfCard(cardEl)) return null;
  if (isInsideHiddenYouTubePage(cardEl) || isElementHiddenByCss(cardEl)) return null;

  if (
    cardEl.matches(NON_VIDEO_AD_BANNER_SELECTOR) ||
    (cardEl.querySelector(NON_VIDEO_AD_BANNER_SELECTOR) &&
      !cardEl.querySelector(POPULATED_SPONSORED_RENDERER_SELECTOR))
  ) {
    return null;
  }

  if (cardEl.matches(POPULATED_SPONSORED_RENDERER_SELECTOR)) {
    const hasContent =
      cardEl.children.length > 0 || (cardEl.textContent?.trim().length ?? 0) > 0;
    return hasContent ? 'ad_renderer' : null;
  }

  if (cardEl.tagName.toLowerCase() === 'ytd-ad-slot-renderer') {
    if (isPopulatedAdSlotRenderer(cardEl, cardEl)) {
      return 'ad_renderer';
    }
  }

  for (const slot of cardEl.querySelectorAll('ytd-ad-slot-renderer')) {
    if (slot.closest('[data-ytai-role]')) continue;
    if (isPopulatedAdSlotRenderer(slot, cardEl)) {
      return 'ad_renderer';
    }
  }

  for (const node of cardEl.querySelectorAll(SPONSORED_VIDEO_CONTENT_SELECTOR)) {
    if (node.closest('[data-ytai-role]')) continue;
    if (!isNodeVisibleWithinScope(node, cardEl, false)) continue;
    if (node.matches(POPULATED_SPONSORED_RENDERER_SELECTOR)) {
      const hasContent =
        node.children.length > 0 || (node.textContent?.trim().length ?? 0) > 0;
      if (hasContent) return 'ad_renderer';
      continue;
    }
    return 'ad_badge_selector';
  }

  for (const ariaNode of cardEl.querySelectorAll('[aria-label]')) {
    if (ariaNode.closest(SPONSORED_BADGE_EXCLUSION_SELECTOR)) continue;
    const ariaLabel = ariaNode.getAttribute('aria-label');
    const trimmed = ariaLabel?.trim();
    if (!trimmed) continue;
    if (
      !SHORTS_AD_ARIA_LABELS.has(trimmed.toLowerCase()) &&
      !SPONSORED_BADGE_TEXT_REGEX.test(trimmed)
    ) {
      continue;
    }
    if (isNodeVisibleWithinScope(ariaNode, cardEl, false)) {
      return 'ad_aria_label';
    }
  }

  for (const badgeNode of cardEl.querySelectorAll(SPONSORED_CARD_BADGE_SELECTOR)) {
    if (badgeNode.closest(SPONSORED_BADGE_EXCLUSION_SELECTOR)) continue;
    if (
      badgeNode.children.length > 2 &&
      !badgeNode.matches(EXPLICIT_SPONSORED_BADGE_SELECTOR)
    ) {
      continue;
    }
    const text = getCleanText(badgeNode);
    if (!text || text.length > 64) continue;
    const matchesFullSponsored = SPONSORED_BADGE_TEXT_REGEX.test(text);
    const matchesShortAd =
      !matchesFullSponsored &&
      SHORT_AD_ONLY_BADGE_REGEX.test(text) &&
      (badgeNode.matches(EXPLICIT_SPONSORED_BADGE_SELECTOR) ||
        Boolean(badgeNode.closest(EXPLICIT_SPONSORED_BADGE_SELECTOR)));
    if ((matchesFullSponsored || matchesShortAd) && isNodeVisibleWithinScope(badgeNode, cardEl, false)) {
      return 'ad_badge_text';
    }
  }

  return null;
}

export function isSponsoredVideoCardElement(cardEl: HTMLElement | null | undefined): boolean {
  return detectSponsoredVideoCard(cardEl) !== null;
}

export function extractSponsoredCardMeta(cardEl: HTMLElement): {
  videoId: string | null;
  title: string;
  channelName: string;
} {
  let videoId: string | null = null;
  for (const anchor of cardEl.querySelectorAll<HTMLAnchorElement>(
    'a[href*="/watch?v="], a[href*="/shorts/"]'
  )) {
    if (anchor.closest('[data-ytai-role]')) continue;
    const vid = extractVideoIdFromUrl(anchor.getAttribute('href'));
    if (vid) {
      videoId = vid;
      break;
    }
  }

  let title = '';
  for (const el of cardEl.querySelectorAll(
    '#video-title, a#video-title-link, h3, #title, [class*="MetadataTitle"], [class*="LockupMetadataViewModelTitle"]'
  )) {
    if (el.closest('[data-ytai-role]')) continue;
    const t = getCleanText(el);
    if (t && !GENERIC_AD_CTA_TITLE_REGEX.test(t) && !SPONSORED_BADGE_TEXT_REGEX.test(t)) {
      title = t;
      break;
    }
  }

  let channelName = '';
  for (const el of cardEl.querySelectorAll(
    'ytd-channel-name, #byline-container, #advertiser-name, [class*="advertiser"], feed-ad-metadata-view-model span, ytw-feed-ad-metadata-view-model span, ad-avatar-lockup-view-model span, ytw-ad-avatar-lockup-view-model span'
  )) {
    if (el.closest('[data-ytai-role]')) continue;
    const c = getCleanText(el);
    if (
      c &&
      !SPONSORED_BADGE_TEXT_REGEX.test(c) &&
      !SHORT_AD_ONLY_BADGE_REGEX.test(c) &&
      !GENERIC_AD_CTA_TITLE_REGEX.test(c)
    ) {
      channelName = c;
      break;
    }
  }

  return { videoId, title, channelName };
}

const SHORTS_AD_ELEMENT_SELECTOR = [
  AD_STRUCTURAL_ELEMENT_SELECTOR,
  '[is-ad]',
  'ytd-reel-video-ad-renderer',
  'ytd-shorts-ad-renderer',
  'shorts-ad-renderer',
  'ytd-reel-ad-renderer',
  'reel-ad-renderer',
  'reel-ad-overlay-renderer',
  'yt-shorts-ad-overlay-renderer',
  'shorts-ad-overlay-renderer',
  'ad-button-view-model',
  'yt-ad-button-view-model',
  'ytw-ad-button-view-model',
  'ad-cta-button-view-model',
  'yt-ad-cta-button-view-model',
  'ytw-ad-cta-button-view-model',
  'ad-hover-text-button-view-model',
  'ytw-ad-hover-text-button-view-model',
  'ad-avatar-lockup-view-model',
  'yt-ad-avatar-lockup-view-model',
  'ytw-ad-avatar-lockup-view-model',
  'ytw-ad-slot-renderer',
  'ad-details-line-view-model',
  'yt-ad-details-line-view-model',
  'ytw-ad-details-line-view-model',
  'ad-metadata-view-model',
  'yt-ad-metadata-view-model',
  'ytw-ad-metadata-view-model',
  'ad-player-overlay-view-model',
  'yt-ad-player-overlay-view-model',
  'ytw-ad-player-overlay-view-model',
  'ad-duration-remaining-view-model',
  'ytw-ad-duration-remaining-view-model',
  'ad-info-view-model',
  'ytw-ad-info-view-model',
  'ytd-ad-inline-playback-meta-block',
  'yt-ads-engagement-panel-content-renderer',
  'ytd-reel-player-overlay-renderer[is-ad]',
  'reel-player-overlay-renderer[is-ad]',
  'yt-shorts-ad-overlay',
  'shorts-ad-overlay',
  '[class*="shorts-ad-"]',
  '[class*="ShortsAdOverlay"]',
  '[class*="ShortsAdRenderer"]',
  '[class*="reel-ad-"]',
  '[class*="ReelAdOverlay"]',
  '[class*="ReelAdRenderer"]',
  '[class^="ad-avatar"]',
  '[class*=" ad-avatar"]',
  '[class*="yt-ad-avatar"]',
  '[class*="AdAvatarLockup"]',
  '[class*="AdAvatar"]',
  '[class^="ad-button"]',
  '[class*=" ad-button"]',
  '[class*="yt-ad-button"]',
  '[class*="AdButtonViewModel"]',
  '[class*="AdButton"]',
  '[class*="AdCtaButton"]',
  '[class^="ad-details-line"]',
  '[class*=" ad-details-line"]',
  '[class*="yt-ad-details-line"]',
  '[class*="AdDetailsLineViewModel"]',
  '[class*="AdDetailsLine"]',
  '[class*="AdMetadataViewModel"]',
  '[class*="AdPlayerOverlay"]',
  '[class*="SponsoredBadge"]',
  '[class*="sponsored-badge"]',
  'a[href*="googleadservices.com"]',
  'a[href*="doubleclick.net"]',
  'a[href*="/pagead/"]',
  'a[href*="adurl="]',
].join(', ');

const SHORTS_AD_ARIA_LABELS: ReadonlySet<string> = new Set([
  'sponsored',
  'sponsorizzato',
  'anzeige',
  'gesponsert',
  'werbung',
  'gesponsord',
  'advertentie',
  'sponsorisé',
  'sponsorise',
  'annonce',
  'publicité',
  'patrocinado',
  'anuncio',
  'anúncio',
  'publicidad',
  'annuncio',
  'promoted',
  'reklama',
  'sponsorowane',
  'sponsoreret',
  'sponsrad',
  'sponsorisert',
  'annonse',
  'mainos',
  'sponsorlu',
  'sponzorováno',
  'sponzorirano',
  'hirdetés',
  'реклама',
  'оголошення',
  'διαφήμιση',
  'מודעה',
  'スポンサー',
  '広告',
  '광고',
  '贊助',
  '赞助',
  '廣告',
  '广告',
  'إعلان',
  'ممول',
  'प्रायोजित',
  'विज्ञापन',
  'โฆษณา',
  'quảng cáo',
  'được tài trợ',
  'iklan',
  'bersponsor',
]);

const SPONSORED_BADGE_TEXT_REGEX =
  /^(?:sponsored(?:\s+ad)?|sponsorizzato|anzeige|gesponsert|werbung|gesponsord|advertentie|sponsoris[eé]|annonce|publicit[eé]|patrocinado|an[uú]ncio|publicidad|promoted|annuncio|sponsoreret|sponsrad|sponset|sponsorisert|annonse|annons|mainos|sponsoroitu|sponsorlu|reklam|sponsorowane|reklama|sponzorov[aá]no|sponzorovan[eé]|sponzorirano|hirdet[eé]s|szponzor[aá]lt|sponsorizat|reclam[aă]|реклама|оголошення|спонзорисано|διαφήμιση|χορηγούμενο|מודעה|ממומן|スポンサー|広告|プロモーション|광고|스폰서|贊助|赞助|廣告|广告|إعلان|ممول|محتوى ممول|प्रायोजित|विज्ञापन|โฆษณา|ได้รับการสนับสนุน|được tài trợ|tin tài trợ|quảng cáo|bersponsor|disponsori|iklan|naka-sponsor)(?:\s*[·•|—–-].{0,56})?$/i;

const SHORT_AD_ONLY_BADGE_REGEX = /^(?:ad|ads)(?:\s*[·•|—–-].{0,56})?$/i;

const SHORTS_AD_BADGE_NODE_SELECTOR = [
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
  'yt-reel-channel-bar-view-model div',
  'yt-reel-metapanel-view-model span',
  'reel-metapanel-view-model span',
  '#metapanel span',
  'ytd-reel-player-overlay-renderer span',
  'reel-player-overlay-renderer span',
  '#overlay span.yt-core-attributed-string',
  '#overlay span.ytAttributedStringHost',
  '#ads-overlay span',
  '#ads-overlay div',
  '#ads-overlay a',
  '#ads-overlay button',
  'span.yt-core-attributed-string',
  'span.ytAttributedStringHost',
  'yt-formatted-string',
  '[role="text"]',
  '[aria-label]:not(button):not(a):not(yt-icon-button):not(input)',
].join(', ');

const SHORTS_AD_ROOT_TAG_SELECTOR =
  'ytd-reel-video-ad-renderer, ytd-ad-slot-renderer, ytd-shorts-ad-renderer, shorts-ad-renderer, ytd-reel-ad-renderer, reel-ad-renderer';

const SHORTS_PRIMARY_REEL_SELECTOR =
  'ytd-reel-video-renderer, ytd-reel-video-renderer-cow, ytd-reel-video-ad-renderer';

const SHORTS_AD_OWN_OVERLAY_EXCLUDED =
  '[data-ytai-role="mask-overlay"], [data-ytai-role="revealed-shorts-frame"], [data-ytai-role="rehide-chip"], [data-ytai-role="revealed-filter-pills"], [data-ytai-role="highlighted-shorts-frame"], [data-ytai-role="highlighted-shorts-pills"], [data-ytai-role="shorts-highlight-queue"], #shorts-player';

const SHORTS_AD_BADGE_EXCLUDED = `${SHORTS_AD_OWN_OVERLAY_EXCLUDED}, yt-shorts-video-title-view-model, h2`;

const EXPLICIT_SHORT_AD_BADGE_CONTAINER_SELECTOR =
  'badge-shape, .badge, [class*="badge" i], #ads-overlay';

const PLAYER_ACTIVE_AD_OVERLAY_SELECTOR =
  '.ytp-ad-player-overlay, .ytp-ad-player-overlay-layout, .ytp-ad-badge, .ytp-ad-simple-ad-badge, .ytp-ad-visit-advertiser-button';

export type ShortsAdDetectionReason =
  | 'dom_attr'
  | 'polymer_attr'
  | 'dom_selector'
  | 'dom_badge_text'
  | 'cow_sibling_selector'
  | 'cow_sibling_badge_text'
  | 'player_ad_state';

export function isStandaloneShortsReelElement(el: HTMLElement): boolean {
  if (el.tagName.toLowerCase() !== 'ytd-ad-slot-renderer') return true;
  const slot = el.closest<HTMLElement>('.reel-video-in-sequence-new, .reel-video-in-sequence');
  if (!slot) return true;
  return slot.querySelector(SHORTS_PRIMARY_REEL_SELECTOR) === null;
}

/**
 * Returns the single-owner slot/overlay wrapper around a Shorts reel (e.g. `#reel-overlay-container`
 * or `.reel-video-in-sequence-new` in YouTube COW Shorts DOM) ONLY when that container owns
 * exclusively this one reel, preventing any cross-reel leakage.
 */
export function getSingleOwnerShortsOverlayScope(reelEl: HTMLElement): HTMLElement | null {
  const parent = reelEl.parentElement;
  const slot = reelEl.closest<HTMLElement>('.reel-video-in-sequence-new, .reel-video-in-sequence');

  // Prefer the tighter #reel-overlay-container over the full .reel-video-in-sequence-new slot
  // (which also wraps #shorts-player's large DOM subtree) whenever no direct sibling ad container
  // sits outside #reel-overlay-container inside the slot.
  if (parent && parent.id === 'reel-overlay-container') {
    const primaryCount = parent.querySelectorAll(SHORTS_PRIMARY_REEL_SELECTOR).length;
    if (
      primaryCount === 1 ||
      (primaryCount === 0 && parent.querySelectorAll(YT_SELECTORS.shortsRenderer).length === 1)
    ) {
      const slotHasExternalAdSibling = Boolean(
        slot &&
          slot !== parent &&
          Array.from(slot.children).some(
            (child) =>
              child !== parent &&
              (child.id === 'ads-overlay' ||
                child.matches('ytd-ad-slot-renderer, ytw-ad-slot-renderer, ytd-reel-video-ad-renderer'))
          )
      );
      if (!slotHasExternalAdSibling) {
        return parent;
      }
    }
  }

  if (slot) {
    const primaryCount = slot.querySelectorAll(SHORTS_PRIMARY_REEL_SELECTOR).length;
    if (
      primaryCount === 1 ||
      (primaryCount === 0 && slot.querySelectorAll(YT_SELECTORS.shortsRenderer).length === 1)
    ) {
      return slot;
    }
  }
  return null;
}

function isElementHiddenByCssWithinScope(
  el: Element,
  scopeRoot: Element,
  checkVisualHidden = false
): boolean {
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return false;
  }
  let cur: Element | null = el;
  while (cur && cur.nodeType === 1 && cur !== scopeRoot) {
    try {
      const cs = window.getComputedStyle(cur);
      if (cs.display === 'none') {
        return true;
      }
      if (checkVisualHidden && (cs.visibility === 'hidden' || cs.opacity === '0')) {
        return true;
      }
    } catch {
      // Ignore computed style failures in detached environments
    }
    cur = cur.parentElement;
  }
  return false;
}

function isNodeVisibleWithinScope(
  node: Element,
  scopeRoot: Element,
  checkVisualHidden = false
): boolean {
  return (
    !isHiddenWithinCard(node, scopeRoot) &&
    !isElementHiddenByCssWithinScope(node, scopeRoot, checkVisualHidden)
  );
}

function matchesShortsAdSelectorInScope(
  scopeRoot: HTMLElement,
  skipInsideEl?: HTMLElement,
  checkVisualHidden = false
): boolean {
  const adNodes = scopeRoot.querySelectorAll(SHORTS_AD_ELEMENT_SELECTOR);
  for (const adNode of adNodes) {
    if (skipInsideEl && (adNode === skipInsideEl || skipInsideEl.contains(adNode))) {
      continue;
    }
    if (adNode.closest(SHORTS_AD_OWN_OVERLAY_EXCLUDED)) {
      continue;
    }
    if (!isNodeVisibleWithinScope(adNode, scopeRoot, checkVisualHidden)) {
      continue;
    }
    return true;
  }
  const ariaNodes = scopeRoot.querySelectorAll('[aria-label]');
  for (const ariaNode of ariaNodes) {
    const ariaLabel = ariaNode.getAttribute('aria-label');
    if (!ariaLabel || !SHORTS_AD_ARIA_LABELS.has(ariaLabel.toLowerCase())) {
      continue;
    }
    if (skipInsideEl && (ariaNode === skipInsideEl || skipInsideEl.contains(ariaNode))) {
      continue;
    }
    if (ariaNode.closest(SHORTS_AD_OWN_OVERLAY_EXCLUDED)) {
      continue;
    }
    if (!isNodeVisibleWithinScope(ariaNode, scopeRoot, checkVisualHidden)) {
      continue;
    }
    return true;
  }
  return false;
}

const FUTURE_AD_CUSTOM_TAG_RE = /^(?:ad|yt-ad|ytw-ad|ytd-ad|ytm-ad|shorts-ad|reel-ad)-/i;

function hasVisibleFutureAdTagInAdsOverlay(
  scopeRoot: HTMLElement,
  skipInsideEl?: HTMLElement,
  checkVisualHidden = false
): boolean {
  const adsOverlays = scopeRoot.querySelectorAll<HTMLElement>('#ads-overlay');
  for (const overlay of adsOverlays) {
    if (skipInsideEl && (overlay === skipInsideEl || skipInsideEl.contains(overlay))) {
      continue;
    }
    if (overlay.childElementCount === 0) continue;
    if (!isNodeVisibleWithinScope(overlay, scopeRoot, checkVisualHidden)) continue;
    for (const child of overlay.querySelectorAll('*')) {
      if (!FUTURE_AD_CUSTOM_TAG_RE.test(child.tagName)) continue;
      if (child.closest(SHORTS_AD_OWN_OVERLAY_EXCLUDED)) continue;
      if (isNodeVisibleWithinScope(child, overlay, checkVisualHidden)) {
        return true;
      }
    }
  }
  return false;
}

function matchesShortsAdBadgeTextInScope(
  scopeRoot: HTMLElement,
  skipInsideEl?: HTMLElement,
  checkVisualHidden = false
): boolean {
  const badgeNodes = scopeRoot.querySelectorAll(SHORTS_AD_BADGE_NODE_SELECTOR);
  for (const node of badgeNodes) {
    if (skipInsideEl && (node === skipInsideEl || skipInsideEl.contains(node))) {
      continue;
    }
    if (node.closest(SHORTS_AD_BADGE_EXCLUDED)) {
      continue;
    }
    const ariaLabel = node.getAttribute('aria-label')?.replace(/\s+/g, ' ').trim() ?? '';
    const canCheckAria =
      Boolean(ariaLabel) &&
      ariaLabel.length <= 72 &&
      !node.matches('a[href*="/shorts/"], a[href*="/watch?v="]');
    const txt = node.children.length <= 2 ? getCleanText(node) : '';
    const canCheckText = Boolean(txt) && txt.length <= 72;
    if (!canCheckAria && !canCheckText) continue;

    let matchedText =
      (canCheckAria && SPONSORED_BADGE_TEXT_REGEX.test(ariaLabel)) ||
      (canCheckText && SPONSORED_BADGE_TEXT_REGEX.test(txt));
    if (!matchedText) {
      const maybeShortAd =
        (canCheckAria && SHORT_AD_ONLY_BADGE_REGEX.test(ariaLabel)) ||
        (canCheckText && SHORT_AD_ONLY_BADGE_REGEX.test(txt));
      if (
        maybeShortAd &&
        (node.matches(EXPLICIT_SHORT_AD_BADGE_CONTAINER_SELECTOR) ||
          Boolean(node.closest(EXPLICIT_SHORT_AD_BADGE_CONTAINER_SELECTOR)))
      ) {
        matchedText = true;
      }
    }
    if (!matchedText) continue;

    // Defer expensive computed-style visibility check until a candidate actually matched text/aria-label
    if (!isNodeVisibleWithinScope(node, scopeRoot, checkVisualHidden)) {
      continue;
    }
    return true;
  }
  return false;
}

export function hasShortsPlayerAdState(playerEl: HTMLElement): boolean {
  if (
    playerEl.classList.contains('ad-showing') ||
    playerEl.classList.contains('ad-interrupting')
  ) {
    return true;
  }
  const playerAdOverlay = playerEl.querySelector(PLAYER_ACTIVE_AD_OVERLAY_SELECTOR);
  if (
    playerAdOverlay &&
    isNodeVisibleWithinScope(playerAdOverlay, playerEl) &&
    getCleanText(playerAdOverlay).length > 0
  ) {
    return true;
  }
  return false;
}

const ORGANIC_SHORTS_CHANNEL_SELECTOR = [
  'yt-reel-channel-bar-view-model a',
  'yt-reel-channel-bar-view-model',
  'reel-channel-bar-view-model a',
  'reel-channel-bar-view-model',
  '.ytReelChannelBarViewModelChannelName a',
  '.ytReelChannelBarViewModelChannelName span',
  'ytd-channel-name a',
  'ytd-channel-name #text',
  '#channel-name a',
].join(', ');

/**
 * Returns true when `reelEl` (or its single-owner COW overlay container) renders a visible
 * organic creator channel bar outside `#ads-overlay`, `#shorts-player`, and Picalu's own
 * overlays. Used to guard ephemeral shared-`#shorts-player` `player_ad_state` and stale
 * `meta_is_ad` transitions from falsely flagging organic Shorts.
 */
export function hasVisibleOrganicShortsChannel(reelEl: HTMLElement): boolean {
  const checkVisualHidden = reelEl.getAttribute('data-ytai-masked') !== 'true';
  const scopes: HTMLElement[] = [reelEl];
  const siblingScope = getSingleOwnerShortsOverlayScope(reelEl);
  if (siblingScope) {
    scopes.push(siblingScope);
  }
  for (const scope of scopes) {
    for (const node of scope.querySelectorAll(ORGANIC_SHORTS_CHANNEL_SELECTOR)) {
      if (node.closest(SHORTS_AD_OWN_OVERLAY_EXCLUDED) || node.closest('#ads-overlay')) {
        continue;
      }
      if (!isNodeVisibleWithinScope(node, scope, checkVisualHidden)) {
        continue;
      }
      const txt = getCleanText(node);
      if (txt && !SPONSORED_BADGE_TEXT_REGEX.test(txt) && !SHORT_AD_ONLY_BADGE_REGEX.test(txt)) {
        return true;
      }
    }
  }
  return false;
}

export function detectShortsAdReason(reelEl: HTMLElement): ShortsAdDetectionReason | null {
  if (reelEl.getAttribute('data-ytai-reel-ad') === 'true') {
    return 'polymer_attr';
  }
  if (reelEl.hasAttribute('is-ad') || reelEl.matches(SHORTS_AD_ROOT_TAG_SELECTOR)) {
    return 'dom_attr';
  }
  // On unmasked reels, also treat CSS visibility:hidden / opacity:0 as hidden so inactive YouTube
  // ad placeholders never trigger false positives. While Picalu itself masks a reel, skip the
  // visibility/opacity check because Picalu's own stylesheet hides underlying nodes & #ads-overlay.
  const checkVisualHidden = reelEl.getAttribute('data-ytai-masked') !== 'true';
  // Ignore our own mask/revealed/highlight overlays, hidden placeholders, and the shared #shorts-player so we never self-match or cross-match reels
  if (
    matchesShortsAdSelectorInScope(reelEl, undefined, checkVisualHidden) ||
    hasVisibleFutureAdTagInAdsOverlay(reelEl, undefined, checkVisualHidden)
  ) {
    return 'dom_selector';
  }
  // Check lightweight badge/subtitle/metapanel nodes inside the reel overlay for localized "Sponsored"/"Sponsorizzato"
  if (matchesShortsAdBadgeTextInScope(reelEl, undefined, checkVisualHidden)) {
    return 'dom_badge_text';
  }
  // In YouTube COW Shorts DOM (<ytd-reel-video-renderer-cow>), YouTube mounts #ads-overlay and
  // ad badge/slot overlays as siblings inside the single-owner #reel-overlay-container / sequence slot.
  const siblingScope = getSingleOwnerShortsOverlayScope(reelEl);
  if (siblingScope) {
    if (
      matchesShortsAdSelectorInScope(siblingScope, reelEl, checkVisualHidden) ||
      hasVisibleFutureAdTagInAdsOverlay(siblingScope, reelEl, checkVisualHidden)
    ) {
      return 'cow_sibling_selector';
    }
    if (matchesShortsAdBadgeTextInScope(siblingScope, reelEl, checkVisualHidden)) {
      return 'cow_sibling_badge_text';
    }
  }
  // Ephemeral player-level ad signal on #shorts-player ONLY when #shorts-player is hosted inside
  // this reel (never persisted into metaByVideoId, so scrolling off immediately clears it).
  const playerInReel = reelEl.querySelector<HTMLElement>('#shorts-player');
  if (playerInReel && !isHiddenWithinCard(playerInReel, reelEl)) {
    if (hasShortsPlayerAdState(playerInReel)) {
      return 'player_ad_state';
    }
  }
  return null;
}

export function isShortsAdElement(reelEl: HTMLElement): boolean {
  return detectShortsAdReason(reelEl) !== null;
}

/**
 * Extracts best-effort advertiser/channel name and caption from a Shorts Ad reel
 * (including COW sibling `#ads-overlay` / `#reel-overlay-container`, while strictly
 * excluding our own mask overlay and the shared `#shorts-player`).
 */
export function extractShortsAdMeta(
  reelEl: HTMLElement,
  metaFallback?: ShortMetaFallback
): { title: string; channelName: string } {
  const scopes: HTMLElement[] = [reelEl];
  const siblingScope = getSingleOwnerShortsOverlayScope(reelEl);
  if (siblingScope) {
    scopes.push(siblingScope);
  }

  const findOwnText = (selector: string): string => {
    for (const scope of scopes) {
      const nodes = scope.querySelectorAll(selector);
      for (const node of nodes) {
        if (node.closest(SHORTS_AD_OWN_OVERLAY_EXCLUDED)) {
          continue;
        }
        if (!isNodeVisibleWithinScope(node, scope)) {
          continue;
        }
        const txt = getCleanText(node);
        if (txt && !SPONSORED_BADGE_TEXT_REGEX.test(txt) && !SHORT_AD_ONLY_BADGE_REGEX.test(txt)) {
          return txt;
        }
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
      '#ads-overlay h2',
      '#ads-overlay [class*="title" i]',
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
  category?: string;
  structuredInfo?: import('../shared/types').StructuredVideoInfoItem[];
  isLive?: boolean;
  isAd?: boolean;
  isAgeRestricted?: boolean;
  metadataFromPage?: boolean;
}

function extractYouTubeThumbVideoId(urlOrStyle: string | null | undefined): string | null {
  if (!urlOrStyle) return null;
  const m = /\/(?:vi(?:_webp)?|an_webp)\/([a-zA-Z0-9_-]{11})\//.exec(urlOrStyle);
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

export function isInsideHiddenYouTubePage(el: Element): boolean {
  let cur: Element | null = el;
  while (cur) {
    if (cur.hasAttribute('hidden')) return true;
    const isCollapsedShelfList =
      cur.classList?.contains('ytai-shelf-grid') || cur.classList?.contains('ytai-shelf-list');
    if (!isCollapsedShelfList) {
      const styleAttr = cur.getAttribute('style');
      if (styleAttr && /display\s*:\s*none/i.test(styleAttr)) return true;
    }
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

export function isInsideSearchSecondaryPanel(el: Element): boolean {
  return Boolean(
    el.closest(
      'ytd-secondary-search-container-renderer, ytd-universal-watch-card-renderer, ytd-search #secondary'
    )
  );
}

export function findFeedScanRoot(): ParentNode | null {
  if (isSearchResultsPage()) {
    for (const sel of ['ytd-search[role="main"]:not([hidden])', 'ytd-search:not([hidden])']) {
      const searchCandidates = document.querySelectorAll(sel);
      for (const el of searchCandidates) {
        if (!isInsideHiddenYouTubePage(el)) return el;
      }
    }
    // Wait for ytd-search instead of leaking cards from hidden ytd-browse
    if (document.querySelector('ytd-browse, ytd-search')) return null;
    return document;
  }

  for (const sel of ['ytd-browse[role="main"]:not([hidden])', 'ytd-browse:not([hidden])']) {
    const browseCandidates = document.querySelectorAll(sel);
    for (const el of browseCandidates) {
      if (!isInsideHiddenYouTubePage(el)) return el;
    }
  }
  if (document.querySelector('ytd-browse, ytd-search')) return null;
  return document;
}

function isElementHiddenByCss(el: Element): boolean {
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return false;
  }
  let cur: Element | null = el;
  while (cur && cur.nodeType === 1) {
    const isCollapsedShelfList =
      cur.classList?.contains('ytai-shelf-grid') || cur.classList?.contains('ytai-shelf-list');
    if (!isCollapsedShelfList) {
      try {
        if (window.getComputedStyle(cur).display === 'none') {
          return true;
        }
      } catch {
        // Ignore computed style failures in detached environments
      }
    }
    if (cur === document.documentElement) break;
    cur = cur.parentElement;
  }
  return false;
}

function hasVisibleSidebarCard(root: Element): boolean {
  for (const card of root.querySelectorAll(YT_SELECTORS.sidebarCards)) {
    if (!isInsideHiddenYouTubePage(card) && !isElementHiddenByCss(card)) {
      return true;
    }
  }
  return false;
}

export function findSidebarScanRoot(): ParentNode | null {
  const selectors = [
    'ytd-watch-flexy:not([hidden]) #related',
    'ytd-watch-grid:not([hidden]) #related',
    'ytd-watch-flexy:not([hidden]) ytd-watch-next-secondary-results-renderer',
    'ytd-watch-grid:not([hidden]) ytd-watch-next-secondary-results-renderer',
    '#related',
    'ytd-watch-next-secondary-results-renderer',
  ] as const;

  const seen = new Set<HTMLElement>();
  const visibleCandidates: HTMLElement[] = [];
  for (const sel of selectors) {
    for (const el of document.querySelectorAll<HTMLElement>(sel)) {
      if (seen.has(el)) continue;
      seen.add(el);
      if (isInsideHiddenYouTubePage(el) || isElementHiddenByCss(el)) continue;
      visibleCandidates.push(el);
    }
  }

  if (visibleCandidates.length > 0) {
    // 1. Prefer the container that actually holds visible sidebar video cards
    const withCards = visibleCandidates.find((el) => hasVisibleSidebarCard(el));
    if (withCards) return withCards;

    // 2. Next prefer a container that holds or is the secondary results renderer / #items
    const withSecondaryList = visibleCandidates.find(
      (el) =>
        el.matches('ytd-watch-next-secondary-results-renderer') ||
        Boolean(el.querySelector('ytd-watch-next-secondary-results-renderer, #items'))
    );
    if (withSecondaryList) return withSecondaryList;

    // 3. Next prefer desktop #secondary over #primary #below #related
    const inSecondary = visibleCandidates.find((el) => Boolean(el.closest('#secondary')));
    if (inSecondary) return inSecondary;

    return visibleCandidates[0];
  }

  if (document.querySelector('ytd-watch-flexy, ytd-watch-grid')) return null;
  return document;
}

export function findSidebarSponsoredScanRoot(): ParentNode | null {
  const selectors = [
    'ytd-watch-flexy:not([hidden]) #secondary-inner',
    'ytd-watch-flexy:not([hidden]) #secondary',
    'ytd-watch-grid:not([hidden]) #secondary-inner',
    'ytd-watch-grid:not([hidden]) #secondary',
  ] as const;

  for (const sel of selectors) {
    for (const el of document.querySelectorAll<HTMLElement>(sel)) {
      if (!isInsideHiddenYouTubePage(el) && !isElementHiddenByCss(el)) {
        return el;
      }
    }
  }

  return findSidebarScanRoot();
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
    'ytd-browse[role="main"]:not([hidden]) ytd-rich-grid-renderer',
    'ytd-browse[role="main"]:not([hidden]) ytd-section-list-renderer',
    'ytd-browse:not([hidden]) ytd-rich-grid-renderer',
    'ytd-browse:not([hidden]) ytd-section-list-renderer',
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

const SIDEBAR_MOUNT_EXCLUDED_ANCESTORS =
  'yt-horizontal-list-renderer, ytd-menu-popup-renderer, yt-chip-cloud-renderer';

export function findSidebarShelfMountTarget(): HTMLElement | null {
  const root = findSidebarScanRoot();
  if (!root) return null;

  if (root instanceof HTMLElement) {
    const isSecondaryRenderer = root.matches('ytd-watch-next-secondary-results-renderer');
    const scopedSelectors = isSecondaryRenderer
      ? [':scope > #items', ':scope > #contents', '#items']
      : [
          'ytd-watch-next-secondary-results-renderer > #items',
          'ytd-watch-next-secondary-results-renderer > #contents',
          'ytd-watch-next-secondary-results-renderer #items',
          '#items',
          'ytd-watch-next-secondary-results-renderer',
        ];
    for (const sel of scopedSelectors) {
      for (const el of root.querySelectorAll<HTMLElement>(sel)) {
        if (sel.includes('#items') || sel.includes('#contents')) {
          if (el.closest(SIDEBAR_MOUNT_EXCLUDED_ANCESTORS)) continue;
        }
        if (!isInsideHiddenYouTubePage(el) && !isElementHiddenByCss(el)) {
          return el;
        }
      }
    }
    return root;
  }

  for (const sel of [
    '#related #items',
    'ytd-watch-next-secondary-results-renderer > #items',
    'ytd-watch-next-secondary-results-renderer > #contents',
    'ytd-watch-next-secondary-results-renderer #items',
    '#related ytd-watch-next-secondary-results-renderer',
    '#related',
    'ytd-watch-next-secondary-results-renderer',
  ]) {
    for (const el of document.querySelectorAll<HTMLElement>(sel)) {
      if (sel.includes('#items') || sel.includes('#contents')) {
        if (el.closest(SIDEBAR_MOUNT_EXCLUDED_ANCESTORS)) continue;
      }
      if (!isInsideHiddenYouTubePage(el) && !isElementHiddenByCss(el)) {
        return el;
      }
    }
  }
  return null;
}
