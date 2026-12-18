import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '../../shared/i18n/react';
import type { TestRuleResultPayload } from '../../shared/messages';
import { getVisionAvailability } from '../../shared/model-catalog';
import { hasAnyActiveRuleModality } from '../../shared/sandbox';
import {
  addRuleAtomic,
  appendRulesAtomic,
  createNewRule,
  deleteRuleAtomic,
  findDuplicateRule,
  isRuleVisualAutoDisabled,
  toggleRuleAtomic,
  updateRuleAtomic,
} from '../../shared/storage';
import {
  DEFAULT_RULE_THRESHOLD,
  isChannelModalityEnabled,
  type ExtensionSettings,
  type ModelStatus,
  type Rule,
} from '../../shared/types';
import { requestClassifyKeywordsVisual, requestTestRule } from '../shared/api';
import { UiIcon } from '../shared/Icons';
import {
  DashboardToastStack,
  useDashboardToast,
  type ShowDashboardToastFn,
} from './DashboardToast';
import { RuleEditorCard } from './rules/RuleEditorCard';
import { createEmptyDraft, type DraftState } from './rules/rule-helpers';
import { RuleListPanel } from './rules/RuleListPanel';
import { RuleSandboxPanel } from './rules/RuleSandboxPanel';

interface RulesViewProps {
  rules: Rule[];
  rememberedRevealCounts?: Record<string, number>;
  settings: ExtensionSettings;
  modelStatus: ModelStatus;
  advancedMode: boolean;
  onRefresh: () => Promise<void>;
  onShowToast?: ShowDashboardToastFn;
}

export function RulesView({
  rules,
  rememberedRevealCounts,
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
      rememberRevealed: rule.type === 'filter' && rule.rememberRevealed === true,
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
        ...(draft.type === 'filter' && draft.rememberRevealed
          ? { rememberRevealed: true }
          : {}),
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
        rememberRevealed: draft.type === 'filter' && draft.rememberRevealed,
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
        <RuleEditorCard
          rules={rules}
          rememberedRevealCounts={rememberedRevealCounts}
          draft={draft}
          setDraft={setDraft}
          advancedMode={advancedMode}
          visionAvailable={visionAvailable}
          visionDisabledReason={visionDisabledReason}
          hasAnyActiveModality={hasAnyActiveModality}
          visualAutoHint={visualAutoHint}
          duplicateWarning={duplicateWarning}
          onClearDuplicateWarning={() => setDuplicateWarning(null)}
          onCancelEdit={() => {
            visualManualOverrideRef.current = false;
            classifySeqRef.current++;
            setVisualAutoHint(null);
            setDuplicateWarning(null);
            hasTestedRef.current = false;
            testSeqRef.current++;
            setTestResult(null);
            setDraft(createEmptyDraft());
          }}
          onLoadExistingRule={loadIntoDraft}
          onManualVisualToggle={(checked) => {
            visualManualOverrideRef.current = true;
            setVisualAutoHint(null);
            setDraft((prev) => ({
              ...prev,
              modalities: { ...prev.modalities, visual: checked },
              visualAutoDisabled: false,
            }));
          }}
          onSubmit={handleSave}
        />

        {advancedMode && (
          <RuleSandboxPanel
            draft={draft}
            visionAvailable={visionAvailable}
            visionDisabledReason={visionDisabledReason}
            hasAnyActiveModality={hasAnyActiveModality}
            testUrl={testUrl}
            setTestUrl={setTestUrl}
            testText={testText}
            setTestText={setTestText}
            testImageBase64={testImageBase64}
            testResult={testResult}
            testing={testing}
            onSampleImageUpload={handleSampleImageUpload}
            onToggleSource={(key) => {
              if (key === 'visual') {
                visualManualOverrideRef.current = true;
                setVisualAutoHint(null);
              }
              setDraft((prev) => ({
                ...prev,
                modalities: { ...prev.modalities, [key]: !prev.modalities[key] },
              }));
            }}
            onRunTest={handleRunTest}
          />
        )}
      </div>

      <RuleListPanel
        rules={rules}
        rememberedRevealCounts={rememberedRevealCounts}
        advancedMode={advancedMode}
        onToggle={handleToggle}
        onEdit={loadIntoDraft}
        onDelete={handleDelete}
      />
      {!onShowToast && (
        <DashboardToastStack toasts={localToast.toasts} onDismiss={localToast.dismissToast} />
      )}
    </>
  );
}
