import React from 'react';
import { createRoot } from 'react-dom/client';
import { preloadNamespaces } from '../../src/shared/i18n/loader';
import { DEFAULT_LOCALE, getLocaleDir } from '../../src/shared/i18n/locales';
import { PrivacyPage } from './components/PrivacyPage';
import { APP_VERSION } from './data/site-content';
import { detectInitialSiteLocale } from './useSiteLocale';
import { useSiteTheme } from './useSiteTheme';
import './styles/landing.css';

function PrivacyRoot(): React.JSX.Element {
  const { theme, toggleTheme } = useSiteTheme();

  return <PrivacyPage theme={theme} onToggleTheme={toggleTheme} version={APP_VERSION} />;
}

const mountEl = document.getElementById('root');
if (mountEl) {
  const mount = () => {
    createRoot(mountEl).render(
      <React.StrictMode>
        <PrivacyRoot />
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
