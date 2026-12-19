import {
  mapPass1WorkerPriority,
  mapPass2SecondaryWorkerPriority,
} from '../shared/eval-priority';
import { clearEmbeddingCache } from '../shared/idb';
import { getModelPack } from '../shared/model-catalog';
import { computeRuleSetHash } from '../shared/storage';
import type { ModelPackId } from '../shared/types';
import { fallbackClassifyKeywordsVisual } from '../shared/visualizability';
import {
  handleCancelModelDownload,
  handleClearModelCache,
  initEngine,
} from './worker/engine-lifecycle';
import { enqueueJob } from './worker/job-queue';
import {
  clearSettledMatchesForTab,
  emit,
  isVideoEvalBlockedByModelLoad,
  purgeVideoEvaluationJobs,
  updateStatus,
  workerDiag,
  workerState,
  type WorkerInbound,
} from './worker/worker-state';

self.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason;
  const msg = reason instanceof Error ? reason.message : String(reason ?? 'Unknown worker error');
  workerDiag.log('lifecycle', 'error', 'worker_unhandled_rejection', msg, {
    error: reason instanceof Error ? reason : msg,
    modelState: workerState.currentStatus.state,
  });
  workerDiag.flush();
  console.error('[ytai-worker] Unhandled rejection:', reason);
  if (
    workerState.currentStatus.state === 'downloading' ||
    workerState.currentStatus.state === 'loading'
  ) {
    updateStatus({
      ...workerState.currentStatus,
      state: 'error',
      activeBackend: workerState.engine ? workerState.engine.backend : 'keyword-only',
      error: msg,
    });
  }
});

self.onmessage = (event: MessageEvent<WorkerInbound>) => {
  // Dedicated Worker parent messages carry an empty origin ('') per HTML spec;
  // reject any message explicitly originating from a foreign origin.
  if (event.origin && event.origin !== self.location.origin) {
    return;
  }
  const msg = event.data;

  switch (msg.type) {
    case 'WORKER_BOOT': {
      workerState.loaderPaths = msg.paths;
      workerState.forcedWasmForWorkerSession = Boolean(msg.forceWasmBackend);
      workerDiag.log('lifecycle', 'info', 'worker_boot', 'Inference worker booted', {
        silent: Boolean(msg.silent),
        forcedWasmBackend: workerState.forcedWasmForWorkerSession,
      });
      if (!msg.silent) {
        emit({ type: 'OFFSCREEN_READY' });
      }
      break;
    }

    case 'INIT_ENGINE': {
      const sameModelConfig =
        msg.settings.modelPack === workerState.currentSettings.modelPack &&
        msg.settings.backendPreference === workerState.currentSettings.backendPreference &&
        msg.settings.aiEnabled === workerState.currentSettings.aiEnabled;
      workerState.currentSettings = msg.settings;
      workerDiag.setEnabled(workerState.currentSettings.diagnosticLoggingEnabled ?? true);
      workerState.currentRules = msg.rules;
      const nextRuleSetHash = computeRuleSetHash(msg.rules);
      if (nextRuleSetHash !== workerState.currentRuleSetHash) {
        workerState.settledRuleIdsByCard.clear();
      }
      workerState.currentRuleSetHash = nextRuleSetHash;

      // Never cancel an in-flight download/load or tear down a ready engine when the MV3
      // service worker wakes up and reconnects to the offscreen document.
      const alreadyActiveOrLoading =
        sameModelConfig &&
        workerState.currentStatus.modelPack === workerState.currentSettings.modelPack &&
        (workerState.currentStatus.state === 'downloading' ||
          workerState.currentStatus.state === 'paused' ||
          workerState.currentStatus.state === 'loading' ||
          (workerState.currentStatus.state === 'ready' &&
            (workerState.engine !== null || !workerState.currentSettings.aiEnabled)));

      if (alreadyActiveOrLoading && !msg.downloadIfMissing) {
        emit({ type: 'MODEL_STATUS', status: workerState.currentStatus, reconnected: true });
        break;
      }
      if (msg.settings.aiEnabled) {
        workerState.isEngineInitializing = true;
        purgeVideoEvaluationJobs();
      }
      void initEngine(msg.downloadIfMissing);
      break;
    }

    case 'UPDATE_RULES': {
      workerState.currentRules = msg.rules;
      workerState.currentRuleSetHash = msg.ruleSetHash || computeRuleSetHash(msg.rules);
      workerState.settledRuleIdsByCard.clear();
      // Drop queued jobs belonging to the previous ruleSetHash or pre-update watch checks
      for (let i = workerState.jobQueue.length - 1; i >= 0; i--) {
        const queued = workerState.jobQueue[i].message;
        if (
          ((queued.type === 'EVALUATE_VIDEO_JOB' ||
            queued.type === 'EVALUATE_VIDEO_VISUAL_JOB' ||
            queued.type === 'EVALUATE_VIDEO_CAPTIONS_JOB') &&
            queued.ruleSetHash !== workerState.currentRuleSetHash) ||
          queued.type === 'EVALUATE_FRAME_JOB' ||
          queued.type === 'EVALUATE_CAPTIONS_JOB' ||
          queued.type === 'WATCH_CAPTION_SEMANTIC_CHUNK' ||
          queued.type === 'EVALUATE_LIVE_CAPTION_JOB'
        ) {
          workerState.jobQueue.splice(i, 1);
        }
      }
      break;
    }

    case 'UPDATE_SETTINGS': {
      const packChanged = msg.settings.modelPack !== workerState.currentSettings.modelPack;
      const backendChanged =
        msg.settings.backendPreference !== workerState.currentSettings.backendPreference;
      const aiToggled = msg.settings.aiEnabled !== workerState.currentSettings.aiEnabled;
      workerState.currentSettings = msg.settings;
      workerDiag.setEnabled(workerState.currentSettings.diagnosticLoggingEnabled ?? true);
      if (packChanged || backendChanged || aiToggled) {
        if (workerState.currentSettings.aiEnabled) {
          workerState.isEngineInitializing = true;
          purgeVideoEvaluationJobs();
          const pack = getModelPack(workerState.currentSettings.modelPack);
          updateStatus({
            ...workerState.currentStatus,
            state: 'loading',
            modelPack: workerState.currentSettings.modelPack,
            modelId: pack.repoId,
            activeBackend: 'keyword-only',
            visionReady: false,
            downloadProgress: 2,
            downloadFile: backendChanged
              ? 'Switching hardware backend & reloading Smart AI...'
              : 'Reloading Smart AI...',
            loadPhase: 'initializing_text',
            downloadDetails: undefined,
            warning: undefined,
            error: undefined,
          });
        }
        void initEngine(false);
      }
      break;
    }

    case 'DOWNLOAD_MODEL_PACK': {
      workerState.currentSettings = {
        ...workerState.currentSettings,
        modelPack: msg.modelPack as ModelPackId,
        aiEnabled: true,
      };
      workerState.isEngineInitializing = true;
      purgeVideoEvaluationJobs();
      void initEngine(true);
      break;
    }

    case 'PAUSE_MODEL_DOWNLOAD': {
      if (workerState.activeDownloader) {
        workerState.activeDownloader.pause();
      }
      break;
    }

    case 'RESUME_MODEL_DOWNLOAD': {
      const targetPack = (msg.modelPack ?? workerState.currentSettings.modelPack) as ModelPackId;
      workerState.currentSettings = {
        ...workerState.currentSettings,
        modelPack: targetPack,
        aiEnabled: true,
      };
      workerState.isEngineInitializing = true;
      purgeVideoEvaluationJobs();
      workerDiag.log('model', 'info', 'model_download_resumed', `Resuming download for "${targetPack}"`, {
        packId: targetPack,
      });
      void initEngine(true);
      break;
    }

    case 'CANCEL_MODEL_DOWNLOAD': {
      void handleCancelModelDownload();
      break;
    }

    case 'CLEAR_MODEL_CACHE': {
      void handleClearModelCache(msg.requestId);
      break;
    }

    case 'CLEAR_EMBEDDING_CACHE': {
      workerState.ruleEmbeddingsByCacheKey.clear();
      workerState.ruleEmbeddingsMemory.clear();
      workerState.channelEmbeddingsMemory.clear();
      workerState.watchCaptionResultsCache.clear();
      workerState.liveCaptionVecCache.clear();
      workerState.sandboxEmbedCache = null;
      void clearEmbeddingCache();
      break;
    }

    case 'GET_STATUS': {
      emit({ type: 'MODEL_STATUS', status: workerState.currentStatus });
      break;
    }

    case 'WORKER_PING': {
      emit({
        type: 'WORKER_PONG',
        pingId: msg.pingId,
        queueDepth: workerState.jobQueue.length,
        processingQueue: workerState.processingQueue,
        completedJobsCount: workerState.completedJobsCount,
        progressCounter: workerState.completedJobsCount + workerState.inferenceProgressCounter,
        modelState: workerState.currentStatus.state,
      });
      break;
    }

    case 'CANCEL_ALL_VIDEO_JOBS': {
      purgeVideoEvaluationJobs();
      break;
    }

    case 'CANCEL_TAB_JOBS': {
      workerState.tabJobGeneration.set(
        msg.tabId,
        (workerState.tabJobGeneration.get(msg.tabId) ?? 0) + 1
      );
      clearSettledMatchesForTab(msg.tabId);
      for (let i = workerState.jobQueue.length - 1; i >= 0; i--) {
        if (workerState.jobQueue[i].tabId === msg.tabId) {
          workerState.jobQueue.splice(i, 1);
        }
      }
      break;
    }

    case 'EVALUATE_VIDEO_JOB': {
      if (isVideoEvalBlockedByModelLoad()) break;
      enqueueJob({
        priority: msg.workerPriority ?? mapPass1WorkerPriority(msg.video.priority),
        tabId: msg.tabId,
        enqueuedAt: Date.now(),
        enqueueSeq: workerState.nextWorkerEnqueueSeq++,
        scanGen: msg.video.scanGen,
        visualOrder: msg.video.visualOrder,
        message: msg,
      });
      break;
    }

    case 'EVALUATE_VIDEO_VISUAL_JOB': {
      if (isVideoEvalBlockedByModelLoad()) break;
      const visualPriority =
        msg.workerPriority ?? mapPass2SecondaryWorkerPriority(msg.video.priority, false);
      enqueueJob({
        priority: visualPriority,
        tabId: msg.tabId,
        enqueuedAt: Date.now(),
        enqueueSeq: workerState.nextWorkerEnqueueSeq++,
        scanGen: msg.video.scanGen,
        visualOrder: msg.video.visualOrder,
        message: msg,
      });
      break;
    }

    case 'EVALUATE_VIDEO_CAPTIONS_JOB': {
      if (isVideoEvalBlockedByModelLoad()) break;
      const captionPriority =
        msg.workerPriority ?? mapPass2SecondaryWorkerPriority(msg.video.priority, false);
      enqueueJob({
        priority: captionPriority,
        tabId: msg.tabId,
        enqueuedAt: Date.now(),
        enqueueSeq: workerState.nextWorkerEnqueueSeq++,
        scanGen: msg.video.scanGen,
        visualOrder: msg.video.visualOrder,
        message: msg,
      });
      break;
    }

    case 'EVALUATE_CAPTIONS_JOB': {
      if (isVideoEvalBlockedByModelLoad()) break;
      enqueueJob({
        priority: 1,
        tabId: msg.tabId,
        enqueuedAt: Date.now(),
        message: msg,
      });
      break;
    }

    case 'EVALUATE_LIVE_CAPTION_JOB': {
      if (isVideoEvalBlockedByModelLoad()) break;
      enqueueJob({
        priority: 1,
        tabId: msg.tabId,
        enqueuedAt: Date.now(),
        message: msg,
      });
      break;
    }

    case 'EVALUATE_FRAME_JOB': {
      if (isVideoEvalBlockedByModelLoad()) break;
      enqueueJob({
        priority: 1,
        tabId: msg.tabId,
        enqueuedAt: Date.now(),
        message: msg,
      });
      break;
    }

    case 'TEST_RULE_PREVIEW': {
      // Highest priority (-100) so Live Rule Sandbox runs immediately ahead of background
      // YouTube feed/thumbnail jobs while remaining serialized with ONNX Runtime inference!
      const sandboxGen = ++workerState.latestSandboxGen;
      for (let i = workerState.jobQueue.length - 1; i >= 0; i--) {
        const existing = workerState.jobQueue[i];
        if (existing.message.type === 'TEST_RULE_PREVIEW') {
          const staleReqId = existing.message.requestId;
          const staleMeta = existing.message.videoMeta;
          workerState.jobQueue.splice(i, 1);
          emit({
            type: 'TEST_RULE_RESULT',
            requestId: staleReqId,
            match: null,
            textScore: 0,
            titleScore: null,
            channelScore: null,
            categoryScore: null,
            descriptionScore: null,
            imageScore: null,
            captionsScore: null,
            videoMeta: staleMeta,
            superseded: true,
            inferenceMs: 0,
          });
        }
      }
      enqueueJob({
        priority: -100,
        tabId: -1,
        enqueuedAt: Date.now(),
        sandboxGen,
        message: msg,
      });
      break;
    }

    case 'CLASSIFY_KEYWORDS_VISUAL': {
      const { requestId, keywords } = msg;
      void (async () => {
        const cleaned = keywords.map((k) => k.trim()).filter(Boolean);
        if (cleaned.length === 0) {
          emit({
            type: 'KEYWORDS_VISUAL_CLASSIFIED',
            requestId,
            anyVisual: true,
            perKeyword: [],
            source: 'fallback',
          });
          return;
        }
        if (
          workerState.engine &&
          workerState.currentSettings.aiEnabled &&
          workerState.engine.classifyKeywordsVisual
        ) {
          try {
            const perKeyword = await workerState.engine.classifyKeywordsVisual(cleaned);
            emit({
              type: 'KEYWORDS_VISUAL_CLASSIFIED',
              requestId,
              anyVisual: perKeyword.some((item) => item.visual),
              perKeyword,
              source: 'model',
            });
            return;
          } catch {
            // Fall through to deterministic fallback
          }
        }
        const fb = fallbackClassifyKeywordsVisual(cleaned);
        emit({
          type: 'KEYWORDS_VISUAL_CLASSIFIED',
          requestId,
          anyVisual: fb.anyVisual,
          perKeyword: fb.perKeyword,
          source: fb.source,
        });
      })();
      break;
    }
  }
};
