import type { VideoCardInput, VideoEvaluationResult } from '../../shared/types';
import { mountMaskOnCard, removeMaskFromCard } from '../renderers/mask-overlay';
import { extractPreloadedShortInput, YT_SELECTORS } from '../selectors';

interface TrackedShort {
  videoId: string;
  element: HTMLElement;
  input: VideoCardInput;
  lastEvaluatedHash: string;
  blockedResult?: VideoEvaluationResult;
}

/**
 * Evaluates ONLY preloaded, not-yet-visible YouTube Shorts (`ytd-reel-video-renderer:not([is-active])`)
 * so that blocked Shorts are already paused behind a masked overlay with Reveal/Continue
 * by the time the user scrolls into them.
 */
export class PreloadedShortsScanner {
  private readonly onRequestEvaluate: (videos: VideoCardInput[]) => void;
  private readonly trackedByVideoId = new Map<string, TrackedShort>();
  private readonly ignoredVisibleIds = new Set<string>();
  private readonly revealedIds = new Set<string>();

  private mutationObserver: MutationObserver | null = null;
  private scanTimer: number | null = null;
  private active = false;
  private ruleSetHash = '';
  private masterEnabled = true;

  constructor(onRequestEvaluate: (videos: VideoCardInput[]) => void) {
    this.onRequestEvaluate = onRequestEvaluate;
  }

  public start(ruleSetHash: string, masterEnabled: boolean): void {
    this.stop();
    this.active = true;
    this.ruleSetHash = ruleSetHash;
    this.masterEnabled = masterEnabled;

    this.mutationObserver = new MutationObserver(() => {
      this.enforcePausedOnBlockedActive();
      this.scheduleScan();
    });
    this.mutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['is-active'],
    });

    this.scanNow();
  }

  public stop(): void {
    this.active = false;
    if (this.scanTimer !== null) {
      window.clearTimeout(this.scanTimer);
      this.scanTimer = null;
    }
    this.mutationObserver?.disconnect();
    this.mutationObserver = null;
    for (const rec of this.trackedByVideoId.values()) {
      removeMaskFromCard(rec.element);
    }
    this.trackedByVideoId.clear();
    this.ignoredVisibleIds.clear();
    this.revealedIds.clear();
  }

  public onRulesOrSettingsUpdated(ruleSetHash: string, masterEnabled: boolean): void {
    this.ruleSetHash = ruleSetHash;
    this.masterEnabled = masterEnabled;
    if (!this.active) return;

    if (!masterEnabled) {
      for (const rec of this.trackedByVideoId.values()) {
        removeMaskFromCard(rec.element);
      }
      return;
    }

    const batch: VideoCardInput[] = [];
    for (const rec of this.trackedByVideoId.values()) {
      if (!rec.element.isConnected) continue;
      // Only re-evaluate items that are still not visible
      if (rec.element.hasAttribute('is-active')) continue;
      rec.lastEvaluatedHash = '';
      batch.push(rec.input);
    }
    if (batch.length > 0) {
      this.onRequestEvaluate(batch);
    }
  }

  public applyEvaluationResult(result: VideoEvaluationResult): void {
    if (!this.active || result.surface !== 'shorts' || !this.masterEnabled) return;
    if (this.ruleSetHash && result.ruleSetHash && result.ruleSetHash !== this.ruleSetHash) return;

    const rec = this.trackedByVideoId.get(result.videoId);
    if (!rec || !rec.element.isConnected) return;
    if (this.ignoredVisibleIds.has(result.videoId)) return;

    rec.lastEvaluatedHash = result.ruleSetHash;

    if (result.topFilter && !this.revealedIds.has(result.videoId)) {
      rec.blockedResult = result;
      const allFilters = result.allMatches.filter((m) => m.ruleType === 'filter');
      mountMaskOnCard(rec.element, {
        match: result.topFilter,
        allFilterMatches: allFilters.length > 0 ? allFilters : [result.topFilter],
        variant: 'shorts',
        buttonLabel: 'Reveal / Continue',
        onReveal: () => {
          this.revealedIds.add(result.videoId);
          rec.blockedResult = undefined;
          removeMaskFromCard(rec.element);
          const video = rec.element.querySelector<HTMLVideoElement>('video');
          if (video) {
            void video.play().catch(() => {});
          }
        },
      });
      this.attachPauseGuard(rec);
      this.enforcePausedOnBlockedActive();
    } else {
      rec.blockedResult = undefined;
      removeMaskFromCard(rec.element);
    }
  }

  private attachPauseGuard(rec: TrackedShort): void {
    const video = rec.element.querySelector<HTMLVideoElement>('video');
    if (!video || video.dataset.ytaiGuardAttached === 'true') return;
    video.dataset.ytaiGuardAttached = 'true';
    video.addEventListener('play', () => {
      if (rec.blockedResult && !this.revealedIds.has(rec.videoId)) {
        video.pause();
      }
    });
  }

  private enforcePausedOnBlockedActive(): void {
    for (const rec of this.trackedByVideoId.values()) {
      if (!rec.blockedResult || this.revealedIds.has(rec.videoId)) continue;
      if (rec.element.hasAttribute('is-active')) {
        const video = rec.element.querySelector<HTMLVideoElement>('video');
        if (video && !video.paused) {
          video.pause();
        }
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

  public scanNow(): void {
    if (!this.active || !this.masterEnabled) return;

    const reels = document.querySelectorAll<HTMLElement>(YT_SELECTORS.shortsRenderer);
    const toEvaluate: VideoCardInput[] = [];

    for (const reel of reels) {
      const input = extractPreloadedShortInput(reel);
      if (!input) continue;

      const isCurrentlyActive = reel.hasAttribute('is-active');

      // Per spec 4.2: ONLY evaluate preloaded, NOT-YET-VISIBLE Shorts.
      // If a Short is already visible and was never pre-tracked before becoming active, skip it.
      if (isCurrentlyActive) {
        if (!this.trackedByVideoId.has(input.videoId)) {
          this.ignoredVisibleIds.add(input.videoId);
        }
        continue;
      }

      if (this.ignoredVisibleIds.has(input.videoId)) continue;

      const existing = this.trackedByVideoId.get(input.videoId);
      if (existing) {
        existing.element = reel;
        existing.input = input;
        if (existing.lastEvaluatedHash === this.ruleSetHash) {
          continue;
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
  }
}
