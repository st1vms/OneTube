import type {
  CaptionCue,
  CaptionTrackInfo,
  ExtensionSettings,
  RuleMatch,
  VideoCardInput,
  VideoEvaluationResult,
  WatchCaptionMatch,
  WatchContext,
} from '../../shared/types';
import { WatchOverlayController } from '../renderers/watch-overlay';
import { buildFallbackThumbnailUrl, extractVideoIdFromUrl, YT_SELECTORS } from '../selectors';

const FRAME_CAPTURE_SIZE = 224;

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
}

export class WatchPageMonitor {
  private readonly callbacks: WatchMonitorCallbacks;
  private readonly overlay = new WatchOverlayController();

  private active = false;
  private videoId: string | null = null;
  private title = '';
  private channelName = '';
  private settings: ExtensionSettings | null = null;
  private ruleSetHash = '';
  private captionMatches: WatchCaptionMatch[] = [];
  private dismissedRuleIds = new Set<string>();
  private lastLiveCaptionSent = '';

  private frameTimer: number | null = null;
  private metadataTimer: number | null = null;
  private liveCaptionTimer: number | null = null;
  private liveCaptionObserver: MutationObserver | null = null;
  private boundVideoEl: HTMLVideoElement | null = null;
  private captureCanvas: HTMLCanvasElement | null = null;
  private drmBlockedFrames = false;
  private consecutiveBlankFrames = 0;

  private readonly onTimeUpdate = () => {
    this.checkCaptionMatchAtCurrentTime();
  };

  private readonly onVideoPlay = () => {
    if (this.overlay.isVisible() && this.boundVideoEl && !this.boundVideoEl.paused) {
      this.boundVideoEl.pause();
    }
  };

  constructor(callbacks: WatchMonitorCallbacks) {
    this.callbacks = callbacks;
  }

  public start(settings: ExtensionSettings, ruleSetHash = ''): void {
    const newVideoId = extractVideoIdFromUrl(window.location.href);
    this.settings = settings;
    if (ruleSetHash) this.ruleSetHash = ruleSetHash;

    if (this.active && this.videoId === newVideoId) {
      this.restartFrameSampler();
      return;
    }

    this.stop();
    if (!newVideoId) return;

    this.active = true;
    this.videoId = newVideoId;
    this.dismissedRuleIds.clear();
    this.captionMatches = [];
    this.lastLiveCaptionSent = '';
    this.drmBlockedFrames = false;
    this.consecutiveBlankFrames = 0;

    this.bindVideoAndMetadata();
    this.attachLiveCaptionObserver();
    this.callbacks.onRecheckCaptions(newVideoId);

    // Re-check shortly after SPA hydration fills in title/channel/player
    this.metadataTimer = window.setTimeout(() => {
      this.bindVideoAndMetadata();
      this.attachLiveCaptionObserver();
      if (this.videoId === newVideoId && this.captionMatches.length === 0) {
        this.callbacks.onRecheckCaptions(newVideoId);
      }
    }, 900);
    this.restartFrameSampler();
  }

  public stop(): void {
    this.active = false;
    if (this.frameTimer !== null) {
      window.clearInterval(this.frameTimer);
      this.frameTimer = null;
    }
    if (this.metadataTimer !== null) {
      window.clearTimeout(this.metadataTimer);
      this.metadataTimer = null;
    }
    if (this.liveCaptionTimer !== null) {
      window.clearTimeout(this.liveCaptionTimer);
      this.liveCaptionTimer = null;
    }
    this.liveCaptionObserver?.disconnect();
    this.liveCaptionObserver = null;

    if (this.boundVideoEl) {
      this.boundVideoEl.removeEventListener('timeupdate', this.onTimeUpdate);
      this.boundVideoEl.removeEventListener('play', this.onVideoPlay);
      this.boundVideoEl = null;
    }
    this.overlay.hide();
    this.videoId = null;
    this.captionMatches = [];
    this.dismissedRuleIds.clear();
    this.lastLiveCaptionSent = '';
    this.callbacks.onWatchContext(null);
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
      return;
    }

    this.bindVideoAndMetadata();
    this.attachLiveCaptionObserver();
    this.restartFrameSampler();
    this.evaluateCurrentMetadata();

    // Immediately re-evaluate full video captions & any currently rendered CC line
    // whenever the user adds or edits rules while watching!
    if (hashChanged || this.captionMatches.length === 0) {
      this.captionMatches = [];
      this.lastLiveCaptionSent = '';
      this.callbacks.onRecheckCaptions(this.videoId);
      this.emitVisibleLiveCaption();
    }
  }

  public onCaptionTracksReceived(videoId: string, tracks: CaptionTrackInfo[]): void {
    if (!this.active || !this.videoId || videoId !== this.videoId) return;
    this.callbacks.onCaptionTracks(videoId, tracks);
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
    this.captionMatches = matches;
    this.checkCaptionMatchAtCurrentTime();
  }

  public onMetadataEvaluationResult(result: VideoEvaluationResult): void {
    if (!this.active || result.surface !== 'watch' || result.videoId !== this.videoId) return;
    if (!this.settings?.masterEnabled) return;
    if (this.ruleSetHash && result.ruleSetHash && result.ruleSetHash !== this.ruleSetHash) return;
    if (result.topFilter) {
      this.triggerPauseIntervention(result.topFilter);
    }
  }

  public onFrameMatchResult(videoId: string, match: RuleMatch | null): void {
    if (!this.active || videoId !== this.videoId || !match) return;
    if (!this.settings?.masterEnabled) return;
    this.triggerPauseIntervention(match);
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
      }, 180);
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

    const text = [...segments]
      .map((el) => el.textContent ?? '')
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();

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
      }
      this.boundVideoEl = videoEl;
      videoEl.addEventListener('timeupdate', this.onTimeUpdate);
      videoEl.addEventListener('play', this.onVideoPlay);
    }

    const titleText =
      document.querySelector(YT_SELECTORS.watchTitle)?.textContent?.replace(/\s+/g, ' ').trim() ||
      document.title.replace(/ - YouTube$/, '').trim();
    const channelText =
      document.querySelector(YT_SELECTORS.watchChannel)?.textContent?.replace(/\s+/g, ' ').trim() ||
      '';

    const changed = titleText !== this.title || channelText !== this.channelName;
    this.title = titleText;
    this.channelName = channelText;

    this.callbacks.onWatchContext({
      videoId: this.videoId,
      title: this.title,
      channelName: this.channelName,
      url: window.location.href,
    });

    if (changed && this.title) {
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
      thumbnailUrl: buildFallbackThumbnailUrl(this.videoId),
      videoUrl: window.location.href,
      priority: 0,
    });
  }

  private checkCaptionMatchAtCurrentTime(): void {
    if (!this.active || !this.settings?.masterEnabled || !this.boundVideoEl) return;
    if (this.overlay.isVisible() || this.captionMatches.length === 0) return;

    const t = this.boundVideoEl.currentTime;
    for (const item of this.captionMatches) {
      if (t >= item.startSec - 0.5 && t <= item.endSec + 1.5) {
        if (!this.dismissedRuleIds.has(item.match.ruleId)) {
          this.triggerPauseIntervention(item.match);
          return;
        }
      }
    }
  }

  private triggerPauseIntervention(match: RuleMatch): void {
    if (!this.active || !this.videoId) return;
    if (this.dismissedRuleIds.has(match.ruleId)) return;
    if (this.overlay.isVisible()) return;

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

    this.overlay.show(match, (dismissedRuleId) => {
      // Per locked spec (3A): Dismiss this rule for the rest of the current video
      this.dismissedRuleIds.add(dismissedRuleId);
      const vid =
        this.boundVideoEl ??
        document.querySelector<HTMLVideoElement>(YT_SELECTORS.watchVideoElement);
      if (vid) {
        void vid.play().catch(() => {});
      }
    });
  }

  private restartFrameSampler(): void {
    if (this.frameTimer !== null) {
      window.clearInterval(this.frameTimer);
      this.frameTimer = null;
    }
    if (!this.active || !this.settings?.masterEnabled) return;

    const fps = Math.max(0.25, Math.min(2, this.settings.watchSampleFps || 0.5));
    const intervalMs = Math.round(1000 / fps);

    this.frameTimer = window.setInterval(() => {
      this.sampleCurrentFrame();
    }, intervalMs);
  }

  private sampleCurrentFrame(): void {
    if (!this.active || !this.videoId || this.drmBlockedFrames || this.overlay.isVisible()) return;
    if (document.hidden) return;

    const video =
      this.boundVideoEl ?? document.querySelector<HTMLVideoElement>(YT_SELECTORS.watchVideoElement);
    if (!video || video.paused || video.ended || video.readyState < 2) return;
    if (video.videoWidth === 0 || video.videoHeight === 0) return;

    try {
      if (!this.captureCanvas) {
        this.captureCanvas = document.createElement('canvas');
        this.captureCanvas.width = FRAME_CAPTURE_SIZE;
        this.captureCanvas.height = FRAME_CAPTURE_SIZE;
      }
      const ctx = this.captureCanvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;

      ctx.drawImage(video, 0, 0, FRAME_CAPTURE_SIZE, FRAME_CAPTURE_SIZE);

      // Detect DRM black frames by sampling 4 pixels
      const sample = ctx.getImageData(40, 40, 2, 2).data;
      const sum = sample[0] + sample[1] + sample[2] + sample[4] + sample[5] + sample[6];
      if (sum === 0) {
        this.consecutiveBlankFrames++;
        if (this.consecutiveBlankFrames >= 5) {
          this.drmBlockedFrames = true;
          return;
        }
      } else {
        this.consecutiveBlankFrames = 0;
      }

      const dataUrl = this.captureCanvas.toDataURL('image/jpeg', 0.72);
      this.callbacks.onSampleFrame(this.videoId, video.currentTime, dataUrl);
    } catch {
      this.drmBlockedFrames = true;
    }
  }
}
