import React from 'react';
import { createRoot } from 'react-dom/client';
import { PrivacyPage } from './components/PrivacyPage';
import { useSiteTheme } from './useSiteTheme';
import './styles/landing.css';

function PrivacyRoot(): React.JSX.Element {
  const { theme, toggleTheme } = useSiteTheme();
  const appVersion = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.7.1';

  return <PrivacyPage theme={theme} onToggleTheme={toggleTheme} version={appVersion} />;
}

const mountEl = document.getElementById('root');
if (mountEl) {
  createRoot(mountEl).render(
    <React.StrictMode>
      <PrivacyRoot />
    </React.StrictMode>
  );
}
