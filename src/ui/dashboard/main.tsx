import React from 'react';
import { createRoot } from 'react-dom/client';
import '../shared/ui.css';
import { initUiTheme } from '../shared/theme';
import { DashboardApp } from './App';

initUiTheme();

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <DashboardApp />
  </React.StrictMode>
);
