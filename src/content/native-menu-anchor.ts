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

const EXCLUDED_MENU_BUTTON_ANCESTOR_SELECTOR =
  '[data-ytai-role], #top-level-buttons-computed, #flexible-item-buttons, ytd-thumbnail, #thumbnail';

function isExcludedMenuAncestor(node: Element): boolean {
  if (node.closest(EXCLUDED_MENU_BUTTON_ANCESTOR_SELECTOR)) return true;
  return Boolean(node.closest('.ytai-shelf') && !node.closest('.ytai-shelf-native-host'));
}

export const NATIVE_CARD_MENU_SELECTORS = [
  // Modern lockup view model (Home, Watch Sidebar, newer Search)
  '.ytLockupMetadataViewModelMenuButton button',
  '.yt-lockup-metadata-view-model__menu-button button',
  '.yt-lockup-metadata-view-model-wiz__menu-button button',
  'yt-lockup-metadata-view-model [class*="menu-button"] button',
  'yt-lockup-metadata-view-model [class*="MenuButton"] button',
  'yt-lockup-metadata-view-model button-view-model button',
  // Modern Shorts lockup cards (Search /results Shorts shelves & Home Shorts shelves)
  '.shortsLockupViewModelHostOutsideMetadataMenu button',
  '.shortsLockupViewModelHostMetadataMenu button',
  '[class*="shortsLockupViewModel"][class*="Menu"] button',
  '[class*="shorts-lockup-view-model"][class*="menu"] button',
  'ytm-shorts-lockup-view-model button-view-model button',
  'ytm-shorts-lockup-view-model yt-button-shape button',
  'ytm-shorts-lockup-view-model button[aria-label]',
  'ytd-reel-item-renderer ytd-menu-renderer button',
  // Classic Polymer ytd-menu-renderer (Search ytd-video-renderer, playlists, compact cards)
  'ytd-menu-renderer yt-icon-button.dropdown-trigger button',
  'ytd-menu-renderer button#button',
  'ytd-menu-renderer yt-icon-button button',
  'ytd-menu-renderer #button-shape button',
  'ytd-menu-renderer yt-button-shape button',
  'ytd-menu-renderer button-view-model button',
  'ytd-menu-renderer button[aria-label]',
  'ytd-menu-renderer button',
  '#menu ytd-menu-renderer button',
  '#menu button[aria-label]',
  '#menu button',
] as const;

const NATIVE_CARD_MENU_HOST_FALLBACK_SELECTORS = [
  'ytd-menu-renderer yt-icon-button.dropdown-trigger',
  'ytd-menu-renderer yt-icon-button#button',
  'ytd-menu-renderer #button-shape',
  '.ytLockupMetadataViewModelMenuButton button-view-model',
  '.shortsLockupViewModelHostOutsideMetadataMenu button-view-model',
  '.shortsLockupViewModelHostMetadataMenu button-view-model',
] as const;

function isHiddenStrictlyInsideCard(node: Element, sourceCard: Element): boolean {
  let cur: Element | null = node;
  while (cur && cur !== sourceCard) {
    if (cur.hasAttribute('hidden')) return true;
    const styleAttr = cur.getAttribute('style');
    if (styleAttr && /display\s*:\s*none/i.test(styleAttr)) return true;
    cur = cur.parentElement;
  }
  return false;
}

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

export interface NativeMenuCardMeta {
  videoId: string;
  channelName?: string;
  channelUrl?: string;
}

export interface NativeMenuDismissEvent {
  videoId: string;
  scope: 'video' | 'channel';
  channelName?: string;
  channelUrl?: string;
}

const MENU_CONTENT_SELECTOR =
  'ytd-menu-popup-renderer, yt-sheet-view-model, yt-list-view-model, tp-yt-paper-listbox';

const MENU_ITEM_SELECTOR = [
  'ytd-menu-service-item-renderer',
  'ytd-menu-navigation-item-renderer',
  'ytd-toggle-menu-service-item-renderer',
  'yt-list-item-view-model',
  'tp-yt-paper-item',
  '[role="menuitem"]',
  '[role="option"]',
].join(', ');

const DISMISSED_CARD_INNER_SELECTOR = [
  '[is-dismissed]',
  '[dismissed]',
  'ytd-notification-multi-action-renderer',
  'yt-notification-multi-action-renderer',
  'notification-multi-action-renderer',
  'ytd-dismissal-follow-up-renderer',
  'yt-dismissed-content-view-model',
  'dismissed-content-view-model',
  'feed-nudge-view-model',
  '.yt-lockup-view-model--dismissed',
].join(', ');

const VIDEO_CARD_LINK_SELECTOR =
  'a[href*="/watch?v="], a[href*="/shorts/"], a[href*="/live/"], a[href*="/playlist?list="]';

const CHANNEL_DISMISS_ICON_TYPES = new Set([
  'BLOCK',
  'DO_NOT_DISTURB',
  'DO_NOT_DISTURB_ON',
  'REMOVE_CIRCLE',
  'REMOVE_CIRCLE_OUTLINE',
  'PERSON_OFF',
  'ACCOUNT_CIRCLE_OFF',
  'DONT_RECOMMEND_CHANNEL',
  'HIDE_SOURCE',
]);

const VIDEO_DISMISS_ICON_TYPES = new Set([
  'NOT_INTERESTED',
  'NOT_INTERESTED_OFF',
  'VISIBILITY_OFF',
]);

const NON_DISMISS_ICON_TYPES = new Set([
  'ADD_TO_QUEUE_TAIL',
  'QUEUE_PLAY_NEXT',
  'WATCH_LATER',
  'PLAYLIST_ADD',
  'OFFLINE_DOWNLOAD',
  'SHARE',
  'FLAG',
  'OUTLINE_FLAG',
  'REPORT',
  'BOOKMARK',
]);

const CHANNEL_DISMISS_TEXT_RE =
  /(?:don['’]?t recommend (?:this )?channel|do not recommend (?:this )?channel|do not suggest (?:this )?channel|non consigliare (?:il |questo )?canale|no recomendar (?:el |este )?canal|ne pas recommander (?:la |cette )?cha[iî]ne|keine videos von diesem kanal|n[aã]o recomendar (?:o |este )?canal|kanaal niet aanbevelen|nie polecaj (?:tego )?kana[lł]u|не рекомендовать видео с этого канала|bu kanal[ıi] [oö]nerme|チャンネルをおすすめに表示しない|채널 추천 안함|不要推荐此频道|不要推薦這個頻道)/i;

const VIDEO_DISMISS_TEXT_RE =
  /(?:not interested|do not suggest|non mi interessa|no me interesa|pas int[eé]ress[eé]|kein interesse|n[aã]o tenho interesse|niet ge[iï]nteresseerd|nie interesuje mnie to|не интересует|i̇?lgilenmiyorum|興味なし|관심 없음|不感兴趣|不感興趣|remove from watch history|rimuovi dalla cronologia)/i;

const VISIBILITY_FAILSAFE_MS = 80;
const PROXY_CLEANUP_MS = 450;
const FEEDBACK_CORRELATION_WINDOW_MS = 2500;
const ANCHOR_MAX_GAP_PX = 48;
const MIN_MEASURED_WIDTH_PX = 40;
const MIN_MEASURED_HEIGHT_PX = 32;

interface PendingFeedbackMenuAction {
  cardMeta: NativeMenuCardMeta;
  sourceCard: HTMLElement;
  clickedAt: number;
  emittedScope: 'video' | 'channel' | null;
  onDismissed: (event: NativeMenuDismissEvent) => void;
  domCheckTimers: number[];
}

let activeMenuSessionCleanup: (() => void) | null = null;
let pendingFeedbackAction: PendingFeedbackMenuAction | null = null;

function clearPendingFeedbackAction(): void {
  if (!pendingFeedbackAction) return;
  for (const t of pendingFeedbackAction.domCheckTimers) {
    window.clearTimeout(t);
  }
  pendingFeedbackAction = null;
}

export function isYouTubeCardElementDismissed(el: HTMLElement): boolean {
  if (
    el.hasAttribute('is-dismissed') ||
    el.hasAttribute('dismissed') ||
    el.hasAttribute('hidden') ||
    el.classList.contains('yt-lockup-view-model--dismissed')
  ) {
    return true;
  }
  if (el.querySelector(DISMISSED_CARD_INNER_SELECTOR)) {
    return true;
  }
  const dismissible = el.querySelector<HTMLElement>('#dismissible');
  if (dismissible && dismissible.hasAttribute('hidden')) {
    return true;
  }
  const dismissedBox = el.querySelector<HTMLElement>('#dismissed, #dismissed-content');
  if (
    dismissedBox &&
    !dismissedBox.hasAttribute('hidden') &&
    dismissedBox.childElementCount > 0 &&
    dismissedBox.style.display !== 'none'
  ) {
    return true;
  }
  return false;
}

export function hasCardLostVideoLinkToNotice(el: HTMLElement): boolean {
  if (el.querySelector(VIDEO_CARD_LINK_SELECTOR)) return false;
  return (el.textContent?.trim().length ?? 0) > 0;
}

function inspectMenuDataForAction(root: unknown): {
  scope: 'channel' | 'video' | 'non_dismiss' | null;
  hasFeedbackEndpoint: boolean;
} {
  let iconScope: 'channel' | 'video' | 'non_dismiss' | null = null;
  let hasFeedbackEndpoint = false;
  let hasNonDismissEndpoint = false;
  let textScope: 'channel' | 'video' | null = null;

  const visited = new Set<object>();
  let visitedCount = 0;

  const walk = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 8 || visitedCount > 80) return;
    if (visited.has(node as object)) return;
    visited.add(node as object);
    visitedCount++;

    if (Array.isArray(node)) {
      for (let i = 0; i < Math.min(node.length, 8); i++) {
        walk(node[i], depth + 1);
      }
      return;
    }

    const rec = node as Record<string, unknown>;
    for (const key of Object.keys(rec)) {
      const val = rec[key];
      if (
        key === 'feedbackEndpoint' ||
        key === 'feedbackToken' ||
        key === 'replaceEnclosingAction' ||
        key === 'dismissalViewModel'
      ) {
        hasFeedbackEndpoint = true;
      } else if (
        key === 'playlistEditEndpoint' ||
        key === 'addToPlaylistServiceEndpoint' ||
        key === 'shareEntityServiceEndpoint' ||
        key === 'getReportFormEndpoint' ||
        key === 'flagEndpoint' ||
        key === 'queueAddEndpoint'
      ) {
        hasNonDismissEndpoint = true;
      }

      if (typeof val === 'string') {
        if (key === 'iconType' || key === 'imageName' || key === 'iconName') {
          const upper = val.trim().toUpperCase();
          if (CHANNEL_DISMISS_ICON_TYPES.has(upper)) {
            iconScope = 'channel';
          } else if (VIDEO_DISMISS_ICON_TYPES.has(upper) && iconScope !== 'channel') {
            iconScope = 'video';
          } else if (NON_DISMISS_ICON_TYPES.has(upper) && !iconScope) {
            iconScope = 'non_dismiss';
          }
        } else if (key === 'simpleText' || key === 'text' || key === 'content') {
          if (CHANNEL_DISMISS_TEXT_RE.test(val)) {
            textScope = 'channel';
          } else if (VIDEO_DISMISS_TEXT_RE.test(val) && textScope !== 'channel') {
            textScope = 'video';
          }
        }
      } else if (val && typeof val === 'object') {
        walk(val, depth + 1);
      }
    }
  };

  walk(root, 0);

  if (textScope === 'channel' || iconScope === 'channel') {
    return { scope: 'channel', hasFeedbackEndpoint };
  }
  if (textScope === 'video' || iconScope === 'video') {
    return { scope: 'video', hasFeedbackEndpoint };
  }
  if (hasFeedbackEndpoint) {
    return { scope: 'video', hasFeedbackEndpoint };
  }
  if (iconScope === 'non_dismiss' || hasNonDismissEndpoint) {
    return { scope: 'non_dismiss', hasFeedbackEndpoint: false };
  }
  return { scope: null, hasFeedbackEndpoint: false };
}

export function classifyMenuItemAction(
  itemEl: HTMLElement
): 'channel' | 'video' | 'non_dismiss' | null {
  const combinedLabel = [
    itemEl.getAttribute('aria-label') || '',
    itemEl.textContent || '',
  ]
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (CHANNEL_DISMISS_TEXT_RE.test(combinedLabel)) {
    return 'channel';
  }
  if (VIDEO_DISMISS_TEXT_RE.test(combinedLabel)) {
    return 'video';
  }

  let cur: HTMLElement | null = itemEl;
  for (let depth = 0; cur && depth < 4; depth++) {
    const anyEl = cur as HTMLElement & {
      data?: unknown;
      __data?: { data?: unknown };
    };
    for (const candidate of [anyEl.data, anyEl.__data?.data, anyEl.__data]) {
      if (!candidate || typeof candidate !== 'object') continue;
      const inspected = inspectMenuDataForAction(candidate);
      if (inspected.scope) {
        return inspected.scope;
      }
    }
    if (cur.tagName === 'TP-YT-IRON-DROPDOWN' || cur.tagName === 'YTD-POPUP-CONTAINER') {
      break;
    }
    cur = cur.parentElement;
  }

  return null;
}

function responseSuggestsChannelDismissal(responseData: unknown): boolean {
  if (!responseData || typeof responseData !== 'object') return false;
  try {
    const serialized = JSON.stringify(responseData);
    return (
      CHANNEL_DISMISS_TEXT_RE.test(serialized) ||
      /won['’]?t recommend (?:videos from )?this channel|don['’]?t recommend channel/i.test(
        serialized
      )
    );
  } catch {
    return false;
  }
}

export function notifyYouTubeFeedbackRequest(responseData?: unknown): void {
  const pending = pendingFeedbackAction;
  if (!pending) return;
  if (Date.now() - pending.clickedAt > FEEDBACK_CORRELATION_WINDOW_MS) {
    clearPendingFeedbackAction();
    return;
  }
  const detectedScope: 'video' | 'channel' =
    pending.emittedScope === 'channel' || responseSuggestsChannelDismissal(responseData)
      ? 'channel'
      : 'video';
  if (pending.emittedScope === detectedScope || pending.emittedScope === 'channel') {
    return;
  }
  pending.emittedScope = detectedScope;
  pending.onDismissed({
    videoId: pending.cardMeta.videoId,
    scope: detectedScope,
    channelName: pending.cardMeta.channelName,
    channelUrl: pending.cardMeta.channelUrl,
  });
}

export function findNativeMenuButtonInCard(
  sourceCard: HTMLElement | null | undefined
): HTMLElement | null {
  if (!sourceCard || !sourceCard.isConnected) return null;
  for (const sel of NATIVE_CARD_MENU_SELECTORS) {
    for (const btn of sourceCard.querySelectorAll<HTMLButtonElement>(sel)) {
      if (isExcludedMenuAncestor(btn)) continue;
      if (isHiddenStrictlyInsideCard(btn, sourceCard)) continue;
      return btn;
    }
  }
  for (const sel of NATIVE_CARD_MENU_HOST_FALLBACK_SELECTORS) {
    for (const host of sourceCard.querySelectorAll<HTMLElement>(sel)) {
      if (isExcludedMenuAncestor(host)) continue;
      if (isHiddenStrictlyInsideCard(host, sourceCard)) continue;
      const shadowBtn = host.shadowRoot?.querySelector<HTMLButtonElement>('button');
      if (shadowBtn && !shadowBtn.hasAttribute('hidden')) return shadowBtn;
      const lightBtn = host.querySelector<HTMLButtonElement>('button');
      if (lightBtn && !isHiddenStrictlyInsideCard(lightBtn, sourceCard)) return lightBtn;
      return host;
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

function dispatchAnchoredClick(nativeMenuBtn: HTMLElement, anchorBtn: HTMLElement): void {
  const rect = anchorBtn.getBoundingClientRect();
  const cx = Math.round(rect.left + rect.width / 2);
  const cy = Math.round(rect.top + rect.height / 2);
  const init: MouseEventInit = {
    bubbles: true,
    cancelable: true,
    composed: true,
    button: 0,
    detail: 1,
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

function attachMenuDismissalWatcher(
  dropdown: IronDropdownElement,
  sourceCard: HTMLElement,
  cardMeta: NativeMenuCardMeta | undefined,
  onDismissed: ((event: NativeMenuDismissEvent) => void) | undefined,
  state: {
    menuClickHost: HTMLElement | null;
    menuClickListener: ((e: Event) => void) | null;
    menuCloseListener: (() => void) | null;
    menuCloseObserver: MutationObserver | null;
    isDisposed: () => boolean;
    onClosed?: () => void;
  }
): () => void {
  const detachMenuClickWatcher = () => {
    if (state.menuClickHost && state.menuClickListener) {
      state.menuClickHost.removeEventListener('click', state.menuClickListener, true);
    }
    if (state.menuClickHost && state.menuCloseListener) {
      state.menuClickHost.removeEventListener('iron-overlay-closed', state.menuCloseListener);
    }
    state.menuCloseObserver?.disconnect();
    state.menuCloseObserver = null;
    state.menuClickHost = null;
    state.menuClickListener = null;
    state.menuCloseListener = null;
  };

  if (!cardMeta?.videoId || !onDismissed) return detachMenuClickWatcher;
  if (state.menuClickHost === dropdown && state.menuClickListener) return detachMenuClickWatcher;
  detachMenuClickWatcher();

  const handleMenuClick = (ev: Event) => {
    if (state.isDisposed()) return;
    const target = ev.target instanceof HTMLElement ? ev.target : null;
    if (!target || !dropdown.contains(target)) return;
    const itemEl = target.closest<HTMLElement>(MENU_ITEM_SELECTOR);
    if (!itemEl || !dropdown.contains(itemEl)) return;

    const action = classifyMenuItemAction(itemEl);
    if (action === 'non_dismiss') {
      clearPendingFeedbackAction();
      return;
    }

    clearPendingFeedbackAction();
    const pending: PendingFeedbackMenuAction = {
      cardMeta,
      sourceCard,
      clickedAt: Date.now(),
      emittedScope: null,
      onDismissed,
      domCheckTimers: [],
    };
    pendingFeedbackAction = pending;

    if (action === 'video' || action === 'channel') {
      pending.emittedScope = action;
      onDismissed({
        videoId: cardMeta.videoId,
        scope: action,
        channelName: cardMeta.channelName,
        channelUrl: cardMeta.channelUrl,
      });
    }

    // Backup DOM check in case YouTube dismisses the card purely client-side
    // or via an unrecognized localized WebWiz menu label without an intercepted fetch.
    const checkSourceCardDismissed = () => {
      if (pendingFeedbackAction !== pending || pending.emittedScope) return;
      if (
        !sourceCard.isConnected ||
        isYouTubeCardElementDismissed(sourceCard) ||
        hasCardLostVideoLinkToNotice(sourceCard)
      ) {
        pending.emittedScope = 'video';
        onDismissed({
          videoId: cardMeta.videoId,
          scope: 'video',
          channelName: cardMeta.channelName,
          channelUrl: cardMeta.channelUrl,
        });
      }
    };
    pending.domCheckTimers.push(
      window.setTimeout(checkSourceCardDismissed, 200),
      window.setTimeout(checkSourceCardDismissed, 650)
    );
  };

  const handleDropdownClosed = () => {
    if (!isDropdownVisible(dropdown)) {
      detachMenuClickWatcher();
      state.onClosed?.();
    }
  };

  state.menuClickHost = dropdown;
  state.menuClickListener = handleMenuClick;
  state.menuCloseListener = handleDropdownClosed;
  dropdown.addEventListener('click', handleMenuClick, true);
  dropdown.addEventListener('iron-overlay-closed', handleDropdownClosed);
  if (typeof MutationObserver !== 'undefined') {
    state.menuCloseObserver = new MutationObserver(handleDropdownClosed);
    state.menuCloseObserver.observe(dropdown, {
      attributes: true,
      attributeFilter: ['style', 'aria-hidden', 'opened', 'hidden'],
    });
  }
  return detachMenuClickWatcher;
}

const NATIVE_MENU_WATCH_TIMEOUT_MS = 800;

/**
 * Watches for YouTube's native options dropdown after a user clicks a relocated
 * native card's three-dot (`⋮`) button directly — without installing geometry proxies
 * or dispatching synthetic clicks.
 */
export function watchNativeMenuDismissal(
  sourceCard: HTMLElement,
  options: {
    cardMeta: NativeMenuCardMeta;
    onDismissed: (event: NativeMenuDismissEvent) => void;
  }
): () => void {
  activeMenuSessionCleanup?.();
  if (!sourceCard.isConnected || !options.cardMeta.videoId) {
    return () => {};
  }

  let disposed = false;
  let openObserver: MutationObserver | null = null;
  let openRafId: number | null = null;
  let openTimeoutId: number | null = null;
  const watcherState: {
    menuClickHost: HTMLElement | null;
    menuClickListener: ((e: Event) => void) | null;
    menuCloseListener: (() => void) | null;
    menuCloseObserver: MutationObserver | null;
    isDisposed: () => boolean;
    onClosed: () => void;
  } = {
    menuClickHost: null,
    menuClickListener: null,
    menuCloseListener: null,
    menuCloseObserver: null,
    isDisposed: () => disposed,
    onClosed: () => cleanup(),
  };

  const stopOpenWatcher = () => {
    if (openRafId !== null) {
      window.cancelAnimationFrame(openRafId);
      openRafId = null;
    }
    if (openTimeoutId !== null) {
      window.clearTimeout(openTimeoutId);
      openTimeoutId = null;
    }
    openObserver?.disconnect();
    openObserver = null;
  };

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    if (activeMenuSessionCleanup === cleanup) {
      activeMenuSessionCleanup = null;
    }
    stopOpenWatcher();
    if (watcherState.menuClickHost && watcherState.menuClickListener) {
      watcherState.menuClickHost.removeEventListener('click', watcherState.menuClickListener, true);
    }
    if (watcherState.menuClickHost && watcherState.menuCloseListener) {
      watcherState.menuClickHost.removeEventListener(
        'iron-overlay-closed',
        watcherState.menuCloseListener
      );
    }
    watcherState.menuCloseObserver?.disconnect();
    watcherState.menuCloseObserver = null;
    watcherState.menuClickHost = null;
    watcherState.menuClickListener = null;
    watcherState.menuCloseListener = null;
  };

  activeMenuSessionCleanup = cleanup;

  const checkForOpenDropdown = () => {
    if (disposed) return;
    const dropdown = findOpenMenuDropdown();
    if (!dropdown) return;
    attachMenuDismissalWatcher(
      dropdown,
      sourceCard,
      options.cardMeta,
      options.onDismissed,
      watcherState
    );
    stopOpenWatcher();
  };

  if (typeof MutationObserver !== 'undefined') {
    const observeRoot =
      document.querySelector<HTMLElement>('ytd-popup-container') ?? document.body;
    if (observeRoot) {
      openObserver = new MutationObserver(() => {
        checkForOpenDropdown();
      });
      openObserver.observe(observeRoot, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style', 'aria-hidden', 'opened', 'hidden'],
      });
    }
  }

  checkForOpenDropdown();
  if (!disposed && !watcherState.menuClickHost) {
    openRafId = window.requestAnimationFrame(() => {
      openRafId = null;
      checkForOpenDropdown();
    });
    openTimeoutId = window.setTimeout(() => {
      openTimeoutId = null;
      if (!watcherState.menuClickHost) {
        cleanup();
      } else {
        stopOpenWatcher();
      }
    }, NATIVE_MENU_WATCH_TIMEOUT_MS);
  }

  return cleanup;
}

export function openNativeCardMenuForElements(
  sourceCard: HTMLElement,
  anchorBtn: HTMLElement,
  options?: {
    immediate?: boolean;
    cardMeta?: NativeMenuCardMeta;
    onDismissed?: (event: NativeMenuDismissEvent) => void;
  }
): () => void {
  activeMenuSessionCleanup?.();

  if (!sourceCard.isConnected || !anchorBtn.isConnected) {
    return () => {};
  }
  const nativeMenuBtn = findNativeMenuButtonInCard(sourceCard);
  if (!nativeMenuBtn) {
    return () => {};
  }

  let anchorCleaned = false;
  let allCleaned = false;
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
  let detachMenuWatcher: (() => void) | null = null;
  const watcherState: {
    menuClickHost: HTMLElement | null;
    menuClickListener: ((e: Event) => void) | null;
    menuCloseListener: (() => void) | null;
    menuCloseObserver: MutationObserver | null;
    isDisposed: () => boolean;
  } = {
    menuClickHost: null,
    menuClickListener: null,
    menuCloseListener: null,
    menuCloseObserver: null,
    isDisposed: () => allCleaned,
  };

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

  const detachMenuClickWatcher = () => {
    detachMenuWatcher?.();
    detachMenuWatcher = null;
  };

  const cleanupAnchorProxy = () => {
    if (anchorCleaned) return;
    anchorCleaned = true;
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

  const cleanup = () => {
    if (allCleaned) return;
    allCleaned = true;
    if (activeMenuSessionCleanup === cleanup) {
      activeMenuSessionCleanup = null;
    }
    cleanupAnchorProxy();
    detachMenuClickWatcher();
  };

  activeMenuSessionCleanup = cleanup;

  const attachMenuClickWatcher = (dropdown: IronDropdownElement) => {
    detachMenuWatcher = attachMenuDismissalWatcher(
      dropdown,
      sourceCard,
      options?.cardMeta,
      options?.onDismissed,
      watcherState
    );
  };

  const syncOpenDropdown = (allowDeferIfUnmeasured: boolean) => {
    if (anchorCleaned || isSyncing || !anchorBtn.isConnected) return;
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
      attachMenuClickWatcher(dropdown);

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
            if (!anchorCleaned && trackedDropdown && anchorBtn.isConnected) {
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
    if (anchorCleaned || !nativeMenuBtn.isConnected || !anchorBtn.isConnected) {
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

    // Tear down temporary geometry overrides after layout settles, while keeping
    // the open-menu click watcher active until the user selects an option or closes the menu.
    cleanupTimer = window.setTimeout(() => {
      cleanupTimer = null;
      cleanupAnchorProxy();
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
