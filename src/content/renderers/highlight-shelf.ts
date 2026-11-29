import type { VideoCardInput, VideoEvaluationResult } from '../../shared/types';
import {
  isInsideHiddenYouTubePage,
  YT_SELECTORS,
  type ShelfMountPoint,
} from '../selectors';
import { createMaskOverlayElement } from './mask-overlay';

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

function computeShelfItemSignature(card: VideoCardInput, result: VideoEvaluationResult): string {
  // Deliberately exclude card.thumbnailUrl so YouTube lazy-loading/hover thumbnail swaps
  // never tear down and flash already-rendered shelf cards.
  return [
    card.videoId,
    card.title,
    result.ruleSetHash,
    result.topHighlighter?.ruleId ?? '',
    result.topHighlighter ? Math.round(result.topHighlighter.score * 100) : '',
    result.topHighlighter?.glowColor ?? '',
    result.topFilter?.ruleId ?? '',
    result.topFilter ? Math.round(result.topFilter.score * 100) : '',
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

export class HighlightShelfController {
  private readonly orientation: 'horizontal' | 'vertical';
  private readonly mountResolver: () => HTMLElement | ShelfMountPoint | null;
  private readonly deduplicateOriginal: () => boolean;
  private readonly maxDisplayedItems: () => number;
  private readonly shelfId: string;
  private readonly items = new Map<string, ShelfItemRecord>();
  private readonly revealedIds = new Set<string>();
  private readonly renderedCards = new Map<string, { el: HTMLDivElement; renderSig: string }>();

  private shelfEl: HTMLDivElement | null = null;
  private countBadgeEl: HTMLSpanElement | null = null;
  private toggleBtnEl: HTMLButtonElement | null = null;
  private listEl: HTMLDivElement | null = null;
  private collapsed = false;
  private nextOrder = 0;

  constructor(options: {
    orientation: 'horizontal' | 'vertical';
    mountResolver: () => HTMLElement | ShelfMountPoint | null;
    deduplicateOriginal?: () => boolean;
    maxDisplayedItems?: () => number;
  }) {
    this.orientation = options.orientation;
    this.mountResolver = options.mountResolver;
    this.deduplicateOriginal = options.deduplicateOriginal ?? (() => true);
    this.maxDisplayedItems = options.maxDisplayedItems ?? (() => Number.POSITIVE_INFINITY);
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

    // Idempotent: avoid touching shelf DOM if nothing changed and shelf is visibly mounted
    const isShelfHealthy =
      Boolean(this.shelfEl?.isConnected) && !isInsideHiddenYouTubePage(this.shelfEl!);
    if (existing && existing.signature === signature && isShelfHealthy) {
      existing.originalElement = originalElement;
      return;
    }

    this.items.set(card.videoId, {
      card,
      result,
      originalElement,
      originalElements: elemSet,
      orderIndex: existing ? existing.orderIndex : this.nextOrder++,
      signature,
    });
    this.render();
  }

  public markRevealed(videoId: string): void {
    if (this.revealedIds.has(videoId)) return;
    this.revealedIds.add(videoId);
    if (this.items.has(videoId)) {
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
    this.render();
  }

  public clear(): void {
    for (const entry of this.items.values()) {
      for (const el of entry.originalElements) {
        setDedupedState(el, false);
      }
    }
    this.items.clear();
    // Preserve `revealedIds` across SPA route changes so revealed conflict cards stay revealed on return
    this.renderedCards.clear();
    if (this.shelfEl) {
      this.shelfEl.remove();
      this.shelfEl = null;
      this.countBadgeEl = null;
      this.toggleBtnEl = null;
      this.listEl = null;
    }
  }

  public getSortedEntries(): ShelfItemRecord[] {
    return [...this.items.values()].sort((a, b) => {
      const scoreA = a.result.topHighlighter?.score ?? 0;
      const scoreB = b.result.topHighlighter?.score ?? 0;
      if (scoreB !== scoreA) return scoreB - scoreA;
      return a.orderIndex - b.orderIndex;
    });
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
      for (const evName of [
        'mouseover',
        'mouseenter',
        'mousemove',
        'pointerover',
        'pointerenter',
        'pointermove',
      ] as const) {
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
      toggleBtn.textContent = 'Collapse';
      toggleBtn.addEventListener('click', () => {
        this.collapsed = !this.collapsed;
        this.render();
      });

      header.append(titleWrap, toggleBtn);

      const listEl = document.createElement('div');
      listEl.className =
        this.orientation === 'vertical' ? 'ytai-shelf-list' : 'ytai-shelf-grid';

      el.append(header, listEl);
      this.shelfEl = el;
      this.countBadgeEl = countBadge;
      this.toggleBtnEl = toggleBtn;
      this.listEl = listEl;
    }

    // Ensure the shelf is mounted inside the currently active visible route container
    if (
      !this.shelfEl.isConnected ||
      isInsideHiddenYouTubePage(this.shelfEl) ||
      this.shelfEl.parentElement !== mountPoint.parent
    ) {
      this.placeShelfAtMountPoint(this.shelfEl, mountPoint);
    }

    return this.shelfEl;
  }

  public render(): void {
    const allEntries = this.getSortedEntries();
    if (allEntries.length === 0) {
      if (this.shelfEl) {
        this.shelfEl.remove();
        this.shelfEl = null;
        this.countBadgeEl = null;
        this.toggleBtnEl = null;
        this.listEl = null;
      }
      this.renderedCards.clear();
      return;
    }

    const container = this.ensureMounted();
    if (!container || !this.listEl || !this.countBadgeEl || !this.toggleBtnEl) return;

    const listClass =
      this.orientation === 'vertical'
        ? 'ytai-shelf-list'
        : this.deduplicateOriginal()
          ? 'ytai-shelf-grid'
          : 'ytai-shelf-grid ytai-shelf-grid--strip';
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

    const toggleText = this.collapsed ? 'Expand' : 'Collapse';
    if (this.toggleBtnEl.textContent !== toggleText) {
      this.toggleBtnEl.textContent = toggleText;
    }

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
  }

  private renderCard(entry: ShelfItemRecord): HTMLDivElement {
    const { card, result } = entry;
    const highlighter = result.topHighlighter!;
    const filter = result.topFilter;
    const isMaskedConflict = Boolean(filter) && !this.revealedIds.has(card.videoId);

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

    if (!isMaskedConflict) {
      const pill = document.createElement('span');
      pill.className = 'ytai-shelf-rule-pill';
      pill.textContent = `${Math.round(highlighter.score * 100)}% · ${highlighter.ruleName}`;
      thumbWrap.appendChild(pill);
    }

    if (card.durationText) {
      const dur = document.createElement('span');
      dur.className = 'ytai-shelf-duration';
      dur.textContent = card.durationText;
      thumbWrap.appendChild(dur);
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

    link.append(thumbWrap, body);
    cardEl.appendChild(link);

    if (isMaskedConflict && filter) {
      const allFilters = result.allMatches.filter((m) => m.ruleType === 'filter');
      const mask = createMaskOverlayElement({
        match: filter,
        allFilterMatches: allFilters.length > 0 ? allFilters : [filter],
        variant: this.orientation === 'vertical' ? 'compact' : 'feed',
        buttonLabel: 'Reveal anyway',
        onReveal: () => {
          this.revealedIds.add(card.videoId);
          this.render();
        },
      });
      cardEl.appendChild(mask);
    }

    return cardEl;
  }
}
