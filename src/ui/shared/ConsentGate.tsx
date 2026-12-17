import React from 'react';
import type { LocalePreference } from '../../shared/i18n/locales';
import { useI18n } from '../../shared/i18n/react';
import {
  NON_AFFILIATION_DISCLAIMER,
  PRIVACY_POLICY_URL,
  TERMS_OF_USE_URL,
} from '../../shared/legal';
import { APP_VERSION } from '../../shared/version';
import { UiIcon } from './Icons';
import { LanguageSelect } from './LanguageSelect';

export interface ConsentGateProps {
  variant: 'full' | 'compact';
  buildMode?: 'cws' | 'bundled';
  busy?: boolean;
  onAgree: () => Promise<void> | void;
  onOpenFullScreen?: () => void;
  onLanguageChange?: (next: LocalePreference) => Promise<void> | void;
}

export function ConsentGate({
  variant,
  buildMode = 'cws',
  busy = false,
  onAgree,
  onOpenFullScreen,
  onLanguageChange,
}: ConsentGateProps): React.JSX.Element {
  const { t } = useI18n();
  const isCompact = variant === 'compact';

  return (
    <div
      className={isCompact ? 'popup-root consent-popup' : 'consent-screen'}
      role="region"
      aria-labelledby="picalu-consent-title"
    >
      <div className={isCompact ? 'consent-card consent-card--compact' : 'consent-card'}>
        <div className="consent-header">
          <div className="consent-brand-row">
            <span className="consent-brand-icon" aria-hidden="true">
              <UiIcon name="shield-check" size={isCompact ? 16 : 20} />
            </span>
            <div>
              <h1 id="picalu-consent-title" className="consent-title">
                {t('consent.title')}
              </h1>
              <div className="muted" style={{ fontSize: isCompact ? 11.5 : 13 }}>
                {t('consent.subtitle')}
              </div>
            </div>
            <div className="consent-header-meta">
              <LanguageSelect compact placement="down" onChanged={onLanguageChange} />
              <span className="badge badge-neutral" style={{ fontSize: 11 }}>
                v{APP_VERSION}
              </span>
            </div>
          </div>
        </div>

        <ul className="consent-list">
          <li>
            <strong>{t('consent.item1.title')}</strong> {t('consent.item1.body')}
          </li>
          <li>
            <strong>{t('consent.item2.title')}</strong> {t('consent.item2.bodyPrefix')}{' '}
            {buildMode === 'bundled' ? t('consent.item2.bundled') : t('consent.item2.cws')}
          </li>
          <li>
            <strong>{t('consent.item3.title')}</strong> {t('consent.item3.body')}
          </li>
          <li>
            <strong>{t('consent.item4.title')}</strong> {t('consent.item4.body')}
          </li>
        </ul>

        <div className="consent-links">
          <a href={PRIVACY_POLICY_URL} target="_blank" rel="noopener noreferrer">
            {t('consent.privacyPolicy')}
          </a>
          <span className="muted" aria-hidden="true">
            ·
          </span>
          <a href={TERMS_OF_USE_URL} target="_blank" rel="noopener noreferrer">
            {t('consent.termsOfUse')}
          </a>
        </div>

        <div className="consent-actions">
          <button
            type="button"
            className={`btn btn-primary ${isCompact ? 'btn-sm' : ''}`}
            disabled={busy}
            onClick={() => void onAgree()}
          >
            <UiIcon name={busy ? 'loader' : 'check'} size={14} spin={busy} />
            <span>{busy ? t('consent.agreeing') : t('consent.agree')}</span>
          </button>
          {isCompact && onOpenFullScreen && (
            <button type="button" className="btn btn-sm" onClick={onOpenFullScreen}>
              <UiIcon name="layout-dashboard" size={13} />
              <span>{t('consent.openFullScreen')}</span>
            </button>
          )}
        </div>

        <p className="consent-footnote muted">
          {t('consent.footnote')} {NON_AFFILIATION_DISCLAIMER}
        </p>
      </div>
    </div>
  );
}
