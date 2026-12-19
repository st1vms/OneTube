import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { WatchPageMonitor } from '../../src/content/scanners/watch-monitor';
import { createNewRule } from '../../src/shared/storage';
import { DEFAULT_SETTINGS, type Rule, type VideoCardInput } from '../../src/shared/types';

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

  it('pauses Watch immediately on full-transcript caption matches regardless of currentTime and upgrades weaker live-CC overlays', () => {
    const videoEl = document.querySelector<HTMLVideoElement>('video')!;
    Object.defineProperty(videoEl, 'currentTime', { value: 0, configurable: true, writable: true });
    let paused = false;
    Object.defineProperty(videoEl, 'paused', {
      get: () => paused,
      configurable: true,
    });
    const pauseSpy = vi.spyOn(videoEl, 'pause').mockImplementation(() => {
      paused = true;
    });
    const playSpy = vi.spyOn(videoEl, 'play').mockImplementation(async () => {
      paused = false;
    });
    const onRecordWatchPause = vi.fn();

    const monitor = new WatchPageMonitor({
      onWatchContext: vi.fn(),
      onEvaluateMetadata: vi.fn(),
      onCaptionTracks: vi.fn(),
      onCaptionPayload: vi.fn(),
      onCaptionCues: vi.fn(),
      onRecheckCaptions: vi.fn(),
      onLiveCaptionText: vi.fn(),
      onSampleFrame: vi.fn(),
      onRecordWatchPause,
    });

    const aiCaptionRule = createNewRule({
      id: 'rule-ai-cap',
      name: 'AI',
      type: 'filter',
      keywords: ['ai'],
      threshold: 0.35,
      surfaces: { feed: false, sidebar: false, shorts: false, watch: true },
      modalities: { text: false, category: false, description: false, visual: false, captions: true },
    });

    monitor.start({ ...DEFAULT_SETTINGS }, 'hash-ai-cap', [aiCaptionRule]);

    // Simulate a weaker live-CC match arriving first while at t = 0
    monitor.onFrameMatchResult(
      'watch123456',
      {
        ruleId: 'rule-ai-cap',
        ruleName: 'AI',
        ruleType: 'filter',
        score: 0.52,
        modality: 'caption',
        matchSource: 'caption',
        matchedExcerpt: 'ai ("artificial intelligence")',
      },
      { source: 'live_caption' }
    );
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(onRecordWatchPause).toHaveBeenCalledTimes(1);
    const player = document.getElementById('movie_player')!;
    expect(player.querySelector('.ytai-watch-overlay')?.textContent).toContain('52%');

    // Full-transcript caption matches arrive (weak 55% at t=5s and exact 98% at t=185s):
    // pauses immediately at t=0 and upgrades the overlay to the highest-scoring 98% match without double-counting pause
    monitor.onCaptionMatchesReceived('watch123456', [
      {
        startSec: 5,
        endSec: 13,
        match: {
          ruleId: 'rule-ai-cap',
          ruleName: 'AI',
          ruleType: 'filter',
          score: 0.55,
          modality: 'caption',
          matchSource: 'caption',
          matchedExcerpt: 'ai ("tech talk")',
        },
      },
      {
        startSec: 185,
        endSec: 193,
        match: {
          ruleId: 'rule-ai-cap',
          ruleName: 'AI',
          ruleType: 'filter',
          score: 0.98,
          modality: 'caption',
          matchSource: 'caption',
          matchedExcerpt: 'ai ("using AI tools")',
          matchDetail: '@ 3:05',
        },
      },
    ]);
    expect(onRecordWatchPause).toHaveBeenCalledTimes(1);
    expect(player.querySelector('.ytai-watch-overlay')?.textContent).toContain('98%');

    // Dismissing until reload resumes playback and stays dismissed on timeupdate
    const continueBtn = player.querySelector<HTMLButtonElement>('.ytai-watch-overlay button')!;
    continueBtn.click();
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(player.querySelector('.ytai-watch-overlay')).toBeNull();
    videoEl.dispatchEvent(new Event('timeupdate'));
    expect(player.querySelector('.ytai-watch-overlay')).toBeNull();

    monitor.stop();
  });

  it('forwards Watch page video description and tags from MAIN world metadata into evaluation', () => {
    const onEvaluateMetadata = vi.fn();
    const monitor = new WatchPageMonitor({
      onWatchContext: vi.fn(),
      onEvaluateMetadata,
      onCaptionTracks: vi.fn(),
      onCaptionPayload: vi.fn(),
      onCaptionCues: vi.fn(),
      onRecheckCaptions: vi.fn(),
      onLiveCaptionText: vi.fn(),
      onSampleFrame: vi.fn(),
      onRecordWatchPause: vi.fn(),
    });

    monitor.start({ ...DEFAULT_SETTINGS }, 'hash-meta');
    onEvaluateMetadata.mockClear();

    monitor.ingestVideoMeta('watch123456', {
      title: 'Test Watch Video',
      channelName: 'Creator',
      description: 'Full breakdown of the secret ending #spoilers',
      tags: ['ending explained', 'spoiler'],
    });

    expect(onEvaluateMetadata).toHaveBeenCalledTimes(1);
    const evaluated = onEvaluateMetadata.mock.calls[0][0] as VideoCardInput;
    expect(evaluated.description).toBe('Full breakdown of the secret ending #spoilers');
    expect(evaluated.tags).toEqual(['ending explained', 'spoiler']);

    monitor.stop();
  });

  it('gates Watch metadata, captions, and frame sampling by active Watch filter rules and avoids duplicate DOM re-evals', () => {
    const onEvaluateMetadata = vi.fn();
    const onRecheckCaptions = vi.fn();
    const onSampleFrame = vi.fn();

    const monitor = new WatchPageMonitor({
      onWatchContext: vi.fn(),
      onEvaluateMetadata,
      onCaptionTracks: vi.fn(),
      onCaptionPayload: vi.fn(),
      onCaptionCues: vi.fn(),
      onRecheckCaptions,
      onLiveCaptionText: vi.fn(),
      onSampleFrame,
      onRecordWatchPause: vi.fn(),
    });

    // Highlighter-only or non-Watch rules must do zero Watch metadata/caption/frame work
    const feedOnlyAndHighlighter: Rule[] = [
      createNewRule({
        name: 'Feed Highlight',
        type: 'highlighter',
        keywords: ['science'],
        surfaces: { feed: true, sidebar: true, shorts: false, watch: true },
      }),
      createNewRule({
        name: 'Feed Hide',
        type: 'filter',
        keywords: ['spoilers'],
        surfaces: { feed: true, sidebar: true, shorts: true, watch: false },
      }),
    ];

    monitor.start({ ...DEFAULT_SETTINGS, aiEnabled: true }, 'hash-no-watch', feedOnlyAndHighlighter);
    expect(onEvaluateMetadata).not.toHaveBeenCalled();
    expect(onRecheckCaptions).not.toHaveBeenCalled();
    expect(onSampleFrame).not.toHaveBeenCalled();

    // Switching to a Watch text-only filter evaluates metadata once and ignores unchanged refresh()
    const watchTextOnly: Rule[] = [
      createNewRule({
        name: 'Spoilers Text',
        type: 'filter',
        keywords: ['spoilers'],
        surfaces: { feed: true, sidebar: true, shorts: true, watch: true },
        modalities: { text: true, category: true, description: true, visual: false, captions: false },
      }),
    ];
    monitor.onRulesOrSettingsUpdated({ ...DEFAULT_SETTINGS, aiEnabled: true }, 'hash-text-only', watchTextOnly);
    expect(onEvaluateMetadata).toHaveBeenCalledTimes(1);
    expect(onRecheckCaptions).not.toHaveBeenCalled();
    expect(onSampleFrame).not.toHaveBeenCalled();

    monitor.refresh();
    expect(onEvaluateMetadata).toHaveBeenCalledTimes(1);

    // Clear DOM title temporarily -> bindVideoAndMetadata via playing/canplay must not churn metadata
    document.querySelector('h1')!.textContent = '';
    document.title = '';
    const videoEl = document.querySelector<HTMLVideoElement>('video')!;
    videoEl.dispatchEvent(new Event('canplay'));
    expect(onEvaluateMetadata).toHaveBeenCalledTimes(1);

    monitor.stop();
  });

  it('suppresses redundant live CC inference after full captions arrive and throttles tiny rolling prefixes', () => {
    const onLiveCaptionText = vi.fn();
    const monitor = new WatchPageMonitor({
      onWatchContext: vi.fn(),
      onEvaluateMetadata: vi.fn(),
      onCaptionTracks: vi.fn(),
      onCaptionPayload: vi.fn(),
      onCaptionCues: vi.fn(),
      onRecheckCaptions: vi.fn(),
      onLiveCaptionText,
      onSampleFrame: vi.fn(),
      onRecordWatchPause: vi.fn(),
    });

    const captionRule: Rule[] = [
      createNewRule({
        name: 'Spoilers',
        type: 'filter',
        keywords: ['spoiler'],
        surfaces: { feed: false, sidebar: false, shorts: false, watch: true },
        modalities: { text: false, category: false, description: false, visual: false, captions: true },
      }),
    ];

    const player = document.getElementById('movie_player')!;
    const ccSpan = document.createElement('span');
    ccSpan.className = 'ytp-caption-segment';
    ccSpan.textContent = 'First full sentence about this topic';
    player.appendChild(ccSpan);

    monitor.start({ ...DEFAULT_SETTINGS }, 'hash-cap', captionRule);
    expect(onLiveCaptionText).toHaveBeenCalledTimes(1);

    // Tiny rolling suffix (<12 chars) right after the previous emit is throttled
    ccSpan.textContent = 'First full sentence about this topic now';
    monitor.emitVisibleLiveCaption();
    expect(onLiveCaptionText).toHaveBeenCalledTimes(1);

    // Once full video captions are received on non-live videos, live CC inference is suppressed
    monitor.onCaptionMatchesReceived('watch123456', []);
    ccSpan.textContent = 'Completely different next sentence spoken later';
    monitor.emitVisibleLiveCaption();
    expect(onLiveCaptionText).toHaveBeenCalledTimes(1);

    monitor.stop();
  });

  it('skips identical static frames via luma diff, enforces in-flight backpressure, and pauses on noVisualVectors', () => {
    const videoEl = document.querySelector<HTMLVideoElement>('video')!;
    Object.defineProperty(videoEl, 'paused', { value: false, configurable: true });
    Object.defineProperty(videoEl, 'ended', { value: false, configurable: true });
    Object.defineProperty(videoEl, 'readyState', { value: 4, configurable: true });
    Object.defineProperty(videoEl, 'videoWidth', { value: 1280, configurable: true });
    Object.defineProperty(videoEl, 'videoHeight', { value: 720, configurable: true });
    Object.defineProperty(videoEl, 'currentTime', { value: 1.0, configurable: true, writable: true });

    let frameByte = 120;
    const rgba = new Uint8ClampedArray(16 * 9 * 4);
    const fillRgba = (val: number) => {
      for (let i = 0; i < rgba.length; i += 4) {
        rgba[i] = val;
        rgba[i + 1] = val;
        rgba[i + 2] = val;
        rgba[i + 3] = 255;
      }
    };
    fillRgba(frameByte);

    let nowMs = 1000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
    const ctxSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      (() => ({
        drawImage: vi.fn(),
        getImageData: () => ({ data: rgba }),
      })) as unknown as HTMLCanvasElement['getContext']
    );
    const dataUrlSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
      .mockReturnValue('data:image/jpeg;base64,ZmFrZQ==');

    const onSampleFrame = vi.fn();
    const monitor = new WatchPageMonitor({
      onWatchContext: vi.fn(),
      onEvaluateMetadata: vi.fn(),
      onCaptionTracks: vi.fn(),
      onCaptionPayload: vi.fn(),
      onCaptionCues: vi.fn(),
      onRecheckCaptions: vi.fn(),
      onLiveCaptionText: vi.fn(),
      onSampleFrame,
      onRecordWatchPause: vi.fn(),
    });

    const visualRule: Rule[] = [
      createNewRule({
        name: 'Anime',
        type: 'filter',
        keywords: ['anime'],
        surfaces: { feed: false, sidebar: false, shorts: false, watch: true },
        modalities: { text: false, category: false, description: false, visual: true, captions: false },
      }),
    ];

    try {
      monitor.start({ ...DEFAULT_SETTINGS, aiEnabled: true }, 'hash-vis', visualRule);
      expect(onSampleFrame).toHaveBeenCalledTimes(1);

      // Even if pixel content changes, in-flight backpressure skips overlapping tick before result arrives
      nowMs += 600;
      frameByte = 200;
      fillRgba(frameByte);
      videoEl.dispatchEvent(new Event('playing'));
      expect(onSampleFrame).toHaveBeenCalledTimes(1);

      // Clear in-flight state, changed frame (200) -> dispatches frame 2 (updates luma baseline to 200)
      monitor.onFrameMatchResult('watch123456', null, { source: 'frame' });
      nowMs += 600;
      videoEl.dispatchEvent(new Event('playing'));
      expect(onSampleFrame).toHaveBeenCalledTimes(2);

      // Clear in-flight state, near-identical frame (201 vs 200) -> luma diff skips encoding & IPC
      monitor.onFrameMatchResult('watch123456', null, { source: 'frame' });
      nowMs += 600;
      frameByte = 201;
      fillRgba(frameByte);
      videoEl.dispatchEvent(new Event('playing'));
      expect(onSampleFrame).toHaveBeenCalledTimes(2);

      // Seeking always bypasses static-frame luma diff and dispatches immediately
      videoEl.currentTime = 45.0;
      videoEl.dispatchEvent(new Event('seeked'));
      expect(onSampleFrame).toHaveBeenCalledTimes(3);

      // Worker reporting noVisualVectors stops Watch frame sampling for the active ruleSetHash
      monitor.onFrameMatchResult('watch123456', null, {
        source: 'frame',
        noVisualVectors: true,
      });
      nowMs += 6000;
      frameByte = 250;
      fillRgba(frameByte);
      videoEl.dispatchEvent(new Event('seeked'));
      expect(onSampleFrame).toHaveBeenCalledTimes(3);
    } finally {
      monitor.stop();
      nowSpy.mockRestore();
      ctxSpy.mockRestore();
      dataUrlSpy.mockRestore();
    }
  });

  it('stays completely paused during model loading (masterEnabled: false) and runs checks once resumed', () => {
    vi.useFakeTimers();
    const videoEl = document.querySelector<HTMLVideoElement>('video')!;
    Object.defineProperty(videoEl, 'paused', { value: false, configurable: true });
    Object.defineProperty(videoEl, 'ended', { value: false, configurable: true });
    Object.defineProperty(videoEl, 'readyState', { value: 4, configurable: true });
    Object.defineProperty(videoEl, 'videoWidth', { value: 1280, configurable: true });
    Object.defineProperty(videoEl, 'videoHeight', { value: 720, configurable: true });

    const rgba = new Uint8ClampedArray(16 * 9 * 4);
    rgba.fill(180);
    const ctxSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      (() => ({
        drawImage: vi.fn(),
        getImageData: () => ({ data: rgba }),
      })) as unknown as HTMLCanvasElement['getContext']
    );
    const dataUrlSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
      .mockReturnValue('data:image/jpeg;base64,ZmFrZQ==');

    const onEvaluateMetadata = vi.fn();
    const onRecheckCaptions = vi.fn();
    const onSampleFrame = vi.fn();
    const monitor = new WatchPageMonitor({
      onWatchContext: vi.fn(),
      onEvaluateMetadata,
      onCaptionTracks: vi.fn(),
      onCaptionPayload: vi.fn(),
      onCaptionCues: vi.fn(),
      onRecheckCaptions,
      onLiveCaptionText: vi.fn(),
      onSampleFrame,
      onRecordWatchPause: vi.fn(),
    });

    const watchRule: Rule[] = [
      createNewRule({
        name: 'Spoilers',
        type: 'filter',
        keywords: ['spoilers'],
        surfaces: { feed: false, sidebar: false, shorts: false, watch: true },
        modalities: { text: true, category: true, description: true, visual: true, captions: true },
      }),
    ];

    try {
      monitor.start({ ...DEFAULT_SETTINGS, masterEnabled: false, aiEnabled: true }, 'hash-wait', watchRule);
      vi.advanceTimersByTime(2500);
      expect(onEvaluateMetadata).not.toHaveBeenCalled();
      expect(onRecheckCaptions).not.toHaveBeenCalled();
      expect(onSampleFrame).not.toHaveBeenCalled();

      // Model finishes loading -> resumes with same ruleSetHash and evaluates immediately
      monitor.onRulesOrSettingsUpdated(
        { ...DEFAULT_SETTINGS, masterEnabled: true, aiEnabled: true },
        'hash-wait',
        watchRule
      );
      expect(onEvaluateMetadata).toHaveBeenCalledTimes(1);
      expect(onRecheckCaptions).toHaveBeenCalledTimes(1);
      expect(onSampleFrame).toHaveBeenCalledTimes(1);
    } finally {
      monitor.stop();
      vi.useRealTimers();
      ctxSpy.mockRestore();
      dataUrlSpy.mockRestore();
    }
  });
});
