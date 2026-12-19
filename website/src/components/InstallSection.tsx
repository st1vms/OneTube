import React, { useState } from 'react';
import { RELEASES_URL, REPO_URL } from '../data/site-content';
import { useWebsiteI18n } from '../useWebsiteI18n';
import { GetForChromeButton } from './GetForChromeButton';

const SLIM_BUILD_CMD = `git clone ${REPO_URL}.git
cd Picalu
npm install
npm run icons
npm run build:cws`;

const BUNDLED_BUILD_CMD = `git clone ${REPO_URL}.git
cd Picalu
npm install
npm run icons
npm run fetch-models
npm run build:bundled`;

export function InstallSection(): React.JSX.Element {
  const { t } = useWebsiteI18n();
  const [buildTab, setBuildTab] = useState<'cws' | 'bundled'>('cws');
  const [copied, setCopied] = useState(false);

  const activeSnippet = buildTab === 'cws' ? SLIM_BUILD_CMD : BUNDLED_BUILD_CMD;

  const handleCopy = async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(activeSnippet);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1800);
      }
    } catch {
      // Ignore clipboard failures in restricted environments
    }
  };

  return (
    <section className="section" id="install">
      <div className="container">
        <div className="section-header">
          <span className="eyebrow">
            <span className="eyebrow-dot" aria-hidden="true" />
            <span className="eyebrow-text">{t('install.eyebrow')}</span>
          </span>
          <h2 className="section-title">{t('install.title')}</h2>
          <p className="section-subtitle">{t('install.subtitle')}</p>
        </div>

        <div className="install-grid">
          <article className="install-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <h3 className="bento-title">{t('install.releasesTitle')}</h3>
              <span className="pill pill-accent">{t('install.releasesPill')}</span>
            </div>
            <p className="bento-desc">
              {t('install.releasesDescPre')} <code>picalu-cws</code> {t('install.releasesDescMid')}{' '}
              <code>picalu-bundled</code> {t('install.releasesDescPost')}
            </p>
            <ol className="step-list">
              <li>
                {t('install.step1Pre')} <code>.zip</code> {t('install.step1Mid')}{' '}
                <code>.tar.gz</code> {t('install.step1Post')}
              </li>
              <li>
                {t('install.step2Pre')} <code>chrome://extensions</code> {t('install.step2Or')}{' '}
                <code>edge://extensions</code>, <code>brave://extensions</code>).
              </li>
              <li>
                {t('install.step3Pre')} <strong>{t('install.step3Bold')}</strong>{' '}
                {t('install.step3Post')}
              </li>
              <li>
                {t('install.step4Pre')} <strong>{t('install.step4Bold')}</strong>{' '}
                {t('install.step4Post')}
              </li>
            </ol>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 'auto' }}>
              <GetForChromeButton className="btn btn-primary btn-sm" iconSize={16} />
              <a
                href={RELEASES_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-secondary btn-sm"
              >
                {t('install.downloadReleases')}
              </a>
              <a
                href={REPO_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-ghost btn-sm"
              >
                {t('install.inspectRepo')}
              </a>
            </div>
          </article>

          <article className="install-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <h3 className="bento-title">{t('install.buildTitle')}</h3>
              <div className="tablist" role="tablist" aria-label={t('install.buildFlavorAria')}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={buildTab === 'cws'}
                  className="tab-btn"
                  onClick={() => setBuildTab('cws')}
                >
                  {t('install.slimTab')}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={buildTab === 'bundled'}
                  className="tab-btn"
                  onClick={() => setBuildTab('bundled')}
                >
                  {t('install.bundledTab')}
                </button>
              </div>
            </div>

            <p className="bento-desc">
              {buildTab === 'cws' ? t('install.slimDesc') : t('install.bundledDesc')}
            </p>

            <div className="code-block-wrap">
              <div className="code-block-header">
                <span>{buildTab === 'cws' ? 'bash · build:cws' : 'bash · build:bundled'}</span>
                <button type="button" className="copy-btn" onClick={handleCopy}>
                  {copied ? t('install.copied') : t('install.copy')}
                </button>
              </div>
              <pre className="code-pre">
                <code>{activeSnippet}</code>
              </pre>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}
