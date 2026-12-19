import React from 'react';
import { useI18n } from '../../../shared/i18n/react';
import { MODEL_CATALOG } from '../../../shared/model-catalog';
import type { ModelPackId, ModelStatus } from '../../../shared/types';
import { UiIcon, type UiIconName } from '../../shared/Icons';
import {
  fileStatusLabel,
  formatBytes,
  formatDownloadPhaseLabel,
  formatEta,
  formatSpeed,
} from './model-formatters';

interface DownloadProgressPanelProps {
  modelStatus: ModelStatus;
  busyAction: string | null;
  filesExpanded: boolean;
  onToggleFilesExpanded: () => void;
  onPauseDownload: () => Promise<void>;
  onResumeDownload: (packId?: ModelPackId) => Promise<void>;
  onCancelDownload: () => Promise<void>;
}

export function DownloadProgressPanel({
  modelStatus,
  busyAction,
  filesExpanded,
  onToggleFilesExpanded,
  onPauseDownload,
  onResumeDownload,
  onCancelDownload,
}: DownloadProgressPanelProps): React.JSX.Element {
  const { t } = useI18n();

  const downloadDetails = modelStatus.downloadDetails;
  const activePack = MODEL_CATALOG[downloadDetails?.packId ?? modelStatus.modelPack];
  const activePackId = activePack?.id ?? modelStatus.modelPack;
  const activePackTitle = activePack
    ? t(`modelPack.${activePackId}.title`)
    : t('models.packFallbackTitle');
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
              onClick={() => void onPauseDownload()}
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
              onClick={() => void onResumeDownload(downloadDetails?.packId ?? modelStatus.modelPack)}
            >
              <UiIcon name="play" size={12} />
              <span>{t('action.resume')}</span>
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm btn-hide"
            disabled={busyAction !== null}
            onClick={() => void onCancelDownload()}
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
                onClick={onToggleFilesExpanded}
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
  );
}
