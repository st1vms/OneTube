import React, { useEffect, useState } from 'react';
import { MODEL_CATALOG } from '../../shared/model-catalog';
import { saveSettings } from '../../shared/storage';
import type {
  CacheStats,
  ExtensionSettings,
  HardwareBackend,
  ModelPackId,
  ModelStatus,
} from '../../shared/types';
import {
  requestClearEmbeddings,
  requestClearModelCache,
  requestDownloadModelPack,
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
      'Smallest download (~188 MB) for older laptops. Smart EmbeddingGemma matching on titles, channels, descriptions, and captions across 100+ languages.',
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
    return `${(bytes / 1024).toFixed(0)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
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
  if (!aiEnabled) {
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
          : 'Everything runs privately on your computer with no data sent anywhere.',
        badgeText: status.visionReady ? 'Text + Visual' : 'Ready',
        badgeClass: 'badge-success',
      };
    case 'downloading':
      return {
        title: 'Downloading Smart AI...',
        detail: 'This happens once and stays saved on your computer for offline use.',
        badgeText: `${status.downloadProgress}%`,
        badgeClass: 'badge-highlight',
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
  const [cacheFeedback, setCacheFeedback] = useState<{
    kind: 'info' | 'warn';
    text: string;
  } | null>(null);

  const isDeleting = modelStatus.state === 'deleting' || busyAction === 'models';
  const isModelBusy =
    isDeleting || modelStatus.state === 'downloading' || modelStatus.state === 'loading';

  // Poll faster right inside ModelsView while a delete action is in flight so progress updates live
  useEffect(() => {
    if (busyAction !== 'models') return;
    const id = window.setInterval(() => {
      void onRefresh();
    }, 250);
    return () => window.clearInterval(id);
  }, [busyAction, onRefresh]);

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
      modelStatus.state === 'loading' ||
      modelStatus.state === 'error');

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
          Runs 100% locally on your computer. Your watch history and topics never leave your device.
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
                <strong>{modelStatus.activeBackend}</strong> · Vision:{' '}
                <strong>{modelStatus.visionReady ? 'Active' : 'Inactive'}</strong>
              </div>
            )}
          </div>
          <span className={`badge ${statusCopy.badgeClass}`}>{statusCopy.badgeText}</span>
        </div>

        {(modelStatus.state === 'downloading' ||
          modelStatus.state === 'loading' ||
          modelStatus.state === 'deleting') && (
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
                  background: modelStatus.state === 'deleting' ? 'var(--hide)' : undefined,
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

            const buttonLabel = isDeleting
              ? 'Deleting models...'
              : isReadyActive
                ? 'Active'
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
                  onClick={() => void handleSelectAndDownload(pack.id)}
                >
                  <UiIcon name={buttonIcon} size={13} spin={buttonSpin} />
                  <span>{buttonLabel}</span>
                </button>
              </div>
            );
          })}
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
