import { YT_SELECTORS } from '../../selectors';
import { syncBlockedMaskSize } from './shorts-mask-renderer';
import {
  getActiveReelElement,
  getFirstActiveShortsReel,
  getViewportDominantReel,
  getVisibleOverlapPx,
  MAX_SYNC_MEDIA_PAUSES_PER_WINDOW,
  MEDIA_PAUSE_BURST_WINDOW_MS,
  PAUSE_CONTROL_COOLDOWN_MS,
  type TrackedShort,
} from './shorts-types';

export interface ShortsPlaybackGuardHooks {
  isActive: () => boolean;
  isAnyRuleExecutionEnabled: () => boolean;
  getActiveBlockedShort: () => TrackedShort | null;
  wasReelTrackedAsAd: (reel: HTMLElement) => boolean;
  markAdReelLeft: (reel: HTMLElement) => void;
  onPlayerControl?: (action: 'pause' | 'play') => void;
}

export function findShortsVideos(reelEl?: HTMLElement): HTMLVideoElement[] {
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
      '#shorts-player video, ytd-shorts video.html5-main-video, ytd-reel-video-renderer[is-active] video, ytd-reel-video-renderer-cow video, ytd-reel-video-ad-renderer video'
    )
  );
  return [...seen];
}

export function playShortsVideos(reelEl: HTMLElement): void {
  const videos = findShortsVideos(reelEl);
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
}

export class ShortsPlaybackGuard {
  private readonly hooks: ShortsPlaybackGuardHooks;
  private readonly mutedVideos = new Map<HTMLVideoElement, boolean>();
  private readonly hiddenPlayerEls = new Set<HTMLElement>();
  private pauseGuardTimer: number | null = null;
  private lastPauseControlAt = 0;
  private mediaPauseBurstCount = 0;
  private mediaPauseBurstWindowStart = 0;
  private lockedBlockedReel: HTMLElement | null = null;

  constructor(hooks: ShortsPlaybackGuardHooks) {
    this.hooks = hooks;
  }

  public getLockedBlockedReel(): HTMLElement | null {
    return this.lockedBlockedReel;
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
          getVisibleOverlapPx(hostReel).visible > 0
        ) {
          if (el.classList.contains('ytai-shorts-player-hidden')) {
            el.classList.remove('ytai-shorts-player-hidden');
          }
          this.hiddenPlayerEls.delete(el);
          continue;
        }
        if (!el.classList.contains('ytai-shorts-player-hidden')) {
          el.classList.add('ytai-shorts-player-hidden');
        }
        this.hiddenPlayerEls.add(el);
      }
    } else {
      for (const el of this.hiddenPlayerEls) {
        if (el.classList.contains('ytai-shorts-player-hidden')) {
          el.classList.remove('ytai-shorts-player-hidden');
        }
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
    const activeReel = getActiveReelElement() ?? undefined;
    if (activeReel?.getAttribute('data-ytai-masked') === 'true') return;
    // If `#shorts-player` is still physically inside a different masked reel mid-scroll (e.g.
    // while scrolling off a hidden Sponsored Short), do not call play() on the outgoing ad player.
    const sharedPlayer = document.querySelector<HTMLElement>('#shorts-player');
    const playerHostReel = sharedPlayer?.closest<HTMLElement>(YT_SELECTORS.shortsRenderer) ?? null;
    if (
      playerHostReel &&
      playerHostReel !== activeReel &&
      playerHostReel.getAttribute('data-ytai-masked') === 'true'
    ) {
      return;
    }
    const videos = findShortsVideos(activeReel);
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
    this.hooks.onPlayerControl?.('play');
  }

  public releasePlaybackLock(resumeIfUnlocked = false): void {
    const prevLockedReel = this.lockedBlockedReel;
    const wasLocked =
      prevLockedReel !== null ||
      this.pauseGuardTimer !== null ||
      this.mutedVideos.size > 0 ||
      this.hiddenPlayerEls.size > 0;
    if (prevLockedReel && this.hooks.wasReelTrackedAsAd(prevLockedReel)) {
      this.hooks.markAdReelLeft(prevLockedReel);
    }
    this.lockedBlockedReel = null;
    this.lastPauseControlAt = 0;
    this.mediaPauseBurstCount = 0;
    this.mediaPauseBurstWindowStart = 0;
    this.stopPauseGuardTimer();
    this.restoreMutedVideos();
    this.setSharedPlayerHidden(false);
    // If WE were actively holding #shorts-player paused for a previous blocked Short and the user
    // just scrolled onto an unblocked Short, resume playback immediately so it plays normally!
    if (
      resumeIfUnlocked &&
      wasLocked &&
      this.hooks.isActive() &&
      this.hooks.isAnyRuleExecutionEnabled()
    ) {
      this.resumeUnblockedPlayback();
    }
  }

  private ensurePauseGuardTimer(): void {
    if (this.pauseGuardTimer !== null) return;
    this.pauseGuardTimer = window.setInterval(() => {
      if (!this.hooks.isActive()) {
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

  private isLockedBlockedReelStillCurrent(targetReel: HTMLElement | null): boolean {
    const locked = this.lockedBlockedReel;
    if (!locked || !locked.isConnected || locked.getAttribute('data-ytai-masked') !== 'true') {
      return false;
    }
    if (targetReel && targetReel !== locked) {
      return false;
    }
    const activeReel = getFirstActiveShortsReel();
    if (activeReel && activeReel !== locked) {
      return false;
    }
    const sharedPlayer = document.querySelector<HTMLElement>('#shorts-player');
    const playerHostReel = sharedPlayer?.closest<HTMLElement>(YT_SELECTORS.shortsRenderer) ?? null;
    if (playerHostReel && playerHostReel !== locked) {
      if (!activeReel) {
        return false;
      }
      const hostOverlap = getVisibleOverlapPx(playerHostReel);
      const lockedOverlap = getVisibleOverlapPx(locked);
      if (
        hostOverlap.visible > 0 &&
        (lockedOverlap.height < 200 || hostOverlap.visible >= lockedOverlap.visible)
      ) {
        return false;
      }
    }
    const dominant = getViewportDominantReel();
    if (dominant && dominant.reel !== locked) {
      const lockedOverlap = getVisibleOverlapPx(locked);
      if (lockedOverlap.height < 200 || dominant.visible > lockedOverlap.visible) {
        return false;
      }
    }
    if (!activeReel && !playerHostReel && !dominant) {
      return false;
    }
    return true;
  }

  public enforcePausedOnBlockedActive(
    alreadyPausedVideo?: HTMLVideoElement,
    precomputedBlocked?: TrackedShort
  ): void {
    if (document.documentElement.getAttribute('data-ytai-shorts-stepping') === 'true') {
      return;
    }
    const activeBlocked = precomputedBlocked ?? this.hooks.getActiveBlockedShort();
    if (!activeBlocked) {
      this.releasePlaybackLock(true);
      return;
    }

    const isNewBlockedReel = this.lockedBlockedReel !== activeBlocked.element;
    this.lockedBlockedReel = activeBlocked.element;
    this.setSharedPlayerHidden(true, activeBlocked.element);
    if (
      isNewBlockedReel ||
      !activeBlocked.element.querySelector(
        ':scope > [data-ytai-role="mask-overlay"][data-ytai-positioned="true"]'
      )
    ) {
      syncBlockedMaskSize(activeBlocked.element);
    }
    const videos = findShortsVideos(activeBlocked.element);
    let pausedAnyVideo = Boolean(alreadyPausedVideo);
    for (const video of videos) {
      if (video === alreadyPausedVideo) {
        continue;
      }
      const videoReel = video.closest<HTMLElement>(YT_SELECTORS.shortsRenderer);
      if (
        videoReel &&
        videoReel !== activeBlocked.element &&
        videoReel.getAttribute('data-ytai-masked') !== 'true' &&
        getVisibleOverlapPx(videoReel).visible > 0
      ) {
        continue;
      }
      if (!video.paused) {
        pausedAnyVideo = true;
      }
      this.muteAndPauseVideo(video);
    }
    const sharedPlayer = document.querySelector<HTMLElement>('#shorts-player');
    const playerStillPlaying = Boolean(sharedPlayer?.classList.contains('playing-mode'));
    const now = Date.now();
    if (
      isNewBlockedReel ||
      ((pausedAnyVideo || videos.length === 0 || playerStillPlaying) &&
        now - this.lastPauseControlAt >= PAUSE_CONTROL_COOLDOWN_MS)
    ) {
      this.lastPauseControlAt = now;
      this.hooks.onPlayerControl?.('pause');
    }
    this.ensurePauseGuardTimer();
  }

  public readonly handleGlobalMediaEvent = (event: Event): void => {
    if (!this.hooks.isActive() || !this.hooks.isAnyRuleExecutionEnabled()) return;
    const now = Date.now();
    const target = event.target;
    if (
      this.mediaPauseBurstCount >= MAX_SYNC_MEDIA_PAUSES_PER_WINDOW &&
      now - this.mediaPauseBurstWindowStart < MEDIA_PAUSE_BURST_WINDOW_MS
    ) {
      const targetReel =
        target instanceof HTMLVideoElement
          ? target.closest<HTMLElement>(YT_SELECTORS.shortsRenderer)
          : null;
      if (this.isLockedBlockedReelStillCurrent(targetReel)) {
        if (target instanceof HTMLVideoElement) {
          if (!this.mutedVideos.has(target)) {
            this.mutedVideos.set(target, target.muted);
          }
          if (!target.muted) {
            target.muted = true;
          }
        }
        this.ensurePauseGuardTimer();
        return;
      }
    }
    const blocked = this.hooks.getActiveBlockedShort();
    if (!blocked) {
      this.releasePlaybackLock(true);
      return;
    }
    if (now - this.mediaPauseBurstWindowStart >= MEDIA_PAUSE_BURST_WINDOW_MS) {
      this.mediaPauseBurstWindowStart = now;
      this.mediaPauseBurstCount = 0;
    }
    if (target instanceof HTMLVideoElement) {
      const targetReel = target.closest<HTMLElement>(YT_SELECTORS.shortsRenderer);
      if (!targetReel || targetReel === blocked.element) {
        if (!this.mutedVideos.has(target)) {
          this.mutedVideos.set(target, target.muted);
        }
        if (!target.muted) {
          target.muted = true;
        }
        // Circuit-breaker: if YouTube's ad player synchronously re-fires play/playing in a tight
        // tug-of-war on pause(), keep the video muted & hidden and defer the next pause to the
        // 150ms pauseGuardTimer so we can never lock up the tab in a synchronous event loop.
        if (this.mediaPauseBurstCount >= MAX_SYNC_MEDIA_PAUSES_PER_WINDOW) {
          this.ensurePauseGuardTimer();
          return;
        }
        this.mediaPauseBurstCount++;
        this.muteAndPauseVideo(target);
        this.enforcePausedOnBlockedActive(target, blocked);
        return;
      }
    }
    if (this.mediaPauseBurstCount >= MAX_SYNC_MEDIA_PAUSES_PER_WINDOW) {
      this.ensurePauseGuardTimer();
      return;
    }
    this.mediaPauseBurstCount++;
    this.enforcePausedOnBlockedActive(undefined, blocked);
  };
}
