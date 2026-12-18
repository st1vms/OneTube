export { extractVerifiedMusicCategoryFromInitialData } from '../shared/description-utils';
export {
  setFetcherDiagnosticLogger,
  type BundleCaptionsStatus,
  type CardCaptionsData,
  type CardStructuredAttributionResult,
  type CardVideoMetadata,
  type FetchedCaptions,
  type FetchedYouTubeVideoBundle,
  type FetchVideoBundleOptions,
  type PreCapturedWatchCaptions,
} from './fetcher/fetcher-context';
export {
  configureYouTubeRequestLimiter,
  getYouTubeRateLimitState,
  resetTabNavigationBudget,
  resetYouTubeRequestLimiterForTests,
  YouTubeRequestLimiter,
  type YouTubeRateLimitState,
  type YouTubeRequestLimiterConfig,
  type YouTubeRequestPriority,
} from './fetcher/rate-limiter';
export {
  areYouTubeDnrRulesRegistered,
  ensureYouTubeInnertubeHeaderRule,
  removeYouTubeDnrRules,
  setInnertubeClientConfig,
  YT_DNR_NEXT_RULE_ID,
  YT_DNR_PLAYER_RULE_ID,
  YT_DNR_RULE_IDS,
  YT_DNR_TIMEDTEXT_RULE_ID,
  YT_DNR_TRANSCRIPT_RULE_ID,
} from './fetcher/dnr-policy';
export {
  extractJsonObjectAfterMarker,
  extractVideoIdFromInput,
  parseYouTubeWatchHtml,
  type ParsedWatchHtml,
} from './fetcher/watch-html-parser';
export {
  fetchCardMusicAttribution,
  fetchCardStructuredAttribution,
  fetchThumbnailAsBase64,
  fetchVideoMetadataForCard,
  fetchVideoThumbnailsAsBase64,
  getCachedCardMetadata,
} from './fetcher/card-metadata';
export {
  fetchCaptionsPayload,
  fetchCardCaptionsForVideo,
  fetchWatchCaptionsFallback,
  getCachedCardCaptions,
  isCardTimedtextCooldownActive,
  prioritizeCaptionTracks,
  type WatchCaptionsFallbackResult,
} from './fetcher/captions-fetcher';
export { fetchYouTubeVideoBundle } from './fetcher/sandbox-bundle';

import { clearCardCaptionCachesInternalForTests } from './fetcher/captions-fetcher';
import { clearCardMetaAndThumbnailCachesForTests } from './fetcher/card-metadata';
import { resetHeaderRuleInitPromiseForTests } from './fetcher/dnr-policy';
import { resetYouTubeRequestLimiterForTests } from './fetcher/rate-limiter';
import { clearVideoBundleCacheForTests } from './fetcher/sandbox-bundle';

export function resetCardCaptionCachesForTests(): void {
  clearCardCaptionCachesInternalForTests();
  clearCardMetaAndThumbnailCachesForTests();
  clearVideoBundleCacheForTests();
  resetHeaderRuleInitPromiseForTests();
  resetYouTubeRequestLimiterForTests();
}
