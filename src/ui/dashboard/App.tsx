import React, { useCallback, useEffect, useState } from 'react';
import {
  BUILT_IN_RULES,
  countEnabledBuiltInRules,
  type BuiltInRuleSettingKey,
} from '../../shared/builtin-rules';
import {
  createConsentAcceptedPatch,
  GEMMA_PROHIBITED_USE_URL,
  GEMMA_REQUIRED_NOTICE,
  GEMMA_TERMS_URL,
  hasAcceptedConsent,
  ISSUES_URL,
  NON_AFFILIATION_DISCLAIMER,
  PRIVACY_POLICY_URL,
  REPO_URL,
  TERMS_OF_USE_URL,
  WEBSITE_URL,
} from '../../shared/legal';
import type { UiSnapshotResponse } from '../../shared/messages';
import { saveSettings } from '../../shared/storage';
import { APP_VERSION } from '../../shared/version';
import { fetchUiSnapshot } from '../shared/api';
import { BrandIcon } from '../shared/BrandIcon';
import { ConsentGate } from '../shared/ConsentGate';
import { UiIcon } from '../shared/Icons';
import { useUiTheme } from '../shared/theme';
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
  const { resolvedTheme, toggleTheme } = useUiTheme();
  const [tab, setTab] = useState<DashboardTabKey>('rules');
  const [snapshot, setSnapshot] = useState<UiSnapshotResponse | null>(null);
  const [guideCollapsed, setGuideCollapsed] = useState<boolean>(readInitialGuideCollapsed);
  const [legalModalOpen, setLegalModalOpen] = useState<boolean>(false);
  const [acceptingConsent, setAcceptingConsent] = useState<boolean>(false);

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
    let timer: number | null = null;
    const stopPolling = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    const startPolling = () => {
      if (document.hidden || timer !== null) return;
      void refresh();
      timer = window.setInterval(
        () => {
          void refresh();
        },
        isModelTransitioning ? 300 : 2000
      );
    };
    const handleVisibilityChange = () => {
      if (document.hidden) {
        stopPolling();
      } else {
        startPolling();
      }
    };

    startPolling();
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      stopPolling();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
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

  const handleAcceptConsent = async () => {
    setAcceptingConsent(true);
    try {
      await saveSettings(createConsentAcceptedPatch());
      await refresh();
    } finally {
      setAcceptingConsent(false);
    }
  };

  if (!snapshot) {
    return (
      <div className="consent-screen">
        <div className="card muted">Getting everything ready...</div>
      </div>
    );
  }

  if (!hasAcceptedConsent(snapshot.settings)) {
    return (
      <ConsentGate
        variant="full"
        buildMode={snapshot.modelStatus.buildMode}
        busy={acceptingConsent}
        onAgree={handleAcceptConsent}
      />
    );
  }

  const advancedMode = snapshot.settings.advancedMode ?? false;
  const masterEnabled = snapshot.settings.masterEnabled ?? true;
  const enabledBuiltInCount = countEnabledBuiltInRules(snapshot.settings);
  const themeToggleLabel =
    resolvedTheme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';

  return (
    <div className={`dash-shell ${guideCollapsed ? 'dash-shell--guide-collapsed' : ''}`}>
      <aside className="dash-sidebar">
        <div>
          <div className="dash-brand-row">
            <a
              href={WEBSITE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="brand-icon-link"
              aria-label="Visit Picalu website (picalu.app)"
              title="Visit Picalu website (picalu.app)"
            >
              <BrandIcon
                size={24}
                masterEnabled={masterEnabled}
                aiEnabled={snapshot.settings.aiEnabled}
                modelState={snapshot.modelStatus.state}
              />
            </a>
            <span style={{ fontSize: 17, fontWeight: 800, letterSpacing: '-0.02em' }}>
              Picalu
            </span>
            <div className="dash-brand-actions">
              <span
                className="badge badge-neutral"
                style={{ fontSize: 11 }}
                title={`Picalu v${APP_VERSION}`}
              >
                v{APP_VERSION}
              </span>
              <button
                type="button"
                className="btn btn-sm btn-ghost btn-icon"
                onClick={toggleTheme}
                title={themeToggleLabel}
                aria-label={themeToggleLabel}
              >
                <UiIcon name={resolvedTheme === 'dark' ? 'sun' : 'moon'} size={14} />
              </button>
            </div>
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
            {masterEnabled ? 'Picalu is On' : 'Paused'}
          </span>
          <label
            className="switch switch--power"
            title={masterEnabled ? 'Pause Picalu' : 'Turn Picalu on'}
          >
            <input
              type="checkbox"
              aria-label={masterEnabled ? 'Disable Picalu' : 'Enable Picalu'}
              checked={masterEnabled}
              onChange={(e) => void toggleMaster(e.target.checked)}
            />
            <span className="switch-track">
              <span className="switch-thumb" aria-hidden="true">
                <UiIcon name="power" size={11} />
              </span>
            </span>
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
            <div className="dash-links-row">
              <a
                href={REPO_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-sm btn-ghost dash-repo-btn"
                title="Open Picalu GitHub repository"
              >
                <UiIcon name="github" size={14} />
                <span>GitHub</span>
              </a>
              <a
                href={ISSUES_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-sm btn-ghost btn-icon"
                title="Report a bug on GitHub Issues"
                aria-label="Report a bug on GitHub Issues"
              >
                <UiIcon name="bug" size={14} />
              </a>
            </div>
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
                <p>{NON_AFFILIATION_DISCLAIMER}</p>
              </section>

              <section className="legal-modal-section">
                <h3>Privacy &amp; Data Handling</h3>
                <ul>
                  <li>
                    Keyword matching and AI analysis run on your device. Picalu operates no
                    developer servers, contains no analytics, telemetry, or advertising, and sends
                    nothing to the developer.
                  </li>
                  <li>
                    When you browse <code>www.youtube.com</code>, Picalu reads YouTube pages
                    (titles, channels, descriptions, tags, categories, captions/transcripts,
                    thumbnails, and—when watch-page visual filtering is active—downscaled video
                    frames analyzed in memory and never saved). Your rules, settings, cached
                    embeddings, local Activity history of videos acted on, and toggleable diagnostic
                    logs are stored in your browser profile (<code>chrome.storage.local</code>,
                    IndexedDB, Cache Storage, and minor UI state in <code>localStorage</code>).
                  </li>
                  <li>
                    Picalu connects only to <strong>YouTube</strong> (<code>youtube.com</code>,{' '}
                    <code>i.ytimg.com</code>) to fetch public video info, captions, and thumbnails
                    (some <code>youtube.com</code> requests include your browser&apos;s YouTube
                    cookies; thumbnail requests do not; a browser network rule sets YouTube&apos;s
                    Origin/Referer on Picalu&apos;s own background requests only) and, if you
                    choose to download a Smart AI model pack in the Chrome Web Store build, to{' '}
                    <strong>Hugging Face</strong> (<code>huggingface.co</code>,{' '}
                    <code>*.huggingface.co</code>, <code>*.hf.co</code>), which receives your IP
                    address and standard request headers—never your rules, YouTube data, or
                    activity. Bundled builds do not connect to Hugging Face.
                  </li>
                  <li>
                    Rule backups and diagnostic reports are exported only when you click Export or
                    Copy and are never sent automatically. Diagnostic reports pseudonymize video
                    IDs, titles, channels, excerpts, and rule keywords by default. Optional{' '}
                    <strong>Hide Ads in Shorts</strong> (off by default) does not block ad network
                    requests; it pauses, mutes, and masks Sponsored Shorts in the page. Optional{' '}
                    <strong>Hide NSFW Content</strong> (off by default) is not a parental-control
                    tool.
                  </li>
                </ul>
                <div className="legal-modal-links">
                  <a href={PRIVACY_POLICY_URL} target="_blank" rel="noopener noreferrer">
                    Read Privacy Policy
                  </a>
                  <span className="muted" aria-hidden="true">
                    ·
                  </span>
                  <a href={TERMS_OF_USE_URL} target="_blank" rel="noopener noreferrer">
                    Read Terms of Use
                  </a>
                </div>
              </section>

              <section className="legal-modal-section">
                <h3>AI Model Licenses &amp; Use Terms</h3>
                <ul>
                  <li>
                    <strong>EmbeddingGemma-300M:</strong> {GEMMA_REQUIRED_NOTICE}. Use is also
                    subject to Section 3.2 of the{' '}
                    <a href={GEMMA_TERMS_URL} target="_blank" rel="noopener noreferrer">
                      Gemma Terms of Use
                    </a>{' '}
                    and the{' '}
                    <a href={GEMMA_PROHIBITED_USE_URL} target="_blank" rel="noopener noreferrer">
                      Gemma Prohibited Use Policy
                    </a>
                    .
                  </li>
                  <li>
                    <strong>SigLIP 2 Base:</strong> Licensed under the Apache License, Version 2.0.
                  </li>
                </ul>
              </section>

              <section className="legal-modal-section">
                <h3>Source-Available License &amp; Third-Party Open-Source Libraries</h3>
                <p>
                  Picalu is source-available (not open source) under the PolyForm Noncommercial
                  License 1.0.0; packaged Chrome Web Store distributions are governed by the Picalu
                  Terms of Use. Picalu bundles third-party open-source runtime libraries including{' '}
                  <code>@huggingface/transformers</code> (Apache-2.0), <code>onnxruntime-web</code>{' '}
                  &amp; <code>onnxruntime-common</code> (MIT), <code>React</code>,{' '}
                  <code>ReactDOM</code> &amp; <code>scheduler</code> (MIT), and{' '}
                  <code>@huggingface/jinja</code> (MIT). Complete notices and licenses are included
                  in <code>NOTICE</code> and <code>THIRD_PARTY_LICENSES.txt</code> (plus{' '}
                  <code>GEMMA_TERMS_OF_USE.txt</code> in bundled builds).
                </p>
              </section>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
