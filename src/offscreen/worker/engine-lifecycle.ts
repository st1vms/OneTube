import { getModelPack, getPackDownloadFiles } from '../../shared/model-catalog';
import type { ModelStatus } from '../../shared/types';
import {
  clearAllPartialDownloads,
  clearPartialDownloadsForUrls,
  ModelPackDownloader,
} from '../model-downloader';
import {
  clearTransformersBrowserCache,
  detectWebGpuCapabilities,
  inspectCachedModelPacks,
  isPackBundled,
  loadInferenceEngine,
  readBuildMeta,
} from '../model-loader';
import { ensureRuleEmbeddings } from './rule-embeddings';
import {
  disposeEngineSafely,
  emit,
  purgeVideoEvaluationJobs,
  updateStatus,
  workerDiag,
  workerState,
} from './worker-state';

export async function initEngine(downloadIfMissing: boolean): Promise<void> {
  if (!workerState.loaderPaths) return;
  const loaderPaths = workerState.loaderPaths;
  const myGen = ++workerState.loadGeneration;
  const prevInit = workerState.activeInitPromise;
  if (workerState.currentSettings.aiEnabled) {
    workerState.isEngineInitializing = true;
    purgeVideoEvaluationJobs();
  }

  const run = (async () => {
    try {
      if (workerState.activeDownloader) {
        const staleDownloader = workerState.activeDownloader;
        workerState.activeDownloader = null;
        try {
          await staleDownloader.cancel();
        } catch {
          // Ignore abort errors
        }
        if (myGen !== workerState.loadGeneration) return;
      }

      if (prevInit) {
        await Promise.race([
          prevInit.catch(() => {}),
          new Promise<void>((resolve) => setTimeout(resolve, 5000)),
        ]);
        if (myGen !== workerState.loadGeneration) return;
      }

      if (!workerState.currentSettings.aiEnabled) {
        workerState.isEngineInitializing = false;
        if (workerState.engine) {
          const prevEngine = workerState.engine;
          workerState.engine = null;
          await disposeEngineSafely(prevEngine);
        }
        const inventory = await inspectCachedModelPacks({
          preferWebGpuFp16:
            workerState.currentSettings.backendPreference !== 'wasm' &&
            workerState.currentStatus.webgpuAvailable,
        });
        if (myGen !== workerState.loadGeneration) return;
        updateStatus({
          ...workerState.currentStatus,
          state: 'ready',
          modelPack: workerState.currentSettings.modelPack,
          modelId: getModelPack(workerState.currentSettings.modelPack).repoId,
          activeBackend: 'keyword-only',
          textBackend: 'keyword-only',
          visionReady: false,
          downloadProgress: 100,
          downloadFile: undefined,
          loadPhase: undefined,
          downloadDetails: undefined,
          warning: undefined,
          error: undefined,
          cachedPacks: inventory.cachedPacks,
          cacheFileCount: inventory.fileCount,
          cacheTotalBytes: inventory.totalBytes,
        });
        return;
      }

      if (workerState.engine) {
        const prevEngine = workerState.engine;
        workerState.engine = null;
        await disposeEngineSafely(prevEngine);
      }
      workerState.ruleEmbeddingsMemory.clear();

      const pack = getModelPack(workerState.currentSettings.modelPack);
      const effectiveBackendPreference = workerState.forcedWasmForWorkerSession
        ? 'wasm'
        : workerState.currentSettings.backendPreference;
      const webgpuCaps = await detectWebGpuCapabilities();
      const preferWebGpuFp16 =
        effectiveBackendPreference !== 'wasm' && webgpuCaps.available && webgpuCaps.hasF16;
      const [buildMeta, preInventory] = await Promise.all([
        readBuildMeta(loaderPaths.buildMetaUrl),
        inspectCachedModelPacks({ preferWebGpuFp16 }),
      ]);
      if (myGen !== workerState.loadGeneration) return;

      const isPackAlreadyLocal =
        isPackBundled(pack, buildMeta.bundledModels) || preInventory.cachedPacks.includes(pack.id);

      let completedDownloadDetails: ModelStatus['downloadDetails'];

      if (downloadIfMissing && !isPackAlreadyLocal) {
        const downloader = new ModelPackDownloader({
          pack,
          preferWebGpuFp16,
          concurrency: 3,
          onProgress: (details, overallPct, summary) => {
            if (myGen !== workerState.loadGeneration) return;
            updateStatus({
              ...workerState.currentStatus,
              state: details.phase === 'paused' ? 'paused' : 'downloading',
              buildMode: buildMeta.mode,
              modelPack: pack.id,
              modelId: pack.repoId,
              activeBackend: 'keyword-only',
              webgpuAvailable: webgpuCaps.available,
              visionReady: false,
              downloadProgress: overallPct,
              downloadFile: summary,
              loadPhase: details.phase,
              downloadDetails: details,
              warning: undefined,
              error: undefined,
              bundledModels: buildMeta.bundledModels,
              cachedPacks: preInventory.cachedPacks,
              cacheFileCount: preInventory.fileCount,
              cacheTotalBytes: preInventory.totalBytes,
            });
          },
          onDiagnostic: (level, event, message, data) => {
            workerDiag.log('model', level, event, message, data);
          },
        });
        workerState.activeDownloader = downloader;
        try {
          const outcome = await downloader.start();
          if (workerState.activeDownloader === downloader) {
            workerState.activeDownloader = null;
          }
          if (myGen !== workerState.loadGeneration || outcome === 'cancelled') {
            return;
          }
          if (outcome === 'paused') {
            const pausedSnap = downloader.getSnapshot();
            const pct =
              pausedSnap.totalBytes > 0
                ? Math.max(1, Math.min(99, Math.round((pausedSnap.loadedBytes / pausedSnap.totalBytes) * 100)))
                : workerState.currentStatus.downloadProgress;
            workerState.isEngineInitializing = false;
            updateStatus({
              ...workerState.currentStatus,
              state: 'paused',
              buildMode: buildMeta.mode,
              modelPack: pack.id,
              modelId: pack.repoId,
              activeBackend: 'keyword-only',
              webgpuAvailable: webgpuCaps.available,
              visionReady: false,
              downloadProgress: pct,
              downloadFile: `Download paused (${pausedSnap.completedFiles}/${pausedSnap.totalFiles} files)`,
              loadPhase: 'paused',
              downloadDetails: pausedSnap,
              warning: undefined,
              error: undefined,
              bundledModels: buildMeta.bundledModels,
            });
            return;
          }
          completedDownloadDetails = downloader.getSnapshot();
        } catch (dlErr) {
          if (workerState.activeDownloader === downloader) {
            workerState.activeDownloader = null;
          }
          if (myGen !== workerState.loadGeneration) return;
          const errMsg = dlErr instanceof Error ? dlErr.message : String(dlErr);
          workerState.isEngineInitializing = false;
          updateStatus({
            ...workerState.currentStatus,
            state: 'error',
            buildMode: buildMeta.mode,
            modelPack: pack.id,
            modelId: pack.repoId,
            activeBackend: 'keyword-only',
            webgpuAvailable: webgpuCaps.available,
            visionReady: false,
            downloadProgress: workerState.currentStatus.downloadProgress,
            downloadFile: workerState.currentStatus.downloadFile,
            loadPhase: undefined,
            downloadDetails: downloader.getSnapshot(),
            error: errMsg,
            bundledModels: buildMeta.bundledModels,
          });
          return;
        }
      }

      const activeKeywords = workerState.currentRules
        .filter((r) => r.enabled)
        .flatMap((r) => r.keywords);

      const { engine: loaded, status, retryInFreshWasmWorker } = await loadInferenceEngine({
        packId: workerState.currentSettings.modelPack,
        backendPreference: effectiveBackendPreference,
        paths: loaderPaths,
        downloadIfMissing,
        webgpuCaps,
        completedDownloadDetails,
        initialVisualKeywords: activeKeywords,
        deferReadyStatus: true,
        isCancelled: () => myGen !== workerState.loadGeneration,
        onStatus: (st) => {
          if (myGen !== workerState.loadGeneration) return;
          if (
            st.state !== 'loading' &&
            st.state !== 'downloading' &&
            st.state !== 'uninitialized' &&
            st.state !== 'deleting'
          ) {
            workerState.isEngineInitializing = false;
          }
          updateStatus(st);
        },
        onDiagnostic: (level, event, message, data) => {
          workerDiag.log('model', level, event, message, data);
        },
      });

      if (myGen !== workerState.loadGeneration) {
        await loaded?.dispose();
        return;
      }

      if (retryInFreshWasmWorker) {
        if (!workerState.forcedWasmForWorkerSession) {
          workerDiag.flush();
          self.postMessage({
            type: 'WORKER_RESPAWN_WASM',
            downloadIfMissing,
          });
          return;
        }
        workerState.isEngineInitializing = false;
        updateStatus({
          ...status,
          state: 'error',
          activeBackend: 'keyword-only',
          textBackend: 'keyword-only',
          visionReady: false,
          loadPhase: undefined,
          error: 'Unable to initialize CPU (WASM) fallback after WebGPU session failure.',
        });
        return;
      }

      workerState.engine = loaded;
      if (workerState.engine) {
        // Populate rule embeddings (including pre-encoded visual vectors) BEFORE emitting ready!
        await ensureRuleEmbeddings();
      }
      if (myGen === workerState.loadGeneration) {
        workerState.isEngineInitializing = false;
        if (status.state === 'ready') {
          workerState.previousReadyPackId = status.modelPack;
          updateStatus(status);
        }
      }
    } finally {
      if (myGen === workerState.loadGeneration) {
        workerState.isEngineInitializing = false;
      }
    }
  })().finally(() => {
    if (workerState.activeInitPromise === run) {
      workerState.activeInitPromise = null;
    }
  });
  workerState.activeInitPromise = run;
  return run;
}

export async function handleCancelModelDownload(): Promise<void> {
  const cancelGen = ++workerState.loadGeneration;
  const targetPackId = workerState.currentSettings.modelPack;
  const dl = workerState.activeDownloader;
  workerState.activeDownloader = null;
  if (dl) {
    try {
      await dl.cancel();
    } catch {
      // Ignore
    }
  }
  const webgpuCaps = await detectWebGpuCapabilities();
  const effectiveBackendPref = workerState.forcedWasmForWorkerSession
    ? 'wasm'
    : workerState.currentSettings.backendPreference;
  const preferWebGpuFp16 =
    effectiveBackendPref !== 'wasm' && webgpuCaps.available && webgpuCaps.hasF16;
  const assets = getPackDownloadFiles(getModelPack(targetPackId), { preferWebGpuFp16 });
  await clearPartialDownloadsForUrls(assets.map((a) => a.url));
  if (cancelGen !== workerState.loadGeneration) return;

  const inventory = await inspectCachedModelPacks({ preferWebGpuFp16 });
  if (cancelGen !== workerState.loadGeneration) return;

  if (
    workerState.previousReadyPackId &&
    workerState.previousReadyPackId !== targetPackId &&
    inventory.cachedPacks.includes(workerState.previousReadyPackId)
  ) {
    workerState.currentSettings = {
      ...workerState.currentSettings,
      modelPack: workerState.previousReadyPackId,
    };
    await initEngine(false);
    return;
  }
  if (inventory.cachedPacks.includes(targetPackId)) {
    await initEngine(false);
    return;
  }
  updateStatus({
    ...workerState.currentStatus,
    state: 'not_downloaded',
    activeBackend: 'keyword-only',
    visionReady: false,
    downloadProgress: 0,
    downloadFile: undefined,
    loadPhase: undefined,
    downloadDetails: undefined,
    warning: undefined,
    error: undefined,
    cachedPacks: inventory.cachedPacks,
    cacheFileCount: inventory.fileCount,
    cacheTotalBytes: inventory.totalBytes,
  });
}

export async function handleClearModelCache(requestId?: string): Promise<void> {
  // Cancel any in-flight model download/init and drain queued jobs immediately
  const clearGen = ++workerState.loadGeneration;
  workerState.globalJobGeneration++;
  workerState.jobQueue.length = 0;
  if (workerState.activeDownloader) {
    const dl = workerState.activeDownloader;
    workerState.activeDownloader = null;
    try {
      await dl.cancel();
    } catch {
      // Ignore
    }
  }
  await clearAllPartialDownloads();

  let deletedFiles = 0;
  let freedBytes = 0;
  let clearError: string | undefined;

  try {
    updateStatus({
      ...workerState.currentStatus,
      state: 'deleting',
      activeBackend: 'keyword-only',
      visionReady: false,
      downloadProgress: 8,
      downloadFile: 'Stopping active AI models...',
      warning: undefined,
      error: undefined,
    });

    if (workerState.engine) {
      const prevEngine = workerState.engine;
      workerState.engine = null;
      await disposeEngineSafely(prevEngine);
    }
    workerState.ruleEmbeddingsByCacheKey.clear();
    workerState.ruleEmbeddingsMemory.clear();
    workerState.channelEmbeddingsMemory.clear();
    workerState.watchCaptionResultsCache.clear();
    workerState.liveCaptionVecCache.clear();
    workerState.sandboxEmbedCache = null;

    updateStatus({
      ...workerState.currentStatus,
      state: 'deleting',
      activeBackend: 'keyword-only',
      visionReady: false,
      downloadProgress: 15,
      downloadFile: 'Scanning downloaded model files...',
    });

    const res = await clearTransformersBrowserCache((prog) => {
      if (clearGen !== workerState.loadGeneration) return;
      updateStatus({
        ...workerState.currentStatus,
        state: 'deleting',
        activeBackend: 'keyword-only',
        visionReady: false,
        downloadProgress: prog.progress,
        downloadFile:
          prog.totalFiles > 0
            ? `Deleting ${prog.currentFile} (${prog.deletedFiles}/${prog.totalFiles})...`
            : prog.currentFile,
        cachedPacks: [],
        cacheFileCount: Math.max(0, prog.totalFiles - prog.deletedFiles),
      });
    });
    deletedFiles = res.deletedFiles;
    freedBytes = res.freedBytes;

    workerDiag.log(
      'model',
      'info',
      'model_cache_cleared',
      `Deleted ${deletedFiles} cached model file(s) (${(freedBytes / (1024 * 1024)).toFixed(1)} MB freed)`,
      { deletedFiles, freedBytes }
    );

    if (clearGen === workerState.loadGeneration) {
      if (workerState.loaderPaths) {
        await initEngine(false);
      } else {
        updateStatus({
          ...workerState.currentStatus,
          state: 'not_downloaded',
          activeBackend: 'keyword-only',
          visionReady: false,
          downloadProgress: 0,
          downloadFile: undefined,
          loadPhase: undefined,
          downloadDetails: undefined,
          warning: undefined,
          error: undefined,
          cachedPacks: [],
          cacheFileCount: 0,
          cacheTotalBytes: 0,
        });
      }
    }
  } catch (err) {
    clearError = err instanceof Error ? err.message : String(err);
    workerDiag.log('model', 'error', 'model_cache_clear_error', clearError, {
      error: err instanceof Error ? err : clearError,
    });
    if (clearGen === workerState.loadGeneration) {
      updateStatus({
        ...workerState.currentStatus,
        state: 'error',
        activeBackend: 'keyword-only',
        visionReady: false,
        downloadProgress: 0,
        downloadFile: undefined,
        loadPhase: undefined,
        downloadDetails: undefined,
        error: `Failed to delete models: ${clearError}`,
      });
    }
  } finally {
    emit({
      type: 'MODEL_CACHE_CLEARED',
      requestId,
      deletedFiles,
      freedBytes,
      error: clearError,
    });
  }
}
