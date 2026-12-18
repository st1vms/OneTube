import { env } from '@huggingface/transformers';
import { getModelPack } from '../shared/model-catalog';
import type {
  ActiveBackend,
  DiagnosticLevel,
  HardwareBackend,
  ModelDownloadDetails,
  ModelDownloadPhase,
  ModelPackId,
  ModelStatus,
} from '../shared/types';
import { inspectResumablePackProgress } from './model-downloader';
import {
  buildLengthSortedChunks,
  computeAnchorBankHash,
  deduplicatePrompts,
  isClipCompatibleKeyword,
  isValidUnitEmbedding,
  resolveWasmThreadCount,
  type LoadedEngine,
  type LoaderPaths,
  type LoaderProgressFactory,
  type LoaderStageEmitter,
  type TextEncodeMode,
} from './loader/anchor-prompts';
import {
  clearTransformersBrowserCache,
  inspectCachedModelPacks,
  isPackBundled,
  isPackCachedInBrowser,
  readBuildMeta,
  type CacheDeleteProgress,
  type CachedModelInventory,
} from './loader/model-cache';
import { loadTextEncoderStage } from './loader/text-encoder-loader';
import { loadVisionEncoderStage } from './loader/vision-encoder-loader';
import {
  detectWebGpuAvailable,
  detectWebGpuCapabilities,
  isPoisonedWebGpuSessionError,
  resolveVisionCandidates,
  TEXT_Q4_WASM_PARITY_REFS,
  TEXT_WEBGPU_PARITY_PROBES,
  verifyTextEmbeddingParity,
  type TextParityCheckResult,
  type TextParityProbeKey,
  type WebGpuCapabilities,
} from './loader/webgpu-capabilities';

export {
  buildLengthSortedChunks,
  clearTransformersBrowserCache,
  computeAnchorBankHash,
  deduplicatePrompts,
  detectWebGpuAvailable,
  detectWebGpuCapabilities,
  inspectCachedModelPacks,
  isClipCompatibleKeyword,
  isPackBundled,
  isPackCachedInBrowser,
  isPoisonedWebGpuSessionError,
  isValidUnitEmbedding,
  readBuildMeta,
  resolveVisionCandidates,
  resolveWasmThreadCount,
  TEXT_Q4_WASM_PARITY_REFS,
  TEXT_WEBGPU_PARITY_PROBES,
  verifyTextEmbeddingParity,
  type CacheDeleteProgress,
  type CachedModelInventory,
  type LoadedEngine,
  type LoaderPaths,
  type TextEncodeMode,
  type TextParityCheckResult,
  type TextParityProbeKey,
  type WebGpuCapabilities,
};

export async function loadInferenceEngine(options: {
  packId: ModelPackId;
  backendPreference: HardwareBackend;
  paths: LoaderPaths;
  downloadIfMissing: boolean;
  webgpuCaps?: WebGpuCapabilities;
  completedDownloadDetails?: ModelDownloadDetails;
  initialVisualKeywords?: string[];
  deferReadyStatus?: boolean;
  isCancelled?: () => boolean;
  onTextEngineReady?: (engine: LoadedEngine) => void;
  onStatus: (status: ModelStatus) => void;
  onDiagnostic?: (
    level: DiagnosticLevel,
    event: string,
    message: string,
    data?: Record<string, unknown>
  ) => void;
}): Promise<{
  engine: LoadedEngine | null;
  status: ModelStatus;
  retryInFreshWasmWorker?: boolean;
}> {
  const {
    packId,
    backendPreference,
    paths,
    downloadIfMissing,
    webgpuCaps: providedWebgpuCaps,
    completedDownloadDetails,
    initialVisualKeywords = [],
    deferReadyStatus = false,
    isCancelled,
    onTextEngineReady,
    onStatus,
    onDiagnostic,
  } = options;

  const initStartedAt = performance.now();
  const pack = getModelPack(packId);
  const meta = await readBuildMeta(paths.buildMetaUrl);
  const webgpuCaps = providedWebgpuCaps ?? (await detectWebGpuCapabilities());
  const webgpuAvailable = webgpuCaps.available;
  const preferWebGpuFp16 = backendPreference !== 'wasm' && webgpuCaps.available && webgpuCaps.hasF16;
  const bundled = isPackBundled(pack, meta.bundledModels);
  const initialInventory = await inspectCachedModelPacks({ preferWebGpuFp16 });
  const isCached = bundled || initialInventory.cachedPacks.includes(pack.id);

  // Use multi-threaded WASM SIMD when COOP/COEP cross-origin isolation is active
  // (unlocked via manifest.json); fall back safely to 1 thread when unavailable.
  const isolated = typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated;
  let activeWasmThreads = resolveWasmThreadCount(
    isolated,
    typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : undefined
  );
  const onnxBackend = env.backends?.onnx as
    | {
        logLevel?: 'verbose' | 'info' | 'warning' | 'error' | 'fatal';
        wasm?: { wasmPaths?: unknown; numThreads?: number; proxy?: boolean };
        webgpu?: { powerPreference?: string };
      }
    | undefined;
  if (onnxBackend) {
    // Suppress benign ORT C++ node-assignment warnings (stderr triggers Chrome's Errors badge).
    onnxBackend.logLevel = 'error';
    if (onnxBackend.wasm) {
      onnxBackend.wasm.wasmPaths = paths.ortUrl;
      onnxBackend.wasm.numThreads = activeWasmThreads;
      onnxBackend.wasm.proxy = false;
    }
    if (onnxBackend.webgpu) {
      // Clear Transformers.js's default powerPreference so Windows Chrome does not warn on requestAdapter().
      onnxBackend.webgpu.powerPreference = undefined;
    }
  }
  const onnxSessionOptions = { logSeverityLevel: 3 as const };
  env.useBrowserCache = !bundled;

  if (bundled) {
    env.allowLocalModels = true;
    env.allowRemoteModels = false;
    env.localModelPath = paths.modelsUrl;
  } else {
    env.allowLocalModels = false;
    env.allowRemoteModels = true;
  }

  onDiagnostic?.('info', 'model_init_start', `Starting engine init for pack "${packId}"`, {
    packId,
    backendPreference,
    downloadIfMissing,
    buildMode: meta.mode,
    bundled,
    isCached,
    webgpuAvailable,
    webgpuHasF16: webgpuCaps.hasF16,
    crossOriginIsolated: isolated,
    wasmNumThreads: activeWasmThreads,
    initialKeywordCount: initialVisualKeywords.length,
  });

  const baseStatus: ModelStatus = {
    state: 'uninitialized',
    buildMode: meta.mode,
    modelPack: packId,
    modelId: pack.repoId,
    activeBackend: 'keyword-only',
    webgpuAvailable,
    visionReady: false,
    downloadProgress: isCached ? 100 : 0,
    bundledModels: meta.bundledModels,
    cachedPacks: initialInventory.cachedPacks,
    cacheFileCount: initialInventory.fileCount,
    cacheTotalBytes: initialInventory.totalBytes,
  };

  if (!isCached && !downloadIfMissing) {
    const resumable = await inspectResumablePackProgress(pack, { preferWebGpuFp16 });
    if (resumable) {
      const pct =
        resumable.totalBytes > 0
          ? Math.max(1, Math.min(99, Math.round((resumable.loadedBytes / resumable.totalBytes) * 100)))
          : 0;
      const status: ModelStatus = {
        ...baseStatus,
        state: 'paused',
        downloadProgress: pct,
        downloadFile: `Download paused (${resumable.completedFiles}/${resumable.totalFiles} files)`,
        loadPhase: 'paused',
        downloadDetails: resumable,
      };
      onDiagnostic?.('info', 'model_download_resumable', `Found paused download for "${packId}" (${pct}%)`, {
        packId,
        loadedBytes: resumable.loadedBytes,
        totalBytes: resumable.totalBytes,
      });
      onStatus(status);
      return { engine: null, status };
    }
    const status: ModelStatus = {
      ...baseStatus,
      state: 'not_downloaded',
    };
    onDiagnostic?.('info', 'model_not_downloaded', `Pack "${packId}" is not cached locally yet`, {
      packId,
      bundled,
    });
    onStatus(status);
    return { engine: null, status };
  }

  let highestProgress = 1;
  const seenDownloadStart = new Set<string>();
  const seenDownloadDone = new Set<string>();
  const emitStage: LoaderStageEmitter = (
    state,
    pct,
    fileLabel,
    backend = 'wasm',
    phase = 'initializing_text'
  ) => {
    if (isCancelled?.()) return;
    highestProgress = Math.max(highestProgress, Math.min(99, Math.round(pct)));
    const resolvedPhase: ModelDownloadPhase = state === 'downloading' ? 'downloading' : phase;
    const downloadDetails: ModelDownloadDetails | undefined = completedDownloadDetails
      ? {
          ...completedDownloadDetails,
          phase: resolvedPhase,
          speedBytesPerSec: 0,
          etaSeconds: null,
          activeConnections: 0,
          canPause: false,
          canResume: false,
          canCancel: state === 'loading' || state === 'downloading',
        }
      : undefined;
    onStatus({
      ...baseStatus,
      state,
      activeBackend: backend,
      downloadProgress: highestProgress,
      downloadFile: fileLabel,
      loadPhase: resolvedPhase,
      downloadDetails,
    });
  };

  const makeProgress =
    (
      stageLabel: string,
      basePct: number,
      spanPct: number,
      backend: ActiveBackend,
      phase: ModelDownloadPhase
    ) =>
    (info: { status?: string; progress?: number; file?: string; loaded?: number; total?: number }) => {
      if (isCancelled?.()) return;
      if (info.file) {
        const fileKey = `${stageLabel}:${info.file}`;
        if ((info.status === 'initiate' || info.status === 'download') && !seenDownloadStart.has(fileKey)) {
          seenDownloadStart.add(fileKey);
          onDiagnostic?.('debug', 'model_file_fetch', `Fetching ${info.file}`, {
            stage: stageLabel,
            file: info.file,
            totalBytes: info.total ?? null,
          });
        } else if ((info.status === 'done' || info.progress === 100) && !seenDownloadDone.has(fileKey)) {
          seenDownloadDone.add(fileKey);
          onDiagnostic?.('info', 'model_file_ready', `Ready: ${info.file}`, {
            stage: stageLabel,
            file: info.file,
            loadedBytes: info.loaded ?? info.total ?? null,
          });
        }
      }
      if (typeof info.progress === 'number') {
        const isOnnx = Boolean(info.file?.endsWith('.onnx') || info.file?.endsWith('.onnx_data'));
        const weightedPct = isOnnx
          ? basePct + spanPct * (0.15 + 0.85 * (info.progress / 100))
          : basePct + spanPct * 0.15 * (info.progress / 100);
        const state: 'downloading' | 'loading' =
          isCached || (isOnnx && info.progress >= 100) ? 'loading' : 'downloading';
        emitStage(
          state,
          weightedPct,
          `${stageLabel}${info.file ? ` (${info.file})` : ''}`,
          backend,
          phase
        );
      }
    };

  const maybeProgress: LoaderProgressFactory = (
    stageLabel,
    basePct,
    spanPct,
    backend,
    phase
  ) =>
    bundled
      ? {}
      : {
          progress_callback: makeProgress(stageLabel, basePct, spanPct, backend, phase),
        };

  let createdEngine: LoadedEngine | null = null;
  const disposeCreatedEngine = async (): Promise<void> => {
    if (createdEngine) {
      const eng = createdEngine;
      createdEngine = null;
      await eng.dispose().catch(() => {});
    }
  };

  try {
    const totalSteps = pack.visionRepoId ? 3 : 1;
    const textStage = await loadTextEncoderStage({
      packId,
      pack,
      backendPreference,
      webgpuCaps,
      isCached,
      initialWasmThreads: activeWasmThreads,
      onnxSessionOptions,
      initStartedAt,
      totalSteps,
      emitStage,
      maybeProgress,
      isCancelled,
      onDiagnostic,
    });
    activeWasmThreads = textStage.activeWasmThreads;

    if (textStage.poisonedWasmInit) {
      return {
        engine: null,
        status: {
          ...baseStatus,
          state: 'loading',
          activeBackend: 'keyword-only',
          textBackend: 'keyword-only',
          visionReady: false,
          downloadProgress: 10,
          downloadFile: 'Switching to CPU (WASM) fallback...',
          loadPhase: 'initializing_text',
        },
        retryInFreshWasmWorker: true,
      };
    }

    if (textStage.cancelled || !textStage.engine || !textStage.activeTextBackend) {
      return { engine: null, status: baseStatus };
    }

    const engine = textStage.engine;
    createdEngine = engine;
    const activeTextBackend = textStage.activeTextBackend;

    // Immediately make text semantic search live so YouTube tabs start matching in seconds!
    onTextEngineReady?.(engine);

    if (!pack.visionRepoId) {
      if (deferReadyStatus) {
        emitStage('loading', 98, 'Finalizing topic rules...', activeTextBackend, 'warming_up');
      }
      const readyStatus: ModelStatus = {
        ...baseStatus,
        state: 'ready',
        activeBackend: activeTextBackend,
        textBackend: activeTextBackend,
        wasmThreads: activeWasmThreads,
        visionReady: false,
        downloadProgress: 100,
        loadPhase: undefined,
        downloadDetails: undefined,
      };
      if (!deferReadyStatus) onStatus(readyStatus);
      return { engine, status: readyStatus };
    }

    const visionStage = await loadVisionEncoderStage({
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
      visualizabilityAnchors: textStage.visualizabilityAnchors!,
      visualizabilityCache: textStage.visualizabilityCache!,
      setEncodeClipTextForVisualizability: textStage.setEncodeClipTextForVisualizability!,
      setDisposeVision: textStage.setDisposeVision!,
      emitStage,
      maybeProgress,
      isCancelled,
      onDiagnostic,
    });

    if (visionStage.cancelled || isCancelled?.()) {
      await disposeCreatedEngine();
      return { engine: null, status: baseStatus };
    }

    if (deferReadyStatus) {
      emitStage('loading', 98, 'Finalizing topic rules...', visionStage.activeBackend, 'warming_up');
    }
    const finalInventory = await inspectCachedModelPacks({ preferWebGpuFp16 });
    const readyStatus: ModelStatus = {
      ...baseStatus,
      state: 'ready',
      activeBackend: visionStage.activeBackend,
      textBackend: activeTextBackend,
      wasmThreads: activeWasmThreads,
      visionReady: Boolean(engine.encodeImage),
      warning: visionStage.visionWarning,
      downloadProgress: 100,
      loadPhase: undefined,
      downloadDetails: undefined,
      cachedPacks: finalInventory.cachedPacks,
      cacheFileCount: finalInventory.fileCount,
      cacheTotalBytes: finalInventory.totalBytes,
    };
    onDiagnostic?.('info', 'model_init_ready', `Engine ready (${visionStage.activeBackend}, vision=${Boolean(engine.encodeImage)})`, {
      packId,
      activeBackend: visionStage.activeBackend,
      textBackend: activeTextBackend,
      wasmThreads: activeWasmThreads,
      visionReady: Boolean(engine.encodeImage),
      warning: visionStage.visionWarning,
      totalMs: Math.round(performance.now() - initStartedAt),
    });
    if (!deferReadyStatus) onStatus(readyStatus);
    return { engine, status: readyStatus };
  } catch (err) {
    await disposeCreatedEngine();
    console.warn(`[ytai-loader] Failed initializing ${pack.id}:`, err);
    const errMsg = err instanceof Error ? err.message : String(err);
    onDiagnostic?.('error', 'model_init_error', `Engine init failed for ${pack.id}: ${errMsg}`, {
      packId,
      error: err instanceof Error ? err : errMsg,
      totalMs: Math.round(performance.now() - initStartedAt),
    });
    const errInventory = await inspectCachedModelPacks({ preferWebGpuFp16 });
    const errStatus: ModelStatus = {
      ...baseStatus,
      state: 'error',
      activeBackend: 'keyword-only',
      textBackend: 'keyword-only',
      visionReady: false,
      loadPhase: undefined,
      downloadDetails: undefined,
      error: errMsg,
      cachedPacks: errInventory.cachedPacks,
      cacheFileCount: errInventory.fileCount,
      cacheTotalBytes: errInventory.totalBytes,
    };
    onStatus(errStatus);
    return { engine: null, status: errStatus };
  }
}
