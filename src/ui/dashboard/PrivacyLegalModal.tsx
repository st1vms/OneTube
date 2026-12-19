import React from 'react';
import { useI18n } from '../../shared/i18n/react';
import {
  GEMMA_PROHIBITED_USE_URL,
  GEMMA_REQUIRED_NOTICE,
  GEMMA_TERMS_URL,
  NON_AFFILIATION_DISCLAIMER,
  PRIVACY_POLICY_URL,
  TERMS_OF_USE_URL,
} from '../../shared/legal';
import { UiIcon } from '../shared/Icons';

interface PrivacyLegalModalProps {
  onClose: () => void;
}

export function PrivacyLegalModal({ onClose }: PrivacyLegalModalProps): React.JSX.Element {
  const { locale, t } = useI18n();

  return (
    <div
      className="legal-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="legal-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="legal-modal-title"
      >
        <div className="legal-modal-header">
          <h2 id="legal-modal-title" className="legal-modal-title">
            <UiIcon name="file-text" size={16} />
            <span>{t('legal.title')}</span>
          </h2>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            aria-label={t('legal.closeAria')}
            onClick={onClose}
          >
            <UiIcon name="x" size={14} />
            <span>{t('action.close')}</span>
          </button>
        </div>

        <div className="legal-modal-body">
          <section className="legal-modal-section">
            <h3>{t('legal.section.disclaimer')}</h3>
            <p>
              {locale === 'en' ? NON_AFFILIATION_DISCLAIMER : t('app.nonAffiliationFull')}
            </p>
          </section>

          <section className="legal-modal-section">
            <h3>{t('legal.section.privacy')}</h3>
            <ul>
              <li>{t('legal.privacy.item1')}</li>
              <li>{t('legal.privacy.item2')}</li>
              <li>{t('legal.privacy.item3')}</li>
              <li>{t('legal.privacy.item4')}</li>
            </ul>
            <div className="legal-modal-links">
              <a href={PRIVACY_POLICY_URL} target="_blank" rel="noopener noreferrer">
                {t('legal.readPrivacy')}
              </a>
              <span className="muted" aria-hidden="true">
                ·
              </span>
              <a href={TERMS_OF_USE_URL} target="_blank" rel="noopener noreferrer">
                {t('legal.readTerms')}
              </a>
            </div>
          </section>

          <section className="legal-modal-section">
            <h3>{t('legal.section.models')}</h3>
            <ul>
              <li>
                <strong>EmbeddingGemma-300M:</strong> {GEMMA_REQUIRED_NOTICE}.{' '}
                {locale !== 'en' && (
                  <>
                    <span>({t('app.gemmaNoticeHelper')}) </span>
                  </>
                )}
                <a href={GEMMA_TERMS_URL} target="_blank" rel="noopener noreferrer">
                  {t('legal.models.gemmaLink')}
                </a>{' '}
                ·{' '}
                <a href={GEMMA_PROHIBITED_USE_URL} target="_blank" rel="noopener noreferrer">
                  {t('legal.models.gemmaProhibitedLink')}
                </a>
                .
              </li>
              <li>
                <strong>SigLIP 2 Base:</strong> {t('legal.models.siglip')}
              </li>
            </ul>
          </section>

          <section className="legal-modal-section">
            <h3>{t('legal.section.source')}</h3>
            <p>{t('legal.source.body')}</p>
          </section>
        </div>
      </div>
    </div>
  );
}
