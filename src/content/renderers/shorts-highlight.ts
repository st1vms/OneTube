import { applyContentDir, getContentLocale, tc } from '../../shared/i18n/content-runtime';
import { formatMatchReason } from '../../shared/match-reason';
import type { RuleMatch, VideoEvaluationResult } from '../../shared/types';
import { getMatchedHighlighters } from './highlight-shelf';
import { createContentIcon } from './icons';
import {
  bindTagTooltipEvents,
  dismissDisconnectedTagTooltip,
  getReadablePillTextColor,
  hideTagTooltip,
} from './tag-tooltip';

export type ShortsTimelineRelation = 'upcoming' | 'playing' | 'passed';

export interface QueuedHighlightedShort {
  videoId: string;
  title: string;
  channelName: string;
  thumbnailUrl: string;
  result: VideoEvaluationResult;
  addedOrder: number;
}

const VALID_SHORT_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const MAX_TIMELINE_IDS = 300;

function buildHighlightPill(match: RuleMatch, extraClass = ''): HTMLSpanElement {
  const glow = match.glowColor ?? '#38bdf8';
  const reason = formatMatchReason(match, tc);
  const pill = document.createElement('span');
  pill.className = extraClass ? `ytai-inline-pill ${extraClass}` : 'ytai-inline-pill';
  pill.style.background = glow;
  pill.style.color = getReadablePillTextColor(glow);
  pill.setAttribute('data-ytai-rule-id', match.ruleId);
  if (match.matchSource) {
    pill.setAttribute('data-ytai-match-source', match.matchSource);
  }
  pill.setAttribute('data-ytai-match-reason', reason.summary);
  pill.setAttribute('aria-label', reason.summary);
  pill.textContent = `${Math.round(match.score * 100)}% · ${match.ruleName}`;
  pill.addEventListener('click', (e) => {
    e.stopPropagation();
  });
  bindTagTooltipEvents(pill, match);
  return pill;
}

function computeShortsHighlightSig(matched: RuleMatch[]): string {
  return (
    `${getContentLocale()}|` +
    matched
      .map(
        (m) =>
          `${m.ruleId}:${m.ruleName}:${Math.round(m.score * 100)}:${m.glowColor ?? ''}:${m.matchSource ?? ''}:${m.matchedExcerpt ?? ''}:${m.matchDetail ?? ''}`
      )
      .join(',')
  );
}

/**
 * Renders a non-intrusive, pointer-passthrough 9:16 highlight outline and matched Highlight rule
 * tags (with hover match-reason tooltips) around a YouTube Short reel.
 * Sized by `PreloadedShortsScanner.syncBlockedMaskSize` via `--ytai-shorts-*` custom properties.
 */
export function applyHighlightedShortState(
  reelEl: HTMLElement,
  result: VideoEvaluationResult
): void {
  const matched = getMatchedHighlighters(result);
  if (matched.length === 0) {
    removeHighlightedShortState(reelEl);
    return;
  }

  const sig = computeShortsHighlightSig(matched);
  if (
    reelEl.dataset.ytaiHighlightedSig === sig &&
    reelEl.querySelector(':scope > [data-ytai-role="highlighted-shorts-frame"]')
  ) {
    reelEl.setAttribute('data-ytai-highlighted-short', 'true');
    return;
  }

  removeHighlightedShortState(reelEl);
  const primaryGlow = matched[0].glowColor ?? '#38bdf8';
  reelEl.dataset.ytaiHighlightedSig = sig;
  reelEl.setAttribute('data-ytai-highlighted-short', 'true');
  reelEl.style.setProperty('--ytai-glow-color', primaryGlow);

  const overlay = document.createElement('div');
  overlay.className = 'ytai-highlighted-shorts-overlay';
  overlay.setAttribute('data-ytai-role', 'highlighted-shorts-frame');
  overlay.style.setProperty('--ytai-glow-color', primaryGlow);

  const box = document.createElement('div');
  box.className = 'ytai-highlighted-shorts-box';

  const pillsWrap = document.createElement('div');
  pillsWrap.className = 'ytai-highlighted-shorts-pills';
  pillsWrap.setAttribute('data-ytai-role', 'highlighted-shorts-pills');
  for (const m of matched) {
    pillsWrap.appendChild(buildHighlightPill(m, 'ytai-highlighted-shorts-pill'));
  }

  box.appendChild(pillsWrap);
  overlay.appendChild(box);
  reelEl.appendChild(overlay);
}

export function removeHighlightedShortState(reelEl: HTMLElement): void {
  reelEl.removeAttribute('data-ytai-highlighted-short');
  delete reelEl.dataset.ytaiHighlightedSig;
  reelEl.style.removeProperty('--ytai-glow-color');
  const existing = reelEl.querySelectorAll(
    ':scope > [data-ytai-role="highlighted-shorts-frame"], :scope > [data-ytai-role="highlighted-shorts-pills"]'
  );
  if (existing.length > 0) {
    for (const node of existing) {
      node.remove();
    }
    dismissDisconnectedTagTooltip();
  }
}

export interface ShortsHighlightNavHint {
  expectedHops?: number;
  beyondTargetIds?: string[];
}

export interface ShortsHighlightQueueOptions {
  onNavigateToShort: (
    videoId: string,
    direction: 'prev' | 'next',
    hint?: ShortsHighlightNavHint
  ) => void;
  onBeforeNavClick?: () => void;
}

/**
 * Floating "Highlighted Shorts" pill & expandable queue drawer mounted on `/shorts/*`.
 * Tracks exact chronological Shorts timeline order (DOM reels + `reel_watch_sequence`) so the
 * queue preserves YouTube's original feed order while classifying each item as `passed` (above),
 * `playing` (current), or `upcoming` (below), with strict directional `Prev` and `Next` controls.
 */
export class ShortsHighlightQueueController {
  private readonly onNavigateToShort: (
    videoId: string,
    direction: 'prev' | 'next',
    hint?: ShortsHighlightNavHint
  ) => void;
  private readonly onBeforeNavClick?: () => void;
  private readonly items = new Map<string, QueuedHighlightedShort>();
  /** Unified chronological top-to-bottom playback order of Shorts seen in this `/shorts` session */
  private readonly timelineIds: string[] = [];
  private activeVideoId: string | null = null;
  private hasAnchoredActive = false;
  /** Fractional anchor when watching a Shorts Ad or temporarily unhydrated reel between two known organic Shorts */
  private activeAnchorPrevId: string | null = null;
  private activeAnchorNextId: string | null = null;
  private pendingNav: { fromId: string | null; targetId: string; until: number } | null = null;
  private drawerOpen = false;
  private nextAddedOrder = 0;

  private rootEl: HTMLDivElement | null = null;
  private drawerEl: HTMLDivElement | null = null;
  private listEl: HTMLDivElement | null = null;
  private drawerCountEl: HTMLSpanElement | null = null;
  private drawerPositionEl: HTMLDivElement | null = null;
  private toggleBtnEl: HTMLButtonElement | null = null;
  private toggleDotEl: HTMLSpanElement | null = null;
  private toggleLabelEl: HTMLSpanElement | null = null;
  private toggleChevronSlotEl: HTMLSpanElement | null = null;
  private prevBtnEl: HTMLButtonElement | null = null;
  private nextBtnEl: HTMLButtonElement | null = null;
  private renderedChevronOpen: boolean | null = null;
  private lastRenderSig = '';

  constructor(options: ShortsHighlightQueueOptions) {
    this.onNavigateToShort = options.onNavigateToShort;
    this.onBeforeNavClick = options.onBeforeNavClick;
  }

  /**
   * Merges an ordered contiguous slice of Shorts IDs (from live DOM reels top-to-bottom or
   * YouTube's `reel_watch_sequence`) into the session timeline without ever shuffling already-
   * positioned Shorts across the active Short boundary.
   */
  public syncTimelineOrder(
    orderedIds: string[],
    options?: { source?: 'dom' | 'sequence' }
  ): void {
    const clean: string[] = [];
    const seen = new Set<string>();
    for (const id of orderedIds) {
      if (!id || !VALID_SHORT_ID_RE.test(id) || seen.has(id)) continue;
      seen.add(id);
      clean.push(id);
    }
    if (clean.length === 0) return;

    let changed = false;
    let firstAnchorSliceIdx = -1;
    let firstAnchorTimelineIdx = -1;
    for (let i = 0; i < clean.length; i++) {
      const tIdx = this.timelineIds.indexOf(clean[i]);
      if (tIdx !== -1) {
        firstAnchorSliceIdx = i;
        firstAnchorTimelineIdx = tIdx;
        break;
      }
    }

    if (firstAnchorSliceIdx === -1) {
      // If `reel_watch_sequence` arrived BEFORE the initial active Short S0 mounted (because
      // YouTube's `reel_watch_sequence` returns `[S1..S8]` without `S0`!), prepend the initial
      // DOM slice at index 0 so `S0` sits BEFORE `[S1..S8]` instead of stranding all upcoming
      // Shorts behind `S0` as "passed"!
      if (options?.source === 'dom' && !this.hasAnchoredActive && this.timelineIds.length > 0) {
        this.timelineIds.unshift(...clean);
        changed = true;
      } else {
        // No overlap with known timeline yet -> append in exact chronological order
        for (const id of clean) {
          this.timelineIds.push(id);
          changed = true;
        }
      }
    } else {
      // Splice any brand-new IDs that precede the first anchor directly before it
      if (firstAnchorSliceIdx > 0) {
        const prefix = clean
          .slice(0, firstAnchorSliceIdx)
          .filter((id) => !this.timelineIds.includes(id));
        if (prefix.length > 0) {
          this.timelineIds.splice(firstAnchorTimelineIdx, 0, ...prefix);
          firstAnchorTimelineIdx += prefix.length;
          changed = true;
        }
      }

      // Walk forward after the first anchor, advancing cursor across existing anchors, splicing new IDs inline,
      // and actively repairing any ID that was previously inserted out of order (e.g. async Pass 1 vs Pass 2C arrival)!
      let cursor = firstAnchorTimelineIdx + 1;
      for (let i = firstAnchorSliceIdx + 1; i < clean.length; i++) {
        const id = clean[i];
        const existingIdx = this.timelineIds.indexOf(id);
        if (existingIdx !== -1) {
          if (existingIdx < cursor) {
            this.timelineIds.splice(existingIdx, 1);
            cursor--;
            this.timelineIds.splice(cursor, 0, id);
            cursor++;
            changed = true;
          } else {
            cursor = existingIdx + 1;
          }
        } else {
          this.timelineIds.splice(cursor, 0, id);
          cursor++;
          changed = true;
        }
      }
    }

    this.pruneTimelineIfNeeded();
    if (changed && this.items.size > 0) {
      this.render();
    }
  }

  public getTimelineIndex(videoId: string): number {
    return this.timelineIds.indexOf(videoId);
  }

  /**
   * Computes the current active playback position on the `timelineIds` coordinate line.
   * Returns an exact integer when on a known organic Short, or a half-step (`idx ± 0.5`) when
   * currently positioned on a Shorts Ad / unhydrated reel between two known organic Shorts.
   */
  private getActiveTimelinePosition(): number {
    if (this.activeVideoId) {
      const idx = this.timelineIds.indexOf(this.activeVideoId);
      if (idx !== -1) return idx;
    }
    const prevIdx = this.activeAnchorPrevId
      ? this.timelineIds.indexOf(this.activeAnchorPrevId)
      : -1;
    const nextIdx = this.activeAnchorNextId
      ? this.timelineIds.indexOf(this.activeAnchorNextId)
      : -1;
    if (prevIdx !== -1 && nextIdx !== -1 && prevIdx < nextIdx) {
      return (prevIdx + nextIdx) / 2;
    }
    if (prevIdx !== -1) return prevIdx + 0.5;
    if (nextIdx !== -1) return nextIdx - 0.5;
    return -1;
  }

  public getItemRelation(videoId: string): ShortsTimelineRelation {
    if (this.activeVideoId && videoId === this.activeVideoId) {
      return 'playing';
    }
    const activePos = this.getActiveTimelinePosition();
    const itemIdx = this.timelineIds.indexOf(videoId);
    if (activePos !== -1 && itemIdx !== -1) {
      if (itemIdx < activePos) return 'passed';
      if (itemIdx > activePos) return 'upcoming';
      return 'playing';
    }
    return 'upcoming';
  }

  public upsert(entry: {
    videoId: string;
    title?: string;
    channelName?: string;
    thumbnailUrl?: string;
    result: VideoEvaluationResult;
  }): void {
    const matched = getMatchedHighlighters(entry.result);
    if (matched.length === 0) {
      this.remove(entry.videoId);
      return;
    }

    if (!this.timelineIds.includes(entry.videoId)) {
      this.timelineIds.push(entry.videoId);
      this.pruneTimelineIfNeeded();
    }

    const prev = this.items.get(entry.videoId);
    const cleanTitle = (entry.title ?? '').trim();
    const usableTitle =
      cleanTitle && cleanTitle !== entry.videoId
        ? cleanTitle
        : prev?.title && prev.title !== entry.videoId
          ? prev.title
          : '';
    const cleanChannel = (entry.channelName ?? '').trim();
    const usableChannel = cleanChannel || prev?.channelName || '';
    const usableThumb =
      entry.thumbnailUrl ||
      prev?.thumbnailUrl ||
      `https://i.ytimg.com/vi/${entry.videoId}/hqdefault.jpg`;

    this.items.set(entry.videoId, {
      videoId: entry.videoId,
      title: usableTitle,
      channelName: usableChannel,
      thumbnailUrl: usableThumb,
      result: entry.result,
      addedOrder: prev ? prev.addedOrder : this.nextAddedOrder++,
    });

    this.render();
  }

  public updateMeta(videoId: string, title?: string, channelName?: string, thumbnailUrl?: string): void {
    const prev = this.items.get(videoId);
    if (!prev) return;
    let changed = false;
    const cleanTitle = (title ?? '').trim();
    if (cleanTitle && cleanTitle !== videoId && prev.title !== cleanTitle) {
      prev.title = cleanTitle;
      changed = true;
    }
    const cleanChannel = (channelName ?? '').trim();
    if (cleanChannel && prev.channelName !== cleanChannel) {
      prev.channelName = cleanChannel;
      changed = true;
    }
    if (thumbnailUrl && prev.thumbnailUrl !== thumbnailUrl) {
      prev.thumbnailUrl = thumbnailUrl;
      changed = true;
    }
    if (changed) {
      this.render();
    }
  }

  public has(videoId: string): boolean {
    return this.items.has(videoId);
  }

  public getEntry(videoId: string): QueuedHighlightedShort | undefined {
    return this.items.get(videoId);
  }

  public remove(videoId: string): void {
    if (!this.items.delete(videoId)) return;
    this.render();
  }

  public setActiveVideo(
    videoId: string | null,
    anchorPrevId: string | null = null,
    anchorNextId: string | null = null
  ): void {
    const cleanId = videoId && VALID_SHORT_ID_RE.test(videoId) ? videoId : null;
    const cleanPrev = anchorPrevId && VALID_SHORT_ID_RE.test(anchorPrevId) ? anchorPrevId : null;
    const cleanNext = anchorNextId && VALID_SHORT_ID_RE.test(anchorNextId) ? anchorNextId : null;

    // Prevent transient mid-scroll / intermediate-hop frames from bouncing activeVideoId back
    // while stepping through `#shorts-container` toward a Prev/Next target Short.
    if (this.pendingNav) {
      if (Date.now() < this.pendingNav.until) {
        if (cleanId === this.pendingNav.targetId) {
          this.pendingNav = null;
        } else if (
          document.documentElement.getAttribute('data-ytai-shorts-stepping') === 'true' ||
          cleanId === this.pendingNav.fromId ||
          !cleanId
        ) {
          return;
        } else {
          this.pendingNav = null;
        }
      } else {
        this.pendingNav = null;
      }
    }

    // If neither an active organic ID nor surrounding DOM anchors are available, keep prior position
    // instead of resetting "You are here" back to the top.
    if (!cleanId && !cleanPrev && !cleanNext) {
      return;
    }

    const prevActive = this.activeVideoId;
    const changed =
      prevActive !== cleanId ||
      this.activeAnchorPrevId !== cleanPrev ||
      this.activeAnchorNextId !== cleanNext;
    this.activeVideoId = cleanId;
    this.activeAnchorPrevId = cleanPrev;
    this.activeAnchorNextId = cleanNext;

    if (cleanId && !this.timelineIds.includes(cleanId)) {
      const nextAnchorIdx = cleanNext ? this.timelineIds.indexOf(cleanNext) : -1;
      const prevAnchorIdx = cleanPrev ? this.timelineIds.indexOf(cleanPrev) : -1;
      if (prevAnchorIdx !== -1) {
        this.timelineIds.splice(prevAnchorIdx + 1, 0, cleanId);
      } else if (nextAnchorIdx !== -1) {
        this.timelineIds.splice(nextAnchorIdx, 0, cleanId);
      } else {
        const prevIdx = prevActive ? this.timelineIds.indexOf(prevActive) : -1;
        if (prevIdx !== -1) {
          this.timelineIds.splice(prevIdx + 1, 0, cleanId);
        } else if (!this.hasAnchoredActive && this.timelineIds.length > 0) {
          // First active Short arrived after unanchored `reel_watch_sequence` items `[S1..S8]`:
          // anchor `S0` at the front so all upcoming sequence Shorts remain strictly ahead!
          this.timelineIds.unshift(cleanId);
        } else {
          this.timelineIds.push(cleanId);
        }
      }
      this.pruneTimelineIfNeeded();
    }
    if (cleanId) {
      this.hasAnchoredActive = true;
    }

    if (changed && this.items.size > 0) {
      this.render();
    }
  }

  public getQueuedIds(): string[] {
    return this.getOrderedItems().map((it) => it.videoId);
  }

  /**
   * Returns the nearest highlighted Short STRICTLY AHEAD of the currently watched Short
   * (`timelineIndex > activeIndex`), or `null` if no upcoming highlighted Short exists.
   * Never jumps backward to an older/passed Short!
   */
  public getNextTargetVideoId(): string | null {
    const ordered = this.getOrderedItems();
    for (const it of ordered) {
      if (this.getItemRelation(it.videoId) === 'upcoming') {
        return it.videoId;
      }
    }
    return null;
  }

  /**
   * Returns the most recently passed highlighted Short STRICTLY BEFORE the currently watched Short
   * (`timelineIndex < activeIndex`), or `null` if none exist before it.
   */
  public getPrevTargetVideoId(): string | null {
    const ordered = this.getOrderedItems();
    for (let i = ordered.length - 1; i >= 0; i--) {
      if (this.getItemRelation(ordered[i].videoId) === 'passed') {
        return ordered[i].videoId;
      }
    }
    return null;
  }

  public jumpToNext(): string | null {
    if (
      !this.pendingNav &&
      document.documentElement.getAttribute('data-ytai-shorts-stepping') !== 'true'
    ) {
      this.onBeforeNavClick?.();
    }
    const targetId = this.getNextTargetVideoId();
    if (!targetId) return null;
    this.navigateTo(targetId, 'next');
    return targetId;
  }

  public jumpToPrev(): string | null {
    if (
      !this.pendingNav &&
      document.documentElement.getAttribute('data-ytai-shorts-stepping') !== 'true'
    ) {
      this.onBeforeNavClick?.();
    }
    const targetId = this.getPrevTargetVideoId();
    if (!targetId) return null;
    this.navigateTo(targetId, 'prev');
    return targetId;
  }

  public clearPendingNav(): void {
    this.pendingNav = null;
  }

  public clear(): void {
    this.items.clear();
    this.timelineIds.length = 0;
    this.activeVideoId = null;
    this.hasAnchoredActive = false;
    this.activeAnchorPrevId = null;
    this.activeAnchorNextId = null;
    this.pendingNav = null;
    this.drawerOpen = false;
    this.nextAddedOrder = 0;
    this.lastRenderSig = '';
    this.unmount();
  }

  /** Clears highlighted items (e.g. on ruleset change) while preserving known timeline order. */
  public clearHighlightsOnly(): void {
    this.items.clear();
    this.drawerOpen = false;
    this.nextAddedOrder = 0;
    this.lastRenderSig = '';
    this.unmount();
  }

  public destroy(): void {
    this.clear();
  }

  private pruneTimelineIfNeeded(): void {
    if (this.timelineIds.length <= MAX_TIMELINE_IDS) return;
    let i = 0;
    while (this.timelineIds.length > MAX_TIMELINE_IDS && i < this.timelineIds.length) {
      const id = this.timelineIds[i];
      if (id !== this.activeVideoId && !this.items.has(id)) {
        this.timelineIds.splice(i, 1);
      } else {
        i++;
      }
    }
  }

  private buildNavigationHint(
    videoId: string,
    direction: 'prev' | 'next'
  ): ShortsHighlightNavHint {
    const targetIdx = this.timelineIds.indexOf(videoId);
    const activePos = this.getActiveTimelinePosition();
    const expectedHops =
      targetIdx !== -1 && activePos !== -1
        ? Math.max(1, Math.ceil(Math.abs(targetIdx - activePos)))
        : undefined;
    let beyondTargetIds: string[] | undefined;
    if (targetIdx !== -1) {
      const slice =
        direction === 'next'
          ? this.timelineIds.slice(targetIdx + 1, targetIdx + 12)
          : this.timelineIds.slice(Math.max(0, targetIdx - 11), targetIdx);
      if (slice.length > 0) {
        beyondTargetIds = slice;
      }
    }
    return { expectedHops, beyondTargetIds };
  }

  private navigateTo(videoId: string, direction: 'prev' | 'next'): void {
    const navHint = this.buildNavigationHint(videoId, direction);
    const prevId = this.activeVideoId;
    this.pendingNav = {
      fromId: prevId,
      targetId: videoId,
      until: Date.now() + 15000,
    };
    this.activeVideoId = videoId;
    this.hasAnchoredActive = true;
    this.activeAnchorPrevId = null;
    this.activeAnchorNextId = null;
    if (!this.timelineIds.includes(videoId)) {
      this.timelineIds.push(videoId);
    }
    this.drawerOpen = false;
    hideTagTooltip();
    this.onNavigateToShort(videoId, direction, navHint);
    this.render();
  }

  /**
   * Preserves YouTube's exact original chronological Shorts feed order (top-to-bottom):
   * earlier/Passed Shorts remain above, Playing sits in its natural position, and Up next
   * Shorts follow below in original playback order.
   */
  private getOrderedItems(): QueuedHighlightedShort[] {
    return [...this.items.values()].sort((a, b) => {
      const idxA = this.timelineIds.indexOf(a.videoId);
      const idxB = this.timelineIds.indexOf(b.videoId);
      if (idxA !== -1 && idxB !== -1 && idxA !== idxB) {
        return idxA - idxB;
      }
      if (idxA !== -1 && idxB === -1) return -1;
      if (idxA === -1 && idxB !== -1) return 1;
      return a.addedOrder - b.addedOrder;
    });
  }

  private ensureMounted(): boolean {
    if (typeof document === 'undefined' || !document.body) return false;
    if (this.rootEl && this.rootEl.isConnected) return true;

    const root = document.createElement('div');
    root.id = 'ytai-shorts-highlight-queue';
    root.className = 'ytai-shorts-queue-root';
    root.setAttribute('data-ytai-role', 'shorts-highlight-queue');
    root.setAttribute('aria-label', tc('shorts.queueAria'));
    applyContentDir(root);

    // Prevent wheel scroll inside the floating drawer from scrolling the Shorts player behind it
    root.addEventListener(
      'wheel',
      (e) => {
        if (this.drawerOpen) {
          e.stopPropagation();
        }
      },
      { passive: true }
    );

    const drawer = document.createElement('div');
    drawer.className = 'ytai-shorts-queue-drawer';
    drawer.setAttribute('data-ytai-role', 'shorts-queue-drawer');
    drawer.hidden = true;

    const header = document.createElement('div');
    header.className = 'ytai-shorts-queue-header';

    const headerMain = document.createElement('div');
    headerMain.className = 'ytai-shorts-queue-header-main';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'ytai-shorts-queue-title';
    const titleText = document.createElement('span');
    titleText.textContent = tc('shorts.title');
    const countBadge = document.createElement('span');
    countBadge.className = 'ytai-shorts-queue-count';
    titleWrap.append(createContentIcon('sparkles', 14), titleText, countBadge);

    const posSubtitle = document.createElement('div');
    posSubtitle.className = 'ytai-shorts-queue-position';
    posSubtitle.setAttribute('data-ytai-role', 'shorts-queue-position');

    headerMain.append(titleWrap, posSubtitle);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'ytai-shorts-queue-close';
    closeBtn.setAttribute('data-ytai-role', 'shorts-queue-close');
    closeBtn.setAttribute('aria-label', tc('shorts.closeAria'));
    closeBtn.title = tc('shorts.collapse');
    closeBtn.appendChild(createContentIcon('x', 14));
    closeBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.drawerOpen = false;
      hideTagTooltip();
      this.render();
    });

    header.append(headerMain, closeBtn);

    const list = document.createElement('div');
    list.className = 'ytai-shorts-queue-list';
    list.setAttribute('data-ytai-role', 'shorts-queue-list');
    list.addEventListener('scroll', () => hideTagTooltip(), { passive: true });

    drawer.append(header, list);

    const bar = document.createElement('div');
    bar.className = 'ytai-shorts-queue-bar';

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'ytai-shorts-queue-toggle';
    toggleBtn.setAttribute('data-ytai-role', 'shorts-queue-toggle');
    toggleBtn.setAttribute('aria-expanded', 'false');

    const dot = document.createElement('span');
    dot.className = 'ytai-shorts-queue-dot';
    dot.setAttribute('aria-hidden', 'true');

    const label = document.createElement('span');
    label.className = 'ytai-shorts-queue-label';

    const chevronSlot = document.createElement('span');
    chevronSlot.className = 'ytai-shorts-queue-chevron';
    chevronSlot.setAttribute('aria-hidden', 'true');

    toggleBtn.append(dot, createContentIcon('sparkles', 13), label, chevronSlot);
    toggleBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.drawerOpen = !this.drawerOpen;
      if (!this.drawerOpen) {
        hideTagTooltip();
      }
      this.render();
      if (this.drawerOpen && this.listEl) {
        const focusRow =
          this.listEl.querySelector<HTMLElement>('[data-ytai-relation="playing"]') ??
          this.listEl.querySelector<HTMLElement>('[data-ytai-role="shorts-queue-marker"]') ??
          this.listEl.querySelector<HTMLElement>('[data-ytai-relation="upcoming"]');
        try {
          focusRow?.scrollIntoView?.({ block: 'center' });
        } catch {
          // Ignore scroll errors on stubbed JSDOM elements
        }
      }
    });

    const navGroup = document.createElement('div');
    navGroup.className = 'ytai-shorts-queue-nav';

    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'ytai-shorts-queue-nav-btn ytai-shorts-queue-prev';
    prevBtn.setAttribute('data-ytai-role', 'shorts-queue-prev');
    const prevLabel = document.createElement('span');
    prevLabel.textContent = tc('shorts.prev');
    prevBtn.append(createContentIcon('skip-back', 13), prevLabel);
    prevBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.jumpToPrev();
    });

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'ytai-shorts-queue-nav-btn ytai-shorts-queue-next';
    nextBtn.setAttribute('data-ytai-role', 'shorts-queue-next');
    const nextLabel = document.createElement('span');
    nextLabel.textContent = tc('shorts.next');
    nextBtn.append(nextLabel, createContentIcon('skip-forward', 13));
    nextBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.jumpToNext();
    });

    navGroup.append(prevBtn, nextBtn);
    bar.append(toggleBtn, navGroup);
    root.append(drawer, bar);
    document.body.appendChild(root);

    this.rootEl = root;
    this.drawerEl = drawer;
    this.listEl = list;
    this.drawerCountEl = countBadge;
    this.drawerPositionEl = posSubtitle;
    this.toggleBtnEl = toggleBtn;
    this.toggleDotEl = dot;
    this.toggleLabelEl = label;
    this.toggleChevronSlotEl = chevronSlot;
    this.prevBtnEl = prevBtn;
    this.nextBtnEl = nextBtn;
    this.renderedChevronOpen = null;
    return true;
  }

  private unmount(): void {
    if (this.rootEl) {
      this.rootEl.remove();
      dismissDisconnectedTagTooltip();
    }
    this.rootEl = null;
    this.drawerEl = null;
    this.listEl = null;
    this.drawerCountEl = null;
    this.drawerPositionEl = null;
    this.toggleBtnEl = null;
    this.toggleDotEl = null;
    this.toggleLabelEl = null;
    this.toggleChevronSlotEl = null;
    this.prevBtnEl = null;
    this.nextBtnEl = null;
    this.renderedChevronOpen = null;
  }

  private render(): void {
    if (this.items.size === 0) {
      this.lastRenderSig = '';
      this.unmount();
      return;
    }

    if (!this.ensureMounted()) return;

    const ordered = this.getOrderedItems();
    const prevTargetId = this.getPrevTargetVideoId();
    const nextTargetId = this.getNextTargetVideoId();
    const prevTarget = prevTargetId ? this.items.get(prevTargetId) : undefined;
    const nextTarget = nextTargetId ? this.items.get(nextTargetId) : undefined;
    const relations = ordered.map((it) => this.getItemRelation(it.videoId));
    const playingIdx = relations.indexOf('playing');
    const passedCount = relations.filter((r) => r === 'passed').length;
    const upcomingCount = relations.filter((r) => r === 'upcoming').length;

    const accentGlow =
      nextTarget?.result.topHighlighter?.glowColor ??
      (this.activeVideoId ? this.items.get(this.activeVideoId)?.result.topHighlighter?.glowColor : undefined) ??
      ordered[0]?.result.topHighlighter?.glowColor ??
      '#38bdf8';

    this.rootEl!.style.setProperty('--ytai-glow-color', accentGlow);
    if (this.rootEl) {
      applyContentDir(this.rootEl);
      this.rootEl.setAttribute('aria-label', tc('shorts.queueAria'));
      const headerTitle = this.rootEl.querySelector('.ytai-shorts-queue-title > span:not(.ytai-shorts-queue-count)');
      if (headerTitle) headerTitle.textContent = tc('shorts.title');
      const closeBtn = this.rootEl.querySelector<HTMLElement>('[data-ytai-role="shorts-queue-close"]');
      if (closeBtn) {
        closeBtn.setAttribute('aria-label', tc('shorts.closeAria'));
        closeBtn.title = tc('shorts.collapse');
      }
      const prevLbl = this.prevBtnEl?.querySelector('span');
      if (prevLbl) prevLbl.textContent = tc('shorts.prev');
      const nextLbl = this.nextBtnEl?.querySelector('span');
      if (nextLbl) nextLbl.textContent = tc('shorts.next');
    }
    if (this.toggleDotEl) {
      this.toggleDotEl.style.background = accentGlow;
    }
    if (this.toggleLabelEl) {
      const total = ordered.length;
      if (playingIdx !== -1) {
        this.toggleLabelEl.textContent = tc('shorts.barPlaying', {
          index: playingIdx + 1,
          total,
          ahead: upcomingCount,
        });
      } else if (upcomingCount === total) {
        this.toggleLabelEl.textContent = tc('shorts.barCount', { total });
      } else {
        this.toggleLabelEl.textContent = tc('shorts.barAhead', {
          total,
          ahead: upcomingCount,
        });
      }
    }
    if (this.drawerCountEl) {
      this.drawerCountEl.textContent = String(ordered.length);
    }
    if (this.drawerPositionEl) {
      const total = ordered.length;
      if (playingIdx !== -1) {
        this.drawerPositionEl.textContent =
          upcomingCount > 0
            ? tc('shorts.posPlayingAhead', {
                index: playingIdx + 1,
                total,
                ahead: upcomingCount,
              })
            : tc('shorts.posPlayingEnd', { index: playingIdx + 1, total });
      } else if (passedCount === 0) {
        this.drawerPositionEl.textContent = tc('shorts.posBeforeFirst', { ahead: upcomingCount });
      } else if (upcomingCount === 0) {
        this.drawerPositionEl.textContent = tc('shorts.posPastAll', { total });
      } else {
        this.drawerPositionEl.textContent = tc('shorts.posBetween', {
          passed: passedCount,
          next: passedCount + 1,
          ahead: upcomingCount,
        });
      }
    }
    if (this.toggleBtnEl) {
      this.toggleBtnEl.setAttribute('aria-expanded', String(this.drawerOpen));
    }
    if (this.toggleChevronSlotEl && this.renderedChevronOpen !== this.drawerOpen) {
      this.toggleChevronSlotEl.replaceChildren(
        createContentIcon(this.drawerOpen ? 'chevron-down' : 'chevron-up', 13)
      );
      this.renderedChevronOpen = this.drawerOpen;
    }
    if (this.drawerEl) {
      this.drawerEl.hidden = !this.drawerOpen;
    }

    if (this.prevBtnEl) {
      if (prevTarget) {
        this.prevBtnEl.disabled = false;
        const previewTitle =
          prevTarget.title || prevTarget.channelName || tc('shorts.fallbackTitle');
        const ruleName =
          prevTarget.result.topHighlighter?.ruleName ?? tc('shorts.highlightedFallback');
        this.prevBtnEl.title = tc('shorts.prevTooltip', { title: previewTitle, ruleName });
        this.prevBtnEl.setAttribute(
          'aria-label',
          tc('shorts.prevAria', { title: previewTitle })
        );
      } else {
        this.prevBtnEl.disabled = true;
        this.prevBtnEl.title = tc('shorts.noEarlier');
        this.prevBtnEl.setAttribute('aria-label', tc('shorts.noEarlier'));
      }
    }

    if (this.nextBtnEl) {
      if (nextTarget) {
        this.nextBtnEl.disabled = false;
        const previewTitle =
          nextTarget.title || nextTarget.channelName || tc('shorts.fallbackTitle');
        const ruleName =
          nextTarget.result.topHighlighter?.ruleName ?? tc('shorts.highlightedFallback');
        this.nextBtnEl.title = tc('shorts.nextTooltip', { title: previewTitle, ruleName });
        this.nextBtnEl.setAttribute(
          'aria-label',
          tc('shorts.nextAria', { title: previewTitle })
        );
      } else {
        this.nextBtnEl.disabled = true;
        this.nextBtnEl.title = tc('shorts.noUpcoming');
        this.nextBtnEl.setAttribute('aria-label', tc('shorts.noUpcoming'));
      }
    }

    if (!this.drawerOpen || !this.listEl) {
      return;
    }

    const renderSig = [
      getContentLocale(),
      this.activeVideoId ?? '',
      `${this.activeAnchorPrevId ?? ''}:${this.activeAnchorNextId ?? ''}`,
      nextTargetId ?? '',
      `${passedCount}:${playingIdx}:${upcomingCount}`,
      ...ordered.map((it, idx) => {
        const rel = relations[idx];
        const matchesSig = computeShortsHighlightSig(getMatchedHighlighters(it.result));
        return `${it.videoId}:${rel}:${it.title}:${it.channelName}:${matchesSig}`;
      }),
    ].join('|');

    if (renderSig === this.lastRenderSig) return;
    this.lastRenderSig = renderSig;

    const frag = document.createDocumentFragment();
    const buildPositionMarker = (labelText: string): HTMLDivElement => {
      const marker = document.createElement('div');
      marker.className = 'ytai-shorts-queue-marker';
      marker.setAttribute('data-ytai-role', 'shorts-queue-marker');
      const dotEl = document.createElement('span');
      dotEl.className = 'ytai-shorts-queue-marker-dot';
      dotEl.setAttribute('aria-hidden', 'true');
      const txtEl = document.createElement('span');
      txtEl.textContent = labelText;
      marker.append(dotEl, txtEl);
      return marker;
    };

    let markerInserted = playingIdx !== -1;
    for (let i = 0; i < ordered.length; i++) {
      const item = ordered[i];
      const matched = getMatchedHighlighters(item.result);
      const glow = matched[0]?.glowColor ?? '#38bdf8';
      const relation = relations[i];
      const isPlaying = relation === 'playing';
      const isPassed = relation === 'passed';
      const isNextTarget = item.videoId === nextTargetId;

      if (!markerInserted && relation === 'upcoming') {
        frag.appendChild(
          buildPositionMarker(
            passedCount === 0 ? tc('shorts.youAreHereAbove') : tc('shorts.youAreHere')
          )
        );
        markerInserted = true;
      }

      const row = document.createElement('button');
      row.type = 'button';
      row.className = `ytai-shorts-queue-item${isPlaying ? ' ytai-shorts-queue-item--playing' : ''}${isPassed ? ' ytai-shorts-queue-item--passed' : ''}${isNextTarget ? ' ytai-shorts-queue-item--next' : ''}`;
      row.setAttribute('data-ytai-role', 'shorts-queue-item');
      row.setAttribute('data-ytai-video-id', item.videoId);
      row.setAttribute('data-ytai-relation', relation);
      row.setAttribute('data-ytai-queue-index', String(i + 1));
      row.style.setProperty('--ytai-glow-color', glow);

      const thumbWrap = document.createElement('div');
      thumbWrap.className = 'ytai-shorts-queue-thumb-wrap';
      const img = document.createElement('img');
      img.className = 'ytai-shorts-queue-thumb';
      img.src = item.thumbnailUrl;
      img.alt = item.title || tc('shorts.fallbackTitle');
      img.loading = 'lazy';
      const indexBadge = document.createElement('span');
      indexBadge.className = 'ytai-shorts-queue-index';
      indexBadge.textContent = `#${i + 1}`;
      thumbWrap.append(img, indexBadge);

      const body = document.createElement('div');
      body.className = 'ytai-shorts-queue-item-body';

      const titleLine = document.createElement('div');
      titleLine.className = 'ytai-shorts-queue-item-title';
      titleLine.textContent = item.title || item.channelName || tc('shorts.fallbackTitle');
      body.appendChild(titleLine);

      const metaLine = document.createElement('div');
      metaLine.className = 'ytai-shorts-queue-item-meta';
      if (item.channelName) {
        const chan = document.createElement('span');
        chan.className = 'ytai-shorts-queue-item-channel';
        chan.textContent = item.channelName;
        metaLine.appendChild(chan);
      }

      const status = document.createElement('span');
      status.className = isPlaying
        ? 'ytai-shorts-queue-status ytai-shorts-queue-status--playing'
        : isPassed
          ? 'ytai-shorts-queue-status ytai-shorts-queue-status--passed'
          : isNextTarget
            ? 'ytai-shorts-queue-status ytai-shorts-queue-status--next'
            : 'ytai-shorts-queue-status ytai-shorts-queue-status--upcoming';
      status.textContent = isPlaying
        ? tc('shorts.statusPlaying')
        : isPassed
          ? tc('shorts.statusPassed')
          : isNextTarget
            ? tc('shorts.statusUpNext')
            : tc('shorts.statusAhead');
      if (isPlaying) {
        status.style.color = getReadablePillTextColor(glow);
      }
      metaLine.appendChild(status);
      body.appendChild(metaLine);

      const pillsRow = document.createElement('div');
      pillsRow.className = 'ytai-shorts-queue-item-pills';
      for (const m of matched) {
        pillsRow.appendChild(buildHighlightPill(m, 'ytai-shorts-queue-rule-pill'));
      }
      body.appendChild(pillsRow);

      const actionIcon = document.createElement('span');
      actionIcon.className = 'ytai-shorts-queue-item-action';
      actionIcon.setAttribute('aria-hidden', 'true');
      actionIcon.appendChild(createContentIcon(isPassed ? 'skip-back' : 'play', 13));

      row.append(thumbWrap, body, actionIcon);
      row.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (
          !this.pendingNav &&
          document.documentElement.getAttribute('data-ytai-shorts-stepping') !== 'true'
        ) {
          this.onBeforeNavClick?.();
        }
        const liveRelation = this.getItemRelation(item.videoId);
        if (liveRelation === 'playing') {
          this.drawerOpen = false;
          hideTagTooltip();
          this.render();
          return;
        }
        this.navigateTo(item.videoId, liveRelation === 'passed' ? 'prev' : 'next');
      });

      frag.appendChild(row);
    }

    if (!markerInserted) {
      frag.appendChild(buildPositionMarker(tc('shorts.youAreHereEnd')));
    }

    this.listEl.replaceChildren(frag);
  }
}
