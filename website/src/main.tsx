import React from 'react';
import { createRoot } from 'react-dom/client';
import { LandingApp } from './LandingApp';
import { APP_VERSION } from './data/site-content';
import { useSiteTheme } from './useSiteTheme';
import './styles/landing.css';

function Root(): React.JSX.Element {
  const { theme, toggleTheme } = useSiteTheme();

  return <LandingApp theme={theme} onToggleTheme={toggleTheme} version={APP_VERSION} />;
}

const mountEl = document.getElementById('root');
if (mountEl) {
  createRoot(mountEl).render(
    <React.StrictMode>
      <Root />
    </React.StrictMode>
  );
}
