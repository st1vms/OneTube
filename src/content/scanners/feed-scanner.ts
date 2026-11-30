import { formatMatchReason } from '../../shared/match-reason';
import type {
  DiagnosticLevel,
  RuleMatch,
  SurfaceType,
  VideoCardInput,
  VideoEvaluationResult,
} from '../../shared/types';
import {
  getMatchedHighlighters,
  getReadablePillTextColor,
  hideTagTooltip,
  HighlightShelfController,
  showTagTooltip,
} from '../renderers/highlight-shelf';
import {
  mountMaskOnCard,
  removeMaskFromCard,
  type MaskOverlayVariant,
} from '../renderers/mask-overlay';
import {
  extractCardInput,
  isInsideHiddenYouTubePage,
  isSearchResultsPage,
  type ShelfMountPoint,
} from '../selectors';

interface TrackedCard {
  videoId: string;
  element: HTMLElement;
  elements: Set<HTMLElement>;
  input: VideoCardInput;
  lastEvaluatedHash: string;
  inFlightHash: string;
  inFlightAt: number;
  lastResult?: VideoEvaluationResult;
}

const IN_FLIGHT_RETRY_TIMEOUT_MS = 15000;

interface CachedCardResult {
  result: VideoEvaluationResult;
  title: string;
  channelName: string;
  evalCount: number;
}

const OWN_OVERLAY_SELECTOR =
  '.ytai-shelf, [data-ytai-role="mask-overlay"], [data-ytai-role="inline-pill"], [data-ytai-role="highlight-toast"], [data-ytai-role="tag-tooltip"]';

const ROOT_PENDING_RETRY_DELAYS_MS = [50, 100, 150, 250, 400, 700, 1200] as const;
const UNEVALUATED_RETRY_DELAYS_MS = [2000, 4500] as const;
const MAX_RECENT_RESULTS = 400;

function applyInlineHighlight(el: HTMLElement, highlighters: RuleMatch[]): void {
  if (highlighters.length === 0) return;
  const primary = highlighters[0];
  const primaryColor = primary.glowColor || '#38bdf8';
  const sig = highlighters
    .map(
      (h) =>
        `${h.ruleId}|${h.glowColor || '#38bdf8'}|${Math.round(h.score * 100)}|${h.ruleName}|${h.matchSource ?? ''}|${h.matchedExcerpt ?? ''}|${h.matchDetail ?? ''}`
    )
    .join(';');

  if (el.getAttribute('data-ytai-inline-highlight') !== 'true') {
    el.setAttribute('data-ytai-inline-highlight', 'true');
  }
  if (el.style.getPropertyValue('--ytai-glow-color') !== primaryColor) {
    el.style.setProperty('--ytai-glow-color', primaryColor);
  }

  const existingWrap = el.querySelector<HTMLDivElement>(':scope > [data-ytai-role="inline-pill"]');
  if (existingWrap && existingWrap.dataset.ytaiPillSig === sig) {
    return;
  }

  const wrap = existingWrap ?? document.createElement('div');
  wrap.className = 'ytai-inline-pills';
  wrap.setAttribute('data-ytai-role', 'inline-pill');
  wrap.dataset.ytaiPillSig = sig;
  wrap.replaceChildren();

  for (const h of highlighters) {
    const pillColor = h.glowColor || '#38bdf8';
    const reason = formatMatchReason(h);
    const pill = document.createElement('span');
    pill.className = 'ytai-inline-pill';
    pill.setAttribute('data-ytai-rule-id', h.ruleId);
    if (h.matchSource) {
      pill.setAttribute('data-ytai-match-source', h.matchSource);
    }
    pill.setAttribute('data-ytai-match-reason', reason.summary);
    pill.setAttribute('aria-label', reason.summary);
    pill.style.backgroundColor = pillColor;
    pill.style.color = getReadablePillTextColor(pillColor);
    pill.textContent = `${Math.round(h.score * 100)}% · ${h.ruleName}`;
    pill.addEventListener('mouseenter', () => showTagTooltip(pill, h));
    pill.addEventListener('mouseleave', () => hideTagTooltip(pill));
    wrap.appendChild(pill);
  }

  if (!existingWrap) {
    el.appendChild(wrap);
  }
}

function removeInlineHighlight(el: HTMLElement): void {
  if (el.hasAttribute('data-ytai-inline-highlight')) {
    el.removeAttribute('data-ytai-inline-highlight');
    el.style.removeProperty('--ytai-glow-color');
  }
  const pill = el.querySelector(':scope > [data-ytai-role="inline-pill"]');
  if (pill) {
    pill.remove();
  }
}

export class CardSurfaceScanner {
  private readonly surface: Extract<SurfaceType, 'feed' | 'sidebar'>;
  private readonly cardSelector: string;
  private readonly scanRootResolver: () => ParentNode | null;
  private readonly deduplicateOriginal: () => boolean;
  private readonly shelf: HighlightShelfController;
  private readonly onRequestEvaluate: (videos: VideoCardInput[]) => void;
  private readonly onDiagnostic?: (
    level: DiagnosticLevel,
    event: string,
    message: string,
    data?: Record<string, unknown>
  ) => void;
  private lastScanMissingRootLogged = false;

  private readonly trackedByVideoId = new Map<string, TrackedCard>();
  private readonly elementToVideoId = new WeakMap<HTMLElement, string>();
  private readonly revealedFeedMasks = new Set<string>();
  private readonly recentResultsByKey = new Map<string, CachedCardResult>();
  private readonly visibleElements = new WeakSet<Element>();

  private mutationObserver: MutationObserver | null = null;
  private intersectionObserver: IntersectionObserver | null = null;
  private scanTimer: number | null = null;
  private rootRetryTimer: number | null = null;
  private rootRetryAttempt = 0;
  private retryTimer: number | null = null;
  private retryAttempt = 0;
  private active = false;
  private ruleSetHash = '';
  private masterEnabled = true;
  private readonly onScroll = () => {
    this.scheduleScan(200);
  };

  constructor(options: {
    surface: Extract<SurfaceType, 'feed' | 'sidebar'>;
    cardSelector: string;
    scanRootResolver?: () => ParentNode | null;
    mountResolver: () => HTMLElement | ShelfMountPoint | null;
    deduplicateOriginal?: () => boolean;
    maxShelfItems?: () => number;
    onRequestEvaluate: (videos: VideoCardInput[]) => void;
    onDiagnostic?: (
      level: DiagnosticLevel,
      event: string,
      message: string,
      data?: Record<string, unknown>
    ) => void;
  }) {
    this.surface = options.surface;
    this.cardSelector = options.cardSelector;
    this.scanRootResolver = options.scanRootResolver ?? (() => document);
    this.deduplicateOriginal = options.deduplicateOriginal ?? (() => true);
    this.onRequestEvaluate = options.onRequestEvaluate;
    this.onDiagnostic = options.onDiagnostic;
    this.shelf = new HighlightShelfController({
      orientation: options.surface === 'sidebar' ? 'vertical' : 'horizontal',
      mountResolver: options.mountResolver,
      deduplicateOriginal: this.deduplicateOriginal,
      maxDisplayedItems: options.maxShelfItems,
    });
  }

  public start(ruleSetHash: string, masterEnabled: boolean): void {
    this.stop();
    this.active = true;
    this.ruleSetHash = ruleSetHash;
    this.masterEnabled = masterEnabled;

    if (typeof IntersectionObserver !== 'undefined') {
      this.intersectionObserver = new IntersectionObserver(
        (entries) => {
          let needsViewportScan = false;
          for (const entry of entries) {
            if (entry.isIntersecting) {
              this.visibleElements.add(entry.target);
              if (entry.target instanceof HTMLElement) {
                const vid = this.elementToVideoId.get(entry.target);
                const rec = vid ? this.trackedByVideoId.get(vid) : undefined;
                if (!vid || !rec || (!rec.lastResult && rec.input.priority > 2)) {
                  needsViewportScan = true;
                }
              }
            } else {
              this.visibleElements.delete(entry.target);
            }
          }
          if (needsViewportScan) {
            this.scheduleScan(80);
          }
        },
        { rootMargin: '250px' }
      );
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('scroll', this.onScroll, { capture: true, passive: true });
    }

    this.mutationObserver = new MutationObserver((mutations) => {
      // Ignore mutations caused by our own mask overlays, inline pills, or Highlighted Shelf
      const hasExternalMutation = mutations.some((m) => {
        const targetEl = m.target instanceof Element ? m.target : m.target.parentElement;
        if (!targetEl) return false;
        if (targetEl.closest(OWN_OVERLAY_SELECTOR)) return false;
        if (m.type === 'childList') {
          const touched = [...m.addedNodes, ...m.removedNodes];
          if (
            touched.length > 0 &&
            touched.every(
              (n) =>
                n instanceof Element &&
                (n.matches(OWN_OVERLAY_SELECTOR) || Boolean(n.closest(OWN_OVERLAY_SELECTOR)))
            )
          ) {
            return false;
          }
        }
        return true;
      });
      if (hasExternalMutation) {
        this.scheduleScan();
      }
    });
    this.mutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['href', 'title', 'src', 'hidden', 'role', 'data-ytai-music'],
    });
    // Also observe inline `style` visibility toggles directly on YouTube top-level page shells
    // (`subtree: false` keeps zero noise from video players while catching display:none swaps at 0ms!)
    for (const pageEl of document.querySelectorAll('ytd-search, ytd-browse, ytd-watch-flexy')) {
      this.mutationObserver.observe(pageEl, {
        attributes: true,
        attributeFilter: ['hidden', 'style', 'role'],
      });
    }

    this.scanNow();
    this.scheduleUnevaluatedRetry(true);
  }

  /**
   * Called after YouTube SPA navigation finishes (`yt-navigate-finish` / `yt-page-data-updated`)
   * or when a tab returns from visibility/BFCache so cards revealed after `popstate` are scanned immediately.
   */
  public refresh(): void {
    if (!this.active || !this.masterEnabled) return;
    this.scanNow();
    if (this.hasPendingOrMissingCards()) {
      this.scheduleUnevaluatedRetry(true);
    }
  }

  private clearRootRetryTimer(): void {
    if (this.rootRetryTimer !== null) {
      window.clearTimeout(this.rootRetryTimer);
      this.rootRetryTimer = null;
    }
    this.rootRetryAttempt = 0;
  }

  private scheduleRootDiscoveryRetry(resetAttempts = false): void {
    if (!this.active || !this.masterEnabled) return;
    if (resetAttempts) {
      this.clearRootRetryTimer();
    }
    if (this.rootRetryTimer !== null) return;
    if (this.rootRetryAttempt >= ROOT_PENDING_RETRY_DELAYS_MS.length) return;
    const delayMs = ROOT_PENDING_RETRY_DELAYS_MS[this.rootRetryAttempt];
    this.rootRetryTimer = window.setTimeout(() => {
      this.rootRetryTimer = null;
      if (!this.active || !this.masterEnabled) return;
      this.rootRetryAttempt++;
      if (this.trackedByVideoId.size > 0) {
        this.clearRootRetryTimer();
        return;
      }
      this.scanNow();
      if (this.trackedByVideoId.size === 0) {
        this.scheduleRootDiscoveryRetry(false);
      } else {
        this.clearRootRetryTimer();
        this.scheduleUnevaluatedRetry(true);
      }
    }, delayMs);
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.retryAttempt = 0;
  }

  private clearAllRetryTimers(): void {
    this.clearRootRetryTimer();
    this.clearRetryTimer();
  }

  private hasPendingOrMissingCards(): boolean {
    if (this.trackedByVideoId.size === 0) return true;
    for (const rec of this.trackedByVideoId.values()) {
      if (rec.lastResult !== undefined) continue;
      for (const el of rec.elements) {
        if (el.isConnected && !isInsideHiddenYouTubePage(el)) {
          return true;
        }
      }
    }
    return false;
  }

  private scheduleUnevaluatedRetry(resetAttempts = false): void {
    if (!this.active || !this.masterEnabled) return;
    if (resetAttempts) {
      this.clearRetryTimer();
    }
    if (this.retryTimer !== null) return;
    if (this.retryAttempt >= UNEVALUATED_RETRY_DELAYS_MS.length) return;
    const delayMs = UNEVALUATED_RETRY_DELAYS_MS[this.retryAttempt];
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      if (!this.active || !this.masterEnabled) return;
      this.retryAttempt++;
      if (!this.hasPendingOrMissingCards()) {
        return;
      }
      this.onDiagnostic?.(
        'debug',
        'unevaluated_retry_sweep',
        `Retrying scan for unevaluated ${this.surface} cards (attempt ${this.retryAttempt})`,
        {
          surface: this.surface,
          trackedTotal: this.trackedByVideoId.size,
        }
      );
      this.scanNow(true);
      if (this.hasPendingOrMissingCards()) {
        this.scheduleUnevaluatedRetry(false);
      }
    }, delayMs);
  }

  public stop(): void {
    this.active = false;
    if (this.scanTimer !== null) {
      window.clearTimeout(this.scanTimer);
      this.scanTimer = null;
    }
    this.clearAllRetryTimers();
    if (typeof window !== 'undefined') {
      window.removeEventListener('scroll', this.onScroll, { capture: true });
    }
    this.mutationObserver?.disconnect();
    this.mutationObserver = null;
    this.intersectionObserver?.disconnect();
    this.intersectionObserver = null;

    for (const rec of this.trackedByVideoId.values()) {
      for (const el of rec.elements) {
        removeMaskFromCard(el);
        removeInlineHighlight(el);
        el.removeAttribute('data-ytai-deduped');
      }
    }
    this.trackedByVideoId.clear();
    // Preserve `revealedFeedMasks` (keyed by videoId:ruleId) across SPA route changes so
    // revealed videos stay revealed if the user navigates away and scrolls back to them.
    this.shelf.clear();
  }

  public onRulesOrSettingsUpdated(ruleSetHash: string, masterEnabled: boolean): void {
    this.ruleSetHash = ruleSetHash;
    this.masterEnabled = masterEnabled;
    this.recentResultsByKey.clear();
    if (!this.active) return;

    if (!masterEnabled) {
      this.clearAllRetryTimers();
      for (const rec of this.trackedByVideoId.values()) {
        for (const el of rec.elements) {
          removeMaskFromCard(el);
          removeInlineHighlight(el);
        }
      }
      this.shelf.clear();
      return;
    }

    // Reset cached evaluation results & prune detached cards so threshold/rule changes apply cleanly
    for (const [videoId, rec] of this.trackedByVideoId) {
      rec.lastEvaluatedHash = '';
      rec.inFlightHash = '';
      rec.inFlightAt = 0;
      rec.lastResult = undefined;
      for (const el of [...rec.elements]) {
        if (!el.isConnected) rec.elements.delete(el);
      }
      if (rec.elements.size === 0) {
        this.shelf.removeVideo(videoId);
        this.trackedByVideoId.delete(videoId);
      } else if (!rec.element.isConnected) {
        rec.element = rec.elements.values().next().value!;
      }
    }
    this.scanNow();
    this.scheduleUnevaluatedRetry(true);
  }

  private resolveMaskVariant(el: HTMLElement): MaskOverlayVariant {
    const tag = el.tagName.toUpperCase();
    if (
      this.surface === 'sidebar' ||
      tag === 'YTD-COMPACT-VIDEO-RENDERER' ||
      tag === 'YTD-COMPACT-RADIO-RENDERER' ||
      tag === 'YTD-COMPACT-PLAYLIST-RENDERER' ||
      tag === 'YTD-WATCH-CARD-COMPACT-VIDEO-RENDERER'
    ) {
      return 'compact';
    }
    if (
      tag === 'YTD-VIDEO-RENDERER' ||
      tag === 'YTD-RADIO-RENDERER' ||
      tag === 'YTD-PLAYLIST-RENDERER' ||
      (isSearchResultsPage() &&
        tag === 'YT-LOCKUP-VIEW-MODEL' &&
        !el.closest('grid-shelf-view-model, ytd-reel-shelf-renderer'))
    ) {
      return 'search-row';
    }
    if (tag === 'YTM-SHORTS-LOCKUP-VIEW-MODEL' || tag === 'YTD-REEL-ITEM-RENDERER') {
      return 'shorts-card';
    }
    return 'feed';
  }

  public applyEvaluationResult(result: VideoEvaluationResult, fromLocalCache = false): void {
    if (!this.active || result.surface !== this.surface) return;
    if (!this.masterEnabled) return;
    // Ignore stale in-flight or pre-boot empty-hash results from a previous ruleset
    if (this.ruleSetHash && result.ruleSetHash !== this.ruleSetHash) return;

    const rec = this.trackedByVideoId.get(result.videoId);
    if (!rec) return;

    const connectedEls: HTMLElement[] = [];
    for (const el of [...rec.elements]) {
      if (el.isConnected && !isInsideHiddenYouTubePage(el)) {
        connectedEls.push(el);
      } else {
        rec.elements.delete(el);
      }
    }
    if (connectedEls.length === 0) return;
    if (!rec.element.isConnected || isInsideHiddenYouTubePage(rec.element)) {
      rec.element = connectedEls[0];
    }

    const prevResult = rec.lastResult;
    const prevHadPass2Filter = Boolean(
      prevResult &&
        prevResult.ruleSetHash === result.ruleSetHash &&
        prevResult.topFilter &&
        (prevResult.topFilter.modality === 'visual_thumbnail' ||
          prevResult.topFilter.modality === 'description_tags')
    );
    let effectiveResult = result;
    if (prevHadPass2Filter && prevResult?.topFilter && !result.topFilter) {
      // Preserve an already-confirmed Pass 2 (description/tags or thumbnail) filter match when a
      // Pass 1 re-evaluation arrives under the same ruleSetHash, preventing hidden cards from
      // briefly flashing visible until Pass 2 re-runs.
      const prevFilters = prevResult.allMatches.filter((m) => m.ruleType === 'filter');
      effectiveResult = {
        ...result,
        topFilter: prevResult.topFilter,
        allMatches: [
          ...result.allMatches,
          ...(prevFilters.length > 0 ? prevFilters : [prevResult.topFilter]),
        ],
      };
    }

    rec.lastResult = effectiveResult;
    rec.lastEvaluatedHash = effectiveResult.ruleSetHash;
    rec.inFlightAt = 0;

    // Cache evaluated result for this ruleSetHash so Back/Forward navigation restores masks &
    // Highlighted Shelf synchronously at 0ms without waiting on a full worker round-trip!
    if (!fromLocalCache && effectiveResult.ruleSetHash) {
      const cacheKey = `${effectiveResult.ruleSetHash}:${effectiveResult.videoId}`;
      const prevCached = this.recentResultsByKey.get(cacheKey);
      if (this.recentResultsByKey.size >= MAX_RECENT_RESULTS && !prevCached) {
        const oldestKey = this.recentResultsByKey.keys().next().value;
        if (oldestKey) this.recentResultsByKey.delete(oldestKey);
      }
      this.recentResultsByKey.set(cacheKey, {
        result: effectiveResult,
        title: rec.input.title,
        channelName: rec.input.channelName,
        evalCount: (prevCached?.evalCount ?? 0) + 1,
      });
    }

    const allFilters = effectiveResult.allMatches.filter((m) => m.ruleType === 'filter');
    const activeFilters =
      allFilters.length > 0
        ? allFilters
        : effectiveResult.topFilter
          ? [effectiveResult.topFilter]
          : [];
    const unrevealedFilters = activeFilters.filter(
      (f) => !this.revealedFeedMasks.has(`${effectiveResult.videoId}:${f.ruleId}`)
    );

    const shouldDedup = this.deduplicateOriginal();

    // 1. Highlighted video -> goes into dedicated Highlighted Shelf.
    //    On Home/Subs/Sidebar, original slot is deduplicated via attribute.
    //    On Search Results (/results), original search rows & Shorts shelves stay intact
    //    with zero-layout-shift inline glow (or filter mask on conflict) to prevent empty
    //    Shorts shelves and runaway infinite-scroll pagination!
    if (effectiveResult.topHighlighter) {
      const matchedHighlighters = getMatchedHighlighters(effectiveResult);
      this.shelf.upsertHighlighted(rec.input, effectiveResult, rec.element, connectedEls);

      if (shouldDedup) {
        for (const el of connectedEls) {
          removeMaskFromCard(el);
          removeInlineHighlight(el);
        }
      } else if (effectiveResult.topFilter && unrevealedFilters.length > 0) {
        const primaryFilter = unrevealedFilters[0];
        for (const el of connectedEls) {
          removeInlineHighlight(el);
          mountMaskOnCard(el, {
            match: primaryFilter,
            allFilterMatches: unrevealedFilters,
            variant: this.resolveMaskVariant(el),
            buttonLabel: 'Reveal anyway',
            onReveal: () => {
              for (const f of activeFilters) {
                this.revealedFeedMasks.add(`${effectiveResult.videoId}:${f.ruleId}`);
              }
              this.shelf.markRevealed(effectiveResult.videoId);
              for (const targetEl of rec.elements) {
                if (!targetEl.isConnected) continue;
                removeMaskFromCard(targetEl);
                if (matchedHighlighters.length > 0) {
                  applyInlineHighlight(targetEl, matchedHighlighters);
                }
              }
            },
          });
        }
      } else {
        for (const el of connectedEls) {
          removeMaskFromCard(el);
          applyInlineHighlight(el, matchedHighlighters);
        }
      }
      return;
    }

    // Not highlighted -> ensure it is removed from shelf & inline highlight cleared
    this.shelf.removeVideo(effectiveResult.videoId);
    for (const el of connectedEls) {
      removeInlineHighlight(el);
    }

    // 2. Filter only -> mask in place unless every matching filter rule was already revealed
    if (effectiveResult.topFilter && unrevealedFilters.length > 0) {
      const primaryFilter = unrevealedFilters[0];
      for (const el of connectedEls) {
        mountMaskOnCard(el, {
          match: primaryFilter,
          allFilterMatches: unrevealedFilters,
          variant: this.resolveMaskVariant(el),
          buttonLabel: 'Reveal anyway',
          onReveal: () => {
            for (const f of activeFilters) {
              this.revealedFeedMasks.add(`${effectiveResult.videoId}:${f.ruleId}`);
            }
            for (const targetEl of rec.elements) {
              if (targetEl.isConnected) removeMaskFromCard(targetEl);
            }
          },
        });
      }
      return;
    }

    // 3. Clean video -> remove any stale overlay
    for (const el of connectedEls) {
      removeMaskFromCard(el);
    }
  }

  private isElementNearViewport(el: HTMLElement): boolean {
    if (this.visibleElements.has(el)) return true;
    if (typeof window === 'undefined' || typeof el.getBoundingClientRect !== 'function') {
      return false;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return false;
    const vh = window.innerHeight || document.documentElement.clientHeight || 0;
    if (vh <= 0) return false;
    return rect.bottom >= -250 && rect.top <= vh + 250;
  }

  private scheduleScan(customDelayMs?: number): void {
    if (!this.active) return;
    if (this.scanTimer !== null) return;
    // React near-instantly (25ms) when a newly navigated page hasn't discovered any cards yet
    const delayMs = customDelayMs ?? (this.trackedByVideoId.size === 0 ? 25 : 180);
    this.scanTimer = window.setTimeout(() => {
      this.scanTimer = null;
      this.scanNow();
    }, delayMs);
  }

  public scanNow(isRetrySweep = false): void {
    if (!this.active || !this.masterEnabled) return;

    const scanRoot = this.scanRootResolver();
    if (!scanRoot) {
      if (!this.lastScanMissingRootLogged) {
        this.lastScanMissingRootLogged = true;
        this.onDiagnostic?.('debug', 'scan_root_pending', `Scan root not visible yet for ${this.surface}`, {
          surface: this.surface,
          pathname: typeof window !== 'undefined' ? window.location.pathname : '',
        });
      }
      this.scheduleRootDiscoveryRetry(false);
      return;
    }
    this.lastScanMissingRootLogged = false;

    // Prune tracked cards detached or hidden by in-place YouTube filter chips (e.g. Video/Shorts)
    for (const [vid, rec] of [...this.trackedByVideoId]) {
      for (const prevEl of [...rec.elements]) {
        if (!prevEl.isConnected || isInsideHiddenYouTubePage(prevEl)) {
          rec.elements.delete(prevEl);
        }
      }
      if (rec.elements.size === 0) {
        this.shelf.removeVideo(vid);
        this.trackedByVideoId.delete(vid);
      } else if (!rec.element.isConnected || isInsideHiddenYouTubePage(rec.element)) {
        rec.element = rec.elements.values().next().value!;
      }
    }

    if (this.shelf.getSortedEntries().length > 0) {
      this.shelf.ensureVisiblyMounted();
    }

    const elements = scanRoot.querySelectorAll<HTMLElement>(this.cardSelector);
    const toEvaluate: VideoCardInput[] = [];
    const seenInThisScan = new Set<string>();
    const activeDispatchHash = this.ruleSetHash || '__boot__';
    const now = Date.now();
    let newlyDiscoveredOrHydrated = false;

    for (const el of elements) {
      if (el.closest('.ytai-shelf')) continue;
      if (isInsideHiddenYouTubePage(el)) continue;
      // Avoid nested card matching (e.g., yt-lockup inside ytd-rich-item-renderer)
      if (el.parentElement?.closest(this.cardSelector)) continue;

      this.intersectionObserver?.observe(el);
      const priority = this.isElementNearViewport(el) ? 2 : 3;
      const input = extractCardInput(el, this.surface, priority);
      if (!input) {
        continue;
      }

      // Handle SPA DOM node recycling: if this element previously held a different videoId
      const prevIdOnElement = this.elementToVideoId.get(el);
      if (prevIdOnElement && prevIdOnElement !== input.videoId) {
        removeMaskFromCard(el);
        removeInlineHighlight(el);
        el.removeAttribute('data-ytai-deduped');
        const prevRec = this.trackedByVideoId.get(prevIdOnElement);
        if (prevRec) {
          prevRec.elements.delete(el);
          if (prevRec.elements.size === 0) {
            this.shelf.removeVideo(prevIdOnElement);
            this.trackedByVideoId.delete(prevIdOnElement);
          } else if (prevRec.element === el) {
            prevRec.element = prevRec.elements.values().next().value!;
          }
        }
      }
      this.elementToVideoId.set(el, input.videoId);

      const existing = this.trackedByVideoId.get(input.videoId);
      let targetRec: TrackedCard;
      if (existing) {
        targetRec = existing;
        const isDuplicateCopy = existing.elements.has(el)
          ? el !== existing.element
          : existing.element.isConnected && !isInsideHiddenYouTubePage(existing.element);

        existing.elements.add(el);

        if (isDuplicateCopy) {
          // Another DOM copy of the same videoId (common on /results across shelves):
          // apply existing result directly without overwriting primary metadata or re-evaluating!
          if (existing.lastEvaluatedHash === this.ruleSetHash && existing.lastResult) {
            this.applyEvaluationResult(existing.lastResult, true);
          }
          continue;
        }

        const hydratedOrChanged =
          existing.input.title !== input.title ||
          existing.input.channelName !== input.channelName ||
          existing.input.snippet !== input.snippet ||
          existing.input.seedVideoId !== input.seedVideoId ||
          (existing.input.category ?? '') !== (input.category ?? '') ||
          (!existing.input.thumbnailUrl && Boolean(input.thumbnailUrl)) ||
          (existing.input.tags?.join('|') ?? '') !== (input.tags?.join('|') ?? '');

        const promotedToViewport = !existing.lastResult && input.priority < existing.input.priority;

        existing.element = el;
        existing.input = input;

        if (hydratedOrChanged) {
          existing.lastEvaluatedHash = '';
          existing.inFlightHash = '';
          existing.inFlightAt = 0;
          newlyDiscoveredOrHydrated = true;
        } else if (existing.lastEvaluatedHash === this.ruleSetHash && existing.lastResult) {
          // Re-apply in case Polymer re-rendered the DOM element
          this.applyEvaluationResult(existing.lastResult, true);
          continue;
        } else if (
          !isRetrySweep &&
          !promotedToViewport &&
          existing.inFlightHash === activeDispatchHash &&
          now - existing.inFlightAt < IN_FLIGHT_RETRY_TIMEOUT_MS
        ) {
          // Already dispatched & awaiting worker result — never flood duplicate jobs on scroll mutations!
          continue;
        }
      } else {
        newlyDiscoveredOrHydrated = true;
        targetRec = {
          videoId: input.videoId,
          element: el,
          elements: new Set([el]),
          input,
          lastEvaluatedHash: '',
          inFlightHash: '',
          inFlightAt: 0,
        };
        this.trackedByVideoId.set(input.videoId, targetRec);

        // Instant 0ms Back/Forward restoration: if we already evaluated this exact card under
        // the current ruleSetHash, re-apply its masks & shelf entry synchronously right now!
        if (this.ruleSetHash) {
          const cached = this.recentResultsByKey.get(`${this.ruleSetHash}:${input.videoId}`);
          if (
            cached &&
            cached.title === input.title &&
            cached.channelName === input.channelName &&
            cached.result.ruleSetHash === this.ruleSetHash
          ) {
            this.applyEvaluationResult(cached.result, true);
            if (cached.result.topFilter || cached.result.topHighlighter || cached.evalCount >= 2) {
              continue;
            }
          }
        }
      }

      if (!seenInThisScan.has(input.videoId)) {
        seenInThisScan.add(input.videoId);
        targetRec.inFlightHash = activeDispatchHash;
        targetRec.inFlightAt = now;
        toEvaluate.push(input);
      }
    }

    if (this.trackedByVideoId.size === 0) {
      this.scheduleRootDiscoveryRetry(false);
    } else {
      this.clearRootRetryTimer();
    }

    if (!isRetrySweep && newlyDiscoveredOrHydrated && this.hasPendingOrMissingCards()) {
      this.scheduleUnevaluatedRetry(true);
    }

    if (toEvaluate.length > 0) {
      // Evaluate cards currently inside the user's viewport before off-screen cards
      toEvaluate.sort((a, b) => a.priority - b.priority);
      this.onDiagnostic?.('debug', 'cards_queued_for_eval', `Queued ${toEvaluate.length} card(s) on ${this.surface}`, {
        surface: this.surface,
        pathname: typeof window !== 'undefined' ? window.location.pathname : '',
        scanRootTag: scanRoot instanceof Element ? scanRoot.tagName : 'DOCUMENT',
        domElementsFound: elements.length,
        queuedCount: toEvaluate.length,
        trackedTotal: this.trackedByVideoId.size,
        shelfItems: this.shelf.getSortedEntries().length,
      });
      this.onRequestEvaluate(toEvaluate);
    }
  }
}
