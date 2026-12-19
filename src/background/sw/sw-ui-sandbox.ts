import { hasAcceptedConsent } from '../../shared/legal';
import type {
  SwToOffscreenMessage,
  TestRuleResultPayload,
  TestVideoMeta,
  UiClassifyKeywordsVisualResponse,
  UiRequestMessage,
} from '../../shared/messages';
import {
  formatSandboxTimeoutMessage,
  isSandboxBundleCacheValid,
  resolveSandboxTimeoutMs,
} from '../../shared/sandbox';
import type { CaptionCue, StructuredVideoInfoItem } from '../../shared/types';
import { fallbackClassifyKeywordsVisual } from '../../shared/visualizability';
import {
  extractVideoIdFromInput,
  fetchYouTubeVideoBundle,
  removeYouTubeDnrRules,
} from '../fetcher';
import { ensureOffscreenDocument } from '../offscreen-manager';
import { bootOffscreen, sendToOffscreen } from './sw-offscreen-bridge';
import {
  buildSupersededSandboxResult,
  clearPendingRuleTest,
  SANDBOX_BUNDLE_CACHE_MAX,
  SANDBOX_BUNDLE_CACHE_TTL_MS,
  supersedePendingRuleTests,
  swState,
} from './sw-state';
import { swDiag } from './sw-telemetry';

export async function handleUiTestRule(
  msg: Extract<UiRequestMessage, { type: 'UI_TEST_RULE' }>
): Promise<TestRuleResultPayload> {
  const requestId = crypto.randomUUID();
  const sandboxSeq = ++swState.latestSandboxTestSeq;
  supersedePendingRuleTests();
  if (!hasAcceptedConsent(swState.cachedSettings)) {
    return {
      type: 'TEST_RULE_RESULT',
      requestId,
      match: null,
      textScore: 0,
      titleScore: null,
      channelScore: null,
      categoryScore: null,
      descriptionScore: null,
      imageScore: null,
      captionsScore: null,
      error: 'Please accept the Picalu privacy notice before testing rules.',
      inferenceMs: 0,
    };
  }
  await ensureOffscreenDocument();
  if (sandboxSeq !== swState.latestSandboxTestSeq) {
    return buildSupersededSandboxResult(requestId);
  }

  let sampleText = msg.sampleText;
  let sampleTitle: string | undefined;
  let sampleChannel: string | undefined;
  let sampleDescription: string | undefined;
  let sampleTags: string[] | undefined;
  let sampleCategory: string | undefined;
  let sampleStructuredInfo: StructuredVideoInfoItem[] | undefined;
  let sampleIsLive: boolean | undefined;
  let sampleIsOfficialMusicTrack: boolean | undefined;
  let sampleImageBase64 = msg.sampleImageBase64;
  let sampleImagesBase64: string[] | undefined;
  let rawCaptionPayload: string | undefined;
  let captionFormat: 'json3' | 'xml' | undefined;
  let captionCues: CaptionCue[] | undefined;
  let videoMeta: TestVideoMeta | undefined;

  if (msg.sampleUrl && msg.sampleUrl.trim()) {
    const includeCaptions = Boolean(msg.rule.modalities.captions);
    const parsedSampleId = extractVideoIdFromInput(msg.sampleUrl.trim());
    const preCaptured =
      includeCaptions && parsedSampleId
        ? swState.watchCaptionsCache.get(parsedSampleId)
        : undefined;
    const hasPreCapturedWatchCaptions = Boolean(
      preCaptured &&
        ((preCaptured.cues && preCaptured.cues.length > 0) ||
          (preCaptured.rawPayload && preCaptured.format))
    );
    const cachedEntry = parsedSampleId
      ? swState.sandboxVideoBundleCache.get(parsedSampleId)
      : undefined;
    const cacheValid = Boolean(
      cachedEntry &&
        isSandboxBundleCacheValid({
          cachedAt: cachedEntry.cachedAt,
          now: Date.now(),
          ttlMs: SANDBOX_BUNDLE_CACHE_TTL_MS,
          includeCaptions,
          cachedIncludedCaptions: cachedEntry.includedCaptions,
          captionsStatus: cachedEntry.bundle.captionsStatus,
          hasPreCapturedWatchCaptions,
        })
    );
    let fetched: Awaited<ReturnType<typeof fetchYouTubeVideoBundle>>;
    if (cacheValid && cachedEntry) {
      fetched = cachedEntry.bundle;
    } else {
      try {
        fetched = await fetchYouTubeVideoBundle(msg.sampleUrl.trim(), {
          includeCaptions,
          preCapturedCaptions: preCaptured,
        });
      } finally {
        // Immediately clean up temporary DNR header rules if paused or in Page-Data-Only mode
        if (swState.cachedSettings.pageDataOnlyMode || !swState.cachedSettings.masterEnabled) {
          void removeYouTubeDnrRules();
        }
      }
      if (!('error' in fetched)) {
        if (swState.sandboxVideoBundleCache.size >= SANDBOX_BUNDLE_CACHE_MAX) {
          const oldestKey = swState.sandboxVideoBundleCache.keys().next().value;
          if (oldestKey) swState.sandboxVideoBundleCache.delete(oldestKey);
        }
        swState.sandboxVideoBundleCache.set(fetched.videoId, {
          bundle: fetched,
          includedCaptions: includeCaptions,
          cachedAt: Date.now(),
        });
      }
    }
    if ('error' in fetched) {
      return {
        type: 'TEST_RULE_RESULT',
        requestId,
        match: null,
        textScore: 0,
        titleScore: null,
        channelScore: null,
        categoryScore: null,
        descriptionScore: null,
        imageScore: null,
        captionsScore: null,
        captionsAvailable: false,
        error: fetched.error,
        inferenceMs: 0,
      };
    }
    sampleTitle = fetched.title;
    sampleChannel = fetched.channelName;
    sampleDescription = fetched.description;
    sampleTags = fetched.tags;
    sampleCategory = fetched.category;
    sampleStructuredInfo = fetched.structuredInfo;
    sampleIsLive = fetched.isLive;
    sampleIsOfficialMusicTrack = fetched.isOfficialMusicTrack;
    if (!sampleIsOfficialMusicTrack && msg.sampleUrl) {
      try {
        const parsedSampleUrl = new URL(msg.sampleUrl);
        const listParam = parsedSampleUrl.searchParams.get('list') ?? '';
        if (
          listParam === `RD${fetched.videoId}` ||
          (parsedSampleUrl.searchParams.get('start_radio') === '1' && /^RD/.test(listParam))
        ) {
          sampleIsOfficialMusicTrack = true;
        }
      } catch {
        // Ignore malformed sampleUrl
      }
    }
    sampleText = [fetched.title, fetched.channelName].filter(Boolean).join(' — ');
    sampleImageBase64 = fetched.thumbnailBase64 ?? sampleImageBase64;
    sampleImagesBase64 = fetched.thumbnailFramesBase64;
    rawCaptionPayload = includeCaptions ? fetched.rawCaptionPayload : undefined;
    captionFormat = includeCaptions ? fetched.captionFormat : undefined;
    captionCues = includeCaptions ? fetched.captionCues : undefined;
    videoMeta = {
      videoId: fetched.videoId,
      title: fetched.title,
      channelName: fetched.channelName,
      thumbnailUrl: fetched.thumbnailUrl,
      captionLanguage: includeCaptions ? fetched.captionLanguage : undefined,
      captionsStatus: includeCaptions ? fetched.captionsStatus : undefined,
      availableCaptionLangs: includeCaptions ? fetched.availableCaptionLangs : undefined,
      descriptionPreview: fetched.description
        ? fetched.description.replace(/\s+/g, ' ').slice(0, 140)
        : undefined,
      tagsCount: fetched.tags?.length ?? 0,
      category: fetched.category,
      structuredInfo: fetched.structuredInfo,
      hasDescription: Boolean(fetched.description?.trim()),
    };
  }

  if (sandboxSeq !== swState.latestSandboxTestSeq) {
    return buildSupersededSandboxResult(requestId, videoMeta);
  }
  supersedePendingRuleTests();

  const previewMsg: Extract<SwToOffscreenMessage, { type: 'TEST_RULE_PREVIEW' }> = {
    type: 'TEST_RULE_PREVIEW',
    requestId,
    rule: msg.rule,
    sampleText,
    sampleTitle,
    sampleChannel,
    sampleDescription,
    sampleTags,
    sampleCategory,
    sampleStructuredInfo,
    sampleIsLive,
    sampleIsOfficialMusicTrack,
    sampleImageBase64,
    sampleImagesBase64,
    rawCaptionPayload,
    captionFormat,
    captionCues,
    videoMeta,
  };
  swState.pendingRuleTestPayloads.set(requestId, previewMsg);
  const timeoutMs = resolveSandboxTimeoutMs(swState.currentModelStatus.activeBackend);
  const resultPromise = new Promise<TestRuleResultPayload>((resolve) => {
    swState.pendingRuleTests.set(requestId, resolve);
    const timer = setTimeout(() => {
      if (swState.pendingRuleTests.has(requestId)) {
        clearPendingRuleTest(requestId);
        const timeoutSec = Math.round(timeoutMs / 1000);
        swDiag.log(
          'eval',
          'error',
          'sandbox_eval_timeout',
          `Live Rule Sandbox evaluation timed out after ${timeoutSec}s`,
          {
            timeoutMs,
            offscreenReady: swState.offscreenReady,
            hasOffscreenPort: Boolean(swState.offscreenPort),
            queuedCount: swState.pendingOffscreenQueue.length,
            modelState: swState.currentModelStatus.state,
            activeBackend: swState.currentModelStatus.activeBackend,
            visionReady: Boolean(swState.currentModelStatus.visionReady),
          }
        );
        if (!swState.offscreenReady) {
          void bootOffscreen(false);
        }
        resolve({
          type: 'TEST_RULE_RESULT',
          requestId,
          match: null,
          textScore: 0,
          titleScore: null,
          channelScore: null,
          categoryScore: null,
          descriptionScore: null,
          imageScore: null,
          captionsScore: null,
          videoMeta,
          error: formatSandboxTimeoutMessage(swState.currentModelStatus),
          inferenceMs: 0,
        });
      }
    }, timeoutMs);
    swState.pendingRuleTestTimers.set(requestId, timer);
  });
  sendToOffscreen(previewMsg);
  return resultPromise;
}

export async function handleUiClassifyKeywordsVisual(
  msg: Extract<UiRequestMessage, { type: 'UI_CLASSIFY_KEYWORDS_VISUAL' }>
): Promise<UiClassifyKeywordsVisualResponse> {
  const cleaned = (msg.keywords ?? []).map((k) => k.trim()).filter(Boolean);
  if (cleaned.length === 0) {
    return { anyVisual: true, perKeyword: [], source: 'fallback' };
  }
  if (
    !swState.cachedSettings.aiEnabled ||
    swState.currentModelStatus.state === 'not_downloaded' ||
    swState.currentModelStatus.state === 'paused'
  ) {
    return fallbackClassifyKeywordsVisual(cleaned);
  }
  await ensureOffscreenDocument();
  const requestId = crypto.randomUUID();
  const resultPromise = new Promise<UiClassifyKeywordsVisualResponse>((resolve) => {
    swState.pendingVisualClassifications.set(requestId, resolve);
    setTimeout(() => {
      if (swState.pendingVisualClassifications.has(requestId)) {
        swState.pendingVisualClassifications.delete(requestId);
        resolve(fallbackClassifyKeywordsVisual(cleaned));
      }
    }, 3500);
  });
  sendToOffscreen({
    type: 'CLASSIFY_KEYWORDS_VISUAL',
    requestId,
    keywords: cleaned,
  });
  return resultPromise;
}
