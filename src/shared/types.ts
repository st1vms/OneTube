export type RuleType = 'filter' | 'highlighter';
export type SurfaceType = 'feed' | 'sidebar' | 'shorts' | 'watch';
export type MatchModality =
  | 'exact_text'
  | 'semantic_text'
  | 'visual_thumbnail'
  | 'caption'
  | 'video_frame';
export type HardwareBackend = 'auto' | 'webgpu' | 'wasm';
export type ActiveBackend = 'webgpu' | 'wasm' | 'keyword-only';
export type ModelPackId = 'multilingual-lite' | 'multilingual-balanced' | 'text-only-lite';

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
    visual: boolean;
    captions: boolean;
  };
  glowColor: string;
  createdAt: number;
  updatedAt: number;
}

export interface VideoCardInput {
  videoId: string;
  surface: SurfaceType;
  title: string;
  channelName: string;
  snippet?: string;
  thumbnailUrl: string;
  videoUrl: string;
  durationText?: string;
  metaText?: string;
  priority: number; // 0 (highest) to 3 (lowest)
}

export interface RuleMatch {
  ruleId: string;
  ruleName: string;
  ruleType: RuleType;
  score: number; // 0.0 - 1.0
  modality: MatchModality;
  matchedExcerpt?: string;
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
  masterEnabled: boolean;
  advancedMode: boolean;
  backendPreference: HardwareBackend;
  watchSampleFps: number; // 0.25 - 2.0
  maxLogEntries: number;
  maxCachedVideos: number;
  modelPack: ModelPackId;
  aiEnabled: boolean;
}

export interface ModelStatus {
  state: 'uninitialized' | 'not_downloaded' | 'downloading' | 'loading' | 'ready' | 'error';
  buildMode: 'cws' | 'bundled';
  modelPack: ModelPackId;
  modelId: string;
  activeBackend: ActiveBackend;
  webgpuAvailable: boolean;
  downloadProgress: number; // 0 - 100
  downloadFile?: string;
  error?: string;
  bundledModels: string[];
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
  score: number;
}

export interface CacheStats {
  cachedVideos: number;
  cachedRules: number;
  logEntries: number;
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
  masterEnabled: true,
  advancedMode: false,
  backendPreference: 'auto',
  watchSampleFps: 0.5,
  maxLogEntries: 1000,
  maxCachedVideos: 5000,
  modelPack: 'multilingual-lite',
  aiEnabled: true,
};
