import React, { useCallback, useEffect, useState } from 'react';
import {
  DIAGNOSTIC_DISCLAIMER_FULL,
  DIAGNOSTIC_DISCLAIMER_REDACTED,
} from '../../shared/diagnostics';
import { saveSettings } from '../../shared/storage';
import type {
  ActivityLogEntry,
  CacheStats,
  DiagnosticCategory,
  DiagnosticLevel,
  DiagnosticLogEntry,
  DiagnosticRedactionMode,
  DiagnosticSource,
  ExtensionSettings,
  MatchModality,
  SessionStats,
} from '../../shared/types';
import {
  fetchActivityLogs,
  fetchDiagnosticLogs,
  requestClearDiagnosticLogs,
  requestClearLogs,
  requestExportDiagnostics,
} from '../shared/api';

interface LogsViewProps {
  stats: SessionStats;
  settings: ExtensionSettings;
  cacheStats: CacheStats;
  advancedMode: boolean;
  onRefreshSnapshot: () => Promise<void>;
}

function friendlyModality(modality: MatchModality): string {
  switch (modality) {
    case 'exact_text':
      return 'Title or channel';
    case 'semantic_text':
      return 'Related topic';
    case 'description_tags':
      return 'Description or tags';
    case 'visual_thumbnail':
      return 'Thumbnail image';
    case 'caption':
      return 'Video captions';
    case 'video_frame':
      return 'Video scene';
    case 'shorts_ad':
      return 'Shorts ad';
  }
}

function friendlyActionLabel(action: ActivityLogEntry['action']): string {
  switch (action) {
    case 'blocked':
      return 'Hidden';
    case 'highlighted':
      return 'Highlighted';
    case 'watch_paused':
      return 'Paused';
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
  cacheStats,
  advancedMode,
  onRefreshSnapshot,
}: LogsViewProps): React.JSX.Element {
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
  const [exportBusy, setExportBusy] = useState(false);
  const [exportFeedback, setExportFeedback] = useState<string | null>(null);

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

  const handleClear = async () => {
    await requestClearLogs();
    await loadLogs();
    await onRefreshSnapshot();
  };

  const handleToggleDiagLogging = async (enabled: boolean) => {
    await saveSettings({ diagnosticLoggingEnabled: enabled });
    await onRefreshSnapshot();
  };

  const handleClearDiagLogs = async () => {
    await requestClearDiagnosticLogs();
    await loadDiagLogs();
    await onRefreshSnapshot();
    setExportFeedback('Diagnostic logs cleared.');
  };

  const handleExportDiagnostics = async (mode: 'download' | 'copy') => {
    setExportBusy(true);
    setExportFeedback(null);
    try {
      const redactionMode: DiagnosticRedactionMode = includeUnredacted ? 'full' : 'redacted';
      const exported = await requestExportDiagnostics(redactionMode);
      if (!exported?.bundle?.summary) {
        throw new Error('Diagnostic bundle was empty — try reloading YoutubeOne in chrome://extensions.');
      }
      const { filename, bundle } = exported;
      const jsonText = JSON.stringify(bundle, null, 2);

      if (mode === 'copy') {
        await navigator.clipboard.writeText(jsonText);
        setExportFeedback(
          `Copied ${bundle.summary.totalEvents} diagnostic event(s) (${redactionMode}) to clipboard.`
        );
      } else {
        const blob = new Blob([jsonText], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();
        URL.revokeObjectURL(url);
        setExportFeedback(
          `Exported ${filename} (${bundle.summary.totalEvents} events, ${redactionMode}).`
        );
      }
    } catch (err) {
      setExportFeedback(
        `Export failed: ${err instanceof Error ? err.message : String(err)}`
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
      entry.videoId.toLowerCase().includes(q)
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
            {advancedMode ? 'Activity & Diagnostics' : 'Recent Activity'}
          </h1>
          <div className="section-header-actions">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                void loadLogs();
                if (advancedMode) void loadDiagLogs();
              }}
            >
              Refresh
            </button>
            <button type="button" className="btn btn-sm btn-hide" onClick={() => void handleClear()}>
              Clear History
            </button>
          </div>
        </div>
        <p className="section-subtitle">
          See what was hidden, highlighted, or paused. Stored privately on this device only.
        </p>
      </div>

      <div
        className="stats-grid"
        style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))' }}
      >
        <div className="stat-tile">
          <div className="stat-value" style={{ color: 'var(--hide)' }}>
            {stats.videosBlocked}
          </div>
          <div className="stat-label">Videos Hidden</div>
        </div>
        <div className="stat-tile">
          <div className="stat-value" style={{ color: 'var(--accent)' }}>
            {stats.videosHighlighted}
          </div>
          <div className="stat-label">Videos Highlighted</div>
        </div>
        <div className="stat-tile">
          <div className="stat-value" style={{ color: 'var(--warn)' }}>
            {stats.watchPauses}
          </div>
          <div className="stat-label">Paused on Watch</div>
        </div>
        {advancedMode && (
          <>
            <div className="stat-tile">
              <div className="stat-value">{stats.videosScanned}</div>
              <div className="stat-label">Total Scanned</div>
            </div>
            <div className="stat-tile">
              <div className="stat-value">{stats.cacheHitRate}%</div>
              <div className="stat-label">Cache Hit Rate</div>
            </div>
            <div className="stat-tile">
              <div className="stat-value">{stats.avgInferenceMs}ms</div>
              <div className="stat-label">Avg Latency</div>
            </div>
          </>
        )}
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
                <strong>Diagnostic Logging &amp; Export</strong>
                <span className="badge badge-neutral">Advanced</span>
                <span className={`badge ${diagEnabled ? 'badge-success' : 'badge-neutral'}`}>
                  {diagEnabled ? `Recording · ${diagTotal} events` : 'Paused'}
                </span>
              </div>
              <div className="muted" style={{ fontSize: 12, marginTop: 3 }}>
                Records local model downloads, WebGPU/WASM initialization, caption &amp; thumbnail
                fetches, evaluation timings, DOM/shelf events, and errors so testers can export a
                structured troubleshooting file.
              </div>
            </div>

            <label className="switch" title="Toggle local diagnostic logging">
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
            style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 6, fontSize: 12 }}
          >
            <strong>
              {includeUnredacted
                ? 'Privacy Disclaimer — Unredacted Content Selected'
                : 'Privacy Disclaimer — Privacy-Safe Redacted Export (Default)'}
            </strong>
            <div style={{ lineHeight: 1.45 }}>
              {includeUnredacted ? DIAGNOSTIC_DISCLAIMER_FULL : DIAGNOSTIC_DISCLAIMER_REDACTED}
            </div>
            <label
              className="checkbox-item"
              style={{ marginTop: 4, fontSize: 12, fontWeight: 500 }}
            >
              <input
                type="checkbox"
                checked={includeUnredacted}
                onChange={(e) => setIncludeUnredacted(e.target.checked)}
              />
              Include unredacted video IDs, titles, channel names &amp; rule keywords (opt-in for
              reproducing specific scoring issues)
            </label>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={exportBusy}
              onClick={() => void handleExportDiagnostics('download')}
            >
              {exportBusy ? 'Preparing export...' : 'Export Diagnostic Log (.json)'}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={exportBusy}
              onClick={() => void handleExportDiagnostics('copy')}
            >
              Copy JSON
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void loadDiagLogs()}
            >
              Refresh Events
            </button>
            <button
              type="button"
              className="btn btn-sm btn-hide"
              onClick={() => void handleClearDiagLogs()}
            >
              Clear Diagnostic Logs
            </button>
            {exportFeedback && (
              <span className="muted" style={{ fontSize: 12 }}>
                {exportFeedback}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input
              className="input"
              style={{ flex: 1, minWidth: 200 }}
              placeholder="Filter diagnostic events, messages, or JSON payload..."
              value={diagQuery}
              onChange={(e) => setDiagQuery(e.target.value)}
            />
            <select
              className="select"
              style={{ width: 120 }}
              value={diagLevel}
              onChange={(e) => setDiagLevel(e.target.value as typeof diagLevel)}
            >
              <option value="all">All Levels</option>
              <option value="error">Errors</option>
              <option value="warn">Warnings</option>
              <option value="info">Info</option>
              <option value="debug">Debug</option>
            </select>
            <select
              className="select"
              style={{ width: 130 }}
              value={diagCategory}
              onChange={(e) => setDiagCategory(e.target.value as typeof diagCategory)}
            >
              <option value="all">All Categories</option>
              <option value="model">Model</option>
              <option value="eval">Evaluation</option>
              <option value="network">Network</option>
              <option value="dom">DOM / UI</option>
              <option value="lifecycle">Lifecycle</option>
              <option value="settings">Settings</option>
            </select>
            <select
              className="select"
              style={{ width: 125 }}
              value={diagSource}
              onChange={(e) => setDiagSource(e.target.value as typeof diagSource)}
            >
              <option value="all">All Sources</option>
              <option value="worker">Worker</option>
              <option value="sw">Service Worker</option>
              <option value="offscreen">Offscreen</option>
              <option value="content">Content Script</option>
            </select>
          </div>

          {filteredDiag.length === 0 ? (
            <div className="muted" style={{ padding: '16px 0', textAlign: 'center', fontSize: 12 }}>
              No diagnostic events match the current filter.
            </div>
          ) : (
            <div style={{ overflowX: 'auto', maxHeight: 360, overflowY: 'auto' }}>
              <table className="log-table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Level</th>
                    <th>Source / Category</th>
                    <th>Event &amp; Message</th>
                    <th>Data</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredDiag.slice(0, 200).map((item) => (
                    <tr key={item.id ?? `${item.timestamp}-${item.event}`}>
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
                      <td style={{ maxWidth: 320, fontSize: 11 }}>
                        {item.data ? (
                          <code
                            style={{
                              display: 'block',
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                            title={JSON.stringify(item.data, null, 2)}
                          >
                            {JSON.stringify(item.data)}
                          </code>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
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
            placeholder="Search by video title, channel, or topic..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <select
            className="select"
            style={{ width: 170 }}
            value={actionFilter}
            onChange={(e) => setActionFilter(e.target.value as typeof actionFilter)}
          >
            <option value="all">Everything</option>
            <option value="blocked">Hidden</option>
            <option value="highlighted">Highlighted</option>
            <option value="watch_paused">Paused</option>
          </select>
        </div>

        {filtered.length === 0 ? (
          <div className="muted" style={{ padding: '20px 0', textAlign: 'center', fontSize: 13 }}>
            Nothing here yet. Once you browse YouTube with a topic enabled, matches will show up
            here.
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="log-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Action</th>
                  <th>Video</th>
                  <th>Topic</th>
                  <th>Matched by</th>
                  {advancedMode && <th>Score</th>}
                </tr>
              </thead>
              <tbody>
                {filtered.map((item) => (
                  <tr key={item.id ?? `${item.timestamp}-${item.videoId}`}>
                    <td className="muted" style={{ whiteSpace: 'nowrap' }}>
                      {new Date(item.timestamp).toLocaleTimeString([], {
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
                        {friendlyActionLabel(item.action)}
                      </span>
                    </td>
                    <td>
                      <a
                        href={`https://www.youtube.com/watch?v=${item.videoId}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {item.title}
                      </a>
                      {item.channelName && (
                        <div className="muted" style={{ fontSize: 11 }}>
                          {item.channelName}
                        </div>
                      )}
                    </td>
                    <td>{item.ruleName}</td>
                    <td className="muted">
                      {advancedMode
                        ? `${item.surface} · ${item.modality}`
                        : friendlyModality(item.modality)}
                    </td>
                    {advancedMode && <td>{Math.round(item.score * 100)}%</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
