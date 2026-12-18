import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { BuiltInRuleSettingKey } from '../../shared/builtin-rules';
import type { LocalePreference } from '../../shared/i18n/locales';
import { I18nProvider, useHasI18nProvider, useI18n } from '../../shared/i18n/react';
import {
  createConsentAcceptedPatch,
  hasAcceptedConsent,
  ISSUES_URL,
  REPO_URL,
  WEBSITE_URL,
} from '../../shared/legal';
import type { UiSnapshotResponse } from '../../shared/messages';
import { getVisionAvailability } from '../../shared/model-catalog';
import {
  addRuleAtomic,
  createNewRule,
  deleteRuleAtomic,
  findDuplicateRule,
  isRuleVisualAutoDisabled,
  saveSettings,
  toggleRuleAtomic,
  updateRuleAtomic,
  updateRuleModalitiesAtomic,
  updateRuleThresholdAtomic,
} from '../../shared/storage';
import {
  DEFAULT_GLOW_PRESETS,
  DEFAULT_RULE_THRESHOLD,
  DEFAULT_SETTINGS,
  isChannelModalityEnabled,
  type Rule,
  type RuleType,
} from '../../shared/types';
import { APP_VERSION } from '../../shared/version';
import {
  fetchUiSnapshot,
  openDashboardTab,
  requestClassifyKeywordsVisual,
} from '../shared/api';
import { BrandIcon } from '../shared/BrandIcon';
import { ConsentGate } from '../shared/ConsentGate';
import { UiIcon } from '../shared/Icons';
import { LanguageSelect } from '../shared/LanguageSelect';
import { useUiTheme } from '../shared/theme';
import { PopupBuiltInRules } from './components/PopupBuiltInRules';
import { PopupNewRuleForm } from './components/PopupNewRuleForm';
import { PopupRuleList } from './components/PopupRuleList';
import { PopupStatusBanner } from './components/PopupStatusBanner';
import {
  DEFAULT_MODALITIES,
  SOURCE_OPTIONS,
  type InlineEditDraft,
  type ModalityKey,
  type PopupTabKey,
} from './popup-formatters';

const POPUP_NAMESPACES = ['common', 'popup'] as const;

export function PopupApp(): React.JSX.Element {
  const hasProvider = useHasI18nProvider();
  const [snapshot, setSnapshot] = useState<UiSnapshotResponse | null>(null);
  const [localPref, setLocalPref] = useState<LocalePreference | undefined>(undefined);
  const lastServerLangRef = useRef<LocalePreference | undefined>(undefined);
  const lastLocalWriteAtRef = useRef(0);

  const handleLocalLanguageChange = useCallback((next: LocalePreference) => {
    lastLocalWriteAtRef.current = Date.now();
    lastServerLangRef.current = next;
    setLocalPref(next);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const data = await fetchUiSnapshot();
      setSnapshot(data);
      const serverLang = data.settings.language;
      if (
        serverLang !== lastServerLangRef.current &&
        Date.now() - lastLocalWriteAtRef.current > 2500
      ) {
        lastServerLangRef.current = serverLang;
        setLocalPref(serverLang);
      }
    } catch {
      // Extension background initializing
    }
  }, []);

  const effectivePref = localPref ?? snapshot?.settings.language;

  if (hasProvider) {
    return (
      <PopupAppInner
        snapshot={snapshot}
        setSnapshot={setSnapshot}
        refresh={refresh}
        onLanguageChange={handleLocalLanguageChange}
      />
    );
  }

  return (
    <I18nProvider
      namespaces={POPUP_NAMESPACES}
      preference={effectivePref}
      onPreferenceChange={handleLocalLanguageChange}
    >
      <PopupAppInner
        snapshot={snapshot}
        setSnapshot={setSnapshot}
        refresh={refresh}
        onLanguageChange={handleLocalLanguageChange}
      />
    </I18nProvider>
  );
}

interface PopupAppInnerProps {
  snapshot: UiSnapshotResponse | null;
  setSnapshot: React.Dispatch<React.SetStateAction<UiSnapshotResponse | null>>;
  refresh: () => Promise<void>;
  onLanguageChange: (next: LocalePreference) => void;
}

function PopupAppInner({
  snapshot,
  setSnapshot,
  refresh,
  onLanguageChange,
}: PopupAppInnerProps): React.JSX.Element {
  const { t } = useI18n();
  const { resolvedTheme, toggleTheme } = useUiTheme();
  const [acceptingConsent, setAcceptingConsent] = useState(false);
  const [activeTab, setActiveTab] = useState<PopupTabKey>('my-rules');
  const [quickType, setQuickType] = useState<RuleType>('filter');
  const [quickName, setQuickName] = useState('');
  const [quickKeywords, setQuickKeywords] = useState('');
  const [quickThreshold, setQuickThreshold] = useState(DEFAULT_RULE_THRESHOLD);
  const [quickModalities, setQuickModalities] = useState<Required<Rule['modalities']>>({
    ...DEFAULT_MODALITIES,
  });
  const [quickVisualHint, setQuickVisualHint] = useState<string | null>(null);
  const [quickVisualAutoDisabled, setQuickVisualAutoDisabled] = useState(false);
  const [quickDuplicateWarning, setQuickDuplicateWarning] = useState<string | null>(null);
  const quickVisualManualRef = useRef(false);
  const quickClassifySeqRef = useRef(0);
  const [quickColor, setQuickColor] = useState(DEFAULT_GLOW_PRESETS[0]);
  const [quickRememberRevealed, setQuickRememberRevealed] = useState(false);
  const [editDraft, setEditDraft] = useState<InlineEditDraft | null>(null);
  const [draftThresholds, setDraftThresholds] = useState<Record<string, number>>({});
  const draftThresholdsRef = useRef<Record<string, number>>({});
  const commitTimersRef = useRef<Map<string, number>>(new Map());
  const lastCommittedRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => {
      void refresh();
    }, 800);
    return () => {
      window.clearInterval(timer);
      for (const timerId of commitTimersRef.current.values()) {
        window.clearTimeout(timerId);
      }
      commitTimersRef.current.clear();
    };
  }, [refresh]);

  useEffect(() => {
    const keywords = quickKeywords
      .split(/[,\n;]+/)
      .map((k) => k.trim())
      .filter(Boolean);
    if (keywords.length === 0) {
      quickClassifySeqRef.current++;
      quickVisualManualRef.current = false;
      setQuickVisualHint(null);
      setQuickVisualAutoDisabled(false);
      setQuickModalities((prev) => (prev.visual ? prev : { ...prev, visual: true }));
      return;
    }
    if (quickVisualManualRef.current) return;

    const seq = ++quickClassifySeqRef.current;
    const timer = window.setTimeout(() => {
      void requestClassifyKeywordsVisual(keywords).then((res) => {
        if (seq !== quickClassifySeqRef.current || quickVisualManualRef.current) return;
        setQuickModalities((prev) =>
          prev.visual === res.anyVisual ? prev : { ...prev, visual: res.anyVisual }
        );
        if (!res.anyVisual) {
          setQuickVisualAutoDisabled(true);
          setQuickVisualHint(null);
        } else {
          setQuickVisualAutoDisabled(false);
          const nonVis = res.perKeyword.filter((p) => !p.visual).map((p) => p.keyword);
          const vis = res.perKeyword.filter((p) => p.visual).map((p) => p.keyword);
          if (nonVis.length > 0 && vis.length > 0) {
            setQuickVisualHint(
              t('visualHint.mixed', {
                vis: vis.slice(0, 2).join(', '),
                nonVis: nonVis.slice(0, 2).join(', '),
              })
            );
          } else {
            setQuickVisualHint(null);
          }
        }
      });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [quickKeywords, t]);

  const toggleMaster = async (enabled: boolean) => {
    await saveSettings({ masterEnabled: enabled });
    await refresh();
  };

  const toggleAdvancedMode = async (enabled: boolean) => {
    await saveSettings({ advancedMode: enabled });
    await refresh();
  };

  const toggleBuiltInRule = async (settingKey: BuiltInRuleSettingKey, enabled: boolean) => {
    await saveSettings({ [settingKey]: enabled });
    await refresh();
  };

  const toggleRule = async (ruleId: string, enabled: boolean) => {
    await toggleRuleAtomic(ruleId, enabled);
    await refresh();
  };

  const handleRuleModalityToggle = async (
    ruleId: string,
    key: ModalityKey,
    nextValue: boolean
  ) => {
    if (key === 'visual' && !visionAvailable) return;
    setSnapshot((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        rules: prev.rules.map((r) =>
          r.id === ruleId
            ? {
                ...r,
                modalities: {
                  text: key === 'text' ? nextValue : r.modalities.text,
                  channel:
                    key === 'channel' ? nextValue : isChannelModalityEnabled(r.modalities),
                  category:
                    key === 'category' ? nextValue : (r.modalities.category ?? true),
                  description:
                    key === 'description' ? nextValue : (r.modalities.description ?? true),
                  visual: key === 'visual' ? nextValue : r.modalities.visual,
                  captions: key === 'captions' ? nextValue : r.modalities.captions,
                },
                ...(key === 'visual' ? { visualAutoDisabled: false } : {}),
              }
            : r
        ),
      };
    });
    await updateRuleModalitiesAtomic(ruleId, { [key]: nextValue });
    await refresh();
  };

  const commitRuleThreshold = useCallback(
    async (ruleId: string, threshold: number) => {
      const pending = commitTimersRef.current.get(ruleId);
      if (pending !== undefined) {
        window.clearTimeout(pending);
        commitTimersRef.current.delete(ruleId);
      }
      if (!(ruleId in draftThresholdsRef.current)) {
        return;
      }
      const rounded = Math.round(threshold * 100) / 100;
      if (lastCommittedRef.current.get(ruleId) === rounded) {
        if (draftThresholdsRef.current[ruleId] === rounded) {
          const next = { ...draftThresholdsRef.current };
          delete next[ruleId];
          draftThresholdsRef.current = next;
          setDraftThresholds(next);
        }
        return;
      }
      lastCommittedRef.current.set(ruleId, rounded);
      await updateRuleThresholdAtomic(ruleId, rounded);
      await refresh();
      if (draftThresholdsRef.current[ruleId] === rounded) {
        const next = { ...draftThresholdsRef.current };
        delete next[ruleId];
        draftThresholdsRef.current = next;
        setDraftThresholds(next);
      }
    },
    [refresh]
  );

  const handleRuleThresholdInput = useCallback(
    (ruleId: string, threshold: number) => {
      const rounded = Math.round(threshold * 100) / 100;
      lastCommittedRef.current.delete(ruleId);
      const next = { ...draftThresholdsRef.current, [ruleId]: rounded };
      draftThresholdsRef.current = next;
      setDraftThresholds(next);
      const existing = commitTimersRef.current.get(ruleId);
      if (existing !== undefined) {
        window.clearTimeout(existing);
      }
      const timerId = window.setTimeout(() => {
        commitTimersRef.current.delete(ruleId);
        void commitRuleThreshold(ruleId, rounded);
      }, 180);
      commitTimersRef.current.set(ruleId, timerId);
    },
    [commitRuleThreshold]
  );

  const deleteRule = async (ruleId: string) => {
    const pending = commitTimersRef.current.get(ruleId);
    if (pending !== undefined) {
      window.clearTimeout(pending);
      commitTimersRef.current.delete(ruleId);
    }
    lastCommittedRef.current.delete(ruleId);
    setEditDraft((prev) => (prev?.id === ruleId ? null : prev));
    await deleteRuleAtomic(ruleId);
    await refresh();
  };

  const startEditingRule = (rule: Rule) => {
    const pending = commitTimersRef.current.get(rule.id);
    if (pending !== undefined) {
      window.clearTimeout(pending);
      commitTimersRef.current.delete(rule.id);
    }
    const effectiveThreshold = draftThresholdsRef.current[rule.id] ?? rule.threshold;
    setEditDraft({
      id: rule.id,
      type: rule.type,
      name: rule.name,
      keywordsText: rule.keywords.join(', '),
      threshold: effectiveThreshold,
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
      glowColor: rule.glowColor || DEFAULT_GLOW_PRESETS[0],
      surfaces: {
        feed: rule.surfaces.feed,
        sidebar: rule.surfaces.sidebar,
        shorts: rule.surfaces.shorts,
        watch: rule.type === 'highlighter' ? false : rule.surfaces.watch,
      },
    });
  };

  const cancelEditingRule = () => {
    setEditDraft(null);
  };

  const handleInlineEditSave = async (e: React.FormEvent, originalRule: Rule) => {
    e.preventDefault();
    if (!editDraft || editDraft.id !== originalRule.id) return;

    const keywords = editDraft.keywordsText
      .split(/[,\n;]+/)
      .map((k) => k.trim())
      .filter(Boolean);
    if (keywords.length === 0) return;

    const hasAnySource = SOURCE_OPTIONS.some(
      (s) => editDraft.modalities[s.key] && (s.key !== 'visual' || visionAvailable)
    );
    if (!hasAnySource) return;

    const autoName = keywords[0].charAt(0).toUpperCase() + keywords[0].slice(1);
    const resolvedName = editDraft.name.trim() || autoName;
    const roundedThreshold = Math.round(editDraft.threshold * 100) / 100;
    const resolvedSurfaces: Rule['surfaces'] =
      editDraft.type === 'highlighter'
        ? { ...editDraft.surfaces, watch: false }
        : { ...editDraft.surfaces };

    const pending = commitTimersRef.current.get(originalRule.id);
    if (pending !== undefined) {
      window.clearTimeout(pending);
      commitTimersRef.current.delete(originalRule.id);
    }
    if (originalRule.id in draftThresholdsRef.current) {
      const nextDrafts = { ...draftThresholdsRef.current };
      delete nextDrafts[originalRule.id];
      draftThresholdsRef.current = nextDrafts;
      setDraftThresholds(nextDrafts);
    }
    lastCommittedRef.current.set(originalRule.id, roundedThreshold);

    const updatedRule: Rule = {
      ...originalRule,
      name: resolvedName,
      type: editDraft.type,
      keywords,
      threshold: roundedThreshold,
      modalities: { ...editDraft.modalities },
      visualAutoDisabled:
        !editDraft.modalities.visual && editDraft.visualAutoDisabled ? true : false,
      ...(editDraft.type === 'filter' && editDraft.rememberRevealed
        ? { rememberRevealed: true }
        : { rememberRevealed: undefined }),
      glowColor: editDraft.glowColor,
      surfaces: resolvedSurfaces,
      updatedAt: Date.now(),
    };

    setSnapshot((prev) =>
      prev
        ? {
            ...prev,
            rules: prev.rules.map((r) => (r.id === updatedRule.id ? updatedRule : r)),
          }
        : prev
    );
    setEditDraft(null);
    await updateRuleAtomic(updatedRule);
    await refresh();
  };

  const prefillFromCurrentVideo = () => {
    const ctx = snapshot?.activeWatchContext;
    if (!ctx) return;
    const words = ctx.title
      .split(/\s+/)
      .filter((w) => w.length >= 4)
      .slice(0, 3)
      .join(', ');
    if (snapshot?.settings.advancedMode) {
      setQuickName(ctx.channelName || ctx.title.slice(0, 28));
    }
    setQuickKeywords(ctx.channelName ? `${ctx.channelName}, ${words}` : words);
  };

  const handleQuickAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const keywords = quickKeywords
      .split(/[,\n;]+/)
      .map((k) => k.trim())
      .filter(Boolean);
    if (keywords.length === 0) return;

    const duplicate = findDuplicateRule(snapshot?.rules ?? [], {
      type: quickType,
      keywords,
    });
    if (duplicate) {
      setQuickDuplicateWarning(
        t('duplicate.exists', {
          type: duplicate.type === 'filter' ? t('action.hide') : t('action.highlight'),
          name: duplicate.name,
        })
      );
      return;
    }
    setQuickDuplicateWarning(null);

    const label =
      (snapshot?.settings.advancedMode && quickName.trim()) ||
      keywords[0].charAt(0).toUpperCase() + keywords[0].slice(1);

    const resolvedModalities: Required<Rule['modalities']> = { ...quickModalities };
    if (!quickVisualManualRef.current) {
      const classified = await requestClassifyKeywordsVisual(keywords);
      resolvedModalities.visual = classified.anyVisual;
    }

    const hasAnyVisibleQuickSource = SOURCE_OPTIONS.some((s) => resolvedModalities[s.key]);
    if (!hasAnyVisibleQuickSource) return;

    const visualAutoDisabled = !quickVisualManualRef.current && !resolvedModalities.visual;
    const rule: Rule = createNewRule({
      name: label,
      type: quickType,
      keywords,
      threshold: quickThreshold,
      modalities: resolvedModalities,
      visualAutoDisabled,
      rememberRevealed: quickType === 'filter' && quickRememberRevealed,
      glowColor: quickColor,
    });
    await addRuleAtomic(rule);
    quickVisualManualRef.current = false;
    quickClassifySeqRef.current++;
    setQuickVisualHint(null);
    setQuickVisualAutoDisabled(false);
    setQuickName('');
    setQuickKeywords('');
    setQuickDuplicateWarning(null);
    setQuickThreshold(DEFAULT_RULE_THRESHOLD);
    setQuickModalities({ ...DEFAULT_MODALITIES });
    setQuickRememberRevealed(false);
    await refresh();
    setActiveTab('my-rules');
  };

  const handleAcceptConsent = async () => {
    setAcceptingConsent(true);
    try {
      await saveSettings(createConsentAcceptedPatch());
      await refresh();
    } finally {
      setAcceptingConsent(false);
    }
  };

  if (!snapshot) {
    return (
      <div className="popup-root">
        <div className="popup-body">
          <div className="card-soft muted" style={{ fontSize: 12, textAlign: 'center' }}>
            {t('app.loading')}
          </div>
        </div>
      </div>
    );
  }

  if (!hasAcceptedConsent(snapshot.settings)) {
    return (
      <ConsentGate
        variant="compact"
        buildMode={snapshot.modelStatus.buildMode}
        busy={acceptingConsent}
        onAgree={handleAcceptConsent}
        onOpenFullScreen={openDashboardTab}
        onLanguageChange={async (next) => {
          onLanguageChange(next);
          await refresh();
        }}
      />
    );
  }

  const pageStats = snapshot.pageStats ?? null;
  const modelStatus = snapshot.modelStatus;
  const settings = snapshot.settings ?? DEFAULT_SETTINGS;
  const masterEnabled = settings.masterEnabled;
  const advancedMode = settings.advancedMode;
  const visionState = getVisionAvailability(settings, modelStatus, t);
  const visionAvailable = visionState.available;
  const visionDisabledReason = visionState.disabledReason;
  const themeToggleLabel =
    resolvedTheme === 'dark' ? t('theme.toLight') : t('theme.toDark');

  return (
    <div className="popup-root">
      <div className="popup-top">
        <div className="popup-header">
          <div className="popup-brand">
            <a
              href={WEBSITE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="brand-icon-link"
              aria-label={t('header.visitWebsite')}
              title={t('header.visitWebsite')}
            >
              <BrandIcon
                size={22}
                masterEnabled={masterEnabled}
                aiEnabled={settings.aiEnabled}
                modelState={modelStatus.state}
              />
            </a>
            <span>{t('app.name')}</span>
            {advancedMode && modelStatus && (
              <span
                className={`badge ${
                  modelStatus.activeBackend === 'webgpu'
                    ? 'badge-success'
                    : modelStatus.activeBackend === 'wasm'
                      ? 'badge-highlight'
                      : 'badge-neutral'
                }`}
              >
                {modelStatus.activeBackend === 'webgpu'
                  ? t('header.backendWebgpu')
                  : modelStatus.activeBackend === 'wasm'
                    ? t('header.backendWasm')
                    : t('header.backendKeyword')}
              </span>
            )}
          </div>

          <div className="popup-header-actions">
            <label
              className="switch switch--power"
              title={masterEnabled ? t('header.pausePicalu') : t('header.turnOnPicalu')}
            >
              <input
                type="checkbox"
                aria-label={masterEnabled ? t('header.disablePicalu') : t('header.enablePicalu')}
                checked={masterEnabled}
                onChange={(e) => void toggleMaster(e.target.checked)}
              />
              <span className="switch-track">
                <span className="switch-thumb" aria-hidden="true">
                  <UiIcon name="power" size={11} />
                </span>
              </span>
            </label>
            <button type="button" className="btn btn-sm" onClick={openDashboardTab}>
              <UiIcon name="layout-dashboard" size={13} />
              <span>{t('header.dashboard')}</span>
            </button>
          </div>
        </div>

        <PopupStatusBanner
          masterEnabled={masterEnabled}
          advancedMode={advancedMode}
          modelStatus={modelStatus}
          pageStats={pageStats}
          onRefresh={refresh}
        />

        <div className="segmented popup-tabs" role="tablist" aria-label={t('tabs.aria')}>
          <button
            type="button"
            id="popup-tab-my-rules"
            role="tab"
            aria-selected={activeTab === 'my-rules'}
            aria-controls="popup-panel-my-rules"
            className={`segmented-btn popup-tab-btn ${
              activeTab === 'my-rules' ? 'segmented-btn--active' : ''
            }`}
            onClick={() => setActiveTab('my-rules')}
          >
            <UiIcon name="list-filter" size={12} />
            <span>{t('tabs.myRules')}</span>
            {snapshot.rules.length > 0 && (
              <span className="popup-tab-count">{snapshot.rules.length}</span>
            )}
          </button>
          <button
            type="button"
            id="popup-tab-new-rule"
            role="tab"
            aria-selected={activeTab === 'new-rule'}
            aria-controls="popup-panel-new-rule"
            className={`segmented-btn popup-tab-btn ${
              activeTab === 'new-rule' ? 'segmented-btn--active' : ''
            }`}
            onClick={() => setActiveTab('new-rule')}
          >
            <UiIcon name="plus" size={12} />
            <span>{t('tabs.newRule')}</span>
          </button>
          <button
            type="button"
            id="popup-tab-builtin"
            role="tab"
            aria-selected={activeTab === 'builtin'}
            aria-controls="popup-panel-builtin"
            className={`segmented-btn popup-tab-btn ${
              activeTab === 'builtin' ? 'segmented-btn--active' : ''
            }`}
            onClick={() => setActiveTab('builtin')}
          >
            <UiIcon name="shield-check" size={12} />
            <span>{t('tabs.builtin')}</span>
          </button>
        </div>
      </div>

      <div className="popup-body">
        {!masterEnabled && (
          <div className="card-soft muted" style={{ fontSize: 12, textAlign: 'center' }}>
            {t('pausedBanner')}
          </div>
        )}

        {activeTab === 'my-rules' && (
          <PopupRuleList
            rules={snapshot.rules}
            rememberedRevealCounts={snapshot.rememberedRevealCounts}
            advancedMode={advancedMode}
            visionAvailable={visionAvailable}
            visionDisabledReason={visionDisabledReason}
            editDraft={editDraft}
            setEditDraft={setEditDraft}
            draftThresholds={draftThresholds}
            onSwitchToNewRule={() => setActiveTab('new-rule')}
            onToggleRule={toggleRule}
            onStartEditingRule={startEditingRule}
            onCancelEditingRule={cancelEditingRule}
            onInlineEditSave={handleInlineEditSave}
            onDeleteRule={deleteRule}
            onThresholdInput={handleRuleThresholdInput}
            onThresholdCommit={commitRuleThreshold}
            onRuleModalityToggle={handleRuleModalityToggle}
          />
        )}

        {activeTab === 'new-rule' && (
          <PopupNewRuleForm
            rules={snapshot.rules}
            activeWatchContext={snapshot.activeWatchContext}
            advancedMode={advancedMode}
            visionAvailable={visionAvailable}
            visionDisabledReason={visionDisabledReason}
            quickType={quickType}
            setQuickType={setQuickType}
            quickName={quickName}
            setQuickName={setQuickName}
            quickKeywords={quickKeywords}
            setQuickKeywords={setQuickKeywords}
            quickThreshold={quickThreshold}
            setQuickThreshold={setQuickThreshold}
            quickModalities={quickModalities}
            onToggleQuickModality={(key, nextVal) => {
              if (key === 'visual') {
                quickVisualManualRef.current = true;
                setQuickVisualHint(null);
                setQuickVisualAutoDisabled(false);
              }
              setQuickModalities((prev) => ({ ...prev, [key]: nextVal }));
            }}
            quickVisualHint={quickVisualHint}
            quickVisualAutoDisabled={quickVisualAutoDisabled}
            quickColor={quickColor}
            setQuickColor={setQuickColor}
            quickRememberRevealed={quickRememberRevealed}
            setQuickRememberRevealed={setQuickRememberRevealed}
            quickDuplicateWarning={quickDuplicateWarning}
            clearQuickDuplicateWarning={() => setQuickDuplicateWarning(null)}
            onPrefillFromCurrentVideo={prefillFromCurrentVideo}
            onSubmit={handleQuickAdd}
          />
        )}

        {activeTab === 'builtin' && (
          <PopupBuiltInRules
            settings={settings}
            visionActive={visionAvailable}
            onToggleBuiltInRule={toggleBuiltInRule}
          />
        )}
      </div>

      <div className="popup-footer">
        <label className="popup-footer-toggle">
          <span className="switch switch--sm">
            <input
              type="checkbox"
              checked={advancedMode}
              onChange={(e) => void toggleAdvancedMode(e.target.checked)}
            />
            <span className="switch-track" />
          </span>
          <span>{t('footer.advancedMode')}</span>
        </label>
        <div className="popup-footer-meta">
          <LanguageSelect
            compact
            placement="up"
            className="lang-select--popup"
            onChanged={async (next) => {
              onLanguageChange(next);
              await refresh();
            }}
          />
          <a
            href={REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-sm btn-ghost btn-icon"
            title={t('footer.githubTitle')}
            aria-label={t('footer.githubTitle')}
          >
            <UiIcon name="github" size={14} />
          </a>
          <a
            href={ISSUES_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-sm btn-ghost btn-icon"
            title={t('footer.issuesTitle')}
            aria-label={t('footer.issuesTitle')}
          >
            <UiIcon name="bug" size={14} />
          </a>
          <button
            type="button"
            className="btn btn-sm btn-ghost btn-icon"
            onClick={toggleTheme}
            title={themeToggleLabel}
            aria-label={themeToggleLabel}
          >
            <UiIcon name={resolvedTheme === 'dark' ? 'sun' : 'moon'} size={14} />
          </button>
          <span className="muted" style={{ fontSize: 11 }}>
            v{APP_VERSION}
          </span>
        </div>
      </div>
    </div>
  );
}
