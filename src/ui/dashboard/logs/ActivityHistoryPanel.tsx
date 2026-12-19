import React from 'react';
import { useI18n } from '../../../shared/i18n/react';
import type { ActivityLogEntry } from '../../../shared/types';
import {
  buildActivityVideoHref,
  formatActivityMatchSummary,
  friendlyActionLabel,
} from './log-formatters';

interface ActivityHistoryPanelProps {
  entries: ActivityLogEntry[];
  query: string;
  actionFilter: 'all' | ActivityLogEntry['action'];
  advancedMode: boolean;
  onQueryChange: (value: string) => void;
  onActionFilterChange: (value: 'all' | ActivityLogEntry['action']) => void;
}

export function ActivityHistoryPanel({
  entries,
  query,
  actionFilter,
  advancedMode,
  onQueryChange,
  onActionFilterChange,
}: ActivityHistoryPanelProps): React.JSX.Element {
  const { t, formatDateTime } = useI18n();

  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <input
          className="input"
          style={{ flex: 1, minWidth: 220 }}
          placeholder={t('logs.activity.searchPlaceholder')}
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
        />
        <select
          className="select"
          style={{ width: 170 }}
          value={actionFilter}
          onChange={(e) => onActionFilterChange(e.target.value as 'all' | ActivityLogEntry['action'])}
        >
          <option value="all">{t('logs.activity.everything')}</option>
          <option value="blocked">{t('logs.action.blocked')}</option>
          <option value="highlighted">{t('logs.action.highlighted')}</option>
          <option value="watch_paused">{t('logs.action.watch_paused')}</option>
        </select>
      </div>

      {entries.length === 0 ? (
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
              {entries.map((item) => {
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
  );
}
