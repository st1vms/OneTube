import { computeEffectiveRuleSetHash } from '../../shared/builtin-rules';
import {
  buildDiagnosticExportBundle,
  buildDiagnosticExportFilename,
} from '../../shared/diagnostics';
import {
  isSupportedLocale,
  resolveLocalePreference,
  type SupportedLocale,
} from '../../shared/i18n/locales';
import {
  clearActivityLogs,
  clearDiagnosticLogs,
  clearEmbeddingCache,
  getActivityLogs,
  getCacheStats,
  getDiagnosticLogs,
} from '../../shared/idb';
import { hasAcceptedConsent } from '../../shared/legal';
import type {
  UiClearModelCacheResponse,
  UiDiagnosticLogsResponse,
  UiExportDiagnosticsResponse,
  UiLogsResponse,
  UiRequestMessage,
  UiSnapshotResponse,
} from '../../shared/messages';
import { detectCachedPacksFromUrls, getModelPack } from '../../shared/model-catalog';
import {
  countRememberedRevealsByRule,
  getRememberedRevealsSerialized,
  getRules,
  getSettings,
  resetPersistedTotals,
  saveSettings,
} from '../../shared/storage';
import type { DiagnosticRuntimeState, PageStats, WatchContext } from '../../shared/types';
import { APP_VERSION } from '../../shared/version';
import {
  areYouTubeDnrRulesRegistered,
  getYouTubeRateLimitState,
  isCardTimedtextCooldownActive,
} from '../fetcher';
import { ensureOffscreenDocument } from '../offscreen-manager';
import { applyModelStatusUpdate, sendToOffscreen } from './sw-offscreen-bridge';
import { buildTabStatsSnapshot, hasLiveContentPort } from './sw-ports';
import {
  buildSessionStats,
  getOrCreateTabStats,
  pruneStaleInFlightCaptionJobs,
  pruneStaleInFlightVisualJobs,
  swState,
  type ActiveTabInfo,
} from './sw-state';
import {
  flushActivityLogQueue,
  flushPersistedTotals,
  inspectTransformersCache,
  loadInitialState,
  swDiag,
} from './sw-telemetry';
import { handleUiClassifyKeywordsVisual, handleUiTestRule } from './sw-ui-sandbox';

function isYouTubePageUrl(url?: string): boolean {
  if (!url) return false;
  return /^https:\/\/(?:www\.|m\.)?youtube\.com(?:\/|$)/i.test(url);
}

async function getActiveTabInfo(): Promise<ActiveTabInfo | null> {
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (activeTab?.id !== undefined) {
      return {
        tabId: activeTab.id,
        url: activeTab.url,
        isYouTube: hasLiveContentPort(activeTab.id) || isYouTubePageUrl(activeTab.url),
      };
    }
  } catch {
    // Fallback if tabs query unavailable
  }
  return null;
}

async function queryLivePageStatsFromTab(tabId: number): Promise<PageStats | null> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.sendMessage) {
    return null;
  }
  return new Promise<PageStats | null>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, 300);
    try {
      void Promise.resolve(chrome.tabs.sendMessage(tabId, { type: 'YTAI_GET_PAGE_STATS' }))
        .then((res) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (
            res &&
            typeof res === 'object' &&
            typeof (res as Partial<PageStats>).videosBlocked === 'number' &&
            typeof (res as Partial<PageStats>).videosHighlighted === 'number' &&
            typeof (res as Partial<PageStats>).videosScanned === 'number'
          ) {
            resolve(res as PageStats);
          } else {
            resolve(null);
          }
        })
        .catch(() => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(null);
          }
        });
    } catch {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(null);
      }
    }
  });
}

async function resolveActiveTabPageStats(activeTab: ActiveTabInfo | null): Promise<PageStats | null> {
  if (!activeTab || !activeTab.isYouTube) return null;

  const existing = swState.tabReportedPageStats.get(activeTab.tabId);
  if (
    existing &&
    hasLiveContentPort(activeTab.tabId) &&
    (!swState.currentRuleSetHash ||
      !existing.ruleSetHash ||
      existing.ruleSetHash === swState.currentRuleSetHash)
  ) {
    return buildTabStatsSnapshot(activeTab.tabId, activeTab.url);
  }

  // Pull live stats directly from the active YouTube tab (recovers instantly after MV3 SW cold start!)
  const pulled = await queryLivePageStatsFromTab(activeTab.tabId);
  if (pulled) {
    swState.tabReportedPageStats.set(activeTab.tabId, pulled);
    return buildTabStatsSnapshot(activeTab.tabId, activeTab.url);
  }

  return buildTabStatsSnapshot(activeTab.tabId, activeTab.url);
}

function getActiveTabWatchContext(activeTab: ActiveTabInfo | null): WatchContext | null {
  if (!activeTab || !activeTab.isYouTube) return null;
  return swState.activeWatchContexts.get(activeTab.tabId) ?? null;
}

async function handleUiExportDiagnostics(
  msg: Extract<UiRequestMessage, { type: 'UI_EXPORT_DIAGNOSTICS' }>
): Promise<UiExportDiagnosticsResponse> {
  swDiag.flush();
  await Promise.all([flushActivityLogQueue(), flushPersistedTotals()]);
  pruneStaleInFlightVisualJobs();
  pruneStaleInFlightCaptionJobs();
  const [
    rules,
    settings,
    cacheStats,
    recentActivity,
    events,
    transformersCache,
    dnrActive,
    rememberedReveals,
  ] = await Promise.all([
    getRules(),
    getSettings(),
    getCacheStats(),
    getActivityLogs(300),
    getDiagnosticLogs(swState.cachedSettings.maxDiagnosticEntries ?? 4000),
    inspectTransformersCache(),
    areYouTubeDnrRulesRegistered(),
    getRememberedRevealsSerialized(),
  ]);

  const activeTabs: NonNullable<DiagnosticRuntimeState['activeTabs']> = [];
  let tabIndex = 1;
  for (const [tabId] of swState.contentPorts) {
    if (!hasLiveContentPort(tabId)) continue;
    const st = getOrCreateTabStats(tabId);
    const reported = swState.tabReportedPageStats.get(tabId);
    activeTabs.push({
      tabIndex: tabIndex++,
      hasWatchContext: swState.activeWatchContexts.has(tabId),
      scanned: reported ? reported.videosScanned : st.scannedIds.size,
      blocked: reported ? reported.videosBlocked : st.blockedIds.size,
      highlighted: reported ? reported.videosHighlighted : st.highlightedIds.size,
      watchPauses: st.watchPauses,
      inferences: st.inferences,
      cacheHits: st.cacheHits,
    });
  }

  const rateLimitState = getYouTubeRateLimitState();
  const runtimeState: DiagnosticRuntimeState = {
    offscreenReady: swState.offscreenReady,
    hasOffscreenPort: Boolean(swState.offscreenPort),
    connectedYouTubeTabs: activeTabs.length,
    dnrHeaderRulesRegistered: dnrActive,
    pendingOffscreenQueueDepth: swState.pendingOffscreenQueue.length,
    inFlightVisualJobs: swState.inFlightVisualJobs.size,
    inFlightCaptionJobs: swState.inFlightCaptionJobs.size,
    timedtextCooldownActive: isCardTimedtextCooldownActive(),
    youtubeRateLimitBackoffActive: rateLimitState.backoffActive,
    youtubeRateLimitBackoffRemainingMs: rateLimitState.backoffRemainingMs,
    pageDataOnlyMode: Boolean(settings.pageDataOnlyMode),
    lowTrafficMode: Boolean(settings.lowTrafficMode),
    languagePreference: settings.language ?? 'auto',
    resolvedLocale: resolveLocalePreference(settings.language),
    pass2Queues: {
      meta: swState.pass2MetaQueue.length,
      attr: swState.pass2AttrQueue.length,
      visual: swState.pass2VisualQueue.length,
      captions: swState.pass2CaptionQueue.length,
    },
    activeTabs,
  };

  const manifest = chrome.runtime.getManifest?.();
  const clientEnv = msg.clientEnvironment;
  const bundle = buildDiagnosticExportBundle({
    redactionMode: msg.redactionMode,
    rules,
    rememberedRevealCounts: countRememberedRevealsByRule(rememberedReveals),
    recentActivity,
    eventsNewestFirst: events,
    environment: {
      extensionName: manifest?.name ?? 'Picalu',
      extensionVersion: APP_VERSION,
      buildMode: __BUILD_MODE__,
      userAgent: clientEnv?.userAgent ?? navigator.userAgent ?? 'unknown',
      platform:
        clientEnv?.platform ??
        (navigator as Navigator & { platform?: string }).platform ??
        'unknown',
      language: clientEnv?.language ?? navigator.language ?? 'unknown',
      hardwareConcurrency:
        clientEnv?.hardwareConcurrency ?? navigator.hardwareConcurrency ?? null,
      deviceMemoryGb: clientEnv?.deviceMemoryGb ?? null,
      crossOriginIsolated:
        typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated,
      webgpu: {
        available: clientEnv?.webgpuAvailable ?? swState.currentModelStatus.webgpuAvailable,
        hasShaderF16: clientEnv?.hasShaderF16,
        adapterInfo: clientEnv?.adapterInfo,
      },
      modelStatus: swState.currentModelStatus,
      settings,
      sessionStats: buildSessionStats(),
      runtimeState,
      cacheStats,
      transformersCache: {
        fileCount: transformersCache.fileCount,
        totalBytes: transformersCache.totalBytes,
        files: transformersCache.files,
      },
    },
  });

  return {
    filename: buildDiagnosticExportFilename(msg.redactionMode),
    bundle,
  };
}

export async function handleUiMessage(
  msg: UiRequestMessage,
  sendResponse: (response: unknown) => void
): Promise<void> {
  try {
    await loadInitialState();
    switch (msg.type) {
      case 'UI_GET_SNAPSHOT': {
        const [freshRules, freshSettings, cacheStats, cacheInventory, rememberedReveals] =
          await Promise.all([
            getRules(),
            getSettings(),
            getCacheStats(),
            swState.currentModelStatus.state === 'deleting' ||
            swState.currentModelStatus.state === 'downloading'
              ? Promise.resolve(null)
              : inspectTransformersCache(),
            getRememberedRevealsSerialized(),
          ]);
        swState.cachedRules = freshRules;
        swState.cachedSettings = freshSettings;
        swState.currentRuleSetHash = computeEffectiveRuleSetHash(freshRules, freshSettings);
        const consented = hasAcceptedConsent(freshSettings);

        let activeWatchContext: WatchContext | null = null;
        let pageStats: PageStats | null = null;
        if (consented) {
          const activeTab = await getActiveTabInfo();
          activeWatchContext = getActiveTabWatchContext(activeTab);
          pageStats = await resolveActiveTabPageStats(activeTab);
          await ensureOffscreenDocument();
          if (swState.currentModelStatus.state !== 'deleting') {
            sendToOffscreen({ type: 'GET_STATUS' });
          }
        }

        let enrichedModelStatus = swState.currentModelStatus;
        if (cacheInventory) {
          const cachedPacks =
            swState.currentModelStatus.cachedPacks !== undefined &&
            swState.currentModelStatus.cacheFileCount === cacheInventory.fileCount
              ? swState.currentModelStatus.cachedPacks
              : detectCachedPacksFromUrls(cacheInventory.urls);
          enrichedModelStatus = {
            ...swState.currentModelStatus,
            cachedPacks,
            cacheFileCount: cacheInventory.fileCount,
            cacheTotalBytes: cacheInventory.totalBytes,
          };
        }

        const response: UiSnapshotResponse = {
          rules: freshRules,
          settings: freshSettings,
          stats: buildSessionStats(),
          pageStats,
          modelStatus: enrichedModelStatus,
          cacheStats,
          activeWatchContext,
          rememberedRevealCounts: countRememberedRevealsByRule(rememberedReveals),
        };
        sendResponse(response);
        break;
      }

      case 'UI_GET_LOGS': {
        await flushActivityLogQueue();
        const logs = await getActivityLogs(msg.limit ?? 200);
        sendResponse({ logs } satisfies UiLogsResponse);
        break;
      }

      case 'UI_CLEAR_LOGS': {
        swState.pendingActivityLogQueue.length = 0;
        swState.pendingTotalsDelta.videosScanned = 0;
        swState.pendingTotalsDelta.videosBlocked = 0;
        swState.pendingTotalsDelta.videosHighlighted = 0;
        swState.pendingTotalsDelta.watchPauses = 0;
        await Promise.all([
          flushActivityLogQueue(),
          flushPersistedTotals(),
          clearActivityLogs(),
          resetPersistedTotals(),
        ]);
        swState.sessionCounters.videosScanned = 0;
        swState.sessionCounters.videosBlocked = 0;
        swState.sessionCounters.videosHighlighted = 0;
        swState.sessionCounters.watchPauses = 0;
        swState.totalInferences = 0;
        swState.totalInferenceMs = 0;
        swState.totalCacheHits = 0;
        swState.loggedSessionEvents.clear();
        sendResponse({ ok: true });
        break;
      }

      case 'UI_GET_DIAGNOSTIC_LOGS': {
        swDiag.flush();
        const [logs, cacheStats] = await Promise.all([
          getDiagnosticLogs(msg.limit ?? 500),
          getCacheStats(),
        ]);
        sendResponse({
          logs,
          totalCount: cacheStats.diagnosticLogEntries ?? logs.length,
        } satisfies UiDiagnosticLogsResponse);
        break;
      }

      case 'UI_CLEAR_DIAGNOSTIC_LOGS': {
        swDiag.flush();
        await clearDiagnosticLogs();
        sendResponse({ ok: true });
        break;
      }

      case 'UI_EXPORT_DIAGNOSTICS': {
        const res = await handleUiExportDiagnostics(msg);
        sendResponse(res);
        break;
      }

      case 'UI_CLEAR_EMBEDDINGS': {
        await clearEmbeddingCache();
        sendToOffscreen({ type: 'CLEAR_EMBEDDING_CACHE' });
        swDiag.log('model', 'info', 'embeddings_cache_cleared', 'Cleared IndexedDB video & rule embedding caches');
        sendResponse({ ok: true });
        break;
      }

      case 'UI_DOWNLOAD_MODELS': {
        if (!hasAcceptedConsent(swState.cachedSettings)) {
          sendResponse({ ok: false, error: 'Please accept the Picalu privacy notice first.' });
          break;
        }
        const targetPack = getModelPack(msg.modelPack);
        const isBundledPack =
          swState.currentModelStatus.bundledModels.includes(targetPack.textRepoId) &&
          (!targetPack.visionRepoId ||
            swState.currentModelStatus.bundledModels.includes(targetPack.visionRepoId));
        const isAlreadyCached =
          isBundledPack || Boolean(swState.currentModelStatus.cachedPacks?.includes(msg.modelPack));

        // Update cachedSettings BEFORE saveSettings() so chrome.storage.onChanged
        // does not fire a competing UPDATE_SETTINGS -> initEngine(false) call.
        swState.cachedSettings = {
          ...swState.cachedSettings,
          modelPack: msg.modelPack,
          aiEnabled: true,
        };
        const nextSettings = await saveSettings({
          modelPack: msg.modelPack,
          aiEnabled: true,
        });
        swState.cachedSettings = nextSettings;
        swState.modelInitSyncPending = true;
        applyModelStatusUpdate({
          ...swState.currentModelStatus,
          state: isAlreadyCached ? 'loading' : 'downloading',
          modelPack: msg.modelPack,
          modelId: targetPack.repoId,
          activeBackend: 'keyword-only',
          visionReady: false,
          downloadProgress: isAlreadyCached ? 2 : 1,
          downloadFile: isAlreadyCached
            ? `Switching to ${targetPack.label}...`
            : 'Starting Smart AI download...',
          loadPhase: isAlreadyCached ? 'initializing_text' : 'preparing',
          downloadDetails: undefined,
          warning: undefined,
          error: undefined,
        });
        await ensureOffscreenDocument();
        sendToOffscreen({ type: 'DOWNLOAD_MODEL_PACK', modelPack: msg.modelPack });
        sendResponse({ ok: true });
        break;
      }

      case 'UI_PAUSE_MODEL_DOWNLOAD': {
        swState.modelInitSyncPending = false;
        if (swState.currentModelStatus.state === 'downloading') {
          applyModelStatusUpdate({
            ...swState.currentModelStatus,
            state: 'paused',
            loadPhase: 'paused',
            downloadDetails: swState.currentModelStatus.downloadDetails
              ? {
                  ...swState.currentModelStatus.downloadDetails,
                  phase: 'paused',
                  speedBytesPerSec: 0,
                  etaSeconds: null,
                  activeConnections: 0,
                  canPause: false,
                  canResume: true,
                  canCancel: true,
                }
              : undefined,
          });
        }
        await ensureOffscreenDocument();
        sendToOffscreen({ type: 'PAUSE_MODEL_DOWNLOAD' });
        sendResponse({ ok: true });
        break;
      }

      case 'UI_RESUME_MODEL_DOWNLOAD': {
        if (!hasAcceptedConsent(swState.cachedSettings)) {
          sendResponse({ ok: false, error: 'Please accept the Picalu privacy notice first.' });
          break;
        }
        const packId =
          msg.modelPack ?? swState.currentModelStatus.modelPack ?? swState.cachedSettings.modelPack;
        const targetPack = getModelPack(packId);
        swState.cachedSettings = {
          ...swState.cachedSettings,
          modelPack: packId,
          aiEnabled: true,
        };
        const nextSettings = await saveSettings({
          modelPack: packId,
          aiEnabled: true,
        });
        swState.cachedSettings = nextSettings;
        swState.modelInitSyncPending = true;
        applyModelStatusUpdate({
          ...swState.currentModelStatus,
          state: 'downloading',
          modelPack: packId,
          modelId: targetPack.repoId,
          activeBackend: 'keyword-only',
          visionReady: false,
          downloadFile: 'Resuming Smart AI download...',
          loadPhase: 'downloading',
          downloadDetails: swState.currentModelStatus.downloadDetails
            ? {
                ...swState.currentModelStatus.downloadDetails,
                phase: 'downloading',
                canPause: true,
                canResume: false,
                canCancel: true,
              }
            : undefined,
          warning: undefined,
          error: undefined,
        });
        await ensureOffscreenDocument();
        sendToOffscreen({ type: 'RESUME_MODEL_DOWNLOAD', modelPack: packId });
        sendResponse({ ok: true });
        break;
      }

      case 'UI_CANCEL_MODEL_DOWNLOAD': {
        swState.modelInitSyncPending = false;
        await ensureOffscreenDocument();
        sendToOffscreen({ type: 'CANCEL_MODEL_DOWNLOAD' });
        sendResponse({ ok: true });
        break;
      }

      case 'UI_CLEAR_MODEL_CACHE': {
        const requestId = crypto.randomUUID();
        swState.modelInitSyncPending = false;
        applyModelStatusUpdate({
          ...swState.currentModelStatus,
          state: 'deleting',
          activeBackend: 'keyword-only',
          visionReady: false,
          downloadProgress: 5,
          downloadFile: 'Preparing to delete downloaded models...',
          loadPhase: undefined,
          downloadDetails: undefined,
          warning: undefined,
          error: undefined,
        });

        const clearPromise = new Promise<UiClearModelCacheResponse>((resolve) => {
          const fallbackTimer = setTimeout(async () => {
            if (!swState.pendingModelCacheClears.has(requestId)) return;
            swState.pendingModelCacheClears.delete(requestId);
            // Safety fallback: delete Cache Storage directly in SW if offscreen worker stalled
            let deletedFiles = 0;
            let freedBytes = 0;
            try {
              const inv = await inspectTransformersCache();
              deletedFiles = inv.fileCount;
              freedBytes = inv.totalBytes;
              if (typeof caches !== 'undefined') {
                await caches.delete('transformers-cache');
              }
            } catch {
              // Ignore fallback error
            }
            applyModelStatusUpdate({
              ...swState.currentModelStatus,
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
            resolve({ ok: true, deletedFiles, freedBytes });
          }, 15000);

          swState.pendingModelCacheClears.set(requestId, (result) => {
            clearTimeout(fallbackTimer);
            resolve(result);
          });
        });

        await ensureOffscreenDocument();
        sendToOffscreen({ type: 'CLEAR_MODEL_CACHE', requestId });
        const clearResult = await clearPromise;
        sendResponse(clearResult);
        break;
      }

      case 'UI_TEST_RULE': {
        const result = await handleUiTestRule(msg);
        sendResponse(result);
        break;
      }

      case 'UI_CLASSIFY_KEYWORDS_VISUAL': {
        const classified = await handleUiClassifyKeywordsVisual(msg);
        sendResponse(classified);
        break;
      }

      case 'GET_CONTENT_LOCALE_BUNDLE': {
        const targetLocale: SupportedLocale = isSupportedLocale(msg.locale) ? msg.locale : 'en';
        if (targetLocale === 'en') {
          sendResponse({ locale: 'en', bundle: null });
          break;
        }
        let bundle = swState.contentLocaleBundleCache.get(targetLocale);
        if (!bundle) {
          try {
            const url = chrome.runtime.getURL(`locales/${targetLocale}/content-bundle.json`);
            const resp = await fetch(url);
            if (resp.ok) {
              bundle = (await resp.json()) as Record<string, string>;
              swState.contentLocaleBundleCache.set(targetLocale, bundle);
            }
          } catch {
            // Fall back to English bundle
          }
        }
        sendResponse({ locale: targetLocale, bundle: bundle ?? null });
        break;
      }

      default:
        sendResponse({ error: `Unknown message: ${(msg as { type?: string }).type ?? 'invalid'}` });
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    swDiag.log('lifecycle', 'error', 'ui_message_handler_error', `UI message "${msg.type}" failed: ${errMsg}`, {
      messageType: msg.type,
      error: err instanceof Error ? err : errMsg,
    });
    sendResponse({ error: errMsg });
  }
}
