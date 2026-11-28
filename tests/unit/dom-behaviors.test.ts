import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HighlightShelfController } from '../../src/content/renderers/highlight-shelf';
import { CardSurfaceScanner } from '../../src/content/scanners/feed-scanner';
import { PreloadedShortsScanner } from '../../src/content/scanners/shorts-scanner';
import { WatchPageMonitor } from '../../src/content/scanners/watch-monitor';
import {
  DEFAULT_SETTINGS,
  type VideoCardInput,
  type VideoEvaluationResult,
} from '../../src/shared/types';

function makeCard(videoId: string, title: string): VideoCardInput {
  return {
    videoId,
    surface: 'feed',
    title,
    channelName: 'Creator',
    thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    videoUrl: `https://www.youtube.com/watch?v=${videoId}`,
    priority: 2,
  };
}

describe('Dedicated Highlighted Shelf (Feed & Sidebar)', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="feed-mount"></div><div id="orig-a"></div><div id="orig-b"></div>';
  });

  it('sorts highlighted cards descending by score and deduplicates originals', () => {
    const mount = document.getElementById('feed-mount')!;
    const origA = document.getElementById('orig-a')!;
    const origB = document.getElementById('orig-b')!;

    const shelf = new HighlightShelfController({
      orientation: 'horizontal',
      mountResolver: () => mount,
    });

    shelf.upsertHighlighted(
      makeCard('vidAAAAAAAA', 'Lower Score Video'),
      {
        videoId: 'vidAAAAAAAA',
        surface: 'feed',
        ruleSetHash: 'h1',
        topFilter: null,
        topHighlighter: {
          ruleId: 'r1',
          ruleName: 'Good',
          ruleType: 'highlighter',
          score: 0.72,
          modality: 'exact_text',
          glowColor: '#22c55e',
        },
        allMatches: [],
        inferenceMs: 2,
        fromCache: false,
      },
      origA
    );

    shelf.upsertHighlighted(
      makeCard('vidBBBBBBBB', 'Highest Score Video'),
      {
        videoId: 'vidBBBBBBBB',
        surface: 'feed',
        ruleSetHash: 'h1',
        topFilter: null,
        topHighlighter: {
          ruleId: 'r2',
          ruleName: 'Great',
          ruleType: 'highlighter',
          score: 0.96,
          modality: 'exact_text',
          glowColor: '#38bdf8',
        },
        allMatches: [],
        inferenceMs: 2,
        fromCache: false,
      },
      origB
    );

    expect(origA.getAttribute('data-ytai-deduped')).toBe('true');
    expect(origB.getAttribute('data-ytai-deduped')).toBe('true');

    const renderedCards = [...mount.querySelectorAll('.ytai-shelf-card')];
    expect(renderedCards).toHaveLength(2);
    expect(renderedCards[0].getAttribute('data-ytai-video-id')).toBe('vidBBBBBBBB');
    expect(renderedCards[1].getAttribute('data-ytai-video-id')).toBe('vidAAAAAAAA');

    shelf.removeVideo('vidBBBBBBBB');
    expect(origB.hasAttribute('data-ytai-deduped')).toBe(false);
  });

  it('places Filter+Highlighter conflicts in shelf MASKED without glow until revealed', () => {
    const mount = document.getElementById('feed-mount')!;
    const origA = document.getElementById('orig-a')!;

    const shelf = new HighlightShelfController({
      orientation: 'vertical',
      mountResolver: () => mount,
    });

    const conflictResult: VideoEvaluationResult = {
      videoId: 'vidCONFLICT',
      surface: 'sidebar',
      ruleSetHash: 'h1',
      topFilter: {
        ruleId: 'f1',
        ruleName: 'Clickbait',
        ruleType: 'filter',
        score: 0.91,
        modality: 'exact_text',
      },
      topHighlighter: {
        ruleId: 'h1',
        ruleName: 'Rust',
        ruleType: 'highlighter',
        score: 0.88,
        modality: 'exact_text',
        glowColor: '#a855f7',
      },
      allMatches: [],
      inferenceMs: 1,
      fromCache: false,
    };

    shelf.upsertHighlighted(makeCard('vidCONFLICT', 'Rust Clickbait'), conflictResult, origA);

    const cardBefore = mount.querySelector('.ytai-shelf-card')!;
    expect(cardBefore.classList.contains('ytai-shelf-card--masked')).toBe(true);
    expect(cardBefore.classList.contains('ytai-shelf-card--glow')).toBe(false);
    expect(cardBefore.querySelector('.ytai-mask-overlay')).not.toBeNull();

    // Clicking "Reveal anyway" removes mask and restores highlight glow
    const revealBtn = cardBefore.querySelector<HTMLButtonElement>('.ytai-mask-overlay button')!;
    revealBtn.click();

    const cardAfter = mount.querySelector('.ytai-shelf-card')!;
    expect(cardAfter.classList.contains('ytai-shelf-card--masked')).toBe(false);
    expect(cardAfter.classList.contains('ytai-shelf-card--glow')).toBe(true);
    expect(cardAfter.querySelector('.ytai-mask-overlay')).toBeNull();
  });
});

describe('Preloaded Shorts Scanner', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <div id="shorts-container">
        <ytd-reel-video-renderer is-active data-video-id="active11111">
          <a href="/shorts/active11111"></a>
          <h2 class="title">Currently Visible Short</h2>
          <video></video>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer data-video-id="preld222222">
          <a href="/shorts/preld222222"></a>
          <h2 class="title">Preloaded Blocked Short</h2>
          <video></video>
        </ytd-reel-video-renderer>
      </div>
    `;
  });

  it('only evaluates preloaded non-active Shorts and masks them before scroll-in', () => {
    const requested: VideoCardInput[] = [];
    const scanner = new PreloadedShortsScanner((batch) => requested.push(...batch));
    scanner.start('hash1', true);

    expect(requested.map((v) => v.videoId)).toEqual(['preld222222']);

    scanner.applyEvaluationResult({
      videoId: 'preld222222',
      surface: 'shorts',
      ruleSetHash: 'hash1',
      topFilter: {
        ruleId: 'f1',
        ruleName: 'Blocked Topic',
        ruleType: 'filter',
        score: 0.95,
        modality: 'exact_text',
      },
      topHighlighter: null,
      allMatches: [],
      inferenceMs: 1,
      fromCache: false,
    });

    const preloadedReel = document.querySelector('[data-video-id="preld222222"]')!;
    const activeReel = document.querySelector('[data-video-id="active11111"]')!;

    expect(activeReel.querySelector('.ytai-mask-overlay')).toBeNull();
    expect(preloadedReel.querySelector('.ytai-mask-overlay')).not.toBeNull();
    expect(preloadedReel.textContent).toContain('Reveal / Continue');

    scanner.stop();
  });
});

describe('Watch Page Pause + Blur + Continue Dismissal', () => {
  beforeEach(() => {
    window.history.pushState({}, '', '/watch?v=watch123456');
    document.body.innerHTML = `
      <div id="movie_player">
        <video class="html5-main-video"></video>
      </div>
      <ytd-watch-metadata>
        <h1><yt-formatted-string>Test Watch Video</yt-formatted-string></h1>
      </ytd-watch-metadata>
    `;
  });

  it('pauses, blurs, and dismisses the triggered rule for the rest of the video on Continue', () => {
    const videoEl = document.querySelector<HTMLVideoElement>('video')!;
    Object.defineProperty(videoEl, 'paused', { value: false, configurable: true });
    const pauseSpy = vi.spyOn(videoEl, 'pause').mockImplementation(() => {});
    const playSpy = vi.spyOn(videoEl, 'play').mockResolvedValue(undefined);
    const recordPause = vi.fn();

    const monitor = new WatchPageMonitor({
      onWatchContext: vi.fn(),
      onEvaluateMetadata: vi.fn(),
      onCaptionTracks: vi.fn(),
      onCaptionPayload: vi.fn(),
      onCaptionCues: vi.fn(),
      onRecheckCaptions: vi.fn(),
      onLiveCaptionText: vi.fn(),
      onSampleFrame: vi.fn(),
      onRecordWatchPause: recordPause,
    });

    monitor.start({ ...DEFAULT_SETTINGS, watchSampleFps: 0.5 }, 'hash-1');

    const match = {
      ruleId: 'rule-spoiler',
      ruleName: 'Spoilers',
      ruleType: 'filter' as const,
      score: 0.94,
      modality: 'caption' as const,
      matchedExcerpt: 'ending explained',
    };

    monitor.onFrameMatchResult('watch123456', match);

    const player = document.getElementById('movie_player')!;
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(player.classList.contains('ytai-player-blurred')).toBe(true);
    expect(player.querySelector('.ytai-watch-overlay')).not.toBeNull();
    expect(recordPause).toHaveBeenCalledTimes(1);

    // Click Continue -> resumes playback and dismisses 'rule-spoiler' for the rest of this video
    const continueBtn = player.querySelector<HTMLButtonElement>('.ytai-watch-overlay button')!;
    continueBtn.click();

    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(player.classList.contains('ytai-player-blurred')).toBe(false);
    expect(player.querySelector('.ytai-watch-overlay')).toBeNull();

    // Same rule firing again on next frame must NOT pause again
    monitor.onFrameMatchResult('watch123456', match);
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(player.querySelector('.ytai-watch-overlay')).toBeNull();

    // A DIFFERENT rule still triggers normally
    monitor.onFrameMatchResult('watch123456', {
      ...match,
      ruleId: 'rule-other',
      ruleName: 'Other Rule',
    });
    expect(pauseSpy).toHaveBeenCalledTimes(2);
    expect(player.querySelector('.ytai-watch-overlay')).not.toBeNull();

    monitor.stop();
  });

  it('re-checks captions and observes live CC subtitles when a Watch filter is added mid-video', () => {
    const videoEl = document.querySelector<HTMLVideoElement>('video')!;
    Object.defineProperty(videoEl, 'paused', { value: false, configurable: true });
    Object.defineProperty(videoEl, 'currentTime', { value: 42.0, configurable: true });
    const pauseSpy = vi.spyOn(videoEl, 'pause').mockImplementation(() => {});
    const onRecheckCaptions = vi.fn();
    const onLiveCaptionText = vi.fn();

    const monitor = new WatchPageMonitor({
      onWatchContext: vi.fn(),
      onEvaluateMetadata: vi.fn(),
      onCaptionTracks: vi.fn(),
      onCaptionPayload: vi.fn(),
      onCaptionCues: vi.fn(),
      onRecheckCaptions,
      onLiveCaptionText,
      onSampleFrame: vi.fn(),
      onRecordWatchPause: vi.fn(),
    });

    monitor.start({ ...DEFAULT_SETTINGS, watchSampleFps: 0.5 }, 'hash-empty');
    expect(onRecheckCaptions).toHaveBeenCalledWith('watch123456');

    // Simulate adding an "AI" filter while already watching the video
    const player = document.getElementById('movie_player')!;
    const ccSpan = document.createElement('span');
    ccSpan.className = 'ytp-caption-segment';
    ccSpan.textContent = "Oggi parliamo dell'AI generativa";
    player.appendChild(ccSpan);

    monitor.onRulesOrSettingsUpdated({ ...DEFAULT_SETTINGS }, 'hash-with-ai');
    expect(onRecheckCaptions).toHaveBeenCalledTimes(2);
    expect(onLiveCaptionText).toHaveBeenCalledWith(
      'watch123456',
      "Oggi parliamo dell'AI generativa",
      42.0
    );

    // Caption match arrives for current playback timestamp -> pauses immediately!
    monitor.onCaptionMatchesReceived('watch123456', [
      {
        startSec: 40,
        endSec: 45,
        match: {
          ruleId: 'rule-ai',
          ruleName: 'AI',
          ruleType: 'filter',
          score: 0.98,
          modality: 'caption',
          matchedExcerpt: 'AI',
        },
      },
    ]);
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(player.classList.contains('ytai-player-blurred')).toBe(true);

    monitor.stop();
  });
});

describe('Feed Card Masking, Multi-Filter Support & Hover Isolation', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <div id="feed-root">
        <ytd-rich-item-renderer id="card-1">
          <a id="video-title-link" href="/watch?v=multi111111" title="Politics & Spoilers Video">Politics &amp; Spoilers Video</a>
          <ytd-channel-name><a href="/@news">News Channel</a></ytd-channel-name>
        </ytd-rich-item-renderer>
        <ytd-video-renderer id="card-2">
          <a id="video-title" href="/watch?v=search22222" title="Cooking Video">Cooking Video</a>
        </ytd-video-renderer>
      </div>
    `;
  });

  it('renders two-part native layout (16:9 thumb + custom title), lists multiple filters, and isolates hover', () => {
    const requested: VideoCardInput[] = [];
    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: 'ytd-rich-item-renderer, ytd-video-renderer',
      mountResolver: () => document.getElementById('feed-root'),
      onRequestEvaluate: (batch) => requested.push(...batch),
    });

    scanner.start('hash-v1', true);
    expect(requested.map((v) => v.videoId)).toEqual(['multi111111', 'search22222']);

    // Stale hash result must be ignored
    scanner.applyEvaluationResult({
      videoId: 'multi111111',
      surface: 'feed',
      ruleSetHash: 'stale-hash',
      topFilter: {
        ruleId: 'old',
        ruleName: 'Old',
        ruleType: 'filter',
        score: 0.9,
        modality: 'exact_text',
      },
      topHighlighter: null,
      allMatches: [],
      inferenceMs: 1,
      fromCache: false,
    });
    const card1 = document.getElementById('card-1')!;
    expect(card1.querySelector('.ytai-mask-overlay')).toBeNull();

    // Multiple filters matching the same card
    const filterA = {
      ruleId: 'f-politics',
      ruleName: 'Politics',
      ruleType: 'filter' as const,
      score: 0.98,
      modality: 'exact_text' as const,
      matchedExcerpt: 'politics',
    };
    const filterB = {
      ruleId: 'f-spoilers',
      ruleName: 'Spoilers',
      ruleType: 'filter' as const,
      score: 0.95,
      modality: 'exact_text' as const,
      matchedExcerpt: 'spoilers',
    };

    scanner.applyEvaluationResult({
      videoId: 'multi111111',
      surface: 'feed',
      ruleSetHash: 'hash-v1',
      topFilter: filterA,
      topHighlighter: null,
      allMatches: [filterA, filterB],
      inferenceMs: 1,
      fromCache: false,
    });

    const overlay = card1.querySelector<HTMLElement>('.ytai-mask-overlay')!;
    expect(overlay).not.toBeNull();
    expect(overlay.classList.contains('ytai-mask-overlay--feed')).toBe(true);
    expect(overlay.querySelector('.ytai-mask-thumb')).not.toBeNull();
    expect(overlay.querySelector('.ytai-mask-details')).not.toBeNull();
    expect(overlay.querySelector('.ytai-mask-title')?.textContent).toContain('Politics, Spoilers');

    // Hover events on the Reveal button must NOT bubble up to the YouTube card
    const parentHoverSpy = vi.fn();
    card1.addEventListener('mouseover', parentHoverSpy);
    const revealBtn = overlay.querySelector<HTMLButtonElement>('.ytai-btn')!;
    revealBtn.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(parentHoverSpy).not.toHaveBeenCalled();

    // Search row card gets horizontal search-row layout
    scanner.applyEvaluationResult({
      videoId: 'search22222',
      surface: 'feed',
      ruleSetHash: 'hash-v1',
      topFilter: filterB,
      topHighlighter: null,
      allMatches: [filterB],
      inferenceMs: 1,
      fromCache: false,
    });
    const card2Overlay = document.getElementById('card-2')!.querySelector('.ytai-mask-overlay')!;
    expect(card2Overlay.classList.contains('ytai-mask-overlay--search-row')).toBe(true);

    // Reveal card 1, then add a 3rd filter -> card 1 should be masked again by the new rule
    revealBtn.click();
    expect(card1.querySelector('.ytai-mask-overlay')).toBeNull();

    scanner.onRulesOrSettingsUpdated('hash-v2', true);
    const filterC = {
      ruleId: 'f-news',
      ruleName: 'News',
      ruleType: 'filter' as const,
      score: 0.98,
      modality: 'exact_text' as const,
      matchedExcerpt: 'news',
    };
    scanner.applyEvaluationResult({
      videoId: 'multi111111',
      surface: 'feed',
      ruleSetHash: 'hash-v2',
      topFilter: filterA,
      topHighlighter: null,
      allMatches: [filterA, filterB, filterC],
      inferenceMs: 1,
      fromCache: false,
    });
    expect(card1.querySelector('.ytai-mask-title')?.textContent).toContain('News');

    scanner.stop();
  });
});
