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
  lastResult?: VideoEvaluationResult;
}

const OWN_OVERLAY_SELECTOR =
  '.ytai-shelf, [data-ytai-role="mask-overlay"], [data-ytai-role="inline-pill"], [data-ytai-role="highlight-toast"], [data-ytai-role="tag-tooltip"]';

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
  private readonly visibleElements = new WeakSet<Element>();

  private mutationObserver: MutationObserver | null = null;
  private intersectionObserver: IntersectionObserver | null = null;
  private scanTimer: number | null = null;
  private active = false;
  private ruleSetHash = '';
  private masterEnabled = true;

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
          for (const entry of entries) {
            if (entry.isIntersecting) {
              this.visibleElements.add(entry.target);
            } else {
              this.visibleElements.delete(entry.target);
            }
          }
        },
        { rootMargin: '250px' }
      );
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
      attributes: true,
      attributeFilter: ['href', 'title', 'hidden'],
    });

    this.scanNow();
  }

  public stop(): void {
    this.active = false;
    if (this.scanTimer !== null) {
      window.clearTimeout(this.scanTimer);
      this.scanTimer = null;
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
    if (!this.active) return;

    if (!masterEnabled) {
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

  public applyEvaluationResult(result: VideoEvaluationResult): void {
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

    rec.lastResult = result;
    rec.lastEvaluatedHash = result.ruleSetHash;

    const allFilters = result.allMatches.filter((m) => m.ruleType === 'filter');
    const activeFilters =
      allFilters.length > 0 ? allFilters : result.topFilter ? [result.topFilter] : [];
    const unrevealedFilters = activeFilters.filter(
      (f) => !this.revealedFeedMasks.has(`${result.videoId}:${f.ruleId}`)
    );

    const shouldDedup = this.deduplicateOriginal();

    // 1. Highlighted video -> goes into dedicated Highlighted Shelf.
    //    On Home/Subs/Sidebar, original slot is deduplicated via attribute.
    //    On Search Results (/results), original search rows & Shorts shelves stay intact
    //    with zero-layout-shift inline glow (or filter mask on conflict) to prevent empty
    //    Shorts shelves and runaway infinite-scroll pagination!
    if (result.topHighlighter) {
      const matchedHighlighters = getMatchedHighlighters(result);
      this.shelf.upsertHighlighted(rec.input, result, rec.element, connectedEls);

      if (shouldDedup) {
        for (const el of connectedEls) {
          removeMaskFromCard(el);
          removeInlineHighlight(el);
        }
      } else if (result.topFilter && unrevealedFilters.length > 0) {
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
                this.revealedFeedMasks.add(`${result.videoId}:${f.ruleId}`);
              }
              this.shelf.markRevealed(result.videoId);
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
    this.shelf.removeVideo(result.videoId);
    for (const el of connectedEls) {
      removeInlineHighlight(el);
    }

    // 2. Filter only -> mask in place unless every matching filter rule was already revealed
    if (result.topFilter && unrevealedFilters.length > 0) {
      const primaryFilter = unrevealedFilters[0];
      for (const el of connectedEls) {
        mountMaskOnCard(el, {
          match: primaryFilter,
          allFilterMatches: unrevealedFilters,
          variant: this.resolveMaskVariant(el),
          buttonLabel: 'Reveal anyway',
          onReveal: () => {
            for (const f of activeFilters) {
              this.revealedFeedMasks.add(`${result.videoId}:${f.ruleId}`);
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

  private scheduleScan(): void {
    if (!this.active) return;
    if (this.scanTimer !== null) return;
    this.scanTimer = window.setTimeout(() => {
      this.scanTimer = null;
      this.scanNow();
    }, 180);
  }

  public scanNow(): void {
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

    for (const el of elements) {
      if (el.closest('.ytai-shelf')) continue;
      if (isInsideHiddenYouTubePage(el)) continue;
      // Avoid nested card matching (e.g., yt-lockup inside ytd-rich-item-renderer)
      if (el.parentElement?.closest(this.cardSelector)) continue;

      this.intersectionObserver?.observe(el);
      const priority = this.visibleElements.has(el) ? 2 : 3;
      const input = extractCardInput(el, this.surface, priority);
      if (!input) continue;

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
      if (existing) {
        const isDuplicateCopy = existing.elements.has(el)
          ? el !== existing.element
          : existing.element.isConnected && !isInsideHiddenYouTubePage(existing.element);

        existing.elements.add(el);

        if (isDuplicateCopy) {
          // Another DOM copy of the same videoId (common on /results across shelves):
          // apply existing result directly without overwriting primary metadata or re-evaluating!
          if (existing.lastEvaluatedHash === this.ruleSetHash && existing.lastResult) {
            this.applyEvaluationResult(existing.lastResult);
          }
          continue;
        }

        const textHydratedOrChanged =
          existing.input.title !== input.title ||
          existing.input.channelName !== input.channelName ||
          existing.input.snippet !== input.snippet ||
          (existing.input.tags?.join('|') ?? '') !== (input.tags?.join('|') ?? '');

        existing.element = el;
        existing.input = input;

        if (textHydratedOrChanged) {
          existing.lastEvaluatedHash = '';
        } else if (existing.lastEvaluatedHash === this.ruleSetHash && existing.lastResult) {
          // Re-apply in case Polymer re-rendered the DOM element
          this.applyEvaluationResult(existing.lastResult);
          continue;
        }
      } else {
        this.trackedByVideoId.set(input.videoId, {
          videoId: input.videoId,
          element: el,
          elements: new Set([el]),
          input,
          lastEvaluatedHash: '',
        });
      }

      if (!seenInThisScan.has(input.videoId)) {
        seenInThisScan.add(input.videoId);
        toEvaluate.push(input);
      }
    }

    if (toEvaluate.length > 0) {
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
