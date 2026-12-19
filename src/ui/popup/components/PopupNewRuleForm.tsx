import React from 'react';
import { useI18n } from '../../../shared/i18n/react';
import {
  findOppositeTypeKeywordConflict,
  formatConflictKeywords,
  parseRuleKeywordsInput,
} from '../../../shared/storage';
import type { Rule, RuleType, WatchContext } from '../../../shared/types';
import { UiIcon } from '../../shared/Icons';
import { RememberRevealedControl } from '../../shared/RememberRevealedControl';
import { SOURCE_OPTIONS, type ModalityKey } from '../popup-formatters';
import { GlowColorPicker } from './GlowColorPicker';
import { SourcePicker } from './SourcePicker';
import { ThresholdPicker } from './ThresholdPicker';

export interface PopupNewRuleFormProps {
  rules: Rule[];
  activeWatchContext: WatchContext | null | undefined;
  advancedMode: boolean;
  visionAvailable: boolean;
  visionDisabledReason: string | null;
  quickType: RuleType;
  setQuickType: (next: RuleType) => void;
  quickName: string;
  setQuickName: (next: string) => void;
  quickKeywords: string;
  setQuickKeywords: (next: string) => void;
  quickThreshold: number;
  setQuickThreshold: (next: number) => void;
  quickModalities: Required<Rule['modalities']>;
  onToggleQuickModality: (key: ModalityKey, nextVal: boolean) => void;
  quickVisualHint: string | null;
  quickVisualAutoDisabled: boolean;
  quickColor: string;
  setQuickColor: (next: string) => void;
  quickRememberRevealed: boolean;
  setQuickRememberRevealed: (next: boolean) => void;
  quickDuplicateWarning: string | null;
  clearQuickDuplicateWarning: () => void;
  onPrefillFromCurrentVideo: () => void;
  onSubmit: (e: React.FormEvent) => Promise<void>;
}

export function PopupNewRuleForm({
  rules,
  activeWatchContext,
  advancedMode,
  visionAvailable,
  visionDisabledReason,
  quickType,
  setQuickType,
  quickName,
  setQuickName,
  quickKeywords,
  setQuickKeywords,
  quickThreshold,
  setQuickThreshold,
  quickModalities,
  onToggleQuickModality,
  quickVisualHint,
  quickVisualAutoDisabled,
  quickColor,
  setQuickColor,
  quickRememberRevealed,
  setQuickRememberRevealed,
  quickDuplicateWarning,
  clearQuickDuplicateWarning,
  onPrefillFromCurrentVideo,
  onSubmit,
}: PopupNewRuleFormProps): React.JSX.Element {
  const { t } = useI18n();
  const quickPrecedenceConflict = findOppositeTypeKeywordConflict(rules, {
    type: quickType,
    keywords: parseRuleKeywordsInput(quickKeywords),
    enabled: true,
  });

  return (
    <div
      id="popup-panel-new-rule"
      role="tabpanel"
      aria-labelledby="popup-tab-new-rule"
      className="popup-tab-panel"
    >
      <form
        className="card popup-new-rule-form"
        onSubmit={(e) => void onSubmit(e)}
      >
        <div className="popup-new-rule-header">
          <strong className="popup-new-rule-heading">{t('newRule.heading')}</strong>
          {activeWatchContext && (
            <button
              type="button"
              className="btn btn-sm btn-ghost popup-new-rule-from-video"
              onClick={onPrefillFromCurrentVideo}
              title={activeWatchContext.title}
            >
              <UiIcon name="video" size={12} />
              <span>{t('newRule.fromVideo')}</span>
            </button>
          )}
        </div>

        <div className="segmented">
          <button
            type="button"
            className={`segmented-btn ${quickType === 'filter' ? 'segmented-btn--hide' : ''}`}
            onClick={() => {
              clearQuickDuplicateWarning();
              setQuickType('filter');
            }}
          >
            <UiIcon name="eye-off" size={13} />
            <span>{t('newRule.hideTopic')}</span>
          </button>
          <button
            type="button"
            className={`segmented-btn ${
              quickType === 'highlighter' ? 'segmented-btn--highlight' : ''
            }`}
            onClick={() => {
              clearQuickDuplicateWarning();
              setQuickRememberRevealed(false);
              setQuickType('highlighter');
            }}
          >
            <UiIcon name="sparkles" size={13} />
            <span>{t('newRule.highlightTopic')}</span>
          </button>
        </div>

        {advancedMode && (
          <input
            className="input"
            placeholder={t('newRule.labelPlaceholder')}
            value={quickName}
            onChange={(e) => setQuickName(e.target.value)}
          />
        )}

        <input
          className="input"
          placeholder={
            quickType === 'filter'
              ? t('newRule.keywordsHidePlaceholder')
              : t('newRule.keywordsHighlightPlaceholder')
          }
          value={quickKeywords}
          onChange={(e) => {
            clearQuickDuplicateWarning();
            setQuickKeywords(e.target.value);
          }}
          required
        />

        <ThresholdPicker
          threshold={quickThreshold}
          advancedMode={advancedMode}
          ariaLabelPrefix={t('newRule.ariaPrefix')}
          onChange={setQuickThreshold}
        />

        <SourcePicker
          modalities={quickModalities}
          ariaLabelPrefix={t('newRule.ariaPrefix')}
          hint={visionAvailable ? quickVisualHint : null}
          visionAvailable={visionAvailable}
          visionDisabledReason={visionDisabledReason}
          onToggle={onToggleQuickModality}
        />

        {!quickModalities.visual && quickVisualAutoDisabled && (
          <div className="banner banner-soft rule-visual-auto-banner" role="status">
            <UiIcon name="image" size={12} />
            <span>{t('rule.visualAutoDisabled')}</span>
          </div>
        )}

        {quickType === 'highlighter' && (
          <GlowColorPicker
            color={quickColor}
            ariaLabelPrefix={t('newRule.ariaPrefix')}
            onChange={setQuickColor}
          />
        )}

        {quickType === 'filter' && (
          <RememberRevealedControl
            compact
            checked={quickRememberRevealed}
            ariaLabel={`${t('newRule.ariaPrefix')} — ${t('rule.rememberRevealed.title')}`}
            onChange={setQuickRememberRevealed}
          />
        )}

        {quickDuplicateWarning && (
          <div className="banner banner-warn" role="alert" style={{ fontSize: 11.5 }}>
            <span>{quickDuplicateWarning}</span>
          </div>
        )}

        {quickPrecedenceConflict && (
          <div className="banner banner-warn rule-conflict-banner" role="status">
            <UiIcon name="alert-triangle" size={12} />
            <span>
              {t('rule.conflict.hidePrecedence', {
                keywords: formatConflictKeywords(quickPrecedenceConflict.sharedKeywords),
              })}
            </span>
          </div>
        )}

        <button
          type="submit"
          className={`btn btn-sm popup-new-rule-submit ${
            quickType === 'filter' ? 'btn-hide' : 'btn-primary'
          }`}
          disabled={
            !SOURCE_OPTIONS.some(
              (s) => quickModalities[s.key] && (s.key !== 'visual' || visionAvailable)
            )
          }
        >
          <UiIcon name={quickType === 'filter' ? 'eye-off' : 'sparkles'} size={13} />
          <span>
            {quickType === 'filter' ? t('newRule.submitHide') : t('newRule.submitHighlight')}
          </span>
        </button>
      </form>
    </div>
  );
}
