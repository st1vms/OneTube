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
  ExtensionSettings,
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
import { UiIcon } from '../shared/Icons';
import {
  DashboardToastStack,
  useDashboardToast,
  type ShowDashboardToastFn,
} from './DashboardToast';
import { DownloadProgressPanel } from './models/DownloadProgressPanel';
import { formatBytes, friendlyStatusCopy } from './models/model-formatters';
import { ModelCacheManager } from './models/ModelCacheManager';
import { ModelPackSelector } from './models/ModelPackSelector';
import { YouTubeRequestPolicyCard } from './models/YouTubeRequestPolicyCard';

interface ModelsViewProps {
  settings: ExtensionSettings;
  modelStatus: ModelStatus;
  cacheStats: CacheStats;
  advancedMode: boolean;
  onRefresh: () => Promise<void>;
  onShowToast?: ShowDashboardToastFn;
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
      setCacheFeedback({ kind: 'info', text: message });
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
        setCacheFeedback({ kind: 'warn', text: message });
        notifyToast(message, 'warn');
      } else if (res && res.deletedFiles > 0) {
        const message =
          res.deletedFiles === 1
            ? t('models.feedback.modelsDeletedOne', { size: formatBytes(res.freedBytes) })
            : t('models.feedback.modelsDeletedMany', {
                count: res.deletedFiles,
                size: formatBytes(res.freedBytes),
              });
        setCacheFeedback({ kind: 'info', text: message });
        notifyToast(message, 'success');
      } else {
        const message = t('models.feedback.modelsAlreadyEmpty');
        setCacheFeedback({ kind: 'info', text: message });
        notifyToast(message, 'info');
      }
    } catch (err) {
      const message = t('models.feedback.modelsDeleteFailed', {
        error: err instanceof Error ? err.message : String(err),
      });
      setCacheFeedback({ kind: 'warn', text: message });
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

  const showRichTransferPanel =
    modelStatus.state === 'downloading' ||
    modelStatus.state === 'paused' ||
    modelStatus.state === 'loading';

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
          <DownloadProgressPanel
            modelStatus={modelStatus}
            busyAction={busyAction}
            filesExpanded={filesExpanded}
            onToggleFilesExpanded={() => setFilesExpanded((prev) => !prev)}
            onPauseDownload={handlePauseDownload}
            onResumeDownload={handleResumeDownload}
            onCancelDownload={handleCancelDownload}
          />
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

      <ModelPackSelector
        packCardStates={packCardStates}
        hasAnyInstalledPack={hasAnyInstalledPack}
        cpuGuidance={cpuGuidance}
        buildMode={modelStatus.buildMode}
        isDeleting={isDeleting}
        onSelectAndDownload={handleSelectAndDownload}
        onResumeDownload={handleResumeDownload}
      />

      <YouTubeRequestPolicyCard settings={settings} onUpdateSetting={updateSetting} />

      {advancedMode && (
        <ModelCacheManager
          settings={settings}
          modelStatus={modelStatus}
          cacheStats={cacheStats}
          cacheFileCount={cacheFileCount}
          cacheTotalBytes={cacheTotalBytes}
          isDeleting={isDeleting}
          busyAction={busyAction}
          canDeleteModels={canDeleteModels}
          cacheFeedback={cacheFeedback}
          onUpdateSetting={updateSetting}
          onClearEmbeddings={handleClearEmbeddings}
          onClearModels={handleClearModels}
        />
      )}
      {!onShowToast && (
        <DashboardToastStack toasts={localToast.toasts} onDismiss={localToast.dismissToast} />
      )}
    </>
  );
}
