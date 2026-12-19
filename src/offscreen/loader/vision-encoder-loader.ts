import {
  AutoImageProcessor,
  AutoTokenizer,
  RawImage,
  SiglipTextModel,
  SiglipVisionModel,
  type ImageProcessor,
  type PreTrainedModel,
  type PreTrainedTokenizer,
} from '@huggingface/transformers';
import { getModelAnchors, putModelAnchors } from '../../shared/idb';
import type { ModelPackDescriptor } from '../../shared/model-catalog';
import type { ActiveBackend, HardwareBackend, ModelPackId } from '../../shared/types';
import {
  buildCenteredAnchorBank,
  VISUALIZABILITY_NON_VISUAL_PROMPTS,
  VISUALIZABILITY_VISUAL_PROMPTS,
  type KeywordVisualizabilityItem,
  type VisualizabilityAnchors,
} from '../../shared/visualizability';
import { l2Normalize } from '../scorer';
import {
  buildSymmetricSiglipPrompts,
  combineEnsembledSiglipVectors,
  computeAnchorBankHash,
  extractRowsFromTensor,
  isClipCompatibleKeyword,
  isValidUnitEmbedding,
  MAX_PREENCODED_VISUAL_PROMPTS,
  pickEmbeddingTensor,
  SIGLIP2_PROMPT_TEMPLATES,
  VISUAL_COMPETING_DOMAIN_LABELS,
  VISUAL_GEO_DOMAIN_LABELS,
  withTimeout,
  yieldToEventLoop,
  type LoadedEngine,
  type LoaderDiagnosticCallback,
  type LoaderProgressFactory,
  type LoaderStageEmitter,
} from './anchor-prompts';
import { readCachedModelUrls } from './model-cache';
import { resolveVisionCandidates, type WebGpuCapabilities } from './webgpu-capabilities';

export interface VisionStageResult {
  cancelled?: boolean;
  activeBackend: ActiveBackend;
  visionWarning?: string;
}

export async function loadVisionEncoderStage(params: {
  packId: ModelPackId;
  pack: ModelPackDescriptor;
  backendPreference: HardwareBackend;
  webgpuCaps: WebGpuCapabilities;
  bundled: boolean;
  isCached: boolean;
  downloadIfMissing: boolean;
  onnxSessionOptions: { logSeverityLevel: 3 };
  initStartedAt: number;
  initialVisualKeywords: string[];
  activeTextBackend: ActiveBackend;
  engine: LoadedEngine;
  visualizabilityAnchors: VisualizabilityAnchors;
  visualizabilityCache: Map<string, KeywordVisualizabilityItem>;
  setEncodeClipTextForVisualizability: (
    fn: ((texts: string[]) => Promise<Float32Array[]>) | null
  ) => void;
  setDisposeVision: (fn: (() => Promise<void>) | undefined) => void;
  emitStage: LoaderStageEmitter;
  maybeProgress: LoaderProgressFactory;
  isCancelled?: () => boolean;
  onDiagnostic?: LoaderDiagnosticCallback;
}): Promise<VisionStageResult> {
  const {
    packId,
    pack,
    backendPreference,
    webgpuCaps,
    bundled,
    isCached,
    downloadIfMissing,
    onnxSessionOptions,
    initStartedAt,
    initialVisualKeywords,
    activeTextBackend,
    engine,
    visualizabilityAnchors,
    visualizabilityCache,
    setEncodeClipTextForVisualizability,
    setDisposeVision,
    emitStage,
    maybeProgress,
    isCancelled,
    onDiagnostic,
  } = params;

  const visionRepo = pack.visionRepoId!;
  const visionTextDtype = pack.visionTextDtype ?? 'q8';

  let activeBackend: ActiveBackend = activeTextBackend;
  let visionWarning: string | undefined;
  let siglipTextModel: PreTrainedModel | null = null;
  let siglipVisionModel: PreTrainedModel | null = null;

  const disposeLocalVision = async (): Promise<void> => {
    const tasks: Array<Promise<void> | undefined> = [];
    if (siglipTextModel) {
      const disp = siglipTextModel as unknown as { dispose?: () => Promise<void> };
      siglipTextModel = null;
      tasks.push(disp.dispose?.().catch(() => {}));
    }
    if (siglipVisionModel) {
      const disp = siglipVisionModel as unknown as { dispose?: () => Promise<void> };
      siglipVisionModel = null;
      tasks.push(disp.dispose?.().catch(() => {}));
    }
    if (tasks.length > 0) {
      await Promise.all(tasks);
    }
  };

  try {
    emitStage(
      isCached ? 'loading' : 'downloading',
      38,
      'Step 2/3: Multilingual visual AI (SigLIP 2)',
      activeTextBackend,
      'initializing_vision'
    );

    const siglipTokenizer = (await AutoTokenizer.from_pretrained(visionRepo, {
      ...maybeProgress(
        'Step 2/3: SigLIP 2 tokenizer',
        38,
        4,
        activeTextBackend,
        'initializing_vision'
      ),
    })) as PreTrainedTokenizer;

    siglipTextModel = (await SiglipTextModel.from_pretrained(
      visionRepo,
      {
        device: 'wasm',
        dtype: visionTextDtype as never,
        session_options: onnxSessionOptions,
        ...maybeProgress(
          'Step 2/3: Visual prompts AI',
          42,
          24,
          'wasm',
          'initializing_vision'
        ),
      }
    )) as PreTrainedModel;

    if (isCancelled?.()) {
      await disposeLocalVision();
      return { cancelled: true, activeBackend };
    }

    const runSiglipTextPrompts = async (
      prompts: string[],
      opts?: {
        perChunkTimeoutMs?: number;
        onChunkProgress?: (done: number, total: number) => void;
        checkCancelled?: () => boolean;
      }
    ): Promise<Float32Array[]> => {
      if (prompts.length === 0 || !siglipTextModel || opts?.checkCancelled?.()) return [];
      const chunkTimeoutMs = opts?.perChunkTimeoutMs ?? 30000;
      const runSlice = async (slice: string[]): Promise<Float32Array[]> => {
        if (!siglipTextModel || opts?.checkCancelled?.()) return [];
        const inputs = siglipTokenizer(
          slice.map((p) => p.trim().toLowerCase()),
          {
            padding: 'max_length',
            truncation: true,
            max_length: 64,
          }
        );
        const out = (await withTimeout(
          (siglipTextModel as unknown as (inp: unknown) => Promise<Record<string, unknown>>)(
            inputs
          ),
          chunkTimeoutMs,
          'SigLIP 2 text inference'
        )) as Record<string, unknown>;
        const tensor = pickEmbeddingTensor(out);
        return tensor ? extractRowsFromTensor(tensor) : [];
      };

      const MAX_SIGLIP_PROMPTS = 8;
      if (prompts.length <= MAX_SIGLIP_PROMPTS) {
        const rows = await runSlice(prompts);
        opts?.onChunkProgress?.(1, 1);
        return rows;
      }
      const results: Float32Array[] = [];
      const totalChunks = Math.ceil(prompts.length / MAX_SIGLIP_PROMPTS);
      for (let offset = 0, c = 0; offset < prompts.length; offset += MAX_SIGLIP_PROMPTS, c++) {
        if (!siglipTextModel || opts?.checkCancelled?.()) return [];
        const rows = await runSlice(prompts.slice(offset, offset + MAX_SIGLIP_PROMPTS));
        results.push(...rows);
        opts?.onChunkProgress?.(c + 1, totalChunks);
        if (offset + MAX_SIGLIP_PROMPTS < prompts.length) {
          await yieldToEventLoop();
        }
      }
      return results;
    };

    const encodeEnsembledSiglipLabels = async (
      labels: string[],
      opts?: {
        perChunkTimeoutMs?: number;
        onChunkProgress?: (done: number, total: number) => void;
        checkCancelled?: () => boolean;
      }
    ): Promise<Float32Array[]> => {
      if (labels.length === 0 || !siglipTextModel || opts?.checkCancelled?.()) return [];
      const out: Float32Array[] = [];
      const CHUNK = 8;
      const totalChunks = Math.ceil(labels.length / CHUNK);
      for (let i = 0, c = 0; i < labels.length; i += CHUNK, c++) {
        if (!siglipTextModel || opts?.checkCancelled?.()) return [];
        const slice = labels.slice(i, i + CHUNK);
        const ensembledPrompts = buildSymmetricSiglipPrompts(slice);
        const rawVecs = await runSiglipTextPrompts(ensembledPrompts, {
          perChunkTimeoutMs: opts?.perChunkTimeoutMs,
          checkCancelled: opts?.checkCancelled,
        });
        if (rawVecs.length === 0 && opts?.checkCancelled?.()) return [];
        out.push(
          ...combineEnsembledSiglipVectors(
            rawVecs,
            slice.length,
            SIGLIP2_PROMPT_TEMPLATES.length
          )
        );
        opts?.onChunkProgress?.(c + 1, totalChunks);
        if (i + CHUNK < labels.length) {
          await yieldToEventLoop();
        }
      }
      return out;
    };

    const uniqueInitKeywords = [
      ...new Set(
        initialVisualKeywords
          .map((k) => k.trim().toLowerCase())
          .filter((k) => Boolean(k) && isClipCompatibleKeyword(k))
      ),
    ];
    const staticSiglipLabels = [
      ...VISUAL_COMPETING_DOMAIN_LABELS,
      ...VISUAL_GEO_DOMAIN_LABELS,
    ];
    const staticSiglipVisPrompts = [
      ...VISUALIZABILITY_VISUAL_PROMPTS,
      ...VISUALIZABILITY_NON_VISUAL_PROMPTS,
    ];
    const domCount = VISUAL_COMPETING_DOMAIN_LABELS.length;
    const geoCount = VISUAL_GEO_DOMAIN_LABELS.length;
    const visProtoCount = VISUALIZABILITY_VISUAL_PROMPTS.length;
    const expectedStaticSiglipCount = domCount + geoCount + staticSiglipVisPrompts.length;
    const siglipStaticPromptHash = computeAnchorBankHash([
      ...VISUAL_COMPETING_DOMAIN_LABELS,
      '---',
      ...VISUAL_GEO_DOMAIN_LABELS,
      '---',
      ...VISUALIZABILITY_VISUAL_PROMPTS,
      '---',
      ...VISUALIZABILITY_NON_VISUAL_PROMPTS,
    ]);
    const siglipAnchorCacheKey = `siglip:${visionRepo}:${visionTextDtype}:wasm:${siglipStaticPromptHash}`;

    let visualDomainAnchorVectors: Float32Array[] = [];
    let visualGeoAnchorVectors: Float32Array[] = [];
    let siglipAnchorsFromCache = false;
    let cachedVisProtoNormed: Float32Array[] | null = null;

    try {
      const cachedSiglipAnchors = await getModelAnchors(siglipAnchorCacheKey);
      if (
        cachedSiglipAnchors &&
        cachedSiglipAnchors.vectors.length === expectedStaticSiglipCount &&
        cachedSiglipAnchors.vectors.every((v) => isValidUnitEmbedding(v))
      ) {
        visualDomainAnchorVectors = cachedSiglipAnchors.vectors.slice(0, domCount);
        visualGeoAnchorVectors = cachedSiglipAnchors.vectors.slice(domCount, domCount + geoCount);
        cachedVisProtoNormed = cachedSiglipAnchors.vectors.slice(domCount + geoCount);
        siglipAnchorsFromCache = true;
      }
    } catch {
      // Fall back cleanly to fresh encoding
    }

    emitStage(
      'loading',
      67,
      'Step 2/3: Encoding visual domains & topics...',
      'wasm',
      'initializing_vision'
    );

    if (!siglipAnchorsFromCache) {
      const staticDomainGeoVecs = await withTimeout(
        encodeEnsembledSiglipLabels(staticSiglipLabels, {
          perChunkTimeoutMs: 45_000,
          checkCancelled: () => Boolean(isCancelled?.()),
          onChunkProgress: (done, total) => {
            emitStage(
              'loading',
              67 + 2 * (done / total),
              `Step 2/3: Preparing visual anchors (${done}/${total})...`,
              'wasm',
              'initializing_vision'
            );
          },
        }),
        300_000,
        'SigLIP 2 static anchor warmup'
      );
      if (isCancelled?.()) {
        await disposeLocalVision();
        return { cancelled: true, activeBackend };
      }
      if (
        staticDomainGeoVecs.length !== domCount + geoCount ||
        !staticDomainGeoVecs.every((v) => isValidUnitEmbedding(v))
      ) {
        await (siglipTextModel as unknown as { dispose?: () => Promise<void> }).dispose?.();
        siglipTextModel = null;
        throw new Error('SigLIP 2 prompt warmup returned empty embedding');
      }
      visualDomainAnchorVectors = staticDomainGeoVecs.slice(0, domCount);
      visualGeoAnchorVectors = staticDomainGeoVecs.slice(domCount, domCount + geoCount);

      try {
        const siglipVisProtoRaw = await withTimeout(
          runSiglipTextPrompts(staticSiglipVisPrompts, {
            perChunkTimeoutMs: 45_000,
            checkCancelled: () => Boolean(isCancelled?.()),
          }),
          180_000,
          'SigLIP 2 visualizability anchors'
        );
        if (isCancelled?.()) {
          await disposeLocalVision();
          return { cancelled: true, activeBackend };
        }
        if (
          siglipVisProtoRaw.length === staticSiglipVisPrompts.length &&
          siglipVisProtoRaw[0]?.length > 0
        ) {
          cachedVisProtoNormed = siglipVisProtoRaw.map((v) => l2Normalize(v));
          try {
            await putModelAnchors({
              cacheKey: siglipAnchorCacheKey,
              modelId: `${visionRepo}:${visionTextDtype}:wasm`,
              vectors: [
                ...visualDomainAnchorVectors,
                ...visualGeoAnchorVectors,
                ...cachedVisProtoNormed,
              ],
              updatedAt: Date.now(),
            });
          } catch {
            // Non-fatal if IndexedDB write fails
          }
        }
      } catch (visProtoErr) {
        if (isCancelled?.()) {
          await disposeLocalVision();
          return { cancelled: true, activeBackend };
        }
        onDiagnostic?.(
          'warn',
          'model_visualizability_anchors_skipped',
          'SigLIP 2 visualizability anchors skipped; using EmbeddingGemma visualizability anchors',
          {
            error: visProtoErr instanceof Error ? visProtoErr : String(visProtoErr),
          }
        );
        console.info('[ytai-loader] SigLIP 2 visualizability anchors skipped:', visProtoErr);
      }
    }

    if (cachedVisProtoNormed && cachedVisProtoNormed.length === staticSiglipVisPrompts.length) {
      const siglipVisBank = buildCenteredAnchorBank(
        cachedVisProtoNormed.slice(0, visProtoCount),
        cachedVisProtoNormed.slice(visProtoCount)
      );
      visualizabilityAnchors.clipVisual = siglipVisBank.visual;
      visualizabilityAnchors.clipNonVisual = siglipVisBank.nonVisual;
      visualizabilityAnchors.clipCentroid = siglipVisBank.centroid;
      visualizabilityCache.clear();
    }

    const preEncodedVisualPrompts = new Map<string, Float32Array>();
    if (uniqueInitKeywords.length > 0) {
      const kwVecs = await withTimeout(
        encodeEnsembledSiglipLabels(uniqueInitKeywords, {
          perChunkTimeoutMs: 45_000,
          checkCancelled: () => Boolean(isCancelled?.()),
        }),
        180_000,
        'SigLIP 2 user keyword warmup'
      );
      if (isCancelled?.()) {
        await disposeLocalVision();
        return { cancelled: true, activeBackend };
      }
      for (let i = 0; i < uniqueInitKeywords.length; i++) {
        const vec = kwVecs[i];
        if (vec && vec.length > 0) {
          preEncodedVisualPrompts.set(uniqueInitKeywords[i], vec);
        }
      }
    }

    onDiagnostic?.('info', 'model_vision_text_ready', `SigLIP 2 text encoder ready`, {
      repo: visionRepo,
      dtype: visionTextDtype,
      embeddingDim: visualDomainAnchorVectors[0]?.length ?? 0,
      domainCount: domCount,
      geoDomainCount: geoCount,
      anchorsFromCache: siglipAnchorsFromCache,
      preEncodedKeywords: preEncodedVisualPrompts.size,
      elapsedMs: Math.round(performance.now() - initStartedAt),
    });

    if (isCancelled?.()) {
      await disposeLocalVision();
      return { cancelled: true, activeBackend };
    }

    emitStage(
      isCached ? 'loading' : 'downloading',
      70,
      'Step 3/3: Thumbnail & video vision AI',
      'wasm',
      'initializing_vision'
    );

    const siglipImageProcessor = (await AutoImageProcessor.from_pretrained(visionRepo, {
      ...maybeProgress(
        'Step 3/3: Image processor',
        70,
        3,
        'wasm',
        'initializing_vision'
      ),
    })) as ImageProcessor;

    const cachedUrls = bundled ? [] : await readCachedModelUrls();
    const visionCandidates = resolveVisionCandidates({
      pack,
      backendPreference,
      webgpuCaps,
      bundled,
      cachedUrls,
      downloadIfMissing,
    });

    const dummyWarmupImg = new RawImage(new Uint8ClampedArray(16 * 16 * 4), 16, 16, 4);
    const dummyInputs = await siglipImageProcessor(dummyWarmupImg);

    const visionErrors: string[] = [];
    for (const cand of visionCandidates) {
      try {
        const candidateModel = (await SiglipVisionModel.from_pretrained(visionRepo, {
          device: cand.device,
          dtype: cand.dtype as never,
          session_options: onnxSessionOptions,
          ...maybeProgress(
            `Step 3/3: Vision AI (${cand.device.toUpperCase()})`,
            73,
            23,
            cand.device,
            'initializing_vision'
          ),
        })) as PreTrainedModel;

        emitStage(
          'loading',
          96,
          `Step 3/3: Warming up Vision AI (${cand.device.toUpperCase()})...`,
          cand.device,
          'initializing_vision'
        );
        const warmupOut = (await withTimeout(
          (candidateModel as unknown as (inp: unknown) => Promise<Record<string, unknown>>)(
            dummyInputs
          ),
          30000,
          `SigLIP 2 vision warmup (${cand.device})`
        )) as Record<string, unknown>;
        const visionWarmupTensor = pickEmbeddingTensor(warmupOut);
        const visionWarmupRows = visionWarmupTensor ? extractRowsFromTensor(visionWarmupTensor) : [];
        if (!isValidUnitEmbedding(visionWarmupRows[0])) {
          await (candidateModel as unknown as { dispose?: () => Promise<void> }).dispose?.();
          throw new Error('Vision warmup returned invalid or empty embedding');
        }

        siglipVisionModel = candidateModel;
        activeBackend = cand.device;
        onDiagnostic?.('info', 'model_vision_ready', `SigLIP 2 vision encoder ready on ${cand.device} (${cand.dtype})`, {
          repo: visionRepo,
          device: cand.device,
          dtype: cand.dtype,
          elapsedMs: Math.round(performance.now() - initStartedAt),
        });
        break;
      } catch (vErr) {
        const msg = vErr instanceof Error ? vErr.message : String(vErr);
        visionErrors.push(`${cand.device}/${cand.dtype}: ${msg}`);
        onDiagnostic?.('warn', 'model_vision_candidate_failed', `SigLIP 2 vision candidate failed on ${cand.device}/${cand.dtype}`, {
          device: cand.device,
          dtype: cand.dtype,
          error: msg,
        });
        console.info(`[ytai-loader] SigLIP 2 vision candidate skipped on ${cand.device} (${cand.dtype}):`, vErr);
      }
    }

    if (!siglipVisionModel) {
      await (siglipTextModel as unknown as { dispose?: () => Promise<void> }).dispose?.();
      siglipTextModel = null;
      throw new Error(
        `Vision encoder could not initialize (${visionErrors.join('; ') || 'unknown error'}).`
      );
    }

    if (isCancelled?.()) {
      await disposeLocalVision();
      return { cancelled: true, activeBackend };
    }

    let visionOpQueue: Promise<void> = Promise.resolve();
    const runSerialized = <T>(fn: () => Promise<T>): Promise<T> => {
      const next = visionOpQueue.then(fn);
      visionOpQueue = next.then(
        () => undefined,
        () => undefined
      );
      return next;
    };

    engine.backend = activeBackend;
    engine.visualDomainAnchorVectors = visualDomainAnchorVectors;
    engine.visualGeoAnchorVectors = visualGeoAnchorVectors;
    engine.preEncodedVisualPrompts = preEncodedVisualPrompts;
    setEncodeClipTextForVisualizability((texts: string[]) =>
      runSerialized(async () => {
        const raw = await withTimeout(
          runSiglipTextPrompts(texts),
          15000,
          'SigLIP 2 visualizability keyword encode'
        );
        return raw.map((v) => l2Normalize(v));
      })
    );
    visualizabilityCache.clear();
    engine.encodeVisualPrompts = (keywords: string[]) => {
      if (keywords.length === 0) return Promise.resolve([]);
      return runSerialized(async () => {
        const normalized = keywords.map((k) => k.trim().toLowerCase());
        const missing: string[] = [];
        const missingSet = new Set<string>();
        for (const kw of normalized) {
          if (!kw || !isClipCompatibleKeyword(kw)) continue;
          if (!preEncodedVisualPrompts.has(kw) && !missingSet.has(kw)) {
            missingSet.add(kw);
            missing.push(kw);
          }
        }
        if (missing.length > 0) {
          const encoded = await withTimeout(
            encodeEnsembledSiglipLabels(missing),
            60000,
            'SigLIP 2 visual prompt encoding'
          );
          for (let i = 0; i < missing.length; i++) {
            const vec = encoded[i];
            if (vec && vec.length > 0) {
              if (preEncodedVisualPrompts.size >= MAX_PREENCODED_VISUAL_PROMPTS) {
                const oldest = preEncodedVisualPrompts.keys().next().value;
                if (oldest) preEncodedVisualPrompts.delete(oldest);
              }
              preEncodedVisualPrompts.set(missing[i], vec);
            }
          }
        }
        return normalized.map((kw) => {
          if (!kw || !isClipCompatibleKeyword(kw)) return new Float32Array(0);
          return preEncodedVisualPrompts.get(kw) ?? new Float32Array(0);
        });
      });
    };
    engine.encodeImages = (blobs: Blob[]) => {
      if (blobs.length === 0) return Promise.resolve([]);
      return runSerialized(async () => {
        if (!siglipVisionModel) return [];
        const model = siglipVisionModel;
        return withTimeout(
          (async () => {
            const images = await Promise.all(blobs.map((b) => RawImage.fromBlob(b)));
            const imageInputs = await siglipImageProcessor(
              images.length === 1 ? images[0] : images
            );
            const out = (await (
              model as unknown as (inp: unknown) => Promise<Record<string, unknown>>
            )(imageInputs)) as Record<string, unknown>;
            const tensor = pickEmbeddingTensor(out);
            return tensor ? extractRowsFromTensor(tensor) : [];
          })(),
          25000,
          'SigLIP 2 batched image encoding'
        );
      });
    };
    engine.encodeImage = async (blob: Blob) => {
      const vecs = await engine.encodeImages!([blob]);
      return vecs[0] ?? new Float32Array(0);
    };
    setDisposeVision(() =>
      runSerialized(async () => {
        const tasks: Array<Promise<void> | undefined> = [];
        if (siglipTextModel) {
          const dispT = siglipTextModel as unknown as { dispose?: () => Promise<void> };
          siglipTextModel = null;
          tasks.push(dispT.dispose?.());
        }
        if (siglipVisionModel) {
          const dispV = siglipVisionModel as unknown as { dispose?: () => Promise<void> };
          siglipVisionModel = null;
          tasks.push(dispV.dispose?.());
        }
        await Promise.all(tasks);
      })
    );
  } catch (visionErr) {
    await disposeLocalVision();
    if (isCancelled?.()) {
      return { cancelled: true, activeBackend };
    }
    visionWarning = visionErr instanceof Error ? visionErr.message : String(visionErr);
    onDiagnostic?.('warn', 'model_vision_skipped', `Vision stage skipped: ${visionWarning}`, {
      packId,
      error: visionErr instanceof Error ? visionErr : visionWarning,
    });
    console.info('[ytai-loader] Vision stage skipped; EmbeddingGemma text AI remains active:', visionErr);
  }

  return { activeBackend, visionWarning };
}
