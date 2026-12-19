import {
  AutoModel,
  AutoTokenizer,
  env,
  type PreTrainedModel,
  type PreTrainedTokenizer,
} from '@huggingface/transformers';
import { getModelAnchors, putModelAnchors } from '../../shared/idb';
import type { ModelPackDescriptor } from '../../shared/model-catalog';
import type { ActiveBackend, HardwareBackend, ModelPackId } from '../../shared/types';
import {
  buildCenteredAnchorBank,
  classifyKeywordVisualFromEmbeddings,
  fallbackClassifyKeywordVisual,
  VISUALIZABILITY_NON_VISUAL_PROMPTS,
  VISUALIZABILITY_VISUAL_PROMPTS,
  type KeywordVisualizabilityItem,
  type VisualizabilityAnchors,
} from '../../shared/visualizability';
import {
  buildLengthSortedChunks,
  computeAnchorBankHash,
  deduplicatePrompts,
  extractRowsFromTensor,
  formatGemmaText,
  isValidUnitEmbedding,
  MAX_PREENCODED_VISUAL_PROMPTS,
  pickEmbeddingTensor,
  TEXT_CODE_ANCHOR_PROMPTS,
  TEXT_GEO_ANCHOR_PROMPTS,
  TEXT_NOISE_ANCHOR_PROMPTS,
  TEXT_TOPIC_ANCHOR_PROMPTS,
  VISUAL_COMPETING_DOMAIN_LABELS,
  VISUAL_GEO_DOMAIN_LABELS,
  withTimeout,
  yieldToEventLoop,
  type LoadedEngine,
  type LoaderDiagnosticCallback,
  type LoaderProgressFactory,
  type LoaderStageEmitter,
  type TextEncodeMode,
} from './anchor-prompts';
import {
  isDynamicQuantizedDtype,
  isPoisonedWebGpuSessionError,
  TEXT_WEBGPU_PARITY_PROBES,
  verifyTextEmbeddingParity,
  type TextParityCheckResult,
  type TextParityProbeKey,
  type WebGpuCapabilities,
} from './webgpu-capabilities';

export interface TextStageResult {
  cancelled?: boolean;
  poisonedWasmInit?: boolean;
  engine?: LoadedEngine;
  activeTextBackend?: ActiveBackend;
  activeWasmThreads: number;
  visualizabilityAnchors?: VisualizabilityAnchors;
  visualizabilityCache?: Map<string, KeywordVisualizabilityItem>;
  setEncodeClipTextForVisualizability?: (
    fn: ((texts: string[]) => Promise<Float32Array[]>) | null
  ) => void;
  setDisposeVision?: (fn: (() => Promise<void>) | undefined) => void;
}

export async function loadTextEncoderStage(params: {
  packId: ModelPackId;
  pack: ModelPackDescriptor;
  backendPreference: HardwareBackend;
  webgpuCaps: WebGpuCapabilities;
  isCached: boolean;
  initialWasmThreads: number;
  onnxSessionOptions: { logSeverityLevel: 3 };
  initStartedAt: number;
  totalSteps: number;
  emitStage: LoaderStageEmitter;
  maybeProgress: LoaderProgressFactory;
  isCancelled?: () => boolean;
  onDiagnostic?: LoaderDiagnosticCallback;
}): Promise<TextStageResult> {
  const {
    packId,
    pack,
    backendPreference,
    webgpuCaps,
    isCached,
    onnxSessionOptions,
    initStartedAt,
    totalSteps,
    emitStage,
    maybeProgress,
    isCancelled,
    onDiagnostic,
  } = params;

  let activeWasmThreads = params.initialWasmThreads;
  let textModel: PreTrainedModel | null = null;
  let textDisposed = false;
  let disposeVision: (() => Promise<void>) | undefined;

  const disposeLocalText = async (): Promise<void> => {
    textDisposed = true;
    if (textModel) {
      const disp = textModel as unknown as { dispose?: () => Promise<void> };
      textModel = null;
      await disp.dispose?.().catch(() => {});
    }
  };

  try {
    const textSpan = pack.visionRepoId ? 34 : 95;
    emitStage(
      isCached ? 'loading' : 'downloading',
      2,
      `Step 1/${totalSteps}: Multilingual text AI`,
      'wasm',
      'initializing_text'
    );

    const textTokenizer = (await AutoTokenizer.from_pretrained(pack.textRepoId, {
      ...maybeProgress(
        `Step 1/${totalSteps}: Text tokenizer`,
        2,
        4,
        'wasm',
        'initializing_text'
      ),
    })) as PreTrainedTokenizer;

    const canUseWebGpuText =
      backendPreference !== 'wasm' &&
      webgpuCaps.available &&
      !isDynamicQuantizedDtype(pack.textDtype);

    const textCandidates: Array<{ device: 'webgpu' | 'wasm'; dtype: string }> = canUseWebGpuText
      ? [
          { device: 'webgpu', dtype: pack.textDtype },
          { device: 'wasm', dtype: pack.textDtype },
        ]
      : [{ device: 'wasm', dtype: pack.textDtype }];

    let activeTextBackend: ActiveBackend = 'wasm';
    let webgpuSessionCreateError: string | null = null;
    let poisonedWasmInit = false;
    const textErrors: string[] = [];
    const dummyTextInputs = textTokenizer(['task: search result | query: test'], {
      padding: true,
      truncation: true,
    });

    const tryLoadTextCandidate = async (cand: {
      device: 'webgpu' | 'wasm';
      dtype: string;
    }): Promise<PreTrainedModel | null> => {
      let candidateModel: PreTrainedModel;
      try {
        candidateModel = (await AutoModel.from_pretrained(pack.textRepoId, {
          device: cand.device,
          dtype: cand.dtype as never,
          session_options: onnxSessionOptions,
          ...maybeProgress(
            `Step 1/${totalSteps}: Text AI (${cand.device.toUpperCase()})`,
            6,
            Math.max(8, textSpan - 4),
            cand.device,
            'initializing_text'
          ),
        })) as PreTrainedModel;
      } catch (sessionErr) {
        if (cand.device === 'webgpu') {
          webgpuSessionCreateError =
            sessionErr instanceof Error ? sessionErr.message : String(sessionErr);
        }
        throw sessionErr;
      }

      if (isCancelled?.()) {
        await (candidateModel as unknown as { dispose?: () => Promise<void> }).dispose?.();
        return null;
      }

      emitStage(
        'loading',
        2 + textSpan,
        `Step 1/${totalSteps}: Warming up text AI (${cand.device.toUpperCase()})...`,
        cand.device,
        'initializing_text'
      );
      if (cand.device === 'webgpu') {
        const disposeCandidate = async () => {
          await (candidateModel as unknown as { dispose?: () => Promise<void> }).dispose?.();
        };
        const runProbeSingle = async (prompt: string): Promise<Float32Array> => {
          const inputs = textTokenizer([prompt], {
            padding: true,
            truncation: true,
            max_length: 96,
          });
          const out = (await (
            candidateModel as unknown as (inp: unknown) => Promise<Record<string, unknown>>
          )(inputs)) as Record<string, unknown>;
          const tensor = pickEmbeddingTensor(out);
          const rows = tensor ? extractRowsFromTensor(tensor) : [];
          return rows[0] ?? new Float32Array(0);
        };

        let parity: TextParityCheckResult;
        try {
          parity = await withTimeout(
            (async () => {
              const probeEntries = Object.entries(TEXT_WEBGPU_PARITY_PROBES) as Array<
                [TextParityProbeKey, string]
              >;
              const vectors = {} as Record<TextParityProbeKey, Float32Array>;
              for (const [key, prompt] of probeEntries) {
                if (isCancelled?.()) {
                  return null;
                }
                vectors[key] = await runProbeSingle(prompt);
              }
              if (isCancelled?.()) {
                return null;
              }
              const batchInputs = textTokenizer(
                [TEXT_WEBGPU_PARITY_PROBES.dDrama, TEXT_WEBGPU_PARITY_PROBES.dBrand],
                { padding: true, truncation: true, max_length: 96 }
              );
              const batchOut = (await (
                candidateModel as unknown as (inp: unknown) => Promise<Record<string, unknown>>
              )(batchInputs)) as Record<string, unknown>;
              const batchTensor = pickEmbeddingTensor(batchOut);
              const batchRows = batchTensor ? extractRowsFromTensor(batchTensor) : [];
              return verifyTextEmbeddingParity({
                vectors,
                batchedDramaVec: batchRows[0],
                batchedBrandVec: batchRows[1],
                dtype: cand.dtype,
              });
            })(),
            30000,
            'EmbeddingGemma WebGPU accuracy check'
          ).then((res) => {
            if (!res) {
              throw new Error('Cancelled during WebGPU text accuracy check');
            }
            return res;
          });
        } catch (err) {
          await disposeCandidate();
          if (isCancelled?.()) return null;
          throw err;
        }

        if (isCancelled?.()) {
          await disposeCandidate();
          return null;
        }

        if (!parity.ok) {
          await disposeCandidate();
          onDiagnostic?.(
            'warn',
            'model_text_webgpu_parity_failed',
            'WebGPU text embeddings failed accuracy verification; falling back to CPU (WASM)',
            {
              device: cand.device,
              dtype: cand.dtype,
              maxDrift: Number(parity.maxDrift.toFixed(4)),
              paddedSelfSim: Number(parity.paddedSelfSim.toFixed(4)),
              minPositive: Number(parity.minPositive.toFixed(4)),
              maxNegative: Number(parity.maxNegative.toFixed(4)),
              reason: parity.reason,
            }
          );
          throw new Error(
            `WebGPU text accuracy check failed (${parity.reason}, maxDrift=${parity.maxDrift.toFixed(3)})`
          );
        }
      } else {
        let warmupOut: Record<string, unknown>;
        try {
          warmupOut = (await withTimeout(
            (candidateModel as unknown as (inp: unknown) => Promise<Record<string, unknown>>)(
              dummyTextInputs
            ),
            45000,
            `EmbeddingGemma warmup (${cand.device})`
          )) as Record<string, unknown>;
        } catch (err) {
          await (candidateModel as unknown as { dispose?: () => Promise<void> }).dispose?.();
          if (isCancelled?.()) return null;
          throw err;
        }
        if (isCancelled?.()) {
          await (candidateModel as unknown as { dispose?: () => Promise<void> }).dispose?.();
          return null;
        }
        const warmupTensor = pickEmbeddingTensor(warmupOut);
        const warmupRows = warmupTensor ? extractRowsFromTensor(warmupTensor) : [];
        if (!isValidUnitEmbedding(warmupRows[0])) {
          await (candidateModel as unknown as { dispose?: () => Promise<void> }).dispose?.();
          throw new Error('Text warmup returned invalid or empty embedding');
        }
      }
      return candidateModel;
    };

    for (const cand of textCandidates) {
      try {
        const candidateModel = await tryLoadTextCandidate(cand);
        if (!candidateModel) {
          return { cancelled: true, activeWasmThreads };
        }
        textModel = candidateModel;
        activeTextBackend = cand.device;
        break;
      } catch (tErr) {
        const msg = tErr instanceof Error ? tErr.message : String(tErr);
        if (cand.device === 'wasm' && isPoisonedWebGpuSessionError(webgpuSessionCreateError, msg)) {
          poisonedWasmInit = true;
          textErrors.push(`${cand.device}/${cand.dtype}: ${msg}`);
          onDiagnostic?.(
            'warn',
            'model_webgpu_session_poisoned',
            'WebGPU session initialization failed and poisoned the ONNX worker runtime; respawning a fresh CPU (WASM) worker',
            {
              packId,
              webgpuError: webgpuSessionCreateError,
              wasmError: msg,
            }
          );
          console.info(
            `[ytai-loader] WebGPU session init poisoned ORT runtime; switching to a fresh CPU (WASM) worker:`,
            tErr
          );
          break;
        }
        if (cand.device === 'wasm' && activeWasmThreads > 1) {
          onDiagnostic?.(
            'warn',
            'model_wasm_threads_fallback',
            `Multi-threaded WASM (${activeWasmThreads}T) failed; retrying single-threaded WASM`,
            { threads: activeWasmThreads, error: msg }
          );
          activeWasmThreads = 1;
          if (env.backends?.onnx?.wasm) {
            env.backends.onnx.wasm.numThreads = 1;
          }
          try {
            const fallbackModel = await tryLoadTextCandidate(cand);
            if (!fallbackModel) {
              return { cancelled: true, activeWasmThreads };
            }
            textModel = fallbackModel;
            activeTextBackend = cand.device;
            break;
          } catch (fallbackErr) {
            const fbMsg = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
            textErrors.push(`${cand.device}/${cand.dtype}/1T: ${fbMsg}`);
            onDiagnostic?.('warn', 'model_text_candidate_failed', `Text model candidate failed on ${cand.device}/${cand.dtype}`, {
              device: cand.device,
              dtype: cand.dtype,
              error: fbMsg,
            });
            console.info(`[ytai-loader] EmbeddingGemma fallback failed on ${cand.device} (${cand.dtype}):`, fallbackErr);
            continue;
          }
        }
        textErrors.push(`${cand.device}/${cand.dtype}: ${msg}`);
        onDiagnostic?.('warn', 'model_text_candidate_failed', `Text model candidate failed on ${cand.device}/${cand.dtype}`, {
          device: cand.device,
          dtype: cand.dtype,
          error: msg,
        });
        console.info(`[ytai-loader] EmbeddingGemma candidate skipped on ${cand.device} (${cand.dtype}):`, tErr);
      }
    }

    if (!textModel && poisonedWasmInit) {
      return { poisonedWasmInit: true, activeWasmThreads };
    }

    if (!textModel) {
      throw new Error(
        `Text encoder could not initialize (${textErrors.join('; ') || 'unknown error'}).`
      );
    }

    if (isCancelled?.()) {
      await disposeLocalText();
      return { cancelled: true, activeWasmThreads };
    }

    let textOpQueue: Promise<void> = Promise.resolve();
    const runTextSerialized = <T>(fn: () => Promise<T>): Promise<T> => {
      const next = textOpQueue.then(fn);
      textOpQueue = next.then(
        () => undefined,
        () => undefined
      );
      return next;
    };

    const encodeTextInternal = (
      texts: string[],
      mode: TextEncodeMode = 'document',
      opts?: {
        perChunkTimeoutMs?: number;
        onChunkProgress?: (done: number, total: number) => void;
        checkCancelled?: () => boolean;
      }
    ): Promise<Float32Array[]> => {
      if (texts.length === 0) return Promise.resolve([]);
      return runTextSerialized(async () => {
        if (textDisposed || !textModel || opts?.checkCancelled?.()) return [];
        const maxChunk =
          activeTextBackend === 'wasm'
            ? mode === 'passage'
              ? 2
              : mode === 'query'
                ? 8
                : 4
            : 12;
        const maxLength = mode === 'query' ? 64 : mode === 'passage' ? 128 : 96;
        const chunkTimeoutMs = opts?.perChunkTimeoutMs ?? 25000;
        const runSingleBatch = async (batch: string[]): Promise<Float32Array[]> => {
          if (textDisposed || !textModel || opts?.checkCancelled?.()) return [];
          const formatted = batch.map((t) => formatGemmaText(t, mode));
          const inputs = textTokenizer(formatted, {
            padding: true,
            truncation: true,
            max_length: maxLength,
          });
          const out = (await withTimeout(
            (textModel as unknown as (inp: unknown) => Promise<Record<string, unknown>>)(inputs),
            chunkTimeoutMs,
            'EmbeddingGemma text inference'
          )) as Record<string, unknown>;
          const tensor = pickEmbeddingTensor(out);
          return tensor ? extractRowsFromTensor(tensor) : [];
        };

        if (texts.length <= maxChunk) {
          const rows = await runSingleBatch(texts);
          opts?.onChunkProgress?.(1, 1);
          return rows;
        }

        const indexChunks = buildLengthSortedChunks(texts, maxChunk);
        const results = new Array<Float32Array>(texts.length);
        for (let c = 0; c < indexChunks.length; c++) {
          if (textDisposed || !textModel || opts?.checkCancelled?.()) return [];
          const chunkIndices = indexChunks[c];
          const rows = await runSingleBatch(chunkIndices.map((idx) => texts[idx]));
          for (let j = 0; j < chunkIndices.length; j++) {
            results[chunkIndices[j]] = rows[j] ?? new Float32Array(0);
          }
          opts?.onChunkProgress?.(c + 1, indexChunks.length);
          if (c + 1 < indexChunks.length) {
            await yieldToEventLoop();
          }
        }
        return results.map((r) => r ?? new Float32Array(0));
      });
    };

    const encodeText = (
      texts: string[],
      mode: TextEncodeMode = 'document'
    ): Promise<Float32Array[]> => encodeTextInternal(texts, mode);

    // Warmup + restore/encode UI noise anchors in 'document' space and topic/geo/code/visual anchors in 'query' space
    const anchorStageBasePct = pack.visionRepoId ? 35 : 90;
    const anchorStageSpanPct = pack.visionRepoId ? 3 : 8;
    emitStage(
      'loading',
      anchorStageBasePct,
      `Step 1/${totalSteps}: Preparing text semantic anchors...`,
      activeTextBackend,
      'initializing_text'
    );
    const hasVisionStageInPack = Boolean(pack.visionRepoId);
    const queryAnchorBatch = hasVisionStageInPack
      ? [
          ...TEXT_TOPIC_ANCHOR_PROMPTS,
          ...TEXT_GEO_ANCHOR_PROMPTS,
          ...TEXT_CODE_ANCHOR_PROMPTS,
          ...VISUAL_COMPETING_DOMAIN_LABELS,
          ...VISUAL_GEO_DOMAIN_LABELS,
          ...VISUALIZABILITY_VISUAL_PROMPTS,
          ...VISUALIZABILITY_NON_VISUAL_PROMPTS,
        ]
      : [
          ...TEXT_TOPIC_ANCHOR_PROMPTS,
          ...TEXT_GEO_ANCHOR_PROMPTS,
          ...TEXT_CODE_ANCHOR_PROMPTS,
          ...VISUALIZABILITY_VISUAL_PROMPTS,
          ...VISUALIZABILITY_NON_VISUAL_PROMPTS,
        ];
    const { unique: uniqueQueryPrompts, indices: queryIndices } =
      deduplicatePrompts(queryAnchorBatch);
    const textAnchorPromptHash = computeAnchorBankHash([
      ...TEXT_NOISE_ANCHOR_PROMPTS,
      '---',
      ...uniqueQueryPrompts,
    ]);
    const textAnchorCacheKey = `text:${pack.textRepoId}:${pack.textDtype}:${activeTextBackend}:${textAnchorPromptHash}`;

    let textAnchorVectors: Float32Array[] = [];
    let uniqueQueryVecs: Float32Array[] = [];
    let textAnchorsFromCache = false;
    try {
      const cachedTextAnchors = await getModelAnchors(textAnchorCacheKey);
      const expectedTotal = TEXT_NOISE_ANCHOR_PROMPTS.length + uniqueQueryPrompts.length;
      if (
        cachedTextAnchors &&
        cachedTextAnchors.vectors.length === expectedTotal &&
        cachedTextAnchors.vectors.every((v) => isValidUnitEmbedding(v))
      ) {
        textAnchorVectors = cachedTextAnchors.vectors.slice(0, TEXT_NOISE_ANCHOR_PROMPTS.length);
        uniqueQueryVecs = cachedTextAnchors.vectors.slice(TEXT_NOISE_ANCHOR_PROMPTS.length);
        textAnchorsFromCache = true;
      }
    } catch {
      // Fall back cleanly to fresh encoding
    }

    if (!textAnchorsFromCache) {
      const perChunkTimeoutMs = activeTextBackend === 'wasm' ? 45_000 : 30_000;
      const estimatedQueryChunks = Math.max(
        1,
        Math.ceil(uniqueQueryPrompts.length / (activeTextBackend === 'wasm' ? 8 : 12))
      );
      const totalAnchorChunks = 1 + estimatedQueryChunks;

      const encodedPair = await withTimeout(
        (async () => {
          const noiseVecs = await encodeTextInternal(TEXT_NOISE_ANCHOR_PROMPTS, 'document', {
            perChunkTimeoutMs,
            checkCancelled: () => Boolean(isCancelled?.()),
            onChunkProgress: () => {
              emitStage(
                'loading',
                anchorStageBasePct + anchorStageSpanPct * (1 / totalAnchorChunks),
                `Step 1/${totalSteps}: Preparing text semantic anchors (1/${totalAnchorChunks})...`,
                activeTextBackend,
                'initializing_text'
              );
            },
          });
          if (isCancelled?.() || textDisposed) {
            return null;
          }
          const qVecs = await encodeTextInternal(uniqueQueryPrompts, 'query', {
            perChunkTimeoutMs,
            checkCancelled: () => Boolean(isCancelled?.()),
            onChunkProgress: (done, total) => {
              const overallDone = 1 + done;
              const overallTotal = 1 + total;
              emitStage(
                'loading',
                anchorStageBasePct + anchorStageSpanPct * (overallDone / overallTotal),
                `Step 1/${totalSteps}: Preparing text semantic anchors (${overallDone}/${overallTotal})...`,
                activeTextBackend,
                'initializing_text'
              );
            },
          });
          if (isCancelled?.() || textDisposed) {
            return null;
          }
          return { noiseVecs, qVecs };
        })(),
        300_000,
        'EmbeddingGemma anchor warmup'
      );

      if (!encodedPair || isCancelled?.()) {
        await disposeLocalText();
        return { cancelled: true, activeWasmThreads };
      }

      textAnchorVectors = encodedPair.noiseVecs;
      uniqueQueryVecs = encodedPair.qVecs;
      if (
        textAnchorVectors.length !== TEXT_NOISE_ANCHOR_PROMPTS.length ||
        uniqueQueryVecs.length !== uniqueQueryPrompts.length ||
        !textAnchorVectors.every((v) => isValidUnitEmbedding(v)) ||
        !uniqueQueryVecs.every((v) => isValidUnitEmbedding(v))
      ) {
        throw new Error('Text encoder warmup returned invalid or empty anchor embedding');
      }

      try {
        await putModelAnchors({
          cacheKey: textAnchorCacheKey,
          modelId: `${pack.id}:${pack.cacheVersion}:${activeTextBackend}`,
          vectors: [...textAnchorVectors, ...uniqueQueryVecs],
          updatedAt: Date.now(),
        });
      } catch {
        // Non-fatal if IndexedDB write fails
      }
    }

    const queryAnchorVecs = queryIndices.map((idx) => uniqueQueryVecs[idx] ?? new Float32Array(0));
    if (
      textAnchorVectors.length !== TEXT_NOISE_ANCHOR_PROMPTS.length ||
      queryAnchorVecs.length !== queryAnchorBatch.length ||
      queryAnchorVecs[0]?.length === 0
    ) {
      throw new Error('Text encoder warmup returned empty embedding');
    }
    const topicEnd = TEXT_TOPIC_ANCHOR_PROMPTS.length;
    const geoEnd = topicEnd + TEXT_GEO_ANCHOR_PROMPTS.length;
    const codeEnd = geoEnd + TEXT_CODE_ANCHOR_PROMPTS.length;
    const visDomEnd = hasVisionStageInPack ? codeEnd + VISUAL_COMPETING_DOMAIN_LABELS.length : codeEnd;
    const visGeoEnd = hasVisionStageInPack ? visDomEnd + VISUAL_GEO_DOMAIN_LABELS.length : visDomEnd;
    const visVisEnd = visGeoEnd + VISUALIZABILITY_VISUAL_PROMPTS.length;
    const visNonVisEnd = visVisEnd + VISUALIZABILITY_NON_VISUAL_PROMPTS.length;

    const textTopicAnchorVectors = queryAnchorVecs.slice(0, topicEnd);
    const textReferenceVectors = queryAnchorVecs.slice(0, geoEnd);
    const textCentroidVector: Float32Array | undefined = undefined;
    const textGeoAnchorVectors = queryAnchorVecs.slice(topicEnd, geoEnd);
    const textCodeAnchorVectors = queryAnchorVecs.slice(geoEnd, codeEnd);
    const visualDomainTextVectors = hasVisionStageInPack
      ? queryAnchorVecs.slice(codeEnd, visDomEnd)
      : undefined;
    const visualGeoTextVectors = hasVisionStageInPack
      ? queryAnchorVecs.slice(visDomEnd, visGeoEnd)
      : undefined;
    const minilmVisBank = buildCenteredAnchorBank(
      queryAnchorVecs.slice(visGeoEnd, visVisEnd),
      queryAnchorVecs.slice(visVisEnd, visNonVisEnd)
    );
    const visualizabilityAnchors: VisualizabilityAnchors = {
      minilmVisual: minilmVisBank.visual,
      minilmNonVisual: minilmVisBank.nonVisual,
      minilmCentroid: minilmVisBank.centroid,
    };
    const visualizabilityCache = new Map<string, KeywordVisualizabilityItem>();
    let encodeClipTextForVisualizability: ((texts: string[]) => Promise<Float32Array[]>) | null =
      null;

    const classifyKeywordsVisual = async (
      keywords: string[],
      precomputedTextVecs?: Float32Array[]
    ): Promise<KeywordVisualizabilityItem[]> => {
      if (keywords.length === 0) return [];
      const results = new Array<KeywordVisualizabilityItem>(keywords.length);
      const uncachedIndices: number[] = [];
      const uncachedKeywords: string[] = [];
      const uncachedNeedText: number[] = [];

      for (let i = 0; i < keywords.length; i++) {
        const trimmed = keywords[i].trim();
        if (!trimmed) {
          results[i] = { keyword: '', visual: false, score: 0 };
          continue;
        }
        const key = trimmed.toLocaleLowerCase();
        const cached = visualizabilityCache.get(key);
        if (cached) {
          results[i] = { ...cached, keyword: trimmed };
          continue;
        }
        uncachedIndices.push(i);
        uncachedKeywords.push(trimmed);
        if (!precomputedTextVecs || !precomputedTextVecs[i] || precomputedTextVecs[i].length === 0) {
          uncachedNeedText.push(uncachedKeywords.length - 1);
        }
      }

      if (uncachedKeywords.length === 0) return results;

      try {
        const textVecs = new Array<Float32Array | undefined>(uncachedKeywords.length);
        for (let u = 0; u < uncachedKeywords.length; u++) {
          const origIdx = uncachedIndices[u];
          if (precomputedTextVecs?.[origIdx] && precomputedTextVecs[origIdx].length > 0) {
            textVecs[u] = precomputedTextVecs[origIdx];
          }
        }
        if (uncachedNeedText.length > 0) {
          const toEncode = uncachedNeedText.map((u) => uncachedKeywords[u]);
          const encoded = await encodeText(toEncode, 'query');
          for (let j = 0; j < uncachedNeedText.length; j++) {
            textVecs[uncachedNeedText[j]] = encoded[j];
          }
        }

        const siglipVecs = new Array<Float32Array | undefined>(uncachedKeywords.length);
        if (encodeClipTextForVisualizability && visualizabilityAnchors.clipVisual) {
          try {
            const encodedSiglip = await encodeClipTextForVisualizability(uncachedKeywords);
            for (let j = 0; j < uncachedKeywords.length; j++) {
              siglipVecs[j] = encodedSiglip[j];
            }
          } catch {
            // Fall back cleanly to EmbeddingGemma-only visualizability
          }
        }

        for (let u = 0; u < uncachedKeywords.length; u++) {
          const kw = uncachedKeywords[u];
          const item = classifyKeywordVisualFromEmbeddings(
            kw,
            textVecs[u],
            siglipVecs[u],
            visualizabilityAnchors
          );
          if (visualizabilityCache.size >= MAX_PREENCODED_VISUAL_PROMPTS) {
            const oldest = visualizabilityCache.keys().next().value;
            if (oldest) visualizabilityCache.delete(oldest);
          }
          visualizabilityCache.set(kw.toLocaleLowerCase(), item);
          results[uncachedIndices[u]] = item;
        }
      } catch {
        for (let u = 0; u < uncachedKeywords.length; u++) {
          results[uncachedIndices[u]] = fallbackClassifyKeywordVisual(uncachedKeywords[u]);
        }
      }

      return results;
    };

    onDiagnostic?.('info', 'model_text_ready', `Text encoder (${pack.textRepoId}) warmed up`, {
      repo: pack.textRepoId,
      dtype: pack.textDtype,
      device: activeTextBackend,
      embeddingDim: queryAnchorVecs[0].length,
      anchorCount: TEXT_NOISE_ANCHOR_PROMPTS.length + queryAnchorBatch.length,
      uniqueAnchorCount: TEXT_NOISE_ANCHOR_PROMPTS.length + uniqueQueryPrompts.length,
      anchorsFromCache: textAnchorsFromCache,
      elapsedMs: Math.round(performance.now() - initStartedAt),
    });

    const engine: LoadedEngine = {
      pack,
      cacheModelId: `${pack.id}:${pack.cacheVersion}:${activeTextBackend}`,
      backend: activeTextBackend,
      textBackend: activeTextBackend,
      wasmThreads: activeWasmThreads,
      encodeText,
      textAnchorVectors,
      textTopicAnchorVectors,
      textReferenceVectors,
      textCentroidVector,
      textGeoAnchorVectors,
      textCodeAnchorVectors,
      visualDomainTextVectors,
      visualGeoTextVectors,
      visualizabilityAnchors,
      classifyKeywordsVisual,
      dispose: async () => {
        const disposeText = runTextSerialized(async () => {
          textDisposed = true;
          const dispText = textModel as unknown as { dispose?: () => Promise<void> };
          textModel = null;
          await dispText?.dispose?.();
        });
        await Promise.all([disposeText, disposeVision?.()]);
      },
    };

    return {
      engine,
      activeTextBackend,
      activeWasmThreads,
      visualizabilityAnchors,
      visualizabilityCache,
      setEncodeClipTextForVisualizability: (fn) => {
        encodeClipTextForVisualizability = fn;
      },
      setDisposeVision: (fn) => {
        disposeVision = fn;
      },
    };
  } catch (err) {
    await disposeLocalText();
    throw err;
  }
}
