import React from 'react';
import { useI18n } from '../../../shared/i18n/react';
import {
  findOppositeTypeKeywordConflict,
  formatConflictKeywords,
  isRuleVisualAutoDisabled,
} from '../../../shared/storage';
import type { Rule } from '../../../shared/types';
import { openDashboardTab } from '../../shared/api';
import { UiIcon } from '../../shared/Icons';
import {
  RememberRevealedBadge,
  RememberRevealedControl,
} from '../../shared/RememberRevealedControl';
import {
  SOURCE_OPTIONS,
  SURFACE_OPTIONS,
  type InlineEditDraft,
  type ModalityKey,
} from '../popup-formatters';
import { GlowColorPicker } from './GlowColorPicker';
import { SourcePicker } from './SourcePicker';
import { ThresholdPicker } from './ThresholdPicker';

export interface PopupRuleListProps {
  rules: Rule[];
  rememberedRevealCounts?: Record<string, number>;
  advancedMode: boolean;
  visionAvailable: boolean;
  visionDisabledReason: string | null;
  editDraft: InlineEditDraft | null;
  setEditDraft: React.Dispatch<React.SetStateAction<InlineEditDraft | null>>;
  draftThresholds: Record<string, number>;
  onSwitchToNewRule: () => void;
  onToggleRule: (ruleId: string, enabled: boolean) => Promise<void>;
  onStartEditingRule: (rule: Rule) => void;
  onCancelEditingRule: () => void;
  onInlineEditSave: (e: React.FormEvent, originalRule: Rule) => Promise<void>;
  onDeleteRule: (ruleId: string) => Promise<void>;
  onThresholdInput: (ruleId: string, value: number) => void;
  onThresholdCommit: (ruleId: string, value: number) => Promise<void>;
  onRuleModalityToggle: (ruleId: string, key: ModalityKey, nextValue: boolean) => Promise<void>;
}

export function PopupRuleList({
  rules,
  rememberedRevealCounts,
  advancedMode,
  visionAvailable,
  visionDisabledReason,
  editDraft,
  setEditDraft,
  draftThresholds,
  onSwitchToNewRule,
  onToggleRule,
  onStartEditingRule,
  onCancelEditingRule,
  onInlineEditSave,
  onDeleteRule,
  onThresholdInput,
  onThresholdCommit,
  onRuleModalityToggle,
}: PopupRuleListProps): React.JSX.Element {
  const { t } = useI18n();

  return (
    <div
      id="popup-panel-my-rules"
      role="tabpanel"
      aria-labelledby="popup-tab-my-rules"
      className="popup-tab-panel"
    >
      <div className="popup-section-header">
        <span className="field-label">
          {rules.length > 0
            ? t('myRules.headingCount', { count: rules.length })
            : t('myRules.heading')}
        </span>
        {rules.length > 0 && (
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

      {rules.length === 0 ? (
        <div className="card-soft muted popup-empty-state">
          <span>{t('myRules.empty')}</span>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={onSwitchToNewRule}
          >
            <UiIcon name="plus" size={13} />
            <span>{t('myRules.createFirst')}</span>
          </button>
        </div>
      ) : (
        <div className={`rule-list ${editDraft ? 'rule-list--editing' : ''}`}>
          {rules.map((rule) => {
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
              const editPrecedenceConflict = findOppositeTypeKeywordConflict(rules, {
                id: rule.id,
                type: editDraft.type,
                keywords: parsedEditKeywords,
                enabled: rule.enabled,
              });

              return (
                <form
                  key={rule.id}
                  className="rule-row rule-row--stack rule-row--editing"
                  aria-label={t('edit.formAria', { name: rule.name })}
                  onSubmit={(e) => void onInlineEditSave(e, rule)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      onCancelEditingRule();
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
                      onClick={onCancelEditingRule}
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
                                rememberRevealed: false,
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

                  {editDraft.type === 'filter' && (
                    <RememberRevealedControl
                      compact
                      checked={editDraft.rememberRevealed}
                      rememberedCount={rememberedRevealCounts?.[rule.id] ?? 0}
                      wasEnabledOnSavedRule={rule.type === 'filter' && rule.rememberRevealed === true}
                      ariaLabel={`${t('edit.ariaPrefix', { name: rule.name })} — ${t('rule.rememberRevealed.title')}`}
                      onChange={(checked) =>
                        setEditDraft((prev) =>
                          prev ? { ...prev, rememberRevealed: checked } : prev
                        )
                      }
                    />
                  )}

                  {editPrecedenceConflict && (
                    <div className="banner banner-warn rule-conflict-banner" role="status">
                      <UiIcon name="alert-triangle" size={12} />
                      <span>
                        {t('rule.conflict.hidePrecedence', {
                          keywords: formatConflictKeywords(editPrecedenceConflict.sharedKeywords),
                        })}
                      </span>
                    </div>
                  )}

                  <div className="rule-edit-actions">
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      onClick={onCancelEditingRule}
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
            const precedenceConflict = findOppositeTypeKeywordConflict(rules, rule);
            const visualAutoDisabled = isRuleVisualAutoDisabled(rule);
            return (
              <div key={rule.id} className="rule-row rule-row--stack">
                <div className="rule-row-top">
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
                      {rule.type === 'filter' && rule.rememberRevealed && (
                        <RememberRevealedBadge
                          compact
                          rememberedCount={rememberedRevealCounts?.[rule.id] ?? 0}
                        />
                      )}
                    </div>
                    <div className="rule-row-keywords">{rule.keywords.join(', ')}</div>
                  </div>

                  <div className="rule-row-inline-controls">
                    <label className="switch">
                      <input
                        type="checkbox"
                        checked={rule.enabled}
                        onChange={(e) => void onToggleRule(rule.id, e.target.checked)}
                      />
                      <span className="switch-track" />
                    </label>
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon"
                      onClick={() => onStartEditingRule(rule)}
                      title={t('rule.editTitle')}
                      aria-label={t('rule.editAria', { name: rule.name })}
                    >
                      <UiIcon name="pencil" size={13} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon"
                      onClick={() => void onDeleteRule(rule.id)}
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
                    onChange={(val) => onThresholdInput(rule.id, val)}
                    onCommit={(val) => void onThresholdCommit(rule.id, val)}
                  />
                  <SourcePicker
                    compact
                    modalities={rule.modalities}
                    ariaLabelPrefix={rule.name}
                    visionAvailable={visionAvailable}
                    visionDisabledReason={visionDisabledReason}
                    onToggle={(key, nextVal) =>
                      void onRuleModalityToggle(rule.id, key, nextVal)
                    }
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
