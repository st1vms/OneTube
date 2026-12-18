import React from 'react';
import type { SimRule } from '../../data/site-content';
import { useWebsiteI18n } from '../../useWebsiteI18n';

interface SimulatorRuleControlsProps {
  rules: SimRule[];
  customText: string;
  customMode: 'hide' | 'highlight';
  getRuleLabel: (rule: SimRule) => string;
  getRuleNote: (rule: SimRule) => string | undefined;
  onToggleRule: (id: string) => void;
  onRemoveCustomRule: (id: string) => void;
  onCustomTextChange: (value: string) => void;
  onCustomModeChange: (mode: 'hide' | 'highlight') => void;
  onAddCustomRule: (e: React.FormEvent) => void;
}

export function SimulatorRuleControls({
  rules,
  customText,
  customMode,
  getRuleLabel,
  getRuleNote,
  onToggleRule,
  onRemoveCustomRule,
  onCustomTextChange,
  onCustomModeChange,
  onAddCustomRule,
}: SimulatorRuleControlsProps): React.JSX.Element {
  const { t } = useWebsiteI18n();

  return (
    <div className="sim-controls">
      <div>
        <p className="control-group-title">{t('sim.activeRulesTitle')}</p>
        <div className="chip-wrap">
          {rules.map((rule) => {
            const activeClass = !rule.active
              ? ''
              : rule.mode === 'highlight'
                ? ' active-highlight'
                : rule.mode === 'hide'
                  ? ' active-hide'
                  : ' active-builtin';

            const prefix =
              rule.mode === 'highlight' ? '★ ' : rule.mode === 'hide' ? '✕ ' : '⚙ ';
            const label = getRuleLabel(rule);

            return (
              <span key={rule.id} className="rule-chip-item">
                <button
                  type="button"
                  className={`rule-chip${activeClass}`}
                  aria-pressed={rule.active}
                  title={getRuleNote(rule)}
                  onClick={() => onToggleRule(rule.id)}
                >
                  <span>
                    {prefix}
                    {label}
                  </span>
                </button>
                {rule.custom && (
                  <button
                    type="button"
                    className="reveal-btn"
                    aria-label={t('sim.removeRuleAria', { label })}
                    onClick={() => onRemoveCustomRule(rule.id)}
                  >
                    ×
                  </button>
                )}
              </span>
            );
          })}
        </div>
      </div>

      <div>
        <p className="control-group-title">{t('sim.addCustomTitle')}</p>
        <form className="custom-rule-form" onSubmit={onAddCustomRule}>
          <input
            type="text"
            className="text-input"
            value={customText}
            onChange={(e) => onCustomTextChange(e.target.value)}
            placeholder={t('sim.customPlaceholder')}
            aria-label={t('sim.customInputAria')}
          />
          <div className="mode-select" role="group" aria-label={t('sim.customActionAria')}>
            <button
              type="button"
              className={customMode === 'hide' ? 'selected-hide' : ''}
              onClick={() => onCustomModeChange('hide')}
            >
              {t('sim.actionHide')}
            </button>
            <button
              type="button"
              className={customMode === 'highlight' ? 'selected-highlight' : ''}
              onClick={() => onCustomModeChange('highlight')}
            >
              {t('sim.actionHighlight')}
            </button>
          </div>
          <button type="submit" className="btn btn-primary btn-sm">
            {t('sim.addRuleBtn')}
          </button>
        </form>
      </div>
    </div>
  );
}
