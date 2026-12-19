import React from 'react';
import { useI18n } from '../../../shared/i18n/react';
import type { ExtensionSettings } from '../../../shared/types';
import { UiIcon } from '../../shared/Icons';

interface YouTubeRequestPolicyCardProps {
  settings: ExtensionSettings;
  onUpdateSetting: (patch: Partial<ExtensionSettings>) => Promise<void>;
}

export function YouTubeRequestPolicyCard({
  settings,
  onUpdateSetting,
}: YouTubeRequestPolicyCardProps): React.JSX.Element {
  const { t } = useI18n();

  return (
    <div className="card request-policy-card">
      <div className="request-policy-header">
        <div style={{ flex: '1 1 280px' }}>
          <div className="request-policy-title">
            <UiIcon name="shield-check" size={16} />
            <span>{t('models.requests.title')}</span>
          </div>
          <div className="muted" style={{ fontSize: 12, marginTop: 4, lineHeight: 1.45 }}>
            {t('models.requests.subtitle')}
          </div>
        </div>
        <span
          className={`badge ${
            settings.pageDataOnlyMode
              ? 'badge-success'
              : settings.lowTrafficMode
                ? 'badge-highlight'
                : 'badge-neutral'
          }`}
        >
          {settings.pageDataOnlyMode
            ? t('models.requests.badgePageData')
            : settings.lowTrafficMode
              ? t('models.requests.badgeLowTraffic')
              : t('models.requests.badgeStandard')}
        </span>
      </div>

      <div className="request-toggle-list">
        <div
          className={`card-soft request-toggle-card ${
            settings.pageDataOnlyMode ? 'request-toggle-card--active' : ''
          }`}
        >
          <div className="request-toggle-top">
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="request-toggle-heading">
                <span>{t('models.requests.pageDataTitle')}</span>
                <span
                  className={`badge ${
                    settings.pageDataOnlyMode ? 'badge-success' : 'badge-neutral'
                  }`}
                >
                  {settings.pageDataOnlyMode
                    ? t('models.requests.pageDataActive')
                    : t('models.requests.pageDataOff')}
                </span>
              </div>
              <div className="muted" style={{ fontSize: 12, marginTop: 4, lineHeight: 1.45 }}>
                {t('models.requests.pageDataDesc')}
              </div>
            </div>
            <label
              className="switch"
              title={
                settings.pageDataOnlyMode
                  ? t('models.requests.pageDataDisableTitle')
                  : t('models.requests.pageDataEnableTitle')
              }
            >
              <input
                type="checkbox"
                aria-label={t('models.requests.pageDataTitle')}
                checked={Boolean(settings.pageDataOnlyMode)}
                onChange={(e) => void onUpdateSetting({ pageDataOnlyMode: e.target.checked })}
              />
              <span className="switch-track" />
            </label>
          </div>

          <div className="request-tradeoff-grid">
            <div className="request-tradeoff-col">
              <span className="request-tradeoff-label request-tradeoff-label--on">
                <UiIcon name="check" size={11} />
                <span>{t('models.requests.turnOnWhen')}</span>
              </span>
              <span>{t('models.requests.pageDataOnBody')}</span>
            </div>
            <div className="request-tradeoff-col">
              <span className="request-tradeoff-label request-tradeoff-label--off">
                <UiIcon name="sliders" size={11} />
                <span>{t('models.requests.turnOffWhen')}</span>
              </span>
              <span>{t('models.requests.pageDataOffBody')}</span>
            </div>
          </div>
        </div>

        <div
          className={`card-soft request-toggle-card ${
            settings.lowTrafficMode ? 'request-toggle-card--active' : ''
          }`}
        >
          <div className="request-toggle-top">
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="request-toggle-heading">
                <span>{t('models.requests.lowTrafficTitle')}</span>
                <span className="badge badge-highlight">{t('models.requests.recommended')}</span>
              </div>
              <div className="muted" style={{ fontSize: 12, marginTop: 4, lineHeight: 1.45 }}>
                {t('models.requests.lowTrafficDesc')}
              </div>
            </div>
            <label
              className="switch"
              title={
                settings.lowTrafficMode
                  ? t('models.requests.lowTrafficDisableTitle')
                  : t('models.requests.lowTrafficEnableTitle')
              }
            >
              <input
                type="checkbox"
                aria-label={t('models.requests.lowTrafficTitle')}
                checked={Boolean(settings.lowTrafficMode)}
                onChange={(e) => void onUpdateSetting({ lowTrafficMode: e.target.checked })}
              />
              <span className="switch-track" />
            </label>
          </div>

          <div className="request-tradeoff-grid">
            <div className="request-tradeoff-col">
              <span className="request-tradeoff-label request-tradeoff-label--on">
                <UiIcon name="check" size={11} />
                <span>{t('models.requests.turnOnWhen')}</span>
              </span>
              <span>{t('models.requests.lowTrafficOnBody')}</span>
            </div>
            <div className="request-tradeoff-col">
              <span className="request-tradeoff-label request-tradeoff-label--off">
                <UiIcon name="sliders" size={11} />
                <span>{t('models.requests.turnOffWhen')}</span>
              </span>
              <span>{t('models.requests.lowTrafficOffBody')}</span>
            </div>
          </div>

          {settings.pageDataOnlyMode && (
            <div className="request-policy-note muted">{t('models.requests.bothOnNote')}</div>
          )}
        </div>
      </div>
    </div>
  );
}
