import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BUILT_IN_RULES,
  countEnabledBuiltInRules,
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

function formatCompactEta(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return 'Calculating...';
  if (sec <= 1) return 'Almost done';
  if (sec < 60) return `~${Math.round(sec)}s left`;
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return rem > 0 ? `~${mins}m ${rem}s left` : `~${mins}m left`;
}

function formatPageTypeLabel(pageType: string): string {
  switch (pageType) {
    case 'home':
      return 'Home';
    case 'search':
      return 'Search';
    case 'subscriptions':
      return 'Subscriptions';
    case 'watch':
      return 'Watch';
    case 'shorts':
      return 'Shorts';
    case 'channel':
      return 'Channel';
    case 'explore':
      return 'Explore';
    case 'live':
      return 'Live';
    case 'playlist':
      return 'Playlist';
    default:
      return 'YouTube';
  }
}

type ModalityKey = keyof Rule['modalities'];

const DEFAULT_MODALITIES: Required<Rule['modalities']> = {
  text: true,
  category: true,
  description: true,
  visual: true,
  captions: true,
};

const SOURCE_OPTIONS: ReadonlyArray<{
  key: ModalityKey;
  label: string;
  title: string;
  icon: UiIconName;
}> = [
  { key: 'text', label: 'Title', title: 'Title & Channel name', icon: 'type' },
  {
    key: 'category',
    label: 'Category',
    title: 'YouTube Category, Game / Video Info, Live & Mix status',
    icon: 'tag',
  },
  {
    key: 'description',
    label: 'Desc/Tags',
    title: 'Video Descriptions, Chapters & Uploader Tags',
    icon: 'file-text',
  },
  {
    key: 'visual',
    label: 'Thumbnails',
    title: 'Thumbnails & Video Frames (Visual Smart AI)',
    icon: 'image',
  },
  {
    key: 'captions',
    label: 'Captions',
    title: 'Video Captions & Spoken Transcript (cards + /watch)',
    icon: 'captions',
  },
];

const SENSITIVITY_ICONS: Record<(typeof SENSITIVITY_PRESETS)[number]['key'], UiIconName> = {
  strict: 'target',
  balanced: 'sliders',
  broad: 'radio',
};

const SURFACE_OPTIONS: ReadonlyArray<{
  key: keyof Rule['surfaces'];
  label: string;
  filterOnly?: boolean;
}> = [
  { key: 'feed', label: 'Feed & Search' },
  { key: 'sidebar', label: 'Up Next' },
  { key: 'shorts', label: 'Shorts' },
  { key: 'watch', label: 'Watch Playback', filterOnly: true },
];

interface InlineEditDraft {
  id: string;
  type: RuleType;
  name: string;
  keywordsText: string;
  threshold: number;
  modalities: Required<Rule['modalities']>;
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
  const isCustom = !DEFAULT_GLOW_PRESETS.some((p) => p.toLowerCase() === color.toLowerCase());
  return (
    <div className="swatch-row">
      <span className="muted" style={{ fontSize: 11 }}>
        Glow:
      </span>
      {DEFAULT_GLOW_PRESETS.map((hex) => (
        <button
          key={hex}
          type="button"
          className={`swatch-btn ${color.toLowerCase() === hex.toLowerCase() ? 'swatch-btn--active' : ''}`}
          style={{ background: hex, width: 20, height: 20 }}
          onClick={() => onChange(hex)}
          aria-label={`${ariaLabelPrefix} glow color ${hex}`}
        >
          <UiIcon name="check" size={11} className="swatch-check" />
        </button>
      ))}
      <label
        className={`color-picker-swatch color-picker-swatch--sm ${
          isCustom ? 'color-picker-swatch--active' : ''
        }`}
        style={isCustom ? { background: color } : undefined}
        title="Pick any custom color"
      >
        <UiIcon name={isCustom ? 'check' : 'plus'} size={11} className="swatch-picker-icon" />
        <input
          type="color"
          value={color}
          onChange={(e) => onChange(e.target.value)}
          aria-label={`${ariaLabelPrefix} custom highlight color`}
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
  const visibleSources = SOURCE_OPTIONS;
  const isEnabled = (key: ModalityKey): boolean =>
    key === 'description' || key === 'category'
      ? modalities[key] !== false
      : Boolean(modalities[key]);
  const isEffectiveActive = (key: ModalityKey): boolean =>
    isEnabled(key) && (key !== 'visual' || visionAvailable);
  const activeCount = visibleSources.filter((s) => isEffectiveActive(s.key)).length;

  return (
    <div className="source-picker">
      {!compact && (
        <div className="source-picker-header">
          <span>Sources</span>
          <span>
            {activeCount === 0
              ? 'Select at least 1'
              : `${activeCount} of ${visibleSources.length} active`}
          </span>
        </div>
      )}
      <div
        className="source-chips"
        role="group"
        aria-label={`${ariaLabelPrefix} sources`}
      >
        {visibleSources.map((src) => {
          const active = isEnabled(src.key);
          const isDisabled = src.key === 'visual' && !visionAvailable;
          const effectiveActive = !isDisabled && active;
          const tooltipText = isDisabled
            ? (visionDisabledReason ??
              'Enable a visual Smart AI model (Recommended or High Precision) in Dashboard → Smart AI for vision recognition.')
            : `${src.title} (${active ? 'on' : 'off'})`;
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
                <span>{src.label}</span>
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
  const activePresetKey = getSensitivityPresetKey(threshold);
  const clampedSliderVal = Math.max(SLIDER_MIN, Math.min(SLIDER_MAX, threshold));
  const pct = Math.round(threshold * 100);

  if (!advancedMode) {
    return (
      <div className="threshold-picker">
        {!compact && (
          <div className="threshold-picker-header">
            <span>Sensitivity</span>
            <span>{SENSITIVITY_PRESETS.find((p) => p.key === activePresetKey)?.hint}</span>
          </div>
        )}
        <div
          className={`segmented ${compact ? 'segmented--sm' : ''}`}
          role="group"
          aria-label={`${ariaLabelPrefix} sensitivity`}
        >
          {SENSITIVITY_PRESETS.map((preset) => {
            const active = activePresetKey === preset.key;
            return (
              <button
                key={preset.key}
                type="button"
                className={`segmented-btn ${active ? 'segmented-btn--active' : ''}`}
                aria-pressed={active}
                title={`${preset.label} (${Math.round(preset.value * 100)}%) — ${preset.hint}`}
                onClick={() => {
                  onChange(preset.value);
                  onCommit?.(preset.value);
                }}
              >
                <UiIcon name={SENSITIVITY_ICONS[preset.key]} size={compact ? 11 : 12} />
                <span>{preset.label}</span>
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
          {compact ? 'Threshold' : 'Match threshold'}
        </span>
        <input
          type="range"
          className="threshold-slider"
          min={SLIDER_MIN}
          max={SLIDER_MAX}
          step={SLIDER_STEP}
          value={clampedSliderVal}
          aria-label={`${ariaLabelPrefix} threshold`}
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

export function PopupApp(): React.JSX.Element {
  const { resolvedTheme, toggleTheme } = useUiTheme();
  const [snapshot, setSnapshot] = useState<UiSnapshotResponse | null>(null);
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
  const [quickDuplicateWarning, setQuickDuplicateWarning] = useState<string | null>(null);
  const quickVisualManualRef = useRef(false);
  const quickClassifySeqRef = useRef(0);
  const [quickColor, setQuickColor] = useState(DEFAULT_GLOW_PRESETS[0]);
  const [editDraft, setEditDraft] = useState<InlineEditDraft | null>(null);
  const [draftThresholds, setDraftThresholds] = useState<Record<string, number>>({});
  const draftThresholdsRef = useRef<Record<string, number>>({});
  const commitTimersRef = useRef<Map<string, number>>(new Map());
  const lastCommittedRef = useRef<Map<string, number>>(new Map());

  const refresh = useCallback(async () => {
    try {
      const data = await fetchUiSnapshot();
      setSnapshot(data);
    } catch {
      // Extension background initializing
    }
  }, []);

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
          setQuickVisualHint('Thumbnails auto-off for non-visual topic');
        } else {
          const nonVis = res.perKeyword.filter((p) => !p.visual).map((p) => p.keyword);
          const vis = res.perKeyword.filter((p) => p.visual).map((p) => p.keyword);
          if (nonVis.length > 0 && vis.length > 0) {
            setQuickVisualHint(
              `Thumbnails active for ${vis.slice(0, 2).join(', ')} (skipping ${nonVis.slice(0, 2).join(', ')})`
            );
          } else {
            setQuickVisualHint(null);
          }
        }
      });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [quickKeywords]);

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
                  category:
                    key === 'category' ? nextValue : (r.modalities.category ?? true),
                  description:
                    key === 'description' ? nextValue : (r.modalities.description ?? true),
                  visual: key === 'visual' ? nextValue : r.modalities.visual,
                  captions: key === 'captions' ? nextValue : r.modalities.captions,
                },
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
        category: rule.modalities.category ?? true,
        description: rule.modalities.description ?? true,
        visual: rule.modalities.visual,
        captions: rule.modalities.captions,
      },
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
        `A ${duplicate.type === 'filter' ? 'Hide' : 'Highlight'} rule with these keywords ("${duplicate.name}") already exists.`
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

    const rule: Rule = createNewRule({
      name: label,
      type: quickType,
      keywords,
      threshold: quickThreshold,
      modalities: resolvedModalities,
      glowColor: quickColor,
    });
    await addRuleAtomic(rule);
    quickVisualManualRef.current = false;
    quickClassifySeqRef.current++;
    setQuickVisualHint(null);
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
            Getting everything ready...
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
    ? getVisionAvailability(settings, modelStatus)
    : { available: true, disabledReason: null };
  const visionAvailable = visionState.available;
  const visionDisabledReason = visionState.disabledReason;
  const visionActive = visionAvailable;

  const themeToggleLabel =
    resolvedTheme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';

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
              aria-label="Visit Picalu website (picalu.app)"
              title="Visit Picalu website (picalu.app)"
            >
              <BrandIcon
                size={22}
                masterEnabled={masterEnabled}
                aiEnabled={settings.aiEnabled}
                modelState={modelStatus.state}
              />
            </a>
            <span>Picalu</span>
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
                  ? 'WebGPU'
                  : modelStatus.activeBackend === 'wasm'
                    ? 'WASM'
                    : 'Keyword'}
              </span>
            )}
          </div>

          <div className="popup-header-actions">
            <label
              className="switch switch--power"
              title={masterEnabled ? 'Pause Picalu' : 'Turn Picalu on'}
            >
              <input
                type="checkbox"
                aria-label={masterEnabled ? 'Disable Picalu' : 'Enable Picalu'}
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
              <span>Dashboard</span>
            </button>
          </div>
        </div>

        {masterEnabled && modelStatus?.state === 'not_downloaded' && (
          <div className="banner banner-soft popup-setup-banner">
            <span>
              Word matching is ready! Set up Smart AI to also understand related topics and
              thumbnails.
            </span>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={openDashboardTab}
            >
              <UiIcon name="sparkles" size={13} />
              <span>Set up Smart AI</span>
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
                  ? `Deleting downloaded models (${modelStatus.downloadProgress}%)...`
                  : modelStatus.state === 'paused'
                    ? `Smart AI download paused · ${modelStatus.downloadProgress}%`
                    : modelStatus.state === 'downloading'
                      ? `Downloading Smart AI · ${modelStatus.downloadProgress}%`
                      : `Getting Smart AI ready · ${modelStatus.downloadProgress}%`}
              </span>
            </div>
            {modelStatus.downloadDetails && modelStatus.state !== 'deleting' && (() => {
              const loadingPhase = modelStatus.downloadDetails.phase ?? modelStatus.loadPhase;
              const loadingLabel =
                loadingPhase === 'initializing_vision'
                  ? 'Loading Vision AI'
                  : loadingPhase === 'warming_up'
                    ? 'Finalizing Smart AI'
                    : 'Loading Text AI';
              return (
                <div className="popup-download-meta">
                  {formatCompactBytes(modelStatus.downloadDetails.loadedBytes)} /{' '}
                  {formatCompactBytes(modelStatus.downloadDetails.totalBytes)}
                  {modelStatus.state === 'downloading'
                    ? ` · ${formatCompactSpeed(modelStatus.downloadDetails.speedBytesPerSec)} · ${formatCompactEta(modelStatus.downloadDetails.etaSeconds)}`
                    : modelStatus.state === 'paused'
                      ? ` · ${modelStatus.downloadDetails.completedFiles}/${modelStatus.downloadDetails.totalFiles} files`
                      : ` · ${loadingLabel}`}
                </div>
              );
            })()}
            {!modelStatus.downloadDetails && modelStatus.state === 'loading' && (
              <div className="popup-download-meta">
                {modelStatus.downloadFile || 'Loading local cache...'}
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
                  Video &amp; Shorts checks will start automatically once Smart AI is ready.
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
                      <span>Pause</span>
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
                    <span>Resume</span>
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
                  <span>Cancel</span>
                </button>
              </div>
            )}
          </div>
        )}

        {pageStats ? (
          <div className="popup-stats-section">
            <div className="popup-stats-header">
              <span className="field-label">This page</span>
              <span className="badge badge-neutral" style={{ fontSize: 10, padding: '1px 7px' }}>
                {formatPageTypeLabel(pageStats.pageType)}
              </span>
            </div>
            <div className={`stats-grid ${advancedMode ? 'stats-grid--4' : ''}`}>
              <div className="stat-tile">
                <div className="stat-value" style={{ color: 'var(--hide)' }}>
                  {pageStats.videosBlocked}
                </div>
                <div className="stat-label">Hidden</div>
              </div>
              <div className="stat-tile">
                <div className="stat-value" style={{ color: 'var(--accent)' }}>
                  {pageStats.videosHighlighted}
                </div>
                <div className="stat-label">Highlighted</div>
              </div>
              <div className="stat-tile">
                <div className="stat-value">{pageStats.videosScanned}</div>
                <div className="stat-label">Checked</div>
              </div>
              {advancedMode && (
                <div className="stat-tile">
                  <div className="stat-value">{pageStats.avgInferenceMs}ms</div>
                  <div className="stat-label">Latency</div>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="card-soft popup-open-yt">
            <span className="muted" style={{ fontSize: 12 }}>
              Live page stats appear on YouTube
            </span>
            <button type="button" className="btn btn-sm btn-primary" onClick={openYouTubeTab}>
              <UiIcon name="youtube" size={14} />
              <span>Open YouTube</span>
            </button>
          </div>
        )}

        <div className="segmented popup-tabs" role="tablist" aria-label="Popup sections">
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
            <span>My Rules</span>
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
            <span>New Rule</span>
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
            <span>Built-in Rules</span>
          </button>
        </div>
      </div>

      <div className="popup-body">
        {!masterEnabled && (
          <div className="card-soft muted" style={{ fontSize: 12, textAlign: 'center' }}>
            Paused right now. Flip the switch above whenever you want it back on.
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
                My Rules {snapshot.rules.length > 0 ? `(${snapshot.rules.length})` : ''}
              </span>
              {snapshot.rules.length > 0 && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  style={{ padding: '2px 6px', fontSize: 11 }}
                  onClick={openDashboardTab}
                >
                  <UiIcon name="pencil" size={11} />
                  <span>Edit all</span>
                </button>
              )}
            </div>

            {snapshot.rules.length === 0 ? (
              <div className="card-soft muted popup-empty-state">
                <span>No rules added yet. Create a rule to hide or highlight topics on YouTube.</span>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => setActiveTab('new-rule')}
                >
                  <UiIcon name="plus" size={13} />
                  <span>Create a rule</span>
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

                    return (
                      <form
                        key={rule.id}
                        className="rule-row rule-row--stack rule-row--editing"
                        aria-label={`Edit ${rule.name}`}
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
                            <span>Edit topic</span>
                          </span>
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon"
                            onClick={cancelEditingRule}
                            title="Cancel editing"
                            aria-label={`Cancel editing ${rule.name}`}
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
                            <span>Hide</span>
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
                            <span>Highlight</span>
                          </button>
                        </div>

                        <input
                          className="input input--sm"
                          placeholder="Rule label (optional)"
                          aria-label={`Edit ${rule.name} label`}
                          value={editDraft.name}
                          onChange={(e) =>
                            setEditDraft((prev) => (prev ? { ...prev, name: e.target.value } : prev))
                          }
                        />

                        <input
                          className="input input--sm"
                          placeholder="Keywords, phrases, or channels (comma-separated)"
                          aria-label={`Edit ${rule.name} keywords`}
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
                          ariaLabelPrefix={`Edit ${rule.name}`}
                          onChange={(val) =>
                            setEditDraft((prev) => (prev ? { ...prev, threshold: val } : prev))
                          }
                        />

                        <SourcePicker
                          compact
                          modalities={editDraft.modalities}
                          ariaLabelPrefix={`Edit ${rule.name}`}
                          visionAvailable={visionAvailable}
                          visionDisabledReason={visionDisabledReason}
                          onToggle={(key, nextVal) =>
                            setEditDraft((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    modalities: { ...prev.modalities, [key]: nextVal },
                                  }
                                : prev
                            )
                          }
                        />

                        {editDraft.type === 'highlighter' && (
                          <GlowColorPicker
                            color={editDraft.glowColor}
                            ariaLabelPrefix={`Edit ${rule.name}`}
                            onChange={(hex) =>
                              setEditDraft((prev) => (prev ? { ...prev, glowColor: hex } : prev))
                            }
                          />
                        )}

                        {advancedMode && (
                          <div className="rule-edit-surfaces">
                            <span className="muted" style={{ fontSize: 11 }}>
                              Surfaces
                            </span>
                            <div
                              className="rule-edit-surface-grid"
                              role="group"
                              aria-label={`Edit ${rule.name} surfaces`}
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
                                    <span>{surf.label}</span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        <div className="rule-edit-actions">
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            onClick={cancelEditingRule}
                          >
                            <UiIcon name="x" size={12} />
                            <span>Cancel</span>
                          </button>
                          <button
                            type="submit"
                            className={`btn btn-sm ${editDraft.type === 'filter' ? 'btn-hide' : 'btn-primary'}`}
                            disabled={!canSaveEdit}
                          >
                            <UiIcon name="check" size={12} />
                            <span>Save changes</span>
                          </button>
                        </div>
                      </form>
                    );
                  }

                  const effectiveThreshold = draftThresholds[rule.id] ?? rule.threshold;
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
                              {rule.type === 'filter' ? 'Hide' : 'Highlight'}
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
                            title="Edit rule"
                            aria-label={`Edit ${rule.name}`}
                          >
                            <UiIcon name="pencil" size={13} />
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon"
                            onClick={() => void deleteRule(rule.id)}
                            title="Remove"
                            aria-label={`Remove ${rule.name}`}
                          >
                            <UiIcon name="trash" size={13} />
                          </button>
                        </div>
                      </div>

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
                <strong style={{ fontSize: 13 }}>New Rule</strong>
                {snapshot?.activeWatchContext && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    style={{ padding: '2px 7px', fontSize: 11 }}
                    onClick={prefillFromCurrentVideo}
                    title={snapshot.activeWatchContext.title}
                  >
                    <UiIcon name="video" size={12} />
                    <span>+ From this video</span>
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
                  <span>Hide topic</span>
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
                  <span>Highlight topic</span>
                </button>
              </div>

              {advancedMode && (
                <input
                  className="input"
                  placeholder="Custom rule label (optional)"
                  value={quickName}
                  onChange={(e) => setQuickName(e.target.value)}
                />
              )}

              <input
                className="input"
                placeholder={
                  quickType === 'filter'
                    ? 'e.g. spoilers, politics, spiders'
                    : 'e.g. woodworking, coding, jazz'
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
                ariaLabelPrefix="New topic"
                onChange={setQuickThreshold}
              />

              <SourcePicker
                modalities={quickModalities}
                ariaLabelPrefix="New topic"
                hint={visionAvailable ? quickVisualHint : null}
                visionAvailable={visionAvailable}
                visionDisabledReason={visionDisabledReason}
                onToggle={(key, nextVal) => {
                  if (key === 'visual') {
                    quickVisualManualRef.current = true;
                    setQuickVisualHint(null);
                  }
                  setQuickModalities((prev) => ({ ...prev, [key]: nextVal }));
                }}
              />

              {quickType === 'highlighter' && (
                <GlowColorPicker
                  color={quickColor}
                  ariaLabelPrefix="New topic"
                  onChange={setQuickColor}
                />
              )}

              {quickDuplicateWarning && (
                <div className="banner banner-warn" role="alert" style={{ fontSize: 11.5 }}>
                  <span>{quickDuplicateWarning}</span>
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
                <span>{quickType === 'filter' ? 'Hide this topic' : 'Highlight this topic'}</span>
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
              <span className="field-label">Built-in Rules</span>
              <span
                className={`badge ${enabledBuiltInCount > 0 ? 'badge-highlight' : 'badge-neutral'}`}
              >
                {enabledBuiltInCount}/{BUILT_IN_RULES.length} active
              </span>
            </div>

            <div id="popup-builtin-rules" className="popup-builtin-list">
              {BUILT_IN_RULES.map((def) => {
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
                            {def.type === 'filter' ? 'Hide' : 'Highlight'}
                          </span>
                          <span>{def.name}</span>
                          <span className="badge badge-neutral builtin-surface-badge">
                            {def.popupSurfaceLabel}
                          </span>
                        </div>
                        <div className="rule-row-keywords" style={{ whiteSpace: 'normal' }}>
                          {def.shortDescription}
                        </div>
                      </div>
                      <label
                        className="switch"
                        title={enabled ? `Disable ${def.name}` : `Enable ${def.name}`}
                      >
                        <input
                          type="checkbox"
                          aria-label={def.name}
                          checked={enabled}
                          onChange={(e) => void toggleBuiltInRule(def.settingKey, e.target.checked)}
                        />
                        <span className="switch-track" />
                      </label>
                    </div>
                    {showVisionNote && (
                      <div className="builtin-ai-note">
                        18+ flags &amp; text active now — enable Visual Smart AI in Dashboard to also
                        screen thumbnails &amp; Watch frames.
                      </div>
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
          <span>Advanced mode</span>
        </label>
        <div className="popup-footer-meta">
          <a
            href={REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-sm btn-ghost btn-icon"
            title="Open Picalu GitHub repository"
            aria-label="Open Picalu GitHub repository"
          >
            <UiIcon name="github" size={14} />
          </a>
          <a
            href={ISSUES_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-sm btn-ghost btn-icon"
            title="Report a bug on GitHub Issues"
            aria-label="Report a bug on GitHub Issues"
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
