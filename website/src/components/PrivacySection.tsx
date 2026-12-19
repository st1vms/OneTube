import React from 'react';
import { PRIVACY_POLICY_URL, TERMS_OF_USE_URL } from '../data/site-content';
import { getLocalizedHref } from '../useSiteLocale';
import { useWebsiteI18n } from '../useWebsiteI18n';
import { ShieldIcon } from './Icons';

export function PrivacySection(): React.JSX.Element {
  const { locale, t } = useWebsiteI18n();
  const privacyHref = getLocalizedHref(locale, 'privacy');

  return (
    <section className="section" id="privacy">
      <div className="container">
        <div className="section-header">
          <span className="eyebrow">
            <span className="eyebrow-dot" aria-hidden="true" />
            <span className="eyebrow-text">{t('privacySec.eyebrow')}</span>
          </span>
          <h2 className="section-title">{t('privacySec.title')}</h2>
          <p className="section-subtitle">{t('privacySec.subtitle')}</p>
        </div>

        <div className="privacy-grid">
          <article className="privacy-card privacy-card-highlight">
            <span className="pill pill-success">{t('privacySec.card1Pill')}</span>
            <h3 className="bento-title" style={{ fontSize: '1.05rem' }}>
              {t('privacySec.card1Title')}
            </h3>
            <p className="bento-desc" style={{ fontSize: '0.88rem' }}>
              {t('privacySec.card1Body')}
            </p>
          </article>

          <article className="privacy-card">
            <span className="pill pill-accent">{t('privacySec.card2Pill')}</span>
            <h3 className="bento-title" style={{ fontSize: '1.05rem' }}>
              {t('privacySec.card2Title')}
            </h3>
            <p className="bento-desc" style={{ fontSize: '0.88rem' }}>
              {t('privacySec.card2Body')}
            </p>
          </article>

          <article className="privacy-card">
            <span className="pill">{t('privacySec.card3Pill')}</span>
            <h3 className="bento-title" style={{ fontSize: '1.05rem' }}>
              {t('privacySec.card3Title')}
            </h3>
            <p className="bento-desc" style={{ fontSize: '0.88rem' }}>
              {t('privacySec.card3Body')}
            </p>
          </article>

          <article className="privacy-card">
            <span className="pill">{t('privacySec.card4Pill')}</span>
            <h3 className="bento-title" style={{ fontSize: '1.05rem' }}>
              {t('privacySec.card4Title')}
            </h3>
            <p className="bento-desc" style={{ fontSize: '0.88rem' }}>
              {t('privacySec.card4Body')}
            </p>
          </article>
        </div>

        <div className="privacy-cta-bar">
          <div className="privacy-cta-copy">
            <div className="bento-icon">
              <ShieldIcon size={20} />
            </div>
            <div>
              <strong style={{ display: 'block', fontSize: '1rem' }}>
                {t('privacySec.ctaTitle')}
              </strong>
              <span style={{ fontSize: '0.88rem', color: 'var(--text-muted)' }}>
                {t('privacySec.ctaDesc')}
              </span>
            </div>
          </div>

          <div className="privacy-cta-actions">
            <a href={privacyHref} className="btn btn-primary btn-sm">
              {t('privacySec.readPolicy')}
            </a>
            <a
              href={PRIVACY_POLICY_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-secondary btn-sm"
            >
              {t('privacySec.policyMd')}
            </a>
            <a
              href={TERMS_OF_USE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-ghost btn-sm"
            >
              {t('privacySec.termsOfUse')}
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}
