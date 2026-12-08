/**
 * Opens YouTube's native card options menu (`ytd-menu-renderer` or modern
 * `yt-lockup-metadata-view-model` `showSheetCommand`) for a hidden/deduped
 * original card while anchoring the resulting `<tp-yt-iron-dropdown>` directly
 * to our Highlighted Shelf's visible three-dot (`⋮`) button without a visible
 * position jump.
 *
 * Why jumps happened previously:
 * 1. The original YouTube card is hidden via `[data-ytai-deduped="true"]`
 *    (`display: none !important`), so its native button returned a zero rect
 *    (`0,0,0,0`), causing YouTube to initially render the dropdown at `(0,0)`.
 * 2. Overwriting `dropdown.style.left`/`top` on delayed timers after calling
 *    `dropdown.refit()` fought Polymer's `IronFitBehavior`, bouncing the menu
 *    between YouTube's refit position and our manual coordinates.
 *
 * How this eliminates the jump:
 * 1. Temporarily proxies `getBoundingClientRect`, `getClientRects`,
 *    `offsetWidth`, and `offsetHeight` on the native button and its ancestors
 *    up to `sourceCard` so YouTube's very first layout calculation uses
 *    `anchorBtn`'s live viewport rect, and dispatches the click with
 *    `clientX`/`clientY` centered on `anchorBtn`.
 * 2. Watches `<ytd-popup-container>` via `MutationObserver` (microtask before
 *    paint) to hand off `dropdown.positionTarget = anchorBtn` immediately and
 *    let Polymer's own `refit()` own the placement — only falling back to
 *    manual viewport-clamped positioning when `refit()` is unavailable or
 *    leaves the dropdown detached/offscreen.
 * 3. Temporarily holds `visibility: hidden` (max 80ms failsafe) only if the
 *    dropdown opens unmeasured (`<20px`) or momentarily detached before layout
 *    settles.
 */

export const NATIVE_CARD_MENU_SELECTORS = [
  '.ytLockupMetadataViewModelMenuButton button',
  '.yt-lockup-metadata-view-model__menu-button button',
  '.yt-lockup-metadata-view-model-wiz__menu-button button',
  'yt-lockup-metadata-view-model [class*="menu-button"] button',
  'yt-lockup-metadata-view-model [class*="MenuButton"] button',
  'ytd-menu-renderer button#button',
  'ytd-menu-renderer yt-icon-button button',
  'ytd-menu-renderer button[aria-label]',
  '#menu ytd-menu-renderer button',
  '#menu button[aria-label]',
] as const;

type IronDropdownElement = HTMLElement & {
  positionTarget?: Element | null;
  refit?: () => void;
};

interface SavedPropertyState {
  el: HTMLElement;
  key: 'getBoundingClientRect' | 'getClientRects' | 'offsetWidth' | 'offsetHeight';
  hadOwn: boolean;
  descriptor?: PropertyDescriptor;
}

const MENU_CONTENT_SELECTOR =
  'ytd-menu-popup-renderer, yt-sheet-view-model, yt-list-view-model, tp-yt-paper-listbox';

const VISIBILITY_FAILSAFE_MS = 80;
const PROXY_CLEANUP_MS = 450;
const ANCHOR_MAX_GAP_PX = 48;
const MIN_MEASURED_WIDTH_PX = 40;
const MIN_MEASURED_HEIGHT_PX = 32;

let activeMenuSessionCleanup: (() => void) | null = null;

export function findNativeMenuButtonInCard(sourceCard: HTMLElement): HTMLButtonElement | null {
  for (const sel of NATIVE_CARD_MENU_SELECTORS) {
    for (const btn of sourceCard.querySelectorAll<HTMLButtonElement>(sel)) {
      if (btn.closest('.ytai-shelf, [data-ytai-role]')) continue;
      return btn;
    }
  }
  return null;
}

function isDropdownVisible(dd: HTMLElement): boolean {
  if (!dd.isConnected) return false;
  if (dd.hidden) return false;
  if (dd.getAttribute('aria-hidden') === 'true') return false;
  if (dd.style.display === 'none') return false;
  try {
    if (window.getComputedStyle(dd).display === 'none') return false;
  } catch {
    // Ignore computed style failures in detached environments
  }
  return true;
}

function findOpenMenuDropdown(): IronDropdownElement | null {
  const candidates = [
    ...document.querySelectorAll<HTMLElement>('ytd-popup-container tp-yt-iron-dropdown'),
    ...document.querySelectorAll<HTMLElement>('tp-yt-iron-dropdown'),
  ];
  const seen = new Set<HTMLElement>();
  let fallback: IronDropdownElement | null = null;
  for (const dd of candidates) {
    if (seen.has(dd)) continue;
    seen.add(dd);
    if (!isDropdownVisible(dd)) continue;
    if (dd.querySelector(MENU_CONTENT_SELECTOR)) {
      return dd as IronDropdownElement;
    }
    if (!fallback) {
      fallback = dd as IronDropdownElement;
    }
  }
  return fallback;
}

function isDropdownProperlyAnchored(
  ddRect: DOMRect,
  anchorRect: DOMRect,
  vw: number,
  vh: number
): boolean {
  if (ddRect.width < MIN_MEASURED_WIDTH_PX || ddRect.height < MIN_MEASURED_HEIGHT_PX) return false;
  if (anchorRect.width === 0 && anchorRect.height === 0) return true;

  const horizontalGap =
    ddRect.right < anchorRect.left
      ? anchorRect.left - ddRect.right
      : ddRect.left > anchorRect.right
        ? ddRect.left - anchorRect.right
        : 0;
  const verticalGap =
    ddRect.bottom < anchorRect.top
      ? anchorRect.top - ddRect.bottom
      : ddRect.top > anchorRect.bottom
        ? ddRect.top - anchorRect.bottom
        : 0;

  if (horizontalGap > ANCHOR_MAX_GAP_PX || verticalGap > ANCHOR_MAX_GAP_PX) {
    return false;
  }
  if (ddRect.left < -2 || ddRect.right > vw + 2 || ddRect.top < -2 || ddRect.bottom > vh + 2) {
    return false;
  }
  return true;
}

function applyManualDropdownPosition(dropdown: HTMLElement, anchorBtn: HTMLElement): void {
  const anchorRect = anchorBtn.getBoundingClientRect();
  const ddRect = dropdown.getBoundingClientRect();
  const vw = window.innerWidth || document.documentElement.clientWidth || 1024;
  const vh = window.innerHeight || document.documentElement.clientHeight || 768;
  const ddWidth = ddRect.width >= MIN_MEASURED_WIDTH_PX ? ddRect.width : 240;
  const ddHeight = ddRect.height >= MIN_MEASURED_HEIGHT_PX ? ddRect.height : 260;
  const isFixed = window.getComputedStyle(dropdown).position === 'fixed';
  const offsetParentRect =
    !isFixed && dropdown.offsetParent instanceof HTMLElement
      ? dropdown.offsetParent.getBoundingClientRect()
      : null;
  const offsetLeft = isFixed ? 0 : offsetParentRect ? -offsetParentRect.left : window.scrollX || 0;
  const offsetTop = isFixed ? 0 : offsetParentRect ? -offsetParentRect.top : window.scrollY || 0;

  let targetLeft = anchorRect.right - ddWidth;
  if (targetLeft < 8) targetLeft = anchorRect.left;
  targetLeft = Math.max(8, Math.min(targetLeft, Math.max(8, vw - ddWidth - 8)));

  let targetTop = anchorRect.bottom + 4;
  if (targetTop + ddHeight > vh - 8 && anchorRect.top - ddHeight - 4 >= 56) {
    targetTop = anchorRect.top - ddHeight - 4;
  }
  targetTop = Math.max(56, Math.min(targetTop, Math.max(56, vh - ddHeight - 8)));

  dropdown.style.left = `${Math.round(targetLeft + offsetLeft)}px`;
  dropdown.style.top = `${Math.round(targetTop + offsetTop)}px`;
  dropdown.style.right = 'auto';
  dropdown.style.bottom = 'auto';
}

function installGeometryProxyChain(
  nativeMenuBtn: HTMLElement,
  sourceCard: HTMLElement,
  anchorBtn: HTMLElement
): () => void {
  const chain: HTMLElement[] = [];
  let cur: HTMLElement | null = nativeMenuBtn;
  while (cur) {
    chain.push(cur);
    if (cur === sourceCard) break;
    cur = cur.parentElement;
  }

  const saved: SavedPropertyState[] = [];
  const saveProp = (el: HTMLElement, key: SavedPropertyState['key']) => {
    const hadOwn = Object.prototype.hasOwnProperty.call(el, key);
    const descriptor = hadOwn ? Object.getOwnPropertyDescriptor(el, key) : undefined;
    saved.push({ el, key, hadOwn, descriptor });
  };

  for (const el of chain) {
    const proto = Object.getPrototypeOf(el) as HTMLElement | null;

    saveProp(el, 'getBoundingClientRect');
    Object.defineProperty(el, 'getBoundingClientRect', {
      configurable: true,
      writable: true,
      value: () =>
        anchorBtn.isConnected
          ? anchorBtn.getBoundingClientRect()
          : (proto?.getBoundingClientRect ?? HTMLElement.prototype.getBoundingClientRect).call(el),
    });

    saveProp(el, 'getClientRects');
    Object.defineProperty(el, 'getClientRects', {
      configurable: true,
      writable: true,
      value: () =>
        anchorBtn.isConnected
          ? anchorBtn.getClientRects()
          : (proto?.getClientRects ?? HTMLElement.prototype.getClientRects).call(el),
    });

    saveProp(el, 'offsetWidth');
    Object.defineProperty(el, 'offsetWidth', {
      configurable: true,
      get: () => (anchorBtn.isConnected ? anchorBtn.offsetWidth : 0),
    });

    saveProp(el, 'offsetHeight');
    Object.defineProperty(el, 'offsetHeight', {
      configurable: true,
      get: () => (anchorBtn.isConnected ? anchorBtn.offsetHeight : 0),
    });
  }

  let restored = false;
  return () => {
    if (restored) return;
    restored = true;
    for (let i = saved.length - 1; i >= 0; i--) {
      const entry = saved[i];
      try {
        if (entry.hadOwn && entry.descriptor) {
          Object.defineProperty(entry.el, entry.key, entry.descriptor);
        } else {
          delete (entry.el as unknown as Record<string, unknown>)[entry.key];
        }
      } catch {
        // Ignore cleanup errors on detached nodes
      }
    }
  };
}

function dispatchAnchoredClick(nativeMenuBtn: HTMLButtonElement, anchorBtn: HTMLElement): void {
  const rect = anchorBtn.getBoundingClientRect();
  const cx = Math.round(rect.left + rect.width / 2);
  const cy = Math.round(rect.top + rect.height / 2);
  const init: MouseEventInit = {
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX: cx,
    clientY: cy,
  };
  try {
    if (typeof PointerEvent === 'function') {
      nativeMenuBtn.dispatchEvent(new PointerEvent('click', { ...init, pointerType: 'mouse' }));
      return;
    }
  } catch {
    // Fall back to MouseEvent below
  }
  nativeMenuBtn.dispatchEvent(new MouseEvent('click', init));
}

export function openNativeCardMenuForElements(
  sourceCard: HTMLElement,
  anchorBtn: HTMLElement,
  options?: { immediate?: boolean }
): () => void {
  activeMenuSessionCleanup?.();

  if (!sourceCard.isConnected || !anchorBtn.isConnected) {
    return () => {};
  }
  const nativeMenuBtn = findNativeMenuButtonInCard(sourceCard);
  if (!nativeMenuBtn) {
    return () => {};
  }

  let cleaned = false;
  let rafId: number | null = null;
  let followUpRafId: number | null = null;
  let visibilityFailsafeTimer: number | null = null;
  let cleanupTimer: number | null = null;
  let observer: MutationObserver | null = null;
  let restoreGeometry: (() => void) | null = null;
  let hiddenDropdown: IronDropdownElement | null = null;
  let trackedDropdown: IronDropdownElement | null = null;
  let seenOpenDropdown = false;
  let isSyncing = false;

  const revealHiddenDropdown = () => {
    if (visibilityFailsafeTimer !== null) {
      window.clearTimeout(visibilityFailsafeTimer);
      visibilityFailsafeTimer = null;
    }
    if (hiddenDropdown) {
      hiddenDropdown.style.visibility = '';
      hiddenDropdown = null;
    }
  };

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (activeMenuSessionCleanup === cleanup) {
      activeMenuSessionCleanup = null;
    }
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (followUpRafId !== null) {
      window.cancelAnimationFrame(followUpRafId);
      followUpRafId = null;
    }
    if (cleanupTimer !== null) {
      window.clearTimeout(cleanupTimer);
      cleanupTimer = null;
    }
    revealHiddenDropdown();
    observer?.disconnect();
    observer = null;
    restoreGeometry?.();
    restoreGeometry = null;
  };

  activeMenuSessionCleanup = cleanup;

  const syncOpenDropdown = (allowDeferIfUnmeasured: boolean) => {
    if (cleaned || isSyncing || !anchorBtn.isConnected) return;
    isSyncing = true;
    try {
      const dropdown = findOpenMenuDropdown();
      if (!dropdown) {
        if (seenOpenDropdown) {
          // Menu closed by user; tear down overrides immediately.
          cleanup();
        }
        return;
      }

      seenOpenDropdown = true;
      trackedDropdown = dropdown;

      const hasRefit = typeof dropdown.refit === 'function';
      const targetChanged = dropdown.positionTarget !== anchorBtn;
      if (targetChanged) {
        try {
          dropdown.positionTarget = anchorBtn;
        } catch {
          // Ignore non-writable positionTarget
        }
      }

      const vw = window.innerWidth || document.documentElement.clientWidth || 1024;
      const vh = window.innerHeight || document.documentElement.clientHeight || 768;
      let anchorRect = anchorBtn.getBoundingClientRect();
      let ddRect = dropdown.getBoundingClientRect();

      const isMeasuredNow =
        ddRect.width >= MIN_MEASURED_WIDTH_PX && ddRect.height >= MIN_MEASURED_HEIGHT_PX;

      // Run YouTube's native refit when we changed positionTarget, when a previously
      // unmeasured hidden dropdown just got real dimensions, or when it is not yet
      // anchored cleanly near anchorBtn — never fighting IronFitBehavior once settled.
      if (
        hasRefit &&
        (targetChanged ||
          (hiddenDropdown === dropdown && isMeasuredNow) ||
          !isDropdownProperlyAnchored(ddRect, anchorRect, vw, vh))
      ) {
        try {
          dropdown.refit?.();
        } catch {
          // Fall back to manual positioning check below
        }
        ddRect = dropdown.getBoundingClientRect();
      }

      const isUnmeasured =
        ddRect.width < MIN_MEASURED_WIDTH_PX || ddRect.height < MIN_MEASURED_HEIGHT_PX;
      if (isUnmeasured && allowDeferIfUnmeasured) {
        if (hiddenDropdown !== dropdown) {
          revealHiddenDropdown();
          dropdown.style.visibility = 'hidden';
          hiddenDropdown = dropdown;
          visibilityFailsafeTimer = window.setTimeout(() => {
            visibilityFailsafeTimer = null;
            if (!cleaned && trackedDropdown && anchorBtn.isConnected) {
              syncOpenDropdown(false);
            }
            revealHiddenDropdown();
          }, VISIBILITY_FAILSAFE_MS);
        }
        return;
      }

      anchorRect = anchorBtn.getBoundingClientRect();
      if (!hasRefit || !isDropdownProperlyAnchored(ddRect, anchorRect, vw, vh)) {
        applyManualDropdownPosition(dropdown, anchorBtn);
      }

      revealHiddenDropdown();
    } finally {
      // Discard mutations produced by our own refit/style writes so we never re-trigger recursively.
      observer?.takeRecords();
      isSyncing = false;
    }
  };

  const triggerOpen = () => {
    rafId = null;
    if (cleaned || !nativeMenuBtn.isConnected || !anchorBtn.isConnected) {
      cleanup();
      return;
    }

    restoreGeometry = installGeometryProxyChain(nativeMenuBtn, sourceCard, anchorBtn);

    if (typeof MutationObserver !== 'undefined') {
      const observeRoot =
        document.querySelector<HTMLElement>('ytd-popup-container') ?? document.body;
      if (observeRoot) {
        observer = new MutationObserver(() => {
          syncOpenDropdown(true);
        });
        observer.observe(observeRoot, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['style', 'aria-hidden', 'opened', 'hidden'],
        });
      }
    }

    dispatchAnchoredClick(nativeMenuBtn, anchorBtn);
    syncOpenDropdown(true);

    followUpRafId = window.requestAnimationFrame(() => {
      followUpRafId = null;
      syncOpenDropdown(true);
    });

    cleanupTimer = window.setTimeout(() => {
      cleanupTimer = null;
      cleanup();
    }, PROXY_CLEANUP_MS);
  };

  if (options?.immediate) {
    triggerOpen();
  } else {
    // Wait one animation frame so the user's original click on our shelf button
    // finishes bubbling before YouTube's iron-dropdown registers outside-click dismiss.
    rafId = window.requestAnimationFrame(triggerOpen);
  }

  return cleanup;
}
