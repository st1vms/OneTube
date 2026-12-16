import React from 'react';
import { BENTO_FEATURES } from '../data/site-content';
import { BentoGlyph } from './Icons';

export function FeaturesBento(): React.JSX.Element {
  return (
    <section className="section" id="features">
      <div className="container">
        <div className="section-header">
          <span className="eyebrow">
            <span className="eyebrow-dot" />
            Core Capabilities
          </span>
          <h2 className="section-title">Built for Signal, Not Endless Scroll</h2>
          <p className="section-subtitle">
            Every YouTube surface—Home, Subscriptions, Search, Up Next, Shorts, and Watch—stays
            under your rules without breaking YouTube&apos;s native controls.
          </p>
        </div>

        <div className="bento-grid">
          {BENTO_FEATURES.map((feature) => (
            <article key={feature.id} className={`bento-card ${feature.span}`}>
              <div className="bento-icon">
                <BentoGlyph kind={feature.icon} />
              </div>
              <h3 className="bento-title">{feature.title}</h3>
              <p className="bento-desc">{feature.description}</p>
              <p className="bento-note">{feature.note}</p>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
