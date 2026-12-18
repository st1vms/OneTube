import React from 'react';
import { useI18n } from '../../../shared/i18n/react';
import { isChannelModalityEnabled, type Rule } from '../../../shared/types';
import { UiIcon } from '../../shared/Icons';
import { SOURCE_OPTIONS, type ModalityKey } from '../popup-formatters';

export interface SourcePickerProps {
  modalities: Rule['modalities'];
  compact?: boolean;
  ariaLabelPrefix: string;
  hint?: string | null;
  visionAvailable?: boolean;
  visionDisabledReason?: string | null;
  onToggle: (key: ModalityKey, nextValue: boolean) => void;
}

export function SourcePicker({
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
