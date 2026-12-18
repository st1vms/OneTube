import { isRichStructuredInfoCategory } from '../../shared/description-utils';
import { classifyYouTubePageType } from '../../shared/diagnostics';
import { hasAcceptedConsent } from '../../shared/legal';
import type { ContentToSwMessage } from '../../shared/messages';
import {
  forgetRevealedVideosForRules,
  getRules,
  rememberRevealedVideosForRules,
} from '../../shared/storage';
import { SHORTS_AD_RULE_ID, SHORTS_AD_RULE_NAME } from '../../shared/types';
import {
  getCachedCardMetadata,
  resetTabNavigationBudget,
  setInnertubeClientConfig,
} from '../fetcher';
import { ensureOffscreenDocument } from '../offscreen-manager';
import { sendToOffscreen } from './sw-offscreen-bridge';
import {
  computeCardInputSig,
  dispatchCachedWatchCaptions,
  mergeCardMetadata,
  needsCaptionsForSurface,
  needsDescriptionForSurface,
  needsPlayerMetaForSurface,
  needsVisualForSurface,
  resolveCardFetchVideoId,
} from './sw-pass2-helpers';
import {
  drainPass2CaptionQueue,
  drainPass2VisualQueue,
  enqueuePass2Items,
} from './sw-pass2-workers';
import { hasLiveContentPort, sendToTab } from './sw-ports';
import {
  clearPass2QueueForTab,
  clearSwCardProgressForTab,
  getEffectiveActiveRules,
  getOrCreateTabStats,
  hasUnsatisfiedCaptionRule,
  isEvaluationPausedForModelLoad,
  isSwCardSkipPass2,
  makeSwCardKey,
  MAX_SETTLED_CARD_TRACK,
  resetTabStats,
  setSwWatchCaptionsCache,
  swState,
  updateVideoMetaIndex,
  type QueuedPass2Item,
} from './sw-state';
import {
  loadInitialState,
  persistDiagnosticEntries,
  queueActivityLog,
  queueTotalsIncrement,
  swDiag,
} from './sw-telemetry';

async function handleEvaluateVideos(
  tabId: number,
  msg: Extract<ContentToSwMessage, { type: 'EVALUATE_VIDEOS' }>
): Promise<void> {
  if (!swState.cachedSettings.masterEnabled || isEvaluationPausedForModelLoad()) return;
  const effectiveRules = getEffectiveActiveRules();
  const activeRules = effectiveRules.filter((r) => r.enabled);
  if (activeRules.length === 0) {
    const tabStat = getOrCreateTabStats(tabId);
    for (const video of msg.videos) {
      tabStat.scannedIds.add(video.videoId);
      tabStat.blockedIds.delete(video.videoId);
      tabStat.highlightedIds.delete(video.videoId);
      sendToTab(tabId, {
        type: 'VIDEO_EVALUATED',
        result: {
          videoId: video.videoId,
          surface: video.surface,
          ruleSetHash: swState.currentRuleSetHash,
          topFilter: null,
          topHighlighter: null,
          allMatches: [],
          inferenceMs: 0,
          fromCache: false,
          visualEvaluated: true,
        },
      });
    }
    return;
  }

  // Capture navigation generation & rule hash BEFORE awaiting offscreen creation so rapid
  // Back/Forward clicks never dispatch stale jobs from an abandoned page after CANCEL_TAB_JOBS!
  const navGen = swState.tabNavGeneration.get(tabId) ?? 0;
  const jobHash = swState.currentRuleSetHash;
  await ensureOffscreenDocument();
  if (
    isEvaluationPausedForModelLoad() ||
    swState.currentRuleSetHash !== jobHash ||
    (swState.tabNavGeneration.get(tabId) ?? 0) !== navGen ||
    !hasLiveContentPort(tabId)
  ) {
    return;
  }
  if (swState.lastOffscreenRuleSetHash !== jobHash) {
    swState.lastOffscreenRuleSetHash = jobHash;
    sendToOffscreen({
      type: 'UPDATE_RULES',
      rules: getEffectiveActiveRules(),
      ruleSetHash: jobHash,
    });
  }

  // Pass 1 (Instant, zero network wait): merge any RAM-cached metadata synchronously so
  // navigating Back to /results evaluates in a single pass with zero mask flicker!
  const pass2Items: QueuedPass2Item[] = [];
  const batchNow = Date.now();

  for (const video of msg.videos) {
    const fetchVid = resolveCardFetchVideoId(video);
    const hasAuthoritativeMeta =
      Boolean(video.metadataFromPage) ||
      (video.surface === 'watch'
        ? Boolean(
            video.category ||
              (video.description && video.tags && video.tags.length > 0)
          )
        : video.surface === 'shorts' &&
          Boolean(video.category && video.tags && video.tags.length > 0 && video.description));
    const isUnhydratedShort =
      video.surface === 'shorts' &&
      (!video.title.trim() || video.title.trim() === video.videoId);
    const wantsPlayerMeta = Boolean(
      fetchVid &&
        (needsPlayerMetaForSurface(video.surface) || isUnhydratedShort) &&
        !hasAuthoritativeMeta
    );
    const wantsDesc = Boolean(
      fetchVid && needsDescriptionForSurface(video.surface) && !hasAuthoritativeMeta
    );
    const wantsCaptions = Boolean(fetchVid && needsCaptionsForSurface(video.surface));

    const cardKey = makeSwCardKey(tabId, navGen, jobHash, video.videoId);
    const cachedMeta =
      fetchVid && (wantsPlayerMeta || needsDescriptionForSurface(video.surface))
        ? getCachedCardMetadata(fetchVid)
        : undefined;
    const pass1Video =
      cachedMeta &&
      (cachedMeta.description ||
        cachedMeta.tags.length > 0 ||
        cachedMeta.title ||
        cachedMeta.category ||
        (cachedMeta.structuredInfo && cachedMeta.structuredInfo.length > 0))
        ? mergeCardMetadata(video, cachedMeta)
        : video;

    const inputSig = computeCardInputSig(pass1Video);
    const prevInputSig = swState.cardInputSigByKey.get(cardKey);
    const inputMetadataChanged = prevInputSig !== undefined && prevInputSig !== inputSig;
    if (
      swState.cardInputSigByKey.size >= MAX_SETTLED_CARD_TRACK &&
      !swState.cardInputSigByKey.has(cardKey)
    ) {
      const oldest = swState.cardInputSigByKey.keys().next().value;
      if (oldest) swState.cardInputSigByKey.delete(oldest);
    }
    swState.cardInputSigByKey.set(cardKey, inputSig);
    if (inputMetadataChanged) {
      const prevTitle = prevInputSig?.split('\u0000', 1)[0] ?? '';
      const nextTitle = pass1Video.title;
      const preserveWatchVisual = Boolean(
        video.surface === 'watch' &&
          !(
            prevTitle &&
            prevTitle !== video.videoId &&
            nextTitle &&
            nextTitle !== video.videoId &&
            prevTitle !== nextTitle
          )
      );
      swState.settledCardRulesByKey.delete(cardKey);
      swState.matchedCardRulesByKey.delete(cardKey);
      swState.maskedCardKeys.delete(cardKey);
      swState.pass1DispatchedCardKeys.delete(cardKey);
      swState.pass1CompletedCardKeys.delete(cardKey);
      if (!preserveWatchVisual) {
        swState.visualCompletedCardKeys.delete(cardKey);
        swState.inFlightVisualJobs.delete(cardKey);
      }
      swState.captionCompletedCardKeys.delete(cardKey);
      swState.inFlightCaptionJobs.delete(cardKey);
    }

    updateVideoMetaIndex(
      pass1Video.videoId,
      pass1Video.title,
      pass1Video.channelName,
      pass1Video.channelUrl
    );

    // Viewport-only Pass 2 gating: off-screen feed/sidebar cards (priority > 2) stay on Pass 1
    // passive page data until scrolled near the viewport. Also skip Pass 2 once a Filter hides the card.
    const isViewportEligibleForPass2 =
      video.priority <= 2 || video.surface === 'shorts' || video.surface === 'watch';
    const allowBackgroundYouTubeApi = !swState.cachedSettings.pageDataOnlyMode;
    const skipAllPass2ForCard =
      !isViewportEligibleForPass2 ||
      isSwCardSkipPass2(tabId, navGen, jobHash, video.videoId, video.surface);

    const needVisual =
      !skipAllPass2ForCard &&
      needsVisualForSurface(video.surface) &&
      !swState.visualCompletedCardKeys.has(cardKey) &&
      !swState.inFlightVisualJobs.has(cardKey);
    const needDesc =
      !skipAllPass2ForCard &&
      allowBackgroundYouTubeApi &&
      wantsPlayerMeta &&
      cachedMeta === undefined;
    const deferPass1ForShortMeta =
      isUnhydratedShort &&
      needDesc &&
      !pass1Video.title.trim() &&
      !pass1Video.channelName.trim();

    const isAlreadyPass1Evaluated =
      !inputMetadataChanged &&
      prevInputSig === inputSig &&
      swState.pass1DispatchedCardKeys.has(cardKey);
    const isPromotedInFlightPass1 = Boolean(
      isAlreadyPass1Evaluated &&
        pass1Video.priority <= 1 &&
        !swState.pass1CompletedCardKeys.has(cardKey)
    );

    if ((!isAlreadyPass1Evaluated || isPromotedInFlightPass1) && !deferPass1ForShortMeta) {
      if (
        swState.pass1DispatchedCardKeys.size >= MAX_SETTLED_CARD_TRACK &&
        !swState.pass1DispatchedCardKeys.has(cardKey)
      ) {
        swState.pass1DispatchedCardKeys.clear();
      }
      swState.pass1DispatchedCardKeys.add(cardKey);
      sendToOffscreen({
        type: 'EVALUATE_VIDEO_JOB',
        tabId,
        ruleSetHash: jobHash,
        video: pass1Video,
        resetSettled: inputMetadataChanged || undefined,
      });
    }

    const needMusicAttr = Boolean(
      !skipAllPass2ForCard &&
        allowBackgroundYouTubeApi &&
        !swState.cachedSettings.lowTrafficMode &&
        fetchVid &&
        needsDescriptionForSurface(video.surface) &&
        !needDesc &&
        ((wantsDesc &&
          !pass1Video.category &&
          cachedMeta &&
          !cachedMeta.category &&
          !cachedMeta.musicAttributionChecked) ||
          (isRichStructuredInfoCategory(pass1Video.category) &&
            !(pass1Video.structuredInfo && pass1Video.structuredInfo.length > 0) &&
            !cachedMeta?.structuredAttrChecked))
    );
    const needCaptions = Boolean(
      !skipAllPass2ForCard &&
        allowBackgroundYouTubeApi &&
        wantsCaptions &&
        !needDesc &&
        fetchVid &&
        ((cachedMeta?.captionTracks && cachedMeta.captionTracks.length > 0) ||
          swState.watchCaptionsCache.has(fetchVid)) &&
        !swState.captionCompletedCardKeys.has(cardKey) &&
        !swState.inFlightCaptionJobs.has(cardKey) &&
        hasUnsatisfiedCaptionRule(tabId, navGen, jobHash, video.videoId, video.surface)
    );
    if (needVisual || needDesc || needMusicAttr || needCaptions) {
      pass2Items.push({
        tabId,
        navGen,
        jobHash,
        video: pass1Video,
        fetchVid,
        needVisual,
        needDesc,
        needMusicAttr,
        needCaptions,
        resolvedMeta: cachedMeta ?? undefined,
        enqueuedAt: batchNow,
        enqueueSeq: swState.nextPass2EnqueueSeq++,
      });
    }
  }

  if (pass2Items.length > 0) {
    enqueuePass2Items(pass2Items);
  }
}

export async function handleContentMessage(
  tabId: number,
  msg: ContentToSwMessage
): Promise<void> {
  // Enqueue remembered-reveal mutations synchronously before awaiting loadInitialState() so an
  // immediate tab reload's `init` handshake (`getRememberedRevealsSerialized`) strictly observes
  // this write even on a cold Service Worker boot.
  if (msg.type === 'REMEMBER_REVEALED_VIDEOS') {
    const videoIds = Array.isArray(msg.videoIds)
      ? msg.videoIds.filter((v): v is string => typeof v === 'string')
      : [];
    const ruleIds = Array.isArray(msg.ruleIds)
      ? msg.ruleIds.filter((r): r is string => typeof r === 'string')
      : [];
    await rememberRevealedVideosForRules(
      videoIds,
      ruleIds,
      async () => {
        await loadInitialState();
        if (!hasAcceptedConsent(swState.cachedSettings)) return null;
        return getRules();
      },
      msg.timestamp
    );
    return;
  }
  if (msg.type === 'FORGET_REVEALED_VIDEOS') {
    const videoIds = Array.isArray(msg.videoIds)
      ? msg.videoIds.filter((v): v is string => typeof v === 'string')
      : [];
    const ruleIds = Array.isArray(msg.ruleIds)
      ? msg.ruleIds.filter((r): r is string => typeof r === 'string')
      : undefined;
    await forgetRevealedVideosForRules(videoIds, ruleIds, async () => {
      await loadInitialState();
      return hasAcceptedConsent(swState.cachedSettings);
    });
    return;
  }

  await loadInitialState();
  if (!hasAcceptedConsent(swState.cachedSettings)) return;

  switch (msg.type) {
    case 'PAGE_NAVIGATED': {
      swState.tabNavGeneration.set(tabId, (swState.tabNavGeneration.get(tabId) ?? 0) + 1);
      resetTabNavigationBudget(tabId);
      resetTabStats(tabId);
      clearSwCardProgressForTab(tabId);
      clearPass2QueueForTab(tabId);
      sendToOffscreen({ type: 'CANCEL_TAB_JOBS', tabId });
      drainPass2VisualQueue();
      drainPass2CaptionQueue();
      if (msg.surface !== 'watch') {
        swState.activeWatchContexts.delete(tabId);
      }
      let navPathname = '';
      try {
        navPathname = new URL(msg.url, 'https://www.youtube.com').pathname;
      } catch {
        navPathname = '';
      }
      const pageType = classifyYouTubePageType(navPathname);
      swDiag.log('dom', 'debug', 'page_navigated', `Tab navigated to ${msg.surface} (${pageType})`, {
        tabId,
        surface: msg.surface,
        pageType,
        pathname: navPathname || undefined,
      });
      break;
    }

    case 'FEED_VIEW_RESET': {
      if (msg.surface !== 'feed') break;
      swState.tabNavGeneration.set(tabId, (swState.tabNavGeneration.get(tabId) ?? 0) + 1);
      resetTabNavigationBudget(tabId);
      resetTabStats(tabId);
      clearSwCardProgressForTab(tabId);
      clearPass2QueueForTab(tabId);
      sendToOffscreen({ type: 'CANCEL_TAB_JOBS', tabId });
      drainPass2VisualQueue();
      drainPass2CaptionQueue();
      swDiag.log(
        'dom',
        'debug',
        'feed_view_reset',
        'Feed filter chip switched; cleared stale off-chip evaluation backlog',
        {
          tabId,
          surface: msg.surface,
        }
      );
      break;
    }

    case 'WATCH_CONTEXT': {
      if (msg.context) {
        swState.activeWatchContexts.set(tabId, msg.context);
        updateVideoMetaIndex(msg.context.videoId, msg.context.title, msg.context.channelName);
      } else {
        swState.activeWatchContexts.delete(tabId);
      }
      break;
    }

    case 'EVALUATE_VIDEOS': {
      await handleEvaluateVideos(tabId, msg);
      break;
    }

    case 'WATCH_CAPTIONS_TRACKS': {
      const existing = swState.watchCaptionsCache.get(msg.videoId) ?? {};
      existing.tracks = msg.tracks;
      setSwWatchCaptionsCache(msg.videoId, existing);
      await dispatchCachedWatchCaptions(tabId, msg.videoId);
      break;
    }

    case 'WATCH_CAPTIONS_PAYLOAD': {
      const existing = swState.watchCaptionsCache.get(msg.videoId) ?? {};
      existing.rawPayload = msg.rawPayload;
      existing.format = msg.format;
      setSwWatchCaptionsCache(msg.videoId, existing);
      swState.sandboxVideoBundleCache.delete(msg.videoId);
      await dispatchCachedWatchCaptions(tabId, msg.videoId);
      break;
    }

    case 'WATCH_CAPTIONS_CUES': {
      const existing = swState.watchCaptionsCache.get(msg.videoId) ?? {};
      existing.cues = msg.cues;
      setSwWatchCaptionsCache(msg.videoId, existing);
      swState.sandboxVideoBundleCache.delete(msg.videoId);
      await dispatchCachedWatchCaptions(tabId, msg.videoId);
      break;
    }

    case 'WATCH_RECHECK_CAPTIONS': {
      await dispatchCachedWatchCaptions(tabId, msg.videoId);
      break;
    }

    case 'WATCH_LIVE_CAPTION': {
      if (!swState.cachedSettings.masterEnabled || isEvaluationPausedForModelLoad()) return;
      const hasWatchCaptionRule = getEffectiveActiveRules().some(
        (r) => r.enabled && r.type === 'filter' && r.surfaces.watch && r.modalities.captions
      );
      if (!hasWatchCaptionRule) return;

      const navGen = swState.tabNavGeneration.get(tabId) ?? 0;
      await ensureOffscreenDocument();
      if (
        isEvaluationPausedForModelLoad() ||
        (swState.tabNavGeneration.get(tabId) ?? 0) !== navGen ||
        !hasLiveContentPort(tabId)
      ) {
        return;
      }
      if (swState.lastOffscreenRuleSetHash !== swState.currentRuleSetHash) {
        swState.lastOffscreenRuleSetHash = swState.currentRuleSetHash;
        sendToOffscreen({
          type: 'UPDATE_RULES',
          rules: getEffectiveActiveRules(),
          ruleSetHash: swState.currentRuleSetHash,
        });
      }
      sendToOffscreen({
        type: 'EVALUATE_LIVE_CAPTION_JOB',
        tabId,
        videoId: msg.videoId,
        timestampSec: msg.timestampSec,
        text: msg.text,
      });
      break;
    }

    case 'WATCH_FRAME': {
      if (
        !swState.cachedSettings.masterEnabled ||
        !swState.cachedSettings.aiEnabled ||
        isEvaluationPausedForModelLoad()
      ) {
        return;
      }
      const hasWatchVisualRule = getEffectiveActiveRules().some(
        (r) => r.enabled && r.type === 'filter' && r.surfaces.watch && r.modalities.visual
      );
      if (!hasWatchVisualRule) return;
      if (
        swState.currentModelStatus.state === 'not_downloaded' ||
        swState.currentModelStatus.state === 'paused' ||
        swState.currentModelStatus.state === 'deleting' ||
        swState.currentModelStatus.state === 'error'
      ) {
        return;
      }

      const navGen = swState.tabNavGeneration.get(tabId) ?? 0;
      await ensureOffscreenDocument();
      if (
        isEvaluationPausedForModelLoad() ||
        (swState.tabNavGeneration.get(tabId) ?? 0) !== navGen ||
        !hasLiveContentPort(tabId)
      ) {
        return;
      }
      if (swState.lastOffscreenRuleSetHash !== swState.currentRuleSetHash) {
        swState.lastOffscreenRuleSetHash = swState.currentRuleSetHash;
        sendToOffscreen({
          type: 'UPDATE_RULES',
          rules: getEffectiveActiveRules(),
          ruleSetHash: swState.currentRuleSetHash,
        });
      }
      sendToOffscreen({
        type: 'EVALUATE_FRAME_JOB',
        tabId,
        videoId: msg.videoId,
        timestampSec: msg.timestampSec,
        frameBase64: msg.frameBase64,
      });
      break;
    }

    case 'RECORD_WATCH_PAUSE': {
      getOrCreateTabStats(tabId).watchPauses++;
      swState.sessionCounters.watchPauses++;
      queueTotalsIncrement({ watchPauses: 1 });
      queueActivityLog({
        timestamp: Date.now(),
        videoId: msg.videoId,
        title: msg.title,
        channelName: msg.channelName,
        surface: 'watch',
        action: 'watch_paused',
        ruleId: msg.match.ruleId,
        ruleName: msg.match.ruleName,
        modality: msg.match.modality,
        matchSource: msg.match.matchSource,
        matchedExcerpt: msg.match.matchedExcerpt,
        matchDetail: msg.match.matchDetail,
        score: msg.match.score,
      });
      swDiag.log('eval', 'info', 'watch_pause_triggered', 'Paused Watch playback on filter rule match', {
        tabId,
        videoId: msg.videoId,
        ruleId: msg.match.ruleId,
        ruleName: msg.match.ruleName,
        modality: msg.match.modality,
        matchSource: msg.match.matchSource ?? null,
        matchedExcerpt: msg.match.matchedExcerpt ?? null,
        matchDetail: msg.match.matchDetail ?? null,
        score: Number(msg.match.score.toFixed(3)),
      });
      break;
    }

    case 'RECORD_SHORTS_AD_BLOCKED': {
      if (
        !hasAcceptedConsent(swState.cachedSettings) ||
        !swState.cachedSettings.masterEnabled ||
        !swState.cachedSettings.hideShortsAds
      ) {
        break;
      }
      const surface = msg.surface ?? 'shorts';
      const adKey = `${tabId}:${msg.videoId}:${SHORTS_AD_RULE_ID}`;
      if (swState.loggedSessionEvents.has(adKey)) break;
      swState.loggedSessionEvents.add(adKey);
      const tabStat = getOrCreateTabStats(tabId);
      tabStat.scannedIds.add(msg.videoId);
      tabStat.blockedIds.add(msg.videoId);
      swState.sessionCounters.videosScanned++;
      swState.sessionCounters.videosBlocked++;
      queueTotalsIncrement({ videosScanned: 1, videosBlocked: 1 });
      queueActivityLog({
        timestamp: Date.now(),
        videoId: msg.videoId,
        title: msg.title || (surface === 'shorts' ? 'Sponsored Short' : 'Sponsored Video'),
        channelName: msg.channelName || 'Sponsored',
        surface,
        action: 'blocked',
        ruleId: SHORTS_AD_RULE_ID,
        ruleName: SHORTS_AD_RULE_NAME,
        modality: 'shorts_ad',
        matchSource: 'shorts_ad',
        score: 1,
      });
      swDiag.log(
        'dom',
        'info',
        'shorts_ad_blocked',
        `Blocked sponsored ${surface === 'shorts' ? 'Short' : 'video'} via Hide Sponsored Videos/Shorts`,
        {
          tabId,
          videoId: msg.videoId,
          surface,
          ...(msg.reason ? { reason: msg.reason } : {}),
          ...(typeof msg.isCow === 'boolean' ? { isCow: msg.isCow } : {}),
        }
      );
      if (swState.loggedSessionEvents.size > 4000) {
        swState.loggedSessionEvents.clear();
      }
      break;
    }

    case 'YT_INNERTUBE_CONFIG': {
      setInnertubeClientConfig({
        apiKey: msg.apiKey,
        clientVersion: msg.clientVersion,
      });
      break;
    }

    case 'PAGE_STATS_UPDATED': {
      swState.tabReportedPageStats.set(tabId, msg.stats);
      break;
    }

    case 'DIAGNOSTIC_LOG_BATCH': {
      void persistDiagnosticEntries(msg.entries);
      break;
    }
  }
}
