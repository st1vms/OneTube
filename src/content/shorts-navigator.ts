const VALID_YT_VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const THUMB_ID_RE = /\/(?:vi(?:_webp)?|an_webp)\/([a-zA-Z0-9_-]{11})\//;

export interface ShortsNavDeps {
  syncReelAttributes: () => void;
  readPolymerVideoId: (reel: HTMLElement) => string | undefined;
  onDone: (videoId: string, found: boolean) => void;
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

export function resolveMountedReelVideoId(
  reel: HTMLElement,
  readPolymerVideoId?: (reel: HTMLElement) => string | undefined
): string | null {
  const nativeId = reel.getAttribute('data-video-id') || reel.getAttribute('id');
  if (nativeId && VALID_YT_VIDEO_ID_RE.test(nativeId)) return nativeId;

  const thumbImg = reel.querySelector<HTMLImageElement>(
    '.reel-video-in-sequence-thumbnail img[src*="i.ytimg.com"]'
  );
  if (thumbImg) {
    const m = THUMB_ID_RE.exec(thumbImg.currentSrc || thumbImg.src);
    if (m) return m[1];
  }

  const thumbBg = reel.querySelector<HTMLElement>(
    '.reel-video-in-sequence-thumbnail[style*="i.ytimg.com/vi"], .reel-video-in-sequence-thumbnail [style*="i.ytimg.com/vi"]'
  );
  if (thumbBg) {
    const m = THUMB_ID_RE.exec(thumbBg.getAttribute('style') ?? '');
    if (m) return m[1];
  }

  const polymerVid = readPolymerVideoId?.(reel);
  if (polymerVid && VALID_YT_VIDEO_ID_RE.test(polymerVid)) return polymerVid;

  const attrCandidates = [
    reel.getAttribute('data-ytai-reel-vid'),
    reel.getAttribute('data-ytai-short-id'),
  ];
  for (const cand of attrCandidates) {
    if (cand && VALID_YT_VIDEO_ID_RE.test(cand)) return cand;
  }
  return null;
}

export function getOrderedShortsReels(): HTMLElement[] {
  const allReels = [...document.querySelectorAll<HTMLElement>('ytd-reel-video-renderer')];
  const visibleReels = allReels.filter(
    (r) => !r.hasAttribute('hidden') && r.getBoundingClientRect().height > 0
  );
  return visibleReels.length > 0 ? visibleReels : allReels;
}

export function findMountedShortReel(
  videoId: string,
  readPolymerVideoId?: (reel: HTMLElement) => string | undefined
): HTMLElement | null {
  const reels = document.querySelectorAll<HTMLElement>('ytd-reel-video-renderer');
  for (const reel of reels) {
    if (resolveMountedReelVideoId(reel, readPolymerVideoId) === videoId) {
      return reel;
    }
  }
  return null;
}

export function findShortsScrollContainer(reel?: HTMLElement | null): HTMLElement | null {
  let cur: HTMLElement | null = reel?.parentElement ?? null;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    try {
      const style = window.getComputedStyle(cur);
      if (
        (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
        cur.scrollHeight > cur.clientHeight + 20
      ) {
        return cur;
      }
    } catch {
      // Ignore style read errors
    }
    cur = cur.parentElement;
  }
  const byId = document.getElementById('shorts-container');
  if (byId && byId.scrollHeight > byId.clientHeight + 20) {
    return byId;
  }
  return byId;
}

export function getReelSnapSlot(reel: HTMLElement): HTMLElement {
  return reel.closest<HTMLElement>('.reel-video-in-sequence-new, .reel-video-in-sequence') ?? reel;
}

export interface DominantReelInfo {
  reel: HTMLElement;
  index: number;
  visiblePx: number;
  overlapRatio: number;
  centerDeltaPx: number;
  containerHeight: number;
}

export function getDominantReelInContainer(
  reels: HTMLElement[],
  container: HTMLElement | null
): DominantReelInfo | null {
  if (reels.length === 0) return null;
  const cRect = container?.getBoundingClientRect();
  const useContainer = Boolean(cRect && cRect.height > 0);
  const topBound = useContainer ? cRect!.top : 0;
  const bottomBound = useContainer
    ? cRect!.bottom
    : window.innerHeight || document.documentElement.clientHeight || 0;
  const containerHeight = bottomBound - topBound;
  if (containerHeight <= 0) return null;
  const containerCenter = (topBound + bottomBound) / 2;

  let best: DominantReelInfo | null = null;
  for (let i = 0; i < reels.length; i++) {
    const reel = reels[i];
    const slot = getReelSnapSlot(reel);
    const sRect = slot.getBoundingClientRect().height > 0
      ? slot.getBoundingClientRect()
      : reel.getBoundingClientRect();
    if (sRect.height <= 0) continue;
    const visiblePx = Math.max(0, Math.min(bottomBound, sRect.bottom) - Math.max(topBound, sRect.top));
    if (visiblePx <= 0) continue;
    const denom = Math.min(sRect.height, containerHeight);
    const overlapRatio = denom > 0 ? visiblePx / denom : 0;
    const centerDeltaPx = Math.abs(sRect.top + sRect.height / 2 - containerCenter);
    if (!best || visiblePx > best.visiblePx) {
      best = {
        reel,
        index: i,
        visiblePx,
        overlapRatio,
        centerDeltaPx,
        containerHeight,
      };
    }
  }
  return best;
}

export function isReelDominantOrSnapped(
  reel: HTMLElement,
  reels: HTMLElement[],
  container: HTMLElement | null
): boolean {
  if (reel.hasAttribute('is-active')) return true;
  const dominant = getDominantReelInContainer(reels, container);
  if (!dominant || dominant.reel !== reel) return false;
  return (
    dominant.overlapRatio >= 0.55 ||
    dominant.centerDeltaPx <= Math.max(60, dominant.containerHeight * 0.2)
  );
}

export function scrollReelIntoView(
  reel: HTMLElement,
  behavior: ScrollBehavior | 'instant'
): boolean {
  const slot = getReelSnapSlot(reel);
  const container = findShortsScrollContainer(slot);
  if (container && container.scrollHeight > container.clientHeight + 20) {
    const cRect = container.getBoundingClientRect();
    const sRect = slot.getBoundingClientRect().height > 0
      ? slot.getBoundingClientRect()
      : reel.getBoundingClientRect();
    if (sRect.height > 0 && cRect.height > 0) {
      // Align slot cleanly inside `#shorts-container` (centered when shorter than viewport)
      // so CSS scroll-snap locks onto this exact Short instead of snapping back to a neighbor.
      const centerOffset = Math.max(0, (cRect.height - sRect.height) / 2);
      const targetTop = Math.max(
        0,
        Math.round(container.scrollTop + (sRect.top - cRect.top) - centerOffset)
      );
      try {
        container.scrollTo({ top: targetTop, behavior: behavior as ScrollBehavior });
      } catch {
        container.scrollTop = targetTop;
      }
      return true;
    }
  }
  try {
    slot.scrollIntoView({ behavior: behavior as ScrollBehavior, block: 'center' });
    return true;
  } catch {
    slot.scrollIntoView();
    return true;
  }
}

export function clickNativeShortsNavButton(direction: 'prev' | 'next'): boolean {
  const selectors =
    direction === 'prev'
      ? [
          '#navigation-button-up button',
          '#navigation-button-up yt-button-shape button',
          'ytd-shorts .navigation-button-up button',
        ]
      : [
          '#navigation-button-down button',
          '#navigation-button-down yt-button-shape button',
          'ytd-shorts .navigation-button-down button',
        ];
  for (const sel of selectors) {
    const btn = document.querySelector<HTMLButtonElement>(sel);
    if (!btn || btn.disabled || btn.getAttribute('aria-disabled') === 'true') continue;
    const rect = btn.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    btn.click();
    return true;
  }
  return false;
}

export function advanceOneShortInFeed(direction: 'prev' | 'next'): boolean {
  // 1. Prefer YouTube's own visible Next/Previous Shorts navigation button (preserves native reel state)
  if (clickNativeShortsNavButton(direction)) {
    return true;
  }

  // 2. Scroll `#shorts-container` directly to the immediately adjacent reel slot (never overshooting!)
  const reels = getOrderedShortsReels();
  const container = findShortsScrollContainer(reels[0] ?? null);
  const dominant = getDominantReelInContainer(reels, container);
  const activeIdx = reels.findIndex((r) => r.hasAttribute('is-active'));
  const curIdx = dominant ? dominant.index : activeIdx;
  if (curIdx !== -1) {
    const nextIdx = curIdx + (direction === 'next' ? 1 : -1);
    if (nextIdx >= 0 && nextIdx < reels.length) {
      return scrollReelIntoView(reels[nextIdx], 'instant');
    }
  }

  // 3. Mutually exclusive fallback: EITHER scroll container by one viewport height OR dispatch Arrow key
  //    (never both in the same step, which previously triggered a double scroll!).
  if (container && container.scrollHeight > container.clientHeight + 20) {
    const delta = (direction === 'next' ? 1 : -1) * Math.max(container.clientHeight, 600);
    try {
      container.scrollBy({ top: delta, behavior: 'instant' as ScrollBehavior });
    } catch {
      container.scrollTop += delta;
    }
    return true;
  }
  const keyTarget = document.querySelector('ytd-shorts') ?? document.body;
  try {
    keyTarget.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: direction === 'next' ? 'ArrowDown' : 'ArrowUp',
        code: direction === 'next' ? 'ArrowDown' : 'ArrowUp',
        keyCode: direction === 'next' ? 40 : 38,
        which: direction === 'next' ? 40 : 38,
        bubbles: true,
        cancelable: true,
      })
    );
  } catch {
    // Ignore key dispatch errors
  }
  return true;
}

/**
 * Navigates to a highlighted Short strictly INSIDE YouTube's existing `#shorts-container` reel list
 * without ever firing `yt-navigate` or `window.location.assign`, and strictly enforces single-hop
 * scroll-settle + hydration gating so Next/Prev never double-scrolls past a highlighted Short.
 */
export class ShortsFeedNavigator {
  private readonly deps: ShortsNavDeps;
  private activeSession: ActiveStepSession | null = null;

  constructor(deps: ShortsNavDeps) {
    this.deps = deps;
  }

  public stop(notifyFound?: boolean): void {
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
        const hostReel = video.closest<HTMLElement>('ytd-reel-video-renderer');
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
  }

  public navigateTo(videoId: string, direction: 'prev' | 'next' = 'next'): void {
    if (!VALID_YT_VIDEO_ID_RE.test(videoId)) return;
    this.stop();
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
      this.stop(false);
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

    const MAX_STEP_HOPS = 30;
    const SCROLL_QUIET_MS = 240;
    const START_WAIT_MS = 500;
    const HYDRATION_WAIT_MS = 450;

    let hops = 0;
    let triedAdjacentNative = false;
    let triedDirectScroll = false;
    let inFlight: InFlightNavAction | null = null;
    let lastProgressKey = '';
    let stagnantCount = 0;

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
        this.stop(false);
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

      const mounted = findMountedShortReel(videoId, this.deps.readPolymerVideoId);
      if (mounted && isReelDominantOrSnapped(mounted, reels, container)) {
        this.stop(true);
        return;
      }

      // 1. Strictly wait for any in-flight scroll / single-hop click to finish scrolling AND
      //    hydrate the newly landed reel BEFORE ever issuing another scroll or click!
      if (inFlight) {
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
          scrollDeltaSinceLast > 4 ||
          (sawScrollEventAfterDispatch &&
            !endedAfterLastScroll &&
            now - lastScrollEventAt < SCROLL_QUIET_MS);

        if (stillScrolling) {
          inFlight.settledAt = null;
          scheduleNext(120);
          return;
        }

        // Wait for YouTube's click handler / smooth scroll to kick off before assuming it stalled
        if (!inFlight.sawMove && now - inFlight.dispatchedAt < START_WAIT_MS) {
          scheduleNext(120);
          return;
        }

        if (inFlight.sawMove) {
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
          if (inFlight.type === 'single_hop' && !idChanged && now - inFlight.settledAt < HYDRATION_WAIT_MS) {
            scheduleNext(100);
            return;
          }
        }

        // Previous action completed and landed on a non-target reel (or stalled without moving)
        inFlight = null;
      }

      // 2. Target Short IS mounted in DOM — move directly onto it cleanly
      if (mounted) {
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

        // 2C. Direct scroll failed to bring `mounted` into view — fall back to gated 1-reel stepping
        if (hops >= MAX_STEP_HOPS) {
          this.stop(false);
          return;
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
        advanceOneShortInFeed(stepDir);
        scheduleNext(160);
        return;
      }

      // 3. Target Short is not hydrated in DOM yet — step 1 reel at a time, waiting for scroll
      //    settle + hydration after EVERY hop so we never double-scroll past the target!
      if (hops >= MAX_STEP_HOPS) {
        this.stop(false);
        return;
      }

      const progressKey = `${curIdx}:${currentId ?? ''}:${currentScrollTop ?? 0}:${reels.length}`;
      if (hops > 0 && progressKey === lastProgressKey) {
        stagnantCount++;
        if (stagnantCount >= 4) {
          this.stop(false);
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
