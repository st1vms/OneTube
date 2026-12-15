import { useCallback, useEffect, useState } from 'react';

export const THEME_STORAGE_KEY = 'ytai_ui_theme';

export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export function readStoredThemePreference(): ThemePreference {
  if (typeof window === 'undefined') return 'system';
  try {
    const val = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (val === 'light' || val === 'dark') {
      return val;
    }
    return 'system';
  } catch {
    return 'system';
  }
}

export function getBrowserTheme(): ResolvedTheme {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    try {
      return window.matchMedia('(prefers-color-scheme: light)')?.matches ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  }
  return 'dark';
}

export function resolveTheme(
  preference: ThemePreference,
  browserTheme: ResolvedTheme = getBrowserTheme()
): ResolvedTheme {
  return preference === 'system' ? browserTheme : preference;
}

export function applyThemeToDocument(preference: ThemePreference): ResolvedTheme {
  if (typeof document !== 'undefined') {
    if (preference === 'light' || preference === 'dark') {
      document.documentElement.dataset.theme = preference;
    } else {
      delete document.documentElement.dataset.theme;
    }
  }
  return resolveTheme(preference);
}

/**
 * Applies any stored theme override synchronously before first paint.
 */
export function initUiTheme(): ResolvedTheme {
  return applyThemeToDocument(readStoredThemePreference());
}

/**
 * React hook syncing UI theme with browser preference by default and persisting
 * explicit Light/Dark overrides in extension localStorage across Popup and Dashboard.
 */
export function useUiTheme(): {
  preference: ThemePreference;
  resolvedTheme: ResolvedTheme;
  toggleTheme: () => void;
} {
  const [preference, setPreference] = useState<ThemePreference>(readStoredThemePreference);
  const [browserTheme, setBrowserTheme] = useState<ResolvedTheme>(getBrowserTheme);

  const resolvedTheme = resolveTheme(preference, browserTheme);

  useEffect(() => {
    applyThemeToDocument(preference);
  }, [preference]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    let mql: MediaQueryList | null = null;
    try {
      mql = window.matchMedia('(prefers-color-scheme: light)');
    } catch {
      return;
    }
    if (!mql) return;
    const handleChange = (e: MediaQueryListEvent) => {
      setBrowserTheme(e.matches ? 'light' : 'dark');
    };
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', handleChange);
      return () => mql?.removeEventListener('change', handleChange);
    }
    if (typeof mql.addListener === 'function') {
      mql.addListener(handleChange);
      return () => mql?.removeListener(handleChange);
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleStorage = (e: StorageEvent) => {
      if (e.key === THEME_STORAGE_KEY || e.key === null) {
        setPreference(readStoredThemePreference());
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  const toggleTheme = useCallback(() => {
    const next: ResolvedTheme = resolvedTheme === 'dark' ? 'light' : 'dark';
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Ignore storage errors in restricted contexts
    }
    applyThemeToDocument(next);
    setPreference(next);
  }, [resolvedTheme]);

  return { preference, resolvedTheme, toggleTheme };
}
