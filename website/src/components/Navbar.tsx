import React, { useEffect, useState } from 'react';
import {
  SUPPORTED_LOCALES,
  SupportedLocale,
  getLocaleMeta,
  isSupportedLocale,
} from '../../../src/shared/i18n/locales';
import { APP_VERSION, DISCORD_URL, REPO_URL } from '../data/site-content';
import {
  dismissLocaleSuggestion,
  getAssetSrc,
  getBrowserSuggestedLocale,
  getLocalizedHref,
  persistAndNavigateSiteLocale,
} from '../useSiteLocale';
import { useWebsiteI18n } from '../useWebsiteI18n';
import { GetForChromeButton } from './GetForChromeButton';
import { DiscordIcon, GitHubIcon, MenuIcon, MoonIcon, SunIcon } from './Icons';

export interface NavbarProps {
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  variant?: 'landing' | 'privacy';
  version?: string;
}

export function Navbar({
  theme,
  onToggleTheme,
  variant = 'landing',
  version = APP_VERSION,
}: NavbarProps): React.JSX.Element {
  const { locale, t, setLocale } = useWebsiteI18n();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [suggestedLocale, setSuggestedLocale] = useState<SupportedLocale | null>(null);

  useEffect(() => {
    setSuggestedLocale(getBrowserSuggestedLocale(locale));
  }, [locale]);

  const homeHref = getLocalizedHref(locale, 'index');
  const privacyHref = getLocalizedHref(locale, 'privacy');
  const demoHref = variant === 'privacy' ? getLocalizedHref(locale, 'index', 'demo') : '#demo';
  const featuresHref =
    variant === 'privacy' ? getLocalizedHref(locale, 'index', 'features') : '#features';
  const aiHref = variant === 'privacy' ? getLocalizedHref(locale, 'index', 'ai') : '#ai';
  const privacySecHref =
    variant === 'privacy' ? getLocalizedHref(locale, 'index', 'privacy') : '#privacy';
  const installHref =
    variant === 'privacy' ? getLocalizedHref(locale, 'index', 'install') : '#install';

  const handleLanguageChange = (nextRaw: string) => {
    if (!isSupportedLocale(nextRaw)) return;
    setSuggestedLocale(null);
    persistAndNavigateSiteLocale(nextRaw, variant === 'privacy' ? 'privacy' : 'index', setLocale);
  };

  const handleDismissSuggestion = () => {
    dismissLocaleSuggestion();
    setSuggestedLocale(null);
  };

  const suggestedMeta = suggestedLocale ? getLocaleMeta(suggestedLocale) : null;

  return (
    <header className="navbar">
      {suggestedMeta && (
        <div className="lang-suggest-banner" role="region" aria-label={t('lang.label')}>
          <div className="container lang-suggest-inner">
            <span>{t('nav.langSuggest', { language: suggestedMeta.nativeLabel })}</span>
            <div className="lang-suggest-actions">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => handleLanguageChange(suggestedMeta.code)}
              >
                {t('nav.langSuggestSwitch')} ({suggestedMeta.nativeLabel})
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                aria-label={t('nav.langSuggestDismiss')}
                onClick={handleDismissSuggestion}
              >
                ×
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="container navbar-inner">
        <a href={homeHref} className="brand-link" aria-label={t('nav.homeAria')}>
          <img
            src={getAssetSrc('assets/icon128.png')}
            alt="Picalu"
            className="brand-logo"
            width={34}
            height={34}
          />
          <span>Picalu</span>
          <span className="version-pill">v{version}</span>
        </a>

        <nav className="nav-links" aria-label={t('nav.primaryAria')}>
          <a href={demoHref} className="nav-link">
            {t('nav.demo')}
          </a>
          <a href={featuresHref} className="nav-link">
            {t('nav.features')}
          </a>
          <a href={aiHref} className="nav-link">
            {t('nav.ai')}
          </a>
          <a href={privacySecHref} className="nav-link">
            {t('nav.privacy')}
          </a>
          <a href={installHref} className="nav-link">
            {t('nav.install')}
          </a>
          <a
            href={privacyHref}
            className={`nav-link${variant === 'privacy' ? ' nav-link-active' : ''}`}
          >
            {t('nav.privacyPolicy')}
          </a>
        </nav>

        <div className="nav-actions">
          <select
            className="site-lang-select"
            aria-label={t('lang.label')}
            title={t('lang.label')}
            value={locale}
            onChange={(e) => handleLanguageChange(e.target.value)}
          >
            {SUPPORTED_LOCALES.map((loc) => (
              <option key={loc.code} value={loc.code}>
                {loc.nativeLabel}
              </option>
            ))}
          </select>

          <button
            type="button"
            className="icon-btn"
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? t('nav.themeToLight') : t('nav.themeToDark')}
            title={theme === 'dark' ? t('nav.themeToLight') : t('nav.themeToDark')}
          >
            {theme === 'dark' ? <SunIcon size={18} /> : <MoonIcon size={18} />}
          </button>

          <GetForChromeButton className="btn btn-primary btn-sm nav-desktop-cta" iconSize={15} />

          <a
            href={DISCORD_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-secondary btn-sm nav-desktop-cta"
          >
            <DiscordIcon size={16} />
            <span>{t('nav.discord')}</span>
          </a>

          <a
            href={REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-secondary btn-sm nav-desktop-cta"
          >
            <GitHubIcon size={16} />
            <span>{t('nav.github')}</span>
          </a>

          <button
            type="button"
            className="icon-btn mobile-menu-btn"
            onClick={() => setMobileOpen((prev) => !prev)}
            aria-expanded={mobileOpen}
            aria-label={t('nav.toggleMenu')}
          >
            <MenuIcon size={18} />
          </button>
        </div>
      </div>

      <div className={`mobile-drawer${mobileOpen ? ' open' : ''}`}>
        <a href={demoHref} className="nav-link" onClick={() => setMobileOpen(false)}>
          {t('nav.demo')}
        </a>
        <a href={featuresHref} className="nav-link" onClick={() => setMobileOpen(false)}>
          {t('nav.features')}
        </a>
        <a href={aiHref} className="nav-link" onClick={() => setMobileOpen(false)}>
          {t('nav.ai')}
        </a>
        <a href={privacySecHref} className="nav-link" onClick={() => setMobileOpen(false)}>
          {t('nav.privacy')}
        </a>
        <a href={installHref} className="nav-link" onClick={() => setMobileOpen(false)}>
          {t('nav.install')}
        </a>
        <a href={privacyHref} className="nav-link">
          {t('nav.privacyPolicy')}
        </a>
        <GetForChromeButton className="btn btn-primary btn-sm" iconSize={16} />
        <a
          href={DISCORD_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="btn btn-secondary btn-sm"
        >
          <DiscordIcon size={16} />
          <span>{t('nav.joinDiscord')}</span>
        </a>
        <a
          href={REPO_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="btn btn-secondary btn-sm"
        >
          <GitHubIcon size={16} />
          <span>{t('nav.viewGithub')}</span>
        </a>
      </div>
    </header>
  );
}
