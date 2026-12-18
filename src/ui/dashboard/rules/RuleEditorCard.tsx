import React from 'react';
import { useI18n } from '../../../shared/i18n/react';
import {
  findOppositeTypeKeywordConflict,
  formatConflictKeywords,
  parseRuleKeywordsInput,
} from '../../../shared/storage';
import {
  DEFAULT_GLOW_PRESETS,
  getSensitivityPresetKey,
  SENSITIVITY_PRESETS,
  type Rule,
} from '../../../shared/types';
import { UiIcon } from '../../shared/Icons';
import { RememberRevealedControl } from '../../shared/RememberRevealedControl';
import { SENSITIVITY_ICONS, type DraftState } from './rule-helpers';

export interface RuleEditorCardProps {
  rules: Rule[];
  rememberedRevealCounts?: Record<string, number>;
  draft: DraftState;
  setDraft: React.Dispatch<React.SetStateAction<DraftState>>;
  advancedMode: boolean;
  visionAvailable: boolean;
  visionDisabledReason: string | null;
  hasAnyActiveModality: boolean;
  visualAutoHint: string | null;
  duplicateWarning: { rule: Rule; message: string } | null;
  onClearDuplicateWarning: () => void;
  onCancelEdit: () => void;
  onLoadExistingRule: (rule: Rule) => void;
  onManualVisualToggle: (checked: boolean) => void;
  onSubmit: (e: React.FormEvent) => Promise<void>;
}

export function RuleEditorCard({
  rules,
  rememberedRevealCounts,
  draft,
  setDraft,
  advancedMode,
  visionAvailable,
  visionDisabledReason,
  hasAnyActiveModality,
  visualAutoHint,
  duplicateWarning,
  onClearDuplicateWarning,
  onCancelEdit,
  onLoadExistingRule,
  onManualVisualToggle,
  onSubmit,
}: RuleEditorCardProps): React.JSX.Element {
  const { t } = useI18n();
  const activePresetKey = getSensitivityPresetKey(draft.threshold);
  const parsedDraftKeywords = parseRuleKeywordsInput(draft.keywordsText);
  const existingDraftRule = draft.id ? rules.find((r) => r.id === draft.id) : undefined;
  const draftPrecedenceConflict = findOppositeTypeKeywordConflict(rules, {
    id: draft.id,
    type: draft.type,
    keywords: parsedDraftKeywords,
    enabled: existingDraftRule?.enabled ?? true,
  });

  return (
    <form
      className="card"
      style={{ display: 'flex', flexDirection: 'column', gap: 15 }}
      onSubmit={(e) => void onSubmit(e)}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <strong>{draft.id ? t('rules.editor.edit') : t('rules.editor.add')}</strong>
        {draft.id && (
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={onCancelEdit}
          >
            <UiIcon name="x" size={13} />
            <span>{t('action.cancel')}</span>
          </button>
        )}
      </div>

      <div className="segmented">
        <button
          type="button"
          className={`segmented-btn ${draft.type === 'filter' ? 'segmented-btn--hide' : ''}`}
          onClick={() => {
            onClearDuplicateWarning();
            setDraft({
              ...draft,
              type: 'filter',
              surfaces: { ...draft.surfaces, watch: true },
            });
          }}
        >
          <UiIcon name="eye-off" size={14} />
          <span>{t('rules.editor.hideBtn')}</span>
        </button>
        <button
          type="button"
          className={`segmented-btn ${
            draft.type === 'highlighter' ? 'segmented-btn--highlight' : ''
          }`}
          onClick={() => {
            onClearDuplicateWarning();
            setDraft({
              ...draft,
              type: 'highlighter',
              rememberRevealed: false,
              surfaces: { ...draft.surfaces, watch: false },
            });
          }}
        >
          <UiIcon name="sparkles" size={14} />
          <span>{t('rules.editor.highlightBtn')}</span>
        </button>
      </div>

      <div className="field">
        <label className="field-label">{t('rules.editor.keywordsLabel')}</label>
        <textarea
          className="textarea"
          rows={2}
          placeholder={
            draft.type === 'filter'
              ? t('rules.editor.keywordsHidePlaceholder')
              : t('rules.editor.keywordsHighlightPlaceholder')
          }
          value={draft.keywordsText}
          onChange={(e) => {
            onClearDuplicateWarning();
            setDraft((prev) => ({ ...prev, keywordsText: e.target.value }));
          }}
          required
        />
        <span className="field-hint">{t('rules.editor.keywordsHint')}</span>
        {!advancedMode && visualAutoHint && (
          <span className="field-hint" style={{ color: 'var(--accent)' }}>
            {visualAutoHint}
          </span>
        )}
      </div>

      {draft.type === 'highlighter' && (
        <div className="field">
          <label className="field-label">{t('rules.editor.glowLabel')}</label>
          <div className="swatch-row">
            {DEFAULT_GLOW_PRESETS.map((hex) => (
              <button
                key={hex}
                type="button"
                className={`swatch-btn ${
                  draft.glowColor.toLowerCase() === hex.toLowerCase()
                    ? 'swatch-btn--active'
                    : ''
                }`}
                style={{ background: hex }}
                onClick={() => setDraft({ ...draft, glowColor: hex })}
                aria-label={t('rules.editor.glowColorAria', { hex })}
              >
                <UiIcon name="check" size={12} className="swatch-check" />
              </button>
            ))}
            {(() => {
              const isCustom = !DEFAULT_GLOW_PRESETS.some(
                (p) => p.toLowerCase() === draft.glowColor.toLowerCase()
              );
              return (
                <>
                  <label
                    className={`color-picker-swatch ${
                      isCustom ? 'color-picker-swatch--active' : ''
                    }`}
                    style={isCustom ? { background: draft.glowColor } : undefined}
                    title={t('rules.editor.glowCustomTitle')}
                  >
                    <UiIcon
                      name={isCustom ? 'check' : 'plus'}
                      size={12}
                      className="swatch-picker-icon"
                    />
                    <input
                      type="color"
                      value={draft.glowColor}
                      onChange={(e) => setDraft({ ...draft, glowColor: e.target.value })}
                      aria-label={t('rules.editor.glowCustomAria')}
                    />
                  </label>
                  <span className="color-hex-tag">{draft.glowColor.toUpperCase()}</span>
                </>
              );
            })()}
          </div>
        </div>
      )}

      {!advancedMode && (
        <>
          <div className="field">
            <label className="field-label">{t('rules.editor.sensitivityLabel')}</label>
            <div className="segmented">
              {SENSITIVITY_PRESETS.map((preset) => (
                <button
                  key={preset.key}
                  type="button"
                  className={`segmented-btn ${
                    activePresetKey === preset.key ? 'segmented-btn--active' : ''
                  }`}
                  onClick={() => setDraft({ ...draft, threshold: preset.value })}
                >
                  <UiIcon name={SENSITIVITY_ICONS[preset.key]} size={13} />
                  <span>{t(`sensitivity.${preset.key}.label`)}</span>
                </button>
              ))}
            </div>
            <span className="field-hint">
              {t(`sensitivity.${activePresetKey}.hint`)}
            </span>
          </div>

          {draft.type === 'filter' && (
            <label className="checkbox-item">
              <input
                type="checkbox"
                checked={draft.surfaces.watch}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    surfaces: { ...draft.surfaces, watch: e.target.checked },
                  })
                }
              />
              {t('rules.editor.watchCheckbox')}
            </label>
          )}
        </>
      )}

      {advancedMode && (
        <div className="advanced-callout">
          <span className="badge badge-highlight" style={{ alignSelf: 'flex-start' }}>
            {t('rules.editor.advancedOptions')}
          </span>

          <div className="field">
            <label className="field-label">{t('rules.editor.customNameLabel')}</label>
            <input
              className="input"
              placeholder={t('rules.editor.customNamePlaceholder')}
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </div>

          <div className="field">
            <label className="field-label">
              {t('rules.editor.thresholdLabel')} <strong>{Math.round(draft.threshold * 100)}%</strong>
            </label>
            <input
              type="range"
              min={0.35}
              max={0.98}
              step={0.01}
              value={draft.threshold}
              onChange={(e) => setDraft({ ...draft, threshold: parseFloat(e.target.value) })}
            />
          </div>

          <div className="field">
            <label className="field-label">{t('rules.editor.surfacesLabel')}</label>
            <div className="checkbox-row">
              {(
                [
                  ['feed', t('surface.homeSubsSearch')],
                  ['sidebar', t('surface.upNextSidebar')],
                  ['shorts', t('surface.preloadedShorts')],
                  ...(draft.type === 'filter'
                    ? ([['watch', t('surface.watchPlaybackPath')]] as const)
                    : []),
                ] as const
              ).map(([key, label]) => (
                <label key={key} className="checkbox-item">
                  <input
                    type="checkbox"
                    checked={draft.surfaces[key]}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        surfaces: { ...draft.surfaces, [key]: e.target.checked },
                      })
                    }
                  />
                  {label}
                </label>
              ))}
            </div>
          </div>

          <div className="field">
            <label className="field-label">{t('rules.editor.modalitiesLabel')}</label>
            <div className="checkbox-row">
              <label className="checkbox-item">
                <input
                  type="checkbox"
                  checked={draft.modalities.text}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      modalities: { ...prev.modalities, text: e.target.checked },
                    }))
                  }
                />
                {t('source.videoTitle')}
              </label>
              <label className="checkbox-item">
                <input
                  type="checkbox"
                  checked={draft.modalities.channel}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      modalities: { ...prev.modalities, channel: e.target.checked },
                    }))
                  }
                />
                {t('source.channelName')}
              </label>
              <label
                className="checkbox-item"
                title={t('source.youtubeCategoryTooltip')}
              >
                <input
                  type="checkbox"
                  checked={draft.modalities.category}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      modalities: { ...prev.modalities, category: e.target.checked },
                    }))
                  }
                />
                {t('source.youtubeCategory')}
              </label>
              <label className="checkbox-item">
                <input
                  type="checkbox"
                  checked={draft.modalities.description}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      modalities: { ...prev.modalities, description: e.target.checked },
                    }))
                  }
                />
                {t('source.descriptionsAndTags')}
              </label>
              <label
                className={`checkbox-item${!visionAvailable ? ' checkbox-item--disabled' : ''}`}
                data-tooltip={!visionAvailable ? (visionDisabledReason ?? undefined) : undefined}
              >
                <input
                  type="checkbox"
                  checked={visionAvailable && draft.modalities.visual}
                  disabled={!visionAvailable}
                  aria-disabled={!visionAvailable || undefined}
                  title={!visionAvailable ? (visionDisabledReason ?? undefined) : undefined}
                  onChange={(e) => {
                    if (!visionAvailable) return;
                    onManualVisualToggle(e.target.checked);
                  }}
                />
                {t('source.thumbnailsAndFrames')}
              </label>
              <label className="checkbox-item">
                <input
                  type="checkbox"
                  checked={draft.modalities.captions}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      modalities: { ...prev.modalities, captions: e.target.checked },
                    }))
                  }
                />
                {t('source.captionsAndTranscript')}
              </label>
            </div>
            {visionAvailable && visualAutoHint && (
              <span className="field-hint" style={{ color: 'var(--accent)' }}>
                {visualAutoHint}
              </span>
            )}
            {!hasAnyActiveModality && (
              <span className="field-hint" style={{ color: 'var(--hide)' }}>
                {t('rules.editor.enableOneModality')}
              </span>
            )}
          </div>
        </div>
      )}

      {draft.type === 'filter' && (
        <RememberRevealedControl
          checked={draft.rememberRevealed}
          rememberedCount={draft.id ? (rememberedRevealCounts?.[draft.id] ?? 0) : 0}
          wasEnabledOnSavedRule={
            Boolean(existingDraftRule && existingDraftRule.type === 'filter' && existingDraftRule.rememberRevealed)
          }
          onChange={(checked) =>
            setDraft((prev) => ({
              ...prev,
              rememberRevealed: checked,
            }))
          }
        />
      )}

      {duplicateWarning && (
        <div
          className="banner banner-warn"
          role="alert"
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10,
            flexWrap: 'wrap',
          }}
        >
          <span>{duplicateWarning.message}</span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => onLoadExistingRule(duplicateWarning.rule)}
          >
            <UiIcon name="pencil" size={12} />
            <span>{t('rules.editor.editExisting')}</span>
          </button>
        </div>
      )}

      {draftPrecedenceConflict && (
        <div className="banner banner-warn rule-conflict-banner" role="status">
          <UiIcon name="alert-triangle" size={14} />
          <span>
            {t('rule.conflict.hidePrecedence', {
              keywords: formatConflictKeywords(draftPrecedenceConflict.sharedKeywords),
            })}
          </span>
        </div>
      )}

      {!draft.modalities.visual && draft.visualAutoDisabled && (
        <div className="banner banner-soft rule-visual-auto-banner" role="status">
          <UiIcon name="image" size={14} />
          <span>{t('rule.visualAutoDisabled')}</span>
        </div>
      )}

      <button
        type="submit"
        disabled={advancedMode && !hasAnyActiveModality}
        className={`btn ${draft.type === 'filter' ? 'btn-hide' : 'btn-primary'}`}
      >
        <UiIcon
          name={draft.id ? 'check' : draft.type === 'filter' ? 'eye-off' : 'sparkles'}
          size={14}
        />
        <span>
          {draft.id
            ? t('rules.editor.saveChanges')
            : draft.type === 'filter'
              ? t('rules.editor.saveHide')
              : t('rules.editor.saveHighlight')}
        </span>
      </button>
    </form>
  );
}
