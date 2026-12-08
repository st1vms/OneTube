import {
  SHORTS_AD_RULE_ID,
  SHORTS_AD_RULE_NAME,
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
  extractPreloadedShortInput,
  extractReelOwnVideoId,
  extractShortsAdMeta,
  isShortsAdElement,
  type ShortMetaFallback,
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

const CAPTURE_MEDIA_EVENTS = ['play', 'playing', 'loadeddata', 'canplay', 'timeupdate'] as const;
const MAX_CACHED_META = 400;
const SHORTS_FRAME_SELECTORS = [
  '#shorts-player',
  'ytd-player#player',
  '#player-container',
  '.player-container',
  '.player-wrapper',
  '.reel-video-in-sequence-thumbnail',
  'video.html5-main-video',
] as const;

/**
 * Evaluates ONLY preloaded, not-yet-visible YouTube Shorts (`ytd-reel-video-renderer:not([is-active])`)
 * so that blocked Shorts are already paused and muted behind a masked overlay with Reveal/Continue
 * by the time the user scrolls into them.
 */
export class PreloadedShortsScanner {
  private readonly onRequestEvaluate: (videos: VideoCardInput[]) => void;
  private readonly onPlayerControl?: (action: 'pause' | 'play') => void;
  private readonly onShortsAdBlocked?: (info: {
    videoId: string;
    title: string;
    channelName: string;
  }) => void;
  private readonly onPageStatsChanged?: () => void;
  private readonly trackedByVideoId = new Map<string, TrackedShort>();
  private readonly elementToVideoId = new WeakMap<HTMLElement, string>();
  private readonly adKeyByElement = new WeakMap<HTMLElement, string>();
  private readonly reportedAdKeys = new Set<string>();
  private adKeySeq = 0;
  private readonly ignoredVisibleIds = new Set<string>();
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
  private resizeObserver: ResizeObserver | null = null;
  private scanTimer: number | null = null;
  private pauseGuardTimer: number | null = null;
  private scrollSyncRaf: number | null = null;
  private lockedBlockedReel: HTMLElement | null = null;
  private active = false;
  private ruleSetHash = '';
  private masterEnabled = true;
  private hideShortsAds = false;

  private readonly handleGlobalMediaEvent = (event: Event): void => {
    if (!this.active || !this.masterEnabled) return;
    const blocked = this.getActiveBlockedShort();
    if (!blocked) {
      this.releasePlaybackLock(true);
      return;
    }
    const target = event.target;
    if (target instanceof HTMLVideoElement) {
      const targetReel = target.closest<HTMLElement>(YT_SELECTORS.shortsRenderer);
      if (!targetReel || targetReel === blocked.element) {
        this.muteAndPauseVideo(target);
      }
    }
    this.enforcePausedOnBlockedActive();
  };

  private readonly handleWindowResize = (): void => {
    if (!this.active) return;
    this.syncAllBlockedMaskSizes();
  };

  private readonly handleShortsScroll = (): void => {
    if (!this.active || !this.masterEnabled) return;
    // Immediately check viewport-dominant reel & #shorts-player host so scrolling off a blocked Short
    // releases the playback lock on the very first scroll frame instead of waiting for load/is-active!
    this.syncActiveAdNow();
    this.enforcePausedOnBlockedActive();
    if (this.scrollSyncRaf === null && typeof window.requestAnimationFrame === 'function') {
      this.scrollSyncRaf = window.requestAnimationFrame(() => {
        this.scrollSyncRaf = null;
        if (!this.active) return;
        this.cleanRecycledReelsNow();
        this.syncActiveAdNow();
        this.enforcePausedOnBlockedActive();
      });
    }
  };

  constructor(
    onRequestEvaluate: (videos: VideoCardInput[]) => void,
    onPlayerControl?: (action: 'pause' | 'play') => void,
    onShortsAdBlocked?: (info: { videoId: string; title: string; channelName: string }) => void,
    onPageStatsChanged?: () => void
  ) {
    this.onRequestEvaluate = onRequestEvaluate;
    this.onPlayerControl = onPlayerControl;
    this.onShortsAdBlocked = onShortsAdBlocked;
    this.onPageStatsChanged = onPageStatsChanged;
  }

  public getLivePageCounts(): {
    scannedIds: Set<string>;
    blockedIds: Set<string>;
    highlightedIds: Set<string>;
  } {
    const scannedIds = new Set<string>();
    const blockedIds = new Set<string>();
    const highlightedIds = new Set<string>();
    if (!this.active || !this.masterEnabled) {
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
    this.resizeObserver?.observe(reel);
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
      this.resizeObserver = new ResizeObserver(() => {
        if (this.active) {
          this.syncAllBlockedMaskSizes();
        }
      });
      const shortsRoot = document.querySelector(YT_SELECTORS.shortsContainer);
      if (shortsRoot) {
        this.resizeObserver.observe(shortsRoot);
      }
    }

    this.mutationObserver = new MutationObserver((mutations) => {
      if (!this.active || typeof Element === 'undefined') return;
      const hasExternalMutation = mutations.some((m) => {
        const targetEl = m.target instanceof Element ? m.target : m.target.parentElement;
        if (!targetEl) return false;
        if (
          targetEl.closest(
            '[data-ytai-role="mask-overlay"], [data-ytai-role="revealed-shorts-frame"], [data-ytai-role="rehide-chip"], [data-ytai-role="revealed-filter-pills"]'
          )
        ) {
          return false;
        }
        if (m.type === 'childList') {
          const touched = [...m.addedNodes, ...m.removedNodes];
          if (
            touched.length > 0 &&
            touched.every(
              (n) =>
                n instanceof Element &&
                (n.matches(
                  '[data-ytai-role="mask-overlay"], [data-ytai-role="revealed-shorts-frame"], [data-ytai-role="rehide-chip"], [data-ytai-role="revealed-filter-pills"]'
                ) ||
                  Boolean(
                    n.closest(
                      '[data-ytai-role="mask-overlay"], [data-ytai-role="revealed-shorts-frame"], [data-ytai-role="rehide-chip"], [data-ytai-role="revealed-filter-pills"]'
                    )
                  ))
            )
          ) {
            return false;
          }
        }
        return true;
      });
      // Synchronously strip stale masks on recycled reels (0ms latency) and hide newly appeared ads before evaluating playback lock!
      this.cleanRecycledReelsNow();
      this.syncActiveAdNow();
      this.enforcePausedOnBlockedActive();
      if (hasExternalMutation) {
        this.syncAllBlockedMaskSizes();
        this.scheduleScan();
      }
    });
    this.mutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['is-active', 'is-ad', 'data-video-id', 'data-ytai-reel-vid', 'data-ytai-reel-ad'],
    });

    this.scanNow();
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
    for (const rec of this.trackedByVideoId.values()) {
      removeMaskFromCard(rec.element);
      removeRevealedBlockedState(rec.element);
    }
    this.trackedByVideoId.clear();
    this.ignoredVisibleIds.clear();
    this.reportedAdKeys.clear();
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
    this.cleanRecycledReelsNow();
    this.syncActiveAdNow();
    this.enforcePausedOnBlockedActive();
    this.syncAllBlockedMaskSizes();
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => {
        if (this.active) {
          this.cleanRecycledReelsNow();
          this.syncActiveAdNow();
          this.enforcePausedOnBlockedActive();
          this.syncAllBlockedMaskSizes();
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
    const merged: ShortMetaFallback = {
      title: meta.title || prev?.title,
      channelName: meta.channelName || prev?.channelName,
      description: meta.description || prev?.description,
      tags: mergedTags,
      category: meta.category || prev?.category,
      isLive: Boolean(meta.isLive || prev?.isLive) || undefined,
      isAd: Boolean(meta.isAd || prev?.isAd),
      isAgeRestricted: Boolean(meta.isAgeRestricted || prev?.isAgeRestricted) || undefined,
    };
    if (this.metaByVideoId.size >= MAX_CACHED_META && !this.metaByVideoId.has(videoId)) {
      const oldest = this.metaByVideoId.keys().next().value;
      if (oldest) this.metaByVideoId.delete(oldest);
    }
    this.metaByVideoId.set(videoId, merged);

    if (merged.isAd) {
      if (this.hideShortsAds && this.active && this.masterEnabled) {
        const tracked = this.trackedByVideoId.get(videoId);
        if (tracked && tracked.element.isConnected) {
          this.applyShortsAdBlock(tracked.element, videoId);
        } else {
          for (const reel of document.querySelectorAll<HTMLElement>(YT_SELECTORS.shortsRenderer)) {
            if (this.resolveReelVideoId(reel) === videoId) {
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
        this.trackedByVideoId.delete(videoId);
        this.enforcePausedOnBlockedActive();
      }
      return;
    }

    if (this.active && this.masterEnabled) {
      this.scheduleScan();
    }
  }

  public onRulesOrSettingsUpdated(
    ruleSetHash: string,
    masterEnabled: boolean,
    hideShortsAds = this.hideShortsAds
  ): void {
    const hashChanged = Boolean(this.ruleSetHash) && ruleSetHash !== this.ruleSetHash;
    const prevHideShortsAds = this.hideShortsAds;
    this.ruleSetHash = ruleSetHash;
    this.masterEnabled = masterEnabled;
    this.hideShortsAds = hideShortsAds;
    if (hashChanged) {
      // Preserve revealedRuleKeys (${videoId}:${ruleId}) so old rules stay revealed while new rules still apply
      this.revealedIds.clear();
    }
    if (!this.active) return;

    if (!masterEnabled) {
      for (const rec of this.trackedByVideoId.values()) {
        rec.blockedResult = undefined;
        removeMaskFromCard(rec.element);
        removeRevealedBlockedState(rec.element);
      }
      this.releasePlaybackLock();
      this.onPageStatsChanged?.();
      return;
    }

    if (prevHideShortsAds && !hideShortsAds) {
      for (const [vid, rec] of this.trackedByVideoId) {
        if (rec.isAdBlock) {
          rec.blockedResult = undefined;
          removeMaskFromCard(rec.element);
          removeRevealedBlockedState(rec.element);
          this.trackedByVideoId.delete(vid);
        }
      }
      this.reportedAdKeys.clear();
      this.enforcePausedOnBlockedActive();
      this.onPageStatsChanged?.();
    }

    const batch: VideoCardInput[] = [];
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
      if (hashChanged) {
        rec.lastResult = undefined;
        removeRevealedBlockedState(rec.element);
      }
      // Only re-evaluate items that are still not visible
      if (rec.element.hasAttribute('is-active')) continue;
      rec.lastEvaluatedHash = '';
      batch.push(rec.input);
    }
    if (batch.length > 0) {
      this.onRequestEvaluate(batch);
    }

    if (!prevHideShortsAds && hideShortsAds) {
      this.scanNow();
    }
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

  public applyEvaluationResult(result: VideoEvaluationResult): void {
    if (!this.active || result.surface !== 'shorts' || !this.masterEnabled) return;
    if (this.ruleSetHash && result.ruleSetHash && result.ruleSetHash !== this.ruleSetHash) return;

    const rec = this.trackedByVideoId.get(result.videoId);
    if (!rec || !rec.element.isConnected) return;
    if (this.ignoredVisibleIds.has(result.videoId)) return;

    if (this.isReelAd(rec.element, result.videoId)) {
      if (this.hideShortsAds) {
        this.applyShortsAdBlock(rec.element, extractReelOwnVideoId(rec.element));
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
      if (activeFilters.length > 0) {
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
          if (rec.element.hasAttribute('is-active') || hostEl.hasAttribute('is-active')) {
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
      this.resizeObserver?.observe(hostEl);
      this.syncBlockedMaskSize(hostEl);
      this.enforcePausedOnBlockedActive();
    } else if (result.topFilter && activeFilters.length > 0) {
      rec.blockedResult = undefined;
      removeMaskFromCard(rec.element);
      this.mountRevealedBlockedShort(rec.element, result.videoId, activeFilters, false);
      this.enforcePausedOnBlockedActive();
    } else {
      rec.blockedResult = undefined;
      removeMaskFromCard(rec.element);
      removeRevealedBlockedState(rec.element);
      this.enforcePausedOnBlockedActive();
    }
    this.onPageStatsChanged?.();
  }

  private isReelAd(reel: HTMLElement, videoId?: string | null): boolean {
    if (isShortsAdElement(reel)) return true;
    return Boolean(videoId && this.metaByVideoId.get(videoId)?.isAd);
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
    if (!this.active || !this.masterEnabled || !this.hideShortsAds || !reel.isConnected) {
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
      this.mountRevealedBlockedShort(reel, adId, [match], true);
      return false;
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
        this.releasePlaybackLock();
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

    this.resizeObserver?.observe(reel);
    this.syncBlockedMaskSize(reel);
    this.onPageStatsChanged?.();

    if (!this.reportedAdKeys.has(adId)) {
      this.reportedAdKeys.add(adId);
      this.onShortsAdBlocked?.({
        videoId: adId,
        title: title || 'Sponsored Short',
        channelName: channelName || 'Sponsored',
      });
    }

    return true;
  }

  /**
   * 0ms synchronous check on the active / viewport-dominant reel so dynamically hydrated Shorts ads
   * are masked and muted on the exact mutation frame rather than waiting for the debounced scan.
   */
  private syncActiveAdNow(): void {
    if (!this.active || !this.masterEnabled || !this.hideShortsAds) return;
    const candidates = new Set<HTMLElement>();
    const activeReel = document.querySelector<HTMLElement>(
      `${YT_SELECTORS.shortsRenderer}[is-active]`
    );
    if (activeReel) candidates.add(activeReel);
    const dominant = this.getViewportDominantReel();
    if (dominant) candidates.add(dominant.reel);

    for (const reel of candidates) {
      const rawLiveOwnId = extractReelOwnVideoId(reel);
      const liveOwnId =
        rawLiveOwnId && !this.isOwnedByAnotherConnectedReel(rawLiveOwnId, reel)
          ? rawLiveOwnId
          : null;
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
    const reels = document.querySelectorAll<HTMLElement>(YT_SELECTORS.shortsRenderer);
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
    const activeReel = document.querySelector<HTMLElement>(
      `${YT_SELECTORS.shortsRenderer}[is-active]`
    );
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
        return this.getBlockedRecordForReel(playerHostReel, false);
      }
    }

    // 2. If the user is actively scrolling and another laid-out reel now dominates the viewport
    //    (e.g. scrolled > 50% onto the next Short while YouTube still leaves [is-active] on the
    //    previous blocked Short until the next Short finishes loading), trust the viewport-dominant reel!
    if (dominant) {
      if (!activeReel) {
        return this.getBlockedRecordForReel(dominant.reel, false);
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

    // Fallback only if no `[is-active]` attribute AND no laid-out viewport reel exist yet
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
        '#shorts-player video, ytd-shorts video.html5-main-video, ytd-reel-video-renderer[is-active] video'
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
          el.classList.remove('ytai-shorts-player-hidden');
          this.hiddenPlayerEls.delete(el);
          continue;
        }
        el.classList.add('ytai-shorts-player-hidden');
        this.hiddenPlayerEls.add(el);
      }
    } else {
      for (const el of this.hiddenPlayerEls) {
        el.classList.remove('ytai-shorts-player-hidden');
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
    const activeReel =
      this.getViewportDominantReel()?.reel ??
      document.querySelector<HTMLElement>(`${YT_SELECTORS.shortsRenderer}[is-active]`) ??
      undefined;
    if (activeReel?.getAttribute('data-ytai-masked') === 'true') return;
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
    const wasLocked =
      this.lockedBlockedReel !== null ||
      this.pauseGuardTimer !== null ||
      this.mutedVideos.size > 0 ||
      this.hiddenPlayerEls.size > 0;
    this.lockedBlockedReel = null;
    this.stopPauseGuardTimer();
    this.restoreMutedVideos();
    this.setSharedPlayerHidden(false);
    // If WE were actively holding #shorts-player paused for a previous blocked Short and the user
    // just scrolled onto an unblocked Short, resume playback immediately so it plays normally!
    if (resumeIfUnlocked && wasLocked && this.active && this.masterEnabled) {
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

  private enforcePausedOnBlockedActive(): void {
    const activeBlocked = this.getActiveBlockedShort();
    if (!activeBlocked) {
      this.releasePlaybackLock(true);
      return;
    }

    this.lockedBlockedReel = activeBlocked.element;
    this.setSharedPlayerHidden(true, activeBlocked.element);
    this.syncBlockedMaskSize(activeBlocked.element);
    const videos = this.findShortsVideos(activeBlocked.element);
    for (const video of videos) {
      const videoReel = video.closest<HTMLElement>(YT_SELECTORS.shortsRenderer);
      if (
        videoReel &&
        videoReel !== activeBlocked.element &&
        videoReel.getAttribute('data-ytai-masked') !== 'true' &&
        this.getVisibleOverlapPx(videoReel).visible > 0
      ) {
        continue;
      }
      this.muteAndPauseVideo(video);
    }
    this.onPlayerControl?.('pause');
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

    // Also support YouTube builds where #shorts-player is mounted as a sibling of ytd-reel-video-renderer,
    // ONLY when #shorts-player is NOT inside a different reel AND is actually contained inside this reel!
    if (containerReel.hasAttribute('is-active')) {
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
      ':scope > [data-ytai-role="mask-overlay"], :scope > [data-ytai-role="revealed-shorts-frame"]'
    );
    if (overlays.length === 0) return;

    // 1. Measure this reel's own player box first; if preloaded reel isn't laid out yet,
    //    borrow the exact relative frame offsets from the active or first laid-out sibling reel.
    let box = this.findVerticalPlayerRect(reelEl);
    if (!box) {
      const siblingCandidates = [
        document.querySelector<HTMLElement>(`${YT_SELECTORS.shortsRenderer}[is-active]`),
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
        overlay.setAttribute('data-ytai-positioned', 'true');
        overlay.style.setProperty('--ytai-shorts-left', `${box.left}px`);
        overlay.style.setProperty('--ytai-shorts-top', `${box.top}px`);
        overlay.style.setProperty('--ytai-shorts-w', `${box.width}px`);
        overlay.style.setProperty('--ytai-shorts-h', `${box.height}px`);
      } else {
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
        rec.element.hasAttribute('data-ytai-revealed-blocked')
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
    }, 200);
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
   * Synchronously strips stale masks from recycled or revealed reel elements (0ms latency)
   * so the previous Short's block overlay never lingers while the next Short is loading.
   */
  private cleanRecycledReelsNow(): void {
    const reels = document.querySelectorAll<HTMLElement>(YT_SELECTORS.shortsRenderer);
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
        removeMaskFromCard(reel);
        removeRevealedBlockedState(reel);
        reel.removeAttribute('data-ytai-short-id');
        if (prevTracked.element === reel) {
          this.trackedByVideoId.delete(prevIdOnReel!);
        }
        this.adKeyByElement.delete(reel);
        this.elementToVideoId.delete(reel);
        this.revealedOnElement.delete(reel);
        this.onPageStatsChanged?.();
        continue;
      }

      // Handle Organic -> Ad reel recycling (or newly hydrated ad badge) immediately at 0ms
      if (isAdNow && (!prevTracked || !prevTracked.isAdBlock)) {
        if (prevTracked && prevTracked.element === reel) {
          this.trackedByVideoId.delete(prevIdOnReel!);
          this.revealedOnElement.delete(reel);
        }
        if (this.hideShortsAds && this.masterEnabled) {
          this.applyShortsAdBlock(reel, liveOwnId);
        } else {
          removeMaskFromCard(reel);
          removeRevealedBlockedState(reel);
        }
        continue;
      }

      if (liveOwnId && prevIdOnReel && prevIdOnReel !== liveOwnId) {
        removeMaskFromCard(reel);
        removeRevealedBlockedState(reel);
        reel.removeAttribute('data-ytai-short-id');
        const prevTracked = this.trackedByVideoId.get(prevIdOnReel);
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
    if (!this.active || !this.masterEnabled) return;

    const reels = document.querySelectorAll<HTMLElement>(YT_SELECTORS.shortsRenderer);
    const toEvaluate: VideoCardInput[] = [];

    // First pass: map unique live reel-owned videoIds (ignoring #shorts-player, lagging URL,
    // and any duplicate ID already owned by another connected reel!).
    const liveOwnIdByReel = new Map<HTMLElement, string | null>();
    const liveOwnerByVideoId = new Map<string, HTMLElement>();
    for (const reel of reels) {
      const rawLiveOwnId = extractReelOwnVideoId(reel);
      if (rawLiveOwnId && !this.isOwnedByAnotherConnectedReel(rawLiveOwnId, reel, liveOwnerByVideoId)) {
        liveOwnIdByReel.set(reel, rawLiveOwnId);
        liveOwnerByVideoId.set(rawLiveOwnId, reel);
      } else {
        liveOwnIdByReel.set(reel, null);
      }
    }

    for (const reel of reels) {
      const liveOwnId = liveOwnIdByReel.get(reel) ?? null;
      const prevIdOnReel = this.elementToVideoId.get(reel) ?? null;

      // Handle genuine Shorts DOM node recycling ONLY when this reel's OWN live DOM signals
      // changed to a different videoId — NEVER because of a lagging URL or shared #shorts-player!
      if (liveOwnId && prevIdOnReel && prevIdOnReel !== liveOwnId) {
        removeMaskFromCard(reel);
        removeRevealedBlockedState(reel);
        reel.removeAttribute('data-ytai-short-id');
        const prevTracked = this.trackedByVideoId.get(prevIdOnReel);
        if (prevTracked && prevTracked.element === reel) {
          this.trackedByVideoId.delete(prevIdOnReel);
        }
      }

      // Check Shorts Ad status BEFORE any URL fallback so an ad without an 11-char videoId
      // never steals the previous organic Short's URL videoId!
      if (this.isReelAd(reel, liveOwnId ?? prevIdOnReel)) {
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

      // Resolve this reel's authoritative videoId cleanly:
      // 1. Live own ID -> 2. Previously mapped ID -> 3. Stamped ID -> 4. Unclaimed active URL ID
      let candidateId: string | null = liveOwnId;
      if (!candidateId && prevIdOnReel && !prevIdOnReel.startsWith('ytai-ad-')) {
        candidateId = prevIdOnReel;
      }
      if (!candidateId) {
        const stamped = reel.getAttribute('data-ytai-short-id');
        if (stamped && /^[a-zA-Z0-9_-]{11}$/.test(stamped)) {
          candidateId = stamped;
        }
      }
      if (!candidateId && reel.hasAttribute('is-active')) {
        const urlId = this.getCurrentUrlShortId();
        if (urlId && !this.isOwnedByAnotherConnectedReel(urlId, reel, liveOwnerByVideoId)) {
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
      }

      if (candidateId && this.metaByVideoId.get(candidateId)?.isAd) {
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
      const input = candidateId ? extractPreloadedShortInput(reel, meta, candidateId) : null;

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

      const isCurrentlyActive = reel.hasAttribute('is-active');

      // Per spec 4.2: ONLY evaluate preloaded, NOT-YET-VISIBLE Shorts.
      // If a Short is already visible and was never pre-tracked before becoming active, skip it.
      if (isCurrentlyActive) {
        const trackedActive = this.trackedByVideoId.get(input.videoId);
        if (trackedActive) {
          if (!trackedActive.element.isConnected || trackedActive.element === reel) {
            trackedActive.element = reel;
          }
          if (
            trackedActive.element === reel &&
            trackedActive.blockedResult &&
            !this.isResultFullyRevealed(input.videoId, trackedActive.blockedResult)
          ) {
            this.syncBlockedMaskSize(reel);
          } else if (trackedActive.element === reel) {
            removeMaskFromCard(reel);
          }
        } else {
          this.ignoredVisibleIds.add(input.videoId);
        }
        continue;
      }

      if (this.ignoredVisibleIds.has(input.videoId)) continue;

      const existing = this.trackedByVideoId.get(input.videoId);
      if (existing) {
        const prevTagsSig = existing.input.tags?.join('|') ?? '';
        const nextTagsSig = input.tags?.join('|') ?? '';
        const metaImproved =
          existing.input.title !== input.title ||
          existing.input.channelName !== input.channelName ||
          (existing.input.description ?? '') !== (input.description ?? '') ||
          prevTagsSig !== nextTagsSig;
        const elementReplaced = existing.element !== reel;
        existing.element = reel;
        existing.input = input;
        if (elementReplaced && existing.blockedResult) {
          this.applyEvaluationResult(existing.blockedResult);
          continue;
        }
        if (existing.lastEvaluatedHash === this.ruleSetHash && !metaImproved && !elementReplaced) {
          continue;
        }
        if (metaImproved || elementReplaced) {
          existing.lastEvaluatedHash = '';
        }
      } else {
        this.trackedByVideoId.set(input.videoId, {
          videoId: input.videoId,
          element: reel,
          input,
          lastEvaluatedHash: '',
        });
      }

      toEvaluate.push(input);
    }

    if (toEvaluate.length > 0) {
      this.onRequestEvaluate(toEvaluate);
    }
    this.enforcePausedOnBlockedActive();
  }
}
