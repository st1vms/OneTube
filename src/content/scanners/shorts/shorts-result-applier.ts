import type {
  RuleMatch,
  VideoCardInput,
  VideoEvaluationResult,
} from '../../../shared/types';
import {
  applyRevealedBlockedState,
  mountMaskOnCard,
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
  extractReelOwnVideoId,
  type ShortMetaFallback,
  YT_SELECTORS,
} from '../../selectors';
import { syncBlockedMaskSize } from './shorts-mask-renderer';
import { playShortsVideos } from './shorts-playback-guard';
import type { ShortsRevealStore } from './shorts-reveal-store';
import {
  getActiveReelElement,
  getCurrentUrlShortId,
  MAX_STORED_SEQUENCE,
  VALID_SHORT_ID_RE,
  type SequenceShortRecord,
  type TrackedShort,
} from './shorts-types';

export interface ShortsResultApplyContext {
  active: boolean;
  masterEnabled: boolean;
  hideShortsAds: boolean;
  ruleSetHash: string;
  evalToken: string;
  trackedByVideoId: Map<string, TrackedShort>;
  blockedResultsByVideoId: Map<string, VideoEvaluationResult>;
  sequenceByVideoId: Map<string, SequenceShortRecord>;
  metaByVideoId: Map<string, ShortMetaFallback>;
  elementToVideoId: WeakMap<HTMLElement, string>;
  maskedAdReels: Set<HTMLElement>;
  revealStore: ShortsRevealStore;
  highlightQueue: ShortsHighlightQueueController;
  resolveReelVideoId: (reel: HTMLElement) => string | null;
  isOwnedByAnotherConnectedReel: (videoId: string, reel: HTMLElement) => boolean;
  isReelAd: (reel: HTMLElement, videoId?: string | null) => boolean;
  isVideoIdConfirmedAd: (
    reel: HTMLElement,
    videoId: string | null | undefined,
    liveOwnId: string | null
  ) => boolean;
  buildSequenceVideoInput: (videoId: string) => VideoCardInput;
  applyShortsAdBlock: (reel: HTMLElement, liveOwnId: string | null) => boolean;
  clearRevealedStateForReel: (
    reel: HTMLElement,
    primaryId: string,
    matchedRuleIds?: string[]
  ) => void;
  onRememberRevealed?: (videoIds: string[], ruleIds: string[]) => void;
  reapplyEvaluationResult: (result: VideoEvaluationResult) => void;
  observeReelResize: (el: Element) => void;
  syncActiveHighlightQueueState: () => void;
  enforcePausedOnBlockedActive: () => void;
  releasePlaybackLock: () => void;
  onPlayerControl?: (action: 'pause' | 'play') => void;
  onPageStatsChanged?: () => void;
}

function storeBlockedResult(
  blockedResultsByVideoId: Map<string, VideoEvaluationResult>,
  videoId: string,
  result: VideoEvaluationResult
): void {
  if (
    blockedResultsByVideoId.size >= MAX_STORED_SEQUENCE &&
    !blockedResultsByVideoId.has(videoId)
  ) {
    const oldest = blockedResultsByVideoId.keys().next().value;
    if (oldest) blockedResultsByVideoId.delete(oldest);
  }
  blockedResultsByVideoId.set(videoId, result);
}

/**
 * Preserves already-confirmed filter/highlight matches for the exact same `videoId` under the
 * same `ruleSetHash` so mid-recycle DOM churn (e.g. YouTube swapping `<h2>` before poster ID
 * while jumping via the menu) or a Pass 1 empty rescan can NEVER drop a previously blocked or
 * highlighted Short. When authoritative metadata corrected a previously wrong/stale title,
 * returns `incoming` verbatim so stale title matches are cleared instead of locked.
 */
export function mergePreservedMatchResult(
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

export function mountRevealedBlockedShort(
  ctx: Pick<
    ShortsResultApplyContext,
    | 'ruleSetHash'
    | 'trackedByVideoId'
    | 'maskedAdReels'
    | 'clearRevealedStateForReel'
    | 'applyShortsAdBlock'
    | 'enforcePausedOnBlockedActive'
    | 'reapplyEvaluationResult'
    | 'observeReelResize'
  >,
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
      const matchedRuleIds = matchedFilters.map((f) => f.ruleId);
      ctx.clearRevealedStateForReel(reel, videoId, isAd ? undefined : matchedRuleIds);
      removeRevealedBlockedState(reel);
      if (isAd) {
        ctx.applyShortsAdBlock(reel, extractReelOwnVideoId(reel));
        ctx.enforcePausedOnBlockedActive();
        return;
      }
      const rec = ctx.trackedByVideoId.get(videoId);
      if (rec?.lastResult && (!ctx.ruleSetHash || rec.lastResult.ruleSetHash === ctx.ruleSetHash)) {
        ctx.reapplyEvaluationResult(rec.lastResult);
      }
    },
  });
  if (isAd) {
    reel.setAttribute('data-ytai-sponsored-mask', 'true');
    reel.setAttribute('data-ytai-sponsored-surface', 'shorts');
    ctx.maskedAdReels.add(reel);
  }
  ctx.observeReelResize(reel);
  syncBlockedMaskSize(reel);
}

export function applyShortEvaluationResult(
  ctx: ShortsResultApplyContext,
  rawResult: VideoEvaluationResult,
  resolvedMeta?: { title?: string; channelName?: string }
): void {
  if (!ctx.active || rawResult.surface !== 'shorts' || !ctx.masterEnabled) return;
  if (ctx.ruleSetHash && rawResult.ruleSetHash && rawResult.ruleSetHash !== ctx.ruleSetHash) return;

  const seqRec = ctx.sequenceByVideoId.get(rawResult.videoId);
  let rec = ctx.trackedByVideoId.get(rawResult.videoId);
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
    const prevMeta = ctx.metaByVideoId.get(rawResult.videoId);
    const nextTitle = resolvedTitleClean || prevMeta?.title;
    const nextChannel = resolvedChannelClean || prevMeta?.channelName;
    if (nextTitle || nextChannel) {
      ctx.metaByVideoId.set(rawResult.videoId, {
        ...prevMeta,
        title: nextTitle,
        channelName: nextChannel,
      });
    }
    ctx.highlightQueue.updateMeta(rawResult.videoId, nextTitle, nextChannel);
  }

  // If a mounted DOM reel owns this videoId (e.g. a preloaded next Short or active COW reel whose
  // evaluation returned before scanNow attached it), bind `rec` immediately so its DOM highlight frame or mask renders at 0ms!
  if (!rec || !rec.element.isConnected) {
    const activeReel = getActiveReelElement();
    for (const reel of document.querySelectorAll<HTMLElement>(YT_SELECTORS.shortsRenderer)) {
      const resolvedId = ctx.resolveReelVideoId(reel);
      const matchesActiveUrl = Boolean(
        reel === activeReel &&
          !resolvedId &&
          getCurrentUrlShortId() === rawResult.videoId &&
          !ctx.isOwnedByAnotherConnectedReel(rawResult.videoId, reel)
      );
      if (resolvedId !== rawResult.videoId && !matchesActiveUrl) continue;
      if (ctx.isReelAd(reel, rawResult.videoId)) break;
      const boundInput: VideoCardInput = {
        ...(seqRec?.input ?? ctx.buildSequenceVideoInput(rawResult.videoId)),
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
        lastEvaluatedHash: rawResult.ruleSetHash || ctx.evalToken,
        lastResult: rec?.lastResult ?? seqRec?.lastResult,
      };
      ctx.trackedByVideoId.set(rawResult.videoId, rec);
      ctx.elementToVideoId.set(reel, rawResult.videoId);
      if (reel.getAttribute('data-ytai-short-id') !== rawResult.videoId) {
        reel.setAttribute('data-ytai-short-id', rawResult.videoId);
      }
      break;
    }
  }

  const queuedPrevResult = ctx.highlightQueue.getEntry(rawResult.videoId)?.result;
  const cachedBlockedPrev = ctx.blockedResultsByVideoId.get(rawResult.videoId);
  const result = mergePreservedMatchResult(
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
    seqRec.lastEvaluatedHash = result.ruleSetHash || ctx.evalToken;
    seqRec.lastResult = result;
  }

  if (!ctx.metaByVideoId.get(result.videoId)?.isAd) {
    if (result.topFilter) {
      storeBlockedResult(ctx.blockedResultsByVideoId, result.videoId, result);
    } else {
      ctx.blockedResultsByVideoId.delete(result.videoId);
    }
  }

  if (!rec || !rec.element.isConnected) {
    // Off-DOM upcoming sequence Short: populate the floating Highlighted Shorts queue immediately
    // (while respecting Hide > Highlight conflict safety and skipping ads).
    if (!seqRec) return;
    if (ctx.metaByVideoId.get(result.videoId)?.isAd) {
      ctx.highlightQueue.remove(result.videoId);
      return;
    }
    if (result.topFilter) {
      ctx.highlightQueue.remove(result.videoId);
    } else if (result.topHighlighter) {
      ctx.highlightQueue.upsert({
        videoId: result.videoId,
        title: seqRec.input.title,
        channelName: seqRec.input.channelName,
        thumbnailUrl: seqRec.input.thumbnailUrl,
        result,
      });
      ctx.syncActiveHighlightQueueState();
    } else {
      ctx.highlightQueue.remove(result.videoId);
    }
    ctx.onPageStatsChanged?.();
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

  if (ctx.isReelAd(rec.element, result.videoId)) {
    removeHighlightedShortState(rec.element);
    const liveOwnOnAd = extractReelOwnVideoId(rec.element);
    if (ctx.isVideoIdConfirmedAd(rec.element, result.videoId, liveOwnOnAd)) {
      ctx.blockedResultsByVideoId.delete(result.videoId);
      ctx.highlightQueue.remove(result.videoId);
    }
    if (ctx.hideShortsAds) {
      ctx.applyShortsAdBlock(rec.element, liveOwnOnAd);
      ctx.enforcePausedOnBlockedActive();
      return;
    }
    rec.blockedResult = undefined;
    removeMaskFromCard(rec.element);
    removeRevealedBlockedState(rec.element);
    ctx.trackedByVideoId.delete(result.videoId);
    ctx.enforcePausedOnBlockedActive();
    ctx.onPageStatsChanged?.();
    return;
  }

  rec.lastEvaluatedHash = result.ruleSetHash;
  rec.lastResult = result;

  const { activeFilters, unrevealed } = ctx.revealStore.getUnrevealedFilters(result);

  if (
    ctx.revealStore.isElementRevealedFor(
      rec.element,
      result.videoId,
      ctx.ruleSetHash,
      rec.input.title,
      rec.input.channelName
    )
  ) {
    rec.blockedResult = undefined;
    removeMaskFromCard(rec.element);
    removeHighlightedShortState(rec.element);
    if (activeFilters.length > 0) {
      ctx.highlightQueue.remove(result.videoId);
      mountRevealedBlockedShort(ctx, rec.element, result.videoId, activeFilters, false);
    } else {
      removeRevealedBlockedState(rec.element);
    }
    ctx.enforcePausedOnBlockedActive();
    ctx.onPageStatsChanged?.();
    return;
  }

  if (result.topFilter && unrevealed.length > 0) {
    rec.blockedResult = result;
    removeHighlightedShortState(rec.element);
    ctx.highlightQueue.remove(result.videoId);
    const primaryFilter = unrevealed[0];
    const hostEl = rec.element;
    const trackedRec = rec;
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
          extractReelOwnVideoId(trackedRec.element),
          ctx.elementToVideoId.get(trackedRec.element),
          trackedRec.element.getAttribute('data-ytai-reel-vid'),
          trackedRec.element.getAttribute('data-ytai-short-id'),
          ctx.resolveReelVideoId(hostEl),
        ]) {
          if (idCand && VALID_SHORT_ID_RE.test(idCand)) {
            revealIdSet.add(idCand);
          }
        }
        // Only include active URL ID if it isn't owned by a DIFFERENT connected reel
        const currentActiveReel = getActiveReelElement();
        if (
          trackedRec.element.hasAttribute('is-active') ||
          hostEl.hasAttribute('is-active') ||
          trackedRec.element === currentActiveReel ||
          hostEl === currentActiveReel
        ) {
          const urlId = getCurrentUrlShortId();
          if (urlId) {
            const otherRec = ctx.trackedByVideoId.get(urlId);
            const ownedByOther = Boolean(
              otherRec &&
                otherRec.element.isConnected &&
                otherRec.element !== trackedRec.element &&
                otherRec.element !== hostEl
            );
            if (!ownedByOther) {
              revealIdSet.add(urlId);
            }
          }
        }
        // Also clear any aliased tracked record pointing to the same reel DOM element
        for (const entry of ctx.trackedByVideoId.values()) {
          if (entry.element === hostEl || entry.element === trackedRec.element) {
            revealIdSet.add(entry.videoId);
            entry.blockedResult = undefined;
          }
        }
        for (const vid of revealIdSet) {
          ctx.revealStore.absorbRevealedAlias(vid, ruleIds);
        }
        ctx.onRememberRevealed?.([...revealIdSet], ruleIds);

        const revealRecord = {
          videoId: result.videoId,
          hadAuthoritativeId: Boolean(
            extractReelOwnVideoId(trackedRec.element) ||
              trackedRec.element.getAttribute('data-ytai-reel-vid') ||
              trackedRec.element.getAttribute('data-ytai-short-id') === result.videoId
          ),
          title: trackedRec.input.title,
          channelName: trackedRec.input.channelName,
          ruleSetHash: ctx.ruleSetHash,
          ruleIds,
        };
        ctx.revealStore.revealedOnElement.set(hostEl, revealRecord);
        if (trackedRec.element !== hostEl) {
          ctx.revealStore.revealedOnElement.set(trackedRec.element, revealRecord);
        }

        trackedRec.blockedResult = undefined;
        removeMaskFromCard(hostEl);
        if (trackedRec.element !== hostEl) {
          removeMaskFromCard(trackedRec.element);
        }
        // Ensure no stale copy of this videoId stays masked in the Shorts container
        for (const reel of document.querySelectorAll<HTMLElement>(YT_SELECTORS.shortsRenderer)) {
          const reelId = ctx.resolveReelVideoId(reel);
          if (reelId && revealIdSet.has(reelId)) {
            removeMaskFromCard(reel);
            ctx.revealStore.revealedOnElement.set(reel, revealRecord);
          }
        }

        mountRevealedBlockedShort(ctx, hostEl, result.videoId, activeFilters, false);

        ctx.releasePlaybackLock();
        playShortsVideos(trackedRec.element);
        ctx.onPlayerControl?.('play');
      },
    });
    ctx.observeReelResize(hostEl);
    syncBlockedMaskSize(hostEl);
    ctx.enforcePausedOnBlockedActive();
  } else if (result.topFilter && activeFilters.length > 0) {
    rec.blockedResult = undefined;
    removeMaskFromCard(rec.element);
    removeHighlightedShortState(rec.element);
    ctx.highlightQueue.remove(result.videoId);
    mountRevealedBlockedShort(ctx, rec.element, result.videoId, activeFilters, false);
    ctx.enforcePausedOnBlockedActive();
  } else if (result.topHighlighter) {
    rec.blockedResult = undefined;
    removeMaskFromCard(rec.element);
    removeRevealedBlockedState(rec.element);
    applyHighlightedShortState(rec.element, result);
    ctx.observeReelResize(rec.element);
    syncBlockedMaskSize(rec.element);
    ctx.highlightQueue.upsert({
      videoId: result.videoId,
      title: rec.input.title,
      channelName: rec.input.channelName,
      thumbnailUrl: rec.input.thumbnailUrl,
      result,
    });
    ctx.syncActiveHighlightQueueState();
    ctx.enforcePausedOnBlockedActive();
  } else {
    rec.blockedResult = undefined;
    removeMaskFromCard(rec.element);
    removeRevealedBlockedState(rec.element);
    removeHighlightedShortState(rec.element);
    ctx.highlightQueue.remove(result.videoId);
    ctx.enforcePausedOnBlockedActive();
  }
  ctx.onPageStatsChanged?.();
}
