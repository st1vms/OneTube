import React, { useCallback, useEffect, useRef, useState } from 'react';
import { formatMatchReason } from '../../shared/match-reason';
import type { TestRuleResultPayload } from '../../shared/messages';
import { getVisionAvailability } from '../../shared/model-catalog';
import { hasAnyActiveRuleModality } from '../../shared/sandbox';
import {
  addRuleAtomic,
  appendRulesAtomic,
  createNewRule,
  deleteRuleAtomic,
  findDuplicateRule,
  toggleRuleAtomic,
  updateRuleAtomic,
} from '../../shared/storage';
import { meetsThreshold } from '../../shared/text-matcher';
import {
  DEFAULT_GLOW_PRESETS,
  DEFAULT_RULE_THRESHOLD,
  getSensitivityPresetKey,
  SENSITIVITY_PRESETS,
  type ExtensionSettings,
  type ModelStatus,
  type Rule,
  type RuleType,
  type SurfaceType,
} from '../../shared/types';
import { requestClassifyKeywordsVisual, requestTestRule } from '../shared/api';
import { UiIcon, type UiIconName } from '../shared/Icons';

const SENSITIVITY_ICONS: Record<(typeof SENSITIVITY_PRESETS)[number]['key'], UiIconName> = {
  strict: 'target',
  balanced: 'sliders',
  broad: 'radio',
};

const SANDBOX_SOURCE_ICONS: Record<
  'text' | 'category' | 'description' | 'visual' | 'captions',
  UiIconName
> = {
  text: 'type',
  category: 'tag',
  description: 'file-text',
  visual: 'image',
  captions: 'captions',
};

interface RulesViewProps {
  rules: Rule[];
  settings: ExtensionSettings;
  modelStatus: ModelStatus;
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
  modalities: {
    text: boolean;
    category: boolean;
    description: boolean;
    visual: boolean;
    captions: boolean;
  };
}

function sensitivityLabel(threshold: number): string {
  const key = getSensitivityPresetKey(threshold);
  return SENSITIVITY_PRESETS.find((p) => p.key === key)?.label ?? 'Balanced';
}

function createEmptyDraft(type: RuleType = 'filter'): DraftState {
  return {
    id: null,
    name: '',
    type,
    keywordsText: '',
    threshold: DEFAULT_RULE_THRESHOLD,
    glowColor: DEFAULT_GLOW_PRESETS[0],
    surfaces: {
      feed: true,
      sidebar: true,
      shorts: true,
      watch: type === 'filter',
    },
    modalities: {
      text: true,
      category: true,
      description: true,
      visual: true,
      captions: true,
    },
  };
}

function formatTimestamp(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return '';
  const total = Math.max(0, Math.floor(sec));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function RulesView({
  rules,
  settings,
  modelStatus,
  advancedMode,
  onRefresh,
}: RulesViewProps): React.JSX.Element {
  const { available: visionAvailable, disabledReason: visionDisabledReason } =
    getVisionAvailability(settings, modelStatus);
  const [draft, setDraft] = useState<DraftState>(() => createEmptyDraft('filter'));
  const [visualAutoHint, setVisualAutoHint] = useState<string | null>(null);
  const visualManualOverrideRef = useRef(false);
  const classifySeqRef = useRef(0);
  const [testUrl, setTestUrl] = useState('');
  const [testText, setTestText] = useState('');
  const [testImageBase64, setTestImageBase64] = useState<string | undefined>(undefined);
  const [testResult, setTestResult] = useState<TestRuleResultPayload | null>(null);
  const [testing, setTesting] = useState(false);
  const [duplicateWarning, setDuplicateWarning] = useState<{ rule: Rule; message: string } | null>(
    null
  );
  const hasTestedRef = useRef(false);
  const testSeqRef = useRef(0);
  const hasAnyActiveModality = hasAnyActiveRuleModality(draft.modalities, visionAvailable);

  // Auto-enable/disable Thumbnails when creating a NEW topic based on whether any keyword is visual.
  // Respects manual user overrides and never alters an existing saved rule loaded via Edit.
  useEffect(() => {
    if (draft.id !== null) return;
    const keywords = draft.keywordsText
      .split(/[,\n;]+/)
      .map((k) => k.trim())
      .filter(Boolean);
    if (keywords.length === 0) {
      classifySeqRef.current++;
      visualManualOverrideRef.current = false;
      setVisualAutoHint(null);
      setDraft((prev) =>
        prev.modalities.visual
          ? prev
          : { ...prev, modalities: { ...prev.modalities, visual: true } }
      );
      return;
    }
    if (visualManualOverrideRef.current) return;

    const seq = ++classifySeqRef.current;
    const timer = window.setTimeout(() => {
      void requestClassifyKeywordsVisual(keywords).then((res) => {
        if (seq !== classifySeqRef.current || visualManualOverrideRef.current) return;
        setDraft((prev) => {
          if (prev.id !== null || prev.modalities.visual === res.anyVisual) return prev;
          return { ...prev, modalities: { ...prev.modalities, visual: res.anyVisual } };
        });
        if (!res.anyVisual) {
          setVisualAutoHint(
            'Thumbnails auto-disabled: these keywords are not visual (you can re-enable manually anytime).'
          );
        } else {
          const vis = res.perKeyword.filter((p) => p.visual).map((p) => p.keyword);
          const nonVis = res.perKeyword.filter((p) => !p.visual).map((p) => p.keyword);
          if (vis.length > 0 && nonVis.length > 0) {
            setVisualAutoHint(
              `Thumbnails stay on for visual topic(s) (${vis.slice(0, 3).join(', ')}); non-visual (${nonVis.slice(0, 3).join(', ')}) are skipped automatically.`
            );
          } else {
            setVisualAutoHint(null);
          }
        }
      });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [draft.id, draft.keywordsText]);

  const loadIntoDraft = (rule: Rule) => {
    visualManualOverrideRef.current = true;
    classifySeqRef.current++;
    setVisualAutoHint(null);
    setDuplicateWarning(null);
    hasTestedRef.current = false;
    testSeqRef.current++;
    setDraft({
      id: rule.id,
      name: rule.name,
      type: rule.type,
      keywordsText: rule.keywords.join(', '),
      threshold: rule.threshold,
      glowColor: rule.glowColor,
      surfaces: { ...rule.surfaces },
      modalities: {
        text: rule.modalities.text,
        category: rule.modalities.category ?? true,
        description: rule.modalities.description ?? true,
        visual: rule.modalities.visual,
        captions: rule.modalities.captions,
      },
    });
    setTestResult(null);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (advancedMode && !hasAnyActiveModality) return;
    const keywords = draft.keywordsText
      .split(/[,\n;]+/)
      .map((k) => k.trim())
      .filter(Boolean);
    if (keywords.length === 0) return;

    const duplicate = findDuplicateRule(rules, {
      id: draft.id,
      type: draft.type,
      keywords,
    });
    if (duplicate) {
      setDuplicateWarning({
        rule: duplicate,
        message: `A ${duplicate.type === 'filter' ? 'Hide' : 'Highlight'} topic with the same keywords ("${duplicate.name}") already exists.`,
      });
      return;
    }
    setDuplicateWarning(null);

    const autoName = keywords[0].charAt(0).toUpperCase() + keywords[0].slice(1);
    const resolvedName = draft.name.trim() || autoName;
    const resolvedSurfaces =
      draft.type === 'highlighter' ? { ...draft.surfaces, watch: false } : draft.surfaces;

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
        surfaces: resolvedSurfaces,
        modalities: draft.modalities,
        createdAt: existing?.createdAt ?? Date.now(),
        updatedAt: Date.now(),
      };
      await updateRuleAtomic(updatedRule);
    } else {
      const resolvedModalities = { ...draft.modalities };
      if (!visualManualOverrideRef.current) {
        const classified = await requestClassifyKeywordsVisual(keywords);
        resolvedModalities.visual = classified.anyVisual;
      }
      const created = createNewRule({
        name: resolvedName,
        type: draft.type,
        keywords,
        threshold: draft.threshold,
        glowColor: draft.glowColor,
        surfaces: resolvedSurfaces,
        modalities: resolvedModalities,
      });
      await addRuleAtomic(created);
    }
    visualManualOverrideRef.current = false;
    classifySeqRef.current++;
    setVisualAutoHint(null);
    hasTestedRef.current = false;
    testSeqRef.current++;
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
    a.download = 'picalu-rules.json';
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

  const runSandboxEvaluation = useCallback(
    async (currentDraft: DraftState, url: string, text: string, imgBase64?: string) => {
      if (!hasAnyActiveRuleModality(currentDraft.modalities, visionAvailable)) return;
      const keywords = currentDraft.keywordsText
        .split(/[,\n;]+/)
        .map((k) => k.trim())
        .filter(Boolean);
      if (keywords.length === 0) return;
      if (!url.trim() && !text.trim() && !imgBase64) return;

      const seq = ++testSeqRef.current;
      hasTestedRef.current = true;
      setTesting(true);
      try {
        const previewRule = createNewRule({
          name: currentDraft.name.trim() || keywords[0],
          type: currentDraft.type,
          keywords,
          threshold: currentDraft.threshold,
          glowColor: currentDraft.glowColor,
          surfaces: currentDraft.surfaces,
          modalities: currentDraft.modalities,
        });
        const res = await requestTestRule(previewRule, text, imgBase64, url);
        if (seq === testSeqRef.current && !res?.superseded) {
          setTestResult(res);
        }
      } finally {
        if (seq === testSeqRef.current) {
          setTesting(false);
        }
      }
    },
    [visionAvailable]
  );

  const handleRunTest = useCallback(async () => {
    await runSandboxEvaluation(draft, testUrl, testText, testImageBase64);
  }, [draft, testUrl, testText, testImageBase64, runSandboxEvaluation]);

  // Live-update Sandbox whenever Match Modalities, Watch surface, rule type, or threshold changes
  // after a test has already been run (reuses SW's cached YouTube video bundle for fast updates!).
  useEffect(() => {
    if (!hasTestedRef.current) return;
    if (!draft.keywordsText.trim()) return;
    if (!testUrl.trim() && !testText.trim() && !testImageBase64) return;
    if (!hasAnyActiveModality) {
      testSeqRef.current++;
      setTesting(false);
      setTestResult(null);
      return;
    }
    const timer = window.setTimeout(() => {
      void runSandboxEvaluation(draft, testUrl, testText, testImageBase64);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [
    draft.modalities.text,
    draft.modalities.category,
    draft.modalities.description,
    draft.modalities.visual,
    draft.modalities.captions,
    draft.surfaces.watch,
    draft.type,
    draft.threshold,
    hasAnyActiveModality,
    runSandboxEvaluation,
  ]);

  const addStarterRule = async (preset: 'spoilers' | 'music') => {
    const rule =
      preset === 'spoilers'
        ? createNewRule({
            name: 'Spoilers & Leaks',
            type: 'filter',
            keywords: ['spoiler', 'ending explained', 'leaked finale'],
            threshold: DEFAULT_RULE_THRESHOLD,
            modalities: {
              text: true,
              category: true,
              description: true,
              visual: false,
              captions: true,
            },
          })
        : createNewRule({
            name: 'Music',
            type: 'highlighter',
            keywords: ['music'],
            threshold: DEFAULT_RULE_THRESHOLD,
            glowColor: '#38bdf8',
            modalities: {
              text: true,
              category: true,
              description: true,
              visual: false,
              captions: true,
            },
          });
    const duplicate = findDuplicateRule(rules, {
      type: rule.type,
      keywords: rule.keywords,
    });
    if (duplicate) {
      setDuplicateWarning({
        rule: duplicate,
        message: `Example "${rule.name}" already matches your existing "${duplicate.name}" topic.`,
      });
      return;
    }
    setDuplicateWarning(null);
    await addRuleAtomic(rule);
    await onRefresh();
  };

  const activePresetKey = getSensitivityPresetKey(draft.threshold);

  const trimmedDraftKeywords = draft.keywordsText.trim();
  const draftKeywordPreview =
    trimmedDraftKeywords.length > 64
      ? `${trimmedDraftKeywords.slice(0, 61)}...`
      : trimmedDraftKeywords;

  return (
    <>
      <div className="section-header">
        <div className="section-header-top">
          <h1 className="section-title">My Topics</h1>
          <div className="section-header-actions">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void addStarterRule('spoilers')}
            >
              <UiIcon name="eye-off" size={13} />
              <span>+ Example: Hide Spoilers</span>
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void addStarterRule('music')}
            >
              <UiIcon name="sparkles" size={13} />
              <span>+ Example: Highlight Music</span>
            </button>
            {advancedMode && (
              <>
                <button type="button" className="btn btn-sm" onClick={handleExport}>
                  <UiIcon name="download" size={13} />
                  <span>Export JSON</span>
                </button>
                <label className="btn btn-sm" style={{ margin: 0 }}>
                  <UiIcon name="upload" size={13} />
                  <span>Import JSON</span>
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
        <p className="section-subtitle">
          Tell YouTube what you want to hide or highlight. Works in any language, privately on your
          device.
        </p>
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
                onClick={() => {
                  visualManualOverrideRef.current = false;
                  classifySeqRef.current++;
                  setVisualAutoHint(null);
                  setDuplicateWarning(null);
                  hasTestedRef.current = false;
                  testSeqRef.current++;
                  setTestResult(null);
                  setDraft(createEmptyDraft());
                }}
              >
                <UiIcon name="x" size={13} />
                <span>Cancel</span>
              </button>
            )}
          </div>

          <div className="segmented">
            <button
              type="button"
              className={`segmented-btn ${draft.type === 'filter' ? 'segmented-btn--hide' : ''}`}
              onClick={() => {
                setDuplicateWarning(null);
                setDraft({
                  ...draft,
                  type: 'filter',
                  surfaces: { ...draft.surfaces, watch: true },
                });
              }}
            >
              <UiIcon name="eye-off" size={14} />
              <span>Hide videos about this</span>
            </button>
            <button
              type="button"
              className={`segmented-btn ${
                draft.type === 'highlighter' ? 'segmented-btn--highlight' : ''
              }`}
              onClick={() => {
                setDuplicateWarning(null);
                setDraft({
                  ...draft,
                  type: 'highlighter',
                  surfaces: { ...draft.surfaces, watch: false },
                });
              }}
            >
              <UiIcon name="sparkles" size={14} />
              <span>Highlight &amp; pin to top</span>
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
                  ? 'e.g. spiders, tarantula, spoilers'
                  : 'e.g. woodworking, coffee roasting, jazz piano'
              }
              value={draft.keywordsText}
              onChange={(e) => {
                setDuplicateWarning(null);
                setDraft((prev) => ({ ...prev, keywordsText: e.target.value }));
              }}
              required
            />
            <span className="field-hint">Separate multiple words or phrases with commas.</span>
            {!advancedMode && visualAutoHint && (
              <span className="field-hint" style={{ color: 'var(--accent)' }}>
                {visualAutoHint}
              </span>
            )}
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
                  >
                    <UiIcon name="check" size={12} className="swatch-check" />
                  </button>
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
                        <UiIcon
                          name={isCustom ? 'check' : 'plus'}
                          size={12}
                          className="swatch-picker-icon"
                        />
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
                      <UiIcon name={SENSITIVITY_ICONS[preset.key]} size={13} />
                      <span>{preset.label}</span>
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
                      ...(draft.type === 'filter'
                        ? ([['watch', 'Watch Playback (/watch)']] as const)
                        : []),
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
                        setDraft((prev) => ({
                          ...prev,
                          modalities: { ...prev.modalities, text: e.target.checked },
                        }))
                      }
                    />
                    Title &amp; Channel
                  </label>
                  <label
                    className="checkbox-item"
                    title="Matches YouTube Category, attached Game / Show / Podcast / Course / Location video info, Live, and Mix status"
                  >
                    <input
                      type="checkbox"
                      checked={draft.modalities.category}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          modalities: { ...prev.modalities, category: e.target.checked },
                        }))
                      }
                    />
                    YouTube Category
                  </label>
                  <label className="checkbox-item">
                    <input
                      type="checkbox"
                      checked={draft.modalities.description}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          modalities: { ...prev.modalities, description: e.target.checked },
                        }))
                      }
                    />
                    Descriptions &amp; Tags
                  </label>
                  <label
                    className={`checkbox-item${!visionAvailable ? ' checkbox-item--disabled' : ''}`}
                    data-tooltip={!visionAvailable ? (visionDisabledReason ?? undefined) : undefined}
                  >
                    <input
                      type="checkbox"
                      checked={visionAvailable && draft.modalities.visual}
                      disabled={!visionAvailable}
                      aria-disabled={!visionAvailable || undefined}
                      title={!visionAvailable ? (visionDisabledReason ?? undefined) : undefined}
                      onChange={(e) => {
                        if (!visionAvailable) return;
                        visualManualOverrideRef.current = true;
                        setVisualAutoHint(null);
                        const checked = e.target.checked;
                        setDraft((prev) => ({
                          ...prev,
                          modalities: { ...prev.modalities, visual: checked },
                        }));
                      }}
                    />
                    Thumbnails &amp; Video Frames
                  </label>
                  <label className="checkbox-item">
                    <input
                      type="checkbox"
                      checked={draft.modalities.captions}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          modalities: { ...prev.modalities, captions: e.target.checked },
                        }))
                      }
                    />
                    Captions &amp; Transcript
                  </label>
                </div>
                {visionAvailable && visualAutoHint && (
                  <span className="field-hint" style={{ color: 'var(--accent)' }}>
                    {visualAutoHint}
                  </span>
                )}
                {!hasAnyActiveModality && (
                  <span className="field-hint" style={{ color: 'var(--hide)' }}>
                    Enable at least one Match Modality to test or save this topic.
                  </span>
                )}
              </div>
            </div>
          )}

          {duplicateWarning && (
            <div
              className="banner banner-warn"
              role="alert"
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 10,
                flexWrap: 'wrap',
              }}
            >
              <span>{duplicateWarning.message}</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => loadIntoDraft(duplicateWarning.rule)}
              >
                <UiIcon name="pencil" size={12} />
                <span>Edit existing</span>
              </button>
            </div>
          )}

          <button
            type="submit"
            disabled={advancedMode && !hasAnyActiveModality}
            className={`btn ${draft.type === 'filter' ? 'btn-hide' : 'btn-primary'}`}
          >
            <UiIcon
              name={draft.id ? 'check' : draft.type === 'filter' ? 'eye-off' : 'sparkles'}
              size={14}
            />
            <span>
              {draft.id
                ? 'Save Changes'
                : draft.type === 'filter'
                  ? 'Save Hidden Topic'
                  : 'Save Highlighted Topic'}
            </span>
          </button>
        </form>

        {advancedMode && (
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>Live Rule Sandbox</strong>
              <span className="badge badge-neutral">Advanced</span>
            </div>
            <p className="muted" style={{ margin: 0, fontSize: 12, lineHeight: 1.45 }}>
              Tests the rule you&apos;re typing in{' '}
              <strong>{draft.id ? 'Edit Topic' : 'Add a New Topic'}</strong> on the left —{' '}
              <strong>no need to save it first</strong>. Enter topics or keywords on the left, then
              paste a YouTube video or Short URL (or manual text/image) below to preview exact
              per-source scores locally.
            </p>
            <div
              className="banner banner-soft"
              style={{
                flexDirection: 'row',
                alignItems: 'flex-start',
                gap: 8,
                padding: '8px 10px',
                lineHeight: 1.4,
              }}
            >
              <span style={{ flexShrink: 0, display: 'inline-flex', marginTop: 2 }}>
                <UiIcon name="arrow-left-right" size={14} />
              </span>
              {trimmedDraftKeywords ? (
                <span>
                  <strong>
                    Testing live draft from left panel{draft.id ? '' : ' (unsaved)'}:
                  </strong>{' '}
                  <code>{draftKeywordPreview}</code> ·{' '}
                  {draft.type === 'filter' ? 'Hide' : 'Highlight'} ·{' '}
                  {Math.round(draft.threshold * 100)}%
                </span>
              ) : (
                <span>
                  <strong>Step 1:</strong> Type a topic or keyword in{' '}
                  <strong>{draft.id ? 'Edit Topic' : 'Add a New Topic'}</strong> on the left (no
                  need to click Save). <strong>Step 2:</strong> Paste a YouTube URL or sample text
                  below and click Test.
                </span>
              )}
            </div>

            <div className="field">
              <label className="field-label">YouTube Video URL (recommended)</label>
              <input
                className="input"
                type="url"
                placeholder="https://www.youtube.com/watch?v=... or /shorts/..."
                value={testUrl}
                onChange={(e) => setTestUrl(e.target.value)}
              />
              <span className="field-hint">
                Scores title, channel, category, description &amp; tags, thumbnail, and captions
                directly from YouTube.
              </span>
            </div>

            <div className="field">
              <label className="field-label">
                Or Manual Title / Caption Text {testUrl.trim() ? '(ignored while URL is set)' : ''}
              </label>
              <textarea
                className="textarea"
                rows={2}
                placeholder="Paste a video title or caption snippet in any language..."
                value={testText}
                onChange={(e) => setTestText(e.target.value)}
                disabled={Boolean(testUrl.trim())}
              />
            </div>

            <div className="field">
              <label className="field-label">Or Manual Sample Thumbnail / Frame Image</label>
              <input
                type="file"
                accept="image/*"
                onChange={handleSampleImageUpload}
                disabled={Boolean(testUrl.trim())}
              />
            </div>

            <div className="field source-chips-host">
              <label className="field-label">Active Sandbox Sources (synced with Match Modalities)</label>
              <div className="source-chips" role="group" aria-label="Sandbox active sources">
                {(
                  [
                    ['text', 'Title'],
                    ['category', 'Category'],
                    ['description', 'Desc/Tags'],
                    ['visual', 'Thumbnails'],
                    ['captions', 'Captions'],
                  ] as const
                ).map(([key, label]) => {
                  const isDisabled = key === 'visual' && !visionAvailable;
                  const active = !isDisabled && draft.modalities[key];
                  const tooltipText = isDisabled
                    ? (visionDisabledReason ??
                      'Enable a visual Smart AI model (Recommended or High Precision) in Dashboard → Smart AI for vision recognition.')
                    : undefined;
                  return (
                    <span
                      key={key}
                      className={`source-chip-slot${isDisabled ? ' source-chip-slot--disabled' : ''}`}
                      data-tooltip={tooltipText}
                    >
                      <button
                        type="button"
                        disabled={isDisabled}
                        aria-disabled={isDisabled || undefined}
                        className={`source-chip ${active ? 'source-chip--active' : ''} ${
                          isDisabled ? 'source-chip--disabled' : ''
                        }`}
                        aria-pressed={active}
                        title={tooltipText}
                        onClick={() => {
                          if (isDisabled) return;
                          if (key === 'visual') {
                            visualManualOverrideRef.current = true;
                            setVisualAutoHint(null);
                          }
                          setDraft((prev) => ({
                            ...prev,
                            modalities: { ...prev.modalities, [key]: !prev.modalities[key] },
                          }));
                        }}
                      >
                        <UiIcon name={SANDBOX_SOURCE_ICONS[key]} size={11} />
                        <span>{label}</span>
                      </button>
                    </span>
                  );
                })}
              </div>
              <span className="field-hint">
                Highlighted chips are active — click any chip to toggle it on or off (synced with
                Match Modalities).
              </span>
            </div>

            <button
              type="button"
              className="btn btn-primary"
              title={
                !trimmedDraftKeywords
                  ? 'Type at least one topic or keyword in the left panel first (no need to save).'
                  : !hasAnyActiveModality
                    ? 'Select at least one Match Modality / source above to run a test.'
                    : undefined
              }
              disabled={
                testing ||
                !trimmedDraftKeywords ||
                !hasAnyActiveModality ||
                (!testUrl.trim() && !testText.trim() && !testImageBase64)
              }
              onClick={() => void handleRunTest()}
            >
              <UiIcon name={testing ? 'loader' : 'play'} size={14} spin={testing} />
              <span>
                {testing
                  ? testUrl.trim()
                    ? 'Fetching video & evaluating locally...'
                    : 'Evaluating locally...'
                  : testUrl.trim()
                    ? 'Test YouTube Video URL'
                    : 'Test Draft Rule'}
              </span>
            </button>
            {trimmedDraftKeywords && !hasAnyActiveModality && (
              <span className="field-hint" style={{ color: 'var(--hide)' }}>
                Select at least one Match Modality / source above to test this rule.
              </span>
            )}
            {!trimmedDraftKeywords && (
              <span className="field-hint">
                Type at least one topic or keyword in the left panel first — no need to save the
                rule before testing.
              </span>
            )}

            {testResult && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {testResult.error && (
                  <div className="banner banner-warn">
                    <strong>Error:</strong> {testResult.error}
                  </div>
                )}

                {testResult.videoMeta && (
                  <div
                    className="card-soft"
                    style={{
                      display: 'flex',
                      gap: 10,
                      alignItems: 'center',
                      padding: 10,
                    }}
                  >
                    <img
                      src={testResult.videoMeta.thumbnailUrl}
                      alt={testResult.videoMeta.title}
                      style={{
                        width: 96,
                        height: 54,
                        objectFit: 'cover',
                        borderRadius: 6,
                        flexShrink: 0,
                      }}
                    />
                    <div style={{ minWidth: 0 }}>
                      <div
                        style={{
                          fontWeight: 600,
                          fontSize: 12,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          display: '-webkit-box',
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: 'vertical',
                        }}
                      >
                        {testResult.videoMeta.title}
                      </div>
                      <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>
                        {testResult.videoMeta.channelName || 'Unknown channel'}
                        {testResult.videoMeta.category
                          ? ` · Category: ${testResult.videoMeta.category}`
                          : ''}
                        {testResult.videoMeta.structuredInfo &&
                        testResult.videoMeta.structuredInfo.length > 0
                          ? testResult.videoMeta.structuredInfo
                              .slice(0, 2)
                              .map((info) => {
                                const prefix =
                                  info.kind === 'game'
                                    ? 'Game'
                                    : info.kind === 'location'
                                      ? 'Location'
                                      : 'Info';
                                return ` · ${prefix}: ${info.label}`;
                              })
                              .join('')
                          : ''}
                        {testResult.videoMeta.hasDescription ? ' · Description' : ''}
                        {testResult.videoMeta.tagsCount
                          ? ` · ${testResult.videoMeta.tagsCount} tag${testResult.videoMeta.tagsCount === 1 ? '' : 's'}`
                          : ''}
                        {testResult.videoMeta.captionLanguage
                          ? ` · Captions (${testResult.videoMeta.captionLanguage})`
                          : ''}
                      </div>
                    </div>
                  </div>
                )}

                {!testResult.error && (
                  <>
                    <div
                      className={`banner ${testResult.match ? 'banner-warn' : 'banner-soft'}`}
                    >
                      <strong>
                        {testResult.match
                          ? (() => {
                              const reason = formatMatchReason(testResult.match);
                              return `Triggered — ${reason.heading} (${Math.round(
                                testResult.match.score * 100
                              )}%)${reason.detail ? ` · ${reason.detail}` : ''}`;
                            })()
                          : `Below threshold (≥ ${Math.round(
                              draft.threshold * 100
                            )}%) — would not trigger`}
                      </strong>
                      <span className="muted" style={{ fontSize: 11 }}>
                        Evaluated locally in {testResult.inferenceMs} ms
                      </span>
                    </div>

                    <div className="grid-2" style={{ gap: 8 }}>
                      {(
                        [
                          {
                            label: 'Title',
                            score: testResult.titleScore,
                            detail: testResult.titleModality ?? 'No match',
                            emptyLabel:
                              testResult.titleModality === 'Title & Channel unchecked'
                                ? 'Not active'
                                : 'Not provided',
                          },
                          {
                            label: 'Channel Name',
                            score: testResult.channelScore,
                            detail: testResult.channelModality ?? 'No match',
                            emptyLabel:
                              testResult.channelModality === 'Title & Channel unchecked'
                                ? 'Not active'
                                : 'Not provided',
                          },
                          {
                            label: 'YouTube Category',
                            score: testResult.categoryScore ?? null,
                            detail: testResult.categoryDetail ?? 'Not available',
                            emptyLabel:
                              testResult.categoryDetail === 'YouTube Category unchecked'
                                ? 'Not active'
                                : 'None',
                          },
                          {
                            label: 'Description & Tags',
                            score: testResult.descriptionScore ?? null,
                            detail:
                              testResult.descriptionDetail ??
                              testResult.descriptionModality ??
                              'Not available',
                            emptyLabel:
                              testResult.descriptionDetail === 'Descriptions & Tags unchecked'
                                ? 'Not active'
                                : 'None',
                          },
                          {
                            label: 'Thumbnail',
                            score: testResult.imageScore,
                            detail:
                              testResult.visionDetail ??
                              (testResult.imageScore !== null
                                ? 'SigLIP 2 visual'
                                : 'Vision AI inactive'),
                            emptyLabel:
                              testResult.visionDetail === 'Thumbnails & Video Frames unchecked'
                                ? 'Not active'
                                : testResult.visionDetail?.startsWith('Skipped')
                                  ? 'Skipped'
                                  : 'Not available',
                          },
                          {
                            label: 'Captions',
                            score: testResult.captionsScore,
                            detail:
                              testResult.captionsDetail ??
                              (testResult.captionsAvailable && testResult.captionExcerpt
                                ? `${formatTimestamp(testResult.captionTimestampSec)} · "${testResult.captionExcerpt.slice(0, 60)}"`
                                : testResult.captionsAvailable
                                  ? 'Scanned captions'
                                  : 'No captions available'),
                            emptyLabel:
                              testResult.videoMeta?.captionsStatus === 'fetch_blocked'
                                ? 'Blocked'
                                : testResult.videoMeta?.captionsStatus === 'no_tracks'
                                  ? 'No tracks'
                                  : testResult.captionsDetail
                                    ? 'Not active'
                                    : 'No captions',
                          },
                        ] as const
                      ).map((row) => {
                        const pct = row.score !== null ? Math.round(row.score * 100) : null;
                        const hit = row.score !== null && meetsThreshold(row.score, draft.threshold);
                        return (
                          <div
                            key={row.label}
                            className="card-soft"
                            style={{
                              padding: '8px 10px',
                              borderColor: hit ? 'var(--accent)' : undefined,
                            }}
                          >
                            <div
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                gap: 6,
                              }}
                            >
                              <span style={{ fontSize: 12, fontWeight: 600 }}>{row.label}</span>
                              <span
                                className={`badge ${
                                  pct === null
                                    ? 'badge-neutral'
                                    : hit
                                      ? 'badge-hide'
                                      : 'badge-neutral'
                                }`}
                              >
                                {pct !== null ? `${pct}%` : row.emptyLabel}
                              </span>
                            </div>
                            <div
                              className="muted"
                              style={{
                                fontSize: 11,
                                marginTop: 4,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                              title={row.detail}
                            >
                              {row.detail}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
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
                  {advancedMode ? (
                    <div className="muted" style={{ fontSize: 11, marginTop: 3 }}>
                      Surfaces:{' '}
                      {Object.entries(rule.surfaces)
                        .filter(([k, v]) => v && (rule.type === 'filter' || k !== 'watch'))
                        .map(([k]) => k)
                        .join(', ') || 'none'}{' '}
                      · Modalities:{' '}
                      {Object.entries(rule.modalities)
                        .filter(([, v]) => v)
                        .map(([k]) => k)
                        .join(', ') || 'none'}
                    </div>
                  ) : (
                    (() => {
                      const hasCustomSources =
                        !rule.modalities.text ||
                        rule.modalities.category === false ||
                        rule.modalities.description === false ||
                        !rule.modalities.visual ||
                        !rule.modalities.captions;
                      if (!hasCustomSources) return null;
                      const activeLabels = [
                        rule.modalities.text && 'Title',
                        rule.modalities.category !== false && 'Category',
                        rule.modalities.description !== false && 'Desc/Tags',
                        rule.modalities.visual && 'Thumbnails',
                        rule.modalities.captions && 'Captions',
                      ].filter(Boolean);
                      return (
                        <div className="muted" style={{ fontSize: 11, marginTop: 3 }}>
                          Sources: {activeLabels.join(', ') || 'none'}
                        </div>
                      );
                    })()
                  )}
                </div>

                <div className="rule-row-actions">
                  <label className="switch">
                    <input
                      type="checkbox"
                      checked={rule.enabled}
                      onChange={(e) => void handleToggle(rule.id, e.target.checked)}
                    />
                    <span className="switch-track" />
                  </label>
                  <button type="button" className="btn btn-sm" onClick={() => loadIntoDraft(rule)}>
                    <UiIcon name="pencil" size={12} />
                    <span>Edit</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => void handleDelete(rule.id)}
                  >
                    <UiIcon name="trash" size={12} />
                    <span>Remove</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
