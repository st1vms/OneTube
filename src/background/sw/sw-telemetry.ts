import { computeEffectiveRuleSetHash } from '../../shared/builtin-rules';
import { DiagnosticBuffer } from '../../shared/diagnostics';
import { appendActivityLogs, appendDiagnosticLogs } from '../../shared/idb';
import { hasAcceptedConsent } from '../../shared/legal';
import { getActionIconDescriptor, resolveActionIconMode } from '../../shared/model-lifecycle';
import {
  getPersistedTotals,
  getRules,
  getSettings,
  incrementPersistedTotals,
} from '../../shared/storage';
import type {
  ActivityLogEntry,
  DiagnosticCacheInventoryItem,
  DiagnosticLogEntry,
} from '../../shared/types';
import { APP_VERSION } from '../../shared/version';
import {
  configureYouTubeRequestLimiter,
  ensureYouTubeInnertubeHeaderRule,
  removeYouTubeDnrRules,
} from '../fetcher';
import { swState } from './sw-state';

export function queueActivityLog(entry: Omit<ActivityLogEntry, 'id'>): void {
  swState.pendingActivityLogQueue.push(entry);
  if (swState.pendingActivityLogQueue.length >= 25) {
    void flushActivityLogQueue();
    return;
  }
  if (swState.activityLogFlushTimer === null) {
    swState.activityLogFlushTimer = setTimeout(() => {
      swState.activityLogFlushTimer = null;
      void flushActivityLogQueue();
    }, 120);
  }
}

export async function flushActivityLogQueue(): Promise<void> {
  if (swState.activityLogFlushTimer !== null) {
    clearTimeout(swState.activityLogFlushTimer);
    swState.activityLogFlushTimer = null;
  }
  if (swState.pendingActivityLogQueue.length === 0) {
    await swState.activityLogFlushPromise;
    return;
  }
  const batch = swState.pendingActivityLogQueue.splice(0, swState.pendingActivityLogQueue.length);
  const run = swState.activityLogFlushPromise.then(async () => {
    try {
      await appendActivityLogs(batch, swState.cachedSettings.maxLogEntries);
    } catch {
      // Ignore IDB write failures so telemetry never blocks filtering
    }
  });
  swState.activityLogFlushPromise = run;
  await run;
}

export function queueTotalsIncrement(delta: Partial<typeof swState.pendingTotalsDelta>): void {
  swState.pendingTotalsDelta.videosScanned += delta.videosScanned ?? 0;
  swState.pendingTotalsDelta.videosBlocked += delta.videosBlocked ?? 0;
  swState.pendingTotalsDelta.videosHighlighted += delta.videosHighlighted ?? 0;
  swState.pendingTotalsDelta.watchPauses += delta.watchPauses ?? 0;
  if (swState.totalsFlushTimer === null) {
    swState.totalsFlushTimer = setTimeout(() => {
      swState.totalsFlushTimer = null;
      void flushPersistedTotals();
    }, 150);
  }
}

export async function flushPersistedTotals(): Promise<void> {
  if (swState.totalsFlushTimer !== null) {
    clearTimeout(swState.totalsFlushTimer);
    swState.totalsFlushTimer = null;
  }
  const hasDelta =
    swState.pendingTotalsDelta.videosScanned > 0 ||
    swState.pendingTotalsDelta.videosBlocked > 0 ||
    swState.pendingTotalsDelta.videosHighlighted > 0 ||
    swState.pendingTotalsDelta.watchPauses > 0;
  if (!hasDelta) {
    await swState.totalsFlushPromise;
    return;
  }
  const snapshot = { ...swState.pendingTotalsDelta };
  swState.pendingTotalsDelta.videosScanned = 0;
  swState.pendingTotalsDelta.videosBlocked = 0;
  swState.pendingTotalsDelta.videosHighlighted = 0;
  swState.pendingTotalsDelta.watchPauses = 0;
  const run = swState.totalsFlushPromise.then(async () => {
    try {
      await incrementPersistedTotals(snapshot);
    } catch {
      // Ignore storage failures
    }
  });
  swState.totalsFlushPromise = run;
  await run;
}

export async function persistDiagnosticEntries(
  entries: Array<Omit<DiagnosticLogEntry, 'id'>>
): Promise<void> {
  if (entries.length === 0) return;
  if (!hasAcceptedConsent(swState.cachedSettings)) return;
  if (!(swState.cachedSettings.diagnosticLoggingEnabled ?? true)) return;
  try {
    await appendDiagnosticLogs(entries, swState.cachedSettings.maxDiagnosticEntries ?? 4000);
  } catch {
    // Ignore IDB write failures so telemetry never blocks extension logic
  }
}

export const swDiag = new DiagnosticBuffer({
  source: 'sw',
  onFlush: (entries) => {
    void persistDiagnosticEntries(entries);
  },
  flushIntervalMs: 300,
  maxBatchSize: 25,
});
swDiag.setEnabled(false);

export async function inspectTransformersCache(): Promise<{
  fileCount: number;
  totalBytes: number;
  files: DiagnosticCacheInventoryItem[];
  urls: string[];
}> {
  if (typeof caches === 'undefined') {
    return { fileCount: 0, totalBytes: 0, files: [], urls: [] };
  }
  try {
    const exists = await caches.has('transformers-cache');
    if (!exists) {
      return { fileCount: 0, totalBytes: 0, files: [], urls: [] };
    }
    const cache = await caches.open('transformers-cache');
    const keys = await cache.keys();
    const files: DiagnosticCacheInventoryItem[] = [];
    const urls: string[] = [];
    let totalBytes = 0;
    for (const req of keys) {
      urls.push(req.url);
      let repo = 'unknown';
      let file = req.url;
      try {
        const u = new URL(req.url);
        const m = /^\/([^/]+\/[^/]+)\/resolve\/[^/]+\/(.+)$/.exec(u.pathname);
        if (m) {
          repo = m[1];
          file = m[2];
        } else {
          file = u.pathname;
        }
      } catch {
        // Keep fallback
      }
      let sizeBytes: number | null = null;
      try {
        const resp = await cache.match(req);
        const cl = resp?.headers.get('content-length');
        if (cl && /^\d+$/.test(cl)) {
          sizeBytes = parseInt(cl, 10);
        }
      } catch {
        // Ignore single entry error (never read multi-100MB ONNX blobs into SW RAM)
      }
      if (typeof sizeBytes === 'number' && Number.isFinite(sizeBytes)) {
        totalBytes += sizeBytes;
      }
      files.push({ repo, file, sizeBytes });
    }
    return { fileCount: files.length, totalBytes, files, urls };
  } catch {
    return { fileCount: 0, totalBytes: 0, files: [], urls: [] };
  }
}

export function syncActionIcon(): void {
  if (typeof chrome === 'undefined' || !chrome.action) return;
  const consented = hasAcceptedConsent(swState.cachedSettings);
  const mode = resolveActionIconMode({
    consentAccepted: consented,
    masterEnabled: swState.cachedSettings.masterEnabled,
    aiEnabled: swState.cachedSettings.aiEnabled,
    modelState: swState.currentModelStatus.state,
  });
  const descriptor = getActionIconDescriptor(mode, swState.currentModelStatus.state, consented);
  const key = `${mode}:${descriptor.title}`;
  if (key === swState.lastAppliedActionIconKey) return;
  swState.lastAppliedActionIconKey = key;
  try {
    void chrome.action.setIcon?.({ path: descriptor.path })?.catch?.((err) => {
      if (swState.lastAppliedActionIconKey === key) {
        swState.lastAppliedActionIconKey = '';
      }
      swDiag.log('lifecycle', 'warn', 'action_icon_update_failed', 'Failed to update toolbar icon', {
        mode,
        error: err instanceof Error ? err.message : String(err),
      });
    });
    void chrome.action.setTitle?.({ title: descriptor.title })?.catch?.(() => {});
  } catch {
    // Ignore action API availability issues in restricted/test contexts
  }
}

export function syncYouTubeRequestPolicy(): void {
  configureYouTubeRequestLimiter({ lowTrafficMode: Boolean(swState.cachedSettings.lowTrafficMode) });
  if (
    !hasAcceptedConsent(swState.cachedSettings) ||
    !swState.cachedSettings.masterEnabled ||
    swState.cachedSettings.pageDataOnlyMode
  ) {
    void removeYouTubeDnrRules();
  } else {
    void ensureYouTubeInnertubeHeaderRule();
  }
}

export async function loadInitialState(): Promise<void> {
  if (!swState.stateLoadedPromise) {
    swState.stateLoadedPromise = (async () => {
      const [rules, settings, totals] = await Promise.all([
        getRules(),
        getSettings(),
        getPersistedTotals(),
      ]);
      swState.cachedRules = rules;
      swState.cachedSettings = settings;
      const consented = hasAcceptedConsent(swState.cachedSettings);
      swDiag.setEnabled(consented && (swState.cachedSettings.diagnosticLoggingEnabled ?? true));
      swState.currentRuleSetHash = computeEffectiveRuleSetHash(rules, settings);
      syncYouTubeRequestPolicy();
      syncActionIcon();
      swState.sessionCounters.videosScanned = totals.videosScanned;
      swState.sessionCounters.videosBlocked = totals.videosBlocked;
      swState.sessionCounters.videosHighlighted = totals.videosHighlighted;
      swState.sessionCounters.watchPauses = totals.watchPauses;
      if (consented) {
        swDiag.log('lifecycle', 'info', 'sw_state_loaded', 'Service worker loaded persisted state', {
          version: APP_VERSION,
          ruleCount: rules.length,
          enabledRuleCount: rules.filter((r) => r.enabled).length,
          modelPack: settings.modelPack,
          backendPreference: settings.backendPreference,
          aiEnabled: settings.aiEnabled,
          masterEnabled: settings.masterEnabled,
          hideShortsAds: settings.hideShortsAds,
          hideNsfwContent: settings.hideNsfwContent,
          pageDataOnlyMode: settings.pageDataOnlyMode,
          lowTrafficMode: settings.lowTrafficMode,
          watchSampleFps: settings.watchSampleFps,
          advancedMode: settings.advancedMode,
          buildMode: __BUILD_MODE__,
        });
      }
    })().catch((err) => {
      swState.stateLoadedPromise = null;
      throw err;
    });
  }
  return swState.stateLoadedPromise;
}
