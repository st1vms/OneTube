import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { LocalePreference } from '../../shared/i18n/locales';
import { I18nProvider, useHasI18nProvider, useI18n } from '../../shared/i18n/react';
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
import { LanguageSelect } from '../shared/LanguageSelect';
import { useUiTheme } from '../shared/theme';
import { BuiltInRulesView } from './BuiltInRulesView';
import { DashboardToastStack, useDashboardToast } from './DashboardToast';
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

const DASHBOARD_NAMESPACES = ['common', 'dashboard', 'guide'] as const;

export function DashboardApp(): React.JSX.Element {
  const hasProvider = useHasI18nProvider();
  const [snapshot, setSnapshot] = useState<UiSnapshotResponse | null>(null);
  const [localPref, setLocalPref] = useState<LocalePreference | undefined>(undefined);
  const lastServerLangRef = useRef<LocalePreference | undefined>(undefined);
  const lastLocalWriteAtRef = useRef(0);

  const handleLocalLanguageChange = useCallback((next: LocalePreference) => {
    lastLocalWriteAtRef.current = Date.now();
    lastServerLangRef.current = next;
    setLocalPref(next);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const data = await fetchUiSnapshot();
      setSnapshot(data);
      const serverLang = data.settings.language;
      if (
        serverLang !== lastServerLangRef.current &&
        Date.now() - lastLocalWriteAtRef.current > 2500
      ) {
        lastServerLangRef.current = serverLang;
        setLocalPref(serverLang);
      }
    } catch {
      // Extension background initializing
    }
  }, []);

  const effectivePref = localPref ?? snapshot?.settings.language;

  if (hasProvider) {
    return (
      <DashboardAppInner
        snapshot={snapshot}
        refresh={refresh}
        onLanguageChange={handleLocalLanguageChange}
      />
    );
  }

  return (
    <I18nProvider
      namespaces={DASHBOARD_NAMESPACES}
      preference={effectivePref}
      onPreferenceChange={handleLocalLanguageChange}
    >
      <DashboardAppInner
        snapshot={snapshot}
        refresh={refresh}
        onLanguageChange={handleLocalLanguageChange}
      />
    </I18nProvider>
  );
}

interface DashboardAppInnerProps {
  snapshot: UiSnapshotResponse | null;
  refresh: () => Promise<void>;
  onLanguageChange: (next: LocalePreference) => void;
}

function DashboardAppInner({
  snapshot,
  refresh,
  onLanguageChange,
}: DashboardAppInnerProps): React.JSX.Element {
  const { locale, t } = useI18n();
  const { resolvedTheme, toggleTheme } = useUiTheme();
  const [tab, setTab] = useState<DashboardTabKey>('rules');
  const [guideCollapsed, setGuideCollapsed] = useState<boolean>(readInitialGuideCollapsed);
  const [legalModalOpen, setLegalModalOpen] = useState<boolean>(false);
  const [acceptingConsent, setAcceptingConsent] = useState<boolean>(false);
  const { toasts, showToast, dismissToast } = useDashboardToast();

  const handleToggleGuideCollapsed = useCallback((collapsed: boolean) => {
    setGuideCollapsed(collapsed);
    try {
      window.localStorage.setItem(GUIDE_COLLAPSED_STORAGE_KEY, collapsed ? '1' : '0');
    } catch {
      // Ignore storage errors in restricted contexts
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
        <div className="card muted">{t('app.loading')}</div>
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
        onLanguageChange={async (next) => {
          onLanguageChange(next);
          await refresh();
        }}
      />
    );
  }

  const advancedMode = snapshot.settings.advancedMode ?? false;
  const masterEnabled = snapshot.settings.masterEnabled ?? true;
  const enabledBuiltInCount = countEnabledBuiltInRules(snapshot.settings);
  const themeToggleLabel =
    resolvedTheme === 'dark' ? t('theme.toLight') : t('theme.toDark');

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
              aria-label={t('sidebar.visitWebsite')}
              title={t('sidebar.visitWebsite')}
            >
              <BrandIcon
                size={24}
                masterEnabled={masterEnabled}
                aiEnabled={snapshot.settings.aiEnabled}
                modelState={snapshot.modelStatus.state}
              />
            </a>
            <span style={{ fontSize: 17, fontWeight: 800, letterSpacing: '-0.02em' }}>
              {t('app.name')}
            </span>
            <div className="dash-brand-actions">
              <span
                className="badge badge-neutral"
                style={{ fontSize: 11 }}
                title={`${t('app.name')} v${APP_VERSION}`}
              >
                v{APP_VERSION}
              </span>
              <LanguageSelect
                compact
                placement="down"
                className="lang-picker--dash"
                onChanged={async (next) => {
                  onLanguageChange(next);
                  await refresh();
                }}
              />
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
            {t('app.tagline')}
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
            {masterEnabled ? t('sidebar.statusOn') : t('sidebar.statusPaused')}
          </span>
          <label
            className="switch switch--power"
            title={masterEnabled ? t('sidebar.pauseTitle') : t('sidebar.turnOnTitle')}
          >
            <input
              type="checkbox"
              aria-label={masterEnabled ? t('sidebar.disableAria') : t('sidebar.enableAria')}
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
              {t('sidebar.nav.topics')}{' '}
              {snapshot && snapshot.rules.length > 0 ? `(${snapshot.rules.length})` : ''}
            </span>
          </button>
          <button
            type="button"
            className={`dash-nav-btn ${tab === 'builtin' ? 'dash-nav-btn--active' : ''}`}
            onClick={() => setTab('builtin')}
          >
            <UiIcon name="shield-check" size={16} />
            <span className="dash-nav-label">
              {t('sidebar.nav.builtin')}
              {enabledBuiltInCount > 0 ? ` (${enabledBuiltInCount}/${BUILT_IN_RULES.length})` : ''}
            </span>
          </button>
          <button
            type="button"
            className={`dash-nav-btn ${tab === 'models' ? 'dash-nav-btn--active' : ''}`}
            onClick={() => setTab('models')}
          >
            <UiIcon name="sparkles" size={16} />
            <span className="dash-nav-label">{t('sidebar.nav.models')}</span>
          </button>
          <button
            type="button"
            className={`dash-nav-btn ${tab === 'logs' ? 'dash-nav-btn--active' : ''}`}
            onClick={() => setTab('logs')}
          >
            <UiIcon name="activity" size={16} />
            <span className="dash-nav-label">
              {advancedMode ? t('sidebar.nav.activityDiagnostics') : t('sidebar.nav.activity')}
            </span>
          </button>
        </nav>

        <div style={{ marginTop: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
          {snapshot?.modelStatus.state === 'not_downloaded' && tab !== 'models' && (
            <div className="banner banner-soft" style={{ padding: 10 }}>
              <span>{t('sidebar.setupSmartAiText')}</span>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => setTab('models')}
              >
                <UiIcon name="sparkles" size={13} />
                <span>{t('sidebar.setupSmartAiBtn')}</span>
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
                <span className="muted">{t('sidebar.backend')}</span>
                <strong>{snapshot.modelStatus.activeBackend}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span className="muted">{t('sidebar.modelState')}</span>
                <strong>{snapshot.modelStatus.state}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span className="muted">{t('sidebar.avgLatency')}</span>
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
              <div style={{ fontWeight: 600, fontSize: 12 }}>{t('sidebar.advancedMode')}</div>
              <div className="muted" style={{ fontSize: 11 }}>
                {advancedMode ? t('sidebar.advancedOn') : t('sidebar.advancedOff')}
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
              <span>{t('sidebar.privacyLegal')}</span>
            </button>
            <div className="dash-links-row">
              <a
                href={REPO_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-sm btn-ghost dash-repo-btn"
                title={t('sidebar.githubTitle')}
              >
                <UiIcon name="github" size={14} />
                <span>{t('sidebar.github')}</span>
              </a>
              <a
                href={ISSUES_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-sm btn-ghost btn-icon"
                title={t('sidebar.issuesTitle')}
                aria-label={t('sidebar.issuesTitle')}
              >
                <UiIcon name="bug" size={14} />
              </a>
            </div>
            <div className="dash-legal-disclaimer">{t('app.nonAffiliationShort')}</div>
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
              <span>{t('guide.showBtn')}</span>
            </button>
          </div>
        )}
        {!snapshot ? (
          <div className="card muted">{t('app.loading')}</div>
        ) : tab === 'rules' ? (
          <RulesView
            rules={snapshot.rules}
            settings={snapshot.settings}
            modelStatus={snapshot.modelStatus}
            advancedMode={advancedMode}
            onRefresh={refresh}
            onShowToast={showToast}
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
            onShowToast={showToast}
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
            onShowToast={showToast}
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
                <span>{t('legal.title')}</span>
              </h2>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                aria-label={t('legal.closeAria')}
                onClick={() => setLegalModalOpen(false)}
              >
                <UiIcon name="x" size={14} />
                <span>{t('action.close')}</span>
              </button>
            </div>

            <div className="legal-modal-body">
              <section className="legal-modal-section">
                <h3>{t('legal.section.disclaimer')}</h3>
                <p>
                  {locale === 'en' ? NON_AFFILIATION_DISCLAIMER : t('app.nonAffiliationFull')}
                </p>
              </section>

              <section className="legal-modal-section">
                <h3>{t('legal.section.privacy')}</h3>
                <ul>
                  <li>{t('legal.privacy.item1')}</li>
                  <li>{t('legal.privacy.item2')}</li>
                  <li>{t('legal.privacy.item3')}</li>
                  <li>{t('legal.privacy.item4')}</li>
                </ul>
                <div className="legal-modal-links">
                  <a href={PRIVACY_POLICY_URL} target="_blank" rel="noopener noreferrer">
                    {t('legal.readPrivacy')}
                  </a>
                  <span className="muted" aria-hidden="true">
                    ·
                  </span>
                  <a href={TERMS_OF_USE_URL} target="_blank" rel="noopener noreferrer">
                    {t('legal.readTerms')}
                  </a>
                </div>
              </section>

              <section className="legal-modal-section">
                <h3>{t('legal.section.models')}</h3>
                <ul>
                  <li>
                    <strong>EmbeddingGemma-300M:</strong> {GEMMA_REQUIRED_NOTICE}.{' '}
                    {locale !== 'en' && (
                      <>
                        <span>({t('app.gemmaNoticeHelper')}) </span>
                      </>
                    )}
                    <a href={GEMMA_TERMS_URL} target="_blank" rel="noopener noreferrer">
                      {t('legal.models.gemmaLink')}
                    </a>{' '}
                    ·{' '}
                    <a href={GEMMA_PROHIBITED_USE_URL} target="_blank" rel="noopener noreferrer">
                      {t('legal.models.gemmaProhibitedLink')}
                    </a>
                    .
                  </li>
                  <li>
                    <strong>SigLIP 2 Base:</strong> {t('legal.models.siglip')}
                  </li>
                </ul>
              </section>

              <section className="legal-modal-section">
                <h3>{t('legal.section.source')}</h3>
                <p>{t('legal.source.body')}</p>
              </section>
            </div>
          </div>
        </div>
      )}

      <DashboardToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
