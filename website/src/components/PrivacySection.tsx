import React from 'react';
import {
  LOCAL_PRIVACY_PAGE_HREF,
  PRIVACY_POLICY_URL,
  TERMS_OF_USE_URL,
} from '../data/site-content';
import { ShieldIcon } from './Icons';

export function PrivacySection(): React.JSX.Element {
  return (
    <section className="section" id="privacy">
      <div className="container">
        <div className="section-header">
          <span className="eyebrow">
            <span className="eyebrow-dot" />
            Privacy &amp; Architecture
          </span>
          <h2 className="section-title">Transparent Network &amp; Local Storage Boundaries</h2>
          <p className="section-subtitle">
            Picalu stays dormant behind a First-Run Consent Gate until you accept. Keyword matching
            and AI inference run on your device, with zero developer servers or tracking.
          </p>
        </div>

        <div className="privacy-grid">
          <article className="privacy-card privacy-card-highlight">
            <span className="pill pill-success">0 Bytes Sent</span>
            <h3 className="bento-title" style={{ fontSize: '1.05rem' }}>
              No Developer Servers
            </h3>
            <p className="bento-desc" style={{ fontSize: '0.88rem' }}>
              The extension operates no backend servers and contains no analytics, telemetry, crash
              reporters, or ad SDKs; exports are manual and pseudonymized by default. This static
              website is hosted on GitHub Pages with no cookies or tracking.
            </p>
          </article>

          <article className="privacy-card">
            <span className="pill pill-accent">Your Browser Profile</span>
            <h3 className="bento-title" style={{ fontSize: '1.05rem' }}>
              On-Device Storage Only
            </h3>
            <p className="bento-desc" style={{ fontSize: '0.88rem' }}>
              Rules, settings, cached embeddings, Activity history, optional diagnostic logs, and
              downloaded models live in local browser storage. Watch frames stay in memory only and
              are never saved.
            </p>
          </article>

          <article className="privacy-card">
            <span className="pill">youtube.com · i.ytimg.com</span>
            <h3 className="bento-title" style={{ fontSize: '1.05rem' }}>
              YouTube Connections
            </h3>
            <p className="bento-desc" style={{ fontSize: '0.88rem' }}>
              Passive page data first; cookieless, rate-limited lookups fetch missing details and
              thumbnails. Low-Traffic mode is on by default, and Page-Data-Only mode stops
              background lookups.
            </p>
          </article>

          <article className="privacy-card">
            <span className="pill">Opt-In · CWS Build</span>
            <h3 className="bento-title" style={{ fontSize: '1.05rem' }}>
              Optional Hugging Face
            </h3>
            <p className="bento-desc" style={{ fontSize: '0.88rem' }}>
              Only if you click download for a Smart AI pack, static public model files download
              from Hugging Face—never your rules or YouTube activity. Bundled builds do not connect
              to Hugging Face.
            </p>
          </article>
        </div>

        <div className="privacy-cta-bar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div className="bento-icon">
              <ShieldIcon size={20} />
            </div>
            <div>
              <strong style={{ display: 'block', fontSize: '1rem' }}>
                Full Privacy Policy &amp; Terms of Use
              </strong>
              <span style={{ fontSize: '0.88rem', color: 'var(--text-muted)' }}>
                Read the complete Chrome Web Store Limited Use Privacy Policy and Terms directly on
                this site or on GitHub.
              </span>
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            <a href={LOCAL_PRIVACY_PAGE_HREF} className="btn btn-primary btn-sm">
              Read Privacy Policy
            </a>
            <a
              href={PRIVACY_POLICY_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-secondary btn-sm"
            >
              PRIVACY_POLICY.md
            </a>
            <a
              href={TERMS_OF_USE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-ghost btn-sm"
            >
              Terms of Use
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}
