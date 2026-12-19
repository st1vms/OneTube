import type { VideoEvaluationResult } from '../../shared/types';
import { getMatchedHighlighters } from './highlight-shelf';
import {
  applyHighlightedShortState,
  removeHighlightedShortState,
} from './shorts-highlight-badge';
import {
  ShortsQueueDrawerView,
  type QueuedHighlightedShort,
  type ShortsTimelineRelation,
} from './shorts-queue-drawer';
import { hideTagTooltip } from './tag-tooltip';

export { applyHighlightedShortState, removeHighlightedShortState };
export type { QueuedHighlightedShort, ShortsTimelineRelation };

const VALID_SHORT_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const MAX_TIMELINE_IDS = 300;
const MAX_QUEUED_HIGHLIGHTED_SHORTS = 100;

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
  private readonly drawerView: ShortsQueueDrawerView;

  constructor(options: ShortsHighlightQueueOptions) {
    this.onNavigateToShort = options.onNavigateToShort;
    this.onBeforeNavClick = options.onBeforeNavClick;
    this.drawerView = new ShortsQueueDrawerView({
      isDrawerOpen: () => this.drawerOpen,
      onToggleDrawer: () => {
        this.drawerOpen = !this.drawerOpen;
        if (!this.drawerOpen) {
          hideTagTooltip();
        }
        this.render();
        if (this.drawerOpen) {
          this.drawerView.scrollFocusedRowIntoView();
        }
      },
      onCloseDrawer: () => {
        this.drawerOpen = false;
        hideTagTooltip();
        this.render();
      },
      onJumpPrev: () => {
        this.jumpToPrev();
      },
      onJumpNext: () => {
        this.jumpToNext();
      },
      onSelectItem: (videoId) => {
        if (
          !this.pendingNav &&
          document.documentElement.getAttribute('data-ytai-shorts-stepping') !== 'true'
        ) {
          this.onBeforeNavClick?.();
        }
        const liveRelation = this.getItemRelation(videoId);
        if (liveRelation === 'playing') {
          this.drawerOpen = false;
          hideTagTooltip();
          this.render();
          return;
        }
        this.navigateTo(videoId, liveRelation === 'passed' ? 'prev' : 'next');
      },
    });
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

    this.pruneHighlightedItemsIfNeeded();
    this.render();
  }

  public updateMeta(
    videoId: string,
    title?: string,
    channelName?: string,
    thumbnailUrl?: string
  ): void {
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
    this.drawerView.unmount();
  }

  /** Clears highlighted items (e.g. on ruleset change) while preserving known timeline order. */
  public clearHighlightsOnly(): void {
    this.items.clear();
    this.drawerOpen = false;
    this.nextAddedOrder = 0;
    this.drawerView.unmount();
  }

  public destroy(): void {
    this.clear();
  }

  private pruneHighlightedItemsIfNeeded(): void {
    if (this.items.size <= MAX_QUEUED_HIGHLIGHTED_SHORTS) return;
    // Evict oldest passed highlighted items first so upcoming & playing Shorts stay intact
    const ordered = this.getOrderedItems();
    for (const item of ordered) {
      if (this.items.size <= MAX_QUEUED_HIGHLIGHTED_SHORTS) break;
      if (item.videoId === this.activeVideoId) continue;
      if (this.getItemRelation(item.videoId) === 'passed') {
        this.items.delete(item.videoId);
      }
    }
    if (this.items.size > MAX_QUEUED_HIGHLIGHTED_SHORTS) {
      for (const item of ordered) {
        if (this.items.size <= MAX_QUEUED_HIGHLIGHTED_SHORTS) break;
        if (item.videoId === this.activeVideoId) continue;
        this.items.delete(item.videoId);
      }
    }
    this.pruneTimelineIfNeeded();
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
    // Hard safety cap if highlighted items alone exceed timeline window
    while (this.timelineIds.length > MAX_TIMELINE_IDS) {
      const evictIdx = this.timelineIds.findIndex((id) => id !== this.activeVideoId);
      if (evictIdx === -1) break;
      const [evictedId] = this.timelineIds.splice(evictIdx, 1);
      this.items.delete(evictedId);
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

  private render(): void {
    if (this.items.size === 0) {
      this.drawerView.unmount();
      return;
    }

    const ordered = this.getOrderedItems();
    const prevTargetId = this.getPrevTargetVideoId();
    const nextTargetId = this.getNextTargetVideoId();
    const relations = ordered.map((it) => this.getItemRelation(it.videoId));

    this.drawerView.render({
      ordered,
      relations,
      prevTarget: prevTargetId ? this.items.get(prevTargetId) : undefined,
      nextTarget: nextTargetId ? this.items.get(nextTargetId) : undefined,
      nextTargetId,
      activeVideoId: this.activeVideoId,
      activeAnchorPrevId: this.activeAnchorPrevId,
      activeAnchorNextId: this.activeAnchorNextId,
      drawerOpen: this.drawerOpen,
    });
  }
}
