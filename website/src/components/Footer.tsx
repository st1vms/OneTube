import React from 'react';
import {
  CONTRIBUTING_URL,
  GEMMA_PROHIBITED_USE_URL,
  GEMMA_REQUIRED_NOTICE,
  GEMMA_TERMS_URL,
  ISSUES_URL,
  LICENSE_URL,
  LOCAL_PRIVACY_PAGE_HREF,
  NON_AFFILIATION_DISCLAIMER,
  NOTICE_URL,
  PRIVACY_POLICY_URL,
  RELEASES_URL,
  REPO_URL,
  TERMS_OF_USE_URL,
} from '../data/site-content';

export function Footer(): React.JSX.Element {
  return (
    <footer className="footer">
      <div className="container">
        <div className="footer-grid">
          <div>
            <a href="./" className="brand-link" style={{ marginBottom: 12 }}>
              <img
                src="./assets/icon128.png"
                alt="Picalu icon"
                className="brand-logo"
                width={32}
                height={32}
              />
              <span>Picalu</span>
            </a>
            <p className="bento-desc" style={{ maxWidth: '42ch', fontSize: '0.9rem' }}>
              Source-available Chromium extension (Manifest V3) for on-device YouTube filtering,
              highlighting, and playback protection. Published by Stefano Raneri under the{' '}
              <a href={LICENSE_URL} target="_blank" rel="noopener noreferrer">
                PolyForm Noncommercial License 1.0.0
              </a>
              .
            </p>
          </div>

          <div>
            <h3 className="footer-heading">Explore</h3>
            <ul className="footer-list">
              <li>
                <a href="./#demo">Interactive Simulator</a>
              </li>
              <li>
                <a href="./#features">Features</a>
              </li>
              <li>
                <a href="./#ai">Smart AI Packs</a>
              </li>
              <li>
                <a href="./#install">Install &amp; Build</a>
              </li>
            </ul>
          </div>

          <div>
            <h3 className="footer-heading">Repository</h3>
            <ul className="footer-list">
              <li>
                <a href={REPO_URL} target="_blank" rel="noopener noreferrer">
                  GitHub Repository
                </a>
              </li>
              <li>
                <a href={RELEASES_URL} target="_blank" rel="noopener noreferrer">
                  Prebuilt Releases
                </a>
              </li>
              <li>
                <a href={ISSUES_URL} target="_blank" rel="noopener noreferrer">
                  Report an Issue
                </a>
              </li>
              <li>
                <a href={CONTRIBUTING_URL} target="_blank" rel="noopener noreferrer">
                  Contributing &amp; CLA
                </a>
              </li>
            </ul>
          </div>

          <div>
            <h3 className="footer-heading">Privacy &amp; Legal</h3>
            <ul className="footer-list">
              <li>
                <a href={LOCAL_PRIVACY_PAGE_HREF}>Privacy Policy (Site)</a>
              </li>
              <li>
                <a href={PRIVACY_POLICY_URL} target="_blank" rel="noopener noreferrer">
                  Privacy Policy (GitHub)
                </a>
              </li>
              <li>
                <a href={TERMS_OF_USE_URL} target="_blank" rel="noopener noreferrer">
                  Terms of Use
                </a>
              </li>
              <li>
                <a href={LICENSE_URL} target="_blank" rel="noopener noreferrer">
                  Source License
                </a>
              </li>
              <li>
                <a href={NOTICE_URL} target="_blank" rel="noopener noreferrer">
                  Third-Party Notices
                </a>
              </li>
            </ul>
          </div>
        </div>

        <div className="footer-legal">
          <div>
            <strong>AI Model Notices:</strong> {GEMMA_REQUIRED_NOTICE} (including Section 3.2 and the{' '}
            <a href={GEMMA_PROHIBITED_USE_URL} target="_blank" rel="noopener noreferrer">
              Gemma Prohibited Use Policy
            </a>
            ;{' '}
            <a href={GEMMA_TERMS_URL} target="_blank" rel="noopener noreferrer">
              ai.google.dev/gemma/terms
            </a>
            ). SigLIP 2 Base is licensed under the Apache License, Version 2.0.
          </div>
          <div>{NON_AFFILIATION_DISCLAIMER}</div>
        </div>
      </div>
    </footer>
  );
}
