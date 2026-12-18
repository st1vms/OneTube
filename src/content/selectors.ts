export {
  buildFallbackThumbnailUrl,
  classifyYouTubeRoute,
  extractPlaylistIdFromUrl,
  extractVideoIdFromUrl,
  findFeedScanRoot,
  findFeedShelfMountPoint,
  findFeedShelfMountTarget,
  findSidebarScanRoot,
  findSidebarShelfMountTarget,
  findSidebarSponsoredScanRoot,
  isInsideHiddenYouTubePage,
  isInsideSearchSecondaryPanel,
  isSearchResultsPage,
  YT_SELECTORS,
  type PageRoute,
  type ShelfMountPoint,
} from './selectors/routes-and-roots';
export {
  extractCardAnimatedPreviewUrl,
  extractCardChannelUrl,
  extractCardInput,
  findNativeCardMenuButton,
  isYouTubeShortCardElement,
} from './selectors/card-extractor';
export {
  detectSponsoredVideoCard,
  extractSponsoredCardMeta,
  isSponsoredVideoCardElement,
  type SponsoredCardDetectionReason,
} from './selectors/sponsored-card-detector';
export {
  detectShortsAdReason,
  extractShortsAdMeta,
  getSingleOwnerShortsOverlayScope,
  hasShortsPlayerAdState,
  hasVisibleOrganicShortsChannel,
  isShortsAdElement,
  isStandaloneShortsReelElement,
  type ShortMetaFallback,
  type ShortsAdDetectionReason,
} from './selectors/shorts-ad-detector';
export {
  extractOwnReelThumbnailUrl,
  extractPreloadedShortInput,
  extractPreloadedShortVideoId,
  extractReelOwnVideoId,
  extractShortDomText,
  hasOwnReelPreloadSignal,
  type ShortDomStaleGuard,
} from './selectors/shorts-reel-extractor';
