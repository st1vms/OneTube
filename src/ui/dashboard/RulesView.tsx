import React, { useState } from 'react';
import {
  addRuleAtomic,
  appendRulesAtomic,
  createNewRule,
  deleteRuleAtomic,
  toggleRuleAtomic,
  updateRuleAtomic,
} from '../../shared/storage';
import {
  DEFAULT_GLOW_PRESETS,
  type Rule,
  type RuleType,
  type SurfaceType,
} from '../../shared/types';
import { requestTestRule } from '../shared/api';

interface RulesViewProps {
  rules: Rule[];
  advancedMode: boolean;
  onRefresh: () => Promise<void>;
}

interface DraftState {
  id: string | null;
  name: string;
  type: RuleType;
  keywordsText: string;
  threshold: number;
  glowColor: string;
  surfaces: Record<SurfaceType, boolean>;
  modalities: { text: boolean; visual: boolean; captions: boolean };
}

const SENSITIVITY_PRESETS = [
  { key: 'strict', label: 'Strict', hint: 'Only very close matches', value: 0.8 },
  { key: 'balanced', label: 'Balanced', hint: 'Recommended', value: 0.65 },
  { key: 'broad', label: 'Broad', hint: 'Catches related ideas', value: 0.52 },
] as const;

function sensitivityLabel(threshold: number): string {
  if (threshold >= 0.74) return 'Strict';
  if (threshold <= 0.58) return 'Broad';
  return 'Balanced';
}

function createEmptyDraft(type: RuleType = 'filter'): DraftState {
  return {
    id: null,
    name: '',
    type,
    keywordsText: '',
    threshold: 0.65,
    glowColor: DEFAULT_GLOW_PRESETS[0],
    surfaces: {
      feed: true,
      sidebar: true,
      shorts: true,
      watch: type === 'filter',
    },
    modalities: {
      text: true,
      visual: true,
      captions: true,
    },
  };
}

export function RulesView({
  rules,
  advancedMode,
  onRefresh,
}: RulesViewProps): React.JSX.Element {
  const [draft, setDraft] = useState<DraftState>(() => createEmptyDraft('filter'));
  const [testText, setTestText] = useState('');
  const [testImageBase64, setTestImageBase64] = useState<string | undefined>(undefined);
  const [testResult, setTestResult] = useState<{
    matched: boolean;
    textScore: number;
    imageScore: number | null;
    inferenceMs: number;
    reason?: string;
  } | null>(null);
  const [testing, setTesting] = useState(false);

  const loadIntoDraft = (rule: Rule) => {
    setDraft({
      id: rule.id,
      name: rule.name,
      type: rule.type,
      keywordsText: rule.keywords.join(', '),
      threshold: rule.threshold,
      glowColor: rule.glowColor,
      surfaces: { ...rule.surfaces },
      modalities: { ...rule.modalities },
    });
    setTestResult(null);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const keywords = draft.keywordsText
      .split(/[,\n;]+/)
      .map((k) => k.trim())
      .filter(Boolean);
    if (keywords.length === 0) return;

    const autoName = keywords[0].charAt(0).toUpperCase() + keywords[0].slice(1);
    const resolvedName = draft.name.trim() || autoName;

    if (draft.id) {
      const existing = rules.find((r) => r.id === draft.id);
      const updatedRule: Rule = {
        id: draft.id,
        name: resolvedName,
        type: draft.type,
        enabled: existing?.enabled ?? true,
        keywords,
        threshold: draft.threshold,
        glowColor: draft.glowColor,
        surfaces: draft.surfaces,
        modalities: draft.modalities,
        createdAt: existing?.createdAt ?? Date.now(),
        updatedAt: Date.now(),
      };
      await updateRuleAtomic(updatedRule);
    } else {
      const created = createNewRule({
        name: resolvedName,
        type: draft.type,
        keywords,
        threshold: draft.threshold,
        glowColor: draft.glowColor,
        surfaces: draft.surfaces,
        modalities: draft.modalities,
      });
      await addRuleAtomic(created);
    }
    setDraft(createEmptyDraft(draft.type));
    setTestResult(null);
    await onRefresh();
  };

  const handleToggle = async (ruleId: string, enabled: boolean) => {
    await toggleRuleAtomic(ruleId, enabled);
    await onRefresh();
  };

  const handleDelete = async (ruleId: string) => {
    await deleteRuleAtomic(ruleId);
    if (draft.id === ruleId) setDraft(createEmptyDraft());
    await onRefresh();
  };

  const handleExport = () => {
    const blob = new Blob([JSON.stringify(rules, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'youtube-local-ai-rules.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const imported = JSON.parse(text) as Rule[];
      if (!Array.isArray(imported)) return;
      const sanitized = imported
        .filter((r) => r && typeof r.name === 'string' && Array.isArray(r.keywords))
        .map((r) =>
          createNewRule({
            ...r,
            type: r.type === 'highlighter' ? 'highlighter' : 'filter',
          })
        );
      await appendRulesAtomic(sanitized);
      await onRefresh();
    } catch {
      alert('Could not read that rules file.');
    } finally {
      e.target.value = '';
    }
  };

  const handleSampleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) {
      setTestImageBase64(undefined);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setTestImageBase64(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleRunTest = async () => {
    const keywords = draft.keywordsText
      .split(/[,\n]+/)
      .map((k) => k.trim())
      .filter(Boolean);
    if (keywords.length === 0) return;

    setTesting(true);
    try {
      const previewRule = createNewRule({
        name: draft.name.trim() || keywords[0],
        type: draft.type,
        keywords,
        threshold: draft.threshold,
        glowColor: draft.glowColor,
        surfaces: draft.surfaces,
        modalities: draft.modalities,
      });
      const res = await requestTestRule(previewRule, testText, testImageBase64);
      setTestResult({
        matched: Boolean(res.match),
        textScore: Math.round(res.textScore * 100),
        imageScore: res.imageScore !== null ? Math.round(res.imageScore * 100) : null,
        inferenceMs: res.inferenceMs,
        reason: res.match
          ? `${res.match.modality} (${Math.round(res.match.score * 100)}%)`
          : undefined,
      });
    } finally {
      setTesting(false);
    }
  };

  const addStarterRule = async (preset: 'spoilers' | 'tech') => {
    const rule =
      preset === 'spoilers'
        ? createNewRule({
            name: 'Spoilers & Leaks',
            type: 'filter',
            keywords: ['spoiler', 'ending explained', 'leaked finale', 'finale spiegato'],
            threshold: 0.65,
          })
        : createNewRule({
            name: 'Deep Dive Learning',
            type: 'highlighter',
            keywords: ['tutorial', 'how it works', 'documentary', 'deep dive'],
            threshold: 0.65,
            glowColor: '#38bdf8',
          });
    await addRuleAtomic(rule);
    await onRefresh();
  };

  const activePresetKey =
    draft.threshold >= 0.74 ? 'strict' : draft.threshold <= 0.58 ? 'broad' : 'balanced';

  return (
    <>
      <div className="section-header">
        <div>
          <h1 className="section-title">My Topics</h1>
          <p className="section-subtitle">
            Tell YouTube what you want to hide or highlight. Works in any language, privately on
            your device.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void addStarterRule('spoilers')}
          >
            + Example: Hide Spoilers
          </button>
          <button type="button" className="btn btn-sm" onClick={() => void addStarterRule('tech')}>
            + Example: Highlight Deep Dives
          </button>
          {advancedMode && (
            <>
              <button type="button" className="btn btn-sm" onClick={handleExport}>
                Export JSON
              </button>
              <label className="btn btn-sm" style={{ margin: 0 }}>
                Import JSON
                <input
                  type="file"
                  accept="application/json"
                  hidden
                  onChange={(e) => void handleImport(e)}
                />
              </label>
            </>
          )}
        </div>
      </div>

      <div className={advancedMode ? 'grid-2' : ''}>
        <form
          className="card"
          style={{ display: 'flex', flexDirection: 'column', gap: 15 }}
          onSubmit={(e) => void handleSave(e)}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong>{draft.id ? 'Edit Topic' : 'Add a New Topic'}</strong>
            {draft.id && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => setDraft(createEmptyDraft())}
              >
                Cancel
              </button>
            )}
          </div>

          <div className="segmented">
            <button
              type="button"
              className={`segmented-btn ${draft.type === 'filter' ? 'segmented-btn--hide' : ''}`}
              onClick={() =>
                setDraft({
                  ...draft,
                  type: 'filter',
                  surfaces: { ...draft.surfaces, watch: true },
                })
              }
            >
              Hide videos about this
            </button>
            <button
              type="button"
              className={`segmented-btn ${
                draft.type === 'highlighter' ? 'segmented-btn--highlight' : ''
              }`}
              onClick={() =>
                setDraft({
                  ...draft,
                  type: 'highlighter',
                  surfaces: { ...draft.surfaces, watch: false },
                })
              }
            >
              Highlight &amp; pin to top
            </button>
          </div>

          <div className="field">
            <label className="field-label">
              Topics, keywords, or channel names (any language)
            </label>
            <textarea
              className="textarea"
              rows={2}
              placeholder={
                draft.type === 'filter'
                  ? 'e.g. spiders, tarantula, ragni'
                  : 'e.g. woodworking, coffee roasting, jazz piano'
              }
              value={draft.keywordsText}
              onChange={(e) => setDraft({ ...draft, keywordsText: e.target.value })}
              required
            />
            <span className="field-hint">Separate multiple words or phrases with commas.</span>
          </div>

          {draft.type === 'highlighter' && (
            <div className="field">
              <label className="field-label">Highlight glow color</label>
              <div className="swatch-row">
                {DEFAULT_GLOW_PRESETS.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    className={`swatch-btn ${
                      draft.glowColor.toLowerCase() === hex.toLowerCase()
                        ? 'swatch-btn--active'
                        : ''
                    }`}
                    style={{ background: hex }}
                    onClick={() => setDraft({ ...draft, glowColor: hex })}
                    aria-label={`Glow color ${hex}`}
                  />
                ))}
                {(() => {
                  const isCustom = !DEFAULT_GLOW_PRESETS.some(
                    (p) => p.toLowerCase() === draft.glowColor.toLowerCase()
                  );
                  return (
                    <>
                      <label
                        className={`color-picker-swatch ${
                          isCustom ? 'color-picker-swatch--active' : ''
                        }`}
                        style={isCustom ? { background: draft.glowColor } : undefined}
                        title="Pick any custom color"
                      >
                        <input
                          type="color"
                          value={draft.glowColor}
                          onChange={(e) => setDraft({ ...draft, glowColor: e.target.value })}
                          aria-label="Custom highlight color"
                        />
                      </label>
                      <span className="color-hex-tag">{draft.glowColor.toUpperCase()}</span>
                    </>
                  );
                })()}
              </div>
            </div>
          )}

          {!advancedMode && (
            <>
              <div className="field">
                <label className="field-label">Match sensitivity</label>
                <div className="segmented">
                  {SENSITIVITY_PRESETS.map((preset) => (
                    <button
                      key={preset.key}
                      type="button"
                      className={`segmented-btn ${
                        activePresetKey === preset.key ? 'segmented-btn--active' : ''
                      }`}
                      onClick={() => setDraft({ ...draft, threshold: preset.value })}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <span className="field-hint">
                  {SENSITIVITY_PRESETS.find((p) => p.key === activePresetKey)?.hint}
                </span>
              </div>

              {draft.type === 'filter' && (
                <label className="checkbox-item">
                  <input
                    type="checkbox"
                    checked={draft.surfaces.watch}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        surfaces: { ...draft.surfaces, watch: e.target.checked },
                      })
                    }
                  />
                  Also pause &amp; blur if this shows up while watching a video
                </label>
              )}
            </>
          )}

          {advancedMode && (
            <div className="advanced-callout">
              <span className="badge badge-highlight" style={{ alignSelf: 'flex-start' }}>
                Advanced Options
              </span>

              <div className="field">
                <label className="field-label">Custom Rule Name (optional)</label>
                <input
                  className="input"
                  placeholder="Auto-named from first keyword if blank"
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </div>

              <div className="field">
                <label className="field-label">
                  Exact Confidence Threshold: <strong>{Math.round(draft.threshold * 100)}%</strong>
                </label>
                <input
                  type="range"
                  min={0.35}
                  max={0.98}
                  step={0.01}
                  value={draft.threshold}
                  onChange={(e) => setDraft({ ...draft, threshold: parseFloat(e.target.value) })}
                />
              </div>

              <div className="field">
                <label className="field-label">Target YouTube Surfaces</label>
                <div className="checkbox-row">
                  {(
                    [
                      ['feed', 'Home / Subs / Search'],
                      ['sidebar', 'Up Next Sidebar'],
                      ['shorts', 'Preloaded Shorts'],
                      ['watch', 'Watch Playback (/watch)'],
                    ] as const
                  ).map(([key, label]) => (
                    <label key={key} className="checkbox-item">
                      <input
                        type="checkbox"
                        checked={draft.surfaces[key]}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            surfaces: { ...draft.surfaces, [key]: e.target.checked },
                          })
                        }
                      />
                      {label}
                    </label>
                  ))}
                </div>
              </div>

              <div className="field">
                <label className="field-label">Match Modalities</label>
                <div className="checkbox-row">
                  <label className="checkbox-item">
                    <input
                      type="checkbox"
                      checked={draft.modalities.text}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          modalities: { ...draft.modalities, text: e.target.checked },
                        })
                      }
                    />
                    Title &amp; Channel
                  </label>
                  <label className="checkbox-item">
                    <input
                      type="checkbox"
                      checked={draft.modalities.visual}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          modalities: { ...draft.modalities, visual: e.target.checked },
                        })
                      }
                    />
                    Thumbnails &amp; Video Frames
                  </label>
                  <label className="checkbox-item">
                    <input
                      type="checkbox"
                      checked={draft.modalities.captions}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          modalities: { ...draft.modalities, captions: e.target.checked },
                        })
                      }
                    />
                    Watch Captions
                  </label>
                </div>
              </div>
            </div>
          )}

          <button
            type="submit"
            className={`btn ${draft.type === 'filter' ? 'btn-hide' : 'btn-primary'}`}
          >
            {draft.id
              ? 'Save Changes'
              : draft.type === 'filter'
                ? 'Save Hidden Topic'
                : 'Save Highlighted Topic'}
          </button>
        </form>

        {advancedMode && (
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>Live Rule Sandbox</strong>
              <span className="badge badge-neutral">Advanced</span>
            </div>
            <p className="muted" style={{ margin: 0, fontSize: 12 }}>
              Test your draft rule against any sample video title, caption, or thumbnail image
              using the local inference worker.
            </p>

            <div className="field">
              <label className="field-label">Sample Title / Channel / Caption Text</label>
              <textarea
                className="textarea"
                rows={3}
                placeholder="Paste a video title or caption snippet in any language..."
                value={testText}
                onChange={(e) => setTestText(e.target.value)}
              />
            </div>

            <div className="field">
              <label className="field-label">Optional Sample Thumbnail / Frame Image</label>
              <input type="file" accept="image/*" onChange={handleSampleImageUpload} />
            </div>

            <button
              type="button"
              className="btn"
              disabled={testing || !draft.keywordsText.trim()}
              onClick={() => void handleRunTest()}
            >
              {testing ? 'Evaluating locally...' : 'Test Draft Rule'}
            </button>

            {testResult && (
              <div className={`banner ${testResult.matched ? 'banner-warn' : 'banner-soft'}`}>
                <strong>
                  {testResult.matched
                    ? `Triggered (${testResult.reason})`
                    : 'Below threshold — would not trigger'}
                </strong>
                <span>
                  Text score: {testResult.textScore}%
                  {testResult.imageScore !== null
                    ? ` · Visual score: ${testResult.imageScore}%`
                    : ''}
                  {` · ${testResult.inferenceMs} ms`}
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <strong>Saved Topics ({rules.length})</strong>
        {rules.length === 0 ? (
          <div className="muted" style={{ padding: '14px 0', fontSize: 13 }}>
            You haven&apos;t added any topics yet. Try adding one above or click one of the example
            buttons to see it in action.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {rules.map((rule) => (
              <div key={rule.id} className="rule-row" style={{ padding: '12px 14px' }}>
                <div className="rule-row-info">
                  <div className="rule-row-title">
                    {rule.type === 'highlighter' && (
                      <span className="color-dot" style={{ background: rule.glowColor }} />
                    )}
                    <span
                      className={`badge ${
                        rule.type === 'filter' ? 'badge-hide' : 'badge-highlight'
                      }`}
                    >
                      {rule.type === 'filter' ? 'Hide' : 'Highlight'}
                    </span>
                    <span>{rule.name}</span>
                    <span className="badge badge-neutral">
                      {advancedMode
                        ? `≥ ${Math.round(rule.threshold * 100)}%`
                        : sensitivityLabel(rule.threshold)}
                    </span>
                  </div>
                  <div className="rule-row-keywords" style={{ whiteSpace: 'normal', marginTop: 4 }}>
                    {rule.keywords.join(', ')}
                  </div>
                  {advancedMode && (
                    <div className="muted" style={{ fontSize: 11, marginTop: 3 }}>
                      Surfaces:{' '}
                      {Object.entries(rule.surfaces)
                        .filter(([, v]) => v)
                        .map(([k]) => k)
                        .join(', ') || 'none'}{' '}
                      · Modalities:{' '}
                      {Object.entries(rule.modalities)
                        .filter(([, v]) => v)
                        .map(([k]) => k)
                        .join(', ') || 'none'}
                    </div>
                  )}
                </div>

                <label className="switch">
                  <input
                    type="checkbox"
                    checked={rule.enabled}
                    onChange={(e) => void handleToggle(rule.id, e.target.checked)}
                  />
                  <span className="switch-track" />
                </label>
                <button type="button" className="btn btn-sm" onClick={() => loadIntoDraft(rule)}>
                  Edit
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => void handleDelete(rule.id)}
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
