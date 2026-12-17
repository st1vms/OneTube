import { applyContentDir, getContentLocale, tc } from '../../shared/i18n/content-runtime';
import { formatMatchReason } from '../../shared/match-reason';
import type { RuleMatch, VideoCardInput, VideoEvaluationResult } from '../../shared/types';
import {
  extractPlaylistIdFromUrl,
  extractVideoIdFromUrl,
  findNativeCardMenuButton,
  isInsideHiddenYouTubePage,
  isYouTubeShortCardElement,
  YT_SELECTORS,
  type ShelfMountPoint,
} from '../selectors';
import { createContentIcon } from './icons';
import {
  dismissDisconnectedTagTooltip,
  getReadablePillTextColor,
  hideTagTooltip,
  showTagTooltip,
} from './tag-tooltip';

export { getReadablePillTextColor, hideTagTooltip, showTagTooltip };

export type ShelfLayoutMode = 'grid' | 'search-list' | 'vertical';

export interface ShelfItemRecord {
  card: VideoCardInput;
  result: VideoEvaluationResult;
  originalElement: HTMLElement;
  originalElements: Set<HTMLElement>;
  orderIndex: number;
  signature: string;
}

interface NativeCardRelocation {
  videoId: string;
  el: HTMLElement;
  anchor: Comment;
  originalParent: Node;
  parentShelfWrap: HTMLElement | null;
  fallbackGridContents: HTMLElement | null;
  slotEl: HTMLDivElement;
  nativeHostEl: HTMLDivElement;
  footerEl: HTMLDivElement;
  renderSig: string;
}

const PARENT_SHELF_SELECTOR = [
  'grid-shelf-view-model',
  'ytd-reel-shelf-renderer',
  'ytd-shelf-renderer',
  'ytd-rich-shelf-renderer',
].join(', ');

const NATIVE_REPARENTABLE_CARD_SELECTOR = [
  'ytd-rich-item-renderer',
  'ytd-video-renderer',
  'ytd-radio-renderer',
  'ytd-playlist-renderer',
  'ytd-grid-video-renderer',
  'ytd-grid-radio-renderer',
  'ytd-grid-playlist-renderer',
  'ytd-playlist-video-renderer',
  'ytd-compact-video-renderer',
  'ytd-compact-radio-renderer',
  'ytd-compact-playlist-renderer',
  'yt-lockup-view-model',
].join(', ');

const TOAST_BACKOFF_BASE_MS = 4000;
const TOAST_BACKOFF_MAX_MS = 30000;
const HEADER_SAFE_OFFSET_PX = 56;
const PREVIEW_IMAGE_DELAY_MS = 180;
const PREVIEW_FRAME_CYCLE_MS = 900;
const VALID_YT_VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const HOVER_ISOLATION_EVENTS = [
  'mouseover',
  'mouseenter',
  'mousemove',
  'pointerover',
  'pointerenter',
  'pointermove',
] as const;

function isolateHoverEvents(el: HTMLElement): void {
  for (const evName of HOVER_ISOLATION_EVENTS) {
    el.addEventListener(evName, (e) => {
      e.stopPropagation();
    });
  }
}

function moveDomNode(parent: Node, node: Node, beforeNode: Node | null): void {
  const ref = beforeNode && beforeNode.parentNode === parent ? beforeNode : null;
  if (node.parentNode === parent && node.nextSibling === ref) {
    return;
  }
  const parentWithMove = parent as Node & {
    moveBefore?: (movedNode: Node, referenceNode: Node | null) => void;
  };
  if (
    typeof parentWithMove.moveBefore === 'function' &&
    (node as Element).isConnected &&
    (parent as Element).isConnected
  ) {
    try {
      parentWithMove.moveBefore(node, ref);
      return;
    } catch {
      // Fall back to insertBefore if moveBefore is unsupported for this node pair
    }
  }
  parent.insertBefore(node, ref);
}

function canReparentNativeCard(
  card: VideoCardInput,
  el: HTMLElement | null | undefined,
  shelfEl: HTMLElement | null
): boolean {
  if (!el || !el.isConnected || !el.parentNode) return false;
  if (isYouTubeShortCardElement(el, card.videoUrl)) return false;
  if (!el.matches(NATIVE_REPARENTABLE_CARD_SELECTOR)) return false;
  if (shelfEl && el.contains(shelfEl)) return false;
  return true;
}

function setDedupedState(el: HTMLElement, deduped: boolean): void {
  // Never hide original cards inside YouTube Search Results (<ytd-search>) — doing so
  // empties Shorts shelves and triggers YouTube's infinite-scroll continuation loop.
  const effectiveDeduped = deduped && !el.closest('ytd-search');
  if (effectiveDeduped) {
    if (el.getAttribute('data-ytai-deduped') !== 'true') {
      el.setAttribute('data-ytai-deduped', 'true');
    }
  } else if (el.hasAttribute('data-ytai-deduped')) {
    el.removeAttribute('data-ytai-deduped');
  }
}

function clearInlineDecorationsFromNativeCard(el: HTMLElement): void {
  if (el.hasAttribute('data-ytai-deduped')) {
    el.removeAttribute('data-ytai-deduped');
  }
  if (el.hasAttribute('data-ytai-inline-highlight')) {
    el.removeAttribute('data-ytai-inline-highlight');
    el.style.removeProperty('--ytai-glow-color');
  }
  const inlinePill = el.querySelector(':scope > [data-ytai-role="inline-pill"]');
  if (inlinePill) {
    inlinePill.remove();
  }
  if (el.hasAttribute('data-ytai-masked')) {
    el.removeAttribute('data-ytai-masked');
  }
  const maskOverlay = el.querySelector(':scope > [data-ytai-role="mask-overlay"]');
  if (maskOverlay) {
    maskOverlay.remove();
  }
  if (el.hasAttribute('data-ytai-revealed-blocked')) {
    el.removeAttribute('data-ytai-revealed-blocked');
  }
  delete el.dataset.ytaiRevealedSig;
  for (const node of el.querySelectorAll(
    ':scope > [data-ytai-role="rehide-chip"], :scope > [data-ytai-role="revealed-filter-pills"]'
  )) {
    node.remove();
  }
}

/**
 * Returns all distinct matched highlighter rules for a video, deduplicated by `ruleId`
 * (keeping the highest-scoring match per rule) and sorted descending by confidence score.
 */
export function getMatchedHighlighters(result: VideoEvaluationResult): RuleMatch[] {
  const byRuleId = new Map<string, RuleMatch>();
  for (const m of result.allMatches) {
    if (m.ruleType !== 'highlighter') continue;
    const prev = byRuleId.get(m.ruleId);
    if (!prev || m.score > prev.score) {
      byRuleId.set(m.ruleId, m);
    }
  }
  if (byRuleId.size === 0 && result.topHighlighter) {
    byRuleId.set(result.topHighlighter.ruleId, result.topHighlighter);
  }
  return [...byRuleId.values()].sort((a, b) => b.score - a.score);
}

function computeShelfItemSignature(card: VideoCardInput, result: VideoEvaluationResult): string {
  // Deliberately exclude card.thumbnailUrl so YouTube lazy-loading/hover thumbnail swaps
  // never tear down and flash already-rendered shelf cards.
  const hlSig = getMatchedHighlighters(result)
    .map(
      (m) =>
        `${m.ruleId}:${m.ruleName}:${Math.round(m.score * 100)}:${m.glowColor ?? ''}:${m.matchSource ?? ''}:${m.matchedExcerpt ?? ''}:${m.matchDetail ?? ''}`
    )
    .join(',');
  return [
    card.videoId,
    card.title,
    result.ruleSetHash,
    hlSig,
  ].join('|');
}

function normalizeMountPoint(
  resolved: HTMLElement | ShelfMountPoint | null
): ShelfMountPoint | null {
  if (!resolved) return null;
  if ('parent' in resolved) {
    return resolved;
  }
  return { parent: resolved, insertBefore: resolved.firstElementChild };
}

interface ActiveHoverPreview {
  videoId: string;
  previewVideoId: string;
  baseVideoUrl: string;
  thumbWrap: HTMLDivElement;
  thumbLink: HTMLAnchorElement;
  imageDelayTimer: number | null;
  frameCycleTimer: number | null;
  previewImgEl: HTMLImageElement | null;
  progressTrackEl: HTMLDivElement | null;
  progressBarEl: HTMLDivElement | null;
}

function resolvePreviewVideoId(card: VideoCardInput): string | null {
  if (card.isLive) return null;
  if (VALID_YT_VIDEO_ID_RE.test(card.videoId)) return card.videoId;
  if (card.seedVideoId && VALID_YT_VIDEO_ID_RE.test(card.seedVideoId)) return card.seedVideoId;
  return null;
}

export class HighlightShelfController {
  private readonly orientation: 'horizontal' | 'vertical';
  private readonly layoutModeResolver: () => ShelfLayoutMode;
  private readonly mountResolver: () => HTMLElement | ShelfMountPoint | null;
  private readonly deduplicateOriginal: () => boolean;
  private readonly maxDisplayedItems: () => number;
  private readonly onOpenNativeMenu?: (
    sourceCard: HTMLElement,
    anchorBtn: HTMLElement,
    card: Pick<VideoCardInput, 'videoId' | 'channelName' | 'channelUrl'>
  ) => void;
  private readonly shelfId: string;
  private readonly items = new Map<string, ShelfItemRecord>();
  private readonly renderedCards = new Map<string, { el: HTMLDivElement; renderSig: string }>();
  private readonly relocatedByVideoId = new Map<string, NativeCardRelocation>();
  private readonly relocatedByElement = new WeakMap<HTMLElement, string>();
  private readonly relocatedIdsByParentShelf = new WeakMap<HTMLElement, Set<string>>();

  private shelfEl: HTMLDivElement | null = null;
  private countBadgeEl: HTMLSpanElement | null = null;
  private toggleBtnEl: HTMLButtonElement | null = null;
  private toggleBtnCollapsedState: boolean | null = null;
  private listEl: HTMLDivElement | null = null;
  private collapsed = false;
  private dirtyWhileCollapsed = false;
  private nextOrder = 0;
  private activePreview: ActiveHoverPreview | null = null;
  private hoveredNativeCardEl: HTMLElement | null = null;
  private readonly clippedPreviewEls = new Set<HTMLElement>();
  private readonly pointerDisabledPreviewEls = new Set<HTMLElement>();
  private nativePreviewObserver: MutationObserver | null = null;
  private observedPreviewEl: HTMLElement | null = null;
  private nativePreviewScrollAttached = false;
  private nativePreviewPollTimer: number | null = null;
  private suppressPreviewAfterScroll = false;
  private dispatchingSyntheticPreviewLeave = false;
  private nativePreviewRafId: number | null = null;
  private wheelScrollTargetTop: number | null = null;
  private lastSyntheticWheelAt = 0;
  private normalizeWheelDeltaY(e: Event): number {
    if (!('deltaY' in e)) return 0;
    const raw = Number((e as WheelEvent).deltaY);
    if (!Number.isFinite(raw) || raw === 0) return 0;
    const mode = 'deltaMode' in e ? Number((e as WheelEvent).deltaMode) : 0;
    if (mode === 1) return raw * 16;
    if (mode === 2) return raw * (this.listEl?.clientHeight || 400);
    return raw;
  }
  private scrollShelfListByWheel(e: Event): void {
    if (!this.listEl || this.collapsed) return;
    const deltaY = this.normalizeWheelDeltaY(e);
    if (deltaY === 0) return;
    const maxScrollTop = Math.max(0, this.listEl.scrollHeight - this.listEl.clientHeight);
    if (maxScrollTop <= 0) return;
    const deltaMode = 'deltaMode' in e ? Number((e as WheelEvent).deltaMode) : 0;
    const isDiscreteWheel = deltaMode !== 0 || Math.abs(deltaY) >= 40;
    if (isDiscreteWheel && typeof this.listEl.scrollTo === 'function') {
      const now = Date.now();
      const baseTop =
        this.wheelScrollTargetTop !== null && now - this.lastSyntheticWheelAt < 300
          ? this.wheelScrollTargetTop
          : this.listEl.scrollTop;
      const nextTop = Math.min(maxScrollTop, Math.max(0, baseTop + deltaY));
      this.wheelScrollTargetTop = nextTop;
      this.lastSyntheticWheelAt = now;
      try {
        this.listEl.scrollTo({ top: nextTop, behavior: 'smooth' });
        return;
      } catch {
        // Fall back to direct scrollTop assignment if smooth scrollTo is unsupported
      }
    }
    this.wheelScrollTargetTop = null;
    const nextTop = Math.min(maxScrollTop, Math.max(0, this.listEl.scrollTop + deltaY));
    if (nextTop !== this.listEl.scrollTop) {
      this.listEl.scrollTop = nextTop;
    }
  }
  private isPointInsideExpandedShelf(clientX: number, clientY: number): boolean {
    if (this.collapsed || !this.shelfEl?.isConnected || !this.listEl?.isConnected) return false;
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY) || (clientX === 0 && clientY === 0)) {
      return false;
    }
    const rect = this.shelfEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    return (
      clientX >= rect.left &&
      clientX <= rect.right &&
      clientY >= rect.top &&
      clientY <= rect.bottom
    );
  }
  private readonly handleShelfWheel = (e: WheelEvent): void => {
    if (this.collapsed || !this.listEl?.isConnected || e.ctrlKey) return;
    const deltaY = this.normalizeWheelDeltaY(e);
    const deltaX = 'deltaX' in e ? Number(e.deltaX) || 0 : 0;
    if (deltaY === 0 && deltaX === 0) return;
    if (deltaY === 0) return;
    const insideList = e.target instanceof Node && this.listEl.contains(e.target);
    const maxScrollTop = Math.max(0, this.listEl.scrollHeight - this.listEl.clientHeight);
    if (!insideList) {
      e.preventDefault();
      this.scrollShelfListByWheel(e);
      return;
    }
    const canScrollDown = deltaY > 0 && this.listEl.scrollTop < maxScrollTop - 1;
    const canScrollUp = deltaY < 0 && this.listEl.scrollTop > 0;
    if (maxScrollTop <= 0 || (!canScrollDown && !canScrollUp)) {
      e.preventDefault();
    } else {
      this.wheelScrollTargetTop = null;
    }
  };
  private readonly handleNativePreviewSync = (e?: Event): void => {
    if (e && e.target === this.listEl) return;
    this.syncNativeHoverPreviewClip();
    if (
      this.nativePreviewRafId === null &&
      typeof window !== 'undefined' &&
      typeof window.requestAnimationFrame === 'function'
    ) {
      this.nativePreviewRafId = window.requestAnimationFrame(() => {
        this.nativePreviewRafId = null;
        this.syncNativeHoverPreviewClip();
      });
    }
  };
  private readonly handlePreviewWheel = (e: Event): void => {
    if (this.relocatedByVideoId.size === 0 || this.collapsed || !this.listEl?.isConnected) return;
    const targetPreview =
      e.currentTarget instanceof HTMLElement ? e.currentTarget : this.observedPreviewEl;
    let hasShelfPreview = false;
    if (targetPreview && !targetPreview.hasAttribute('hidden')) {
      const { reloc, hasExplicitIdentifier } = this.findRelocatedCardForPreviewEl(targetPreview);
      if (reloc) {
        hasShelfPreview = true;
      } else if (!hasExplicitIdentifier) {
        hasShelfPreview = this.clippedPreviewEls.size > 0 || Boolean(this.hoveredNativeCardEl);
      }
    } else if (!targetPreview) {
      hasShelfPreview = this.clippedPreviewEls.size > 0 || Boolean(this.hoveredNativeCardEl);
    }
    const clientX = 'clientX' in e ? Number((e as WheelEvent).clientX) : NaN;
    const clientY = 'clientY' in e ? Number((e as WheelEvent).clientY) : NaN;
    const overShelf = this.isPointInsideExpandedShelf(clientX, clientY);
    if (!hasShelfPreview && !overShelf) return;
    if (!('ctrlKey' in e && (e as WheelEvent).ctrlKey)) {
      const deltaY = this.normalizeWheelDeltaY(e);
      if (deltaY !== 0 || hasShelfPreview) {
        e.preventDefault();
        this.scrollShelfListByWheel(e);
      }
    }
    if (hasShelfPreview) {
      this.dismissNativeHoverPreviewOnScroll();
    }
  };
  private readonly handlePreviewMouseLeave = (e: MouseEvent): void => {
    if (this.dispatchingSyntheticPreviewLeave) return;
    this.suppressPreviewAfterScroll = false;
    const related = e.relatedTarget instanceof Node ? e.relatedTarget : null;
    if (related && this.shelfEl?.contains(related)) {
      this.syncNativeHoverPreviewClip();
      return;
    }
    this.hoveredNativeCardEl = null;
    this.syncNativeHoverPreviewClip();
  };

  // Off-screen "new highlighted results" toast state (feed/results shelf & Watch Up Next sidebar shelf)
  private readonly unseenOffscreenIds = new Set<string>();
  private toastEl: HTMLDivElement | null = null;
  private toastLabelEl: HTMLSpanElement | null = null;
  private toastDotEl: HTMLSpanElement | null = null;
  private toastActionEl: HTMLSpanElement | null = null;
  private toastArrowDirection: 'up' | 'down' | null = null;
  private toastVisible = false;
  private dismissCount = 0;
  private cooldownUntil = 0;
  private reappearTimer: number | null = null;
  private lastAccentColor = '#38bdf8';
  private shelfVisibilityObserver: IntersectionObserver | null = null;
  private observedShelfEl: HTMLElement | null = null;
  private scrollListenerAttached = false;

  private readonly handleViewportCheck = (): void => {
    if (!this.shelfEl || !this.shelfEl.isConnected) return;
    if (this.isFullscreenActive()) {
      if (this.toastVisible) {
        this.hideToastDom();
      }
      return;
    }
    if (!this.isShelfOffscreen()) {
      this.resetToastState();
      return;
    }
    if (this.toastVisible) {
      this.syncToastContent();
    } else if (
      this.unseenOffscreenIds.size > 0 &&
      this.reappearTimer === null &&
      Date.now() >= this.cooldownUntil
    ) {
      this.showToast();
    }
  };

  constructor(options: {
    orientation: 'horizontal' | 'vertical';
    layoutMode?: () => ShelfLayoutMode;
    mountResolver: () => HTMLElement | ShelfMountPoint | null;
    deduplicateOriginal?: () => boolean;
    maxDisplayedItems?: () => number;
    onOpenNativeMenu?: (
      sourceCard: HTMLElement,
      anchorBtn: HTMLElement,
      card: Pick<VideoCardInput, 'videoId' | 'channelName' | 'channelUrl'>
    ) => void;
  }) {
    this.orientation = options.orientation;
    this.layoutModeResolver =
      options.layoutMode ??
      (() => (options.orientation === 'vertical' ? 'vertical' : 'grid'));
    this.mountResolver = options.mountResolver;
    this.deduplicateOriginal = options.deduplicateOriginal ?? (() => true);
    this.maxDisplayedItems = options.maxDisplayedItems ?? (() => Number.POSITIVE_INFINITY);
    this.onOpenNativeMenu = options.onOpenNativeMenu;
    this.shelfId =
      options.orientation === 'vertical'
        ? 'ytai-sidebar-highlight-shelf'
        : 'ytai-feed-highlight-shelf';
  }

  public getRelocatedElement(videoId: string): HTMLElement | null {
    return this.relocatedByVideoId.get(videoId)?.el ?? null;
  }

  public getRelocatedCount(): number {
    return this.relocatedByVideoId.size;
  }

  public isAnchorAlive(videoId: string): boolean {
    const reloc = this.relocatedByVideoId.get(videoId);
    if (!reloc) return true;
    return reloc.anchor.isConnected || Boolean(reloc.fallbackGridContents?.isConnected);
  }

  private syncParentShelfEmptyState(shelfWrap: HTMLElement | null): void {
    if (!shelfWrap || !shelfWrap.isConnected) return;
    // Never collapse Shorts shelves inside Search Results (/results)
    if (
      shelfWrap.closest('ytd-search') &&
      shelfWrap.matches('grid-shelf-view-model, ytd-reel-shelf-renderer')
    ) {
      shelfWrap.removeAttribute('data-ytai-empty-shelf');
      return;
    }

    const cards = shelfWrap.querySelectorAll<HTMLElement>(YT_SELECTORS.feedCards);
    let totalTopLevel = 0;
    let dedupedTopLevel = 0;
    for (const c of cards) {
      if (c.closest('.ytai-shelf')) continue;
      if (c.parentElement?.closest(YT_SELECTORS.feedCards)) continue;
      totalTopLevel++;
      if (c.getAttribute('data-ytai-deduped') === 'true') {
        dedupedTopLevel++;
      }
    }
    const relocatedCount = this.relocatedIdsByParentShelf.get(shelfWrap)?.size ?? 0;
    const remainingVisible = totalTopLevel - dedupedTopLevel;
    if (remainingVisible === 0 && (dedupedTopLevel > 0 || relocatedCount > 0)) {
      shelfWrap.setAttribute('data-ytai-empty-shelf', 'true');
    } else {
      shelfWrap.removeAttribute('data-ytai-empty-shelf');
    }
  }

  private pickNativeCandidate(
    card: VideoCardInput,
    originalElement: HTMLElement,
    elemSet: Iterable<HTMLElement>
  ): HTMLElement | null {
    const existingReloc = this.relocatedByVideoId.get(card.videoId);
    if (existingReloc && existingReloc.el.isConnected && !isYouTubeShortCardElement(existingReloc.el, card.videoUrl)) {
      return existingReloc.el;
    }
    const isUsable = (el: HTMLElement) => {
      if (!canReparentNativeCard(card, el, this.shelfEl)) return false;
      const ownerId = this.relocatedByElement.get(el);
      return !ownerId || ownerId === card.videoId;
    };
    if (isUsable(originalElement)) {
      return originalElement;
    }
    for (const el of elemSet) {
      if (isUsable(el)) return el;
    }
    return null;
  }

  private relocateNativeCard(
    videoId: string,
    nativeEl: HTMLElement,
    card: VideoCardInput,
    listEl: HTMLDivElement,
    beforeSlot: Node | null
  ): NativeCardRelocation {
    const existingReloc = this.relocatedByVideoId.get(videoId);
    if (existingReloc) {
      return existingReloc;
    }

    const originalParent = nativeEl.parentNode!;
    const parentShelfWrap = nativeEl.closest<HTMLElement>(PARENT_SHELF_SELECTOR);
    const fallbackGridContents = nativeEl.closest<HTMLElement>(
      'ytd-rich-grid-renderer > #contents, ytd-section-list-renderer > #contents, #related #items, ytd-watch-next-secondary-results-renderer #items'
    );

    const slotEl = document.createElement('div');
    slotEl.className = 'ytai-shelf-card ytai-shelf-card--native';
    slotEl.setAttribute('data-ytai-video-id', videoId);
    if (card.channelName) {
      slotEl.setAttribute('data-ytai-channel-name', card.channelName);
    }
    if (card.channelUrl) {
      slotEl.setAttribute('data-ytai-channel-url', card.channelUrl);
    }

    const nativeHostEl = document.createElement('div');
    nativeHostEl.className = 'ytai-shelf-native-host';
    nativeHostEl.addEventListener('mouseenter', () => {
      this.suppressPreviewAfterScroll = false;
      this.hoveredNativeCardEl = nativeEl;
      this.ensureNativePreviewWatch();
      this.syncNativeHoverPreviewClip();
    });
    nativeHostEl.addEventListener('mouseleave', (e: MouseEvent) => {
      const related = e.relatedTarget instanceof Element ? e.relatedTarget : null;
      if (related && related.closest('ytd-video-preview')) {
        this.syncNativeHoverPreviewClip();
        return;
      }
      if (this.hoveredNativeCardEl === nativeEl) {
        this.hoveredNativeCardEl = null;
      }
      this.syncNativeHoverPreviewClip();
    });

    const footerEl = document.createElement('div');
    footerEl.className = 'ytai-shelf-native-footer';
    footerEl.setAttribute('data-ytai-role', 'shelf-native-footer');
    isolateHoverEvents(footerEl);

    // Mount slotEl into the live shelf list BEFORE moving nativeEl so nativeHostEl.isConnected
    // is true and moveDomNode can use Chrome's atomic moveBefore() without disconnectedCallback.
    slotEl.append(nativeHostEl, footerEl);
    moveDomNode(listEl, slotEl, beforeSlot);

    const anchor = document.createComment('ytai-slot');
    originalParent.insertBefore(anchor, nativeEl);
    clearInlineDecorationsFromNativeCard(nativeEl);
    nativeEl.setAttribute('data-ytai-relocated', 'true');
    moveDomNode(nativeHostEl, nativeEl, null);

    const reloc: NativeCardRelocation = {
      videoId,
      el: nativeEl,
      anchor,
      originalParent,
      parentShelfWrap,
      fallbackGridContents,
      slotEl,
      nativeHostEl,
      footerEl,
      renderSig: '',
    };
    this.relocatedByVideoId.set(videoId, reloc);
    this.relocatedByElement.set(nativeEl, videoId);
    if (parentShelfWrap) {
      let set = this.relocatedIdsByParentShelf.get(parentShelfWrap);
      if (!set) {
        set = new Set<string>();
        this.relocatedIdsByParentShelf.set(parentShelfWrap, set);
      }
      set.add(videoId);
      this.syncParentShelfEmptyState(parentShelfWrap);
    }
    this.ensureNativePreviewWatch();

    return reloc;
  }

  private restoreNativeCard(
    videoId: string,
    options?: { preserveDeduped?: boolean }
  ): void {
    const reloc = this.relocatedByVideoId.get(videoId);
    if (!reloc) return;

    reloc.el.removeAttribute('data-ytai-relocated');

    const hasOtherLiveElementIn = (container: Node, directChildOnly: boolean): boolean => {
      const entry = this.items.get(videoId);
      if (!entry) return false;
      for (const el of entry.originalElements) {
        if (el === reloc.el || !el.isConnected) continue;
        if (directChildOnly ? el.parentNode === container : container.contains(el)) {
          return true;
        }
      }
      return false;
    };

    const stillOwnedOrConnected =
      reloc.el.parentElement === reloc.nativeHostEl || reloc.el.isConnected;
    if (stillOwnedOrConnected) {
      if (
        reloc.anchor.parentNode &&
        (reloc.anchor.isConnected || !reloc.fallbackGridContents?.isConnected)
      ) {
        if (hasOtherLiveElementIn(reloc.anchor.parentNode, true)) {
          reloc.el.remove();
        } else {
          moveDomNode(reloc.anchor.parentNode, reloc.el, reloc.anchor);
        }
      } else if (reloc.fallbackGridContents?.isConnected) {
        if (hasOtherLiveElementIn(reloc.fallbackGridContents, false)) {
          reloc.el.remove();
        } else {
          moveDomNode(reloc.fallbackGridContents, reloc.el, null);
        }
      } else {
        reloc.el.remove();
      }
      if (options?.preserveDeduped && reloc.el.isConnected) {
        setDedupedState(reloc.el, true);
      }
    }
    reloc.anchor.remove();

    reloc.slotEl.remove();
    this.relocatedByVideoId.delete(videoId);
    this.relocatedByElement.delete(reloc.el);

    if (this.hoveredNativeCardEl === reloc.el) {
      this.hoveredNativeCardEl = null;
    }
    if (this.relocatedByVideoId.size === 0) {
      this.clearNativeHoverPreviewClip(true);
    } else {
      this.syncNativeHoverPreviewClip();
    }

    if (reloc.parentShelfWrap) {
      const set = this.relocatedIdsByParentShelf.get(reloc.parentShelfWrap);
      set?.delete(videoId);
      this.syncParentShelfEmptyState(reloc.parentShelfWrap);
    }
  }

  private restoreAllRelocatedCards(): void {
    for (const vid of [...this.relocatedByVideoId.keys()]) {
      this.restoreNativeCard(vid);
    }
  }

  private updateNativeSlotChrome(
    reloc: NativeCardRelocation,
    entry: ShelfItemRecord,
    layout: ShelfLayoutMode
  ): void {
    const { card, result } = entry;
    const matchedHighlighters = getMatchedHighlighters(result);
    const highlighter = matchedHighlighters[0] ?? result.topHighlighter!;

    const compactClass = layout === 'vertical' ? ' ytai-shelf-card--compact' : '';
    reloc.slotEl.className = `ytai-shelf-card ytai-shelf-card--native${compactClass} ytai-shelf-card--glow`;
    reloc.slotEl.setAttribute('data-ytai-video-id', card.videoId);
    reloc.slotEl.style.setProperty('--ytai-glow-color', highlighter.glowColor || '#38bdf8');
    if (card.channelName) {
      reloc.slotEl.setAttribute('data-ytai-channel-name', card.channelName);
    } else {
      reloc.slotEl.removeAttribute('data-ytai-channel-name');
    }
    if (card.channelUrl) {
      reloc.slotEl.setAttribute('data-ytai-channel-url', card.channelUrl);
    } else {
      reloc.slotEl.removeAttribute('data-ytai-channel-url');
    }

    reloc.footerEl.replaceChildren();
    if (matchedHighlighters.length > 1) {
      const countPill = document.createElement('span');
      countPill.className = 'ytai-shelf-match-count';
      countPill.textContent = tc('shelf.rulesMatchedCount', {
        count: matchedHighlighters.length,
      });
      reloc.footerEl.appendChild(countPill);
    }
    for (const hl of matchedHighlighters) {
      const pillColor = hl.glowColor || '#38bdf8';
      const reason = formatMatchReason(hl, tc);
      const pill = document.createElement('span');
      pill.className = 'ytai-shelf-rule-pill';
      pill.setAttribute('data-ytai-rule-id', hl.ruleId);
      if (hl.matchSource) {
        pill.setAttribute('data-ytai-match-source', hl.matchSource);
      }
      pill.setAttribute('data-ytai-match-reason', reason.summary);
      pill.setAttribute('aria-label', reason.summary);
      pill.style.backgroundColor = pillColor;
      pill.style.color = getReadablePillTextColor(pillColor);
      pill.textContent = `${Math.round(hl.score * 100)}% · ${hl.ruleName}`;
      pill.addEventListener('mouseenter', () => showTagTooltip(pill, hl));
      pill.addEventListener('mouseleave', () => hideTagTooltip(pill));
      reloc.footerEl.appendChild(pill);
    }
    reloc.footerEl.style.display = reloc.footerEl.childElementCount === 0 ? 'none' : '';

    const existingMask = reloc.slotEl.querySelector<HTMLElement>(':scope > [data-ytai-role="mask-overlay"]');
    if (existingMask) {
      existingMask.remove();
    }
  }

  public upsertHighlighted(
    card: VideoCardInput,
    result: VideoEvaluationResult,
    originalElement: HTMLElement,
    allElements?: Iterable<HTMLElement>
  ): void {
    if (result.topFilter) {
      this.removeVideo(card.videoId);
      return;
    }
    const signature = computeShelfItemSignature(card, result);
    const existing = this.items.get(card.videoId);
    const shouldDedup = this.deduplicateOriginal();

    const elemSet = existing ? existing.originalElements : new Set<HTMLElement>();
    // Prune disconnected elements
    for (const prevEl of [...elemSet]) {
      if (!prevEl.isConnected) {
        elemSet.delete(prevEl);
      }
    }
    elemSet.add(originalElement);
    if (allElements) {
      for (const el of allElements) {
        if (el.isConnected) elemSet.add(el);
      }
    }

    const nativeCandidate = this.pickNativeCandidate(card, originalElement, elemSet);

    const affectedParentShelves = new Set<HTMLElement>();
    for (const el of elemSet) {
      const wrap = el.closest<HTMLElement>(PARENT_SHELF_SELECTOR);
      if (wrap) affectedParentShelves.add(wrap);
      if (el === nativeCandidate) {
        setDedupedState(el, false);
      } else {
        setDedupedState(el, shouldDedup);
      }
    }
    for (const wrap of affectedParentShelves) {
      this.syncParentShelfEmptyState(wrap);
    }

    // Idempotent: avoid touching shelf DOM if nothing changed and shelf is visibly mounted at the target slot
    const mountPoint = normalizeMountPoint(this.mountResolver());
    const isAtTargetSlot =
      !mountPoint ||
      (this.shelfEl?.parentElement === mountPoint.parent &&
        (mountPoint.insertBefore === null
          ? this.shelfEl.nextElementSibling === null
          : this.shelfEl.nextElementSibling === mountPoint.insertBefore ||
            (mountPoint.insertBefore === this.shelfEl &&
              this.shelfEl === mountPoint.parent.firstElementChild)));
    const isShelfHealthy =
      Boolean(this.shelfEl?.isConnected) &&
      !isInsideHiddenYouTubePage(this.shelfEl!) &&
      isAtTargetSlot;
    const hasReloc = this.relocatedByVideoId.has(card.videoId);
    const canUpgradeToNative = !hasReloc && Boolean(nativeCandidate);
    if (existing && existing.signature === signature && isShelfHealthy && !canUpgradeToNative) {
      existing.originalElement = originalElement;
      const nextDuration = card.durationText || existing.card.durationText;
      const nextMeta = card.metaText || existing.card.metaText;
      if (nextDuration !== existing.card.durationText || nextMeta !== existing.card.metaText) {
        existing.card = {
          ...existing.card,
          durationText: nextDuration,
          metaText: nextMeta,
        };
      }
      if (card.channelUrl || card.animatedPreviewUrl) {
        this.updateCardInteractionMeta(card.videoId, {
          channelUrl: card.channelUrl,
          animatedPreviewUrl: card.animatedPreviewUrl,
        });
      }
      this.syncCardHydratedFields(card.videoId);
      return;
    }

    const isBrandNewItem = !existing;
    const mergedCard: VideoCardInput = existing
      ? {
          ...card,
          durationText: card.durationText || existing.card.durationText,
          metaText: card.metaText || existing.card.metaText,
          channelUrl: card.isMix
            ? undefined
            : card.channelUrl?.includes('/@')
              ? card.channelUrl
              : existing.card.channelUrl || card.channelUrl,
          animatedPreviewUrl: card.animatedPreviewUrl || existing.card.animatedPreviewUrl,
        }
      : card;

    this.items.set(card.videoId, {
      card: mergedCard,
      result,
      originalElement,
      originalElements: elemSet,
      orderIndex: existing ? existing.orderIndex : this.nextOrder++,
      signature,
    });
    this.render();

    if (isBrandNewItem) {
      if (result.topHighlighter?.glowColor) {
        this.lastAccentColor = result.topHighlighter.glowColor;
      }
      this.notifyNewHighlightedItem(card.videoId);
    }
  }

  /**
   * Upgrades an already-rendered card's clickable channel link and hover preview URL in place
   * without tearing down or flashing its static thumbnail image.
   */
  public updateCardInteractionMeta(
    videoId: string,
    patch: { channelUrl?: string; animatedPreviewUrl?: string }
  ): void {
    const entry = this.items.get(videoId);
    if (!entry) return;
    const nextChannelUrl = entry.card.isMix
      ? undefined
      : patch.channelUrl?.includes('/@')
        ? patch.channelUrl
        : entry.card.channelUrl || patch.channelUrl;
    const nextPreviewUrl = patch.animatedPreviewUrl || entry.card.animatedPreviewUrl;
    if (
      nextChannelUrl === entry.card.channelUrl &&
      nextPreviewUrl === entry.card.animatedPreviewUrl
    ) {
      return;
    }
    entry.card = {
      ...entry.card,
      channelUrl: nextChannelUrl,
      animatedPreviewUrl: nextPreviewUrl,
    };

    const reloc = this.relocatedByVideoId.get(videoId);
    if (reloc) {
      if (nextChannelUrl) {
        reloc.slotEl.setAttribute('data-ytai-channel-url', nextChannelUrl);
      }
      return;
    }

    const rendered = this.renderedCards.get(videoId);
    if (!rendered || !rendered.el.isConnected || !nextChannelUrl) return;
    const chanNode = rendered.el.querySelector<HTMLElement>('.ytai-shelf-channel');
    if (!chanNode) return;
    if (chanNode.tagName === 'A') {
      (chanNode as HTMLAnchorElement).href = nextChannelUrl;
      return;
    }
    const chanLink = document.createElement('a');
    chanLink.className = 'ytai-shelf-channel ytai-shelf-channel--link';
    chanLink.href = nextChannelUrl;
    chanLink.textContent = entry.card.channelName;
    if (entry.card.channelName) {
      chanLink.title = entry.card.channelName;
    }
    chanNode.replaceWith(chanLink);
  }

  /**
   * Patches late-hydrating Polymer fields (`⋮` menu button, duration badge, views/date meta)
   * onto an already-rendered fallback shelf card in place without recreating its `<img>` thumbnail.
   */
  private syncCardHydratedFields(videoId: string): void {
    const entry = this.items.get(videoId);
    if (!entry) return;
    const reloc = this.relocatedByVideoId.get(videoId);
    if (reloc) {
      if (entry.card.channelName) {
        reloc.slotEl.setAttribute('data-ytai-channel-name', entry.card.channelName);
      }
      if (entry.card.channelUrl) {
        reloc.slotEl.setAttribute('data-ytai-channel-url', entry.card.channelUrl);
      }
      return;
    }

    const rendered = this.renderedCards.get(videoId);
    if (!rendered || !rendered.el.isConnected) return;

    const titleRow = rendered.el.querySelector<HTMLElement>('.ytai-shelf-title-row');
    if (
      titleRow &&
      !titleRow.querySelector('.ytai-shelf-menu-btn') &&
      this.findLiveOriginalCardForMenu(videoId)
    ) {
      titleRow.appendChild(this.createCardMenuButton(videoId));
    }

    if (entry.card.durationText) {
      const thumbLink = rendered.el.querySelector<HTMLElement>('.ytai-shelf-thumb-link');
      if (thumbLink) {
        let durEl = thumbLink.querySelector<HTMLElement>('.ytai-shelf-duration');
        if (!durEl) {
          durEl = document.createElement('span');
          durEl.className = 'ytai-shelf-duration';
          thumbLink.appendChild(durEl);
        }
        if (durEl.textContent !== entry.card.durationText) {
          durEl.textContent = entry.card.durationText;
        }
      }
    }

    if (entry.card.metaText) {
      const body = rendered.el.querySelector<HTMLElement>('.ytai-shelf-body');
      if (body) {
        let metaEl = body.querySelector<HTMLElement>('.ytai-shelf-meta');
        if (!metaEl) {
          metaEl = document.createElement('div');
          metaEl.className = 'ytai-shelf-meta';
          const tagsRow = body.querySelector('.ytai-shelf-tags');
          body.insertBefore(metaEl, tagsRow ?? null);
        }
        if (metaEl.textContent !== entry.card.metaText) {
          metaEl.textContent = entry.card.metaText;
        }
      }
    }
  }

  private createCardMenuButton(videoId: string): HTMLButtonElement {
    const menuBtn = document.createElement('button');
    menuBtn.type = 'button';
    menuBtn.className = 'ytai-shelf-menu-btn';
    menuBtn.setAttribute('aria-label', tc('shelf.actionMenuAria'));
    menuBtn.title = tc('shelf.moreActionsTitle');
    menuBtn.appendChild(createContentIcon('more-vertical', 15));
    menuBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const sourceCard = this.findLiveOriginalCardForMenu(videoId);
      if (!sourceCard) return;
      if (this.onOpenNativeMenu) {
        const latestCard = this.items.get(videoId)?.card;
        if (latestCard) {
          this.onOpenNativeMenu(sourceCard, menuBtn, {
            videoId: latestCard.videoId,
            channelName: latestCard.channelName,
            channelUrl: latestCard.channelUrl,
          });
          return;
        }
      }
      findNativeCardMenuButton(sourceCard)?.click();
    });
    return menuBtn;
  }

  public removeVideo(videoId: string, options?: { preserveDeduped?: boolean }): void {
    const existing = this.items.get(videoId);
    if (!existing && !this.relocatedByVideoId.has(videoId)) return;
    if (this.activePreview?.videoId === videoId) {
      this.stopActivePreview();
    }
    this.restoreNativeCard(videoId, { preserveDeduped: options?.preserveDeduped });
    const rendered = this.renderedCards.get(videoId);
    if (rendered) {
      rendered.el.remove();
      this.renderedCards.delete(videoId);
    }
    if (existing && !options?.preserveDeduped) {
      const wraps = new Set<HTMLElement>();
      for (const el of existing.originalElements) {
        const wrap = el.closest<HTMLElement>(PARENT_SHELF_SELECTOR);
        if (wrap) wraps.add(wrap);
        setDedupedState(el, false);
      }
      for (const wrap of wraps) {
        this.syncParentShelfEmptyState(wrap);
      }
    }
    this.items.delete(videoId);
    this.unseenOffscreenIds.delete(videoId);
    this.render();
    if (this.items.size === 0 || this.unseenOffscreenIds.size === 0) {
      this.hideToastDom();
      this.clearReappearTimer();
    } else if (this.toastVisible) {
      this.syncToastContent();
    }
  }

  public clear(): void {
    this.dirtyWhileCollapsed = false;
    this.stopActivePreview();
    this.clearNativeHoverPreviewClip(true);
    this.restoreAllRelocatedCards();
    const wraps = new Set<HTMLElement>();
    for (const entry of this.items.values()) {
      for (const el of entry.originalElements) {
        const wrap = el.closest<HTMLElement>(PARENT_SHELF_SELECTOR);
        if (wrap) wraps.add(wrap);
        setDedupedState(el, false);
      }
    }
    for (const wrap of wraps) {
      this.syncParentShelfEmptyState(wrap);
    }
    this.items.clear();
    this.renderedCards.clear();
    hideTagTooltip();
    this.teardownToast();
    if (this.shelfEl) {
      this.shelfEl.remove();
      this.shelfEl = null;
      this.countBadgeEl = null;
      this.toggleBtnEl = null;
      this.toggleBtnCollapsedState = null;
      this.listEl = null;
    }
  }

  /**
   * Shelf ordering:
   * 1. Videos matching the most distinct highlight rules rank first.
   * 2. Within the same rule count, videos whose rules are RAREST across the whole shelf
   *    come next (least frequent → most frequent), so a lone match of a specific rule is
   *    never buried below dozens of matches of a very common rule.
   * 3. Videos with the same rule combination stay grouped together; groups with equal
   *    rarity are ordered by their best combined confidence.
   * 4. Inside a group: highest combined confidence, then top score, then arrival order.
   */
  public getSortedEntries(): ShelfItemRecord[] {
    const entries = [...this.items.values()].map((record) => {
      const hl = getMatchedHighlighters(record.result);
      const ruleIds = [...new Set(hl.map((m) => m.ruleId))].sort();
      return {
        record,
        hl,
        ruleIds,
        groupKey: ruleIds.join('\u0000'),
        total: hl.reduce((sum, m) => sum + m.score, 0),
        top: hl[0]?.score ?? record.result.topHighlighter?.score ?? 0,
        rarity: [] as number[],
      };
    });

    // How many shelf videos matched each highlight rule
    const ruleFrequency = new Map<string, number>();
    for (const e of entries) {
      for (const id of e.ruleIds) {
        ruleFrequency.set(id, (ruleFrequency.get(id) ?? 0) + 1);
      }
    }

    // Best combined confidence per rule-combination group (keeps groups contiguous)
    const groupBest = new Map<string, number>();
    for (const e of entries) {
      e.rarity = e.ruleIds.map((id) => ruleFrequency.get(id) ?? 0).sort((x, y) => x - y);
      groupBest.set(e.groupKey, Math.max(groupBest.get(e.groupKey) ?? 0, e.total));
    }

    entries.sort((a, b) => {
      // 1. Most matched rules first
      if (b.hl.length !== a.hl.length) return b.hl.length - a.hl.length;
      // 2. Rarest rules first (lexicographic over ascending rule frequencies)
      const len = Math.min(a.rarity.length, b.rarity.length);
      for (let i = 0; i < len; i++) {
        if (a.rarity[i] !== b.rarity[i]) return a.rarity[i] - b.rarity[i];
      }
      // 3. Keep identical rule combinations grouped; stronger groups first
      if (a.groupKey !== b.groupKey) {
        const bestA = groupBest.get(a.groupKey) ?? 0;
        const bestB = groupBest.get(b.groupKey) ?? 0;
        if (Math.abs(bestB - bestA) > 1e-9) return bestB - bestA;
        return a.groupKey < b.groupKey ? -1 : 1;
      }
      // 4. Within a group: combined confidence, top score, arrival order
      if (Math.abs(b.total - a.total) > 1e-9) return b.total - a.total;
      if (b.top !== a.top) return b.top - a.top;
      return a.record.orderIndex - b.record.orderIndex;
    });

    return entries.map((e) => e.record);
  }

  private placeShelfAtMountPoint(el: HTMLDivElement, mountPoint: ShelfMountPoint): void {
    const { parent, insertBefore } = mountPoint;
    if (
      el.parentElement === parent &&
      (insertBefore === null
        ? el === parent.lastElementChild || el.nextElementSibling === null
        : el.nextElementSibling === insertBefore ||
          (insertBefore === el && el === parent.firstElementChild))
    ) {
      return;
    }
    if (insertBefore && insertBefore !== el && insertBefore.parentElement === parent) {
      moveDomNode(parent, el, insertBefore);
    } else if (el.parentElement !== parent) {
      moveDomNode(parent, el, parent.firstChild);
    }
  }

  private attachNativePreviewObserver(): void {
    if (typeof document === 'undefined') return;
    const previewEl = document.querySelector<HTMLElement>('ytd-video-preview');
    if (!previewEl || previewEl === this.observedPreviewEl) return;
    this.nativePreviewObserver?.disconnect();
    this.nativePreviewObserver = null;
    if (this.observedPreviewEl) {
      this.observedPreviewEl.removeEventListener('mouseleave', this.handlePreviewMouseLeave);
      this.observedPreviewEl.removeEventListener('wheel', this.handlePreviewWheel);
    }
    this.observedPreviewEl = previewEl;
    previewEl.addEventListener('mouseleave', this.handlePreviewMouseLeave);
    previewEl.addEventListener('wheel', this.handlePreviewWheel, { passive: false });
    if (typeof MutationObserver !== 'undefined') {
      this.nativePreviewObserver = new MutationObserver(() => {
        this.syncNativeHoverPreviewClip();
      });
      this.nativePreviewObserver.observe(previewEl, {
        attributes: true,
        subtree: true,
        childList: true,
        attributeFilter: ['active', 'style', 'hidden', 'class', 'href'],
      });
    }
  }

  private ensureNativePreviewWatch(): void {
    this.attachNativePreviewObserver();
    if (!this.nativePreviewScrollAttached && typeof window !== 'undefined') {
      window.addEventListener('scroll', this.handleNativePreviewSync, {
        passive: true,
        capture: true,
      });
      window.addEventListener('resize', this.handleNativePreviewSync, { passive: true });
      this.nativePreviewScrollAttached = true;
    }
    if (
      !this.observedPreviewEl &&
      this.relocatedByVideoId.size > 0 &&
      this.nativePreviewPollTimer === null &&
      typeof window !== 'undefined'
    ) {
      this.nativePreviewPollTimer = window.setTimeout(() => {
        this.nativePreviewPollTimer = null;
        if (this.relocatedByVideoId.size === 0) return;
        this.attachNativePreviewObserver();
        this.syncNativeHoverPreviewClip();
      }, 250);
    }
  }

  private findRelocatedCardForPreviewEl(previewEl: HTMLElement): {
    reloc: NativeCardRelocation | undefined;
    hasExplicitIdentifier: boolean;
    listIds: Set<string>;
  } {
    const videoIds = new Set<string>();
    const listIds = new Set<string>();
    const anchors = previewEl.querySelectorAll<HTMLAnchorElement>(
      'a#media-container-link[href], a#thumbnail[href], a[href*="/watch"], a[href*="/shorts/"], a[href*="/live/"], a[href*="/playlist"]'
    );
    for (const anchor of anchors) {
      const href = anchor.getAttribute('href');
      if (!href) continue;
      const vid = extractVideoIdFromUrl(href);
      if (vid) videoIds.add(vid);
      const listId = extractPlaylistIdFromUrl(href);
      if (listId) listIds.add(listId);
    }

    const hasExplicitIdentifier = videoIds.size > 0 || listIds.size > 0;
    for (const vid of videoIds) {
      const reloc = this.relocatedByVideoId.get(vid);
      if (reloc && reloc.el.isConnected) {
        return { reloc, hasExplicitIdentifier, listIds };
      }
    }
    for (const listId of listIds) {
      const mixReloc = this.relocatedByVideoId.get(`mix:${listId}`);
      if (mixReloc && mixReloc.el.isConnected) {
        return { reloc: mixReloc, hasExplicitIdentifier, listIds };
      }
      const plReloc = this.relocatedByVideoId.get(`pl:${listId}`);
      if (plReloc && plReloc.el.isConnected) {
        return { reloc: plReloc, hasExplicitIdentifier, listIds };
      }
    }
    if (hasExplicitIdentifier) {
      for (const reloc of this.relocatedByVideoId.values()) {
        if (!reloc.el.isConnected) continue;
        if (!reloc.videoId.startsWith('mix:') && !reloc.videoId.startsWith('pl:')) continue;
        const seedId = this.items.get(reloc.videoId)?.card.seedVideoId;
        if (seedId && videoIds.has(seedId)) {
          return { reloc, hasExplicitIdentifier, listIds };
        }
        const cardAnchors = reloc.el.querySelectorAll<HTMLAnchorElement>(
          'a[href*="/watch"], a[href*="/playlist"]'
        );
        for (const a of cardAnchors) {
          const href = a.getAttribute('href');
          if (!href) continue;
          const cardVid = extractVideoIdFromUrl(href);
          if (cardVid && videoIds.has(cardVid)) {
            return { reloc, hasExplicitIdentifier, listIds };
          }
          const cardListId = extractPlaylistIdFromUrl(href);
          if (cardListId && listIds.has(cardListId)) {
            return { reloc, hasExplicitIdentifier, listIds };
          }
        }
      }
    }
    return { reloc: undefined, hasExplicitIdentifier, listIds };
  }

  private syncNativeHoverPreviewClip(): void {
    if (!this.listEl?.isConnected || this.relocatedByVideoId.size === 0 || this.collapsed) {
      this.clearNativeHoverPreviewClip(true);
      return;
    }
    const listRect = this.listEl.getBoundingClientRect();
    if (listRect.width <= 0 || listRect.height <= 0) {
      for (const el of this.clippedPreviewEls) {
        el.style.removeProperty('clip-path');
      }
      this.clippedPreviewEls.clear();
      for (const el of this.pointerDisabledPreviewEls) {
        el.style.removeProperty('pointer-events');
      }
      this.pointerDisabledPreviewEls.clear();
      return;
    }

    const cardRect = this.hoveredNativeCardEl?.isConnected
      ? this.hoveredNativeCardEl.getBoundingClientRect()
      : null;
    const hoveredRelocId = this.hoveredNativeCardEl
      ? this.relocatedByElement.get(this.hoveredNativeCardEl)
      : undefined;
    const isHoveredCollection = Boolean(
      hoveredRelocId && (hoveredRelocId.startsWith('mix:') || hoveredRelocId.startsWith('pl:'))
    );
    const activeClipped = new Set<HTMLElement>();
    const activePointerDisabled = new Set<HTMLElement>();
    let hasVisibleShelfPreview = false;

    if (typeof document !== 'undefined') {
      for (const previewEl of document.querySelectorAll<HTMLElement>('ytd-video-preview')) {
        if (previewEl.hasAttribute('hidden')) continue;
        const containerEl = previewEl.querySelector<HTMLElement>('#video-preview-container');
        const previewRect = previewEl.getBoundingClientRect();
        const containerRect = containerEl?.getBoundingClientRect();
        const contentRect =
          containerRect && containerRect.width > 0 && containerRect.height > 0
            ? containerRect
            : previewRect;
        if (contentRect.width <= 0 || contentRect.height <= 0) continue;

        const containerOverflowsPreview = Boolean(
          containerRect &&
            containerRect.width > 0 &&
            containerRect.height > 0 &&
            (containerRect.top < previewRect.top - 1 ||
              containerRect.left < previewRect.left - 1 ||
              containerRect.right > previewRect.right + 1 ||
              containerRect.bottom > previewRect.bottom + 1)
        );
        const targetEl =
          containerEl &&
          containerRect &&
          containerRect.width > 0 &&
          containerRect.height > 0 &&
          (previewRect.width <= 0 ||
            previewRect.height <= 0 ||
            previewRect.width > containerRect.width + 80 ||
            previewRect.height > containerRect.height + 80 ||
            containerOverflowsPreview)
            ? containerEl
            : previewEl;
        const targetRect = targetEl === previewEl ? previewRect : containerRect!;

        const {
          reloc: relocForPreview,
          hasExplicitIdentifier,
          listIds,
        } = this.findRelocatedCardForPreviewEl(previewEl);
        const intersectsCard = Boolean(
          cardRect &&
            contentRect.right > cardRect.left - 24 &&
            contentRect.left < cardRect.right + 24 &&
            contentRect.bottom > cardRect.top - 24 &&
            contentRect.top < cardRect.bottom + 24
        );
        const wasAlreadyClipped =
          this.clippedPreviewEls.has(targetEl) || this.clippedPreviewEls.has(previewEl);
        const belongsToShelf = Boolean(
          (relocForPreview && relocForPreview.el.isConnected) ||
            ((!hasExplicitIdentifier || (isHoveredCollection && listIds.size === 0)) &&
              (intersectsCard || (this.suppressPreviewAfterScroll && wasAlreadyClipped)))
        );
        if (!belongsToShelf) continue;

        hasVisibleShelfPreview = true;
        if (this.suppressPreviewAfterScroll) {
          if (targetEl.style.clipPath !== 'inset(100%)') {
            targetEl.style.clipPath = 'inset(100%)';
          }
          this.clippedPreviewEls.add(targetEl);
          activeClipped.add(targetEl);
          if (targetEl.style.pointerEvents !== 'none') {
            targetEl.style.pointerEvents = 'none';
          }
          this.pointerDisabledPreviewEls.add(targetEl);
          activePointerDisabled.add(targetEl);
          if (previewEl !== targetEl) {
            if (previewEl.style.pointerEvents !== 'none') {
              previewEl.style.pointerEvents = 'none';
            }
            this.pointerDisabledPreviewEls.add(previewEl);
            activePointerDisabled.add(previewEl);
          }
        } else {
          const clipTop = Math.max(0, Math.ceil(listRect.top - targetRect.top));
          const clipRight = Math.max(0, Math.ceil(targetRect.right - listRect.right));
          const clipBottom = Math.max(0, Math.ceil(targetRect.bottom - listRect.bottom));
          const clipLeft = Math.max(0, Math.ceil(listRect.left - targetRect.left));
          if (clipTop > 0 || clipRight > 0 || clipBottom > 0 || clipLeft > 0) {
            const nextClip = `inset(${clipTop}px ${clipRight}px ${clipBottom}px ${clipLeft}px)`;
            if (targetEl.style.clipPath !== nextClip) {
              targetEl.style.clipPath = nextClip;
            }
            this.clippedPreviewEls.add(targetEl);
            activeClipped.add(targetEl);
          }
        }
      }
    }

    for (const el of this.clippedPreviewEls) {
      if (!activeClipped.has(el)) {
        el.style.removeProperty('clip-path');
        this.clippedPreviewEls.delete(el);
      }
    }
    for (const el of this.pointerDisabledPreviewEls) {
      if (!activePointerDisabled.has(el)) {
        el.style.removeProperty('pointer-events');
        this.pointerDisabledPreviewEls.delete(el);
      }
    }

    if (activeClipped.size === 0 && !hasVisibleShelfPreview) {
      this.suppressPreviewAfterScroll = false;
    }
  }

  private clearNativeHoverPreviewClip(clearHoverCard = false): void {
    this.suppressPreviewAfterScroll = false;
    this.wheelScrollTargetTop = null;
    if (clearHoverCard) {
      this.hoveredNativeCardEl = null;
    }
    if (this.nativePreviewPollTimer !== null) {
      window.clearTimeout(this.nativePreviewPollTimer);
      this.nativePreviewPollTimer = null;
    }
    if (this.nativePreviewRafId !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(this.nativePreviewRafId);
      this.nativePreviewRafId = null;
    }
    for (const el of this.clippedPreviewEls) {
      el.style.removeProperty('clip-path');
    }
    this.clippedPreviewEls.clear();
    for (const el of this.pointerDisabledPreviewEls) {
      el.style.removeProperty('pointer-events');
    }
    this.pointerDisabledPreviewEls.clear();
    if (this.nativePreviewObserver) {
      this.nativePreviewObserver.disconnect();
      this.nativePreviewObserver = null;
    }
    if (this.observedPreviewEl) {
      this.observedPreviewEl.removeEventListener('mouseleave', this.handlePreviewMouseLeave);
      this.observedPreviewEl.removeEventListener('wheel', this.handlePreviewWheel);
      this.observedPreviewEl = null;
    }
    if (this.nativePreviewScrollAttached && typeof window !== 'undefined') {
      window.removeEventListener('scroll', this.handleNativePreviewSync, { capture: true });
      window.removeEventListener('resize', this.handleNativePreviewSync);
      this.nativePreviewScrollAttached = false;
    }
  }

  private dismissNativeHoverPreviewOnScroll(): void {
    if (this.suppressPreviewAfterScroll) return;
    this.suppressPreviewAfterScroll = true;
    const hovered = this.hoveredNativeCardEl;
    this.syncNativeHoverPreviewClip();
    if (!hovered && this.clippedPreviewEls.size === 0) return;
    this.dispatchingSyntheticPreviewLeave = true;
    try {
      for (const preview of document.querySelectorAll<HTMLElement>(
        'ytd-video-preview[active], ytd-video-preview'
      )) {
        const { reloc: relocForPreview, hasExplicitIdentifier } =
          this.findRelocatedCardForPreviewEl(preview);
        if (hasExplicitIdentifier && !relocForPreview) {
          const hoveredId = hovered ? this.relocatedByElement.get(hovered) : undefined;
          const isHoveredCollection = Boolean(
            hoveredId && (hoveredId.startsWith('mix:') || hoveredId.startsWith('pl:'))
          );
          if (!isHoveredCollection) continue;
        }
        preview.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
        preview.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
        if (typeof PointerEvent !== 'undefined') {
          preview.dispatchEvent(new PointerEvent('pointerout', { bubbles: true }));
          preview.dispatchEvent(new PointerEvent('pointerleave', { bubbles: false }));
        }
        const inner = preview.querySelector<HTMLElement>('#video-preview-container');
        if (inner) {
          inner.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
          inner.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
        }
      }
      if (hovered) {
        const targets: HTMLElement[] = [hovered];
        const thumb = hovered.querySelector<HTMLElement>(
          'ytd-thumbnail, yt-thumbnail-view-model, a#thumbnail'
        );
        if (thumb) targets.push(thumb);
        for (const t of targets) {
          t.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
          t.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
          if (typeof PointerEvent !== 'undefined') {
            t.dispatchEvent(new PointerEvent('pointerout', { bubbles: true }));
            t.dispatchEvent(new PointerEvent('pointerleave', { bubbles: false }));
          }
        }
      }
    } catch {
      // Ignore synthetic event errors
    } finally {
      this.dispatchingSyntheticPreviewLeave = false;
    }
  }

  private ensureMounted(): HTMLDivElement | null {
    const mountPoint = normalizeMountPoint(this.mountResolver());
    if (!mountPoint) {
      if (this.shelfEl && this.shelfEl.isConnected && !isInsideHiddenYouTubePage(this.shelfEl)) {
        return this.shelfEl;
      }
      return null;
    }

    if (!this.shelfEl) {
      const existingDom = document.getElementById(this.shelfId) as HTMLDivElement | null;
      if (existingDom) {
        existingDom.remove();
      }
      const el = document.createElement('div');
      el.id = this.shelfId;
      el.className = `ytai-shelf ${
        this.orientation === 'vertical' ? 'ytai-shelf--vertical' : 'ytai-shelf--horizontal'
      }`;
      applyContentDir(el);
      el.addEventListener('wheel', this.handleShelfWheel, { passive: false });

      const header = document.createElement('div');
      header.className = 'ytai-shelf-header';
      isolateHoverEvents(header);

      const titleWrap = document.createElement('div');
      titleWrap.className = 'ytai-shelf-title';
      titleWrap.textContent =
        this.orientation === 'vertical' ? tc('shelf.titleUpNext') : tc('shelf.titleForYou');

      const countBadge = document.createElement('span');
      countBadge.className = 'ytai-shelf-count';
      countBadge.textContent = '0';
      titleWrap.appendChild(countBadge);

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'ytai-btn';
      toggleBtn.addEventListener('click', () => {
        this.toggleCollapsed();
      });

      header.append(titleWrap, toggleBtn);

      const listEl = document.createElement('div');
      listEl.className =
        this.orientation === 'vertical' ? 'ytai-shelf-list' : 'ytai-shelf-grid';
      const handleListPointer = (e: MouseEvent) => {
        const host = (e.target instanceof Element ? e.target : null)?.closest(
          '.ytai-shelf-native-host'
        );
        const nextCard =
          host && host.firstElementChild instanceof HTMLElement ? host.firstElementChild : null;
        if (
          !this.suppressPreviewAfterScroll &&
          nextCard === this.hoveredNativeCardEl &&
          this.observedPreviewEl
        ) {
          return;
        }
        if (nextCard) {
          this.hoveredNativeCardEl = nextCard;
        }
        this.suppressPreviewAfterScroll = false;
        this.ensureNativePreviewWatch();
        this.syncNativeHoverPreviewClip();
      };
      listEl.addEventListener('mouseover', handleListPointer, { passive: true });
      listEl.addEventListener('mousemove', handleListPointer, { passive: true });
      listEl.addEventListener(
        'scroll',
        () => {
          hideTagTooltip();
          this.stopActivePreview();
          this.dismissNativeHoverPreviewOnScroll();
        },
        { passive: true }
      );

      el.append(header, listEl);
      this.shelfEl = el;
      this.countBadgeEl = countBadge;
      this.toggleBtnEl = toggleBtn;
      this.toggleBtnCollapsedState = null;
      this.listEl = listEl;
      this.syncToggleButton();
    }

    // Ensure the shelf is mounted inside the currently active visible route container at the exact target slot
    this.placeShelfAtMountPoint(this.shelfEl, mountPoint);
    this.observeShelfVisibility(this.shelfEl);

    return this.shelfEl;
  }

  private isFullscreenActive(): boolean {
    return typeof document !== 'undefined' && Boolean(document.fullscreenElement);
  }

  private getShelfOffscreenDirection(): 'above' | 'below' | null {
    if (!this.shelfEl || !this.shelfEl.isConnected) return null;
    if (isInsideHiddenYouTubePage(this.shelfEl)) return null;
    const rect = this.shelfEl.getBoundingClientRect();
    const vh = window.innerHeight || document.documentElement.clientHeight || 0;
    const vw = window.innerWidth || document.documentElement.clientWidth || 0;
    // If layout geometry isn't measurable (0x0 in unmocked jsdom), fall back to scrollY
    if (rect.width === 0 && rect.height === 0) {
      return window.scrollY > 400 ? 'above' : null;
    }
    if (rect.bottom <= HEADER_SAFE_OFFSET_PX + 8) return 'above';
    if (vh > 0 && rect.top >= vh - 8) return 'below';
    if (vw > 0 && (rect.right <= 8 || rect.left >= vw - 8)) return 'above';
    return null;
  }

  private isShelfOffscreen(): boolean {
    return this.getShelfOffscreenDirection() !== null;
  }

  private observeShelfVisibility(el: HTMLDivElement): void {
    if (typeof IntersectionObserver === 'undefined') return;
    if (this.observedShelfEl === el && this.shelfVisibilityObserver) return;
    this.shelfVisibilityObserver?.disconnect();
    this.observedShelfEl = el;
    this.shelfVisibilityObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && !this.isShelfOffscreen()) {
            this.resetToastState();
          }
        }
      },
      { rootMargin: `-${HEADER_SAFE_OFFSET_PX}px 0px 0px 0px`, threshold: 0.05 }
    );
    this.shelfVisibilityObserver.observe(el);
  }

  private attachScrollWatcher(): void {
    if (this.scrollListenerAttached || typeof window === 'undefined') return;
    window.addEventListener('scroll', this.handleViewportCheck, { passive: true });
    window.addEventListener('resize', this.handleViewportCheck, { passive: true });
    document.addEventListener('fullscreenchange', this.handleViewportCheck);
    this.scrollListenerAttached = true;
  }

  private detachScrollWatcher(): void {
    if (!this.scrollListenerAttached || typeof window === 'undefined') return;
    window.removeEventListener('scroll', this.handleViewportCheck);
    window.removeEventListener('resize', this.handleViewportCheck);
    document.removeEventListener('fullscreenchange', this.handleViewportCheck);
    this.scrollListenerAttached = false;
  }

  private clearReappearTimer(): void {
    if (this.reappearTimer !== null) {
      window.clearTimeout(this.reappearTimer);
      this.reappearTimer = null;
    }
  }

  private notifyNewHighlightedItem(videoId: string): void {
    if (!this.isShelfOffscreen()) {
      this.resetToastState();
      return;
    }

    this.unseenOffscreenIds.add(videoId);
    this.attachScrollWatcher();

    // Already visible: keep it shown and update the counter live without flicker
    if (this.toastVisible) {
      this.syncToastContent();
      return;
    }

    const remainingMs = this.cooldownUntil - Date.now();
    if (remainingMs > 0) {
      if (this.reappearTimer === null) {
        this.reappearTimer = window.setTimeout(() => {
          this.reappearTimer = null;
          if (
            this.items.size === 0 ||
            this.unseenOffscreenIds.size === 0 ||
            !this.isShelfOffscreen()
          ) {
            this.resetToastState();
            return;
          }
          this.showToast();
        }, remainingMs);
      }
      return;
    }

    this.showToast();
  }

  private ensureToastElement(): HTMLDivElement {
    if (this.toastEl && this.toastEl.isConnected) {
      return this.toastEl;
    }
    const stale = document.getElementById('ytai-highlight-toast');
    if (stale) {
      stale.remove();
    }

    const toast = document.createElement('div');
    toast.id = 'ytai-highlight-toast';
    toast.className = 'ytai-highlight-toast';
    toast.setAttribute('data-ytai-role', 'highlight-toast');
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    applyContentDir(toast);
    isolateHoverEvents(toast);

    const jumpBtn = document.createElement('button');
    jumpBtn.type = 'button';
    jumpBtn.className = 'ytai-highlight-toast-main';
    jumpBtn.title =
      this.orientation === 'vertical'
        ? tc('shelf.jumpToUpNext')
        : tc('shelf.jumpToForYou');
    jumpBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.jumpToShelf();
    });

    const dot = document.createElement('span');
    dot.className = 'ytai-highlight-toast-dot';
    dot.setAttribute('aria-hidden', 'true');

    const label = document.createElement('span');
    label.className = 'ytai-highlight-toast-label';

    const action = document.createElement('span');
    action.className = 'ytai-highlight-toast-action';
    const actionLabel = document.createElement('span');
    actionLabel.textContent = tc('shelf.view');
    action.append(actionLabel, createContentIcon('arrow-up', 12));

    jumpBtn.append(dot, label, action);

    const dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'ytai-highlight-toast-close';
    dismissBtn.setAttribute('aria-label', tc('shelf.dismissAria'));
    dismissBtn.title = tc('shelf.dismiss');
    dismissBtn.appendChild(createContentIcon('x', 13));
    dismissBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.dismissToast();
    });

    toast.append(jumpBtn, dismissBtn);
    document.body.appendChild(toast);

    this.toastEl = toast;
    this.toastLabelEl = label;
    this.toastDotEl = dot;
    this.toastActionEl = action;
    this.toastArrowDirection = 'up';
    return toast;
  }

  private syncToastContent(): void {
    if (!this.toastLabelEl) return;
    if (this.toastEl) applyContentDir(this.toastEl);
    const count = this.unseenOffscreenIds.size;
    const text =
      count === 1 ? tc('shelf.newResultOne') : tc('shelf.newResultMany', { count });
    if (this.toastLabelEl.textContent !== text) {
      this.toastLabelEl.textContent = text;
    }
    if (this.toastDotEl) {
      this.toastDotEl.style.setProperty('--ytai-glow-color', this.lastAccentColor);
    }
    if (this.toastActionEl) {
      const nextDir: 'up' | 'down' =
        this.getShelfOffscreenDirection() === 'below' ? 'down' : 'up';
      if (this.toastArrowDirection !== nextDir || this.toastActionEl.textContent !== tc('shelf.view')) {
        this.toastArrowDirection = nextDir;
        const actionLabel = document.createElement('span');
        actionLabel.textContent = tc('shelf.view');
        this.toastActionEl.replaceChildren(
          actionLabel,
          createContentIcon(nextDir === 'down' ? 'arrow-down' : 'arrow-up', 12)
        );
      }
    }
  }

  private showToast(): void {
    if (this.unseenOffscreenIds.size === 0 || !this.isShelfOffscreen()) return;
    if (this.isFullscreenActive()) {
      this.attachScrollWatcher();
      return;
    }
    this.clearReappearTimer();
    this.ensureToastElement();
    this.toastVisible = true;
    this.syncToastContent();
    this.attachScrollWatcher();
  }

  private hideToastDom(): void {
    this.toastVisible = false;
    if (this.toastEl) {
      this.toastEl.remove();
      this.toastEl = null;
      this.toastLabelEl = null;
      this.toastDotEl = null;
      this.toastActionEl = null;
      this.toastArrowDirection = null;
    }
  }

  private dismissToast(): void {
    this.hideToastDom();
    this.clearReappearTimer();
    this.unseenOffscreenIds.clear();
    this.dismissCount++;
    const delayMs = Math.min(
      TOAST_BACKOFF_BASE_MS * Math.pow(2, this.dismissCount - 1),
      TOAST_BACKOFF_MAX_MS
    );
    this.cooldownUntil = Date.now() + delayMs;
    // Keep watching scroll so scrolling back up to the shelf resets backoff immediately
    this.attachScrollWatcher();
  }

  private jumpToShelf(): void {
    if (this.collapsed) {
      this.collapsed = false;
      this.render();
    }
    if (this.shelfEl && typeof this.shelfEl.scrollIntoView === 'function') {
      this.shelfEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    this.resetToastState();
  }

  private resetToastState(): void {
    this.hideToastDom();
    this.clearReappearTimer();
    this.unseenOffscreenIds.clear();
    this.dismissCount = 0;
    this.cooldownUntil = 0;
    this.detachScrollWatcher();
  }

  private teardownToast(): void {
    this.resetToastState();
    this.shelfVisibilityObserver?.disconnect();
    this.shelfVisibilityObserver = null;
    this.observedShelfEl = null;
  }

  /**
   * Re-mounts or re-positions an existing non-empty shelf if YouTube's Polymer DOM
   * hydrated `#contents` later or displaced the shelf node during a search update.
   */
  public ensureVisiblyMounted(): void {
    if (this.items.size === 0) return;
    const mountPoint = normalizeMountPoint(this.mountResolver());
    if (!mountPoint) return;
    if (!this.shelfEl || !this.shelfEl.isConnected || isInsideHiddenYouTubePage(this.shelfEl)) {
      this.render();
      return;
    }
    this.placeShelfAtMountPoint(this.shelfEl, mountPoint);
  }

  private syncToggleButton(): void {
    if (!this.toggleBtnEl) return;
    const expectedLocale = getContentLocale();
    if (
      this.toggleBtnCollapsedState === this.collapsed &&
      this.toggleBtnEl.dataset.ytaiLocale === expectedLocale
    ) {
      return;
    }
    this.toggleBtnCollapsedState = this.collapsed;
    this.toggleBtnEl.dataset.ytaiLocale = expectedLocale;
    const labelEl = document.createElement('span');
    labelEl.textContent = this.collapsed ? tc('shelf.expand') : tc('shelf.collapse');
    this.toggleBtnEl.setAttribute('aria-expanded', String(!this.collapsed));
    this.toggleBtnEl.replaceChildren(
      createContentIcon(this.collapsed ? 'chevron-down' : 'chevron-up', 13),
      labelEl
    );
  }

  public refreshLocale(): void {
    if (this.shelfEl) {
      applyContentDir(this.shelfEl);
      const titleWrap = this.shelfEl.querySelector<HTMLElement>('.ytai-shelf-title');
      if (titleWrap && this.countBadgeEl) {
        const expectedTitle =
          this.orientation === 'vertical' ? tc('shelf.titleUpNext') : tc('shelf.titleForYou');
        titleWrap.replaceChildren(document.createTextNode(expectedTitle), this.countBadgeEl);
      }
    }
    this.syncToggleButton();
    if (this.toastVisible) {
      this.syncToastContent();
    }
  }

  private toggleCollapsed(): void {
    this.collapsed = !this.collapsed;
    if (!this.shelfEl || !this.listEl) {
      this.render();
      return;
    }
    this.syncToggleButton();
    this.shelfEl.classList.toggle('ytai-shelf--collapsed', this.collapsed);
    this.listEl.style.display = this.collapsed ? 'none' : '';
    if (this.collapsed) {
      this.wheelScrollTargetTop = null;
      this.stopActivePreview();
      this.clearNativeHoverPreviewClip(true);
      return;
    }
    if (this.dirtyWhileCollapsed) {
      this.render();
      return;
    }
    if (this.relocatedByVideoId.size > 0) {
      this.ensureNativePreviewWatch();
    }
  }

  public render(): void {
    const allEntries = this.getSortedEntries();
    if (allEntries.length === 0) {
      this.dirtyWhileCollapsed = false;
      this.stopActivePreview();
      this.clearNativeHoverPreviewClip(true);
      hideTagTooltip();
      this.teardownToast();
      this.restoreAllRelocatedCards();
      if (this.shelfEl) {
        this.shelfEl.remove();
        this.shelfEl = null;
        this.countBadgeEl = null;
        this.toggleBtnEl = null;
        this.toggleBtnCollapsedState = null;
        this.listEl = null;
      }
      this.renderedCards.clear();
      return;
    }

    const container = this.ensureMounted();
    if (!container || !this.listEl || !this.countBadgeEl || !this.toggleBtnEl) return;

    const layout = this.layoutModeResolver();
    const listClass =
      layout === 'vertical'
        ? 'ytai-shelf-list'
        : layout === 'search-list'
          ? 'ytai-shelf-list ytai-shelf-list--search'
          : 'ytai-shelf-grid';
    if (this.listEl.className !== listClass) {
      this.listEl.className = listClass;
    }

    const maxItems = this.maxDisplayedItems();
    const entries =
      Number.isFinite(maxItems) && allEntries.length > maxItems
        ? allEntries.slice(0, maxItems)
        : allEntries;

    const countText =
      entries.length < allEntries.length
        ? `Top ${entries.length} of ${allEntries.length}`
        : String(entries.length);
    if (this.countBadgeEl.textContent !== countText) {
      this.countBadgeEl.textContent = countText;
    }

    this.syncToggleButton();

    container.classList.toggle('ytai-shelf--collapsed', this.collapsed);
    this.listEl.style.display = this.collapsed ? 'none' : '';
    if (this.collapsed) {
      this.dirtyWhileCollapsed = true;
      this.stopActivePreview();
      this.clearNativeHoverPreviewClip(true);
      return;
    }

    const activeIds = new Set(entries.map((e) => e.card.videoId));
    for (const [vid, rec] of [...this.renderedCards]) {
      if (!activeIds.has(vid)) {
        if (this.activePreview?.videoId === vid) {
          this.stopActivePreview();
        }
        if (this.relocatedByVideoId.has(vid)) {
          this.restoreNativeCard(vid);
        } else {
          rec.el.remove();
        }
        this.renderedCards.delete(vid);
      }
    }

    // Patch/reorder card DOM nodes incrementally so existing native cards and <img> nodes never flash or reload
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const vid = entry.card.videoId;
      const renderSig = `${entry.signature}|${layout}`;

      const nativeCandidate = this.pickNativeCandidate(
        entry.card,
        entry.originalElement,
        entry.originalElements
      );
      const cached = this.renderedCards.get(vid);
      let cardEl: HTMLDivElement;

      if (nativeCandidate) {
        let reloc = this.relocatedByVideoId.get(vid);
        if (!reloc) {
          if (cached) {
            cached.el.remove();
          }
          const currentAtIndex = this.listEl.children[i] ?? null;
          reloc = this.relocateNativeCard(
            vid,
            nativeCandidate,
            entry.card,
            this.listEl,
            currentAtIndex
          );
        }
        if (reloc.renderSig !== renderSig) {
          this.updateNativeSlotChrome(reloc, entry, layout);
          reloc.renderSig = renderSig;
        }
        cardEl = reloc.slotEl;
        this.renderedCards.set(vid, { el: cardEl, renderSig });
      } else {
        if (this.relocatedByVideoId.has(vid)) {
          this.restoreNativeCard(vid);
        }
        if (cached && cached.renderSig === renderSig && !cached.el.classList.contains('ytai-shelf-card--native')) {
          cardEl = cached.el;
          this.syncCardHydratedFields(vid);
        } else {
          cardEl = this.renderCustomCard(entry, layout);
          if (cached) {
            cached.el.replaceWith(cardEl);
          }
          this.renderedCards.set(vid, { el: cardEl, renderSig });
        }
      }

      const currentAtIndex = this.listEl.children[i] ?? null;
      if (currentAtIndex !== cardEl) {
        moveDomNode(this.listEl, cardEl, currentAtIndex);
      }
    }
    this.dirtyWhileCollapsed = false;
    dismissDisconnectedTagTooltip();
  }

  private ensurePreviewProgressBar(preview: ActiveHoverPreview): HTMLDivElement {
    if (preview.progressBarEl && preview.progressTrackEl?.isConnected) {
      return preview.progressBarEl;
    }
    const track = document.createElement('div');
    track.className = 'ytai-shelf-preview-progress';
    const bar = document.createElement('div');
    bar.className = 'ytai-shelf-preview-bar';
    track.appendChild(bar);
    preview.thumbLink.appendChild(track);
    preview.progressTrackEl = track;
    preview.progressBarEl = bar;
    return bar;
  }

  private startMultiFrameFallback(preview: ActiveHoverPreview): void {
    if (this.activePreview !== preview) return;
    if (preview.frameCycleTimer !== null) return;
    const frames = [1, 2, 3].map(
      (idx) => `https://i.ytimg.com/vi/${preview.previewVideoId}/hq${idx}.jpg`
    );
    let step = 0;

    const showStep = () => {
      if (this.activePreview !== preview || !preview.thumbWrap.isConnected) {
        return;
      }
      const frameUrl = frames[step % frames.length];
      const stepPct = Math.round((((step % frames.length) + 1) / frames.length) * 100);
      step++;

      const probe = document.createElement('img');
      probe.className = 'ytai-shelf-preview-img';
      probe.alt = '';
      probe.setAttribute('aria-hidden', 'true');
      probe.addEventListener('load', () => {
        if (this.activePreview !== preview) {
          probe.remove();
          return;
        }
        // YouTube returns a 120x90 gray placeholder when a chapter frame doesn't exist
        if (probe.naturalWidth > 0 && probe.naturalWidth <= 120) {
          probe.remove();
          return;
        }
        if (preview.previewImgEl && preview.previewImgEl !== probe) {
          preview.previewImgEl.remove();
        }
        preview.previewImgEl = probe;
        preview.thumbLink.appendChild(probe);
        preview.thumbWrap.classList.add('ytai-shelf-thumb-wrap--previewing');
        const bar = this.ensurePreviewProgressBar(preview);
        bar.style.width = `${stepPct}%`;
      });
      probe.addEventListener('error', () => {
        probe.remove();
      });
      probe.src = frameUrl;
    };

    showStep();
    preview.frameCycleTimer = window.setInterval(showStep, PREVIEW_FRAME_CYCLE_MS);
  }

  private startAnimatedImagePreview(preview: ActiveHoverPreview, animatedPreviewUrl?: string): void {
    if (this.activePreview !== preview || !preview.thumbWrap.isConnected) {
      return;
    }
    if (!animatedPreviewUrl) {
      this.startMultiFrameFallback(preview);
      return;
    }
    const img = document.createElement('img');
    img.className = 'ytai-shelf-preview-img';
    img.alt = '';
    img.setAttribute('aria-hidden', 'true');
    img.addEventListener('load', () => {
      if (this.activePreview !== preview) {
        img.remove();
        return;
      }
      preview.thumbWrap.classList.add('ytai-shelf-thumb-wrap--previewing');
    });
    img.addEventListener('error', () => {
      img.remove();
      if (preview.previewImgEl === img) {
        preview.previewImgEl = null;
      }
      this.startMultiFrameFallback(preview);
    });
    img.src = animatedPreviewUrl;
    preview.previewImgEl = img;
    preview.thumbLink.appendChild(img);
  }

  private startHoverPreview(
    videoId: string,
    thumbWrap: HTMLDivElement,
    thumbLink: HTMLAnchorElement
  ): void {
    const entry = this.items.get(videoId);
    if (!entry) return;
    const previewVideoId = resolvePreviewVideoId(entry.card);
    if (!previewVideoId) return;

    if (this.activePreview?.videoId === videoId && this.activePreview.thumbWrap === thumbWrap) {
      return;
    }
    this.stopActivePreview();

    const preview: ActiveHoverPreview = {
      videoId,
      previewVideoId,
      baseVideoUrl: entry.card.videoUrl,
      thumbWrap,
      thumbLink,
      imageDelayTimer: null,
      frameCycleTimer: null,
      previewImgEl: null,
      progressTrackEl: null,
      progressBarEl: null,
    };
    this.activePreview = preview;

    preview.imageDelayTimer = window.setTimeout(() => {
      preview.imageDelayTimer = null;
      const latest = this.items.get(videoId);
      this.startAnimatedImagePreview(preview, latest?.card.animatedPreviewUrl);
    }, PREVIEW_IMAGE_DELAY_MS);
  }

  private stopActivePreview(): void {
    const preview = this.activePreview;
    if (!preview) return;
    this.activePreview = null;
    if (preview.imageDelayTimer !== null) {
      window.clearTimeout(preview.imageDelayTimer);
      preview.imageDelayTimer = null;
    }
    if (preview.frameCycleTimer !== null) {
      window.clearInterval(preview.frameCycleTimer);
      preview.frameCycleTimer = null;
    }
    if (preview.previewImgEl) {
      preview.previewImgEl.remove();
      preview.previewImgEl = null;
    }
    if (preview.progressTrackEl) {
      preview.progressTrackEl.remove();
      preview.progressTrackEl = null;
      preview.progressBarEl = null;
    }
    preview.thumbWrap.classList.remove('ytai-shelf-thumb-wrap--previewing');
    preview.thumbLink.href = preview.baseVideoUrl;
  }

  private findLiveOriginalCardForMenu(videoId: string): HTMLElement | null {
    const entry = this.items.get(videoId);
    if (!entry) return null;
    if (findNativeCardMenuButton(entry.originalElement)) {
      return entry.originalElement;
    }
    for (const el of entry.originalElements) {
      if (findNativeCardMenuButton(el)) {
        return el;
      }
    }
    return null;
  }

  private renderCustomCard(entry: ShelfItemRecord, layout: ShelfLayoutMode): HTMLDivElement {
    const { card, result } = entry;
    const matchedHighlighters = getMatchedHighlighters(result);
    const highlighter = matchedHighlighters[0] ?? result.topHighlighter!;
    const isShortCard = isYouTubeShortCardElement(entry.originalElement, card.videoUrl);

    if (this.activePreview?.videoId === card.videoId) {
      this.stopActivePreview();
    }

    const cardEl = document.createElement('div');
    const isCompact = layout === 'vertical' || layout === 'search-list';
    const compactClass = isCompact ? ' ytai-shelf-card--compact' : '';

    cardEl.className = `ytai-shelf-card${compactClass} ytai-shelf-card--glow`;
    cardEl.setAttribute('data-ytai-video-id', card.videoId);
    cardEl.style.setProperty('--ytai-glow-color', highlighter.glowColor || '#38bdf8');
    // Custom fallback / Shorts cards do not use YouTube's parent <ytd-video-preview> controller
    isolateHoverEvents(cardEl);

    const inner = document.createElement('div');
    inner.className = 'ytai-shelf-card-inner';

    const thumbWrap = document.createElement('div');
    thumbWrap.className = 'ytai-shelf-thumb-wrap';

    const thumbLink = document.createElement('a');
    thumbLink.className = 'ytai-shelf-thumb-link';
    thumbLink.href = card.videoUrl;
    if (card.title) {
      thumbLink.setAttribute('aria-label', card.title);
    }

    const img = document.createElement('img');
    img.className = 'ytai-shelf-thumb';
    img.src = card.thumbnailUrl;
    img.alt = card.title;
    img.loading = 'lazy';
    thumbLink.appendChild(img);

    if (matchedHighlighters.length > 1) {
      const countPill = document.createElement('span');
      countPill.className = 'ytai-shelf-match-count';
      countPill.textContent = tc('shelf.rulesMatchedCount', {
        count: matchedHighlighters.length,
      });
      thumbLink.appendChild(countPill);
    }

    if (isShortCard) {
      const shortBadge = document.createElement('span');
      shortBadge.className = 'ytai-shelf-short-badge';
      shortBadge.setAttribute('data-ytai-role', 'short-badge');
      shortBadge.setAttribute('aria-label', tc('shelf.shortBadgeAria'));
      shortBadge.title = tc('shelf.shortBadgeAria');
      const shortText = document.createElement('span');
      shortText.textContent = tc('shelf.shortBadgeLabel');
      shortBadge.append(createContentIcon('play', 10), shortText);
      thumbLink.appendChild(shortBadge);
    }

    if (card.durationText) {
      const dur = document.createElement('span');
      dur.className = 'ytai-shelf-duration';
      dur.textContent = card.durationText;
      thumbLink.appendChild(dur);
    }

    thumbWrap.appendChild(thumbLink);

    if (resolvePreviewVideoId(card)) {
      thumbWrap.addEventListener('mouseenter', () => {
        this.startHoverPreview(card.videoId, thumbWrap, thumbLink);
      });
      thumbWrap.addEventListener('mouseleave', () => {
        if (this.activePreview?.videoId === card.videoId) {
          this.stopActivePreview();
        }
      });
    }

    const body = document.createElement('div');
    body.className = 'ytai-shelf-body';

    const titleRow = document.createElement('div');
    titleRow.className = 'ytai-shelf-title-row';

    const titleEl = document.createElement('a');
    titleEl.className = 'ytai-shelf-video-title';
    titleEl.href = card.videoUrl;
    titleEl.textContent = card.title;
    if (card.title) {
      titleEl.title = card.title;
    }
    titleRow.appendChild(titleEl);

    if (this.findLiveOriginalCardForMenu(card.videoId)) {
      titleRow.appendChild(this.createCardMenuButton(card.videoId));
    }

    let channelEl: HTMLElement;
    if (card.channelUrl) {
      const chanLink = document.createElement('a');
      chanLink.className = 'ytai-shelf-channel ytai-shelf-channel--link';
      chanLink.href = card.channelUrl;
      chanLink.textContent = card.channelName;
      if (card.channelName) {
        chanLink.title = card.channelName;
      }
      channelEl = chanLink;
    } else {
      const chanDiv = document.createElement('div');
      chanDiv.className = 'ytai-shelf-channel';
      chanDiv.textContent = card.channelName;
      if (card.channelName) {
        chanDiv.title = card.channelName;
      }
      channelEl = chanDiv;
    }

    body.append(titleRow, channelEl);

    if (card.metaText) {
      const metaEl = document.createElement('div');
      metaEl.className = 'ytai-shelf-meta';
      metaEl.textContent = card.metaText;
      body.appendChild(metaEl);
    }

    if (matchedHighlighters.length > 0) {
      const tagsRow = document.createElement('div');
      tagsRow.className = 'ytai-shelf-tags';
      for (const hl of matchedHighlighters) {
        const pillColor = hl.glowColor || '#38bdf8';
        const reason = formatMatchReason(hl, tc);
        const pill = document.createElement('span');
        pill.className = 'ytai-shelf-rule-pill';
        pill.setAttribute('data-ytai-rule-id', hl.ruleId);
        if (hl.matchSource) {
          pill.setAttribute('data-ytai-match-source', hl.matchSource);
        }
        pill.setAttribute('data-ytai-match-reason', reason.summary);
        pill.setAttribute('aria-label', reason.summary);
        pill.style.backgroundColor = pillColor;
        pill.style.color = getReadablePillTextColor(pillColor);
        const label = `${Math.round(hl.score * 100)}% · ${hl.ruleName}`;
        pill.textContent = label;
        pill.addEventListener('mouseenter', () => showTagTooltip(pill, hl));
        pill.addEventListener('mouseleave', () => hideTagTooltip(pill));
        tagsRow.appendChild(pill);
      }
      body.appendChild(tagsRow);
    }

    inner.append(thumbWrap, body);
    cardEl.appendChild(inner);

    return cardEl;
  }
}
