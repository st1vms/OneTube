import React from 'react';
import { BENTO_FEATURES } from '../data/site-content';
import { useWebsiteI18n } from '../useWebsiteI18n';
import { BentoGlyph } from './Icons';

export function FeaturesBento(): React.JSX.Element {
  const { t } = useWebsiteI18n();

  return (
    <section className="section" id="features">
      <div className="container">
        <div className="section-header">
          <span className="eyebrow">
            <span className="eyebrow-dot" aria-hidden="true" />
            <span className="eyebrow-text">{t('features.eyebrow')}</span>
          </span>
          <h2 className="section-title">{t('features.title')}</h2>
          <p className="section-subtitle">{t('features.subtitle')}</p>
        </div>

        <div className="bento-grid">
          {BENTO_FEATURES.map((feature) => (
            <article key={feature.id} className={`bento-card ${feature.span}`}>
              <div className="bento-icon">
                <BentoGlyph kind={feature.icon} />
              </div>
              <h3 className="bento-title">{t(`features.${feature.id}.title`)}</h3>
              <p className="bento-desc">{t(`features.${feature.id}.desc`)}</p>
              <p className="bento-note">{t(`features.${feature.id}.note`)}</p>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
