import React, { useState } from 'react';
import { CHROME_WEB_STORE_URL, RELEASES_URL, REPO_URL } from '../data/site-content';
import { DownloadIcon } from './Icons';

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
            <span className="eyebrow-dot" />
            Install &amp; Build
          </span>
          <h2 className="section-title">Ready in Minutes on Any Chromium Browser</h2>
          <p className="section-subtitle">
            Download a prebuilt GitHub Release archive or build either the Slim or Bundled package
            yourself. Compatible with Chrome, Brave, Edge, and Vivaldi (Chromium 116+).
          </p>
        </div>

        <div className="install-grid">
          <article className="install-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
              <h3 className="bento-title">Prebuilt GitHub Releases</h3>
              <span className="pill pill-accent">CWS Slim &amp; Bundled</span>
            </div>
            <p className="bento-desc">
              Choose <code>picalu-cws</code> for a compact package with optional Hugging Face model
              downloads, or <code>picalu-bundled</code> with quantized models embedded offline.
            </p>
            <ol className="step-list">
              <li>
                Download the latest <code>.zip</code> or <code>.tar.gz</code> archive from GitHub
                Releases and extract it.
              </li>
              <li>
                Open <code>chrome://extensions</code> (or <code>edge://extensions</code>,{' '}
                <code>brave://extensions</code>).
              </li>
              <li>
                Enable <strong>Developer mode</strong> in the top-right corner.
              </li>
              <li>
                Click <strong>Load unpacked</strong> and select the extracted folder.
              </li>
            </ol>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 'auto' }}>
              {CHROME_WEB_STORE_URL ? (
                <a
                  href={CHROME_WEB_STORE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-primary btn-sm"
                >
                  <DownloadIcon size={16} />
                  <span>Get for Chrome</span>
                </a>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  aria-disabled="true"
                  title="Chrome Web Store link coming soon"
                  onClick={(e) => e.preventDefault()}
                >
                  <DownloadIcon size={16} />
                  <span>Get for Chrome</span>
                </button>
              )}
              <a
                href={RELEASES_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-secondary btn-sm"
              >
                Download from GitHub Releases
              </a>
              <a
                href={REPO_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-ghost btn-sm"
              >
                Inspect Repository
              </a>
            </div>
          </article>

          <article className="install-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <h3 className="bento-title">Build from Source</h3>
              <div className="tablist" role="tablist" aria-label="Build flavor">
                <button
                  type="button"
                  role="tab"
                  aria-selected={buildTab === 'cws'}
                  className="tab-btn"
                  onClick={() => setBuildTab('cws')}
                >
                  Slim Build
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={buildTab === 'bundled'}
                  className="tab-btn"
                  onClick={() => setBuildTab('bundled')}
                >
                  Bundled Build
                </button>
              </div>
            </div>

            <p className="bento-desc">
              {buildTab === 'cws'
                ? 'Produces dist/picalu-cws-v<version>/ with bundled ONNX WASM binaries and optional Smart AI downloads.'
                : 'Downloads EmbeddingGemma-300M & SigLIP 2 weights into ./models/ and embeds them in dist/picalu-bundled-v<version>/.'}
            </p>

            <div className="code-block-wrap">
              <div className="code-block-header">
                <span>{buildTab === 'cws' ? 'bash · build:cws' : 'bash · build:bundled'}</span>
                <button type="button" className="copy-btn" onClick={handleCopy}>
                  {copied ? 'Copied!' : 'Copy'}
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
