import { isElementHiddenByCss } from './dom-helpers';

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
