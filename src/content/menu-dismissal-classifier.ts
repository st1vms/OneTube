export type IronDropdownElement = HTMLElement & {
  positionTarget?: Element | null;
  refit?: () => void;
};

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

export const MENU_CONTENT_SELECTOR =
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

const FEEDBACK_CORRELATION_WINDOW_MS = 2500;

interface PendingFeedbackMenuAction {
  cardMeta: NativeMenuCardMeta;
  sourceCard: HTMLElement;
  clickedAt: number;
  emittedScope: 'video' | 'channel' | null;
  onDismissed: (event: NativeMenuDismissEvent) => void;
  domCheckTimers: number[];
}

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

export function isDropdownVisible(dd: HTMLElement): boolean {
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

export function findOpenMenuDropdown(): IronDropdownElement | null {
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

export function attachMenuDismissalWatcher(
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
