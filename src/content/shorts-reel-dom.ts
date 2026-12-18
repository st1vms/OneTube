export const VALID_YT_VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
export const SHORTS_RENDERER_SELECTOR =
  'ytd-reel-video-renderer, ytd-reel-video-renderer-cow, ytd-reel-video-ad-renderer, .reel-video-in-sequence-new > ytd-ad-slot-renderer, .reel-video-in-sequence > ytd-ad-slot-renderer, #shorts-inner-container > ytd-ad-slot-renderer';
const THUMB_ID_RE = /\/(?:vi(?:_webp)?|an_webp)\/([a-zA-Z0-9_-]{11})\//;
const SHORT_LINK_ID_RE = /\/shorts\/([a-zA-Z0-9_-]{11})/;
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

export interface DominantReelInfo {
  reel: HTMLElement;
  index: number;
  visiblePx: number;
  overlapRatio: number;
  centerDeltaPx: number;
  containerHeight: number;
}

export function resolveMountedReelVideoId(
  reel: HTMLElement,
  readPolymerVideoId?: (reel: HTMLElement) => string | undefined
): string | null {
  const nativeId = reel.getAttribute('data-video-id') || reel.getAttribute('id');
  if (nativeId && VALID_YT_VIDEO_ID_RE.test(nativeId)) return nativeId;

  const isOwnNode = (el: Element): boolean => !el.closest(SHORTS_NON_OWNER_ANCESTOR_SELECTOR);

  const thumbImg = reel.querySelector<HTMLImageElement>(
    '.reel-video-in-sequence-thumbnail img[src*="i.ytimg.com"]'
  );
  if (thumbImg && isOwnNode(thumbImg)) {
    const m = THUMB_ID_RE.exec(thumbImg.currentSrc || thumbImg.src);
    if (m) return m[1];
  }

  const thumbBg = reel.querySelector<HTMLElement>(
    '.reel-video-in-sequence-thumbnail[style*="i.ytimg.com/vi"], .reel-video-in-sequence-thumbnail [style*="i.ytimg.com/vi"]'
  );
  if (thumbBg && isOwnNode(thumbBg)) {
    const m = THUMB_ID_RE.exec(thumbBg.getAttribute('style') ?? '');
    if (m) return m[1];
  }

  const polymerVid = readPolymerVideoId?.(reel);
  if (polymerVid && VALID_YT_VIDEO_ID_RE.test(polymerVid)) return polymerVid;

  const attrCandidates = [
    reel.getAttribute('data-ytai-reel-vid'),
    reel.getAttribute('data-ytai-short-id'),
  ];
  for (const cand of attrCandidates) {
    if (cand && VALID_YT_VIDEO_ID_RE.test(cand)) return cand;
  }

  for (const img of reel.querySelectorAll<HTMLImageElement>('img[src*="i.ytimg.com"]')) {
    if (!isOwnNode(img)) continue;
    const m = THUMB_ID_RE.exec(img.currentSrc || img.src);
    if (m) return m[1];
  }

  for (const node of reel.querySelectorAll<HTMLElement>('[style*="i.ytimg.com/vi"]')) {
    if (!isOwnNode(node)) continue;
    const m = THUMB_ID_RE.exec(node.getAttribute('style') ?? '');
    if (m) return m[1];
  }

  for (const anchor of reel.querySelectorAll<HTMLAnchorElement>('a[href*="/shorts/"]')) {
    if (!isOwnNode(anchor)) continue;
    const m = SHORT_LINK_ID_RE.exec(anchor.getAttribute('href') ?? '');
    if (m) return m[1];
  }

  return null;
}

export function getOrderedShortsReels(): HTMLElement[] {
  const allReels = [...document.querySelectorAll<HTMLElement>(SHORTS_RENDERER_SELECTOR)];
  const visibleReels = allReels.filter(
    (r) => !r.hasAttribute('hidden') && r.getBoundingClientRect().height > 0
  );
  return visibleReels.length > 0 ? visibleReels : allReels;
}

export function findMountedShortReel(
  videoId: string,
  readPolymerVideoId?: (reel: HTMLElement) => string | undefined,
  candidateReels?: HTMLElement[]
): HTMLElement | null {
  const reels = candidateReels ?? getOrderedShortsReels();
  for (const reel of reels) {
    if (resolveMountedReelVideoId(reel, readPolymerVideoId) === videoId) {
      return reel;
    }
  }
  return null;
}

export function findShortsScrollContainer(reel?: HTMLElement | null): HTMLElement | null {
  let cur: HTMLElement | null = reel?.parentElement ?? null;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    try {
      const style = window.getComputedStyle(cur);
      if (
        (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
        cur.scrollHeight > cur.clientHeight + 20
      ) {
        return cur;
      }
    } catch {
      // Ignore style read errors
    }
    cur = cur.parentElement;
  }
  const byId = document.getElementById('shorts-container');
  if (byId && byId.scrollHeight > byId.clientHeight + 20) {
    return byId;
  }
  return byId;
}

export function getReelSnapSlot(reel: HTMLElement): HTMLElement {
  return reel.closest<HTMLElement>('.reel-video-in-sequence-new, .reel-video-in-sequence') ?? reel;
}

export function getDominantReelInContainer(
  reels: HTMLElement[],
  container: HTMLElement | null
): DominantReelInfo | null {
  if (reels.length === 0) return null;
  const cRect = container?.getBoundingClientRect();
  const useContainer = Boolean(cRect && cRect.height > 0);
  const topBound = useContainer ? cRect!.top : 0;
  const bottomBound = useContainer
    ? cRect!.bottom
    : window.innerHeight || document.documentElement.clientHeight || 0;
  const containerHeight = bottomBound - topBound;
  if (containerHeight <= 0) return null;
  const containerCenter = (topBound + bottomBound) / 2;

  let best: DominantReelInfo | null = null;
  for (let i = 0; i < reels.length; i++) {
    const reel = reels[i];
    const slot = getReelSnapSlot(reel);
    const sRect =
      slot.getBoundingClientRect().height > 0
        ? slot.getBoundingClientRect()
        : reel.getBoundingClientRect();
    if (sRect.height <= 0) continue;
    const visiblePx = Math.max(
      0,
      Math.min(bottomBound, sRect.bottom) - Math.max(topBound, sRect.top)
    );
    if (visiblePx <= 0) continue;
    const denom = Math.min(sRect.height, containerHeight);
    const overlapRatio = denom > 0 ? visiblePx / denom : 0;
    const centerDeltaPx = Math.abs(sRect.top + sRect.height / 2 - containerCenter);
    if (!best || visiblePx > best.visiblePx) {
      best = {
        reel,
        index: i,
        visiblePx,
        overlapRatio,
        centerDeltaPx,
        containerHeight,
      };
    }
  }
  return best;
}

export function isReelDominantOrSnapped(
  reel: HTMLElement,
  reels: HTMLElement[],
  container: HTMLElement | null
): boolean {
  if (reel.hasAttribute('is-active')) return true;
  const dominant = getDominantReelInContainer(reels, container);
  if (!dominant || dominant.reel !== reel) return false;
  return (
    dominant.overlapRatio >= 0.55 ||
    dominant.centerDeltaPx <= Math.max(60, dominant.containerHeight * 0.2)
  );
}

export function scrollReelIntoView(
  reel: HTMLElement,
  behavior: ScrollBehavior | 'instant'
): boolean {
  const slot = getReelSnapSlot(reel);
  const container = findShortsScrollContainer(slot);
  if (container && container.scrollHeight > container.clientHeight + 20) {
    const cRect = container.getBoundingClientRect();
    const sRect =
      slot.getBoundingClientRect().height > 0
        ? slot.getBoundingClientRect()
        : reel.getBoundingClientRect();
    if (sRect.height > 0 && cRect.height > 0) {
      // Align slot cleanly inside `#shorts-container` (centered when shorter than viewport)
      // so CSS scroll-snap locks onto this exact Short instead of snapping back to a neighbor.
      const centerOffset = Math.max(0, (cRect.height - sRect.height) / 2);
      const targetTop = Math.max(
        0,
        Math.round(container.scrollTop + (sRect.top - cRect.top) - centerOffset)
      );
      try {
        container.scrollTo({ top: targetTop, behavior: behavior as ScrollBehavior });
      } catch {
        container.scrollTop = targetTop;
      }
      return true;
    }
  }
  try {
    slot.scrollIntoView({ behavior: behavior as ScrollBehavior, block: 'center' });
    return true;
  } catch {
    slot.scrollIntoView();
    return true;
  }
}

export function findEnabledNativeShortsNavButton(
  direction: 'prev' | 'next'
): HTMLButtonElement | null {
  const selectors =
    direction === 'prev'
      ? [
          '#navigation-button-up button',
          '#navigation-button-up yt-button-shape button',
          'ytd-shorts .navigation-button-up button',
        ]
      : [
          '#navigation-button-down button',
          '#navigation-button-down yt-button-shape button',
          'ytd-shorts .navigation-button-down button',
        ];
  for (const sel of selectors) {
    const btn = document.querySelector<HTMLButtonElement>(sel);
    if (!btn || btn.disabled || btn.getAttribute('aria-disabled') === 'true') continue;
    const rect = btn.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    return btn;
  }
  return null;
}

export function clickNativeShortsNavButton(direction: 'prev' | 'next'): boolean {
  const btn = findEnabledNativeShortsNavButton(direction);
  if (!btn) return false;
  btn.click();
  return true;
}

export function advanceOneShortInFeed(direction: 'prev' | 'next'): boolean {
  // 1. Prefer YouTube's own visible Next/Previous Shorts navigation button (preserves native reel state)
  if (clickNativeShortsNavButton(direction)) {
    return true;
  }

  // 2. Scroll `#shorts-container` directly to the immediately adjacent reel slot (never overshooting!)
  const reels = getOrderedShortsReels();
  const container = findShortsScrollContainer(reels[0] ?? null);
  const dominant = getDominantReelInContainer(reels, container);
  const activeIdx = reels.findIndex((r) => r.hasAttribute('is-active'));
  const curIdx = dominant ? dominant.index : activeIdx;
  if (curIdx !== -1) {
    const nextIdx = curIdx + (direction === 'next' ? 1 : -1);
    if (nextIdx >= 0 && nextIdx < reels.length) {
      return scrollReelIntoView(reels[nextIdx], 'instant');
    }
  }

  // 3. Mutually exclusive fallback: EITHER scroll container by one viewport height OR dispatch Arrow key
  //    (never both in the same step, which previously triggered a double scroll!).
  if (container && container.scrollHeight > container.clientHeight + 20) {
    const delta = (direction === 'next' ? 1 : -1) * Math.max(container.clientHeight, 600);
    try {
      container.scrollBy({ top: delta, behavior: 'instant' as ScrollBehavior });
    } catch {
      container.scrollTop += delta;
    }
    return true;
  }
  const keyTarget = document.querySelector('ytd-shorts') ?? document.body;
  try {
    keyTarget.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: direction === 'next' ? 'ArrowDown' : 'ArrowUp',
        code: direction === 'next' ? 'ArrowDown' : 'ArrowUp',
        keyCode: direction === 'next' ? 40 : 38,
        which: direction === 'next' ? 40 : 38,
        bubbles: true,
        cancelable: true,
      })
    );
  } catch {
    // Ignore key dispatch errors
  }
  return true;
}
