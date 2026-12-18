import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  computeDiagnosticHints,
  getLocalizedDiagnosticUiCopy,
} from '../../shared/diagnostics';
import { useI18n } from '../../shared/i18n/react';
import { formatMatchReason } from '../../shared/match-reason';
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

function formatActivityMatchSummary(
  entry: ActivityLogEntry,
  t: (k: string, p?: Record<string, string | number>) => string
): {
  heading: string;
  detail?: string;
} {
  const formatted = formatMatchReason(
    {
      ruleId: entry.ruleId,
      ruleName: entry.ruleName,
      ruleType: entry.action === 'highlighted' ? 'highlighter' : 'filter',
      score: entry.score,
      modality: entry.modality,
      matchSource: entry.matchSource,
      matchedExcerpt: entry.matchedExcerpt,
      matchDetail: entry.matchDetail,
    },
    t
  );
  return { heading: formatted.heading, detail: formatted.detail };
}

function buildActivityVideoHref(
  videoId: string,
  surface: ActivityLogEntry['surface']
): string | null {
  const clean = videoId.trim();
  if (!clean || /^ytai-ad-\d+$/.test(clean)) return null;
  const mixMatch = /^mix:RD([A-Za-z0-9_-]{11})$/.exec(clean);
  if (mixMatch) {
    const seed = mixMatch[1];
    return `https://www.youtube.com/watch?v=${seed}&list=RD${seed}&start_radio=1`;
  }
  if (/^mix:/.test(clean)) return null;
  if (surface === 'shorts' && /^[A-Za-z0-9_-]{11}$/.test(clean)) {
    return `https://www.youtube.com/shorts/${clean}`;
  }
  return `https://www.youtube.com/watch?v=${encodeURIComponent(clean)}`;
}

function friendlyActionLabel(
  action: ActivityLogEntry['action'],
  t: (k: string) => string
): string {
  switch (action) {
    case 'blocked':
      return t('logs.action.blocked');
    case 'highlighted':
      return t('logs.action.highlighted');
    case 'watch_paused':
      return t('logs.action.watch_paused');
  }
}

function levelBadgeClass(level: DiagnosticLevel): string {
  switch (level) {
    case 'error':
      return 'badge-hide';
    case 'warn':
      return 'badge-warn';
    case 'info':
      return 'badge-highlight';
    default:
      return 'badge-neutral';
  }
}

function formatDiagTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(
    d.getMilliseconds(),
    3
  )}`;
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
  const { t, formatDateTime } = useI18n();
  const localToast = useDashboardToast();
  const notifyToast = onShowToast ?? localToast.showToast;
  const diagUiCopy = getLocalizedDiagnosticUiCopy(t);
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
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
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
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <strong>{t('logs.diag.title')}</strong>
                <span className="badge badge-neutral">{t('guide.advancedBadge')}</span>
                <span className={`badge ${diagEnabled ? 'badge-success' : 'badge-neutral'}`}>
                  {diagEnabled
                    ? t('logs.diag.recording', { count: diagTotal })
                    : t('logs.diag.paused')}
                </span>
              </div>
              <div className="muted" style={{ fontSize: 12, marginTop: 3 }}>
                {t('logs.diag.desc')}
              </div>
            </div>

            <label className="switch" title={t('logs.diag.toggleTitle')}>
              <input
                type="checkbox"
                checked={diagEnabled}
                onChange={(e) => void handleToggleDiagLogging(e.target.checked)}
              />
              <span className="switch-track" />
            </label>
          </div>

          <div
            className={`banner ${includeUnredacted ? 'banner-warn' : 'banner-soft'}`}
            style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 8, fontSize: 12 }}
          >
            <strong>
              {includeUnredacted ? t('logs.diag.warningTitle') : t('logs.diag.redactedTitle')}
            </strong>
            <div style={{ lineHeight: 1.45 }}>
              {includeUnredacted ? diagUiCopy.disclaimerFull : diagUiCopy.disclaimerRedacted}
            </div>
            <div
              style={{
                width: '100%',
                borderTop: '1px solid var(--border)',
                paddingTop: 8,
                marginTop: 2,
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <label
                className="checkbox-item"
                style={{ fontSize: 12, fontWeight: 600, alignItems: 'flex-start' }}
              >
                <input
                  type="checkbox"
                  checked={includeUnredacted}
                  onChange={(e) => setIncludeUnredacted(e.target.checked)}
                  style={{ marginTop: 2 }}
                />
                <span>{diagUiCopy.sensitiveCheckboxLabel}</span>
              </label>
              <div
                className={includeUnredacted ? undefined : 'muted'}
                style={{ paddingInlineStart: 22, fontSize: 11.5, lineHeight: 1.4 }}
              >
                {diagUiCopy.sensitiveCheckboxNote}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={exportBusy}
              onClick={() => void handleExportDiagnostics('download')}
            >
              <UiIcon name={exportBusy ? 'loader' : 'download'} size={13} spin={exportBusy} />
              <span>
                {exportBusy
                  ? t('logs.diag.preparing')
                  : includeUnredacted
                    ? t('logs.diag.exportUnredacted')
                    : t('logs.diag.exportRedacted')}
              </span>
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={exportBusy}
              onClick={() => void handleExportDiagnostics('copy')}
            >
              <UiIcon name="copy" size={13} />
              <span>
                {includeUnredacted ? t('logs.diag.copyUnredacted') : t('logs.diag.copyRedacted')}
              </span>
            </button>
            <button type="button" className="btn btn-sm" onClick={() => void handleRefreshDiag()}>
              <UiIcon name="refresh-cw" size={13} />
              <span>{t('logs.diag.refreshEvents')}</span>
            </button>
            <button
              type="button"
              className="btn btn-sm btn-hide"
              onClick={() => void handleClearDiagLogs()}
            >
              <UiIcon name="trash" size={13} />
              <span>{t('logs.diag.clearLogs')}</span>
            </button>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input
              className="input"
              style={{ flex: 1, minWidth: 200 }}
              placeholder={t('logs.diag.filterPlaceholder')}
              value={diagQuery}
              onChange={(e) => setDiagQuery(e.target.value)}
            />
            <select
              className="select"
              style={{ width: 120 }}
              value={diagLevel}
              onChange={(e) => setDiagLevel(e.target.value as typeof diagLevel)}
            >
              <option value="all">{t('logs.diag.allLevels')}</option>
              <option value="error">{t('logs.diag.errors')}</option>
              <option value="warn">{t('logs.diag.warnings')}</option>
              <option value="info">{t('logs.diag.info')}</option>
              <option value="debug">{t('logs.diag.debug')}</option>
            </select>
            <select
              className="select"
              style={{ width: 130 }}
              value={diagCategory}
              onChange={(e) => setDiagCategory(e.target.value as typeof diagCategory)}
            >
              <option value="all">{t('logs.diag.allCategories')}</option>
              <option value="model">{t('logs.diag.catModel')}</option>
              <option value="eval">{t('logs.diag.catEval')}</option>
              <option value="network">{t('logs.diag.catNetwork')}</option>
              <option value="dom">{t('logs.diag.catDom')}</option>
              <option value="lifecycle">{t('logs.diag.catLifecycle')}</option>
              <option value="settings">{t('logs.diag.catSettings')}</option>
            </select>
            <select
              className="select"
              style={{ width: 140 }}
              value={diagSource}
              onChange={(e) => setDiagSource(e.target.value as typeof diagSource)}
            >
              <option value="all">{t('logs.diag.allSources')}</option>
              <option value="worker">{t('logs.diag.srcWorker')}</option>
              <option value="sw">{t('logs.diag.srcSw')}</option>
              <option value="offscreen">{t('logs.diag.srcOffscreen')}</option>
              <option value="content">{t('logs.diag.srcContent')}</option>
              <option value="ui">{t('logs.diag.srcUi')}</option>
            </select>
          </div>

          {filteredDiag.length === 0 ? (
            <div className="muted" style={{ padding: '16px 0', textAlign: 'center', fontSize: 12 }}>
              {t('logs.diag.empty')}
            </div>
          ) : (
            <div style={{ overflowX: 'auto', maxHeight: 380, overflowY: 'auto' }}>
              <table className="log-table">
                <thead>
                  <tr>
                    <th>{t('logs.diag.colTime')}</th>
                    <th>{t('logs.diag.colLevel')}</th>
                    <th>{t('logs.diag.colSourceCat')}</th>
                    <th>{t('logs.diag.colEventMsg')}</th>
                    <th>{t('logs.diag.colData')}</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredDiag.slice(0, 200).map((item, idx) => {
                    const rowKey = String(item.id ?? `${item.timestamp}-${item.event}-${idx}`);
                    const isExpanded = expandedDiagKeys.has(rowKey);
                    return (
                      <tr key={rowKey}>
                        <td
                          className="muted"
                          style={{ whiteSpace: 'nowrap', fontFamily: 'monospace', fontSize: 11 }}
                        >
                          {formatDiagTime(item.timestamp)}
                        </td>
                        <td>
                          <span className={`badge ${levelBadgeClass(item.level)}`}>{item.level}</span>
                        </td>
                        <td className="muted" style={{ whiteSpace: 'nowrap', fontSize: 11 }}>
                          <code>{item.source}</code> · {item.category}
                        </td>
                        <td style={{ fontSize: 12 }}>
                          <div>
                            <code>{item.event}</code>
                          </div>
                          <div className="muted" style={{ fontSize: 11 }}>
                            {item.message}
                          </div>
                        </td>
                        <td style={{ maxWidth: 360, fontSize: 11 }}>
                          {item.data ? (
                            <code
                              role="button"
                              tabIndex={0}
                              onClick={() => toggleDiagRowExpanded(rowKey)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  toggleDiagRowExpanded(rowKey);
                                }
                              }}
                              style={
                                isExpanded
                                  ? {
                                      display: 'block',
                                      whiteSpace: 'pre-wrap',
                                      wordBreak: 'break-word',
                                      cursor: 'pointer',
                                    }
                                  : {
                                      display: 'block',
                                      whiteSpace: 'nowrap',
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                      cursor: 'pointer',
                                    }
                              }
                              title={
                                isExpanded
                                  ? t('logs.diag.collapseJson')
                                  : t('logs.diag.expandJson')
                              }
                            >
                              {isExpanded
                                ? JSON.stringify(item.data, null, 2)
                                : JSON.stringify(item.data)}
                            </code>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <input
            className="input"
            style={{ flex: 1, minWidth: 220 }}
            placeholder={t('logs.activity.searchPlaceholder')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <select
            className="select"
            style={{ width: 170 }}
            value={actionFilter}
            onChange={(e) => setActionFilter(e.target.value as typeof actionFilter)}
          >
            <option value="all">{t('logs.activity.everything')}</option>
            <option value="blocked">{t('logs.action.blocked')}</option>
            <option value="highlighted">{t('logs.action.highlighted')}</option>
            <option value="watch_paused">{t('logs.action.watch_paused')}</option>
          </select>
        </div>

        {filtered.length === 0 ? (
          <div className="muted" style={{ padding: '20px 0', textAlign: 'center', fontSize: 13 }}>
            {t('logs.activity.empty')}
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="log-table">
              <thead>
                <tr>
                  <th>{t('logs.activity.colTime')}</th>
                  <th>{t('logs.activity.colAction')}</th>
                  <th>{t('logs.activity.colVideo')}</th>
                  <th>{t('logs.activity.colTopic')}</th>
                  <th>{t('logs.activity.colMatchedBy')}</th>
                  {advancedMode && <th>{t('logs.activity.colScore')}</th>}
                </tr>
              </thead>
              <tbody>
                {filtered.map((item) => {
                  const href = buildActivityVideoHref(item.videoId, item.surface);
                  const reason = formatActivityMatchSummary(item, t);
                  const extraRuleCount =
                    item.matchedRuleCount && item.matchedRuleCount > 1
                      ? item.matchedRuleCount - 1
                      : 0;
                  return (
                    <tr key={item.id ?? `${item.timestamp}-${item.videoId}`}>
                      <td className="muted" style={{ whiteSpace: 'nowrap' }}>
                        {formatDateTime(item.timestamp, {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </td>
                      <td>
                        <span
                          className={`badge ${
                            item.action === 'highlighted'
                              ? 'badge-highlight'
                              : item.action === 'watch_paused'
                                ? 'badge-warn'
                                : 'badge-hide'
                          }`}
                        >
                          {friendlyActionLabel(item.action, t)}
                        </span>
                      </td>
                      <td>
                        {href ? (
                          <a href={href} target="_blank" rel="noreferrer">
                            {item.title}
                          </a>
                        ) : (
                          <span>{item.title}</span>
                        )}
                        {item.channelName && (
                          <div className="muted" style={{ fontSize: 11 }}>
                            {item.channelName}
                          </div>
                        )}
                      </td>
                      <td>
                        <span>{item.ruleName}</span>
                        {extraRuleCount > 0 && (
                          <span
                            className="badge badge-neutral"
                            style={{ marginInlineStart: 6, fontSize: 10 }}
                            title={t('logs.activity.extraRulesTitle', {
                              count: item.matchedRuleCount ?? 0,
                            })}
                          >
                            {t('logs.activity.extraRulesMore', { count: extraRuleCount })}
                          </span>
                        )}
                      </td>
                      <td className="muted" style={{ fontSize: 12 }}>
                        <div>
                          {advancedMode ? `${item.surface} · ${reason.heading}` : reason.heading}
                        </div>
                        {reason.detail && (
                          <div style={{ fontSize: 11, opacity: 0.85 }}>{reason.detail}</div>
                        )}
                      </td>
                      {advancedMode && <td>{Math.round(item.score * 100)}%</td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {!onShowToast && (
        <DashboardToastStack toasts={localToast.toasts} onDismiss={localToast.dismissToast} />
      )}
    </>
  );
}
