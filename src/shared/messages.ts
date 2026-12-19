import type { SupportedLocale } from './i18n/locales';
import type {
  ActivityLogEntry,
  CacheStats,
  CaptionCue,
  CaptionTrackInfo,
  CardCaptionSegment,
  DiagnosticExportBundle,
  DiagnosticLogEntry,
  DiagnosticRedactionMode,
  ExtensionSettings,
  ModelPackId,
  ModelStatus,
  PageStats,
  RememberedRevealsByRule,
  Rule,
  RuleMatch,
  SessionStats,
  StructuredVideoInfoItem,
  SurfaceType,
  VideoCardInput,
  VideoEvaluationResult,
  WatchCaptionMatch,
  WatchContext,
} from './types';

export const PORT_NAMES = {
  CONTENT: 'ytai-content',
  OFFSCREEN: 'ytai-offscreen',
} as const;

export const MAIN_WORLD_CHANNEL = 'ytai-main-world-bridge-v1';

// Messages from Content Script -> Service Worker (over Port)
export type ContentToSwMessage =
  | { type: 'EVALUATE_VIDEOS'; requestId: string; videos: VideoCardInput[] }
  | { type: 'PAGE_NAVIGATED'; url: string; surface: string }
  | { type: 'FEED_VIEW_RESET'; surface: string }
  | { type: 'WATCH_CONTEXT'; context: WatchContext | null }
  | { type: 'WATCH_CAPTIONS_TRACKS'; videoId: string; tracks: CaptionTrackInfo[] }
  | {
      type: 'WATCH_CAPTIONS_PAYLOAD';
      videoId: string;
      rawPayload: string;
      format: 'json3' | 'xml';
    }
  | { type: 'WATCH_CAPTIONS_CUES'; videoId: string; cues: CaptionCue[] }
  | { type: 'WATCH_RECHECK_CAPTIONS'; videoId: string }
  | { type: 'WATCH_LIVE_CAPTION'; videoId: string; text: string; timestampSec: number }
  | {
      type: 'WATCH_FRAME';
      videoId: string;
      timestampSec: number;
      frameBase64: string; // Downscaled JPEG base64 for reliable Chrome Port transport
    }
  | {
      type: 'RECORD_WATCH_PAUSE';
      videoId: string;
      title: string;
      channelName: string;
      match: RuleMatch;
    }
  | {
      type: 'RECORD_SHORTS_AD_BLOCKED';
      videoId: string;
      title: string;
      channelName: string;
      surface?: Extract<SurfaceType, 'feed' | 'sidebar' | 'shorts'>;
      reason?: string;
      isCow?: boolean;
    }
  | {
      type: 'YT_INNERTUBE_CONFIG';
      apiKey?: string;
      clientVersion?: string;
    }
  | {
      type: 'PAGE_STATS_UPDATED';
      stats: PageStats;
    }
  | {
      type: 'REMEMBER_REVEALED_VIDEOS';
      videoIds: string[];
      ruleIds: string[];
      timestamp?: number;
    }
  | {
      type: 'FORGET_REVEALED_VIDEOS';
      videoIds: string[];
      ruleIds?: string[];
    }
  | {
      type: 'DIAGNOSTIC_LOG_BATCH';
      entries: Array<Omit<DiagnosticLogEntry, 'id'>>;
    };

export type RulesUpdateReason =
  | 'init'
  | 'rules_changed'
  | 'settings_changed'
  | 'model_loading'
  | 'ai_ready'
  | 'recovery';

// Messages from Service Worker -> Content Script (over Port)
export type SwToContentMessage =
  | {
      type: 'VIDEO_EVALUATED';
      result: VideoEvaluationResult;
      meta?: { title?: string; channelName?: string; channelUrl?: string };
    }
  | { type: 'VIDEO_VISUAL_DONE'; videoId: string; ruleSetHash: string }
  | { type: 'WATCH_CAPTION_MATCHES'; videoId: string; matches: WatchCaptionMatch[] }
  | {
      type: 'WATCH_FRAME_MATCH';
      videoId: string;
      timestampSec: number;
      match: RuleMatch | null;
      source?: 'frame' | 'live_caption';
      noVisualVectors?: boolean;
    }
  | {
      type: 'RULES_OR_SETTINGS_UPDATED';
      rules: Rule[];
      settings: ExtensionSettings;
      ruleSetHash: string;
      reason?: RulesUpdateReason;
      modelLoading?: boolean;
      rememberedReveals?: RememberedRevealsByRule;
    };

// Messages from Service Worker -> Offscreen Document (over Port)
export type SwToOffscreenMessage =
  | {
      type: 'INIT_ENGINE';
      settings: ExtensionSettings;
      rules: Rule[];
      downloadIfMissing: boolean;
    }
  | { type: 'UPDATE_RULES'; rules: Rule[]; ruleSetHash: string }
  | { type: 'UPDATE_SETTINGS'; settings: ExtensionSettings }
  | { type: 'CANCEL_TAB_JOBS'; tabId: number }
  | { type: 'CANCEL_ALL_VIDEO_JOBS' }
  | {
      type: 'EVALUATE_VIDEO_JOB';
      tabId: number;
      ruleSetHash: string;
      video: VideoCardInput;
      /** Explicit worker queue priority override (Pass 2A metadata vs Pass 1) */
      workerPriority?: number;
      thumbnailBase64?: string;
      thumbnailFramesBase64?: string[];
      resetSettled?: boolean;
    }
  | {
      type: 'EVALUATE_VIDEO_VISUAL_JOB';
      tabId: number;
      ruleSetHash: string;
      video: VideoCardInput;
      /** Explicit worker queue priority override */
      workerPriority?: number;
      thumbnailBase64: string;
      thumbnailFramesBase64?: string[];
    }
  | {
      type: 'EVALUATE_VIDEO_CAPTIONS_JOB';
      tabId: number;
      ruleSetHash: string;
      video: VideoCardInput;
      /** Explicit worker queue priority override */
      workerPriority?: number;
      captionSegments: CardCaptionSegment[];
      captionLanguage?: string;
    }
  | {
      type: 'EVALUATE_CAPTIONS_JOB';
      tabId: number;
      videoId: string;
      ruleSetHash?: string;
      rawCaptionPayload?: string;
      format?: 'json3' | 'xml';
      cues?: CaptionCue[];
    }
  | {
      type: 'EVALUATE_LIVE_CAPTION_JOB';
      tabId: number;
      videoId: string;
      timestampSec: number;
      text: string;
    }
  | {
      type: 'EVALUATE_FRAME_JOB';
      tabId: number;
      videoId: string;
      timestampSec: number;
      frameBase64: string;
    }
  | {
      type: 'TEST_RULE_PREVIEW';
      requestId: string;
      rule: Rule;
      sampleText: string;
      sampleTitle?: string;
      sampleChannel?: string;
      sampleDescription?: string;
      sampleTags?: string[];
      sampleCategory?: string;
      sampleStructuredInfo?: StructuredVideoInfoItem[];
      sampleIsLive?: boolean;
      sampleIsOfficialMusicTrack?: boolean;
      sampleImageBase64?: string;
      sampleImagesBase64?: string[];
      rawCaptionPayload?: string;
      captionFormat?: 'json3' | 'xml';
      captionCues?: CaptionCue[];
      videoMeta?: TestVideoMeta;
    }
  | { type: 'DOWNLOAD_MODEL_PACK'; modelPack: ModelPackId }
  | { type: 'PAUSE_MODEL_DOWNLOAD' }
  | { type: 'RESUME_MODEL_DOWNLOAD'; modelPack?: ModelPackId }
  | { type: 'CANCEL_MODEL_DOWNLOAD' }
  | { type: 'CLEAR_MODEL_CACHE'; requestId?: string }
  | { type: 'CLEAR_EMBEDDING_CACHE' }
  | { type: 'GET_STATUS' }
  | { type: 'WORKER_PING'; pingId: string }
  | { type: 'CLASSIFY_KEYWORDS_VISUAL'; requestId: string; keywords: string[] };

export interface TestVideoMeta {
  videoId: string;
  title: string;
  channelName: string;
  thumbnailUrl: string;
  captionLanguage?: string;
  captionsStatus?: 'fetched' | 'no_tracks' | 'fetch_blocked';
  availableCaptionLangs?: string[];
  descriptionPreview?: string;
  tagsCount?: number;
  category?: string;
  structuredInfo?: StructuredVideoInfoItem[];
  hasDescription?: boolean;
}

export interface TestRuleResultPayload {
  type: 'TEST_RULE_RESULT';
  requestId: string;
  match: RuleMatch | null;
  textScore: number;
  titleScore: number | null;
  titleModality?: string;
  channelScore: number | null;
  channelModality?: string;
  categoryScore?: number | null;
  categoryDetail?: string;
  descriptionScore?: number | null;
  descriptionModality?: string;
  descriptionDetail?: string;
  imageScore: number | null;
  visionDetail?: string;
  captionsScore: number | null;
  captionsAvailable?: boolean;
  captionsDetail?: string;
  captionExcerpt?: string;
  captionTimestampSec?: number | null;
  videoMeta?: TestVideoMeta;
  superseded?: boolean;
  error?: string;
  inferenceMs: number;
}

// Messages from Offscreen Document -> Service Worker (over Port)
export type OffscreenToSwMessage =
  | { type: 'OFFSCREEN_READY' }
  | {
      type: 'WORKER_PONG';
      pingId: string;
      queueDepth: number;
      processingQueue: boolean;
      completedJobsCount: number;
      progressCounter?: number;
      modelState: ModelStatus['state'];
    }
  | { type: 'MODEL_STATUS'; status: ModelStatus; reconnected?: boolean }
  | { type: 'VIDEO_RESULT'; tabId: number; result: VideoEvaluationResult }
  | {
      type: 'VISUAL_JOB_DONE';
      tabId: number;
      videoId: string;
      ruleSetHash: string;
      evaluated: boolean;
    }
  | {
      type: 'CAPTIONS_JOB_DONE';
      tabId: number;
      videoId: string;
      ruleSetHash: string;
      evaluated: boolean;
    }
  | { type: 'CAPTIONS_RESULT'; tabId: number; videoId: string; matches: WatchCaptionMatch[] }
  | {
      type: 'FRAME_RESULT';
      tabId: number;
      videoId: string;
      timestampSec: number;
      match: RuleMatch | null;
      inferenceMs: number;
      source?: 'frame' | 'live_caption';
      skipped?: boolean;
      noVisualVectors?: boolean;
    }
  | {
      type: 'MODEL_CACHE_CLEARED';
      requestId?: string;
      deletedFiles: number;
      freedBytes: number;
      error?: string;
    }
  | {
      type: 'DIAGNOSTIC_LOG_BATCH';
      entries: Array<Omit<DiagnosticLogEntry, 'id'>>;
    }
  | {
      type: 'KEYWORDS_VISUAL_CLASSIFIED';
      requestId: string;
      anyVisual: boolean;
      perKeyword: Array<{ keyword: string; visual: boolean; score: number }>;
      source: 'model' | 'fallback';
    }
  | TestRuleResultPayload;

// One-shot runtime messages from Popup / Dashboard -> Service Worker
export type UiRequestMessage =
  | { type: 'UI_GET_SNAPSHOT' }
  | { type: 'UI_GET_LOGS'; limit?: number }
  | { type: 'UI_CLEAR_LOGS' }
  | { type: 'UI_GET_DIAGNOSTIC_LOGS'; limit?: number }
  | { type: 'UI_CLEAR_DIAGNOSTIC_LOGS' }
  | {
      type: 'UI_EXPORT_DIAGNOSTICS';
      redactionMode: DiagnosticRedactionMode;
      clientEnvironment?: {
        userAgent?: string;
        platform?: string;
        language?: string;
        hardwareConcurrency?: number | null;
        deviceMemoryGb?: number | null;
        webgpuAvailable?: boolean;
        hasShaderF16?: boolean;
        adapterInfo?: Record<string, string>;
      };
    }
  | { type: 'UI_CLEAR_EMBEDDINGS' }
  | { type: 'UI_DOWNLOAD_MODELS'; modelPack: ModelPackId }
  | { type: 'UI_PAUSE_MODEL_DOWNLOAD' }
  | { type: 'UI_RESUME_MODEL_DOWNLOAD'; modelPack?: ModelPackId }
  | { type: 'UI_CANCEL_MODEL_DOWNLOAD' }
  | { type: 'UI_CLEAR_MODEL_CACHE' }
  | {
      type: 'UI_TEST_RULE';
      rule: Rule;
      sampleUrl?: string;
      sampleText: string;
      sampleImageBase64?: string;
    }
  | {
      type: 'UI_CLASSIFY_KEYWORDS_VISUAL';
      keywords: string[];
    }
  | {
      type: 'GET_CONTENT_LOCALE_BUNDLE';
      locale: SupportedLocale;
    };

export interface UiClassifyKeywordsVisualResponse {
  anyVisual: boolean;
  perKeyword: Array<{ keyword: string; visual: boolean; score: number }>;
  source: 'model' | 'fallback';
}

export interface UiSnapshotResponse {
  rules: Rule[];
  settings: ExtensionSettings;
  stats: SessionStats;
  pageStats: PageStats | null;
  modelStatus: ModelStatus;
  cacheStats: CacheStats;
  activeWatchContext: WatchContext | null;
  /** Per-rule count of remembered manually revealed videos (counts only, never video IDs) */
  rememberedRevealCounts?: Record<string, number>;
}

export type UiLogsResponse = {
  logs: ActivityLogEntry[];
};

export type UiDiagnosticLogsResponse = {
  logs: DiagnosticLogEntry[];
  totalCount: number;
};

export type UiExportDiagnosticsResponse = {
  filename: string;
  bundle: DiagnosticExportBundle;
};

export interface UiClearModelCacheResponse {
  ok: boolean;
  deletedFiles: number;
  freedBytes: number;
  error?: string;
}

export interface ShortsSequenceItem {
  videoId: string;
  title?: string;
  channelName?: string;
  thumbnailUrl?: string;
}

export interface CardInteractionMetaItem {
  videoId: string;
  channelUrl?: string;
  animatedPreviewUrl?: string;
  descriptionSnippet?: string;
  isLive?: boolean;
  isAgeRestricted?: boolean;
}

export type MainWorldBridgePayload =
  | {
      channel: typeof MAIN_WORLD_CHANNEL;
      type: 'CAPTION_TRACKS';
      videoId: string;
      tracks: CaptionTrackInfo[];
    }
  | {
      channel: typeof MAIN_WORLD_CHANNEL;
      type: 'CAPTION_PAYLOAD';
      videoId: string;
      rawPayload: string;
      format: 'json3' | 'xml';
    }
  | {
      channel: typeof MAIN_WORLD_CHANNEL;
      type: 'CAPTION_CUES';
      videoId: string;
      cues: CaptionCue[];
    }
  | {
      channel: typeof MAIN_WORLD_CHANNEL;
      type: 'SHORTS_VIDEO_META';
      videoId: string;
      title: string;
      channelName: string;
      description?: string;
      tags?: string[];
      category?: string;
      structuredInfo?: StructuredVideoInfoItem[];
      isLive?: boolean;
      isAd?: boolean;
      isAgeRestricted?: boolean;
      metadataFromPage?: boolean;
    }
  | {
      channel: typeof MAIN_WORLD_CHANNEL;
      type: 'SHORTS_SEQUENCE_ITEMS';
      items: ShortsSequenceItem[];
    }
  | {
      channel: typeof MAIN_WORLD_CHANNEL;
      type: 'SHORTS_NAVIGATE_DONE';
      videoId: string;
      found: boolean;
    }
  | {
      channel: typeof MAIN_WORLD_CHANNEL;
      type: 'YT_INNERTUBE_CONFIG';
      apiKey?: string;
      clientVersion?: string;
    }
  | {
      channel: typeof MAIN_WORLD_CHANNEL;
      type: 'CARD_INTERACTION_META';
      items: CardInteractionMetaItem[];
    }
  | {
      channel: typeof MAIN_WORLD_CHANNEL;
      type: 'CARD_DISMISSED';
      videoId: string;
      scope: 'video' | 'channel';
      channelName?: string;
      channelUrl?: string;
    };

export type MainWorldRequestPayload =
  | {
      channel: typeof MAIN_WORLD_CHANNEL;
      type: 'BRIDGE_ACTIVATE';
    }
  | {
      channel: typeof MAIN_WORLD_CHANNEL;
      type: 'BRIDGE_READY';
    }
  | {
      channel: typeof MAIN_WORLD_CHANNEL;
      type: 'REQUEST_WATCH_CAPTIONS';
      videoId: string;
    }
  | {
      channel: typeof MAIN_WORLD_CHANNEL;
      type: 'SHORTS_PLAYER_CONTROL';
      action: 'pause' | 'play';
    }
  | {
      channel: typeof MAIN_WORLD_CHANNEL;
      type: 'SHORTS_NAVIGATE_TO_VIDEO';
      videoId: string;
      direction?: 'prev' | 'next';
      expectedHops?: number;
      beyondTargetIds?: string[];
    }
  | {
      channel: typeof MAIN_WORLD_CHANNEL;
      type: 'OPEN_NATIVE_CARD_MENU';
      requestId: string;
      videoId?: string;
      channelName?: string;
      channelUrl?: string;
    };
