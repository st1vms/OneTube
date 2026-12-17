import React, { useEffect, useRef, useState } from 'react';
import { LocaleFlag } from '../../../src/shared/i18n/LocaleFlag';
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
  const [langOpen, setLangOpen] = useState(false);
  const [suggestedLocale, setSuggestedLocale] = useState<SupportedLocale | null>(null);
  const langPickerRef = useRef<HTMLDivElement>(null);
  const activeMeta = getLocaleMeta(locale);

  useEffect(() => {
    setSuggestedLocale(getBrowserSuggestedLocale(locale));
  }, [locale]);

  useEffect(() => {
    if (!langOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (langPickerRef.current && !langPickerRef.current.contains(e.target as Node)) {
        setLangOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLangOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [langOpen]);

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
    setLangOpen(false);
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
        <div className="lang-suggest-banner" role="region" aria-label={t('language.label')}>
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
          <div ref={langPickerRef} className="site-lang-picker">
            <button
              type="button"
              className="icon-btn site-lang-trigger"
              aria-haspopup="listbox"
              aria-expanded={langOpen}
              aria-label={`${t('language.selectAria')}: ${activeMeta.nativeLabel} (${activeMeta.shortLabel})`}
              title={`${t('language.label')}: ${activeMeta.nativeLabel} (${activeMeta.shortLabel})`}
              onClick={() => setLangOpen((prev) => !prev)}
            >
              <LocaleFlag locale={locale} width={18} height={13} />
              <span className="site-lang-code">{activeMeta.shortLabel}</span>
            </button>

            {langOpen && (
              <div
                className="site-lang-menu"
                role="listbox"
                aria-label={t('language.selectAria')}
              >
                {SUPPORTED_LOCALES.map((loc) => {
                  const selected = loc.code === locale;
                  return (
                    <button
                      key={loc.code}
                      type="button"
                      role="option"
                      data-value={loc.code}
                      aria-selected={selected}
                      className={`site-lang-option${selected ? ' is-active' : ''}`}
                      onClick={() => handleLanguageChange(loc.code)}
                    >
                      <LocaleFlag locale={loc.code} width={18} height={13} />
                      <span className="site-lang-option-label">{loc.nativeLabel}</span>
                      <span className="site-lang-option-code">{loc.shortLabel}</span>
                      {selected && <span aria-hidden="true">✓</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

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
