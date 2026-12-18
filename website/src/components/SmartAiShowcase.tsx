import React, { useState } from 'react';
import { AI_PACK_OPTIONS } from '../data/site-content';
import { useWebsiteI18n } from '../useWebsiteI18n';

export function SmartAiShowcase(): React.JSX.Element {
  const { t } = useWebsiteI18n();
  const [selectedPackId, setSelectedPackId] = useState<string>('multilingual-lite');
  const activePack = AI_PACK_OPTIONS.find((p) => p.id === selectedPackId) ?? AI_PACK_OPTIONS[2];

  const getPackSizeLabel = (pack: (typeof AI_PACK_OPTIONS)[number]) => {
    const numMatch = /\d+/.exec(pack.sizeLabel);
    return numMatch
      ? t(`ai.pack.${pack.id}.sizeLabel`, { mb: numMatch[0] })
      : t(`ai.pack.${pack.id}.sizeLabel`);
  };

  return (
    <section className="section" id="ai">
      <div className="container">
        <div className="section-header">
          <span className="eyebrow">
            <span className="eyebrow-dot" aria-hidden="true" />
            <span className="eyebrow-text">{t('ai.eyebrow')}</span>
          </span>
          <h2 className="section-title">{t('ai.title')}</h2>
          <p className="section-subtitle">{t('ai.subtitle')}</p>
        </div>

        <div className="pipeline-track" aria-label={t('ai.pipelineAria')}>
          <div className="pipeline-step">
            <div className="pipeline-num">{t('ai.step1Num')}</div>
            <h3 className="bento-title" style={{ fontSize: '1rem' }}>
              {t('ai.step1Title')}
            </h3>
            <p className="bento-desc" style={{ fontSize: '0.86rem' }}>
              {t('ai.step1Desc')}
            </p>
          </div>
          <div className="pipeline-step">
            <div className="pipeline-num">{t('ai.step2Num')}</div>
            <h3 className="bento-title" style={{ fontSize: '1rem' }}>
              {t('ai.step2Title')}
            </h3>
            <p className="bento-desc" style={{ fontSize: '0.86rem' }}>
              {t('ai.step2Desc')}
            </p>
          </div>
          <div className="pipeline-step">
            <div className="pipeline-num">{t('ai.step3Num')}</div>
            <h3 className="bento-title" style={{ fontSize: '1rem' }}>
              {t('ai.step3Title')}
            </h3>
            <p className="bento-desc" style={{ fontSize: '0.86rem' }}>
              {t('ai.step3Desc')}
            </p>
          </div>
          <div className="pipeline-step">
            <div className="pipeline-num">{t('ai.step4Num')}</div>
            <h3 className="bento-title" style={{ fontSize: '1rem' }}>
              {t('ai.step4Title')}
            </h3>
            <p className="bento-desc" style={{ fontSize: '0.86rem' }}>
              {t('ai.step4Desc')}
            </p>
          </div>
        </div>

        <div className="pack-grid" role="radiogroup" aria-label={t('ai.packsAria')}>
          {AI_PACK_OPTIONS.map((pack) => {
            const isSelected = pack.id === activePack.id;
            return (
              <button
                key={pack.id}
                type="button"
                role="radio"
                aria-checked={isSelected}
                className={`pack-btn${isSelected ? ' selected' : ''}`}
                onClick={() => setSelectedPackId(pack.id)}
              >
                <span className={`pill${isSelected ? ' pill-accent' : ''}`}>
                  {t(`ai.pack.${pack.id}.badge`)}
                </span>
                <strong style={{ fontSize: '1rem' }}>{t(`ai.pack.${pack.id}.label`)}</strong>
                <span className="pack-size">{getPackSizeLabel(pack)}</span>
                <span style={{ fontSize: '0.83rem', color: 'var(--text-muted)' }}>
                  {t(`ai.pack.${pack.id}.languages`)}
                </span>
              </button>
            );
          })}
        </div>

        <div className="pack-detail-panel">
          <div>
            <h3 className="bento-title" style={{ marginBottom: 8 }}>
              {t(`ai.pack.${activePack.id}.label`)}
            </h3>
            <p className="bento-desc" style={{ marginBottom: 12 }}>
              {t(`ai.pack.${activePack.id}.description`)}
            </p>
            <div className="chip-wrap">
              {activePack.modalities.map((_, modIdx) => (
                <span key={modIdx} className="pill pill-accent">
                  {t(`ai.pack.${activePack.id}.mod${modIdx}`)}
                </span>
              ))}
            </div>
          </div>

          <div
            style={{
              padding: 16,
              borderRadius: 14,
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <strong style={{ fontSize: '0.9rem' }}>{t('ai.hardwareNetworkTitle')}</strong>
            <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
              {t(`ai.pack.${activePack.id}.hardwareNote`)}
            </span>
            <span style={{ fontSize: '0.82rem', color: 'var(--text-subtle)' }}>
              {activePack.id === 'basic-keyword' ? t('ai.noteBasic') : t('ai.noteSmart')}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
