import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { TranslateFn } from '../../shared/i18n/interpolate';
import type { LocalePreference } from '../../shared/i18n/locales';
import { I18nProvider, useHasI18nProvider, useI18n } from '../../shared/i18n/react';
import {
  BUILT_IN_RULES,
  countEnabledBuiltInRules,
  getLocalizedBuiltInRules,
  isBuiltInRuleEnabled,
  type BuiltInRuleSettingKey,
} from '../../shared/builtin-rules';
import {
  createConsentAcceptedPatch,
  hasAcceptedConsent,
  ISSUES_URL,
  REPO_URL,
  WEBSITE_URL,
} from '../../shared/legal';
import type { UiSnapshotResponse } from '../../shared/messages';
import { getVisionAvailability } from '../../shared/model-catalog';
import { APP_VERSION } from '../../shared/version';
import {
  addRuleAtomic,
  createNewRule,
  deleteRuleAtomic,
  findDuplicateRule,
  findOppositeTypeKeywordConflict,
  formatConflictKeywords,
  isRuleVisualAutoDisabled,
  parseRuleKeywordsInput,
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
  getSensitivityPresetKey,
  isChannelModalityEnabled,
  SENSITIVITY_PRESETS,
  type Rule,
  type RuleType,
} from '../../shared/types';
import {
  fetchUiSnapshot,
  openDashboardTab,
  openYouTubeTab,
  requestCancelModelDownload,
  requestClassifyKeywordsVisual,
  requestPauseModelDownload,
  requestResumeModelDownload,
} from '../shared/api';
import { BrandIcon } from '../shared/BrandIcon';
import { ConsentGate } from '../shared/ConsentGate';
import { UiIcon, type UiIconName } from '../shared/Icons';
import { LanguageSelect } from '../shared/LanguageSelect';
import { useUiTheme } from '../shared/theme';

function formatCompactBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatCompactSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '—';
  if (bytesPerSec < 1024 * 1024) return `${Math.max(1, Math.round(bytesPerSec / 1024))} KB/s`;
  return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
}

function formatCompactEta(
  sec: number | null | undefined,
  t: TranslateFn
): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return t('eta.calculating');
  if (sec <= 1) return t('eta.almostDone');
  if (sec < 60) return t('eta.secondsLeft', { secs: Math.round(sec) });
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return rem > 0
    ? t('eta.minutesSecondsLeft', { mins, secs: rem })
    : t('eta.minutesLeft', { mins });
}

function formatPageTypeLabel(pageType: string, t: TranslateFn): string {
  switch (pageType) {
    case 'home':
    case 'search':
    case 'subscriptions':
    case 'watch':
    case 'shorts':
    case 'channel':
    case 'explore':
    case 'live':
    case 'playlist':
      return t(`pageType.${pageType}`);
    default:
      return t('pageType.other');
  }
}

type ModalityKey = keyof Rule['modalities'];

const DEFAULT_MODALITIES: Required<Rule['modalities']> = {
  text: true,
  channel: true,
  category: true,
  description: true,
  visual: true,
  captions: true,
};

const SOURCE_OPTIONS: ReadonlyArray<{
  key: ModalityKey;
  labelKey: string;
  titleKey: string;
  icon: UiIconName;
}> = [
  { key: 'text', labelKey: 'source.title.label', titleKey: 'source.title.title', icon: 'type' },
  { key: 'channel', labelKey: 'source.channel.label', titleKey: 'source.channel.title', icon: 'user' },
  { key: 'category', labelKey: 'source.category.label', titleKey: 'source.category.title', icon: 'tag' },
  {
    key: 'description',
    labelKey: 'source.description.label',
    titleKey: 'source.description.title',
    icon: 'file-text',
  },
  { key: 'visual', labelKey: 'source.visual.label', titleKey: 'source.visual.title', icon: 'image' },
  { key: 'captions', labelKey: 'source.captions.label', titleKey: 'source.captions.title', icon: 'captions' },
];

const SENSITIVITY_ICONS: Record<(typeof SENSITIVITY_PRESETS)[number]['key'], UiIconName> = {
  strict: 'target',
  balanced: 'sliders',
  broad: 'radio',
};

const SURFACE_OPTIONS: ReadonlyArray<{
  key: keyof Rule['surfaces'];
  labelKey: string;
  filterOnly?: boolean;
}> = [
  { key: 'feed', labelKey: 'surface.feed' },
  { key: 'sidebar', labelKey: 'surface.sidebar' },
  { key: 'shorts', labelKey: 'surface.shorts' },
  { key: 'watch', labelKey: 'surface.watchPlayback', filterOnly: true },
];

interface InlineEditDraft {
  id: string;
  type: RuleType;
  name: string;
  keywordsText: string;
  threshold: number;
  modalities: Required<Rule['modalities']>;
  visualAutoDisabled: boolean;
  glowColor: string;
  surfaces: Rule['surfaces'];
}

interface GlowColorPickerProps {
  color: string;
  ariaLabelPrefix: string;
  onChange: (hex: string) => void;
}

function GlowColorPicker({
  color,
  ariaLabelPrefix,
  onChange,
}: GlowColorPickerProps): React.JSX.Element {
  const { t } = useI18n();
  const isCustom = !DEFAULT_GLOW_PRESETS.some((p) => p.toLowerCase() === color.toLowerCase());
  return (
    <div className="swatch-row">
      <span className="muted" style={{ fontSize: 11 }}>
        {t('glow.label')}
      </span>
      {DEFAULT_GLOW_PRESETS.map((hex) => (
        <button
          key={hex}
          type="button"
          className={`swatch-btn ${color.toLowerCase() === hex.toLowerCase() ? 'swatch-btn--active' : ''}`}
          style={{ background: hex, width: 20, height: 20 }}
          onClick={() => onChange(hex)}
          aria-label={t('glow.aria', { prefix: ariaLabelPrefix, hex })}
        >
          <UiIcon name="check" size={11} className="swatch-check" />
        </button>
      ))}
      <label
        className={`color-picker-swatch color-picker-swatch--sm ${
          isCustom ? 'color-picker-swatch--active' : ''
        }`}
        style={isCustom ? { background: color } : undefined}
        title={t('glow.customTitle')}
      >
        <UiIcon name={isCustom ? 'check' : 'plus'} size={11} className="swatch-picker-icon" />
        <input
          type="color"
          value={color}
          onChange={(e) => onChange(e.target.value)}
          aria-label={t('glow.customAria', { prefix: ariaLabelPrefix })}
        />
      </label>
    </div>
  );
}

interface SourcePickerProps {
  modalities: Rule['modalities'];
  compact?: boolean;
  ariaLabelPrefix: string;
  hint?: string | null;
  visionAvailable?: boolean;
  visionDisabledReason?: string | null;
  onToggle: (key: ModalityKey, nextValue: boolean) => void;
}

function SourcePicker({
  modalities,
  compact = false,
  ariaLabelPrefix,
  hint,
  visionAvailable = true,
  visionDisabledReason = null,
  onToggle,
}: SourcePickerProps): React.JSX.Element {
  const { t } = useI18n();
  const visibleSources = SOURCE_OPTIONS;
  const isEnabled = (key: ModalityKey): boolean => {
    if (key === 'channel') return isChannelModalityEnabled(modalities);
    if (key === 'description' || key === 'category') return modalities[key] !== false;
    return Boolean(modalities[key]);
  };
  const isEffectiveActive = (key: ModalityKey): boolean =>
    isEnabled(key) && (key !== 'visual' || visionAvailable);
  const activeCount = visibleSources.filter((s) => isEffectiveActive(s.key)).length;

  return (
    <div className="source-picker">
      {!compact && (
        <div className="source-picker-header">
          <span>{t('sources.header')}</span>
          <span>
            {activeCount === 0
              ? t('sources.selectAtLeastOne')
              : t('sources.activeCount', { active: activeCount, total: visibleSources.length })}
          </span>
        </div>
      )}
      <div
        className="source-chips"
        role="group"
        aria-label={t('sources.aria', { prefix: ariaLabelPrefix })}
      >
        {visibleSources.map((src) => {
          const active = isEnabled(src.key);
          const isDisabled = src.key === 'visual' && !visionAvailable;
          const effectiveActive = !isDisabled && active;
          const srcTitle = t(src.titleKey);
          const tooltipText = isDisabled
            ? (visionDisabledReason ?? t('vision.disabled.textOnly'))
            : t('sources.tooltipState', {
                title: srcTitle,
                state: active ? t('action.on') : t('action.off'),
              });
          return (
            <span
              key={src.key}
              className={`source-chip-slot${isDisabled ? ' source-chip-slot--disabled' : ''}`}
              data-tooltip={isDisabled ? tooltipText : undefined}
            >
              <button
                type="button"
                disabled={isDisabled}
                aria-disabled={isDisabled || undefined}
                className={`source-chip ${effectiveActive ? 'source-chip--active' : ''} ${
                  isDisabled ? 'source-chip--disabled' : ''
                }`}
                aria-pressed={effectiveActive}
                title={tooltipText}
                onClick={() => {
                  if (!isDisabled) onToggle(src.key, !active);
                }}
              >
                <UiIcon name={src.icon} size={11} />
                <span>{t(src.labelKey)}</span>
              </button>
            </span>
          );
        })}
      </div>
      {hint && <div className="source-picker-hint">{hint}</div>}
    </div>
  );
}

const SLIDER_MIN = 0.35;
const SLIDER_MAX = 0.98;
const SLIDER_STEP = 0.01;

interface ThresholdPickerProps {
  threshold: number;
  advancedMode: boolean;
  compact?: boolean;
  ariaLabelPrefix: string;
  onChange: (value: number) => void;
  onCommit?: (value: number) => void;
}

function ThresholdPicker({
  threshold,
  advancedMode,
  compact = false,
  ariaLabelPrefix,
  onChange,
  onCommit,
}: ThresholdPickerProps): React.JSX.Element {
  const { t } = useI18n();
  const activePresetKey = getSensitivityPresetKey(threshold);
  const clampedSliderVal = Math.max(SLIDER_MIN, Math.min(SLIDER_MAX, threshold));
  const pct = Math.round(threshold * 100);

  if (!advancedMode) {
    return (
      <div className="threshold-picker">
        {!compact && (
          <div className="threshold-picker-header">
            <span>{t('threshold.sensitivity')}</span>
            <span>{t(`sensitivity.${activePresetKey}.hint`)}</span>
          </div>
        )}
        <div
          className={`segmented ${compact ? 'segmented--sm' : ''}`}
          role="group"
          aria-label={t('threshold.aria', { prefix: ariaLabelPrefix })}
        >
          {SENSITIVITY_PRESETS.map((preset) => {
            const active = activePresetKey === preset.key;
            const presetLabel = t(`sensitivity.${preset.key}.label`);
            const presetHint = t(`sensitivity.${preset.key}.hint`);
            return (
              <button
                key={preset.key}
                type="button"
                className={`segmented-btn ${active ? 'segmented-btn--active' : ''}`}
                aria-pressed={active}
                title={t('threshold.presetTitle', {
                  label: presetLabel,
                  pct: Math.round(preset.value * 100),
                  hint: presetHint,
                })}
                onClick={() => {
                  onChange(preset.value);
                  onCommit?.(preset.value);
                }}
              >
                <UiIcon name={SENSITIVITY_ICONS[preset.key]} size={compact ? 11 : 12} />
                <span>{presetLabel}</span>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className="threshold-picker">
      <div className="threshold-slider-row">
        <span className="muted" style={{ fontSize: 11, flexShrink: 0 }}>
          {compact ? t('threshold.compactLabel') : t('threshold.fullLabel')}
        </span>
        <input
          type="range"
          className="threshold-slider"
          min={SLIDER_MIN}
          max={SLIDER_MAX}
          step={SLIDER_STEP}
          value={clampedSliderVal}
          aria-label={t('threshold.sliderAria', { prefix: ariaLabelPrefix })}
          onChange={(e) => {
            const next = parseFloat(e.target.value);
            if (Number.isFinite(next)) {
              onChange(next);
            }
          }}
          onPointerUp={(e) => {
            const next = parseFloat((e.target as HTMLInputElement).value);
            if (Number.isFinite(next)) {
              onCommit?.(next);
            }
          }}
          onMouseUp={(e) => {
            const next = parseFloat((e.target as HTMLInputElement).value);
            if (Number.isFinite(next)) {
              onCommit?.(next);
            }
          }}
          onTouchEnd={(e) => {
            const next = parseFloat((e.target as HTMLInputElement).value);
            if (Number.isFinite(next)) {
              onCommit?.(next);
            }
          }}
          onKeyUp={(e) => {
            const next = parseFloat((e.target as HTMLInputElement).value);
            if (Number.isFinite(next)) {
              onCommit?.(next);
            }
          }}
          onBlur={(e) => {
            const next = parseFloat(e.target.value);
            if (Number.isFinite(next)) {
              onCommit?.(next);
            }
          }}
        />
        <span className="threshold-value">{pct}%</span>
      </div>
    </div>
  );
}

type PopupTabKey = 'my-rules' | 'new-rule' | 'builtin';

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
      for (const t of commitTimersRef.current.values()) {
        window.clearTimeout(t);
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
      const t = window.setTimeout(() => {
        commitTimersRef.current.delete(ruleId);
        void commitRuleThreshold(ruleId, rounded);
      }, 180);
      commitTimersRef.current.set(ruleId, t);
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
  const enabledBuiltInCount = countEnabledBuiltInRules(settings);
  const visionState = snapshot
    ? getVisionAvailability(settings, modelStatus, t)
    : { available: true, disabledReason: null };
  const visionAvailable = visionState.available;
  const visionDisabledReason = visionState.disabledReason;
  const visionActive = visionAvailable;
  const localizedBuiltInRules = getLocalizedBuiltInRules(t);
  const quickPrecedenceConflict = findOppositeTypeKeywordConflict(snapshot.rules, {
    type: quickType,
    keywords: parseRuleKeywordsInput(quickKeywords),
    enabled: true,
  });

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

        {masterEnabled && modelStatus?.state === 'not_downloaded' && (
          <div className="banner banner-soft popup-setup-banner">
            <span>{t('setupBanner.text')}</span>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={openDashboardTab}
            >
              <UiIcon name="sparkles" size={13} />
              <span>{t('setupBanner.cta')}</span>
            </button>
          </div>
        )}

        {(modelStatus?.state === 'downloading' ||
          modelStatus?.state === 'paused' ||
          modelStatus?.state === 'loading' ||
          modelStatus?.state === 'deleting') && (
          <div
            className={`banner ${
              modelStatus.state === 'paused' ? 'banner-warn' : 'banner-soft'
            } popup-download-banner`}
          >
            <div className="popup-download-header">
              <span>
                {modelStatus.state === 'deleting'
                  ? t('download.deleting', { pct: modelStatus.downloadProgress })
                  : modelStatus.state === 'paused'
                    ? t('download.paused', { pct: modelStatus.downloadProgress })
                    : modelStatus.state === 'downloading'
                      ? t('download.downloading', { pct: modelStatus.downloadProgress })
                      : t('download.loading', { pct: modelStatus.downloadProgress })}
              </span>
            </div>
            {modelStatus.downloadDetails && modelStatus.state !== 'deleting' && (() => {
              const loadingPhase = modelStatus.downloadDetails.phase ?? modelStatus.loadPhase;
              const loadingLabel =
                loadingPhase === 'initializing_vision'
                  ? t('download.phaseVision')
                  : loadingPhase === 'warming_up'
                    ? t('download.phaseWarmup')
                    : t('download.phaseText');
              return (
                <div className="popup-download-meta">
                  {formatCompactBytes(modelStatus.downloadDetails.loadedBytes)} /{' '}
                  {formatCompactBytes(modelStatus.downloadDetails.totalBytes)}
                  {modelStatus.state === 'downloading'
                    ? ` · ${formatCompactSpeed(modelStatus.downloadDetails.speedBytesPerSec)} · ${formatCompactEta(modelStatus.downloadDetails.etaSeconds, t)}`
                    : modelStatus.state === 'paused'
                      ? ` · ${t('download.filesCount', {
                          completed: modelStatus.downloadDetails.completedFiles,
                          total: modelStatus.downloadDetails.totalFiles,
                        })}`
                      : ` · ${loadingLabel}`}
                </div>
              );
            })()}
            {!modelStatus.downloadDetails && modelStatus.state === 'loading' && (
              <div className="popup-download-meta">
                {modelStatus.downloadFile || t('download.loadingCache')}
              </div>
            )}
            <div className="progress-bar">
              <div
                className={`progress-bar-fill ${
                  modelStatus.state === 'paused'
                    ? 'progress-bar-fill--paused'
                    : modelStatus.state === 'loading'
                      ? 'progress-bar-fill--loading'
                      : ''
                }`}
                style={{
                  width: `${Math.max(4, modelStatus.downloadProgress)}%`,
                  background: modelStatus.state === 'deleting' ? 'var(--hide)' : undefined,
                }}
              />
            </div>
            {masterEnabled &&
              (modelStatus.state === 'loading' || modelStatus.state === 'downloading') && (
                <div className="muted" style={{ fontSize: 11 }}>
                  {t('download.checksPauseNote')}
                </div>
              )}
            {modelStatus.state !== 'deleting' && (
              <div className="popup-download-actions">
                {modelStatus.state === 'downloading' &&
                  modelStatus.downloadDetails?.canPause !== false && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        void requestPauseModelDownload().then(() => refresh())
                      }
                    >
                      <UiIcon name="pause" size={12} />
                      <span>{t('action.pause')}</span>
                    </button>
                  )}
                {modelStatus.state === 'paused' && (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() =>
                      void requestResumeModelDownload(
                        modelStatus.downloadDetails?.packId ?? modelStatus.modelPack
                      ).then(() => refresh())
                    }
                  >
                    <UiIcon name="play" size={12} />
                    <span>{t('action.resume')}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-sm btn-hide"
                  onClick={() =>
                    void requestCancelModelDownload().then(() => refresh())
                  }
                >
                  <UiIcon name="x" size={12} />
                  <span>{t('action.cancel')}</span>
                </button>
              </div>
            )}
          </div>
        )}

        {pageStats ? (
          <div className="popup-stats-section">
            <div className="popup-stats-header">
              <span className="field-label">{t('stats.thisPage')}</span>
              <span className="badge badge-neutral" style={{ fontSize: 10, padding: '1px 7px' }}>
                {formatPageTypeLabel(pageStats.pageType, t)}
              </span>
            </div>
            <div className={`stats-grid ${advancedMode ? 'stats-grid--4' : ''}`}>
              <div className="stat-tile">
                <div className="stat-value" style={{ color: 'var(--hide)' }}>
                  {pageStats.videosBlocked}
                </div>
                <div className="stat-label">{t('stats.hidden')}</div>
              </div>
              <div className="stat-tile">
                <div className="stat-value" style={{ color: 'var(--accent)' }}>
                  {pageStats.videosHighlighted}
                </div>
                <div className="stat-label">{t('stats.highlighted')}</div>
              </div>
              <div className="stat-tile">
                <div className="stat-value">{pageStats.videosScanned}</div>
                <div className="stat-label">{t('stats.checked')}</div>
              </div>
              {advancedMode && (
                <div className="stat-tile">
                  <div className="stat-value">{pageStats.avgInferenceMs}ms</div>
                  <div className="stat-label">{t('stats.latency')}</div>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="card-soft popup-open-yt">
            <span className="muted" style={{ fontSize: 12 }}>
              {t('stats.openYtHint')}
            </span>
            <button type="button" className="btn btn-sm btn-primary" onClick={openYouTubeTab}>
              <UiIcon name="youtube" size={14} />
              <span>{t('stats.openYtBtn')}</span>
            </button>
          </div>
        )}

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
          <div
            id="popup-panel-my-rules"
            role="tabpanel"
            aria-labelledby="popup-tab-my-rules"
            className="popup-tab-panel"
          >
            <div className="popup-section-header">
              <span className="field-label">
                {snapshot.rules.length > 0
                  ? t('myRules.headingCount', { count: snapshot.rules.length })
                  : t('myRules.heading')}
              </span>
              {snapshot.rules.length > 0 && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  style={{ padding: '2px 6px', fontSize: 11 }}
                  onClick={openDashboardTab}
                >
                  <UiIcon name="pencil" size={11} />
                  <span>{t('myRules.editAll')}</span>
                </button>
              )}
            </div>

            {snapshot.rules.length === 0 ? (
              <div className="card-soft muted popup-empty-state">
                <span>{t('myRules.empty')}</span>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => setActiveTab('new-rule')}
                >
                  <UiIcon name="plus" size={13} />
                  <span>{t('myRules.createFirst')}</span>
                </button>
              </div>
            ) : (
              <div className={`rule-list ${editDraft ? 'rule-list--editing' : ''}`}>
                {snapshot.rules.map((rule) => {
                  const isEditing = editDraft?.id === rule.id;
                  if (isEditing && editDraft) {
                    const parsedEditKeywords = editDraft.keywordsText
                      .split(/[,\n;]+/)
                      .map((k) => k.trim())
                      .filter(Boolean);
                    const canSaveEdit =
                      parsedEditKeywords.length > 0 &&
                      SOURCE_OPTIONS.some(
                        (s) => editDraft.modalities[s.key] && (s.key !== 'visual' || visionAvailable)
                      );
                    const visibleSurfaces = SURFACE_OPTIONS.filter(
                      (s) => !s.filterOnly || editDraft.type === 'filter'
                    );
                    const editPrecedenceConflict = findOppositeTypeKeywordConflict(
                      snapshot.rules,
                      {
                        id: rule.id,
                        type: editDraft.type,
                        keywords: parsedEditKeywords,
                        enabled: rule.enabled,
                      }
                    );

                    return (
                      <form
                        key={rule.id}
                        className="rule-row rule-row--stack rule-row--editing"
                        aria-label={t('edit.formAria', { name: rule.name })}
                        onSubmit={(e) => void handleInlineEditSave(e, rule)}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') {
                            e.preventDefault();
                            cancelEditingRule();
                          }
                        }}
                      >
                        <div className="rule-edit-header">
                          <span className="rule-edit-heading">
                            <UiIcon name="pencil" size={12} />
                            <span>{t('edit.heading')}</span>
                          </span>
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon"
                            onClick={cancelEditingRule}
                            title={t('edit.cancelTitle')}
                            aria-label={t('edit.cancelAria', { name: rule.name })}
                          >
                            <UiIcon name="x" size={13} />
                          </button>
                        </div>

                        <div className="segmented segmented--sm">
                          <button
                            type="button"
                            className={`segmented-btn ${editDraft.type === 'filter' ? 'segmented-btn--hide' : ''}`}
                            aria-pressed={editDraft.type === 'filter'}
                            onClick={() =>
                              setEditDraft((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      type: 'filter',
                                      surfaces: {
                                        ...prev.surfaces,
                                        watch:
                                          prev.type === 'highlighter' ? true : prev.surfaces.watch,
                                      },
                                    }
                                  : prev
                              )
                            }
                          >
                            <UiIcon name="eye-off" size={12} />
                            <span>{t('action.hide')}</span>
                          </button>
                          <button
                            type="button"
                            className={`segmented-btn ${
                              editDraft.type === 'highlighter' ? 'segmented-btn--highlight' : ''
                            }`}
                            aria-pressed={editDraft.type === 'highlighter'}
                            onClick={() =>
                              setEditDraft((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      type: 'highlighter',
                                      surfaces: { ...prev.surfaces, watch: false },
                                    }
                                  : prev
                              )
                            }
                          >
                            <UiIcon name="sparkles" size={12} />
                            <span>{t('action.highlight')}</span>
                          </button>
                        </div>

                        <input
                          className="input input--sm"
                          placeholder={t('edit.labelPlaceholder')}
                          aria-label={t('edit.labelAria', { name: rule.name })}
                          value={editDraft.name}
                          onChange={(e) =>
                            setEditDraft((prev) => (prev ? { ...prev, name: e.target.value } : prev))
                          }
                        />

                        <input
                          className="input input--sm"
                          placeholder={t('edit.keywordsPlaceholder')}
                          aria-label={t('edit.keywordsAria', { name: rule.name })}
                          value={editDraft.keywordsText}
                          onChange={(e) =>
                            setEditDraft((prev) =>
                              prev ? { ...prev, keywordsText: e.target.value } : prev
                            )
                          }
                          required
                        />

                        <ThresholdPicker
                          compact
                          threshold={editDraft.threshold}
                          advancedMode={advancedMode}
                          ariaLabelPrefix={t('edit.ariaPrefix', { name: rule.name })}
                          onChange={(val) =>
                            setEditDraft((prev) => (prev ? { ...prev, threshold: val } : prev))
                          }
                        />

                        <SourcePicker
                          compact
                          modalities={editDraft.modalities}
                          ariaLabelPrefix={t('edit.ariaPrefix', { name: rule.name })}
                          visionAvailable={visionAvailable}
                          visionDisabledReason={visionDisabledReason}
                          onToggle={(key, nextVal) =>
                            setEditDraft((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    modalities: { ...prev.modalities, [key]: nextVal },
                                    ...(key === 'visual' ? { visualAutoDisabled: false } : {}),
                                  }
                                : prev
                            )
                          }
                        />

                        {!editDraft.modalities.visual && editDraft.visualAutoDisabled && (
                          <div className="banner banner-soft rule-visual-auto-banner" role="status">
                            <UiIcon name="image" size={12} />
                            <span>{t('rule.visualAutoDisabled')}</span>
                          </div>
                        )}

                        {editDraft.type === 'highlighter' && (
                          <GlowColorPicker
                            color={editDraft.glowColor}
                            ariaLabelPrefix={t('edit.ariaPrefix', { name: rule.name })}
                            onChange={(hex) =>
                              setEditDraft((prev) => (prev ? { ...prev, glowColor: hex } : prev))
                            }
                          />
                        )}

                        {advancedMode && (
                          <div className="rule-edit-surfaces">
                            <span className="muted" style={{ fontSize: 11 }}>
                              {t('edit.surfaces')}
                            </span>
                            <div
                              className="rule-edit-surface-grid"
                              role="group"
                              aria-label={t('edit.surfacesAria', { name: rule.name })}
                            >
                              {visibleSurfaces.map((surf) => {
                                const active = Boolean(editDraft.surfaces[surf.key]);
                                return (
                                  <button
                                    key={surf.key}
                                    type="button"
                                    className={`source-chip ${active ? 'source-chip--active' : ''}`}
                                    aria-pressed={active}
                                    onClick={() =>
                                      setEditDraft((prev) =>
                                        prev
                                          ? {
                                              ...prev,
                                              surfaces: { ...prev.surfaces, [surf.key]: !active },
                                            }
                                          : prev
                                      )
                                    }
                                  >
                                    <UiIcon name={active ? 'check' : 'plus'} size={10} />
                                    <span>{t(surf.labelKey)}</span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        {editPrecedenceConflict && (
                          <div className="banner banner-warn rule-conflict-banner" role="status">
                            <UiIcon name="alert-triangle" size={12} />
                            <span>
                              {t('rule.conflict.hidePrecedence', {
                                keywords: formatConflictKeywords(
                                  editPrecedenceConflict.sharedKeywords
                                ),
                              })}
                            </span>
                          </div>
                        )}

                        <div className="rule-edit-actions">
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            onClick={cancelEditingRule}
                          >
                            <UiIcon name="x" size={12} />
                            <span>{t('action.cancel')}</span>
                          </button>
                          <button
                            type="submit"
                            className={`btn btn-sm ${editDraft.type === 'filter' ? 'btn-hide' : 'btn-primary'}`}
                            disabled={!canSaveEdit}
                          >
                            <UiIcon name="check" size={12} />
                            <span>{t('action.saveChanges')}</span>
                          </button>
                        </div>
                      </form>
                    );
                  }

                  const effectiveThreshold = draftThresholds[rule.id] ?? rule.threshold;
                  const precedenceConflict = findOppositeTypeKeywordConflict(snapshot.rules, rule);
                  const visualAutoDisabled = isRuleVisualAutoDisabled(rule);
                  return (
                    <div key={rule.id} className="rule-row rule-row--stack">
                      <div className="rule-row-top">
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
                            <span
                              style={{
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {rule.name}
                            </span>
                          </div>
                          <div className="rule-row-keywords">{rule.keywords.join(', ')}</div>
                        </div>

                        <div className="rule-row-inline-controls">
                          <label className="switch">
                            <input
                              type="checkbox"
                              checked={rule.enabled}
                              onChange={(e) => void toggleRule(rule.id, e.target.checked)}
                            />
                            <span className="switch-track" />
                          </label>
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon"
                            onClick={() => startEditingRule(rule)}
                            title={t('rule.editTitle')}
                            aria-label={t('rule.editAria', { name: rule.name })}
                          >
                            <UiIcon name="pencil" size={13} />
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon"
                            onClick={() => void deleteRule(rule.id)}
                            title={t('action.remove')}
                            aria-label={t('rule.removeAria', { name: rule.name })}
                          >
                            <UiIcon name="trash" size={13} />
                          </button>
                        </div>
                      </div>

                      {precedenceConflict && (
                        <div className="banner banner-warn rule-conflict-banner" role="status">
                          <UiIcon name="alert-triangle" size={12} />
                          <span>
                            {t('rule.conflict.hidePrecedence', {
                              keywords: formatConflictKeywords(precedenceConflict.sharedKeywords),
                            })}
                          </span>
                        </div>
                      )}

                      {visualAutoDisabled && (
                        <div className="banner banner-soft rule-visual-auto-banner" role="status">
                          <UiIcon name="image" size={12} />
                          <span>{t('rule.visualAutoDisabled')}</span>
                        </div>
                      )}

                      <div className="rule-row-threshold">
                        <ThresholdPicker
                          compact
                          threshold={effectiveThreshold}
                          advancedMode={advancedMode}
                          ariaLabelPrefix={rule.name}
                          onChange={(val) => handleRuleThresholdInput(rule.id, val)}
                          onCommit={(val) => void commitRuleThreshold(rule.id, val)}
                        />
                        <SourcePicker
                          compact
                          modalities={rule.modalities}
                          ariaLabelPrefix={rule.name}
                          visionAvailable={visionAvailable}
                          visionDisabledReason={visionDisabledReason}
                          onToggle={(key, nextVal) =>
                            void handleRuleModalityToggle(rule.id, key, nextVal)
                          }
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {activeTab === 'new-rule' && (
          <div
            id="popup-panel-new-rule"
            role="tabpanel"
            aria-labelledby="popup-tab-new-rule"
            className="popup-tab-panel popup-tab-panel--fill"
          >
            <form
              className="card popup-new-rule-form"
              onSubmit={(e) => void handleQuickAdd(e)}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <strong style={{ fontSize: 13 }}>{t('newRule.heading')}</strong>
                {snapshot?.activeWatchContext && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    style={{ padding: '2px 7px', fontSize: 11 }}
                    onClick={prefillFromCurrentVideo}
                    title={snapshot.activeWatchContext.title}
                  >
                    <UiIcon name="video" size={12} />
                    <span>{t('newRule.fromVideo')}</span>
                  </button>
                )}
              </div>

              <div className="segmented">
                <button
                  type="button"
                  className={`segmented-btn ${quickType === 'filter' ? 'segmented-btn--hide' : ''}`}
                  onClick={() => {
                    setQuickDuplicateWarning(null);
                    setQuickType('filter');
                  }}
                >
                  <UiIcon name="eye-off" size={13} />
                  <span>{t('newRule.hideTopic')}</span>
                </button>
                <button
                  type="button"
                  className={`segmented-btn ${
                    quickType === 'highlighter' ? 'segmented-btn--highlight' : ''
                  }`}
                  onClick={() => {
                    setQuickDuplicateWarning(null);
                    setQuickType('highlighter');
                  }}
                >
                  <UiIcon name="sparkles" size={13} />
                  <span>{t('newRule.highlightTopic')}</span>
                </button>
              </div>

              {advancedMode && (
                <input
                  className="input"
                  placeholder={t('newRule.labelPlaceholder')}
                  value={quickName}
                  onChange={(e) => setQuickName(e.target.value)}
                />
              )}

              <input
                className="input"
                placeholder={
                  quickType === 'filter'
                    ? t('newRule.keywordsHidePlaceholder')
                    : t('newRule.keywordsHighlightPlaceholder')
                }
                value={quickKeywords}
                onChange={(e) => {
                  setQuickDuplicateWarning(null);
                  setQuickKeywords(e.target.value);
                }}
                required
              />

              <ThresholdPicker
                threshold={quickThreshold}
                advancedMode={advancedMode}
                ariaLabelPrefix={t('newRule.ariaPrefix')}
                onChange={setQuickThreshold}
              />

              <SourcePicker
                modalities={quickModalities}
                ariaLabelPrefix={t('newRule.ariaPrefix')}
                hint={visionAvailable ? quickVisualHint : null}
                visionAvailable={visionAvailable}
                visionDisabledReason={visionDisabledReason}
                onToggle={(key, nextVal) => {
                  if (key === 'visual') {
                    quickVisualManualRef.current = true;
                    setQuickVisualHint(null);
                    setQuickVisualAutoDisabled(false);
                  }
                  setQuickModalities((prev) => ({ ...prev, [key]: nextVal }));
                }}
              />

              {!quickModalities.visual && quickVisualAutoDisabled && (
                <div className="banner banner-soft rule-visual-auto-banner" role="status">
                  <UiIcon name="image" size={12} />
                  <span>{t('rule.visualAutoDisabled')}</span>
                </div>
              )}

              {quickType === 'highlighter' && (
                <GlowColorPicker
                  color={quickColor}
                  ariaLabelPrefix={t('newRule.ariaPrefix')}
                  onChange={setQuickColor}
                />
              )}

              {quickDuplicateWarning && (
                <div className="banner banner-warn" role="alert" style={{ fontSize: 11.5 }}>
                  <span>{quickDuplicateWarning}</span>
                </div>
              )}

              {quickPrecedenceConflict && (
                <div className="banner banner-warn rule-conflict-banner" role="status">
                  <UiIcon name="alert-triangle" size={12} />
                  <span>
                    {t('rule.conflict.hidePrecedence', {
                      keywords: formatConflictKeywords(quickPrecedenceConflict.sharedKeywords),
                    })}
                  </span>
                </div>
              )}

              <button
                type="submit"
                className={`btn btn-sm ${quickType === 'filter' ? 'btn-hide' : 'btn-primary'}`}
                disabled={
                  !SOURCE_OPTIONS.some((s) => quickModalities[s.key] && (s.key !== 'visual' || visionAvailable))
                }
              >
                <UiIcon name={quickType === 'filter' ? 'eye-off' : 'sparkles'} size={13} />
                <span>
                  {quickType === 'filter' ? t('newRule.submitHide') : t('newRule.submitHighlight')}
                </span>
              </button>
            </form>
          </div>
        )}

        {activeTab === 'builtin' && (
          <div
            id="popup-panel-builtin"
            role="tabpanel"
            aria-labelledby="popup-tab-builtin"
            className="popup-tab-panel"
          >
            <div className="popup-section-header">
              <span className="field-label">{t('builtin.heading')}</span>
              <span
                className={`badge ${enabledBuiltInCount > 0 ? 'badge-highlight' : 'badge-neutral'}`}
              >
                {t('builtin.activeCount', {
                  enabled: enabledBuiltInCount,
                  total: BUILT_IN_RULES.length,
                })}
              </span>
            </div>

            <div id="popup-builtin-rules" className="popup-builtin-list">
              {localizedBuiltInRules.map((def) => {
                const enabled = isBuiltInRuleEnabled(def, settings);
                const showVisionNote = def.engineKind === 'hybrid' && enabled && !visionActive;
                return (
                  <div key={def.id} className="popup-builtin-card">
                    <div className="builtin-item-top">
                      <div className="rule-row-info">
                        <div className="rule-row-title">
                          <span
                            className={`badge ${
                              def.type === 'filter' ? 'badge-hide' : 'badge-highlight'
                            }`}
                          >
                            {def.type === 'filter' ? t('action.hide') : t('action.highlight')}
                          </span>
                          <span>{def.localizedName}</span>
                          <span className="badge badge-neutral builtin-surface-badge">
                            {def.localizedPopupSurfaceLabel}
                          </span>
                        </div>
                        <div className="rule-row-keywords" style={{ whiteSpace: 'normal' }}>
                          {def.localizedShortDescription}
                        </div>
                      </div>
                      <label
                        className="switch"
                        title={
                          enabled
                            ? t('builtin.toggleDisable', { name: def.localizedName })
                            : t('builtin.toggleEnable', { name: def.localizedName })
                        }
                      >
                        <input
                          type="checkbox"
                          aria-label={def.localizedName}
                          checked={enabled}
                          onChange={(e) => void toggleBuiltInRule(def.settingKey, e.target.checked)}
                        />
                        <span className="switch-track" />
                      </label>
                    </div>
                    {showVisionNote && (
                      <div className="builtin-ai-note">{t('builtin.visionNote')}</div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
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
