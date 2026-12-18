import React, { useEffect, useState } from 'react';
import { useI18n } from '../../shared/i18n/react';
import {
  getCpuOnlyModelGuidance,
  MODEL_CATALOG,
  resolveModelPackCardState,
} from '../../shared/model-catalog';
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
import {
  DashboardToastStack,
  useDashboardToast,
  type ShowDashboardToastFn,
} from './DashboardToast';

interface ModelsViewProps {
  settings: ExtensionSettings;
  modelStatus: ModelStatus;
  cacheStats: CacheStats;
  advancedMode: boolean;
  onRefresh: () => Promise<void>;
  onShowToast?: ShowDashboardToastFn;
}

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

function formatEta(
  etaSeconds: number | null | undefined,
  state: ModelStatus['state'],
  t: (k: string) => string
): string {
  if (state === 'paused') return t('models.eta.paused');
  if (state === 'loading') return t('models.eta.loading');
  if (etaSeconds === null || etaSeconds === undefined || !Number.isFinite(etaSeconds)) {
    return t('models.eta.calculating');
  }
  if (etaSeconds <= 1) return t('models.eta.almostDone');
  if (etaSeconds < 60) return `~${Math.round(etaSeconds)}s`;
  const mins = Math.floor(etaSeconds / 60);
  const secs = Math.round(etaSeconds % 60);
  return secs > 0 ? `~${mins}m ${secs}s` : `~${mins}m`;
}

function formatDownloadPhaseLabel(
  phase: ModelDownloadPhase | undefined,
  state: ModelStatus['state'],
  t: (k: string) => string
): string {
  if (state === 'paused') return t('models.phase.paused');
  if (state === 'deleting') return t('models.phase.deleting');
  switch (phase) {
    case 'preparing':
      return t('models.phase.preparing');
    case 'paused':
      return t('models.phase.paused');
    case 'verifying':
      return t('models.phase.verifying');
    case 'initializing_text':
      return t('models.phase.initializingText');
    case 'initializing_vision':
      return t('models.phase.initializingVision');
    case 'warming_up':
      return t('models.phase.warmingUp');
    default:
      return state === 'loading'
        ? t('models.phase.loadingRuntime')
        : t('models.phase.downloadingParallel');
  }
}

function fileStatusLabel(
  f: DownloadFileProgress,
  t: (k: string, p?: Record<string, string | number>) => string
): string {
  switch (f.status) {
    case 'cached':
      return t('models.fileStatus.cached');
    case 'done':
      return t('models.fileStatus.done');
    case 'downloading':
      return f.speedBytesPerSec && f.speedBytesPerSec > 0
        ? formatSpeed(f.speedBytesPerSec)
        : `${f.progress}%`;
    case 'paused':
      return t('models.fileStatus.paused', { pct: f.progress });
    case 'error':
      return t('models.fileStatus.error');
    default:
      return t('models.fileStatus.queued');
  }
}

function friendlyStatusCopy(
  status: ModelStatus,
  aiEnabled: boolean,
  t: (k: string, p?: Record<string, string | number>) => string
): {
  title: string;
  detail: string;
  badgeText: string;
  badgeClass: string;
} {
  if (status.state === 'deleting') {
    return {
      title: t('models.status.deletingTitle'),
      detail: status.downloadFile || t('models.status.deletingDetail'),
      badgeText: `${status.downloadProgress}%`,
      badgeClass: 'badge-hide',
    };
  }
  if (!aiEnabled && status.state !== 'paused' && status.state !== 'downloading') {
    return {
      title: t('models.status.aiOffTitle'),
      detail: t('models.status.aiOffDetail'),
      badgeText: t('models.status.aiOffBadge'),
      badgeClass: 'badge-neutral',
    };
  }
  switch (status.state) {
    case 'ready':
      return {
        title: status.visionReady
          ? t('models.status.readyBothTitle')
          : t('models.status.readyTextTitle'),
        detail: status.warning
          ? t('models.status.readyWarningDetail', { warning: status.warning })
          : t('models.status.readyDetail'),
        badgeText: status.visionReady
          ? t('models.status.readyBothBadge')
          : t('models.status.readyTextBadge'),
        badgeClass: 'badge-success',
      };
    case 'downloading':
      return {
        title: t('models.status.downloadingTitle'),
        detail: t('models.status.downloadingDetail'),
        badgeText: `${status.downloadProgress}%`,
        badgeClass: 'badge-highlight',
      };
    case 'paused':
      return {
        title: t('models.status.pausedTitle'),
        detail: t('models.status.pausedDetail'),
        badgeText: t('models.status.pausedBadge', { pct: status.downloadProgress }),
        badgeClass: 'badge-warn',
      };
    case 'loading':
      return {
        title: t('models.status.loadingTitle'),
        detail: status.downloadFile || t('models.status.loadingDetail'),
        badgeText: `${Math.max(1, status.downloadProgress)}%`,
        badgeClass: 'badge-highlight',
      };
    case 'not_downloaded':
      return {
        title: t('models.status.notDownloadedTitle'),
        detail: t('models.status.notDownloadedDetail'),
        badgeText: t('models.status.notDownloadedBadge'),
        badgeClass: 'badge-warn',
      };
    case 'error':
      return {
        title: t('models.status.errorTitle'),
        detail: t('models.status.errorDetail'),
        badgeText: t('models.status.errorBadge'),
        badgeClass: 'badge-hide',
      };
    default:
      return {
        title: t('models.status.checkingTitle'),
        detail: t('models.status.checkingDetail'),
        badgeText: t('models.status.checkingBadge'),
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
  onShowToast,
}: ModelsViewProps): React.JSX.Element {
  const { t } = useI18n();
  const localToast = useDashboardToast();
  const notifyToast = onShowToast ?? localToast.showToast;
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
      const message = t('models.feedback.embeddingsCleared');
      setCacheFeedback({
        kind: 'info',
        text: message,
      });
      notifyToast(message, 'success');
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
        const message = t('models.feedback.modelsPartialError', { error: res.error });
        setCacheFeedback({
          kind: 'warn',
          text: message,
        });
        notifyToast(message, 'warn');
      } else if (res && res.deletedFiles > 0) {
        const message =
          res.deletedFiles === 1
            ? t('models.feedback.modelsDeletedOne', { size: formatBytes(res.freedBytes) })
            : t('models.feedback.modelsDeletedMany', {
                count: res.deletedFiles,
                size: formatBytes(res.freedBytes),
              });
        setCacheFeedback({
          kind: 'info',
          text: message,
        });
        notifyToast(message, 'success');
      } else {
        const message = t('models.feedback.modelsAlreadyEmpty');
        setCacheFeedback({
          kind: 'info',
          text: message,
        });
        notifyToast(message, 'info');
      }
    } catch (err) {
      const message = t('models.feedback.modelsDeleteFailed', {
        error: err instanceof Error ? err.message : String(err),
      });
      setCacheFeedback({
        kind: 'warn',
        text: message,
      });
      notifyToast(message, 'warn');
    } finally {
      setBusyAction(null);
    }
  };

  const packs = [
    MODEL_CATALOG['multilingual-lite'],
    MODEL_CATALOG['text-only-lite'],
    MODEL_CATALOG['multilingual-balanced'],
  ];
  const statusCopy = friendlyStatusCopy(modelStatus, settings.aiEnabled, t);
  const cpuGuidance = getCpuOnlyModelGuidance(modelStatus);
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
  const packCardStates = packs.map((pack) => ({
    pack,
    state: resolveModelPackCardState(
      {
        pack,
        selectedPackId: settings.modelPack,
        aiEnabled: settings.aiEnabled,
        modelStatus,
        isDeleting,
        isModelBusy,
        busyAction,
        hasAnyInstalledPack,
      },
      t
    ),
  }));
  const selectedPackCardState =
    packCardStates.find((entry) => entry.pack.id === settings.modelPack)?.state ??
    packCardStates[0]?.state;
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
  const activePackId = activePack?.id ?? modelStatus.modelPack;
  const activePackTitle = activePack ? t(`modelPack.${activePackId}.title`) : t('models.packFallbackTitle');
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
          <h1 className="section-title">{t('models.title')}</h1>
          {advancedMode && (
            <div className="section-header-actions">
              <span className="badge badge-neutral">
                {t('models.buildLabel')}{' '}
                {modelStatus.buildMode === 'bundled'
                  ? t('models.buildBundled')
                  : t('models.buildCws')}
              </span>
            </div>
          )}
        </div>
        <p className="section-subtitle">{t('models.subtitle')}</p>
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
                {t('models.tech.model')} <code>{modelStatus.modelId}</code> · {t('models.tech.webgpu')}{' '}
                {modelStatus.webgpuAvailable
                  ? t('models.tech.webgpuSupported')
                  : t('models.tech.webgpuUnavailable')}{' '}
                · {t('models.tech.active')}{' '}
                <strong>
                  {modelStatus.activeBackend === 'wasm' &&
                  modelStatus.wasmThreads &&
                  modelStatus.wasmThreads > 1
                    ? `wasm (${modelStatus.wasmThreads}T)`
                    : modelStatus.activeBackend}
                  {modelStatus.textBackend &&
                  modelStatus.visionReady &&
                  modelStatus.textBackend !== modelStatus.activeBackend
                    ? ` (${t('models.tech.text')} ${
                        modelStatus.textBackend === 'wasm' &&
                        modelStatus.wasmThreads &&
                        modelStatus.wasmThreads > 1
                          ? `wasm (${modelStatus.wasmThreads}T)`
                          : modelStatus.textBackend
                      } · ${t('models.tech.vision')} ${modelStatus.activeBackend})`
                    : ''}
                </strong>{' '}
                · {t('models.tech.visionLabel')}{' '}
                <strong>
                  {modelStatus.visionReady
                    ? t('models.tech.visionActive')
                    : t('models.tech.visionInactive')}
                </strong>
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
                  {activePackTitle} · {modelStatus.downloadProgress}%
                </strong>
                <span className="muted" style={{ fontSize: 12 }}>
                  {formatDownloadPhaseLabel(effectivePhase, modelStatus.state, t)}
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
                    <span>{t('action.pause')}</span>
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
                    <span>{t('action.resume')}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-sm btn-hide"
                  disabled={busyAction !== null}
                  onClick={() => void handleCancelDownload()}
                >
                  <UiIcon name="x" size={12} />
                  <span>{t('models.cancel')}</span>
                </button>
              </div>
            </div>

            <div className="download-stepper" role="list" aria-label={t('models.stepperAria')}>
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
                <span>{t('models.step1')}</span>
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
                <span>{t('models.step2')}</span>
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
                  <span>{t('models.step3')}</span>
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
                      <span>{t('models.metric.downloaded')}</span>
                    </span>
                    <span className="download-metric-value">
                      {isLoadingState && allBytesDownloaded
                        ? t('models.metric.cachedVal', { size: formatBytes(downloadDetails.totalBytes) })
                        : `${formatBytes(downloadDetails.loadedBytes)} / ${formatBytes(downloadDetails.totalBytes)}`}
                    </span>
                    <span className="download-metric-sub">
                      {isLoadingState && allBytesDownloaded
                        ? t('models.metric.downloadedPct100')
                        : t('models.metric.downloadedPct', { pct: downloadedBytesPct })}
                    </span>
                  </div>

                  <div className="download-metric-tile">
                    <span className="download-metric-label">
                      <UiIcon name="zap" size={11} />
                      <span>{t('models.metric.speed')}</span>
                    </span>
                    <span className="download-metric-value">
                      {modelStatus.state === 'paused'
                        ? t('models.eta.paused')
                        : isLoadingState
                          ? t('models.metric.localCache')
                          : formatSpeed(downloadDetails.speedBytesPerSec)}
                    </span>
                    <span className="download-metric-sub">
                      {modelStatus.state === 'downloading'
                        ? Math.max(1, downloadDetails.activeConnections) === 1
                          ? t('models.metric.parallelOne')
                          : t('models.metric.parallelMany', {
                              count: Math.max(1, downloadDetails.activeConnections),
                            })
                        : modelStatus.state === 'paused'
                          ? t('models.metric.savedOnDisk')
                          : effectivePhase === 'initializing_vision'
                            ? t('models.metric.loadingVision')
                            : effectivePhase === 'warming_up'
                              ? t('models.metric.finalizingRules')
                              : t('models.metric.loadingText')}
                    </span>
                  </div>

                  <div className="download-metric-tile">
                    <span className="download-metric-label">
                      <UiIcon name="clock" size={11} />
                      <span>{t('models.metric.timeLeft')}</span>
                    </span>
                    <span className="download-metric-value">
                      {formatEta(downloadDetails.etaSeconds, modelStatus.state, t)}
                    </span>
                    <span className="download-metric-sub">
                      {modelStatus.state === 'paused'
                        ? t('models.metric.resumeAnytime')
                        : isLoadingState
                          ? t('models.metric.preparingRuntime')
                          : t('models.metric.estimated')}
                    </span>
                  </div>

                  <div className="download-metric-tile">
                    <span className="download-metric-label">
                      <UiIcon name="file-text" size={11} />
                      <span>{t('models.metric.files')}</span>
                    </span>
                    <span className="download-metric-value">
                      {downloadDetails.completedFiles} / {downloadDetails.totalFiles}
                    </span>
                    <span className="download-metric-sub">
                      {downloadDetails.cachedFiles > 0
                        ? t('models.metric.fromCache', { count: downloadDetails.cachedFiles })
                        : isLoadingState
                          ? t('models.metric.allFilesReady')
                          : t('models.metric.hfHub')}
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
                          {t('models.filesBreakdown', {
                            completed: downloadDetails.completedFiles,
                            total: downloadDetails.totalFiles,
                          })}
                        </span>
                      </span>
                      <span className="muted" style={{ fontSize: 11 }}>
                        {filesExpanded ? t('models.filesHide') : t('models.filesShow')}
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
                                    {fileStatusLabel(file, t)}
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
            <strong>{t('models.visionNoticePrefix')}</strong> {modelStatus.warning}
          </div>
        )}

        {modelStatus.error && (
          <div
            className="banner banner-warn"
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 10,
            }}
          >
            <div style={{ flex: '1 1 260px', minWidth: 0 }}>
              <strong>{t('models.errorDetailsPrefix')}</strong> {modelStatus.error}
            </div>
            {settings.aiEnabled && modelStatus.state === 'error' && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={isModelBusy || busyAction !== null}
                onClick={() => void handleSelectAndDownload(settings.modelPack)}
              >
                <UiIcon name="refresh-cw" size={13} />
                <span>
                  {selectedPackCardState?.isInstalled
                    ? t('modelPack.btn.retryLoad')
                    : t('modelPack.btn.retryDownload')}
                </span>
              </button>
            )}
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
              <div style={{ fontWeight: 600, fontSize: 13 }}>{t('models.activeModelLabel')}</div>
              <div className="muted" style={{ fontSize: 12 }}>
                {t('models.activeModelDesc')}
              </div>
            </div>
            <select
              className="select"
              style={{ width: 'auto', minWidth: 260 }}
              aria-label={t('models.activeModelLabel')}
              value={settings.modelPack}
              disabled={isModelBusy || busyAction !== null}
              onChange={(e) => {
                const nextPack = e.target.value as ModelPackId;
                if (nextPack !== settings.modelPack || modelStatus.state !== 'ready') {
                  void handleSelectAndDownload(nextPack);
                }
              }}
            >
              {packCardStates.map(({ pack, state: cardState }) => (
                <option key={pack.id} value={pack.id}>
                  {t(`modelPack.${pack.id}.title`)} ({cardState.dropdownSuffix})
                </option>
              ))}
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
            <div style={{ fontWeight: 600, fontSize: 13 }}>{t('models.useSmartAiLabel')}</div>
            <div className="muted" style={{ fontSize: 12 }}>
              {t('models.useSmartAiDesc')}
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
          <strong>{t('models.chooseModeTitle')}</strong>
          {hasAnyInstalledPack && (
            <span className="muted" style={{ fontSize: 12 }}>
              {t('models.installedSwitchHint')}
            </span>
          )}
        </div>
        {cpuGuidance.showNotice && (
          <div className="banner banner-soft" style={{ fontSize: 12, lineHeight: 1.45 }}>
            <div>
              <strong>{t('models.cpuNoticeLead')}</strong> {t('models.cpuNoticeBody')}
            </div>
          </div>
        )}
        <div className="grid-2">
          {packCardStates.map(({ pack, state: cardState }) => {
            const {
              isSelected,
              isBundled,
              isInstalled,
              isReadyActive,
              isLoadingThis,
              isPausedThis,
              statusBadge,
              statusBadgeClass,
              buttonLabel,
              buttonIcon,
              buttonSpin,
              buttonDisabled,
              installedBadgeTooltip,
            } = cardState;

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
                    <strong>{t(`modelPack.${pack.id}.title`)}</strong>
                    <span className="badge badge-neutral">~{pack.estimatedDownloadMb} MB</span>
                  </div>
                  <p className="muted" style={{ fontSize: 12, margin: '6px 0 8px' }}>
                    {t(`modelPack.${pack.id}.summary`)}
                  </p>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <span className="badge badge-highlight">{t(`modelPack.${pack.id}.tag`)}</span>
                    {cpuGuidance.showNotice && pack.id === cpuGuidance.recommendedPackId && (
                      <span className="badge badge-success">{t('models.bestForCpu')}</span>
                    )}
                    {statusBadge && (
                      <span className={`badge ${statusBadgeClass}`}>{statusBadge}</span>
                    )}
                    {isBundled ? (
                      <span className="badge badge-success">{t('models.builtInOffline')}</span>
                    ) : (
                      isInstalled && (
                        <span className="badge badge-success" title={installedBadgeTooltip}>
                          {t('models.installed')}
                        </span>
                      )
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
            ? t('models.disclosureBundled')
            : t('models.disclosureCws')}{' '}
          {t('models.disclosureTerms')}
        </div>
      </div>

      <div className="card request-policy-card">
        <div className="request-policy-header">
          <div style={{ flex: '1 1 280px' }}>
            <div className="request-policy-title">
              <UiIcon name="shield-check" size={16} />
              <span>{t('models.requests.title')}</span>
            </div>
            <div className="muted" style={{ fontSize: 12, marginTop: 4, lineHeight: 1.45 }}>
              {t('models.requests.subtitle')}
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
              ? t('models.requests.badgePageData')
              : settings.lowTrafficMode
                ? t('models.requests.badgeLowTraffic')
                : t('models.requests.badgeStandard')}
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
                  <span>{t('models.requests.pageDataTitle')}</span>
                  <span
                    className={`badge ${
                      settings.pageDataOnlyMode ? 'badge-success' : 'badge-neutral'
                    }`}
                  >
                    {settings.pageDataOnlyMode
                      ? t('models.requests.pageDataActive')
                      : t('models.requests.pageDataOff')}
                  </span>
                </div>
                <div className="muted" style={{ fontSize: 12, marginTop: 4, lineHeight: 1.45 }}>
                  {t('models.requests.pageDataDesc')}
                </div>
              </div>
              <label
                className="switch"
                title={
                  settings.pageDataOnlyMode
                    ? t('models.requests.pageDataDisableTitle')
                    : t('models.requests.pageDataEnableTitle')
                }
              >
                <input
                  type="checkbox"
                  aria-label={t('models.requests.pageDataTitle')}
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
                  <span>{t('models.requests.turnOnWhen')}</span>
                </span>
                <span>{t('models.requests.pageDataOnBody')}</span>
              </div>
              <div className="request-tradeoff-col">
                <span className="request-tradeoff-label request-tradeoff-label--off">
                  <UiIcon name="sliders" size={11} />
                  <span>{t('models.requests.turnOffWhen')}</span>
                </span>
                <span>{t('models.requests.pageDataOffBody')}</span>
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
                  <span>{t('models.requests.lowTrafficTitle')}</span>
                  <span className="badge badge-highlight">{t('models.requests.recommended')}</span>
                </div>
                <div className="muted" style={{ fontSize: 12, marginTop: 4, lineHeight: 1.45 }}>
                  {t('models.requests.lowTrafficDesc')}
                </div>
              </div>
              <label
                className="switch"
                title={
                  settings.lowTrafficMode
                    ? t('models.requests.lowTrafficDisableTitle')
                    : t('models.requests.lowTrafficEnableTitle')
                }
              >
                <input
                  type="checkbox"
                  aria-label={t('models.requests.lowTrafficTitle')}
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
                  <span>{t('models.requests.turnOnWhen')}</span>
                </span>
                <span>{t('models.requests.lowTrafficOnBody')}</span>
              </div>
              <div className="request-tradeoff-col">
                <span className="request-tradeoff-label request-tradeoff-label--off">
                  <UiIcon name="sliders" size={11} />
                  <span>{t('models.requests.turnOffWhen')}</span>
                </span>
                <span>{t('models.requests.lowTrafficOffBody')}</span>
              </div>
            </div>

            {settings.pageDataOnlyMode && (
              <div className="request-policy-note muted">{t('models.requests.bothOnNote')}</div>
            )}
          </div>
        </div>
      </div>

      {advancedMode && (
        <div className="grid-2">
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>{t('models.hardware.title')}</strong>
              <span className="badge badge-neutral">{t('guide.advancedBadge')}</span>
            </div>

            <div className="field">
              <label className="field-label">{t('models.hardware.backendLabel')}</label>
              <select
                className="select"
                value={settings.backendPreference}
                disabled={isDeleting || modelStatus.state === 'downloading'}
                onChange={(e) =>
                  void updateSetting({ backendPreference: e.target.value as HardwareBackend })
                }
              >
                <option value="auto">{t('models.hardware.auto')}</option>
                <option value="webgpu">{t('models.hardware.webgpu')}</option>
                <option value="wasm">{t('models.hardware.wasm')}</option>
              </select>
            </div>

            <div className="field">
              <label className="field-label">
                {t('models.hardware.fpsLabel')}{' '}
                <strong>{t('models.hardware.fpsUnit', { fps: settings.watchSampleFps })}</strong>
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
              <span className="field-hint">{t('models.hardware.fpsHint')}</span>
            </div>
          </div>

          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>{t('models.cache.title')}</strong>
              <span className="badge badge-neutral">{t('guide.advancedBadge')}</span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13 }}>
              <div>
                {t('models.cache.modelFiles')}{' '}
                <strong>
                  {cacheFileCount === 1
                    ? t('models.cache.fileOne', { size: formatBytes(cacheTotalBytes) })
                    : t('models.cache.fileMany', {
                        count: cacheFileCount,
                        size: formatBytes(cacheTotalBytes),
                      })}
                </strong>
              </div>
              <div>
                {t('models.cache.videoEmbeddings')} <strong>{cacheStats.cachedVideos}</strong> /{' '}
                {settings.maxCachedVideos}
              </div>
              <div>
                {t('models.cache.topicEmbeddings')} <strong>{cacheStats.cachedRules}</strong>
              </div>
              <div>
                {t('models.cache.activityEntries')} <strong>{cacheStats.logEntries}</strong> /{' '}
                {settings.maxLogEntries}
              </div>
              <div>
                {t('models.cache.diagEvents')}{' '}
                <strong>{cacheStats.diagnosticLogEntries ?? 0}</strong> /{' '}
                {settings.maxDiagnosticEntries}
              </div>
            </div>

            {isDeleting && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div className="muted" style={{ fontSize: 12 }}>
                  {modelStatus.downloadFile || t('models.cache.deletingFallback')} (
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
                  {busyAction === 'embeddings'
                    ? t('models.cache.clearing')
                    : t('models.cache.clearEmbeddings')}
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
                    ? t('models.cache.deletingModels', { pct: modelStatus.downloadProgress })
                    : t('models.cache.deleteModels')}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
      {!onShowToast && (
        <DashboardToastStack toasts={localToast.toasts} onDismiss={localToast.dismissToast} />
      )}
    </>
  );
}
