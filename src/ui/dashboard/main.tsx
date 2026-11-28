import React from 'react';
import { createRoot } from 'react-dom/client';
import '../shared/ui.css';
import { DashboardApp } from './App';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <DashboardApp />
  </React.StrictMode>
);
