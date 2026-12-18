import { tc } from '../../../shared/i18n/content-runtime';
import { formatMatchReason } from '../../../shared/match-reason';
import type { VideoCardInput } from '../../../shared/types';
import { isYouTubeShortCardElement, YT_SELECTORS } from '../../selectors';
import { getReadablePillTextColor, hideTagTooltip, showTagTooltip } from '../tag-tooltip';
import {
  canReparentNativeCard,
  clearInlineDecorationsFromNativeCard,
  getMatchedHighlighters,
  isolateHoverEvents,
  moveDomNode,
  PARENT_SHELF_SELECTOR,
  setDedupedState,
  type NativeCardRelocation,
  type ShelfItemRecord,
  type ShelfLayoutMode,
} from './shelf-types';

export interface NativeCardRelocatorHooks {
  items: Map<string, ShelfItemRecord>;
  getShelfEl: () => HTMLDivElement | null;
  onNativeHostMouseEnter: (nativeEl: HTMLElement) => void;
  onNativeHostMouseLeave: (nativeEl: HTMLElement, e: MouseEvent) => void;
  onCardRelocated: () => void;
  onCardRestored: (restoredEl: HTMLElement, remainingRelocatedCount: number) => void;
}

export class NativeCardRelocator {
  private readonly hooks: NativeCardRelocatorHooks;
  public readonly relocatedByVideoId = new Map<string, NativeCardRelocation>();
  public readonly relocatedByElement = new WeakMap<HTMLElement, string>();
  private readonly relocatedIdsByParentShelf = new WeakMap<HTMLElement, Set<string>>();

  constructor(hooks: NativeCardRelocatorHooks) {
    this.hooks = hooks;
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

  public syncParentShelfEmptyState(shelfWrap: HTMLElement | null): void {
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

  public pickNativeCandidate(
    card: VideoCardInput,
    originalElement: HTMLElement,
    elemSet: Iterable<HTMLElement>
  ): HTMLElement | null {
    const existingReloc = this.relocatedByVideoId.get(card.videoId);
    if (
      existingReloc &&
      existingReloc.el.isConnected &&
      !isYouTubeShortCardElement(existingReloc.el, card.videoUrl)
    ) {
      return existingReloc.el;
    }
    const shelfEl = this.hooks.getShelfEl();
    const isUsable = (el: HTMLElement) => {
      if (!canReparentNativeCard(card, el, shelfEl)) return false;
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

  public relocateNativeCard(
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
    const rawGridContents = nativeEl.closest<HTMLElement>(
      'ytd-rich-grid-renderer > #contents, ytd-section-list-renderer > #contents, #related #items, ytd-watch-next-secondary-results-renderer #items'
    );
    // Only retain a fallback container when the card lived inside a collapsible intermediate
    // `ytd-rich-grid-row` wrapper. When a card is a direct child of `#contents` / `#items`,
    // detaching `anchor` means YouTube explicitly wiped/replaced the feed or sidebar children —
    // keeping `#contents`/`#items` as a fallback would retain zombie cards in the shelf or
    // re-append stale cards from a previous page back into the live feed/sidebar!
    const isInsideGridRowWrapper =
      originalParent instanceof Element &&
      originalParent.tagName.toLowerCase() === 'ytd-rich-grid-row';
    const fallbackGridContents =
      isInsideGridRowWrapper && rawGridContents && rawGridContents !== originalParent
        ? rawGridContents
        : null;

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
      this.hooks.onNativeHostMouseEnter(nativeEl);
    });
    nativeHostEl.addEventListener('mouseleave', (e: MouseEvent) => {
      this.hooks.onNativeHostMouseLeave(nativeEl, e);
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
    this.hooks.onCardRelocated();

    return reloc;
  }

  public restoreNativeCard(
    videoId: string,
    options?: { preserveDeduped?: boolean; allowFallbackContainer?: boolean }
  ): void {
    const reloc = this.relocatedByVideoId.get(videoId);
    if (!reloc) return;
    const allowFallbackContainer = options?.allowFallbackContainer ?? true;

    reloc.el.removeAttribute('data-ytai-relocated');

    const hasOtherLiveElementIn = (container: Node, directChildOnly: boolean): boolean => {
      const entry = this.hooks.items.get(videoId);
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
        (reloc.anchor.isConnected ||
          !allowFallbackContainer ||
          !reloc.fallbackGridContents?.isConnected)
      ) {
        if (!reloc.anchor.isConnected) {
          reloc.el.remove();
        } else if (hasOtherLiveElementIn(reloc.anchor.parentNode, true)) {
          reloc.el.remove();
        } else {
          moveDomNode(reloc.anchor.parentNode, reloc.el, reloc.anchor);
        }
      } else if (allowFallbackContainer && reloc.fallbackGridContents?.isConnected) {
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

    this.hooks.onCardRestored(reloc.el, this.relocatedByVideoId.size);

    if (reloc.parentShelfWrap) {
      const set = this.relocatedIdsByParentShelf.get(reloc.parentShelfWrap);
      set?.delete(videoId);
      this.syncParentShelfEmptyState(reloc.parentShelfWrap);
    }
  }

  public restoreAllRelocatedCards(options?: { allowFallbackContainer?: boolean }): void {
    for (const vid of [...this.relocatedByVideoId.keys()]) {
      this.restoreNativeCard(vid, options);
    }
  }

  public updateNativeSlotChrome(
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

    const existingMask = reloc.slotEl.querySelector<HTMLElement>(
      ':scope > [data-ytai-role="mask-overlay"]'
    );
    if (existingMask) {
      existingMask.remove();
    }
  }
}
