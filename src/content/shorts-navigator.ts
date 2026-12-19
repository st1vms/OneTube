import {
  advanceOneShortInFeed,
  clickNativeShortsNavButton,
  findEnabledNativeShortsNavButton,
  findMountedShortReel,
  findShortsScrollContainer,
  getDominantReelInContainer,
  getOrderedShortsReels,
  getReelSnapSlot,
  isReelDominantOrSnapped,
  resolveMountedReelVideoId,
  scrollReelIntoView,
  SHORTS_RENDERER_SELECTOR,
  VALID_YT_VIDEO_ID_RE,
  type DominantReelInfo,
} from './shorts-reel-dom';

export {
  advanceOneShortInFeed,
  clickNativeShortsNavButton,
  findEnabledNativeShortsNavButton,
  findMountedShortReel,
  findShortsScrollContainer,
  getDominantReelInContainer,
  getOrderedShortsReels,
  getReelSnapSlot,
  isReelDominantOrSnapped,
  resolveMountedReelVideoId,
  scrollReelIntoView,
  type DominantReelInfo,
};

export interface ShortsNavigateOptions {
  expectedHops?: number;
  beyondTargetIds?: string[];
}

export interface ShortsNavDeps {
  syncReelAttributes: () => void;
  readPolymerVideoId: (reel: HTMLElement) => string | undefined;
  onDone: (videoId: string, found: boolean) => void;
  /**
   * Direct `/shorts/<videoId>` navigation fallback invoked ONLY when the target Short is no
   * longer reachable via scrolling inside `#shorts-container` (e.g. YouTube evicted an earlier
   * reel from the top of the virtualized feed). Never called on user interruption.
   */
  openShortLink?: (videoId: string) => void;
}

interface ActiveStepSession {
  targetVideoId: string;
  timer: number | null;
  savedMuteStates: Map<HTMLVideoElement, boolean>;
  cleanupListeners: () => void;
}

interface InFlightNavAction {
  type: 'direct_scroll' | 'single_hop';
  fromReel: HTMLElement | null;
  fromId: string | null;
  startScrollTop: number | null;
  lastCheckedScrollTop: number | null;
  dispatchedAt: number;
  sawMove: boolean;
  settledAt: number | null;
}

/**
 * Navigates to a highlighted Short inside YouTube's existing `#shorts-container` reel list
 * with single-hop scroll-settle + hydration gating so Next/Prev never double-scrolls past a
 * highlighted Short, and falls back to opening the direct `/shorts/<videoId>` link only when
 * YouTube has evicted the Short from the scrollable feed so it is no longer reachable by scroll.
 */
type ShortsNavStopReason = 'found' | 'unreachable' | 'interrupted' | 'superseded' | 'left_shorts';

export class ShortsFeedNavigator {
  private readonly deps: ShortsNavDeps;
  private activeSession: ActiveStepSession | null = null;

  constructor(deps: ShortsNavDeps) {
    this.deps = deps;
  }

  public stop(notifyFound?: boolean): void {
    this.finishSession(notifyFound ? 'found' : 'interrupted', notifyFound);
  }

  private finishSession(reason: ShortsNavStopReason, notifyFound?: boolean): void {
    const session = this.activeSession;
    if (!session) return;
    this.activeSession = null;
    document.documentElement.removeAttribute('data-ytai-shorts-stepping');
    if (session.timer !== null) {
      window.clearTimeout(session.timer);
      session.timer = null;
    }
    session.cleanupListeners();
    for (const [video, prevMuted] of session.savedMuteStates) {
      try {
        const hostReel = video.closest<HTMLElement>(SHORTS_RENDERER_SELECTOR);
        if (hostReel?.getAttribute('data-ytai-masked') === 'true') continue;
        video.muted = prevMuted;
      } catch {
        // Ignore detached video element
      }
    }
    session.savedMuteStates.clear();
    if (typeof notifyFound === 'boolean') {
      this.deps.onDone(session.targetVideoId, notifyFound);
    }
    if (reason === 'unreachable' && VALID_YT_VIDEO_ID_RE.test(session.targetVideoId)) {
      this.deps.openShortLink?.(session.targetVideoId);
    }
  }

  public navigateTo(
    videoId: string,
    direction: 'prev' | 'next' = 'next',
    options?: ShortsNavigateOptions
  ): void {
    if (!VALID_YT_VIDEO_ID_RE.test(videoId)) return;
    this.finishSession('superseded');
    this.deps.syncReelAttributes();

    document.documentElement.setAttribute('data-ytai-shorts-stepping', 'true');
    const savedMuteStates = new Map<HTMLVideoElement, boolean>();
    let mutedForStepping = false;
    const ensureSteppingMuted = () => {
      if (mutedForStepping) return;
      mutedForStepping = true;
      const shortsVideos = document.querySelectorAll<HTMLVideoElement>(
        '#shorts-player video, ytd-shorts video.html5-main-video'
      );
      for (const v of shortsVideos) {
        savedMuteStates.set(v, v.muted);
        v.muted = true;
      }
    };

    const onUserInterrupt = (event: Event) => {
      if (!event.isTrusted) return;
      const target = event.target;
      if (target instanceof Element && target.closest('[data-ytai-role="shorts-highlight-queue"]')) {
        return;
      }
      this.finishSession('interrupted', false);
    };
    window.addEventListener('wheel', onUserInterrupt, { capture: true, passive: true });
    window.addEventListener('touchstart', onUserInterrupt, { capture: true, passive: true });
    window.addEventListener('keydown', onUserInterrupt, { capture: true });

    let boundScrollContainer: HTMLElement | null = null;
    let lastScrollEventAt = 0;
    let scrollEndFiredAt = 0;

    const onDocumentScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Element && target.closest('[data-ytai-role="shorts-highlight-queue"]')) {
        return;
      }
      lastScrollEventAt = Date.now();
    };
    const onContainerScrollEnd = () => {
      scrollEndFiredAt = Date.now();
      if (this.activeSession === session) {
        if (session.timer !== null) {
          window.clearTimeout(session.timer);
        }
        session.timer = window.setTimeout(stepTick, 60);
      }
    };
    document.addEventListener('scroll', onDocumentScroll, { capture: true, passive: true });
    const bindScrollContainer = (container: HTMLElement | null) => {
      if (container === boundScrollContainer) return;
      if (boundScrollContainer) {
        boundScrollContainer.removeEventListener('scrollend', onContainerScrollEnd);
      }
      boundScrollContainer = container;
      if (boundScrollContainer) {
        boundScrollContainer.addEventListener('scrollend', onContainerScrollEnd, { passive: true });
      }
    };

    const session: ActiveStepSession = {
      targetVideoId: videoId,
      timer: null,
      savedMuteStates,
      cleanupListeners: () => {
        window.removeEventListener('wheel', onUserInterrupt, true);
        window.removeEventListener('touchstart', onUserInterrupt, true);
        window.removeEventListener('keydown', onUserInterrupt, true);
        document.removeEventListener('scroll', onDocumentScroll, true);
        bindScrollContainer(null);
      },
    };
    this.activeSession = session;

    const DEFAULT_MAX_STEP_HOPS = 12;
    const expectedHops =
      typeof options?.expectedHops === 'number' &&
      Number.isFinite(options.expectedHops) &&
      options.expectedHops > 0
        ? Math.ceil(options.expectedHops)
        : null;
    const maxStepHops = expectedHops
      ? Math.min(20, Math.max(4, expectedHops + 4))
      : DEFAULT_MAX_STEP_HOPS;
    const beyondTargetSet = new Set(
      (options?.beyondTargetIds ?? []).filter((id) => VALID_YT_VIDEO_ID_RE.test(id) && id !== videoId)
    );
    const SCROLL_QUIET_MS = 240;
    const START_WAIT_MS = 500;
    const HYDRATION_WAIT_MS = 550;
    const MAX_IN_FLIGHT_MS = 1800;
    const MAX_SESSION_MS = 12000;
    const sessionStartedAt = Date.now();

    let hops = 0;
    let mountedHops = 0;
    let triedAdjacentNative = false;
    let triedDirectScroll = false;
    let inFlight: InFlightNavAction | null = null;
    let lastProgressKey = '';
    let stagnantCount = 0;
    let lastMountedProgressKey = '';
    let mountedStagnantCount = 0;
    let lastMountedStepDir: 'prev' | 'next' | null = null;
    let mountedReversals = 0;
    let beyondTargetSeenAt: number | null = null;

    const scheduleNext = (delayMs: number) => {
      if (this.activeSession !== session) return;
      if (session.timer !== null) {
        window.clearTimeout(session.timer);
      }
      session.timer = window.setTimeout(stepTick, delayMs);
    };

    const stepTick = () => {
      if (this.activeSession !== session) return;
      if (!window.location.pathname.startsWith('/shorts')) {
        this.finishSession('left_shorts', false);
        return;
      }

      const now = Date.now();
      this.deps.syncReelAttributes();
      const reels = getOrderedShortsReels();
      const activeIdx = reels.findIndex((r) => r.hasAttribute('is-active'));
      const activeReel = activeIdx !== -1 ? reels[activeIdx] : null;
      const activeId = activeReel
        ? resolveMountedReelVideoId(activeReel, this.deps.readPolymerVideoId)
        : null;
      const container = findShortsScrollContainer(activeReel ?? reels[0] ?? null);
      bindScrollContainer(container);

      const currentScrollTop = container ? Math.round(container.scrollTop) : null;
      const dominantInfo = getDominantReelInContainer(reels, container);
      const dominantReel = dominantInfo?.reel ?? null;
      const dominantId = dominantReel
        ? resolveMountedReelVideoId(dominantReel, this.deps.readPolymerVideoId)
        : null;
      const currentReel = dominantReel ?? activeReel;
      const currentId = dominantId ?? activeId;
      const curIdx = dominantInfo ? dominantInfo.index : activeIdx;

      // 0. Arrival check (active reel, viewport-dominant reel, or live URL matches target Short!)
      if (
        activeId === videoId ||
        dominantId === videoId ||
        window.location.pathname.includes(`/shorts/${videoId}`)
      ) {
        this.stop(true);
        return;
      }

      const mounted = findMountedShortReel(videoId, this.deps.readPolymerVideoId, reels);
      if (mounted && isReelDominantOrSnapped(mounted, reels, container)) {
        this.stop(true);
        return;
      }

      // Hard overall deadline: never allow an infinite scrolling loop under any condition!
      if (now - sessionStartedAt >= MAX_SESSION_MS) {
        this.finishSession('unreachable', false);
        return;
      }

      // 1. Strictly wait for any in-flight scroll / single-hop click to finish scrolling AND
      //    hydrate the newly landed reel BEFORE ever issuing another scroll or click!
      if (inFlight) {
        const elapsedInFlight = now - inFlight.dispatchedAt;
        const scrollDeltaFromStart =
          inFlight.startScrollTop !== null && currentScrollTop !== null
            ? Math.abs(currentScrollTop - inFlight.startScrollTop)
            : 0;
        const scrollDeltaSinceLast =
          inFlight.lastCheckedScrollTop !== null && currentScrollTop !== null
            ? Math.abs(currentScrollTop - inFlight.lastCheckedScrollTop)
            : 0;
        inFlight.lastCheckedScrollTop = currentScrollTop;

        const sawScrollEventAfterDispatch = lastScrollEventAt >= inFlight.dispatchedAt;
        const reelChanged = Boolean(currentReel && currentReel !== inFlight.fromReel);
        const idChanged = Boolean(currentId && currentId !== inFlight.fromId);
        if (scrollDeltaFromStart > 10 || sawScrollEventAfterDispatch || reelChanged || idChanged) {
          inFlight.sawMove = true;
        }

        const endedAfterLastScroll =
          scrollEndFiredAt >= inFlight.dispatchedAt && scrollEndFiredAt >= lastScrollEventAt;
        const stillScrolling =
          elapsedInFlight < MAX_IN_FLIGHT_MS &&
          (scrollDeltaSinceLast > 4 ||
            (sawScrollEventAfterDispatch &&
              !endedAfterLastScroll &&
              now - lastScrollEventAt < SCROLL_QUIET_MS));

        if (stillScrolling) {
          inFlight.settledAt = null;
          scheduleNext(120);
          return;
        }

        // Wait for YouTube's click handler / smooth scroll to kick off before assuming it stalled
        if (!inFlight.sawMove && elapsedInFlight < START_WAIT_MS) {
          scheduleNext(120);
          return;
        }

        if (inFlight.sawMove && elapsedInFlight < MAX_IN_FLIGHT_MS) {
          if (inFlight.settledAt === null) {
            inFlight.settledAt = now;
          }

          // If a direct scroll onto `mounted` actually moved the container, NEVER fall through to
          // `advanceOneShortInFeed` (clicking Next again would overshoot onto the Short after it!).
          if (inFlight.type === 'direct_scroll' && mounted) {
            if (now - inFlight.settledAt < HYDRATION_WAIT_MS) {
              scheduleNext(100);
              return;
            }
            if (dominantReel === mounted) {
              this.stop(true);
              return;
            }
          }

          // After a single-hop scroll settles onto a new reel, wait for YouTube to hydrate its
          // videoId/URL before deciding whether to step again so we never skip an unhydrated target!
          if (
            inFlight.type === 'single_hop' &&
            !idChanged &&
            now - inFlight.settledAt < HYDRATION_WAIT_MS
          ) {
            scheduleNext(100);
            return;
          }
        }

        // Previous action completed and landed on a non-target reel (or stalled without moving)
        inFlight = null;
      }

      // 2. Target Short IS mounted in visible DOM — move directly onto it cleanly
      if (mounted) {
        beyondTargetSeenAt = null;
        const mountedIdx = reels.indexOf(mounted);
        const reelDistance =
          mountedIdx !== -1 && curIdx !== -1 ? Math.abs(mountedIdx - curIdx) : 2;
        const stepDir: 'prev' | 'next' =
          mountedIdx !== -1 && curIdx !== -1
            ? mountedIdx > curIdx
              ? 'next'
              : 'prev'
            : direction;

        // 2A. Adjacent 1-reel hop: prefer a single native YouTube button click so YouTube owns
        //     the smooth transition, `[is-active]`, and player focus without fighting scroll-snap.
        if (reelDistance === 1 && !triedAdjacentNative) {
          triedAdjacentNative = true;
          if (clickNativeShortsNavButton(stepDir)) {
            inFlight = {
              type: 'single_hop',
              fromReel: currentReel,
              fromId: currentId,
              startScrollTop: currentScrollTop,
              lastCheckedScrollTop: currentScrollTop,
              dispatchedAt: now,
              sawMove: false,
              settledAt: null,
            };
            scheduleNext(160);
            return;
          }
        }

        // 2B. Direct scroll to mounted target (instant jump across 2+ reels, smooth for 1-reel fallback)
        if (!triedDirectScroll) {
          triedDirectScroll = true;
          if (reelDistance > 1) {
            ensureSteppingMuted();
          }
          scrollReelIntoView(mounted, reelDistance <= 1 ? 'smooth' : 'instant');
          inFlight = {
            type: 'direct_scroll',
            fromReel: currentReel,
            fromId: currentId,
            startScrollTop: currentScrollTop,
            lastCheckedScrollTop: currentScrollTop,
            dispatchedAt: now,
            sawMove: false,
            settledAt: null,
          };
          scheduleNext(reelDistance <= 1 ? 220 : 140);
          return;
        }

        // 2C. Direct scroll failed to bring `mounted` into view — fall back to bounded 1-reel stepping
        //     with strict oscillation and stagnation protection so we never ping-pong forever!
        if (lastMountedStepDir && lastMountedStepDir !== stepDir) {
          mountedReversals++;
          if (mountedReversals >= 2) {
            this.finishSession('unreachable', false);
            return;
          }
        }
        lastMountedStepDir = stepDir;

        const mountedProgressKey = `${curIdx}:${mountedIdx}:${currentScrollTop ?? 0}`;
        if (mountedHops > 0 && mountedProgressKey === lastMountedProgressKey) {
          mountedStagnantCount++;
          if (mountedStagnantCount >= 2) {
            this.finishSession('unreachable', false);
            return;
          }
        } else {
          lastMountedProgressKey = mountedProgressKey;
          mountedStagnantCount = 0;
        }

        if (mountedHops >= Math.min(maxStepHops, 6) || hops >= maxStepHops) {
          this.finishSession('unreachable', false);
          return;
        }
        mountedHops++;
        hops++;
        ensureSteppingMuted();
        inFlight = {
          type: 'single_hop',
          fromReel: currentReel,
          fromId: currentId,
          startScrollTop: currentScrollTop,
          lastCheckedScrollTop: currentScrollTop,
          dispatchedAt: now,
          sawMove: false,
          settledAt: null,
        };
        advanceOneShortInFeed(stepDir);
        scheduleNext(160);
        return;
      }

      // 3. Target Short is not hydrated in visible DOM yet.
      //    If we have ALREADY stepped onto a Short strictly BEYOND the target in the timeline
      //    (e.g. YouTube's soft-refresh dropped/reordered the target out of the live feed!),
      //    stop immediately after one brief hydration check instead of scrolling down forever!
      if (currentId && beyondTargetSet.has(currentId)) {
        if (beyondTargetSeenAt === null) {
          beyondTargetSeenAt = now;
          scheduleNext(260);
          return;
        }
        if (now - beyondTargetSeenAt >= 240) {
          this.finishSession('unreachable', false);
          return;
        }
        scheduleNext(120);
        return;
      }
      beyondTargetSeenAt = null;

      if (hops >= maxStepHops) {
        this.finishSession('unreachable', false);
        return;
      }

      const atTopBoundary =
        direction === 'prev' &&
        curIdx <= 0 &&
        (currentScrollTop === null || currentScrollTop <= 2) &&
        !findEnabledNativeShortsNavButton('prev');
      const atBottomBoundary =
        direction === 'next' &&
        Boolean(container) &&
        currentScrollTop !== null &&
        currentScrollTop + container!.clientHeight >= container!.scrollHeight - 4 &&
        curIdx >= reels.length - 1 &&
        !findEnabledNativeShortsNavButton('next');
      const progressKey = `${curIdx}:${currentId ?? ''}:${currentScrollTop ?? 0}:${reels.length}`;
      if (hops > 0 && progressKey === lastProgressKey) {
        stagnantCount++;
        const stagnantLimit = atTopBoundary ? 1 : atBottomBoundary ? 2 : 3;
        if (stagnantCount >= stagnantLimit) {
          this.finishSession('unreachable', false);
          return;
        }
      } else {
        lastProgressKey = progressKey;
        stagnantCount = 0;
      }

      hops++;
      ensureSteppingMuted();
      inFlight = {
        type: 'single_hop',
        fromReel: currentReel,
        fromId: currentId,
        startScrollTop: currentScrollTop,
        lastCheckedScrollTop: currentScrollTop,
        dispatchedAt: now,
        sawMove: false,
        settledAt: null,
      };
      advanceOneShortInFeed(direction);
      scheduleNext(160);
    };

    stepTick();
  }
}
