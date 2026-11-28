import type { SurfaceType, VideoCardInput, VideoEvaluationResult } from '../../shared/types';
import { HighlightShelfController } from '../renderers/highlight-shelf';
import {
  mountMaskOnCard,
  removeMaskFromCard,
  type MaskOverlayVariant,
} from '../renderers/mask-overlay';
import { extractCardInput } from '../selectors';

interface TrackedCard {
  videoId: string;
  element: HTMLElement;
  input: VideoCardInput;
  lastEvaluatedHash: string;
  lastResult?: VideoEvaluationResult;
}

export class CardSurfaceScanner {
  private readonly surface: Extract<SurfaceType, 'feed' | 'sidebar'>;
  private readonly cardSelector: string;
  private readonly shelf: HighlightShelfController;
  private readonly onRequestEvaluate: (videos: VideoCardInput[]) => void;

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
    mountResolver: () => HTMLElement | null;
    onRequestEvaluate: (videos: VideoCardInput[]) => void;
  }) {
    this.surface = options.surface;
    this.cardSelector = options.cardSelector;
    this.onRequestEvaluate = options.onRequestEvaluate;
    this.shelf = new HighlightShelfController({
      orientation: options.surface === 'sidebar' ? 'vertical' : 'horizontal',
      mountResolver: options.mountResolver,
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

    this.mutationObserver = new MutationObserver(() => {
      this.scheduleScan();
    });
    this.mutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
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
      removeMaskFromCard(rec.element);
      rec.element.removeAttribute('data-ytai-deduped');
    }
    this.trackedByVideoId.clear();
    this.revealedFeedMasks.clear();
    this.shelf.clear();
  }

  public onRulesOrSettingsUpdated(ruleSetHash: string, masterEnabled: boolean): void {
    this.ruleSetHash = ruleSetHash;
    this.masterEnabled = masterEnabled;
    if (!this.active) return;

    if (!masterEnabled) {
      for (const rec of this.trackedByVideoId.values()) {
        removeMaskFromCard(rec.element);
      }
      this.shelf.clear();
      return;
    }

    // Reset evaluation hashes and rescan DOM once (fresh metadata + any newly rendered cards)
    for (const rec of this.trackedByVideoId.values()) {
      rec.lastEvaluatedHash = '';
    }
    this.scanNow();
  }

  private resolveMaskVariant(el: HTMLElement): MaskOverlayVariant {
    if (this.surface === 'sidebar') return 'compact';
    const tag = el.tagName.toUpperCase();
    if (tag === 'YTD-VIDEO-RENDERER' || tag === 'YTD-COMPACT-VIDEO-RENDERER') {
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
    // Ignore stale in-flight results from a previous ruleset
    if (this.ruleSetHash && result.ruleSetHash && result.ruleSetHash !== this.ruleSetHash) return;

    const rec = this.trackedByVideoId.get(result.videoId);
    if (!rec || !rec.element.isConnected) return;

    rec.lastResult = result;
    rec.lastEvaluatedHash = result.ruleSetHash;

    // 1. Highlighted video -> goes into dedicated Highlighted Shelf (deduplicated from original slot)
    //    If ALSO filtered, shelf renders it masked WITHOUT glow until revealed.
    if (result.topHighlighter) {
      removeMaskFromCard(rec.element);
      this.shelf.upsertHighlighted(rec.input, result, rec.element);
      return;
    }

    // Not highlighted -> ensure it is removed from shelf & un-deduplicated
    this.shelf.removeVideo(result.videoId);

    // 2. Filter only -> mask in place unless every matching filter rule was already revealed
    const allFilters = result.allMatches.filter((m) => m.ruleType === 'filter');
    const activeFilters =
      allFilters.length > 0 ? allFilters : result.topFilter ? [result.topFilter] : [];
    const unrevealedFilters = activeFilters.filter(
      (f) => !this.revealedFeedMasks.has(`${result.videoId}:${f.ruleId}`)
    );

    if (result.topFilter && unrevealedFilters.length > 0) {
      const primaryFilter = unrevealedFilters[0];
      mountMaskOnCard(rec.element, {
        match: primaryFilter,
        allFilterMatches: unrevealedFilters,
        variant: this.resolveMaskVariant(rec.element),
        buttonLabel: 'Reveal anyway',
        onReveal: () => {
          for (const f of activeFilters) {
            this.revealedFeedMasks.add(`${result.videoId}:${f.ruleId}`);
          }
          removeMaskFromCard(rec.element);
        },
      });
      return;
    }

    // 3. Clean video -> remove any stale overlay
    removeMaskFromCard(rec.element);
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

    const elements = document.querySelectorAll<HTMLElement>(this.cardSelector);
    const toEvaluate: VideoCardInput[] = [];

    for (const el of elements) {
      if (el.closest('.ytai-shelf')) continue;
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
        el.removeAttribute('data-ytai-deduped');
        const prevRec = this.trackedByVideoId.get(prevIdOnElement);
        if (prevRec && prevRec.element === el) {
          this.shelf.removeVideo(prevIdOnElement);
          this.trackedByVideoId.delete(prevIdOnElement);
        }
      }
      this.elementToVideoId.set(el, input.videoId);

      const existing = this.trackedByVideoId.get(input.videoId);
      if (existing) {
        existing.element = el;
        existing.input = input;
        if (existing.lastEvaluatedHash === this.ruleSetHash && existing.lastResult) {
          // Re-apply in case Polymer re-rendered the DOM element
          this.applyEvaluationResult(existing.lastResult);
          continue;
        }
      } else {
        this.trackedByVideoId.set(input.videoId, {
          videoId: input.videoId,
          element: el,
          input,
          lastEvaluatedHash: '',
        });
      }

      toEvaluate.push(input);
    }

    if (toEvaluate.length > 0) {
      this.onRequestEvaluate(toEvaluate);
    }
  }
}
