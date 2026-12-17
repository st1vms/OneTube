import React from 'react';
import { createRoot } from 'react-dom/client';
import '../shared/ui.css';
import { initUiLocale } from '../../shared/i18n/react';
import { initUiTheme } from '../shared/theme';
import { DashboardApp } from './App';

initUiTheme();
initUiLocale();

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <DashboardApp />
  </React.StrictMode>
);
