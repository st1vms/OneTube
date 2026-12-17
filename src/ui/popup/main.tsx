import React from 'react';
import { createRoot } from 'react-dom/client';
import '../shared/ui.css';
import { initUiLocale } from '../../shared/i18n/react';
import { initUiTheme } from '../shared/theme';
import { PopupApp } from './App';

initUiTheme();
initUiLocale();

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <PopupApp />
  </React.StrictMode>
);
