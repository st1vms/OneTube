import React, { useState } from 'react';
import { RELEASES_URL, REPO_URL } from '../data/site-content';
import { getAssetSrc } from '../useSiteLocale';
import { useWebsiteI18n } from '../useWebsiteI18n';
import { GetForChromeButton } from './GetForChromeButton';
import { EyeOffIcon, GitHubIcon, PlayIcon, SparklesIcon } from './Icons';

export function HeroSection(): React.JSX.Element {
  const { t } = useWebsiteI18n();
  const [picaluActive, setPicaluActive] = useState(true);
  const [revealedIds, setRevealedIds] = useState<string[]>([]);

  const toggleReveal = (id: string) => {
    setRevealedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const isMasked = (id: string) => picaluActive && !revealedIds.includes(id);

  const renderHeroCardStatus = (id: string) => {
    if (!picaluActive) {
      return <span className="pill">{t('hero.slotUnfiltered')}</span>;
    }
    if (revealedIds.includes(id)) {
      return (
        <>
          <span className="pill pill-hide">{t('hero.statusRevealed')}</span>
          <button
            type="button"
            className="reveal-btn"
            onClick={() => toggleReveal(id)}
          >
            {t('hero.hideAgain')}
          </button>
        </>
      );
    }
    return null;
  };

  return (
    <section className="hero" id="top">
      <div className="container hero-grid">
        <div>
          <span className="eyebrow">
            <span className="eyebrow-dot" aria-hidden="true" />
            <span className="eyebrow-text">{t('hero.eyebrow')}</span>
          </span>

          <h1 className="hero-title">
            <span className="hero-title-lead">
              <img
                src={getAssetSrc('assets/icon128.png')}
                alt=""
                aria-hidden="true"
                className="hero-brand-icon"
                width={64}
                height={64}
              />
              {t('hero.titleLead')}
            </span>{' '}
            {t('hero.titleMiddle')}{' '}
            <span className="hero-title-accent">{t('hero.titleAccent')}</span>
          </h1>

          <p className="hero-lead">{t('hero.lead')}</p>

          <div className="hero-ctas">
            <GetForChromeButton className="btn btn-primary" iconSize={17} />
            <a href="#install" className="btn btn-secondary">
              {t('hero.getPicalu')}
            </a>
            <a href="#demo" className="btn btn-secondary">
              <SparklesIcon size={17} />
              <span>{t('hero.trySim')}</span>
            </a>
            <a
              href={REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-ghost"
            >
              <GitHubIcon size={17} />
              <span>{t('hero.sourceCode')}</span>
            </a>
          </div>

          <div className="hero-metrics">
            <div className="metric-item">
              <span className="metric-value">{t('hero.metric1Value')}</span>
              <span className="metric-label">{t('hero.metric1Label')}</span>
            </div>
            <div className="metric-item">
              <span className="metric-value">{t('hero.metric2Value')}</span>
              <span className="metric-label">{t('hero.metric2Label')}</span>
            </div>
            <div className="metric-item">
              <span className="metric-value">{t('hero.metric3Value')}</span>
              <span className="metric-label">
                <a href={RELEASES_URL} target="_blank" rel="noopener noreferrer">
                  {t('hero.metric3Link')}
                </a>{' '}
                {t('hero.metric3Tail')}
              </span>
            </div>
          </div>
        </div>

        <div className="hero-stage" aria-label={t('hero.stageAria')}>
          <div className="hero-stage-bar">
            <div className="stage-title-group">
              <span className={`status-dot${picaluActive ? '' : ' paused'}`} />
              <span>{picaluActive ? t('hero.stageActive') : t('hero.stagePaused')}</span>
            </div>

            <button
              type="button"
              className={`power-toggle${picaluActive ? '' : ' is-paused'}`}
              onClick={() => {
                setPicaluActive((prev) => !prev);
                setRevealedIds([]);
              }}
              aria-pressed={picaluActive}
            >
              <span>{picaluActive ? t('hero.powerActive') : t('hero.powerPaused')}</span>
            </button>
          </div>

          <div className="stage-cards">
            <article className={`mini-yt-card${picaluActive ? ' is-highlighted' : ''}`}>
              <div className="mini-thumb accent-a">
                <PlayIcon size={26} />
                <span className="mini-duration">18:42</span>
              </div>
              <div className="mini-body">
                <h2 className="mini-card-title">{t('hero.card1Title')}</h2>
                <div className="mini-card-meta">{t('hero.card1Meta')}</div>
                <div className="mini-badge-row">
                  {picaluActive ? (
                    <span className="pill pill-accent">{t('hero.card1Badge')}</span>
                  ) : (
                    <span className="pill">{t('hero.slotUnfiltered')}</span>
                  )}
                </div>
              </div>
            </article>

            <article className={`mini-yt-card${isMasked('hero-spoiler') ? ' is-masked' : ''}`}>
              {isMasked('hero-spoiler') && (
                <div className="hatched-mask-overlay">
                  <EyeOffIcon size={22} />
                  <div className="mask-rule-name">{t('hero.card2MaskedRule')}</div>
                  <div className="mask-reason">{t('hero.card2MaskedReason')}</div>
                  <button
                    type="button"
                    className="reveal-btn"
                    onClick={() => toggleReveal('hero-spoiler')}
                  >
                    {t('hero.revealAnyway')}
                  </button>
                </div>
              )}
              <div className="mini-thumb accent-b">
                <PlayIcon size={26} />
                <span className="mini-duration">24:10</span>
              </div>
              <div className="mini-body">
                <h2 className="mini-card-title">{t('hero.card2Title')}</h2>
                <div className="mini-card-meta">{t('hero.card2Meta')}</div>
                <div className="mini-badge-row">
                  {renderHeroCardStatus('hero-spoiler')}
                </div>
              </div>
            </article>

            <article className={`mini-yt-card${isMasked('hero-drama') ? ' is-masked' : ''}`}>
              {isMasked('hero-drama') && (
                <div className="hatched-mask-overlay">
                  <EyeOffIcon size={22} />
                  <div className="mask-rule-name">{t('hero.card3MaskedRule')}</div>
                  <div className="mask-reason">{t('hero.card3MaskedReason')}</div>
                  <button
                    type="button"
                    className="reveal-btn"
                    onClick={() => toggleReveal('hero-drama')}
                  >
                    {t('hero.revealAnyway')}
                  </button>
                </div>
              )}
              <div className="mini-thumb accent-c">
                <PlayIcon size={26} />
                <span className="mini-duration">10:04</span>
              </div>
              <div className="mini-body">
                <h2 className="mini-card-title">{t('hero.card3Title')}</h2>
                <div className="mini-card-meta">{t('hero.card3Meta')}</div>
                <div className="mini-badge-row">
                  {renderHeroCardStatus('hero-drama')}
                </div>
              </div>
            </article>

            <article className="mini-yt-card">
              <div className="mini-thumb accent-d">
                <PlayIcon size={26} />
                <span className="mini-duration">14:19</span>
              </div>
              <div className="mini-body">
                <h2 className="mini-card-title">{t('hero.card4Title')}</h2>
                <div className="mini-card-meta">{t('hero.card4Meta')}</div>
                <div className="mini-badge-row">
                  <span className="pill">{t('hero.normalCard')}</span>
                </div>
              </div>
            </article>
          </div>
        </div>
      </div>
    </section>
  );
}
