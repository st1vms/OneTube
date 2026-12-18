import React from 'react';
import { useI18n } from '../../../shared/i18n/react';
import { DEFAULT_GLOW_PRESETS } from '../../../shared/types';
import { UiIcon } from '../../shared/Icons';

export interface GlowColorPickerProps {
  color: string;
  ariaLabelPrefix: string;
  onChange: (hex: string) => void;
}

export function GlowColorPicker({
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
