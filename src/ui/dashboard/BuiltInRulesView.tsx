import React, { useState } from 'react';
import {
  BUILT_IN_RULE_CATEGORIES,
  BUILT_IN_RULES,
  countEnabledBuiltInRules,
  isBuiltInRuleEnabled,
  type BuiltInRuleCategory,
  type BuiltInRuleSettingKey,
} from '../../shared/builtin-rules';
import { getModelPack } from '../../shared/model-catalog';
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

const SURFACE_LABELS: Record<SurfaceType, string> = {
  feed: 'Feed & Search',
  sidebar: 'Up Next',
  shorts: 'Shorts',
  watch: 'Watch',
};

export function BuiltInRulesView({
  settings,
  modelStatus,
  onToggleBuiltInRule,
  onOpenSmartAi,
}: BuiltInRulesViewProps): React.JSX.Element {
  const [selectedCategory, setSelectedCategory] = useState<'all' | BuiltInRuleCategory>('all');

  const enabledCount = countEnabledBuiltInRules(settings);
  const filteredRules =
    selectedCategory === 'all'
      ? BUILT_IN_RULES
      : BUILT_IN_RULES.filter((rule) => rule.category === selectedCategory);

  const selectedPack = getModelPack(settings.modelPack);
  const visionAvailable =
    settings.aiEnabled &&
    selectedPack.supportsVision &&
    (modelStatus.state === 'ready'
      ? Boolean(modelStatus.visionReady)
      : modelStatus.state === 'downloading' || modelStatus.state === 'loading');

  return (
    <>
      <div className="section-header">
        <div className="section-header-top">
          <h1 className="section-title">Built-in Rules</h1>
          <div className="section-header-actions">
            <span className={`badge ${enabledCount > 0 ? 'badge-highlight' : 'badge-neutral'}`}>
              {enabledCount} of {BUILT_IN_RULES.length} enabled
            </span>
          </div>
        </div>
        <p className="section-subtitle">
          Ready-to-use filters maintained by YoutubeOne. Toggle them on or off anytime—updates
          apply live to open YouTube tabs without cluttering My Topics.
        </p>
      </div>

      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div className="builtin-filter-bar">
          <div>
            <strong style={{ fontSize: 14 }}>Built-in Rule Selector</strong>
            <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
              All built-in rules run 100% locally and can also be toggled from the toolbar popup.
            </div>
          </div>

          <div
            className="segmented segmented--sm builtin-category-tabs"
            role="tablist"
            aria-label="Filter built-in rules by category"
          >
            {BUILT_IN_RULE_CATEGORIES.map((cat) => {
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
                        {def.type === 'filter' ? 'Hide' : 'Highlight'}
                      </span>
                      <span>{def.name}</span>
                      <span
                        className={`badge ${
                          def.engineKind === 'hybrid' ? 'badge-highlight' : 'badge-neutral'
                        }`}
                      >
                        {def.engineBadgeLabel}
                      </span>
                    </div>

                    <div className="rule-row-keywords" style={{ whiteSpace: 'normal', marginTop: 6 }}>
                      {def.description}
                    </div>

                    <div className="builtin-surface-row">
                      <span className="muted" style={{ fontSize: 11 }}>
                        Surfaces:
                      </span>
                      {def.surfaces.map((surface) => (
                        <span key={surface} className="badge badge-neutral builtin-surface-badge">
                          {SURFACE_LABELS[surface]}
                        </span>
                      ))}
                    </div>
                  </div>

                  <label
                    className="switch"
                    title={enabled ? `Disable ${def.name}` : `Enable ${def.name}`}
                  >
                    <input
                      type="checkbox"
                      aria-label={def.name}
                      checked={enabled}
                      onChange={(e) => void onToggleBuiltInRule(def.settingKey, e.target.checked)}
                    />
                    <span className="switch-track" />
                  </label>
                </div>

                {showVisionHint && (
                  <div className="banner banner-soft builtin-vision-banner">
                    <span>
                      YouTube 18+ age-restricted flags and text/caption screening are active now.{' '}
                      {!settings.aiEnabled
                        ? 'Turn on Smart AI with a Visual pack to also screen thumbnails and live Watch frames.'
                        : !selectedPack.supportsVision
                          ? 'Switch to Recommended (Smart & Visual) to also screen thumbnails and live Watch frames.'
                          : 'Set up Visual Smart AI to also screen thumbnails and live Watch frames.'}
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      style={{ alignSelf: 'flex-start' }}
                      onClick={onOpenSmartAi}
                    >
                      <UiIcon name="sparkles" size={13} />
                      <span>Open Smart AI</span>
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
