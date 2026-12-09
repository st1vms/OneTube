import React, { useCallback, useEffect, useState } from 'react';
import {
  BUILT_IN_RULES,
  countEnabledBuiltInRules,
  type BuiltInRuleSettingKey,
} from '../../shared/builtin-rules';
import type { UiSnapshotResponse } from '../../shared/messages';
import { saveSettings } from '../../shared/storage';
import { APP_VERSION } from '../../shared/version';
import { fetchUiSnapshot } from '../shared/api';
import { UiIcon } from '../shared/Icons';
import { BuiltInRulesView } from './BuiltInRulesView';
import { GuidePanel } from './GuidePanel';
import type { DashboardTabKey } from './guide-content';
import { LogsView } from './LogsView';
import { ModelsView } from './ModelsView';
import { RulesView } from './RulesView';

const GUIDE_COLLAPSED_STORAGE_KEY = 'ytai_dash_guide_collapsed';

function readInitialGuideCollapsed(): boolean {
  try {
    return window.localStorage.getItem(GUIDE_COLLAPSED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function DashboardApp(): React.JSX.Element {
  const [tab, setTab] = useState<DashboardTabKey>('rules');
  const [snapshot, setSnapshot] = useState<UiSnapshotResponse | null>(null);
  const [guideCollapsed, setGuideCollapsed] = useState<boolean>(readInitialGuideCollapsed);

  const handleToggleGuideCollapsed = useCallback((collapsed: boolean) => {
    setGuideCollapsed(collapsed);
    try {
      window.localStorage.setItem(GUIDE_COLLAPSED_STORAGE_KEY, collapsed ? '1' : '0');
    } catch {
      // Ignore storage errors in restricted contexts
    }
  }, []);

  const refresh = useCallback(async () => {
    try {
      const data = await fetchUiSnapshot();
      setSnapshot(data);
    } catch {
      // Extension background initializing
    }
  }, []);

  const isModelTransitioning =
    snapshot?.modelStatus.state === 'downloading' ||
    snapshot?.modelStatus.state === 'loading' ||
    snapshot?.modelStatus.state === 'deleting';

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(
      () => {
        void refresh();
      },
      isModelTransitioning ? 300 : 2000
    );
    return () => window.clearInterval(timer);
  }, [refresh, isModelTransitioning]);

  const toggleMaster = async (enabled: boolean) => {
    await saveSettings({ masterEnabled: enabled });
    await refresh();
  };

  const toggleAdvancedMode = async (enabled: boolean) => {
    await saveSettings({ advancedMode: enabled });
    await refresh();
  };

  const toggleBuiltInRule = async (settingKey: BuiltInRuleSettingKey, enabled: boolean) => {
    await saveSettings({ [settingKey]: enabled });
    await refresh();
  };

  const advancedMode = snapshot?.settings.advancedMode ?? false;
  const masterEnabled = snapshot?.settings.masterEnabled ?? true;
  const enabledBuiltInCount = snapshot ? countEnabledBuiltInRules(snapshot.settings) : 0;

  return (
    <div className={`dash-shell ${guideCollapsed ? 'dash-shell--guide-collapsed' : ''}`}>
      <aside className="dash-sidebar">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span
              className={`status-dot ${masterEnabled ? 'status-dot--on' : 'status-dot--off'}`}
            />
            <span style={{ fontSize: 17, fontWeight: 800, letterSpacing: '-0.02em' }}>
              YoutubeOne
            </span>
            <span
              className="badge badge-neutral"
              style={{ marginLeft: 'auto', fontSize: 11 }}
              title={`YoutubeOne v${APP_VERSION}`}
            >
              v{APP_VERSION}
            </span>
          </div>
          <div className="muted" style={{ fontSize: 12, marginTop: 3 }}>
            Private, on-device YouTube AI filter &amp; highlighter
          </div>
        </div>

        <div
          className="card-soft"
          style={{
            padding: '11px 12px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <span style={{ fontWeight: 600, fontSize: 13 }}>
            {masterEnabled ? 'YoutubeOne is On' : 'Paused'}
          </span>
          <label className="switch">
            <input
              type="checkbox"
              checked={masterEnabled}
              onChange={(e) => void toggleMaster(e.target.checked)}
            />
            <span className="switch-track" />
          </label>
        </div>

        <nav className="dash-nav">
          <button
            type="button"
            className={`dash-nav-btn ${tab === 'rules' ? 'dash-nav-btn--active' : ''}`}
            onClick={() => setTab('rules')}
          >
            <UiIcon name="list-filter" size={16} />
            <span className="dash-nav-label">
              My Topics {snapshot && snapshot.rules.length > 0 ? `(${snapshot.rules.length})` : ''}
            </span>
          </button>
          <button
            type="button"
            className={`dash-nav-btn ${tab === 'builtin' ? 'dash-nav-btn--active' : ''}`}
            onClick={() => setTab('builtin')}
          >
            <UiIcon name="shield-check" size={16} />
            <span className="dash-nav-label">
              Built-in Rules
              {enabledBuiltInCount > 0 ? ` (${enabledBuiltInCount}/${BUILT_IN_RULES.length})` : ''}
            </span>
          </button>
          <button
            type="button"
            className={`dash-nav-btn ${tab === 'models' ? 'dash-nav-btn--active' : ''}`}
            onClick={() => setTab('models')}
          >
            <UiIcon name="sparkles" size={16} />
            <span className="dash-nav-label">Smart AI</span>
          </button>
          <button
            type="button"
            className={`dash-nav-btn ${tab === 'logs' ? 'dash-nav-btn--active' : ''}`}
            onClick={() => setTab('logs')}
          >
            <UiIcon name="activity" size={16} />
            <span className="dash-nav-label">
              {advancedMode ? 'Activity & Diagnostics' : 'Recent Activity'}
            </span>
          </button>
        </nav>

        <div style={{ marginTop: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
          {snapshot?.modelStatus.state === 'not_downloaded' && tab !== 'models' && (
            <div className="banner banner-soft" style={{ padding: 10 }}>
              <span>Enable Smart AI to understand related topics &amp; thumbnails.</span>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => setTab('models')}
              >
                <UiIcon name="sparkles" size={13} />
                <span>Set up Smart AI</span>
              </button>
            </div>
          )}

          {advancedMode && snapshot && (
            <div
              className="card-soft"
              style={{
                padding: 11,
                fontSize: 12,
                display: 'flex',
                flexDirection: 'column',
                gap: 5,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span className="muted">Backend</span>
                <strong>{snapshot.modelStatus.activeBackend}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span className="muted">Model state</span>
                <strong>{snapshot.modelStatus.state}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span className="muted">Avg latency</span>
                <strong>{snapshot.stats.avgInferenceMs} ms</strong>
              </div>
            </div>
          )}

          <div
            className="card-soft"
            style={{
              padding: '11px 12px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <div>
              <div style={{ fontWeight: 600, fontSize: 12 }}>Advanced mode</div>
              <div className="muted" style={{ fontSize: 11 }}>
                {advancedMode ? 'All controls visible' : 'Tuning & dev tools'}
              </div>
            </div>
            <label className="switch">
              <input
                type="checkbox"
                checked={advancedMode}
                onChange={(e) => void toggleAdvancedMode(e.target.checked)}
              />
              <span className="switch-track" />
            </label>
          </div>
        </div>
      </aside>

      <main className="dash-main">
        {guideCollapsed && (
          <div className="dash-guide-reopen">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => handleToggleGuideCollapsed(false)}
              aria-expanded="false"
              aria-controls="dash-guide-panel"
            >
              <UiIcon name="book-open" size={13} />
              <span>Show Guide &amp; Tips</span>
            </button>
          </div>
        )}
        {!snapshot ? (
          <div className="card muted">Getting everything ready...</div>
        ) : tab === 'rules' ? (
          <RulesView
            rules={snapshot.rules}
            settings={snapshot.settings}
            modelStatus={snapshot.modelStatus}
            advancedMode={advancedMode}
            onRefresh={refresh}
          />
        ) : tab === 'builtin' ? (
          <BuiltInRulesView
            settings={snapshot.settings}
            modelStatus={snapshot.modelStatus}
            onToggleBuiltInRule={toggleBuiltInRule}
            onOpenSmartAi={() => setTab('models')}
          />
        ) : tab === 'models' ? (
          <ModelsView
            settings={snapshot.settings}
            modelStatus={snapshot.modelStatus}
            cacheStats={snapshot.cacheStats}
            advancedMode={advancedMode}
            onRefresh={refresh}
          />
        ) : (
          <LogsView
            stats={snapshot.stats}
            settings={snapshot.settings}
            modelStatus={snapshot.modelStatus}
            rules={snapshot.rules}
            cacheStats={snapshot.cacheStats}
            advancedMode={advancedMode}
            onRefreshSnapshot={refresh}
          />
        )}
      </main>

      {!guideCollapsed && (
        <GuidePanel
          activeTab={tab}
          advancedMode={advancedMode}
          collapsed={false}
          onToggleCollapsed={handleToggleGuideCollapsed}
          onEnableAdvancedMode={() => toggleAdvancedMode(true)}
        />
      )}
    </div>
  );
}
