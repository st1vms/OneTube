import React from 'react';
import { createRoot } from 'react-dom/client';
import { PrivacyPage } from './components/PrivacyPage';
import { APP_VERSION } from './data/site-content';
import { useSiteTheme } from './useSiteTheme';
import './styles/landing.css';

function PrivacyRoot(): React.JSX.Element {
  const { theme, toggleTheme } = useSiteTheme();

  return <PrivacyPage theme={theme} onToggleTheme={toggleTheme} version={APP_VERSION} />;
}

const mountEl = document.getElementById('root');
if (mountEl) {
  createRoot(mountEl).render(
    <React.StrictMode>
      <PrivacyRoot />
    </React.StrictMode>
  );
}
