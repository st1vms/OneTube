import type {
  DiagnosticLevel,
  RuleMatch,
  SurfaceType,
  VideoCardInput,
  VideoEvaluationResult,
} from '../../../shared/types';
import type { ShelfMountPoint } from '../../selectors';

export type FeedSurface = Extract<SurfaceType, 'feed' | 'sidebar'>;

export interface TrackedCard {
  videoId: string;
  element: HTMLElement;
  elements: Set<HTMLElement>;
  input: VideoCardInput;
  lastEvaluatedHash: string;
  inFlightHash: string;
  inFlightAt: number;
  lastDispatchedPriority: number;
  bestEvaluatedPriority: number;
  lastResult?: VideoEvaluationResult;
}

export interface CachedCardResult {
  result: VideoEvaluationResult;
  title: string;
  channelName: string;
  category: string;
  evalCount: number;
}

export interface SponsoredCardRecord {
  element: HTMLElement;
  elements: Set<HTMLElement>;
  match: RuleMatch;
  title: string;
  channelName: string;
}

export interface SponsoredCardBlockedInfo {
  videoId: string;
  title: string;
  channelName: string;
  surface: FeedSurface;
  reason?: string;
}

export type FeedDiagnosticCallback = (
  level: DiagnosticLevel,
  event: string,
  message: string,
  data?: Record<string, unknown>
) => void;

export interface CardSurfaceScannerOptions {
  surface: FeedSurface;
  cardSelector: string;
  sponsoredCardSelector?: string;
  scanRootResolver?: () => ParentNode | null;
  sponsoredScanRootResolver?: () => ParentNode | null;
  mountResolver: () => HTMLElement | ShelfMountPoint | null;
  deduplicateOriginal?: () => boolean;
  maxShelfItems?: () => number;
  onRequestEvaluate: (videos: VideoCardInput[]) => void;
  onSponsoredCardBlocked?: (info: SponsoredCardBlockedInfo) => void;
  onOpenNativeMenu?: (
    sourceCard: HTMLElement,
    anchorBtn: HTMLElement,
    card: Pick<VideoCardInput, 'videoId' | 'channelName' | 'channelUrl'>
  ) => void;
  onRememberRevealed?: (
    videoId: string,
    ruleIds: string[],
    aliasVideoIds?: string[]
  ) => void;
  onForgetRevealed?: (
    videoId: string,
    ruleIds: string[],
    aliasVideoIds?: string[]
  ) => void;
  onFilterChipChanged?: () => void;
  onPageStatsChanged?: () => void;
  onDiagnostic?: FeedDiagnosticCallback;
}

export const IN_FLIGHT_RETRY_TIMEOUT_MS = 15000;
export const ROOT_PENDING_RETRY_DELAYS_MS = [50, 100, 150, 250, 400, 700, 1200] as const;
export const UNEVALUATED_RETRY_DELAYS_MS = [2000, 4500] as const;
export const MAX_RECENT_RESULTS = 400;
