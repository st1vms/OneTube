import React, { useState } from 'react';
import { AI_PACK_OPTIONS } from '../data/site-content';

export function SmartAiShowcase(): React.JSX.Element {
  const [selectedPackId, setSelectedPackId] = useState<string>('multilingual-lite');
  const activePack = AI_PACK_OPTIONS.find((p) => p.id === selectedPackId) ?? AI_PACK_OPTIONS[2];

  return (
    <section className="section" id="ai">
      <div className="container">
        <div className="section-header">
          <span className="eyebrow">
            <span className="eyebrow-dot" />
            On-Device Smart AI
          </span>
          <h2 className="section-title">From Instant Keywords to Multimodal Vision</h2>
          <p className="section-subtitle">
            Stay lightweight in Basic keyword mode, or opt into quantized ONNX models running in an
            MV3 offscreen Web Worker via WebGPU or WASM SIMD.
          </p>
        </div>

        <div className="pipeline-track" aria-label="On-device inference pipeline">
          <div className="pipeline-step">
            <div className="pipeline-num">01 · READ</div>
            <h3 className="bento-title" style={{ fontSize: '1rem' }}>
              Passive YouTube Data
            </h3>
            <p className="bento-desc" style={{ fontSize: '0.86rem' }}>
              Reads page cards first; cookieless background requests fetch missing captions or
              thumbnails under Low-Traffic pacing.
            </p>
          </div>
          <div className="pipeline-step">
            <div className="pipeline-num">02 · WORKER</div>
            <h3 className="bento-title" style={{ fontSize: '1rem' }}>
              MV3 Offscreen Engine
            </h3>
            <p className="bento-desc" style={{ fontSize: '0.86rem' }}>
              Bundled ONNX Runtime Web WASM/WebGPU executes inside a hidden offscreen Web Worker—zero
              remote scripts.
            </p>
          </div>
          <div className="pipeline-step">
            <div className="pipeline-num">03 · SCORE</div>
            <h3 className="bento-title" style={{ fontSize: '1rem' }}>
              EmbeddingGemma &amp; SigLIP 2
            </h3>
            <p className="bento-desc" style={{ fontSize: '0.86rem' }}>
              Computes multilingual semantic text and thumbnail/frame embeddings locally and caches
              video vectors in IndexedDB.
            </p>
          </div>
          <div className="pipeline-step">
            <div className="pipeline-num">04 · ACT</div>
            <h3 className="bento-title" style={{ fontSize: '1rem' }}>
              Highlight, Mask, or Pause
            </h3>
            <p className="bento-desc" style={{ fontSize: '0.86rem' }}>
              Relocates highlights into shelves, masks filtered cards with Reveal anyway, or pauses
              matching Watch playback.
            </p>
          </div>
        </div>

        <div className="pack-grid" role="radiogroup" aria-label="Smart AI model packs">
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
                <span className={`pill${isSelected ? ' pill-accent' : ''}`}>{pack.badge}</span>
                <strong style={{ fontSize: '1rem' }}>{pack.label}</strong>
                <span className="pack-size">{pack.sizeLabel}</span>
                <span style={{ fontSize: '0.83rem', color: 'var(--text-muted)' }}>
                  {pack.languages}
                </span>
              </button>
            );
          })}
        </div>

        <div className="pack-detail-panel">
          <div>
            <h3 className="bento-title" style={{ marginBottom: 8 }}>
              {activePack.label}
            </h3>
            <p className="bento-desc" style={{ marginBottom: 12 }}>
              {activePack.description}
            </p>
            <div className="chip-wrap">
              {activePack.modalities.map((mod) => (
                <span key={mod} className="pill pill-accent">
                  {mod}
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
            <strong style={{ fontSize: '0.9rem' }}>Hardware &amp; Network Note</strong>
            <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
              {activePack.hardwareNote}
            </span>
            <span style={{ fontSize: '0.82rem', color: 'var(--text-subtle)' }}>
              {activePack.id === 'basic-keyword'
                ? 'Requires zero model downloads and connects only to YouTube.'
                : 'In the Chrome Web Store slim build, static ONNX weights download once from Hugging Face into local Cache Storage. Bundled builds include weights with no Hugging Face permission.'}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
