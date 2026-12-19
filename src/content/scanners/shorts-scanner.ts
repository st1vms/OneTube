import type { ShortsSequenceItem } from '../../shared/messages';
import { cloneRememberedReveals } from '../../shared/storage';
import type {
  RememberedRevealsByRule,
  Rule,
  RuleMatch,
  VideoCardInput,
  VideoEvaluationResult,
} from '../../shared/types';
import {
  removeMaskFromCard,
  removeRevealedBlockedState,
} from '../renderers/mask-overlay';
import {
  removeHighlightedShortState,
  ShortsHighlightQueueController,
  type ShortsHighlightNavHint,
} from '../renderers/shorts-highlight';
import {
  extractReelOwnVideoId,
  type ShortMetaFallback,
  YT_SELECTORS,
} from '../selectors';
import { ShortsAdController } from './shorts/shorts-ad-controller';
import {
  emitShortsScanDiagnostic,
  ShortsMaskResizeManager,
  syncAllBlockedMaskSizes,
} from './shorts/shorts-mask-renderer';
import { ShortsPlaybackGuard } from './shorts/shorts-playback-guard';
import {
  cleanRecycledReelsNow,
  scanShortsReelsNow,
  type ShortsReelScanContext,
} from './shorts/shorts-reel-scanner';
import {
  applyShortEvaluationResult,
  mountRevealedBlockedShort,
  type ShortsResultApplyContext,
} from './shorts/shorts-result-applier';
import { ShortsRevealStore } from './shorts/shorts-reveal-store';
import { ShortsSequenceTracker } from './shorts/shorts-sequence-tracker';
import {
  CAPTURE_MEDIA_EVENTS,
  getCurrentUrlShortId,
  getFirstActiveShortsReel,
  getViewportDominantReel,
  getVisibleOverlapPx,
  isRelevantShortsMutation,
  MAX_SYNC_MUTATIONS_PER_FRAME,
  VALID_SHORT_ID_RE,
  type ShortsAdBlockedInfo,
  type ShortsDiagnosticCallback,
  type ShortsNavigateCallback,
  type TrackedShort,
} from './shorts/shorts-types';

/**
 * Evaluates active and preloaded YouTube Shorts (`ytd-reel-video-renderer`) plus upcoming
 * `reel_watch_sequence` Shorts so matching Shorts are immediately highlighted or masked,
 * and upcoming/passed highlighted Shorts populate the floating Prev/Next queue bar.
 */
export class PreloadedShortsScanner {
  private readonly onRequestEvaluate: (videos: VideoCardInput[]) => void;
  private readonly onPlayerControl?: (action: 'pause' | 'play') => void;
  private readonly onPageStatsChanged?: () => void;
  private readonly onNavigateToShort?: ShortsNavigateCallback;
  private readonly onDiagnostic?: ShortsDiagnosticCallback;
  private onRememberRevealed?: (videoIds: string[], ruleIds: string[]) => void;
  private onForgetRevealed?: (videoIds: string[], ruleIds?: string[]) => void;

  private readonly highlightQueue: ShortsHighlightQueueController;
  private readonly trackedByVideoId = new Map<string, TrackedShort>();
  private readonly blockedResultsByVideoId = new Map<string, VideoEvaluationResult>();
  private readonly reportedAdKeys = new Set<string>();
  private readonly elementToVideoId = new WeakMap<HTMLElement, string>();
  private readonly revealStore = new ShortsRevealStore();
  private readonly resizeManager = new ShortsMaskResizeManager();
  private readonly adController: ShortsAdController;
  private readonly playbackGuard: ShortsPlaybackGuard;
  private readonly sequenceTracker: ShortsSequenceTracker;

  private mutationObserver: MutationObserver | null = null;
  private scanTimer: number | null = null;
  private scrollSyncRaf: number | null = null;
  private mutationSyncRaf: number | null = null;
  private mutationSyncBurstCount = 0;
  private mutationSyncTrailingPending = false;
  private active = false;
  private ruleSetHash = '';
  private masterEnabled = true;
  private hideShortsAds = false;
  private localRules: Rule[] = [];
  private localAiEnabled = false;
  private scanGeneration = 1;
  private lastDiagSig = '';

  private isAnyRuleExecutionEnabled(): boolean {
    return this.masterEnabled || this.hideShortsAds;
  }

  private readonly handleWindowResize = (): void => {
    if (!this.active) return;
    this.syncAllBlockedMaskSizes();
  };

  private readonly handleShortsScroll = (): void => {
    if (!this.active || !this.isAnyRuleExecutionEnabled()) return;
    const prevLocked = this.playbackGuard.getLockedBlockedReel();
    // Immediately check viewport-dominant reel & #shorts-player host so scrolling off a blocked Short
    // releases the playback lock on the very first scroll frame instead of waiting for load/is-active!
    this.adController.syncPlayerAdStateTracking();
    this.cleanRecycledReelsNow();
    this.adController.syncActiveAdNow();
    this.playbackGuard.enforcePausedOnBlockedActive();
    const dominantNow = getViewportDominantReel();
    if (dominantNow && dominantNow.reel !== prevLocked) {
      this.scanGeneration++;
      this.scheduleScan();
    }
    if (this.scrollSyncRaf === null && typeof window.requestAnimationFrame === 'function') {
      this.scrollSyncRaf = window.requestAnimationFrame(() => {
        this.scrollSyncRaf = null;
        if (!this.active) return;
        this.adController.syncPlayerAdStateTracking();
        this.cleanRecycledReelsNow();
        this.adController.syncActiveAdNow();
        this.playbackGuard.enforcePausedOnBlockedActive();
        this.sequenceTracker.syncActiveHighlightQueueState();
      });
    }
  };

  public setLocalFastPathConfig(rules: Rule[], aiEnabled: boolean): void {
    this.localRules = rules;
    this.localAiEnabled = aiEnabled;
  }

  public setRememberedRevealHandlers(handlers: {
    onRememberRevealed?: (videoIds: string[], ruleIds: string[]) => void;
    onForgetRevealed?: (videoIds: string[], ruleIds?: string[]) => void;
  }): void {
    this.onRememberRevealed = handlers.onRememberRevealed;
    this.onForgetRevealed = handlers.onForgetRevealed;
  }

  public setRememberedReveals(
    map: RememberedRevealsByRule,
    clearedRuleIds: readonly string[] = [],
    clearedEntries: ReadonlyArray<{ ruleId: string; videoId: string }> = []
  ): void {
    const prevMap = this.revealStore.rememberedReveals;
    this.revealStore.rememberedReveals = cloneRememberedReveals(map);
    if (clearedRuleIds.length > 0) {
      const clearedSet = new Set(clearedRuleIds);
      const clearedVideoIds = new Set<string>();
      for (const ruleId of clearedRuleIds) {
        this.revealStore.clearRuleSuffix(ruleId);
        const prevBucket = Object.prototype.hasOwnProperty.call(prevMap, ruleId)
          ? prevMap[ruleId]
          : undefined;
        if (prevBucket) {
          for (const vid of Object.keys(prevBucket)) {
            clearedVideoIds.add(vid);
          }
        }
      }
      for (const vid of clearedVideoIds) {
        this.revealStore.revealedIds.delete(vid);
      }
      for (const rec of this.trackedByVideoId.values()) {
        if (!rec.element.isConnected) continue;
        const rev = this.revealStore.revealedOnElement.get(rec.element);
        if (rev && rev.ruleIds.some((id) => clearedSet.has(id))) {
          this.revealStore.revealedOnElement.delete(rec.element);
        }
        if (clearedVideoIds.has(rec.videoId)) {
          this.revealStore.revealedOnElement.delete(rec.element);
        }
      }
    }
    if (clearedEntries.length > 0) {
      const forgottenVideos = new Set<string>();
      for (const { ruleId, videoId } of clearedEntries) {
        this.revealStore.revealedRuleKeys.delete(`${videoId}:${ruleId}`);
        this.revealStore.revealedIds.delete(videoId);
        forgottenVideos.add(videoId);
      }
      for (const rec of this.trackedByVideoId.values()) {
        if (!rec.element.isConnected) continue;
        if (forgottenVideos.has(rec.videoId)) {
          this.revealStore.revealedOnElement.delete(rec.element);
        }
      }
    }
    if (!this.active || !this.masterEnabled) return;
    for (const rec of this.trackedByVideoId.values()) {
      if (!rec.element.isConnected || rec.isAdBlock) continue;
      if (
        rec.lastResult?.topFilter &&
        (!this.ruleSetHash || rec.lastResult.ruleSetHash === this.ruleSetHash)
      ) {
        this.applyEvaluationResult(rec.lastResult);
      }
    }
    this.playbackGuard.enforcePausedOnBlockedActive();
  }

  constructor(
    onRequestEvaluate: (videos: VideoCardInput[]) => void,
    onPlayerControl?: (action: 'pause' | 'play') => void,
    onShortsAdBlocked?: (info: ShortsAdBlockedInfo) => void,
    onPageStatsChanged?: () => void,
    onNavigateToShort?: ShortsNavigateCallback,
    onDiagnostic?: ShortsDiagnosticCallback
  ) {
    this.onRequestEvaluate = onRequestEvaluate;
    this.onPlayerControl = onPlayerControl;
    this.onPageStatsChanged = onPageStatsChanged;
    this.onNavigateToShort = onNavigateToShort;
    this.onDiagnostic = onDiagnostic;
    this.highlightQueue = new ShortsHighlightQueueController({
      onNavigateToShort: (videoId, direction, hint) =>
        this.navigateToShort(videoId, direction, hint),
      onBeforeNavClick: () => this.sequenceTracker.syncActiveHighlightQueueState(),
    });
    this.sequenceTracker = new ShortsSequenceTracker({
      trackedByVideoId: this.trackedByVideoId,
      blockedResultsByVideoId: this.blockedResultsByVideoId,
      reportedAdKeys: this.reportedAdKeys,
      highlightQueue: this.highlightQueue,
      isActive: () => this.active,
      isMasterEnabled: () => this.masterEnabled,
      isHideShortsAdsEnabled: () => this.hideShortsAds,
      isAnyRuleExecutionEnabled: () => this.isAnyRuleExecutionEnabled(),
      getEvalToken: () => this.getEvalToken(),
      getScanGeneration: () => this.scanGeneration,
      isReelAd: (reel, videoId) => this.adController.isReelAd(reel, videoId),
      resolveReelVideoId: (reel) => this.resolveReelVideoId(reel),
      applyShortsAdBlock: (reel, liveOwnId) =>
        this.adController.applyShortsAdBlock(reel, liveOwnId),
      cleanRecycledReelsNow: () => this.cleanRecycledReelsNow(),
      enforcePausedOnBlockedActive: () => this.playbackGuard.enforcePausedOnBlockedActive(),
      scheduleScan: () => this.scheduleScan(),
      onRequestEvaluate: this.onRequestEvaluate,
      onPageStatsChanged: this.onPageStatsChanged,
    });
    this.adController = new ShortsAdController({
      trackedByVideoId: this.trackedByVideoId,
      sequenceByVideoId: this.sequenceTracker.sequenceByVideoId,
      metaByVideoId: this.sequenceTracker.metaByVideoId,
      elementToVideoId: this.elementToVideoId,
      reportedAdKeys: this.reportedAdKeys,
      revealStore: this.revealStore,
      highlightQueue: this.highlightQueue,
      isActive: () => this.active,
      isAnyRuleExecutionEnabled: () => this.isAnyRuleExecutionEnabled(),
      isHideShortsAdsEnabled: () => this.hideShortsAds,
      getRuleSetHash: () => this.ruleSetHash,
      isConfirmedOrganicVideoId: (videoId) =>
        this.sequenceTracker.isConfirmedOrganicVideoId(videoId),
      isOwnedByAnotherConnectedReel: (videoId, reel) =>
        this.isOwnedByAnotherConnectedReel(videoId, reel),
      resolveReelVideoId: (reel) => this.resolveReelVideoId(reel),
      mountRevealedBlockedShort: (reel, videoId, matchedFilters, isAd) =>
        this.mountRevealedBlockedShort(reel, videoId, matchedFilters, isAd),
      observeReelResize: (el) => this.resizeManager.observeReelResize(el),
      releasePlaybackLock: () => this.playbackGuard.releasePlaybackLock(),
      handleRelevantShortsMutation: () => this.handleRelevantShortsMutation(),
      onPlayerControl: this.onPlayerControl,
      onShortsAdBlocked,
      onPageStatsChanged: this.onPageStatsChanged,
      onDiagnostic: this.onDiagnostic,
    });
    this.playbackGuard = new ShortsPlaybackGuard({
      isActive: () => this.active,
      isAnyRuleExecutionEnabled: () => this.isAnyRuleExecutionEnabled(),
      getActiveBlockedShort: () => this.getActiveBlockedShort(),
      wasReelTrackedAsAd: (reel) => this.adController.wasReelTrackedAsAd(reel),
      markAdReelLeft: (reel) => this.adController.markAdReelLeft(reel),
      onPlayerControl: this.onPlayerControl,
    });
  }

  public onShortsNavigateDone(_videoId: string, found: boolean): void {
    this.highlightQueue.clearPendingNav();
    if (!this.active) return;
    this.cleanRecycledReelsNow();
    this.sequenceTracker.syncActiveHighlightQueueState();
    this.playbackGuard.enforcePausedOnBlockedActive();
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => {
        if (this.active) {
          this.sequenceTracker.syncActiveHighlightQueueState();
        }
      });
    }
    if (!found) {
      this.scheduleScan();
    }
  }

  private navigateToShort(
    videoId: string,
    direction: 'prev' | 'next',
    hint?: ShortsHighlightNavHint
  ): void {
    if (!VALID_SHORT_ID_RE.test(videoId)) return;
    if (this.onNavigateToShort) {
      this.onNavigateToShort(videoId, direction, hint);
      return;
    }
    const tracked = this.trackedByVideoId.get(videoId);
    if (tracked?.element.isConnected) {
      try {
        tracked.element.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      } catch {
        tracked.element.scrollIntoView?.();
      }
      return;
    }
    for (const reel of document.querySelectorAll<HTMLElement>(YT_SELECTORS.shortsRenderer)) {
      if (this.resolveReelVideoId(reel) === videoId) {
        try {
          reel.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
        } catch {
          reel.scrollIntoView?.();
        }
        return;
      }
    }
  }

  public ingestSequenceShorts(items: ShortsSequenceItem[]): void {
    this.sequenceTracker.ingestSequenceShorts(items);
  }

  public ingestVideoMeta(videoId: string, meta: ShortMetaFallback): void {
    this.sequenceTracker.ingestVideoMeta(videoId, meta);
  }

  private getEvalToken(): string {
    return this.ruleSetHash || '__initial__';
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
    for (const rec of this.trackedByVideoId.values()) {
      if (!rec.element.isConnected) continue;
      if (rec.isAdBlock) {
        if (this.hideShortsAds) {
          scannedIds.add(rec.videoId);
          blockedIds.add(rec.videoId);
        }
        continue;
      }
      if (!this.masterEnabled) continue;
      const res = rec.lastResult;
      if (!res) continue;
      if (this.ruleSetHash && res.ruleSetHash && res.ruleSetHash !== this.ruleSetHash) continue;
      scannedIds.add(rec.videoId);
      if (res.topFilter) {
        blockedIds.add(rec.videoId);
      } else if (res.topHighlighter) {
        highlightedIds.add(rec.videoId);
      }
    }
    if (!this.masterEnabled) {
      return { scannedIds, blockedIds, highlightedIds };
    }
    for (const seq of this.sequenceTracker.sequenceByVideoId.values()) {
      if (scannedIds.has(seq.videoId)) continue;
      if (this.sequenceTracker.metaByVideoId.get(seq.videoId)?.isAd) continue;
      const res = seq.lastResult;
      if (!res) continue;
      if (this.ruleSetHash && res.ruleSetHash && res.ruleSetHash !== this.ruleSetHash) continue;
      scannedIds.add(seq.videoId);
      if (res.topFilter) {
        blockedIds.add(seq.videoId);
      } else if (res.topHighlighter) {
        highlightedIds.add(seq.videoId);
      }
    }
    return { scannedIds, blockedIds, highlightedIds };
  }

  private clearRevealedStateForReel(
    reel: HTMLElement,
    primaryId: string,
    matchedRuleIds?: string[]
  ): void {
    const clearedIds = this.revealStore.clearRevealedStateForReel({
      reel,
      primaryId,
      elementToVideoId: this.elementToVideoId,
      adKeyByElement: this.adController.adKeyByElement,
      trackedByVideoId: this.trackedByVideoId,
      resolvedVideoId: this.resolveReelVideoId(reel),
    });
    if (matchedRuleIds && matchedRuleIds.length > 0 && clearedIds.length > 0) {
      this.revealStore.forgetRememberedLocal(clearedIds, matchedRuleIds);
      this.onForgetRevealed?.(clearedIds, matchedRuleIds);
    }
  }

  private mountRevealedBlockedShort(
    reel: HTMLElement,
    videoId: string,
    matchedFilters: RuleMatch[],
    isAd: boolean
  ): void {
    mountRevealedBlockedShort(
      {
        ruleSetHash: this.ruleSetHash,
        trackedByVideoId: this.trackedByVideoId,
        maskedAdReels: this.adController.maskedAdReels,
        clearRevealedStateForReel: (r, id, matchedRuleIds) =>
          this.clearRevealedStateForReel(r, id, matchedRuleIds),
        applyShortsAdBlock: (r, liveOwnId) => this.adController.applyShortsAdBlock(r, liveOwnId),
        enforcePausedOnBlockedActive: () => this.playbackGuard.enforcePausedOnBlockedActive(),
        reapplyEvaluationResult: (res) => this.applyEvaluationResult(res),
        observeReelResize: (el) => this.resizeManager.observeReelResize(el),
      },
      reel,
      videoId,
      matchedFilters,
      isAd
    );
  }

  private syncAllBlockedMaskSizes(): void {
    syncAllBlockedMaskSizes(this.trackedByVideoId, (videoId, result) =>
      this.revealStore.isResultFullyRevealed(videoId, result)
    );
  }

  public start(ruleSetHash: string, masterEnabled: boolean, hideShortsAds = false): void {
    const hashChanged = Boolean(this.ruleSetHash) && ruleSetHash !== this.ruleSetHash;
    this.stop();
    if (hashChanged) {
      // Keep revealedRuleKeys (${videoId}:${ruleId}) intact while allowing newly added filter rules to trigger
      this.revealStore.revealedIds.clear();
    }
    this.active = true;
    this.ruleSetHash = ruleSetHash;
    this.masterEnabled = masterEnabled;
    this.hideShortsAds = hideShortsAds;

    for (const ev of CAPTURE_MEDIA_EVENTS) {
      document.addEventListener(ev, this.playbackGuard.handleGlobalMediaEvent, true);
    }
    document.addEventListener('scroll', this.handleShortsScroll, { capture: true, passive: true });
    window.addEventListener('resize', this.handleWindowResize);

    this.resizeManager.start(
      () => this.active,
      () => this.syncAllBlockedMaskSizes()
    );

    this.mutationObserver = new MutationObserver((mutations) => {
      if (!this.active || typeof Element === 'undefined') return;
      if (!isRelevantShortsMutation(mutations)) return;
      this.handleRelevantShortsMutation();
    });
    this.mutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        'is-active',
        'is-ad',
        'hidden',
        'data-video-id',
        'data-ytai-reel-vid',
        'data-ytai-reel-ad',
      ],
    });

    this.adController.syncObservedShortsPlayer();
    this.scanNow();
    this.sequenceTracker.syncActiveHighlightQueueState();
    this.sequenceTracker.dispatchUpcomingSequenceShorts();
  }

  private runMutationSyncPass(): void {
    if (!this.active) return;
    // Synchronously strip stale masks on recycled reels (0ms latency) and hide newly appeared ads before evaluating playback lock!
    this.adController.syncPlayerAdStateTracking();
    this.cleanRecycledReelsNow();
    this.adController.syncActiveAdNow();
    this.playbackGuard.enforcePausedOnBlockedActive();
    this.sequenceTracker.syncActiveHighlightQueueState();
    this.syncAllBlockedMaskSizes();
    this.scheduleScan();
  }

  private handleRelevantShortsMutation(): void {
    // Leading-edge 0ms pass for normal state changes, capped per animation frame so a heavy
    // YouTube DOM mutation storm coalesces into a single rAF pass and can never freeze the tab.
    if (this.mutationSyncBurstCount < MAX_SYNC_MUTATIONS_PER_FRAME) {
      this.mutationSyncBurstCount++;
      this.runMutationSyncPass();
    } else {
      this.mutationSyncTrailingPending = true;
    }
    if (this.mutationSyncRaf === null) {
      const flush = () => {
        this.mutationSyncRaf = null;
        this.mutationSyncBurstCount = 0;
        const hadTrailing = this.mutationSyncTrailingPending;
        this.mutationSyncTrailingPending = false;
        if (hadTrailing && this.active) {
          this.runMutationSyncPass();
        }
      };
      if (typeof window.requestAnimationFrame === 'function') {
        this.mutationSyncRaf = window.requestAnimationFrame(flush);
      } else {
        this.mutationSyncRaf = window.setTimeout(flush, 16);
      }
    }
  }

  public stop(): void {
    this.active = false;
    if (this.scanTimer !== null) {
      window.clearTimeout(this.scanTimer);
      this.scanTimer = null;
    }
    if (this.scrollSyncRaf !== null && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(this.scrollSyncRaf);
      this.scrollSyncRaf = null;
    }
    if (this.mutationSyncRaf !== null) {
      if (typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(this.mutationSyncRaf);
      } else {
        window.clearTimeout(this.mutationSyncRaf);
      }
      this.mutationSyncRaf = null;
    }
    this.mutationSyncBurstCount = 0;
    this.mutationSyncTrailingPending = false;
    this.resizeManager.stop();
    this.playbackGuard.releasePlaybackLock();

    for (const ev of CAPTURE_MEDIA_EVENTS) {
      document.removeEventListener(ev, this.playbackGuard.handleGlobalMediaEvent, true);
    }
    document.removeEventListener('scroll', this.handleShortsScroll, true);
    window.removeEventListener('resize', this.handleWindowResize);

    this.mutationObserver?.disconnect();
    this.mutationObserver = null;
    this.adController.resetObserversOnStop();
    for (const rec of this.trackedByVideoId.values()) {
      removeMaskFromCard(rec.element);
      removeRevealedBlockedState(rec.element);
      removeHighlightedShortState(rec.element);
    }
    for (const el of document.querySelectorAll<HTMLElement>(YT_SELECTORS.highlightedShortsRenderer)) {
      removeHighlightedShortState(el);
    }
    this.trackedByVideoId.clear();
    this.adController.clearAllSponsoredShortMasks();
    this.blockedResultsByVideoId.clear();
    this.sequenceTracker.clearOnStop();
    this.highlightQueue.clear();
    this.lastDiagSig = '';
    this.onPageStatsChanged?.();
    // Intentionally preserve `revealedIds` and `revealedRuleKeys` for the tab session
    // so revealed Shorts stay revealed even if YouTube navigates or recycles DOM nodes.
  }

  /**
   * Called when scrolling between Shorts inside `/shorts/*` without leaving the Shorts surface.
   * Preserves all pre-evaluated masks and immediately enforces pause/mute on the newly active Short.
   */
  public onShortsUrlChanged(): void {
    if (!this.active) return;
    this.scanGeneration++;
    this.adController.syncPlayerAdStateTracking();
    this.cleanRecycledReelsNow();
    this.adController.syncActiveAdNow();
    this.playbackGuard.enforcePausedOnBlockedActive();
    this.syncAllBlockedMaskSizes();
    this.sequenceTracker.syncActiveHighlightQueueState();
    this.sequenceTracker.dispatchUpcomingSequenceShorts();
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => {
        if (this.active) {
          this.adController.syncPlayerAdStateTracking();
          this.cleanRecycledReelsNow();
          this.adController.syncActiveAdNow();
          this.playbackGuard.enforcePausedOnBlockedActive();
          this.syncAllBlockedMaskSizes();
          this.sequenceTracker.syncActiveHighlightQueueState();
        }
      });
    }
    this.scheduleScan();
  }

  public onRulesOrSettingsUpdated(
    ruleSetHash: string,
    masterEnabled: boolean,
    hideShortsAds = this.hideShortsAds
  ): void {
    const hashChanged = Boolean(this.ruleSetHash) && ruleSetHash !== this.ruleSetHash;
    const resumedFromDisabled = !this.masterEnabled && masterEnabled;
    this.ruleSetHash = ruleSetHash;
    this.masterEnabled = masterEnabled;
    this.hideShortsAds = hideShortsAds;
    if (hashChanged) {
      this.revealStore.revealedIds.clear();
      this.revealStore.revealedRuleKeys.clear();
      this.blockedResultsByVideoId.clear();
    }
    if (!this.active) return;

    if (!masterEnabled) {
      this.blockedResultsByVideoId.clear();
      this.highlightQueue.clear();
      for (const [vid, rec] of [...this.trackedByVideoId]) {
        if (rec.isAdBlock && hideShortsAds) continue;
        rec.blockedResult = undefined;
        removeMaskFromCard(rec.element);
        removeRevealedBlockedState(rec.element);
        removeHighlightedShortState(rec.element);
        this.trackedByVideoId.delete(vid);
      }
      if (!hideShortsAds) {
        this.adController.clearAllSponsoredShortMasks();
        this.lastDiagSig = '';
        this.playbackGuard.releasePlaybackLock();
        this.onPageStatsChanged?.();
        return;
      }
      this.scanNow();
      this.playbackGuard.enforcePausedOnBlockedActive();
      this.onPageStatsChanged?.();
      return;
    }

    if (hashChanged || resumedFromDisabled) {
      if (hashChanged) {
        this.highlightQueue.clearHighlightsOnly();
      }
      this.sequenceTracker.resetForRulesChange(true);
    } else {
      this.sequenceTracker.resetForRulesChange(false);
    }

    if (!hideShortsAds) {
      this.adController.clearAllSponsoredShortMasks();
      this.playbackGuard.enforcePausedOnBlockedActive();
      this.onPageStatsChanged?.();
    }

    for (const rec of this.trackedByVideoId.values()) {
      if (!rec.element.isConnected) continue;
      if (rec.isAdBlock) {
        if (!this.hideShortsAds || !this.adController.isReelAd(rec.element, rec.videoId)) {
          removeMaskFromCard(rec.element);
          removeRevealedBlockedState(rec.element);
          this.trackedByVideoId.delete(rec.videoId);
        }
        continue;
      }
      if (this.adController.isReelAd(rec.element, rec.videoId)) {
        if (this.hideShortsAds) {
          this.adController.applyShortsAdBlock(rec.element, extractReelOwnVideoId(rec.element));
        } else {
          removeMaskFromCard(rec.element);
          removeRevealedBlockedState(rec.element);
          this.trackedByVideoId.delete(rec.videoId);
        }
        continue;
      }
      if (hashChanged || resumedFromDisabled) {
        rec.lastResult = undefined;
        rec.blockedResult = undefined;
        if (hashChanged) {
          removeMaskFromCard(rec.element);
          removeRevealedBlockedState(rec.element);
          removeHighlightedShortState(rec.element);
          this.revealStore.revealedOnElement.delete(rec.element);
        }
      }
      rec.lastEvaluatedHash = '';
    }

    this.scanNow();
    this.sequenceTracker.dispatchUpcomingSequenceShorts();
    this.playbackGuard.enforcePausedOnBlockedActive();
    this.onPageStatsChanged?.();
  }

  public applyEvaluationResult(
    rawResult: VideoEvaluationResult,
    resolvedMeta?: { title?: string; channelName?: string }
  ): void {
    const ctx: ShortsResultApplyContext = {
      active: this.active,
      masterEnabled: this.masterEnabled,
      hideShortsAds: this.hideShortsAds,
      ruleSetHash: this.ruleSetHash,
      evalToken: this.getEvalToken(),
      trackedByVideoId: this.trackedByVideoId,
      blockedResultsByVideoId: this.blockedResultsByVideoId,
      sequenceByVideoId: this.sequenceTracker.sequenceByVideoId,
      metaByVideoId: this.sequenceTracker.metaByVideoId,
      elementToVideoId: this.elementToVideoId,
      maskedAdReels: this.adController.maskedAdReels,
      revealStore: this.revealStore,
      highlightQueue: this.highlightQueue,
      resolveReelVideoId: (reel) => this.resolveReelVideoId(reel),
      isOwnedByAnotherConnectedReel: (videoId, reel) =>
        this.isOwnedByAnotherConnectedReel(videoId, reel),
      isReelAd: (reel, videoId) => this.adController.isReelAd(reel, videoId),
      isVideoIdConfirmedAd: (reel, videoId, liveOwnId) =>
        this.adController.isVideoIdConfirmedAd(reel, videoId, liveOwnId),
      buildSequenceVideoInput: (videoId) => this.sequenceTracker.buildSequenceVideoInput(videoId),
      applyShortsAdBlock: (reel, liveOwnId) =>
        this.adController.applyShortsAdBlock(reel, liveOwnId),
      clearRevealedStateForReel: (reel, primaryId, matchedRuleIds) =>
        this.clearRevealedStateForReel(reel, primaryId, matchedRuleIds),
      onRememberRevealed: (videoIds, ruleIds) => this.onRememberRevealed?.(videoIds, ruleIds),
      reapplyEvaluationResult: (res) => this.applyEvaluationResult(res),
      observeReelResize: (el) => this.resizeManager.observeReelResize(el),
      syncActiveHighlightQueueState: () => this.sequenceTracker.syncActiveHighlightQueueState(),
      enforcePausedOnBlockedActive: () => this.playbackGuard.enforcePausedOnBlockedActive(),
      releasePlaybackLock: () => this.playbackGuard.releasePlaybackLock(),
      onPlayerControl: this.onPlayerControl,
      onPageStatsChanged: this.onPageStatsChanged,
    };
    applyShortEvaluationResult(ctx, rawResult, resolvedMeta);
  }

  /**
   * Resolves a reel element's videoId without ever consulting the lagging `window.location.pathname`
   * or the shared `#shorts-player` DOM internals.
   */
  private resolveReelVideoId(reel: HTMLElement): string | null {
    const liveOwnId = extractReelOwnVideoId(reel);
    if (liveOwnId) return liveOwnId;
    const mapped = this.elementToVideoId.get(reel);
    if (mapped) return mapped;
    const stamped = reel.getAttribute('data-ytai-short-id');
    if (stamped && VALID_SHORT_ID_RE.test(stamped)) return stamped;
    return null;
  }

  private getBlockedRecordForReel(
    targetReel: HTMLElement,
    allowUrlFallback: boolean
  ): TrackedShort | null {
    const liveOwnId = extractReelOwnVideoId(targetReel);
    const targetId = this.resolveReelVideoId(targetReel);

    if (targetId) {
      const rec = this.trackedByVideoId.get(targetId);
      if (
        rec?.isAdBlock &&
        (!this.hideShortsAds || !this.adController.isReelAd(targetReel, liveOwnId))
      ) {
        return null;
      }
      if (
        rec?.blockedResult &&
        !this.revealStore.isResultFullyRevealed(rec.videoId, rec.blockedResult) &&
        !this.revealStore.isElementRevealedFor(
          targetReel,
          rec.videoId,
          this.ruleSetHash,
          rec.input.title,
          rec.input.channelName,
          liveOwnId
        ) &&
        (rec.element === targetReel || !rec.element.isConnected || liveOwnId === rec.videoId)
      ) {
        return rec;
      }
      return null;
    }

    // If no own/mapped ID is available yet, check element identity directly
    for (const rec of this.trackedByVideoId.values()) {
      if (rec.element === targetReel) {
        if (
          rec.isAdBlock &&
          (!this.hideShortsAds || !this.adController.isReelAd(targetReel, liveOwnId))
        ) {
          return null;
        }
        if (
          rec.blockedResult &&
          !this.revealStore.isResultFullyRevealed(rec.videoId, rec.blockedResult) &&
          !this.revealStore.isElementRevealedFor(
            targetReel,
            rec.videoId,
            this.ruleSetHash,
            rec.input.title,
            rec.input.channelName,
            liveOwnId
          )
        ) {
          return rec;
        }
        return null;
      }
    }

    // Last-resort URL fallback ONLY if no OTHER connected reel already owns that videoId
    if (allowUrlFallback) {
      const urlId = getCurrentUrlShortId();
      if (urlId) {
        const rec = this.trackedByVideoId.get(urlId);
        if (
          rec?.blockedResult &&
          !this.revealStore.isResultFullyRevealed(rec.videoId, rec.blockedResult) &&
          (!rec.element.isConnected || rec.element === targetReel)
        ) {
          return rec;
        }
      }
    }
    return null;
  }

  /**
   * Pure read-only lookup of whether the currently focused Short is blocked.
   * Uses live viewport dominance during scrolling so moving off a blocked Short unlocks playback
   * smoothly on the first scroll frame instead of persisting until the next Short finishes loading.
   * NEVER mutates `rec.element` and NEVER lets a lagging URL steal another reel's block state.
   */
  private getActiveBlockedShort(): TrackedShort | null {
    const activeReel = getFirstActiveShortsReel();
    const dominant = getViewportDominantReel();

    // 1. If YouTube already reparented #shorts-player into a DIFFERENT reel that is at least as
    //    visible as the outgoing [is-active] reel (before moving [is-active] off the previous
    //    blocked reel!), immediately evaluate the player's host reel so the incoming Short unlocks at 0ms!
    const sharedPlayer = document.querySelector<HTMLElement>('#shorts-player');
    const playerHostReel = sharedPlayer?.closest<HTMLElement>(YT_SELECTORS.shortsRenderer) ?? null;
    if (playerHostReel && playerHostReel !== activeReel) {
      const hostOverlap = getVisibleOverlapPx(playerHostReel);
      const activeOverlap = activeReel
        ? getVisibleOverlapPx(activeReel)
        : { height: 0, visible: 0 };
      if (
        hostOverlap.visible > 0 &&
        (activeOverlap.height < 200 || hostOverlap.visible >= activeOverlap.visible)
      ) {
        return this.getBlockedRecordForReel(playerHostReel, !activeReel);
      }
    }

    // 2. If the user is actively scrolling and another laid-out reel now dominates the viewport
    //    (e.g. scrolled > 50% onto the next Short while YouTube still leaves [is-active] on the
    //    previous blocked Short until the next Short finishes loading), trust the viewport-dominant reel!
    if (dominant) {
      if (!activeReel) {
        return this.getBlockedRecordForReel(dominant.reel, dominant.reel === playerHostReel);
      }
      if (dominant.reel !== activeReel) {
        const activeOverlap = getVisibleOverlapPx(activeReel);
        if (activeOverlap.height >= 200 && dominant.visible > activeOverlap.visible) {
          return this.getBlockedRecordForReel(dominant.reel, false);
        }
      }
    }

    if (activeReel) {
      return this.getBlockedRecordForReel(activeReel, true);
    }

    if (playerHostReel) {
      return this.getBlockedRecordForReel(playerHostReel, true);
    }

    // Fallback only if no `[is-active]` attribute, `#shorts-player` host, OR laid-out viewport reel exist yet
    const urlId = getCurrentUrlShortId();
    if (urlId) {
      const rec = this.trackedByVideoId.get(urlId);
      if (rec?.blockedResult && !this.revealStore.isResultFullyRevealed(rec.videoId, rec.blockedResult)) {
        return rec;
      }
    }
    return null;
  }

  private scheduleScan(): void {
    if (!this.active || this.scanTimer !== null) return;
    this.scanTimer = window.setTimeout(() => {
      this.scanTimer = null;
      this.scanNow();
    }, 25);
  }

  /**
   * Returns true if `videoId` is already owned by a DIFFERENT still-connected reel element
   * (whose own DOM has not switched to another Short). Prevents any duplicate/shared attribute
   * or lagging URL from ever copying one Short's block overlay onto a neighboring Short!
   */
  private isOwnedByAnotherConnectedReel(
    videoId: string,
    reel: HTMLElement,
    liveOwnerByVideoId?: Map<string, HTMLElement>
  ): boolean {
    const liveOwner = liveOwnerByVideoId?.get(videoId);
    if (liveOwner && liveOwner !== reel && liveOwner.isConnected) {
      return true;
    }
    const tracked = this.trackedByVideoId.get(videoId);
    if (tracked && tracked.element !== reel && tracked.element.isConnected) {
      const ownerLiveId = extractReelOwnVideoId(tracked.element);
      if (!ownerLiveId || ownerLiveId === videoId) {
        return true;
      }
    }
    return false;
  }

  private buildScanContext(): ShortsReelScanContext {
    return {
      masterEnabled: this.masterEnabled,
      hideShortsAds: this.hideShortsAds,
      ruleSetHash: this.ruleSetHash,
      evalToken: this.getEvalToken(),
      scanGeneration: this.scanGeneration,
      localRules: this.localRules,
      localAiEnabled: this.localAiEnabled,
      trackedByVideoId: this.trackedByVideoId,
      blockedResultsByVideoId: this.blockedResultsByVideoId,
      sequenceByVideoId: this.sequenceTracker.sequenceByVideoId,
      metaByVideoId: this.sequenceTracker.metaByVideoId,
      elementToVideoId: this.elementToVideoId,
      adKeyByElement: this.adController.adKeyByElement,
      reportedAdKeys: this.adController.reportedAdKeys,
      revealStore: this.revealStore,
      highlightQueue: this.highlightQueue,
      resolveReelVideoId: (reel) => this.resolveReelVideoId(reel),
      isOwnedByAnotherConnectedReel: (videoId, reel, liveOwnerByVideoId) =>
        this.isOwnedByAnotherConnectedReel(videoId, reel, liveOwnerByVideoId),
      isConfirmedOrganicVideoId: (videoId) =>
        this.sequenceTracker.isConfirmedOrganicVideoId(videoId),
      isReelAd: (reel, videoId) => this.adController.isReelAd(reel, videoId),
      isVideoIdConfirmedAd: (reel, videoId, liveOwnId) =>
        this.adController.isVideoIdConfirmedAd(reel, videoId, liveOwnId),
      buildSequenceVideoInput: (videoId, item) =>
        this.sequenceTracker.buildSequenceVideoInput(videoId, item),
      applyShortsAdBlock: (reel, liveOwnId) =>
        this.adController.applyShortsAdBlock(reel, liveOwnId),
      applyEvaluationResult: (result) => this.applyEvaluationResult(result),
      mountRevealedBlockedShort: (reel, videoId, matchedFilters, isAd) =>
        this.mountRevealedBlockedShort(reel, videoId, matchedFilters, isAd),
      observeReelResize: (el) => this.resizeManager.observeReelResize(el),
      unobserveReelResize: (el) => this.resizeManager.unobserveReelResize(el),
      syncActiveHighlightQueueState: () => this.sequenceTracker.syncActiveHighlightQueueState(),
      dispatchUpcomingSequenceShorts: () => this.sequenceTracker.dispatchUpcomingSequenceShorts(),
      enforcePausedOnBlockedActive: () => this.playbackGuard.enforcePausedOnBlockedActive(),
      onRequestEvaluate: this.onRequestEvaluate,
      onPageStatsChanged: this.onPageStatsChanged,
    };
  }

  private cleanRecycledReelsNow(): void {
    cleanRecycledReelsNow(this.buildScanContext());
  }

  public scanNow(): void {
    if (!this.active || !this.isAnyRuleExecutionEnabled()) return;

    this.adController.pruneDisconnectedReels((el) => this.resizeManager.unobserveReelResize(el));
    this.adController.syncObservedShortsPlayer();
    const reels = scanShortsReelsNow(this.buildScanContext());
    this.lastDiagSig = emitShortsScanDiagnostic({
      reels,
      trackedByVideoId: this.trackedByVideoId,
      sequenceTotal: this.sequenceTracker.sequenceByVideoId.size,
      hideShortsAds: this.hideShortsAds,
      lastDiagSig: this.lastDiagSig,
      onDiagnostic: this.onDiagnostic,
    });
  }
}
