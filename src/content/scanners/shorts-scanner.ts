import { mergeStructuredVideoInfo } from '../../shared/description-utils';
import type { ShortsSequenceItem } from '../../shared/messages';
import { evaluateStage0Deterministic } from '../../shared/stage0-fastpath';
import {
  SHORTS_AD_RULE_ID,
  SHORTS_AD_RULE_NAME,
  type Rule,
  type RuleMatch,
  type VideoCardInput,
  type VideoEvaluationResult,
} from '../../shared/types';
import {
  applyRevealedBlockedState,
  mountMaskOnCard,
  removeMaskFromCard,
  removeRevealedBlockedState,
} from '../renderers/mask-overlay';
import {
  applyHighlightedShortState,
  removeHighlightedShortState,
  ShortsHighlightQueueController,
  type ShortsHighlightNavHint,
} from '../renderers/shorts-highlight';
import {
  detectShortsAdReason,
  extractOwnReelThumbnailUrl,
  extractPreloadedShortInput,
  extractReelOwnVideoId,
  extractShortDomText,
  extractShortsAdMeta,
  hasOwnReelPreloadSignal,
  hasShortsPlayerAdState,
  hasVisibleOrganicShortsChannel,
  isStandaloneShortsReelElement,
  type ShortDomStaleGuard,
  type ShortMetaFallback,
  type ShortsAdDetectionReason,
  YT_SELECTORS,
} from '../selectors';

interface TrackedShort {
  videoId: string;
  element: HTMLElement;
  input: VideoCardInput;
  lastEvaluatedHash: string;
  blockedResult?: VideoEvaluationResult;
  lastResult?: VideoEvaluationResult;
  isAdBlock?: boolean;
  adMatch?: RuleMatch;
}

interface SequenceShortRecord {
  videoId: string;
  sequenceOrder: number;
  input: VideoCardInput;
  lastEvaluatedHash: string;
  lastResult?: VideoEvaluationResult;
}

const CAPTURE_MEDIA_EVENTS = ['play', 'playing', 'loadeddata', 'canplay', 'timeupdate'] as const;
const MAX_CACHED_META = 400;
const MAX_STORED_SEQUENCE = 150;
const MAX_SEQUENCE_LOOKAHEAD = 15;
const VALID_SHORT_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const YTAI_OWN_ROLES_SELECTOR =
  '[data-ytai-role="mask-overlay"], [data-ytai-role="revealed-shorts-frame"], [data-ytai-role="rehide-chip"], [data-ytai-role="revealed-filter-pills"], [data-ytai-role="highlighted-shorts-frame"], [data-ytai-role="highlighted-shorts-pills"], [data-ytai-role="shorts-highlight-queue"], [data-ytai-role="tag-tooltip"]';
const PLAYER_AD_OVERLAY_MUTATION_SELECTOR =
  '.ytp-ad-player-overlay, .ytp-ad-player-overlay-layout, .ytp-ad-badge, .ytp-ad-simple-ad-badge, .ytp-ad-visit-advertiser-button';
const SHORTS_MOUNT_MUTATION_SELECTOR =
  '#shorts-container, ytd-shorts, ytd-reel-video-renderer, ytd-reel-video-renderer-cow, ytd-reel-video-ad-renderer, #shorts-player';
const MAX_SYNC_MUTATIONS_PER_FRAME = 3;
const PAUSE_CONTROL_COOLDOWN_MS = 150;
const MEDIA_PAUSE_BURST_WINDOW_MS = 200;
const MAX_SYNC_MEDIA_PAUSES_PER_WINDOW = 3;
const POST_AD_PLAYER_STATE_COOLDOWN_MS = 1200;
const SHORTS_FRAME_SELECTORS = [
  '#shorts-player',
  'ytd-player#player',
  '#player-container',
  '#short-video-container',
  '.player-container',
  '.player-wrapper',
  '.reel-video-in-sequence-thumbnail',
  'video.html5-main-video',
] as const;

/**
 * Evaluates active and preloaded YouTube Shorts (`ytd-reel-video-renderer`) plus upcoming
 * `reel_watch_sequence` Shorts so matching Shorts are immediately highlighted or masked,
 * and upcoming/passed highlighted Shorts populate the floating Prev/Next queue bar.
 */
export class PreloadedShortsScanner {
  private readonly onRequestEvaluate: (videos: VideoCardInput[]) => void;
  private readonly onPlayerControl?: (action: 'pause' | 'play') => void;
  private readonly onShortsAdBlocked?: (info: {
    videoId: string;
    title: string;
    channelName: string;
    reason?: ShortsAdDetectionReason | 'meta_is_ad';
    isCow?: boolean;
  }) => void;
  private readonly onPageStatsChanged?: () => void;
  private readonly onNavigateToShort?: (
    videoId: string,
    direction: 'prev' | 'next',
    hint?: ShortsHighlightNavHint
  ) => void;
  private readonly onDiagnostic?: (
    level: 'debug' | 'info' | 'warn',
    event: string,
    message: string,
    data?: Record<string, unknown>
  ) => void;
  private readonly highlightQueue: ShortsHighlightQueueController;
  private readonly trackedByVideoId = new Map<string, TrackedShort>();
  private readonly blockedResultsByVideoId = new Map<string, VideoEvaluationResult>();
  private readonly sequenceByVideoId = new Map<string, SequenceShortRecord>();
  private nextSequenceOrder = 0;
  private readonly elementToVideoId = new WeakMap<HTMLElement, string>();
  /** Outgoing DOM title/channel captured when YouTube recycles a reel element to a new videoId */
  private readonly recycledStaleDomByElement = new WeakMap<
    HTMLElement,
    { outgoingVideoId: string; staleTitles: Set<string>; staleChannels: Set<string> }
  >();
  private readonly adKeyByElement = new WeakMap<HTMLElement, string>();
  private readonly reportedAdKeys = new Set<string>();
  private readonly maskedAdReels = new Set<HTMLElement>();
  private adKeySeq = 0;
  /** Persisted across stop()/start() in this tab so revealed Shorts stay revealed after skipping/re-scrolling */
  private readonly revealedRuleKeys = new Set<string>();
  private readonly revealedIds = new Set<string>();
  private readonly revealedOnElement = new WeakMap<
    HTMLElement,
    {
      videoId: string;
      hadAuthoritativeId: boolean;
      title: string;
      channelName: string;
      ruleSetHash: string;
      ruleIds: string[];
    }
  >();
  private readonly metaByVideoId = new Map<string, ShortMetaFallback>();
  private readonly mutedVideos = new Map<HTMLVideoElement, boolean>();
  private readonly hiddenPlayerEls = new Set<HTMLElement>();

  private mutationObserver: MutationObserver | null = null;
  private playerClassObserver: MutationObserver | null = null;
  private observedShortsPlayer: HTMLElement | null = null;
  private lastObservedPlayerAdState = false;
  private lastObservedPlayerHostReel: HTMLElement | null = null;
  private playerAdStateOwnerReel: HTMLElement | null = null;
  private playerAdStateOwnerVideoId: string | null = null;
  private lastRevealedAdReel: HTMLElement | null = null;
  private lastAdReelLeftAt = 0;
  private lastAdReelElement: HTMLElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private observedResizeEls = new WeakSet<Element>();
  private resizeSyncRaf: number | null = null;
  private scanTimer: number | null = null;
  private pauseGuardTimer: number | null = null;
  private scrollSyncRaf: number | null = null;
  private mutationSyncRaf: number | null = null;
  private mutationSyncBurstCount = 0;
  private mutationSyncTrailingPending = false;
  private lastPauseControlAt = 0;
  private mediaPauseBurstCount = 0;
  private mediaPauseBurstWindowStart = 0;
  private lockedBlockedReel: HTMLElement | null = null;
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

  private readonly handleGlobalMediaEvent = (event: Event): void => {
    if (!this.active || !this.isAnyRuleExecutionEnabled()) return;
    const now = Date.now();
    const target = event.target;
    if (
      this.mediaPauseBurstCount >= MAX_SYNC_MEDIA_PAUSES_PER_WINDOW &&
      now - this.mediaPauseBurstWindowStart < MEDIA_PAUSE_BURST_WINDOW_MS
    ) {
      const targetReel =
        target instanceof HTMLVideoElement
          ? target.closest<HTMLElement>(YT_SELECTORS.shortsRenderer)
          : null;
      if (this.isLockedBlockedReelStillCurrent(targetReel)) {
        if (target instanceof HTMLVideoElement) {
          if (!this.mutedVideos.has(target)) {
            this.mutedVideos.set(target, target.muted);
          }
          if (!target.muted) {
            target.muted = true;
          }
        }
        this.ensurePauseGuardTimer();
        return;
      }
    }
    const blocked = this.getActiveBlockedShort();
    if (!blocked) {
      this.releasePlaybackLock(true);
      return;
    }
    if (now - this.mediaPauseBurstWindowStart >= MEDIA_PAUSE_BURST_WINDOW_MS) {
      this.mediaPauseBurstWindowStart = now;
      this.mediaPauseBurstCount = 0;
    }
    if (target instanceof HTMLVideoElement) {
      const targetReel = target.closest<HTMLElement>(YT_SELECTORS.shortsRenderer);
      if (!targetReel || targetReel === blocked.element) {
        if (!this.mutedVideos.has(target)) {
          this.mutedVideos.set(target, target.muted);
        }
        if (!target.muted) {
          target.muted = true;
        }
        // Circuit-breaker: if YouTube's ad player synchronously re-fires play/playing in a tight
        // tug-of-war on pause(), keep the video muted & hidden and defer the next pause to the
        // 150ms pauseGuardTimer so we can never lock up the tab in a synchronous event loop.
        if (this.mediaPauseBurstCount >= MAX_SYNC_MEDIA_PAUSES_PER_WINDOW) {
          this.ensurePauseGuardTimer();
          return;
        }
        this.mediaPauseBurstCount++;
        this.muteAndPauseVideo(target);
        this.enforcePausedOnBlockedActive(target, blocked);
        return;
      }
    }
    if (this.mediaPauseBurstCount >= MAX_SYNC_MEDIA_PAUSES_PER_WINDOW) {
      this.ensurePauseGuardTimer();
      return;
    }
    this.mediaPauseBurstCount++;
    this.enforcePausedOnBlockedActive(undefined, blocked);
  };

  private readonly handleWindowResize = (): void => {
    if (!this.active) return;
    this.syncAllBlockedMaskSizes();
  };

  private readonly handleShortsScroll = (): void => {
    if (!this.active || !this.isAnyRuleExecutionEnabled()) return;
    const prevLocked = this.lockedBlockedReel;
    // Immediately check viewport-dominant reel & #shorts-player host so scrolling off a blocked Short
    // releases the playback lock on the very first scroll frame instead of waiting for load/is-active!
    this.syncPlayerAdStateTracking();
    this.cleanRecycledReelsNow();
    this.syncActiveAdNow();
    this.enforcePausedOnBlockedActive();
    const dominantNow = this.getViewportDominantReel();
    if (dominantNow && dominantNow.reel !== prevLocked) {
      this.scanGeneration++;
      this.scheduleScan();
    }
    if (this.scrollSyncRaf === null && typeof window.requestAnimationFrame === 'function') {
      this.scrollSyncRaf = window.requestAnimationFrame(() => {
        this.scrollSyncRaf = null;
        if (!this.active) return;
        this.syncPlayerAdStateTracking();
        this.cleanRecycledReelsNow();
        this.syncActiveAdNow();
        this.enforcePausedOnBlockedActive();
        this.syncActiveHighlightQueueState();
      });
    }
  };

  public setLocalFastPathConfig(rules: Rule[], aiEnabled: boolean): void {
    this.localRules = rules;
    this.localAiEnabled = aiEnabled;
  }

  constructor(
    onRequestEvaluate: (videos: VideoCardInput[]) => void,
    onPlayerControl?: (action: 'pause' | 'play') => void,
    onShortsAdBlocked?: (info: {
      videoId: string;
      title: string;
      channelName: string;
      reason?: ShortsAdDetectionReason | 'meta_is_ad';
      isCow?: boolean;
    }) => void,
    onPageStatsChanged?: () => void,
    onNavigateToShort?: (
      videoId: string,
      direction: 'prev' | 'next',
      hint?: ShortsHighlightNavHint
    ) => void,
    onDiagnostic?: (
      level: 'debug' | 'info' | 'warn',
      event: string,
      message: string,
      data?: Record<string, unknown>
    ) => void
  ) {
    this.onRequestEvaluate = onRequestEvaluate;
    this.onPlayerControl = onPlayerControl;
    this.onShortsAdBlocked = onShortsAdBlocked;
    this.onPageStatsChanged = onPageStatsChanged;
    this.onNavigateToShort = onNavigateToShort;
    this.onDiagnostic = onDiagnostic;
    this.highlightQueue = new ShortsHighlightQueueController({
      onNavigateToShort: (videoId, direction, hint) =>
        this.navigateToShort(videoId, direction, hint),
      onBeforeNavClick: () => this.syncActiveHighlightQueueState(),
    });
  }

  public onShortsNavigateDone(_videoId: string, found: boolean): void {
    this.highlightQueue.clearPendingNav();
    if (!this.active) return;
    this.cleanRecycledReelsNow();
    this.syncActiveHighlightQueueState();
    this.enforcePausedOnBlockedActive();
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => {
        if (this.active) {
          this.syncActiveHighlightQueueState();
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

  private getFirstActiveShortsReel(): HTMLElement | null {
    for (const el of document.querySelectorAll<HTMLElement>(YT_SELECTORS.activeShortsRenderer)) {
      if (isStandaloneShortsReelElement(el)) return el;
    }
    return null;
  }

  private getActiveReelElement(): HTMLElement | null {
    const attrActive = this.getFirstActiveShortsReel();
    const dominant = this.getViewportDominantReel();
    if (dominant) {
      if (!attrActive) {
        return dominant.reel;
      }
      if (dominant.reel !== attrActive) {
        const activeOverlap = this.getVisibleOverlapPx(attrActive);
        if (activeOverlap.height >= 200 && dominant.visible > activeOverlap.visible) {
          return dominant.reel;
        }
      }
    }
    if (attrActive) {
      return attrActive;
    }
    const playerHostReel =
      document.querySelector<HTMLElement>('#shorts-player')?.closest<HTMLElement>(
        YT_SELECTORS.shortsRenderer
      ) ?? null;
    if (playerHostReel?.isConnected) {
      return playerHostReel;
    }
    const cowReels = document.querySelectorAll<HTMLElement>('ytd-reel-video-renderer-cow');
    if (cowReels.length === 1 && cowReels[0].isConnected) {
      return cowReels[0];
    }
    return null;
  }

  private getActiveShortVideoId(): string | null {
    const activeReel = this.getActiveReelElement();
    if (activeReel) {
      if (this.isReelAd(activeReel)) return null;
      const id = this.resolveReelVideoId(activeReel);
      if (id && VALID_SHORT_ID_RE.test(id)) return id;
    }
    return this.getCurrentUrlShortId();
  }

  /**
   * Synchronizes the live DOM reel order top-to-bottom AND exact active Short position
   * (including fractional anchoring between neighbors when currently viewing a Shorts Ad or
   * temporarily unhydrated reel so the queue position marker never jumps out of place).
   */
  private getShortsReels(): HTMLElement[] {
    const out: HTMLElement[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(YT_SELECTORS.shortsRenderer)) {
      if (isStandaloneShortsReelElement(el)) {
        out.push(el);
      }
    }
    return out;
  }

  private syncActiveHighlightQueueState(): void {
    if (!this.active || !this.masterEnabled) return;
    const reels = this.getShortsReels();
    const activeReel = this.getActiveReelElement();
    const domOrderedIds: string[] = [];
    const organicIdByReelIdx: Array<string | null> = [];
    let activeDomIdx = -1;

    for (let i = 0; i < reels.length; i++) {
      const reel = reels[i];
      if (reel === activeReel) activeDomIdx = i;
      const rawId = this.resolveReelVideoId(reel);
      const isOrganic =
        Boolean(rawId && VALID_SHORT_ID_RE.test(rawId)) && !this.isReelAd(reel, rawId);
      if (isOrganic && rawId) {
        domOrderedIds.push(rawId);
        organicIdByReelIdx.push(rawId);
      } else {
        organicIdByReelIdx.push(null);
      }
    }

    if (domOrderedIds.length > 0) {
      this.highlightQueue.syncTimelineOrder(domOrderedIds, { source: 'dom' });
    }

    let anchorPrevId: string | null = null;
    let anchorNextId: string | null = null;
    if (activeDomIdx !== -1) {
      for (let i = activeDomIdx - 1; i >= 0; i--) {
        if (organicIdByReelIdx[i]) {
          anchorPrevId = organicIdByReelIdx[i];
          break;
        }
      }
      for (let i = activeDomIdx + 1; i < organicIdByReelIdx.length; i++) {
        if (organicIdByReelIdx[i]) {
          anchorNextId = organicIdByReelIdx[i];
          break;
        }
      }
    }

    const activeId =
      activeDomIdx !== -1
        ? organicIdByReelIdx[activeDomIdx] ??
          (activeReel && !this.isReelAd(activeReel) ? this.getCurrentUrlShortId() : null)
        : this.getCurrentUrlShortId();

    this.highlightQueue.setActiveVideo(activeId, anchorPrevId, anchorNextId);
  }

  private buildSequenceVideoInput(
    videoId: string,
    item?: Partial<ShortsSequenceItem>
  ): VideoCardInput {
    const meta = this.metaByVideoId.get(videoId);
    const title = (item?.title || meta?.title || '').trim();
    const channelName = (item?.channelName || meta?.channelName || '').trim();
    const thumbnailUrl =
      item?.thumbnailUrl || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
    return {
      videoId,
      surface: 'shorts',
      title,
      channelName,
      description: meta?.description || undefined,
      tags: meta?.tags && meta.tags.length > 0 ? meta.tags : undefined,
      category: meta?.category || undefined,
      structuredInfo:
        meta?.structuredInfo && meta.structuredInfo.length > 0 ? meta.structuredInfo : undefined,
      isLive: meta?.isLive || undefined,
      isAgeRestricted: meta?.isAgeRestricted || undefined,
      metadataFromPage: meta?.metadataFromPage || undefined,
      thumbnailUrl,
      videoUrl: `https://www.youtube.com/shorts/${videoId}`,
      priority: 2,
    };
  }

  /**
   * Ingests upcoming Short IDs intercepted from YouTube's `/youtubei/v1/reel/reel_watch_sequence`
   * response (or `<ytd-shorts>` sequence data) so Shorts ahead of the DOM get evaluated in the
   * background and populate the floating Highlighted Shorts queue.
   */
  public ingestSequenceShorts(items: ShortsSequenceItem[]): void {
    if (!Array.isArray(items) || items.length === 0) return;
    const orderedIds: string[] = [];
    let unblockedTrackedAd = false;
    for (const item of items) {
      const videoId = item?.videoId;
      if (!videoId || !VALID_SHORT_ID_RE.test(videoId)) continue;
      orderedIds.push(videoId);
      const existingTracked = this.trackedByVideoId.get(videoId);
      if (existingTracked?.isAdBlock && existingTracked.element.isConnected) {
        if (extractReelOwnVideoId(existingTracked.element) === videoId) {
          existingTracked.element.removeAttribute('data-ytai-reel-ad');
        }
        this.reportedAdKeys.delete(videoId);
        unblockedTrackedAd = true;
      }

      if (item.title || item.channelName) {
        const prevMeta = this.metaByVideoId.get(videoId);
        this.metaByVideoId.set(videoId, {
          ...prevMeta,
          title: item.title || prevMeta?.title,
          channelName: item.channelName || prevMeta?.channelName,
        });
      }

      const existing = this.sequenceByVideoId.get(videoId);
      if (existing) {
        const mergedInput = this.buildSequenceVideoInput(videoId, {
          videoId,
          title: item.title || existing.input.title,
          channelName: item.channelName || existing.input.channelName,
          thumbnailUrl: item.thumbnailUrl || existing.input.thumbnailUrl,
        });
        existing.input = mergedInput;
        this.highlightQueue.updateMeta(
          videoId,
          mergedInput.title,
          mergedInput.channelName,
          mergedInput.thumbnailUrl
        );
      } else {
        if (this.sequenceByVideoId.size >= MAX_STORED_SEQUENCE) {
          const oldest = this.sequenceByVideoId.keys().next().value;
          if (oldest) this.sequenceByVideoId.delete(oldest);
        }
        this.sequenceByVideoId.set(videoId, {
          videoId,
          sequenceOrder: this.nextSequenceOrder++,
          input: this.buildSequenceVideoInput(videoId, item),
          lastEvaluatedHash: '',
        });
      }
    }

    if (orderedIds.length > 0) {
      // Anchor any currently active/mounted Short (S0) BEFORE appending `reel_watch_sequence`
      // items `[S1..S8]` (which exclude S0) so upcoming Shorts always sort strictly after S0!
      if (this.active && this.masterEnabled) {
        this.syncActiveHighlightQueueState();
      }
      this.highlightQueue.syncTimelineOrder(orderedIds, { source: 'sequence' });
    }

    if (this.active && this.masterEnabled) {
      if (unblockedTrackedAd) {
        this.cleanRecycledReelsNow();
        this.enforcePausedOnBlockedActive();
        this.scheduleScan();
      }
      this.syncActiveHighlightQueueState();
      this.dispatchUpcomingSequenceShorts();
    }
  }

  private getEvalToken(): string {
    return this.ruleSetHash || '__initial__';
  }

  private dispatchUpcomingSequenceShorts(): void {
    if (!this.active || !this.masterEnabled || this.sequenceByVideoId.size === 0) return;

    const evalToken = this.getEvalToken();
    const activeId = this.getActiveShortVideoId();
    const activeTimelineIdx = activeId ? this.highlightQueue.getTimelineIndex(activeId) : -1;
    const activeOrder =
      activeId && this.sequenceByVideoId.has(activeId)
        ? this.sequenceByVideoId.get(activeId)!.sequenceOrder
        : -1;

    const ordered = [...this.sequenceByVideoId.values()].sort((a, b) => {
      const idxA = this.highlightQueue.getTimelineIndex(a.videoId);
      const idxB = this.highlightQueue.getTimelineIndex(b.videoId);
      if (idxA !== -1 && idxB !== -1 && idxA !== idxB) {
        return idxA - idxB;
      }
      return a.sequenceOrder - b.sequenceOrder;
    });

    const toEvaluate: VideoCardInput[] = [];
    let lookaheadCount = 0;

    for (const seq of ordered) {
      const seqTimelineIdx = this.highlightQueue.getTimelineIndex(seq.videoId);
      const isBeforeActive =
        activeTimelineIdx !== -1 && seqTimelineIdx !== -1
          ? seqTimelineIdx < activeTimelineIdx
          : activeOrder !== -1 && seq.sequenceOrder < activeOrder;
      if (isBeforeActive) continue;
      if (this.metaByVideoId.get(seq.videoId)?.isAd) continue;

      const tracked = this.trackedByVideoId.get(seq.videoId);
      if (tracked && tracked.element.isConnected) continue;

      const isActive = Boolean(activeId && seq.videoId === activeId);
      if (!isActive) {
        lookaheadCount++;
        if (lookaheadCount > MAX_SEQUENCE_LOOKAHEAD) break;
      }

      if (seq.lastEvaluatedHash === evalToken) continue;

      seq.input = this.buildSequenceVideoInput(seq.videoId, {
        videoId: seq.videoId,
        title: seq.input.title,
        channelName: seq.input.channelName,
        thumbnailUrl: seq.input.thumbnailUrl,
      });
      if (isActive) {
        seq.input.priority = 0;
        seq.input.visualOrder = 0;
      } else {
        seq.input.priority = 2;
        seq.input.visualOrder = 100 + lookaheadCount;
      }
      seq.input.scanGen = this.scanGeneration;
      seq.lastEvaluatedHash = evalToken;
      toEvaluate.push(seq.input);
    }

    if (toEvaluate.length > 0) {
      toEvaluate.sort(
        (a, b) =>
          a.priority - b.priority ||
          (a.visualOrder ?? Number.MAX_SAFE_INTEGER) - (b.visualOrder ?? Number.MAX_SAFE_INTEGER)
      );
      this.onRequestEvaluate(toEvaluate);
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
    for (const seq of this.sequenceByVideoId.values()) {
      if (scannedIds.has(seq.videoId)) continue;
      if (this.metaByVideoId.get(seq.videoId)?.isAd) continue;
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

  private clearRevealedStateForReel(reel: HTMLElement, primaryId: string): void {
    const ids = new Set<string>([primaryId]);
    for (const cand of [
      extractReelOwnVideoId(reel),
      this.elementToVideoId.get(reel),
      this.adKeyByElement.get(reel),
      reel.getAttribute('data-ytai-reel-vid'),
      reel.getAttribute('data-ytai-short-id'),
      this.resolveReelVideoId(reel),
    ]) {
      if (cand) ids.add(cand);
    }
    for (const entry of this.trackedByVideoId.values()) {
      if (entry.element === reel) {
        ids.add(entry.videoId);
      }
    }
    for (const vid of ids) {
      this.revealedIds.delete(vid);
      const prefix = `${vid}:`;
      for (const key of [...this.revealedRuleKeys]) {
        if (key.startsWith(prefix)) {
          this.revealedRuleKeys.delete(key);
        }
      }
    }
    this.revealedOnElement.delete(reel);
  }

  private mountRevealedBlockedShort(
    reel: HTMLElement,
    videoId: string,
    matchedFilters: RuleMatch[],
    isAd: boolean
  ): void {
    if (matchedFilters.length === 0 || !reel.isConnected) return;
    applyRevealedBlockedState(reel, {
      match: matchedFilters[0],
      allFilterMatches: matchedFilters,
      variant: 'shorts',
      onRehide: () => {
        this.clearRevealedStateForReel(reel, videoId);
        removeRevealedBlockedState(reel);
        if (isAd) {
          this.applyShortsAdBlock(reel, extractReelOwnVideoId(reel));
          this.enforcePausedOnBlockedActive();
          return;
        }
        const rec = this.trackedByVideoId.get(videoId);
        if (rec?.lastResult && (!this.ruleSetHash || rec.lastResult.ruleSetHash === this.ruleSetHash)) {
          this.applyEvaluationResult(rec.lastResult);
        }
      },
    });
    if (isAd) {
      reel.setAttribute('data-ytai-sponsored-mask', 'true');
      reel.setAttribute('data-ytai-sponsored-surface', 'shorts');
      this.maskedAdReels.add(reel);
    }
    this.observeReelResize(reel);
    this.syncBlockedMaskSize(reel);
  }

  public start(ruleSetHash: string, masterEnabled: boolean, hideShortsAds = false): void {
    const hashChanged = Boolean(this.ruleSetHash) && ruleSetHash !== this.ruleSetHash;
    this.stop();
    if (hashChanged) {
      // Keep revealedRuleKeys (${videoId}:${ruleId}) intact while allowing newly added filter rules to trigger
      this.revealedIds.clear();
    }
    this.active = true;
    this.ruleSetHash = ruleSetHash;
    this.masterEnabled = masterEnabled;
    this.hideShortsAds = hideShortsAds;

    for (const ev of CAPTURE_MEDIA_EVENTS) {
      document.addEventListener(ev, this.handleGlobalMediaEvent, true);
    }
    document.addEventListener('scroll', this.handleShortsScroll, { capture: true, passive: true });
    window.addEventListener('resize', this.handleWindowResize);

    if (typeof ResizeObserver !== 'undefined') {
      this.observedResizeEls = new WeakSet<Element>();
      this.resizeObserver = new ResizeObserver(() => {
        if (!this.active || this.resizeSyncRaf !== null) return;
        const flush = () => {
          this.resizeSyncRaf = null;
          if (this.active) {
            this.syncAllBlockedMaskSizes();
          }
        };
        if (typeof window.requestAnimationFrame === 'function') {
          this.resizeSyncRaf = window.requestAnimationFrame(flush);
        } else {
          flush();
        }
      });
      const shortsRoot = document.querySelector(YT_SELECTORS.shortsContainer);
      if (shortsRoot) {
        this.observeReelResize(shortsRoot);
      }
    }

    this.mutationObserver = new MutationObserver((mutations) => {
      if (!this.active || typeof Element === 'undefined') return;
      const hasRelevantMutation = mutations.some((m) => {
        const targetEl = m.target instanceof Element ? m.target : m.target.parentElement;
        if (!targetEl) return false;
        if (targetEl.closest(YTAI_OWN_ROLES_SELECTOR)) {
          return false;
        }
        if (m.type === 'childList') {
          const touched = [...m.addedNodes, ...m.removedNodes];
          if (
            touched.length > 0 &&
            touched.every(
              (n) =>
                n instanceof Element &&
                (n.matches(YTAI_OWN_ROLES_SELECTOR) ||
                  Boolean(n.closest(YTAI_OWN_ROLES_SELECTOR)))
            )
          ) {
            return false;
          }
          // Ignore noisy non-ad childList churn inside #shorts-player (progress bars, timers,
          // spinners, captions); only react if an ad overlay element was added/removed.
          if (targetEl.closest('#shorts-player')) {
            return touched.some(
              (n) =>
                n instanceof Element &&
                (n.matches(PLAYER_AD_OVERLAY_MUTATION_SELECTOR) ||
                  Boolean(n.querySelector(PLAYER_AD_OVERLAY_MUTATION_SELECTOR)))
            );
          }
          // Ignore unrelated SPA childList mutations outside #shorts-container / ytd-shorts
          // unless Shorts itself or a reel/player element is being mounted or removed.
          if (!targetEl.closest(YT_SELECTORS.shortsContainer)) {
            return touched.some(
              (n) =>
                n instanceof Element &&
                (n.matches(SHORTS_MOUNT_MUTATION_SELECTOR) ||
                  Boolean(n.querySelector(SHORTS_MOUNT_MUTATION_SELECTOR)))
            );
          }
          return true;
        }
        if (m.type === 'attributes' && m.attributeName === 'hidden') {
          // Ignore noisy `hidden` toggles outside Shorts or on unrelated #shorts-player UI chrome;
          // only react to #ads-overlay, Shorts reel overlays, or player ad overlays.
          if (targetEl.closest('#shorts-player')) {
            return targetEl.matches(PLAYER_AD_OVERLAY_MUTATION_SELECTOR);
          }
          return Boolean(
            targetEl.id === 'ads-overlay' ||
              targetEl.closest(
                '#ads-overlay, #reel-overlay-container, .reel-video-in-sequence-new, .reel-video-in-sequence, ytd-reel-video-renderer, ytd-reel-video-renderer-cow, ytd-reel-video-ad-renderer, ytd-ad-slot-renderer'
              )
          );
        }
        return true;
      });
      if (!hasRelevantMutation) return;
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

    this.syncObservedShortsPlayer();
    this.scanNow();
    this.syncActiveHighlightQueueState();
    this.dispatchUpcomingSequenceShorts();
  }

  private runMutationSyncPass(): void {
    if (!this.active) return;
    // Synchronously strip stale masks on recycled reels (0ms latency) and hide newly appeared ads before evaluating playback lock!
    this.syncPlayerAdStateTracking();
    this.cleanRecycledReelsNow();
    this.syncActiveAdNow();
    this.enforcePausedOnBlockedActive();
    this.syncActiveHighlightQueueState();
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

  private wasReelTrackedAsAd(reel: HTMLElement): boolean {
    if (reel === this.lastRevealedAdReel) return true;
    const mappedId = this.elementToVideoId.get(reel);
    if (mappedId && this.trackedByVideoId.get(mappedId)?.isAdBlock) return true;
    const adKey = this.adKeyByElement.get(reel);
    if (adKey && this.trackedByVideoId.get(adKey)?.isAdBlock) return true;
    return false;
  }

  /**
   * Tracks which reel owned the shared `#shorts-player` when player-level ad state
   * (`.ad-showing` / `.ad-interrupting` / `.ytp-ad-*`) began. When YouTube reparents
   * `#shorts-player` from a playing (e.g. revealed) Sponsored Short into the next organic
   * reel before clearing `.ad-showing`, this ensures the stale player state is attributed
   * to the previous ad reel rather than blocking the incoming Short.
   */
  private syncPlayerAdStateTracking(): void {
    const playerEl = document.querySelector<HTMLElement>('#shorts-player');
    if (!playerEl || !playerEl.isConnected) {
      this.lastObservedPlayerAdState = false;
      this.lastObservedPlayerHostReel = null;
      this.playerAdStateOwnerReel = null;
      this.playerAdStateOwnerVideoId = null;
      return;
    }
    const hostReel = playerEl.closest<HTMLElement>(YT_SELECTORS.shortsRenderer);
    if (
      this.lastObservedPlayerHostReel &&
      hostReel !== this.lastObservedPlayerHostReel &&
      this.wasReelTrackedAsAd(this.lastObservedPlayerHostReel)
    ) {
      this.lastAdReelLeftAt = Date.now();
      this.lastAdReelElement = this.lastObservedPlayerHostReel;
    }
    const adStateNow = hasShortsPlayerAdState(playerEl);

    if (!adStateNow) {
      if (
        this.lastAdReelElement &&
        this.lastObservedPlayerHostReel &&
        this.lastObservedPlayerHostReel !== this.lastAdReelElement &&
        hostReel !== this.lastObservedPlayerHostReel
      ) {
        this.lastAdReelElement = null;
        this.lastAdReelLeftAt = 0;
      }
      this.lastObservedPlayerAdState = false;
      this.lastObservedPlayerHostReel = hostReel;
      this.playerAdStateOwnerReel = null;
      this.playerAdStateOwnerVideoId = null;
      return;
    }

    if (!this.lastObservedPlayerAdState) {
      if (
        hostReel &&
        this.lastObservedPlayerHostReel &&
        hostReel !== this.lastObservedPlayerHostReel &&
        this.wasReelTrackedAsAd(this.lastObservedPlayerHostReel)
      ) {
        this.playerAdStateOwnerReel = this.lastObservedPlayerHostReel;
        this.playerAdStateOwnerVideoId = extractReelOwnVideoId(this.lastObservedPlayerHostReel);
      } else {
        this.playerAdStateOwnerReel = hostReel;
        this.playerAdStateOwnerVideoId = hostReel ? extractReelOwnVideoId(hostReel) : null;
      }
    } else if (!this.playerAdStateOwnerReel && this.lastObservedPlayerHostReel) {
      this.playerAdStateOwnerReel = this.lastObservedPlayerHostReel;
      this.playerAdStateOwnerVideoId = extractReelOwnVideoId(this.lastObservedPlayerHostReel);
    }

    this.lastObservedPlayerAdState = true;
    this.lastObservedPlayerHostReel = hostReel;
  }

  private syncObservedShortsPlayer(): void {
    if (!this.active || typeof MutationObserver === 'undefined') return;
    const playerEl = document.querySelector<HTMLElement>('#shorts-player');
    if (playerEl === this.observedShortsPlayer) {
      this.syncPlayerAdStateTracking();
      return;
    }
    this.playerClassObserver?.disconnect();
    this.playerClassObserver = null;
    this.observedShortsPlayer = null;
    this.lastObservedPlayerAdState = false;
    this.lastObservedPlayerHostReel = null;
    this.playerAdStateOwnerReel = null;
    this.playerAdStateOwnerVideoId = null;
    if (!playerEl) return;
    this.observedShortsPlayer = playerEl;
    this.syncPlayerAdStateTracking();
    this.playerClassObserver = new MutationObserver(() => {
      if (!this.active || !this.isAnyRuleExecutionEnabled()) return;
      const target = this.observedShortsPlayer;
      if (!target || !target.isConnected) return;
      const adStateNow = hasShortsPlayerAdState(target);
      // Only react when ad-showing / ad-interrupting / active player ad overlay actually transitions;
      // ignore unrelated player class churn (ytai-shorts-player-hidden, playing-mode, paused-mode, ytp-autohide).
      if (adStateNow === this.lastObservedPlayerAdState) return;
      this.syncPlayerAdStateTracking();
      this.handleRelevantShortsMutation();
    });
    this.playerClassObserver.observe(playerEl, {
      attributes: true,
      attributeFilter: ['class'],
    });
  }

  private observeReelResize(el: Element): void {
    if (!this.resizeObserver || this.observedResizeEls.has(el)) return;
    this.observedResizeEls.add(el);
    this.resizeObserver.observe(el);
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
    if (this.resizeSyncRaf !== null && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(this.resizeSyncRaf);
      this.resizeSyncRaf = null;
    }
    this.mutationSyncBurstCount = 0;
    this.mutationSyncTrailingPending = false;
    this.observedResizeEls = new WeakSet<Element>();
    this.releasePlaybackLock();

    for (const ev of CAPTURE_MEDIA_EVENTS) {
      document.removeEventListener(ev, this.handleGlobalMediaEvent, true);
    }
    document.removeEventListener('scroll', this.handleShortsScroll, true);
    window.removeEventListener('resize', this.handleWindowResize);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;

    this.mutationObserver?.disconnect();
    this.mutationObserver = null;
    this.playerClassObserver?.disconnect();
    this.playerClassObserver = null;
    this.observedShortsPlayer = null;
    this.lastObservedPlayerAdState = false;
    this.lastObservedPlayerHostReel = null;
    this.playerAdStateOwnerReel = null;
    this.playerAdStateOwnerVideoId = null;
    this.lastRevealedAdReel = null;
    this.lastAdReelLeftAt = 0;
    this.lastAdReelElement = null;
    for (const rec of this.trackedByVideoId.values()) {
      removeMaskFromCard(rec.element);
      removeRevealedBlockedState(rec.element);
      removeHighlightedShortState(rec.element);
    }
    for (const el of document.querySelectorAll<HTMLElement>(YT_SELECTORS.highlightedShortsRenderer)) {
      removeHighlightedShortState(el);
    }
    this.trackedByVideoId.clear();
    this.clearAllSponsoredShortMasks();
    this.blockedResultsByVideoId.clear();
    this.sequenceByVideoId.clear();
    this.nextSequenceOrder = 0;
    this.highlightQueue.clear();
    this.lastDiagSig = '';
    this.onPageStatsChanged?.();
    // Intentionally preserve `revealedIds` and `revealedRuleKeys` for the tab session
    // so revealed Shorts stay revealed even if YouTube navigates or recycles DOM nodes.
  }

  private clearAllSponsoredShortMasks(): void {
    for (const [vid, rec] of [...this.trackedByVideoId]) {
      if (rec.isAdBlock) {
        rec.blockedResult = undefined;
        removeMaskFromCard(rec.element);
        removeRevealedBlockedState(rec.element);
        rec.element.removeAttribute('data-ytai-sponsored-mask');
        rec.element.removeAttribute('data-ytai-sponsored-surface');
        this.trackedByVideoId.delete(vid);
      }
    }
    for (const el of this.maskedAdReels) {
      removeMaskFromCard(el);
      removeRevealedBlockedState(el);
      el.removeAttribute('data-ytai-sponsored-mask');
      el.removeAttribute('data-ytai-sponsored-surface');
    }
    if (typeof document !== 'undefined') {
      for (const el of document.querySelectorAll<HTMLElement>('[data-ytai-sponsored-surface="shorts"]')) {
        removeMaskFromCard(el);
        removeRevealedBlockedState(el);
        el.removeAttribute('data-ytai-sponsored-mask');
        el.removeAttribute('data-ytai-sponsored-surface');
      }
    }
    this.maskedAdReels.clear();
    this.reportedAdKeys.clear();
    const suffix = `:${SHORTS_AD_RULE_ID}`;
    for (const key of this.revealedRuleKeys) {
      if (key.endsWith(suffix)) {
        this.revealedRuleKeys.delete(key);
      }
    }
  }

  /**
   * Called when scrolling between Shorts inside `/shorts/*` without leaving the Shorts surface.
   * Preserves all pre-evaluated masks and immediately enforces pause/mute on the newly active Short.
   */
  public onShortsUrlChanged(): void {
    if (!this.active) return;
    this.scanGeneration++;
    this.syncPlayerAdStateTracking();
    this.cleanRecycledReelsNow();
    this.syncActiveAdNow();
    this.enforcePausedOnBlockedActive();
    this.syncAllBlockedMaskSizes();
    this.syncActiveHighlightQueueState();
    this.dispatchUpcomingSequenceShorts();
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => {
        if (this.active) {
          this.syncPlayerAdStateTracking();
          this.cleanRecycledReelsNow();
          this.syncActiveAdNow();
          this.enforcePausedOnBlockedActive();
          this.syncAllBlockedMaskSizes();
          this.syncActiveHighlightQueueState();
        }
      });
    }
    this.scheduleScan();
  }

  /**
   * Ingests authoritative YouTube `videoDetails` metadata intercepted in MAIN world so preloaded
   * Shorts whose DOM title hasn't hydrated yet still get their real title & channel name.
   */
  public ingestVideoMeta(videoId: string, meta: ShortMetaFallback): void {
    if (!videoId) return;
    const prev = this.metaByVideoId.get(videoId);
    const mergedTags =
      meta.tags && meta.tags.length > 0
        ? meta.tags
        : prev?.tags;
    const mergedStructured = mergeStructuredVideoInfo(prev?.structuredInfo, meta.structuredInfo);
    const merged: ShortMetaFallback = {
      title: meta.title || prev?.title,
      channelName: meta.channelName || prev?.channelName,
      description:
        (meta.description?.length ?? 0) >= (prev?.description?.length ?? 0)
          ? meta.description || prev?.description
          : prev?.description,
      tags: mergedTags,
      category: meta.category || prev?.category,
      structuredInfo: mergedStructured.length > 0 ? mergedStructured : undefined,
      isLive: Boolean(meta.isLive || prev?.isLive) || undefined,
      isAd: meta.isAd !== undefined ? Boolean(meta.isAd) : prev?.isAd,
      isAgeRestricted: Boolean(meta.isAgeRestricted || prev?.isAgeRestricted) || undefined,
      metadataFromPage: Boolean(meta.metadataFromPage || prev?.metadataFromPage) || undefined,
    };
    if (this.metaByVideoId.size >= MAX_CACHED_META && !this.metaByVideoId.has(videoId)) {
      const oldest = this.metaByVideoId.keys().next().value;
      if (oldest) this.metaByVideoId.delete(oldest);
    }
    this.metaByVideoId.set(videoId, merged);

    if (merged.isAd === false) {
      let clearedAdBlock = false;
      const trackedAd = this.trackedByVideoId.get(videoId);
      if (trackedAd?.isAdBlock) {
        if (extractReelOwnVideoId(trackedAd.element) === videoId) {
          trackedAd.element.removeAttribute('data-ytai-reel-ad');
        }
        removeMaskFromCard(trackedAd.element);
        removeRevealedBlockedState(trackedAd.element);
        this.trackedByVideoId.delete(videoId);
        this.reportedAdKeys.delete(videoId);
        clearedAdBlock = true;
      }
      for (const reel of this.getShortsReels()) {
        if (
          reel.getAttribute('data-ytai-reel-ad') === 'true' &&
          extractReelOwnVideoId(reel) === videoId
        ) {
          reel.removeAttribute('data-ytai-reel-ad');
          clearedAdBlock = true;
        }
      }
      if (clearedAdBlock) {
        this.cleanRecycledReelsNow();
        this.enforcePausedOnBlockedActive();
        if (this.active && this.isAnyRuleExecutionEnabled()) {
          this.scheduleScan();
        }
      }
    }

    if (merged.isAd) {
      this.blockedResultsByVideoId.delete(videoId);
      this.highlightQueue.remove(videoId);
      if (this.hideShortsAds && this.active) {
        const tracked = this.trackedByVideoId.get(videoId);
        if (tracked && tracked.element.isConnected && this.isReelAd(tracked.element, videoId)) {
          removeHighlightedShortState(tracked.element);
          this.applyShortsAdBlock(tracked.element, videoId);
        } else {
          for (const reel of this.getShortsReels()) {
            if (this.resolveReelVideoId(reel) === videoId && this.isReelAd(reel, videoId)) {
              removeHighlightedShortState(reel);
              this.applyShortsAdBlock(reel, videoId);
              break;
            }
          }
        }
        this.enforcePausedOnBlockedActive();
        this.scheduleScan();
        return;
      }
      const tracked = this.trackedByVideoId.get(videoId);
      if (tracked) {
        removeMaskFromCard(tracked.element);
        removeHighlightedShortState(tracked.element);
        this.trackedByVideoId.delete(videoId);
        this.enforcePausedOnBlockedActive();
      }
      return;
    }

    const seqRec = this.sequenceByVideoId.get(videoId);
    let seqMetaImproved = false;
    if (seqRec) {
      const prevTitle = seqRec.input.title;
      const prevChannel = seqRec.input.channelName;
      const prevTagsSig = seqRec.input.tags?.join('|') ?? '';
      const prevStructuredSig =
        seqRec.input.structuredInfo?.map((s) => `${s.kind}:${s.label}`).join('|') ?? '';
      const prevCategory = seqRec.input.category ?? '';
      const prevDesc = seqRec.input.description ?? '';
      seqRec.input = this.buildSequenceVideoInput(videoId, {
        videoId,
        title: merged.title || seqRec.input.title,
        channelName: merged.channelName || seqRec.input.channelName,
        thumbnailUrl: seqRec.input.thumbnailUrl,
      });
      const nextTagsSig = seqRec.input.tags?.join('|') ?? '';
      const nextStructuredSig =
        seqRec.input.structuredInfo?.map((s) => `${s.kind}:${s.label}`).join('|') ?? '';
      const normalizeChannelKey = (raw: string) =>
        raw.trim().replace(/^@+/, '').replace(/\s+/g, '').toLocaleLowerCase();
      const titleCorrected = Boolean(
        prevTitle && seqRec.input.title && prevTitle !== seqRec.input.title
      );
      const channelCorrected = Boolean(
        prevChannel &&
          seqRec.input.channelName &&
          normalizeChannelKey(prevChannel) !== normalizeChannelKey(seqRec.input.channelName)
      );
      if (titleCorrected || channelCorrected) {
        seqRec.lastResult = undefined;
        this.blockedResultsByVideoId.delete(videoId);
        this.highlightQueue.remove(videoId);
      }
      if (
        prevTitle !== seqRec.input.title ||
        prevChannel !== seqRec.input.channelName ||
        prevStructuredSig !== nextStructuredSig ||
        prevCategory !== (seqRec.input.category ?? '') ||
        prevDesc !== (seqRec.input.description ?? '') ||
        prevTagsSig !== nextTagsSig
      ) {
        seqRec.lastEvaluatedHash = '';
        seqMetaImproved = true;
      }
    }

    const tracked = this.trackedByVideoId.get(videoId);
    if (tracked && !tracked.isAdBlock) {
      const normalizeChannelKey = (raw: string) =>
        raw.trim().replace(/^@+/, '').replace(/\s+/g, '').toLocaleLowerCase();
      const prevTitle = tracked.input.title.trim();
      const authTitle =
        merged.title?.trim() && merged.title.trim() !== videoId ? merged.title.trim() : '';
      const prevChan = tracked.input.channelName.trim();
      const authChan = merged.channelName?.trim() || '';
      const trackedTitleCorrected = Boolean(prevTitle && authTitle && prevTitle !== authTitle);
      const trackedChannelCorrected = Boolean(
        prevChan && authChan && normalizeChannelKey(prevChan) !== normalizeChannelKey(authChan)
      );
      if (trackedTitleCorrected || trackedChannelCorrected) {
        // Authoritative MAIN-world metadata contradicted an earlier unverified DOM title or channel
        // (e.g. recycled overlay <h2> or channel bar): drop stale evaluation & force clean re-eval!
        tracked.input = {
          ...tracked.input,
          title: authTitle || tracked.input.title,
          channelName: authChan || tracked.input.channelName,
          description: merged.description || tracked.input.description,
          category: merged.category || tracked.input.category,
          tags: merged.tags ?? tracked.input.tags,
          structuredInfo: trackedTitleCorrected
            ? merged.structuredInfo
            : merged.structuredInfo ?? tracked.input.structuredInfo,
        };
        tracked.lastResult = undefined;
        tracked.blockedResult = undefined;
        tracked.lastEvaluatedHash = '';
        this.blockedResultsByVideoId.delete(videoId);
        if (tracked.element.isConnected) {
          removeMaskFromCard(tracked.element);
          removeRevealedBlockedState(tracked.element);
          removeHighlightedShortState(tracked.element);
        }
        this.highlightQueue.remove(videoId);
        this.enforcePausedOnBlockedActive();
        this.onPageStatsChanged?.();
      }
    }
    this.highlightQueue.updateMeta(videoId, merged.title, merged.channelName);

    if (this.active && this.isAnyRuleExecutionEnabled()) {
      if (seqMetaImproved && this.masterEnabled) {
        this.dispatchUpcomingSequenceShorts();
      }
      this.scheduleScan();
    }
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
      this.revealedIds.clear();
      this.revealedRuleKeys.clear();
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
        this.clearAllSponsoredShortMasks();
        this.lastDiagSig = '';
        this.releasePlaybackLock();
        this.onPageStatsChanged?.();
        return;
      }
      this.scanNow();
      this.enforcePausedOnBlockedActive();
      this.onPageStatsChanged?.();
      return;
    }

    if (hashChanged || resumedFromDisabled) {
      if (hashChanged) {
        this.highlightQueue.clearHighlightsOnly();
      }
      for (const seq of this.sequenceByVideoId.values()) {
        seq.lastEvaluatedHash = '';
        seq.lastResult = undefined;
      }
    } else {
      for (const seq of this.sequenceByVideoId.values()) {
        seq.lastEvaluatedHash = '';
      }
    }

    if (!hideShortsAds) {
      this.clearAllSponsoredShortMasks();
      this.enforcePausedOnBlockedActive();
      this.onPageStatsChanged?.();
    }

    for (const rec of this.trackedByVideoId.values()) {
      if (!rec.element.isConnected) continue;
      if (rec.isAdBlock) {
        if (!this.hideShortsAds || !this.isReelAd(rec.element, rec.videoId)) {
          removeMaskFromCard(rec.element);
          removeRevealedBlockedState(rec.element);
          this.trackedByVideoId.delete(rec.videoId);
        }
        continue;
      }
      if (this.isReelAd(rec.element, rec.videoId)) {
        if (this.hideShortsAds) {
          this.applyShortsAdBlock(rec.element, extractReelOwnVideoId(rec.element));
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
          this.revealedOnElement.delete(rec.element);
        }
      }
      rec.lastEvaluatedHash = '';
    }

    this.scanNow();
    this.dispatchUpcomingSequenceShorts();
    this.enforcePausedOnBlockedActive();
    this.onPageStatsChanged?.();
  }

  private getUnrevealedFilters(result: VideoEvaluationResult) {
    const allFilters = result.allMatches.filter((m) => m.ruleType === 'filter');
    const activeFilters =
      allFilters.length > 0 ? allFilters : result.topFilter ? [result.topFilter] : [];
    const unrevealed = activeFilters.filter(
      (f) => !this.revealedIds.has(result.videoId) && !this.revealedRuleKeys.has(`${result.videoId}:${f.ruleId}`)
    );
    return { activeFilters, unrevealed };
  }

  private isResultFullyRevealed(videoId: string, result?: VideoEvaluationResult): boolean {
    if (this.revealedIds.has(videoId)) return true;
    if (!result?.topFilter) return false;
    return this.getUnrevealedFilters(result).unrevealed.length === 0;
  }

  private absorbRevealedAlias(
    videoId: string | null | undefined,
    ruleIds?: string[]
  ): void {
    if (!videoId) return;
    this.revealedIds.add(videoId);
    if (ruleIds) {
      for (const ruleId of ruleIds) {
        this.revealedRuleKeys.add(`${videoId}:${ruleId}`);
      }
    }
  }

  /**
   * Returns true if this reel element is still hosting the exact Short the user already revealed.
   * If YouTube genuinely recycled the reel to a different authoritative Short ID or different title/channel,
   * clears the stale reveal record and returns false so the new Short is evaluated normally.
   */
  private isElementRevealedFor(
    reel: HTMLElement,
    videoId: string | null,
    title?: string,
    channelName?: string,
    liveOwnId?: string | null
  ): boolean {
    if (videoId && this.revealedIds.has(videoId)) return true;
    const rev = this.revealedOnElement.get(reel);
    if (!rev) return false;
    if (this.ruleSetHash && rev.ruleSetHash && rev.ruleSetHash !== this.ruleSetHash) {
      return false;
    }
    if (videoId && videoId === rev.videoId) {
      this.absorbRevealedAlias(videoId, rev.ruleIds);
      return true;
    }
    // If this reel already had an authoritative own ID when revealed and now has a DIFFERENT
    // authoritative own ID (e.g. new poster /vi/<newId>/ or new data-ytai-reel-vid), YouTube recycled it!
    if (rev.hadAuthoritativeId && liveOwnId && liveOwnId !== rev.videoId) {
      this.revealedOnElement.delete(reel);
      return false;
    }
    const normTitle = (title ?? '').trim();
    const normChan = (channelName ?? '').trim();
    const revTitle = rev.title.trim();
    const revChan = rev.channelName.trim();
    if (revTitle && normTitle) {
      const sameTitle = normTitle === revTitle;
      const sameChannel = !revChan || !normChan || normChan === revChan;
      if (sameTitle && sameChannel) {
        this.absorbRevealedAlias(videoId, rev.ruleIds);
        return true;
      }
      // Title/channel genuinely changed -> reel was recycled by YouTube to a different Short!
      this.revealedOnElement.delete(reel);
      return false;
    }
    if (!videoId) return true;
    return false;
  }

  private storeBlockedResult(videoId: string, result: VideoEvaluationResult): void {
    if (this.blockedResultsByVideoId.size >= MAX_STORED_SEQUENCE && !this.blockedResultsByVideoId.has(videoId)) {
      const oldest = this.blockedResultsByVideoId.keys().next().value;
      if (oldest) this.blockedResultsByVideoId.delete(oldest);
    }
    this.blockedResultsByVideoId.set(videoId, result);
  }

  /**
   * Preserves already-confirmed filter/highlight matches for the exact same `videoId` under the
   * same `ruleSetHash` so mid-recycle DOM churn (e.g. YouTube swapping `<h2>` before poster ID
   * while jumping via the menu) or a Pass 1 empty rescan can NEVER drop a previously blocked or
   * highlighted Short. When authoritative metadata corrected a previously wrong/stale title,
   * returns `incoming` verbatim so stale title matches are cleared instead of locked.
   */
  private mergePreservedMatchResult(
    prevResult: VideoEvaluationResult | undefined,
    incoming: VideoEvaluationResult,
    authoritativeTitleCorrected = false
  ): VideoEvaluationResult {
    if (
      authoritativeTitleCorrected ||
      !prevResult ||
      (prevResult.ruleSetHash && incoming.ruleSetHash && prevResult.ruleSetHash !== incoming.ruleSetHash)
    ) {
      return incoming;
    }
    const isPass2Modality = (mod?: string) =>
      mod === 'visual_thumbnail' || mod === 'description_tags' || mod === 'caption';
    const prevHadConfirmedFilter = Boolean(prevResult.topFilter);
    const prevHadConfirmedHighlighter = Boolean(prevResult.topHighlighter && !incoming.topFilter);
    const mergedByRuleId = new Map<string, RuleMatch>();
    for (const m of prevResult.allMatches) {
      if (isPass2Modality(m.modality) || prevHadConfirmedFilter || prevHadConfirmedHighlighter) {
        mergedByRuleId.set(m.ruleId, m);
      }
    }
    let effective = incoming;
    if (mergedByRuleId.size > 0) {
      for (const m of incoming.allMatches) {
        const existingMatch = mergedByRuleId.get(m.ruleId);
        if (!existingMatch || m.score >= existingMatch.score) {
          mergedByRuleId.set(m.ruleId, m);
        }
      }
      const mergedMatches = [...mergedByRuleId.values()].sort((a, b) => b.score - a.score);
      const nextTopFilter =
        mergedMatches.find((m) => m.ruleType === 'filter') ??
        incoming.topFilter ??
        (prevHadConfirmedFilter ? prevResult.topFilter : null);
      const nextTopHighlighter =
        mergedMatches.find((m) => m.ruleType === 'highlighter') ??
        incoming.topHighlighter ??
        (prevHadConfirmedHighlighter ? prevResult.topHighlighter : null);
      effective = {
        ...incoming,
        topFilter: nextTopFilter,
        topHighlighter: nextTopHighlighter,
        allMatches: mergedMatches.length > 0 ? mergedMatches : incoming.allMatches,
      };
    } else if (
      (prevHadConfirmedFilter && prevResult.topFilter && !incoming.topFilter) ||
      (prevHadConfirmedHighlighter && prevResult.topHighlighter && !incoming.topHighlighter)
    ) {
      const preservedMatches = [...incoming.allMatches];
      const nextTopFilter =
        incoming.topFilter ?? (prevHadConfirmedFilter ? prevResult.topFilter : null);
      const nextTopHighlighter =
        incoming.topHighlighter ?? (prevHadConfirmedHighlighter ? prevResult.topHighlighter : null);
      if (prevHadConfirmedFilter && prevResult.topFilter && !incoming.topFilter) {
        const prevFilters = prevResult.allMatches.filter((m) => m.ruleType === 'filter');
        preservedMatches.push(...(prevFilters.length > 0 ? prevFilters : [prevResult.topFilter]));
      }
      if (prevHadConfirmedHighlighter && prevResult.topHighlighter && !incoming.topHighlighter) {
        const prevHls = prevResult.allMatches.filter((m) => m.ruleType === 'highlighter');
        preservedMatches.push(...(prevHls.length > 0 ? prevHls : [prevResult.topHighlighter]));
      }
      effective = {
        ...incoming,
        topFilter: nextTopFilter,
        topHighlighter: nextTopHighlighter,
        allMatches: preservedMatches,
      };
    }
    if (prevResult.visualEvaluated && !effective.visualEvaluated) {
      effective = { ...effective, visualEvaluated: true };
    }
    return effective;
  }

  /**
   * Returns true only when `videoId` ITSELF is confirmed to be a Shorts Ad — NOT merely when an
   * earlier organic Short's `<ytd-reel-video-renderer>` DOM element was recycled by YouTube into
   * a Sponsored Ad after scrolling past it!
   */
  private isVideoIdConfirmedAd(
    reel: HTMLElement,
    videoId: string | null | undefined,
    liveOwnId: string | null
  ): boolean {
    if (!videoId || !VALID_SHORT_ID_RE.test(videoId)) return false;
    if (this.metaByVideoId.get(videoId)?.isAd) return true;
    if (this.isConfirmedOrganicVideoId(videoId)) return false;
    if (liveOwnId && liveOwnId !== videoId) {
      // Reel already switched its own live ID to a different video -> `videoId` is the prior organic Short!
      return false;
    }
    if (liveOwnId === videoId && detectShortsAdReason(reel) !== null) {
      return true;
    }
    // If `videoId` has no live own ID on this newly-ad reel, do NOT treat an already-confirmed
    // organic Short (in highlightQueue or organic sequenceByVideoId) as an ad when its DOM node recycles!
    if (this.highlightQueue.has(videoId) || this.sequenceByVideoId.has(videoId)) {
      return false;
    }
    return detectShortsAdReason(reel) !== null;
  }

  public applyEvaluationResult(
    rawResult: VideoEvaluationResult,
    resolvedMeta?: { title?: string; channelName?: string }
  ): void {
    if (!this.active || rawResult.surface !== 'shorts' || !this.masterEnabled) return;
    if (this.ruleSetHash && rawResult.ruleSetHash && rawResult.ruleSetHash !== this.ruleSetHash) return;

    const seqRec = this.sequenceByVideoId.get(rawResult.videoId);
    let rec = this.trackedByVideoId.get(rawResult.videoId);
    const resolvedTitleClean =
      resolvedMeta?.title?.trim() && resolvedMeta.title.trim() !== rawResult.videoId
        ? resolvedMeta.title.trim()
        : '';
    const resolvedChannelClean = resolvedMeta?.channelName?.trim() || '';
    const prevKnownTitle = (rec?.input.title || seqRec?.input.title || '').trim();
    const authoritativeTitleCorrected = Boolean(
      resolvedTitleClean && prevKnownTitle && prevKnownTitle !== resolvedTitleClean
    );

    if (resolvedMeta && (resolvedTitleClean || resolvedChannelClean)) {
      const prevMeta = this.metaByVideoId.get(rawResult.videoId);
      const nextTitle = resolvedTitleClean || prevMeta?.title;
      const nextChannel = resolvedChannelClean || prevMeta?.channelName;
      if (nextTitle || nextChannel) {
        this.metaByVideoId.set(rawResult.videoId, {
          ...prevMeta,
          title: nextTitle,
          channelName: nextChannel,
        });
      }
      this.highlightQueue.updateMeta(rawResult.videoId, nextTitle, nextChannel);
    }

    // If a mounted DOM reel owns this videoId (e.g. a preloaded next Short or active COW reel whose
    // evaluation returned before scanNow attached it), bind `rec` immediately so its DOM highlight frame or mask renders at 0ms!
    if (!rec || !rec.element.isConnected) {
      const activeReel = this.getActiveReelElement();
      for (const reel of document.querySelectorAll<HTMLElement>(YT_SELECTORS.shortsRenderer)) {
        const resolvedId = this.resolveReelVideoId(reel);
        const matchesActiveUrl = Boolean(
          reel === activeReel &&
            !resolvedId &&
            this.getCurrentUrlShortId() === rawResult.videoId &&
            !this.isOwnedByAnotherConnectedReel(rawResult.videoId, reel)
        );
        if (resolvedId !== rawResult.videoId && !matchesActiveUrl) continue;
        if (this.isReelAd(reel, rawResult.videoId)) break;
        const boundInput: VideoCardInput = {
          ...(seqRec?.input ?? this.buildSequenceVideoInput(rawResult.videoId)),
          thumbnailUrl:
            extractOwnReelThumbnailUrl(reel, rawResult.videoId) ||
            seqRec?.input.thumbnailUrl ||
            `https://i.ytimg.com/vi/${rawResult.videoId}/hqdefault.jpg`,
          priority: reel.hasAttribute('is-active') || reel === activeReel ? 0 : 1,
        };
        rec = {
          videoId: rawResult.videoId,
          element: reel,
          input: boundInput,
          lastEvaluatedHash: rawResult.ruleSetHash || this.getEvalToken(),
          lastResult: rec?.lastResult ?? seqRec?.lastResult,
        };
        this.trackedByVideoId.set(rawResult.videoId, rec);
        this.elementToVideoId.set(reel, rawResult.videoId);
        if (reel.getAttribute('data-ytai-short-id') !== rawResult.videoId) {
          reel.setAttribute('data-ytai-short-id', rawResult.videoId);
        }
        break;
      }
    }

    const queuedPrevResult = this.highlightQueue.getEntry(rawResult.videoId)?.result;
    const cachedBlockedPrev = this.blockedResultsByVideoId.get(rawResult.videoId);
    const result = this.mergePreservedMatchResult(
      rec?.lastResult ?? seqRec?.lastResult ?? cachedBlockedPrev ?? queuedPrevResult,
      rawResult,
      authoritativeTitleCorrected
    );

    if (seqRec) {
      if (
        resolvedTitleClean &&
        (!seqRec.input.title || seqRec.input.title === result.videoId || authoritativeTitleCorrected)
      ) {
        seqRec.input.title = resolvedTitleClean;
      }
      if (resolvedChannelClean && (!seqRec.input.channelName || authoritativeTitleCorrected)) {
        seqRec.input.channelName = resolvedChannelClean;
      }
      seqRec.lastEvaluatedHash = result.ruleSetHash || this.getEvalToken();
      seqRec.lastResult = result;
    }

    if (!this.metaByVideoId.get(result.videoId)?.isAd) {
      if (result.topFilter) {
        this.storeBlockedResult(result.videoId, result);
      } else {
        this.blockedResultsByVideoId.delete(result.videoId);
      }
    }

    if (!rec || !rec.element.isConnected) {
      // Off-DOM upcoming sequence Short: populate the floating Highlighted Shorts queue immediately
      // (while respecting Hide > Highlight conflict safety and skipping ads).
      if (!seqRec) return;
      if (this.metaByVideoId.get(result.videoId)?.isAd) {
        this.highlightQueue.remove(result.videoId);
        return;
      }
      if (result.topFilter) {
        this.highlightQueue.remove(result.videoId);
      } else if (result.topHighlighter) {
        this.highlightQueue.upsert({
          videoId: result.videoId,
          title: seqRec.input.title,
          channelName: seqRec.input.channelName,
          thumbnailUrl: seqRec.input.thumbnailUrl,
          result,
        });
        this.syncActiveHighlightQueueState();
      } else {
        this.highlightQueue.remove(result.videoId);
      }
      this.onPageStatsChanged?.();
      return;
    }

    if (
      resolvedTitleClean &&
      (!rec.input.title || rec.input.title === result.videoId || authoritativeTitleCorrected)
    ) {
      rec.input.title = resolvedTitleClean;
    }
    if (resolvedChannelClean && (!rec.input.channelName || authoritativeTitleCorrected)) {
      rec.input.channelName = resolvedChannelClean;
    }

    if (this.isReelAd(rec.element, result.videoId)) {
      removeHighlightedShortState(rec.element);
      const liveOwnOnAd = extractReelOwnVideoId(rec.element);
      if (this.isVideoIdConfirmedAd(rec.element, result.videoId, liveOwnOnAd)) {
        this.blockedResultsByVideoId.delete(result.videoId);
        this.highlightQueue.remove(result.videoId);
      }
      if (this.hideShortsAds) {
        this.applyShortsAdBlock(rec.element, liveOwnOnAd);
        this.enforcePausedOnBlockedActive();
        return;
      }
      rec.blockedResult = undefined;
      removeMaskFromCard(rec.element);
      removeRevealedBlockedState(rec.element);
      this.trackedByVideoId.delete(result.videoId);
      this.enforcePausedOnBlockedActive();
      this.onPageStatsChanged?.();
      return;
    }

    rec.lastEvaluatedHash = result.ruleSetHash;
    rec.lastResult = result;

    const { activeFilters, unrevealed } = this.getUnrevealedFilters(result);

    if (
      this.isElementRevealedFor(
        rec.element,
        result.videoId,
        rec.input.title,
        rec.input.channelName
      )
    ) {
      rec.blockedResult = undefined;
      removeMaskFromCard(rec.element);
      removeHighlightedShortState(rec.element);
      if (activeFilters.length > 0) {
        this.highlightQueue.remove(result.videoId);
        this.mountRevealedBlockedShort(rec.element, result.videoId, activeFilters, false);
      } else {
        removeRevealedBlockedState(rec.element);
      }
      this.enforcePausedOnBlockedActive();
      this.onPageStatsChanged?.();
      return;
    }

    if (result.topFilter && unrevealed.length > 0) {
      rec.blockedResult = result;
      removeHighlightedShortState(rec.element);
      this.highlightQueue.remove(result.videoId);
      const primaryFilter = unrevealed[0];
      const hostEl = rec.element;
      mountMaskOnCard(hostEl, {
        match: primaryFilter,
        allFilterMatches: unrevealed,
        variant: 'shorts',
        buttonLabel: 'Reveal / Continue',
        onReveal: () => {
          const ruleIds = activeFilters.map((f) => f.ruleId);
          const revealIdSet = new Set<string>([result.videoId]);
          // Record every live/mapped/stamped ID on this reel so ID drift can never re-block it
          for (const idCand of [
            extractReelOwnVideoId(rec.element),
            this.elementToVideoId.get(rec.element),
            rec.element.getAttribute('data-ytai-reel-vid'),
            rec.element.getAttribute('data-ytai-short-id'),
            this.resolveReelVideoId(hostEl),
          ]) {
            if (idCand && /^[a-zA-Z0-9_-]{11}$/.test(idCand)) {
              revealIdSet.add(idCand);
            }
          }
          // Only include active URL ID if it isn't owned by a DIFFERENT connected reel
          const currentActiveReel = this.getActiveReelElement();
          if (
            rec.element.hasAttribute('is-active') ||
            hostEl.hasAttribute('is-active') ||
            rec.element === currentActiveReel ||
            hostEl === currentActiveReel
          ) {
            const urlId = this.getCurrentUrlShortId();
            if (urlId) {
              const otherRec = this.trackedByVideoId.get(urlId);
              const ownedByOther = Boolean(
                otherRec &&
                  otherRec.element.isConnected &&
                  otherRec.element !== rec.element &&
                  otherRec.element !== hostEl
              );
              if (!ownedByOther) {
                revealIdSet.add(urlId);
              }
            }
          }
          // Also clear any aliased tracked record pointing to the same reel DOM element
          for (const entry of this.trackedByVideoId.values()) {
            if (entry.element === hostEl || entry.element === rec.element) {
              revealIdSet.add(entry.videoId);
              entry.blockedResult = undefined;
            }
          }
          for (const vid of revealIdSet) {
            this.absorbRevealedAlias(vid, ruleIds);
          }

          const revealRecord = {
            videoId: result.videoId,
            hadAuthoritativeId: Boolean(
              extractReelOwnVideoId(rec.element) ||
                rec.element.getAttribute('data-ytai-reel-vid') ||
                rec.element.getAttribute('data-ytai-short-id') === result.videoId
            ),
            title: rec.input.title,
            channelName: rec.input.channelName,
            ruleSetHash: this.ruleSetHash,
            ruleIds,
          };
          this.revealedOnElement.set(hostEl, revealRecord);
          if (rec.element !== hostEl) {
            this.revealedOnElement.set(rec.element, revealRecord);
          }

          rec.blockedResult = undefined;
          removeMaskFromCard(hostEl);
          if (rec.element !== hostEl) {
            removeMaskFromCard(rec.element);
          }
          // Ensure no stale copy of this videoId stays masked in the Shorts container
          for (const reel of document.querySelectorAll<HTMLElement>(YT_SELECTORS.shortsRenderer)) {
            const reelId = this.resolveReelVideoId(reel);
            if (reelId && revealIdSet.has(reelId)) {
              removeMaskFromCard(reel);
              this.revealedOnElement.set(reel, revealRecord);
            }
          }

          this.mountRevealedBlockedShort(hostEl, result.videoId, activeFilters, false);

          this.releasePlaybackLock();
          const videos = this.findShortsVideos(rec.element);
          for (const v of videos) {
            try {
              const res = v.play();
              if (res && typeof res.catch === 'function') {
                void res.catch(() => {});
              }
            } catch {
              // Ignore play errors on detached or stubbed media elements
            }
          }
          this.onPlayerControl?.('play');
        },
      });
      this.observeReelResize(hostEl);
      this.syncBlockedMaskSize(hostEl);
      this.enforcePausedOnBlockedActive();
    } else if (result.topFilter && activeFilters.length > 0) {
      rec.blockedResult = undefined;
      removeMaskFromCard(rec.element);
      removeHighlightedShortState(rec.element);
      this.highlightQueue.remove(result.videoId);
      this.mountRevealedBlockedShort(rec.element, result.videoId, activeFilters, false);
      this.enforcePausedOnBlockedActive();
    } else if (result.topHighlighter) {
      rec.blockedResult = undefined;
      removeMaskFromCard(rec.element);
      removeRevealedBlockedState(rec.element);
      applyHighlightedShortState(rec.element, result);
      this.observeReelResize(rec.element);
      this.syncBlockedMaskSize(rec.element);
      this.highlightQueue.upsert({
        videoId: result.videoId,
        title: rec.input.title,
        channelName: rec.input.channelName,
        thumbnailUrl: rec.input.thumbnailUrl,
        result,
      });
      this.syncActiveHighlightQueueState();
      this.enforcePausedOnBlockedActive();
    } else {
      rec.blockedResult = undefined;
      removeMaskFromCard(rec.element);
      removeRevealedBlockedState(rec.element);
      removeHighlightedShortState(rec.element);
      this.highlightQueue.remove(result.videoId);
      this.enforcePausedOnBlockedActive();
    }
    this.onPageStatsChanged?.();
  }

  private isConfirmedOrganicVideoId(videoId: string | null | undefined): boolean {
    if (!videoId || !VALID_SHORT_ID_RE.test(videoId)) return false;
    const meta = this.metaByVideoId.get(videoId);
    if (meta?.isAd === true) return false;
    if (meta?.isAd === false) return true;
    return this.sequenceByVideoId.has(videoId);
  }

  private isAllowedPlayerAdStateForReel(reel: HTMLElement, videoId?: string | null): boolean {
    if (this.playerAdStateOwnerReel && this.playerAdStateOwnerReel !== reel) {
      return false;
    }
    if (
      this.lastAdReelElement &&
      this.lastAdReelElement !== reel &&
      Date.now() - this.lastAdReelLeftAt < POST_AD_PLAYER_STATE_COOLDOWN_MS
    ) {
      return false;
    }
    const liveOwn = extractReelOwnVideoId(reel);
    const effectiveId = liveOwn ?? videoId ?? null;
    if (liveOwn && this.playerAdStateOwnerVideoId && liveOwn !== this.playerAdStateOwnerVideoId) {
      return false;
    }
    if (this.isConfirmedOrganicVideoId(effectiveId)) {
      return false;
    }
    if (liveOwn && VALID_SHORT_ID_RE.test(liveOwn)) {
      const existingOrganic = this.trackedByVideoId.get(liveOwn);
      if (existingOrganic && !existingOrganic.isAdBlock && existingOrganic.element === reel) {
        return false;
      }
    }
    if (hasVisibleOrganicShortsChannel(reel)) {
      return false;
    }
    return true;
  }

  private getReelAdReason(
    reel: HTMLElement,
    videoId?: string | null
  ): ShortsAdDetectionReason | 'meta_is_ad' | null {
    const domReason = detectShortsAdReason(reel);
    const liveOwn = extractReelOwnVideoId(reel);
    if (domReason) {
      if (domReason === 'player_ad_state') {
        if (this.isAllowedPlayerAdStateForReel(reel, videoId)) {
          return domReason;
        }
      } else if (
        (domReason === 'polymer_attr' ||
          domReason === 'cow_sibling_selector' ||
          domReason === 'cow_sibling_badge_text') &&
        this.isConfirmedOrganicVideoId(liveOwn)
      ) {
        // On YouTube's single-element COW Shorts DOM (`cowCount === 1`), scrolling off an ad
        // updates `<ytd-reel-video-renderer-cow>`'s live videoId before YouTube empties the
        // sibling `#ads-overlay` or clears recycled Polymer layers. Ignore stale `polymer_attr`
        // / `cow_sibling_*` when the reel's live own videoId is authoritatively confirmed organic.
      } else {
        return domReason;
      }
    }
    if (videoId && this.metaByVideoId.get(videoId)?.isAd) {
      // COW Shorts reuse a single reel element: a stale ID from the previous Short (an ad) must
      // never flag the Short the reel currently owns. Trust the metadata flag only when this
      // reel's own live ID matches `videoId` (or the reel has no own ID AND no organic channel bar).
      if (liveOwn && liveOwn !== videoId) {
        return null;
      }
      if (!liveOwn && hasVisibleOrganicShortsChannel(reel)) {
        return null;
      }
      return 'meta_is_ad';
    }
    return null;
  }

  private isReelAd(reel: HTMLElement, videoId?: string | null): boolean {
    return this.getReelAdReason(reel, videoId) !== null;
  }

  private getOrCreateAdKey(reel: HTMLElement, liveOwnId: string | null): string {
    if (liveOwnId && /^[a-zA-Z0-9_-]{11}$/.test(liveOwnId)) {
      return liveOwnId;
    }
    const existing = this.adKeyByElement.get(reel);
    if (existing) return existing;
    const key = `ytai-ad-${++this.adKeySeq}`;
    this.adKeyByElement.set(reel, key);
    return key;
  }

  /**
   * Immediately hides a detected Shorts Ad using the built-in "Hide Ads in Shorts" rule
   * (zero AI worker latency, supports ads with or without an 11-char videoId, supports Reveal / Continue).
   */
  private applyShortsAdBlock(reel: HTMLElement, liveOwnId: string | null): boolean {
    if (!this.active || !this.hideShortsAds || !reel.isConnected) {
      return false;
    }

    const metaFallback = liveOwnId ? this.metaByVideoId.get(liveOwnId) : undefined;
    const { title, channelName } = extractShortsAdMeta(reel, metaFallback);

    // If a previously revealed synthetic-key ad reel was recycled by YouTube to a DIFFERENT ad
    // (different advertiser or caption), mint a fresh ad key so the new ad is blocked!
    const prevRev = this.revealedOnElement.get(reel);
    if (prevRev && prevRev.videoId.startsWith('ytai-ad-') && !liveOwnId) {
      const revTitle = prevRev.title.trim();
      const revChan = prevRev.channelName.trim();
      const curTitle = title.trim();
      const curChan = channelName.trim();
      const titleChanged = Boolean(revTitle && curTitle && revTitle !== curTitle);
      const chanChanged = Boolean(revChan && curChan && revChan !== curChan);
      if (titleChanged || chanChanged) {
        this.revealedOnElement.delete(reel);
        const oldKey = this.adKeyByElement.get(reel);
        if (oldKey) {
          const oldRec = this.trackedByVideoId.get(oldKey);
          if (oldRec && oldRec.element === reel) {
            this.trackedByVideoId.delete(oldKey);
          }
        }
        this.adKeyByElement.delete(reel);
      }
    }

    const adId = this.getOrCreateAdKey(reel, liveOwnId);
    const prevMappedId = this.elementToVideoId.get(reel);
    if (prevMappedId && prevMappedId !== adId) {
      const prevRec = this.trackedByVideoId.get(prevMappedId);
      if (prevRec && prevRec.element === reel) {
        this.trackedByVideoId.delete(prevMappedId);
      }
    }

    const advertiserLabel = channelName || title || undefined;
    const match: RuleMatch = {
      ruleId: SHORTS_AD_RULE_ID,
      ruleName: SHORTS_AD_RULE_NAME,
      ruleType: 'filter',
      score: 1,
      modality: 'shorts_ad',
      matchedExcerpt: advertiserLabel,
    };

    if (
      this.revealedIds.has(adId) ||
      this.revealedRuleKeys.has(`${adId}:${SHORTS_AD_RULE_ID}`) ||
      this.isElementRevealedFor(reel, adId, title, channelName, liveOwnId)
    ) {
      removeMaskFromCard(reel);
      const existing = this.trackedByVideoId.get(adId);
      if (existing) {
        existing.element = reel;
        existing.blockedResult = undefined;
        existing.isAdBlock = true;
        existing.adMatch = match;
      }
      this.elementToVideoId.set(reel, adId);
      reel.setAttribute('data-ytai-sponsored-mask', 'true');
      reel.setAttribute('data-ytai-sponsored-surface', 'shorts');
      this.maskedAdReels.add(reel);
      this.mountRevealedBlockedShort(reel, adId, [match], true);
      return false;
    }

    const prevForId = this.trackedByVideoId.get(adId);
    if (prevForId?.isAdBlock && prevForId.element !== reel) {
      removeMaskFromCard(prevForId.element);
      removeRevealedBlockedState(prevForId.element);
      prevForId.element.removeAttribute('data-ytai-sponsored-mask');
      prevForId.element.removeAttribute('data-ytai-sponsored-surface');
      this.maskedAdReels.delete(prevForId.element);
    }

    const blockedResult: VideoEvaluationResult = {
      videoId: adId,
      surface: 'shorts',
      ruleSetHash: this.ruleSetHash,
      topFilter: match,
      topHighlighter: null,
      allMatches: [match],
      inferenceMs: 0,
      fromCache: false,
    };

    const rec: TrackedShort = {
      videoId: adId,
      element: reel,
      input: {
        videoId: adId,
        surface: 'shorts',
        title: title || 'Sponsored Short',
        channelName: channelName || 'Sponsored',
        thumbnailUrl: '',
        videoUrl: liveOwnId
          ? `https://www.youtube.com/shorts/${liveOwnId}`
          : 'https://www.youtube.com/shorts',
        priority: 0,
      },
      lastEvaluatedHash: this.ruleSetHash,
      blockedResult,
      lastResult: blockedResult,
      isAdBlock: true,
      adMatch: match,
    };
    this.trackedByVideoId.set(adId, rec);
    this.elementToVideoId.set(reel, adId);
    if (liveOwnId && /^[a-zA-Z0-9_-]{11}$/.test(liveOwnId)) {
      if (reel.getAttribute('data-ytai-short-id') !== liveOwnId) {
        reel.setAttribute('data-ytai-short-id', liveOwnId);
      }
    }

    mountMaskOnCard(reel, {
      match,
      allFilterMatches: [match],
      variant: 'shorts',
      buttonLabel: 'Reveal / Continue',
      onReveal: () => {
        if (!this.hideShortsAds) {
          removeMaskFromCard(reel);
          removeRevealedBlockedState(reel);
          reel.removeAttribute('data-ytai-sponsored-mask');
          reel.removeAttribute('data-ytai-sponsored-surface');
          this.maskedAdReels.delete(reel);
          this.releasePlaybackLock();
          return;
        }
        const revealIdSet = new Set<string>([adId]);
        for (const idCand of [
          extractReelOwnVideoId(reel),
          this.elementToVideoId.get(reel),
          this.adKeyByElement.get(reel),
          reel.getAttribute('data-ytai-reel-vid'),
        ]) {
          if (idCand) revealIdSet.add(idCand);
        }
        for (const entry of this.trackedByVideoId.values()) {
          if (entry.element === reel) {
            revealIdSet.add(entry.videoId);
            entry.blockedResult = undefined;
          }
        }
        for (const vid of revealIdSet) {
          this.absorbRevealedAlias(vid, [SHORTS_AD_RULE_ID]);
        }

        const revealRecord = {
          videoId: adId,
          hadAuthoritativeId: Boolean(liveOwnId),
          title,
          channelName,
          ruleSetHash: this.ruleSetHash,
          ruleIds: [SHORTS_AD_RULE_ID],
        };
        this.revealedOnElement.set(reel, revealRecord);
        rec.blockedResult = undefined;
        removeMaskFromCard(reel);
        this.mountRevealedBlockedShort(reel, adId, [match], true);
        this.lastRevealedAdReel = reel;
        this.releasePlaybackLock();
        const playerEl = document.querySelector<HTMLElement>('#shorts-player');
        if (playerEl) {
          const playerHost = playerEl.closest<HTMLElement>(YT_SELECTORS.shortsRenderer);
          if (!playerHost || playerHost === reel) {
            this.lastObservedPlayerHostReel = reel;
            if (hasShortsPlayerAdState(playerEl)) {
              this.playerAdStateOwnerReel = reel;
              this.playerAdStateOwnerVideoId = extractReelOwnVideoId(reel);
              this.lastObservedPlayerAdState = true;
            }
          }
        }
        const videos = this.findShortsVideos(reel);
        for (const v of videos) {
          try {
            const res = v.play();
            if (res && typeof res.catch === 'function') {
              void res.catch(() => {});
            }
          } catch {
            // Ignore play errors on detached or stubbed media elements
          }
        }
        this.onPlayerControl?.('play');
      },
    });
    reel.setAttribute('data-ytai-sponsored-mask', 'true');
    reel.setAttribute('data-ytai-sponsored-surface', 'shorts');
    this.maskedAdReels.add(reel);
    this.observeReelResize(reel);
    this.syncBlockedMaskSize(reel);
    this.onPageStatsChanged?.();

    if (!this.reportedAdKeys.has(adId)) {
      this.reportedAdKeys.add(adId);
      const reason =
        this.getReelAdReason(reel, liveOwnId ?? this.resolveReelVideoId(reel)) ?? 'dom_selector';
      const isCow = reel.tagName.toLowerCase() === 'ytd-reel-video-renderer-cow';
      this.onDiagnostic?.(
        'debug',
        'shorts_ad_detected',
        'Detected Shorts ad via structural/metadata signal',
        {
          reason,
          isCow,
        }
      );
      this.onShortsAdBlocked?.({
        videoId: adId,
        title: title || 'Sponsored Short',
        channelName: channelName || 'Sponsored',
        reason,
        isCow,
      });
    }

    return true;
  }

  /**
   * 0ms synchronous check on the active / viewport-dominant reel so dynamically hydrated Shorts ads
   * are masked and muted on the exact mutation frame rather than waiting for the debounced scan.
   */
  private syncActiveAdNow(): void {
    if (!this.active || !this.hideShortsAds) return;
    const candidates = new Set<HTMLElement>();
    for (const el of document.querySelectorAll<HTMLElement>(YT_SELECTORS.activeShortsRenderer)) {
      if (isStandaloneShortsReelElement(el)) {
        candidates.add(el);
      }
    }
    const activeReel = this.getActiveReelElement();
    if (activeReel && isStandaloneShortsReelElement(activeReel)) candidates.add(activeReel);
    const dominant = this.getViewportDominantReel();
    if (dominant && isStandaloneShortsReelElement(dominant.reel)) candidates.add(dominant.reel);

    for (const reel of candidates) {
      const rawLiveOwnId = extractReelOwnVideoId(reel);
      const liveOwnId =
        rawLiveOwnId && !this.isOwnedByAnotherConnectedReel(rawLiveOwnId, reel)
          ? rawLiveOwnId
          : null;
      const prevMappedId = this.elementToVideoId.get(reel) ?? null;
      const prevTracked = prevMappedId ? this.trackedByVideoId.get(prevMappedId) : undefined;
      if (
        prevTracked?.isAdBlock &&
        prevTracked.element === reel &&
        (!liveOwnId || prevMappedId === liveOwnId)
      ) {
        if (
          reel.getAttribute('data-ytai-masked') === 'true' &&
          Boolean(reel.querySelector(':scope > [data-ytai-role="mask-overlay"]'))
        ) {
          continue;
        }
        if (
          liveOwnId &&
          (this.revealedIds.has(liveOwnId) ||
            this.revealedRuleKeys.has(`${liveOwnId}:${SHORTS_AD_RULE_ID}`)) &&
          reel.getAttribute('data-ytai-revealed-blocked') === 'true'
        ) {
          continue;
        }
      }
      if (this.isReelAd(reel, liveOwnId)) {
        this.applyShortsAdBlock(reel, liveOwnId);
      }
    }
  }

  private getCurrentUrlShortId(): string | null {
    const m = /^\/shorts\/([a-zA-Z0-9_-]{11})/.exec(window.location.pathname);
    return m ? m[1] : null;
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
    if (stamped && /^[a-zA-Z0-9_-]{11}$/.test(stamped)) return stamped;
    return null;
  }

  private getVisibleOverlapPx(el: HTMLElement): { height: number; visible: number } {
    const rect = el.getBoundingClientRect();
    if (rect.width < 150 || rect.height < 200) {
      return { height: 0, visible: 0 };
    }
    const vh = window.innerHeight || document.documentElement.clientHeight || 0;
    if (vh <= 0) return { height: rect.height, visible: rect.height };
    const visibleTop = Math.max(0, rect.top);
    const visibleBottom = Math.min(vh, rect.bottom);
    return { height: rect.height, visible: Math.max(0, visibleBottom - visibleTop) };
  }

  /**
   * Returns the reel occupying the largest visible area in the viewport when real layout geometry
   * is available. Allows releasing playback lock mid-scroll as soon as the user scrolls past a
   * blocked Short — even before YouTube flips `[is-active]` or finishes loading the next Short!
   */
  private getViewportDominantReel(): { reel: HTMLElement; visible: number; height: number } | null {
    const reels = this.getShortsReels();
    let best: { reel: HTMLElement; visible: number; height: number } | null = null;
    for (const reel of reels) {
      const { height, visible } = this.getVisibleOverlapPx(reel);
      if (height < 200 || visible <= 0) continue;
      if (!best || visible > best.visible) {
        best = { reel, visible, height };
      }
    }
    return best;
  }

  private getBlockedRecordForReel(targetReel: HTMLElement, allowUrlFallback: boolean): TrackedShort | null {
    const liveOwnId = extractReelOwnVideoId(targetReel);
    const targetId = this.resolveReelVideoId(targetReel);

    if (targetId) {
      const rec = this.trackedByVideoId.get(targetId);
      if (rec?.isAdBlock && (!this.hideShortsAds || !this.isReelAd(targetReel, liveOwnId))) {
        return null;
      }
      if (
        rec?.blockedResult &&
        !this.isResultFullyRevealed(rec.videoId, rec.blockedResult) &&
        !this.isElementRevealedFor(
          targetReel,
          rec.videoId,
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
        if (rec.isAdBlock && (!this.hideShortsAds || !this.isReelAd(targetReel, liveOwnId))) {
          return null;
        }
        if (
          rec.blockedResult &&
          !this.isResultFullyRevealed(rec.videoId, rec.blockedResult) &&
          !this.isElementRevealedFor(
            targetReel,
            rec.videoId,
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
      const urlId = this.getCurrentUrlShortId();
      if (urlId) {
        const rec = this.trackedByVideoId.get(urlId);
        if (
          rec?.blockedResult &&
          !this.isResultFullyRevealed(rec.videoId, rec.blockedResult) &&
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
    const activeReel = this.getFirstActiveShortsReel();
    const dominant = this.getViewportDominantReel();

    // 1. If YouTube already reparented #shorts-player into a DIFFERENT reel that is at least as
    //    visible as the outgoing [is-active] reel (before moving [is-active] off the previous
    //    blocked reel!), immediately evaluate the player's host reel so the incoming Short unlocks at 0ms!
    const sharedPlayer = document.querySelector<HTMLElement>('#shorts-player');
    const playerHostReel = sharedPlayer?.closest<HTMLElement>(YT_SELECTORS.shortsRenderer) ?? null;
    if (playerHostReel && playerHostReel !== activeReel) {
      const hostOverlap = this.getVisibleOverlapPx(playerHostReel);
      const activeOverlap = activeReel ? this.getVisibleOverlapPx(activeReel) : { height: 0, visible: 0 };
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
        const activeOverlap = this.getVisibleOverlapPx(activeReel);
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
    const urlId = this.getCurrentUrlShortId();
    if (urlId) {
      const rec = this.trackedByVideoId.get(urlId);
      if (rec?.blockedResult && !this.isResultFullyRevealed(rec.videoId, rec.blockedResult)) {
        return rec;
      }
    }
    return null;
  }

  private findShortsVideos(reelEl?: HTMLElement): HTMLVideoElement[] {
    const seen = new Set<HTMLVideoElement>();
    const addAll = (list: NodeListOf<HTMLVideoElement> | undefined) => {
      if (!list) return;
      for (const v of list) seen.add(v);
    };
    if (reelEl) {
      addAll(reelEl.querySelectorAll<HTMLVideoElement>('video'));
    }
    addAll(
      document.querySelectorAll<HTMLVideoElement>(
        '#shorts-player video, ytd-shorts video.html5-main-video, ytd-reel-video-renderer[is-active] video, ytd-reel-video-renderer-cow video, ytd-reel-video-ad-renderer video'
      )
    );
    return [...seen];
  }

  private muteAndPauseVideo(video: HTMLVideoElement): void {
    if (!this.mutedVideos.has(video)) {
      this.mutedVideos.set(video, video.muted);
    }
    if (!video.muted) {
      video.muted = true;
    }
    if (!video.paused) {
      video.pause();
    }
  }

  private setSharedPlayerHidden(hidden: boolean, activeBlockedReel?: HTMLElement): void {
    if (hidden) {
      const playerEls = document.querySelectorAll<HTMLElement>(
        '#shorts-player, ytd-shorts #shorts-player'
      );
      for (const el of playerEls) {
        const hostReel = el.closest<HTMLElement>(YT_SELECTORS.shortsRenderer);
        // If YouTube already moved #shorts-player into a DIFFERENT visible non-blocked reel,
        // never hide it there so the incoming Short stays visible and smooth!
        if (
          activeBlockedReel &&
          hostReel &&
          hostReel !== activeBlockedReel &&
          hostReel.getAttribute('data-ytai-masked') !== 'true' &&
          this.getVisibleOverlapPx(hostReel).visible > 0
        ) {
          if (el.classList.contains('ytai-shorts-player-hidden')) {
            el.classList.remove('ytai-shorts-player-hidden');
          }
          this.hiddenPlayerEls.delete(el);
          continue;
        }
        if (!el.classList.contains('ytai-shorts-player-hidden')) {
          el.classList.add('ytai-shorts-player-hidden');
        }
        this.hiddenPlayerEls.add(el);
      }
    } else {
      for (const el of this.hiddenPlayerEls) {
        if (el.classList.contains('ytai-shorts-player-hidden')) {
          el.classList.remove('ytai-shorts-player-hidden');
        }
      }
      this.hiddenPlayerEls.clear();
    }
  }

  private restoreMutedVideos(): void {
    for (const [video, prevMuted] of this.mutedVideos) {
      try {
        video.muted = prevMuted;
      } catch {
        // Video element may have detached
      }
    }
    this.mutedVideos.clear();
  }

  private resumeUnblockedPlayback(): void {
    const activeReel = this.getActiveReelElement() ?? undefined;
    if (activeReel?.getAttribute('data-ytai-masked') === 'true') return;
    // If `#shorts-player` is still physically inside a different masked reel mid-scroll (e.g.
    // while scrolling off a hidden Sponsored Short), do not call play() on the outgoing ad player.
    const sharedPlayer = document.querySelector<HTMLElement>('#shorts-player');
    const playerHostReel = sharedPlayer?.closest<HTMLElement>(YT_SELECTORS.shortsRenderer) ?? null;
    if (
      playerHostReel &&
      playerHostReel !== activeReel &&
      playerHostReel.getAttribute('data-ytai-masked') === 'true'
    ) {
      return;
    }
    const videos = this.findShortsVideos(activeReel);
    for (const v of videos) {
      try {
        if (v.paused) {
          const res = v.play();
          if (res && typeof res.catch === 'function') {
            void res.catch(() => {});
          }
        }
      } catch {
        // Ignore play errors on stubbed or detached media elements
      }
    }
    this.onPlayerControl?.('play');
  }

  private releasePlaybackLock(resumeIfUnlocked = false): void {
    const prevLockedReel = this.lockedBlockedReel;
    const wasLocked =
      prevLockedReel !== null ||
      this.pauseGuardTimer !== null ||
      this.mutedVideos.size > 0 ||
      this.hiddenPlayerEls.size > 0;
    if (prevLockedReel && this.wasReelTrackedAsAd(prevLockedReel)) {
      this.lastAdReelLeftAt = Date.now();
      this.lastAdReelElement = prevLockedReel;
    }
    this.lockedBlockedReel = null;
    this.lastPauseControlAt = 0;
    this.mediaPauseBurstCount = 0;
    this.mediaPauseBurstWindowStart = 0;
    this.stopPauseGuardTimer();
    this.restoreMutedVideos();
    this.setSharedPlayerHidden(false);
    // If WE were actively holding #shorts-player paused for a previous blocked Short and the user
    // just scrolled onto an unblocked Short, resume playback immediately so it plays normally!
    if (resumeIfUnlocked && wasLocked && this.active && this.isAnyRuleExecutionEnabled()) {
      this.resumeUnblockedPlayback();
    }
  }

  private ensurePauseGuardTimer(): void {
    if (this.pauseGuardTimer !== null) return;
    this.pauseGuardTimer = window.setInterval(() => {
      if (!this.active) {
        this.releasePlaybackLock(false);
        return;
      }
      this.enforcePausedOnBlockedActive();
    }, 150);
  }

  private stopPauseGuardTimer(): void {
    if (this.pauseGuardTimer !== null) {
      window.clearInterval(this.pauseGuardTimer);
      this.pauseGuardTimer = null;
    }
  }

  private isLockedBlockedReelStillCurrent(targetReel: HTMLElement | null): boolean {
    const locked = this.lockedBlockedReel;
    if (!locked || !locked.isConnected || locked.getAttribute('data-ytai-masked') !== 'true') {
      return false;
    }
    if (targetReel && targetReel !== locked) {
      return false;
    }
    const activeReel = this.getFirstActiveShortsReel();
    if (activeReel && activeReel !== locked) {
      return false;
    }
    const sharedPlayer = document.querySelector<HTMLElement>('#shorts-player');
    const playerHostReel = sharedPlayer?.closest<HTMLElement>(YT_SELECTORS.shortsRenderer) ?? null;
    if (playerHostReel && playerHostReel !== locked) {
      if (!activeReel) {
        return false;
      }
      const hostOverlap = this.getVisibleOverlapPx(playerHostReel);
      const lockedOverlap = this.getVisibleOverlapPx(locked);
      if (
        hostOverlap.visible > 0 &&
        (lockedOverlap.height < 200 || hostOverlap.visible >= lockedOverlap.visible)
      ) {
        return false;
      }
    }
    const dominant = this.getViewportDominantReel();
    if (dominant && dominant.reel !== locked) {
      const lockedOverlap = this.getVisibleOverlapPx(locked);
      if (lockedOverlap.height < 200 || dominant.visible > lockedOverlap.visible) {
        return false;
      }
    }
    if (!activeReel && !playerHostReel && !dominant) {
      return false;
    }
    return true;
  }

  private enforcePausedOnBlockedActive(
    alreadyPausedVideo?: HTMLVideoElement,
    precomputedBlocked?: TrackedShort
  ): void {
    if (document.documentElement.getAttribute('data-ytai-shorts-stepping') === 'true') {
      return;
    }
    const activeBlocked = precomputedBlocked ?? this.getActiveBlockedShort();
    if (!activeBlocked) {
      this.releasePlaybackLock(true);
      return;
    }

    const isNewBlockedReel = this.lockedBlockedReel !== activeBlocked.element;
    this.lockedBlockedReel = activeBlocked.element;
    this.setSharedPlayerHidden(true, activeBlocked.element);
    if (
      isNewBlockedReel ||
      !activeBlocked.element.querySelector(
        ':scope > [data-ytai-role="mask-overlay"][data-ytai-positioned="true"]'
      )
    ) {
      this.syncBlockedMaskSize(activeBlocked.element);
    }
    const videos = this.findShortsVideos(activeBlocked.element);
    let pausedAnyVideo = Boolean(alreadyPausedVideo);
    for (const video of videos) {
      if (video === alreadyPausedVideo) {
        continue;
      }
      const videoReel = video.closest<HTMLElement>(YT_SELECTORS.shortsRenderer);
      if (
        videoReel &&
        videoReel !== activeBlocked.element &&
        videoReel.getAttribute('data-ytai-masked') !== 'true' &&
        this.getVisibleOverlapPx(videoReel).visible > 0
      ) {
        continue;
      }
      if (!video.paused) {
        pausedAnyVideo = true;
      }
      this.muteAndPauseVideo(video);
    }
    const sharedPlayer = document.querySelector<HTMLElement>('#shorts-player');
    const playerStillPlaying = Boolean(sharedPlayer?.classList.contains('playing-mode'));
    const now = Date.now();
    if (
      isNewBlockedReel ||
      ((pausedAnyVideo || videos.length === 0 || playerStillPlaying) &&
        now - this.lastPauseControlAt >= PAUSE_CONTROL_COOLDOWN_MS)
    ) {
      this.lastPauseControlAt = now;
      this.onPlayerControl?.('pause');
    }
    this.ensurePauseGuardTimer();
  }

  private findVerticalPlayerRect(
    containerReel: HTMLElement
  ): { left: number; top: number; width: number; height: number } | null {
    const reelRect = containerReel.getBoundingClientRect();
    if (reelRect.width < 150 || reelRect.height < 250) return null;

    const toRelativeBox = (boxRect: DOMRect) => {
      const relLeft = boxRect.left - reelRect.left - containerReel.clientLeft;
      const relTop = boxRect.top - reelRect.top - containerReel.clientTop;
      const maxW = Math.ceil(reelRect.width);
      const maxH = Math.ceil(reelRect.height);
      const floorLeft = Math.max(0, Math.min(maxW, Math.floor(relLeft)));
      const floorTop = Math.max(0, Math.min(maxH, Math.floor(relTop)));
      const rawWidth = Math.ceil(boxRect.width + (relLeft - Math.floor(relLeft)));
      const rawHeight = Math.ceil(boxRect.height + (relTop - Math.floor(relTop)));
      return {
        left: floorLeft,
        top: floorTop,
        width: Math.min(rawWidth, Math.max(0, maxW - floorLeft)),
        height: Math.min(rawHeight, Math.max(0, maxH - floorTop)),
      };
    };

    const isContainedInsideReel = (boxRect: DOMRect): boolean => {
      const relLeft = boxRect.left - reelRect.left - containerReel.clientLeft;
      const relTop = boxRect.top - reelRect.top - containerReel.clientTop;
      // Reject any element shifted outside this reel's bounds (e.g. sticky/reparented #shorts-player
      // during scroll) so a blocked reel's mask frame can NEVER jump downward onto the next Short!
      return (
        relLeft >= -24 &&
        relTop >= -24 &&
        relLeft + boxRect.width <= reelRect.width + 24 &&
        relTop + boxRect.height <= reelRect.height + 24
      );
    };

    const isFullVerticalFrame = (boxRect: DOMRect): boolean => {
      if (boxRect.width < 150 || boxRect.height < 250) return false;
      if (!isContainedInsideReel(boxRect)) return false;
      // Reject small inner previews or letterboxed 16:9 <video> elements shorter than 70% of the Short height
      if (boxRect.height < reelRect.height * 0.7) return false;
      // Ignore full-width horizontal wrappers (e.g. when zoomed out to 80% or less!)
      return boxRect.width <= boxRect.height * 1.15 || boxRect.width < reelRect.width * 0.85;
    };

    for (const sel of SHORTS_FRAME_SELECTORS) {
      const cand = containerReel.querySelector<HTMLElement>(sel);
      if (!cand) continue;
      const boxRect = cand.getBoundingClientRect();
      if (!isFullVerticalFrame(boxRect)) continue;
      return toRelativeBox(boxRect);
    }

    // Also support YouTube builds where #shorts-player is mounted as a sibling of the reel renderer,
    // ONLY when #shorts-player is NOT inside a different reel AND is actually contained inside this reel!
    if (containerReel.hasAttribute('is-active') || containerReel === this.getActiveReelElement()) {
      const globalPlayer = document.querySelector<HTMLElement>('#shorts-player');
      if (globalPlayer) {
        const playerHostReel = globalPlayer.closest<HTMLElement>(YT_SELECTORS.shortsRenderer);
        if (!playerHostReel || playerHostReel === containerReel) {
          const boxRect = globalPlayer.getBoundingClientRect();
          if (isFullVerticalFrame(boxRect)) {
            return toRelativeBox(boxRect);
          }
        }
      }
    }

    // If the reel element itself IS already the vertical 9:16 Short frame, cover 100% of it
    if (reelRect.width <= reelRect.height * 1.15) {
      return {
        left: 0,
        top: 0,
        width: Math.ceil(reelRect.width),
        height: Math.ceil(reelRect.height),
      };
    }

    return null;
  }

  private syncBlockedMaskSize(reelEl: HTMLElement): void {
    const overlays = reelEl.querySelectorAll<HTMLElement>(
      ':scope > [data-ytai-role="mask-overlay"], :scope > [data-ytai-role="revealed-shorts-frame"], :scope > [data-ytai-role="highlighted-shorts-frame"]'
    );
    if (overlays.length === 0) return;

    // 1. Measure this reel's own player box first; if preloaded reel isn't laid out yet,
    //    borrow the exact relative frame offsets from the active or first laid-out sibling reel.
    let box = this.findVerticalPlayerRect(reelEl);
    if (!box) {
      const siblingCandidates = [
        this.getActiveReelElement(),
        ...document.querySelectorAll<HTMLElement>(YT_SELECTORS.shortsRenderer),
      ];
      for (const sib of siblingCandidates) {
        if (!sib || sib === reelEl) continue;
        box = this.findVerticalPlayerRect(sib);
        if (box) break;
      }
    }

    for (const overlay of overlays) {
      if (box) {
        if (overlay.getAttribute('data-ytai-positioned') !== 'true') {
          overlay.setAttribute('data-ytai-positioned', 'true');
        }
        const leftVal = `${box.left}px`;
        const topVal = `${box.top}px`;
        const wVal = `${box.width}px`;
        const hVal = `${box.height}px`;
        if (overlay.style.getPropertyValue('--ytai-shorts-left') !== leftVal) {
          overlay.style.setProperty('--ytai-shorts-left', leftVal);
        }
        if (overlay.style.getPropertyValue('--ytai-shorts-top') !== topVal) {
          overlay.style.setProperty('--ytai-shorts-top', topVal);
        }
        if (overlay.style.getPropertyValue('--ytai-shorts-w') !== wVal) {
          overlay.style.setProperty('--ytai-shorts-w', wVal);
        }
        if (overlay.style.getPropertyValue('--ytai-shorts-h') !== hVal) {
          overlay.style.setProperty('--ytai-shorts-h', hVal);
        }
      } else if (overlay.hasAttribute('data-ytai-positioned')) {
        overlay.removeAttribute('data-ytai-positioned');
        overlay.style.removeProperty('--ytai-shorts-left');
        overlay.style.removeProperty('--ytai-shorts-top');
        overlay.style.removeProperty('--ytai-shorts-w');
        overlay.style.removeProperty('--ytai-shorts-h');
      }
    }
  }

  private syncAllBlockedMaskSizes(): void {
    for (const rec of this.trackedByVideoId.values()) {
      if (!rec.element.isConnected) continue;
      if (
        (rec.blockedResult && !this.isResultFullyRevealed(rec.videoId, rec.blockedResult)) ||
        rec.element.hasAttribute('data-ytai-revealed-blocked') ||
        rec.element.hasAttribute('data-ytai-highlighted-short')
      ) {
        this.syncBlockedMaskSize(rec.element);
      }
    }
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

  /**
   * Captures the outgoing Short's title & channel text right when YouTube recycles a
   * `<ytd-reel-video-renderer>` to a different videoId, so a lagging overlay `<h2>` can NEVER
   * contaminate the incoming Short's Title evaluation before YouTube re-renders the overlay.
   */
  private recordRecycledReelStaleDom(
    reel: HTMLElement,
    outgoingVideoId: string,
    prevTracked?: TrackedShort
  ): void {
    const staleTitles = new Set<string>();
    const staleChannels = new Set<string>();
    const domNow = extractShortDomText(reel);
    const prevMeta = this.metaByVideoId.get(outgoingVideoId);
    for (const t of [prevTracked?.input.title, prevMeta?.title, domNow.title]) {
      const clean = t?.trim().toLocaleLowerCase();
      if (clean) staleTitles.add(clean);
    }
    for (const c of [prevTracked?.input.channelName, prevMeta?.channelName, domNow.channelName]) {
      const clean = c?.trim().toLocaleLowerCase();
      if (clean) staleChannels.add(clean);
    }
    if (staleTitles.size > 0 || staleChannels.size > 0) {
      this.recycledStaleDomByElement.set(reel, {
        outgoingVideoId,
        staleTitles,
        staleChannels,
      });
    }
  }

  private resolveStaleDomGuardForReel(
    reel: HTMLElement,
    candidateId: string | null
  ): ShortDomStaleGuard | undefined {
    if (!candidateId) return undefined;
    const guard = this.recycledStaleDomByElement.get(reel);
    if (!guard || guard.outgoingVideoId === candidateId) return undefined;
    const domNow = extractShortDomText(reel);
    const domTitleLower = domNow.title.trim().toLocaleLowerCase();
    const domChanLower = domNow.channelName.trim().toLocaleLowerCase();
    if (domTitleLower && !guard.staleTitles.has(domTitleLower)) {
      guard.staleTitles.clear();
    }
    if (domChanLower && !guard.staleChannels.has(domChanLower)) {
      guard.staleChannels.clear();
    }
    if (guard.staleTitles.size === 0 && guard.staleChannels.size === 0) {
      this.recycledStaleDomByElement.delete(reel);
      return undefined;
    }
    return {
      ignoreTitles: guard.staleTitles.size > 0 ? guard.staleTitles : undefined,
      ignoreChannels: guard.staleChannels.size > 0 ? guard.staleChannels : undefined,
    };
  }

  /**
   * Synchronously strips stale masks from recycled or revealed reel elements (0ms latency)
   * so the previous Short's block overlay never lingers while the next Short is loading.
   */
  private cleanRecycledReelsNow(): void {
    const reels = this.getShortsReels();
    for (const reel of reels) {
      const rawLiveOwnId = extractReelOwnVideoId(reel);
      const liveOwnId =
        rawLiveOwnId && !this.isOwnedByAnotherConnectedReel(rawLiveOwnId, reel)
          ? rawLiveOwnId
          : null;
      const prevIdOnReel = this.elementToVideoId.get(reel) ?? null;
      const prevTracked = prevIdOnReel ? this.trackedByVideoId.get(prevIdOnReel) : undefined;
      const isAdNow = this.isReelAd(reel, liveOwnId ?? prevIdOnReel);

      // Handle Ad -> Organic reel recycling immediately at 0ms
      if (prevTracked?.isAdBlock && !isAdNow) {
        if (prevIdOnReel) {
          this.recordRecycledReelStaleDom(reel, prevIdOnReel, prevTracked);
        }
        if (
          liveOwnId &&
          this.isConfirmedOrganicVideoId(liveOwnId) &&
          reel.getAttribute('data-ytai-reel-ad') === 'true'
        ) {
          reel.removeAttribute('data-ytai-reel-ad');
        }
        removeMaskFromCard(reel);
        removeRevealedBlockedState(reel);
        removeHighlightedShortState(reel);
        reel.removeAttribute('data-ytai-short-id');
        if (prevTracked.element === reel) {
          this.trackedByVideoId.delete(prevIdOnReel!);
        }
        if (
          prevIdOnReel &&
          (!VALID_SHORT_ID_RE.test(prevIdOnReel) || this.isConfirmedOrganicVideoId(prevIdOnReel))
        ) {
          this.reportedAdKeys.delete(prevIdOnReel);
        }
        this.adKeyByElement.delete(reel);
        this.elementToVideoId.delete(reel);
        this.revealedOnElement.delete(reel);
        this.onPageStatsChanged?.();
        continue;
      }

      // Handle Organic -> Ad reel recycling (or newly hydrated ad badge) immediately at 0ms.
      // NEVER delete an earlier organic highlighted Short from the queue just because YouTube
      // recycled its off-screen DOM node into a Sponsored Ad!
      if (isAdNow && (!prevTracked || !prevTracked.isAdBlock)) {
        removeHighlightedShortState(reel);
        if (prevIdOnReel && this.isVideoIdConfirmedAd(reel, prevIdOnReel, liveOwnId)) {
          this.highlightQueue.remove(prevIdOnReel);
        }
        if (prevTracked && prevTracked.element === reel) {
          this.trackedByVideoId.delete(prevIdOnReel!);
          this.revealedOnElement.delete(reel);
        }
        if (this.hideShortsAds) {
          this.applyShortsAdBlock(reel, liveOwnId);
        } else {
          removeMaskFromCard(reel);
          removeRevealedBlockedState(reel);
        }
        continue;
      }

      if (liveOwnId && prevIdOnReel && prevIdOnReel !== liveOwnId) {
        this.recordRecycledReelStaleDom(reel, prevIdOnReel, prevTracked);
        removeMaskFromCard(reel);
        removeRevealedBlockedState(reel);
        removeHighlightedShortState(reel);
        reel.removeAttribute('data-ytai-short-id');
        if (prevTracked && prevTracked.element === reel) {
          this.trackedByVideoId.delete(prevIdOnReel);
        }
        this.elementToVideoId.set(reel, liveOwnId);
        reel.setAttribute('data-ytai-short-id', liveOwnId);

        const nextTracked = this.trackedByVideoId.get(liveOwnId);
        if (
          nextTracked &&
          nextTracked.blockedResult &&
          !this.isResultFullyRevealed(liveOwnId, nextTracked.blockedResult) &&
          !this.isOwnedByAnotherConnectedReel(liveOwnId, reel)
        ) {
          nextTracked.element = reel;
          this.applyEvaluationResult(nextTracked.blockedResult);
        } else if (
          nextTracked &&
          nextTracked.lastResult &&
          !nextTracked.lastResult.topFilter &&
          nextTracked.lastResult.topHighlighter &&
          !this.isOwnedByAnotherConnectedReel(liveOwnId, reel)
        ) {
          nextTracked.element = reel;
          this.applyEvaluationResult(nextTracked.lastResult);
        } else if (!nextTracked && !this.isOwnedByAnotherConnectedReel(liveOwnId, reel)) {
          const cachedBlocked = this.blockedResultsByVideoId.get(liveOwnId);
          if (
            cachedBlocked &&
            !this.isResultFullyRevealed(liveOwnId, cachedBlocked) &&
            (!this.ruleSetHash ||
              !cachedBlocked.ruleSetHash ||
              cachedBlocked.ruleSetHash === this.ruleSetHash)
          ) {
            this.trackedByVideoId.set(liveOwnId, {
              videoId: liveOwnId,
              element: reel,
              input: this.buildSequenceVideoInput(liveOwnId, {
                videoId: liveOwnId,
                thumbnailUrl: extractOwnReelThumbnailUrl(reel, liveOwnId),
              }),
              lastEvaluatedHash: this.getEvalToken(),
              lastResult: cachedBlocked,
              blockedResult: cachedBlocked,
            });
            this.applyEvaluationResult(cachedBlocked);
          }
        }
        this.onPageStatsChanged?.();
        continue;
      }

      const effectiveId = liveOwnId ?? prevIdOnReel;
      if (effectiveId && this.revealedIds.has(effectiveId)) {
        removeMaskFromCard(reel);
      }
    }
  }

  public scanNow(): void {
    if (!this.active || !this.isAnyRuleExecutionEnabled()) return;

    this.syncObservedShortsPlayer();
    const reels = this.getShortsReels();
    const activeReel = this.getActiveReelElement();
    const toEvaluate: VideoCardInput[] = [];
    const domOrderedIds: string[] = [];

    // First pass: map unique live reel-owned videoIds (ignoring #shorts-player, lagging URL,
    // and any duplicate ID already owned by another connected reel!) and immediately sync
    // authoritative DOM order into the queue BEFORE applying any evaluation results.
    const liveOwnIdByReel = new Map<HTMLElement, string | null>();
    const liveOwnerByVideoId = new Map<string, HTMLElement>();
    const prePassDomIds: string[] = [];
    for (const reel of reels) {
      const rawLiveOwnId = extractReelOwnVideoId(reel);
      if (rawLiveOwnId && !this.isOwnedByAnotherConnectedReel(rawLiveOwnId, reel, liveOwnerByVideoId)) {
        liveOwnIdByReel.set(reel, rawLiveOwnId);
        liveOwnerByVideoId.set(rawLiveOwnId, reel);
        if (VALID_SHORT_ID_RE.test(rawLiveOwnId) && !this.isReelAd(reel, rawLiveOwnId)) {
          prePassDomIds.push(rawLiveOwnId);
        }
      } else {
        liveOwnIdByReel.set(reel, null);
        const fallbackId = this.resolveReelVideoId(reel);
        if (fallbackId && VALID_SHORT_ID_RE.test(fallbackId) && !this.isReelAd(reel, fallbackId)) {
          prePassDomIds.push(fallbackId);
        }
      }
    }
    if (prePassDomIds.length > 0) {
      this.highlightQueue.syncTimelineOrder(prePassDomIds, { source: 'dom' });
    }

    const activeDomIdx = activeReel ? reels.indexOf(activeReel) : -1;
    const activeRect =
      activeReel && typeof activeReel.getBoundingClientRect === 'function'
        ? activeReel.getBoundingClientRect()
        : null;
    const hasLayoutGeometry = Boolean(
      activeRect &&
        activeRect.height > 0 &&
        reels.some((r) => {
          const rect = typeof r.getBoundingClientRect === 'function' ? r.getBoundingClientRect() : null;
          return Boolean(rect && (rect.width > 0 || rect.height > 0));
        })
    );

    let domIdx = -1;
    for (const reel of reels) {
      domIdx++;
      const liveOwnId = liveOwnIdByReel.get(reel) ?? null;
      const prevIdOnReel = this.elementToVideoId.get(reel) ?? null;
      const isCurrentlyActive = reel.hasAttribute('is-active') || reel === activeReel;
      let reelPriority = 1;
      let reelVisualOrder = 1 + domIdx;
      if (isCurrentlyActive) {
        reelPriority = 0;
        reelVisualOrder = 0;
      } else if (hasLayoutGeometry && activeRect && typeof reel.getBoundingClientRect === 'function') {
        const rect = reel.getBoundingClientRect();
        if (rect.height > 0 && rect.top < activeRect.top - 10) {
          reelPriority = 3;
          reelVisualOrder = 1000 + Math.round(activeRect.top - rect.top);
        } else if (rect.height > 0) {
          reelPriority = 1;
          reelVisualOrder = 1 + Math.max(0, Math.round(rect.top - activeRect.top));
        }
      } else if (activeDomIdx !== -1 && domIdx < activeDomIdx) {
        reelPriority = 3;
        reelVisualOrder = 1000 + (activeDomIdx - domIdx);
      } else if (activeDomIdx !== -1) {
        reelPriority = 1;
        reelVisualOrder = 1 + (domIdx - activeDomIdx);
      }

      // Handle genuine Shorts DOM node recycling ONLY when this reel's OWN live DOM signals
      // changed to a different videoId — NEVER because of a lagging URL or shared #shorts-player!
      if (liveOwnId && prevIdOnReel && prevIdOnReel !== liveOwnId) {
        const prevTracked = this.trackedByVideoId.get(prevIdOnReel);
        this.recordRecycledReelStaleDom(reel, prevIdOnReel, prevTracked);
        removeMaskFromCard(reel);
        removeRevealedBlockedState(reel);
        removeHighlightedShortState(reel);
        reel.removeAttribute('data-ytai-short-id');
        if (prevTracked && prevTracked.element === reel) {
          this.trackedByVideoId.delete(prevIdOnReel);
        }
      }

      // Check Shorts Ad status BEFORE any URL fallback so an ad without an 11-char videoId
      // never steals the previous organic Short's URL videoId!
      if (this.isReelAd(reel, liveOwnId ?? prevIdOnReel)) {
        removeHighlightedShortState(reel);
        if (liveOwnId && this.isVideoIdConfirmedAd(reel, liveOwnId, liveOwnId)) {
          this.highlightQueue.remove(liveOwnId);
        }
        if (prevIdOnReel && this.isVideoIdConfirmedAd(reel, prevIdOnReel, liveOwnId)) {
          this.highlightQueue.remove(prevIdOnReel);
        }
        if (this.hideShortsAds) {
          this.applyShortsAdBlock(reel, liveOwnId);
          continue;
        }
        for (const adIdCand of [liveOwnId, prevIdOnReel]) {
          if (!adIdCand) continue;
          const existingAd = this.trackedByVideoId.get(adIdCand);
          if (existingAd && existingAd.element === reel) {
            removeMaskFromCard(existingAd.element);
            removeRevealedBlockedState(existingAd.element);
            this.trackedByVideoId.delete(adIdCand);
          }
        }
        removeMaskFromCard(reel);
        removeRevealedBlockedState(reel);
        continue;
      }

      // Handle Ad -> Organic transition cleanly inside scanNow() as well (including unhydrated
      // recycled reels where liveOwnId is still null so the previous ad's mask/ID cannot linger)
      const prevTrackedOnReel = prevIdOnReel ? this.trackedByVideoId.get(prevIdOnReel) : undefined;
      let effectivePrevIdOnReel = prevIdOnReel;
      if (prevTrackedOnReel?.isAdBlock && prevTrackedOnReel.element === reel) {
        if (prevIdOnReel) {
          this.recordRecycledReelStaleDom(reel, prevIdOnReel, prevTrackedOnReel);
        }
        if (
          liveOwnId &&
          this.isConfirmedOrganicVideoId(liveOwnId) &&
          reel.getAttribute('data-ytai-reel-ad') === 'true'
        ) {
          reel.removeAttribute('data-ytai-reel-ad');
        }
        removeMaskFromCard(reel);
        removeRevealedBlockedState(reel);
        removeHighlightedShortState(reel);
        reel.removeAttribute('data-ytai-short-id');
        this.trackedByVideoId.delete(prevIdOnReel!);
        if (
          prevIdOnReel &&
          (!VALID_SHORT_ID_RE.test(prevIdOnReel) || this.isConfirmedOrganicVideoId(prevIdOnReel))
        ) {
          this.reportedAdKeys.delete(prevIdOnReel);
        }
        this.adKeyByElement.delete(reel);
        this.elementToVideoId.delete(reel);
        this.revealedOnElement.delete(reel);
        effectivePrevIdOnReel = null;
      }

      if (!this.masterEnabled) {
        continue;
      }

      // Resolve this reel's authoritative videoId cleanly:
      // 1. Live own ID -> 2. Previously mapped ID -> 3. Stamped ID -> 4. Unclaimed active URL ID
      let candidateId: string | null = liveOwnId;
      if (!candidateId && effectivePrevIdOnReel && !effectivePrevIdOnReel.startsWith('ytai-ad-')) {
        candidateId = effectivePrevIdOnReel;
      }
      if (!candidateId) {
        const stamped = reel.getAttribute('data-ytai-short-id');
        if (stamped && /^[a-zA-Z0-9_-]{11}$/.test(stamped)) {
          candidateId = stamped;
        }
      }
      if (!candidateId && isCurrentlyActive) {
        const urlId = this.getCurrentUrlShortId();
        if (
          urlId &&
          !this.metaByVideoId.get(urlId)?.isAd &&
          !this.isOwnedByAnotherConnectedReel(urlId, reel, liveOwnerByVideoId)
        ) {
          candidateId = urlId;
        }
      }

      // Ironclad guard: never let a reel claim or be masked under a videoId owned by another connected reel
      if (candidateId && this.isOwnedByAnotherConnectedReel(candidateId, reel, liveOwnerByVideoId)) {
        continue;
      }

      if (candidateId) {
        this.elementToVideoId.set(reel, candidateId);
        if (reel.getAttribute('data-ytai-short-id') !== candidateId) {
          reel.setAttribute('data-ytai-short-id', candidateId);
        }
        if (VALID_SHORT_ID_RE.test(candidateId) && !this.metaByVideoId.get(candidateId)?.isAd) {
          domOrderedIds.push(candidateId);
        }
      }

      if (candidateId && this.metaByVideoId.get(candidateId)?.isAd && this.isReelAd(reel, candidateId)) {
        if (this.hideShortsAds) {
          this.applyShortsAdBlock(reel, candidateId);
          continue;
        }
        const existingAd = this.trackedByVideoId.get(candidateId);
        if (existingAd && existingAd.element === reel) {
          removeMaskFromCard(existingAd.element);
          removeRevealedBlockedState(existingAd.element);
          this.trackedByVideoId.delete(candidateId);
        }
        removeMaskFromCard(reel);
        removeRevealedBlockedState(reel);
        continue;
      }

      // If this Short was already revealed by the user in this session, guarantee it stays unmasked!
      if (candidateId && this.revealedIds.has(candidateId)) {
        removeMaskFromCard(reel);
        const existingRev = this.trackedByVideoId.get(candidateId);
        if (existingRev) {
          existingRev.element = reel;
          existingRev.blockedResult = undefined;
          const revFilters = existingRev.isAdBlock
            ? existingRev.adMatch
              ? [existingRev.adMatch]
              : []
            : existingRev.lastResult?.topFilter
              ? this.getUnrevealedFilters(existingRev.lastResult).activeFilters
              : [];
          if (revFilters.length > 0) {
            this.mountRevealedBlockedShort(reel, candidateId, revFilters, Boolean(existingRev.isAdBlock));
          }
        }
        continue;
      }

      const meta = candidateId ? this.metaByVideoId.get(candidateId) : undefined;
      const staleDomGuard = this.resolveStaleDomGuardForReel(reel, candidateId);
      const domInput = candidateId
        ? extractPreloadedShortInput(reel, meta, candidateId, staleDomGuard)
        : null;
      const seqRecForReel = candidateId ? this.sequenceByVideoId.get(candidateId) : undefined;
      let input: VideoCardInput | null = domInput;
      if (!input && candidateId) {
        if (seqRecForReel) {
          input = {
            ...this.buildSequenceVideoInput(candidateId, {
              videoId: candidateId,
              title: seqRecForReel.input.title,
              channelName: seqRecForReel.input.channelName,
              thumbnailUrl:
                extractOwnReelThumbnailUrl(reel, candidateId) || seqRecForReel.input.thumbnailUrl,
            }),
            priority: 1,
          };
        } else if (hasOwnReelPreloadSignal(reel, candidateId)) {
          // Mounted preloaded Short ahead of the active reel with a real poster thumbnail or
          // Polymer-verified non-ad ID: dispatch with empty title (NEVER synthetic "Short <id>")
          // so SW Pass 2A hydrates metadata & evaluates it before the user scrolls to it!
          input = {
            ...this.buildSequenceVideoInput(candidateId, {
              videoId: candidateId,
              thumbnailUrl: extractOwnReelThumbnailUrl(reel, candidateId),
            }),
            priority: 1,
          };
        } else {
          const cachedBlocked = this.blockedResultsByVideoId.get(candidateId);
          if (
            cachedBlocked &&
            (!this.ruleSetHash ||
              !cachedBlocked.ruleSetHash ||
              cachedBlocked.ruleSetHash === this.ruleSetHash)
          ) {
            input = {
              ...this.buildSequenceVideoInput(candidateId, {
                videoId: candidateId,
                thumbnailUrl: extractOwnReelThumbnailUrl(reel, candidateId),
              }),
              priority: isCurrentlyActive ? 0 : 1,
            };
          } else if (isCurrentlyActive && VALID_SHORT_ID_RE.test(candidateId)) {
            input = {
              ...this.buildSequenceVideoInput(candidateId, {
                videoId: candidateId,
                thumbnailUrl: extractOwnReelThumbnailUrl(reel, candidateId),
              }),
              priority: 0,
            };
          }
        }
      }

      // Guard against ID/attribute drift on an already-revealed reel element while still allowing
      // genuine DOM recycling when a new authoritative liveOwnId appears!
      if (
        this.isElementRevealedFor(reel, candidateId, input?.title, input?.channelName, liveOwnId)
      ) {
        removeMaskFromCard(reel);
        if (candidateId) {
          const existingRev = this.trackedByVideoId.get(candidateId);
          if (existingRev) {
            existingRev.element = reel;
            existingRev.blockedResult = undefined;
          }
        }
        continue;
      }

      if (!input) continue;

      const evalToken = this.getEvalToken();
      const prioritizedInput: VideoCardInput = {
        ...input,
        priority: isCurrentlyActive ? 0 : Math.max(reelPriority, input.priority > 1 ? 1 : reelPriority),
        visualOrder: isCurrentlyActive ? 0 : reelVisualOrder,
        scanGen: this.scanGeneration,
      };

      const existing = this.trackedByVideoId.get(prioritizedInput.videoId);
      if (existing) {
        const prevTagsSig = existing.input.tags?.join('|') ?? '';
        const nextTagsSig = prioritizedInput.tags?.join('|') ?? '';
        const prevStructuredSig =
          existing.input.structuredInfo?.map((s) => `${s.kind}:${s.label}`).join('|') ?? '';
        const nextStructuredSig =
          prioritizedInput.structuredInfo?.map((s) => `${s.kind}:${s.label}`).join('|') ?? '';
        // Only treat title/channel updates as legitimate metadata improvement when previously empty
        // OR corroborated by MAIN-world `metaByVideoId` — prevents mid-recycle DOM churn (where
        // YouTube updates `<h2>` a frame before swapping the poster/Polymer ID) from corrupting a
        // confirmed Short's title or triggering a spurious non-match evaluation!
        const authMeta = this.metaByVideoId.get(prioritizedInput.videoId);
        const titleLegitimatelyImproved = Boolean(
          prioritizedInput.title &&
            existing.input.title !== prioritizedInput.title &&
            (!existing.input.title ||
              !existing.lastResult ||
              authMeta?.title === prioritizedInput.title)
        );
        const channelLegitimatelyImproved = Boolean(
          prioritizedInput.channelName &&
            existing.input.channelName !== prioritizedInput.channelName &&
            (!existing.input.channelName ||
              !existing.lastResult ||
              authMeta?.channelName === prioritizedInput.channelName)
        );
        const metaImproved =
          titleLegitimatelyImproved ||
          channelLegitimatelyImproved ||
          (Boolean(prioritizedInput.description) &&
            (existing.input.description ?? '') !== (prioritizedInput.description ?? '')) ||
          (Boolean(prioritizedInput.category) &&
            (existing.input.category ?? '') !== (prioritizedInput.category ?? '')) ||
          (Boolean(nextStructuredSig) && prevStructuredSig !== nextStructuredSig) ||
          (Boolean(nextTagsSig) && prevTagsSig !== nextTagsSig);
        const elementReplaced = existing.element !== reel;
        existing.element = reel;
        existing.input = {
          ...existing.input,
          ...prioritizedInput,
          title:
            titleLegitimatelyImproved || !existing.input.title
              ? prioritizedInput.title || existing.input.title
              : existing.input.title,
          channelName:
            channelLegitimatelyImproved || !existing.input.channelName
              ? prioritizedInput.channelName || existing.input.channelName
              : existing.input.channelName,
          description: prioritizedInput.description || existing.input.description,
          category: prioritizedInput.category || existing.input.category,
          tags: prioritizedInput.tags ?? existing.input.tags,
          structuredInfo: prioritizedInput.structuredInfo ?? existing.input.structuredInfo,
          metadataFromPage:
            Boolean(prioritizedInput.metadataFromPage || existing.input.metadataFromPage) ||
            undefined,
        };
        this.highlightQueue.updateMeta(
          prioritizedInput.videoId,
          existing.input.title,
          existing.input.channelName,
          existing.input.thumbnailUrl
        );
        if (elementReplaced && existing.blockedResult) {
          this.applyEvaluationResult(existing.blockedResult);
          continue;
        }
        if (
          elementReplaced &&
          existing.lastResult &&
          !existing.lastResult.topFilter &&
          existing.lastResult.topHighlighter
        ) {
          this.applyEvaluationResult(existing.lastResult);
          continue;
        }
        if (existing.lastEvaluatedHash === evalToken && !metaImproved && !elementReplaced) {
          if (
            existing.blockedResult &&
            !this.isResultFullyRevealed(prioritizedInput.videoId, existing.blockedResult)
          ) {
            if (
              reel.getAttribute('data-ytai-masked') !== 'true' ||
              !reel.querySelector(':scope > [data-ytai-role="mask-overlay"]')
            ) {
              this.applyEvaluationResult(existing.blockedResult);
            } else {
              this.syncBlockedMaskSize(reel);
            }
          } else if (
            existing.lastResult &&
            !existing.lastResult.topFilter &&
            existing.lastResult.topHighlighter
          ) {
            applyHighlightedShortState(reel, existing.lastResult);
            this.observeReelResize(reel);
            this.syncBlockedMaskSize(reel);
          }
          continue;
        }
        if (metaImproved || elementReplaced) {
          existing.lastEvaluatedHash = '';
        }
      } else {
        const seqRec = seqRecForReel;
        const mergedWithSeqInput: VideoCardInput = seqRec
          ? {
              ...seqRec.input,
              ...prioritizedInput,
              title: meta?.title?.trim() || seqRec.input.title || prioritizedInput.title,
              channelName:
                meta?.channelName?.trim() || seqRec.input.channelName || prioritizedInput.channelName,
              description: prioritizedInput.description || seqRec.input.description,
              category: prioritizedInput.category || seqRec.input.category,
              tags: prioritizedInput.tags ?? seqRec.input.tags,
              structuredInfo: prioritizedInput.structuredInfo ?? seqRec.input.structuredInfo,
            }
          : prioritizedInput;
        const seqStructuredSig =
          seqRec?.input.structuredInfo?.map((s) => `${s.kind}:${s.label}`).join('|') ?? '';
        const nextStructuredSig =
          mergedWithSeqInput.structuredInfo?.map((s) => `${s.kind}:${s.label}`).join('|') ?? '';
        const seqTagsSig = seqRec?.input.tags?.join('|') ?? '';
        const nextTagsSig = mergedWithSeqInput.tags?.join('|') ?? '';
        const seqAddedMeta = Boolean(
          seqRec &&
            ((Boolean(mergedWithSeqInput.category) &&
              (seqRec.input.category ?? '') !== (mergedWithSeqInput.category ?? '')) ||
              (Boolean(nextStructuredSig) && seqStructuredSig !== nextStructuredSig) ||
              (Boolean(mergedWithSeqInput.description) &&
                (seqRec.input.description ?? '') !== (mergedWithSeqInput.description ?? '')) ||
              (Boolean(nextTagsSig) && seqTagsSig !== nextTagsSig))
        );
        if (
          seqRec?.lastResult &&
          (!this.ruleSetHash ||
            !seqRec.lastResult.ruleSetHash ||
            seqRec.lastResult.ruleSetHash === this.ruleSetHash)
        ) {
          const seqInputFresh = seqRec.lastEvaluatedHash === evalToken && !seqAddedMeta;
          this.trackedByVideoId.set(mergedWithSeqInput.videoId, {
            videoId: mergedWithSeqInput.videoId,
            element: reel,
            input: mergedWithSeqInput,
            lastEvaluatedHash: seqInputFresh ? evalToken : '',
            lastResult: seqRec.lastResult,
          });
          this.applyEvaluationResult(seqRec.lastResult);
          if (seqInputFresh) {
            continue;
          }
        } else if (seqRec && seqRec.lastEvaluatedHash === evalToken && !seqAddedMeta) {
          // Sequence Short is already in-flight in the service worker under this ruleset:
          // attach the mounted DOM reel so the highlight frame paints at 0ms when the result returns,
          // and immediately promote if it just became active (0) or mounted preloaded next (1).
          this.trackedByVideoId.set(mergedWithSeqInput.videoId, {
            videoId: mergedWithSeqInput.videoId,
            element: reel,
            input: mergedWithSeqInput,
            lastEvaluatedHash: evalToken,
          });
          const needsPriorityPromotion =
            isCurrentlyActive || prioritizedInput.priority < seqRec.input.priority;
          if (!needsPriorityPromotion) {
            continue;
          }
        } else {
          const cachedBlocked = this.blockedResultsByVideoId.get(mergedWithSeqInput.videoId);
          if (
            cachedBlocked &&
            (!this.ruleSetHash ||
              !cachedBlocked.ruleSetHash ||
              cachedBlocked.ruleSetHash === this.ruleSetHash)
          ) {
            this.trackedByVideoId.set(mergedWithSeqInput.videoId, {
              videoId: mergedWithSeqInput.videoId,
              element: reel,
              input: mergedWithSeqInput,
              lastEvaluatedHash: evalToken,
              lastResult: cachedBlocked,
              blockedResult: cachedBlocked,
            });
            this.applyEvaluationResult(cachedBlocked);
            continue;
          }
          const queuedEntry = this.highlightQueue.getEntry(mergedWithSeqInput.videoId);
          if (
            queuedEntry?.result &&
            (!this.ruleSetHash ||
              !queuedEntry.result.ruleSetHash ||
              queuedEntry.result.ruleSetHash === this.ruleSetHash)
          ) {
            // Re-mounted a previously highlighted Short whose earlier DOM reel was recycled:
            // immediately restore its 9:16 DOM highlight glow frame at 0ms without dropping it!
            this.trackedByVideoId.set(mergedWithSeqInput.videoId, {
              videoId: mergedWithSeqInput.videoId,
              element: reel,
              input: mergedWithSeqInput,
              lastEvaluatedHash: evalToken,
              lastResult: queuedEntry.result,
            });
            this.applyEvaluationResult(queuedEntry.result);
            continue;
          }
          this.trackedByVideoId.set(mergedWithSeqInput.videoId, {
            videoId: mergedWithSeqInput.videoId,
            element: reel,
            input: mergedWithSeqInput,
            lastEvaluatedHash: '',
          });
        }
      }

      const trackedForDispatch = this.trackedByVideoId.get(prioritizedInput.videoId);
      if (
        trackedForDispatch &&
        !trackedForDispatch.lastResult &&
        this.localRules.length > 0 &&
        this.masterEnabled
      ) {
        const { authoritativeResult } = evaluateStage0Deterministic({
          video: trackedForDispatch.input,
          rules: this.localRules,
          ruleSetHash: this.ruleSetHash,
          aiEnabled: this.localAiEnabled,
        });
        if (authoritativeResult.topFilter || authoritativeResult.topHighlighter) {
          this.applyEvaluationResult(authoritativeResult);
        }
      }
      if (trackedForDispatch) {
        trackedForDispatch.lastEvaluatedHash = evalToken;
        toEvaluate.push(trackedForDispatch.input);
      } else {
        toEvaluate.push(prioritizedInput);
      }
    }

    if (this.masterEnabled) {
      if (domOrderedIds.length > 0) {
        this.highlightQueue.syncTimelineOrder(domOrderedIds, { source: 'dom' });
      }
      this.syncActiveHighlightQueueState();

      if (toEvaluate.length > 0) {
        toEvaluate.sort(
          (a, b) =>
            a.priority - b.priority ||
            (a.visualOrder ?? Number.MAX_SAFE_INTEGER) - (b.visualOrder ?? Number.MAX_SAFE_INTEGER)
        );
        this.onRequestEvaluate(toEvaluate);
      }
      this.dispatchUpcomingSequenceShorts();
    }
    this.enforcePausedOnBlockedActive();
    this.emitScanDiagnostic(reels);
  }

  private emitScanDiagnostic(reels: readonly HTMLElement[]): void {
    if (!this.onDiagnostic) return;
    const reelCount = reels.length;
    let cowCount = 0;
    for (const r of reels) {
      if (r.tagName.toLowerCase() === 'ytd-reel-video-renderer-cow') {
        cowCount++;
      }
    }
    let trackedTotal = 0;
    let adBlockedCount = 0;
    for (const rec of this.trackedByVideoId.values()) {
      if (rec.element.isConnected) {
        trackedTotal++;
        if (rec.isAdBlock) adBlockedCount++;
      }
    }
    let adsOverlayPopulated = 0;
    for (const overlay of document.querySelectorAll<HTMLElement>(
      '#shorts-container #ads-overlay, ytd-shorts #ads-overlay'
    )) {
      if (
        !overlay.hasAttribute('hidden') &&
        (overlay.childElementCount > 0 || Boolean(overlay.textContent?.trim()))
      ) {
        adsOverlayPopulated++;
      }
    }
    const shortsPlayer = document.querySelector<HTMLElement>('#shorts-player');
    const playerAdShowing = Boolean(
      shortsPlayer &&
        (shortsPlayer.classList.contains('ad-showing') ||
          shortsPlayer.classList.contains('ad-interrupting'))
    );
    const sequenceTotal = this.sequenceByVideoId.size;
    const activeBound = Boolean(this.getActiveReelElement());
    const sig = `${reelCount}|${cowCount}|${trackedTotal}|${adBlockedCount}|${sequenceTotal}|${activeBound ? 1 : 0}|${this.hideShortsAds ? 1 : 0}|${adsOverlayPopulated}|${playerAdShowing ? 1 : 0}`;
    if (sig === this.lastDiagSig) return;
    this.lastDiagSig = sig;
    this.onDiagnostic(
      'debug',
      'shorts_reels_scanned',
      `Scanned ${reelCount} Shorts reel(s) (${trackedTotal} tracked, ${sequenceTotal} queued)`,
      {
        reelCount,
        cowCount,
        trackedTotal,
        adBlockedCount,
        sequenceTotal,
        activeBound,
        hideShortsAds: this.hideShortsAds,
        adsOverlayPopulated,
        playerAdShowing,
      }
    );
  }
}
