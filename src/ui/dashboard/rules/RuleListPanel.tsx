import React from 'react';
import { useI18n } from '../../../shared/i18n/react';
import {
  findOppositeTypeKeywordConflict,
  formatConflictKeywords,
  isRuleVisualAutoDisabled,
} from '../../../shared/storage';
import { isChannelModalityEnabled, type Rule } from '../../../shared/types';
import { UiIcon } from '../../shared/Icons';
import { RememberRevealedBadge } from '../../shared/RememberRevealedControl';
import { sensitivityLabel } from './rule-helpers';

export interface RuleListPanelProps {
  rules: Rule[];
  rememberedRevealCounts?: Record<string, number>;
  advancedMode: boolean;
  onToggle: (ruleId: string, enabled: boolean) => Promise<void>;
  onEdit: (rule: Rule) => void;
  onDelete: (ruleId: string) => Promise<void>;
}

export function RuleListPanel({
  rules,
  rememberedRevealCounts,
  advancedMode,
  onToggle,
  onEdit,
  onDelete,
}: RuleListPanelProps): React.JSX.Element {
  const { t } = useI18n();

  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <strong>{t('rules.savedHeading', { count: rules.length })}</strong>
      {rules.length === 0 ? (
        <div className="muted" style={{ padding: '14px 0', fontSize: 13 }}>
          {t('rules.savedEmpty')}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {rules.map((rule) => {
            const precedenceConflict = findOppositeTypeKeywordConflict(rules, rule);
            const visualAutoDisabled = isRuleVisualAutoDisabled(rule);
            return (
              <div key={rule.id} className="rule-row" style={{ padding: '12px 14px' }}>
                <div className="rule-row-info">
                  <div className="rule-row-title">
                    <span className="rule-row-title-primary">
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
                      <span className="rule-row-name">{rule.name}</span>
                    </span>
                    <span className="badge badge-neutral">
                      {advancedMode
                        ? `≥ ${Math.round(rule.threshold * 100)}%`
                        : sensitivityLabel(rule.threshold, t)}
                    </span>
                    {rule.type === 'filter' && rule.rememberRevealed && (
                      <RememberRevealedBadge
                        rememberedCount={rememberedRevealCounts?.[rule.id] ?? 0}
                      />
                    )}
                  </div>
                  <div className="rule-row-keywords" style={{ whiteSpace: 'normal', marginTop: 4 }}>
                    {rule.keywords.join(', ')}
                  </div>
                  {advancedMode ? (
                    <div className="muted" style={{ fontSize: 11, marginTop: 3 }}>
                      {t('rules.metaSurfaces')}{' '}
                      {Object.entries(rule.surfaces)
                        .filter(([k, v]) => v && (rule.type === 'filter' || k !== 'watch'))
                        .map(([k]) => t(`surface.${k}`))
                        .join(', ') || t('rules.metaNone')}{' '}
                      · {t('rules.metaModalities')}{' '}
                      {[
                        rule.modalities.text && t('source.title.label'),
                        isChannelModalityEnabled(rule.modalities) && t('source.channel.label'),
                        rule.modalities.category !== false && t('source.category.label'),
                        rule.modalities.description !== false && t('source.description.label'),
                        rule.modalities.visual && t('source.visual.label'),
                        rule.modalities.captions && t('source.captions.label'),
                      ]
                        .filter(Boolean)
                        .join(', ') || t('rules.metaNone')}
                    </div>
                  ) : (
                    (() => {
                      const hasCustomSources =
                        !rule.modalities.text ||
                        !isChannelModalityEnabled(rule.modalities) ||
                        rule.modalities.category === false ||
                        rule.modalities.description === false ||
                        !rule.modalities.visual ||
                        !rule.modalities.captions;
                      if (!hasCustomSources) return null;
                      const activeLabels = [
                        rule.modalities.text && t('source.title.label'),
                        isChannelModalityEnabled(rule.modalities) && t('source.channel.label'),
                        rule.modalities.category !== false && t('source.category.label'),
                        rule.modalities.description !== false && t('source.description.label'),
                        rule.modalities.visual && t('source.visual.label'),
                        rule.modalities.captions && t('source.captions.label'),
                      ].filter(Boolean);
                      return (
                        <div className="muted" style={{ fontSize: 11, marginTop: 3 }}>
                          {t('rules.metaSources')} {activeLabels.join(', ') || t('rules.metaNone')}
                        </div>
                      );
                    })()
                  )}
                </div>

                <div className="rule-row-actions">
                  <label className="switch">
                    <input
                      type="checkbox"
                      checked={rule.enabled}
                      onChange={(e) => void onToggle(rule.id, e.target.checked)}
                    />
                    <span className="switch-track" />
                  </label>
                  <button type="button" className="btn btn-sm" onClick={() => onEdit(rule)}>
                    <UiIcon name="pencil" size={12} />
                    <span>{t('action.edit')}</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => void onDelete(rule.id)}
                  >
                    <UiIcon name="trash" size={12} />
                    <span>{t('action.remove')}</span>
                  </button>
                </div>
                {precedenceConflict && (
                  <div className="banner banner-warn rule-conflict-banner" role="status">
                    <UiIcon name="alert-triangle" size={13} />
                    <span>
                      {t('rule.conflict.hidePrecedence', {
                        keywords: formatConflictKeywords(precedenceConflict.sharedKeywords),
                      })}
                    </span>
                  </div>
                )}
                {visualAutoDisabled && (
                  <div className="banner banner-soft rule-visual-auto-banner" role="status">
                    <UiIcon name="image" size={13} />
                    <span>{t('rule.visualAutoDisabled')}</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
