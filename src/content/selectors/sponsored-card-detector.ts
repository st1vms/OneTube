import {
  GENERIC_AD_CTA_TITLE_REGEX,
  getCleanText,
  isElementHiddenByCss,
  isInsideCustomShelfCard,
  isNodeVisibleWithinScope,
  SHORT_AD_ONLY_BADGE_REGEX,
  SHORTS_AD_ARIA_LABELS,
  SPONSORED_BADGE_TEXT_REGEX,
} from './dom-helpers';
import { extractVideoIdFromUrl, isInsideHiddenYouTubePage } from './routes-and-roots';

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
