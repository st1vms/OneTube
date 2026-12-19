import type { ShortsSequenceItem } from '../../../shared/messages';
import { evaluateStage0Deterministic } from '../../../shared/stage0-fastpath';
import type {
  Rule,
  RuleMatch,
  VideoCardInput,
  VideoEvaluationResult,
} from '../../../shared/types';
import {
  removeMaskFromCard,
  removeRevealedBlockedState,
} from '../../renderers/mask-overlay';
import {
  applyHighlightedShortState,
  removeHighlightedShortState,
  type ShortsHighlightQueueController,
} from '../../renderers/shorts-highlight';
import {
  extractOwnReelThumbnailUrl,
  extractPreloadedShortInput,
  extractReelOwnVideoId,
  hasOwnReelPreloadSignal,
  type ShortMetaFallback,
} from '../../selectors';
import { syncBlockedMaskSize } from './shorts-mask-renderer';
import type { ShortsRevealStore } from './shorts-reveal-store';
import {
  getActiveReelElement,
  getCurrentUrlShortId,
  getShortsReels,
  VALID_SHORT_ID_RE,
  type SequenceShortRecord,
  type TrackedShort,
} from './shorts-types';

export interface ShortsReelScanContext {
  masterEnabled: boolean;
  hideShortsAds: boolean;
  ruleSetHash: string;
  evalToken: string;
  scanGeneration: number;
  localRules: Rule[];
  localAiEnabled: boolean;
  trackedByVideoId: Map<string, TrackedShort>;
  blockedResultsByVideoId: Map<string, VideoEvaluationResult>;
  sequenceByVideoId: Map<string, SequenceShortRecord>;
  metaByVideoId: Map<string, ShortMetaFallback>;
  elementToVideoId: WeakMap<HTMLElement, string>;
  adKeyByElement: WeakMap<HTMLElement, string>;
  reportedAdKeys: Set<string>;
  revealStore: ShortsRevealStore;
  highlightQueue: ShortsHighlightQueueController;
  resolveReelVideoId: (reel: HTMLElement) => string | null;
  isOwnedByAnotherConnectedReel: (
    videoId: string,
    reel: HTMLElement,
    liveOwnerByVideoId?: Map<string, HTMLElement>
  ) => boolean;
  isConfirmedOrganicVideoId: (videoId: string | null | undefined) => boolean;
  isReelAd: (reel: HTMLElement, videoId?: string | null) => boolean;
  isVideoIdConfirmedAd: (
    reel: HTMLElement,
    videoId: string | null | undefined,
    liveOwnId: string | null
  ) => boolean;
  buildSequenceVideoInput: (
    videoId: string,
    item?: Partial<ShortsSequenceItem>
  ) => VideoCardInput;
  applyShortsAdBlock: (reel: HTMLElement, liveOwnId: string | null) => boolean;
  applyEvaluationResult: (result: VideoEvaluationResult) => void;
  mountRevealedBlockedShort: (
    reel: HTMLElement,
    videoId: string,
    matchedFilters: RuleMatch[],
    isAd: boolean
  ) => void;
  observeReelResize: (el: Element) => void;
  unobserveReelResize: (el: Element) => void;
  syncActiveHighlightQueueState: () => void;
  dispatchUpcomingSequenceShorts: () => void;
  enforcePausedOnBlockedActive: () => void;
  onRequestEvaluate: (videos: VideoCardInput[]) => void;
  onPageStatsChanged?: () => void;
}

/**
 * Synchronously strips stale masks from recycled or revealed reel elements (0ms latency)
 * so the previous Short's block overlay never lingers while the next Short is loading.
 */
export function cleanRecycledReelsNow(ctx: ShortsReelScanContext): void {
  const reels = getShortsReels();
  for (const reel of reels) {
    const rawLiveOwnId = extractReelOwnVideoId(reel);
    const liveOwnId =
      rawLiveOwnId && !ctx.isOwnedByAnotherConnectedReel(rawLiveOwnId, reel)
        ? rawLiveOwnId
        : null;
    const prevIdOnReel = ctx.elementToVideoId.get(reel) ?? null;
    const prevTracked = prevIdOnReel ? ctx.trackedByVideoId.get(prevIdOnReel) : undefined;
    const isAdNow = ctx.isReelAd(reel, liveOwnId ?? prevIdOnReel);

    // Handle Ad -> Organic reel recycling immediately at 0ms
    if (prevTracked?.isAdBlock && !isAdNow) {
      if (prevIdOnReel) {
        ctx.revealStore.recordRecycledReelStaleDom(
          reel,
          prevIdOnReel,
          ctx.metaByVideoId,
          prevTracked
        );
      }
      if (
        liveOwnId &&
        ctx.isConfirmedOrganicVideoId(liveOwnId) &&
        reel.getAttribute('data-ytai-reel-ad') === 'true'
      ) {
        reel.removeAttribute('data-ytai-reel-ad');
      }
      removeMaskFromCard(reel);
      removeRevealedBlockedState(reel);
      removeHighlightedShortState(reel);
      reel.removeAttribute('data-ytai-short-id');
      if (prevTracked.element === reel) {
        ctx.trackedByVideoId.delete(prevIdOnReel!);
      }
      if (
        prevIdOnReel &&
        (!VALID_SHORT_ID_RE.test(prevIdOnReel) || ctx.isConfirmedOrganicVideoId(prevIdOnReel))
      ) {
        ctx.reportedAdKeys.delete(prevIdOnReel);
      }
      ctx.adKeyByElement.delete(reel);
      ctx.elementToVideoId.delete(reel);
      ctx.revealStore.revealedOnElement.delete(reel);
      ctx.onPageStatsChanged?.();
      continue;
    }

    // Handle Organic -> Ad reel recycling (or newly hydrated ad badge) immediately at 0ms.
    // NEVER delete an earlier organic highlighted Short from the queue just because YouTube
    // recycled its off-screen DOM node into a Sponsored Ad!
    if (isAdNow && (!prevTracked || !prevTracked.isAdBlock)) {
      removeHighlightedShortState(reel);
      if (prevIdOnReel && ctx.isVideoIdConfirmedAd(reel, prevIdOnReel, liveOwnId)) {
        ctx.highlightQueue.remove(prevIdOnReel);
      }
      if (prevTracked && prevTracked.element === reel) {
        ctx.trackedByVideoId.delete(prevIdOnReel!);
        ctx.revealStore.revealedOnElement.delete(reel);
      }
      if (ctx.hideShortsAds) {
        ctx.applyShortsAdBlock(reel, liveOwnId);
      } else {
        removeMaskFromCard(reel);
        removeRevealedBlockedState(reel);
      }
      continue;
    }

    if (liveOwnId && prevIdOnReel && prevIdOnReel !== liveOwnId) {
      ctx.revealStore.recordRecycledReelStaleDom(
        reel,
        prevIdOnReel,
        ctx.metaByVideoId,
        prevTracked
      );
      removeMaskFromCard(reel);
      removeRevealedBlockedState(reel);
      removeHighlightedShortState(reel);
      reel.removeAttribute('data-ytai-short-id');
      if (prevTracked && prevTracked.element === reel) {
        ctx.trackedByVideoId.delete(prevIdOnReel);
      }
      ctx.elementToVideoId.set(reel, liveOwnId);
      reel.setAttribute('data-ytai-short-id', liveOwnId);

      const nextTracked = ctx.trackedByVideoId.get(liveOwnId);
      if (
        nextTracked &&
        nextTracked.blockedResult &&
        !ctx.revealStore.isResultFullyRevealed(liveOwnId, nextTracked.blockedResult) &&
        !ctx.isOwnedByAnotherConnectedReel(liveOwnId, reel)
      ) {
        nextTracked.element = reel;
        ctx.applyEvaluationResult(nextTracked.blockedResult);
      } else if (
        nextTracked &&
        nextTracked.lastResult &&
        !nextTracked.lastResult.topFilter &&
        nextTracked.lastResult.topHighlighter &&
        !ctx.isOwnedByAnotherConnectedReel(liveOwnId, reel)
      ) {
        nextTracked.element = reel;
        ctx.applyEvaluationResult(nextTracked.lastResult);
      } else if (!nextTracked && !ctx.isOwnedByAnotherConnectedReel(liveOwnId, reel)) {
        const cachedBlocked = ctx.blockedResultsByVideoId.get(liveOwnId);
        if (
          cachedBlocked &&
          !ctx.revealStore.isResultFullyRevealed(liveOwnId, cachedBlocked) &&
          (!ctx.ruleSetHash ||
            !cachedBlocked.ruleSetHash ||
            cachedBlocked.ruleSetHash === ctx.ruleSetHash)
        ) {
          ctx.trackedByVideoId.set(liveOwnId, {
            videoId: liveOwnId,
            element: reel,
            input: ctx.buildSequenceVideoInput(liveOwnId, {
              videoId: liveOwnId,
              thumbnailUrl: extractOwnReelThumbnailUrl(reel, liveOwnId),
            }),
            lastEvaluatedHash: ctx.evalToken,
            lastResult: cachedBlocked,
            blockedResult: cachedBlocked,
          });
          ctx.applyEvaluationResult(cachedBlocked);
        }
      }
      ctx.onPageStatsChanged?.();
      continue;
    }

    const effectiveId = liveOwnId ?? prevIdOnReel;
    if (effectiveId) {
      const effectiveTracked = ctx.trackedByVideoId.get(effectiveId);
      if (
        ctx.revealStore.revealedIds.has(effectiveId) ||
        (effectiveTracked?.lastResult?.topFilter &&
          ctx.revealStore.isResultFullyRevealed(effectiveId, effectiveTracked.lastResult))
      ) {
        removeMaskFromCard(reel);
      }
    }
  }
}

export function scanShortsReelsNow(ctx: ShortsReelScanContext): HTMLElement[] {
  const reels = getShortsReels();
  const activeReel = getActiveReelElement();
  const toEvaluate: VideoCardInput[] = [];
  const domOrderedIds: string[] = [];

  // Prune detached reel DOM elements so recycled/removed Shorts subtrees & overlays can be GC'd
  // (blocked and highlighted results remain preserved in blockedResultsByVideoId / highlightQueue).
  let prunedDisconnected = false;
  for (const [vid, rec] of [...ctx.trackedByVideoId]) {
    if (!rec.element.isConnected) {
      ctx.unobserveReelResize(rec.element);
      ctx.trackedByVideoId.delete(vid);
      prunedDisconnected = true;
    }
  }
  if (prunedDisconnected) {
    ctx.onPageStatsChanged?.();
  }

  // First pass: map unique live reel-owned videoIds (ignoring #shorts-player, lagging URL,
  // and any duplicate ID already owned by another connected reel!) and immediately sync
  // authoritative DOM order into the queue BEFORE applying any evaluation results.
  const liveOwnIdByReel = new Map<HTMLElement, string | null>();
  const liveOwnerByVideoId = new Map<string, HTMLElement>();
  const prePassDomIds: string[] = [];
  for (const reel of reels) {
    const rawLiveOwnId = extractReelOwnVideoId(reel);
    if (rawLiveOwnId && !ctx.isOwnedByAnotherConnectedReel(rawLiveOwnId, reel, liveOwnerByVideoId)) {
      liveOwnIdByReel.set(reel, rawLiveOwnId);
      liveOwnerByVideoId.set(rawLiveOwnId, reel);
      if (VALID_SHORT_ID_RE.test(rawLiveOwnId) && !ctx.isReelAd(reel, rawLiveOwnId)) {
        prePassDomIds.push(rawLiveOwnId);
      }
    } else {
      liveOwnIdByReel.set(reel, null);
      const fallbackId = ctx.resolveReelVideoId(reel);
      if (fallbackId && VALID_SHORT_ID_RE.test(fallbackId) && !ctx.isReelAd(reel, fallbackId)) {
        prePassDomIds.push(fallbackId);
      }
    }
  }
  if (prePassDomIds.length > 0) {
    ctx.highlightQueue.syncTimelineOrder(prePassDomIds, { source: 'dom' });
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
    const prevIdOnReel = ctx.elementToVideoId.get(reel) ?? null;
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
      const prevTracked = ctx.trackedByVideoId.get(prevIdOnReel);
      ctx.revealStore.recordRecycledReelStaleDom(
        reel,
        prevIdOnReel,
        ctx.metaByVideoId,
        prevTracked
      );
      removeMaskFromCard(reel);
      removeRevealedBlockedState(reel);
      removeHighlightedShortState(reel);
      reel.removeAttribute('data-ytai-short-id');
      if (prevTracked && prevTracked.element === reel) {
        ctx.trackedByVideoId.delete(prevIdOnReel);
      }
    }

    // Check Shorts Ad status BEFORE any URL fallback so an ad without an 11-char videoId
    // never steals the previous organic Short's URL videoId!
    if (ctx.isReelAd(reel, liveOwnId ?? prevIdOnReel)) {
      removeHighlightedShortState(reel);
      if (liveOwnId && ctx.isVideoIdConfirmedAd(reel, liveOwnId, liveOwnId)) {
        ctx.highlightQueue.remove(liveOwnId);
      }
      if (prevIdOnReel && ctx.isVideoIdConfirmedAd(reel, prevIdOnReel, liveOwnId)) {
        ctx.highlightQueue.remove(prevIdOnReel);
      }
      if (ctx.hideShortsAds) {
        ctx.applyShortsAdBlock(reel, liveOwnId);
        continue;
      }
      for (const adIdCand of [liveOwnId, prevIdOnReel]) {
        if (!adIdCand) continue;
        const existingAd = ctx.trackedByVideoId.get(adIdCand);
        if (existingAd && existingAd.element === reel) {
          removeMaskFromCard(existingAd.element);
          removeRevealedBlockedState(existingAd.element);
          ctx.trackedByVideoId.delete(adIdCand);
        }
      }
      removeMaskFromCard(reel);
      removeRevealedBlockedState(reel);
      continue;
    }

    // Handle Ad -> Organic transition cleanly inside scanNow() as well (including unhydrated
    // recycled reels where liveOwnId is still null so the previous ad's mask/ID cannot linger)
    const prevTrackedOnReel = prevIdOnReel ? ctx.trackedByVideoId.get(prevIdOnReel) : undefined;
    let effectivePrevIdOnReel = prevIdOnReel;
    if (prevTrackedOnReel?.isAdBlock && prevTrackedOnReel.element === reel) {
      if (prevIdOnReel) {
        ctx.revealStore.recordRecycledReelStaleDom(
          reel,
          prevIdOnReel,
          ctx.metaByVideoId,
          prevTrackedOnReel
        );
      }
      if (
        liveOwnId &&
        ctx.isConfirmedOrganicVideoId(liveOwnId) &&
        reel.getAttribute('data-ytai-reel-ad') === 'true'
      ) {
        reel.removeAttribute('data-ytai-reel-ad');
      }
      removeMaskFromCard(reel);
      removeRevealedBlockedState(reel);
      removeHighlightedShortState(reel);
      reel.removeAttribute('data-ytai-short-id');
      ctx.trackedByVideoId.delete(prevIdOnReel!);
      if (
        prevIdOnReel &&
        (!VALID_SHORT_ID_RE.test(prevIdOnReel) || ctx.isConfirmedOrganicVideoId(prevIdOnReel))
      ) {
        ctx.reportedAdKeys.delete(prevIdOnReel);
      }
      ctx.adKeyByElement.delete(reel);
      ctx.elementToVideoId.delete(reel);
      ctx.revealStore.revealedOnElement.delete(reel);
      effectivePrevIdOnReel = null;
    }

    if (!ctx.masterEnabled) {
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
      if (stamped && VALID_SHORT_ID_RE.test(stamped)) {
        candidateId = stamped;
      }
    }
    if (!candidateId && isCurrentlyActive) {
      const urlId = getCurrentUrlShortId();
      if (
        urlId &&
        !ctx.metaByVideoId.get(urlId)?.isAd &&
        !ctx.isOwnedByAnotherConnectedReel(urlId, reel, liveOwnerByVideoId)
      ) {
        candidateId = urlId;
      }
    }

    // Ironclad guard: never let a reel claim or be masked under a videoId owned by another connected reel
    if (candidateId && ctx.isOwnedByAnotherConnectedReel(candidateId, reel, liveOwnerByVideoId)) {
      continue;
    }

    if (candidateId) {
      ctx.elementToVideoId.set(reel, candidateId);
      if (reel.getAttribute('data-ytai-short-id') !== candidateId) {
        reel.setAttribute('data-ytai-short-id', candidateId);
      }
      if (VALID_SHORT_ID_RE.test(candidateId) && !ctx.metaByVideoId.get(candidateId)?.isAd) {
        domOrderedIds.push(candidateId);
      }
    }

    if (candidateId && ctx.metaByVideoId.get(candidateId)?.isAd && ctx.isReelAd(reel, candidateId)) {
      if (ctx.hideShortsAds) {
        ctx.applyShortsAdBlock(reel, candidateId);
        continue;
      }
      const existingAd = ctx.trackedByVideoId.get(candidateId);
      if (existingAd && existingAd.element === reel) {
        removeMaskFromCard(existingAd.element);
        removeRevealedBlockedState(existingAd.element);
        ctx.trackedByVideoId.delete(candidateId);
      }
      removeMaskFromCard(reel);
      removeRevealedBlockedState(reel);
      continue;
    }

    // If this Short was already revealed by the user in this session, guarantee it stays unmasked!
    if (candidateId && ctx.revealStore.revealedIds.has(candidateId)) {
      removeMaskFromCard(reel);
      const existingRev = ctx.trackedByVideoId.get(candidateId);
      if (existingRev) {
        existingRev.element = reel;
        existingRev.blockedResult = undefined;
        const revFilters = existingRev.isAdBlock
          ? existingRev.adMatch
            ? [existingRev.adMatch]
            : []
          : existingRev.lastResult?.topFilter
            ? ctx.revealStore.getUnrevealedFilters(existingRev.lastResult).activeFilters
            : [];
        if (revFilters.length > 0) {
          ctx.mountRevealedBlockedShort(reel, candidateId, revFilters, Boolean(existingRev.isAdBlock));
        }
      }
      continue;
    }

    const meta = candidateId ? ctx.metaByVideoId.get(candidateId) : undefined;
    const staleDomGuard = ctx.revealStore.resolveStaleDomGuardForReel(reel, candidateId);
    const domInput = candidateId
      ? extractPreloadedShortInput(reel, meta, candidateId, staleDomGuard)
      : null;
    const seqRecForReel = candidateId ? ctx.sequenceByVideoId.get(candidateId) : undefined;
    let input: VideoCardInput | null = domInput;
    if (!input && candidateId) {
      if (seqRecForReel) {
        input = {
          ...ctx.buildSequenceVideoInput(candidateId, {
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
          ...ctx.buildSequenceVideoInput(candidateId, {
            videoId: candidateId,
            thumbnailUrl: extractOwnReelThumbnailUrl(reel, candidateId),
          }),
          priority: 1,
        };
      } else {
        const cachedBlocked = ctx.blockedResultsByVideoId.get(candidateId);
        if (
          cachedBlocked &&
          (!ctx.ruleSetHash ||
            !cachedBlocked.ruleSetHash ||
            cachedBlocked.ruleSetHash === ctx.ruleSetHash)
        ) {
          input = {
            ...ctx.buildSequenceVideoInput(candidateId, {
              videoId: candidateId,
              thumbnailUrl: extractOwnReelThumbnailUrl(reel, candidateId),
            }),
            priority: isCurrentlyActive ? 0 : 1,
          };
        } else if (isCurrentlyActive && VALID_SHORT_ID_RE.test(candidateId)) {
          input = {
            ...ctx.buildSequenceVideoInput(candidateId, {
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
      ctx.revealStore.isElementRevealedFor(
        reel,
        candidateId,
        ctx.ruleSetHash,
        input?.title,
        input?.channelName,
        liveOwnId
      )
    ) {
      removeMaskFromCard(reel);
      if (candidateId) {
        const existingRev = ctx.trackedByVideoId.get(candidateId);
        if (existingRev) {
          existingRev.element = reel;
          existingRev.blockedResult = undefined;
        }
      }
      continue;
    }

    if (!input) continue;

    const evalToken = ctx.evalToken;
    const prioritizedInput: VideoCardInput = {
      ...input,
      priority: isCurrentlyActive ? 0 : Math.max(reelPriority, input.priority > 1 ? 1 : reelPriority),
      visualOrder: isCurrentlyActive ? 0 : reelVisualOrder,
      scanGen: ctx.scanGeneration,
    };

    const existing = ctx.trackedByVideoId.get(prioritizedInput.videoId);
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
      const authMeta = ctx.metaByVideoId.get(prioritizedInput.videoId);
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
      ctx.highlightQueue.updateMeta(
        prioritizedInput.videoId,
        existing.input.title,
        existing.input.channelName,
        existing.input.thumbnailUrl
      );
      if (elementReplaced && existing.blockedResult) {
        ctx.applyEvaluationResult(existing.blockedResult);
        continue;
      }
      if (
        elementReplaced &&
        existing.lastResult?.topFilter &&
        ctx.revealStore.isResultFullyRevealed(prioritizedInput.videoId, existing.lastResult)
      ) {
        ctx.applyEvaluationResult(existing.lastResult);
        continue;
      }
      if (
        elementReplaced &&
        existing.lastResult &&
        !existing.lastResult.topFilter &&
        existing.lastResult.topHighlighter
      ) {
        ctx.applyEvaluationResult(existing.lastResult);
        continue;
      }
      if (existing.lastEvaluatedHash === evalToken && !metaImproved && !elementReplaced) {
        if (
          existing.blockedResult &&
          !ctx.revealStore.isResultFullyRevealed(prioritizedInput.videoId, existing.blockedResult)
        ) {
          if (
            reel.getAttribute('data-ytai-masked') !== 'true' ||
            !reel.querySelector(':scope > [data-ytai-role="mask-overlay"]')
          ) {
            ctx.applyEvaluationResult(existing.blockedResult);
          } else {
            syncBlockedMaskSize(reel);
          }
        } else if (
          existing.lastResult?.topFilter &&
          ctx.revealStore.isResultFullyRevealed(prioritizedInput.videoId, existing.lastResult)
        ) {
          if (
            reel.getAttribute('data-ytai-masked') === 'true' ||
            reel.getAttribute('data-ytai-revealed-blocked') !== 'true'
          ) {
            ctx.applyEvaluationResult(existing.lastResult);
          }
        } else if (
          existing.lastResult &&
          !existing.lastResult.topFilter &&
          existing.lastResult.topHighlighter
        ) {
          applyHighlightedShortState(reel, existing.lastResult);
          ctx.observeReelResize(reel);
          syncBlockedMaskSize(reel);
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
        (!ctx.ruleSetHash ||
          !seqRec.lastResult.ruleSetHash ||
          seqRec.lastResult.ruleSetHash === ctx.ruleSetHash)
      ) {
        const seqInputFresh = seqRec.lastEvaluatedHash === evalToken && !seqAddedMeta;
        ctx.trackedByVideoId.set(mergedWithSeqInput.videoId, {
          videoId: mergedWithSeqInput.videoId,
          element: reel,
          input: mergedWithSeqInput,
          lastEvaluatedHash: seqInputFresh ? evalToken : '',
          lastResult: seqRec.lastResult,
        });
        ctx.applyEvaluationResult(seqRec.lastResult);
        if (seqInputFresh) {
          continue;
        }
      } else if (seqRec && seqRec.lastEvaluatedHash === evalToken && !seqAddedMeta) {
        // Sequence Short is already in-flight in the service worker under this ruleset:
        // attach the mounted DOM reel so the highlight frame paints at 0ms when the result returns,
        // and immediately promote if it just became active (0) or mounted preloaded next (1).
        ctx.trackedByVideoId.set(mergedWithSeqInput.videoId, {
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
        const cachedBlocked = ctx.blockedResultsByVideoId.get(mergedWithSeqInput.videoId);
        if (
          cachedBlocked &&
          (!ctx.ruleSetHash ||
            !cachedBlocked.ruleSetHash ||
            cachedBlocked.ruleSetHash === ctx.ruleSetHash)
        ) {
          ctx.trackedByVideoId.set(mergedWithSeqInput.videoId, {
            videoId: mergedWithSeqInput.videoId,
            element: reel,
            input: mergedWithSeqInput,
            lastEvaluatedHash: evalToken,
            lastResult: cachedBlocked,
            blockedResult: cachedBlocked,
          });
          ctx.applyEvaluationResult(cachedBlocked);
          continue;
        }
        const queuedEntry = ctx.highlightQueue.getEntry(mergedWithSeqInput.videoId);
        if (
          queuedEntry?.result &&
          (!ctx.ruleSetHash ||
            !queuedEntry.result.ruleSetHash ||
            queuedEntry.result.ruleSetHash === ctx.ruleSetHash)
        ) {
          // Re-mounted a previously highlighted Short whose earlier DOM reel was recycled:
          // immediately restore its 9:16 DOM highlight glow frame at 0ms without dropping it!
          ctx.trackedByVideoId.set(mergedWithSeqInput.videoId, {
            videoId: mergedWithSeqInput.videoId,
            element: reel,
            input: mergedWithSeqInput,
            lastEvaluatedHash: evalToken,
            lastResult: queuedEntry.result,
          });
          ctx.applyEvaluationResult(queuedEntry.result);
          continue;
        }
        ctx.trackedByVideoId.set(mergedWithSeqInput.videoId, {
          videoId: mergedWithSeqInput.videoId,
          element: reel,
          input: mergedWithSeqInput,
          lastEvaluatedHash: '',
        });
      }
    }

    const trackedForDispatch = ctx.trackedByVideoId.get(prioritizedInput.videoId);
    if (
      trackedForDispatch &&
      !trackedForDispatch.lastResult &&
      ctx.localRules.length > 0 &&
      ctx.masterEnabled
    ) {
      const { authoritativeResult } = evaluateStage0Deterministic({
        video: trackedForDispatch.input,
        rules: ctx.localRules,
        ruleSetHash: ctx.ruleSetHash,
        aiEnabled: ctx.localAiEnabled,
      });
      if (authoritativeResult.topFilter || authoritativeResult.topHighlighter) {
        ctx.applyEvaluationResult(authoritativeResult);
      }
    }
    if (trackedForDispatch) {
      trackedForDispatch.lastEvaluatedHash = evalToken;
      toEvaluate.push(trackedForDispatch.input);
    } else {
      toEvaluate.push(prioritizedInput);
    }
  }

  if (ctx.masterEnabled) {
    if (domOrderedIds.length > 0) {
      ctx.highlightQueue.syncTimelineOrder(domOrderedIds, { source: 'dom' });
    }
    ctx.syncActiveHighlightQueueState();

    if (toEvaluate.length > 0) {
      toEvaluate.sort(
        (a, b) =>
          a.priority - b.priority ||
          (a.visualOrder ?? Number.MAX_SAFE_INTEGER) - (b.visualOrder ?? Number.MAX_SAFE_INTEGER)
      );
      ctx.onRequestEvaluate(toEvaluate);
    }
    ctx.dispatchUpcomingSequenceShorts();
  }
  ctx.enforcePausedOnBlockedActive();
  return reels;
}
