import { extractHashtagsFromText } from '../../../shared/description-utils';
import type { CardInteractionMetaItem } from '../../../shared/messages';
import { evaluateStage0Deterministic } from '../../../shared/stage0-fastpath';
import type { Rule, VideoCardInput, VideoEvaluationResult } from '../../../shared/types';
import {
  hasCardLostVideoLinkToNotice,
  isYouTubeCardElementDismissed,
} from '../../native-menu-anchor';
import type { HighlightShelfController } from '../../renderers/highlight-shelf';
import {
  removeMaskFromCard,
  removeRevealedBlockedState,
} from '../../renderers/mask-overlay';
import {
  extractCardInput,
  isInsideHiddenYouTubePage,
  isInsideSearchSecondaryPanel,
} from '../../selectors';
import {
  clearMismatchedStampedMusicAttrs,
  compareCardMetrics,
  measureCardVisibility,
  preferChannelUrl,
  removeInlineHighlight,
  type CardVisibilityMetrics,
} from './card-visibility';
import {
  IN_FLIGHT_RETRY_TIMEOUT_MS,
  type CachedCardResult,
  type FeedSurface,
  type TrackedCard,
} from './feed-types';

export interface CardDiscoveryContext {
  surface: FeedSurface;
  cardSelector: string;
  ruleSetHash: string;
  masterEnabled: boolean;
  localRules: Rule[];
  localAiEnabled: boolean;
  scanGeneration: number;
  trackedByVideoId: Map<string, TrackedCard>;
  elementToVideoId: WeakMap<HTMLElement, string>;
  interactionMetaByVideoId: Map<string, CardInteractionMetaItem>;
  recentResultsByKey: Map<string, CachedCardResult>;
  dismissedVideoIds: Set<string>;
  visibleElements: WeakSet<Element>;
  intersectionObserver: IntersectionObserver | null;
  shelf: HighlightShelfController;
  deduplicateOriginal: () => boolean;
  isInputDismissed: (
    input: Pick<VideoCardInput, 'videoId' | 'channelName' | 'channelUrl' | 'isMix'>
  ) => boolean;
  clearRevealedForVideo: (videoId: string) => void;
  applyEvaluationResult: (
    result: VideoEvaluationResult,
    fromLocalCache?: boolean,
    resolvedMeta?: { title?: string; channelName?: string; channelUrl?: string },
    isProvisionalStage0?: boolean
  ) => void;
  onPageStatsChanged?: () => void;
}

export interface CardDiscoveryOutcome {
  domElementsFound: number;
  toEvaluate: VideoCardInput[];
  newlyDiscoveredOrHydrated: boolean;
  brandNewDiscoveredCount: number;
}

export function pruneStaleTrackedCards(ctx: CardDiscoveryContext): void {
  // Prune tracked cards detached, hidden by filter chips, or dismissed via YouTube's native menu
  let prunedTracked = false;
  const preserveDedupedOnDismiss = ctx.deduplicateOriginal();
  for (const [vid, rec] of [...ctx.trackedByVideoId]) {
    if (!ctx.shelf.isAnchorAlive(vid)) {
      ctx.shelf.removeVideo(vid);
      ctx.clearRevealedForVideo(vid);
      ctx.trackedByVideoId.delete(vid);
      prunedTracked = true;
      continue;
    }
    let dismissedInDom = false;
    for (const prevEl of [...rec.elements]) {
      const elDismissed =
        prevEl.isConnected &&
        (isYouTubeCardElementDismissed(prevEl) || hasCardLostVideoLinkToNotice(prevEl));
      if (elDismissed) {
        dismissedInDom = true;
      }
      if (
        !prevEl.isConnected ||
        isInsideHiddenYouTubePage(prevEl) ||
        (ctx.surface === 'feed' && isInsideSearchSecondaryPanel(prevEl)) ||
        elDismissed
      ) {
        rec.elements.delete(prevEl);
      }
    }
    if (rec.elements.size === 0) {
      if (dismissedInDom) {
        ctx.dismissedVideoIds.add(vid);
      }
      ctx.shelf.removeVideo(vid, {
        preserveDeduped: dismissedInDom && preserveDedupedOnDismiss,
      });
      ctx.clearRevealedForVideo(vid);
      ctx.trackedByVideoId.delete(vid);
      prunedTracked = true;
    } else if (
      !rec.element.isConnected ||
      isInsideHiddenYouTubePage(rec.element) ||
      isYouTubeCardElementDismissed(rec.element) ||
      hasCardLostVideoLinkToNotice(rec.element)
    ) {
      rec.element = rec.elements.values().next().value!;
    }
  }
  if (prunedTracked) {
    ctx.onPageStatsChanged?.();
  }
}

export function discoverAndQueueFeedCards(
  ctx: CardDiscoveryContext,
  scanRoot: ParentNode,
  isRetrySweep: boolean
): CardDiscoveryOutcome {
  const elements = scanRoot.querySelectorAll<HTMLElement>(ctx.cardSelector);
  const toEvaluate: VideoCardInput[] = [];
  const seenInThisScan = new Set<string>();
  const activeDispatchHash = ctx.ruleSetHash || '__boot__';
  const now = Date.now();
  const scanGen = ctx.scanGeneration;
  let newlyDiscoveredOrHydrated = false;
  let brandNewDiscoveredCount = 0;

  // Sort candidate DOM cards strictly by visual visibility order (currently visible top-to-bottom /
  // left-to-right -> near-viewport below -> near-viewport above -> off-screen) BEFORE running
  // 0ms Stage 0 checks or building the dispatch batch.
  const candidateEntries: Array<{ el: HTMLElement; metrics: CardVisibilityMetrics }> = [];
  let domIndex = 0;
  for (const el of elements) {
    if (el.closest('.ytai-shelf') && !el.closest('.ytai-shelf-native-host')) continue;
    if (isInsideHiddenYouTubePage(el)) continue;
    if (ctx.surface === 'feed' && isInsideSearchSecondaryPanel(el)) continue;
    if (isYouTubeCardElementDismissed(el)) continue;
    // Avoid nested card matching (e.g., yt-lockup inside ytd-rich-item-renderer)
    if (el.parentElement?.closest(ctx.cardSelector)) continue;

    ctx.intersectionObserver?.observe(el);
    candidateEntries.push({
      el,
      metrics: measureCardVisibility(el, domIndex++, ctx.visibleElements),
    });
  }
  candidateEntries.sort((a, b) => compareCardMetrics(a.metrics, b.metrics));

  let visualRank = 0;
  for (const { el, metrics } of candidateEntries) {
    const priority = metrics.priority;
    const rawInput = extractCardInput(el, ctx.surface, priority);
    if (!rawInput) {
      continue;
    }
    const cachedInteraction =
      ctx.interactionMetaByVideoId.get(rawInput.videoId) ??
      (rawInput.seedVideoId
        ? ctx.interactionMetaByVideoId.get(rawInput.seedVideoId)
        : undefined);
    const mergedSnippet =
      cachedInteraction?.descriptionSnippet &&
      cachedInteraction.descriptionSnippet.length > (rawInput.snippet?.length ?? 0)
        ? cachedInteraction.descriptionSnippet
        : rawInput.snippet;
    const mergedTags = (() => {
      const base = rawInput.tags ? [...rawInput.tags] : [];
      if (cachedInteraction?.descriptionSnippet) {
        for (const ht of extractHashtagsFromText(cachedInteraction.descriptionSnippet)) {
          if (!base.some((t) => t.toLocaleLowerCase() === ht.toLocaleLowerCase())) {
            base.push(ht);
          }
        }
      }
      return base.length > 0 ? base : undefined;
    })();
    const currentVisualOrder = visualRank++;
    const input: VideoCardInput = cachedInteraction
      ? {
          ...rawInput,
          visualOrder: currentVisualOrder,
          scanGen,
          snippet: mergedSnippet,
          tags: mergedTags,
          isLive: Boolean(rawInput.isLive || cachedInteraction.isLive) || undefined,
          isAgeRestricted:
            Boolean(rawInput.isAgeRestricted || cachedInteraction.isAgeRestricted) || undefined,
          channelUrl: rawInput.isMix
            ? undefined
            : preferChannelUrl(rawInput.channelUrl, cachedInteraction.channelUrl),
          animatedPreviewUrl:
            rawInput.animatedPreviewUrl || cachedInteraction.animatedPreviewUrl,
        }
      : {
          ...rawInput,
          visualOrder: currentVisualOrder,
          scanGen,
        };
    if (ctx.isInputDismissed(input)) {
      continue;
    }

    // Handle SPA DOM node recycling: if this element previously held a different videoId
    const prevIdOnElement = ctx.elementToVideoId.get(el);
    if (prevIdOnElement && prevIdOnElement !== input.videoId) {
      removeMaskFromCard(el);
      removeRevealedBlockedState(el);
      removeInlineHighlight(el);
      el.removeAttribute('data-ytai-deduped');
      clearMismatchedStampedMusicAttrs(el, input.videoId, input.seedVideoId);
      const prevRec = ctx.trackedByVideoId.get(prevIdOnElement);
      if (prevRec) {
        if (ctx.shelf.getRelocatedElement(prevIdOnElement) === el) {
          ctx.shelf.removeVideo(prevIdOnElement);
          ctx.clearRevealedForVideo(prevIdOnElement);
          ctx.trackedByVideoId.delete(prevIdOnElement);
        } else {
          prevRec.elements.delete(el);
          if (prevRec.elements.size === 0) {
            ctx.shelf.removeVideo(prevIdOnElement);
            ctx.clearRevealedForVideo(prevIdOnElement);
            ctx.trackedByVideoId.delete(prevIdOnElement);
          } else if (prevRec.element === el) {
            prevRec.element = prevRec.elements.values().next().value!;
          }
        }
      }
    }
    ctx.elementToVideoId.set(el, input.videoId);

    const existing = ctx.trackedByVideoId.get(input.videoId);
    let targetRec: TrackedCard;
    let runLocalStage0FastPath = false;
    if (existing) {
      targetRec = existing;
      const isDuplicateCopy = existing.elements.has(el)
        ? el !== existing.element
        : existing.element.isConnected && !isInsideHiddenYouTubePage(existing.element);

      existing.elements.add(el);

      if (isDuplicateCopy) {
        // Another DOM copy of the same videoId (common on /results across shelves):
        // apply existing result directly without overwriting primary metadata or re-evaluating!
        if (existing.lastResult) {
          ctx.applyEvaluationResult(
            existing.lastResult,
            true,
            undefined,
            existing.lastEvaluatedHash !== ctx.ruleSetHash
          );
        }
        continue;
      }

      const metadataChanged =
        existing.input.title !== input.title ||
        existing.input.channelName !== input.channelName ||
        existing.input.snippet !== input.snippet ||
        existing.input.seedVideoId !== input.seedVideoId ||
        (existing.input.category ?? '') !== (input.category ?? '') ||
        Boolean(existing.input.isMix) !== Boolean(input.isMix) ||
        Boolean(existing.input.isOfficialMusicTrack) !== Boolean(input.isOfficialMusicTrack) ||
        Boolean(existing.input.isLive) !== Boolean(input.isLive) ||
        Boolean(existing.input.isAgeRestricted) !== Boolean(input.isAgeRestricted) ||
        (existing.input.tags?.join('|') ?? '') !== (input.tags?.join('|') ?? '');
      const hydratedOrChanged =
        metadataChanged || (!existing.input.thumbnailUrl && Boolean(input.thumbnailUrl));

      // Promote a previously off-screen or near-viewport card immediately when it scrolls into
      // the visible viewport (or from off-screen 3 -> near-viewport 2) until Pass 2 completes.
      const needsPass2Upgrade =
        !existing.lastResult ||
        (!existing.lastResult.visualEvaluated && !existing.lastResult.topFilter);
      const improvedToVisible =
        input.priority === 1 &&
        existing.lastDispatchedPriority > 1 &&
        needsPass2Upgrade &&
        (!existing.lastResult || now - existing.inFlightAt >= 150);
      const promotedToViewport =
        improvedToVisible ||
        (input.priority <= 2 &&
          existing.bestEvaluatedPriority > 2 &&
          !existing.lastResult?.topFilter &&
          needsPass2Upgrade &&
          (!existing.lastResult || now - existing.inFlightAt >= 1200));

      existing.element = el;
      existing.input = {
        ...input,
        priority: input.priority,
        visualOrder: input.visualOrder,
        scanGen: input.scanGen,
        durationText: input.durationText || existing.input.durationText,
        metaText: input.metaText || existing.input.metaText,
        channelUrl: input.isMix
          ? undefined
          : preferChannelUrl(existing.input.channelUrl, input.channelUrl),
        animatedPreviewUrl: input.animatedPreviewUrl || existing.input.animatedPreviewUrl,
      };

      if (hydratedOrChanged) {
        existing.lastEvaluatedHash = '';
        existing.inFlightHash = '';
        existing.inFlightAt = 0;
        existing.bestEvaluatedPriority = 3;
        if (metadataChanged) {
          // Card text/category genuinely changed (e.g. Polymer finished rebinding a recycled card
          // after Back/Forward): discard stale pre-hydration matches so they are never preserved!
          existing.lastResult = undefined;
          if (ctx.ruleSetHash) {
            ctx.recentResultsByKey.delete(`${ctx.ruleSetHash}:${input.videoId}`);
          }
        }
        newlyDiscoveredOrHydrated = true;
        runLocalStage0FastPath = true;
      } else if (promotedToViewport) {
        // Card just entered the viewport while awaiting initial or Pass 2 visual evaluation:
        // preserve current DOM rendering and re-dispatch with higher priority so SW/worker promotes it.
        if (existing.lastEvaluatedHash === ctx.ruleSetHash && existing.lastResult) {
          ctx.applyEvaluationResult(existing.lastResult, true);
        }
      } else if (existing.lastEvaluatedHash === ctx.ruleSetHash && existing.lastResult) {
        // Re-apply in case Polymer re-rendered the DOM element
        ctx.applyEvaluationResult(existing.lastResult, true);
        continue;
      } else if (
        !isRetrySweep &&
        existing.inFlightHash === activeDispatchHash &&
        now - existing.inFlightAt < IN_FLIGHT_RETRY_TIMEOUT_MS
      ) {
        // Already dispatched & awaiting worker result — never flood duplicate jobs on scroll mutations!
        continue;
      }
    } else {
      newlyDiscoveredOrHydrated = true;
      brandNewDiscoveredCount++;
      targetRec = {
        videoId: input.videoId,
        element: el,
        elements: new Set([el]),
        input,
        lastEvaluatedHash: '',
        inFlightHash: '',
        inFlightAt: 0,
        lastDispatchedPriority: input.priority,
        bestEvaluatedPriority: 3,
      };
      ctx.trackedByVideoId.set(input.videoId, targetRec);

      // Instant 0ms Back/Forward restoration: if we already matched this exact card under
      // the current ruleSetHash, re-apply its masks & shelf entry synchronously right now!
      // Never short-circuit empty results across SPA navigations so cards whose Pass 2
      // metadata fetch was interrupted or pending always get a clean cache-backed recheck.
      let hitRecentMatch = false;
      if (ctx.ruleSetHash) {
        const cached = ctx.recentResultsByKey.get(`${ctx.ruleSetHash}:${input.videoId}`);
        if (
          cached &&
          cached.title === input.title &&
          cached.channelName === input.channelName &&
          cached.category === (input.category ?? '') &&
          cached.result.ruleSetHash === ctx.ruleSetHash
        ) {
          ctx.applyEvaluationResult(cached.result, true);
          if (cached.result.topFilter || cached.result.topHighlighter) {
            hitRecentMatch = true;
            continue;
          }
        }
      }
      if (!hitRecentMatch) {
        runLocalStage0FastPath = true;
      }
    }

    // 0ms synchronous Stage 0 deterministic fast path (exact keywords/channels/categories/18+)
    // renders hides & highlights on the exact discovery frame while still dispatching to SW for
    // stats, activity logs, Pass 2 gating, and any remaining Smart AI rules.
    if (runLocalStage0FastPath && ctx.localRules.length > 0 && ctx.masterEnabled) {
      const { authoritativeResult } = evaluateStage0Deterministic({
        video: targetRec.input,
        rules: ctx.localRules,
        ruleSetHash: ctx.ruleSetHash,
        aiEnabled: ctx.localAiEnabled,
      });
      if (authoritativeResult.topFilter || authoritativeResult.topHighlighter) {
        ctx.applyEvaluationResult(authoritativeResult, true, undefined, true);
      }
    }

    if (!seenInThisScan.has(input.videoId)) {
      seenInThisScan.add(input.videoId);
      targetRec.inFlightHash = activeDispatchHash;
      targetRec.inFlightAt = now;
      targetRec.lastDispatchedPriority = targetRec.input.priority;
      toEvaluate.push(targetRec.input);
    }
  }

  return {
    domElementsFound: elements.length,
    toEvaluate,
    newlyDiscoveredOrHydrated,
    brandNewDiscoveredCount,
  };
}
