import React from 'react';
import { getLocalizedDiagnosticUiCopy } from '../../../shared/diagnostics';
import { useI18n } from '../../../shared/i18n/react';
import type {
  DiagnosticCategory,
  DiagnosticLevel,
  DiagnosticLogEntry,
  DiagnosticSource,
} from '../../../shared/types';
import { UiIcon } from '../../shared/Icons';
import { formatDiagTime, levelBadgeClass } from './log-formatters';

interface DiagnosticsPanelProps {
  diagEnabled: boolean;
  diagTotal: number;
  filteredDiag: DiagnosticLogEntry[];
  diagQuery: string;
  diagLevel: 'all' | DiagnosticLevel;
  diagCategory: 'all' | DiagnosticCategory;
  diagSource: 'all' | DiagnosticSource;
  includeUnredacted: boolean;
  expandedDiagKeys: Set<string>;
  exportBusy: boolean;
  onToggleDiagLogging: (enabled: boolean) => Promise<void>;
  onIncludeUnredactedChange: (checked: boolean) => void;
  onExportDiagnostics: (mode: 'download' | 'copy') => Promise<void>;
  onRefreshDiag: () => Promise<void>;
  onClearDiagLogs: () => Promise<void>;
  onDiagQueryChange: (value: string) => void;
  onDiagLevelChange: (value: 'all' | DiagnosticLevel) => void;
  onDiagCategoryChange: (value: 'all' | DiagnosticCategory) => void;
  onDiagSourceChange: (value: 'all' | DiagnosticSource) => void;
  onToggleDiagRowExpanded: (rowKey: string) => void;
}

export function DiagnosticsPanel({
  diagEnabled,
  diagTotal,
  filteredDiag,
  diagQuery,
  diagLevel,
  diagCategory,
  diagSource,
  includeUnredacted,
  expandedDiagKeys,
  exportBusy,
  onToggleDiagLogging,
  onIncludeUnredactedChange,
  onExportDiagnostics,
  onRefreshDiag,
  onClearDiagLogs,
  onDiagQueryChange,
  onDiagLevelChange,
  onDiagCategoryChange,
  onDiagSourceChange,
  onToggleDiagRowExpanded,
}: DiagnosticsPanelProps): React.JSX.Element {
  const { t } = useI18n();
  const diagUiCopy = getLocalizedDiagnosticUiCopy(t);

  return (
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
            onChange={(e) => void onToggleDiagLogging(e.target.checked)}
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
              onChange={(e) => onIncludeUnredactedChange(e.target.checked)}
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
          onClick={() => void onExportDiagnostics('download')}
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
          onClick={() => void onExportDiagnostics('copy')}
        >
          <UiIcon name="copy" size={13} />
          <span>
            {includeUnredacted ? t('logs.diag.copyUnredacted') : t('logs.diag.copyRedacted')}
          </span>
        </button>
        <button type="button" className="btn btn-sm" onClick={() => void onRefreshDiag()}>
          <UiIcon name="refresh-cw" size={13} />
          <span>{t('logs.diag.refreshEvents')}</span>
        </button>
        <button
          type="button"
          className="btn btn-sm btn-hide"
          onClick={() => void onClearDiagLogs()}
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
          onChange={(e) => onDiagQueryChange(e.target.value)}
        />
        <select
          className="select"
          style={{ width: 120 }}
          value={diagLevel}
          onChange={(e) => onDiagLevelChange(e.target.value as 'all' | DiagnosticLevel)}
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
          onChange={(e) => onDiagCategoryChange(e.target.value as 'all' | DiagnosticCategory)}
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
          onChange={(e) => onDiagSourceChange(e.target.value as 'all' | DiagnosticSource)}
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
                          onClick={() => onToggleDiagRowExpanded(rowKey)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              onToggleDiagRowExpanded(rowKey);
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
  );
}
