import { formatMatchReason } from '../../../shared/match-reason';
import type { RuleMatch } from '../../../shared/types';
import {
  getReadablePillTextColor,
  hideTagTooltip,
  showTagTooltip,
} from '../../renderers/highlight-shelf';
import type { MaskOverlayVariant } from '../../renderers/mask-overlay';
import {
  isInsideHiddenYouTubePage,
  isSearchResultsPage,
  isYouTubeShortCardElement,
} from '../../selectors';
import type { FeedSurface } from './feed-types';

export interface CardVisibilityMetrics {
  priority: 1 | 2 | 3;
  band: 0 | 1 | 2 | 3 | 4;
  rowBucket: number;
  left: number;
  top: number;
  distancePx: number;
  domIndex: number;
}

export function compareCardMetrics(a: CardVisibilityMetrics, b: CardVisibilityMetrics): number {
  if (a.band !== b.band) return a.band - b.band;
  if (a.band === 2 || a.band === 4) {
    return a.distancePx - b.distancePx || a.left - b.left || a.domIndex - b.domIndex;
  }
  return (
    a.rowBucket - b.rowBucket ||
    a.left - b.left ||
    a.top - b.top ||
    a.domIndex - b.domIndex
  );
}

export function measureCardVisibility(
  el: HTMLElement,
  domIndex: number,
  visibleElements: WeakSet<Element>
): CardVisibilityMetrics {
  if (typeof window === 'undefined' || typeof el.getBoundingClientRect !== 'function') {
    const visible = visibleElements.has(el);
    return {
      priority: visible ? 1 : 3,
      band: visible ? 0 : 3,
      rowBucket: 0,
      left: 0,
      top: 0,
      distancePx: visible ? 0 : domIndex,
      domIndex,
    };
  }
  const rect = el.getBoundingClientRect();
  const vh = window.innerHeight || document.documentElement.clientHeight || 0;
  if ((rect.width === 0 && rect.height === 0) || vh <= 0) {
    const visible = visibleElements.has(el);
    return {
      priority: visible ? 1 : 3,
      band: visible ? 0 : 3,
      rowBucket: 0,
      left: 0,
      top: 0,
      distancePx: visible ? 0 : domIndex,
      domIndex,
    };
  }
  const isRtl =
    typeof document !== 'undefined' && document.documentElement?.dir === 'rtl';
  const readingX = isRtl ? -rect.right : rect.left;

  // Band 0: Currently visible in viewport
  if (rect.bottom > 4 && rect.top < vh - 4) {
    return {
      priority: 1,
      band: 0,
      rowBucket: Math.floor(Math.max(0, rect.top) / 28),
      left: readingX,
      top: rect.top,
      distancePx: Math.max(0, rect.top),
      domIndex,
    };
  }
  // Band 1: Near-viewport below the fold (lookahead in scroll direction)
  if (rect.top >= vh - 4 && rect.top <= vh + 400) {
    return {
      priority: 2,
      band: 1,
      rowBucket: Math.floor(rect.top / 28),
      left: readingX,
      top: rect.top,
      distancePx: rect.top - vh,
      domIndex,
    };
  }
  // Band 2: Near-viewport just above the fold (strictly behind visible & near-below cards)
  if (rect.bottom <= 4 && rect.bottom >= -250) {
    return {
      priority: 2,
      band: 2,
      rowBucket: Math.floor(Math.abs(rect.bottom) / 28),
      left: readingX,
      top: rect.top,
      distancePx: Math.abs(rect.bottom),
      domIndex,
    };
  }
  // Band 3: Far off-screen below fold
  if (rect.top > vh + 400) {
    return {
      priority: 3,
      band: 3,
      rowBucket: Math.floor(rect.top / 28),
      left: readingX,
      top: rect.top,
      distancePx: rect.top - vh,
      domIndex,
    };
  }
  // Band 4: Far off-screen above fold (already scrolled past)
  return {
    priority: 3,
    band: 4,
    rowBucket: Math.floor(Math.abs(rect.bottom) / 28),
    left: readingX,
    top: rect.top,
    distancePx: Math.abs(rect.bottom),
    domIndex,
  };
}

export function clearMismatchedStampedMusicAttrs(
  cardEl: HTMLElement,
  expectedVideoId: string,
  expectedSeedId?: string
): void {
  const cleanNode = (node: Element) => {
    const m = node.getAttribute('data-ytai-music');
    if (m !== null && m !== expectedVideoId) {
      node.removeAttribute('data-ytai-music');
    }
    const mm = node.getAttribute('data-ytai-music-mix');
    if (mm !== null && (!expectedSeedId || mm !== expectedSeedId)) {
      node.removeAttribute('data-ytai-music-mix');
    }
  };
  cleanNode(cardEl);
  for (const child of cardEl.querySelectorAll('[data-ytai-music], [data-ytai-music-mix]')) {
    cleanNode(child);
  }
}

export const OWN_OVERLAY_SELECTOR =
  '.ytai-shelf, [data-ytai-role="mask-overlay"], [data-ytai-role="inline-pill"], [data-ytai-role="rehide-chip"], [data-ytai-role="revealed-filter-pills"], [data-ytai-role="highlight-toast"], [data-ytai-role="tag-tooltip"], [data-ytai-role="search-load-more"], [data-ytai-role="shelf-native-footer"]';

const ALLOWED_NATIVE_HOST_ATTRS = new Set([
  'is-dismissed',
  'dismissed',
  'hidden',
  'href',
  'data-ytai-music',
  'data-ytai-music-mix',
]);

const NATIVE_HOST_DISMISSAL_SELECTOR = [
  'ytd-notification-multi-action-renderer',
  'yt-notification-multi-action-renderer',
  'notification-multi-action-renderer',
  'ytd-dismissal-follow-up-renderer',
  'yt-dismissed-content-view-model',
  'dismissed-content-view-model',
  'feed-nudge-view-model',
  '[is-dismissed]',
  '[dismissed]',
].join(', ');

export const FILTER_CHIP_CONTAINER_SELECTOR =
  'ytd-feed-filter-chip-bar-renderer, yt-chip-cloud-renderer, yt-tab-group-shape, tp-yt-paper-tabs';

const SELECTED_FILTER_CHIP_SELECTOR = [
  'ytd-feed-filter-chip-bar-renderer yt-chip-cloud-chip-renderer[selected]',
  'ytd-feed-filter-chip-bar-renderer yt-chip-cloud-chip-renderer[aria-selected="true"]',
  'yt-chip-cloud-renderer yt-chip-cloud-chip-renderer[selected]',
  'yt-chip-cloud-renderer yt-chip-cloud-chip-renderer[aria-selected="true"]',
  'yt-chip-cloud-renderer chip-shape[aria-selected="true"]',
  'yt-chip-cloud-renderer button[aria-selected="true"]',
  'yt-tab-group-shape [role="tab"][aria-selected="true"]',
  'tp-yt-paper-tabs tp-yt-paper-tab[aria-selected="true"]',
].join(', ');

export function readActiveFilterChipSignature(scanRoot: ParentNode): string {
  const seen = new Set<Element>();
  const labels: string[] = [];
  const matches = scanRoot.querySelectorAll(SELECTED_FILTER_CHIP_SELECTOR);
  for (const el of matches) {
    if (seen.has(el) || isInsideHiddenYouTubePage(el)) continue;
    seen.add(el);
    const label = (el.getAttribute('aria-label') || el.textContent || '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLocaleLowerCase();
    if (label) labels.push(label);
  }
  return labels.join('|');
}

export function hasExternalFeedMutation(mutations: MutationRecord[]): boolean {
  // Ignore mutations caused by our own mask overlays, inline pills, or Highlighted Shelf,
  // while still watching relocated native cards inside `.ytai-shelf-native-host` for dismissals/recycling.
  return mutations.some((m) => {
    const targetEl = m.target instanceof Element ? m.target : m.target.parentElement;
    if (!targetEl) return false;
    if (
      targetEl.closest(
        '[data-ytai-role="shelf-native-footer"], [data-ytai-role="mask-overlay"], [data-ytai-role="search-load-more"]'
      )
    ) {
      return false;
    }
    if (targetEl.closest('.ytai-shelf-native-host')) {
      if (m.type === 'attributes') {
        return Boolean(m.attributeName && ALLOWED_NATIVE_HOST_ATTRS.has(m.attributeName));
      }
      if (m.type === 'childList') {
        return [...m.addedNodes].some(
          (n) =>
            n instanceof Element &&
            (n.matches(NATIVE_HOST_DISMISSAL_SELECTOR) ||
              Boolean(n.querySelector(NATIVE_HOST_DISMISSAL_SELECTOR)))
        );
      }
      return false;
    }
    if (targetEl.closest(OWN_OVERLAY_SELECTOR)) return false;
    if (m.type === 'childList') {
      const touched = [...m.addedNodes, ...m.removedNodes];
      if (
        touched.length > 0 &&
        touched.every(
          (n) =>
            n instanceof Element &&
            (n.matches(OWN_OVERLAY_SELECTOR) || Boolean(n.closest(OWN_OVERLAY_SELECTOR)))
        )
      ) {
        return false;
      }
    }
    return true;
  });
}

export function applyInlineHighlight(el: HTMLElement, highlighters: RuleMatch[]): void {
  if (highlighters.length === 0) return;
  const primary = highlighters[0];
  const primaryColor = primary.glowColor || '#38bdf8';
  const sig = highlighters
    .map(
      (h) =>
        `${h.ruleId}|${h.glowColor || '#38bdf8'}|${Math.round(h.score * 100)}|${h.ruleName}|${h.matchSource ?? ''}|${h.matchedExcerpt ?? ''}|${h.matchDetail ?? ''}`
    )
    .join(';');

  if (el.getAttribute('data-ytai-inline-highlight') !== 'true') {
    el.setAttribute('data-ytai-inline-highlight', 'true');
  }
  if (el.style.getPropertyValue('--ytai-glow-color') !== primaryColor) {
    el.style.setProperty('--ytai-glow-color', primaryColor);
  }

  const existingWrap = el.querySelector<HTMLDivElement>(':scope > [data-ytai-role="inline-pill"]');
  if (existingWrap && existingWrap.dataset.ytaiPillSig === sig) {
    return;
  }

  const wrap = existingWrap ?? document.createElement('div');
  wrap.className = 'ytai-inline-pills';
  wrap.setAttribute('data-ytai-role', 'inline-pill');
  wrap.dataset.ytaiPillSig = sig;
  wrap.replaceChildren();

  for (const h of highlighters) {
    const pillColor = h.glowColor || '#38bdf8';
    const reason = formatMatchReason(h);
    const pill = document.createElement('span');
    pill.className = 'ytai-inline-pill';
    pill.setAttribute('data-ytai-rule-id', h.ruleId);
    if (h.matchSource) {
      pill.setAttribute('data-ytai-match-source', h.matchSource);
    }
    pill.setAttribute('data-ytai-match-reason', reason.summary);
    pill.setAttribute('aria-label', reason.summary);
    pill.style.backgroundColor = pillColor;
    pill.style.color = getReadablePillTextColor(pillColor);
    pill.textContent = `${Math.round(h.score * 100)}% · ${h.ruleName}`;
    pill.addEventListener('mouseenter', () => showTagTooltip(pill, h));
    pill.addEventListener('mouseleave', () => hideTagTooltip(pill));
    wrap.appendChild(pill);
  }

  if (!existingWrap) {
    el.appendChild(wrap);
  }
}

export function removeInlineHighlight(el: HTMLElement): void {
  if (el.hasAttribute('data-ytai-inline-highlight')) {
    el.removeAttribute('data-ytai-inline-highlight');
    el.style.removeProperty('--ytai-glow-color');
  }
  const pill = el.querySelector(':scope > [data-ytai-role="inline-pill"]');
  if (pill) {
    pill.remove();
  }
}

const GENERIC_CHANNEL_NAMES = new Set(['youtube', 'mix', 'unknown', 'music']);

export function collectNormalizedChannelKeys(channelUrl?: string, channelName?: string): string[] {
  const keys: string[] = [];
  if (channelUrl) {
    try {
      const parsed = new URL(channelUrl, 'https://www.youtube.com');
      const path = parsed.pathname.replace(/\/+$/, '').toLowerCase();
      if (path && path !== '/') {
        keys.push(`url:${path}`);
      }
    } catch {
      const clean = channelUrl.trim().replace(/\/+$/, '').toLowerCase();
      if (clean) keys.push(`url:${clean}`);
    }
  }
  if (channelName) {
    const clean = channelName.replace(/\s+/g, ' ').trim().toLocaleLowerCase();
    if (clean.length >= 2 && !GENERIC_CHANNEL_NAMES.has(clean)) {
      keys.push(`name:${clean}`);
    }
  }
  return keys;
}

export function preferChannelUrl(prev?: string, next?: string): string | undefined {
  if (!next) return prev;
  if (!prev) return next;
  if (next.includes('/@') && !prev.includes('/@')) return next;
  return prev;
}

export function resolveCardMaskVariant(
  surface: FeedSurface,
  el: HTMLElement,
  videoUrl?: string
): MaskOverlayVariant {
  const tag = el.tagName.toUpperCase();
  const shortLockupSelector =
    'ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2, ytd-reel-item-renderer';
  if (
    el.matches(shortLockupSelector) ||
    Boolean(el.querySelector(shortLockupSelector)) ||
    Boolean(el.closest('ytd-rich-shelf-renderer[is-shorts], ytd-reel-shelf-renderer')) ||
    (tag === 'YTD-RICH-ITEM-RENDERER' && isYouTubeShortCardElement(el, videoUrl))
  ) {
    return 'shorts-card';
  }
  if (
    surface === 'sidebar' ||
    tag === 'YTD-COMPACT-VIDEO-RENDERER' ||
    tag === 'YTD-COMPACT-PROMOTED-VIDEO-RENDERER' ||
    tag === 'YTD-COMPACT-PROMOTED-ITEM-RENDERER' ||
    tag === 'YTD-COMPANION-SLOT-RENDERER' ||
    tag === 'YTD-ACTION-COMPANION-AD-RENDERER' ||
    tag === 'YTD-IMAGE-COMPANION-AD-RENDERER' ||
    tag === 'YTD-COMPACT-RADIO-RENDERER' ||
    tag === 'YTD-COMPACT-PLAYLIST-RENDERER' ||
    tag === 'YTD-WATCH-CARD-COMPACT-VIDEO-RENDERER'
  ) {
    return 'compact';
  }
  if (
    tag === 'YTD-VIDEO-RENDERER' ||
    tag === 'YTD-RADIO-RENDERER' ||
    tag === 'YTD-PLAYLIST-RENDERER' ||
    (isSearchResultsPage() &&
      (tag === 'YTD-AD-SLOT-RENDERER' ||
        tag === 'YTW-AD-SLOT-RENDERER' ||
        tag === 'YTD-IN-FEED-AD-LAYOUT-RENDERER' ||
        tag === 'YTD-PROMOTED-VIDEO-RENDERER' ||
        tag === 'YTD-PROMOTED-SPARKLES-WEB-RENDERER' ||
        tag === 'YTD-PROMOTED-SPARKLES-TEXT-SEARCH-RENDERER' ||
        tag === 'YTD-TEXT-IMAGE-NO-BUTTON-LAYOUT-RENDERER' ||
        tag === 'YTD-DISPLAY-AD-RENDERER' ||
        tag === 'YTD-SEARCH-PYV-RENDERER' ||
        (tag === 'YT-LOCKUP-VIEW-MODEL' &&
          !el.closest('grid-shelf-view-model, ytd-reel-shelf-renderer'))))
  ) {
    return 'search-row';
  }
  return 'feed';
}
