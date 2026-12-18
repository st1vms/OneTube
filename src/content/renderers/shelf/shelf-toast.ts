import { applyContentDir, tc } from '../../../shared/i18n/content-runtime';
import { isInsideHiddenYouTubePage } from '../../selectors';
import { createContentIcon } from '../icons';
import {
  HEADER_SAFE_OFFSET_PX,
  isolateHoverEvents,
  TOAST_BACKOFF_BASE_MS,
  TOAST_BACKOFF_MAX_MS,
} from './shelf-types';

export interface ShelfToastHooks {
  orientation: 'horizontal' | 'vertical';
  getShelfEl: () => HTMLDivElement | null;
  getItemCount: () => number;
  onExpandAndScrollToShelf: () => void;
}

export class ShelfToastController {
  private readonly hooks: ShelfToastHooks;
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
    const shelfEl = this.hooks.getShelfEl();
    if (!shelfEl || !shelfEl.isConnected) return;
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

  constructor(hooks: ShelfToastHooks) {
    this.hooks = hooks;
  }

  public setAccentColor(color: string): void {
    this.lastAccentColor = color;
  }

  private isFullscreenActive(): boolean {
    return typeof document !== 'undefined' && Boolean(document.fullscreenElement);
  }

  private getShelfOffscreenDirection(): 'above' | 'below' | null {
    const shelfEl = this.hooks.getShelfEl();
    if (!shelfEl || !shelfEl.isConnected) return null;
    if (isInsideHiddenYouTubePage(shelfEl)) return null;
    const rect = shelfEl.getBoundingClientRect();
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

  public observeShelfVisibility(el: HTMLDivElement): void {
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

  public notifyNewHighlightedItem(videoId: string): void {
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
            this.hooks.getItemCount() === 0 ||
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

  public onItemRemoved(videoId: string): void {
    this.unseenOffscreenIds.delete(videoId);
    if (this.hooks.getItemCount() === 0 || this.unseenOffscreenIds.size === 0) {
      this.hideToastDom();
      this.clearReappearTimer();
    } else if (this.toastVisible) {
      this.syncToastContent();
    }
  }

  public refreshLocaleIfVisible(): void {
    if (this.toastVisible) {
      this.syncToastContent();
    }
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
      this.hooks.orientation === 'vertical'
        ? tc('shelf.jumpToUpNext')
        : tc('shelf.jumpToForYou');
    jumpBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.hooks.onExpandAndScrollToShelf();
      this.resetToastState();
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
      if (
        this.toastArrowDirection !== nextDir ||
        this.toastActionEl.textContent !== tc('shelf.view')
      ) {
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

  public resetToastState(): void {
    this.hideToastDom();
    this.clearReappearTimer();
    this.unseenOffscreenIds.clear();
    this.dismissCount = 0;
    this.cooldownUntil = 0;
    this.detachScrollWatcher();
  }

  public teardown(): void {
    this.resetToastState();
    this.shelfVisibilityObserver?.disconnect();
    this.shelfVisibilityObserver = null;
    this.observedShelfEl = null;
  }
}
