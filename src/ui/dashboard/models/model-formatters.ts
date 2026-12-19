import type {
  DownloadFileProgress,
  ModelDownloadPhase,
  ModelStatus,
} from '../../../shared/types';

export type TranslateFn = (k: string, p?: Record<string, string | number>) => string;

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '—';
  if (bytesPerSec < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytesPerSec / 1024))} KB/s`;
  }
  return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
}

export function formatEta(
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

export function formatDownloadPhaseLabel(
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

export function fileStatusLabel(
  f: DownloadFileProgress,
  t: TranslateFn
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

export function friendlyStatusCopy(
  status: ModelStatus,
  aiEnabled: boolean,
  t: TranslateFn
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
