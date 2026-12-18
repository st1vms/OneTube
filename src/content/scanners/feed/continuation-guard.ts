import { createContentIcon } from '../../renderers/icons';
import {
  isInsideHiddenYouTubePage,
  isSearchResultsPage,
  isYouTubeShortCardElement,
} from '../../selectors';
import { OWN_OVERLAY_SELECTOR } from './card-visibility';
import type { FeedSurface } from './feed-types';

export class SearchContinuationGuard {
  private readonly surface: FeedSurface;
  private readonly cardSelector: string;
  private readonly getRelocatedCount: () => number;

  private readonly staleContinuationEls = new Set<HTMLElement>();
  private searchLoadMoreRequested = false;
  private searchLastScrollY: number | null = null;
  private searchPausedContinuationEl: HTMLElement | null = null;
  private searchLoadMoreWrapEl: HTMLDivElement | null = null;

  constructor(options: {
    surface: FeedSurface;
    cardSelector: string;
    getRelocatedCount: () => number;
  }) {
    this.surface = options.surface;
    this.cardSelector = options.cardSelector;
    this.getRelocatedCount = options.getRelocatedCount;
  }

  public trackScrollPosition(): void {
    if (
      typeof window !== 'undefined' &&
      this.searchLastScrollY !== null &&
      Math.abs(window.scrollY - this.searchLastScrollY) >= 120
    ) {
      this.searchLastScrollY = window.scrollY;
    }
  }

  public clearStaleContinuationSpinners(): void {
    for (const el of this.staleContinuationEls) {
      el.removeAttribute('data-ytai-stale-continuation');
    }
    this.staleContinuationEls.clear();
  }

  private syncStaleContinuationSpinners(scanRoot: ParentNode): void {
    for (const el of [...this.staleContinuationEls]) {
      if (!el.isConnected) {
        this.staleContinuationEls.delete(el);
      }
    }
    for (const cont of scanRoot.querySelectorAll<HTMLElement>('ytd-continuation-item-renderer')) {
      if (isInsideHiddenYouTubePage(cont)) continue;
      let isStale = false;
      let sib = cont.nextElementSibling;
      while (sib) {
        if (
          !sib.matches(OWN_OVERLAY_SELECTOR) &&
          (sib.matches('ytd-continuation-item-renderer') ||
            sib.matches(this.cardSelector) ||
            Boolean(sib.querySelector(this.cardSelector)))
        ) {
          isStale = true;
          break;
        }
        sib = sib.nextElementSibling;
      }
      if (!isStale) {
        const section = cont.closest('ytd-item-section-renderer');
        let secSib = section?.nextElementSibling ?? null;
        while (secSib) {
          if (
            !secSib.matches(OWN_OVERLAY_SELECTOR) &&
            Boolean(
              secSib.querySelector(`ytd-continuation-item-renderer, ${this.cardSelector}`)
            )
          ) {
            isStale = true;
            break;
          }
          secSib = secSib.nextElementSibling;
        }
      }
      if (isStale) {
        if (cont.getAttribute('data-ytai-stale-continuation') !== 'true') {
          cont.setAttribute('data-ytai-stale-continuation', 'true');
        }
        this.staleContinuationEls.add(cont);
      } else {
        if (cont.hasAttribute('data-ytai-stale-continuation')) {
          cont.removeAttribute('data-ytai-stale-continuation');
        }
        this.staleContinuationEls.delete(cont);
      }
    }
  }

  public clear(resetRequested = true): void {
    if (this.searchPausedContinuationEl) {
      this.searchPausedContinuationEl.removeAttribute('data-ytai-continuation-paused');
      this.searchPausedContinuationEl = null;
    }
    if (this.searchLoadMoreWrapEl) {
      this.searchLoadMoreWrapEl.remove();
      this.searchLoadMoreWrapEl = null;
    }
    if (resetRequested) {
      this.searchLoadMoreRequested = false;
      this.searchLastScrollY = null;
    }
  }

  public sync(scanRoot: ParentNode, newlyDiscoveredCount: number): void {
    this.syncStaleContinuationSpinners(scanRoot);
    const isSearchFeed = this.surface === 'feed' && isSearchResultsPage();
    const isWatchSidebar = this.surface === 'sidebar';
    if ((!isSearchFeed && !isWatchSidebar) || this.getRelocatedCount() < 3) {
      this.clear(true);
      return;
    }

    const liveContinuations = [
      ...scanRoot.querySelectorAll<HTMLElement>('ytd-continuation-item-renderer'),
    ].filter(
      (el) =>
        !isInsideHiddenYouTubePage(el) &&
        el.getAttribute('data-ytai-stale-continuation') !== 'true'
    );
    const continuationEl = liveContinuations[liveContinuations.length - 1] ?? null;
    if (!continuationEl) {
      this.clear(true);
      return;
    }

    if (this.searchLoadMoreRequested && newlyDiscoveredCount > 0) {
      this.searchLoadMoreRequested = false;
    }
    if (this.searchLoadMoreRequested) {
      this.clear(false);
      return;
    }

    const contentsEl = isSearchFeed
      ? scanRoot.querySelector<HTMLElement>('ytd-section-list-renderer > #contents')
      : (scanRoot.querySelector<HTMLElement>(
          'ytd-watch-next-secondary-results-renderer > #items, #related #items, ytd-watch-next-secondary-results-renderer > #contents'
        ) ?? (scanRoot instanceof HTMLElement ? scanRoot : null));
    let remainingRegularCards = 0;
    if (contentsEl) {
      for (const c of contentsEl.querySelectorAll<HTMLElement>(this.cardSelector)) {
        if (c.closest('.ytai-shelf')) continue;
        if (c.parentElement?.closest(this.cardSelector)) continue;
        if (c.getAttribute('data-ytai-deduped') === 'true') continue;
        if (c.getAttribute('data-ytai-relocated') === 'true') continue;
        if (isInsideHiddenYouTubePage(c)) continue;
        if (isYouTubeShortCardElement(c)) continue;
        remainingRegularCards++;
      }
    }

    const minRemaining = isWatchSidebar ? 5 : 4;
    if (remainingRegularCards >= minRemaining) {
      this.clear(true);
      return;
    }

    if (
      this.searchPausedContinuationEl === continuationEl &&
      this.searchLoadMoreWrapEl?.isConnected
    ) {
      return;
    }

    const rect = continuationEl.getBoundingClientRect();
    const isMeasurable = rect.width > 0 || rect.height > 0;
    const vh =
      (typeof window !== 'undefined'
        ? window.innerHeight || document.documentElement.clientHeight
        : 0) || 900;
    const nearViewport = rect.top <= vh + 250;
    const scrollY = typeof window !== 'undefined' ? window.scrollY || 0 : 0;
    const unscrolledNearTop =
      scrollY <= 160 ||
      (this.searchLastScrollY !== null && Math.abs(scrollY - this.searchLastScrollY) < 120);

    if (!isMeasurable || !nearViewport || !unscrolledNearTop) {
      return;
    }

    this.clear(false);
    this.searchLastScrollY = scrollY;
    continuationEl.setAttribute('data-ytai-continuation-paused', 'true');
    this.searchPausedContinuationEl = continuationEl;

    const wrap = document.createElement('div');
    wrap.className = 'ytai-search-load-more-wrap';
    wrap.setAttribute('data-ytai-role', 'search-load-more');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ytai-btn ytai-search-load-more';
    const label = document.createElement('span');
    label.textContent = isWatchSidebar ? 'Load more Up Next' : 'Load more search results';
    btn.append(createContentIcon('chevron-down', 13), label);
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.searchLoadMoreRequested = true;
      this.searchLastScrollY = typeof window !== 'undefined' ? window.scrollY || 0 : 0;
      this.clear(false);
    });
    wrap.appendChild(btn);
    continuationEl.parentNode?.insertBefore(wrap, continuationEl);
    this.searchLoadMoreWrapEl = wrap;
  }
}
