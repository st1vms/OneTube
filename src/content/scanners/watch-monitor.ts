import { mergeStructuredVideoInfo } from '../../shared/description-utils';
import { getModelPack } from '../../shared/model-catalog';
import { cloneRememberedReveals, isVideoRememberedForRule } from '../../shared/storage';
import type {
  CaptionCue,
  CaptionTrackInfo,
  DiagnosticLevel,
  ExtensionSettings,
  RememberedRevealsByRule,
  Rule,
  RuleMatch,
  StructuredVideoInfoItem,
  VideoCardInput,
  VideoEvaluationResult,
  WatchCaptionMatch,
  WatchContext,
} from '../../shared/types';
import { WatchOverlayController } from '../renderers/watch-overlay';
import { buildFallbackThumbnailUrl, extractVideoIdFromUrl, YT_SELECTORS } from '../selectors';
import { WatchCaptionTracker } from './watch/caption-tracker';
import { WatchFrameSampler } from './watch/frame-sampler';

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
  onRememberRevealed?: (videoId: string, ruleId: string) => void;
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
  private readonly frameSampler: WatchFrameSampler;
  private readonly captionTracker: WatchCaptionTracker;

  private active = false;
  private videoId: string | null = null;
  private title = '';
  private channelName = '';
  private description = '';
  private tags: string[] = [];
  private category: string | undefined;
  private structuredInfo: StructuredVideoInfoItem[] = [];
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
  private metadataEvaluatedForVideo = false;
  private matchedFilterForVideo = false;
  private dismissedRuleIds = new Set<string>();
  private rememberedReveals: RememberedRevealsByRule = {};

  private retryTimers: number[] = [];
  private boundVideoEl: HTMLVideoElement | null = null;

  private readonly onTimeUpdate = () => {
    this.checkCaptionMatches();
  };

  private readonly onVideoPlay = () => {
    if (this.overlay.isVisible() && this.boundVideoEl && !this.boundVideoEl.paused) {
      this.boundVideoEl.pause();
      return;
    }
    this.checkCaptionMatches();
    this.emitVisibleLiveCaption();
    this.frameSampler.sampleCurrentFrame(true, false);
  };

  private readonly onVideoFrameReady = () => {
    this.bindVideoAndMetadata();
    this.checkCaptionMatches();
    this.emitVisibleLiveCaption();
    this.frameSampler.sampleCurrentFrame(true, false);
  };

  private readonly onVideoSeeked = () => {
    this.bindVideoAndMetadata();
    this.checkCaptionMatches();
    this.emitVisibleLiveCaption();
    this.frameSampler.sampleCurrentFrame(true, true);
  };

  constructor(callbacks: WatchMonitorCallbacks) {
    this.callbacks = callbacks;
    this.frameSampler = new WatchFrameSampler({
      isActive: () => this.active,
      getVideoId: () => this.videoId,
      isMasterEnabled: () => Boolean(this.settings?.masterEnabled),
      isOverlayVisible: () => this.overlay.isVisible(),
      hasActiveWatchVisualRules: () => this.hasActiveWatchVisualRules(),
      getWatchSampleFps: () => this.settings?.watchSampleFps || 0.5,
      getBoundVideoElement: () => this.boundVideoEl,
      onSampleFrame: callbacks.onSampleFrame,
      onDiagnostic: callbacks.onDiagnostic,
    });
    this.captionTracker = new WatchCaptionTracker({
      isActive: () => this.active,
      getVideoId: () => this.videoId,
      isMasterEnabled: () => Boolean(this.settings?.masterEnabled),
      isOverlayVisible: () => this.overlay.isVisible(),
      isLiveVideo: () => this.isLive,
      hasActiveWatchCaptionRules: () => this.hasActiveWatchCaptionRules(),
      getBoundVideoElement: () => this.boundVideoEl,
      onLiveCaptionText: callbacks.onLiveCaptionText,
    });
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

  private isRuleDismissedForCurrentVideo(ruleId: string): boolean {
    return (
      this.dismissedRuleIds.has(ruleId) ||
      Boolean(this.videoId && isVideoRememberedForRule(this.rememberedReveals, this.videoId, ruleId))
    );
  }

  private getEffectiveDismissedRuleIds(): Set<string> {
    if (!this.videoId) return this.dismissedRuleIds;
    const combined = new Set(this.dismissedRuleIds);
    for (const [ruleId, bucket] of Object.entries(this.rememberedReveals)) {
      if (bucket && Object.prototype.hasOwnProperty.call(bucket, this.videoId)) {
        combined.add(ruleId);
      }
    }
    return combined;
  }

  public setRememberedReveals(
    map: RememberedRevealsByRule,
    clearedRuleIds: readonly string[] = [],
    clearedEntries: ReadonlyArray<{ ruleId: string; videoId: string }> = []
  ): void {
    this.rememberedReveals = cloneRememberedReveals(map);
    let rearmed = false;
    for (const ruleId of clearedRuleIds) {
      this.dismissedRuleIds.delete(ruleId);
      rearmed = true;
    }
    if (this.videoId && clearedEntries.length > 0) {
      for (const { ruleId, videoId } of clearedEntries) {
        if (videoId === this.videoId) {
          this.dismissedRuleIds.delete(ruleId);
          rearmed = true;
        }
      }
    }
    if (!this.active || !this.videoId || !this.settings?.masterEnabled) return;
    if (this.overlay.isVisible()) {
      const activeMatch = this.overlay.getActiveMatch();
      if (activeMatch && this.isRuleDismissedForCurrentVideo(activeMatch.ruleId)) {
        this.overlay.hide();
        if (!this.hasActiveWatchVisualRules()) {
          this.frameSampler.stop();
        }
        if (!this.hasActiveWatchCaptionRules()) {
          this.captionTracker.disconnectObserver();
        }
        const vid =
          this.boundVideoEl ??
          document.querySelector<HTMLVideoElement>(YT_SELECTORS.watchVideoElement);
        if (vid && vid.paused) {
          void vid.play().catch(() => {});
        }
      }
    }
    if (rearmed) {
      this.lastDispatchedMetaSig = '';
      this.metadataEvaluatedForVideo = false;
      if (this.hasActiveWatchCaptionRules()) {
        this.captionTracker.attachLiveCaptionObserver();
      }
      this.frameSampler.resetLastSampledVideoTime();
      this.frameSampler.restart();
      if (this.hasWatchFilterRules()) {
        this.evaluateCurrentMetadata();
      }
      this.checkCaptionMatches();
    }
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
        !this.isRuleDismissedForCurrentVideo(r.id)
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
        !this.isRuleDismissedForCurrentVideo(r.id)
    );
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
        this.captionTracker.attachLiveCaptionObserver();
        this.frameSampler.resetLastSampledVideoTime();
        this.frameSampler.restart();
      } else {
        this.frameSampler.stop();
        this.captionTracker.disconnectObserver();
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
    this.captionTracker.resetAll();
    this.metadataEvaluatedForVideo = false;
    this.frameSampler.resetForNewVideo();

    this.bindVideoAndMetadata();
    if (this.settings?.masterEnabled && this.hasActiveWatchCaptionRules()) {
      this.captionTracker.attachLiveCaptionObserver();
      this.callbacks.onRecheckCaptions(newVideoId);
      this.emitVisibleLiveCaption();
    }
    this.frameSampler.resetLastSampledVideoTime();
    this.frameSampler.restart();

    // Fast progressive retries while YouTube SPA hydrates player, video frame, and caption tracks
    for (const delayMs of [250, 850, 2200]) {
      const timerId = window.setTimeout(() => {
        if (!this.active || this.videoId !== newVideoId) return;
        this.bindVideoAndMetadata();
        if (!this.settings?.masterEnabled) return;
        if (this.hasActiveWatchCaptionRules()) {
          this.captionTracker.attachLiveCaptionObserver();
          this.emitVisibleLiveCaption();
          if (
            !this.captionTracker.hasReceivedCaptions() &&
            (!this.captionTracker.hasSentCaptionSignal() || delayMs >= 2000)
          ) {
            this.callbacks.onRecheckCaptions(newVideoId);
          }
        }
        this.frameSampler.sampleCurrentFrame(true, false);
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
    this.frameSampler.resetOnStop();
    this.clearRetryTimers();
    this.captionTracker.resetAll();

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
    this.metadataEvaluatedForVideo = false;
    this.matchedFilterForVideo = false;
    this.dismissedRuleIds.clear();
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
    this.frameSampler.resetDiffAndInFlight();
    if (!this.active || !this.videoId) return;

    if (!settings.masterEnabled) {
      this.overlay.hide();
      this.frameSampler.stop();
      this.captionTracker.disconnectObserver();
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
      this.captionTracker.attachLiveCaptionObserver();
    } else {
      this.captionTracker.disconnectObserver();
    }
    this.frameSampler.resetLastSampledVideoTime();
    this.frameSampler.restart();
    if (this.hasWatchFilterRules()) {
      this.evaluateCurrentMetadata();
    }

    // Immediately re-evaluate full video captions, live CC line, and current frame
    // whenever the user adds or edits rules (or when Smart AI finishes loading)!
    if (
      this.hasActiveWatchCaptionRules() &&
      (hashChanged ||
        !this.captionTracker.hasReceivedCaptions() ||
        this.captionTracker.getMatchCount() === 0)
    ) {
      this.captionTracker.resetMatchesAndLiveCache();
      this.callbacks.onRecheckCaptions(this.videoId);
      this.emitVisibleLiveCaption();
    }
  }

  public refresh(): void {
    if (!this.active || !this.videoId || !this.settings?.masterEnabled) return;
    this.bindVideoAndMetadata();
    if (this.hasActiveWatchCaptionRules()) {
      this.captionTracker.attachLiveCaptionObserver();
      this.emitVisibleLiveCaption();
      if (!this.captionTracker.hasReceivedCaptions()) {
        this.callbacks.onRecheckCaptions(this.videoId);
      }
    } else {
      this.captionTracker.disconnectObserver();
    }
    if (!this.metadataEvaluatedForVideo && (this.title || this.description || this.tags.length > 0)) {
      this.evaluateCurrentMetadata();
    }
    this.frameSampler.sampleCurrentFrame(true, false);
  }

  public onCaptionTracksReceived(videoId: string, tracks: CaptionTrackInfo[]): void {
    if (!this.active || !this.videoId || videoId !== this.videoId) return;
    this.captionTracker.markCaptionSignalSent();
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
      structuredInfo?: StructuredVideoInfoItem[];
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
    this.captionTracker.markCaptionSignalSent();
    if (!this.hasActiveWatchCaptionRules()) return;
    this.callbacks.onCaptionPayload(videoId, rawPayload, format);
  }

  public onCaptionCuesReceived(videoId: string, cues: CaptionCue[]): void {
    if (!this.active || !this.videoId || videoId !== this.videoId) return;
    this.captionTracker.markCaptionSignalSent();
    if (!this.hasActiveWatchCaptionRules()) return;
    this.callbacks.onCaptionCues(videoId, cues);
  }

  public onCaptionMatchesReceived(videoId: string, matches: WatchCaptionMatch[]): void {
    if (!this.active || videoId !== this.videoId) return;
    this.captionTracker.setCaptionMatches(matches);
    if (matches.length > 0 && !this.matchedFilterForVideo) {
      this.matchedFilterForVideo = true;
      this.callbacks.onPageStatsChanged?.();
    }
    this.checkCaptionMatches();
  }

  public onMetadataEvaluationResult(result: VideoEvaluationResult): void {
    if (!this.active || result.surface !== 'watch' || result.videoId !== this.videoId) return;
    if (!this.settings?.masterEnabled) return;
    if (this.ruleSetHash && result.ruleSetHash && result.ruleSetHash !== this.ruleSetHash) return;
    this.metadataEvaluatedForVideo = true;
    const allFilters = result.allMatches.filter((m) => m.ruleType === 'filter');
    const activeFilters =
      allFilters.length > 0 ? allFilters : result.topFilter ? [result.topFilter] : [];
    if (activeFilters.length > 0) {
      this.matchedFilterForVideo = true;
      const unrevealedFilter = activeFilters.find(
        (m) => !this.isRuleDismissedForCurrentVideo(m.ruleId)
      );
      if (unrevealedFilter) {
        this.triggerPauseIntervention(unrevealedFilter);
      }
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
      this.frameSampler.clearInFlight();
    }
    if (meta?.noVisualVectors && this.ruleSetHash) {
      this.noWatchVisualVectorsForHash = this.ruleSetHash;
      this.frameSampler.stop();
    }
    if (!match || !this.settings?.masterEnabled) return;
    this.matchedFilterForVideo = true;
    this.triggerPauseIntervention(match);
    this.callbacks.onPageStatsChanged?.();
  }

  public emitVisibleLiveCaption(): void {
    this.captionTracker.emitVisibleLiveCaption();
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

  private checkCaptionMatches(): void {
    if (!this.active || !this.settings?.masterEnabled) return;
    const best = this.captionTracker.pickBestMatch(this.getEffectiveDismissedRuleIds());
    if (best) {
      this.triggerPauseIntervention(best.match);
    }
  }

  private triggerPauseIntervention(match: RuleMatch): void {
    if (!this.active || !this.videoId) return;
    if (!this.matchedFilterForVideo) {
      this.matchedFilterForVideo = true;
      this.callbacks.onPageStatsChanged?.();
    }
    if (this.isRuleDismissedForCurrentVideo(match.ruleId)) return;

    const currentVideoId = this.videoId;
    const handleContinue = (dismissedRuleId: string) => {
      // Per locked spec (3A): Dismiss this rule for the rest of the current video
      this.dismissedRuleIds.add(dismissedRuleId);
      this.callbacks.onRememberRevealed?.(currentVideoId, dismissedRuleId);
      if (!this.hasActiveWatchVisualRules()) {
        this.frameSampler.stop();
      }
      if (!this.hasActiveWatchCaptionRules()) {
        this.captionTracker.disconnectObserver();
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
}
