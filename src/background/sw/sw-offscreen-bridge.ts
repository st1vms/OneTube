import { hasAcceptedConsent } from '../../shared/legal';
import type { SwToOffscreenMessage } from '../../shared/messages';
import { saveSettings } from '../../shared/storage';
import type { ModelStatus } from '../../shared/types';
import {
  decideWorkerPingTimeout,
  OFFSCREEN_READY_RECOVERY_MS,
  OFFSCREEN_READY_RETRY_MS,
  WORKER_LIVENESS_INITIAL_DELAY_MS,
  WORKER_PING_RETRY_DELAY_MS,
  WORKER_PING_TIMEOUT_MS,
} from '../offscreen-liveness';
import {
  ensureOffscreenDocument,
  hasOffscreenDocument,
  recreateOffscreenDocument,
} from '../offscreen-manager';
import { broadcastToAllTabs } from './sw-ports';
import {
  clearAllPass2Queue,
  clearAllSwCardProgress,
  getEffectiveActiveRules,
  isEvaluationPausedForModelLoad,
  resetAllTabStats,
  resolveInitialModelStatusWaiters,
  swState,
} from './sw-state';
import { loadInitialState, swDiag, syncActionIcon } from './sw-telemetry';

export function clearOffscreenRecoveryTimer(): void {
  if (swState.offscreenRecoveryTimer !== null) {
    clearTimeout(swState.offscreenRecoveryTimer);
    swState.offscreenRecoveryTimer = null;
  }
  swState.offscreenRecoveryRetrySent = false;
}

export function clearWorkerLivenessTimers(): void {
  if (swState.workerLivenessTimer !== null) {
    clearTimeout(swState.workerLivenessTimer);
    swState.workerLivenessTimer = null;
  }
  if (swState.workerPingTimeoutTimer !== null) {
    clearTimeout(swState.workerPingTimeoutTimer);
    swState.workerPingTimeoutTimer = null;
  }
  swState.activeWorkerPingId = null;
  swState.consecutiveWorkerPingTimeouts = 0;
}

export function noteWorkerActivity(clearAwaiting: boolean): void {
  swState.lastWorkerActivityAt = Date.now();
  swState.lastObservedWorkerProgressAt = swState.lastWorkerActivityAt;
  swState.consecutiveWorkerPingTimeouts = 0;
  if (clearAwaiting) {
    swState.awaitingWorkerResponseSince = null;
    clearWorkerLivenessTimers();
  }
}

export function requeuePendingRuleTests(): void {
  for (const [reqId, payload] of swState.pendingRuleTestPayloads) {
    const alreadyQueued = swState.pendingOffscreenQueue.some(
      (q) => q.type === 'TEST_RULE_PREVIEW' && q.requestId === reqId
    );
    if (!alreadyQueued) {
      swState.pendingOffscreenQueue.push(payload);
    }
  }
}

export function recoverStalledOffscreen(reason: string, extra?: Record<string, unknown>): void {
  if (swState.offscreenRecoveryInFlight) return;
  swState.offscreenRecoveryInFlight = true;
  clearOffscreenRecoveryTimer();
  clearWorkerLivenessTimers();
  swState.awaitingWorkerResponseSince = null;
  swState.needsTabReevalAfterRecovery = true;

  const prevPort = swState.offscreenPort;
  swState.offscreenPort = null;
  swState.offscreenReady = false;
  swState.lastOffscreenRuleSetHash = '';
  swState.inFlightVisualJobs.clear();
  try {
    prevPort?.disconnect();
  } catch {
    // Ignore
  }

  requeuePendingRuleTests();
  swDiag.log(
    'lifecycle',
    'error',
    'offscreen_stall_recovery',
    `Recreating offscreen worker after stall (${reason})`,
    {
      reason,
      queuedCount: swState.pendingOffscreenQueue.length,
      pendingRuleTests: swState.pendingRuleTests.size,
      modelState: swState.currentModelStatus.state,
      activeBackend: swState.currentModelStatus.activeBackend,
      ...extra,
    }
  );

  void recreateOffscreenDocument()
    .catch((err) => {
      swDiag.log('lifecycle', 'error', 'offscreen_recovery_failed', 'Failed recreating offscreen document', {
        reason,
        error: err instanceof Error ? err : String(err),
      });
    })
    .finally(() => {
      swState.offscreenRecoveryInFlight = false;
      if (
        !swState.offscreenReady &&
        (swState.pendingOffscreenQueue.length > 0 ||
          swState.pendingRuleTests.size > 0 ||
          swState.contentPorts.size > 0)
      ) {
        scheduleOffscreenRecoveryWatchdog();
      }
    });
}

export function scheduleWorkerLivenessCheck(delayMs = WORKER_LIVENESS_INITIAL_DELAY_MS): void {
  if (!swState.offscreenReady || !swState.offscreenPort || swState.awaitingWorkerResponseSince === null) {
    return;
  }
  if (swState.workerLivenessTimer !== null || swState.workerPingTimeoutTimer !== null) return;
  swState.workerLivenessTimer = setTimeout(() => {
    swState.workerLivenessTimer = null;
    if (!swState.offscreenReady || !swState.offscreenPort || swState.awaitingWorkerResponseSince === null) {
      return;
    }

    const now = Date.now();
    const isBusyLifecycle =
      swState.currentModelStatus.state === 'downloading' ||
      swState.currentModelStatus.state === 'loading' ||
      swState.currentModelStatus.state === 'deleting';
    if (isBusyLifecycle && now - swState.lastWorkerActivityAt < 45000) {
      scheduleWorkerLivenessCheck(WORKER_PING_RETRY_DELAY_MS);
      return;
    }

    const pingId = crypto.randomUUID();
    swState.activeWorkerPingId = pingId;
    try {
      swState.offscreenPort.postMessage({ type: 'WORKER_PING', pingId } satisfies SwToOffscreenMessage);
    } catch {
      swState.offscreenPort = null;
      swState.offscreenReady = false;
      clearWorkerLivenessTimers();
      void bootOffscreen(false);
      return;
    }

    swState.workerPingTimeoutTimer = setTimeout(() => {
      swState.workerPingTimeoutTimer = null;
      if (swState.activeWorkerPingId !== pingId) return;
      swState.activeWorkerPingId = null;
      swState.consecutiveWorkerPingTimeouts++;
      const awaitingMs = swState.awaitingWorkerResponseSince
        ? Date.now() - swState.awaitingWorkerResponseSince
        : 0;
      if (decideWorkerPingTimeout(swState.consecutiveWorkerPingTimeouts) === 'retry') {
        swDiag.log(
          'lifecycle',
          'warn',
          'worker_ping_slow',
          `Inference worker ping #${swState.consecutiveWorkerPingTimeouts} timed out; waiting before recovery`,
          {
            missedPings: swState.consecutiveWorkerPingTimeouts,
            awaitingMs,
            modelState: swState.currentModelStatus.state,
            activeBackend: swState.currentModelStatus.activeBackend,
          }
        );
        scheduleWorkerLivenessCheck(WORKER_PING_RETRY_DELAY_MS);
        return;
      }
      recoverStalledOffscreen('worker_ping_timeout', {
        missedPings: swState.consecutiveWorkerPingTimeouts,
        awaitingMs,
      });
    }, WORKER_PING_TIMEOUT_MS);
  }, delayMs);
}

function isResponseExpectedJob(msg: SwToOffscreenMessage): boolean {
  return (
    msg.type === 'EVALUATE_VIDEO_JOB' ||
    msg.type === 'TEST_RULE_PREVIEW' ||
    msg.type === 'EVALUATE_LIVE_CAPTION_JOB' ||
    msg.type === 'EVALUATE_FRAME_JOB'
  );
}

function markJobDispatchedToWorker(msg: SwToOffscreenMessage): void {
  if (!isResponseExpectedJob(msg)) return;
  if (swState.awaitingWorkerResponseSince === null) {
    swState.awaitingWorkerResponseSince = Date.now();
  }
  scheduleWorkerLivenessCheck(WORKER_LIVENESS_INITIAL_DELAY_MS);
}

export function scheduleOffscreenRecoveryWatchdog(): void {
  if (swState.offscreenReady || swState.offscreenRecoveryTimer !== null) return;
  swState.offscreenRecoveryTimer = setTimeout(() => {
    swState.offscreenRecoveryTimer = null;
    if (swState.offscreenReady || swState.offscreenRecoveryInFlight) return;
    if (swState.pendingOffscreenQueue.length === 0 && swState.pendingRuleTests.size === 0) return;

    if (!swState.offscreenRecoveryRetrySent) {
      swState.offscreenRecoveryRetrySent = true;
      if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        void chrome.runtime
          .sendMessage({ type: 'YTAI_OFFSCREEN_PING', forceReconnect: true })
          .catch(() => {});
      }
      swDiag.log(
        'lifecycle',
        'warn',
        'offscreen_ready_retry_ping',
        'Nudging offscreen document to reconnect before recovery'
      );
      swState.offscreenRecoveryTimer = setTimeout(() => {
        swState.offscreenRecoveryTimer = null;
        if (swState.offscreenReady || swState.offscreenRecoveryInFlight) return;
        if (swState.pendingOffscreenQueue.length === 0 && swState.pendingRuleTests.size === 0) return;
        recoverStalledOffscreen('offscreen_ready_timeout');
      }, OFFSCREEN_READY_RECOVERY_MS - OFFSCREEN_READY_RETRY_MS);
      return;
    }

    recoverStalledOffscreen('offscreen_ready_timeout');
  }, OFFSCREEN_READY_RETRY_MS);
}

export function sendToOffscreen(msg: SwToOffscreenMessage): void {
  if (swState.offscreenPort && swState.offscreenReady) {
    try {
      swState.offscreenPort.postMessage(msg);
      markJobDispatchedToWorker(msg);
      return;
    } catch {
      swState.offscreenPort = null;
      swState.offscreenReady = false;
      clearWorkerLivenessTimers();
    }
  }
  swState.pendingOffscreenQueue.push(msg);
  void bootOffscreen(false);
}

export async function bootOffscreen(downloadIfMissing: boolean): Promise<void> {
  await loadInitialState();
  if (!hasAcceptedConsent(swState.cachedSettings)) return;

  if (swState.offscreenPort && swState.offscreenReady) {
    if (downloadIfMissing) {
      swState.offscreenPort.postMessage({
        type: 'INIT_ENGINE',
        settings: swState.cachedSettings,
        rules: getEffectiveActiveRules(),
        downloadIfMissing: true,
      } satisfies SwToOffscreenMessage);
    }
    return;
  }

  scheduleOffscreenRecoveryWatchdog();

  if (swState.offscreenBootInFlight && !downloadIfMissing) {
    return swState.offscreenBootInFlight;
  }

  const run = (async () => {
    await loadInitialState();
    const alreadyOpen = await hasOffscreenDocument();
    await ensureOffscreenDocument();
    if (
      alreadyOpen &&
      !swState.offscreenReady &&
      typeof chrome !== 'undefined' &&
      chrome.runtime?.sendMessage
    ) {
      // Nudge already-open offscreen page after MV3 SW cold wake so it reconnects immediately
      try {
        await chrome.runtime.sendMessage({
          type: 'YTAI_OFFSCREEN_PING',
          forceReconnect: !swState.offscreenPort,
        });
      } catch {
        // Offscreen may still be initializing; watchdog handles recovery if needed
      }
    }
    if (swState.offscreenPort && swState.offscreenReady && downloadIfMissing) {
      swState.offscreenPort.postMessage({
        type: 'INIT_ENGINE',
        settings: swState.cachedSettings,
        rules: getEffectiveActiveRules(),
        downloadIfMissing: true,
      } satisfies SwToOffscreenMessage);
    }
  })().finally(() => {
    if (swState.offscreenBootInFlight === run) {
      swState.offscreenBootInFlight = null;
    }
  });

  swState.offscreenBootInFlight = run;
  return run;
}

export function flushOffscreenQueue(): void {
  if (!swState.offscreenPort || !swState.offscreenReady) return;
  while (swState.pendingOffscreenQueue.length > 0) {
    const next = swState.pendingOffscreenQueue.shift();
    if (next) {
      try {
        swState.offscreenPort.postMessage(next);
        markJobDispatchedToWorker(next);
      } catch {
        swState.pendingOffscreenQueue.unshift(next);
        swState.offscreenPort = null;
        swState.offscreenReady = false;
        clearWorkerLivenessTimers();
        void bootOffscreen(false);
        return;
      }
    }
  }
}

export function waitForInitialModelStatus(timeoutMs = 250): Promise<void> {
  if (!swState.cachedSettings.aiEnabled || swState.currentModelStatus.state !== 'uninitialized') {
    return Promise.resolve();
  }
  void bootOffscreen(false);
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const idx = swState.initialModelStatusWaiters.indexOf(finish);
      if (idx !== -1) swState.initialModelStatusWaiters.splice(idx, 1);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    swState.initialModelStatusWaiters.push(finish);
  });
}

export function applyModelStatusUpdate(
  nextStatus: ModelStatus,
  opts?: {
    reconnected?: boolean;
    fromWorker?: boolean;
    suppressBroadcast?: boolean;
  }
): void {
  const prevState = swState.currentModelStatus.state;
  const prevVisionReady = Boolean(swState.currentModelStatus.visionReady);
  const prevBackend = swState.currentModelStatus.activeBackend;
  const prevError = swState.currentModelStatus.error;
  const prevWarning = swState.currentModelStatus.warning;
  const prevPausedForModel = isEvaluationPausedForModelLoad();

  if (opts?.fromWorker) {
    swState.modelInitSyncPending = false;
    resolveInitialModelStatusWaiters();
  }

  swState.currentModelStatus = nextStatus;
  syncActionIcon();
  const nextPausedForModel = isEvaluationPausedForModelLoad();

  if (
    nextStatus.state === 'ready' &&
    nextStatus.modelPack !== swState.cachedSettings.modelPack &&
    swState.cachedSettings.aiEnabled
  ) {
    swState.cachedSettings = { ...swState.cachedSettings, modelPack: nextStatus.modelPack };
    void saveSettings({ modelPack: nextStatus.modelPack });
  }

  if (
    prevState !== nextStatus.state ||
    prevVisionReady !== Boolean(nextStatus.visionReady) ||
    prevBackend !== nextStatus.activeBackend ||
    prevError !== nextStatus.error ||
    prevWarning !== nextStatus.warning
  ) {
    swDiag.log(
      'model',
      nextStatus.state === 'error' ? 'error' : nextStatus.warning ? 'warn' : 'info',
      'model_status_changed',
      `Model status: ${nextStatus.state} (backend=${nextStatus.activeBackend}, vision=${Boolean(nextStatus.visionReady)})`,
      {
        modelPack: nextStatus.modelPack,
        state: nextStatus.state,
        activeBackend: nextStatus.activeBackend,
        webgpuAvailable: nextStatus.webgpuAvailable,
        visionReady: Boolean(nextStatus.visionReady),
        downloadProgress: nextStatus.downloadProgress,
        warning: nextStatus.warning ?? null,
        error: nextStatus.error ?? null,
      }
    );
  }

  if (nextPausedForModel) {
    const enteringBusy = !prevPausedForModel || !swState.tabsPausedForModelBusy;
    if (enteringBusy) {
      swState.tabsPausedForModelBusy = true;
      clearAllSwCardProgress();
      clearAllPass2Queue();
      sendToOffscreen({ type: 'CANCEL_ALL_VIDEO_JOBS' });
      if (swState.pendingRuleTests.size === 0) {
        swState.awaitingWorkerResponseSince = null;
        clearWorkerLivenessTimers();
      }
      if (swState.cachedSettings.masterEnabled && !opts?.suppressBroadcast) {
        broadcastToAllTabs({
          type: 'RULES_OR_SETTINGS_UPDATED',
          rules: getEffectiveActiveRules(),
          settings: swState.cachedSettings,
          ruleSetHash: swState.currentRuleSetHash,
          reason: 'model_loading',
          modelLoading: true,
        });
      }
    }
    return;
  }

  const exitedBusyGate =
    swState.tabsPausedForModelBusy || (prevPausedForModel && !opts?.reconnected);
  const becameReady =
    !opts?.reconnected &&
    nextStatus.state === 'ready' &&
    (prevState !== 'ready' || (!prevVisionReady && Boolean(nextStatus.visionReady)));

  if (exitedBusyGate || becameReady) {
    swState.tabsPausedForModelBusy = false;
    if (swState.cachedSettings.masterEnabled && !opts?.suppressBroadcast) {
      resetAllTabStats();
      clearAllSwCardProgress();
      clearAllPass2Queue();
      broadcastToAllTabs({
        type: 'RULES_OR_SETTINGS_UPDATED',
        rules: getEffectiveActiveRules(),
        settings: swState.cachedSettings,
        ruleSetHash: swState.currentRuleSetHash,
        reason: nextStatus.state === 'ready' ? 'ai_ready' : 'settings_changed',
        modelLoading: false,
      });
    }
  }
}
