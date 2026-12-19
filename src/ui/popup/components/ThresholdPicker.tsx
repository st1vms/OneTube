import React from 'react';
import { useI18n } from '../../../shared/i18n/react';
import { getSensitivityPresetKey, SENSITIVITY_PRESETS } from '../../../shared/types';
import { UiIcon } from '../../shared/Icons';
import { SENSITIVITY_ICONS } from '../popup-formatters';

const SLIDER_MIN = 0.35;
const SLIDER_MAX = 0.98;
const SLIDER_STEP = 0.01;

export interface ThresholdPickerProps {
  threshold: number;
  advancedMode: boolean;
  compact?: boolean;
  ariaLabelPrefix: string;
  onChange: (value: number) => void;
  onCommit?: (value: number) => void;
}

export function ThresholdPicker({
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
