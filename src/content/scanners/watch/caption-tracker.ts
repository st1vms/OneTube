import { stripCaptionStageCues } from '../../../shared/description-utils';
import type { WatchCaptionMatch } from '../../../shared/types';
import { YT_SELECTORS } from '../../selectors';

const LIVE_CAPTION_DEBOUNCE_MS = 450;

export interface WatchCaptionTrackerHooks {
  isActive: () => boolean;
  getVideoId: () => string | null;
  isMasterEnabled: () => boolean;
  isOverlayVisible: () => boolean;
  isLiveVideo: () => boolean;
  hasActiveWatchCaptionRules: () => boolean;
  getBoundVideoElement: () => HTMLVideoElement | null;
  onLiveCaptionText: (videoId: string, text: string, timestampSec: number) => void;
}

export class WatchCaptionTracker {
  private readonly hooks: WatchCaptionTrackerHooks;
  private captionMatches: WatchCaptionMatch[] = [];
  private captionsReceivedForVideo = false;
  private captionSignalSentForVideo = false;
  private lastLiveCaptionSent = '';
  private lastLiveCaptionSentAt = 0;
  private liveCaptionTimer: number | null = null;
  private liveCaptionObserver: MutationObserver | null = null;
  private liveCaptionObserverTarget: Element | null = null;

  constructor(hooks: WatchCaptionTrackerHooks) {
    this.hooks = hooks;
  }

  public resetAll(): void {
    this.disconnectObserver();
    this.captionMatches = [];
    this.captionsReceivedForVideo = false;
    this.captionSignalSentForVideo = false;
    this.lastLiveCaptionSent = '';
    this.lastLiveCaptionSentAt = 0;
  }

  public resetMatchesAndLiveCache(): void {
    this.captionMatches = [];
    this.captionsReceivedForVideo = false;
    this.lastLiveCaptionSent = '';
    this.lastLiveCaptionSentAt = 0;
  }

  public hasReceivedCaptions(): boolean {
    return this.captionsReceivedForVideo;
  }

  public hasSentCaptionSignal(): boolean {
    return this.captionSignalSentForVideo;
  }

  public getMatchCount(): number {
    return this.captionMatches.length;
  }

  public markCaptionSignalSent(): void {
    this.captionSignalSentForVideo = true;
  }

  public setCaptionMatches(matches: WatchCaptionMatch[]): void {
    this.captionsReceivedForVideo = true;
    this.captionMatches = matches;
    if (!this.hooks.isLiveVideo()) {
      this.disconnectObserver();
    }
  }

  public pickBestMatch(dismissedRuleIds: Set<string>): WatchCaptionMatch | null {
    if (this.captionMatches.length === 0) return null;
    let best: WatchCaptionMatch | null = null;
    for (const item of this.captionMatches) {
      if (dismissedRuleIds.has(item.match.ruleId)) continue;
      if (
        !best ||
        item.match.score > best.match.score ||
        (item.match.score === best.match.score && item.startSec < best.startSec)
      ) {
        best = item;
      }
    }
    return best;
  }

  public disconnectObserver(): void {
    if (this.liveCaptionTimer !== null) {
      window.clearTimeout(this.liveCaptionTimer);
      this.liveCaptionTimer = null;
    }
    this.liveCaptionObserver?.disconnect();
    this.liveCaptionObserver = null;
    this.liveCaptionObserverTarget = null;
  }

  public attachLiveCaptionObserver(): void {
    if (
      !this.hooks.isActive() ||
      !this.hooks.isMasterEnabled() ||
      !this.hooks.hasActiveWatchCaptionRules()
    ) {
      return;
    }
    if (this.captionsReceivedForVideo && !this.hooks.isLiveVideo()) return;
    const player = document.querySelector<HTMLElement>(YT_SELECTORS.watchPlayerContainer);
    if (!player) return;
    const captionContainer = player.querySelector<HTMLElement>('.ytp-caption-window-container');
    const target = captionContainer ?? player;

    if (this.liveCaptionObserver) {
      if (this.liveCaptionObserverTarget === target) return;
      this.disconnectObserver();
    }

    this.liveCaptionObserverTarget = target;
    this.liveCaptionObserver = new MutationObserver(() => {
      if (this.liveCaptionTimer !== null) return;
      this.liveCaptionTimer = window.setTimeout(() => {
        this.liveCaptionTimer = null;
        this.emitVisibleLiveCaption();
      }, LIVE_CAPTION_DEBOUNCE_MS);
    });
    this.liveCaptionObserver.observe(target, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  public emitVisibleLiveCaption(): void {
    const videoId = this.hooks.getVideoId();
    if (!this.hooks.isActive() || !videoId || !this.hooks.isMasterEnabled()) return;
    if (this.hooks.isOverlayVisible() || !this.hooks.hasActiveWatchCaptionRules()) return;
    if (this.captionsReceivedForVideo && !this.hooks.isLiveVideo()) return;

    const segments = document.querySelectorAll('#movie_player .ytp-caption-segment');
    if (segments.length === 0) return;

    const rawText = [...segments]
      .map((el) => el.textContent ?? '')
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    const text = stripCaptionStageCues(rawText);

    if (!text || text === this.lastLiveCaptionSent) return;
    const now = performance.now();
    if (
      this.lastLiveCaptionSent &&
      text.startsWith(this.lastLiveCaptionSent) &&
      text.length - this.lastLiveCaptionSent.length < 12 &&
      now - this.lastLiveCaptionSentAt < 1200
    ) {
      return;
    }
    this.lastLiveCaptionSent = text;
    this.lastLiveCaptionSentAt = now;

    const videoEl =
      this.hooks.getBoundVideoElement() ??
      document.querySelector<HTMLVideoElement>(YT_SELECTORS.watchVideoElement);
    const timestampSec = videoEl?.currentTime ?? 0;
    this.hooks.onLiveCaptionText(videoId, text, timestampSec);
  }
}
