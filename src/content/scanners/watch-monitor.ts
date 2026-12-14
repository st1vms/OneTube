import { mergeStructuredVideoInfo, stripCaptionStageCues } from '../../shared/description-utils';
import { getModelPack } from '../../shared/model-catalog';
import type {
  CaptionCue,
  CaptionTrackInfo,
  DiagnosticLevel,
  ExtensionSettings,
  Rule,
  RuleMatch,
  VideoCardInput,
  VideoEvaluationResult,
  WatchCaptionMatch,
  WatchContext,
} from '../../shared/types';
import { WatchOverlayController } from '../renderers/watch-overlay';
import { buildFallbackThumbnailUrl, extractVideoIdFromUrl, YT_SELECTORS } from '../selectors';

const FRAME_CAPTURE_MIN_SIDE = 160;
const FRAME_CAPTURE_MAX_SIDE = 224;
const MIN_FRAME_SAMPLE_GAP_MS = 450;
const FRAME_IN_FLIGHT_TIMEOUT_MS = 5000;
const LUMA_GRID_W = 16;
const LUMA_GRID_H = 9;
const LUMA_DIFF_THRESHOLD = 4.5;
const MAX_STATIC_FRAME_SKIP_MS = 10000;
const LIVE_CAPTION_DEBOUNCE_MS = 450;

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
  private rules: Rule[] | null = null;
  private ruleSetHash = '';
  private noWatchVisualVectorsForHash = '';
  private hasAuthoritativeMetaTitle = false;
  private hasAuthoritativeMetaChannel = false;
  private hasPageAuthoritativeMeta = false;
  private lastDispatchedMetaSig = '';
  private captionMatches: WatchCaptionMatch[] = [];
  private captionsReceivedForVideo = false;
  private captionSignalSentForVideo = false;
  private metadataEvaluatedForVideo = false;
  private matchedFilterForVideo = false;
  private dismissedRuleIds = new Set<string>();
  private lastLiveCaptionSent = '';
  private lastLiveCaptionSentAt = 0;

  private frameTimer: number | null = null;
  private retryTimers: number[] = [];
  private liveCaptionTimer: number | null = null;
  private liveCaptionObserver: MutationObserver | null = null;
  private liveCaptionObserverTarget: Element | null = null;
  private boundVideoEl: HTMLVideoElement | null = null;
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
    this.sampleCurrentFrame(true, false);
  };

  private readonly onVideoFrameReady = () => {
    this.bindVideoAndMetadata();
    this.checkCaptionMatchAtCurrentTime();
    this.emitVisibleLiveCaption();
    this.sampleCurrentFrame(true, false);
  };

  private readonly onVideoSeeked = () => {
    this.bindVideoAndMetadata();
    this.checkCaptionMatchAtCurrentTime();
    this.emitVisibleLiveCaption();
    this.sampleCurrentFrame(true, true);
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

  private hasWatchFilterRules(): boolean {
    if (this.rules === null) return true;
    return this.rules.some((r) => r.enabled && r.type === 'filter' && r.surfaces.watch);
  }

  private hasActiveWatchVisualRules(): boolean {
    if (
      this.settings &&
      (!this.settings.aiEnabled || !getModelPack(this.settings.modelPack).supportsVision)
    ) {
      return false;
    }
    if (this.noWatchVisualVectorsForHash && this.noWatchVisualVectorsForHash === this.ruleSetHash) {
      return false;
    }
    if (this.rules === null) return true;
    return this.rules.some(
      (r) =>
        r.enabled &&
        r.type === 'filter' &&
        r.surfaces.watch &&
        r.modalities.visual &&
        !this.dismissedRuleIds.has(r.id)
    );
  }

  private hasActiveWatchCaptionRules(): boolean {
    if (this.rules === null) return true;
    return this.rules.some(
      (r) =>
        r.enabled &&
        r.type === 'filter' &&
        r.surfaces.watch &&
        Boolean(r.modalities.captions) &&
        !this.dismissedRuleIds.has(r.id)
    );
  }

  private stopFrameSampling(): void {
    if (this.frameTimer !== null) {
      window.clearInterval(this.frameTimer);
      this.frameTimer = null;
    }
  }

  private disconnectLiveCaptionObserver(): void {
    if (this.liveCaptionTimer !== null) {
      window.clearTimeout(this.liveCaptionTimer);
      this.liveCaptionTimer = null;
    }
    this.liveCaptionObserver?.disconnect();
    this.liveCaptionObserver = null;
    this.liveCaptionObserverTarget = null;
  }

  public start(settings: ExtensionSettings, ruleSetHash = '', rules?: Rule[]): void {
    const newVideoId = extractVideoIdFromUrl(window.location.href);
    this.settings = settings;
    if (rules !== undefined) {
      this.rules = rules;
    }
    if (ruleSetHash) this.ruleSetHash = ruleSetHash;

    if (this.active && this.videoId === newVideoId) {
      this.bindVideoAndMetadata();
      if (this.settings?.masterEnabled) {
        this.attachLiveCaptionObserver();
        this.lastSampledVideoTime = -1;
    this.restartFrameSampler();
      } else {
        this.stopFrameSampling();
        this.disconnectLiveCaptionObserver();
      }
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
    this.hasAuthoritativeMetaTitle = false;
    this.hasAuthoritativeMetaChannel = false;
    this.hasPageAuthoritativeMeta = false;
    this.lastDispatchedMetaSig = '';
    this.dismissedRuleIds.clear();
    this.captionMatches = [];
    this.captionsReceivedForVideo = false;
    this.captionSignalSentForVideo = false;
    this.metadataEvaluatedForVideo = false;
    this.lastLiveCaptionSent = '';
    this.lastLiveCaptionSentAt = 0;
    this.drmBlockedFrames = false;
    this.consecutiveBlankFrames = 0;
    this.lastFrameSampleAt = 0;
    this.lastSampledVideoTime = -1;
    this.lastSentLuma = null;
    this.lastSentFrameAt = 0;
    this.frameInFlight = false;
    this.frameInFlightAt = 0;

    this.bindVideoAndMetadata();
    if (this.settings?.masterEnabled && this.hasActiveWatchCaptionRules()) {
      this.attachLiveCaptionObserver();
      this.callbacks.onRecheckCaptions(newVideoId);
      this.emitVisibleLiveCaption();
    }
    this.lastSampledVideoTime = -1;
    this.restartFrameSampler();

    // Fast progressive retries while YouTube SPA hydrates player, video frame, and caption tracks
    for (const delayMs of [250, 850, 2200]) {
      const timerId = window.setTimeout(() => {
        if (!this.active || this.videoId !== newVideoId) return;
        this.bindVideoAndMetadata();
        if (!this.settings?.masterEnabled) return;
        if (this.hasActiveWatchCaptionRules()) {
          this.attachLiveCaptionObserver();
          this.emitVisibleLiveCaption();
          if (
            !this.captionsReceivedForVideo &&
            (!this.captionSignalSentForVideo || delayMs >= 2000)
          ) {
            this.callbacks.onRecheckCaptions(newVideoId);
          }
        }
        this.sampleCurrentFrame(true, false);
        if (
          delayMs >= 2000 &&
          !this.metadataEvaluatedForVideo &&
          (this.title || this.description || this.tags.length > 0)
        ) {
          this.evaluateCurrentMetadata();
        }
      }, delayMs);
      this.retryTimers.push(timerId);
    }
  }

  public stop(): void {
    this.active = false;
    this.stopFrameSampling();
    this.clearRetryTimers();
    this.disconnectLiveCaptionObserver();

    if (this.boundVideoEl) {
      this.boundVideoEl.removeEventListener('timeupdate', this.onTimeUpdate);
      this.boundVideoEl.removeEventListener('play', this.onVideoPlay);
      this.boundVideoEl.removeEventListener('playing', this.onVideoFrameReady);
      this.boundVideoEl.removeEventListener('loadeddata', this.onVideoFrameReady);
      this.boundVideoEl.removeEventListener('canplay', this.onVideoFrameReady);
      this.boundVideoEl.removeEventListener('seeked', this.onVideoSeeked);
      this.boundVideoEl = null;
    }
    this.overlay.hide();
    this.videoId = null;
    this.category = undefined;
    this.isLive = false;
    this.isAgeRestricted = false;
    this.hasAuthoritativeMetaTitle = false;
    this.hasAuthoritativeMetaChannel = false;
    this.hasPageAuthoritativeMeta = false;
    this.lastDispatchedMetaSig = '';
    this.captionMatches = [];
    this.captionsReceivedForVideo = false;
    this.captionSignalSentForVideo = false;
    this.metadataEvaluatedForVideo = false;
    this.matchedFilterForVideo = false;
    this.dismissedRuleIds.clear();
    this.lastLiveCaptionSent = '';
    this.lastLiveCaptionSentAt = 0;
    this.lastSentLuma = null;
    this.lastSentFrameAt = 0;
    this.frameInFlight = false;
    this.frameInFlightAt = 0;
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

  public onRulesOrSettingsUpdated(
    settings: ExtensionSettings,
    ruleSetHash: string,
    rules?: Rule[]
  ): void {
    const hashChanged = ruleSetHash !== this.ruleSetHash;
    this.settings = settings;
    if (rules !== undefined) {
      this.rules = rules;
    }
    this.ruleSetHash = ruleSetHash;
    this.noWatchVisualVectorsForHash = '';
    this.lastDispatchedMetaSig = '';
    this.lastSentLuma = null;
    this.frameInFlight = false;
    if (!this.active || !this.videoId) return;

    if (!settings.masterEnabled) {
      this.overlay.hide();
      this.stopFrameSampling();
      this.disconnectLiveCaptionObserver();
      this.callbacks.onPageStatsChanged?.();
      return;
    }

    this.metadataEvaluatedForVideo = false;
    if (hashChanged) {
      this.matchedFilterForVideo = false;
      this.callbacks.onPageStatsChanged?.();
    }
    this.bindVideoAndMetadata();
    if (this.hasActiveWatchCaptionRules()) {
      this.attachLiveCaptionObserver();
    } else {
      this.disconnectLiveCaptionObserver();
    }
    this.lastSampledVideoTime = -1;
    this.restartFrameSampler();
    if (this.hasWatchFilterRules()) {
      this.evaluateCurrentMetadata();
    }

    // Immediately re-evaluate full video captions, live CC line, and current frame
    // whenever the user adds or edits rules (or when Smart AI finishes loading)!
    if (
      this.hasActiveWatchCaptionRules() &&
      (hashChanged || !this.captionsReceivedForVideo || this.captionMatches.length === 0)
    ) {
      this.captionMatches = [];
      this.captionsReceivedForVideo = false;
      this.lastLiveCaptionSent = '';
      this.lastLiveCaptionSentAt = 0;
      this.callbacks.onRecheckCaptions(this.videoId);
      this.emitVisibleLiveCaption();
    }
  }

  public refresh(): void {
    if (!this.active || !this.videoId || !this.settings?.masterEnabled) return;
    this.bindVideoAndMetadata();
    if (this.hasActiveWatchCaptionRules()) {
      this.attachLiveCaptionObserver();
      this.emitVisibleLiveCaption();
      if (!this.captionsReceivedForVideo) {
        this.callbacks.onRecheckCaptions(this.videoId);
      }
    } else {
      this.disconnectLiveCaptionObserver();
    }
    if (!this.metadataEvaluatedForVideo && (this.title || this.description || this.tags.length > 0)) {
      this.evaluateCurrentMetadata();
    }
    this.sampleCurrentFrame(true, false);
  }

  public onCaptionTracksReceived(videoId: string, tracks: CaptionTrackInfo[]): void {
    if (!this.active || !this.videoId || videoId !== this.videoId) return;
    this.captionSignalSentForVideo = true;
    if (!this.hasActiveWatchCaptionRules()) return;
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
      metadataFromPage?: boolean;
    }
  ): void {
    if (!this.active || !this.videoId || videoId !== this.videoId) return;
    let changed = false;
    if (meta.metadataFromPage && !this.hasPageAuthoritativeMeta) {
      this.hasPageAuthoritativeMeta = true;
      changed = true;
    }
    if (meta.title && meta.title.trim()) {
      const nextTitle = meta.title.trim();
      this.hasAuthoritativeMetaTitle = true;
      if (nextTitle !== this.title) {
        this.title = nextTitle;
        changed = true;
      }
    }
    if (meta.channelName && meta.channelName.trim()) {
      const nextChannel = meta.channelName.trim();
      this.hasAuthoritativeMetaChannel = true;
      if (nextChannel !== this.channelName) {
        this.channelName = nextChannel;
        changed = true;
      }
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
    this.captionSignalSentForVideo = true;
    if (!this.hasActiveWatchCaptionRules()) return;
    this.callbacks.onCaptionPayload(videoId, rawPayload, format);
  }

  public onCaptionCuesReceived(videoId: string, cues: CaptionCue[]): void {
    if (!this.active || !this.videoId || videoId !== this.videoId) return;
    this.captionSignalSentForVideo = true;
    if (!this.hasActiveWatchCaptionRules()) return;
    this.callbacks.onCaptionCues(videoId, cues);
  }

  public onCaptionMatchesReceived(videoId: string, matches: WatchCaptionMatch[]): void {
    if (!this.active || videoId !== this.videoId) return;
    this.captionsReceivedForVideo = true;
    this.captionMatches = matches;
    if (!this.isLive) {
      this.disconnectLiveCaptionObserver();
    }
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

  public onFrameMatchResult(
    videoId: string,
    match: RuleMatch | null,
    meta?: { source?: 'frame' | 'live_caption'; noVisualVectors?: boolean }
  ): void {
    if (!this.active || videoId !== this.videoId) return;
    if (meta?.source !== 'live_caption') {
      this.frameInFlight = false;
    }
    if (meta?.noVisualVectors && this.ruleSetHash) {
      this.noWatchVisualVectorsForHash = this.ruleSetHash;
      this.stopFrameSampling();
    }
    if (!match || !this.settings?.masterEnabled) return;
    this.matchedFilterForVideo = true;
    this.triggerPauseIntervention(match);
    this.callbacks.onPageStatsChanged?.();
  }

  private attachLiveCaptionObserver(): void {
    if (!this.active || !this.settings?.masterEnabled || !this.hasActiveWatchCaptionRules()) return;
    if (this.captionsReceivedForVideo && !this.isLive) return;
    const player = document.querySelector<HTMLElement>(YT_SELECTORS.watchPlayerContainer);
    if (!player) return;
    const captionContainer = player.querySelector<HTMLElement>('.ytp-caption-window-container');
    const target = captionContainer ?? player;

    if (this.liveCaptionObserver) {
      if (this.liveCaptionObserverTarget === target) return;
      this.disconnectLiveCaptionObserver();
    }

    this.liveCaptionObserverTarget = target;
    this.liveCaptionObserver = new MutationObserver(() => {
      if (this.liveCaptionTimer !== null) return;
      this.liveCaptionTimer = window.setTimeout(() => {
        this.liveCaptionTimer = null;
        this.emitVisibleLiveCaption();
      }, LIVE_CAPTION_DEBOUNCE_MS);
    });
    this.liveCaptionObserver.observe(target, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  public emitVisibleLiveCaption(): void {
    if (!this.active || !this.videoId || !this.settings?.masterEnabled) return;
    if (this.overlay.isVisible() || !this.hasActiveWatchCaptionRules()) return;
    if (this.captionsReceivedForVideo && !this.isLive) return;

    const segments = document.querySelectorAll('#movie_player .ytp-caption-segment');
    if (segments.length === 0) return;

    const rawText = [...segments]
      .map((el) => el.textContent ?? '')
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    const text = stripCaptionStageCues(rawText);

    if (!text || text === this.lastLiveCaptionSent) return;
    const now = performance.now();
    if (
      this.lastLiveCaptionSent &&
      text.startsWith(this.lastLiveCaptionSent) &&
      text.length - this.lastLiveCaptionSent.length < 12 &&
      now - this.lastLiveCaptionSentAt < 1200
    ) {
      return;
    }
    this.lastLiveCaptionSent = text;
    this.lastLiveCaptionSentAt = now;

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
        this.boundVideoEl.removeEventListener('seeked', this.onVideoSeeked);
      }
      this.boundVideoEl = videoEl;
      videoEl.addEventListener('timeupdate', this.onTimeUpdate);
      videoEl.addEventListener('play', this.onVideoPlay);
      videoEl.addEventListener('playing', this.onVideoFrameReady);
      videoEl.addEventListener('loadeddata', this.onVideoFrameReady);
      videoEl.addEventListener('canplay', this.onVideoFrameReady);
      videoEl.addEventListener('seeked', this.onVideoSeeked);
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

    let changed = false;
    if (titleText && !this.hasAuthoritativeMetaTitle && titleText !== this.title) {
      this.title = titleText;
      changed = true;
    }
    if (channelText && !this.hasAuthoritativeMetaChannel && channelText !== this.channelName) {
      this.channelName = channelText;
      changed = true;
    }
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
    if (!this.hasWatchFilterRules()) return;
    const structuredSig = this.structuredInfo.map((s) => `${s.kind}:${s.label}`).join(',');
    const metaSig = `${this.title}\u0000${this.channelName}\u0000${this.description.length}\u0000${this.tags.join('|')}\u0000${this.category ?? ''}\u0000${structuredSig}\u0000${this.isLive ? 1 : 0}\u0000${this.isAgeRestricted ? 1 : 0}`;
    if (metaSig === this.lastDispatchedMetaSig) return;
    this.lastDispatchedMetaSig = metaSig;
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
      metadataFromPage: this.hasPageAuthoritativeMeta || undefined,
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
      if (!this.hasActiveWatchVisualRules()) {
        this.stopFrameSampling();
      }
      if (!this.hasActiveWatchCaptionRules()) {
        this.disconnectLiveCaptionObserver();
      }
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
    this.stopFrameSampling();
    if (!this.active || !this.settings?.masterEnabled || !this.hasActiveWatchVisualRules()) return;

    // Sample immediately upon activation rather than waiting a full interval (2s at 0.5 FPS)
    this.sampleCurrentFrame(true, false);

    const fps = Math.max(0.25, Math.min(2, this.settings.watchSampleFps || 0.5));
    const intervalMs = Math.round(1000 / fps);

    this.frameTimer = window.setInterval(() => {
      this.sampleCurrentFrame(false, false);
    }, intervalMs);
  }

  private sampleCurrentFrame(allowInitialPausedFrame = false, forceDiffBypass = false): void {
    if (
      !this.active ||
      !this.videoId ||
      !this.settings?.masterEnabled ||
      this.drmBlockedFrames ||
      this.overlay.isVisible() ||
      !this.hasActiveWatchVisualRules()
    ) {
      return;
    }
    if (document.hidden) return;

    const now = performance.now();
    if (!forceDiffBypass && this.frameInFlight && now - this.frameInFlightAt < FRAME_IN_FLIGHT_TIMEOUT_MS) {
      return;
    }
    if (!forceDiffBypass && now - this.lastFrameSampleAt < MIN_FRAME_SAMPLE_GAP_MS) return;

    const video =
      this.boundVideoEl ?? document.querySelector<HTMLVideoElement>(YT_SELECTORS.watchVideoElement);
    if (!video || video.ended || video.readyState < 2) return;
    if (video.videoWidth === 0 || video.videoHeight === 0) return;

    // Allow immediate check of the opening / seeked frame even if paused,
    // but avoid re-sampling the exact same paused timestamp on interval ticks.
    if (video.paused) {
      if (!allowInitialPausedFrame) return;
      if (!forceDiffBypass && Math.abs(video.currentTime - this.lastSampledVideoTime) < 0.05) return;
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
