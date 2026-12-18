import type { OffscreenToSwMessage, SwToOffscreenMessage } from '../../shared/messages';
import { decideWorkerPongStall, WORKER_PING_RETRY_DELAY_MS } from '../offscreen-liveness';
import {
  applyModelStatusUpdate,
  bootOffscreen,
  clearOffscreenRecoveryTimer,
  clearWorkerLivenessTimers,
  flushOffscreenQueue,
  noteWorkerActivity,
  recoverStalledOffscreen,
  scheduleWorkerLivenessCheck,
} from './sw-offscreen-bridge';
import { drainPass2CaptionQueue, drainPass2VisualQueue } from './sw-pass2-workers';
import { broadcastToAllTabs, sendToTab } from './sw-ports';
import {
  clearAllPass2Queue,
  clearAllSwCardProgress,
  clearPendingRuleTest,
  getEffectiveActiveRules,
  getOrCreateTabStats,
  isEvaluationPausedForModelLoad,
  makeSwCardKey,
  MAX_SETTLED_CARD_TRACK,
  recordSwCardResult,
  removeCardFromPass2CaptionQueue,
  removeCardFromPass2VisualQueue,
  resetAllTabStats,
  swState,
} from './sw-state';
import {
  loadInitialState,
  persistDiagnosticEntries,
  queueActivityLog,
  queueTotalsIncrement,
  swDiag,
} from './sw-telemetry';

function handleOffscreenReady(): void {
  clearOffscreenRecoveryTimer();
  swState.lastObservedWorkerCompletedJobs = -1;
  noteWorkerActivity(true);
  swDiag.log('lifecycle', 'info', 'offscreen_ready', 'Offscreen document & worker signaled ready');
  // Keep offscreenReady = false until INIT_ENGINE is posted AND pendingOffscreenQueue is drained,
  // so new EVALUATE_VIDEO_JOB messages can NEVER jump ahead of INIT_ENGINE or get cancelled by a
  // queued CANCEL_ALL_VIDEO_JOBS!
  void loadInitialState().then(() => {
    if (!swState.offscreenPort) return;
    swState.lastOffscreenRuleSetHash = swState.currentRuleSetHash;
    let hasQueuedDownload = false;
    for (let i = swState.pendingOffscreenQueue.length - 1; i >= 0; i--) {
      const queued = swState.pendingOffscreenQueue[i];
      if (
        queued.type === 'DOWNLOAD_MODEL_PACK' ||
        queued.type === 'RESUME_MODEL_DOWNLOAD'
      ) {
        hasQueuedDownload = true;
        swState.pendingOffscreenQueue.splice(i, 1);
      } else if (
        // INIT_ENGINE already pushes the latest rules & settings to a fresh worker;
        // drop redundant pre-boot cancels/rule-syncs and stale-hash video jobs!
        queued.type === 'CANCEL_ALL_VIDEO_JOBS' ||
        queued.type === 'UPDATE_RULES' ||
        queued.type === 'UPDATE_SETTINGS' ||
        ((queued.type === 'EVALUATE_VIDEO_JOB' ||
          queued.type === 'EVALUATE_VIDEO_VISUAL_JOB' ||
          queued.type === 'EVALUATE_VIDEO_CAPTIONS_JOB') &&
          queued.ruleSetHash &&
          swState.currentRuleSetHash &&
          queued.ruleSetHash !== swState.currentRuleSetHash)
      ) {
        swState.pendingOffscreenQueue.splice(i, 1);
      }
    }
    try {
      swState.offscreenPort.postMessage({
        type: 'INIT_ENGINE',
        settings: swState.cachedSettings,
        rules: getEffectiveActiveRules(),
        downloadIfMissing: hasQueuedDownload,
      } satisfies SwToOffscreenMessage);
    } catch {
      swState.offscreenPort = null;
      swState.offscreenReady = false;
      clearWorkerLivenessTimers();
      void bootOffscreen(hasQueuedDownload);
      return;
    }
    swState.offscreenReady = true;
    swState.inFlightVisualJobs.clear();
    swState.inFlightCaptionJobs.clear();
    flushOffscreenQueue();
    drainPass2VisualQueue();
    drainPass2CaptionQueue();
    if (swState.needsTabReevalAfterRecovery) {
      swState.needsTabReevalAfterRecovery = false;
      if (swState.cachedSettings.masterEnabled) {
        resetAllTabStats();
        clearAllSwCardProgress();
        clearAllPass2Queue();
        const pausedForModel = isEvaluationPausedForModelLoad();
        swState.tabsPausedForModelBusy = pausedForModel;
        broadcastToAllTabs({
          type: 'RULES_OR_SETTINGS_UPDATED',
          rules: getEffectiveActiveRules(),
          settings: swState.cachedSettings,
          ruleSetHash: swState.currentRuleSetHash,
          reason: pausedForModel ? 'model_loading' : 'recovery',
          modelLoading: pausedForModel,
        });
      }
    }
  });
}

function handleWorkerPong(msg: Extract<OffscreenToSwMessage, { type: 'WORKER_PONG' }>): void {
  if (swState.workerPingTimeoutTimer !== null) {
    clearTimeout(swState.workerPingTimeoutTimer);
    swState.workerPingTimeoutTimer = null;
  }
  if (swState.activeWorkerPingId && msg.pingId !== swState.activeWorkerPingId) {
    return;
  }
  swState.activeWorkerPingId = null;
  swState.consecutiveWorkerPingTimeouts = 0;

  if (swState.awaitingWorkerResponseSince === null) {
    return;
  }

  const observedProgress = msg.progressCounter ?? msg.completedJobsCount;

  if (!msg.processingQueue && msg.queueDepth === 0 && swState.pendingRuleTests.size === 0) {
    // Worker already finished or dropped stale/cancelled jobs cleanly
    swState.lastObservedWorkerCompletedJobs = observedProgress;
    swState.lastObservedWorkerProgressAt = Date.now();
    swState.awaitingWorkerResponseSince = null;
    clearWorkerLivenessTimers();
    return;
  }

  const now = Date.now();
  if (observedProgress !== swState.lastObservedWorkerCompletedJobs) {
    // Worker is actively finishing jobs (or advancing sub-job WASM chunks):
    // update progress timestamp and never falsely restart a healthy busy worker!
    swState.lastObservedWorkerCompletedJobs = observedProgress;
    swState.lastObservedWorkerProgressAt = now;
    scheduleWorkerLivenessCheck(WORKER_PING_RETRY_DELAY_MS);
    return;
  }

  const stalledMs =
    now - Math.max(swState.awaitingWorkerResponseSince, swState.lastObservedWorkerProgressAt);
  if (
    decideWorkerPongStall({
      processingQueue: msg.processingQueue,
      stalledMs,
      modelState: msg.modelState,
    }) === 'recover'
  ) {
    recoverStalledOffscreen('worker_queue_stalled', {
      stalledMs,
      queueDepth: msg.queueDepth,
      processingQueue: msg.processingQueue,
      completedJobsCount: msg.completedJobsCount,
      workerModelState: msg.modelState,
    });
  } else {
    scheduleWorkerLivenessCheck(WORKER_PING_RETRY_DELAY_MS);
  }
}

function handleVideoResult(msg: Extract<OffscreenToSwMessage, { type: 'VIDEO_RESULT' }>): void {
  noteWorkerActivity(true);
  const { tabId, result } = msg;
  const resolvedMeta = swState.videoMetaIndex.get(result.videoId);
  sendToTab(tabId, {
    type: 'VIDEO_EVALUATED',
    result,
    meta:
      resolvedMeta && (resolvedMeta.title || resolvedMeta.channelName || resolvedMeta.channelUrl)
        ? {
            title: resolvedMeta.title,
            channelName: resolvedMeta.channelName,
            channelUrl: resolvedMeta.channelUrl,
          }
        : undefined,
  });

  if (
    result.ruleSetHash &&
    swState.currentRuleSetHash &&
    result.ruleSetHash !== swState.currentRuleSetHash
  ) {
    return;
  }

  recordSwCardResult(tabId, swState.tabNavGeneration.get(tabId) ?? 0, result);
  if (result.visualEvaluated) {
    drainPass2VisualQueue();
  }

  const tabStat = getOrCreateTabStats(tabId);
  tabStat.scannedIds.add(result.videoId);
  if (result.topFilter) {
    tabStat.blockedIds.add(result.videoId);
    tabStat.highlightedIds.delete(result.videoId);
  } else {
    tabStat.blockedIds.delete(result.videoId);
    if (result.topHighlighter) {
      tabStat.highlightedIds.add(result.videoId);
    } else {
      tabStat.highlightedIds.delete(result.videoId);
    }
  }
  tabStat.inferences++;
  tabStat.inferenceMsTotal += result.inferenceMs;
  if (result.fromCache) tabStat.cacheHits++;

  swState.totalInferences++;
  swState.totalInferenceMs += result.inferenceMs;
  if (result.fromCache) swState.totalCacheHits++;

  const scanKey = `${tabId}:${result.videoId}:${result.ruleSetHash}:scan`;
  let scannedDelta = 0;
  let blockedDelta = 0;
  let highlightedDelta = 0;

  if (!swState.loggedSessionEvents.has(scanKey)) {
    swState.loggedSessionEvents.add(scanKey);
    swState.sessionCounters.videosScanned++;
    scannedDelta = 1;
  }

  const meta = swState.videoMetaIndex.get(result.videoId);
  const title = meta?.title ?? result.videoId;
  const channelName = meta?.channelName ?? '';
  const filterMatchCount = result.allMatches.filter((m) => m.ruleType === 'filter').length;
  const highlighterMatchCount = result.allMatches.filter(
    (m) => m.ruleType === 'highlighter'
  ).length;

  if (result.topFilter) {
    const blockKey = `${tabId}:${result.videoId}:${result.ruleSetHash}:blocked:${result.topFilter.ruleId}`;
    if (!swState.loggedSessionEvents.has(blockKey)) {
      swState.loggedSessionEvents.add(blockKey);
      swState.sessionCounters.videosBlocked++;
      blockedDelta = 1;
      queueActivityLog({
        timestamp: Date.now(),
        videoId: result.videoId,
        title,
        channelName,
        surface: result.surface,
        action: 'blocked',
        ruleId: result.topFilter.ruleId,
        ruleName: result.topFilter.ruleName,
        modality: result.topFilter.modality,
        matchSource: result.topFilter.matchSource,
        matchedExcerpt: result.topFilter.matchedExcerpt,
        matchDetail: result.topFilter.matchDetail,
        matchedRuleCount: filterMatchCount > 1 ? filterMatchCount : undefined,
        score: result.topFilter.score,
      });
    }
  } else if (result.topHighlighter) {
    const hlKey = `${tabId}:${result.videoId}:${result.ruleSetHash}:highlighted:${result.topHighlighter.ruleId}`;
    if (!swState.loggedSessionEvents.has(hlKey)) {
      swState.loggedSessionEvents.add(hlKey);
      swState.sessionCounters.videosHighlighted++;
      highlightedDelta = 1;
      queueActivityLog({
        timestamp: Date.now(),
        videoId: result.videoId,
        title,
        channelName,
        surface: result.surface,
        action: 'highlighted',
        ruleId: result.topHighlighter.ruleId,
        ruleName: result.topHighlighter.ruleName,
        modality: result.topHighlighter.modality,
        matchSource: result.topHighlighter.matchSource,
        matchedExcerpt: result.topHighlighter.matchedExcerpt,
        matchDetail: result.topHighlighter.matchDetail,
        matchedRuleCount: highlighterMatchCount > 1 ? highlighterMatchCount : undefined,
        score: result.topHighlighter.score,
      });
    }
  }

  if (scannedDelta > 0 || blockedDelta > 0 || highlightedDelta > 0) {
    queueTotalsIncrement({
      videosScanned: scannedDelta,
      videosBlocked: blockedDelta,
      videosHighlighted: highlightedDelta,
    });
  }

  if (swState.loggedSessionEvents.size > 4000) {
    swState.loggedSessionEvents.clear();
  }
}

export function handleOffscreenMessage(msg: OffscreenToSwMessage): void {
  switch (msg.type) {
    case 'OFFSCREEN_READY':
      handleOffscreenReady();
      break;

    case 'WORKER_PONG':
      handleWorkerPong(msg);
      break;

    case 'MODEL_STATUS': {
      noteWorkerActivity(false);
      applyModelStatusUpdate(msg.status, {
        reconnected: msg.reconnected,
        fromWorker: true,
      });
      break;
    }

    case 'VIDEO_RESULT':
      handleVideoResult(msg);
      break;

    case 'VISUAL_JOB_DONE': {
      noteWorkerActivity(true);
      const navGen = swState.tabNavGeneration.get(msg.tabId) ?? 0;
      const cardKey = makeSwCardKey(msg.tabId, navGen, msg.ruleSetHash, msg.videoId);
      if (!swState.inFlightVisualJobs.delete(cardKey)) {
        const prefix = `${msg.tabId}:`;
        const suffix = `:${msg.ruleSetHash}:${msg.videoId}`;
        for (const key of swState.inFlightVisualJobs.keys()) {
          if (key.startsWith(prefix) && key.endsWith(suffix)) {
            swState.inFlightVisualJobs.delete(key);
          }
        }
      }
      if (
        msg.evaluated &&
        (!swState.currentRuleSetHash || msg.ruleSetHash === swState.currentRuleSetHash)
      ) {
        if (
          swState.visualCompletedCardKeys.size >= MAX_SETTLED_CARD_TRACK &&
          !swState.visualCompletedCardKeys.has(cardKey)
        ) {
          swState.visualCompletedCardKeys.clear();
        }
        swState.visualCompletedCardKeys.add(cardKey);
        removeCardFromPass2VisualQueue(msg.tabId, msg.ruleSetHash, msg.videoId);
        sendToTab(msg.tabId, {
          type: 'VIDEO_VISUAL_DONE',
          videoId: msg.videoId,
          ruleSetHash: msg.ruleSetHash,
        });
      }
      drainPass2VisualQueue();
      break;
    }

    case 'CAPTIONS_JOB_DONE': {
      noteWorkerActivity(true);
      const navGen = swState.tabNavGeneration.get(msg.tabId) ?? 0;
      const cardKey = makeSwCardKey(msg.tabId, navGen, msg.ruleSetHash, msg.videoId);
      if (!swState.inFlightCaptionJobs.delete(cardKey)) {
        const prefix = `${msg.tabId}:`;
        const suffix = `:${msg.ruleSetHash}:${msg.videoId}`;
        for (const key of swState.inFlightCaptionJobs.keys()) {
          if (key.startsWith(prefix) && key.endsWith(suffix)) {
            swState.inFlightCaptionJobs.delete(key);
          }
        }
      }
      if (
        msg.evaluated &&
        (!swState.currentRuleSetHash || msg.ruleSetHash === swState.currentRuleSetHash)
      ) {
        if (
          swState.captionCompletedCardKeys.size >= MAX_SETTLED_CARD_TRACK &&
          !swState.captionCompletedCardKeys.has(cardKey)
        ) {
          swState.captionCompletedCardKeys.clear();
        }
        swState.captionCompletedCardKeys.add(cardKey);
        removeCardFromPass2CaptionQueue(msg.tabId, msg.ruleSetHash, msg.videoId);
      }
      drainPass2CaptionQueue();
      break;
    }

    case 'CAPTIONS_RESULT': {
      noteWorkerActivity(true);
      sendToTab(msg.tabId, {
        type: 'WATCH_CAPTION_MATCHES',
        videoId: msg.videoId,
        matches: msg.matches,
      });
      break;
    }

    case 'FRAME_RESULT': {
      noteWorkerActivity(true);
      if (!msg.skipped) {
        swState.totalInferences++;
        swState.totalInferenceMs += msg.inferenceMs;
      }
      sendToTab(msg.tabId, {
        type: 'WATCH_FRAME_MATCH',
        videoId: msg.videoId,
        timestampSec: msg.timestampSec,
        match: msg.match,
        source: msg.source,
        noVisualVectors: msg.noVisualVectors,
      });
      break;
    }

    case 'TEST_RULE_RESULT': {
      noteWorkerActivity(true);
      const resolver = swState.pendingRuleTests.get(msg.requestId);
      clearPendingRuleTest(msg.requestId);
      if (resolver) {
        resolver(msg);
      }
      break;
    }

    case 'KEYWORDS_VISUAL_CLASSIFIED': {
      noteWorkerActivity(true);
      const resolver = swState.pendingVisualClassifications.get(msg.requestId);
      if (resolver) {
        swState.pendingVisualClassifications.delete(msg.requestId);
        resolver({
          anyVisual: msg.anyVisual,
          perKeyword: msg.perKeyword,
          source: msg.source,
        });
      }
      break;
    }

    case 'MODEL_CACHE_CLEARED': {
      if (msg.requestId) {
        const resolver = swState.pendingModelCacheClears.get(msg.requestId);
        if (resolver) {
          swState.pendingModelCacheClears.delete(msg.requestId);
          resolver({
            ok: !msg.error,
            deletedFiles: msg.deletedFiles,
            freedBytes: msg.freedBytes,
            error: msg.error,
          });
        }
      }
      break;
    }

    case 'DIAGNOSTIC_LOG_BATCH': {
      void persistDiagnosticEntries(msg.entries);
      break;
    }
  }
}
