import React, { useState } from 'react';
import { RELEASES_URL, REPO_URL } from '../data/site-content';
import { useWebsiteI18n } from '../useWebsiteI18n';
import { GetForChromeButton } from './GetForChromeButton';

const SLIM_BUILD_CMD = `git clone ${REPO_URL}.git
cd Picalu
npm install
npm run build:cws`;

const BUNDLED_BUILD_CMD = `git clone ${REPO_URL}.git
cd Picalu
npm install
npm run fetch-models
npm run build:bundled`;

const INLINE_MARKUP_RE = /\*\*([^*]+)\*\*|`([^`]+)`/g;

function renderInlineMarkup(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  INLINE_MARKUP_RE.lastIndex = 0;
  while ((match = INLINE_MARKUP_RE.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    if (match[1] !== undefined) {
      nodes.push(<strong key={`b-${key++}`}>{match[1]}</strong>);
    } else if (match[2] !== undefined) {
      nodes.push(<code key={`c-${key++}`}>{match[2]}</code>);
    }
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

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

        <div className="install-requirements" role="list">
          <div className="install-req-item" role="listitem">
            <span className="install-req-label">{t('install.reqBrowserTitle')}</span>
            <p className="install-req-text">{t('install.reqBrowserBody')}</p>
          </div>
          <div className="install-req-item" role="listitem">
            <span className="install-req-label">{t('install.reqAiTitle')}</span>
            <p className="install-req-text">{t('install.reqAiBody')}</p>
          </div>
          <div className="install-req-item" role="listitem">
            <span className="install-req-label">{t('install.reqBuildTitle')}</span>
            <p className="install-req-text">{t('install.reqBuildBody')}</p>
          </div>
        </div>

        <div className="install-grid">
          <article className="install-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <h3 className="bento-title">{t('install.releasesTitle')}</h3>
              <span className="pill pill-accent">{t('install.releasesPill')}</span>
            </div>
            <ul className="install-choice-list">
              <li>{renderInlineMarkup(t('install.choiceSlim'))}</li>
              <li>{renderInlineMarkup(t('install.choiceBundled'))}</li>
            </ul>
            <ol className="step-list">
              <li>{renderInlineMarkup(t('install.step1'))}</li>
              <li>{renderInlineMarkup(t('install.step2'))}</li>
              <li>{renderInlineMarkup(t('install.step3'))}</li>
              <li>{renderInlineMarkup(t('install.step4'))}</li>
              <li>{renderInlineMarkup(t('install.step5'))}</li>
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

            <p className="install-prereq">{renderInlineMarkup(t('install.buildPrereq'))}</p>

            <p className="bento-desc">
              {renderInlineMarkup(buildTab === 'cws' ? t('install.slimDesc') : t('install.bundledDesc'))}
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

            <p className="install-card-note">{renderInlineMarkup(t('install.buildNextStep'))}</p>
          </article>
        </div>
      </div>
    </section>
  );
}
