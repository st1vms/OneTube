import { isVideoRememberedForRule } from '../../../shared/storage';
import type {
  RememberedRevealsByRule,
  RuleMatch,
  VideoEvaluationResult,
} from '../../../shared/types';
import {
  extractReelOwnVideoId,
  extractShortDomText,
  type ShortDomStaleGuard,
  type ShortMetaFallback,
} from '../../selectors';
import type {
  RecycledStaleDomRecord,
  RevealedOnElementRecord,
  TrackedShort,
} from './shorts-types';

/**
 * Tracks session-scoped manual "Reveal / Continue" overrides and recycled-reel stale DOM guards
 * so revealed Shorts stay revealed across DOM node recycling and outgoing text cannot contaminate
 * an incoming Short before YouTube finishes updating its overlay.
 */
export class ShortsRevealStore {
  /** Persisted across stop()/start() in this tab so revealed Shorts stay revealed after skipping/re-scrolling */
  public readonly revealedRuleKeys = new Set<string>();
  public readonly revealedIds = new Set<string>();
  public readonly revealedOnElement = new WeakMap<HTMLElement, RevealedOnElementRecord>();
  /** Per-rule persisted reveals synced from chrome.storage.local */
  public rememberedReveals: RememberedRevealsByRule = {};
  /** Outgoing DOM title/channel captured when YouTube recycles a reel element to a new videoId */
  private readonly recycledStaleDomByElement = new WeakMap<HTMLElement, RecycledStaleDomRecord>();

  public isRememberedForRule(videoId: string, ruleId: string): boolean {
    return isVideoRememberedForRule(this.rememberedReveals, videoId, ruleId);
  }

  public forgetRememberedLocal(videoIds: readonly string[], ruleIds?: readonly string[]): void {
    const targetRules = ruleIds && ruleIds.length > 0 ? ruleIds : Object.keys(this.rememberedReveals);
    for (const ruleId of targetRules) {
      const bucket = Object.prototype.hasOwnProperty.call(this.rememberedReveals, ruleId)
        ? this.rememberedReveals[ruleId]
        : undefined;
      if (!bucket) continue;
      for (const vid of videoIds) {
        if (Object.prototype.hasOwnProperty.call(bucket, vid)) {
          delete bucket[vid];
        }
      }
      if (Object.keys(bucket).length === 0) {
        delete this.rememberedReveals[ruleId];
      }
    }
  }

  public getUnrevealedFilters(result: VideoEvaluationResult): {
    activeFilters: RuleMatch[];
    unrevealed: RuleMatch[];
  } {
    const allFilters = result.allMatches.filter((m) => m.ruleType === 'filter');
    const activeFilters =
      allFilters.length > 0 ? allFilters : result.topFilter ? [result.topFilter] : [];
    const unrevealed = activeFilters.filter(
      (f) =>
        !this.revealedIds.has(result.videoId) &&
        !this.revealedRuleKeys.has(`${result.videoId}:${f.ruleId}`) &&
        !this.isRememberedForRule(result.videoId, f.ruleId)
    );
    return { activeFilters, unrevealed };
  }

  public isResultFullyRevealed(videoId: string, result?: VideoEvaluationResult): boolean {
    if (this.revealedIds.has(videoId)) return true;
    if (!result?.topFilter) return false;
    return this.getUnrevealedFilters(result).unrevealed.length === 0;
  }

  public absorbRevealedAlias(videoId: string | null | undefined, ruleIds?: string[]): void {
    if (!videoId) return;
    if (this.revealedIds.size >= 500 && !this.revealedIds.has(videoId)) {
      const oldest = this.revealedIds.values().next().value;
      if (oldest) this.revealedIds.delete(oldest);
    }
    this.revealedIds.add(videoId);
    if (ruleIds) {
      for (const ruleId of ruleIds) {
        const key = `${videoId}:${ruleId}`;
        if (this.revealedRuleKeys.size >= 500 && !this.revealedRuleKeys.has(key)) {
          const oldestKey = this.revealedRuleKeys.values().next().value;
          if (oldestKey) this.revealedRuleKeys.delete(oldestKey);
        }
        this.revealedRuleKeys.add(key);
      }
    }
  }

  /**
   * Returns true if this reel element is still hosting the exact Short the user already revealed.
   * If YouTube genuinely recycled the reel to a different authoritative Short ID or different title/channel,
   * clears the stale reveal record and returns false so the new Short is evaluated normally.
   */
  public isElementRevealedFor(
    reel: HTMLElement,
    videoId: string | null,
    ruleSetHash: string,
    title?: string,
    channelName?: string,
    liveOwnId?: string | null
  ): boolean {
    if (videoId && this.revealedIds.has(videoId)) return true;
    const rev = this.revealedOnElement.get(reel);
    if (!rev) return false;
    if (ruleSetHash && rev.ruleSetHash && rev.ruleSetHash !== ruleSetHash) {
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

  public clearRevealedStateForReel(options: {
    reel: HTMLElement;
    primaryId: string;
    elementToVideoId: WeakMap<HTMLElement, string>;
    adKeyByElement: WeakMap<HTMLElement, string>;
    trackedByVideoId: Map<string, TrackedShort>;
    resolvedVideoId: string | null;
  }): string[] {
    const {
      reel,
      primaryId,
      elementToVideoId,
      adKeyByElement,
      trackedByVideoId,
      resolvedVideoId,
    } = options;
    const ids = new Set<string>([primaryId]);
    for (const cand of [
      extractReelOwnVideoId(reel),
      elementToVideoId.get(reel),
      adKeyByElement.get(reel),
      reel.getAttribute('data-ytai-reel-vid'),
      reel.getAttribute('data-ytai-short-id'),
      resolvedVideoId,
    ]) {
      if (cand) ids.add(cand);
    }
    for (const entry of trackedByVideoId.values()) {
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
    return [...ids];
  }

  public clearRuleSuffix(ruleId: string): void {
    const suffix = `:${ruleId}`;
    for (const key of this.revealedRuleKeys) {
      if (key.endsWith(suffix)) {
        this.revealedRuleKeys.delete(key);
      }
    }
  }

  /**
   * Captures the outgoing Short's title & channel text right when YouTube recycles a
   * `<ytd-reel-video-renderer>` to a different videoId, so a lagging overlay `<h2>` can NEVER
   * contaminate the incoming Short's Title evaluation before YouTube re-renders the overlay.
   */
  public recordRecycledReelStaleDom(
    reel: HTMLElement,
    outgoingVideoId: string,
    metaByVideoId: Map<string, ShortMetaFallback>,
    prevTracked?: TrackedShort
  ): void {
    const staleTitles = new Set<string>();
    const staleChannels = new Set<string>();
    const domNow = extractShortDomText(reel);
    const prevMeta = metaByVideoId.get(outgoingVideoId);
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

  public resolveStaleDomGuardForReel(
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
}
