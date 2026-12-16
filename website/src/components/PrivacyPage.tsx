import React, { useMemo } from 'react';
import privacyPolicyMarkdown from '../../../PRIVACY_POLICY.md?raw';
import { PRIVACY_POLICY_URL, REPO_URL, TERMS_OF_USE_URL } from '../data/site-content';
import { Footer } from './Footer';
import { Navbar } from './Navbar';

interface PolicyHeading {
  id: string;
  text: string;
}

type PolicyBlock =
  | { type: 'h1'; text: string }
  | { type: 'h2'; id: string; text: string }
  | { type: 'p'; lines: string[] }
  | { type: 'ul'; items: string[] };

function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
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
      const id = slugifyHeading(text);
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
}

export function PrivacyPage({
  theme,
  onToggleTheme,
  version = '0.7.0',
}: PrivacyPageProps): React.JSX.Element {
  const { blocks, toc } = useMemo(() => parsePrivacyMarkdown(privacyPolicyMarkdown), []);

  return (
    <>
      <a href="#privacy-main" className="skip-link">
        Skip to Privacy Policy
      </a>

      <Navbar theme={theme} onToggleTheme={onToggleTheme} variant="privacy" version={version} />

      <main id="privacy-main" className="container privacy-layout">
        <aside className="privacy-toc" aria-label="Privacy policy sections">
          <span className="pill pill-accent">Legal Reference</span>
          <ul className="privacy-toc-list">
            {toc.map((heading) => (
              <li key={heading.id}>
                <a href={`#${heading.id}`}>{heading.text}</a>
              </li>
            ))}
          </ul>

          <div style={{ marginTop: 18, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <a
              href={PRIVACY_POLICY_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-secondary btn-sm"
            >
              View on GitHub
            </a>
            <a
              href={TERMS_OF_USE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-ghost btn-sm"
            >
              Terms of Use
            </a>
            <a href="./" className="btn btn-ghost btn-sm">
              Back to Landing Page
            </a>
          </div>
        </aside>

        <article className="privacy-article">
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
