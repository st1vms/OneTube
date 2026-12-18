import React, { useEffect, useMemo, useState } from 'react';
import privacyPolicyMarkdown from '../../../PRIVACY_POLICY.md?raw';
import { I18nProvider } from '../../../src/shared/i18n/react';
import {
  normalizeSupportedLocale,
  SITE_LANG_STORAGE_KEY,
  SupportedLocale,
} from '../../../src/shared/i18n/locales';
import { APP_VERSION, PRIVACY_POLICY_URL, REPO_URL, TERMS_OF_USE_URL } from '../data/site-content';
import { detectInitialSiteLocale, getLocalizedHref } from '../useSiteLocale';
import { useWebsiteI18n } from '../useWebsiteI18n';
import { Footer } from './Footer';
import { Navbar } from './Navbar';

const WEBSITE_NAMESPACES = ['common', 'website'] as const;

const RAW_LOCALIZED_PRIVACY_LOADERS = import.meta.glob('../../../docs/privacy/PRIVACY_POLICY.*.md', {
  query: '?raw',
  import: 'default',
}) as Record<string, () => Promise<string>>;

const LOCALIZED_PRIVACY_LOADERS = new Map<string, () => Promise<string>>(
  Object.entries(RAW_LOCALIZED_PRIVACY_LOADERS).filter(
    (entry): entry is [string, () => Promise<string>] => typeof entry[1] === 'function'
  )
);

const REGEX_DIACRITICS = /[\u0300-\u036f]/g;

interface PolicyHeading {
  id: string;
  text: string;
}

type PolicyBlock =
  | { type: 'h1'; text: string }
  | { type: 'h2'; id: string; text: string }
  | { type: 'p'; lines: string[] }
  | { type: 'ul'; items: string[] };

function slugifyHeading(text: string, idx: number): string {
  const slug = text
    .toLowerCase()
    .normalize('NFKD')
    .replace(REGEX_DIACRITICS, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  return slug || `section-${idx + 1}`;
}

function parsePrivacyMarkdown(raw: string): { blocks: PolicyBlock[]; toc: PolicyHeading[] } {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const blocks: PolicyBlock[] = [];
  const toc: PolicyHeading[] = [];

  let paragraphLines: string[] = [];
  let listItems: string[] = [];

  const flushParagraph = () => {
    if (paragraphLines.length > 0) {
      blocks.push({ type: 'p', lines: paragraphLines });
      paragraphLines = [];
    }
  };

  const flushList = () => {
    if (listItems.length > 0) {
      blocks.push({ type: 'ul', items: listItems });
      listItems = [];
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushParagraph();
      flushList();
      continue;
    }

    if (trimmed.startsWith('# ')) {
      flushParagraph();
      flushList();
      blocks.push({ type: 'h1', text: trimmed.slice(2).trim() });
      continue;
    }

    if (trimmed.startsWith('## ')) {
      flushParagraph();
      flushList();
      const text = trimmed.slice(3).trim();
      const id = slugifyHeading(text, toc.length);
      toc.push({ id, text });
      blocks.push({ type: 'h2', id, text });
      continue;
    }

    if (trimmed.startsWith('- ')) {
      flushParagraph();
      listItems.push(trimmed.slice(2).trim());
      continue;
    }

    flushList();
    paragraphLines.push(rawLine.replace(/\s+$/, ''));
  }

  flushParagraph();
  flushList();

  return { blocks, toc };
}

function renderInlineFormatted(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const tokenRe = /(\*\*[^*]+\*\*|https:\/\/[^\s),]+|[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}|github\.com\/st1vms\/Picalu)/g;
  let lastIndex = 0;
  let keyCounter = 0;

  for (const match of text.matchAll(tokenRe)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      parts.push(text.slice(lastIndex, idx));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(<strong key={`b-${keyCounter++}`}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('https://')) {
      parts.push(
        <a key={`u-${keyCounter++}`} href={token} target="_blank" rel="noopener noreferrer">
          {token}
        </a>
      );
    } else if (token === 'github.com/st1vms/Picalu') {
      parts.push(
        <a key={`g-${keyCounter++}`} href={REPO_URL} target="_blank" rel="noopener noreferrer">
          {token}
        </a>
      );
    } else {
      parts.push(
        <a key={`m-${keyCounter++}`} href={`mailto:${token}`}>
          {token}
        </a>
      );
    }
    lastIndex = idx + token.length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }

  return parts;
}

export interface PrivacyPageProps {
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  version?: string;
  locale?: SupportedLocale;
}

function PrivacyPageContent({
  theme,
  onToggleTheme,
  version,
}: Omit<PrivacyPageProps, 'locale'>): React.JSX.Element {
  const { locale, t } = useWebsiteI18n();
  const [markdown, setMarkdown] = useState<string>(privacyPolicyMarkdown);

  useEffect(() => {
    const canonicalLocale = normalizeSupportedLocale(locale);
    if (!canonicalLocale || canonicalLocale === 'en') {
      setMarkdown(privacyPolicyMarkdown);
      return;
    }
    const loaderKey = `../../../docs/privacy/PRIVACY_POLICY.${canonicalLocale}.md`;
    if (!LOCALIZED_PRIVACY_LOADERS.has(loaderKey)) {
      setMarkdown(privacyPolicyMarkdown);
      return;
    }
    const loader = LOCALIZED_PRIVACY_LOADERS.get(loaderKey);
    if (typeof loader !== 'function') {
      setMarkdown(privacyPolicyMarkdown);
      return;
    }
    let cancelled = false;
    loader()
      .then((raw) => {
        if (!cancelled && typeof raw === 'string' && raw.trim().length > 0) {
          setMarkdown(raw);
        }
      })
      .catch(() => {
        if (!cancelled) setMarkdown(privacyPolicyMarkdown);
      });
    return () => {
      cancelled = true;
    };
  }, [locale]);

  const { blocks, toc } = useMemo(() => parsePrivacyMarkdown(markdown), [markdown]);
  const homeHref = getLocalizedHref(locale, 'index');
  const englishPrivacyHref = getLocalizedHref('en', 'privacy');

  return (
    <>
      <a href="#privacy-main" className="skip-link">
        {t('skipToPrivacy')}
      </a>

      <Navbar theme={theme} onToggleTheme={onToggleTheme} variant="privacy" version={version} />

      <main id="privacy-main" className="container privacy-layout">
        <aside className="privacy-toc" aria-label={t('privacyPage.tocAria')}>
          <span className="pill pill-accent">{t('privacyPage.badge')}</span>
          <ul className="privacy-toc-list">
            {toc.map((heading) => (
              <li key={heading.id}>
                <a href={`#${heading.id}`}>{heading.text}</a>
              </li>
            ))}
          </ul>

          <div className="privacy-toc-actions">
            <a
              href={PRIVACY_POLICY_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-secondary btn-sm"
            >
              {t('privacyPage.viewOnGithub')}
            </a>
            <a
              href={TERMS_OF_USE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-ghost btn-sm"
            >
              {t('privacyPage.termsOfUse')}
            </a>
            <a href={homeHref} className="btn btn-ghost btn-sm">
              {t('privacyPage.backToLanding')}
            </a>
          </div>
        </aside>

        <article className="privacy-article">
          {locale !== 'en' && (
            <div className="privacy-translation-banner" role="note">
              <span>{t('privacyPage.translationNote')}</span>
              <a href={englishPrivacyHref} className="btn btn-secondary btn-sm">
                PRIVACY_POLICY.md (English)
              </a>
            </div>
          )}

          {blocks.map((block, idx) => {
            if (block.type === 'h1') {
              return <h1 key={`b-${idx}`}>{block.text}</h1>;
            }
            if (block.type === 'h2') {
              return (
                <h2 key={block.id} id={block.id}>
                  {block.text}
                </h2>
              );
            }
            if (block.type === 'ul') {
              return (
                <ul key={`b-${idx}`}>
                  {block.items.map((item, itemIdx) => (
                    <li key={`li-${itemIdx}`}>{renderInlineFormatted(item)}</li>
                  ))}
                </ul>
              );
            }
            return (
              <p key={`b-${idx}`}>
                {block.lines.map((line, lineIdx) => (
                  <React.Fragment key={`ln-${lineIdx}`}>
                    {lineIdx > 0 && <br />}
                    {renderInlineFormatted(line)}
                  </React.Fragment>
                ))}
              </p>
            );
          })}
        </article>
      </main>

      <Footer />
    </>
  );
}

export function PrivacyPage({
  theme,
  onToggleTheme,
  version = APP_VERSION,
  locale: forcedLocale,
}: PrivacyPageProps): React.JSX.Element {
  const [siteLocale, setSiteLocale] = useState<SupportedLocale>(() =>
    detectInitialSiteLocale(forcedLocale)
  );

  return (
    <I18nProvider
      namespaces={WEBSITE_NAMESPACES}
      preference={forcedLocale ?? siteLocale}
      forcedLocale={forcedLocale}
      storageKey={SITE_LANG_STORAGE_KEY}
      applyToDocument={true}
      onPreferenceChange={(nextPref) => {
        if (nextPref !== 'auto') {
          setSiteLocale(nextPref);
        }
      }}
    >
      <PrivacyPageContent theme={theme} onToggleTheme={onToggleTheme} version={version} />
    </I18nProvider>
  );
}
