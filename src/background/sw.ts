import { hasAcceptedConsent } from '../shared/legal';
import { getRememberedRevealsSerialized } from '../shared/storage';
import {
  PORT_NAMES,
  type ContentToSwMessage,
  type OffscreenToSwMessage,
  type SwToContentMessage,
  type UiRequestMessage,
} from '../shared/messages';
import { setFetcherDiagnosticLogger } from './fetcher';
import { ensureOffscreenDocument } from './offscreen-manager';
import { handleContentMessage } from './sw/sw-content-handler';
import {
  bootOffscreen,
  clearWorkerLivenessTimers,
  requeuePendingRuleTests,
  sendToOffscreen,
  waitForInitialModelStatus,
} from './sw/sw-offscreen-bridge';
import { handleOffscreenMessage } from './sw/sw-offscreen-handler';
import { drainPass2VisualQueue } from './sw/sw-pass2-workers';
import { hasLiveContentPort, registerContentPort, removeContentPort } from './sw/sw-ports';
import {
  clearPass2QueueForTab,
  clearSwCardProgressForTab,
  clearTabSessionLogKeys,
  getEffectiveActiveRules,
  isEvaluationPausedForModelLoad,
  resetTabStats,
  swState,
} from './sw/sw-state';
import { handleStorageChanged } from './sw/sw-storage-listener';
import {
  loadInitialState,
  swDiag,
  syncActionIcon,
  syncYouTubeRequestPolicy,
} from './sw/sw-telemetry';
import { handleUiMessage } from './sw/sw-ui-handler';

// Fail-closed until persisted consent is confirmed by loadInitialState().
swDiag.setEnabled(false);

setFetcherDiagnosticLogger((category, level, event, message, data) => {
  swDiag.log(category, level, event, message, data);
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === PORT_NAMES.OFFSCREEN) {
    swState.offscreenPort = port;
    swState.offscreenReady = false;
    clearWorkerLivenessTimers();
    swDiag.log('lifecycle', 'info', 'offscreen_connected', 'Offscreen document connected to SW');
    port.onMessage.addListener((msg: OffscreenToSwMessage) => {
      handleOffscreenMessage(msg);
    });
    port.onDisconnect.addListener(() => {
      if (swState.offscreenPort === port) {
        swState.offscreenPort = null;
        swState.offscreenReady = false;
        swState.lastOffscreenRuleSetHash = '';
        swState.inFlightVisualJobs.clear();
        clearWorkerLivenessTimers();
        swState.awaitingWorkerResponseSince = null;
        swDiag.log('lifecycle', 'warn', 'offscreen_disconnected', 'Offscreen document disconnected from SW');
        // Re-queue any in-flight Sandbox tests so they auto-resume once the worker reconnects
        requeuePendingRuleTests();
        if (swState.pendingOffscreenQueue.length > 0 || swState.pendingRuleTests.size > 0) {
          void bootOffscreen(false);
        }
      }
    });
    return;
  }

  if (port.name === PORT_NAMES.CONTENT) {
    const tabId = port.sender?.tab?.id;
    if (typeof tabId !== 'number') return;
    const docLifecycle = (
      port.sender as (chrome.runtime.MessageSender & { documentLifecycle?: string }) | undefined
    )?.documentLifecycle;
    const isPrerender = docLifecycle === 'prerender';

    registerContentPort(tabId, port);
    if (!isPrerender) {
      resetTabStats(tabId);
    }
    swDiag.log('lifecycle', 'debug', 'content_port_connected', 'YouTube content port connected', {
      tabId,
      docLifecycle: docLifecycle ?? 'active',
      portCountForTab: swState.contentPorts.get(tabId)?.size ?? 0,
    });

    void loadInitialState().then(async () => {
      syncActionIcon();
      if (!hasAcceptedConsent(swState.cachedSettings)) {
        if (!swState.contentPorts.get(tabId)?.has(port)) return;
        try {
          port.postMessage({
            type: 'RULES_OR_SETTINGS_UPDATED',
            rules: [],
            settings: swState.cachedSettings,
            ruleSetHash: '',
            reason: 'init',
            modelLoading: false,
          } satisfies SwToContentMessage);
        } catch {
          removeContentPort(tabId, port);
        }
        return;
      }
      if (
        swState.cachedSettings.masterEnabled &&
        swState.cachedSettings.aiEnabled &&
        swState.currentModelStatus.state === 'uninitialized'
      ) {
        await waitForInitialModelStatus(250);
      }
      if (!swState.contentPorts.get(tabId)?.has(port)) return;
      const rememberedReveals = await getRememberedRevealsSerialized();
      if (!swState.contentPorts.get(tabId)?.has(port)) return;
      const pausedForModel = isEvaluationPausedForModelLoad();
      if (pausedForModel) {
        swState.tabsPausedForModelBusy = true;
      }
      try {
        port.postMessage({
          type: 'RULES_OR_SETTINGS_UPDATED',
          rules: getEffectiveActiveRules(),
          settings: swState.cachedSettings,
          ruleSetHash: swState.currentRuleSetHash,
          reason: pausedForModel ? 'model_loading' : 'init',
          modelLoading: pausedForModel,
          rememberedReveals,
        } satisfies SwToContentMessage);
      } catch {
        removeContentPort(tabId, port);
      }
    });

    port.onMessage.addListener((msg: ContentToSwMessage) => {
      // Self-heal registration in case a sibling port (BFCache/prerender/reload) disconnected earlier
      registerContentPort(tabId, port);
      void handleContentMessage(tabId, msg);
    });
    port.onDisconnect.addListener(() => {
      const wasLastPort = removeContentPort(tabId, port);
      swDiag.log('lifecycle', 'debug', 'content_port_disconnected', 'YouTube content port disconnected', {
        tabId,
        wasLastPort,
        remainingPortsForTab: swState.contentPorts.get(tabId)?.size ?? 0,
      });
      if (wasLastPort && !swState.tabDisconnectTimers.has(tabId)) {
        // Grace period (1.5s) before cancelling in-flight Pass-2/worker jobs so transient MV3
        // port reconnects (500ms) while scrolling never wipe active evaluations or tab stats.
        const cleanupTimer = setTimeout(() => {
          swState.tabDisconnectTimers.delete(tabId);
          if (hasLiveContentPort(tabId)) return;
          swState.tabPageStats.delete(tabId);
          swState.tabReportedPageStats.delete(tabId);
          swState.tabNavGeneration.delete(tabId);
          clearSwCardProgressForTab(tabId);
          clearPass2QueueForTab(tabId);
          clearTabSessionLogKeys(tabId);
          swState.activeWatchContexts.delete(tabId);
          sendToOffscreen({ type: 'CANCEL_TAB_JOBS', tabId });
          drainPass2VisualQueue();
        }, 1500);
        swState.tabDisconnectTimers.set(tabId, cleanupTimer);
      }
    });
  }
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  void handleStorageChanged(changes, areaName);
});

chrome.runtime.onMessage.addListener(
  (
    msg:
      | UiRequestMessage
      | Extract<ContentToSwMessage, { type: 'REMEMBER_REVEALED_VIDEOS' | 'FORGET_REVEALED_VIDEOS' }>,
    sender,
    sendResponse: (response: unknown) => void
  ) => {
    if (
      msg &&
      (msg.type === 'REMEMBER_REVEALED_VIDEOS' || msg.type === 'FORGET_REVEALED_VIDEOS')
    ) {
      void handleContentMessage(sender.tab?.id ?? -1, msg).then(
        () => sendResponse({ ok: true }),
        () => sendResponse({ ok: false })
      );
      return true;
    }
    void handleUiMessage(msg, sendResponse);
    return true;
  }
);

chrome.runtime.onInstalled.addListener((details) => {
  void loadInitialState().then(async () => {
    syncActionIcon();
    syncYouTubeRequestPolicy();
    if (!hasAcceptedConsent(swState.cachedSettings)) {
      if (details.reason === 'install' && chrome.tabs?.create) {
        try {
          await chrome.tabs.create({ url: chrome.runtime.getURL('ui/dashboard/index.html') });
        } catch {
          // Ignore tab-open failures in restricted browser contexts
        }
      }
      return;
    }
    swDiag.log('lifecycle', 'info', 'sw_installed', `Extension installed/updated (${details.reason})`, {
      reason: details.reason,
      previousVersion: details.previousVersion ?? null,
    });
    await ensureOffscreenDocument();
  });
});

chrome.runtime.onStartup.addListener(() => {
  void loadInitialState().then(async () => {
    syncActionIcon();
    syncYouTubeRequestPolicy();
    if (!hasAcceptedConsent(swState.cachedSettings)) return;
    swDiag.log('lifecycle', 'info', 'sw_startup', 'Browser started; booting service worker');
    await ensureOffscreenDocument();
  });
});
