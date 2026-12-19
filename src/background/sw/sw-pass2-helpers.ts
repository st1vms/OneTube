import { mergeStructuredVideoInfo } from '../../shared/description-utils';
import { compareEvalQueueItems, mergeVisibilityRank } from '../../shared/eval-priority';
import { getModelPack } from '../../shared/model-catalog';
import type { VideoCardInput } from '../../shared/types';
import {
  fetchCaptionsPayload,
  fetchWatchCaptionsFallback,
  type CardVideoMetadata,
} from '../fetcher';
import { ensureOffscreenDocument } from '../offscreen-manager';
import { sendToOffscreen } from './sw-offscreen-bridge';
import { hasActiveOrGraceTab, hasLiveContentPort } from './sw-ports';
import {
  getEffectiveActiveRules,
  hasUnsatisfiedCaptionRule,
  isEvaluationPausedForModelLoad,
  isSwCardSkipPass2,
  makeSwCardKey,
  MAX_SETTLED_CARD_TRACK,
  ruleAppliesToSurface,
  setSwWatchCaptionsCache,
  swState,
  WATCH_PASSIVE_CAPTION_GRACE_MS,
  type QueuedPass2Item,
} from './sw-state';

export function needsVisualForSurface(surface: VideoCardInput['surface']): boolean {
  if (!swState.cachedSettings.aiEnabled) return false;
  // Allow dispatch when 'uninitialized' or 'loading' after MV3 SW cold wake so Pass 2 thumbnails
  // aren't silently dropped before MODEL_STATUS syncs back from the already-ready offscreen worker.
  if (
    swState.currentModelStatus.state === 'not_downloaded' ||
    swState.currentModelStatus.state === 'paused' ||
    swState.currentModelStatus.state === 'deleting' ||
    swState.currentModelStatus.state === 'error'
  ) {
    return false;
  }
  const pack = getModelPack(swState.cachedSettings.modelPack);
  if (!pack.supportsVision) return false;
  return getEffectiveActiveRules().some(
    (r) => ruleAppliesToSurface(r, surface) && r.modalities.visual
  );
}

export function needsDescriptionForSurface(surface: VideoCardInput['surface']): boolean {
  return getEffectiveActiveRules().some(
    (r) =>
      ruleAppliesToSurface(r, surface) &&
      (r.modalities.description !== false || r.modalities.category !== false)
  );
}

export function needsCaptionsForSurface(surface: VideoCardInput['surface']): boolean {
  if (surface === 'watch') return false;
  return getEffectiveActiveRules().some(
    (r) => ruleAppliesToSurface(r, surface) && Boolean(r.modalities.captions)
  );
}

export function needsPlayerMetaForSurface(surface: VideoCardInput['surface']): boolean {
  return needsDescriptionForSurface(surface) || needsCaptionsForSurface(surface);
}

export function mergeCardMetadata(video: VideoCardInput, meta: CardVideoMetadata): VideoCardInput {
  const hasExplicitNonMusicMetaCategory = Boolean(
    meta.category && meta.category.trim().toLocaleLowerCase() !== 'music'
  );
  const filteredCardTags = hasExplicitNonMusicMetaCategory
    ? (video.tags ?? []).filter((t) => t.trim().toLocaleLowerCase() !== 'music')
    : (video.tags ?? []);

  const mergedTags: string[] = [];
  const seenTags = new Set<string>();
  for (const tag of [...filteredCardTags, ...meta.tags]) {
    const clean = tag.trim();
    if (!clean) continue;
    const key = clean.toLocaleLowerCase();
    if (!seenTags.has(key)) {
      seenTags.add(key);
      mergedTags.push(clean);
    }
  }

  const hasRealCardTitle = Boolean(
    video.title.trim() && video.title.trim() !== video.videoId
  );
  const isShortsCard =
    video.surface === 'shorts' &&
    !video.isMix &&
    !video.videoId.startsWith('mix:') &&
    !video.videoId.startsWith('pl:');
  // On Shorts, YouTube's authoritative `/player` `meta.title` for the exact videoId always beats
  // a potentially stale recycled DOM overlay `<h2>` title!
  const resolvedTitle =
    isShortsCard && meta.title.trim()
      ? meta.title.trim()
      : hasRealCardTitle
        ? video.title
        : meta.title || video.title;

  const descParts: string[] = [];
  // For Mix / Playlist cards (or shortened card titles), include the seed track's title & artist
  // inside description so rules matching the song/artist/genre catch the Mix card cleanly!
  const normCardTitle = resolvedTitle.trim().toLocaleLowerCase();
  const normMetaTitle = meta.title.trim().toLocaleLowerCase();
  if (
    !isShortsCard &&
    hasRealCardTitle &&
    meta.title &&
    normMetaTitle !== normCardTitle &&
    !normCardTitle.includes(normMetaTitle)
  ) {
    descParts.push(meta.channelName ? `${meta.title} — ${meta.channelName}` : meta.title);
  }
  if (meta.description) {
    descParts.push(meta.description);
  } else if (video.description) {
    descParts.push(video.description);
  }

  // Preserve YouTube's authoritative "- Topic" suffix from Innertube/watch metadata when a Home/Search
  // card DOM stripped it (e.g. "OctoSound" on card vs "OctoSound - Topic" in videoDetails.author).
  // On Shorts, prefer authoritative `meta.channelName` over a potentially stale recycled DOM channel.
  const resolvedChannelName =
    isShortsCard && meta.channelName.trim()
      ? meta.channelName.trim()
      : meta.channelName &&
          /-\s*topic\s*$/i.test(meta.channelName) &&
          !/-\s*topic\s*$/i.test(video.channelName)
        ? meta.channelName
        : video.channelName || meta.channelName;

  // Preserve verified card-level Music identity (exact-ID data-ytai-music, visible Music-note
  // badge, or single-track list=RD<videoId>&start_radio=1 URL) even when the uploader categorized
  // an anime OP / AMV / game OST under "Film & Animation" or "Gaming".
  const preservedOfficialMusic = Boolean(video.isOfficialMusicTrack || meta.isOfficialMusicTrack);
  const shortsTitleCorrected = Boolean(
    isShortsCard &&
      hasRealCardTitle &&
      meta.title.trim() &&
      video.title.trim() !== meta.title.trim()
  );
  const mergedStructuredInfo = shortsTitleCorrected
    ? mergeStructuredVideoInfo(undefined, meta.structuredInfo)
    : mergeStructuredVideoInfo(video.structuredInfo, meta.structuredInfo);

  return {
    ...video,
    title: resolvedTitle,
    channelName: resolvedChannelName,
    channelUrl: video.channelUrl?.includes('/@')
      ? video.channelUrl
      : video.channelUrl || meta.channelUrl,
    description: descParts.join('\n') || video.description,
    tags: mergedTags.length > 0 ? mergedTags : filteredCardTags.length > 0 ? filteredCardTags : undefined,
    category: meta.category || video.category || undefined,
    structuredInfo: mergedStructuredInfo.length > 0 ? mergedStructuredInfo : undefined,
    isLive: Boolean(video.isLive || meta.isLive) || undefined,
    isOfficialMusicTrack: preservedOfficialMusic || undefined,
    isAgeRestricted: Boolean(video.isAgeRestricted || meta.isAgeRestricted) || undefined,
  };
}

export async function dispatchCachedWatchCaptions(
  tabId: number,
  videoId: string,
  options?: { allowFallbackAfterGrace?: boolean }
): Promise<void> {
  if (!swState.cachedSettings.masterEnabled || isEvaluationPausedForModelLoad()) return;
  const hasWatchCaptionRule = getEffectiveActiveRules().some(
    (r) => r.enabled && r.type === 'filter' && r.surfaces.watch && r.modalities.captions
  );
  if (!hasWatchCaptionRule) return;

  const navGen = swState.tabNavGeneration.get(tabId) ?? 0;
  const isStaleWatch = () =>
    (swState.tabNavGeneration.get(tabId) ?? 0) !== navGen || !hasLiveContentPort(tabId);
  const graceKey = `${tabId}:${navGen}:${videoId}`;
  const clearGraceTimer = () => {
    const existingTimer = swState.watchCaptionGraceTimers.get(graceKey);
    if (existingTimer) {
      clearTimeout(existingTimer);
      swState.watchCaptionGraceTimers.delete(graceKey);
    }
  };

  let cached = swState.watchCaptionsCache.get(videoId);

  if (cached && (cached.cues || cached.rawPayload)) {
    clearGraceTimer();
  } else {
    // In Page-Data-Only mode, never send background SW requests for /watch captions;
    // rely strictly on passive MAIN-world capture and the live CC DOM observer.
    if (swState.cachedSettings.pageDataOnlyMode) {
      clearGraceTimer();
      return;
    }

    // 1. If MAIN world already captured signed caption tracks passively, fetch timedtext
    //    directly (cookieless first) without downloading /watch HTML!
    if (cached?.tracks && cached.tracks.length > 0) {
      clearGraceTimer();
      const fetched = await fetchCaptionsPayload(cached.tracks, 'omit', {
        allowCookieFallback: true,
      });
      if (fetched) {
        cached.rawPayload = fetched.rawPayload;
        cached.format = fetched.format;
      }
      if (isStaleWatch()) return;
    }

    // 2. Give passive MAIN-world capture a ~1.5s grace window before running the SW
    //    /watch HTML fallback so YouTube's own player data satisfies most loads with zero extra calls.
    if (!cached?.cues && !cached?.rawPayload) {
      if (!options?.allowFallbackAfterGrace) {
        if (!swState.watchCaptionGraceTimers.has(graceKey)) {
          const timer = setTimeout(() => {
            swState.watchCaptionGraceTimers.delete(graceKey);
            if (isStaleWatch()) return;
            void dispatchCachedWatchCaptions(tabId, videoId, { allowFallbackAfterGrace: true });
          }, WATCH_PASSIVE_CAPTION_GRACE_MS);
          swState.watchCaptionGraceTimers.set(graceKey, timer);
        }
        return;
      }

      let pending = swState.watchCaptionFallbackInFlight.get(videoId);
      if (!pending) {
        pending = (async () => {
          const fallback = await fetchWatchCaptionsFallback(videoId);
          if (fallback) {
            const entry = swState.watchCaptionsCache.get(videoId) ?? {};
            if (fallback.tracks) entry.tracks = fallback.tracks;
            if (fallback.rawPayload) entry.rawPayload = fallback.rawPayload;
            if (fallback.format) entry.format = fallback.format;
            if (fallback.cues) entry.cues = fallback.cues;
            setSwWatchCaptionsCache(videoId, entry);
          }
        })().finally(() => {
          swState.watchCaptionFallbackInFlight.delete(videoId);
        });
        swState.watchCaptionFallbackInFlight.set(videoId, pending);
      }
      await pending;
      if (isStaleWatch()) return;
      cached = swState.watchCaptionsCache.get(videoId);
    }
  }

  if (!cached || (!cached.cues && !cached.rawPayload)) return;

  const captionSig = cached.cues
    ? `cues:${cached.cues.length}:${cached.cues[0]?.startSec ?? 0}:${cached.cues[cached.cues.length - 1]?.endSec ?? 0}`
    : `${cached.format ?? 'none'}:${cached.rawPayload?.length ?? 0}:${cached.rawPayload?.slice(0, 64) ?? ''}`;
  const dispatchKey = makeSwCardKey(tabId, navGen, swState.currentRuleSetHash, videoId);
  if (swState.dispatchedWatchCaptionSigByKey.get(dispatchKey) === captionSig) return;

  await ensureOffscreenDocument();
  if (isStaleWatch()) return;
  const activeDispatchKey = makeSwCardKey(tabId, navGen, swState.currentRuleSetHash, videoId);
  if (swState.dispatchedWatchCaptionSigByKey.get(activeDispatchKey) === captionSig) return;
  if (
    swState.dispatchedWatchCaptionSigByKey.size >= MAX_SETTLED_CARD_TRACK &&
    !swState.dispatchedWatchCaptionSigByKey.has(activeDispatchKey)
  ) {
    swState.dispatchedWatchCaptionSigByKey.clear();
  }
  swState.dispatchedWatchCaptionSigByKey.set(activeDispatchKey, captionSig);

  if (swState.lastOffscreenRuleSetHash !== swState.currentRuleSetHash) {
    swState.lastOffscreenRuleSetHash = swState.currentRuleSetHash;
    sendToOffscreen({
      type: 'UPDATE_RULES',
      rules: getEffectiveActiveRules(),
      ruleSetHash: swState.currentRuleSetHash,
    });
  }

  sendToOffscreen({
    type: 'EVALUATE_CAPTIONS_JOB',
    tabId,
    videoId,
    ruleSetHash: swState.currentRuleSetHash,
    rawCaptionPayload: cached.rawPayload,
    format: cached.format,
    cues: cached.cues,
  });
}

export function getPass2Limits() {
  if (swState.cachedSettings.pageDataOnlyMode) {
    return {
      metaConcurrency: 0,
      attrConcurrency: 0,
      visualConcurrency: 2,
      captionConcurrency: 0,
      maxMetaPerTab: 0,
      maxAttrPerTab: 0,
      maxVisualPerTab: 50,
      maxCaptionPerTab: 0,
    };
  }
  if (swState.cachedSettings.lowTrafficMode) {
    return {
      metaConcurrency: 1,
      attrConcurrency: 0,
      visualConcurrency: 2,
      captionConcurrency: 1,
      maxMetaPerTab: 24,
      maxAttrPerTab: 0,
      maxVisualPerTab: 40,
      maxCaptionPerTab: 16,
    };
  }
  return {
    metaConcurrency: 2,
    attrConcurrency: 1,
    visualConcurrency: 2,
    captionConcurrency: 1,
    maxMetaPerTab: 40,
    maxAttrPerTab: 20,
    maxVisualPerTab: 50,
    maxCaptionPerTab: 25,
  };
}

export function resolveCardFetchVideoId(video: VideoCardInput): string | null {
  if (video.seedVideoId && /^[a-zA-Z0-9_-]{11}$/.test(video.seedVideoId)) {
    return video.seedVideoId;
  }
  if (/^[a-zA-Z0-9_-]{11}$/.test(video.videoId)) {
    return video.videoId;
  }
  const mixSeed = /^mix:RD([a-zA-Z0-9_-]{11})$/.exec(video.videoId);
  return mixSeed ? mixSeed[1] : null;
}

export function computeCardInputSig(video: VideoCardInput): string {
  const structuredSig =
    video.structuredInfo?.map((s) => `${s.kind}:${s.label}`).join(',') ?? '';
  return `${video.title}\u0000${video.channelName}\u0000${video.category ?? ''}\u0000${structuredSig}`;
}

export function mergeVideoCardInputs(prev: VideoCardInput, next: VideoCardInput): VideoCardInput {
  const mergedTags: string[] = [];
  const seen = new Set<string>();
  for (const t of [...(prev.tags ?? []), ...(next.tags ?? [])]) {
    const clean = t.trim();
    if (!clean) continue;
    const k = clean.toLocaleLowerCase();
    if (!seen.has(k)) {
      seen.add(k);
      mergedTags.push(clean);
    }
  }
  const channelName =
    /-\s*topic\s*$/i.test(next.channelName) && !/-\s*topic\s*$/i.test(prev.channelName)
      ? next.channelName
      : /-\s*topic\s*$/i.test(prev.channelName)
        ? prev.channelName
        : next.channelName || prev.channelName;
  const mergedStructuredInfo = mergeStructuredVideoInfo(prev.structuredInfo, next.structuredInfo);
  const rank = mergeVisibilityRank(prev, next);
  return {
    ...prev,
    ...next,
    seedVideoId: next.seedVideoId ?? prev.seedVideoId,
    title: next.title || prev.title,
    channelName,
    description:
      (next.description?.length ?? 0) >= (prev.description?.length ?? 0)
        ? next.description
        : prev.description,
    tags: mergedTags.length > 0 ? mergedTags : undefined,
    category: next.category ?? prev.category,
    structuredInfo: mergedStructuredInfo.length > 0 ? mergedStructuredInfo : undefined,
    isLive: Boolean(prev.isLive || next.isLive) || undefined,
    isMix: Boolean(prev.isMix || next.isMix) || undefined,
    isOfficialMusicTrack:
      Boolean(prev.isOfficialMusicTrack || next.isOfficialMusicTrack) || undefined,
    priority: rank.priority,
    visualOrder: rank.visualOrder,
    scanGen: rank.scanGen,
  };
}

export function flushPass2EvalJobs(): void {
  if (swState.pass2EvalFlushTimer !== null) {
    clearTimeout(swState.pass2EvalFlushTimer);
    swState.pass2EvalFlushTimer = null;
  }
  if (swState.pendingPass2EvalJobs.length === 0) return;
  if (isEvaluationPausedForModelLoad()) {
    swState.pendingPass2EvalJobs.length = 0;
    return;
  }
  const jobs = swState.pendingPass2EvalJobs.splice(0, swState.pendingPass2EvalJobs.length);
  jobs.sort((a, b) =>
    compareEvalQueueItems(
      {
        priority: a.workerPriority,
        scanGen: a.video.scanGen,
        visualOrder: a.video.visualOrder,
        enqueueSeq: a.enqueueSeq,
      },
      {
        priority: b.workerPriority,
        scanGen: b.video.scanGen,
        visualOrder: b.video.visualOrder,
        enqueueSeq: b.enqueueSeq,
      },
      { alwaysPreferNewerScanGen: true }
    )
  );
  for (const job of jobs) {
    if (
      swState.currentRuleSetHash &&
      job.ruleSetHash &&
      job.ruleSetHash !== swState.currentRuleSetHash
    ) {
      continue;
    }
    sendToOffscreen({
      type: 'EVALUATE_VIDEO_JOB',
      tabId: job.tabId,
      ruleSetHash: job.ruleSetHash,
      video: job.video,
      workerPriority: job.workerPriority,
      resetSettled: job.resetSettled,
    });
  }
}

export function queuePass2EvalVideoJob(job: {
  tabId: number;
  ruleSetHash: string;
  video: VideoCardInput;
  workerPriority: number;
  resetSettled?: boolean;
}): void {
  if (
    swState.currentRuleSetHash &&
    job.ruleSetHash &&
    job.ruleSetHash !== swState.currentRuleSetHash
  ) {
    return;
  }
  const existing = swState.pendingPass2EvalJobs.find(
    (entry) =>
      entry.tabId === job.tabId &&
      entry.ruleSetHash === job.ruleSetHash &&
      entry.video.videoId === job.video.videoId
  );
  if (existing) {
    existing.video = mergeVideoCardInputs(existing.video, job.video);
    existing.workerPriority = Math.min(existing.workerPriority, job.workerPriority);
    existing.enqueueSeq = swState.nextPass2EnqueueSeq++;
    existing.resetSettled = Boolean(existing.resetSettled || job.resetSettled) || undefined;
  } else {
    swState.pendingPass2EvalJobs.push({
      ...job,
      enqueueSeq: swState.nextPass2EnqueueSeq++,
    });
  }

  if (
    job.video.priority <= 1 ||
    swState.pendingPass2EvalJobs.length >= 4 ||
    (swState.activePass2MetaWorkers + swState.activePass2AttrWorkers <= 1 &&
      swState.pass2MetaQueue.length === 0 &&
      swState.pass2AttrQueue.length === 0)
  ) {
    flushPass2EvalJobs();
    return;
  }

  if (swState.pass2EvalFlushTimer === null) {
    swState.pass2EvalFlushTimer = setTimeout(() => {
      swState.pass2EvalFlushTimer = null;
      flushPass2EvalJobs();
    }, 20);
  }
}

export function isPass2ItemStale(item: QueuedPass2Item): boolean {
  return (
    !swState.cachedSettings.masterEnabled ||
    swState.currentRuleSetHash !== item.jobHash ||
    (swState.tabNavGeneration.get(item.tabId) ?? 0) !== item.navGen ||
    !hasActiveOrGraceTab(item.tabId)
  );
}

export function popBestPass2Item(
  queue: QueuedPass2Item[],
  mode: 'default' | 'visual' | 'caption' = 'default'
): QueuedPass2Item | null {
  let bestIdx = -1;
  let bestKey: ReturnType<typeof toPass2SortKey> | null = null;

  function toPass2SortKey(cand: QueuedPass2Item, masked: boolean) {
    return {
      priority: cand.video.priority,
      masked,
      scanGen: cand.video.scanGen,
      visualOrder: cand.video.visualOrder,
      enqueueSeq: cand.enqueueSeq,
    };
  }

  for (let i = queue.length - 1; i >= 0; i--) {
    const cand = queue[i];
    const cardKey = makeSwCardKey(cand.tabId, cand.navGen, cand.jobHash, cand.video.videoId);
    if (
      isPass2ItemStale(cand) ||
      isSwCardSkipPass2(
        cand.tabId,
        cand.navGen,
        cand.jobHash,
        cand.video.videoId,
        cand.video.surface
      ) ||
      (mode === 'visual' && swState.visualCompletedCardKeys.has(cardKey)) ||
      (mode === 'caption' &&
        (swState.captionCompletedCardKeys.has(cardKey) ||
          !hasUnsatisfiedCaptionRule(
            cand.tabId,
            cand.navGen,
            cand.jobHash,
            cand.video.videoId,
            cand.video.surface
          )))
    ) {
      queue.splice(i, 1);
    }
  }

  for (let i = 0; i < queue.length; i++) {
    const cand = queue[i];
    const cardKey = makeSwCardKey(cand.tabId, cand.navGen, cand.jobHash, cand.video.videoId);
    if (mode === 'visual' && swState.inFlightVisualJobs.has(cardKey)) {
      continue;
    }
    if (mode === 'caption' && swState.inFlightCaptionJobs.has(cardKey)) {
      continue;
    }
    const candKey = toPass2SortKey(cand, swState.maskedCardKeys.has(cardKey));
    if (
      bestKey === null ||
      compareEvalQueueItems(candKey, bestKey, { alwaysPreferNewerScanGen: true }) < 0
    ) {
      bestIdx = i;
      bestKey = candKey;
    }
  }

  if (bestIdx === -1) return null;
  return queue.splice(bestIdx, 1)[0] ?? null;
}

export function upsertQueueItems(
  queue: QueuedPass2Item[],
  items: QueuedPass2Item[],
  maxPerTab: number
): void {
  if (items.length === 0) return;
  for (const incoming of items) {
    let merged = false;
    for (let i = 0; i < queue.length; i++) {
      const existing = queue[i];
      if (
        existing.tabId === incoming.tabId &&
        existing.jobHash === incoming.jobHash &&
        existing.video.videoId === incoming.video.videoId
      ) {
        const prevPriority = existing.video.priority;
        const prevScanGen = existing.video.scanGen ?? 0;
        existing.video = mergeVideoCardInputs(existing.video, incoming.video);
        existing.fetchVid = existing.fetchVid || incoming.fetchVid;
        existing.needVisual = existing.needVisual || incoming.needVisual;
        existing.needDesc = existing.needDesc || incoming.needDesc;
        existing.needMusicAttr = existing.needMusicAttr || incoming.needMusicAttr;
        existing.needCaptions = Boolean(existing.needCaptions || incoming.needCaptions);
        existing.resolvedMeta = incoming.resolvedMeta ?? existing.resolvedMeta;
        existing.enqueuedAt = incoming.enqueuedAt;
        if (
          (incoming.video.scanGen ?? 0) > prevScanGen ||
          incoming.video.priority < prevPriority
        ) {
          existing.enqueueSeq = incoming.enqueueSeq;
        }
        merged = true;
        break;
      }
    }
    if (!merged) {
      queue.push(incoming);
    }
  }

  // Bound per-tab pending items, evicting worst-ranked scrolled-past/off-screen entries first
  const tabId = items[0].tabId;
  const tabIndices: number[] = [];
  for (let i = 0; i < queue.length; i++) {
    if (queue[i].tabId === tabId) tabIndices.push(i);
  }
  if (tabIndices.length > maxPerTab) {
    const excess = tabIndices.length - maxPerTab;
    const sortedToEvict = [...tabIndices]
      .sort((idxA, idxB) =>
        compareEvalQueueItems(
          {
            priority: queue[idxB].video.priority,
            scanGen: queue[idxB].video.scanGen,
            visualOrder: queue[idxB].video.visualOrder,
            enqueueSeq: queue[idxB].enqueueSeq,
          },
          {
            priority: queue[idxA].video.priority,
            scanGen: queue[idxA].video.scanGen,
            visualOrder: queue[idxA].video.visualOrder,
            enqueueSeq: queue[idxA].enqueueSeq,
          },
          { alwaysPreferNewerScanGen: true }
        )
      )
      .slice(0, excess)
      .sort((a, b) => b - a);
    for (const removeIdx of sortedToEvict) {
      queue.splice(removeIdx, 1);
    }
  }
}
