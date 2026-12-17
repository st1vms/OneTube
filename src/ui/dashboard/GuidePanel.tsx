import React, { useEffect, useState } from 'react';
import { useI18n } from '../../shared/i18n/react';
import { UiIcon, type UiIconName } from '../shared/Icons';
import {
  getLocalizedGlobalQuickTips,
  getLocalizedTabGuide,
  type DashboardTabKey,
  type GuideSection,
} from './guide-content';

const GUIDE_TAB_ICONS: Record<DashboardTabKey, UiIconName> = {
  rules: 'list-filter',
  builtin: 'shield-check',
  models: 'sparkles',
  logs: 'activity',
};

interface GuidePanelProps {
  activeTab: DashboardTabKey;
  advancedMode: boolean;
  collapsed: boolean;
  onToggleCollapsed: (collapsed: boolean) => void;
  onEnableAdvancedMode?: () => Promise<void>;
}

const GUIDE_TAB_ORDER: DashboardTabKey[] = ['rules', 'builtin', 'models', 'logs'];

function badgeToneClass(tone: GuideSection['badgeTone']): string {
  switch (tone) {
    case 'highlight':
      return 'badge-highlight';
    case 'hide':
      return 'badge-hide';
    case 'success':
      return 'badge-success';
    case 'warn':
      return 'badge-warn';
    default:
      return 'badge-neutral';
  }
}

export function GuidePanel({
  activeTab,
  advancedMode,
  collapsed,
  onToggleCollapsed,
  onEnableAdvancedMode,
}: GuidePanelProps): React.JSX.Element {
  const { t } = useI18n();
  // Follow the active Dashboard tab automatically, while still allowing users
  // to peek at another tab's guide without leaving an unsaved draft.
  const [viewedTab, setViewedTab] = useState<DashboardTabKey>(activeTab);

  useEffect(() => {
    setViewedTab(activeTab);
  }, [activeTab]);

  if (collapsed) {
    return (
      <div className="dash-guide-reopen">
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => onToggleCollapsed(false)}
          aria-expanded="false"
          aria-controls="dash-guide-panel"
        >
          <UiIcon name="book-open" size={13} />
          <span>{t('guide.showBtn')}</span>
        </button>
      </div>
    );
  }

  const guide = getLocalizedTabGuide(viewedTab, t);
  const quickTips = getLocalizedGlobalQuickTips(t);
  const visibleSections = guide.sections.filter((sec) => !sec.advancedOnly || advancedMode);
  const hiddenAdvancedSections = guide.sections.filter((sec) => sec.advancedOnly && !advancedMode);

  return (
    <aside
      id="dash-guide-panel"
      className="dash-guide"
      aria-label={t('guide.aria')}
    >
      <div className="dash-guide-header">
        <div>
          <div className="dash-guide-eyebrow">{t('guide.eyebrow')}</div>
          <h2 className="dash-guide-title">{guide.heading}</h2>
        </div>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          onClick={() => onToggleCollapsed(true)}
          aria-expanded="true"
          aria-controls="dash-guide-panel"
          title={t('guide.hideTitle')}
        >
          <UiIcon name="panel-right-close" size={13} />
          <span>{t('guide.hideBtn')}</span>
        </button>
      </div>

      <p className="dash-guide-intro">{guide.intro}</p>

      <div className="segmented segmented--sm dash-guide-tabs" role="tablist" aria-label={t('guide.tabsAria')}>
        {GUIDE_TAB_ORDER.map((tabKey) => {
          const spec = getLocalizedTabGuide(tabKey, t);
          const isSelected = viewedTab === tabKey;
          return (
            <button
              key={tabKey}
              type="button"
              role="tab"
              aria-selected={isSelected}
              className={`segmented-btn ${isSelected ? 'segmented-btn--active' : ''}`}
              onClick={() => setViewedTab(tabKey)}
            >
              <UiIcon name={GUIDE_TAB_ICONS[tabKey]} size={11} />
              <span>{spec.shortLabel}</span>
            </button>
          );
        })}
      </div>

      <div className="dash-guide-sections">
        {visibleSections.map((section) => (
          <details
            key={`${viewedTab}:${section.id}`}
            className="dash-guide-card"
            open={section.defaultOpen !== false}
          >
            <summary className="dash-guide-card-summary">
              <span className="dash-guide-card-title">{section.title}</span>
              {section.badge && (
                <span className={`badge ${badgeToneClass(section.badgeTone)}`}>
                  {section.badge}
                </span>
              )}
            </summary>
            <div className="dash-guide-card-body">
              {section.summary && <p className="dash-guide-card-desc">{section.summary}</p>}
              <ul className="dash-guide-list">
                {section.items.map((item, idx) => (
                  <li key={idx}>
                    {item.label && <strong>{item.label}: </strong>}
                    <span>{item.text}</span>
                  </li>
                ))}
              </ul>
            </div>
          </details>
        ))}

        {hiddenAdvancedSections.length > 0 && (
          <div className="dash-guide-callout">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <strong style={{ fontSize: 12 }}>{t('guide.advancedCalloutTitle')}</strong>
              <span className="badge badge-highlight">{t('guide.advancedBadge')}</span>
            </div>
            <p className="muted" style={{ margin: 0, fontSize: 12 }}>
              {t('guide.advancedCalloutBody', {
                sections: hiddenAdvancedSections.map((s) => s.title).join(', '),
              })}
            </p>
            {onEnableAdvancedMode && (
              <button
                type="button"
                className="btn btn-sm"
                style={{ alignSelf: 'flex-start' }}
                onClick={() => void onEnableAdvancedMode()}
              >
                <UiIcon name="sliders" size={13} />
                <span>{t('guide.enableAdvancedBtn')}</span>
              </button>
            )}
          </div>
        )}
      </div>

      <div className="dash-guide-footer">
        <div className="dash-guide-footer-title">{t('guide.alwaysHandy')}</div>
        <ul className="dash-guide-list dash-guide-list--compact">
          {quickTips.map((tip, idx) => (
            <li key={idx}>
              {tip.label && <strong>{tip.label}: </strong>}
              <span>{tip.text}</span>
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}
