import {
  isRichStructuredInfoCategory,
  mergeStructuredVideoInfo,
} from '../../shared/description-utils';
import {
  mapPass2MetaWorkerPriority,
  mapPass2SecondaryWorkerPriority,
} from '../../shared/eval-priority';
import type { VideoCardInput } from '../../shared/types';
import {
  fetchCardCaptionsForVideo,
  fetchCardStructuredAttribution,
  fetchThumbnailAsBase64,
  fetchVideoMetadataForCard,
  fetchVideoThumbnailsAsBase64,
  getCachedCardMetadata,
  isCardTimedtextCooldownActive,
} from '../fetcher';
import { sendToOffscreen } from './sw-offscreen-bridge';
import {
  computeCardInputSig,
  getPass2Limits,
  isPass2ItemStale,
  mergeCardMetadata,
  needsCaptionsForSurface,
  needsDescriptionForSurface,
  popBestPass2Item,
  queuePass2EvalVideoJob,
  upsertQueueItems,
} from './sw-pass2-helpers';
import {
  hasUnsatisfiedCaptionRule,
  isEvaluationPausedForModelLoad,
  isSwCardFullySatisfied,
  isSwCardSkipPass2,
  makeSwCardKey,
  MAX_IN_FLIGHT_CAPTION_JOBS,
  MAX_IN_FLIGHT_VISUAL_JOBS,
  MAX_SETTLED_CARD_TRACK,
  pruneStaleInFlightCaptionJobs,
  pruneStaleInFlightVisualJobs,
  swState,
  updateVideoMetaIndex,
  type QueuedPass2Item,
} from './sw-state';
import { swDiag } from './sw-telemetry';

async function processPass2MetaItem(item: QueuedPass2Item): Promise<void> {
  if (isPass2ItemStale(item) || !item.fetchVid || swState.cachedSettings.pageDataOnlyMode) return;
  const { tabId, navGen, jobHash } = item;
  if (isSwCardSkipPass2(tabId, navGen, jobHash, item.video.videoId, item.video.surface)) {
    return;
  }

  let latestVideo = item.video;
  const tabBudgetKey = `${tabId}:${navGen}`;
  const meta = await fetchVideoMetadataForCard(item.fetchVid, {
    priority: 'background',
    tabBudgetKey,
  });
  if (isPass2ItemStale(item)) return;

  swDiag.log(
    'network',
    'debug',
    'pass2_card_meta_resolved',
    `Pass 2A metadata ${meta ? 'resolved' : 'empty'}`,
    {
      videoId: item.video.videoId,
      fetchVid: item.fetchVid,
      surface: item.video.surface,
      hasMeta: Boolean(meta),
      resolvedVia: meta?.resolvedVia ?? null,
      category: meta?.category ?? null,
      structuredInfoCount: meta?.structuredInfo?.length ?? 0,
      isMix: Boolean(item.video.isMix),
      isLive: Boolean(meta?.isLive || item.video.isLive),
      isOfficialMusicTrack: Boolean(meta?.isOfficialMusicTrack || item.video.isOfficialMusicTrack),
      tagsCount: meta?.tags.length ?? 0,
      descLen: meta?.description.length ?? 0,
    }
  );

  if (
    meta &&
    (meta.description ||
      meta.tags.length > 0 ||
      meta.title ||
      meta.category ||
      (meta.structuredInfo && meta.structuredInfo.length > 0))
  ) {
    latestVideo = mergeCardMetadata(item.video, meta);
    updateVideoMetaIndex(
      latestVideo.videoId,
      latestVideo.title,
      latestVideo.channelName,
      latestVideo.channelUrl
    );
    const metaCardKey = makeSwCardKey(tabId, navGen, jobHash, latestVideo.videoId);
    const prevTrimmedTitle = item.video.title.trim();
    const nextTrimmedTitle = latestVideo.title.trim();
    const titleCorrected = Boolean(
      prevTrimmedTitle &&
        prevTrimmedTitle !== item.video.videoId &&
        nextTrimmedTitle &&
        prevTrimmedTitle !== nextTrimmedTitle
    );
    const normalizeChanKey = (raw: string) =>
      raw.trim().replace(/^@+/, '').replace(/\s+/g, '').toLocaleLowerCase();
    const prevChanKey = normalizeChanKey(item.video.channelName);
    const nextChanKey = normalizeChanKey(latestVideo.channelName);
    const channelCorrected = Boolean(
      item.video.surface === 'shorts' &&
        prevChanKey &&
        nextChanKey &&
        prevChanKey !== nextChanKey
    );
    const identityCorrected = titleCorrected || channelCorrected;
    if (identityCorrected) {
      swState.settledCardRulesByKey.delete(metaCardKey);
      swState.matchedCardRulesByKey.delete(metaCardKey);
      swState.maskedCardKeys.delete(metaCardKey);
    }
    swState.cardInputSigByKey.set(metaCardKey, computeCardInputSig(latestVideo));
    swState.pass1DispatchedCardKeys.add(metaCardKey);
    if (
      identityCorrected ||
      !isSwCardFullySatisfied(tabId, navGen, jobHash, latestVideo.videoId, latestVideo.surface)
    ) {
      const alreadyMasked = swState.maskedCardKeys.has(metaCardKey);
      const pass2MetaPriority = mapPass2MetaWorkerPriority(item.video.priority, alreadyMasked);
      // Fast Pass 2A: evaluate description/tags/category immediately without waiting for thumbnails or /next
      queuePass2EvalVideoJob({
        tabId,
        ruleSetHash: jobHash,
        video: latestVideo,
        workerPriority: pass2MetaPriority,
        resetSettled: identityCorrected || undefined,
      });
    }
  }

  if (isPass2ItemStale(item)) return;
  if (isSwCardSkipPass2(tabId, navGen, jobHash, latestVideo.videoId, latestVideo.surface)) {
    return;
  }

  const limits = getPass2Limits();

  // Queue background `/youtubei/v1/next` attribution in its own decoupled pool (disabled in Page-Data-Only and Low-Traffic modes):
  // - Generic ("People & Blogs" / "Entertainment") cards check Content-ID Music + structured video info.
  // - Rich-entity categories (Gaming, Film & Animation, Movies, Shows, Sports, Education, Travel & Events)
  //   check structured video info (e.g. attached Game like "Grand Theft Auto V", Location, Chapters).
  const shouldCheckMusicAttr = Boolean(
    !swState.cachedSettings.pageDataOnlyMode &&
      !swState.cachedSettings.lowTrafficMode &&
      limits.maxAttrPerTab > 0 &&
      item.fetchVid &&
      needsDescriptionForSurface(latestVideo.surface) &&
      ((!latestVideo.category && (!meta || (!meta.category && !meta.musicAttributionChecked))) ||
        (isRichStructuredInfoCategory(latestVideo.category) &&
          !(latestVideo.structuredInfo && latestVideo.structuredInfo.length > 0) &&
          !meta?.structuredAttrChecked))
  );
  if (shouldCheckMusicAttr) {
    upsertQueueItems(
      swState.pass2AttrQueue,
      [
        {
          ...item,
          video: latestVideo,
          needDesc: false,
          needMusicAttr: true,
          resolvedMeta: meta,
          enqueuedAt: Date.now(),
          enqueueSeq: swState.nextPass2EnqueueSeq++,
        },
      ],
      limits.maxAttrPerTab
    );
    drainPass2AttrQueue();
  }

  // Queue Pass 2B visual thumbnail fetch AFTER Pass 2A metadata resolved so visual jobs always
  // carry the enriched Category/Description/Tags metadata and never overwrite Pass 2A matches.
  const visualCardKey = makeSwCardKey(tabId, navGen, jobHash, latestVideo.videoId);
  if (
    item.needVisual &&
    !swState.visualCompletedCardKeys.has(visualCardKey) &&
    !swState.inFlightVisualJobs.has(visualCardKey)
  ) {
    upsertQueueItems(
      swState.pass2VisualQueue,
      [
        {
          ...item,
          video: latestVideo,
          needDesc: false,
          needMusicAttr: false,
          needVisual: true,
          needCaptions: false,
          resolvedMeta: meta,
          enqueuedAt: Date.now(),
          enqueueSeq: swState.nextPass2EnqueueSeq++,
        },
      ],
      limits.maxVisualPerTab
    );
    drainPass2VisualQueue();
  }

  // Queue decoupled Pass 2C card caption fetch ONLY when the video has caption tracks (or cached
  // /watch captions) AND at least one caption-enabled rule on this surface is still unsatisfied.
  const hasTracksOrPreCaptured = Boolean(
    (meta?.captionTracks && meta.captionTracks.length > 0) ||
      (item.fetchVid && swState.watchCaptionsCache.has(item.fetchVid))
  );
  if (
    !swState.cachedSettings.pageDataOnlyMode &&
    limits.maxCaptionPerTab > 0 &&
    item.fetchVid &&
    hasTracksOrPreCaptured &&
    needsCaptionsForSurface(latestVideo.surface) &&
    hasUnsatisfiedCaptionRule(tabId, navGen, jobHash, latestVideo.videoId, latestVideo.surface) &&
    !swState.captionCompletedCardKeys.has(visualCardKey) &&
    !swState.inFlightCaptionJobs.has(visualCardKey) &&
    !isCardTimedtextCooldownActive()
  ) {
    upsertQueueItems(
      swState.pass2CaptionQueue,
      [
        {
          ...item,
          video: latestVideo,
          needDesc: false,
          needMusicAttr: false,
          needVisual: false,
          needCaptions: true,
          resolvedMeta: meta,
          enqueuedAt: Date.now(),
          enqueueSeq: swState.nextPass2EnqueueSeq++,
        },
      ],
      limits.maxCaptionPerTab
    );
    drainPass2CaptionQueue();
  }
}

async function processPass2AttrItem(item: QueuedPass2Item): Promise<void> {
  if (
    isPass2ItemStale(item) ||
    !item.fetchVid ||
    swState.cachedSettings.pageDataOnlyMode ||
    swState.cachedSettings.lowTrafficMode
  ) {
    return;
  }
  const { tabId, navGen, jobHash } = item;
  if (isSwCardSkipPass2(tabId, navGen, jobHash, item.video.videoId, item.video.surface)) {
    return;
  }
  const wantsMusic = !item.video.category;
  const wantsStructured =
    isRichStructuredInfoCategory(item.video.category) &&
    !(item.video.structuredInfo && item.video.structuredInfo.length > 0);
  if (!wantsMusic && !wantsStructured) return;

  const baseMeta =
    item.resolvedMeta ??
    getCachedCardMetadata(item.fetchVid) ??
    (item.video.category
      ? {
          title: item.video.title,
          channelName: item.video.channelName,
          description: item.video.description ?? '',
          tags: item.video.tags ?? [],
          category: item.video.category,
          structuredInfo: item.video.structuredInfo,
          isLive: Boolean(item.video.isLive),
          isOfficialMusicTrack: item.video.isOfficialMusicTrack,
          isAgeRestricted: item.video.isAgeRestricted,
        }
      : null);
  const attrRes = await fetchCardStructuredAttribution(item.fetchVid, baseMeta, {
    tabBudgetKey: `${tabId}:${navGen}`,
  });
  if (
    !attrRes ||
    isPass2ItemStale(item) ||
    isSwCardSkipPass2(tabId, navGen, jobHash, item.video.videoId, item.video.surface)
  ) {
    return;
  }

  const promotedCategory = attrRes.promotedCategory;
  const mergedStructuredInfo = mergeStructuredVideoInfo(
    item.video.structuredInfo,
    attrRes.structuredInfo
  );
  const prevStructuredSig =
    item.video.structuredInfo?.map((s) => `${s.kind}:${s.label}`).join('|') ?? '';
  const nextStructuredSig = mergedStructuredInfo.map((s) => `${s.kind}:${s.label}`).join('|');
  const structuredAdded = nextStructuredSig !== prevStructuredSig;
  const updatedTags = item.video.tags ? [...item.video.tags] : [];
  let tagsAddedCount = 0;
  for (const cand of [
    ...attrRes.tagsAdded,
    ...(promotedCategory ? [promotedCategory] : []),
  ]) {
    const clean = cand.trim();
    if (clean && !updatedTags.some((t) => t.toLocaleLowerCase() === clean.toLocaleLowerCase())) {
      updatedTags.push(clean);
      tagsAddedCount++;
    }
  }
  const hasChaptersAdded = Boolean(
    attrRes.descriptionWithChapters &&
      attrRes.descriptionWithChapters !== (item.video.description ?? '')
  );

  if (!promotedCategory && !structuredAdded && tagsAddedCount === 0 && !hasChaptersAdded) {
    return;
  }

  swDiag.log(
    'network',
    'debug',
    'pass2_card_attr_resolved',
    'Resolved card attribution & structured video info via /next',
    {
      videoId: item.video.videoId,
      fetchVid: item.fetchVid,
      surface: item.video.surface,
      promotedCategory: promotedCategory ?? null,
      structuredInfoCount: mergedStructuredInfo.length,
      structuredInfoKinds: Array.from(new Set(mergedStructuredInfo.map((s) => s.kind))),
      tagsAddedCount,
      hasChaptersAdded,
    }
  );

  const enrichedVideo: VideoCardInput = {
    ...item.video,
    description: hasChaptersAdded ? attrRes.descriptionWithChapters : item.video.description,
    category: item.video.category ?? promotedCategory ?? undefined,
    structuredInfo: mergedStructuredInfo.length > 0 ? mergedStructuredInfo : undefined,
    tags: updatedTags.length > 0 ? updatedTags.slice(0, 40) : undefined,
    isOfficialMusicTrack:
      Boolean(item.video.isOfficialMusicTrack || promotedCategory === 'Music') || undefined,
  };
  const attrCardKey = makeSwCardKey(tabId, navGen, jobHash, enrichedVideo.videoId);
  swState.cardInputSigByKey.set(attrCardKey, computeCardInputSig(enrichedVideo));
  const alreadyMasked = swState.maskedCardKeys.has(attrCardKey);
  const attrPriority = mapPass2MetaWorkerPriority(item.video.priority, alreadyMasked);
  queuePass2EvalVideoJob({
    tabId,
    ruleSetHash: jobHash,
    video: enrichedVideo,
    workerPriority: attrPriority,
  });
}

async function processPass2VisualItem(item: QueuedPass2Item): Promise<void> {
  if (isPass2ItemStale(item)) return;
  const { tabId, navGen, jobHash } = item;
  const cardKey = makeSwCardKey(tabId, navGen, jobHash, item.video.videoId);
  if (
    isSwCardSkipPass2(tabId, navGen, jobHash, item.video.videoId, item.video.surface) ||
    swState.visualCompletedCardKeys.has(cardKey) ||
    swState.inFlightVisualJobs.has(cardKey)
  ) {
    return;
  }

  const thumbFrames =
    item.video.surface === 'watch'
      ? await fetchThumbnailAsBase64(item.video.thumbnailUrl, item.fetchVid ?? undefined).then((f) =>
          f ? [f] : []
        )
      : await fetchVideoThumbnailsAsBase64(item.video.thumbnailUrl, item.fetchVid ?? undefined, {
          singleCoverOnly: Boolean(swState.cachedSettings.lowTrafficMode),
        });
  const thumb = thumbFrames[0];
  if (!thumb) {
    if (!isPass2ItemStale(item)) {
      swDiag.log(
        'network',
        'debug',
        'pass2_thumbnail_fetch_empty',
        'Pass 2B thumbnail fetch returned no usable image frames',
        {
          videoId: item.video.videoId,
          fetchVid: item.fetchVid,
          surface: item.video.surface,
        }
      );
    }
    return;
  }
  if (isPass2ItemStale(item)) return;
  if (
    isSwCardSkipPass2(tabId, navGen, jobHash, item.video.videoId, item.video.surface) ||
    swState.visualCompletedCardKeys.has(cardKey) ||
    swState.inFlightVisualJobs.has(cardKey)
  ) {
    return;
  }

  // Merge any freshly promoted cached metadata (e.g. Music attribution) right before dispatching visual job
  const cachedMeta = item.fetchVid ? getCachedCardMetadata(item.fetchVid) : undefined;
  const latestVideo =
    cachedMeta &&
    (cachedMeta.description ||
      cachedMeta.tags.length > 0 ||
      cachedMeta.title ||
      cachedMeta.category ||
      (cachedMeta.structuredInfo && cachedMeta.structuredInfo.length > 0))
      ? mergeCardMetadata(item.video, cachedMeta)
      : item.video;

  const alreadyMasked = swState.maskedCardKeys.has(cardKey);
  swState.inFlightVisualJobs.set(cardKey, Date.now());
  sendToOffscreen({
    type: 'EVALUATE_VIDEO_VISUAL_JOB',
    tabId,
    ruleSetHash: jobHash,
    video: latestVideo,
    workerPriority: mapPass2SecondaryWorkerPriority(item.video.priority, alreadyMasked),
    thumbnailBase64: thumb,
    thumbnailFramesBase64: thumbFrames,
  });
}

async function processPass2CaptionItem(item: QueuedPass2Item): Promise<void> {
  if (isPass2ItemStale(item) || !item.fetchVid || swState.cachedSettings.pageDataOnlyMode) return;
  const { tabId, navGen, jobHash } = item;
  const cardKey = makeSwCardKey(tabId, navGen, jobHash, item.video.videoId);
  if (
    isSwCardSkipPass2(tabId, navGen, jobHash, item.video.videoId, item.video.surface) ||
    swState.captionCompletedCardKeys.has(cardKey) ||
    swState.inFlightCaptionJobs.has(cardKey) ||
    !hasUnsatisfiedCaptionRule(tabId, navGen, jobHash, item.video.videoId, item.video.surface)
  ) {
    return;
  }

  const cachedMeta = getCachedCardMetadata(item.fetchVid) ?? item.resolvedMeta ?? null;
  const preCaptured = swState.watchCaptionsCache.get(item.fetchVid);
  const tracks = cachedMeta?.captionTracks ?? preCaptured?.tracks;

  if (!preCaptured && (!tracks || tracks.length === 0)) {
    swState.captionCompletedCardKeys.add(cardKey);
    return;
  }

  const captionData = await fetchCardCaptionsForVideo(item.fetchVid, tracks, preCaptured, {
    tabBudgetKey: `${tabId}:${navGen}`,
  });
  if (isPass2ItemStale(item)) return;

  if (!captionData || captionData.segments.length === 0) {
    if (!isCardTimedtextCooldownActive()) {
      if (
        swState.captionCompletedCardKeys.size >= MAX_SETTLED_CARD_TRACK &&
        !swState.captionCompletedCardKeys.has(cardKey)
      ) {
        swState.captionCompletedCardKeys.clear();
      }
      swState.captionCompletedCardKeys.add(cardKey);
    }
    return;
  }

  if (
    isSwCardSkipPass2(tabId, navGen, jobHash, item.video.videoId, item.video.surface) ||
    swState.captionCompletedCardKeys.has(cardKey) ||
    swState.inFlightCaptionJobs.has(cardKey) ||
    !hasUnsatisfiedCaptionRule(tabId, navGen, jobHash, item.video.videoId, item.video.surface)
  ) {
    return;
  }

  const latestMeta = getCachedCardMetadata(item.fetchVid) ?? cachedMeta;
  const latestVideo =
    latestMeta &&
    (latestMeta.description ||
      latestMeta.tags.length > 0 ||
      latestMeta.title ||
      latestMeta.category ||
      (latestMeta.structuredInfo && latestMeta.structuredInfo.length > 0))
      ? mergeCardMetadata(item.video, latestMeta)
      : item.video;

  const alreadyMasked = swState.maskedCardKeys.has(cardKey);
  swState.inFlightCaptionJobs.set(cardKey, Date.now());
  sendToOffscreen({
    type: 'EVALUATE_VIDEO_CAPTIONS_JOB',
    tabId,
    ruleSetHash: jobHash,
    video: latestVideo,
    workerPriority: mapPass2SecondaryWorkerPriority(item.video.priority, alreadyMasked),
    captionSegments: captionData.segments,
    captionLanguage: captionData.languageCode,
  });
}

export function drainPass2MetaQueue(): void {
  if (isEvaluationPausedForModelLoad() || swState.cachedSettings.pageDataOnlyMode) return;
  const { metaConcurrency } = getPass2Limits();
  while (swState.activePass2MetaWorkers < metaConcurrency && swState.pass2MetaQueue.length > 0) {
    const next = popBestPass2Item(swState.pass2MetaQueue);
    if (!next) break;
    swState.activePass2MetaWorkers++;
    void processPass2MetaItem(next).finally(() => {
      swState.activePass2MetaWorkers--;
      if (swState.pass2MetaQueue.length > 0) {
        drainPass2MetaQueue();
      }
    });
  }
}

export function drainPass2AttrQueue(): void {
  if (
    isEvaluationPausedForModelLoad() ||
    swState.cachedSettings.pageDataOnlyMode ||
    swState.cachedSettings.lowTrafficMode
  ) {
    return;
  }
  const { attrConcurrency } = getPass2Limits();
  while (swState.activePass2AttrWorkers < attrConcurrency && swState.pass2AttrQueue.length > 0) {
    const next = popBestPass2Item(swState.pass2AttrQueue);
    if (!next) break;
    swState.activePass2AttrWorkers++;
    void processPass2AttrItem(next).finally(() => {
      swState.activePass2AttrWorkers--;
      if (swState.pass2AttrQueue.length > 0) {
        drainPass2AttrQueue();
      }
    });
  }
}

export function drainPass2VisualQueue(): void {
  if (isEvaluationPausedForModelLoad()) return;
  pruneStaleInFlightVisualJobs();
  const { visualConcurrency } = getPass2Limits();
  while (
    swState.activePass2VisualWorkers < visualConcurrency &&
    swState.activePass2VisualWorkers + swState.inFlightVisualJobs.size < MAX_IN_FLIGHT_VISUAL_JOBS &&
    swState.pass2VisualQueue.length > 0
  ) {
    const next = popBestPass2Item(swState.pass2VisualQueue, 'visual');
    if (!next) break;
    swState.activePass2VisualWorkers++;
    void processPass2VisualItem(next).finally(() => {
      swState.activePass2VisualWorkers--;
      if (swState.pass2VisualQueue.length > 0) {
        drainPass2VisualQueue();
      }
    });
  }
}

export function drainPass2CaptionQueue(): void {
  if (isEvaluationPausedForModelLoad() || swState.cachedSettings.pageDataOnlyMode) return;
  pruneStaleInFlightCaptionJobs();
  if (isCardTimedtextCooldownActive()) return;
  const { captionConcurrency } = getPass2Limits();
  while (
    swState.activePass2CaptionWorkers < captionConcurrency &&
    swState.activePass2CaptionWorkers + swState.inFlightCaptionJobs.size < MAX_IN_FLIGHT_CAPTION_JOBS &&
    swState.pass2CaptionQueue.length > 0
  ) {
    const next = popBestPass2Item(swState.pass2CaptionQueue, 'caption');
    if (!next) break;
    swState.activePass2CaptionWorkers++;
    void processPass2CaptionItem(next).finally(() => {
      swState.activePass2CaptionWorkers--;
      if (swState.pass2CaptionQueue.length > 0 && !isCardTimedtextCooldownActive()) {
        drainPass2CaptionQueue();
      }
    });
  }
}

export function enqueuePass2Items(items: QueuedPass2Item[]): void {
  if (items.length === 0) return;
  const limits = getPass2Limits();
  const metaItems: QueuedPass2Item[] = [];
  const attrItems: QueuedPass2Item[] = [];
  const visualItems: QueuedPass2Item[] = [];
  const captionItems: QueuedPass2Item[] = [];

  for (const item of items) {
    if (item.needDesc && item.fetchVid && limits.maxMetaPerTab > 0) {
      metaItems.push(item);
      // For currently visible viewport cards & active/next Shorts, run thumbnail visual AI
      // (i.ytimg.com, cookieless) in parallel with rate-limited /player metadata lookups so the
      // top-most thumbnails never stall behind sequential 1.5 req/s metadata API fetches.
      if (item.video.priority <= 1 && item.needVisual && limits.maxVisualPerTab > 0) {
        visualItems.push({
          ...item,
          needDesc: false,
          needMusicAttr: false,
          needVisual: true,
          needCaptions: false,
          enqueueSeq: swState.nextPass2EnqueueSeq++,
        });
      }
    } else {
      if (item.needMusicAttr && item.fetchVid && limits.maxAttrPerTab > 0) {
        attrItems.push(item);
      }
      if (item.needVisual && limits.maxVisualPerTab > 0) {
        visualItems.push(item);
      }
      if (item.needCaptions && item.fetchVid && limits.maxCaptionPerTab > 0) {
        captionItems.push(item);
      }
    }
  }

  if (metaItems.length > 0) {
    upsertQueueItems(swState.pass2MetaQueue, metaItems, limits.maxMetaPerTab);
    drainPass2MetaQueue();
  }
  if (attrItems.length > 0) {
    upsertQueueItems(swState.pass2AttrQueue, attrItems, limits.maxAttrPerTab);
    drainPass2AttrQueue();
  }
  if (visualItems.length > 0) {
    upsertQueueItems(swState.pass2VisualQueue, visualItems, limits.maxVisualPerTab);
    drainPass2VisualQueue();
  }
  if (captionItems.length > 0) {
    upsertQueueItems(swState.pass2CaptionQueue, captionItems, limits.maxCaptionPerTab);
    drainPass2CaptionQueue();
  }
}
