import type { StructuredVideoInfoItem } from '../../shared/types';
import {
  AD_STRUCTURAL_ELEMENT_SELECTOR,
  getCleanText,
  isHiddenWithinCard,
  isNodeVisibleWithinScope,
  SHORT_AD_ONLY_BADGE_REGEX,
  SHORTS_AD_ARIA_LABELS,
  SPONSORED_BADGE_TEXT_REGEX,
} from './dom-helpers';
import { YT_SELECTORS } from './routes-and-roots';

export interface ShortMetaFallback {
  title?: string;
  channelName?: string;
  description?: string;
  tags?: string[];
  category?: string;
  structuredInfo?: StructuredVideoInfoItem[];
  isLive?: boolean;
  isAd?: boolean;
  isAgeRestricted?: boolean;
  metadataFromPage?: boolean;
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
