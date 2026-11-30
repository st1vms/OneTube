import React, { useCallback, useEffect, useRef, useState } from 'react';
import packageJson from '../../../package.json';
import type { UiSnapshotResponse } from '../../shared/messages';
import {
  addRuleAtomic,
  createNewRule,
  deleteRuleAtomic,
  saveSettings,
  toggleRuleAtomic,
  updateRuleThresholdAtomic,
} from '../../shared/storage';
import { DEFAULT_GLOW_PRESETS, type Rule, type RuleType } from '../../shared/types';
import { fetchUiSnapshot, openDashboardTab } from '../shared/api';

const SENSITIVITY_PRESETS = [
  { key: 'strict', label: 'Strict', hint: 'Only very close matches', value: 0.8 },
  { key: 'balanced', label: 'Balanced', hint: 'Recommended', value: 0.65 },
  { key: 'broad', label: 'Broad', hint: 'Catches related ideas', value: 0.52 },
] as const;

const SLIDER_MIN = 0.35;
const SLIDER_MAX = 0.98;
const SLIDER_STEP = 0.01;

function getSensitivityPresetKey(threshold: number): (typeof SENSITIVITY_PRESETS)[number]['key'] {
  if (threshold >= 0.74) return 'strict';
  if (threshold <= 0.58) return 'broad';
  return 'balanced';
}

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
                {preset.label}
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

export function PopupApp(): React.JSX.Element {
  const [snapshot, setSnapshot] = useState<UiSnapshotResponse | null>(null);
  const [quickType, setQuickType] = useState<RuleType>('filter');
  const [quickName, setQuickName] = useState('');
  const [quickKeywords, setQuickKeywords] = useState('');
  const [quickThreshold, setQuickThreshold] = useState(0.65);
  const [quickColor, setQuickColor] = useState(DEFAULT_GLOW_PRESETS[0]);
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

  const toggleMaster = async (enabled: boolean) => {
    await saveSettings({ masterEnabled: enabled });
    await refresh();
  };

  const toggleAdvancedMode = async (enabled: boolean) => {
    await saveSettings({ advancedMode: enabled });
    await refresh();
  };

  const toggleHideShortsAds = async (enabled: boolean) => {
    await saveSettings({ hideShortsAds: enabled });
    await refresh();
  };

  const toggleRule = async (ruleId: string, enabled: boolean) => {
    await toggleRuleAtomic(ruleId, enabled);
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
    await deleteRuleAtomic(ruleId);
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

    const label =
      (snapshot?.settings.advancedMode && quickName.trim()) ||
      keywords[0].charAt(0).toUpperCase() + keywords[0].slice(1);

    const rule: Rule = createNewRule({
      name: label,
      type: quickType,
      keywords,
      threshold: quickThreshold,
      glowColor: quickColor,
    });
    await addRuleAtomic(rule);
    setQuickName('');
    setQuickKeywords('');
    setQuickThreshold(0.65);
    await refresh();
  };

  const stats = snapshot?.pageStats ?? snapshot?.stats;
  const modelStatus = snapshot?.modelStatus;
  const masterEnabled = snapshot?.settings.masterEnabled ?? true;
  const hideShortsAds = snapshot?.settings.hideShortsAds ?? false;
  const advancedMode = snapshot?.settings.advancedMode ?? false;

  return (
    <div className="popup-root">
      <div className="popup-header">
        <div className="popup-brand">
          <span className={`status-dot ${masterEnabled ? 'status-dot--on' : 'status-dot--off'}`} />
          <span>YoutubeOne</span>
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

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <label className="switch" title={masterEnabled ? 'Pause YoutubeOne' : 'Turn YoutubeOne on'}>
            <input
              type="checkbox"
              checked={masterEnabled}
              onChange={(e) => void toggleMaster(e.target.checked)}
            />
            <span className="switch-track" />
          </label>
          <button type="button" className="btn btn-sm" onClick={openDashboardTab}>
            Dashboard
          </button>
        </div>
      </div>

      {!masterEnabled && (
        <div className="card-soft muted" style={{ fontSize: 12, textAlign: 'center' }}>
          Paused right now. Flip the switch above whenever you want it back on.
        </div>
      )}

      {masterEnabled && modelStatus?.state === 'not_downloaded' && (
        <div className="banner banner-soft">
          <span>
            Word matching is ready! Set up Smart AI to also understand related topics and
            thumbnails.
          </span>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            style={{ alignSelf: 'flex-start' }}
            onClick={openDashboardTab}
          >
            Set up Smart AI
          </button>
        </div>
      )}

      {(modelStatus?.state === 'downloading' ||
        modelStatus?.state === 'loading' ||
        modelStatus?.state === 'deleting') && (
        <div className="banner banner-soft">
          <span>
            {modelStatus.state === 'deleting'
              ? `Deleting downloaded models (${modelStatus.downloadProgress}%)...`
              : modelStatus.state === 'downloading'
                ? `Setting up Smart AI (${modelStatus.downloadProgress}%)...`
                : 'Getting Smart AI ready...'}
          </span>
          <div className="progress-bar">
            <div
              className="progress-bar-fill"
              style={{
                width: `${Math.max(8, modelStatus.downloadProgress)}%`,
                background: modelStatus.state === 'deleting' ? 'var(--hide)' : undefined,
              }}
            />
          </div>
        </div>
      )}

      <div className={`stats-grid ${advancedMode ? 'stats-grid--4' : ''}`}>
        <div className="stat-tile">
          <div className="stat-value" style={{ color: 'var(--hide)' }}>
            {stats?.videosBlocked ?? 0}
          </div>
          <div className="stat-label">Hidden</div>
        </div>
        <div className="stat-tile">
          <div className="stat-value" style={{ color: 'var(--accent)' }}>
            {stats?.videosHighlighted ?? 0}
          </div>
          <div className="stat-label">Highlighted</div>
        </div>
        <div className="stat-tile">
          <div className="stat-value">{stats?.videosScanned ?? 0}</div>
          <div className="stat-label">Checked</div>
        </div>
        {advancedMode && (
          <div className="stat-tile">
            <div className="stat-value">{stats?.avgInferenceMs ?? 0}ms</div>
            <div className="stat-label">Latency</div>
          </div>
        )}
      </div>

      <div className="rule-row" style={{ padding: '9px 11px' }}>
        <div className="rule-row-info">
          <div className="rule-row-title">
            <span className="badge badge-hide">Hide</span>
            <span>Hide Ads in Shorts</span>
          </div>
          <div className="rule-row-keywords">Mute &amp; hide Sponsored Shorts</div>
        </div>
        <label
          className="switch"
          title={hideShortsAds ? 'Disable Hide Ads in Shorts' : 'Enable Hide Ads in Shorts'}
        >
          <input
            type="checkbox"
            checked={hideShortsAds}
            onChange={(e) => void toggleHideShortsAds(e.target.checked)}
          />
          <span className="switch-track" />
        </label>
      </div>

      <form
        className="card"
        style={{ padding: 13, display: 'flex', flexDirection: 'column', gap: 9 }}
        onSubmit={(e) => void handleQuickAdd(e)}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <strong style={{ fontSize: 13 }}>Add a topic</strong>
          {snapshot?.activeWatchContext && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              style={{ padding: '2px 7px', fontSize: 11 }}
              onClick={prefillFromCurrentVideo}
              title={snapshot.activeWatchContext.title}
            >
              + From this video
            </button>
          )}
        </div>

        <div className="segmented">
          <button
            type="button"
            className={`segmented-btn ${quickType === 'filter' ? 'segmented-btn--hide' : ''}`}
            onClick={() => setQuickType('filter')}
          >
            Hide topic
          </button>
          <button
            type="button"
            className={`segmented-btn ${
              quickType === 'highlighter' ? 'segmented-btn--highlight' : ''
            }`}
            onClick={() => setQuickType('highlighter')}
          >
            Highlight topic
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
          onChange={(e) => setQuickKeywords(e.target.value)}
          required
        />

        <ThresholdPicker
          threshold={quickThreshold}
          advancedMode={advancedMode}
          ariaLabelPrefix="New topic"
          onChange={setQuickThreshold}
        />

        {quickType === 'highlighter' && (
          <div className="swatch-row">
            <span className="muted" style={{ fontSize: 11 }}>
              Glow:
            </span>
            {DEFAULT_GLOW_PRESETS.map((hex) => (
              <button
                key={hex}
                type="button"
                className={`swatch-btn ${quickColor.toLowerCase() === hex.toLowerCase() ? 'swatch-btn--active' : ''}`}
                style={{ background: hex, width: 20, height: 20 }}
                onClick={() => setQuickColor(hex)}
                aria-label={`Glow color ${hex}`}
              />
            ))}
            {(() => {
              const isCustom = !DEFAULT_GLOW_PRESETS.some(
                (p) => p.toLowerCase() === quickColor.toLowerCase()
              );
              return (
                <label
                  className={`color-picker-swatch color-picker-swatch--sm ${
                    isCustom ? 'color-picker-swatch--active' : ''
                  }`}
                  style={isCustom ? { background: quickColor } : undefined}
                  title="Pick any custom color"
                >
                  <input
                    type="color"
                    value={quickColor}
                    onChange={(e) => setQuickColor(e.target.value)}
                    aria-label="Custom highlight color"
                  />
                </label>
              );
            })()}
          </div>
        )}

        <button
          type="submit"
          className={`btn btn-sm ${quickType === 'filter' ? 'btn-hide' : 'btn-primary'}`}
        >
          {quickType === 'filter' ? 'Hide this topic' : 'Highlight this topic'}
        </button>
      </form>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span className="field-label">
            Your topics {snapshot && snapshot.rules.length > 0 ? `(${snapshot.rules.length})` : ''}
          </span>
          {snapshot && snapshot.rules.length > 0 && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              style={{ padding: '2px 6px', fontSize: 11 }}
              onClick={openDashboardTab}
            >
              Edit all
            </button>
          )}
        </div>

        {!snapshot || snapshot.rules.length === 0 ? (
          <div className="card-soft muted" style={{ textAlign: 'center', fontSize: 12 }}>
            No topics added yet. Type anything you want to hide or highlight above.
          </div>
        ) : (
          <div className="rule-list">
            {snapshot.rules.map((rule) => {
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
                      onClick={() => void deleteRule(rule.id)}
                      title="Remove"
                      aria-label={`Remove ${rule.name}`}
                    >
                      ×
                    </button>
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
                  </div>
                </div>
              );
            })}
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
        <span className="muted" style={{ fontSize: 11 }}>
          v{packageJson.version}
        </span>
      </div>
    </div>
  );
}
