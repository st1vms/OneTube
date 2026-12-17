import React, { useEffect, useRef, useState } from 'react';
import { LocaleFlag } from '../../shared/i18n/LocaleFlag';
import {
  getLocaleMeta,
  SUPPORTED_LOCALES,
  type LocalePreference,
} from '../../shared/i18n/locales';
import { useI18n } from '../../shared/i18n/react';
import { saveSettings } from '../../shared/storage';

export interface LanguageSelectProps {
  compact?: boolean;
  placement?: 'up' | 'down';
  className?: string;
  onChanged?: (next: LocalePreference) => Promise<void> | void;
}

export function LanguageSelect({
  compact = false,
  placement = 'down',
  className = '',
  onChanged,
}: LanguageSelectProps): React.JSX.Element {
  const { locale, preference, setPreference, t } = useI18n();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const activeMeta = getLocaleMeta(locale);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const handleSelect = async (next: LocalePreference) => {
    setOpen(false);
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
    <div ref={rootRef} className={`lang-picker ${className}`.trim()}>
      <button
        type="button"
        className={`lang-picker-btn ${compact ? 'lang-picker-btn--compact' : ''}`.trim()}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${t('language.selectAria')}: ${activeMeta.nativeLabel} (${activeMeta.shortLabel})`}
        title={`${t('language.label')}: ${activeMeta.nativeLabel} (${activeMeta.shortLabel})`}
        onClick={() => setOpen((prev) => !prev)}
      >
        <LocaleFlag locale={locale} width={16} height={12} />
        <span className="lang-picker-code">{activeMeta.shortLabel}</span>
      </button>

      {open && (
        <div
          className={`lang-picker-menu ${placement === 'up' ? 'lang-picker-menu--up' : 'lang-picker-menu--down'}`}
          role="listbox"
          aria-label={t('language.selectAria')}
        >
          <button
            type="button"
            role="option"
            data-value="auto"
            aria-selected={preference === 'auto'}
            className={`lang-picker-option ${preference === 'auto' ? 'lang-picker-option--active' : ''}`}
            onClick={() => void handleSelect('auto')}
          >
            <LocaleFlag locale={locale} width={16} height={12} />
            <span className="lang-picker-option-label">{t('language.auto')}</span>
            <span className="lang-picker-option-code">{activeMeta.shortLabel}</span>
            {preference === 'auto' && <span className="lang-picker-check" aria-hidden="true">✓</span>}
          </button>

          {SUPPORTED_LOCALES.map((loc) => {
            const selected = preference === loc.code;
            return (
              <button
                key={loc.code}
                type="button"
                role="option"
                data-value={loc.code}
                aria-selected={selected}
                className={`lang-picker-option ${selected ? 'lang-picker-option--active' : ''}`}
                onClick={() => void handleSelect(loc.code)}
              >
                <LocaleFlag locale={loc.code} width={16} height={12} />
                <span className="lang-picker-option-label">{loc.nativeLabel}</span>
                <span className="lang-picker-option-code">{loc.shortLabel}</span>
                {selected && <span className="lang-picker-check" aria-hidden="true">✓</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
