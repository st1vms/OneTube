import {
  buildDiagnosticExportBundle,
  buildDiagnosticExportFilename,
  createDiagnosticEntry,
} from '../../shared/diagnostics';
import { getActivityLogs, getCacheStats, getDiagnosticLogs } from '../../shared/idb';
import type {
  TestRuleResultPayload,
  UiClassifyKeywordsVisualResponse,
  UiClearModelCacheResponse,
  UiDiagnosticLogsResponse,
  UiExportDiagnosticsResponse,
  UiLogsResponse,
  UiRequestMessage,
  UiSnapshotResponse,
} from '../../shared/messages';
import { getModelPack } from '../../shared/model-catalog';
import { getRules, getSettings } from '../../shared/storage';
import { APP_VERSION } from '../../shared/version';
import { fallbackClassifyKeywordsVisual } from '../../shared/visualizability';
import type {
  DiagnosticCacheInventoryItem,
  DiagnosticRedactionMode,
  ModelPackId,
  Rule,
} from '../../shared/types';

function sendUiMessage<T>(msg: UiRequestMessage): Promise<T> {
  return chrome.runtime.sendMessage(msg) as Promise<T>;
}

export function fetchUiSnapshot(): Promise<UiSnapshotResponse> {
  return sendUiMessage<UiSnapshotResponse>({ type: 'UI_GET_SNAPSHOT' });
}

export function fetchActivityLogs(limit = 300): Promise<UiLogsResponse> {
  return sendUiMessage<UiLogsResponse>({ type: 'UI_GET_LOGS', limit });
}

export function requestClearLogs(): Promise<{ ok: boolean }> {
  return sendUiMessage<{ ok: boolean }>({ type: 'UI_CLEAR_LOGS' });
}

export async function fetchDiagnosticLogs(limit = 500): Promise<UiDiagnosticLogsResponse> {
  try {
    const res = await sendUiMessage<UiDiagnosticLogsResponse & { error?: string }>({
      type: 'UI_GET_DIAGNOSTIC_LOGS',
      limit,
    });
    if (res && Array.isArray(res.logs)) {
      return res;
    }
  } catch {
    // Fall back to direct IDB read on same extension origin
  }
  const [logs, stats] = await Promise.all([getDiagnosticLogs(limit), getCacheStats()]);
  return { logs, totalCount: stats.diagnosticLogEntries ?? logs.length };
}

export async function requestClearDiagnosticLogs(): Promise<{ ok: boolean }> {
  return sendUiMessage<{ ok: boolean }>({ type: 'UI_CLEAR_DIAGNOSTIC_LOGS' });
}

async function probeClientEnvironmentForExport(): Promise<
  Extract<UiRequestMessage, { type: 'UI_EXPORT_DIAGNOSTICS' }>['clientEnvironment']
> {
  const nav = navigator as Navigator & {
    deviceMemory?: number;
    gpu?: {
      requestAdapter: () => Promise<{
        features?: { has?: (name: string) => boolean };
        info?: Record<string, unknown>;
        requestAdapterInfo?: () => Promise<Record<string, unknown>>;
      } | null>;
    };
  };

  let webgpuAvailable = false;
  let hasShaderF16 = false;
  let adapterInfo: Record<string, string> | undefined;

  try {
    const adapter = await nav.gpu?.requestAdapter();
    if (adapter) {
      webgpuAvailable = true;
      hasShaderF16 = Boolean(adapter.features?.has?.('shader-f16'));
      const rawInfo = adapter.info ?? (await adapter.requestAdapterInfo?.());
      if (rawInfo && typeof rawInfo === 'object') {
        const picked: Record<string, string> = {};
        for (const key of ['vendor', 'architecture', 'device', 'description']) {
          const val = rawInfo[key];
          if (typeof val === 'string' && val.trim()) {
            picked[key] = val.trim();
          }
        }
        if (Object.keys(picked).length > 0) adapterInfo = picked;
      }
    }
  } catch {
    // Ignore GPU probe failure
  }

  return {
    userAgent: nav.userAgent,
    platform: nav.platform,
    language: nav.language,
    hardwareConcurrency: typeof nav.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : null,
    deviceMemoryGb: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : null,
    webgpuAvailable,
    hasShaderF16,
    adapterInfo,
  };
}

async function inspectTransformersCacheFromUi(): Promise<{
  fileCount: number;
  totalBytes: number;
  files: DiagnosticCacheInventoryItem[];
}> {
  if (typeof caches === 'undefined') {
    return { fileCount: 0, totalBytes: 0, files: [] };
  }
  try {
    const exists = await caches.has('transformers-cache');
    if (!exists) {
      return { fileCount: 0, totalBytes: 0, files: [] };
    }
    const cache = await caches.open('transformers-cache');
    const keys = await cache.keys();
    const files: DiagnosticCacheInventoryItem[] = [];
    let totalBytes = 0;
    for (const req of keys) {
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
          totalBytes += sizeBytes;
        }
      } catch {
        // Ignore single entry error
      }
      files.push({ repo, file, sizeBytes });
    }
    return { fileCount: files.length, totalBytes, files };
  } catch {
    return { fileCount: 0, totalBytes: 0, files: [] };
  }
}

export async function requestExportDiagnostics(
  redactionMode: DiagnosticRedactionMode
): Promise<UiExportDiagnosticsResponse> {
  const clientEnvironment = await probeClientEnvironmentForExport();
  let swError: string | undefined;

  try {
    const res = await sendUiMessage<Partial<UiExportDiagnosticsResponse> & { error?: string }>({
      type: 'UI_EXPORT_DIAGNOSTICS',
      redactionMode,
      clientEnvironment,
    });
    if (res && res.bundle && res.bundle.summary && res.filename) {
      return { filename: res.filename, bundle: res.bundle };
    }
    swError = res?.error ?? 'Service worker returned an empty export response';
  } catch (err) {
    swError = err instanceof Error ? err.message : String(err);
  }

  // Direct same-origin fallback (e.g. if SW had not reloaded yet after an extension update)
  const [rules, settings, cacheStats, recentActivity, events, transformersCache, snap] =
    await Promise.all([
      getRules(),
      getSettings(),
      getCacheStats(),
      getActivityLogs(300),
      getDiagnosticLogs(4000),
      inspectTransformersCacheFromUi(),
      fetchUiSnapshot().catch(() => null),
    ]);

  const fallbackEvents = [
    createDiagnosticEntry(
      'ui',
      'lifecycle',
      'warn',
      'export_used_ui_fallback',
      `Service worker export unavailable (${swError ?? 'unknown'}); assembled directly from local extension storage. Reload the extension in chrome://extensions if newly updated.`
    ),
    ...events,
  ];

  const manifest = chrome.runtime.getManifest?.();
  const pack = getModelPack(settings.modelPack);
  const bundle = buildDiagnosticExportBundle({
    redactionMode,
    rules,
    recentActivity,
    eventsNewestFirst: fallbackEvents,
    environment: {
      extensionName: manifest?.name ?? 'YoutubeOne',
      extensionVersion: APP_VERSION,
      buildMode: snap?.modelStatus.buildMode ?? __BUILD_MODE__,
      userAgent: clientEnvironment?.userAgent ?? navigator.userAgent ?? 'unknown',
      platform: clientEnvironment?.platform ?? navigator.platform ?? 'unknown',
      language: clientEnvironment?.language ?? navigator.language ?? 'unknown',
      hardwareConcurrency:
        clientEnvironment?.hardwareConcurrency ?? navigator.hardwareConcurrency ?? null,
      deviceMemoryGb: clientEnvironment?.deviceMemoryGb ?? null,
      crossOriginIsolated: typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated,
      webgpu: {
        available:
          clientEnvironment?.webgpuAvailable ?? snap?.modelStatus.webgpuAvailable ?? false,
        hasShaderF16: clientEnvironment?.hasShaderF16,
        adapterInfo: clientEnvironment?.adapterInfo,
      },
      modelStatus: snap?.modelStatus ?? {
        state: 'uninitialized',
        buildMode: __BUILD_MODE__,
        modelPack: settings.modelPack,
        modelId: pack.repoId,
        activeBackend: 'keyword-only',
        webgpuAvailable: clientEnvironment?.webgpuAvailable ?? false,
        downloadProgress: 0,
        bundledModels: [],
      },
      settings,
      sessionStats: snap?.stats,
      cacheStats,
      transformersCache,
    },
  });

  return {
    filename: buildDiagnosticExportFilename(redactionMode),
    bundle,
  };
}

export function requestClearEmbeddings(): Promise<{ ok: boolean }> {
  return sendUiMessage<{ ok: boolean }>({ type: 'UI_CLEAR_EMBEDDINGS' });
}

export function requestDownloadModelPack(modelPack: ModelPackId): Promise<{ ok: boolean }> {
  return sendUiMessage<{ ok: boolean }>({ type: 'UI_DOWNLOAD_MODELS', modelPack });
}

export function requestPauseModelDownload(): Promise<{ ok: boolean }> {
  return sendUiMessage<{ ok: boolean }>({ type: 'UI_PAUSE_MODEL_DOWNLOAD' });
}

export function requestResumeModelDownload(modelPack?: ModelPackId): Promise<{ ok: boolean }> {
  return sendUiMessage<{ ok: boolean }>({ type: 'UI_RESUME_MODEL_DOWNLOAD', modelPack });
}

export function requestCancelModelDownload(): Promise<{ ok: boolean }> {
  return sendUiMessage<{ ok: boolean }>({ type: 'UI_CANCEL_MODEL_DOWNLOAD' });
}

export function requestClearModelCache(): Promise<UiClearModelCacheResponse> {
  return sendUiMessage<UiClearModelCacheResponse>({ type: 'UI_CLEAR_MODEL_CACHE' });
}

export function requestTestRule(
  rule: Rule,
  sampleText: string,
  sampleImageBase64?: string,
  sampleUrl?: string
): Promise<TestRuleResultPayload> {
  return sendUiMessage({
    type: 'UI_TEST_RULE',
    rule,
    sampleUrl: sampleUrl?.trim() || undefined,
    sampleText,
    sampleImageBase64,
  });
}

export async function requestClassifyKeywordsVisual(
  keywords: string[]
): Promise<UiClassifyKeywordsVisualResponse> {
  const cleaned = keywords.map((k) => k.trim()).filter(Boolean);
  if (cleaned.length === 0) {
    return { anyVisual: true, perKeyword: [], source: 'fallback' };
  }
  try {
    const res = await sendUiMessage<UiClassifyKeywordsVisualResponse | undefined>({
      type: 'UI_CLASSIFY_KEYWORDS_VISUAL',
      keywords: cleaned,
    });
    if (res && typeof res.anyVisual === 'boolean' && Array.isArray(res.perKeyword)) {
      return res;
    }
  } catch {
    // Fall back cleanly if service worker is waking up or unavailable in unit tests
  }
  return fallbackClassifyKeywordsVisual(cleaned);
}

export function openDashboardTab(): void {
  if (chrome.runtime.openOptionsPage) {
    void chrome.runtime.openOptionsPage();
  } else {
    window.open(chrome.runtime.getURL('ui/dashboard/index.html'), '_blank');
  }
}

export function openYouTubeTab(): void {
  if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
    void chrome.tabs.create({ url: 'https://www.youtube.com/' });
  } else {
    window.open('https://www.youtube.com/', '_blank', 'noopener,noreferrer');
  }
}
