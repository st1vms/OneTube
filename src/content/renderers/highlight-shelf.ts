import { applyContentDir, getContentLocale, tc } from '../../shared/i18n/content-runtime';
import type { VideoCardInput, VideoEvaluationResult } from '../../shared/types';
import {
  findNativeCardMenuButton,
  isInsideHiddenYouTubePage,
  type ShelfMountPoint,
} from '../selectors';
import { createContentIcon } from './icons';
import {
  renderCustomShelfCard,
  syncCustomCardHydratedFields,
  upgradeCustomCardChannelLink,
  type CustomShelfCardCallbacks,
} from './shelf/custom-card-renderer';
import { ShelfHoverPreviewController } from './shelf/hover-preview-controller';
import { NativeCardRelocator } from './shelf/native-card-relocator';
import { ShelfToastController } from './shelf/shelf-toast';
import {
  computeShelfItemSignature,
  getMatchedHighlighters,
  isolateHoverEvents,
  moveDomNode,
  normalizeMountPoint,
  PARENT_SHELF_SELECTOR,
  setDedupedState,
  sortShelfEntries,
  type HighlightShelfOptions,
  type ShelfItemRecord,
  type ShelfLayoutMode,
} from './shelf/shelf-types';
import {
  dismissDisconnectedTagTooltip,
  getReadablePillTextColor,
  hideTagTooltip,
  showTagTooltip,
} from './tag-tooltip';

export { getMatchedHighlighters, getReadablePillTextColor, hideTagTooltip, showTagTooltip };
export type { ShelfItemRecord, ShelfLayoutMode };

export class HighlightShelfController {
  private readonly orientation: 'horizontal' | 'vertical';
  private readonly layoutModeResolver: () => ShelfLayoutMode;
  private readonly mountResolver: () => HTMLElement | ShelfMountPoint | null;
  private readonly deduplicateOriginal: () => boolean;
  private readonly maxDisplayedItems: () => number;
  private readonly onOpenNativeMenu?: HighlightShelfOptions['onOpenNativeMenu'];
  private readonly shelfId: string;
  private readonly items = new Map<string, ShelfItemRecord>();
  private readonly renderedCards = new Map<string, { el: HTMLDivElement; renderSig: string }>();
  private readonly relocator: NativeCardRelocator;
  private readonly previewController: ShelfHoverPreviewController;
  private readonly toastController: ShelfToastController;

  private shelfEl: HTMLDivElement | null = null;
  private countBadgeEl: HTMLSpanElement | null = null;
  private toggleBtnEl: HTMLButtonElement | null = null;
  private toggleBtnCollapsedState: boolean | null = null;
  private listEl: HTMLDivElement | null = null;
  private collapsed = false;
  private dirtyWhileCollapsed = false;
  private nextOrder = 0;

  constructor(options: HighlightShelfOptions) {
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

    this.relocator = new NativeCardRelocator({
      items: this.items,
      getShelfEl: () => this.shelfEl,
      onNativeHostMouseEnter: (nativeEl) => this.previewController.onNativeHostMouseEnter(nativeEl),
      onNativeHostMouseLeave: (nativeEl, e) =>
        this.previewController.onNativeHostMouseLeave(nativeEl, e),
      onCardRelocated: () => this.previewController.ensureNativePreviewWatch(),
      onCardRestored: (restoredEl, remainingCount) =>
        this.previewController.onNativeCardRestored(restoredEl, remainingCount),
    });

    this.previewController = new ShelfHoverPreviewController({
      items: this.items,
      relocatedByVideoId: this.relocator.relocatedByVideoId,
      relocatedByElement: this.relocator.relocatedByElement,
      getShelfEl: () => this.shelfEl,
      getListEl: () => this.listEl,
      isCollapsed: () => this.collapsed,
    });

    this.toastController = new ShelfToastController({
      orientation: this.orientation,
      getShelfEl: () => this.shelfEl,
      getItemCount: () => this.items.size,
      onExpandAndScrollToShelf: () => {
        if (this.collapsed) {
          this.collapsed = false;
          this.render();
        }
        if (this.shelfEl && typeof this.shelfEl.scrollIntoView === 'function') {
          this.shelfEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      },
    });
  }

  public getRelocatedElement(videoId: string): HTMLElement | null {
    return this.relocator.getRelocatedElement(videoId);
  }

  public getRelocatedCount(): number {
    return this.relocator.getRelocatedCount();
  }

  public isAnchorAlive(videoId: string): boolean {
    return this.relocator.isAnchorAlive(videoId);
  }

  private buildCustomCardCallbacks(): CustomShelfCardCallbacks {
    return {
      findLiveOriginalCardForMenu: (videoId) => this.findLiveOriginalCardForMenu(videoId),
      getLatestCard: (videoId) => this.items.get(videoId)?.card,
      onOpenNativeMenu: this.onOpenNativeMenu,
      getActivePreviewVideoId: () => this.previewController.getActivePreviewVideoId(),
      startHoverPreview: (videoId, thumbWrap, thumbLink) =>
        this.previewController.startHoverPreview(videoId, thumbWrap, thumbLink),
      stopActivePreview: () => this.previewController.stopActivePreview(),
    };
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

    const nativeCandidate = this.relocator.pickNativeCandidate(card, originalElement, elemSet);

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
      this.relocator.syncParentShelfEmptyState(wrap);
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
    const hasReloc = this.relocator.relocatedByVideoId.has(card.videoId);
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
        this.toastController.setAccentColor(result.topHighlighter.glowColor);
      }
      this.toastController.notifyNewHighlightedItem(card.videoId);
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

    const reloc = this.relocator.relocatedByVideoId.get(videoId);
    if (reloc) {
      if (nextChannelUrl) {
        reloc.slotEl.setAttribute('data-ytai-channel-url', nextChannelUrl);
      }
      return;
    }

    const rendered = this.renderedCards.get(videoId);
    if (!rendered || !rendered.el.isConnected || !nextChannelUrl) return;
    upgradeCustomCardChannelLink(rendered.el, entry.card.channelName, nextChannelUrl);
  }

  private syncCardHydratedFields(videoId: string): void {
    const entry = this.items.get(videoId);
    if (!entry) return;
    const reloc = this.relocator.relocatedByVideoId.get(videoId);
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
    syncCustomCardHydratedFields(rendered.el, entry, this.buildCustomCardCallbacks());
  }

  public removeVideo(videoId: string, options?: { preserveDeduped?: boolean }): void {
    const existing = this.items.get(videoId);
    if (!existing && !this.relocator.relocatedByVideoId.has(videoId)) return;
    if (this.previewController.getActivePreviewVideoId() === videoId) {
      this.previewController.stopActivePreview();
    }
    this.relocator.restoreNativeCard(videoId, { preserveDeduped: options?.preserveDeduped });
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
        this.relocator.syncParentShelfEmptyState(wrap);
      }
    }
    this.items.delete(videoId);
    this.render();
    this.toastController.onItemRemoved(videoId);
  }

  public clear(): void {
    this.dirtyWhileCollapsed = false;
    this.previewController.stopActivePreview();
    this.previewController.clearNativeHoverPreviewClip(true);
    this.relocator.restoreAllRelocatedCards({ allowFallbackContainer: false });
    const wraps = new Set<HTMLElement>();
    for (const entry of this.items.values()) {
      for (const el of entry.originalElements) {
        const wrap = el.closest<HTMLElement>(PARENT_SHELF_SELECTOR);
        if (wrap) wraps.add(wrap);
        setDedupedState(el, false);
      }
    }
    for (const wrap of wraps) {
      this.relocator.syncParentShelfEmptyState(wrap);
    }
    this.items.clear();
    this.renderedCards.clear();
    hideTagTooltip();
    this.toastController.teardown();
    if (this.shelfEl) {
      this.shelfEl.remove();
      this.shelfEl = null;
      this.countBadgeEl = null;
      this.toggleBtnEl = null;
      this.toggleBtnCollapsedState = null;
      this.listEl = null;
    }
  }

  public getSortedEntries(): ShelfItemRecord[] {
    return sortShelfEntries(this.items.values());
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
      el.addEventListener('wheel', this.previewController.handleShelfWheel, { passive: false });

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
      listEl.addEventListener('mouseover', this.previewController.handleListPointer, {
        passive: true,
      });
      listEl.addEventListener('mousemove', this.previewController.handleListPointer, {
        passive: true,
      });
      listEl.addEventListener(
        'scroll',
        () => {
          hideTagTooltip();
          this.previewController.stopActivePreview();
          this.previewController.dismissNativeHoverPreviewOnScroll();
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
    this.toastController.observeShelfVisibility(this.shelfEl);

    return this.shelfEl;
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
    this.toastController.refreshLocaleIfVisible();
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
      this.previewController.resetWheelScrollTarget();
      this.previewController.stopActivePreview();
      this.previewController.clearNativeHoverPreviewClip(true);
      return;
    }
    if (this.dirtyWhileCollapsed) {
      this.render();
      return;
    }
    if (this.relocator.getRelocatedCount() > 0) {
      this.previewController.ensureNativePreviewWatch();
    }
  }

  public render(): void {
    const allEntries = this.getSortedEntries();
    if (allEntries.length === 0) {
      this.dirtyWhileCollapsed = false;
      this.previewController.stopActivePreview();
      this.previewController.clearNativeHoverPreviewClip(true);
      hideTagTooltip();
      this.toastController.teardown();
      this.relocator.restoreAllRelocatedCards({ allowFallbackContainer: false });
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
      this.previewController.stopActivePreview();
      this.previewController.clearNativeHoverPreviewClip(true);
      return;
    }

    const activeIds = new Set(entries.map((e) => e.card.videoId));
    for (const [vid, rec] of [...this.renderedCards]) {
      if (!activeIds.has(vid)) {
        if (this.previewController.getActivePreviewVideoId() === vid) {
          this.previewController.stopActivePreview();
        }
        if (this.relocator.relocatedByVideoId.has(vid)) {
          this.relocator.restoreNativeCard(vid);
        } else {
          rec.el.remove();
        }
        this.renderedCards.delete(vid);
      }
    }

    const customCardCallbacks = this.buildCustomCardCallbacks();

    // Patch/reorder card DOM nodes incrementally so existing native cards and <img> nodes never flash or reload
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const vid = entry.card.videoId;
      const renderSig = `${entry.signature}|${layout}`;

      const nativeCandidate = this.relocator.pickNativeCandidate(
        entry.card,
        entry.originalElement,
        entry.originalElements
      );
      const cached = this.renderedCards.get(vid);
      let cardEl: HTMLDivElement;

      if (nativeCandidate) {
        let reloc = this.relocator.relocatedByVideoId.get(vid);
        if (!reloc) {
          if (cached) {
            cached.el.remove();
          }
          const currentAtIndex = this.listEl.children[i] ?? null;
          reloc = this.relocator.relocateNativeCard(
            vid,
            nativeCandidate,
            entry.card,
            this.listEl,
            currentAtIndex
          );
        }
        if (reloc.renderSig !== renderSig) {
          this.relocator.updateNativeSlotChrome(reloc, entry, layout);
          reloc.renderSig = renderSig;
        }
        cardEl = reloc.slotEl;
        this.renderedCards.set(vid, { el: cardEl, renderSig });
      } else {
        if (this.relocator.relocatedByVideoId.has(vid)) {
          this.relocator.restoreNativeCard(vid);
        }
        if (
          cached &&
          cached.renderSig === renderSig &&
          !cached.el.classList.contains('ytai-shelf-card--native')
        ) {
          cardEl = cached.el;
          this.syncCardHydratedFields(vid);
        } else {
          cardEl = renderCustomShelfCard(entry, layout, customCardCallbacks);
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
}
