import {
  extractHashtagsFromText,
  normalizeYouTubeAnimatedPreviewUrl,
  normalizeYouTubeChannelUrl,
} from '../../shared/description-utils';
import type { SurfaceType, VideoCardInput } from '../../shared/types';
import { findNativeMenuButtonInCard } from '../native-menu-anchor';
import {
  AD_STRUCTURAL_ELEMENT_SELECTOR,
  extractYouTubeThumbVideoId,
  GENERIC_AD_CTA_TITLE_REGEX,
  getCleanText,
  isHiddenWithinCard,
  isInsideCustomShelfCard,
} from './dom-helpers';
import {
  buildFallbackThumbnailUrl,
  extractPlaylistIdFromUrl,
  extractVideoIdFromUrl,
} from './routes-and-roots';
import { isSponsoredVideoCardElement } from './sponsored-card-detector';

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
