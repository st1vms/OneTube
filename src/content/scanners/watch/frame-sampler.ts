import type { DiagnosticLevel } from '../../../shared/types';
import { YT_SELECTORS } from '../../selectors';

const FRAME_CAPTURE_MIN_SIDE = 160;
const FRAME_CAPTURE_MAX_SIDE = 224;
const MIN_FRAME_SAMPLE_GAP_MS = 450;
const FRAME_IN_FLIGHT_TIMEOUT_MS = 5000;
const LUMA_GRID_W = 16;
const LUMA_GRID_H = 9;
const LUMA_DIFF_THRESHOLD = 4.5;
const MAX_STATIC_FRAME_SKIP_MS = 10000;

export interface WatchFrameSamplerHooks {
  isActive: () => boolean;
  getVideoId: () => string | null;
  isMasterEnabled: () => boolean;
  isOverlayVisible: () => boolean;
  hasActiveWatchVisualRules: () => boolean;
  getWatchSampleFps: () => number;
  getBoundVideoElement: () => HTMLVideoElement | null;
  onSampleFrame: (videoId: string, timestampSec: number, frameBase64: string) => void;
  onDiagnostic?: (
    level: DiagnosticLevel,
    event: string,
    message: string,
    data?: Record<string, unknown>
  ) => void;
}

export class WatchFrameSampler {
  private readonly hooks: WatchFrameSamplerHooks;
  private frameTimer: number | null = null;
  private captureCanvas: HTMLCanvasElement | null = null;
  private lumaCanvas: HTMLCanvasElement | null = null;
  private lastSentLuma: Uint8Array | null = null;
  private lastSentFrameAt = 0;
  private frameInFlight = false;
  private frameInFlightAt = 0;
  private drmBlockedFrames = false;
  private consecutiveBlankFrames = 0;
  private lastFrameSampleAt = 0;
  private lastSampledVideoTime = -1;

  constructor(hooks: WatchFrameSamplerHooks) {
    this.hooks = hooks;
  }

  public resetForNewVideo(): void {
    this.drmBlockedFrames = false;
    this.consecutiveBlankFrames = 0;
    this.lastFrameSampleAt = 0;
    this.lastSampledVideoTime = -1;
    this.lastSentLuma = null;
    this.lastSentFrameAt = 0;
    this.frameInFlight = false;
    this.frameInFlightAt = 0;
  }

  public resetOnStop(): void {
    this.stop();
    this.lastSentLuma = null;
    this.lastSentFrameAt = 0;
    this.frameInFlight = false;
    this.frameInFlightAt = 0;
  }

  public resetDiffAndInFlight(): void {
    this.lastSentLuma = null;
    this.frameInFlight = false;
  }

  public clearInFlight(): void {
    this.frameInFlight = false;
  }

  public resetLastSampledVideoTime(): void {
    this.lastSampledVideoTime = -1;
  }

  public stop(): void {
    if (this.frameTimer !== null) {
      window.clearInterval(this.frameTimer);
      this.frameTimer = null;
    }
  }

  public restart(): void {
    this.stop();
    if (
      !this.hooks.isActive() ||
      !this.hooks.isMasterEnabled() ||
      !this.hooks.hasActiveWatchVisualRules()
    ) {
      return;
    }

    // Sample immediately upon activation rather than waiting a full interval (2s at 0.5 FPS)
    this.sampleCurrentFrame(true, false);

    const fps = Math.max(0.25, Math.min(2, this.hooks.getWatchSampleFps() || 0.5));
    const intervalMs = Math.round(1000 / fps);

    this.frameTimer = window.setInterval(() => {
      this.sampleCurrentFrame(false, false);
    }, intervalMs);
  }

  public sampleCurrentFrame(allowInitialPausedFrame = false, forceDiffBypass = false): void {
    const videoId = this.hooks.getVideoId();
    if (
      !this.hooks.isActive() ||
      !videoId ||
      !this.hooks.isMasterEnabled() ||
      this.drmBlockedFrames ||
      this.hooks.isOverlayVisible() ||
      !this.hooks.hasActiveWatchVisualRules()
    ) {
      return;
    }
    if (document.hidden) return;

    const now = performance.now();
    if (
      !forceDiffBypass &&
      this.frameInFlight &&
      now - this.frameInFlightAt < FRAME_IN_FLIGHT_TIMEOUT_MS
    ) {
      return;
    }
    if (!forceDiffBypass && now - this.lastFrameSampleAt < MIN_FRAME_SAMPLE_GAP_MS) return;

    const video =
      this.hooks.getBoundVideoElement() ??
      document.querySelector<HTMLVideoElement>(YT_SELECTORS.watchVideoElement);
    if (!video || video.ended || video.readyState < 2) return;
    if (video.videoWidth === 0 || video.videoHeight === 0) return;

    // Allow immediate check of the opening / seeked frame even if paused,
    // but avoid re-sampling the exact same paused timestamp on interval ticks.
    if (video.paused) {
      if (!allowInitialPausedFrame) return;
      if (!forceDiffBypass && Math.abs(video.currentTime - this.lastSampledVideoTime) < 0.05) {
        return;
      }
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

      if (!this.lumaCanvas) {
        this.lumaCanvas = document.createElement('canvas');
        this.lumaCanvas.width = LUMA_GRID_W;
        this.lumaCanvas.height = LUMA_GRID_H;
      }
      const lumaCtx = this.lumaCanvas.getContext('2d', { willReadFrequently: true });
      let currentLuma: Uint8Array | null = null;
      let sampleIsBlank = false;
      if (lumaCtx) {
        lumaCtx.drawImage(this.captureCanvas, 0, 0, LUMA_GRID_W, LUMA_GRID_H);
        const rgba = lumaCtx.getImageData(0, 0, LUMA_GRID_W, LUMA_GRID_H).data;
        const n = LUMA_GRID_W * LUMA_GRID_H;
        currentLuma = new Uint8Array(n);
        // Check two interior cells for DRM blank frames while computing 16x9 luma grid
        const c1 = (4 * LUMA_GRID_W + 4) * 4;
        const c2 = (4 * LUMA_GRID_W + 8) * 4;
        sampleIsBlank =
          rgba[c1] + rgba[c1 + 1] + rgba[c1 + 2] + rgba[c2] + rgba[c2 + 1] + rgba[c2 + 2] === 0;
        for (let i = 0; i < n; i++) {
          const p = i * 4;
          currentLuma[i] = (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
        }
      } else {
        const sx = Math.max(1, Math.floor(targetW / 4));
        const sy = Math.max(1, Math.floor(targetH / 4));
        const sample = ctx.getImageData(sx, sy, 2, 2).data;
        sampleIsBlank =
          sample[0] + sample[1] + sample[2] + sample[4] + sample[5] + sample[6] === 0;
      }

      if (sampleIsBlank) {
        this.consecutiveBlankFrames++;
        if (this.consecutiveBlankFrames >= 5) {
          this.drmBlockedFrames = true;
          this.hooks.onDiagnostic?.(
            'info',
            'watch_drm_or_blank_frames_blocked',
            'Paused /watch frame sampling after 5 consecutive blank/DRM frames',
            {
              videoId,
              reason: 'blank_frames',
            }
          );
          return;
        }
      } else {
        this.consecutiveBlankFrames = 0;
      }

      if (
        currentLuma &&
        this.lastSentLuma &&
        this.lastSentLuma.length === currentLuma.length &&
        !forceDiffBypass &&
        now - this.lastSentFrameAt < MAX_STATIC_FRAME_SKIP_MS
      ) {
        let absDiff = 0;
        for (let i = 0; i < currentLuma.length; i++) {
          absDiff += Math.abs(currentLuma[i] - this.lastSentLuma[i]);
        }
        if (absDiff / currentLuma.length < LUMA_DIFF_THRESHOLD) {
          this.lastFrameSampleAt = now;
          this.lastSampledVideoTime = video.currentTime;
          return;
        }
      }

      this.lastFrameSampleAt = now;
      this.lastSampledVideoTime = video.currentTime;
      this.lastSentLuma = currentLuma;
      this.lastSentFrameAt = now;
      this.frameInFlight = true;
      this.frameInFlightAt = now;
      const dataUrl = this.captureCanvas.toDataURL('image/jpeg', 0.68);
      this.hooks.onSampleFrame(videoId, video.currentTime, dataUrl);
    } catch {
      this.drmBlockedFrames = true;
      this.hooks.onDiagnostic?.(
        'info',
        'watch_drm_or_blank_frames_blocked',
        'Paused /watch frame sampling due to cross-origin/DRM canvas restriction',
        {
          videoId,
          reason: 'canvas_restricted',
        }
      );
    }
  }
}
