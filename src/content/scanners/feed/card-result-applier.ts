import type { RuleMatch, VideoEvaluationResult } from '../../../shared/types';
import {
  getMatchedHighlighters,
  type HighlightShelfController,
} from '../../renderers/highlight-shelf';
import {
  applyRevealedBlockedState,
  mountMaskOnCard,
  removeMaskFromCard,
  removeRevealedBlockedState,
} from '../../renderers/mask-overlay';
import { isInsideHiddenYouTubePage } from '../../selectors';
import {
  applyInlineHighlight,
  preferChannelUrl,
  removeInlineHighlight,
  resolveCardMaskVariant,
} from './card-visibility';
import {
  MAX_RECENT_RESULTS,
  type CachedCardResult,
  type FeedSurface,
  type TrackedCard,
} from './feed-types';

export interface CardResultApplyContext {
  surface: FeedSurface;
  active: boolean;
  masterEnabled: boolean;
  ruleSetHash: string;
  trackedByVideoId: Map<string, TrackedCard>;
  recentResultsByKey: Map<string, CachedCardResult>;
  revealedFeedMasks: Set<string>;
  isRememberedRevealed?: (videoId: string, ruleId: string) => boolean;
  onRememberRevealed?: (
    videoId: string,
    ruleIds: string[],
    aliasVideoIds?: string[]
  ) => void;
  shelf: HighlightShelfController;
  deduplicateOriginal: () => boolean;
  scanRootResolver: () => ParentNode | null;
  syncContinuationGuard: (scanRoot: ParentNode, newlyDiscoveredCount: number) => void;
  rehideVideo: (videoId: string) => void;
  onPageStatsChanged?: () => void;
}

function isPass2Modality(mod?: string): boolean {
  return mod === 'visual_thumbnail' || mod === 'description_tags' || mod === 'caption';
}

export function mergePass2EvaluationResult(
  prevResult: VideoEvaluationResult | undefined,
  result: VideoEvaluationResult,
  isProvisionalStage0: boolean
): VideoEvaluationResult {
  let effectiveResult = result;
  if (
    prevResult &&
    (!prevResult.ruleSetHash || !result.ruleSetHash || prevResult.ruleSetHash === result.ruleSetHash) &&
    !isProvisionalStage0
  ) {
    const mergedByRuleId = new Map<string, RuleMatch>();
    for (const m of prevResult.allMatches) {
      if (isPass2Modality(m.modality)) {
        mergedByRuleId.set(m.ruleId, m);
      }
    }
    for (const topM of [prevResult.topFilter, prevResult.topHighlighter]) {
      if (topM && isPass2Modality(topM.modality)) {
        const prevM = mergedByRuleId.get(topM.ruleId);
        if (!prevM || topM.score > prevM.score) {
          mergedByRuleId.set(topM.ruleId, topM);
        }
      }
    }
    if (mergedByRuleId.size > 0 || result.allMatches.length > 0) {
      for (const m of result.allMatches) {
        const existingMatch = mergedByRuleId.get(m.ruleId);
        if (!existingMatch || m.score >= existingMatch.score) {
          mergedByRuleId.set(m.ruleId, m);
        }
      }
      const mergedMatches = [...mergedByRuleId.values()].sort((a, b) => b.score - a.score);
      const topFilter = mergedMatches.find((m) => m.ruleType === 'filter') ?? result.topFilter ?? null;
      const topHighlighter =
        mergedMatches.find((m) => m.ruleType === 'highlighter') ?? result.topHighlighter ?? null;
      effectiveResult = {
        ...result,
        topFilter,
        topHighlighter,
        allMatches: mergedMatches.length > 0 ? mergedMatches : result.allMatches,
      };
    }
  }

  const prevHadVisualEval = Boolean(
    prevResult && prevResult.ruleSetHash === result.ruleSetHash && prevResult.visualEvaluated
  );
  if (prevHadVisualEval && !effectiveResult.visualEvaluated) {
    effectiveResult = { ...effectiveResult, visualEvaluated: true };
  }

  return effectiveResult;
}

export function applyTrackedCardEvaluationResult(
  ctx: CardResultApplyContext,
  result: VideoEvaluationResult,
  fromLocalCache = false,
  resolvedMeta?: { title?: string; channelName?: string; channelUrl?: string },
  isProvisionalStage0 = false
): void {
  if (!ctx.active || result.surface !== ctx.surface) return;
  if (!ctx.masterEnabled) return;
  // Ignore stale in-flight or pre-boot empty-hash results from a previous ruleset
  if (ctx.ruleSetHash && result.ruleSetHash !== ctx.ruleSetHash) return;

  const rec = ctx.trackedByVideoId.get(result.videoId);
  if (!rec) return;
  if (resolvedMeta?.channelUrl && !rec.input.isMix) {
    const nextChannelUrl = preferChannelUrl(rec.input.channelUrl, resolvedMeta.channelUrl);
    if (nextChannelUrl !== rec.input.channelUrl) {
      rec.input = { ...rec.input, channelUrl: nextChannelUrl };
    }
  }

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

  const effectiveResult = mergePass2EvaluationResult(rec.lastResult, result, isProvisionalStage0);

  rec.lastResult = effectiveResult;
  if (!isProvisionalStage0) {
    rec.lastEvaluatedHash = effectiveResult.ruleSetHash;
    rec.inFlightAt = 0;
    rec.bestEvaluatedPriority = Math.min(rec.bestEvaluatedPriority, rec.input.priority);
  }

  // Cache evaluated result for this ruleSetHash so Back/Forward navigation restores masks &
  // Highlighted Shelf synchronously at 0ms without waiting on a full worker round-trip!
  if (!fromLocalCache && !isProvisionalStage0 && effectiveResult.ruleSetHash) {
    const cacheKey = `${effectiveResult.ruleSetHash}:${effectiveResult.videoId}`;
    const prevCached = ctx.recentResultsByKey.get(cacheKey);
    if (ctx.recentResultsByKey.size >= MAX_RECENT_RESULTS && !prevCached) {
      const oldestKey = ctx.recentResultsByKey.keys().next().value;
      if (oldestKey) ctx.recentResultsByKey.delete(oldestKey);
    }
    ctx.recentResultsByKey.set(cacheKey, {
      result: effectiveResult,
      title: rec.input.title,
      channelName: rec.input.channelName,
      category: rec.input.category ?? '',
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
  const aliasVideoIds =
    rec.input.seedVideoId && rec.input.seedVideoId !== effectiveResult.videoId
      ? [rec.input.seedVideoId]
      : [];
  const candidateRevealIds =
    aliasVideoIds.length > 0
      ? [effectiveResult.videoId, ...aliasVideoIds]
      : [effectiveResult.videoId];
  const unrevealedFilters = activeFilters.filter(
    (f) =>
      !candidateRevealIds.some(
        (vid) =>
          ctx.revealedFeedMasks.has(`${vid}:${f.ruleId}`) ||
          Boolean(ctx.isRememberedRevealed?.(vid, f.ruleId))
      )
  );

  const shouldDedup = ctx.deduplicateOriginal();
  const applyFilterRevealedOnElements = (
    els: HTMLElement[],
    opts: { skipOutline?: boolean; skipFilterPills?: boolean } = {}
  ) => {
    if (!effectiveResult.topFilter || activeFilters.length === 0) return;
    for (const el of els) {
      if (!el.isConnected) continue;
      const variant =
        resolveCardMaskVariant(ctx.surface, el, rec.input.videoUrl) === 'compact'
          ? 'compact'
          : 'card';
      applyRevealedBlockedState(el, {
        match: activeFilters[0],
        allFilterMatches: activeFilters,
        variant,
        skipOutline: opts.skipOutline,
        skipFilterPills: opts.skipFilterPills,
        onRehide: () => ctx.rehideVideo(effectiveResult.videoId),
      });
    }
  };

  // 1. Hide (Filter) ALWAYS wins over Highlight: remove from Highlighted Shelf (returning any
  //    relocated card to its original position) and mask/reveal in place.
  if (effectiveResult.topFilter) {
    ctx.shelf.removeVideo(effectiveResult.videoId);
    ctx.syncContinuationGuard(ctx.scanRootResolver() ?? document, 0);
    const liveConnectedEls = connectedEls.filter((el) => el.isConnected);
    for (const el of liveConnectedEls) {
      removeInlineHighlight(el);
    }

    if (unrevealedFilters.length > 0) {
      const primaryFilter = unrevealedFilters[0];
      for (const el of liveConnectedEls) {
        mountMaskOnCard(el, {
          match: primaryFilter,
          allFilterMatches: unrevealedFilters,
          variant: resolveCardMaskVariant(ctx.surface, el, rec.input.videoUrl),
          buttonLabel: 'Reveal anyway',
          onReveal: () => {
            for (const f of activeFilters) {
              for (const vid of candidateRevealIds) {
                ctx.revealedFeedMasks.add(`${vid}:${f.ruleId}`);
              }
            }
            ctx.onRememberRevealed?.(
              effectiveResult.videoId,
              activeFilters.map((f) => f.ruleId),
              aliasVideoIds.length > 0 ? aliasVideoIds : undefined
            );
            const liveEls = [...rec.elements].filter((targetEl) => targetEl.isConnected);
            for (const targetEl of liveEls) {
              removeMaskFromCard(targetEl);
            }
            applyFilterRevealedOnElements(liveEls);
          },
        });
      }
      ctx.onPageStatsChanged?.();
      return;
    }

    if (activeFilters.length > 0) {
      for (const el of liveConnectedEls) {
        removeMaskFromCard(el);
      }
      applyFilterRevealedOnElements(liveConnectedEls);
      ctx.onPageStatsChanged?.();
      return;
    }
  }

  // 2. Highlighted video (without any Filter match) -> moves original native card into dedicated
  //    Highlighted Shelf (excluding Shorts). On Home/Subs/Sidebar, duplicate copies & Shorts fallback
  //    originals are deduplicated via attribute. On Search Results (/results), Shorts shelves &
  //    duplicate copies stay intact with zero-layout-shift inline glow.
  if (effectiveResult.topHighlighter) {
    const matchedHighlighters = getMatchedHighlighters(effectiveResult);
    ctx.shelf.upsertHighlighted(rec.input, effectiveResult, rec.element, connectedEls);
    const relocatedEl = ctx.shelf.getRelocatedElement(effectiveResult.videoId);

    if (shouldDedup) {
      for (const el of connectedEls) {
        removeMaskFromCard(el);
        removeRevealedBlockedState(el);
        removeInlineHighlight(el);
      }
    } else {
      for (const el of connectedEls) {
        if (el === relocatedEl) {
          removeMaskFromCard(el);
          removeRevealedBlockedState(el);
          removeInlineHighlight(el);
          continue;
        }
        removeMaskFromCard(el);
        removeRevealedBlockedState(el);
        applyInlineHighlight(el, matchedHighlighters);
      }
    }
    ctx.syncContinuationGuard(ctx.scanRootResolver() ?? document, 0);
    ctx.onPageStatsChanged?.();
    return;
  }

  // 3. Clean video -> remove from shelf & remove any stale overlay, inline highlight, or revealed-blocked state
  ctx.shelf.removeVideo(effectiveResult.videoId);
  ctx.syncContinuationGuard(ctx.scanRootResolver() ?? document, 0);
  for (const el of connectedEls) {
    if (!el.isConnected) continue;
    removeInlineHighlight(el);
    removeMaskFromCard(el);
    removeRevealedBlockedState(el);
  }
  ctx.onPageStatsChanged?.();
}
