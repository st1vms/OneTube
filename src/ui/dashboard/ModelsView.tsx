import React, { useState } from 'react';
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
      'Understands titles, captions, thumbnails, and video scenes across 100+ languages.',
    tag: 'Best for most computers',
  },
  'text-only-lite': {
    title: 'Fast & Lightweight (Text Only)',
    summary:
      'Smallest download for older laptops. Understands titles, channels, and captions.',
    tag: 'Lowest memory',
  },
  'multilingual-balanced': {
    title: 'High Precision (Visual + Text)',
    summary:
      'Extra visual and language accuracy for computers with a dedicated graphics card.',
    tag: 'Best accuracy',
  },
};

function friendlyStatusCopy(status: ModelStatus, aiEnabled: boolean): {
  title: string;
  detail: string;
  badgeText: string;
  badgeClass: string;
} {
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
        title: 'Warming up Smart AI...',
        detail: 'Loading local files into memory.',
        badgeText: 'Starting',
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

  const updateSetting = async (patch: Partial<ExtensionSettings>) => {
    await saveSettings(patch);
    await onRefresh();
  };

  const handleSelectAndDownload = async (packId: ModelPackId) => {
    setBusyAction(`download:${packId}`);
    try {
      await requestDownloadModelPack(packId);
      await onRefresh();
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearEmbeddings = async () => {
    setBusyAction('embeddings');
    try {
      await requestClearEmbeddings();
      await onRefresh();
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearModels = async () => {
    setBusyAction('models');
    try {
      await requestClearModelCache();
      await onRefresh();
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

  return (
    <>
      <div className="section-header">
        <div>
          <h1 className="section-title">Smart AI</h1>
          <p className="section-subtitle">
            Runs 100% locally on your computer. Your watch history and topics never leave your
            device.
          </p>
        </div>
        {advancedMode && (
          <span className="badge badge-neutral">
            Build: {modelStatus.buildMode === 'bundled' ? 'Offline Bundled' : 'Chrome Web Store Slim'}
          </span>
        )}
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

        {(modelStatus.state === 'downloading' || modelStatus.state === 'loading') && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {modelStatus.downloadFile && (
              <div className="muted" style={{ fontSize: 12 }}>
                {modelStatus.downloadFile} ({modelStatus.downloadProgress}%)
              </div>
            )}
            <div className="progress-bar">
              <div
                className="progress-bar-fill"
                style={{ width: `${Math.max(6, modelStatus.downloadProgress)}%` }}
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
              onChange={(e) => void updateSetting({ aiEnabled: e.target.checked })}
            />
            <span className="switch-track" />
          </label>
        </div>
      </div>

      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <strong>Choose Smart AI Mode</strong>
        <div className="grid-2">
          {packs.map((pack) => {
            const copy = FRIENDLY_PACK_COPY[pack.id];
            const isSelected = settings.modelPack === pack.id;
            const isBundled =
              modelStatus.bundledModels.includes(pack.textRepoId) &&
              (!pack.visionRepoId || modelStatus.bundledModels.includes(pack.visionRepoId));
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
                    {isBundled && <span className="badge badge-success">Built-in Offline</span>}
                  </div>
                </div>

                <button
                  type="button"
                  className={`btn btn-sm ${isReadyActive || isLoadingThis ? '' : 'btn-primary'}`}
                  disabled={busyAction !== null || isLoadingThis}
                  onClick={() => void handleSelectAndDownload(pack.id)}
                >
                  {isReadyActive
                    ? 'Active & Ready'
                    : needsVisionRetry
                      ? 'Retry Vision Setup'
                      : isLoadingThis
                        ? `Setting up (${modelStatus.downloadProgress}%)...`
                        : isBundled
                          ? 'Use Built-in Mode'
                          : 'Download & Use'}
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

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 'auto' }}>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busyAction !== null}
                onClick={() => void handleClearEmbeddings()}
              >
                Clear Embedding Cache
              </button>
              <button
                type="button"
                className="btn btn-sm btn-hide"
                disabled={busyAction !== null}
                onClick={() => void handleClearModels()}
              >
                Delete Downloaded Models
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
