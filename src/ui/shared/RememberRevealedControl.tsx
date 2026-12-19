import React from 'react';
import { useI18n } from '../../shared/i18n/react';
import { UiIcon } from './Icons';

export interface RememberRevealedControlProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  compact?: boolean;
  /** Number of videos currently stored in this rule's remembered-revealed cache (edit mode only) */
  rememberedCount?: number;
  /** True when the saved rule previously had rememberRevealed enabled (shows clear-on-save hint when toggled off) */
  wasEnabledOnSavedRule?: boolean;
  ariaLabel?: string;
}

/**
 * Per-Hide-rule opt-in toggle card allowing manually revealed videos/Shorts/Watch pauses
 * to stay revealed across page reloads. Toggling off clears the rule's cache on save.
 */
export function RememberRevealedControl({
  checked,
  onChange,
  compact = false,
  rememberedCount = 0,
  wasEnabledOnSavedRule = false,
  ariaLabel,
}: RememberRevealedControlProps): React.JSX.Element {
  const { t } = useI18n();
  const titleText = t('rule.rememberRevealed.title');
  const descText = t('rule.rememberRevealed.desc');
  const showClearHint = wasEnabledOnSavedRule && !checked && rememberedCount > 0;
  const showCountHint = checked && rememberedCount > 0;

  return (
    <label
      className={`remember-revealed-card${compact ? ' remember-revealed-card--compact' : ''}${
        checked ? ' remember-revealed-card--active' : ''
      }`}
    >
      <span className="remember-revealed-icon" aria-hidden="true">
        <UiIcon name="eye" size={compact ? 14 : 15} />
      </span>
      <span className="remember-revealed-copy">
        <span className="remember-revealed-title">{titleText}</span>
        <span className="remember-revealed-desc">{descText}</span>
        {showClearHint ? (
          <span className="remember-revealed-hint remember-revealed-hint--warn">
            {t('rule.rememberRevealed.clearOnSave', { count: rememberedCount })}
          </span>
        ) : showCountHint ? (
          <span className="remember-revealed-hint">
            {t('rule.rememberRevealed.cachedCount', { count: rememberedCount })}
          </span>
        ) : null}
      </span>
      <span className={`switch${compact ? ' switch--sm' : ''}`}>
        <input
          type="checkbox"
          aria-label={ariaLabel ?? titleText}
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span className="switch-track" />
      </span>
    </label>
  );
}

export interface RememberRevealedBadgeProps {
  rememberedCount?: number;
  compact?: boolean;
}

/**
 * Compact status pill rendered on saved Hide rule cards when `rememberRevealed` is enabled.
 */
export function RememberRevealedBadge({
  rememberedCount = 0,
  compact = false,
}: RememberRevealedBadgeProps): React.JSX.Element {
  const { t } = useI18n();
  const tooltip =
    rememberedCount > 0
      ? t('rule.rememberRevealed.tooltipWithCount', { count: rememberedCount })
      : t('rule.rememberRevealed.tooltip');

  return (
    <span
      className={`badge badge-highlight remember-revealed-badge${
        compact ? ' remember-revealed-badge--compact' : ''
      }`}
      title={tooltip}
      data-tooltip={tooltip}
    >
      <UiIcon name="eye" size={compact ? 10 : 11} />
      <span>{t('rule.rememberRevealed.badge')}</span>
    </span>
  );
}
