import { formatMatchReason } from '../../shared/match-reason';
import type { RuleMatch, VideoCardInput, VideoEvaluationResult } from '../../shared/types';
import {
  isInsideHiddenYouTubePage,
  YT_SELECTORS,
  type ShelfMountPoint,
} from '../selectors';
import { createContentIcon } from './icons';
import {
  createFilterRulePill,
  createMaskOverlayElement,
  createRehideChipButton,
  getMatchedFilters,
} from './mask-overlay';
import {
  dismissDisconnectedTagTooltip,
  getReadablePillTextColor,
  hideTagTooltip,
  showTagTooltip,
} from './tag-tooltip';

export { getReadablePillTextColor, hideTagTooltip, showTagTooltip };

export interface ShelfItemRecord {
  card: VideoCardInput;
  result: VideoEvaluationResult;
  originalElement: HTMLElement;
  originalElements: Set<HTMLElement>;
  orderIndex: number;
  signature: string;
}

const PARENT_SHELF_SELECTOR = [
  'grid-shelf-view-model',
  'ytd-reel-shelf-renderer',
  'ytd-shelf-renderer',
  'ytd-rich-shelf-renderer',
].join(', ');

function syncParentShelfEmptyState(cardEl: HTMLElement): void {
  const shelfWrap = cardEl.closest<HTMLElement>(PARENT_SHELF_SELECTOR);
  if (!shelfWrap) return;
  const cards = shelfWrap.querySelectorAll<HTMLElement>(YT_SELECTORS.feedCards);
  let totalTopLevel = 0;
  let dedupedTopLevel = 0;
  for (const c of cards) {
    if (c.parentElement?.closest(YT_SELECTORS.feedCards)) continue;
    totalTopLevel++;
    if (c.getAttribute('data-ytai-deduped') === 'true') {
      dedupedTopLevel++;
    }
  }
  if (totalTopLevel > 0 && dedupedTopLevel === totalTopLevel) {
    shelfWrap.setAttribute('data-ytai-empty-shelf', 'true');
  } else {
    shelfWrap.removeAttribute('data-ytai-empty-shelf');
  }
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
  syncParentShelfEmptyState(el);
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
  const filterSig = result.topFilter
    ? getMatchedFilters(
        result.topFilter,
        result.allMatches.filter((m) => m.ruleType === 'filter')
      )
        .map(
          (m) =>
            `${m.ruleId}:${m.ruleName}:${Math.round(m.score * 100)}:${m.modality}:${m.matchSource ?? ''}:${m.matchedExcerpt ?? ''}:${m.matchDetail ?? ''}`
        )
        .join(',')
    : '';
  return [
    card.videoId,
    card.title,
    result.ruleSetHash,
    hlSig,
    filterSig,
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

const TOAST_BACKOFF_BASE_MS = 4000;
const TOAST_BACKOFF_MAX_MS = 30000;
const HEADER_SAFE_OFFSET_PX = 56;
const HOVER_ISOLATION_EVENTS = [
  'mouseover',
  'mouseenter',
  'mousemove',
  'pointerover',
  'pointerenter',
  'pointermove',
] as const;

export class HighlightShelfController {
  private readonly orientation: 'horizontal' | 'vertical';
  private readonly mountResolver: () => HTMLElement | ShelfMountPoint | null;
  private readonly deduplicateOriginal: () => boolean;
  private readonly maxDisplayedItems: () => number;
  private readonly onRevealConflict?: (videoId: string) => void;
  private readonly onRehideConflict?: (videoId: string) => void;
  private readonly shelfId: string;
  private readonly items = new Map<string, ShelfItemRecord>();
  private readonly revealedIds = new Set<string>();
  private readonly renderedCards = new Map<string, { el: HTMLDivElement; renderSig: string }>();

  private shelfEl: HTMLDivElement | null = null;
  private countBadgeEl: HTMLSpanElement | null = null;
  private toggleBtnEl: HTMLButtonElement | null = null;
  private toggleBtnCollapsedState: boolean | null = null;
  private listEl: HTMLDivElement | null = null;
  private collapsed = false;
  private nextOrder = 0;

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
    mountResolver: () => HTMLElement | ShelfMountPoint | null;
    deduplicateOriginal?: () => boolean;
    maxDisplayedItems?: () => number;
    onRevealConflict?: (videoId: string) => void;
    onRehideConflict?: (videoId: string) => void;
  }) {
    this.orientation = options.orientation;
    this.mountResolver = options.mountResolver;
    this.deduplicateOriginal = options.deduplicateOriginal ?? (() => true);
    this.maxDisplayedItems = options.maxDisplayedItems ?? (() => Number.POSITIVE_INFINITY);
    this.onRevealConflict = options.onRevealConflict;
    this.onRehideConflict = options.onRehideConflict;
    this.shelfId =
      options.orientation === 'horizontal'
        ? 'ytai-feed-highlight-shelf'
        : 'ytai-sidebar-highlight-shelf';
  }

  public upsertHighlighted(
    card: VideoCardInput,
    result: VideoEvaluationResult,
    originalElement: HTMLElement,
    allElements?: Iterable<HTMLElement>
  ): void {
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

    for (const el of elemSet) {
      setDedupedState(el, shouldDedup);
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
    if (existing && existing.signature === signature && isShelfHealthy) {
      existing.originalElement = originalElement;
      return;
    }

    const isBrandNewItem = !existing;

    this.items.set(card.videoId, {
      card,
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

  public markRevealed(videoId: string): void {
    if (this.revealedIds.has(videoId)) return;
    this.revealedIds.add(videoId);
    if (this.items.has(videoId)) {
      this.render();
    }
  }

  public unmarkRevealed(videoId: string): void {
    if (!this.revealedIds.delete(videoId)) return;
    if (this.items.has(videoId)) {
      this.render();
    }
  }

  public clearRevealed(): void {
    if (this.revealedIds.size === 0) return;
    this.revealedIds.clear();
    let hasConflictItem = false;
    for (const entry of this.items.values()) {
      if (entry.result.topFilter) {
        hasConflictItem = true;
        break;
      }
    }
    if (hasConflictItem) {
      this.render();
    }
  }

  public removeVideo(videoId: string): void {
    const existing = this.items.get(videoId);
    if (!existing) return;
    for (const el of existing.originalElements) {
      setDedupedState(el, false);
    }
    this.items.delete(videoId);
    this.revealedIds.delete(videoId);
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
    for (const entry of this.items.values()) {
      for (const el of entry.originalElements) {
        setDedupedState(el, false);
      }
    }
    this.items.clear();
    this.revealedIds.clear();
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
      parent.insertBefore(el, insertBefore);
    } else if (el.parentElement !== parent) {
      parent.prepend(el);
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
      // Prevent hover/pointer events from bubbling to YouTube's grid preview controller
      for (const evName of HOVER_ISOLATION_EVENTS) {
        el.addEventListener(evName, (e) => {
          e.stopPropagation();
        });
      }

      const header = document.createElement('div');
      header.className = 'ytai-shelf-header';

      const titleWrap = document.createElement('div');
      titleWrap.className = 'ytai-shelf-title';
      titleWrap.textContent =
        this.orientation === 'vertical' ? 'Highlighted Up Next' : 'Highlighted for you';

      const countBadge = document.createElement('span');
      countBadge.className = 'ytai-shelf-count';
      countBadge.textContent = '0';
      titleWrap.appendChild(countBadge);

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'ytai-btn';
      toggleBtn.addEventListener('click', () => {
        this.collapsed = !this.collapsed;
        this.render();
      });

      header.append(titleWrap, toggleBtn);

      const listEl = document.createElement('div');
      listEl.className =
        this.orientation === 'vertical' ? 'ytai-shelf-list' : 'ytai-shelf-grid';
      listEl.addEventListener('scroll', () => hideTagTooltip(), { passive: true });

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

    for (const evName of HOVER_ISOLATION_EVENTS) {
      toast.addEventListener(evName, (e) => {
        e.stopPropagation();
      });
    }

    const jumpBtn = document.createElement('button');
    jumpBtn.type = 'button';
    jumpBtn.className = 'ytai-highlight-toast-main';
    jumpBtn.title =
      this.orientation === 'vertical'
        ? 'Jump to Highlighted Up Next'
        : 'Jump to Highlighted for you';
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
    actionLabel.textContent = 'View';
    action.append(actionLabel, createContentIcon('arrow-up', 12));

    jumpBtn.append(dot, label, action);

    const dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'ytai-highlight-toast-close';
    dismissBtn.setAttribute('aria-label', 'Dismiss new highlighted results notification');
    dismissBtn.title = 'Dismiss';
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
    const count = this.unseenOffscreenIds.size;
    const text =
      count === 1 ? '1 new highlighted result' : `${count} new highlighted results`;
    if (this.toastLabelEl.textContent !== text) {
      this.toastLabelEl.textContent = text;
    }
    if (this.toastDotEl) {
      this.toastDotEl.style.setProperty('--ytai-glow-color', this.lastAccentColor);
    }
    if (this.toastActionEl) {
      const nextDir: 'up' | 'down' =
        this.getShelfOffscreenDirection() === 'below' ? 'down' : 'up';
      if (this.toastArrowDirection !== nextDir) {
        this.toastArrowDirection = nextDir;
        const actionLabel = document.createElement('span');
        actionLabel.textContent = 'View';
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
    if (this.toggleBtnCollapsedState === this.collapsed) return;
    this.toggleBtnCollapsedState = this.collapsed;
    const labelEl = document.createElement('span');
    labelEl.textContent = this.collapsed ? 'Expand' : 'Collapse';
    this.toggleBtnEl.setAttribute('aria-expanded', String(!this.collapsed));
    this.toggleBtnEl.replaceChildren(
      createContentIcon(this.collapsed ? 'chevron-down' : 'chevron-up', 13),
      labelEl
    );
  }

  public render(): void {
    const allEntries = this.getSortedEntries();
    if (allEntries.length === 0) {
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
      this.renderedCards.clear();
      return;
    }

    const container = this.ensureMounted();
    if (!container || !this.listEl || !this.countBadgeEl || !this.toggleBtnEl) return;

    const listClass = this.orientation === 'vertical' ? 'ytai-shelf-list' : 'ytai-shelf-grid';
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

    this.listEl.style.display = this.collapsed ? 'none' : '';
    if (this.collapsed) return;

    const activeIds = new Set(entries.map((e) => e.card.videoId));
    for (const [vid, rec] of [...this.renderedCards]) {
      if (!activeIds.has(vid)) {
        rec.el.remove();
        this.renderedCards.delete(vid);
      }
    }

    // Patch/reorder card DOM nodes incrementally so existing <img> nodes never flash or reload
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const vid = entry.card.videoId;
      const isMaskedConflict = Boolean(entry.result.topFilter) && !this.revealedIds.has(vid);
      const renderSig = `${entry.signature}|${isMaskedConflict ? 1 : 0}`;

      const cached = this.renderedCards.get(vid);
      let cardEl: HTMLDivElement;
      if (cached && cached.renderSig === renderSig) {
        cardEl = cached.el;
      } else {
        cardEl = this.renderCard(entry);
        if (cached) {
          cached.el.replaceWith(cardEl);
        }
        this.renderedCards.set(vid, { el: cardEl, renderSig });
      }

      const currentAtIndex = this.listEl.children[i];
      if (currentAtIndex !== cardEl) {
        this.listEl.insertBefore(cardEl, currentAtIndex ?? null);
      }
    }
    dismissDisconnectedTagTooltip();
  }

  private renderCard(entry: ShelfItemRecord): HTMLDivElement {
    const { card, result } = entry;
    const matchedHighlighters = getMatchedHighlighters(result);
    const highlighter = matchedHighlighters[0] ?? result.topHighlighter!;
    const filter = result.topFilter;
    const isMaskedConflict = Boolean(filter) && !this.revealedIds.has(card.videoId);
    const isRevealedConflict = Boolean(filter) && this.revealedIds.has(card.videoId);
    const matchedFilters = filter
      ? getMatchedFilters(
          filter,
          result.allMatches.filter((m) => m.ruleType === 'filter')
        )
      : [];

    const cardEl = document.createElement('div');
    const compactClass = this.orientation === 'vertical' ? ' ytai-shelf-card--compact' : '';
    // Per locked spec (2A): Filter + Highlighter appears in shelf MASKED and WITHOUT glow.
    // Once revealed, glow + colorized overlay activate.
    const visualClass = isMaskedConflict
      ? ' ytai-shelf-card--masked'
      : ' ytai-shelf-card--glow';

    cardEl.className = `ytai-shelf-card${compactClass}${visualClass}`;
    cardEl.setAttribute('data-ytai-video-id', card.videoId);
    cardEl.style.setProperty('--ytai-glow-color', highlighter.glowColor || '#38bdf8');

    const link = document.createElement('a');
    link.className = 'ytai-shelf-link';
    link.href = card.videoUrl;

    const thumbWrap = document.createElement('div');
    thumbWrap.className = 'ytai-shelf-thumb-wrap';

    const img = document.createElement('img');
    img.className = 'ytai-shelf-thumb';
    img.src = card.thumbnailUrl;
    img.alt = card.title;
    img.loading = 'lazy';
    thumbWrap.appendChild(img);

    if (!isMaskedConflict && matchedHighlighters.length > 1) {
      const countPill = document.createElement('span');
      countPill.className = 'ytai-shelf-match-count';
      countPill.textContent = `${matchedHighlighters.length} rules matched`;
      thumbWrap.appendChild(countPill);
    }

    if (card.durationText) {
      const dur = document.createElement('span');
      dur.className = 'ytai-shelf-duration';
      dur.textContent = card.durationText;
      thumbWrap.appendChild(dur);
    }

    if (isRevealedConflict && matchedFilters.length > 0) {
      thumbWrap.appendChild(
        createRehideChipButton(
          matchedFilters,
          () => {
            this.unmarkRevealed(card.videoId);
            this.onRehideConflict?.(card.videoId);
          },
          'ytai-rehide-chip--shelf'
        )
      );
    }

    const body = document.createElement('div');
    body.className = 'ytai-shelf-body';

    const titleEl = document.createElement('div');
    titleEl.className = 'ytai-shelf-video-title';
    titleEl.textContent = card.title;

    const channelEl = document.createElement('div');
    channelEl.className = 'ytai-shelf-channel';
    channelEl.textContent = card.channelName;

    body.append(titleEl, channelEl);

    if (card.metaText) {
      const metaEl = document.createElement('div');
      metaEl.className = 'ytai-shelf-meta';
      metaEl.textContent = card.metaText;
      body.appendChild(metaEl);
    }

    if (!isMaskedConflict && (matchedHighlighters.length > 0 || matchedFilters.length > 0)) {
      const tagsRow = document.createElement('div');
      tagsRow.className = 'ytai-shelf-tags';
      for (const hl of matchedHighlighters) {
        const pillColor = hl.glowColor || '#38bdf8';
        const reason = formatMatchReason(hl);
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
      if (isRevealedConflict) {
        for (const f of matchedFilters) {
          tagsRow.appendChild(createFilterRulePill(f));
        }
      }
      body.appendChild(tagsRow);
    }

    link.append(thumbWrap, body);
    cardEl.appendChild(link);

    if (isMaskedConflict && filter) {
      const mask = createMaskOverlayElement({
        match: filter,
        allFilterMatches: matchedFilters.length > 0 ? matchedFilters : [filter],
        variant: this.orientation === 'vertical' ? 'compact' : 'feed',
        buttonLabel: 'Reveal anyway',
        onReveal: () => {
          this.revealedIds.add(card.videoId);
          this.render();
          this.onRevealConflict?.(card.videoId);
        },
      });
      cardEl.appendChild(mask);
    }

    return cardEl;
  }
}
