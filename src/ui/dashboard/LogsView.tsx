import React, { useCallback, useEffect, useState } from 'react';
import type { ActivityLogEntry, MatchModality, SessionStats } from '../../shared/types';
import { fetchActivityLogs, requestClearLogs } from '../shared/api';

interface LogsViewProps {
  stats: SessionStats;
  advancedMode: boolean;
  onRefreshSnapshot: () => Promise<void>;
}

function friendlyModality(modality: MatchModality): string {
  switch (modality) {
    case 'exact_text':
      return 'Title or channel';
    case 'semantic_text':
      return 'Related topic';
    case 'visual_thumbnail':
      return 'Thumbnail image';
    case 'caption':
      return 'Video captions';
    case 'video_frame':
      return 'Video scene';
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

export function LogsView({
  stats,
  advancedMode,
  onRefreshSnapshot,
}: LogsViewProps): React.JSX.Element {
  const [logs, setLogs] = useState<ActivityLogEntry[]>([]);
  const [query, setQuery] = useState('');
  const [actionFilter, setActionFilter] = useState<'all' | ActivityLogEntry['action']>('all');

  const loadLogs = useCallback(async () => {
    const res = await fetchActivityLogs(300);
    setLogs(res.logs ?? []);
  }, []);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  const handleClear = async () => {
    await requestClearLogs();
    await loadLogs();
    await onRefreshSnapshot();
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

  return (
    <>
      <div className="section-header">
        <div>
          <h1 className="section-title">Recent Activity</h1>
          <p className="section-subtitle">
            See what was hidden, highlighted, or paused. Stored privately on this device only.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="btn btn-sm" onClick={() => void loadLogs()}>
            Refresh
          </button>
          <button type="button" className="btn btn-sm btn-hide" onClick={() => void handleClear()}>
            Clear History
          </button>
        </div>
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
