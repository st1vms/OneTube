import React from 'react';
import { useI18n } from '../../../shared/i18n/react';
import type { UiSnapshotResponse } from '../../../shared/messages';
import {
  openDashboardTab,
  openYouTubeTab,
  requestCancelModelDownload,
  requestPauseModelDownload,
  requestResumeModelDownload,
} from '../../shared/api';
import { UiIcon } from '../../shared/Icons';
import {
  formatCompactBytes,
  formatCompactEta,
  formatCompactSpeed,
  formatPageTypeLabel,
} from '../popup-formatters';

export interface PopupStatusBannerProps {
  masterEnabled: boolean;
  advancedMode: boolean;
  modelStatus: UiSnapshotResponse['modelStatus'];
  pageStats: UiSnapshotResponse['pageStats'] | null;
  onRefresh: () => Promise<void>;
}

export function PopupStatusBanner({
  masterEnabled,
  advancedMode,
  modelStatus,
  pageStats,
  onRefresh,
}: PopupStatusBannerProps): React.JSX.Element {
  const { t } = useI18n();

  return (
    <>
      {masterEnabled && modelStatus?.state === 'not_downloaded' && (
        <div className="banner banner-soft popup-setup-banner">
          <span>{t('setupBanner.text')}</span>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={openDashboardTab}
          >
            <UiIcon name="sparkles" size={13} />
            <span>{t('setupBanner.cta')}</span>
          </button>
        </div>
      )}

      {(modelStatus?.state === 'downloading' ||
        modelStatus?.state === 'paused' ||
        modelStatus?.state === 'loading' ||
        modelStatus?.state === 'deleting') && (
        <div
          className={`banner ${
            modelStatus.state === 'paused' ? 'banner-warn' : 'banner-soft'
          } popup-download-banner`}
        >
          <div className="popup-download-header">
            <span>
              {modelStatus.state === 'deleting'
                ? t('download.deleting', { pct: modelStatus.downloadProgress })
                : modelStatus.state === 'paused'
                  ? t('download.paused', { pct: modelStatus.downloadProgress })
                  : modelStatus.state === 'downloading'
                    ? t('download.downloading', { pct: modelStatus.downloadProgress })
                    : t('download.loading', { pct: modelStatus.downloadProgress })}
            </span>
          </div>
          {modelStatus.downloadDetails && modelStatus.state !== 'deleting' && (() => {
            const loadingPhase = modelStatus.downloadDetails.phase ?? modelStatus.loadPhase;
            const loadingLabel =
              loadingPhase === 'initializing_vision'
                ? t('download.phaseVision')
                : loadingPhase === 'warming_up'
                  ? t('download.phaseWarmup')
                  : t('download.phaseText');
            return (
              <div className="popup-download-meta">
                {formatCompactBytes(modelStatus.downloadDetails.loadedBytes)} /{' '}
                {formatCompactBytes(modelStatus.downloadDetails.totalBytes)}
                {modelStatus.state === 'downloading'
                  ? ` · ${formatCompactSpeed(modelStatus.downloadDetails.speedBytesPerSec)} · ${formatCompactEta(modelStatus.downloadDetails.etaSeconds, t)}`
                  : modelStatus.state === 'paused'
                    ? ` · ${t('download.filesCount', {
                        completed: modelStatus.downloadDetails.completedFiles,
                        total: modelStatus.downloadDetails.totalFiles,
                      })}`
                    : ` · ${loadingLabel}`}
              </div>
            );
          })()}
          {!modelStatus.downloadDetails && modelStatus.state === 'loading' && (
            <div className="popup-download-meta">
              {modelStatus.downloadFile || t('download.loadingCache')}
            </div>
          )}
          <div className="progress-bar">
            <div
              className={`progress-bar-fill ${
                modelStatus.state === 'paused'
                  ? 'progress-bar-fill--paused'
                  : modelStatus.state === 'loading'
                    ? 'progress-bar-fill--loading'
                    : ''
              }`}
              style={{
                width: `${Math.max(4, modelStatus.downloadProgress)}%`,
                background: modelStatus.state === 'deleting' ? 'var(--hide)' : undefined,
              }}
            />
          </div>
          {masterEnabled &&
            (modelStatus.state === 'loading' || modelStatus.state === 'downloading') && (
              <div className="muted" style={{ fontSize: 11 }}>
                {t('download.checksPauseNote')}
              </div>
            )}
          {modelStatus.state !== 'deleting' && (
            <div className="popup-download-actions">
              {modelStatus.state === 'downloading' &&
                modelStatus.downloadDetails?.canPause !== false && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void requestPauseModelDownload().then(() => onRefresh())}
                  >
                    <UiIcon name="pause" size={12} />
                    <span>{t('action.pause')}</span>
                  </button>
                )}
              {modelStatus.state === 'paused' && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() =>
                    void requestResumeModelDownload(
                      modelStatus.downloadDetails?.packId ?? modelStatus.modelPack
                    ).then(() => onRefresh())
                  }
                >
                  <UiIcon name="play" size={12} />
                  <span>{t('action.resume')}</span>
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm btn-hide"
                onClick={() => void requestCancelModelDownload().then(() => onRefresh())}
              >
                <UiIcon name="x" size={12} />
                <span>{t('action.cancel')}</span>
              </button>
            </div>
          )}
        </div>
      )}

      {pageStats ? (
        <div className="popup-stats-section">
          <div className="popup-stats-header">
            <span className="field-label">{t('stats.thisPage')}</span>
            <span className="badge badge-neutral" style={{ fontSize: 10, padding: '1px 7px' }}>
              {formatPageTypeLabel(pageStats.pageType, t)}
            </span>
          </div>
          <div className={`stats-grid ${advancedMode ? 'stats-grid--4' : ''}`}>
            <div className="stat-tile">
              <div className="stat-value" style={{ color: 'var(--hide)' }}>
                {pageStats.videosBlocked}
              </div>
              <div className="stat-label">{t('stats.hidden')}</div>
            </div>
            <div className="stat-tile">
              <div className="stat-value" style={{ color: 'var(--accent)' }}>
                {pageStats.videosHighlighted}
              </div>
              <div className="stat-label">{t('stats.highlighted')}</div>
            </div>
            <div className="stat-tile">
              <div className="stat-value">{pageStats.videosScanned}</div>
              <div className="stat-label">{t('stats.checked')}</div>
            </div>
            {advancedMode && (
              <div className="stat-tile">
                <div className="stat-value">{pageStats.avgInferenceMs}ms</div>
                <div className="stat-label">{t('stats.latency')}</div>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="card-soft popup-open-yt">
          <span className="muted" style={{ fontSize: 12 }}>
            {t('stats.openYtHint')}
          </span>
          <button type="button" className="btn btn-sm btn-primary" onClick={openYouTubeTab}>
            <UiIcon name="youtube" size={14} />
            <span>{t('stats.openYtBtn')}</span>
          </button>
        </div>
      )}
    </>
  );
}
