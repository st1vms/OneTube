import { stripCaptionStageCues } from '../../shared/description-utils';
import { getVideoEmbedding, putVideoEmbedding } from '../../shared/idb';
import type { SwToOffscreenMessage } from '../../shared/messages';
import type { CaptionWindow, WatchCaptionMatch } from '../../shared/types';
import {
  buildCaptionWindows,
  buildWatchSemanticCaptionWindows,
  parseCaptions,
} from '../caption-parser';
import { cosineSimilarity, evaluateSingleModality } from '../scorer';
import { ensureRuleEmbeddings } from './rule-embeddings';
import {
  dataUrlToBlob,
  emit,
  formatDiagnosticRuleMatch,
  getTextCalibrationContext,
  getVisualDomainContext,
  MAX_LIVE_CAPTION_VEC_CACHE,
  MAX_WATCH_CAPTION_RESULTS_CACHE,
  safeIdb,
  workerDiag,
  workerState,
  type QueuedJob,
  type WatchCaptionSemanticChunkMessage,
} from './worker-state';

function formatCaptionTimestamp(sec: number): string {
  const clamped = Math.max(0, Math.floor(sec));
  return `${Math.floor(clamped / 60)}:${String(clamped % 60).padStart(2, '0')}`;
}

function cacheWatchCaptionResult(cacheKey: string, matches: WatchCaptionMatch[]): void {
  if (workerState.watchCaptionResultsCache.size >= MAX_WATCH_CAPTION_RESULTS_CACHE) {
    const oldest = workerState.watchCaptionResultsCache.keys().next().value;
    if (oldest) workerState.watchCaptionResultsCache.delete(oldest);
  }
  workerState.watchCaptionResultsCache.set(cacheKey, matches);
}

function logWatchCaptionsSummary(opts: {
  videoId: string;
  formatLabel: string;
  cueCount: number;
  detWindowCount: number;
  semanticWindowCount: number;
  matches: WatchCaptionMatch[];
}): void {
  const firstCaptionHit = opts.matches[0];
  workerDiag.log(
    'eval',
    'info',
    'watch_captions_evaluated',
    `Evaluated ${opts.detWindowCount} caption window(s) (${opts.semanticWindowCount} semantic), ${opts.matches.length} match(es)`,
    {
      videoId: opts.videoId,
      format: opts.formatLabel,
      cueCount: opts.cueCount,
      windowCount: opts.detWindowCount,
      semanticWindowCount: opts.semanticWindowCount,
      matchCount: opts.matches.length,
      firstMatch: firstCaptionHit
        ? {
            startSec: Math.round(firstCaptionHit.startSec),
            endSec: Math.round(firstCaptionHit.endSec),
            ...formatDiagnosticRuleMatch(firstCaptionHit.match),
          }
        : null,
    }
  );
}

async function evaluateWatchSemanticSlice(
  opts: {
    tabId: number;
    videoId: string;
    ruleSetHash: string;
    cacheKey: string;
    formatLabel: string;
    cueCount: number;
    detWindowCount: number;
    totalSemanticWindows: number;
    windows: CaptionWindow[];
    offset: number;
    matches: WatchCaptionMatch[];
    tabGen: number;
    globalGen: number;
    emitEvenIfNoNewMatches: boolean;
  },
  enqueueJob: (job: QueuedJob) => void
): Promise<void> {
  if (
    workerState.currentRuleSetHash !== opts.ruleSetHash ||
    (workerState.tabJobGeneration.get(opts.tabId) ?? 0) !== opts.tabGen ||
    workerState.globalJobGeneration !== opts.globalGen
  ) {
    return;
  }

  const activeSemanticRules = workerState.currentRules.filter(
    (r) =>
      r.enabled &&
      r.type === 'filter' &&
      r.surfaces.watch &&
      r.modalities.captions &&
      r.threshold < 0.96 &&
      !opts.matches.some((m) => m.match.ruleId === r.id && m.match.score >= 0.96)
  );
  if (activeSemanticRules.length === 0) {
    const finalMatches = [...opts.matches];
    cacheWatchCaptionResult(opts.cacheKey, finalMatches);
    logWatchCaptionsSummary({
      videoId: opts.videoId,
      formatLabel: opts.formatLabel,
      cueCount: opts.cueCount,
      detWindowCount: opts.detWindowCount,
      semanticWindowCount: opts.totalSemanticWindows,
      matches: finalMatches,
    });
    return;
  }

  const activeEngine = workerState.engine;
  const sliceSize = activeEngine?.textBackend === 'wasm' ? 4 : 8;
  const slice = opts.windows.slice(opts.offset, opts.offset + sliceSize);
  let vectors: Array<Float32Array | undefined> = new Array(slice.length);

  if (activeEngine && workerState.currentSettings.aiEnabled && slice.length > 0) {
    const textToIdx = new Map<string, number>();
    const uniqueTexts: string[] = [];
    const sliceUniqueIdx = new Array<number>(slice.length).fill(-1);
    for (let j = 0; j < slice.length; j++) {
      const clean = slice[j].text.trim();
      if (!clean) continue;
      const normKey = clean.toLocaleLowerCase();
      let uIdx = textToIdx.get(normKey);
      if (uIdx === undefined) {
        uIdx = uniqueTexts.length;
        textToIdx.set(normKey, uIdx);
        uniqueTexts.push(clean);
      }
      sliceUniqueIdx[j] = uIdx;
    }
    if (uniqueTexts.length > 0) {
      try {
        const encoded = await activeEngine.encodeText(uniqueTexts, 'passage');
        workerState.inferenceProgressCounter++;
        if (
          workerState.currentRuleSetHash !== opts.ruleSetHash ||
          (workerState.tabJobGeneration.get(opts.tabId) ?? 0) !== opts.tabGen ||
          workerState.globalJobGeneration !== opts.globalGen
        ) {
          return;
        }
        vectors = sliceUniqueIdx.map((uIdx) => (uIdx >= 0 ? encoded[uIdx] : undefined));
      } catch (err) {
        workerDiag.log('eval', 'warn', 'watch_caption_encode_error', 'Caption batch encode error', {
          videoId: opts.videoId,
          windowSliceCount: slice.length,
          error: err instanceof Error ? err : String(err),
        });
        console.warn('[ytai-worker] Caption batch encode error:', err);
      }
    }
  }

  const textCalCtx = getTextCalibrationContext();
  let addedNewMatch = false;
  for (let j = 0; j < slice.length; j++) {
    const win = slice[j];
    const vec = vectors[j];
    if (!vec || vec.length === 0) continue;
    const match = evaluateSingleModality(
      activeSemanticRules,
      'watch',
      'caption',
      vec,
      win.text,
      workerState.ruleEmbeddingsMemory,
      true,
      undefined,
      activeEngine?.textAnchorVectors,
      undefined,
      textCalCtx
    );
    if (match) {
      opts.matches.push({
        startSec: win.startSec,
        endSec: win.endSec,
        match: {
          ...match,
          matchedExcerpt: match.matchedExcerpt
            ? `${match.matchedExcerpt} ("${win.text.slice(0, 60)}")`
            : win.text.slice(0, 60),
          matchDetail: `@ ${formatCaptionTimestamp(win.startSec)}`,
        },
      });
      addedNewMatch = true;
    }
  }

  if (addedNewMatch) {
    opts.matches.sort((a, b) => a.startSec - b.startSec);
  }

  if (opts.emitEvenIfNoNewMatches || addedNewMatch) {
    emit({
      type: 'CAPTIONS_RESULT',
      tabId: opts.tabId,
      videoId: opts.videoId,
      matches: [...opts.matches],
    });
  }

  const nextOffset = opts.offset + slice.length;
  if (nextOffset < opts.windows.length) {
    enqueueJob({
      priority: 4,
      tabId: opts.tabId,
      enqueuedAt: Date.now(),
      message: {
        type: 'WATCH_CAPTION_SEMANTIC_CHUNK',
        tabId: opts.tabId,
        videoId: opts.videoId,
        ruleSetHash: opts.ruleSetHash,
        cacheKey: opts.cacheKey,
        formatLabel: opts.formatLabel,
        cueCount: opts.cueCount,
        detWindowCount: opts.detWindowCount,
        totalSemanticWindows: opts.totalSemanticWindows,
        windows: opts.windows,
        offset: nextOffset,
        matches: opts.matches,
        tabGen: opts.tabGen,
        globalGen: opts.globalGen,
      },
    });
  } else {
    const finalMatches = [...opts.matches];
    cacheWatchCaptionResult(opts.cacheKey, finalMatches);
    logWatchCaptionsSummary({
      videoId: opts.videoId,
      formatLabel: opts.formatLabel,
      cueCount: opts.cueCount,
      detWindowCount: opts.detWindowCount,
      semanticWindowCount: opts.totalSemanticWindows,
      matches: finalMatches,
    });
  }
}

export async function processWatchCaptionsJob(
  message:
    | Extract<SwToOffscreenMessage, { type: 'EVALUATE_CAPTIONS_JOB' }>
    | WatchCaptionSemanticChunkMessage,
  enqueueJob: (job: QueuedJob) => void
): Promise<void> {
  if (message.type === 'WATCH_CAPTION_SEMANTIC_CHUNK') {
    await evaluateWatchSemanticSlice(
      {
        ...message,
        emitEvenIfNoNewMatches: false,
      },
      enqueueJob
    );
    return;
  }

  const { tabId, videoId, rawCaptionPayload, format, cues: preParsedCues, ruleSetHash } = message;
  if (ruleSetHash && workerState.currentRuleSetHash && ruleSetHash !== workerState.currentRuleSetHash) {
    return;
  }
  const watchCaptionRules = workerState.currentRules.filter(
    (r) => r.enabled && r.type === 'filter' && r.surfaces.watch && r.modalities.captions
  );
  if (watchCaptionRules.length === 0) return;

  const cues =
    preParsedCues && preParsedCues.length > 0
      ? preParsedCues
      : rawCaptionPayload && format
        ? parseCaptions(rawCaptionPayload, format)
        : [];
  const formatLabel = format ?? (preParsedCues ? 'cues' : 'none');
  const detWindows = buildCaptionWindows(cues, 8, 4);
  const captionSig =
    cues.length > 0
      ? `c:${cues.length}:${Math.round(cues[0].startSec)}:${Math.round(cues[cues.length - 1].endSec)}:${detWindows.length}:${cues[0].text.slice(0, 24)}`
      : `${formatLabel}:0`;
  const cacheKey = `${videoId}:${workerState.currentRuleSetHash}:${captionSig}`;
  const cachedMatches = workerState.watchCaptionResultsCache.get(cacheKey);
  if (cachedMatches) {
    emit({ type: 'CAPTIONS_RESULT', tabId, videoId, matches: cachedMatches });
    return;
  }

  // Fast Stage 0 deterministic scan across all cues (<2ms) before running semantic embeddings
  const matches: WatchCaptionMatch[] = [];
  for (let j = 0; j < detWindows.length; j++) {
    const win = detWindows[j];
    const match = evaluateSingleModality(
      workerState.currentRules,
      'watch',
      'caption',
      undefined,
      win.text,
      workerState.ruleEmbeddingsMemory,
      true
    );
    if (match) {
      matches.push({
        startSec: win.startSec,
        endSec: win.endSec,
        match: {
          ...match,
          matchedExcerpt: match.matchedExcerpt
            ? `${match.matchedExcerpt} ("${win.text.slice(0, 60)}")`
            : win.text.slice(0, 60),
          matchDetail: `@ ${formatCaptionTimestamp(win.startSec)}`,
        },
      });
    }
  }

  // Emit Stage 0 deterministic Watch caption matches immediately (<2ms) so /watch
  // pauses on the full transcript right away instead of waiting on semantic chunks
  // or being preempted by a weaker live-CC hit.
  if (matches.length > 0) {
    emit({ type: 'CAPTIONS_RESULT', tabId, videoId, matches: [...matches] });
  }

  const semanticRules = watchCaptionRules.filter(
    (r) =>
      r.threshold < 0.96 &&
      !matches.some((m) => m.match.ruleId === r.id && m.match.score >= 0.96)
  );
  const needSemantic = Boolean(
    workerState.engine && workerState.currentSettings.aiEnabled && semanticRules.length > 0
  );
  if (!needSemantic || !workerState.engine) {
    cacheWatchCaptionResult(cacheKey, matches);
    if (matches.length === 0) {
      emit({ type: 'CAPTIONS_RESULT', tabId, videoId, matches });
    }
    logWatchCaptionsSummary({
      videoId,
      formatLabel,
      cueCount: cues.length,
      detWindowCount: detWindows.length,
      semanticWindowCount: 0,
      matches,
    });
    return;
  }

  const startRuleHash = workerState.currentRuleSetHash;
  const startTabGen = workerState.tabJobGeneration.get(tabId) ?? 0;
  const startGlobalGen = workerState.globalJobGeneration;
  await ensureRuleEmbeddings();
  if (
    workerState.currentRuleSetHash !== startRuleHash ||
    (workerState.tabJobGeneration.get(tabId) ?? 0) !== startTabGen ||
    workerState.globalJobGeneration !== startGlobalGen
  ) {
    return;
  }

  // Use non-overlapping 16s semantic windows and skip intervals already covered deterministically
  const allSemanticWindows = buildWatchSemanticCaptionWindows(cues, 16, 360);
  const pendingSemanticWindows = allSemanticWindows.filter(
    (semWin) =>
      !semanticRules.every((r) =>
        matches.some(
          (m) =>
            m.match.ruleId === r.id &&
            m.endSec >= semWin.startSec - 1 &&
            m.startSec <= semWin.endSec + 1
        )
      )
  );

  if (pendingSemanticWindows.length === 0) {
    cacheWatchCaptionResult(cacheKey, matches);
    if (matches.length === 0) {
      emit({ type: 'CAPTIONS_RESULT', tabId, videoId, matches });
    }
    logWatchCaptionsSummary({
      videoId,
      formatLabel,
      cueCount: cues.length,
      detWindowCount: detWindows.length,
      semanticWindowCount: allSemanticWindows.length,
      matches,
    });
    return;
  }

  await evaluateWatchSemanticSlice(
    {
      tabId,
      videoId,
      ruleSetHash: startRuleHash,
      cacheKey,
      formatLabel,
      cueCount: cues.length,
      detWindowCount: detWindows.length,
      totalSemanticWindows: allSemanticWindows.length,
      windows: pendingSemanticWindows,
      offset: 0,
      matches,
      tabGen: startTabGen,
      globalGen: startGlobalGen,
      emitEvenIfNoNewMatches: matches.length === 0,
    },
    enqueueJob
  );
}

export async function processLiveCaptionJob(
  message: Extract<SwToOffscreenMessage, { type: 'EVALUATE_LIVE_CAPTION_JOB' }>
): Promise<void> {
  const start = performance.now();
  const { tabId, videoId, timestampSec } = message;
  const text = stripCaptionStageCues(message.text);
  if (!text) {
    emit({
      type: 'FRAME_RESULT',
      tabId,
      videoId,
      timestampSec,
      match: null,
      inferenceMs: 0,
      source: 'live_caption',
      skipped: true,
    });
    return;
  }

  // Fast Stage 0 deterministic match BEFORE invoking EmbeddingGemma
  const detRawMatch = evaluateSingleModality(
    workerState.currentRules,
    'watch',
    'caption',
    undefined,
    text,
    workerState.ruleEmbeddingsMemory,
    true
  );
  if (detRawMatch) {
    const detMatch = {
      ...detRawMatch,
      matchedExcerpt: detRawMatch.matchedExcerpt
        ? `${detRawMatch.matchedExcerpt} ("${text.slice(0, 60)}")`
        : text.slice(0, 60),
    };
    const liveCaptionMs = Math.max(0, Math.round(performance.now() - start));
    workerDiag.log('eval', 'info', 'watch_live_caption_matched', `Live caption matched (${liveCaptionMs}ms)`, {
      videoId,
      timestampSec: Math.round(timestampSec),
      inferenceMs: liveCaptionMs,
      match: formatDiagnosticRuleMatch(detMatch),
    });
    emit({
      type: 'FRAME_RESULT',
      tabId,
      videoId,
      timestampSec,
      match: detMatch,
      inferenceMs: liveCaptionMs,
      source: 'live_caption',
    });
    return;
  }

  let vec: Float32Array | undefined;
  const needSemantic = workerState.currentRules.some(
    (r) =>
      r.enabled &&
      r.type === 'filter' &&
      r.surfaces.watch &&
      r.modalities.captions &&
      r.threshold < 0.96
  );
  if (workerState.engine && workerState.currentSettings.aiEnabled && needSemantic && text.trim()) {
    await ensureRuleEmbeddings();
    const eng = workerState.engine;
    if (eng) {
      const cacheKey = `${eng.cacheModelId}:${text.trim().toLocaleLowerCase()}`;
      const cachedVec = workerState.liveCaptionVecCache.get(cacheKey);
      if (cachedVec && cachedVec.length > 0) {
        vec = cachedVec;
      } else {
        try {
          [vec] = await eng.encodeText([text], 'passage');
          if (vec && vec.length > 0) {
            if (workerState.liveCaptionVecCache.size >= MAX_LIVE_CAPTION_VEC_CACHE) {
              const oldest = workerState.liveCaptionVecCache.keys().next().value;
              if (oldest) workerState.liveCaptionVecCache.delete(oldest);
            }
            workerState.liveCaptionVecCache.set(cacheKey, vec);
          }
        } catch (err) {
          workerDiag.log('eval', 'warn', 'watch_live_caption_encode_error', 'Live caption encode error', {
            videoId,
            error: err instanceof Error ? err : String(err),
          });
          console.warn('[ytai-worker] Live caption encode error:', err);
        }
      }
    }
  }

  const rawMatch = evaluateSingleModality(
    workerState.currentRules,
    'watch',
    'caption',
    vec,
    text,
    workerState.ruleEmbeddingsMemory,
    true,
    undefined,
    workerState.engine?.textAnchorVectors,
    undefined,
    getTextCalibrationContext()
  );

  const match = rawMatch
    ? {
        ...rawMatch,
        matchedExcerpt: rawMatch.matchedExcerpt
          ? `${rawMatch.matchedExcerpt} ("${text.slice(0, 60)}")`
          : text.slice(0, 60),
      }
    : null;

  const liveCaptionMs = Math.max(0, Math.round(performance.now() - start));
  if (match) {
    workerDiag.log('eval', 'info', 'watch_live_caption_matched', `Live caption matched (${liveCaptionMs}ms)`, {
      videoId,
      timestampSec: Math.round(timestampSec),
      inferenceMs: liveCaptionMs,
      match: formatDiagnosticRuleMatch(match),
    });
  }

  emit({
    type: 'FRAME_RESULT',
    tabId,
    videoId,
    timestampSec,
    match,
    inferenceMs: liveCaptionMs,
    source: 'live_caption',
  });
}

export async function processWatchFrameJob(
  message: Extract<SwToOffscreenMessage, { type: 'EVALUATE_FRAME_JOB' }>
): Promise<void> {
  const start = performance.now();
  const { tabId, videoId, timestampSec, frameBase64 } = message;
  let frameVec: Float32Array | undefined;
  let ranVisualEncode = false;

  const needSemanticFrame = workerState.currentRules.some(
    (r) =>
      r.enabled &&
      r.type === 'filter' &&
      r.surfaces.watch &&
      r.modalities.visual &&
      r.threshold < 0.95
  );
  if (
    workerState.engine &&
    workerState.engine.encodeImage &&
    workerState.currentSettings.aiEnabled &&
    needSemanticFrame
  ) {
    await ensureRuleEmbeddings();
    const hasAnyWatchVisualVector = workerState.currentRules.some((r) => {
      if (
        !r.enabled ||
        r.type !== 'filter' ||
        !r.surfaces.watch ||
        !r.modalities.visual ||
        r.threshold >= 0.95
      ) {
        return false;
      }
      return Boolean(workerState.ruleEmbeddingsMemory.get(r.id)?.visualVectors.some((v) => v.length > 0));
    });
    if (!hasAnyWatchVisualVector) {
      emit({
        type: 'FRAME_RESULT',
        tabId,
        videoId,
        timestampSec,
        match: null,
        inferenceMs: 0,
        source: 'frame',
        skipped: true,
        noVisualVectors: true,
      });
      return;
    }
    ranVisualEncode = true;
    try {
      const blob = await dataUrlToBlob(frameBase64);
      frameVec = await workerState.engine.encodeImage(blob);
    } catch (err) {
      workerDiag.log('eval', 'warn', 'watch_frame_encode_error', 'Watch video frame encode error', {
        videoId,
        timestampSec: Math.round(timestampSec),
        error: err instanceof Error ? err : String(err),
      });
      console.warn('[ytai-worker] Frame encode error:', err);
    }
  }

  const match = evaluateSingleModality(
    workerState.currentRules,
    'watch',
    'video_frame',
    frameVec,
    undefined,
    workerState.ruleEmbeddingsMemory,
    true,
    undefined,
    workerState.engine?.textAnchorVectors,
    getVisualDomainContext()
  );

  // Persist matched live /watch frame embedding into cached `imageVecs` (up to 6 frames)
  // so navigating Back to /results or Home immediately reflects the exact /watch visual score!
  if (match && frameVec && frameVec.length > 0 && workerState.engine) {
    const modelId = workerState.engine.cacheModelId;
    const cached = await safeIdb(getVideoEmbedding(videoId, modelId), null);
    const existingVecs =
      cached?.imageVecs && cached.imageVecs.length > 0
        ? cached.imageVecs
        : cached?.imageVec && cached.imageVec.length > 0
          ? [cached.imageVec]
          : [];
    const isDuplicate = existingVecs.some(
      (v) => v.length === frameVec!.length && cosineSimilarity(v, frameVec!) >= 0.992
    );
    if (!isDuplicate) {
      const nextVecs =
        existingVecs.length < 6
          ? [...existingVecs, frameVec]
          : [...existingVecs.slice(0, 5), frameVec];
      await safeIdb(
        putVideoEmbedding(
          {
            videoId,
            modelId,
            textVec: cached?.textVec,
            descriptionVec: cached?.descriptionVec,
            tagsVec: cached?.tagsVec,
            descriptionHash: cached?.descriptionHash,
            imageVec: nextVecs[0],
            imageVecs: nextVecs,
            updatedAt: Date.now(),
          },
          workerState.currentSettings.maxCachedVideos
        ),
        undefined
      );
    }
  }

  const frameMs = Math.max(0, Math.round(performance.now() - start));
  if (match) {
    workerDiag.log('eval', 'info', 'watch_frame_matched', `Watch video frame matched (${frameMs}ms)`, {
      videoId,
      timestampSec: Math.round(timestampSec),
      inferenceMs: frameMs,
      match: formatDiagnosticRuleMatch(match),
    });
  }

  emit({
    type: 'FRAME_RESULT',
    tabId,
    videoId,
    timestampSec,
    match,
    inferenceMs: frameMs,
    source: 'frame',
    skipped: !ranVisualEncode || undefined,
  });
}
