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
  if (pathname === '/' || pathname.startsWith('/feed/') || pathname === '/results') {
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
  return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
}

function getCleanText(el: Element | null | undefined): string {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

export function extractCardInput(
  cardEl: HTMLElement,
  surface: SurfaceType,
  priority: number
): VideoCardInput | null {
  // Ignore cards we ourselves rendered inside our Highlighted Shelf
  if (cardEl.closest('.ytai-shelf')) return null;

  const anchor = cardEl.querySelector<HTMLAnchorElement>(
    'a#video-title-link, a#video-title, a#thumbnail, a.yt-lockup-metadata-view-model__title, a.yt-lockup-metadata-view-model-wiz__title, a[href*="/watch?v="], a[href*="/shorts/"]'
  );
  const href = anchor?.getAttribute('href') ?? '';
  const videoId = extractVideoIdFromUrl(href);
  if (!videoId) return null;

  const titleEl = cardEl.querySelector(
    '#video-title, #video-title-link, h3 a, .yt-lockup-metadata-view-model__title, .yt-lockup-metadata-view-model-wiz__title, .shortsLockupViewModelHostMetadataTitle, span#video-title'
  );
  const title =
    titleEl?.getAttribute('title')?.trim() ||
    getCleanText(titleEl) ||
    anchor?.getAttribute('title')?.trim() ||
    anchor?.getAttribute('aria-label')?.trim() ||
    '';

  const channelEl = cardEl.querySelector(
    'ytd-channel-name a, ytd-channel-name #text, #channel-name #text, .yt-content-metadata-view-model__metadata-row a, .yt-content-metadata-view-model__metadata-row span, .yt-content-metadata-view-model-wiz__metadata-row a, .yt-content-metadata-view-model-wiz__metadata-row span'
  );
  const channelName = getCleanText(channelEl);

  const snippetEl = cardEl.querySelector(
    '.metadata-snippet-text, #description-text, ytd-video-renderer yt-formatted-string.metadata-snippet-text'
  );
  const snippet = getCleanText(snippetEl) || undefined;

  const imgEl = cardEl.querySelector<HTMLImageElement>('img#img, yt-image img, img.yt-core-image');
  const rawImgSrc = imgEl?.currentSrc || imgEl?.src || '';
  const thumbnailUrl =
    rawImgSrc && rawImgSrc.startsWith('http') && !rawImgSrc.includes('pixel')
      ? rawImgSrc
      : buildFallbackThumbnailUrl(videoId);

  const durationEl = cardEl.querySelector(
    'ytd-thumbnail-overlay-time-status-renderer #text, badge-shape .badge-shape-wiz__text, .yt-badge-shape__text'
  );
  const durationText = getCleanText(durationEl) || undefined;

  const metaEl = cardEl.querySelector(
    '#metadata-line, .yt-content-metadata-view-model__metadata-row:nth-of-type(2)'
  );
  const metaText = getCleanText(metaEl) || undefined;

  const isShort = href.includes('/shorts/');
  const videoUrl = isShort
    ? `https://www.youtube.com/shorts/${videoId}`
    : `https://www.youtube.com/watch?v=${videoId}`;

  return {
    videoId,
    surface,
    title: title || videoId,
    channelName,
    snippet,
    thumbnailUrl,
    videoUrl,
    durationText,
    metaText,
    priority,
  };
}

export function extractPreloadedShortInput(
  reelEl: HTMLElement
): VideoCardInput | null {
  // Try anchor, data attributes, or player metadata inside the preloaded reel
  const anchor = reelEl.querySelector<HTMLAnchorElement>('a[href*="/shorts/"], a[href*="/watch?v="]');
  const linkId = extractVideoIdFromUrl(anchor?.getAttribute('href'));
  const imgEl = reelEl.querySelector<HTMLImageElement>('img[src*="i.ytimg.com"]');
  let videoId = linkId;

  if (!videoId && imgEl?.src) {
    const m = /\/vi\/([a-zA-Z0-9_-]{11})\//.exec(imgEl.src);
    if (m) videoId = m[1];
  }
  if (!videoId) {
    const dataId = reelEl.getAttribute('data-video-id') || reelEl.getAttribute('id');
    if (dataId && /^[a-zA-Z0-9_-]{11}$/.test(dataId)) {
      videoId = dataId;
    }
  }
  if (!videoId) return null;

  const titleEl = reelEl.querySelector(
    'h2.title, .ytShortsVideoTitleViewModelShortsVideoTitle, ytd-reel-player-header-renderer h2, #overlay h2'
  );
  const channelEl = reelEl.querySelector(
    'ytd-channel-name a, .ytReelChannelBarViewModelChannelName a, #channel-name a'
  );

  const title = getCleanText(titleEl) || `Short ${videoId}`;
  const channelName = getCleanText(channelEl);
  const thumbnailUrl = imgEl?.src?.startsWith('http')
    ? imgEl.src
    : buildFallbackThumbnailUrl(videoId);

  return {
    videoId,
    surface: 'shorts',
    title,
    channelName,
    thumbnailUrl,
    videoUrl: `https://www.youtube.com/shorts/${videoId}`,
    priority: 1,
  };
}

export function findFeedShelfMountTarget(): HTMLElement | null {
  for (const sel of YT_SELECTORS.feedContainers) {
    const el = document.querySelector<HTMLElement>(sel);
    if (el && el.offsetParent !== null) {
      return el;
    }
  }
  return null;
}

export function findSidebarShelfMountTarget(): HTMLElement | null {
  const el = document.querySelector<HTMLElement>(YT_SELECTORS.sidebarItemsRoot);
  if (el) return el;
  return document.querySelector<HTMLElement>(YT_SELECTORS.sidebarContainer);
}
