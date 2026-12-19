import React from 'react';
import { useI18n } from '../../../shared/i18n/react';
import type {
  CacheStats,
  ExtensionSettings,
  HardwareBackend,
  ModelStatus,
} from '../../../shared/types';
import { UiIcon } from '../../shared/Icons';
import { formatBytes } from './model-formatters';

interface ModelCacheManagerProps {
  settings: ExtensionSettings;
  modelStatus: ModelStatus;
  cacheStats: CacheStats;
  cacheFileCount: number;
  cacheTotalBytes: number;
  isDeleting: boolean;
  busyAction: string | null;
  canDeleteModels: boolean;
  cacheFeedback: { kind: 'info' | 'warn'; text: string } | null;
  onUpdateSetting: (patch: Partial<ExtensionSettings>) => Promise<void>;
  onClearEmbeddings: () => Promise<void>;
  onClearModels: () => Promise<void>;
}

export function ModelCacheManager({
  settings,
  modelStatus,
  cacheStats,
  cacheFileCount,
  cacheTotalBytes,
  isDeleting,
  busyAction,
  canDeleteModels,
  cacheFeedback,
  onUpdateSetting,
  onClearEmbeddings,
  onClearModels,
}: ModelCacheManagerProps): React.JSX.Element {
  const { t } = useI18n();

  return (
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
              void onUpdateSetting({ backendPreference: e.target.value as HardwareBackend })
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
              void onUpdateSetting({ watchSampleFps: parseFloat(e.target.value) })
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
            onClick={() => void onClearEmbeddings()}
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
            onClick={() => void onClearModels()}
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
  );
}
