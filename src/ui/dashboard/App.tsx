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
  const [legalModalOpen, setLegalModalOpen] = useState<boolean>(false);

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

  useEffect(() => {
    if (!legalModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLegalModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [legalModalOpen]);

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
              OneTube
            </span>
            <span
              className="badge badge-neutral"
              style={{ marginLeft: 'auto', fontSize: 11 }}
              title={`OneTube v${APP_VERSION}`}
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
            {masterEnabled ? 'OneTube is On' : 'Paused'}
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

          <div className="dash-legal-footer">
            <button
              type="button"
              className="btn btn-sm btn-ghost dash-legal-btn"
              onClick={() => setLegalModalOpen(true)}
            >
              <UiIcon name="file-text" size={13} />
              <span>Privacy &amp; Legal</span>
            </button>
            <div className="dash-legal-disclaimer">
              Not affiliated with Google LLC or YouTube.
            </div>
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

      {legalModalOpen && (
        <div
          className="legal-modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setLegalModalOpen(false);
            }
          }}
        >
          <div
            className="legal-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="legal-modal-title"
          >
            <div className="legal-modal-header">
              <h2 id="legal-modal-title" className="legal-modal-title">
                <UiIcon name="file-text" size={16} />
                <span>Privacy, Terms &amp; Licenses</span>
              </h2>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                aria-label="Close Privacy and Legal dialog"
                onClick={() => setLegalModalOpen(false)}
              >
                <UiIcon name="x" size={14} />
                <span>Close</span>
              </button>
            </div>

            <div className="legal-modal-body">
              <section className="legal-modal-section">
                <h3>Independent Extension Disclaimer</h3>
                <p>
                  OneTube is an independent third-party browser extension and is not affiliated
                  with, endorsed by, or sponsored by Google LLC or YouTube. YouTube™ is a
                  registered trademark of Google LLC.
                </p>
              </section>

              <section className="legal-modal-section">
                <h3>Privacy &amp; Local Processing</h3>
                <ul>
                  <li>
                    All rules, activity logs, embeddings, and AI inference run 100% locally on your
                    device in browser storage (<code>chrome.storage.local</code>, IndexedDB, and
                    Cache Storage). OneTube has zero developer telemetry or remote analytics.
                  </li>
                  <li>
                    Network requests are limited strictly to YouTube metadata/thumbnails (
                    <code>youtube.com</code>, <code>i.ytimg.com</code>) and opt-in public AI model
                    weight downloads from Hugging Face Hub (<code>huggingface.co</code>) with no
                    user data sent.
                  </li>
                  <li>
                    Diagnostic exports replace video IDs, titles, channels, and rule keywords with
                    pseudonyms by default. Optional <strong>Hide Ads in Shorts</strong> does not
                    block ad network requests; it only pauses, mutes, and masks Sponsored Shorts in
                    the page.
                  </li>
                </ul>
              </section>

              <section className="legal-modal-section">
                <h3>AI Model Licenses &amp; Use Terms</h3>
                <ul>
                  <li>
                    <strong>EmbeddingGemma-300M:</strong> Gemma is provided under and subject to
                    the Gemma Terms of Use found at <code>ai.google.dev/gemma/terms</code>. Use is
                    also subject to Section 3.2 and the Gemma Prohibited Use Policy (
                    <code>ai.google.dev/gemma/prohibited_use_policy</code>).
                  </li>
                  <li>
                    <strong>SigLIP 2 Base:</strong> Licensed under the Apache License, Version 2.0.
                  </li>
                </ul>
              </section>

              <section className="legal-modal-section">
                <h3>Open-Source Libraries &amp; Software License</h3>
                <p>
                  OneTube bundles <code>@huggingface/transformers</code> (Apache-2.0),{' '}
                  <code>onnxruntime-web</code> &amp; <code>onnxruntime-common</code> (MIT),{' '}
                  <code>React</code> &amp; <code>ReactDOM</code> (MIT), and{' '}
                  <code>@huggingface/jinja</code> (MIT). The source repository is licensed under
                  PolyForm Noncommercial 1.0.0; Chrome Web Store distributions are governed by the
                  OneTube Terms of Use. Complete notices are included in <code>NOTICE</code> and{' '}
                  <code>THIRD_PARTY_LICENSES.txt</code>.
                </p>
              </section>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
