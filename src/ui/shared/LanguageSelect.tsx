import React from 'react';
import {
  SUPPORTED_LOCALES,
  type LocalePreference,
} from '../../shared/i18n/locales';
import { useI18n } from '../../shared/i18n/react';
import { saveSettings } from '../../shared/storage';

export interface LanguageSelectProps {
  compact?: boolean;
  className?: string;
  onChanged?: (next: LocalePreference) => Promise<void> | void;
}

export function LanguageSelect({
  compact = false,
  className = '',
  onChanged,
}: LanguageSelectProps): React.JSX.Element {
  const { preference, setPreference, t } = useI18n();

  const handleChange = async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const next = e.target.value as LocalePreference;
    setPreference(next);
    try {
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        await saveSettings({ language: next });
      }
    } catch {
      // Ignore storage errors in restricted/standalone contexts
    }
    await onChanged?.(next);
  };

  return (
    <select
      className={`select lang-select ${compact ? 'lang-select--compact' : ''} ${className}`.trim()}
      aria-label={t('language.selectAria')}
      title={t('language.label')}
      value={preference}
      onChange={(e) => void handleChange(e)}
    >
      <option value="auto">{t('language.auto')}</option>
      {SUPPORTED_LOCALES.map((loc) => (
        <option key={loc.code} value={loc.code}>
          {loc.nativeLabel}
        </option>
      ))}
    </select>
  );
}
