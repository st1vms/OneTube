import { mergeStructuredVideoInfo, stripCaptionStageCues } from '../../shared/description-utils';
import type {
  CaptionCue,
  CaptionTrackInfo,
  DiagnosticLevel,
  ExtensionSettings,
  RuleMatch,
  VideoCardInput,
  VideoEvaluationResult,
  WatchCaptionMatch,
  WatchContext,
} from '../../shared/types';
import { WatchOverlayController } from '../renderers/watch-overlay';
import { buildFallbackThumbnailUrl, extractVideoIdFromUrl, YT_SELECTORS } from '../selectors';

const FRAME_CAPTURE_MIN_SIDE = 180;
const FRAME_CAPTURE_MAX_SIDE = 384;
const MIN_FRAME_SAMPLE_GAP_MS = 180;

export interface WatchMonitorCallbacks {
  onWatchContext: (context: WatchContext | null) => void;
  onEvaluateMetadata: (video: VideoCardInput) => void;
  onCaptionTracks: (videoId: string, tracks: CaptionTrackInfo[]) => void;
  onCaptionPayload: (videoId: string, rawPayload: string, format: 'json3' | 'xml') => void;
  onCaptionCues: (videoId: string, cues: CaptionCue[]) => void;
  onRecheckCaptions: (videoId: string) => void;
  onLiveCaptionText: (videoId: string, text: string, timestampSec: number) => void;
  onSampleFrame: (videoId: string, timestampSec: number, frameBase64: string) => void;
  onRecordWatchPause: (videoId: string, title: string, channelName: string, match: RuleMatch) => void;
  onPageStatsChanged?: () => void;
  onDiagnostic?: (
    level: DiagnosticLevel,
    event: string,
    message: string,
    data?: Record<string, unknown>
  ) => void;
}

export class WatchPageMonitor {
  private readonly callbacks: WatchMonitorCallbacks;
  private readonly overlay = new WatchOverlayController();

  private active = false;
  private videoId: string | null = null;
  private title = '';
  private channelName = '';
  private description = '';
  private tags: string[] = [];
  private category: string | undefined;
  private structuredInfo: import('../../shared/types').StructuredVideoInfoItem[] = [];
  private isLive = false;
  private isAgeRestricted = false;
  private settings: ExtensionSettings | null = null;
  private ruleSetHash = '';
  private captionMatches: WatchCaptionMatch[] = [];
  private captionsReceivedForVideo = false;
  private metadataEvaluatedForVideo = false;
  private matchedFilterForVideo = false;
  private dismissedRuleIds = new Set<string>();
  private lastLiveCaptionSent = '';

  private frameTimer: number | null = null;
  private retryTimers: number[] = [];
  private liveCaptionTimer: number | null = null;
  private liveCaptionObserver: MutationObserver | null = null;
  private boundVideoEl: HTMLVideoElement | null = null;
  private captureCanvas: HTMLCanvasElement | null = null;
  private drmBlockedFrames = false;
  private consecutiveBlankFrames = 0;
  private lastFrameSampleAt = 0;
  private lastSampledVideoTime = -1;

  private readonly onTimeUpdate = () => {
    this.checkCaptionMatchAtCurrentTime();
  };

  private readonly onVideoPlay = () => {
    if (this.overlay.isVisible() && this.boundVideoEl && !this.boundVideoEl.paused) {
      this.boundVideoEl.pause();
      return;
    }
    this.checkCaptionMatchAtCurrentTime();
    this.emitVisibleLiveCaption();
    this.sampleCurrentFrame(true);
  };

  private readonly onVideoFrameReady = () => {
    this.bindVideoAndMetadata();
    this.checkCaptionMatchAtCurrentTime();
    this.emitVisibleLiveCaption();
    this.sampleCurrentFrame(true);
  };

  constructor(callbacks: WatchMonitorCallbacks) {
    this.callbacks = callbacks;
  }

  private clearRetryTimers(): void {
    for (const id of this.retryTimers) {
      window.clearTimeout(id);
    }
    this.retryTimers = [];
  }

  public start(settings: ExtensionSettings, ruleSetHash = ''): void {
    const newVideoId = extractVideoIdFromUrl(window.location.href);
    this.settings = settings;
    if (ruleSetHash) this.ruleSetHash = ruleSetHash;

    if (this.active && this.videoId === newVideoId) {
      this.bindVideoAndMetadata();
      this.attachLiveCaptionObserver();
      this.restartFrameSampler();
      return;
    }

    this.stop();
    if (!newVideoId) return;

    this.active = true;
    this.videoId = newVideoId;
    this.title = '';
    this.channelName = '';
    this.description = '';
    this.tags = [];
    this.category = undefined;
    this.structuredInfo = [];
    this.isLive = false;
    this.isAgeRestricted = false;
    this.dismissedRuleIds.clear();
    this.captionMatches = [];
    this.captionsReceivedForVideo = false;
    this.metadataEvaluatedForVideo = false;
    this.lastLiveCaptionSent = '';
    this.drmBlockedFrames = false;
    this.consecutiveBlankFrames = 0;
    this.lastFrameSampleAt = 0;
    this.lastSampledVideoTime = -1;

    this.bindVideoAndMetadata();
    this.attachLiveCaptionObserver();
    this.callbacks.onRecheckCaptions(newVideoId);
    this.emitVisibleLiveCaption();
    this.restartFrameSampler();

    // Fast progressive retries while YouTube SPA hydrates player, video frame, and caption tracks
    for (const delayMs of [250, 850, 2200]) {
      const timerId = window.setTimeout(() => {
        if (!this.active || this.videoId !== newVideoId) return;
        this.bindVideoAndMetadata();
        this.attachLiveCaptionObserver();
        this.emitVisibleLiveCaption();
        this.sampleCurrentFrame(true);
        if (
          delayMs >= 2000 &&
          !this.metadataEvaluatedForVideo &&
          (this.title || this.description || this.tags.length > 0)
        ) {
          this.evaluateCurrentMetadata();
        }
        if (!this.captionsReceivedForVideo) {
          this.callbacks.onRecheckCaptions(newVideoId);
        }
      }, delayMs);
      this.retryTimers.push(timerId);
    }
  }

  public stop(): void {
    this.active = false;
    if (this.frameTimer !== null) {
      window.clearInterval(this.frameTimer);
      this.frameTimer = null;
    }
    this.clearRetryTimers();
    if (this.liveCaptionTimer !== null) {
      window.clearTimeout(this.liveCaptionTimer);
      this.liveCaptionTimer = null;
    }
    this.liveCaptionObserver?.disconnect();
    this.liveCaptionObserver = null;

    if (this.boundVideoEl) {
      this.boundVideoEl.removeEventListener('timeupdate', this.onTimeUpdate);
      this.boundVideoEl.removeEventListener('play', this.onVideoPlay);
      this.boundVideoEl.removeEventListener('playing', this.onVideoFrameReady);
      this.boundVideoEl.removeEventListener('loadeddata', this.onVideoFrameReady);
      this.boundVideoEl.removeEventListener('canplay', this.onVideoFrameReady);
      this.boundVideoEl.removeEventListener('seeked', this.onVideoFrameReady);
      this.boundVideoEl = null;
    }
    this.overlay.hide();
    this.videoId = null;
    this.category = undefined;
    this.isLive = false;
    this.isAgeRestricted = false;
    this.captionMatches = [];
    this.captionsReceivedForVideo = false;
    this.metadataEvaluatedForVideo = false;
    this.matchedFilterForVideo = false;
    this.dismissedRuleIds.clear();
    this.lastLiveCaptionSent = '';
    this.callbacks.onWatchContext(null);
    this.callbacks.onPageStatsChanged?.();
  }

  public getLivePageCounts(): {
    scannedIds: Set<string>;
    blockedIds: Set<string>;
    highlightedIds: Set<string>;
  } {
    const scannedIds = new Set<string>();
    const blockedIds = new Set<string>();
    const highlightedIds = new Set<string>();
    if (!this.active || !this.videoId || !this.settings?.masterEnabled) {
      return { scannedIds, blockedIds, highlightedIds };
    }
    if (this.metadataEvaluatedForVideo || this.matchedFilterForVideo) {
      scannedIds.add(this.videoId);
    }
    if (this.matchedFilterForVideo) {
      blockedIds.add(this.videoId);
    }
    return { scannedIds, blockedIds, highlightedIds };
  }

  public onRulesOrSettingsUpdated(settings: ExtensionSettings, ruleSetHash: string): void {
    const hashChanged = ruleSetHash !== this.ruleSetHash;
    this.settings = settings;
    this.ruleSetHash = ruleSetHash;
    if (!this.active || !this.videoId) return;

    if (!settings.masterEnabled) {
      this.overlay.hide();
      if (this.frameTimer !== null) {
        window.clearInterval(this.frameTimer);
        this.frameTimer = null;
      }
      this.callbacks.onPageStatsChanged?.();
      return;
    }

    this.metadataEvaluatedForVideo = false;
    if (hashChanged) {
      this.matchedFilterForVideo = false;
      this.callbacks.onPageStatsChanged?.();
    }
    this.bindVideoAndMetadata();
    this.attachLiveCaptionObserver();
    this.restartFrameSampler();
    this.evaluateCurrentMetadata();

    // Immediately re-evaluate full video captions, live CC line, and current frame
    // whenever the user adds or edits rules (or when Smart AI finishes loading)!
    if (hashChanged || !this.captionsReceivedForVideo || this.captionMatches.length === 0) {
      this.captionMatches = [];
      this.captionsReceivedForVideo = false;
      this.lastLiveCaptionSent = '';
      this.callbacks.onRecheckCaptions(this.videoId);
      this.emitVisibleLiveCaption();
    }
    this.lastSampledVideoTime = -1;
    this.sampleCurrentFrame(true);
  }

  public refresh(): void {
    if (!this.active || !this.videoId || !this.settings?.masterEnabled) return;
    this.bindVideoAndMetadata();
    this.attachLiveCaptionObserver();
    this.emitVisibleLiveCaption();
    if (!this.metadataEvaluatedForVideo && (this.title || this.description || this.tags.length > 0)) {
      this.evaluateCurrentMetadata();
    }
    if (!this.captionsReceivedForVideo) {
      this.callbacks.onRecheckCaptions(this.videoId);
    }
    this.sampleCurrentFrame(true);
  }

  public onCaptionTracksReceived(videoId: string, tracks: CaptionTrackInfo[]): void {
    if (!this.active || !this.videoId || videoId !== this.videoId) return;
    this.callbacks.onCaptionTracks(videoId, tracks);
  }

  public ingestVideoMeta(
    videoId: string,
    meta: {
      title?: string;
      channelName?: string;
      description?: string;
      tags?: string[];
      category?: string;
      structuredInfo?: import('../../shared/types').StructuredVideoInfoItem[];
      isLive?: boolean;
      isAgeRestricted?: boolean;
    }
  ): void {
    if (!this.active || !this.videoId || videoId !== this.videoId) return;
    let changed = false;
    if (meta.title && meta.title.trim() && meta.title.trim() !== this.title) {
      this.title = meta.title.trim();
      changed = true;
    }
    if (meta.channelName && meta.channelName.trim() && meta.channelName.trim() !== this.channelName) {
      this.channelName = meta.channelName.trim();
      changed = true;
    }
    if (
      meta.description &&
      meta.description.trim() &&
      meta.description.trim().length > this.description.length
    ) {
      this.description = meta.description.trim();
      changed = true;
    }
    if (meta.tags && meta.tags.length > 0) {
      const merged = [...this.tags];
      for (const tag of meta.tags) {
        const clean = tag.trim();
        if (clean && !merged.some((t) => t.toLocaleLowerCase() === clean.toLocaleLowerCase())) {
          merged.push(clean);
        }
      }
      if (merged.length !== this.tags.length) {
        this.tags = merged.slice(0, 40);
        changed = true;
      }
    }
    if (meta.category && meta.category !== this.category) {
      this.category = meta.category;
      if (!this.tags.some((t) => t.toLocaleLowerCase() === meta.category!.toLocaleLowerCase())) {
        this.tags = [...this.tags, meta.category];
      }
      changed = true;
    }
    if (meta.structuredInfo && meta.structuredInfo.length > 0) {
      const prevSig = this.structuredInfo.map((s) => `${s.kind}:${s.label}`).join('|');
      const nextStructured = mergeStructuredVideoInfo(this.structuredInfo, meta.structuredInfo);
      const nextSig = nextStructured.map((s) => `${s.kind}:${s.label}`).join('|');
      if (nextSig !== prevSig) {
        this.structuredInfo = nextStructured;
        changed = true;
      }
    }
    if (meta.isLive && !this.isLive) {
      this.isLive = true;
      changed = true;
    }
    if (meta.isAgeRestricted && !this.isAgeRestricted) {
      this.isAgeRestricted = true;
      changed = true;
    }
    if (changed) {
      this.callbacks.onWatchContext({
        videoId: this.videoId,
        title: this.title,
        channelName: this.channelName,
        url: window.location.href,
      });
      this.evaluateCurrentMetadata();
    }
  }

  public onCaptionPayloadReceived(
    videoId: string,
    rawPayload: string,
    format: 'json3' | 'xml'
  ): void {
    if (!this.active || !this.videoId || videoId !== this.videoId) return;
    this.callbacks.onCaptionPayload(videoId, rawPayload, format);
  }

  public onCaptionCuesReceived(videoId: string, cues: CaptionCue[]): void {
    if (!this.active || !this.videoId || videoId !== this.videoId) return;
    this.callbacks.onCaptionCues(videoId, cues);
  }

  public onCaptionMatchesReceived(videoId: string, matches: WatchCaptionMatch[]): void {
    if (!this.active || videoId !== this.videoId) return;
    this.captionsReceivedForVideo = true;
    this.captionMatches = matches;
    if (matches.length > 0 && !this.matchedFilterForVideo) {
      this.matchedFilterForVideo = true;
      this.callbacks.onPageStatsChanged?.();
    }
    this.checkCaptionMatchAtCurrentTime();
  }

  public onMetadataEvaluationResult(result: VideoEvaluationResult): void {
    if (!this.active || result.surface !== 'watch' || result.videoId !== this.videoId) return;
    if (!this.settings?.masterEnabled) return;
    if (this.ruleSetHash && result.ruleSetHash && result.ruleSetHash !== this.ruleSetHash) return;
    this.metadataEvaluatedForVideo = true;
    if (result.topFilter) {
      this.matchedFilterForVideo = true;
      this.triggerPauseIntervention(result.topFilter);
    }
    this.callbacks.onPageStatsChanged?.();
  }

  public onFrameMatchResult(videoId: string, match: RuleMatch | null): void {
    if (!this.active || videoId !== this.videoId || !match) return;
    if (!this.settings?.masterEnabled) return;
    this.matchedFilterForVideo = true;
    this.triggerPauseIntervention(match);
    this.callbacks.onPageStatsChanged?.();
  }

  private attachLiveCaptionObserver(): void {
    if (!this.active || this.liveCaptionObserver) return;
    const player = document.querySelector<HTMLElement>(YT_SELECTORS.watchPlayerContainer);
    if (!player) return;

    this.liveCaptionObserver = new MutationObserver(() => {
      if (this.liveCaptionTimer !== null) return;
      this.liveCaptionTimer = window.setTimeout(() => {
        this.liveCaptionTimer = null;
        this.emitVisibleLiveCaption();
      }, 150);
    });
    this.liveCaptionObserver.observe(player, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  public emitVisibleLiveCaption(): void {
    if (!this.active || !this.videoId || !this.settings?.masterEnabled) return;
    if (this.overlay.isVisible()) return;

    const segments = document.querySelectorAll('#movie_player .ytp-caption-segment');
    if (segments.length === 0) return;

    const rawText = [...segments]
      .map((el) => el.textContent ?? '')
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    const text = stripCaptionStageCues(rawText);

    if (!text || text === this.lastLiveCaptionSent) return;
    this.lastLiveCaptionSent = text;

    const videoEl =
      this.boundVideoEl ?? document.querySelector<HTMLVideoElement>(YT_SELECTORS.watchVideoElement);
    const timestampSec = videoEl?.currentTime ?? 0;
    this.callbacks.onLiveCaptionText(this.videoId, text, timestampSec);
  }

  private bindVideoAndMetadata(): void {
    if (!this.active || !this.videoId) return;

    const videoEl = document.querySelector<HTMLVideoElement>(YT_SELECTORS.watchVideoElement);
    if (videoEl && videoEl !== this.boundVideoEl) {
      if (this.boundVideoEl) {
        this.boundVideoEl.removeEventListener('timeupdate', this.onTimeUpdate);
        this.boundVideoEl.removeEventListener('play', this.onVideoPlay);
        this.boundVideoEl.removeEventListener('playing', this.onVideoFrameReady);
        this.boundVideoEl.removeEventListener('loadeddata', this.onVideoFrameReady);
        this.boundVideoEl.removeEventListener('canplay', this.onVideoFrameReady);
        this.boundVideoEl.removeEventListener('seeked', this.onVideoFrameReady);
      }
      this.boundVideoEl = videoEl;
      videoEl.addEventListener('timeupdate', this.onTimeUpdate);
      videoEl.addEventListener('play', this.onVideoPlay);
      videoEl.addEventListener('playing', this.onVideoFrameReady);
      videoEl.addEventListener('loadeddata', this.onVideoFrameReady);
      videoEl.addEventListener('canplay', this.onVideoFrameReady);
      videoEl.addEventListener('seeked', this.onVideoFrameReady);
    }
    if (this.overlay.isVisible() && videoEl && !videoEl.paused) {
      videoEl.pause();
    }

    const domTitle = document
      .querySelector(YT_SELECTORS.watchTitle)
      ?.textContent?.replace(/\s+/g, ' ')
      .trim();
    const docTitle = document.title.replace(/ - YouTube$/, '').trim();
    const titleText = domTitle || (docTitle && docTitle !== 'YouTube' ? docTitle : '');
    const channelText =
      document.querySelector(YT_SELECTORS.watchChannel)?.textContent?.replace(/\s+/g, ' ').trim() ||
      '';

    const domDescEl = document.querySelector(
      '#description-inline-expander yt-attributed-string, #description-inline-expander #expanded, ytd-watch-metadata #description-inline-expander'
    );
    const domDesc = domDescEl?.textContent?.replace(/\s+/g, ' ').trim() || '';

    let changed = titleText !== this.title || channelText !== this.channelName;
    if (titleText) this.title = titleText;
    if (channelText) this.channelName = channelText;
    if (!this.description && domDesc) {
      this.description = domDesc.slice(0, 2500);
      changed = true;
    }

    this.callbacks.onWatchContext({
      videoId: this.videoId,
      title: this.title,
      channelName: this.channelName,
      url: window.location.href,
    });

    if (changed && (this.title || this.description || this.tags.length > 0)) {
      this.evaluateCurrentMetadata();
    }
  }

  private evaluateCurrentMetadata(): void {
    if (!this.active || !this.videoId || !this.settings?.masterEnabled) return;
    this.callbacks.onEvaluateMetadata({
      videoId: this.videoId,
      surface: 'watch',
      title: this.title || this.videoId,
      channelName: this.channelName,
      description: this.description || undefined,
      tags: this.tags.length > 0 ? this.tags : undefined,
      category: this.category,
      structuredInfo: this.structuredInfo.length > 0 ? this.structuredInfo : undefined,
      isLive: this.isLive || undefined,
      isAgeRestricted: this.isAgeRestricted || undefined,
      thumbnailUrl: buildFallbackThumbnailUrl(this.videoId),
      videoUrl: window.location.href,
      priority: 0,
    });
  }

  private checkCaptionMatchAtCurrentTime(): void {
    if (!this.active || !this.settings?.masterEnabled) return;
    if (this.overlay.isVisible() || this.captionMatches.length === 0) return;

    const videoEl =
      this.boundVideoEl ?? document.querySelector<HTMLVideoElement>(YT_SELECTORS.watchVideoElement);
    const t = videoEl?.currentTime ?? 0;

    for (const item of this.captionMatches) {
      if (t >= item.startSec - 1.0 && t <= item.endSec + 2.5) {
        if (!this.dismissedRuleIds.has(item.match.ruleId)) {
          this.triggerPauseIntervention(item.match);
          return;
        }
      }
    }
  }

  private triggerPauseIntervention(match: RuleMatch): void {
    if (!this.active || !this.videoId) return;
    if (!this.matchedFilterForVideo) {
      this.matchedFilterForVideo = true;
      this.callbacks.onPageStatsChanged?.();
    }
    if (this.dismissedRuleIds.has(match.ruleId)) return;

    const handleContinue = (dismissedRuleId: string) => {
      // Per locked spec (3A): Dismiss this rule for the rest of the current video
      this.dismissedRuleIds.add(dismissedRuleId);
      const vid =
        this.boundVideoEl ??
        document.querySelector<HTMLVideoElement>(YT_SELECTORS.watchVideoElement);
      if (vid) {
        void vid.play().catch(() => {});
      }
    };

    if (this.overlay.isVisible()) {
      const currentMatch = this.overlay.getActiveMatch();
      if (currentMatch && match.score > currentMatch.score + 0.005) {
        this.overlay.show(match, handleContinue);
      }
      return;
    }

    const videoEl =
      this.boundVideoEl ?? document.querySelector<HTMLVideoElement>(YT_SELECTORS.watchVideoElement);
    if (videoEl && !videoEl.paused) {
      videoEl.pause();
    }

    this.callbacks.onRecordWatchPause(
      this.videoId,
      this.title || this.videoId,
      this.channelName,
      match
    );

    this.overlay.show(match, handleContinue);
  }

  private restartFrameSampler(): void {
    if (this.frameTimer !== null) {
      window.clearInterval(this.frameTimer);
      this.frameTimer = null;
    }
    if (!this.active || !this.settings?.masterEnabled) return;

    // Sample immediately upon activation rather than waiting a full interval (2s at 0.5 FPS)
    this.sampleCurrentFrame(true);

    const fps = Math.max(0.25, Math.min(2, this.settings.watchSampleFps || 0.5));
    const intervalMs = Math.round(1000 / fps);

    this.frameTimer = window.setInterval(() => {
      this.sampleCurrentFrame(false);
    }, intervalMs);
  }

  private sampleCurrentFrame(allowInitialPausedFrame = false): void {
    if (!this.active || !this.videoId || this.drmBlockedFrames || this.overlay.isVisible()) return;
    if (document.hidden) return;

    const now = performance.now();
    if (now - this.lastFrameSampleAt < MIN_FRAME_SAMPLE_GAP_MS) return;

    const video =
      this.boundVideoEl ?? document.querySelector<HTMLVideoElement>(YT_SELECTORS.watchVideoElement);
    if (!video || video.ended || video.readyState < 2) return;
    if (video.videoWidth === 0 || video.videoHeight === 0) return;

    // Allow immediate check of the opening / seeked frame even if paused,
    // but avoid re-sampling the exact same paused timestamp on interval ticks.
    if (video.paused) {
      if (!allowInitialPausedFrame) return;
      if (Math.abs(video.currentTime - this.lastSampledVideoTime) < 0.05) return;
    }

    try {
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const scale = Math.min(
        FRAME_CAPTURE_MAX_SIDE / Math.max(vw, vh),
        FRAME_CAPTURE_MIN_SIDE / Math.min(vw, vh)
      );
      const targetW = Math.max(64, Math.round(vw * scale));
      const targetH = Math.max(64, Math.round(vh * scale));

      if (!this.captureCanvas) {
        this.captureCanvas = document.createElement('canvas');
      }
      if (this.captureCanvas.width !== targetW || this.captureCanvas.height !== targetH) {
        this.captureCanvas.width = targetW;
        this.captureCanvas.height = targetH;
      }
      const ctx = this.captureCanvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;

      ctx.drawImage(video, 0, 0, targetW, targetH);

      // Detect DRM black frames by sampling 4 interior pixels
      const sx = Math.max(1, Math.floor(targetW / 4));
      const sy = Math.max(1, Math.floor(targetH / 4));
      const sample = ctx.getImageData(sx, sy, 2, 2).data;
      const sum = sample[0] + sample[1] + sample[2] + sample[4] + sample[5] + sample[6];
      if (sum === 0) {
        this.consecutiveBlankFrames++;
        if (this.consecutiveBlankFrames >= 5) {
          this.drmBlockedFrames = true;
          this.callbacks.onDiagnostic?.(
            'info',
            'watch_drm_or_blank_frames_blocked',
            'Paused /watch frame sampling after 5 consecutive blank/DRM frames',
            {
              videoId: this.videoId,
              reason: 'blank_frames',
            }
          );
          return;
        }
      } else {
        this.consecutiveBlankFrames = 0;
      }

      this.lastFrameSampleAt = now;
      this.lastSampledVideoTime = video.currentTime;
      const dataUrl = this.captureCanvas.toDataURL('image/jpeg', 0.72);
      this.callbacks.onSampleFrame(this.videoId, video.currentTime, dataUrl);
    } catch {
      this.drmBlockedFrames = true;
      this.callbacks.onDiagnostic?.(
        'info',
        'watch_drm_or_blank_frames_blocked',
        'Paused /watch frame sampling due to cross-origin/DRM canvas restriction',
        {
          videoId: this.videoId,
          reason: 'canvas_restricted',
        }
      );
    }
  }
}
