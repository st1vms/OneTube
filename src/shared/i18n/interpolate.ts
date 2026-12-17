import type { SupportedLocale } from './locales';

export type TranslationParams = Record<string, string | number>;
export type TranslateFn = (key: string, params?: TranslationParams) => string;

const PLACEHOLDER_RE = /\{([a-zA-Z0-9_]+)\}/g;

export function interpolate(
  template: string,
  params?: TranslationParams
): string {
  if (!params) return template;
  return template.replace(PLACEHOLDER_RE, (full, key: string) => {
    const val = params[key];
    return val === undefined || val === null ? full : String(val);
  });
}

const pluralRulesCache = new Map<string, Intl.PluralRules>();

function getPluralRules(locale: SupportedLocale): Intl.PluralRules | null {
  try {
    let pr = pluralRulesCache.get(locale);
    if (!pr) {
      pr = new Intl.PluralRules(locale);
      pluralRulesCache.set(locale, pr);
    }
    return pr;
  } catch {
    return null;
  }
}

export function selectPlural(
  locale: SupportedLocale,
  count: number,
  forms: Partial<Record<Intl.LDMLPluralRule, string>> & { other: string }
): string {
  const pr = getPluralRules(locale);
  const category = pr ? pr.select(count) : count === 1 ? 'one' : 'other';
  return forms[category] ?? forms.other;
}

export function formatNumber(
  locale: SupportedLocale,
  value: number,
  options?: Intl.NumberFormatOptions
): string {
  try {
    return new Intl.NumberFormat(locale, options).format(value);
  } catch {
    return String(value);
  }
}

export function formatDateTime(
  locale: SupportedLocale,
  timestamp: number | Date,
  options?: Intl.DateTimeFormatOptions
): string {
  try {
    return new Intl.DateTimeFormat(locale, options).format(
      timestamp instanceof Date ? timestamp : new Date(timestamp)
    );
  } catch {
    return new Date(timestamp).toLocaleString();
  }
}
