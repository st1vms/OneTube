import { mergeStructuredVideoInfo } from '../../../shared/description-utils';
import type { ShortsSequenceItem } from '../../../shared/messages';
import type { VideoCardInput, VideoEvaluationResult } from '../../../shared/types';
import {
  removeMaskFromCard,
  removeRevealedBlockedState,
} from '../../renderers/mask-overlay';
import {
  removeHighlightedShortState,
  type ShortsHighlightQueueController,
} from '../../renderers/shorts-highlight';
import {
  extractReelOwnVideoId,
  type ShortMetaFallback,
} from '../../selectors';
import {
  buildSequenceVideoInputFromMeta,
  getActiveReelElement,
  getCurrentUrlShortId,
  getShortsReels,
  MAX_CACHED_META,
  MAX_SEQUENCE_LOOKAHEAD,
  MAX_STORED_SEQUENCE,
  normalizeShortsChannelKey,
  VALID_SHORT_ID_RE,
  type SequenceShortRecord,
  type TrackedShort,
} from './shorts-types';

export interface ShortsSequenceTrackerHooks {
  trackedByVideoId: Map<string, TrackedShort>;
  blockedResultsByVideoId: Map<string, VideoEvaluationResult>;
  reportedAdKeys: Set<string>;
  highlightQueue: ShortsHighlightQueueController;
  isActive: () => boolean;
  isMasterEnabled: () => boolean;
  isHideShortsAdsEnabled: () => boolean;
  isAnyRuleExecutionEnabled: () => boolean;
  getEvalToken: () => string;
  getScanGeneration: () => number;
  isReelAd: (reel: HTMLElement, videoId?: string | null) => boolean;
  resolveReelVideoId: (reel: HTMLElement) => string | null;
  applyShortsAdBlock: (reel: HTMLElement, liveOwnId: string | null) => boolean;
  cleanRecycledReelsNow: () => void;
  enforcePausedOnBlockedActive: () => void;
  scheduleScan: () => void;
  onRequestEvaluate: (videos: VideoCardInput[]) => void;
  onPageStatsChanged?: () => void;
}

export class ShortsSequenceTracker {
  private readonly hooks: ShortsSequenceTrackerHooks;
  public readonly sequenceByVideoId = new Map<string, SequenceShortRecord>();
  public readonly metaByVideoId = new Map<string, ShortMetaFallback>();
  private nextSequenceOrder = 0;

  constructor(hooks: ShortsSequenceTrackerHooks) {
    this.hooks = hooks;
  }

  public clearOnStop(): void {
    this.sequenceByVideoId.clear();
    this.nextSequenceOrder = 0;
  }

  public resetForRulesChange(clearResults: boolean): void {
    for (const seq of this.sequenceByVideoId.values()) {
      seq.lastEvaluatedHash = '';
      if (clearResults) {
        seq.lastResult = undefined;
      }
    }
  }

  public isConfirmedOrganicVideoId(videoId: string | null | undefined): boolean {
    if (!videoId || !VALID_SHORT_ID_RE.test(videoId)) return false;
    const meta = this.metaByVideoId.get(videoId);
    if (meta?.isAd === true) return false;
    if (meta?.isAd === false) return true;
    return this.sequenceByVideoId.has(videoId);
  }

  public buildSequenceVideoInput(
    videoId: string,
    item?: Partial<ShortsSequenceItem>
  ): VideoCardInput {
    return buildSequenceVideoInputFromMeta(this.metaByVideoId, videoId, item);
  }

  public getActiveShortVideoId(): string | null {
    const activeReel = getActiveReelElement();
    if (activeReel) {
      if (this.hooks.isReelAd(activeReel)) return null;
      const id = this.hooks.resolveReelVideoId(activeReel);
      if (id && VALID_SHORT_ID_RE.test(id)) return id;
    }
    return getCurrentUrlShortId();
  }

  /**
   * Synchronizes the live DOM reel order top-to-bottom AND exact active Short position
   * (including fractional anchoring between neighbors when currently viewing a Shorts Ad or
   * temporarily unhydrated reel so the queue position marker never jumps out of place).
   */
  public syncActiveHighlightQueueState(): void {
    if (!this.hooks.isActive() || !this.hooks.isMasterEnabled()) return;
    const reels = getShortsReels();
    const activeReel = getActiveReelElement();
    const domOrderedIds: string[] = [];
    const organicIdByReelIdx: Array<string | null> = [];
    let activeDomIdx = -1;

    for (let i = 0; i < reels.length; i++) {
      const reel = reels[i];
      if (reel === activeReel) activeDomIdx = i;
      const rawId = this.hooks.resolveReelVideoId(reel);
      const isOrganic =
        Boolean(rawId && VALID_SHORT_ID_RE.test(rawId)) && !this.hooks.isReelAd(reel, rawId);
      if (isOrganic && rawId) {
        domOrderedIds.push(rawId);
        organicIdByReelIdx.push(rawId);
      } else {
        organicIdByReelIdx.push(null);
      }
    }

    if (domOrderedIds.length > 0) {
      this.hooks.highlightQueue.syncTimelineOrder(domOrderedIds, { source: 'dom' });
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
          (activeReel && !this.hooks.isReelAd(activeReel) ? getCurrentUrlShortId() : null)
        : getCurrentUrlShortId();

    this.hooks.highlightQueue.setActiveVideo(activeId, anchorPrevId, anchorNextId);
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
      const existingTracked = this.hooks.trackedByVideoId.get(videoId);
      if (existingTracked?.isAdBlock && existingTracked.element.isConnected) {
        if (extractReelOwnVideoId(existingTracked.element) === videoId) {
          existingTracked.element.removeAttribute('data-ytai-reel-ad');
        }
        this.hooks.reportedAdKeys.delete(videoId);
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
        this.hooks.highlightQueue.updateMeta(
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
      if (this.hooks.isActive() && this.hooks.isMasterEnabled()) {
        this.syncActiveHighlightQueueState();
      }
      this.hooks.highlightQueue.syncTimelineOrder(orderedIds, { source: 'sequence' });
    }

    if (this.hooks.isActive() && this.hooks.isMasterEnabled()) {
      if (unblockedTrackedAd) {
        this.hooks.cleanRecycledReelsNow();
        this.hooks.enforcePausedOnBlockedActive();
        this.hooks.scheduleScan();
      }
      this.syncActiveHighlightQueueState();
      this.dispatchUpcomingSequenceShorts();
    }
  }

  public dispatchUpcomingSequenceShorts(): void {
    if (!this.hooks.isActive() || !this.hooks.isMasterEnabled() || this.sequenceByVideoId.size === 0) {
      return;
    }

    const evalToken = this.hooks.getEvalToken();
    const activeId = this.getActiveShortVideoId();
    const activeTimelineIdx = activeId ? this.hooks.highlightQueue.getTimelineIndex(activeId) : -1;
    const activeOrder =
      activeId && this.sequenceByVideoId.has(activeId)
        ? this.sequenceByVideoId.get(activeId)!.sequenceOrder
        : -1;

    const ordered = [...this.sequenceByVideoId.values()].sort((a, b) => {
      const idxA = this.hooks.highlightQueue.getTimelineIndex(a.videoId);
      const idxB = this.hooks.highlightQueue.getTimelineIndex(b.videoId);
      if (idxA !== -1 && idxB !== -1 && idxA !== idxB) {
        return idxA - idxB;
      }
      return a.sequenceOrder - b.sequenceOrder;
    });

    const toEvaluate: VideoCardInput[] = [];
    let lookaheadCount = 0;

    for (const seq of ordered) {
      const seqTimelineIdx = this.hooks.highlightQueue.getTimelineIndex(seq.videoId);
      const isBeforeActive =
        activeTimelineIdx !== -1 && seqTimelineIdx !== -1
          ? seqTimelineIdx < activeTimelineIdx
          : activeOrder !== -1 && seq.sequenceOrder < activeOrder;
      if (isBeforeActive) continue;
      if (this.metaByVideoId.get(seq.videoId)?.isAd) continue;

      const tracked = this.hooks.trackedByVideoId.get(seq.videoId);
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
      seq.input.scanGen = this.hooks.getScanGeneration();
      seq.lastEvaluatedHash = evalToken;
      toEvaluate.push(seq.input);
    }

    if (toEvaluate.length > 0) {
      toEvaluate.sort(
        (a, b) =>
          a.priority - b.priority ||
          (a.visualOrder ?? Number.MAX_SAFE_INTEGER) - (b.visualOrder ?? Number.MAX_SAFE_INTEGER)
      );
      this.hooks.onRequestEvaluate(toEvaluate);
    }
  }

  /**
   * Ingests authoritative YouTube `videoDetails` metadata intercepted in MAIN world so preloaded
   * Shorts whose DOM title hasn't hydrated yet still get their real title & channel name.
   */
  public ingestVideoMeta(videoId: string, meta: ShortMetaFallback): void {
    if (!videoId) return;
    const prev = this.metaByVideoId.get(videoId);
    const mergedTags = meta.tags && meta.tags.length > 0 ? meta.tags : prev?.tags;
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
      const trackedAd = this.hooks.trackedByVideoId.get(videoId);
      if (trackedAd?.isAdBlock) {
        if (extractReelOwnVideoId(trackedAd.element) === videoId) {
          trackedAd.element.removeAttribute('data-ytai-reel-ad');
        }
        removeMaskFromCard(trackedAd.element);
        removeRevealedBlockedState(trackedAd.element);
        this.hooks.trackedByVideoId.delete(videoId);
        this.hooks.reportedAdKeys.delete(videoId);
        clearedAdBlock = true;
      }
      for (const reel of getShortsReels()) {
        if (
          reel.getAttribute('data-ytai-reel-ad') === 'true' &&
          extractReelOwnVideoId(reel) === videoId
        ) {
          reel.removeAttribute('data-ytai-reel-ad');
          clearedAdBlock = true;
        }
      }
      if (clearedAdBlock) {
        this.hooks.cleanRecycledReelsNow();
        this.hooks.enforcePausedOnBlockedActive();
        if (this.hooks.isActive() && this.hooks.isAnyRuleExecutionEnabled()) {
          this.hooks.scheduleScan();
        }
      }
    }

    if (merged.isAd) {
      this.hooks.blockedResultsByVideoId.delete(videoId);
      this.hooks.highlightQueue.remove(videoId);
      if (this.hooks.isHideShortsAdsEnabled() && this.hooks.isActive()) {
        const tracked = this.hooks.trackedByVideoId.get(videoId);
        if (tracked && tracked.element.isConnected && this.hooks.isReelAd(tracked.element, videoId)) {
          removeHighlightedShortState(tracked.element);
          this.hooks.applyShortsAdBlock(tracked.element, videoId);
        } else {
          for (const reel of getShortsReels()) {
            if (
              this.hooks.resolveReelVideoId(reel) === videoId &&
              this.hooks.isReelAd(reel, videoId)
            ) {
              removeHighlightedShortState(reel);
              this.hooks.applyShortsAdBlock(reel, videoId);
              break;
            }
          }
        }
        this.hooks.enforcePausedOnBlockedActive();
        this.hooks.scheduleScan();
        return;
      }
      const tracked = this.hooks.trackedByVideoId.get(videoId);
      if (tracked) {
        removeMaskFromCard(tracked.element);
        removeHighlightedShortState(tracked.element);
        this.hooks.trackedByVideoId.delete(videoId);
        this.hooks.enforcePausedOnBlockedActive();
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
      const titleCorrected = Boolean(
        prevTitle && seqRec.input.title && prevTitle !== seqRec.input.title
      );
      const channelCorrected = Boolean(
        prevChannel &&
          seqRec.input.channelName &&
          normalizeShortsChannelKey(prevChannel) !==
            normalizeShortsChannelKey(seqRec.input.channelName)
      );
      if (titleCorrected || channelCorrected) {
        seqRec.lastResult = undefined;
        this.hooks.blockedResultsByVideoId.delete(videoId);
        this.hooks.highlightQueue.remove(videoId);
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

    const tracked = this.hooks.trackedByVideoId.get(videoId);
    if (tracked && !tracked.isAdBlock) {
      const prevTitle = tracked.input.title.trim();
      const authTitle =
        merged.title?.trim() && merged.title.trim() !== videoId ? merged.title.trim() : '';
      const prevChan = tracked.input.channelName.trim();
      const authChan = merged.channelName?.trim() || '';
      const trackedTitleCorrected = Boolean(prevTitle && authTitle && prevTitle !== authTitle);
      const trackedChannelCorrected = Boolean(
        prevChan &&
          authChan &&
          normalizeShortsChannelKey(prevChan) !== normalizeShortsChannelKey(authChan)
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
        this.hooks.blockedResultsByVideoId.delete(videoId);
        if (tracked.element.isConnected) {
          removeMaskFromCard(tracked.element);
          removeRevealedBlockedState(tracked.element);
          removeHighlightedShortState(tracked.element);
        }
        this.hooks.highlightQueue.remove(videoId);
        this.hooks.enforcePausedOnBlockedActive();
        this.hooks.onPageStatsChanged?.();
      }
    }
    this.hooks.highlightQueue.updateMeta(videoId, merged.title, merged.channelName);

    if (this.hooks.isActive() && this.hooks.isAnyRuleExecutionEnabled()) {
      if (seqMetaImproved && this.hooks.isMasterEnabled()) {
        this.dispatchUpcomingSequenceShorts();
      }
      this.hooks.scheduleScan();
    }
  }
}
