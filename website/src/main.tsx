import React from 'react';
import { createRoot } from 'react-dom/client';
import { LandingApp } from './LandingApp';
import { useSiteTheme } from './useSiteTheme';
import './styles/landing.css';

function Root(): React.JSX.Element {
  const { theme, toggleTheme } = useSiteTheme();
  const appVersion = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.7.2';

  return <LandingApp theme={theme} onToggleTheme={toggleTheme} version={appVersion} />;
}

const mountEl = document.getElementById('root');
if (mountEl) {
  createRoot(mountEl).render(
    <React.StrictMode>
      <Root />
    </React.StrictMode>
  );
}
