import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { computeDiagnosticHints } from '../../shared/diagnostics';
import { useI18n } from '../../shared/i18n/react';
import { saveSettings } from '../../shared/storage';
import type {
  ActivityLogEntry,
  CacheStats,
  DiagnosticCategory,
  DiagnosticExportSummary,
  DiagnosticLevel,
  DiagnosticLogEntry,
  DiagnosticRedactionMode,
  DiagnosticSource,
  ExtensionSettings,
  ModelStatus,
  Rule,
  SessionStats,
} from '../../shared/types';
import {
  fetchActivityLogs,
  fetchDiagnosticLogs,
  requestClearDiagnosticLogs,
  requestClearLogs,
  requestExportDiagnostics,
} from '../shared/api';
import { UiIcon } from '../shared/Icons';
import {
  DashboardToastStack,
  useDashboardToast,
  type ShowDashboardToastFn,
} from './DashboardToast';
import { ActivityHistoryPanel } from './logs/ActivityHistoryPanel';
import { DiagnosticsPanel } from './logs/DiagnosticsPanel';

interface LogsViewProps {
  stats: SessionStats;
  settings: ExtensionSettings;
  modelStatus: ModelStatus;
  rules: Rule[];
  cacheStats: CacheStats;
  advancedMode: boolean;
  onRefreshSnapshot: () => Promise<void>;
  onShowToast?: ShowDashboardToastFn;
}

export function LogsView({
  stats,
  settings,
  modelStatus,
  rules,
  cacheStats,
  advancedMode,
  onRefreshSnapshot,
  onShowToast,
}: LogsViewProps): React.JSX.Element {
  const { t } = useI18n();
  const localToast = useDashboardToast();
  const notifyToast = onShowToast ?? localToast.showToast;
  const [logs, setLogs] = useState<ActivityLogEntry[]>([]);
  const [query, setQuery] = useState('');
  const [actionFilter, setActionFilter] = useState<'all' | ActivityLogEntry['action']>('all');

  // Advanced Mode diagnostic logging state
  const [diagLogs, setDiagLogs] = useState<DiagnosticLogEntry[]>([]);
  const [diagTotal, setDiagTotal] = useState<number>(cacheStats.diagnosticLogEntries ?? 0);
  const [diagQuery, setDiagQuery] = useState('');
  const [diagLevel, setDiagLevel] = useState<'all' | DiagnosticLevel>('all');
  const [diagCategory, setDiagCategory] = useState<'all' | DiagnosticCategory>('all');
  const [diagSource, setDiagSource] = useState<'all' | DiagnosticSource>('all');
  const [includeUnredacted, setIncludeUnredacted] = useState(false);
  const [expandedDiagKeys, setExpandedDiagKeys] = useState<Set<string>>(() => new Set());
  const [exportBusy, setExportBusy] = useState(false);

  const loadLogs = useCallback(async () => {
    const res = await fetchActivityLogs(300);
    setLogs(res.logs ?? []);
  }, []);

  const loadDiagLogs = useCallback(async () => {
    const res = await fetchDiagnosticLogs(500);
    setDiagLogs(res.logs ?? []);
    setDiagTotal(res.totalCount ?? res.logs?.length ?? 0);
  }, []);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  useEffect(() => {
    if (advancedMode) {
      void loadDiagLogs();
    }
  }, [advancedMode, loadDiagLogs]);

  const liveHints = useMemo(() => {
    let workerCrashes = 0;
    const networkHealth: DiagnosticExportSummary['networkHealth'] = {
      timedtextBlocks: 0,
      cardCaptionCooldowns: 0,
      playerHttpErrors: 0,
      playerBotCooldowns: 0,
      emptyCardMetaLookups: 0,
      emptyThumbnailFetches: 0,
      drmFrameBlocks: 0,
    };
    for (const ev of diagLogs) {
      if (ev.event === 'worker_crash' || ev.event === 'worker_unhandled_rejection') {
        workerCrashes++;
      } else if (ev.event === 'caption_timedtext_http_blocked') {
        networkHealth.timedtextBlocks++;
      } else if (ev.event === 'card_caption_timedtext_cooldown') {
        networkHealth.cardCaptionCooldowns = (networkHealth.cardCaptionCooldowns ?? 0) + 1;
      } else if (ev.event === 'caption_android_player_http_error') {
        networkHealth.playerHttpErrors++;
      } else if (ev.event === 'innertube_player_bot_cooldown') {
        networkHealth.playerBotCooldowns++;
      } else if (ev.event === 'card_meta_fetch_empty') {
        networkHealth.emptyCardMetaLookups++;
      } else if (ev.event === 'pass2_thumbnail_fetch_empty') {
        networkHealth.emptyThumbnailFetches++;
      } else if (ev.event === 'watch_drm_or_blank_frames_blocked') {
        networkHealth.drmFrameBlocks++;
      }
    }
    return computeDiagnosticHints({
      settings,
      modelStatus,
      rules,
      workerCrashes,
      networkHealth,
    });
  }, [diagLogs, modelStatus, rules, settings]);

  const toggleDiagRowExpanded = (rowKey: string) => {
    setExpandedDiagKeys((prev) => {
      const next = new Set(prev);
      if (next.has(rowKey)) next.delete(rowKey);
      else next.add(rowKey);
      return next;
    });
  };

  const handleRefreshAll = async () => {
    await loadLogs();
    if (advancedMode) {
      await loadDiagLogs();
    }
    notifyToast(t('logs.refreshed'), 'info');
  };

  const handleRefreshDiag = async () => {
    await loadDiagLogs();
    notifyToast(t('logs.diag.refreshed'), 'info');
  };

  const handleClear = async () => {
    const res = await requestClearLogs();
    await loadLogs();
    await onRefreshSnapshot();
    if (res?.ok !== false) {
      notifyToast(t('logs.historyCleared'), 'success');
    }
  };

  const handleToggleDiagLogging = async (enabled: boolean) => {
    await saveSettings({ diagnosticLoggingEnabled: enabled });
    await onRefreshSnapshot();
  };

  const handleClearDiagLogs = async () => {
    const res = await requestClearDiagnosticLogs();
    setExpandedDiagKeys(new Set());
    await loadDiagLogs();
    await onRefreshSnapshot();
    if (res?.ok !== false) {
      notifyToast(t('logs.diag.cleared'), 'success');
    }
  };

  const handleExportDiagnostics = async (mode: 'download' | 'copy') => {
    setExportBusy(true);
    try {
      const redactionMode: DiagnosticRedactionMode = includeUnredacted ? 'full' : 'redacted';
      const exported = await requestExportDiagnostics(redactionMode);
      if (!exported?.bundle?.summary) {
        throw new Error(t('logs.diag.exportEmpty'));
      }
      const { filename, bundle } = exported;
      const jsonText = JSON.stringify(bundle, null, 2);
      const modeLabel =
        redactionMode === 'full' ? t('logs.diag.modeFull') : t('logs.diag.modeRedacted');

      if (mode === 'copy') {
        await navigator.clipboard.writeText(jsonText);
        notifyToast(
          t('logs.diag.copied', {
            count: bundle.summary.totalEvents,
            mode: modeLabel,
          }),
          'success'
        );
      } else {
        const blob = new Blob([jsonText], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();
        URL.revokeObjectURL(url);
        notifyToast(
          t('logs.diag.exported', {
            filename,
            count: bundle.summary.totalEvents,
            mode: modeLabel,
          }),
          'success'
        );
      }
    } catch (err) {
      notifyToast(
        t('logs.diag.exportFailed', {
          error: err instanceof Error ? err.message : String(err),
        }),
        'warn'
      );
    } finally {
      setExportBusy(false);
    }
  };

  const filtered = logs.filter((entry) => {
    if (actionFilter !== 'all' && entry.action !== actionFilter) return false;
    if (!query.trim()) return true;
    const q = query.toLowerCase();
    return (
      entry.title.toLowerCase().includes(q) ||
      entry.channelName.toLowerCase().includes(q) ||
      entry.ruleName.toLowerCase().includes(q) ||
      entry.videoId.toLowerCase().includes(q) ||
      entry.surface.toLowerCase().includes(q) ||
      (entry.matchSource?.toLowerCase().includes(q) ?? false) ||
      (entry.matchedExcerpt?.toLowerCase().includes(q) ?? false)
    );
  });

  const filteredDiag = diagLogs.filter((entry) => {
    if (diagLevel !== 'all' && entry.level !== diagLevel) return false;
    if (diagCategory !== 'all' && entry.category !== diagCategory) return false;
    if (diagSource !== 'all' && entry.source !== diagSource) return false;
    if (!diagQuery.trim()) return true;
    const q = diagQuery.toLowerCase();
    const dataStr = entry.data ? JSON.stringify(entry.data).toLowerCase() : '';
    return (
      entry.event.toLowerCase().includes(q) ||
      entry.message.toLowerCase().includes(q) ||
      dataStr.includes(q)
    );
  });

  const diagEnabled = settings.diagnosticLoggingEnabled ?? true;

  return (
    <>
      <div className="section-header">
        <div className="section-header-top">
          <h1 className="section-title">
            {advancedMode ? t('logs.title.advanced') : t('logs.title.basic')}
          </h1>
          <div className="section-header-actions">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void handleRefreshAll()}
            >
              <UiIcon name="refresh-cw" size={13} />
              <span>{t('action.refresh')}</span>
            </button>
            <button type="button" className="btn btn-sm btn-hide" onClick={() => void handleClear()}>
              <UiIcon name="trash" size={13} />
              <span>{t('logs.clearHistory')}</span>
            </button>
          </div>
        </div>
        <p className="section-subtitle">{t('logs.subtitle')}</p>
      </div>

      {liveHints.length > 0 && (
        <div
          className="banner banner-soft"
          style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 6, fontSize: 12 }}
        >
          <strong>{t('logs.troubleshootingTitle')}</strong>
          <ul style={{ margin: 0, paddingInlineStart: 18, display: 'flex', flexDirection: 'column', gap: 3 }}>
            {liveHints.map((hint, idx) => (
              <li key={idx} style={{ lineHeight: 1.4 }}>
                {hint}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="dash-stats-section">
        <div className="dash-stats-header">
          <span className="field-label">{t('logs.statsTitle')}</span>
          <span className="muted" style={{ fontSize: 11 }}>
            {t('logs.statsNote')}
          </span>
        </div>
        <div
          className="stats-grid"
          style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))' }}
        >
          <div className="stat-tile">
            <div className="stat-value" style={{ color: 'var(--hide)' }}>
              {stats.videosBlocked}
            </div>
            <div className="stat-label">{t('logs.stats.totalHidden')}</div>
          </div>
          <div className="stat-tile">
            <div className="stat-value" style={{ color: 'var(--accent)' }}>
              {stats.videosHighlighted}
            </div>
            <div className="stat-label">{t('logs.stats.totalHighlighted')}</div>
          </div>
          <div className="stat-tile">
            <div className="stat-value" style={{ color: 'var(--warn)' }}>
              {stats.watchPauses}
            </div>
            <div className="stat-label">{t('logs.stats.pausedOnWatch')}</div>
          </div>
          {advancedMode && (
            <>
              <div className="stat-tile">
                <div className="stat-value">{stats.videosScanned}</div>
                <div className="stat-label">{t('logs.stats.totalScanned')}</div>
              </div>
              <div className="stat-tile">
                <div className="stat-value">{stats.cacheHitRate}%</div>
                <div className="stat-label">{t('logs.stats.cacheHitRate')}</div>
              </div>
              <div className="stat-tile">
                <div className="stat-value">{stats.avgInferenceMs}ms</div>
                <div className="stat-label">{t('logs.stats.avgLatency')}</div>
              </div>
            </>
          )}
        </div>
      </div>

      {advancedMode && (
        <DiagnosticsPanel
          diagEnabled={diagEnabled}
          diagTotal={diagTotal}
          filteredDiag={filteredDiag}
          diagQuery={diagQuery}
          diagLevel={diagLevel}
          diagCategory={diagCategory}
          diagSource={diagSource}
          includeUnredacted={includeUnredacted}
          expandedDiagKeys={expandedDiagKeys}
          exportBusy={exportBusy}
          onToggleDiagLogging={handleToggleDiagLogging}
          onIncludeUnredactedChange={setIncludeUnredacted}
          onExportDiagnostics={handleExportDiagnostics}
          onRefreshDiag={handleRefreshDiag}
          onClearDiagLogs={handleClearDiagLogs}
          onDiagQueryChange={setDiagQuery}
          onDiagLevelChange={setDiagLevel}
          onDiagCategoryChange={setDiagCategory}
          onDiagSourceChange={setDiagSource}
          onToggleDiagRowExpanded={toggleDiagRowExpanded}
        />
      )}

      <ActivityHistoryPanel
        entries={filtered}
        query={query}
        actionFilter={actionFilter}
        advancedMode={advancedMode}
        onQueryChange={setQuery}
        onActionFilterChange={setActionFilter}
      />
      {!onShowToast && (
        <DashboardToastStack toasts={localToast.toasts} onDismiss={localToast.dismissToast} />
      )}
    </>
  );
}
