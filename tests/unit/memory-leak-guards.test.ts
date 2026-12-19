import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  setSwWatchCaptionsCache,
  swState,
  updateVideoMetaIndex,
  MAX_VIDEO_META_INDEX,
  MAX_WATCH_CAPTIONS_CACHE,
} from '../../src/background/sw/sw-state';
import {
  createMainWorldBridgeCaches,
  handleMainWorldBridgeMessage,
} from '../../src/content/isolated/main-world-bridge';
import { ShortsHighlightQueueController } from '../../src/content/renderers/shorts-highlight';
import { CardSurfaceScanner } from '../../src/content/scanners/feed-scanner';
import { PreloadedShortsScanner } from '../../src/content/scanners/shorts-scanner';
import { MAIN_WORLD_CHANNEL } from '../../src/shared/messages';
import type { VideoEvaluationResult } from '../../src/shared/types';

function makeHighlightResult(
  videoId: string,
  surface: VideoEvaluationResult['surface'],
  ruleSetHash = 'hash-mem'
): VideoEvaluationResult {
  const match = {
    ruleId: 'r-hl',
    ruleName: 'Robotics',
    ruleType: 'highlighter' as const,
    score: 0.92,
    modality: 'exact_text' as const,
    glowColor: '#22c55e',
  };
  return {
    videoId,
    surface,
    ruleSetHash,
    topFilter: null,
    topHighlighter: match,
    allMatches: [match],
    inferenceMs: 1,
    fromCache: false,
  };
}

describe('Memory leak guards across shelf relocation, Shorts, and caches', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    swState.watchCaptionsCache.clear();
    swState.videoMetaIndex.clear();
  });

  it('prunes relocated direct-child shelf cards and never re-injects zombies into #related #items on Watch navigation', () => {
    document.body.innerHTML = `
      <ytd-watch-flexy>
        <div id="secondary">
          <div id="related">
            <ytd-watch-next-secondary-results-renderer>
              <div id="items">
                <ytd-compact-video-renderer id="sb-1">
                  <a id="thumbnail" href="/watch?v=sideVid0001"><span id="video-title">Robotics Arm</span></a>
                  <ytd-channel-name><a href="/@robo">RoboLab</a></ytd-channel-name>
                </ytd-compact-video-renderer>
                <ytd-compact-video-renderer id="sb-2">
                  <a id="thumbnail" href="/watch?v=sideVid0002"><span id="video-title">Cooking Guide</span></a>
                  <ytd-channel-name><a href="/@cook">Kitchen</a></ytd-channel-name>
                </ytd-compact-video-renderer>
              </div>
            </ytd-watch-next-secondary-results-renderer>
          </div>
        </div>
      </ytd-watch-flexy>
    `;

    const itemsContainer = document.querySelector<HTMLElement>('#related #items')!;
    const scanner = new CardSurfaceScanner({
      surface: 'sidebar',
      cardSelector: '#related ytd-compact-video-renderer',
      scanRootResolver: () => document.querySelector('#related'),
      mountResolver: () => itemsContainer,
      onRequestEvaluate: () => {},
    });

    try {
      scanner.start('hash-sb', true, false);
      scanner.applyEvaluationResult(makeHighlightResult('sideVid0001', 'sidebar', 'hash-sb'));
      expect(document.querySelectorAll('#ytai-sidebar-highlight-shelf .ytai-shelf-card')).toHaveLength(1);

      // Simulate YouTube clearing #related #items when navigating to another Watch video
      for (const child of [...itemsContainer.childNodes]) {
        if ((child as HTMLElement).id === 'ytai-sidebar-highlight-shelf') continue;
        child.remove();
      }

      // Calling stop() on route transition must NOT re-append dead Video-A card back into #items
      scanner.stop();
      expect(document.getElementById('ytai-sidebar-highlight-shelf')).toBeNull();
      expect(itemsContainer.querySelectorAll('ytd-compact-video-renderer')).toHaveLength(0);
    } finally {
      scanner.stop();
    }
  });

  it('prunes relocated direct-child feed cards when #contents is wiped and replaced', () => {
    document.body.innerHTML = `
      <ytd-browse role="main">
        <ytd-rich-grid-renderer>
          <div id="contents">
            <ytd-rich-item-renderer id="f1">
              <a id="video-title-link" href="/watch?v=feedVid0001">Robotics Build 1</a>
              <ytd-channel-name><a href="/@robo">Robo</a></ytd-channel-name>
            </ytd-rich-item-renderer>
          </div>
        </ytd-rich-grid-renderer>
      </ytd-browse>
    `;

    const grid = document.querySelector<HTMLElement>('ytd-rich-grid-renderer')!;
    const contents = document.querySelector<HTMLElement>('ytd-rich-grid-renderer > #contents')!;
    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: 'ytd-rich-item-renderer',
      scanRootResolver: () => grid,
      mountResolver: () => ({ parent: grid, insertBefore: contents }),
      onRequestEvaluate: () => {},
    });

    try {
      scanner.start('hash-fd', true, false);
      scanner.applyEvaluationResult(makeHighlightResult('feedVid0001', 'feed', 'hash-fd'));
      expect(document.querySelectorAll('#ytai-feed-highlight-shelf .ytai-shelf-card')).toHaveLength(1);

      // YouTube replaces #contents children with a new feed batch (removing old <!-- ytai-slot -->)
      contents.replaceChildren();
      const nextCard = document.createElement('ytd-rich-item-renderer');
      nextCard.innerHTML =
        '<a id="video-title-link" href="/watch?v=feedVid0002">Robotics Build 2</a><ytd-channel-name><a href="/@robo">Robo</a></ytd-channel-name>';
      contents.appendChild(nextCard);

      scanner.scanNow();
      expect(document.getElementById('ytai-feed-highlight-shelf')).toBeNull();

      scanner.applyEvaluationResult(makeHighlightResult('feedVid0002', 'feed', 'hash-fd'));
      const shelfIds = [...document.querySelectorAll('#ytai-feed-highlight-shelf .ytai-shelf-card')].map((el) =>
        el.getAttribute('data-ytai-video-id')
      );
      expect(shelfIds).toEqual(['feedVid0002']);
    } finally {
      scanner.stop();
    }
  });

  it('prunes detached Shorts reels, unobserves ResizeObserver, empties collapsed queue drawer DOM, and bounds queue size', () => {
    window.history.pushState({}, '', '/shorts/shVid000001');
    const observed: Element[] = [];
    const unobserved: Element[] = [];
    const origResizeObserver = globalThis.ResizeObserver;

    class MockResizeObserver {
      observe(el: Element) {
        observed.push(el);
      }
      unobserve(el: Element) {
        unobserved.push(el);
      }
      disconnect() {}
    }
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;

    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <div id="shorts-inner-container">
          <ytd-reel-video-renderer id="0" is-active data-video-id="shVid000001">
            <h2 class="title">Robotics Short 1</h2>
          </ytd-reel-video-renderer>
        </div>
      </ytd-shorts>
    `;

    const scanner = new PreloadedShortsScanner(() => {});
    try {
      scanner.start('hash-sh', true, true);
      const reel1 = document.querySelector<HTMLElement>('ytd-reel-video-renderer')!;
      scanner.applyEvaluationResult(makeHighlightResult('shVid000001', 'shorts', 'hash-sh'));
      expect(observed).toContain(reel1);

      // Open queue drawer -> list renders row; close drawer -> list DOM is cleared
      const toggleBtn = document.querySelector<HTMLButtonElement>('[data-ytai-role="shorts-queue-toggle"]')!;
      toggleBtn.click();
      const listEl = document.querySelector<HTMLElement>('[data-ytai-role="shorts-queue-list"]')!;
      expect(listEl.childElementCount).toBeGreaterThan(0);

      toggleBtn.click();
      expect(listEl.childElementCount).toBe(0);

      // Detach reel1 and mount reel2 -> reel1 is unobserved & pruned on next scan
      const inner = document.getElementById('shorts-inner-container')!;
      reel1.remove();
      const reel2 = document.createElement('ytd-reel-video-renderer');
      reel2.setAttribute('data-video-id', 'shVid000002');
      reel2.setAttribute('is-active', '');
      reel2.innerHTML = '<h2 class="title">Plain Short 2</h2>';
      inner.appendChild(reel2);

      scanner.scanNow();
      expect(unobserved).toContain(reel1);
    } finally {
      scanner.stop();
      globalThis.ResizeObserver = origResizeObserver;
    }

    // ShortsHighlightQueueController bounds stored highlighted items to <= 100
    const queue = new ShortsHighlightQueueController({ onNavigateToShort: () => {} });
    try {
      const ids: string[] = [];
      for (let i = 0; i < 130; i++) {
        const vid = `qSh${String(i).padStart(8, '0')}`;
        ids.push(vid);
        queue.syncTimelineOrder([vid], { source: 'sequence' });
        queue.upsert({
          videoId: vid,
          title: `Short ${i}`,
          channelName: 'Chan',
          thumbnailUrl: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
          result: makeHighlightResult(vid, 'shorts'),
        });
      }
      queue.setActiveVideo(ids[129]);
      queue.upsert({
        videoId: 'qSh00000999',
        title: 'Latest',
        channelName: 'Chan',
        thumbnailUrl: 'https://i.ytimg.com/vi/qSh00000999/hqdefault.jpg',
        result: makeHighlightResult('qSh00000999', 'shorts'),
      });
      expect(queue.getQueuedIds().length).toBeLessThanOrEqual(100);
      expect(queue.has(ids[129])).toBe(true);
      expect(queue.has('qSh00000999')).toBe(true);
    } finally {
      queue.destroy();
    }
  });

  it('bounds caption and metadata caches in main-world bridge and service worker state', () => {
    const caches = createMainWorldBridgeCaches();
    const noopWatch = {
      onCaptionTracksReceived: vi.fn(),
      onCaptionPayloadReceived: vi.fn(),
      onCaptionCuesReceived: vi.fn(),
      ingestVideoMeta: vi.fn(),
    };
    const deps = {
      caches,
      isConsentAccepted: () => true,
      isIsolatedRuntimeStarted: () => true,
      isScannerExecutionEnabled: () => true,
      getCurrentRoute: () => 'watch' as const,
      feedScanner: { ingestCardInteractionMeta: vi.fn(), dismissVideoOrChannel: vi.fn() } as never,
      sidebarScanner: { ingestCardInteractionMeta: vi.fn(), dismissVideoOrChannel: vi.fn() } as never,
      shortsScanner: {
        ingestVideoMeta: vi.fn(),
        ingestSequenceShorts: vi.fn(),
        onShortsNavigateDone: vi.fn(),
      } as never,
      watchMonitor: noopWatch as never,
      postToSw: vi.fn(),
      sendVideoBatch: vi.fn(),
    };

    for (let i = 0; i < 30; i++) {
      const vid = `cap${String(i).padStart(8, '0')}`;
      handleMainWorldBridgeMessage(
        {
          source: window,
          origin: window.location.origin,
          data: {
            channel: MAIN_WORLD_CHANNEL,
            type: 'CAPTION_PAYLOAD',
            videoId: vid,
            rawPayload: '{"events":[]}',
            format: 'json3',
          },
        } as unknown as MessageEvent,
        deps
      );
      handleMainWorldBridgeMessage(
        {
          source: window,
          origin: window.location.origin,
          data: {
            channel: MAIN_WORLD_CHANNEL,
            type: 'CAPTION_TRACKS',
            videoId: vid,
            tracks: [{ baseUrl: 'https://www.youtube.com/api/timedtext?v=' + vid, languageCode: 'en', name: 'English' }],
          },
        } as unknown as MessageEvent,
        deps
      );
    }

    expect(caches.pendingCaptionPayloadByVideo.size).toBeLessThanOrEqual(12);
    expect(caches.pendingCaptionTracksByVideo.size).toBeLessThanOrEqual(12);

    // Service worker watch captions & videoMetaIndex caps
    for (let i = 0; i < MAX_WATCH_CAPTIONS_CACHE + 15; i++) {
      setSwWatchCaptionsCache(`swC${String(i).padStart(8, '0')}`, {
        rawPayload: '{"events":[]}',
        format: 'json3',
      });
    }
    expect(swState.watchCaptionsCache.size).toBe(MAX_WATCH_CAPTIONS_CACHE);

    for (let i = 0; i < MAX_VIDEO_META_INDEX + 20; i++) {
      updateVideoMetaIndex(`swM${String(i).padStart(8, '0')}`, `Title ${i}`, `Channel ${i}`);
    }
    expect(swState.videoMetaIndex.size).toBe(MAX_VIDEO_META_INDEX);
  });
});
