import React from 'react';
import { createRoot } from 'react-dom/client';
import { preloadNamespaces } from '../../src/shared/i18n/loader';
import { DEFAULT_LOCALE, getLocaleDir } from '../../src/shared/i18n/locales';
import { LandingApp } from './LandingApp';
import { APP_VERSION } from './data/site-content';
import { detectInitialSiteLocale } from './useSiteLocale';
import { useSiteTheme } from './useSiteTheme';
import './styles/landing.css';

function Root(): React.JSX.Element {
  const { theme, toggleTheme } = useSiteTheme();

  return <LandingApp theme={theme} onToggleTheme={toggleTheme} version={APP_VERSION} />;
}

const mountEl = document.getElementById('root');
if (mountEl) {
  const mount = () => {
    createRoot(mountEl).render(
      <React.StrictMode>
        <Root />
      </React.StrictMode>
    );
  };
  const initialLocale = detectInitialSiteLocale();
  document.documentElement.lang = initialLocale;
  document.documentElement.dir = getLocaleDir(initialLocale);
  if (initialLocale !== DEFAULT_LOCALE) {
    preloadNamespaces(initialLocale, ['common', 'website']).finally(mount);
  } else {
    mount();
  }
}
