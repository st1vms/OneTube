import React from 'react';
import { createRoot } from 'react-dom/client';
import '../shared/ui.css';
import { PopupApp } from './App';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <PopupApp />
  </React.StrictMode>
);
