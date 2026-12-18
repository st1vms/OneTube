import {
  SHORTS_AD_RULE_ID,
  SHORTS_AD_RULE_NAME,
  type RuleMatch,
  type VideoEvaluationResult,
} from '../../../shared/types';
import {
  mountMaskOnCard,
  removeMaskFromCard,
  removeRevealedBlockedState,
} from '../../renderers/mask-overlay';
import { type ShortsHighlightQueueController } from '../../renderers/shorts-highlight';
import {
  detectShortsAdReason,
  extractReelOwnVideoId,
  extractShortsAdMeta,
  hasShortsPlayerAdState,
  hasVisibleOrganicShortsChannel,
  isStandaloneShortsReelElement,
  type ShortMetaFallback,
  type ShortsAdDetectionReason,
  YT_SELECTORS,
} from '../../selectors';
import { syncBlockedMaskSize } from './shorts-mask-renderer';
import { playShortsVideos } from './shorts-playback-guard';
import type { ShortsRevealStore } from './shorts-reveal-store';
import {
  getActiveReelElement,
  getViewportDominantReel,
  POST_AD_PLAYER_STATE_COOLDOWN_MS,
  VALID_SHORT_ID_RE,
  type SequenceShortRecord,
  type ShortsAdBlockedInfo,
  type ShortsDiagnosticCallback,
  type TrackedShort,
} from './shorts-types';

export interface ShortsAdControllerHooks {
  trackedByVideoId: Map<string, TrackedShort>;
  sequenceByVideoId: Map<string, SequenceShortRecord>;
  metaByVideoId: Map<string, ShortMetaFallback>;
  elementToVideoId: WeakMap<HTMLElement, string>;
  reportedAdKeys: Set<string>;
  revealStore: ShortsRevealStore;
  highlightQueue: ShortsHighlightQueueController;
  isActive: () => boolean;
  isAnyRuleExecutionEnabled: () => boolean;
  isHideShortsAdsEnabled: () => boolean;
  getRuleSetHash: () => string;
  isConfirmedOrganicVideoId: (videoId: string | null | undefined) => boolean;
  isOwnedByAnotherConnectedReel: (videoId: string, reel: HTMLElement) => boolean;
  resolveReelVideoId: (reel: HTMLElement) => string | null;
  mountRevealedBlockedShort: (
    reel: HTMLElement,
    videoId: string,
    matchedFilters: RuleMatch[],
    isAd: boolean
  ) => void;
  observeReelResize: (el: Element) => void;
  releasePlaybackLock: () => void;
  handleRelevantShortsMutation: () => void;
  onPlayerControl?: (action: 'pause' | 'play') => void;
  onShortsAdBlocked?: (info: ShortsAdBlockedInfo) => void;
  onPageStatsChanged?: () => void;
  onDiagnostic?: ShortsDiagnosticCallback;
}

export class ShortsAdController {
  private readonly hooks: ShortsAdControllerHooks;
  public readonly adKeyByElement = new WeakMap<HTMLElement, string>();
  public readonly reportedAdKeys: Set<string>;
  public readonly maskedAdReels = new Set<HTMLElement>();
  private adKeySeq = 0;

  private playerClassObserver: MutationObserver | null = null;
  private observedShortsPlayer: HTMLElement | null = null;
  private lastObservedPlayerAdState = false;
  private lastObservedPlayerHostReel: HTMLElement | null = null;
  private playerAdStateOwnerReel: HTMLElement | null = null;
  private playerAdStateOwnerVideoId: string | null = null;
  private lastRevealedAdReel: HTMLElement | null = null;
  private lastAdReelLeftAt = 0;
  private lastAdReelElement: HTMLElement | null = null;

  constructor(hooks: ShortsAdControllerHooks) {
    this.hooks = hooks;
    this.reportedAdKeys = hooks.reportedAdKeys;
  }

  public markAdReelLeft(reel: HTMLElement): void {
    this.lastAdReelLeftAt = Date.now();
    this.lastAdReelElement = reel;
  }

  public wasReelTrackedAsAd(reel: HTMLElement): boolean {
    if (reel === this.lastRevealedAdReel) return true;
    const mappedId = this.hooks.elementToVideoId.get(reel);
    if (mappedId && this.hooks.trackedByVideoId.get(mappedId)?.isAdBlock) return true;
    const adKey = this.adKeyByElement.get(reel);
    if (adKey && this.hooks.trackedByVideoId.get(adKey)?.isAdBlock) return true;
    return false;
  }

  /**
   * Tracks which reel owned the shared `#shorts-player` when player-level ad state
   * (`.ad-showing` / `.ad-interrupting` / `.ytp-ad-*`) began. When YouTube reparents
   * `#shorts-player` from a playing (e.g. revealed) Sponsored Short into the next organic
   * reel before clearing `.ad-showing`, this ensures the stale player state is attributed
   * to the previous ad reel rather than blocking the incoming Short.
   */
  public syncPlayerAdStateTracking(): void {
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

  public syncObservedShortsPlayer(): void {
    if (!this.hooks.isActive() || typeof MutationObserver === 'undefined') return;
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
      if (!this.hooks.isActive() || !this.hooks.isAnyRuleExecutionEnabled()) return;
      const target = this.observedShortsPlayer;
      if (!target || !target.isConnected) return;
      const adStateNow = hasShortsPlayerAdState(target);
      // Only react when ad-showing / ad-interrupting / active player ad overlay actually transitions;
      // ignore unrelated player class churn (ytai-shorts-player-hidden, playing-mode, paused-mode, ytp-autohide).
      if (adStateNow === this.lastObservedPlayerAdState) return;
      this.syncPlayerAdStateTracking();
      this.hooks.handleRelevantShortsMutation();
    });
    this.playerClassObserver.observe(playerEl, {
      attributes: true,
      attributeFilter: ['class'],
    });
  }

  public resetObserversOnStop(): void {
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
  }

  public clearAllSponsoredShortMasks(): void {
    for (const [vid, rec] of [...this.hooks.trackedByVideoId]) {
      if (rec.isAdBlock) {
        rec.blockedResult = undefined;
        removeMaskFromCard(rec.element);
        removeRevealedBlockedState(rec.element);
        rec.element.removeAttribute('data-ytai-sponsored-mask');
        rec.element.removeAttribute('data-ytai-sponsored-surface');
        this.hooks.trackedByVideoId.delete(vid);
      }
    }
    for (const el of this.maskedAdReels) {
      removeMaskFromCard(el);
      removeRevealedBlockedState(el);
      el.removeAttribute('data-ytai-sponsored-mask');
      el.removeAttribute('data-ytai-sponsored-surface');
    }
    if (typeof document !== 'undefined') {
      for (const el of document.querySelectorAll<HTMLElement>(
        '[data-ytai-sponsored-surface="shorts"]'
      )) {
        removeMaskFromCard(el);
        removeRevealedBlockedState(el);
        el.removeAttribute('data-ytai-sponsored-mask');
        el.removeAttribute('data-ytai-sponsored-surface');
      }
    }
    this.maskedAdReels.clear();
    this.reportedAdKeys.clear();
    this.hooks.revealStore.clearRuleSuffix(SHORTS_AD_RULE_ID);
  }

  /**
   * Returns true only when `videoId` ITSELF is confirmed to be a Shorts Ad — NOT merely when an
   * earlier organic Short's `<ytd-reel-video-renderer>` DOM element was recycled by YouTube into
   * a Sponsored Ad after scrolling past it!
   */
  public isVideoIdConfirmedAd(
    reel: HTMLElement,
    videoId: string | null | undefined,
    liveOwnId: string | null
  ): boolean {
    if (!videoId || !VALID_SHORT_ID_RE.test(videoId)) return false;
    if (this.hooks.metaByVideoId.get(videoId)?.isAd) return true;
    if (this.hooks.isConfirmedOrganicVideoId(videoId)) return false;
    if (liveOwnId && liveOwnId !== videoId) {
      // Reel already switched its own live ID to a different video -> `videoId` is the prior organic Short!
      return false;
    }
    if (liveOwnId === videoId && detectShortsAdReason(reel) !== null) {
      return true;
    }
    // If `videoId` has no live own ID on this newly-ad reel, do NOT treat an already-confirmed
    // organic Short (in highlightQueue or organic sequenceByVideoId) as an ad when its DOM node recycles!
    if (this.hooks.highlightQueue.has(videoId) || this.hooks.sequenceByVideoId.has(videoId)) {
      return false;
    }
    return detectShortsAdReason(reel) !== null;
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
    if (this.hooks.isConfirmedOrganicVideoId(effectiveId)) {
      return false;
    }
    if (liveOwn && VALID_SHORT_ID_RE.test(liveOwn)) {
      const existingOrganic = this.hooks.trackedByVideoId.get(liveOwn);
      if (existingOrganic && !existingOrganic.isAdBlock && existingOrganic.element === reel) {
        return false;
      }
    }
    if (hasVisibleOrganicShortsChannel(reel)) {
      return false;
    }
    return true;
  }

  public getReelAdReason(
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
        this.hooks.isConfirmedOrganicVideoId(liveOwn)
      ) {
        // On YouTube's single-element COW Shorts DOM (`cowCount === 1`), scrolling off an ad
        // updates `<ytd-reel-video-renderer-cow>`'s live videoId before YouTube empties the
        // sibling `#ads-overlay` or clears recycled Polymer layers. Ignore stale `polymer_attr`
        // / `cow_sibling_*` when the reel's live own videoId is authoritatively confirmed organic.
      } else {
        return domReason;
      }
    }
    if (videoId && this.hooks.metaByVideoId.get(videoId)?.isAd) {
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

  public isReelAd(reel: HTMLElement, videoId?: string | null): boolean {
    return this.getReelAdReason(reel, videoId) !== null;
  }

  private getOrCreateAdKey(reel: HTMLElement, liveOwnId: string | null): string {
    if (liveOwnId && VALID_SHORT_ID_RE.test(liveOwnId)) {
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
  public applyShortsAdBlock(reel: HTMLElement, liveOwnId: string | null): boolean {
    if (!this.hooks.isActive() || !this.hooks.isHideShortsAdsEnabled() || !reel.isConnected) {
      return false;
    }

    const ruleSetHash = this.hooks.getRuleSetHash();
    const metaFallback = liveOwnId ? this.hooks.metaByVideoId.get(liveOwnId) : undefined;
    const { title, channelName } = extractShortsAdMeta(reel, metaFallback);

    // If a previously revealed synthetic-key ad reel was recycled by YouTube to a DIFFERENT ad
    // (different advertiser or caption), mint a fresh ad key so the new ad is blocked!
    const prevRev = this.hooks.revealStore.revealedOnElement.get(reel);
    if (prevRev && prevRev.videoId.startsWith('ytai-ad-') && !liveOwnId) {
      const revTitle = prevRev.title.trim();
      const revChan = prevRev.channelName.trim();
      const curTitle = title.trim();
      const curChan = channelName.trim();
      const titleChanged = Boolean(revTitle && curTitle && revTitle !== curTitle);
      const chanChanged = Boolean(revChan && curChan && revChan !== curChan);
      if (titleChanged || chanChanged) {
        this.hooks.revealStore.revealedOnElement.delete(reel);
        const oldKey = this.adKeyByElement.get(reel);
        if (oldKey) {
          const oldRec = this.hooks.trackedByVideoId.get(oldKey);
          if (oldRec && oldRec.element === reel) {
            this.hooks.trackedByVideoId.delete(oldKey);
          }
        }
        this.adKeyByElement.delete(reel);
      }
    }

    const adId = this.getOrCreateAdKey(reel, liveOwnId);
    const prevMappedId = this.hooks.elementToVideoId.get(reel);
    if (prevMappedId && prevMappedId !== adId) {
      const prevRec = this.hooks.trackedByVideoId.get(prevMappedId);
      if (prevRec && prevRec.element === reel) {
        this.hooks.trackedByVideoId.delete(prevMappedId);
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
      this.hooks.revealStore.revealedIds.has(adId) ||
      this.hooks.revealStore.revealedRuleKeys.has(`${adId}:${SHORTS_AD_RULE_ID}`) ||
      this.hooks.revealStore.isElementRevealedFor(
        reel,
        adId,
        ruleSetHash,
        title,
        channelName,
        liveOwnId
      )
    ) {
      removeMaskFromCard(reel);
      const existing = this.hooks.trackedByVideoId.get(adId);
      if (existing) {
        existing.element = reel;
        existing.blockedResult = undefined;
        existing.isAdBlock = true;
        existing.adMatch = match;
      }
      this.hooks.elementToVideoId.set(reel, adId);
      reel.setAttribute('data-ytai-sponsored-mask', 'true');
      reel.setAttribute('data-ytai-sponsored-surface', 'shorts');
      this.maskedAdReels.add(reel);
      this.hooks.mountRevealedBlockedShort(reel, adId, [match], true);
      return false;
    }

    const prevForId = this.hooks.trackedByVideoId.get(adId);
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
      ruleSetHash,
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
      lastEvaluatedHash: ruleSetHash,
      blockedResult,
      lastResult: blockedResult,
      isAdBlock: true,
      adMatch: match,
    };
    this.hooks.trackedByVideoId.set(adId, rec);
    this.hooks.elementToVideoId.set(reel, adId);
    if (liveOwnId && VALID_SHORT_ID_RE.test(liveOwnId)) {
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
        if (!this.hooks.isHideShortsAdsEnabled()) {
          removeMaskFromCard(reel);
          removeRevealedBlockedState(reel);
          reel.removeAttribute('data-ytai-sponsored-mask');
          reel.removeAttribute('data-ytai-sponsored-surface');
          this.maskedAdReels.delete(reel);
          this.hooks.releasePlaybackLock();
          return;
        }
        const revealIdSet = new Set<string>([adId]);
        for (const idCand of [
          extractReelOwnVideoId(reel),
          this.hooks.elementToVideoId.get(reel),
          this.adKeyByElement.get(reel),
          reel.getAttribute('data-ytai-reel-vid'),
        ]) {
          if (idCand) revealIdSet.add(idCand);
        }
        for (const entry of this.hooks.trackedByVideoId.values()) {
          if (entry.element === reel) {
            revealIdSet.add(entry.videoId);
            entry.blockedResult = undefined;
          }
        }
        for (const vid of revealIdSet) {
          this.hooks.revealStore.absorbRevealedAlias(vid, [SHORTS_AD_RULE_ID]);
        }

        const revealRecord = {
          videoId: adId,
          hadAuthoritativeId: Boolean(liveOwnId),
          title,
          channelName,
          ruleSetHash: this.hooks.getRuleSetHash(),
          ruleIds: [SHORTS_AD_RULE_ID],
        };
        this.hooks.revealStore.revealedOnElement.set(reel, revealRecord);
        rec.blockedResult = undefined;
        removeMaskFromCard(reel);
        this.hooks.mountRevealedBlockedShort(reel, adId, [match], true);
        this.lastRevealedAdReel = reel;
        this.hooks.releasePlaybackLock();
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
        playShortsVideos(reel);
        this.hooks.onPlayerControl?.('play');
      },
    });
    reel.setAttribute('data-ytai-sponsored-mask', 'true');
    reel.setAttribute('data-ytai-sponsored-surface', 'shorts');
    this.maskedAdReels.add(reel);
    this.hooks.observeReelResize(reel);
    syncBlockedMaskSize(reel);
    this.hooks.onPageStatsChanged?.();

    if (!this.reportedAdKeys.has(adId)) {
      if (this.reportedAdKeys.size >= 300) {
        const oldest = this.reportedAdKeys.values().next().value;
        if (oldest) this.reportedAdKeys.delete(oldest);
      }
      this.reportedAdKeys.add(adId);
      const reason =
        this.getReelAdReason(reel, liveOwnId ?? this.hooks.resolveReelVideoId(reel)) ??
        'dom_selector';
      const isCow = reel.tagName.toLowerCase() === 'ytd-reel-video-renderer-cow';
      this.hooks.onDiagnostic?.(
        'debug',
        'shorts_ad_detected',
        'Detected Shorts ad via structural/metadata signal',
        {
          reason,
          isCow,
        }
      );
      this.hooks.onShortsAdBlocked?.({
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
  public syncActiveAdNow(): void {
    if (!this.hooks.isActive() || !this.hooks.isHideShortsAdsEnabled()) return;
    const candidates = new Set<HTMLElement>();
    for (const el of document.querySelectorAll<HTMLElement>(YT_SELECTORS.activeShortsRenderer)) {
      if (isStandaloneShortsReelElement(el)) {
        candidates.add(el);
      }
    }
    const activeReel = getActiveReelElement();
    if (activeReel && isStandaloneShortsReelElement(activeReel)) candidates.add(activeReel);
    const dominant = getViewportDominantReel();
    if (dominant && isStandaloneShortsReelElement(dominant.reel)) candidates.add(dominant.reel);

    for (const reel of candidates) {
      const rawLiveOwnId = extractReelOwnVideoId(reel);
      const liveOwnId =
        rawLiveOwnId && !this.hooks.isOwnedByAnotherConnectedReel(rawLiveOwnId, reel)
          ? rawLiveOwnId
          : null;
      const prevMappedId = this.hooks.elementToVideoId.get(reel) ?? null;
      const prevTracked = prevMappedId ? this.hooks.trackedByVideoId.get(prevMappedId) : undefined;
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
          (this.hooks.revealStore.revealedIds.has(liveOwnId) ||
            this.hooks.revealStore.revealedRuleKeys.has(`${liveOwnId}:${SHORTS_AD_RULE_ID}`)) &&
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

  /**
   * Releases references to detached Shorts ad reel DOM nodes so recycled reels can be garbage-collected.
   */
  public pruneDisconnectedReels(onPruned?: (el: HTMLElement) => void): void {
    for (const reel of [...this.maskedAdReels]) {
      if (!reel.isConnected) {
        onPruned?.(reel);
        this.maskedAdReels.delete(reel);
      }
    }
    if (this.lastObservedPlayerHostReel && !this.lastObservedPlayerHostReel.isConnected) {
      this.lastObservedPlayerHostReel = null;
    }
    if (this.playerAdStateOwnerReel && !this.playerAdStateOwnerReel.isConnected) {
      this.playerAdStateOwnerReel = null;
      this.playerAdStateOwnerVideoId = null;
    }
    if (this.lastRevealedAdReel && !this.lastRevealedAdReel.isConnected) {
      this.lastRevealedAdReel = null;
    }
    if (this.lastAdReelElement && !this.lastAdReelElement.isConnected) {
      this.lastAdReelElement = null;
    }
  }
}
