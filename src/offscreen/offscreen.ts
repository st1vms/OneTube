import { shouldOffscreenAutoReconnectOnDisconnect } from '../background/offscreen-liveness';
import { createDiagnosticEntry } from '../shared/diagnostics';
import { PORT_NAMES, type OffscreenToSwMessage, type SwToOffscreenMessage } from '../shared/messages';
import { getModelPack } from '../shared/model-catalog';
import {
  DEFAULT_SETTINGS,
  type DiagnosticCategory,
  type DiagnosticLevel,
  type ModelStatus,
} from '../shared/types';

const workerUrl = chrome.runtime.getURL('offscreen/inference.worker.js');
const bootPaths = {
  ortUrl: chrome.runtime.getURL('ort/'),
  modelsUrl: chrome.runtime.getURL('models/'),
  buildMetaUrl: chrome.runtime.getURL('build-meta.json'),
};

const MAX_PENDING_OUTBOUND = 64;
let worker: Worker = spawnWorker();
let port: chrome.runtime.Port | null = null;
let reconnectTimer: number | null = null;
let workerReady = false;
let lastKnownModelState: ModelStatus['state'] | null = null;
const pendingOutbound: OffscreenToSwMessage[] = [];
let lastKnownRulesMsg: Extract<SwToOffscreenMessage, { type: 'UPDATE_RULES' }> | null = null;
let lastKnownSettingsMsg: Extract<SwToOffscreenMessage, { type: 'UPDATE_SETTINGS' }> | null = null;
let lastCrashStatus: Extract<OffscreenToSwMessage, { type: 'MODEL_STATUS' }> | null = null;
let diagnosticLoggingEnabled = DEFAULT_SETTINGS.diagnosticLoggingEnabled;

function emitOffscreenDiag(
  category: DiagnosticCategory,
  level: DiagnosticLevel,
  event: string,
  message: string,
  data?: Record<string, unknown>
): void {
  if (!diagnosticLoggingEnabled) return;
  try {
    port?.postMessage({
      type: 'DIAGNOSTIC_LOG_BATCH',
      entries: [createDiagnosticEntry('offscreen', category, level, event, message, data)],
    } satisfies OffscreenToSwMessage);
  } catch {
    // Port disconnected
  }
}

function reportWorkerCrash(detail: string): void {
  const errMsg: Extract<OffscreenToSwMessage, { type: 'MODEL_STATUS' }> = {
    type: 'MODEL_STATUS',
    status: {
      state: 'error',
      buildMode: __BUILD_MODE__,
      modelPack: lastKnownSettingsMsg?.settings.modelPack ?? DEFAULT_SETTINGS.modelPack,
      modelId: getModelPack(lastKnownSettingsMsg?.settings.modelPack ?? DEFAULT_SETTINGS.modelPack)
        .repoId,
      activeBackend: 'keyword-only',
      webgpuAvailable: false,
      downloadProgress: 0,
      error: detail,
      bundledModels: [],
    },
  };
  lastCrashStatus = errMsg;
  try {
    port?.postMessage(errMsg);
  } catch {
    // Port disconnected
  }
}

function scheduleReconnect(delayMs = 500): void {
  if (reconnectTimer !== null) return;
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = null;
    connectToServiceWorker();
  }, delayMs);
}

function enqueueOutbound(msg: OffscreenToSwMessage): void {
  if (msg.type === 'MODEL_STATUS') {
    for (let i = pendingOutbound.length - 1; i >= 0; i--) {
      if (pendingOutbound[i].type === 'MODEL_STATUS') {
        pendingOutbound.splice(i, 1);
      }
    }
  }
  pendingOutbound.push(msg);
  if (pendingOutbound.length > MAX_PENDING_OUTBOUND) {
    pendingOutbound.shift();
  }
}

function announceReadyOnPort(): boolean {
  if (!port || !workerReady) return false;
  try {
    // Always announce OFFSCREEN_READY so the service worker never stalls with offscreenReady=false
    // (even after a prior worker crash, keyword-only evaluation and sandbox previews stay responsive).
    port.postMessage({ type: 'OFFSCREEN_READY' } satisfies OffscreenToSwMessage);
    if (lastCrashStatus) {
      port.postMessage(lastCrashStatus);
    }
    while (pendingOutbound.length > 0 && port) {
      const next = pendingOutbound.shift()!;
      port.postMessage(next);
    }
    return true;
  } catch {
    port = null;
    if (
      shouldOffscreenAutoReconnectOnDisconnect({
        modelState: lastKnownModelState,
        pendingOutboundCount: pendingOutbound.length,
      })
    ) {
      scheduleReconnect(500);
    }
    return false;
  }
}

type WorkerInboundFromWorker =
  | OffscreenToSwMessage
  | { type: 'WORKER_RESPAWN_WASM'; downloadIfMissing: boolean };

function spawnWorker(): Worker {
  const w = new Worker(workerUrl, { type: 'module' });
  w.onmessage = (event: MessageEvent<WorkerInboundFromWorker>) => {
    if (w !== worker) return;
    const msg = event.data;
    if (msg.type === 'WORKER_RESPAWN_WASM') {
      emitOffscreenDiag(
        'lifecycle',
        'warn',
        'worker_respawn_wasm',
        'Respawning inference worker in CPU (WASM) mode after WebGPU session failure',
        {
          modelPack: lastKnownSettingsMsg?.settings.modelPack ?? DEFAULT_SETTINGS.modelPack,
        }
      );
      try {
        w.terminate();
      } catch {
        // Ignore
      }
      worker = spawnWorker();
      worker.postMessage({
        type: 'WORKER_BOOT',
        paths: bootPaths,
        silent: true,
        forceWasmBackend: true,
      });
      if (lastKnownRulesMsg) {
        worker.postMessage(lastKnownRulesMsg);
      }
      if (lastKnownSettingsMsg) {
        worker.postMessage({
          type: 'INIT_ENGINE',
          settings: lastKnownSettingsMsg.settings,
          rules: lastKnownRulesMsg?.rules ?? [],
          downloadIfMissing: msg.downloadIfMissing,
        } satisfies SwToOffscreenMessage);
      }
      workerReady = true;
      return;
    }
    if (msg.type === 'OFFSCREEN_READY') {
      workerReady = true;
    } else if (msg.type === 'MODEL_STATUS') {
      lastCrashStatus = null;
      lastKnownModelState = msg.status.state;
    }
    if (port) {
      try {
        port.postMessage(msg);
        return;
      } catch {
        port = null;
      }
    }
    if (msg.type === 'OFFSCREEN_READY') {
      if (
        shouldOffscreenAutoReconnectOnDisconnect({
          modelState: lastKnownModelState,
          pendingOutboundCount: pendingOutbound.length,
        })
      ) {
        connectToServiceWorker();
      }
      return;
    }
    if (
      msg.type === 'DIAGNOSTIC_LOG_BATCH' &&
      !shouldOffscreenAutoReconnectOnDisconnect({
        modelState: lastKnownModelState,
        pendingOutboundCount: pendingOutbound.length,
      })
    ) {
      return;
    }
    enqueueOutbound(msg);
    connectToServiceWorker();
  };
  w.onerror = (err) => {
    if (w !== worker) return;
    console.error('[ytai-offscreen] Inference worker error:', err);
    workerReady = false;
    const crashDetail =
      err.message || 'Inference worker ran out of memory or crashed (try Fast & Lightweight mode)';
    emitOffscreenDiag('lifecycle', 'error', 'worker_crash', crashDetail, {
      filename: err.filename,
      lineno: err.lineno,
      colno: err.colno,
      modelPack: lastKnownSettingsMsg?.settings.modelPack ?? DEFAULT_SETTINGS.modelPack,
    });
    reportWorkerCrash(crashDetail);
    // Respawn a clean worker so evaluations and Sandbox recover instead of hanging indefinitely
    setTimeout(() => {
      try {
        w.terminate();
      } catch {
        // Ignore
      }
      worker = spawnWorker();
      worker.postMessage({ type: 'WORKER_BOOT', paths: bootPaths, silent: true });
      if (lastKnownRulesMsg) {
        worker.postMessage(lastKnownRulesMsg);
      }
      workerReady = true;
      announceReadyOnPort();
      emitOffscreenDiag('lifecycle', 'info', 'worker_respawned', 'Respawned inference worker after crash');
    }, 800);
  };
  w.onmessageerror = () => {
    emitOffscreenDiag('lifecycle', 'error', 'worker_message_error', 'Worker message deserialization failed');
    reportWorkerCrash('Worker message deserialization failed');
  };
  return w;
}

function connectToServiceWorker(): void {
  if (port) return;
  try {
    const nextPort = chrome.runtime.connect({ name: PORT_NAMES.OFFSCREEN });
    port = nextPort;
    nextPort.onMessage.addListener((msg: SwToOffscreenMessage) => {
      if (msg.type === 'UPDATE_RULES') {
        lastKnownRulesMsg = msg;
      } else if (msg.type === 'UPDATE_SETTINGS') {
        lastKnownSettingsMsg = msg;
        diagnosticLoggingEnabled = msg.settings.diagnosticLoggingEnabled ?? true;
        lastCrashStatus = null;
      } else if (msg.type === 'INIT_ENGINE') {
        lastKnownSettingsMsg = { type: 'UPDATE_SETTINGS', settings: msg.settings };
        lastKnownRulesMsg = { type: 'UPDATE_RULES', rules: msg.rules, ruleSetHash: '' };
        diagnosticLoggingEnabled = msg.settings.diagnosticLoggingEnabled ?? true;
      } else if (
        msg.type === 'DOWNLOAD_MODEL_PACK' ||
        msg.type === 'RESUME_MODEL_DOWNLOAD' ||
        msg.type === 'CANCEL_MODEL_DOWNLOAD' ||
        msg.type === 'CLEAR_MODEL_CACHE'
      ) {
        lastCrashStatus = null;
      } else if (msg.type === 'GET_STATUS' && lastCrashStatus) {
        try {
          port?.postMessage(lastCrashStatus);
        } catch {
          // Ignore
        }
        return;
      }
      worker.postMessage(msg);
    });
    nextPort.onDisconnect.addListener(() => {
      if (port === nextPort) {
        port = null;
      }
      // Keep the offscreen AI worker warm in memory without waking an idle MV3 service worker;
      // reconnect automatically only during active downloads/loads/deletes or pending outbound replies.
      if (
        shouldOffscreenAutoReconnectOnDisconnect({
          modelState: lastKnownModelState,
          pendingOutboundCount: pendingOutbound.length,
        })
      ) {
        scheduleReconnect(1000);
      }
    });
    announceReadyOnPort();
  } catch {
    port = null;
    if (
      shouldOffscreenAutoReconnectOnDisconnect({
        modelState: lastKnownModelState,
        pendingOutboundCount: pendingOutbound.length,
      })
    ) {
      scheduleReconnect(1000);
    }
  }
}

// Allow the MV3 service worker to nudge an already-open offscreen document after cold wake
// so handshake readiness never stalls waiting on a disconnect timer.
chrome.runtime.onMessage.addListener(
  (msg: { type?: string; forceReconnect?: boolean }, _sender, sendResponse) => {
    if (msg?.type === 'YTAI_OFFSCREEN_PING') {
      if (msg.forceReconnect) {
        if (reconnectTimer !== null) {
          window.clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        if (port) {
          const stale = port;
          port = null;
          try {
            stale.disconnect();
          } catch {
            // Ignore
          }
        }
        connectToServiceWorker();
      } else if (!port) {
        connectToServiceWorker();
      } else if (!announceReadyOnPort() && !port) {
        connectToServiceWorker();
      }
      sendResponse({ ok: true, workerReady, connected: Boolean(port) });
      return false;
    }
    return undefined;
  }
);

connectToServiceWorker();
worker.postMessage({ type: 'WORKER_BOOT', paths: bootPaths });
