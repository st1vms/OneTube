import React from 'react';
import {
  CONTRIBUTING_URL,
  GEMMA_PROHIBITED_USE_URL,
  GEMMA_REQUIRED_NOTICE,
  GEMMA_TERMS_URL,
  ISSUES_URL,
  LICENSE_URL,
  NON_AFFILIATION_DISCLAIMER,
  NOTICE_URL,
  PRIVACY_POLICY_URL,
  RELEASES_URL,
  REPO_URL,
  TERMS_OF_USE_URL,
} from '../data/site-content';
import { getAssetSrc, getLocalizedHref } from '../useSiteLocale';
import { useWebsiteI18n } from '../useWebsiteI18n';

export function Footer(): React.JSX.Element {
  const { locale, t } = useWebsiteI18n();
  const homeHref = getLocalizedHref(locale, 'index');
  const privacyHref = getLocalizedHref(locale, 'privacy');

  return (
    <footer className="footer">
      <div className="container">
        <div className="footer-grid">
          <div>
            <a href={homeHref} className="brand-link" style={{ marginBottom: 12 }}>
              <img
                src={getAssetSrc('assets/icon128.png')}
                alt="Picalu"
                className="brand-logo"
                width={32}
                height={32}
              />
              <span>Picalu</span>
            </a>
            <p className="bento-desc" style={{ maxWidth: '42ch', fontSize: '0.9rem' }}>
              {t('footer.descPrefix')}{' '}
              <a href={LICENSE_URL} target="_blank" rel="noopener noreferrer">
                {t('footer.licenseLink')}
              </a>
              .
            </p>
          </div>

          <div>
            <h3 className="footer-heading">{t('footer.explore')}</h3>
            <ul className="footer-list">
              <li>
                <a href={getLocalizedHref(locale, 'index', 'demo')}>{t('footer.linkSimulator')}</a>
              </li>
              <li>
                <a href={getLocalizedHref(locale, 'index', 'features')}>{t('footer.linkFeatures')}</a>
              </li>
              <li>
                <a href={getLocalizedHref(locale, 'index', 'ai')}>{t('footer.linkAi')}</a>
              </li>
              <li>
                <a href={getLocalizedHref(locale, 'index', 'install')}>{t('footer.linkInstall')}</a>
              </li>
            </ul>
          </div>

          <div>
            <h3 className="footer-heading">{t('footer.repository')}</h3>
            <ul className="footer-list">
              <li>
                <a href={REPO_URL} target="_blank" rel="noopener noreferrer">
                  {t('footer.githubRepo')}
                </a>
              </li>
              <li>
                <a href={RELEASES_URL} target="_blank" rel="noopener noreferrer">
                  {t('footer.prebuiltReleases')}
                </a>
              </li>
              <li>
                <a href={ISSUES_URL} target="_blank" rel="noopener noreferrer">
                  {t('footer.reportIssue')}
                </a>
              </li>
              <li>
                <a href={CONTRIBUTING_URL} target="_blank" rel="noopener noreferrer">
                  {t('footer.contributing')}
                </a>
              </li>
            </ul>
          </div>

          <div>
            <h3 className="footer-heading">{t('footer.privacyLegal')}</h3>
            <ul className="footer-list">
              <li>
                <a href={privacyHref}>{t('footer.privacySite')}</a>
              </li>
              <li>
                <a href={PRIVACY_POLICY_URL} target="_blank" rel="noopener noreferrer">
                  {t('footer.privacyGithub')}
                </a>
              </li>
              <li>
                <a href={TERMS_OF_USE_URL} target="_blank" rel="noopener noreferrer">
                  {t('footer.termsOfUse')}
                </a>
              </li>
              <li>
                <a href={LICENSE_URL} target="_blank" rel="noopener noreferrer">
                  {t('footer.sourceLicense')}
                </a>
              </li>
              <li>
                <a href={NOTICE_URL} target="_blank" rel="noopener noreferrer">
                  {t('footer.thirdParty')}
                </a>
              </li>
            </ul>
          </div>
        </div>

        <div className="footer-legal">
          <div>
            <strong>{t('footer.aiNoticesLabel')}</strong> {GEMMA_REQUIRED_NOTICE}{' '}
            {t('footer.aiNoticesInclude')}{' '}
            <a href={GEMMA_PROHIBITED_USE_URL} target="_blank" rel="noopener noreferrer">
              {t('footer.gemmaProhibited')}
            </a>
            ;{' '}
            <a href={GEMMA_TERMS_URL} target="_blank" rel="noopener noreferrer">
              ai.google.dev/gemma/terms
            </a>
            {t('footer.siglipTail')}
          </div>
          <div>{NON_AFFILIATION_DISCLAIMER}</div>
        </div>
      </div>
    </footer>
  );
}
