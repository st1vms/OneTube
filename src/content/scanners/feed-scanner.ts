import { classifyYouTubePageType } from '../../shared/diagnostics';
import type { CardInteractionMetaItem } from '../../shared/messages';
import { cloneRememberedReveals, isVideoRememberedForRule } from '../../shared/storage';
import type {
  RememberedRevealsByRule,
  Rule,
  VideoCardInput,
  VideoEvaluationResult,
} from '../../shared/types';
import { HighlightShelfController } from '../renderers/highlight-shelf';
import {
  removeMaskFromCard,
  removeRevealedBlockedState,
} from '../renderers/mask-overlay';
import { isInsideHiddenYouTubePage, isSearchResultsPage } from '../selectors';
import {
  discoverAndQueueFeedCards,
  pruneStaleTrackedCards,
  type CardDiscoveryContext,
} from './feed/card-discovery';
import { applyTrackedCardEvaluationResult } from './feed/card-result-applier';
import {
  collectNormalizedChannelKeys,
  FILTER_CHIP_CONTAINER_SELECTOR,
  hasExternalFeedMutation,
  measureCardVisibility,
  preferChannelUrl,
  readActiveFilterChipSignature,
  removeInlineHighlight,
} from './feed/card-visibility';
import { SearchContinuationGuard } from './feed/continuation-guard';
import {
  ROOT_PENDING_RETRY_DELAYS_MS,
  UNEVALUATED_RETRY_DELAYS_MS,
  type CachedCardResult,
  type CardSurfaceScannerOptions,
  type FeedDiagnosticCallback,
  type FeedSurface,
  type TrackedCard,
} from './feed/feed-types';
import { SponsoredCardHandler } from './feed/sponsored-card-handler';

export class CardSurfaceScanner {
  private readonly surface: FeedSurface;
  private readonly cardSelector: string;
  private readonly scanRootResolver: () => ParentNode | null;
  private readonly sponsoredScanRootResolver?: () => ParentNode | null;
  private readonly deduplicateOriginal: () => boolean;
  private readonly shelf: HighlightShelfController;
  private readonly sponsoredHandler: SponsoredCardHandler;
  private readonly continuationGuard: SearchContinuationGuard;
  private readonly interactionMetaByVideoId = new Map<string, CardInteractionMetaItem>();
  private readonly onRequestEvaluate: (videos: VideoCardInput[]) => void;
  private readonly onRememberRevealed?: (
    videoId: string,
    ruleIds: string[],
    aliasVideoIds?: string[]
  ) => void;
  private readonly onForgetRevealed?: (
    videoId: string,
    ruleIds: string[],
    aliasVideoIds?: string[]
  ) => void;
  private readonly onFilterChipChanged?: () => void;
  private readonly onPageStatsChanged?: () => void;
  private readonly onDiagnostic?: FeedDiagnosticCallback;
  private lastScanMissingRootLogged = false;

  private readonly trackedByVideoId = new Map<string, TrackedCard>();
  private readonly elementToVideoId = new WeakMap<HTMLElement, string>();
  private readonly revealedFeedMasks = new Set<string>();
  private rememberedReveals: RememberedRevealsByRule = {};
  private readonly dismissedVideoIds = new Set<string>();
  private readonly dismissedChannelKeys = new Set<string>();
  private readonly recentResultsByKey = new Map<string, CachedCardResult>();
  private readonly visibleElements = new WeakSet<Element>();

  private mutationObserver: MutationObserver | null = null;
  private intersectionObserver: IntersectionObserver | null = null;
  private scanTimer: number | null = null;
  private scanTimerDelay = Infinity;
  private rootRetryTimer: number | null = null;
  private rootRetryAttempt = 0;
  private retryTimer: number | null = null;
  private retryAttempt = 0;
  private active = false;
  private ruleSetHash = '';
  private masterEnabled = true;
  private hideSponsoredVideos = false;
  private localRules: Rule[] = [];
  private localAiEnabled = false;
  private scanGeneration = 1;
  private lastScrollScanAt = 0;
  private scrollTrailingTimer: number | null = null;
  private lastActiveChipSignature: string | null = null;

  private readonly onScroll = (event: Event) => {
    if (event.target instanceof Element && event.target.closest('.ytai-shelf')) {
      return;
    }
    this.scanGeneration++;
    this.continuationGuard.trackScrollPosition();
    const now = Date.now();
    if (now - this.lastScrollScanAt >= 50) {
      this.lastScrollScanAt = now;
      if (this.scrollTrailingTimer !== null) {
        window.clearTimeout(this.scrollTrailingTimer);
        this.scrollTrailingTimer = null;
      }
      this.scheduleScan(16);
    } else if (this.scrollTrailingTimer === null) {
      const remaining = Math.max(10, 50 - (now - this.lastScrollScanAt));
      this.scrollTrailingTimer = window.setTimeout(() => {
        this.scrollTrailingTimer = null;
        this.lastScrollScanAt = Date.now();
        this.scanNow();
      }, remaining);
    }
  };

  private readonly onFilterChipClick = (event: Event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest(FILTER_CHIP_CONTAINER_SELECTOR)) {
      const chip = target.closest(
        'yt-chip-cloud-chip-renderer, chip-shape, [role="tab"], tp-yt-paper-tab'
      );
      const isSelected =
        chip &&
        (chip.hasAttribute('selected') || chip.getAttribute('aria-selected') === 'true');
      if (chip && !isSelected) {
        this.scanGeneration++;
        this.shelf.clear();
        this.continuationGuard.clear(true);
        this.continuationGuard.clearStaleContinuationSpinners();
      }
      this.scheduleScan(30);
    }
  };

  private isAnyRuleExecutionEnabled(): boolean {
    return this.masterEnabled || this.hideSponsoredVideos;
  }

  public setLocalFastPathConfig(rules: Rule[], aiEnabled: boolean): void {
    this.localRules = rules;
    this.localAiEnabled = aiEnabled;
  }

  public setRememberedReveals(
    map: RememberedRevealsByRule,
    clearedRuleIds: readonly string[] = [],
    clearedEntries: ReadonlyArray<{ ruleId: string; videoId: string }> = []
  ): void {
    this.rememberedReveals = cloneRememberedReveals(map);
    if (clearedRuleIds.length > 0) {
      const clearedSet = new Set(clearedRuleIds);
      for (const key of [...this.revealedFeedMasks]) {
        const sep = key.lastIndexOf(':');
        if (sep >= 0 && clearedSet.has(key.slice(sep + 1))) {
          this.revealedFeedMasks.delete(key);
        }
      }
    }
    if (clearedEntries.length > 0) {
      for (const { ruleId, videoId } of clearedEntries) {
        this.revealedFeedMasks.delete(`${videoId}:${ruleId}`);
      }
    }
    if (!this.active || !this.masterEnabled) return;
    for (const rec of this.trackedByVideoId.values()) {
      if (
        rec.lastResult?.topFilter &&
        (!this.ruleSetHash || rec.lastResult.ruleSetHash === this.ruleSetHash)
      ) {
        const isProvisional = Boolean(this.ruleSetHash && rec.lastEvaluatedHash !== this.ruleSetHash);
        this.applyEvaluationResult(rec.lastResult, true, undefined, isProvisional);
      }
    }
  }

  private isRememberedRevealed(videoId: string, ruleId: string): boolean {
    return isVideoRememberedForRule(this.rememberedReveals, videoId, ruleId);
  }

  private forgetRememberedLocal(videoIds: readonly string[], ruleIds: readonly string[]): void {
    for (const ruleId of ruleIds) {
      const bucket = Object.prototype.hasOwnProperty.call(this.rememberedReveals, ruleId)
        ? this.rememberedReveals[ruleId]
        : undefined;
      if (!bucket) continue;
      for (const videoId of videoIds) {
        if (Object.prototype.hasOwnProperty.call(bucket, videoId)) {
          delete bucket[videoId];
        }
      }
      if (Object.keys(bucket).length === 0) {
        delete this.rememberedReveals[ruleId];
      }
    }
  }

  constructor(options: CardSurfaceScannerOptions) {
    this.surface = options.surface;
    this.cardSelector = options.cardSelector;
    this.scanRootResolver = options.scanRootResolver ?? (() => document);
    this.sponsoredScanRootResolver = options.sponsoredScanRootResolver;
    this.deduplicateOriginal = options.deduplicateOriginal ?? (() => true);
    this.onRequestEvaluate = options.onRequestEvaluate;
    this.onRememberRevealed = options.onRememberRevealed;
    this.onForgetRevealed = options.onForgetRevealed;
    this.onFilterChipChanged = options.onFilterChipChanged;
    this.onPageStatsChanged = options.onPageStatsChanged;
    this.onDiagnostic = options.onDiagnostic;
    this.shelf = new HighlightShelfController({
      orientation: options.surface === 'sidebar' ? 'vertical' : 'horizontal',
      layoutMode: () =>
        options.surface === 'sidebar'
          ? 'vertical'
          : isSearchResultsPage()
            ? 'search-list'
            : 'grid',
      mountResolver: options.mountResolver,
      deduplicateOriginal: this.deduplicateOriginal,
      maxDisplayedItems: options.maxShelfItems,
      onOpenNativeMenu: options.onOpenNativeMenu,
    });
    this.continuationGuard = new SearchContinuationGuard({
      surface: this.surface,
      cardSelector: this.cardSelector,
      getRelocatedCount: () => this.shelf.getRelocatedCount(),
    });
    this.sponsoredHandler = new SponsoredCardHandler({
      surface: this.surface,
      sponsoredCardSelector: options.sponsoredCardSelector,
      revealedFeedMasks: this.revealedFeedMasks,
      isActive: () => this.active,
      isHideSponsoredEnabled: () => this.hideSponsoredVideos,
      clearRevealedForVideo: (videoId) => this.clearRevealedForVideo(videoId),
      detachOrganicElement: (el) => this.detachOrganicElement(el),
      onSponsoredCardBlocked: options.onSponsoredCardBlocked,
      onPageStatsChanged: this.onPageStatsChanged,
    });
  }

  private detachOrganicElement(el: HTMLElement): void {
    const prevOrganicId = this.elementToVideoId.get(el);
    if (!prevOrganicId) return;
    this.elementToVideoId.delete(el);
    const prevRec = this.trackedByVideoId.get(prevOrganicId);
    if (!prevRec) return;
    prevRec.elements.delete(el);
    if (prevRec.elements.size === 0) {
      this.shelf.removeVideo(prevOrganicId);
      this.clearRevealedForVideo(prevOrganicId);
      this.trackedByVideoId.delete(prevOrganicId);
    } else if (prevRec.element === el) {
      prevRec.element = prevRec.elements.values().next().value!;
    }
  }

  public ingestCardInteractionMeta(items: CardInteractionMetaItem[]): void {
    let shouldRescan = false;
    for (const item of items) {
      if (
        !item?.videoId ||
        (!item.channelUrl &&
          !item.animatedPreviewUrl &&
          !item.descriptionSnippet &&
          !item.isLive &&
          !item.isAgeRestricted)
      ) {
        continue;
      }
      const prev = this.interactionMetaByVideoId.get(item.videoId);
      const merged: CardInteractionMetaItem = {
        videoId: item.videoId,
        channelUrl: preferChannelUrl(prev?.channelUrl, item.channelUrl),
        animatedPreviewUrl: item.animatedPreviewUrl || prev?.animatedPreviewUrl,
        descriptionSnippet:
          (item.descriptionSnippet?.length ?? 0) > (prev?.descriptionSnippet?.length ?? 0)
            ? item.descriptionSnippet
            : prev?.descriptionSnippet,
        isLive: Boolean(prev?.isLive || item.isLive) || undefined,
        isAgeRestricted: Boolean(prev?.isAgeRestricted || item.isAgeRestricted) || undefined,
      };
      if (
        this.interactionMetaByVideoId.size >= 1500 &&
        !this.interactionMetaByVideoId.has(item.videoId)
      ) {
        const oldest = this.interactionMetaByVideoId.keys().next().value;
        if (oldest) this.interactionMetaByVideoId.delete(oldest);
      }
      this.interactionMetaByVideoId.set(item.videoId, merged);

      const tracked = this.trackedByVideoId.get(item.videoId);
      if (tracked) {
        const nextChannelUrl = tracked.input.isMix
          ? undefined
          : preferChannelUrl(tracked.input.channelUrl, merged.channelUrl);
        const nextPreviewUrl = merged.animatedPreviewUrl || tracked.input.animatedPreviewUrl;
        if (
          nextChannelUrl !== tracked.input.channelUrl ||
          nextPreviewUrl !== tracked.input.animatedPreviewUrl
        ) {
          tracked.input = {
            ...tracked.input,
            channelUrl: nextChannelUrl,
            animatedPreviewUrl: nextPreviewUrl,
          };
          this.shelf.updateCardInteractionMeta(item.videoId, {
            channelUrl: nextChannelUrl,
            animatedPreviewUrl: nextPreviewUrl,
          });
        }
        const enrichesEvalInput =
          ((merged.descriptionSnippet?.length ?? 0) > (tracked.input.snippet?.length ?? 0)) ||
          (Boolean(merged.isLive) && !tracked.input.isLive) ||
          (Boolean(merged.isAgeRestricted) && !tracked.input.isAgeRestricted);
        if (enrichesEvalInput && this.active && this.masterEnabled) {
          shouldRescan = true;
        }
      }
    }
    if (shouldRescan) {
      this.scheduleScan(60);
    }
  }

  private isInputDismissed(
    input: Pick<VideoCardInput, 'videoId' | 'channelName' | 'channelUrl' | 'isMix'>
  ): boolean {
    if (this.dismissedVideoIds.has(input.videoId)) return true;
    if (!input.isMix && this.dismissedChannelKeys.size > 0) {
      for (const key of collectNormalizedChannelKeys(input.channelUrl, input.channelName)) {
        if (this.dismissedChannelKeys.has(key)) return true;
      }
    }
    return false;
  }

  private disposeDismissedVideo(videoId: string, preserveDeduped: boolean): boolean {
    const rec = this.trackedByVideoId.get(videoId);
    const wasInShelf = this.shelf.getSortedEntries().some((e) => e.card.videoId === videoId);
    this.shelf.removeVideo(videoId, { preserveDeduped });
    this.clearRevealedForVideo(videoId);
    if (this.ruleSetHash) {
      this.recentResultsByKey.delete(`${this.ruleSetHash}:${videoId}`);
    }
    if (!rec) {
      return wasInShelf;
    }
    for (const el of rec.elements) {
      if (!el.isConnected) continue;
      removeMaskFromCard(el);
      removeRevealedBlockedState(el);
      removeInlineHighlight(el);
      if (!preserveDeduped) {
        el.removeAttribute('data-ytai-deduped');
      }
    }
    this.trackedByVideoId.delete(videoId);
    return true;
  }

  /**
   * Immediately disposes a video (or all videos from the same channel on this page)
   * when the user clicks "Not interested" or "Don't recommend channel" in YouTube's
   * native options menu from the Highlighted Shelf.
   */
  public dismissVideoOrChannel(info: {
    videoId: string;
    scope: 'video' | 'channel';
    channelName?: string;
    channelUrl?: string;
  }): void {
    if (!info.videoId) return;
    const preserveDeduped = this.deduplicateOriginal();
    const primaryRec = this.trackedByVideoId.get(info.videoId);
    this.dismissedVideoIds.add(info.videoId);

    const channelKeys = new Set<string>();
    if (info.scope === 'channel' && !primaryRec?.input.isMix) {
      for (const key of collectNormalizedChannelKeys(info.channelUrl, info.channelName)) {
        channelKeys.add(key);
      }
      if (primaryRec) {
        for (const key of collectNormalizedChannelKeys(
          primaryRec.input.channelUrl,
          primaryRec.input.channelName
        )) {
          channelKeys.add(key);
        }
      }
      for (const key of channelKeys) {
        this.dismissedChannelKeys.add(key);
      }
    }

    let changed = this.disposeDismissedVideo(info.videoId, preserveDeduped);

    if (channelKeys.size > 0) {
      for (const [vid, rec] of [...this.trackedByVideoId]) {
        if (rec.input.isMix) continue;
        const recKeys = collectNormalizedChannelKeys(rec.input.channelUrl, rec.input.channelName);
        if (recKeys.some((k) => channelKeys.has(k))) {
          this.dismissedVideoIds.add(vid);
          if (this.disposeDismissedVideo(vid, preserveDeduped)) {
            changed = true;
          }
        }
      }
    }

    if (changed) {
      this.onPageStatsChanged?.();
    }
  }

  public getLivePageCounts(): {
    scannedIds: Set<string>;
    blockedIds: Set<string>;
    highlightedIds: Set<string>;
  } {
    const scannedIds = new Set<string>();
    const blockedIds = new Set<string>();
    const highlightedIds = new Set<string>();
    if (!this.active || !this.isAnyRuleExecutionEnabled()) {
      return { scannedIds, blockedIds, highlightedIds };
    }
    if (this.masterEnabled) {
      for (const rec of this.trackedByVideoId.values()) {
        const res = rec.lastResult;
        if (!res) continue;
        if (this.ruleSetHash && res.ruleSetHash && res.ruleSetHash !== this.ruleSetHash) continue;
        let hasVisibleEl = false;
        for (const el of rec.elements) {
          if (el.isConnected && !isInsideHiddenYouTubePage(el)) {
            hasVisibleEl = true;
            break;
          }
        }
        if (!hasVisibleEl) continue;
        scannedIds.add(rec.videoId);
        if (res.topFilter) {
          blockedIds.add(rec.videoId);
        } else if (res.topHighlighter) {
          highlightedIds.add(rec.videoId);
        }
      }
    }
    if (this.hideSponsoredVideos) {
      this.sponsoredHandler.appendLiveCounts(scannedIds, blockedIds);
    }
    return { scannedIds, blockedIds, highlightedIds };
  }

  private rehideVideo(videoId: string): void {
    const rec = this.trackedByVideoId.get(videoId);
    const matchedFilterRuleIds: string[] = [];
    if (rec?.lastResult) {
      const allFilters = rec.lastResult.allMatches.filter((m) => m.ruleType === 'filter');
      const activeFilters =
        allFilters.length > 0
          ? allFilters
          : rec.lastResult.topFilter
            ? [rec.lastResult.topFilter]
            : [];
      for (const f of activeFilters) {
        matchedFilterRuleIds.push(f.ruleId);
      }
    }
    const aliasVideoIds =
      rec?.input.seedVideoId && rec.input.seedVideoId !== videoId
        ? [rec.input.seedVideoId]
        : [];
    const targetVideoIds =
      aliasVideoIds.length > 0 ? [videoId, ...aliasVideoIds] : [videoId];
    for (const vid of targetVideoIds) {
      this.clearRevealedForVideo(vid);
    }
    if (matchedFilterRuleIds.length > 0) {
      this.forgetRememberedLocal(targetVideoIds, matchedFilterRuleIds);
      this.onForgetRevealed?.(
        videoId,
        matchedFilterRuleIds,
        aliasVideoIds.length > 0 ? aliasVideoIds : undefined
      );
    }
    if (!rec) return;
    for (const targetEl of rec.elements) {
      if (targetEl.isConnected) {
        removeRevealedBlockedState(targetEl);
      }
    }
    if (rec.lastResult && (!this.ruleSetHash || rec.lastResult.ruleSetHash === this.ruleSetHash)) {
      const isProvisional = Boolean(this.ruleSetHash && rec.lastEvaluatedHash !== this.ruleSetHash);
      this.applyEvaluationResult(rec.lastResult, true, undefined, isProvisional);
    }
  }

  public start(ruleSetHash: string, masterEnabled: boolean, hideSponsoredVideos = false): void {
    this.stop();
    this.active = true;
    this.ruleSetHash = ruleSetHash;
    this.masterEnabled = masterEnabled;
    this.hideSponsoredVideos = hideSponsoredVideos;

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
                if (!vid || !rec || (rec.input.priority > 1 && !rec.lastResult?.topFilter)) {
                  needsViewportScan = true;
                }
              }
            } else {
              this.visibleElements.delete(entry.target);
            }
          }
          if (needsViewportScan) {
            this.scanGeneration++;
            this.scheduleScan(20);
          }
        },
        { rootMargin: '250px' }
      );
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('scroll', this.onScroll, { capture: true, passive: true });
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('click', this.onFilterChipClick, { capture: true, passive: true });
    }

    this.mutationObserver = new MutationObserver((mutations) => {
      if (hasExternalFeedMutation(mutations)) {
        this.scheduleScan();
      }
    });
    this.mutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: [
        'href',
        'title',
        'src',
        'hidden',
        'is-dismissed',
        'dismissed',
        'role',
        'selected',
        'aria-selected',
        'aria-label',
        'is-ad',
        'data-ytai-music',
        'data-ytai-music-mix',
      ],
    });
    // Also observe inline `style` visibility toggles directly on YouTube top-level page shells
    // (`subtree: false` keeps zero noise from video players while catching display:none swaps at 0ms!)
    for (const pageEl of document.querySelectorAll('ytd-search, ytd-browse, ytd-watch-flexy, ytd-watch-grid')) {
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
    if (!this.active || !this.isAnyRuleExecutionEnabled()) return;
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
    if (!this.active || !this.isAnyRuleExecutionEnabled()) return;
    if (resetAttempts) {
      this.clearRootRetryTimer();
    }
    if (this.rootRetryTimer !== null) return;
    if (this.rootRetryAttempt >= ROOT_PENDING_RETRY_DELAYS_MS.length) return;
    const delayMs = ROOT_PENDING_RETRY_DELAYS_MS[this.rootRetryAttempt];
    this.rootRetryTimer = window.setTimeout(() => {
      this.rootRetryTimer = null;
      if (!this.active || !this.isAnyRuleExecutionEnabled()) return;
      this.rootRetryAttempt++;
      const hasDiscovered =
        this.trackedByVideoId.size > 0 ||
        (this.hideSponsoredVideos && !this.masterEnabled && this.sponsoredHandler.getTrackedCount() > 0);
      if (hasDiscovered) {
        this.clearRootRetryTimer();
        return;
      }
      this.scanNow();
      const hasDiscoveredAfterScan =
        this.trackedByVideoId.size > 0 ||
        (this.hideSponsoredVideos && !this.masterEnabled && this.sponsoredHandler.getTrackedCount() > 0);
      if (!hasDiscoveredAfterScan) {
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
    if (this.trackedByVideoId.size === 0 && this.sponsoredHandler.getTrackedCount() === 0) {
      return true;
    }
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
      this.scanTimerDelay = Infinity;
    }
    if (this.scrollTrailingTimer !== null) {
      window.clearTimeout(this.scrollTrailingTimer);
      this.scrollTrailingTimer = null;
    }
    this.clearAllRetryTimers();
    if (typeof window !== 'undefined') {
      window.removeEventListener('scroll', this.onScroll, { capture: true });
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('click', this.onFilterChipClick, { capture: true });
    }
    this.mutationObserver?.disconnect();
    this.mutationObserver = null;
    this.intersectionObserver?.disconnect();
    this.intersectionObserver = null;

    for (const rec of this.trackedByVideoId.values()) {
      for (const el of rec.elements) {
        removeMaskFromCard(el);
        removeRevealedBlockedState(el);
        removeInlineHighlight(el);
        el.removeAttribute('data-ytai-deduped');
      }
    }
    this.trackedByVideoId.clear();
    this.sponsoredHandler.clearAll();
    this.hideSponsoredVideos = false;
    // Reset manual "Reveal anyway" and page dismissal state whenever switching pages/routes
    this.revealedFeedMasks.clear();
    this.dismissedVideoIds.clear();
    this.dismissedChannelKeys.clear();
    this.lastActiveChipSignature = null;
    this.continuationGuard.clear(true);
    this.continuationGuard.clearStaleContinuationSpinners();
    this.shelf.clear();
    this.onPageStatsChanged?.();
  }

  public restoreRelocatedCards(): void {
    this.continuationGuard.clear(true);
    this.continuationGuard.clearStaleContinuationSpinners();
    this.shelf.clear();
  }

  private clearRevealedForVideo(videoId: string): void {
    const prefix = `${videoId}:`;
    for (const key of this.revealedFeedMasks) {
      if (key.startsWith(prefix)) {
        this.revealedFeedMasks.delete(key);
      }
    }
  }

  private resetAllRevealedMasks(): void {
    if (this.revealedFeedMasks.size === 0) {
      return;
    }
    this.revealedFeedMasks.clear();
    for (const rec of this.trackedByVideoId.values()) {
      if (rec.lastResult && rec.lastEvaluatedHash === this.ruleSetHash) {
        this.applyEvaluationResult(rec.lastResult, true);
      }
    }
    this.sponsoredHandler.rehideAll();
  }

  public onRulesOrSettingsUpdated(
    ruleSetHash: string,
    masterEnabled: boolean,
    hideSponsoredVideos = this.hideSponsoredVideos
  ): void {
    this.ruleSetHash = ruleSetHash;
    this.masterEnabled = masterEnabled;
    this.hideSponsoredVideos = hideSponsoredVideos;
    this.recentResultsByKey.clear();
    if (!this.active) return;

    if (!masterEnabled) {
      this.clearRetryTimer();
      this.continuationGuard.clear(true);
      this.continuationGuard.clearStaleContinuationSpinners();
      this.shelf.clear();
      if (!hideSponsoredVideos) {
        this.clearRootRetryTimer();
        this.sponsoredHandler.clearAll();
      }
      for (const rec of this.trackedByVideoId.values()) {
        for (const el of rec.elements) {
          removeMaskFromCard(el);
          removeRevealedBlockedState(el);
          removeInlineHighlight(el);
        }
      }
      if (hideSponsoredVideos) {
        this.scanNow();
      }
      this.onPageStatsChanged?.();
      return;
    }

    if (!hideSponsoredVideos) {
      this.sponsoredHandler.clearAll();
    }

    // Reset cached evaluation results & prune detached cards so threshold/rule changes apply cleanly
    this.scanGeneration++;
    for (const [videoId, rec] of this.trackedByVideoId) {
      rec.lastEvaluatedHash = '';
      rec.inFlightHash = '';
      rec.inFlightAt = 0;
      rec.lastDispatchedPriority = 3;
      rec.bestEvaluatedPriority = 3;
      rec.lastResult = undefined;
      for (const el of [...rec.elements]) {
        if (!el.isConnected) {
          rec.elements.delete(el);
        } else {
          removeRevealedBlockedState(el);
        }
      }
      if (rec.elements.size === 0) {
        this.shelf.removeVideo(videoId);
        this.trackedByVideoId.delete(videoId);
      } else if (!rec.element.isConnected) {
        rec.element = rec.elements.values().next().value!;
      }
    }
    this.onPageStatsChanged?.();
    this.scanNow();
    this.scheduleUnevaluatedRetry(true);
  }

  public applyEvaluationResult(
    result: VideoEvaluationResult,
    fromLocalCache = false,
    resolvedMeta?: { title?: string; channelName?: string; channelUrl?: string },
    isProvisionalStage0 = false
  ): void {
    applyTrackedCardEvaluationResult(
      {
        surface: this.surface,
        active: this.active,
        masterEnabled: this.masterEnabled,
        ruleSetHash: this.ruleSetHash,
        trackedByVideoId: this.trackedByVideoId,
        recentResultsByKey: this.recentResultsByKey,
        revealedFeedMasks: this.revealedFeedMasks,
        isRememberedRevealed: (videoId, ruleId) => this.isRememberedRevealed(videoId, ruleId),
        onRememberRevealed: (videoId, ruleIds, aliasVideoIds) =>
          this.onRememberRevealed?.(videoId, ruleIds, aliasVideoIds),
        shelf: this.shelf,
        deduplicateOriginal: this.deduplicateOriginal,
        scanRootResolver: this.scanRootResolver,
        syncContinuationGuard: (scanRoot, count) => this.continuationGuard.sync(scanRoot, count),
        rehideVideo: (videoId) => this.rehideVideo(videoId),
        onPageStatsChanged: this.onPageStatsChanged,
      },
      result,
      fromLocalCache,
      resolvedMeta,
      isProvisionalStage0
    );
  }

  public markVisualEvaluated(videoId: string, ruleSetHash: string): void {
    if (!this.active) return;
    if (this.ruleSetHash && ruleSetHash && ruleSetHash !== this.ruleSetHash) return;
    const rec = this.trackedByVideoId.get(videoId);
    if (!rec || !rec.lastResult) return;
    if (ruleSetHash && rec.lastResult.ruleSetHash !== ruleSetHash) return;
    if (!rec.lastResult.visualEvaluated) {
      rec.lastResult = { ...rec.lastResult, visualEvaluated: true };
    }
    rec.bestEvaluatedPriority = Math.min(rec.bestEvaluatedPriority, rec.input.priority);
    const cacheKey = `${rec.lastResult.ruleSetHash}:${videoId}`;
    const cached = this.recentResultsByKey.get(cacheKey);
    if (cached && !cached.result.visualEvaluated) {
      cached.result = { ...cached.result, visualEvaluated: true };
    }
  }

  private hasPendingVisibleCard(): boolean {
    for (const rec of this.trackedByVideoId.values()) {
      if (rec.input.priority > 1) continue;
      if (!rec.lastResult) return true;
      if (
        !rec.lastResult.visualEvaluated &&
        !rec.lastResult.topFilter &&
        !rec.lastResult.topHighlighter
      ) {
        return true;
      }
    }
    return false;
  }

  private scheduleScan(customDelayMs?: number): void {
    if (!this.active) return;
    const delayMs =
      customDelayMs ??
      (this.trackedByVideoId.size === 0 || this.hasPendingVisibleCard() ? 20 : 60);
    if (this.scanTimer !== null) {
      if (delayMs >= this.scanTimerDelay) return;
      window.clearTimeout(this.scanTimer);
    }
    this.scanTimerDelay = delayMs;
    this.scanTimer = window.setTimeout(() => {
      this.scanTimer = null;
      this.scanTimerDelay = Infinity;
      this.scanNow();
    }, delayMs);
  }

  private buildDiscoveryContext(): CardDiscoveryContext {
    return {
      surface: this.surface,
      cardSelector: this.cardSelector,
      ruleSetHash: this.ruleSetHash,
      masterEnabled: this.masterEnabled,
      localRules: this.localRules,
      localAiEnabled: this.localAiEnabled,
      scanGeneration: this.scanGeneration,
      trackedByVideoId: this.trackedByVideoId,
      elementToVideoId: this.elementToVideoId,
      interactionMetaByVideoId: this.interactionMetaByVideoId,
      recentResultsByKey: this.recentResultsByKey,
      dismissedVideoIds: this.dismissedVideoIds,
      visibleElements: this.visibleElements,
      intersectionObserver: this.intersectionObserver,
      shelf: this.shelf,
      deduplicateOriginal: this.deduplicateOriginal,
      isInputDismissed: (input) => this.isInputDismissed(input),
      clearRevealedForVideo: (videoId) => this.clearRevealedForVideo(videoId),
      applyEvaluationResult: (result, fromLocalCache, resolvedMeta, isProvisionalStage0) =>
        this.applyEvaluationResult(result, fromLocalCache, resolvedMeta, isProvisionalStage0),
      onPageStatsChanged: this.onPageStatsChanged,
    };
  }

  public scanNow(isRetrySweep = false): void {
    if (!this.active || !this.isAnyRuleExecutionEnabled()) return;

    const scanRoot = this.scanRootResolver();
    const sponsoredRoot = this.sponsoredScanRootResolver?.() ?? scanRoot;
    if (sponsoredRoot) {
      this.sponsoredHandler.scan(sponsoredRoot);
    }
    if (!this.masterEnabled) {
      if (!sponsoredRoot || this.sponsoredHandler.getTrackedCount() === 0) {
        this.scheduleRootDiscoveryRetry(false);
      } else {
        this.clearRootRetryTimer();
      }
      return;
    }

    if (!scanRoot) {
      if (!this.lastScanMissingRootLogged) {
        this.lastScanMissingRootLogged = true;
        const pathname = typeof window !== 'undefined' ? window.location.pathname : '';
        this.onDiagnostic?.('debug', 'scan_root_pending', `Scan root not visible yet for ${this.surface}`, {
          surface: this.surface,
          pageType: classifyYouTubePageType(pathname),
          pathname,
        });
      }
      this.scheduleRootDiscoveryRetry(false);
      return;
    }
    this.lastScanMissingRootLogged = false;

    // Detect in-place YouTube Home/Feed filter chip or channel tab switches (e.g. All -> Music)
    // and reset "Reveal anyway" overrides + stale off-chip SW/worker backlog.
    const activeChipSig = readActiveFilterChipSignature(scanRoot);
    if (activeChipSig) {
      if (this.lastActiveChipSignature !== null && activeChipSig !== this.lastActiveChipSignature) {
        this.lastActiveChipSignature = activeChipSig;
        this.resetAllRevealedMasks();
        this.onFilterChipChanged?.();
        for (const rec of this.trackedByVideoId.values()) {
          if (!rec.lastResult) {
            rec.inFlightHash = '';
            rec.inFlightAt = 0;
          } else if (
            !rec.lastResult.visualEvaluated &&
            !rec.lastResult.topFilter &&
            !rec.lastResult.topHighlighter &&
            rec.element.isConnected &&
            !isInsideHiddenYouTubePage(rec.element) &&
            measureCardVisibility(rec.element, 0, this.visibleElements).priority <= 2
          ) {
            rec.lastEvaluatedHash = '';
            rec.inFlightHash = '';
            rec.inFlightAt = 0;
          }
        }
      } else if (this.lastActiveChipSignature === null) {
        this.lastActiveChipSignature = activeChipSig;
      }
    }

    const discoveryCtx = this.buildDiscoveryContext();
    pruneStaleTrackedCards(discoveryCtx);

    if (this.shelf.getSortedEntries().length > 0) {
      this.shelf.ensureVisiblyMounted();
    }

    const {
      domElementsFound,
      toEvaluate,
      newlyDiscoveredOrHydrated,
      brandNewDiscoveredCount,
    } = discoverAndQueueFeedCards(discoveryCtx, scanRoot, isRetrySweep);

    if (this.trackedByVideoId.size === 0 && this.sponsoredHandler.getTrackedCount() === 0) {
      this.scheduleRootDiscoveryRetry(false);
    } else {
      this.clearRootRetryTimer();
    }

    if (!isRetrySweep && newlyDiscoveredOrHydrated && this.hasPendingOrMissingCards()) {
      this.scheduleUnevaluatedRetry(true);
    }

    if (toEvaluate.length > 0) {
      // Evaluate strictly in visibility order (priority tier -> top-to-bottom visualOrder)
      toEvaluate.sort(
        (a, b) =>
          a.priority - b.priority ||
          (a.visualOrder ?? Number.MAX_SAFE_INTEGER) - (b.visualOrder ?? Number.MAX_SAFE_INTEGER)
      );
      const pathname = typeof window !== 'undefined' ? window.location.pathname : '';
      this.onDiagnostic?.('debug', 'cards_queued_for_eval', `Queued ${toEvaluate.length} card(s) on ${this.surface}`, {
        surface: this.surface,
        pageType: classifyYouTubePageType(pathname),
        pathname,
        scanRootTag: scanRoot instanceof Element ? scanRoot.tagName : 'DOCUMENT',
        domElementsFound,
        queuedCount: toEvaluate.length,
        trackedTotal: this.trackedByVideoId.size,
        shelfItems: this.shelf.getSortedEntries().length,
      });
      this.onRequestEvaluate(toEvaluate);
    }

    this.continuationGuard.sync(scanRoot, brandNewDiscoveredCount);
  }
}
