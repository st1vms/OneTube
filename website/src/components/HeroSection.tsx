import React, { useState } from 'react';
import { CHROME_WEB_STORE_URL, RELEASES_URL, REPO_URL } from '../data/site-content';
import { DownloadIcon, EyeOffIcon, GitHubIcon, PlayIcon, SparklesIcon } from './Icons';

export function HeroSection(): React.JSX.Element {
  const [picaluActive, setPicaluActive] = useState(true);
  const [revealedIds, setRevealedIds] = useState<string[]>([]);

  const toggleReveal = (id: string) => {
    setRevealedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const isMasked = (id: string) => picaluActive && !revealedIds.includes(id);

  const renderHeroCardStatus = (id: string) => {
    if (!picaluActive) {
      return <span className="pill">Unfiltered slot</span>;
    }
    if (revealedIds.includes(id)) {
      return (
        <>
          <span className="pill pill-hide">Revealed</span>
          <button
            type="button"
            className="reveal-btn"
            onClick={() => toggleReveal(id)}
          >
            Hide again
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
            <span className="eyebrow-dot" />
            On-Device AI · No Tracking · Source-Available
          </span>

          <h1 className="hero-title">
            Reclaim Your YouTube Feed with{' '}
            <span className="hero-title-accent">On-Device Intelligence</span>
          </h1>

          <p className="hero-lead">
            Picalu filters distractions, elevates favorite topics into glowing native shelves, and
            monitors Shorts and Watch playback directly inside your Chromium browser—with no
            developer servers, analytics, or telemetry.
          </p>

          <div className="hero-ctas">
            {CHROME_WEB_STORE_URL ? (
              <a
                href={CHROME_WEB_STORE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-primary"
              >
                <DownloadIcon size={17} />
                <span>Get for Chrome</span>
              </a>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                aria-disabled="true"
                title="Chrome Web Store link coming soon"
                onClick={(e) => e.preventDefault()}
              >
                <DownloadIcon size={17} />
                <span>Get for Chrome</span>
              </button>
            )}
            <a href="#install" className="btn btn-secondary">
              Get Picalu
            </a>
            <a href="#demo" className="btn btn-secondary">
              <SparklesIcon size={17} />
              <span>Try Live Simulator</span>
            </a>
            <a
              href={REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-ghost"
            >
              <GitHubIcon size={17} />
              <span>Source Code</span>
            </a>
          </div>

          <div className="hero-metrics">
            <div className="metric-item">
              <span className="metric-value">100+ Languages</span>
              <span className="metric-label">EmbeddingGemma &amp; SigLIP 2</span>
            </div>
            <div className="metric-item">
              <span className="metric-value">WebGPU + WASM</span>
              <span className="metric-label">Hardware-accelerated in MV3</span>
            </div>
            <div className="metric-item">
              <span className="metric-value">0 Developer Servers</span>
              <span className="metric-label">
                <a href={RELEASES_URL} target="_blank" rel="noopener noreferrer">
                  Prebuilt Releases
                </a>{' '}
                &amp; auditable code
              </span>
            </div>
          </div>
        </div>

        <div className="hero-stage" aria-label="Interactive Picalu feed preview">
          <div className="hero-stage-bar">
            <div className="stage-title-group">
              <span className={`status-dot${picaluActive ? '' : ' paused'}`} />
              <span>{picaluActive ? 'Picalu Active on Home Feed' : 'Picalu Paused (Raw Feed)'}</span>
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
              <span>{picaluActive ? 'Active · Click to Pause' : 'Paused · Click to Resume'}</span>
            </button>
          </div>

          <div className="stage-cards">
            <article className={`mini-yt-card${picaluActive ? ' is-highlighted' : ''}`}>
              <div className="mini-thumb accent-a">
                <PlayIcon size={26} />
                <span className="mini-duration">18:42</span>
              </div>
              <div className="mini-body">
                <h2 className="mini-card-title">JWST Maps Carbon in a Distant Exoplanet</h2>
                <div className="mini-card-meta">Deep Sky Observatory · 412K views</div>
                <div className="mini-badge-row">
                  {picaluActive ? (
                    <span className="pill pill-accent">Highlighted · Semantic 0.91</span>
                  ) : (
                    <span className="pill">Unfiltered slot</span>
                  )}
                </div>
              </div>
            </article>

            <article className={`mini-yt-card${isMasked('hero-spoiler') ? ' is-masked' : ''}`}>
              {isMasked('hero-spoiler') && (
                <div className="hatched-mask-overlay">
                  <EyeOffIcon size={22} />
                  <div className="mask-rule-name">Masked: Game Spoilers</div>
                  <div className="mask-reason">Title Keyword · 1.00</div>
                  <button
                    type="button"
                    className="reveal-btn"
                    onClick={() => toggleReveal('hero-spoiler')}
                  >
                    Reveal anyway
                  </button>
                </div>
              )}
              <div className="mini-thumb accent-b">
                <PlayIcon size={26} />
                <span className="mini-duration">24:10</span>
              </div>
              <div className="mini-body">
                <h2 className="mini-card-title">Final Boss &amp; Secret Ending Explained!</h2>
                <div className="mini-card-meta">LoreVault Gaming · 680K views</div>
                <div className="mini-badge-row">
                  {renderHeroCardStatus('hero-spoiler')}
                </div>
              </div>
            </article>

            <article className={`mini-yt-card${isMasked('hero-drama') ? ' is-masked' : ''}`}>
              {isMasked('hero-drama') && (
                <div className="hatched-mask-overlay">
                  <EyeOffIcon size={22} />
                  <div className="mask-rule-name">Masked: Clickbait &amp; Drama</div>
                  <div className="mask-reason">Semantic + Title · 0.94</div>
                  <button
                    type="button"
                    className="reveal-btn"
                    onClick={() => toggleReveal('hero-drama')}
                  >
                    Reveal anyway
                  </button>
                </div>
              )}
              <div className="mini-thumb accent-c">
                <PlayIcon size={26} />
                <span className="mini-duration">10:04</span>
              </div>
              <div className="mini-body">
                <h2 className="mini-card-title">EXPOSED!! Everything Went GONE WRONG</h2>
                <div className="mini-card-meta">Daily Hype Clips · 1.2M views</div>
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
                <h2 className="mini-card-title">Bill Evans &amp; Minor Ninth Piano Voicings</h2>
                <div className="mini-card-meta">Harmonic Studio · 198K views</div>
                <div className="mini-badge-row">
                  <span className="pill">Normal feed card</span>
                </div>
              </div>
            </article>
          </div>
        </div>
      </div>
    </section>
  );
}
