import React from 'react';
import {
  BUILT_IN_RULES,
  countEnabledBuiltInRules,
  getLocalizedBuiltInRules,
  isBuiltInRuleEnabled,
  type BuiltInRuleSettingKey,
} from '../../../shared/builtin-rules';
import { useI18n } from '../../../shared/i18n/react';
import type { ExtensionSettings } from '../../../shared/types';

export interface PopupBuiltInRulesProps {
  settings: ExtensionSettings;
  visionActive: boolean;
  onToggleBuiltInRule: (settingKey: BuiltInRuleSettingKey, enabled: boolean) => Promise<void>;
}

export function PopupBuiltInRules({
  settings,
  visionActive,
  onToggleBuiltInRule,
}: PopupBuiltInRulesProps): React.JSX.Element {
  const { t } = useI18n();
  const enabledBuiltInCount = countEnabledBuiltInRules(settings);
  const localizedBuiltInRules = getLocalizedBuiltInRules(t);

  return (
    <div
      id="popup-panel-builtin"
      role="tabpanel"
      aria-labelledby="popup-tab-builtin"
      className="popup-tab-panel"
    >
      <div className="popup-section-header">
        <span className="field-label">{t('builtin.heading')}</span>
        <span
          className={`badge ${enabledBuiltInCount > 0 ? 'badge-highlight' : 'badge-neutral'}`}
        >
          {t('builtin.activeCount', {
            enabled: enabledBuiltInCount,
            total: BUILT_IN_RULES.length,
          })}
        </span>
      </div>

      <div id="popup-builtin-rules" className="popup-builtin-list">
        {localizedBuiltInRules.map((def) => {
          const enabled = isBuiltInRuleEnabled(def, settings);
          const showVisionNote = def.engineKind === 'hybrid' && enabled && !visionActive;
          return (
            <div key={def.id} className="popup-builtin-card">
              <div className="builtin-item-top">
                <div className="rule-row-info">
                  <div className="rule-row-title">
                    <span
                      className={`badge ${
                        def.type === 'filter' ? 'badge-hide' : 'badge-highlight'
                      }`}
                    >
                      {def.type === 'filter' ? t('action.hide') : t('action.highlight')}
                    </span>
                    <span>{def.localizedName}</span>
                    <span className="badge badge-neutral builtin-surface-badge">
                      {def.localizedPopupSurfaceLabel}
                    </span>
                  </div>
                  <div className="rule-row-keywords" style={{ whiteSpace: 'normal' }}>
                    {def.localizedShortDescription}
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
              {showVisionNote && (
                <div className="builtin-ai-note">{t('builtin.visionNote')}</div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
