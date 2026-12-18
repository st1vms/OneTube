import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { TranslateFn } from '../../shared/i18n/interpolate';
import { useI18n } from '../../shared/i18n/react';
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
  findOppositeTypeKeywordConflict,
  formatConflictKeywords,
  isRuleVisualAutoDisabled,
  parseRuleKeywordsInput,
  toggleRuleAtomic,
  updateRuleAtomic,
} from '../../shared/storage';
import { meetsThreshold } from '../../shared/text-matcher';
import {
  DEFAULT_GLOW_PRESETS,
  DEFAULT_RULE_THRESHOLD,
  getSensitivityPresetKey,
  isChannelModalityEnabled,
  SENSITIVITY_PRESETS,
  type ExtensionSettings,
  type ModelStatus,
  type Rule,
  type RuleType,
  type SurfaceType,
} from '../../shared/types';
import { requestClassifyKeywordsVisual, requestTestRule } from '../shared/api';
import { UiIcon, type UiIconName } from '../shared/Icons';
import {
  DashboardToastStack,
  useDashboardToast,
  type ShowDashboardToastFn,
} from './DashboardToast';

const SENSITIVITY_ICONS: Record<(typeof SENSITIVITY_PRESETS)[number]['key'], UiIconName> = {
  strict: 'target',
  balanced: 'sliders',
  broad: 'radio',
};

const SANDBOX_SOURCE_ICONS: Record<
  'text' | 'channel' | 'category' | 'description' | 'visual' | 'captions',
  UiIconName
> = {
  text: 'type',
  channel: 'user',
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
  onShowToast?: ShowDashboardToastFn;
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
    channel: boolean;
    category: boolean;
    description: boolean;
    visual: boolean;
    captions: boolean;
  };
  visualAutoDisabled: boolean;
}

function sensitivityLabel(threshold: number, t: TranslateFn): string {
  const key = getSensitivityPresetKey(threshold);
  return t(`sensitivity.${key}.label`);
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
      channel: true,
      category: true,
      description: true,
      visual: true,
      captions: true,
    },
    visualAutoDisabled: false,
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
  onShowToast,
}: RulesViewProps): React.JSX.Element {
  const { t } = useI18n();
  const localToast = useDashboardToast();
  const notifyToast = onShowToast ?? localToast.showToast;
  const { available: visionAvailable, disabledReason: visionDisabledReason } =
    getVisionAvailability(settings, modelStatus, t);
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
        prev.modalities.visual && !prev.visualAutoDisabled
          ? prev
          : {
              ...prev,
              modalities: { ...prev.modalities, visual: true },
              visualAutoDisabled: false,
            }
      );
      return;
    }
    if (visualManualOverrideRef.current) return;

    const seq = ++classifySeqRef.current;
    const timer = window.setTimeout(() => {
      void requestClassifyKeywordsVisual(keywords).then((res) => {
        if (seq !== classifySeqRef.current || visualManualOverrideRef.current) return;
        setDraft((prev) => {
          if (prev.id !== null) return prev;
          const nextAutoDisabled = !res.anyVisual;
          if (
            prev.modalities.visual === res.anyVisual &&
            prev.visualAutoDisabled === nextAutoDisabled
          ) {
            return prev;
          }
          return {
            ...prev,
            modalities: { ...prev.modalities, visual: res.anyVisual },
            visualAutoDisabled: nextAutoDisabled,
          };
        });
        if (!res.anyVisual) {
          setVisualAutoHint(null);
        } else {
          const vis = res.perKeyword.filter((p) => p.visual).map((p) => p.keyword);
          const nonVis = res.perKeyword.filter((p) => !p.visual).map((p) => p.keyword);
          if (vis.length > 0 && nonVis.length > 0) {
            setVisualAutoHint(
              t('rules.editor.visualAutoMixed', {
                vis: vis.slice(0, 3).join(', '),
                nonVis: nonVis.slice(0, 3).join(', '),
              })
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
        channel: isChannelModalityEnabled(rule.modalities),
        category: rule.modalities.category ?? true,
        description: rule.modalities.description ?? true,
        visual: rule.modalities.visual,
        captions: rule.modalities.captions,
      },
      visualAutoDisabled: isRuleVisualAutoDisabled(rule),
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
        message: t('rules.editor.duplicate', {
          type: duplicate.type === 'filter' ? t('action.hide') : t('action.highlight'),
          name: duplicate.name,
        }),
      });
      return;
    }
    setDuplicateWarning(null);

    const autoName = keywords[0].charAt(0).toUpperCase() + keywords[0].slice(1);
    const resolvedName = draft.name.trim() || autoName;
    const isEditing = Boolean(draft.id);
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
        visualAutoDisabled:
          !draft.modalities.visual && draft.visualAutoDisabled ? true : false,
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
      const visualAutoDisabled = !visualManualOverrideRef.current && !resolvedModalities.visual;
      const created = createNewRule({
        name: resolvedName,
        type: draft.type,
        keywords,
        threshold: draft.threshold,
        glowColor: draft.glowColor,
        surfaces: resolvedSurfaces,
        modalities: resolvedModalities,
        visualAutoDisabled,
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
    notifyToast(
      t(isEditing ? 'rules.toast.updated' : 'rules.toast.added', { name: resolvedName }),
      'success'
    );
  };

  const handleToggle = async (ruleId: string, enabled: boolean) => {
    await toggleRuleAtomic(ruleId, enabled);
    await onRefresh();
  };

  const handleDelete = async (ruleId: string) => {
    const deletedName = rules.find((r) => r.id === ruleId)?.name;
    await deleteRuleAtomic(ruleId);
    if (draft.id === ruleId) setDraft(createEmptyDraft());
    await onRefresh();
    if (deletedName) {
      notifyToast(t('rules.toast.deleted', { name: deletedName }), 'info');
    }
  };

  const handleExport = () => {
    const blob = new Blob([JSON.stringify(rules, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'picalu-rules.json';
    a.click();
    URL.revokeObjectURL(url);
    notifyToast(t('rules.toast.exported', { count: rules.length }), 'success');
  };

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const imported = JSON.parse(text) as Rule[];
      if (!Array.isArray(imported)) {
        notifyToast(t('rules.importError'), 'warn');
        return;
      }
      const sanitized = imported
        .filter((r) => r && typeof r.name === 'string' && Array.isArray(r.keywords))
        .map((r) =>
          createNewRule({
            ...r,
            type: r.type === 'highlighter' ? 'highlighter' : 'filter',
          })
        );
      if (sanitized.length === 0) {
        notifyToast(t('rules.importError'), 'warn');
        return;
      }
      await appendRulesAtomic(sanitized);
      await onRefresh();
      notifyToast(t('rules.toast.imported', { count: sanitized.length }), 'success');
    } catch {
      notifyToast(t('rules.importError'), 'warn');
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
    draft.modalities.channel,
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
            name: t('rules.exampleSpoilersName'),
            type: 'filter',
            keywords: ['spoiler', 'ending explained', 'leaked finale'],
            threshold: DEFAULT_RULE_THRESHOLD,
            modalities: {
              text: true,
              channel: true,
              category: true,
              description: true,
              visual: false,
              captions: true,
            },
            visualAutoDisabled: true,
          })
        : createNewRule({
            name: t('rules.exampleMusicName'),
            type: 'highlighter',
            keywords: ['music'],
            threshold: DEFAULT_RULE_THRESHOLD,
            glowColor: '#38bdf8',
            modalities: {
              text: true,
              channel: true,
              category: true,
              description: true,
              visual: false,
              captions: true,
            },
            visualAutoDisabled: true,
          });
    const duplicate = findDuplicateRule(rules, {
      type: rule.type,
      keywords: rule.keywords,
    });
    if (duplicate) {
      setDuplicateWarning({
        rule: duplicate,
        message: t('rules.exampleDuplicate', {
          example: rule.name,
          existing: duplicate.name,
        }),
      });
      return;
    }
    setDuplicateWarning(null);
    await addRuleAtomic(rule);
    await onRefresh();
    notifyToast(t('rules.toast.added', { name: rule.name }), 'success');
  };

  const activePresetKey = getSensitivityPresetKey(draft.threshold);

  const parsedDraftKeywords = parseRuleKeywordsInput(draft.keywordsText);
  const existingDraftRule = draft.id ? rules.find((r) => r.id === draft.id) : undefined;
  const draftPrecedenceConflict = findOppositeTypeKeywordConflict(rules, {
    id: draft.id,
    type: draft.type,
    keywords: parsedDraftKeywords,
    enabled: existingDraftRule?.enabled ?? true,
  });

  const trimmedDraftKeywords = draft.keywordsText.trim();
  const draftKeywordPreview =
    trimmedDraftKeywords.length > 64
      ? `${trimmedDraftKeywords.slice(0, 61)}...`
      : trimmedDraftKeywords;

  return (
    <>
      <div className="section-header">
        <div className="section-header-top">
          <h1 className="section-title">{t('rules.title')}</h1>
          <div className="section-header-actions">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void addStarterRule('spoilers')}
            >
              <UiIcon name="eye-off" size={13} />
              <span>{t('rules.exampleSpoilers')}</span>
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void addStarterRule('music')}
            >
              <UiIcon name="sparkles" size={13} />
              <span>{t('rules.exampleMusic')}</span>
            </button>
            {advancedMode && (
              <>
                <button type="button" className="btn btn-sm" onClick={handleExport}>
                  <UiIcon name="download" size={13} />
                  <span>{t('rules.exportJson')}</span>
                </button>
                <label className="btn btn-sm" style={{ margin: 0 }}>
                  <UiIcon name="upload" size={13} />
                  <span>{t('rules.importJson')}</span>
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
        <p className="section-subtitle">{t('rules.subtitle')}</p>
      </div>

      <div className={advancedMode ? 'grid-2' : ''}>
        <form
          className="card"
          style={{ display: 'flex', flexDirection: 'column', gap: 15 }}
          onSubmit={(e) => void handleSave(e)}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <strong>{draft.id ? t('rules.editor.edit') : t('rules.editor.add')}</strong>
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
                <span>{t('action.cancel')}</span>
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
              <span>{t('rules.editor.hideBtn')}</span>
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
              <span>{t('rules.editor.highlightBtn')}</span>
            </button>
          </div>

          <div className="field">
            <label className="field-label">{t('rules.editor.keywordsLabel')}</label>
            <textarea
              className="textarea"
              rows={2}
              placeholder={
                draft.type === 'filter'
                  ? t('rules.editor.keywordsHidePlaceholder')
                  : t('rules.editor.keywordsHighlightPlaceholder')
              }
              value={draft.keywordsText}
              onChange={(e) => {
                setDuplicateWarning(null);
                setDraft((prev) => ({ ...prev, keywordsText: e.target.value }));
              }}
              required
            />
            <span className="field-hint">{t('rules.editor.keywordsHint')}</span>
            {!advancedMode && visualAutoHint && (
              <span className="field-hint" style={{ color: 'var(--accent)' }}>
                {visualAutoHint}
              </span>
            )}
          </div>

          {draft.type === 'highlighter' && (
            <div className="field">
              <label className="field-label">{t('rules.editor.glowLabel')}</label>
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
                    aria-label={t('rules.editor.glowColorAria', { hex })}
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
                        title={t('rules.editor.glowCustomTitle')}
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
                          aria-label={t('rules.editor.glowCustomAria')}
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
                <label className="field-label">{t('rules.editor.sensitivityLabel')}</label>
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
                      <span>{t(`sensitivity.${preset.key}.label`)}</span>
                    </button>
                  ))}
                </div>
                <span className="field-hint">
                  {t(`sensitivity.${activePresetKey}.hint`)}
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
                  {t('rules.editor.watchCheckbox')}
                </label>
              )}
            </>
          )}

          {advancedMode && (
            <div className="advanced-callout">
              <span className="badge badge-highlight" style={{ alignSelf: 'flex-start' }}>
                {t('rules.editor.advancedOptions')}
              </span>

              <div className="field">
                <label className="field-label">{t('rules.editor.customNameLabel')}</label>
                <input
                  className="input"
                  placeholder={t('rules.editor.customNamePlaceholder')}
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </div>

              <div className="field">
                <label className="field-label">
                  {t('rules.editor.thresholdLabel')} <strong>{Math.round(draft.threshold * 100)}%</strong>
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
                <label className="field-label">{t('rules.editor.surfacesLabel')}</label>
                <div className="checkbox-row">
                  {(
                    [
                      ['feed', t('surface.homeSubsSearch')],
                      ['sidebar', t('surface.upNextSidebar')],
                      ['shorts', t('surface.preloadedShorts')],
                      ...(draft.type === 'filter'
                        ? ([['watch', t('surface.watchPlaybackPath')]] as const)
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
                <label className="field-label">{t('rules.editor.modalitiesLabel')}</label>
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
                    {t('source.videoTitle')}
                  </label>
                  <label className="checkbox-item">
                    <input
                      type="checkbox"
                      checked={draft.modalities.channel}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          modalities: { ...prev.modalities, channel: e.target.checked },
                        }))
                      }
                    />
                    {t('source.channelName')}
                  </label>
                  <label
                    className="checkbox-item"
                    title={t('source.youtubeCategoryTooltip')}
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
                    {t('source.youtubeCategory')}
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
                    {t('source.descriptionsAndTags')}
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
                          visualAutoDisabled: false,
                        }));
                      }}
                    />
                    {t('source.thumbnailsAndFrames')}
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
                    {t('source.captionsAndTranscript')}
                  </label>
                </div>
                {visionAvailable && visualAutoHint && (
                  <span className="field-hint" style={{ color: 'var(--accent)' }}>
                    {visualAutoHint}
                  </span>
                )}
                {!hasAnyActiveModality && (
                  <span className="field-hint" style={{ color: 'var(--hide)' }}>
                    {t('rules.editor.enableOneModality')}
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
                <span>{t('rules.editor.editExisting')}</span>
              </button>
            </div>
          )}

          {draftPrecedenceConflict && (
            <div className="banner banner-warn rule-conflict-banner" role="status">
              <UiIcon name="alert-triangle" size={14} />
              <span>
                {t('rule.conflict.hidePrecedence', {
                  keywords: formatConflictKeywords(draftPrecedenceConflict.sharedKeywords),
                })}
              </span>
            </div>
          )}

          {!draft.modalities.visual && draft.visualAutoDisabled && (
            <div className="banner banner-soft rule-visual-auto-banner" role="status">
              <UiIcon name="image" size={14} />
              <span>{t('rule.visualAutoDisabled')}</span>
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
                ? t('rules.editor.saveChanges')
                : draft.type === 'filter'
                  ? t('rules.editor.saveHide')
                  : t('rules.editor.saveHighlight')}
            </span>
          </button>
        </form>

        {advancedMode && (
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>{t('rules.sandbox.title')}</strong>
              <span className="badge badge-neutral">{t('guide.advancedBadge')}</span>
            </div>
            <p className="muted" style={{ margin: 0, fontSize: 12, lineHeight: 1.45 }}>
              {t('rules.sandbox.intro', {
                mode: draft.id ? t('rules.editor.edit') : t('rules.editor.add'),
              })}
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
                    {t('rules.sandbox.bannerTesting', {
                      unsaved: draft.id ? '' : t('rules.sandbox.unsaved'),
                    })}
                  </strong>{' '}
                  <code>{draftKeywordPreview}</code> ·{' '}
                  {draft.type === 'filter' ? t('action.hide') : t('action.highlight')} ·{' '}
                  {Math.round(draft.threshold * 100)}%
                </span>
              ) : (
                <span>
                  {t('rules.sandbox.bannerStep1', {
                    mode: draft.id ? t('rules.editor.edit') : t('rules.editor.add'),
                  })}
                </span>
              )}
            </div>

            <div className="field">
              <label className="field-label">{t('rules.sandbox.urlLabel')}</label>
              <input
                className="input"
                type="url"
                placeholder={t('rules.sandbox.urlPlaceholder')}
                value={testUrl}
                onChange={(e) => setTestUrl(e.target.value)}
              />
              <span className="field-hint">{t('rules.sandbox.urlHint')}</span>
            </div>

            <div className="field">
              <label className="field-label">
                {t('rules.sandbox.manualTextLabel')}{' '}
                {testUrl.trim() ? t('rules.sandbox.manualTextIgnored') : ''}
              </label>
              <textarea
                className="textarea"
                rows={2}
                placeholder={t('rules.sandbox.manualTextPlaceholder')}
                value={testText}
                onChange={(e) => setTestText(e.target.value)}
                disabled={Boolean(testUrl.trim())}
              />
            </div>

            <div className="field">
              <label className="field-label">{t('rules.sandbox.manualImageLabel')}</label>
              <input
                type="file"
                accept="image/*"
                onChange={handleSampleImageUpload}
                disabled={Boolean(testUrl.trim())}
              />
            </div>

            <div className="field source-chips-host">
              <label className="field-label">{t('rules.sandbox.activeSourcesLabel')}</label>
              <div className="source-chips" role="group" aria-label={t('rules.sandbox.activeSourcesAria')}>
                {(
                  [
                    ['text', t('source.title.label')],
                    ['channel', t('source.channel.label')],
                    ['category', t('source.category.label')],
                    ['description', t('source.description.label')],
                    ['visual', t('source.visual.label')],
                    ['captions', t('source.captions.label')],
                  ] as const
                ).map(([key, label]) => {
                  const isDisabled = key === 'visual' && !visionAvailable;
                  const active = !isDisabled && draft.modalities[key];
                  const tooltipText = isDisabled
                    ? (visionDisabledReason ?? t('vision.disabled.textOnly'))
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
              <span className="field-hint">{t('rules.sandbox.activeSourcesHint')}</span>
            </div>

            <button
              type="button"
              className="btn btn-primary"
              title={
                !trimmedDraftKeywords
                  ? t('rules.sandbox.needKeywordsTitle')
                  : !hasAnyActiveModality
                    ? t('rules.sandbox.needSourceTitle')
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
                    ? t('rules.sandbox.testingUrl')
                    : t('rules.sandbox.testingLocal')
                  : testUrl.trim()
                    ? t('rules.sandbox.testUrlBtn')
                    : t('rules.sandbox.testDraftBtn')}
              </span>
            </button>
            {trimmedDraftKeywords && !hasAnyActiveModality && (
              <span className="field-hint" style={{ color: 'var(--hide)' }}>
                {t('rules.sandbox.needSourceHint')}
              </span>
            )}
            {!trimmedDraftKeywords && (
              <span className="field-hint">{t('rules.sandbox.needKeywordsHint')}</span>
            )}

            {testResult && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {testResult.error && (
                  <div className="banner banner-warn">
                    <strong>{t('rules.sandbox.errorPrefix')}</strong> {testResult.error}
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
                        {testResult.videoMeta.channelName || t('rules.sandbox.unknownChannel')}
                        {testResult.videoMeta.category
                          ? ` · ${t('rules.sandbox.metaCategory', { category: testResult.videoMeta.category })}`
                          : ''}
                        {testResult.videoMeta.structuredInfo &&
                        testResult.videoMeta.structuredInfo.length > 0
                          ? testResult.videoMeta.structuredInfo
                              .slice(0, 2)
                              .map((info) => {
                                const prefix =
                                  info.kind === 'game'
                                    ? t('rules.sandbox.metaGame')
                                    : info.kind === 'location'
                                      ? t('rules.sandbox.metaLocation')
                                      : t('rules.sandbox.metaInfo');
                                return ` · ${prefix}: ${info.label}`;
                              })
                              .join('')
                          : ''}
                        {testResult.videoMeta.hasDescription ? ` · ${t('rules.sandbox.metaDescription')}` : ''}
                        {testResult.videoMeta.tagsCount
                          ? ` · ${
                              testResult.videoMeta.tagsCount === 1
                                ? t('rules.sandbox.metaTagOne', { count: 1 })
                                : t('rules.sandbox.metaTagMany', { count: testResult.videoMeta.tagsCount })
                            }`
                          : ''}
                        {testResult.videoMeta.captionLanguage
                          ? ` · ${t('rules.sandbox.metaCaptions', { lang: testResult.videoMeta.captionLanguage })}`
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
                              const reason = formatMatchReason(testResult.match, t);
                              return `${t('rules.sandbox.triggered', {
                                heading: reason.heading,
                                pct: Math.round(testResult.match.score * 100),
                              })}${reason.detail ? ` · ${reason.detail}` : ''}`;
                            })()
                          : t('rules.sandbox.belowThreshold', {
                              pct: Math.round(draft.threshold * 100),
                            })}
                      </strong>
                      <span className="muted" style={{ fontSize: 11 }}>
                        {t('rules.sandbox.evaluatedIn', { ms: testResult.inferenceMs })}
                      </span>
                    </div>

                    <div className="grid-2" style={{ gap: 8 }}>
                      {(
                        [
                          {
                            label: t('rules.sandbox.row.title'),
                            score: testResult.titleScore,
                            detail: testResult.titleModality ?? t('rules.sandbox.detail.noMatch'),
                            emptyLabel:
                              testResult.titleModality === 'Title unchecked' ||
                              testResult.titleModality === 'Title & Channel unchecked'
                                ? t('rules.sandbox.empty.notActive')
                                : t('rules.sandbox.empty.notProvided'),
                          },
                          {
                            label: t('rules.sandbox.row.channel'),
                            score: testResult.channelScore,
                            detail: testResult.channelModality ?? t('rules.sandbox.detail.noMatch'),
                            emptyLabel:
                              testResult.channelModality === 'Channel Name unchecked' ||
                              testResult.channelModality === 'Title & Channel unchecked'
                                ? t('rules.sandbox.empty.notActive')
                                : t('rules.sandbox.empty.notProvided'),
                          },
                          {
                            label: t('rules.sandbox.row.category'),
                            score: testResult.categoryScore ?? null,
                            detail: testResult.categoryDetail ?? t('rules.sandbox.detail.notAvailable'),
                            emptyLabel:
                              testResult.categoryDetail === 'YouTube Category unchecked'
                                ? t('rules.sandbox.empty.notActive')
                                : t('rules.sandbox.empty.none'),
                          },
                          {
                            label: t('rules.sandbox.row.description'),
                            score: testResult.descriptionScore ?? null,
                            detail:
                              testResult.descriptionDetail ??
                              testResult.descriptionModality ??
                              t('rules.sandbox.detail.notAvailable'),
                            emptyLabel:
                              testResult.descriptionDetail === 'Descriptions & Tags unchecked'
                                ? t('rules.sandbox.empty.notActive')
                                : t('rules.sandbox.empty.none'),
                          },
                          {
                            label: t('rules.sandbox.row.thumbnail'),
                            score: testResult.imageScore,
                            detail:
                              testResult.visionDetail ??
                              (testResult.imageScore !== null
                                ? t('rules.sandbox.detail.siglipVisual')
                                : t('rules.sandbox.detail.visionInactive')),
                            emptyLabel:
                              testResult.visionDetail === 'Thumbnails & Video Frames unchecked'
                                ? t('rules.sandbox.empty.notActive')
                                : testResult.visionDetail?.startsWith('Skipped')
                                  ? t('rules.sandbox.empty.skipped')
                                  : t('rules.sandbox.empty.notAvailable'),
                          },
                          {
                            label: t('rules.sandbox.row.captions'),
                            score: testResult.captionsScore,
                            detail:
                              testResult.captionsDetail ??
                              (testResult.captionsAvailable && testResult.captionExcerpt
                                ? `${formatTimestamp(testResult.captionTimestampSec)} · "${testResult.captionExcerpt.slice(0, 60)}"`
                                : testResult.captionsAvailable
                                  ? t('rules.sandbox.detail.scannedCaptions')
                                  : t('rules.sandbox.detail.noCaptionsAvail')),
                            emptyLabel:
                              testResult.videoMeta?.captionsStatus === 'fetch_blocked'
                                ? t('rules.sandbox.empty.blocked')
                                : testResult.videoMeta?.captionsStatus === 'no_tracks'
                                  ? t('rules.sandbox.empty.noTracks')
                                  : testResult.captionsDetail
                                    ? t('rules.sandbox.empty.notActive')
                                    : t('rules.sandbox.empty.noCaptions'),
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
        <strong>{t('rules.savedHeading', { count: rules.length })}</strong>
        {rules.length === 0 ? (
          <div className="muted" style={{ padding: '14px 0', fontSize: 13 }}>
            {t('rules.savedEmpty')}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {rules.map((rule) => {
              const precedenceConflict = findOppositeTypeKeywordConflict(rules, rule);
              const visualAutoDisabled = isRuleVisualAutoDisabled(rule);
              return (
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
                      {rule.type === 'filter' ? t('action.hide') : t('action.highlight')}
                    </span>
                    <span>{rule.name}</span>
                    <span className="badge badge-neutral">
                      {advancedMode
                        ? `≥ ${Math.round(rule.threshold * 100)}%`
                        : sensitivityLabel(rule.threshold, t)}
                    </span>
                  </div>
                  <div className="rule-row-keywords" style={{ whiteSpace: 'normal', marginTop: 4 }}>
                    {rule.keywords.join(', ')}
                  </div>
                  {advancedMode ? (
                    <div className="muted" style={{ fontSize: 11, marginTop: 3 }}>
                      {t('rules.metaSurfaces')}{' '}
                      {Object.entries(rule.surfaces)
                        .filter(([k, v]) => v && (rule.type === 'filter' || k !== 'watch'))
                        .map(([k]) => t(`surface.${k}`))
                        .join(', ') || t('rules.metaNone')}{' '}
                      · {t('rules.metaModalities')}{' '}
                      {[
                        rule.modalities.text && t('source.title.label'),
                        isChannelModalityEnabled(rule.modalities) && t('source.channel.label'),
                        rule.modalities.category !== false && t('source.category.label'),
                        rule.modalities.description !== false && t('source.description.label'),
                        rule.modalities.visual && t('source.visual.label'),
                        rule.modalities.captions && t('source.captions.label'),
                      ]
                        .filter(Boolean)
                        .join(', ') || t('rules.metaNone')}
                    </div>
                  ) : (
                    (() => {
                      const hasCustomSources =
                        !rule.modalities.text ||
                        !isChannelModalityEnabled(rule.modalities) ||
                        rule.modalities.category === false ||
                        rule.modalities.description === false ||
                        !rule.modalities.visual ||
                        !rule.modalities.captions;
                      if (!hasCustomSources) return null;
                      const activeLabels = [
                        rule.modalities.text && t('source.title.label'),
                        isChannelModalityEnabled(rule.modalities) && t('source.channel.label'),
                        rule.modalities.category !== false && t('source.category.label'),
                        rule.modalities.description !== false && t('source.description.label'),
                        rule.modalities.visual && t('source.visual.label'),
                        rule.modalities.captions && t('source.captions.label'),
                      ].filter(Boolean);
                      return (
                        <div className="muted" style={{ fontSize: 11, marginTop: 3 }}>
                          {t('rules.metaSources')} {activeLabels.join(', ') || t('rules.metaNone')}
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
                    <span>{t('action.edit')}</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => void handleDelete(rule.id)}
                  >
                    <UiIcon name="trash" size={12} />
                    <span>{t('action.remove')}</span>
                  </button>
                </div>
                {precedenceConflict && (
                  <div className="banner banner-warn rule-conflict-banner" role="status">
                    <UiIcon name="alert-triangle" size={13} />
                    <span>
                      {t('rule.conflict.hidePrecedence', {
                        keywords: formatConflictKeywords(precedenceConflict.sharedKeywords),
                      })}
                    </span>
                  </div>
                )}
                {visualAutoDisabled && (
                  <div className="banner banner-soft rule-visual-auto-banner" role="status">
                    <UiIcon name="image" size={13} />
                    <span>{t('rule.visualAutoDisabled')}</span>
                  </div>
                )}
              </div>
              );
            })}
          </div>
        )}
      </div>
      {!onShowToast && (
        <DashboardToastStack toasts={localToast.toasts} onDismiss={localToast.dismissToast} />
      )}
    </>
  );
}
