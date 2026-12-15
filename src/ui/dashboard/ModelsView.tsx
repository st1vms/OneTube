import React, { useEffect, useState } from 'react';
import { MODEL_CATALOG } from '../../shared/model-catalog';
import { saveSettings } from '../../shared/storage';
import type {
  CacheStats,
  DownloadFileProgress,
  ExtensionSettings,
  HardwareBackend,
  ModelDownloadPhase,
  ModelPackId,
  ModelStatus,
} from '../../shared/types';
import {
  requestCancelModelDownload,
  requestClearEmbeddings,
  requestClearModelCache,
  requestDownloadModelPack,
  requestPauseModelDownload,
  requestResumeModelDownload,
} from '../shared/api';
import { UiIcon, type UiIconName } from '../shared/Icons';

interface ModelsViewProps {
  settings: ExtensionSettings;
  modelStatus: ModelStatus;
  cacheStats: CacheStats;
  advancedMode: boolean;
  onRefresh: () => Promise<void>;
}

const FRIENDLY_PACK_COPY: Record<
  ModelPackId,
  { title: string; summary: string; tag: string }
> = {
  'multilingual-lite': {
    title: 'Recommended (Smart & Visual)',
    summary:
      'Understands titles, captions, thumbnails, and video scenes across 100+ languages (EmbeddingGemma + multilingual SigLIP 2).',
    tag: 'Best for most computers',
  },
  'text-only-lite': {
    title: 'Fast & Lightweight (Text Only)',
    summary:
      'Smallest download (~209 MB) for older laptops. Smart EmbeddingGemma matching on titles, channels, descriptions, and captions across 100+ languages.',
    tag: 'Lowest memory',
  },
  'multilingual-balanced': {
    title: 'High Precision (q8 Text + WebGPU Visual)',
    summary:
      'Higher-precision 8-bit EmbeddingGemma text AI + FP16 WebGPU (or q4 CPU fallback) SigLIP 2 visual scanning for maximum accuracy.',
    tag: 'Highest precision',
  },
};

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '—';
  if (bytesPerSec < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytesPerSec / 1024))} KB/s`;
  }
  return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
}

function formatEta(etaSeconds: number | null | undefined, state: ModelStatus['state']): string {
  if (state === 'paused') return 'Paused';
  if (state === 'loading') return 'Initializing';
  if (etaSeconds === null || etaSeconds === undefined || !Number.isFinite(etaSeconds)) {
    return 'Calculating...';
  }
  if (etaSeconds <= 1) return 'Almost done';
  if (etaSeconds < 60) return `~${Math.round(etaSeconds)}s`;
  const mins = Math.floor(etaSeconds / 60);
  const secs = Math.round(etaSeconds % 60);
  return secs > 0 ? `~${mins}m ${secs}s` : `~${mins}m`;
}

function formatDownloadPhaseLabel(
  phase: ModelDownloadPhase | undefined,
  state: ModelStatus['state']
): string {
  if (state === 'paused') return 'Download paused — progress saved locally';
  if (state === 'deleting') return 'Removing cached model files';
  switch (phase) {
    case 'preparing':
      return 'Preparing Smart AI download...';
    case 'paused':
      return 'Download paused — progress saved locally';
    case 'verifying':
      return 'Verifying cached files...';
    case 'initializing_text':
      return 'Initializing EmbeddingGemma text engine...';
    case 'initializing_vision':
      return 'Initializing SigLIP 2 vision engine...';
    case 'warming_up':
      return 'Finalizing Smart AI runtime & rules...';
    default:
      return state === 'loading' ? 'Loading local AI runtime...' : 'Downloading model weights in parallel...';
  }
}

function fileStatusLabel(f: DownloadFileProgress): string {
  switch (f.status) {
    case 'cached':
      return 'Cached';
    case 'done':
      return 'Done';
    case 'downloading':
      return f.speedBytesPerSec && f.speedBytesPerSec > 0
        ? formatSpeed(f.speedBytesPerSec)
        : `${f.progress}%`;
    case 'paused':
      return `Paused (${f.progress}%)`;
    case 'error':
      return 'Error';
    default:
      return 'Queued';
  }
}

function friendlyStatusCopy(status: ModelStatus, aiEnabled: boolean): {
  title: string;
  detail: string;
  badgeText: string;
  badgeClass: string;
} {
  if (status.state === 'deleting') {
    return {
      title: 'Deleting downloaded models...',
      detail: status.downloadFile || 'Removing cached AI model weights from local browser storage.',
      badgeText: `${status.downloadProgress}%`,
      badgeClass: 'badge-hide',
    };
  }
  if (!aiEnabled && status.state !== 'paused' && status.state !== 'downloading') {
    return {
      title: 'Word matching only',
      detail: 'Smart AI is turned off. Exact and similar keywords still work instantaneously.',
      badgeText: 'Basic Mode',
      badgeClass: 'badge-neutral',
    };
  }
  switch (status.state) {
    case 'ready':
      return {
        title: status.visionReady
          ? 'Smart AI is ready (Text + Visual)'
          : 'Smart AI is ready (Text Only)',
        detail: status.warning
          ? `Text AI is active, but visual scanning could not load: ${status.warning}`
          : 'AI analysis runs on your device with no developer servers or tracking.',
        badgeText: status.visionReady ? 'Text + Visual' : 'Ready',
        badgeClass: 'badge-success',
      };
    case 'downloading':
      return {
        title: 'Downloading Smart AI...',
        detail: 'Parallel resumable download — pause, resume, or cancel anytime without losing progress.',
        badgeText: `${status.downloadProgress}%`,
        badgeClass: 'badge-highlight',
      };
    case 'paused':
      return {
        title: 'Smart AI download paused',
        detail: 'Progress is saved locally on your computer. Resume anytime or cancel to clear partial files.',
        badgeText: `Paused · ${status.downloadProgress}%`,
        badgeClass: 'badge-warn',
      };
    case 'loading':
      return {
        title: 'Switching / warming up Smart AI...',
        detail: status.downloadFile || 'Loading local model files into memory.',
        badgeText: `${Math.max(1, status.downloadProgress)}%`,
        badgeClass: 'badge-highlight',
      };
    case 'not_downloaded':
      return {
        title: 'Smart AI is ready to set up',
        detail:
          'Word matching already works. Pick a mode below to download Smart AI once for visual and related-topic matching.',
        badgeText: 'Not set up yet',
        badgeClass: 'badge-warn',
      };
    case 'error':
      return {
        title: 'Smart AI ran into a snag',
        detail: 'Word matching is still working normally. You can retry setting up Smart AI below.',
        badgeText: 'Needs attention',
        badgeClass: 'badge-hide',
      };
    default:
      return {
        title: 'Checking Smart AI...',
        detail: 'One moment while we check your local files.',
        badgeText: 'Checking',
        badgeClass: 'badge-neutral',
      };
  }
}

export function ModelsView({
  settings,
  modelStatus,
  cacheStats,
  advancedMode,
  onRefresh,
}: ModelsViewProps): React.JSX.Element {
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [filesExpanded, setFilesExpanded] = useState<boolean>(true);
  const [cacheFeedback, setCacheFeedback] = useState<{
    kind: 'info' | 'warn';
    text: string;
  } | null>(null);

  const isDeleting = modelStatus.state === 'deleting' || busyAction === 'models';
  const isModelBusy =
    isDeleting || modelStatus.state === 'downloading' || modelStatus.state === 'loading';

  // Poll faster right inside ModelsView while downloading, loading, or deleting so telemetry updates live
  useEffect(() => {
    if (
      busyAction !== 'models' &&
      modelStatus.state !== 'downloading' &&
      modelStatus.state !== 'loading'
    ) {
      return;
    }
    const id = window.setInterval(() => {
      void onRefresh();
    }, 250);
    return () => window.clearInterval(id);
  }, [busyAction, modelStatus.state, onRefresh]);

  const updateSetting = async (patch: Partial<ExtensionSettings>) => {
    await saveSettings(patch);
    await onRefresh();
  };

  const handleSelectAndDownload = async (packId: ModelPackId) => {
    setCacheFeedback(null);
    setBusyAction(`download:${packId}`);
    try {
      await requestDownloadModelPack(packId);
      await onRefresh();
    } finally {
      setBusyAction(null);
    }
  };

  const handlePauseDownload = async () => {
    setBusyAction('pause');
    try {
      await requestPauseModelDownload();
      await onRefresh();
    } finally {
      setBusyAction(null);
    }
  };

  const handleResumeDownload = async (packId?: ModelPackId) => {
    setCacheFeedback(null);
    setBusyAction('resume');
    try {
      await requestResumeModelDownload(packId);
      await onRefresh();
    } finally {
      setBusyAction(null);
    }
  };

  const handleCancelDownload = async () => {
    setBusyAction('cancel');
    try {
      await requestCancelModelDownload();
      await onRefresh();
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearEmbeddings = async () => {
    setCacheFeedback(null);
    setBusyAction('embeddings');
    try {
      await requestClearEmbeddings();
      await onRefresh();
      setCacheFeedback({
        kind: 'info',
        text: 'Cleared cached video and topic embeddings.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearModels = async () => {
    setCacheFeedback(null);
    setBusyAction('models');
    try {
      const res = await requestClearModelCache();
      await onRefresh();
      if (res?.error) {
        setCacheFeedback({
          kind: 'warn',
          text: `Could not completely clear downloaded models: ${res.error}`,
        });
      } else if (res && res.deletedFiles > 0) {
        setCacheFeedback({
          kind: 'info',
          text: `Deleted ${res.deletedFiles} downloaded model file${res.deletedFiles === 1 ? '' : 's'} (${formatBytes(res.freedBytes)} freed).`,
        });
      } else {
        setCacheFeedback({
          kind: 'info',
          text: 'Downloaded model cache is already empty (0 files).',
        });
      }
    } catch (err) {
      setCacheFeedback({
        kind: 'warn',
        text: `Failed to delete models: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const packs = [
    MODEL_CATALOG['multilingual-lite'],
    MODEL_CATALOG['text-only-lite'],
    MODEL_CATALOG['multilingual-balanced'],
  ];
  const statusCopy = friendlyStatusCopy(modelStatus, settings.aiEnabled);
  const cachedPacks = modelStatus.cachedPacks ?? [];
  const cacheFileCount = modelStatus.cacheFileCount ?? 0;
  const cacheTotalBytes = modelStatus.cacheTotalBytes ?? 0;

  const isPackBundled = (packId: ModelPackId) => {
    const pack = MODEL_CATALOG[packId];
    return (
      modelStatus.bundledModels.includes(pack.textRepoId) &&
      (!pack.visionRepoId || modelStatus.bundledModels.includes(pack.visionRepoId))
    );
  };
  const isPackInstalled = (packId: ModelPackId) =>
    isPackBundled(packId) || cachedPacks.includes(packId);
  const hasAnyInstalledPack = packs.some((p) => isPackInstalled(p.id));
  const canDeleteModels =
    !isDeleting &&
    busyAction === null &&
    (cacheFileCount > 0 ||
      cachedPacks.length > 0 ||
      modelStatus.state === 'ready' ||
      modelStatus.state === 'downloading' ||
      modelStatus.state === 'paused' ||
      modelStatus.state === 'loading' ||
      modelStatus.state === 'error');

  const downloadDetails = modelStatus.downloadDetails;
  const activePack = MODEL_CATALOG[downloadDetails?.packId ?? modelStatus.modelPack];
  const activePackCopy = FRIENDLY_PACK_COPY[activePack?.id ?? modelStatus.modelPack];
  const showRichTransferPanel =
    modelStatus.state === 'downloading' ||
    modelStatus.state === 'paused' ||
    modelStatus.state === 'loading';
  const effectivePhase = downloadDetails?.phase ?? modelStatus.loadPhase;
  const hasVisionStage = Boolean(activePack?.supportsVision);
  const isLoadingState = modelStatus.state === 'loading';
  const stageDownloadDone =
    isLoadingState ||
    effectivePhase === 'verifying' ||
    effectivePhase === 'initializing_text' ||
    effectivePhase === 'initializing_vision' ||
    effectivePhase === 'warming_up' ||
    (downloadDetails !== undefined &&
      downloadDetails.totalFiles > 0 &&
      downloadDetails.completedFiles === downloadDetails.totalFiles);
  const stageTextDone =
    stageDownloadDone &&
    hasVisionStage &&
    (effectivePhase === 'initializing_vision' || effectivePhase === 'warming_up');
  const stageTextActive = stageDownloadDone && !stageTextDone;
  const stageVisionDone = false;
  const stageVisionActive = hasVisionStage && stageTextDone;
  const allBytesDownloaded = Boolean(
    downloadDetails &&
      downloadDetails.totalBytes > 0 &&
      downloadDetails.loadedBytes >= downloadDetails.totalBytes
  );
  const downloadedBytesPct =
    downloadDetails && downloadDetails.totalBytes > 0
      ? Math.min(100, Math.round((downloadDetails.loadedBytes / downloadDetails.totalBytes) * 100))
      : modelStatus.downloadProgress;

  return (
    <>
      <div className="section-header">
        <div className="section-header-top">
          <h1 className="section-title">Smart AI</h1>
          {advancedMode && (
            <div className="section-header-actions">
              <span className="badge badge-neutral">
                Build:{' '}
                {modelStatus.buildMode === 'bundled' ? 'Offline Bundled' : 'Chrome Web Store Slim'}
              </span>
            </div>
          )}
        </div>
        <p className="section-subtitle">
          AI analysis runs on your device with no developer servers or tracking. Your rules and
          activity history are never sent to the developer.
        </p>
      </div>

      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 10,
          }}
        >
          <div>
            <strong>{statusCopy.title}</strong>
            <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>
              {statusCopy.detail}
            </div>
            {advancedMode && (
              <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>
                Model: <code>{modelStatus.modelId}</code> · WebGPU:{' '}
                {modelStatus.webgpuAvailable ? 'Supported' : 'Unavailable (WASM SIMD)'} · Active:{' '}
                <strong>
                  {modelStatus.activeBackend === 'wasm' &&
                  modelStatus.wasmThreads &&
                  modelStatus.wasmThreads > 1
                    ? `wasm (${modelStatus.wasmThreads}T)`
                    : modelStatus.activeBackend}
                  {modelStatus.textBackend &&
                  modelStatus.visionReady &&
                  modelStatus.textBackend !== modelStatus.activeBackend
                    ? ` (Text: ${
                        modelStatus.textBackend === 'wasm' &&
                        modelStatus.wasmThreads &&
                        modelStatus.wasmThreads > 1
                          ? `wasm (${modelStatus.wasmThreads}T)`
                          : modelStatus.textBackend
                      } · Vision: ${modelStatus.activeBackend})`
                    : ''}
                </strong>{' '}
                · Vision:{' '}
                <strong>{modelStatus.visionReady ? 'Active' : 'Inactive'}</strong>
              </div>
            )}
          </div>
          <span className={`badge ${statusCopy.badgeClass}`}>{statusCopy.badgeText}</span>
        </div>

        {showRichTransferPanel && (
          <div className="download-panel" aria-live="polite">
            <div className="download-header">
              <div className="download-title-group">
                <strong style={{ fontSize: 13 }}>
                  {activePackCopy?.title ?? 'Smart AI Pack'} · {modelStatus.downloadProgress}%
                </strong>
                <span className="muted" style={{ fontSize: 12 }}>
                  {formatDownloadPhaseLabel(effectivePhase, modelStatus.state)}
                  {modelStatus.downloadFile ? ` — ${modelStatus.downloadFile}` : ''}
                </span>
              </div>

              <div className="download-controls">
                {modelStatus.state === 'downloading' && downloadDetails?.canPause !== false && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busyAction !== null}
                    onClick={() => void handlePauseDownload()}
                  >
                    <UiIcon name="pause" size={12} />
                    <span>Pause</span>
                  </button>
                )}
                {modelStatus.state === 'paused' && (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={busyAction !== null}
                    onClick={() => void handleResumeDownload(downloadDetails?.packId ?? modelStatus.modelPack)}
                  >
                    <UiIcon name="play" size={12} />
                    <span>Resume</span>
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-sm btn-hide"
                  disabled={busyAction !== null}
                  onClick={() => void handleCancelDownload()}
                >
                  <UiIcon name="x" size={12} />
                  <span>Cancel</span>
                </button>
              </div>
            </div>

            <div className="download-stepper" role="list" aria-label="Setup stages">
              <span
                role="listitem"
                className={`download-step ${
                  stageDownloadDone
                    ? 'download-step--done'
                    : modelStatus.state === 'paused'
                      ? 'download-step--paused'
                      : 'download-step--active'
                }`}
              >
                <UiIcon
                  name={stageDownloadDone ? 'check' : modelStatus.state === 'paused' ? 'pause' : 'download'}
                  size={11}
                />
                <span>1. Download Weights</span>
              </span>
              <span
                role="listitem"
                className={`download-step ${
                  stageTextDone
                    ? 'download-step--done'
                    : stageTextActive
                      ? 'download-step--active'
                      : ''
                }`}
              >
                <UiIcon
                  name={stageTextDone ? 'check' : stageTextActive ? 'loader' : 'type'}
                  size={11}
                  spin={stageTextActive}
                />
                <span>2. Load Text AI</span>
              </span>
              {hasVisionStage && (
                <span
                  role="listitem"
                  className={`download-step ${
                    stageVisionDone
                      ? 'download-step--done'
                      : stageVisionActive
                        ? 'download-step--active'
                        : ''
                  }`}
                >
                  <UiIcon
                    name={stageVisionDone ? 'check' : stageVisionActive ? 'loader' : 'image'}
                    size={11}
                    spin={stageVisionActive}
                  />
                  <span>3. Load Vision AI</span>
                </span>
              )}
            </div>

            <div className="progress-bar progress-bar--lg">
              <div
                className={`progress-bar-fill ${
                  modelStatus.state === 'paused'
                    ? 'progress-bar-fill--paused'
                    : modelStatus.state === 'loading'
                      ? 'progress-bar-fill--loading'
                      : 'progress-bar-fill--shimmer'
                }`}
                style={{
                  width: `${Math.max(4, modelStatus.downloadProgress)}%`,
                }}
              />
            </div>

            {downloadDetails && (
              <>
                <div className="download-metrics-grid">
                  <div className="download-metric-tile">
                    <span className="download-metric-label">
                      <UiIcon name="download" size={11} />
                      <span>Downloaded</span>
                    </span>
                    <span className="download-metric-value">
                      {isLoadingState && allBytesDownloaded
                        ? `${formatBytes(downloadDetails.totalBytes)} cached`
                        : `${formatBytes(downloadDetails.loadedBytes)} / ${formatBytes(downloadDetails.totalBytes)}`}
                    </span>
                    <span className="download-metric-sub">
                      {isLoadingState && allBytesDownloaded
                        ? '100% downloaded'
                        : `${downloadedBytesPct}% complete`}
                    </span>
                  </div>

                  <div className="download-metric-tile">
                    <span className="download-metric-label">
                      <UiIcon name="zap" size={11} />
                      <span>Speed</span>
                    </span>
                    <span className="download-metric-value">
                      {modelStatus.state === 'paused'
                        ? 'Paused'
                        : isLoadingState
                          ? 'Local cache'
                          : formatSpeed(downloadDetails.speedBytesPerSec)}
                    </span>
                    <span className="download-metric-sub">
                      {modelStatus.state === 'downloading'
                        ? `${Math.max(1, downloadDetails.activeConnections)} parallel stream${downloadDetails.activeConnections === 1 ? '' : 's'}`
                        : modelStatus.state === 'paused'
                          ? 'Saved on disk'
                          : effectivePhase === 'initializing_vision'
                            ? 'Loading Vision AI'
                            : effectivePhase === 'warming_up'
                              ? 'Finalizing rules'
                              : 'Loading Text AI'}
                    </span>
                  </div>

                  <div className="download-metric-tile">
                    <span className="download-metric-label">
                      <UiIcon name="clock" size={11} />
                      <span>Time Left</span>
                    </span>
                    <span className="download-metric-value">
                      {formatEta(downloadDetails.etaSeconds, modelStatus.state)}
                    </span>
                    <span className="download-metric-sub">
                      {modelStatus.state === 'paused'
                        ? 'Resume anytime'
                        : isLoadingState
                          ? 'Preparing runtime'
                          : 'Estimated'}
                    </span>
                  </div>

                  <div className="download-metric-tile">
                    <span className="download-metric-label">
                      <UiIcon name="file-text" size={11} />
                      <span>Files</span>
                    </span>
                    <span className="download-metric-value">
                      {downloadDetails.completedFiles} / {downloadDetails.totalFiles}
                    </span>
                    <span className="download-metric-sub">
                      {downloadDetails.cachedFiles > 0
                        ? `${downloadDetails.cachedFiles} from cache`
                        : isLoadingState
                          ? 'All files ready'
                          : 'Hugging Face Hub'}
                    </span>
                  </div>
                </div>

                {downloadDetails.files.length > 0 && (
                  <div className="download-files-section">
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost download-files-toggle"
                      aria-expanded={filesExpanded}
                      onClick={() => setFilesExpanded((prev) => !prev)}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <UiIcon
                          name="chevron-right"
                          size={12}
                          className={`download-chevron ${filesExpanded ? 'download-chevron--open' : ''}`}
                        />
                        <span>
                          File Breakdown ({downloadDetails.completedFiles}/{downloadDetails.totalFiles} ready)
                        </span>
                      </span>
                      <span className="muted" style={{ fontSize: 11 }}>
                        {filesExpanded ? 'Hide' : 'Show'}
                      </span>
                    </button>

                    {filesExpanded && (
                      <div className="download-file-list">
                        {downloadDetails.files.map((file) => {
                          const isDone = file.status === 'cached' || file.status === 'done';
                          const isPausedFile = file.status === 'paused';
                          const fileIcon: UiIconName = isDone
                            ? 'check'
                            : file.status === 'downloading'
                              ? 'loader'
                              : isPausedFile
                                ? 'pause'
                                : 'clock';
                          return (
                            <div key={file.id} className="download-file-row">
                              <div className="download-file-row-top">
                                <span className="download-file-label" title={file.file}>
                                  <UiIcon
                                    name={fileIcon}
                                    size={11}
                                    spin={file.status === 'downloading'}
                                  />
                                  <span>{file.label}</span>
                                </span>
                                <span className="download-file-stats">
                                  <span>
                                    {formatBytes(file.loadedBytes)} / {formatBytes(file.totalBytes)}
                                  </span>
                                  <span
                                    className={`badge ${
                                      isDone
                                        ? 'badge-success'
                                        : file.status === 'downloading'
                                          ? 'badge-highlight'
                                          : isPausedFile
                                            ? 'badge-warn'
                                            : 'badge-neutral'
                                    }`}
                                    style={{ padding: '1px 6px', fontSize: 10 }}
                                  >
                                    {fileStatusLabel(file)}
                                  </span>
                                </span>
                              </div>
                              <div className="download-file-bar">
                                <div
                                  className={`download-file-bar-fill ${
                                    isDone
                                      ? 'download-file-bar-fill--done'
                                      : isPausedFile
                                        ? 'download-file-bar-fill--paused'
                                        : ''
                                  }`}
                                  style={{ width: `${Math.max(isDone ? 100 : 2, file.progress)}%` }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {modelStatus.state === 'deleting' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {modelStatus.downloadFile && (
              <div className="muted" style={{ fontSize: 12 }}>
                {modelStatus.downloadFile} ({modelStatus.downloadProgress}%)
              </div>
            )}
            <div className="progress-bar">
              <div
                className="progress-bar-fill"
                style={{
                  width: `${Math.max(6, modelStatus.downloadProgress)}%`,
                  background: 'var(--hide)',
                }}
              />
            </div>
          </div>
        )}

        {modelStatus.warning && (
          <div className="banner banner-warn">
            <strong>Vision AI Notice:</strong> {modelStatus.warning}
          </div>
        )}

        {modelStatus.error && (
          <div className="banner banner-warn">
            <strong>Details:</strong> {modelStatus.error}
          </div>
        )}

        {settings.aiEnabled && (hasAnyInstalledPack || modelStatus.state === 'ready') && (
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 10,
              paddingTop: 10,
              borderTop: '1px solid var(--border)',
            }}
          >
            <div>
              <div style={{ fontWeight: 600, fontSize: 13 }}>Active Smart AI model</div>
              <div className="muted" style={{ fontSize: 12 }}>
                Switch instantly between installed models or download another mode.
              </div>
            </div>
            <select
              className="select"
              style={{ width: 'auto', minWidth: 260 }}
              aria-label="Active Smart AI model"
              value={settings.modelPack}
              disabled={isModelBusy || busyAction !== null}
              onChange={(e) => {
                const nextPack = e.target.value as ModelPackId;
                if (nextPack !== settings.modelPack || modelStatus.state !== 'ready') {
                  void handleSelectAndDownload(nextPack);
                }
              }}
            >
              {packs.map((pack) => {
                const copy = FRIENDLY_PACK_COPY[pack.id];
                const suffix = isPackBundled(pack.id)
                  ? 'Built-in'
                  : isPackInstalled(pack.id)
                    ? 'Installed'
                    : `Download ~${pack.estimatedDownloadMb} MB`;
                return (
                  <option key={pack.id} value={pack.id}>
                    {copy.title} ({suffix})
                  </option>
                );
              })}
            </select>
          </div>
        )}

        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            paddingTop: 10,
            borderTop: '1px solid var(--border)',
          }}
        >
          <div>
            <div style={{ fontWeight: 600, fontSize: 13 }}>Use Smart AI understanding</div>
            <div className="muted" style={{ fontSize: 12 }}>
              Turn off if you only want simple exact-word matching.
            </div>
          </div>
          <label className="switch">
            <input
              type="checkbox"
              checked={settings.aiEnabled}
              disabled={isDeleting}
              onChange={(e) => void updateSetting({ aiEnabled: e.target.checked })}
            />
            <span className="switch-track" />
          </label>
        </div>
      </div>

      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong>Choose Smart AI Mode</strong>
          {hasAnyInstalledPack && (
            <span className="muted" style={{ fontSize: 12 }}>
              Installed models switch locally without re-downloading
            </span>
          )}
        </div>
        <div className="grid-2">
          {packs.map((pack) => {
            const copy = FRIENDLY_PACK_COPY[pack.id];
            const isSelected = settings.modelPack === pack.id;
            const isBundled = isPackBundled(pack.id);
            const isInstalled = isPackInstalled(pack.id);
            const isReadyActive =
              isSelected &&
              settings.aiEnabled &&
              modelStatus.state === 'ready' &&
              (!pack.supportsVision || Boolean(modelStatus.visionReady));
            const needsVisionRetry =
              isSelected &&
              settings.aiEnabled &&
              modelStatus.state === 'ready' &&
              pack.supportsVision &&
              !modelStatus.visionReady;
            const isLoadingThis =
              isSelected &&
              (modelStatus.state === 'downloading' || modelStatus.state === 'loading');
            const isPausedThis = isSelected && modelStatus.state === 'paused';

            const buttonLabel = isDeleting
              ? 'Deleting models...'
              : isReadyActive
                ? 'Active'
                : isPausedThis
                  ? `Resume Download (${modelStatus.downloadProgress}%)`
                  : needsVisionRetry
                    ? 'Retry Vision Setup'
                    : isLoadingThis
                      ? modelStatus.state === 'loading'
                        ? `Switching (${modelStatus.downloadProgress}%)...`
                        : `Downloading (${modelStatus.downloadProgress}%)...`
                      : isBundled
                        ? hasAnyInstalledPack
                          ? 'Switch to Built-in Mode'
                          : 'Use Built-in Mode'
                        : isInstalled
                          ? 'Switch to this Model'
                          : hasAnyInstalledPack
                            ? 'Download & Switch'
                            : 'Download & Use';

            const buttonIcon: UiIconName =
              isDeleting || isLoadingThis
                ? 'loader'
                : isReadyActive
                  ? 'check'
                  : isPausedThis
                    ? 'play'
                    : needsVisionRetry
                      ? 'refresh-cw'
                      : isBundled
                        ? hasAnyInstalledPack
                          ? 'arrow-left-right'
                          : 'zap'
                        : isInstalled
                          ? 'arrow-left-right'
                          : 'download';
            const buttonSpin = isDeleting || isLoadingThis;

            const buttonDisabled = isReadyActive || isModelBusy || busyAction !== null;

            return (
              <div
                key={pack.id}
                className="card-soft"
                style={{
                  borderColor: isSelected ? 'var(--accent)' : 'var(--border)',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  gap: 12,
                }}
              >
                <div>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 6,
                    }}
                  >
                    <strong>{copy.title}</strong>
                    <span className="badge badge-neutral">~{pack.estimatedDownloadMb} MB</span>
                  </div>
                  <p className="muted" style={{ fontSize: 12, margin: '6px 0 8px' }}>
                    {copy.summary}
                  </p>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <span className="badge badge-highlight">{copy.tag}</span>
                    {isReadyActive && <span className="badge badge-success">Active</span>}
                    {isPausedThis && (
                      <span className="badge badge-warn">
                        Paused ({modelStatus.downloadProgress}%)
                      </span>
                    )}
                    {isBundled ? (
                      <span className="badge badge-success">Built-in Offline</span>
                    ) : (
                      isInstalled && <span className="badge badge-success">Installed</span>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  className={`btn btn-sm ${isReadyActive || isLoadingThis || isDeleting ? '' : 'btn-primary'}`}
                  disabled={buttonDisabled}
                  onClick={() =>
                    void (isPausedThis
                      ? handleResumeDownload(pack.id)
                      : handleSelectAndDownload(pack.id))
                  }
                >
                  <UiIcon name={buttonIcon} size={13} spin={buttonSpin} />
                  <span>{buttonLabel}</span>
                </button>
              </div>
            );
          })}
        </div>

        <div
          className="muted"
          style={{
            fontSize: 11.5,
            lineHeight: 1.45,
            paddingTop: 10,
            borderTop: '1px solid var(--border)',
          }}
        >
          {modelStatus.buildMode === 'bundled'
            ? 'This bundled build includes Smart AI model files locally and does not connect to Hugging Face. '
            : <>Downloading a Smart AI pack connects directly to Hugging Face (
                <code>huggingface.co</code> / <code>hf.co</code>) to fetch public ONNX model files
                into browser storage. Hugging Face receives your IP address and standard browser
                request headers—never your rules, YouTube data, or activity.{' '}
              </>}
          EmbeddingGemma-300M is provided under Google&apos;s Gemma Terms of Use (
          <code>ai.google.dev/gemma/terms</code>) and Prohibited Use Policy (
          <code>ai.google.dev/gemma/prohibited_use_policy</code>); SigLIP 2 Base is licensed under
          Apache License 2.0.
        </div>
      </div>

      <div className="card request-policy-card">
        <div className="request-policy-header">
          <div style={{ flex: '1 1 280px' }}>
            <div className="request-policy-title">
              <UiIcon name="shield-check" size={16} />
              <span>YouTube Requests &amp; Privacy</span>
            </div>
            <div className="muted" style={{ fontSize: 12, marginTop: 4, lineHeight: 1.45 }}>
              OneVision relies on passive YouTube page data first, sends background card lookups
              without cookies, only enriches visible cards, and applies automatic rate limits.
              Tune how much background enrichment OneVision performs while you browse.
            </div>
          </div>
          <span
            className={`badge ${
              settings.pageDataOnlyMode
                ? 'badge-success'
                : settings.lowTrafficMode
                  ? 'badge-highlight'
                  : 'badge-neutral'
            }`}
          >
            {settings.pageDataOnlyMode
              ? 'Page-Data Only'
              : settings.lowTrafficMode
                ? 'Low-Traffic (Recommended)'
                : 'Standard (Rate-Limited)'}
          </span>
        </div>

        <div className="request-toggle-list">
          <div
            className={`card-soft request-toggle-card ${
              settings.pageDataOnlyMode ? 'request-toggle-card--active' : ''
            }`}
          >
            <div className="request-toggle-top">
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="request-toggle-heading">
                  <span>Page-Data-Only mode</span>
                  <span
                    className={`badge ${
                      settings.pageDataOnlyMode ? 'badge-success' : 'badge-neutral'
                    }`}
                  >
                    {settings.pageDataOnlyMode ? 'No background lookups' : 'Off by default'}
                  </span>
                </div>
                <div className="muted" style={{ fontSize: 12, marginTop: 4, lineHeight: 1.45 }}>
                  Stops all background <code>www.youtube.com</code> metadata and caption requests
                  while browsing Feed, Search, Up Next, Shorts, and Watch, and automatically
                  unregisters OneVision&apos;s header rule while enabled.
                </div>
              </div>
              <label
                className="switch"
                title={
                  settings.pageDataOnlyMode
                    ? 'Disable Page-Data-Only mode'
                    : 'Enable Page-Data-Only mode'
                }
              >
                <input
                  type="checkbox"
                  aria-label="Page-Data-Only mode"
                  checked={Boolean(settings.pageDataOnlyMode)}
                  onChange={(e) => void updateSetting({ pageDataOnlyMode: e.target.checked })}
                />
                <span className="switch-track" />
              </label>
            </div>

            <div className="request-tradeoff-grid">
              <div className="request-tradeoff-col">
                <span className="request-tradeoff-label request-tradeoff-label--on">
                  <UiIcon name="check" size={11} />
                  <span>Turn On when</span>
                </span>
                <span>
                  You want to stop background <code>www.youtube.com</code> lookups while browsing for
                  the lowest network footprint, lowest rate-limit risk, and fastest scrolling.
                  OneVision relies on data already loaded in the YouTube page (titles, channels, page
                  snippets, Live &amp; 18+ badges, and Watch/Shorts metadata) and may still fetch
                  thumbnails from <code>i.ytimg.com</code>, request captions for the video you are
                  watching from within the YouTube page, and run Live Rule Sandbox lookups you start.
                </span>
              </div>
              <div className="request-tradeoff-col">
                <span className="request-tradeoff-label request-tradeoff-label--off">
                  <UiIcon name="sliders" size={11} />
                  <span>Turn Off when</span>
                </span>
                <span>
                  You want OneVision to look up full video descriptions, uploader tags, YouTube
                  categories, and card captions for visible cards whenever YouTube&apos;s feed HTML
                  does not include them.
                </span>
              </div>
            </div>
          </div>

          <div
            className={`card-soft request-toggle-card ${
              settings.lowTrafficMode ? 'request-toggle-card--active' : ''
            }`}
          >
            <div className="request-toggle-top">
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="request-toggle-heading">
                  <span>Low-Traffic mode</span>
                  <span className="badge badge-highlight">Recommended</span>
                </div>
                <div className="muted" style={{ fontSize: 12, marginTop: 4, lineHeight: 1.45 }}>
                  Applies stricter pacing &amp; per-page budgets, scans 1 cover thumbnail per
                  visible card instead of 4 keyframes, and skips secondary <code>/next</code>{' '}
                  structured-info lookups on feed cards.
                </div>
              </div>
              <label
                className="switch"
                title={
                  settings.lowTrafficMode
                    ? 'Disable Low-Traffic mode'
                    : 'Enable Low-Traffic mode'
                }
              >
                <input
                  type="checkbox"
                  aria-label="Low-Traffic mode"
                  checked={Boolean(settings.lowTrafficMode)}
                  onChange={(e) => void updateSetting({ lowTrafficMode: e.target.checked })}
                />
                <span className="switch-track" />
              </label>
            </div>

            <div className="request-tradeoff-grid">
              <div className="request-tradeoff-col">
                <span className="request-tradeoff-label request-tradeoff-label--on">
                  <UiIcon name="check" size={11} />
                  <span>Turn On when</span>
                </span>
                <span>
                  You want the recommended balance of accuracy and minimal YouTube traffic—gentler
                  background request pacing, lower bandwidth, and single-cover thumbnail scanning
                  (<code>mqdefault.jpg</code>).
                </span>
              </div>
              <div className="request-tradeoff-col">
                <span className="request-tradeoff-label request-tradeoff-label--off">
                  <UiIcon name="sliders" size={11} />
                  <span>Turn Off when</span>
                </span>
                <span>
                  You want multi-frame thumbnail scanning (cover + 3 mid-video keyframes) and extra{' '}
                  <code>/next</code> structured video info (attached Games, Shows, Locations, and
                  Content-ID Music) on visible cards—still cookieless and rate-limited.
                </span>
              </div>
            </div>

            {settings.pageDataOnlyMode && (
              <div className="request-policy-note muted">
                While <strong>Page-Data-Only mode</strong> is On, background{' '}
                <code>www.youtube.com</code> lookups are already disabled;{' '}
                <strong>Low-Traffic mode</strong> still controls whether visual Smart AI scans 1
                cover thumbnail or 4 keyframes from <code>i.ytimg.com</code>.
              </div>
            )}
          </div>
        </div>
      </div>

      {advancedMode && (
        <div className="grid-2">
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>Hardware &amp; Sampling</strong>
              <span className="badge badge-neutral">Advanced</span>
            </div>

            <div className="field">
              <label className="field-label">Hardware Backend</label>
              <select
                className="select"
                value={settings.backendPreference}
                disabled={isDeleting}
                onChange={(e) =>
                  void updateSetting({ backendPreference: e.target.value as HardwareBackend })
                }
              >
                <option value="auto">Auto (WebGPU with WASM SIMD fallback)</option>
                <option value="webgpu">Prefer WebGPU (GPU accelerated)</option>
                <option value="wasm">Force WASM SIMD (CPU only)</option>
              </select>
            </div>

            <div className="field">
              <label className="field-label">
                Watch Video Frame Sampling Rate: <strong>{settings.watchSampleFps} FPS</strong>
              </label>
              <input
                type="range"
                min={0.25}
                max={2}
                step={0.25}
                value={settings.watchSampleFps}
                onChange={(e) =>
                  void updateSetting({ watchSampleFps: parseFloat(e.target.value) })
                }
              />
              <span className="field-hint">
                0.5 FPS checks 1 video frame every 2 seconds; higher rates respond faster but use
                more battery.
              </span>
            </div>
          </div>

          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>Local Cache &amp; Storage</strong>
              <span className="badge badge-neutral">Advanced</span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13 }}>
              <div>
                Downloaded model files:{' '}
                <strong>
                  {cacheFileCount} file{cacheFileCount === 1 ? '' : 's'} (
                  {formatBytes(cacheTotalBytes)})
                </strong>
              </div>
              <div>
                Cached video embeddings: <strong>{cacheStats.cachedVideos}</strong> /{' '}
                {settings.maxCachedVideos}
              </div>
              <div>
                Cached topic embeddings: <strong>{cacheStats.cachedRules}</strong>
              </div>
              <div>
                Stored activity entries: <strong>{cacheStats.logEntries}</strong> /{' '}
                {settings.maxLogEntries}
              </div>
              <div>
                Diagnostic log events: <strong>{cacheStats.diagnosticLogEntries ?? 0}</strong> /{' '}
                {settings.maxDiagnosticEntries}
              </div>
            </div>

            {isDeleting && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div className="muted" style={{ fontSize: 12 }}>
                  {modelStatus.downloadFile || 'Deleting downloaded model files...'} (
                  {modelStatus.downloadProgress}%)
                </div>
                <div className="progress-bar">
                  <div
                    className="progress-bar-fill"
                    style={{
                      width: `${Math.max(8, modelStatus.downloadProgress)}%`,
                      background: 'var(--hide)',
                    }}
                  />
                </div>
              </div>
            )}

            {!isDeleting && cacheFeedback && (
              <div
                className={`banner ${cacheFeedback.kind === 'warn' ? 'banner-warn' : 'banner-soft'}`}
                style={{ padding: '8px 10px', fontSize: 12 }}
              >
                {cacheFeedback.text}
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 'auto' }}>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busyAction !== null || isDeleting}
                onClick={() => void handleClearEmbeddings()}
              >
                <UiIcon
                  name={busyAction === 'embeddings' ? 'loader' : 'eraser'}
                  size={13}
                  spin={busyAction === 'embeddings'}
                />
                <span>
                  {busyAction === 'embeddings' ? 'Clearing...' : 'Clear Embedding Cache'}
                </span>
              </button>
              <button
                type="button"
                className="btn btn-sm btn-hide"
                disabled={!canDeleteModels}
                onClick={() => void handleClearModels()}
              >
                <UiIcon
                  name={isDeleting ? 'loader' : 'trash'}
                  size={13}
                  spin={isDeleting}
                />
                <span>
                  {isDeleting
                    ? `Deleting (${modelStatus.downloadProgress}%)...`
                    : 'Delete Downloaded Models'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
