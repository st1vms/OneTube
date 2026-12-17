import React, { useState } from 'react';
import {
  BUILT_IN_RULES,
  countEnabledBuiltInRules,
  getLocalizedBuiltInRuleCategories,
  getLocalizedBuiltInRules,
  isBuiltInRuleEnabled,
  type BuiltInRuleCategory,
  type BuiltInRuleSettingKey,
} from '../../shared/builtin-rules';
import { useI18n } from '../../shared/i18n/react';
import { getModelPack, getVisionAvailability } from '../../shared/model-catalog';
import type { ExtensionSettings, ModelStatus, SurfaceType } from '../../shared/types';
import { UiIcon, type UiIconName } from '../shared/Icons';

const CATEGORY_ICONS: Record<'all' | BuiltInRuleCategory, UiIconName> = {
  all: 'layout-grid',
  ads: 'ban',
  safety: 'shield-check',
};

interface BuiltInRulesViewProps {
  settings: ExtensionSettings;
  modelStatus: ModelStatus;
  onToggleBuiltInRule: (settingKey: BuiltInRuleSettingKey, enabled: boolean) => Promise<void>;
  onOpenSmartAi: () => void;
}

export function BuiltInRulesView({
  settings,
  modelStatus,
  onToggleBuiltInRule,
  onOpenSmartAi,
}: BuiltInRulesViewProps): React.JSX.Element {
  const { t } = useI18n();
  const [selectedCategory, setSelectedCategory] = useState<'all' | BuiltInRuleCategory>('all');

  const surfaceLabels: Record<SurfaceType, string> = {
    feed: t('surface.feed'),
    sidebar: t('surface.sidebar'),
    shorts: t('surface.shorts'),
    watch: t('surface.watch'),
  };

  const categories = getLocalizedBuiltInRuleCategories(t);
  const localizedRules = getLocalizedBuiltInRules(t);
  const enabledCount = countEnabledBuiltInRules(settings);
  const filteredRules =
    selectedCategory === 'all'
      ? localizedRules
      : localizedRules.filter((rule) => rule.category === selectedCategory);

  const selectedPack = getModelPack(settings.modelPack);
  const { available: visionAvailable } = getVisionAvailability(settings, modelStatus, t);

  return (
    <>
      <div className="section-header">
        <div className="section-header-top">
          <h1 className="section-title">{t('builtin.title')}</h1>
          <div className="section-header-actions">
            <span className={`badge ${enabledCount > 0 ? 'badge-highlight' : 'badge-neutral'}`}>
              {t('builtin.enabledBadge', { enabled: enabledCount, total: BUILT_IN_RULES.length })}
            </span>
          </div>
        </div>
        <p className="section-subtitle">{t('builtin.subtitle')}</p>
      </div>

      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div className="builtin-filter-bar">
          <div>
            <strong style={{ fontSize: 14 }}>{t('builtin.selectorTitle')}</strong>
            <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
              {t('builtin.selectorDesc')}
            </div>
          </div>

          <div
            className="segmented segmented--sm builtin-category-tabs"
            role="tablist"
            aria-label={t('builtin.categoryTabsAria')}
          >
            {categories.map((cat) => {
              const active = selectedCategory === cat.key;
              return (
                <button
                  key={cat.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={`segmented-btn ${active ? 'segmented-btn--active' : ''}`}
                  onClick={() => setSelectedCategory(cat.key)}
                >
                  <UiIcon name={CATEGORY_ICONS[cat.key]} size={12} />
                  <span>{cat.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="builtin-catalog-list">
          {filteredRules.map((def) => {
            const enabled = isBuiltInRuleEnabled(def, settings);
            const showVisionHint = def.engineKind === 'hybrid' && enabled && !visionAvailable;
            return (
              <div key={def.id} className="rule-row rule-row--stack builtin-catalog-row">
                <div className="rule-row-top">
                  <div className="rule-row-info">
                    <div className="rule-row-title" style={{ flexWrap: 'wrap' }}>
                      <span
                        className={`badge ${
                          def.type === 'filter' ? 'badge-hide' : 'badge-highlight'
                        }`}
                      >
                        {def.type === 'filter' ? t('action.hide') : t('action.highlight')}
                      </span>
                      <span>{def.localizedName}</span>
                      <span
                        className={`badge ${
                          def.engineKind === 'hybrid' ? 'badge-highlight' : 'badge-neutral'
                        }`}
                      >
                        {def.localizedEngineBadgeLabel}
                      </span>
                    </div>

                    <div className="rule-row-keywords" style={{ whiteSpace: 'normal', marginTop: 6 }}>
                      {def.localizedDescription}
                    </div>

                    <div className="builtin-surface-row">
                      <span className="muted" style={{ fontSize: 11 }}>
                        {t('builtin.surfacesLabel')}
                      </span>
                      {def.surfaces.map((surface) => (
                        <span key={surface} className="badge badge-neutral builtin-surface-badge">
                          {surfaceLabels[surface]}
                        </span>
                      ))}
                    </div>
                  </div>

                  <label
                    className="switch"
                    title={
                      enabled
                        ? t('builtin.toggleDisable', { name: def.localizedName })
                        : t('builtin.toggleEnable', { name: def.localizedName })
                    }
                  >
                    <input
                      type="checkbox"
                      aria-label={def.localizedName}
                      checked={enabled}
                      onChange={(e) => void onToggleBuiltInRule(def.settingKey, e.target.checked)}
                    />
                    <span className="switch-track" />
                  </label>
                </div>

                {showVisionHint && (
                  <div className="banner banner-soft builtin-vision-banner">
                    <span>
                      {t('builtin.visionPrefix')}{' '}
                      {!settings.aiEnabled
                        ? t('builtin.visionAiOff')
                        : !selectedPack.supportsVision
                          ? t('builtin.visionTextOnly')
                          : t('builtin.visionNotReady')}
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      style={{ alignSelf: 'flex-start' }}
                      onClick={onOpenSmartAi}
                    >
                      <UiIcon name="sparkles" size={13} />
                      <span>{t('builtin.openSmartAi')}</span>
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}
