import { sanitizeYouTubeMediaUrl } from '../../../shared/url-safety';
import { extractPlaylistIdFromUrl, extractVideoIdFromUrl } from '../../selectors';
import {
  PREVIEW_FRAME_CYCLE_MS,
  PREVIEW_IMAGE_DELAY_MS,
  resolvePreviewVideoId,
  type ActiveHoverPreview,
  type NativeCardRelocation,
  type ShelfItemRecord,
} from './shelf-types';

export interface ShelfHoverPreviewHooks {
  items: Map<string, ShelfItemRecord>;
  relocatedByVideoId: Map<string, NativeCardRelocation>;
  relocatedByElement: WeakMap<HTMLElement, string>;
  getShelfEl: () => HTMLDivElement | null;
  getListEl: () => HTMLDivElement | null;
  isCollapsed: () => boolean;
}

export class ShelfHoverPreviewController {
  private readonly hooks: ShelfHoverPreviewHooks;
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

  constructor(hooks: ShelfHoverPreviewHooks) {
    this.hooks = hooks;
  }

  public getActivePreviewVideoId(): string | null {
    return this.activePreview?.videoId ?? null;
  }

  public resetWheelScrollTarget(): void {
    this.wheelScrollTargetTop = null;
  }

  public onNativeHostMouseEnter(nativeEl: HTMLElement): void {
    this.suppressPreviewAfterScroll = false;
    this.hoveredNativeCardEl = nativeEl;
    this.ensureNativePreviewWatch();
    this.syncNativeHoverPreviewClip();
  }

  public onNativeHostMouseLeave(nativeEl: HTMLElement, e: MouseEvent): void {
    const related = e.relatedTarget instanceof Element ? e.relatedTarget : null;
    if (related && related.closest('ytd-video-preview')) {
      this.syncNativeHoverPreviewClip();
      return;
    }
    if (this.hoveredNativeCardEl === nativeEl) {
      this.hoveredNativeCardEl = null;
    }
    this.syncNativeHoverPreviewClip();
  }

  public onNativeCardRestored(restoredEl: HTMLElement, remainingRelocatedCount: number): void {
    if (this.hoveredNativeCardEl === restoredEl) {
      this.hoveredNativeCardEl = null;
    }
    if (remainingRelocatedCount === 0) {
      this.clearNativeHoverPreviewClip(true);
    } else {
      this.syncNativeHoverPreviewClip();
    }
  }

  public readonly handleListPointer = (e: MouseEvent): void => {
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

  private normalizeWheelDeltaY(e: Event): number {
    if (!('deltaY' in e)) return 0;
    const raw = Number((e as WheelEvent).deltaY);
    if (!Number.isFinite(raw) || raw === 0) return 0;
    const mode = 'deltaMode' in e ? Number((e as WheelEvent).deltaMode) : 0;
    const listEl = this.hooks.getListEl();
    if (mode === 1) return raw * 16;
    if (mode === 2) return raw * (listEl?.clientHeight || 400);
    return raw;
  }

  private scrollShelfListByWheel(e: Event): void {
    const listEl = this.hooks.getListEl();
    if (!listEl || this.hooks.isCollapsed()) return;
    const deltaY = this.normalizeWheelDeltaY(e);
    if (deltaY === 0) return;
    const maxScrollTop = Math.max(0, listEl.scrollHeight - listEl.clientHeight);
    if (maxScrollTop <= 0) return;
    const deltaMode = 'deltaMode' in e ? Number((e as WheelEvent).deltaMode) : 0;
    const isDiscreteWheel = deltaMode !== 0 || Math.abs(deltaY) >= 40;
    if (isDiscreteWheel && typeof listEl.scrollTo === 'function') {
      const now = Date.now();
      const baseTop =
        this.wheelScrollTargetTop !== null && now - this.lastSyntheticWheelAt < 300
          ? this.wheelScrollTargetTop
          : listEl.scrollTop;
      const nextTop = Math.min(maxScrollTop, Math.max(0, baseTop + deltaY));
      this.wheelScrollTargetTop = nextTop;
      this.lastSyntheticWheelAt = now;
      try {
        listEl.scrollTo({ top: nextTop, behavior: 'smooth' });
        return;
      } catch {
        // Fall back to direct scrollTop assignment if smooth scrollTo is unsupported
      }
    }
    this.wheelScrollTargetTop = null;
    const nextTop = Math.min(maxScrollTop, Math.max(0, listEl.scrollTop + deltaY));
    if (nextTop !== listEl.scrollTop) {
      listEl.scrollTop = nextTop;
    }
  }

  private isPointInsideExpandedShelf(clientX: number, clientY: number): boolean {
    const shelfEl = this.hooks.getShelfEl();
    const listEl = this.hooks.getListEl();
    if (this.hooks.isCollapsed() || !shelfEl?.isConnected || !listEl?.isConnected) return false;
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY) || (clientX === 0 && clientY === 0)) {
      return false;
    }
    const rect = shelfEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    return (
      clientX >= rect.left &&
      clientX <= rect.right &&
      clientY >= rect.top &&
      clientY <= rect.bottom
    );
  }

  public readonly handleShelfWheel = (e: WheelEvent): void => {
    const listEl = this.hooks.getListEl();
    if (this.hooks.isCollapsed() || !listEl?.isConnected || e.ctrlKey) return;
    const deltaY = this.normalizeWheelDeltaY(e);
    const deltaX = 'deltaX' in e ? Number(e.deltaX) || 0 : 0;
    if (deltaY === 0 && deltaX === 0) return;
    if (deltaY === 0) return;
    const insideList = e.target instanceof Node && listEl.contains(e.target);
    const maxScrollTop = Math.max(0, listEl.scrollHeight - listEl.clientHeight);
    if (!insideList) {
      e.preventDefault();
      this.scrollShelfListByWheel(e);
      return;
    }
    const canScrollDown = deltaY > 0 && listEl.scrollTop < maxScrollTop - 1;
    const canScrollUp = deltaY < 0 && listEl.scrollTop > 0;
    if (maxScrollTop <= 0 || (!canScrollDown && !canScrollUp)) {
      e.preventDefault();
    } else {
      this.wheelScrollTargetTop = null;
    }
  };

  private readonly handleNativePreviewSync = (e?: Event): void => {
    if (e && e.target === this.hooks.getListEl()) return;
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
    const listEl = this.hooks.getListEl();
    if (
      this.hooks.relocatedByVideoId.size === 0 ||
      this.hooks.isCollapsed() ||
      !listEl?.isConnected
    ) {
      return;
    }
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
    if (related && this.hooks.getShelfEl()?.contains(related)) {
      this.syncNativeHoverPreviewClip();
      return;
    }
    this.hoveredNativeCardEl = null;
    this.syncNativeHoverPreviewClip();
  };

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

  public ensureNativePreviewWatch(): void {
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
      this.hooks.relocatedByVideoId.size > 0 &&
      this.nativePreviewPollTimer === null &&
      typeof window !== 'undefined'
    ) {
      this.nativePreviewPollTimer = window.setTimeout(() => {
        this.nativePreviewPollTimer = null;
        if (this.hooks.relocatedByVideoId.size === 0) return;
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
      const reloc = this.hooks.relocatedByVideoId.get(vid);
      if (reloc && reloc.el.isConnected) {
        return { reloc, hasExplicitIdentifier, listIds };
      }
    }
    for (const listId of listIds) {
      const mixReloc = this.hooks.relocatedByVideoId.get(`mix:${listId}`);
      if (mixReloc && mixReloc.el.isConnected) {
        return { reloc: mixReloc, hasExplicitIdentifier, listIds };
      }
      const plReloc = this.hooks.relocatedByVideoId.get(`pl:${listId}`);
      if (plReloc && plReloc.el.isConnected) {
        return { reloc: plReloc, hasExplicitIdentifier, listIds };
      }
    }
    if (hasExplicitIdentifier) {
      for (const reloc of this.hooks.relocatedByVideoId.values()) {
        if (!reloc.el.isConnected) continue;
        if (!reloc.videoId.startsWith('mix:') && !reloc.videoId.startsWith('pl:')) continue;
        const seedId = this.hooks.items.get(reloc.videoId)?.card.seedVideoId;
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

  public syncNativeHoverPreviewClip(): void {
    const listEl = this.hooks.getListEl();
    if (!listEl?.isConnected || this.hooks.relocatedByVideoId.size === 0 || this.hooks.isCollapsed()) {
      this.clearNativeHoverPreviewClip(true);
      return;
    }
    const listRect = listEl.getBoundingClientRect();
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
      ? this.hooks.relocatedByElement.get(this.hoveredNativeCardEl)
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

  public clearNativeHoverPreviewClip(clearHoverCard = false): void {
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

  public dismissNativeHoverPreviewOnScroll(): void {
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
          const hoveredId = hovered ? this.hooks.relocatedByElement.get(hovered) : undefined;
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

  private startAnimatedImagePreview(
    preview: ActiveHoverPreview,
    animatedPreviewUrl?: string
  ): void {
    if (this.activePreview !== preview || !preview.thumbWrap.isConnected) {
      return;
    }
    const safePreviewUrl = sanitizeYouTubeMediaUrl(animatedPreviewUrl);
    if (!safePreviewUrl) {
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
    img.src = safePreviewUrl;
    preview.previewImgEl = img;
    preview.thumbLink.appendChild(img);
  }

  public startHoverPreview(
    videoId: string,
    thumbWrap: HTMLDivElement,
    thumbLink: HTMLAnchorElement
  ): void {
    const entry = this.hooks.items.get(videoId);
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
      const latest = this.hooks.items.get(videoId);
      this.startAnimatedImagePreview(preview, latest?.card.animatedPreviewUrl);
    }, PREVIEW_IMAGE_DELAY_MS);
  }

  public stopActivePreview(): void {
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
}
