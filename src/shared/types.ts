import type { LocalePreference } from './i18n/locales';

export type RuleType = 'filter' | 'highlighter';
export type SurfaceType = 'feed' | 'sidebar' | 'shorts' | 'watch';
export type MatchModality =
  | 'exact_text'
  | 'semantic_text'
  | 'description_tags'
  | 'visual_thumbnail'
  | 'caption'
  | 'video_frame'
  | 'shorts_ad'
  | 'nsfw_flag';

export type MatchSource =
  | 'title'
  | 'channel'
  | 'category'
  | 'video_info'
  | 'description'
  | 'tag'
  | 'title_semantic'
  | 'channel_semantic'
  | 'description_semantic'
  | 'tags_semantic'
  | 'thumbnail'
  | 'cross_modal'
  | 'caption'
  | 'caption_semantic'
  | 'video_frame'
  | 'shorts_ad'
  | 'age_restricted';

export type StructuredVideoInfoKind = 'game' | 'entity' | 'location';

export interface StructuredVideoInfoItem {
  kind: StructuredVideoInfoKind;
  label: string;
}

export const SPONSORED_RULE_ID = 'builtin:hide-shorts-ads';
export const SPONSORED_RULE_NAME = 'Hide Sponsored Videos/Shorts';
export const SHORTS_AD_RULE_ID = SPONSORED_RULE_ID;
export const SHORTS_AD_RULE_NAME = SPONSORED_RULE_NAME;
export const NSFW_RULE_ID = 'builtin:hide-nsfw';
export const NSFW_RULE_NAME = 'Hide NSFW Content';
export type HardwareBackend = 'auto' | 'webgpu' | 'wasm';
export type ActiveBackend = 'webgpu' | 'wasm' | 'keyword-only';
export type ModelPackId = 'multilingual-lite' | 'multilingual-balanced' | 'text-only-lite';

export const SENSITIVITY_PRESETS = [
  { key: 'strict', label: 'Strict', hint: 'Only very close matches', value: 0.85 },
  { key: 'balanced', label: 'Balanced', hint: 'Recommended', value: 0.7 },
  { key: 'broad', label: 'Broad', hint: 'Catches related ideas', value: 0.52 },
] as const;

export type SensitivityPresetKey = (typeof SENSITIVITY_PRESETS)[number]['key'];

export const DEFAULT_RULE_THRESHOLD = 0.7;

export function getSensitivityPresetKey(threshold: number): SensitivityPresetKey {
  if (threshold >= 0.78) return 'strict';
  if (threshold <= 0.6) return 'broad';
  return 'balanced';
}

export interface Rule {
  id: string;
  name: string;
  type: RuleType;
  enabled: boolean;
  keywords: string[];
  threshold: number; // 0.0 - 1.0
  surfaces: Record<SurfaceType, boolean>;
  modalities: {
    text: boolean;
    /** Match against video/Short channel name (defaults to `text` when omitted in legacy rules, or `true` on new rules) */
    channel?: boolean;
    /** Match against authoritative YouTube category, structured video info (Game/Show/Podcast/Course/Location), Live, and Mix labels (defaults to true when omitted) */
    category?: boolean;
    /** Match against video/Short description, chapters, and YouTube tags/hashtags (defaults to true when omitted) */
    description?: boolean;
    visual: boolean;
    captions: boolean;
  };
  /** True when Thumbnails (`modalities.visual`) was automatically disabled because all rule keywords are non-visual */
  visualAutoDisabled?: boolean;
  /** When true on a Hide (`filter`) rule, manually revealed video IDs persist across page reloads until toggled off */
  rememberRevealed?: boolean;
  glowColor: string;
  createdAt: number;
  updatedAt: number;
}

/** Per-rule map of remembered manually revealed video IDs (`ruleId -> { [videoId]: revealedAtMs }`) */
export type RememberedRevealsByRule = Record<string, Record<string, number>>;

export function isChannelModalityEnabled(modalities: Rule['modalities']): boolean {
  return modalities.channel ?? Boolean(modalities.text);
}

export interface VideoCardInput {
  videoId: string;
  /** Optional underlying 11-char YouTube video ID when `videoId` is a Mix/Playlist collection key (e.g. `mix:RD...`) */
  seedVideoId?: string;
  surface: SurfaceType;
  title: string;
  channelName: string;
  /** Canonical YouTube channel URL (e.g. `https://www.youtube.com/@handle` or `/channel/UC...`) */
  channelUrl?: string;
  /** Validated YouTube animated hover preview URL (`https://i.ytimg.com/an_webp/...`) */
  animatedPreviewUrl?: string;
  snippet?: string;
  description?: string;
  tags?: string[];
  /** Authoritative YouTube microformat category (e.g. "Music", "Gaming", "Sports") */
  category?: string;
  /** Authoritative non-music structured YouTube video info (e.g. attached Game, Movie/Show, Podcast, Course, or Location) */
  structuredInfo?: StructuredVideoInfoItem[];
  /** True when the video is a live stream or live premiere */
  isLive?: boolean;
  /** True when the card is a YouTube Mix/Radio playlist */
  isMix?: boolean;
  /** True when YouTube explicitly classifies the video as an official music track/Art Track (e.g. MUSIC_VIDEO_TYPE_*, Art Track description, - Topic channel, Verified Artist, or ♪ card badge) */
  isOfficialMusicTrack?: boolean;
  /** True when YouTube flags the video as age-restricted / not family-safe (18+) */
  isAgeRestricted?: boolean;
  /** True when authoritative metadata (e.g. playerResponse / reel_item_watch) was already observed passively on the page */
  metadataFromPage?: boolean;
  thumbnailUrl: string;
  videoUrl: string;
  durationText?: string;
  metaText?: string;
  /** Visibility priority tier: 0 (active Watch/Short) -> 1 (visible viewport / next preloaded Short) -> 2 (near-viewport / sequence lookahead) -> 3 (off-screen / passed) */
  priority: number;
  /** 0-based reading order rank (top-to-bottom, left-to-right) within the current viewport/scan */
  visualOrder?: number;
  /** Monotonic viewport/scroll generation identifier from the scanner */
  scanGen?: number;
}

export interface RuleMatch {
  ruleId: string;
  ruleName: string;
  ruleType: RuleType;
  score: number; // 0.0 - 1.0
  modality: MatchModality;
  /** Specific signal that produced this match (e.g. title, channel, category, tag, description, thumbnail) */
  matchSource?: MatchSource;
  matchedExcerpt?: string;
  /** Optional extra context for tooltips/diagnostics (e.g. "1 of 20 tags", "2 matching tags") */
  matchDetail?: string;
  glowColor?: string;
}

export interface VideoEvaluationResult {
  videoId: string;
  surface: SurfaceType;
  ruleSetHash: string;
  topFilter: RuleMatch | null;
  topHighlighter: RuleMatch | null;
  allMatches: RuleMatch[];
  inferenceMs: number;
  fromCache: boolean;
  /** True when visual CLIP thumbnail evaluation is already complete or not required for this card under the current ruleset */
  visualEvaluated?: boolean;
}

export interface CaptionTrackInfo {
  baseUrl: string;
  languageCode: string;
  name: string;
  kind?: string; // 'asr' for auto-generated
}

export interface CaptionCue {
  startSec: number;
  endSec: number;
  text: string;
}

export interface CaptionWindow {
  startSec: number;
  endSec: number;
  text: string;
}

export interface CardCaptionSegment {
  startSec: number;
  text: string;
}

export interface WatchCaptionMatch {
  startSec: number;
  endSec: number;
  match: RuleMatch;
}

export interface WatchContext {
  videoId: string;
  title: string;
  channelName: string;
  url: string;
}

export interface ExtensionSettings {
  /** Whether the user has accepted the first-run disclosure before any YouTube page is processed */
  consentAccepted: boolean;
  consentAcceptedAt?: number;
  consentVersion?: number;
  masterEnabled: boolean;
  hideShortsAds: boolean;
  hideNsfwContent: boolean;
  /** When true, skips background youtube.com API/HTML/caption lookups on feeds and relies solely on passive page data (plus optional thumbnail AI) */
  pageDataOnlyMode: boolean;
  /** When true (default), enforces stricter pacing, single cover thumbnail (no extra keyframes), and skips secondary /next lookups on feed cards */
  lowTrafficMode: boolean;
  advancedMode: boolean;
  backendPreference: HardwareBackend;
  watchSampleFps: number; // 0.25 - 2.0
  maxLogEntries: number;
  maxCachedVideos: number;
  modelPack: ModelPackId;
  aiEnabled: boolean;
  language: LocalePreference;
  diagnosticLoggingEnabled: boolean;
  maxDiagnosticEntries: number;
}

export type ModelDownloadPhase =
  | 'preparing'
  | 'downloading'
  | 'paused'
  | 'verifying'
  | 'initializing_text'
  | 'initializing_vision'
  | 'warming_up';

export interface DownloadFileProgress {
  id: string;
  file: string;
  label: string;
  stage: 'text' | 'vision-text' | 'vision-image';
  loadedBytes: number;
  totalBytes: number;
  progress: number; // 0 - 100
  status: 'queued' | 'cached' | 'downloading' | 'paused' | 'done' | 'error';
  speedBytesPerSec?: number;
}

export interface ModelDownloadDetails {
  packId: ModelPackId;
  phase: ModelDownloadPhase;
  loadedBytes: number;
  totalBytes: number;
  networkLoadedBytes: number;
  networkTotalBytes: number;
  speedBytesPerSec: number;
  etaSeconds: number | null;
  completedFiles: number;
  totalFiles: number;
  cachedFiles: number;
  activeConnections: number;
  startedAt: number;
  files: DownloadFileProgress[];
  canPause: boolean;
  canResume: boolean;
  canCancel: boolean;
}

export interface ModelStatus {
  state:
    | 'uninitialized'
    | 'not_downloaded'
    | 'downloading'
    | 'paused'
    | 'loading'
    | 'deleting'
    | 'ready'
    | 'error';
  buildMode: 'cws' | 'bundled';
  modelPack: ModelPackId;
  modelId: string;
  activeBackend: ActiveBackend;
  textBackend?: ActiveBackend;
  wasmThreads?: number;
  webgpuAvailable: boolean;
  visionReady?: boolean;
  downloadProgress: number; // 0 - 100
  downloadFile?: string;
  loadPhase?: ModelDownloadPhase;
  downloadDetails?: ModelDownloadDetails;
  warning?: string;
  error?: string;
  bundledModels: string[];
  /** Packs whose required weights are currently cached locally in browser Cache Storage */
  cachedPacks?: ModelPackId[];
  /** Number of files currently stored in browser Cache Storage ('transformers-cache') */
  cacheFileCount?: number;
  /** Total size in bytes of files stored in browser Cache Storage ('transformers-cache') */
  cacheTotalBytes?: number;
}

export interface SessionStats {
  videosScanned: number;
  videosBlocked: number;
  videosHighlighted: number;
  watchPauses: number;
  avgInferenceMs: number;
  cacheHitRate: number;
  activeBackend: ActiveBackend;
  modelState: ModelStatus['state'];
}

export interface PageStats {
  /** Active YouTube route ('feed' | 'watch' | 'shorts' | 'other') */
  route: 'feed' | 'watch' | 'shorts' | 'other';
  /** Privacy-safe YouTube page bucket ('home' | 'search' | 'subscriptions' | 'watch' | 'shorts' | 'channel' | 'explore' | 'other') */
  pageType: string;
  /** Unique videos/Shorts on the current page matched by active Hide rules (including built-in rules) */
  videosBlocked: number;
  /** Unique videos on the current page matched by active Highlight rules (excluding Hide+Highlight conflicts) */
  videosHighlighted: number;
  /** Unique videos/Shorts evaluated on the current page under the active ruleset */
  videosScanned: number;
  /** Average local inference latency (ms) observed on this page */
  avgInferenceMs: number;
  /** Effective ruleset hash corresponding to these page counts */
  ruleSetHash: string;
}

export interface ActivityLogEntry {
  id?: number;
  timestamp: number;
  videoId: string;
  title: string;
  channelName: string;
  surface: SurfaceType;
  action: 'blocked' | 'highlighted' | 'watch_paused';
  ruleId: string;
  ruleName: string;
  modality: MatchModality;
  /** Specific signal that produced this match (e.g. title, channel, category, tag, description, thumbnail, cross_modal) */
  matchSource?: MatchSource;
  /** Matched keyword, #tag, category label, or short caption excerpt */
  matchedExcerpt?: string;
  /** Optional supporting context (e.g. "1 of 20 tags", "2 matching tags") */
  matchDetail?: string;
  /** Total number of same-type rules (filter or highlighter) triggered on this video when > 1 */
  matchedRuleCount?: number;
  score: number;
}

export interface CacheStats {
  cachedVideos: number;
  cachedRules: number;
  logEntries: number;
  diagnosticLogEntries?: number;
}

export type DiagnosticLevel = 'debug' | 'info' | 'warn' | 'error';
export type DiagnosticSource = 'sw' | 'offscreen' | 'worker' | 'content' | 'ui';
export type DiagnosticCategory = 'lifecycle' | 'model' | 'network' | 'eval' | 'dom' | 'settings';
export type DiagnosticRedactionMode = 'redacted' | 'full';

export interface DiagnosticLogEntry {
  id?: number;
  timestamp: number;
  source: DiagnosticSource;
  category: DiagnosticCategory;
  level: DiagnosticLevel;
  event: string;
  message: string;
  data?: Record<string, unknown>;
}

export interface DiagnosticCacheInventoryItem {
  repo: string;
  file: string;
  sizeBytes: number | null;
}

export interface DiagnosticRuntimeState {
  offscreenReady: boolean;
  hasOffscreenPort: boolean;
  connectedYouTubeTabs: number;
  dnrHeaderRulesRegistered?: boolean;
  pendingOffscreenQueueDepth: number;
  inFlightVisualJobs: number;
  inFlightCaptionJobs?: number;
  timedtextCooldownActive?: boolean;
  youtubeRateLimitBackoffActive?: boolean;
  youtubeRateLimitBackoffRemainingMs?: number;
  pageDataOnlyMode?: boolean;
  lowTrafficMode?: boolean;
  languagePreference?: LocalePreference;
  resolvedLocale?: string;
  pass2Queues: {
    meta: number;
    attr: number;
    visual: number;
    captions?: number;
  };
  activeTabs?: Array<{
    tabIndex: number;
    hasWatchContext: boolean;
    scanned: number;
    blocked: number;
    highlighted: number;
    watchPauses: number;
    inferences: number;
    cacheHits: number;
  }>;
}

export interface DiagnosticEnvironmentSnapshot {
  extensionName: string;
  extensionVersion: string;
  buildMode: 'cws' | 'bundled';
  userAgent: string;
  platform: string;
  language: string;
  hardwareConcurrency: number | null;
  deviceMemoryGb: number | null;
  crossOriginIsolated: boolean;
  webgpu: {
    available: boolean;
    hasShaderF16?: boolean;
    adapterInfo?: Record<string, string>;
  };
  modelStatus: ModelStatus;
  settings: ExtensionSettings;
  sessionStats?: SessionStats;
  runtimeState?: DiagnosticRuntimeState;
  cacheStats: CacheStats;
  transformersCache: {
    fileCount: number;
    totalBytes: number;
    files: DiagnosticCacheInventoryItem[];
  };
  rules: Array<{
    id: string;
    name: string;
    type: RuleType;
    enabled: boolean;
    rememberRevealed?: boolean;
    rememberedRevealCount?: number;
    threshold: number;
    keywordCount: number;
    keywords?: string[];
    keywordStats?: {
      total: number;
      multiWordCount: number;
      nonLatinCount: number;
      likelyVisualCount: number;
    };
    surfaces: Record<SurfaceType, boolean>;
    modalities: {
      text: boolean;
      channel: boolean;
      category: boolean;
      description: boolean;
      visual: boolean;
      captions: boolean;
    };
  }>;
}

export interface DiagnosticExportSummary {
  totalEvents: number;
  byLevel: Record<DiagnosticLevel, number>;
  byCategory: Record<DiagnosticCategory, number>;
  bySource: Record<DiagnosticSource, number>;
  errorCount: number;
  warnCount: number;
  workerCrashes: number;
  evalLatencyMs: {
    samples: number;
    avg: number;
    p50: number;
    p95: number;
    max: number;
  };
  activityCounts: {
    total: number;
    blocked: number;
    highlighted: number;
    watchPauses: number;
    byModality: Partial<Record<MatchModality, number>>;
    byMatchSource: Partial<Record<MatchSource, number>>;
  };
  networkHealth: {
    timedtextBlocks: number;
    cardCaptionCooldowns?: number;
    playerHttpErrors: number;
    playerBotCooldowns: number;
    emptyCardMetaLookups: number;
    emptyThumbnailFetches: number;
    drmFrameBlocks: number;
  };
  diagnosticHints: string[];
  recentErrors: Array<{
    iso: string;
    source: DiagnosticSource;
    category: DiagnosticCategory;
    event: string;
    message: string;
  }>;
}

export interface DiagnosticExportBundle {
  schemaVersion: '1.0' | '1.1';
  app: 'Picalu';
  exportedAt: string;
  redactionMode: DiagnosticRedactionMode;
  disclaimer: string;
  environment: DiagnosticEnvironmentSnapshot;
  summary: DiagnosticExportSummary;
  recentActivity: ActivityLogEntry[];
  events: Array<DiagnosticLogEntry & { iso: string }>;
}

export const DEFAULT_GLOW_PRESETS: readonly string[] = [
  '#38bdf8', // Sky cyan
  '#a855f7', // Violet
  '#22c55e', // Emerald
  '#f59e0b', // Amber
  '#ec4899', // Rose
  '#f97316', // Orange
];

export const DEFAULT_SETTINGS: ExtensionSettings = {
  consentAccepted: false,
  masterEnabled: true,
  hideShortsAds: false,
  hideNsfwContent: false,
  pageDataOnlyMode: false,
  lowTrafficMode: true,
  advancedMode: false,
  backendPreference: 'auto',
  watchSampleFps: 0.5,
  maxLogEntries: 1000,
  maxCachedVideos: 5000,
  modelPack: 'multilingual-lite',
  aiEnabled: true,
  language: 'auto',
  diagnosticLoggingEnabled: true,
  maxDiagnosticEntries: 4000,
};
