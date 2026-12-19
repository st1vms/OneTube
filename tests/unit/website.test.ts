import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import packageJson from '../../package.json';
import {
  GEMMA_REQUIRED_NOTICE,
  NON_AFFILIATION_DISCLAIMER,
  PRIVACY_POLICY_URL,
  REPO_URL,
  TERMS_OF_USE_URL,
} from '../../src/shared/legal';
import { APP_VERSION } from '../../src/shared/version';
import { LandingApp } from '../../website/src/LandingApp';
import { PrivacyPage } from '../../website/src/components/PrivacyPage';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

function collectWebsiteSourceFiles(relDir: string): string[] {
  const absDir = path.resolve(process.cwd(), relDir);
  const files: string[] = [];
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const childRel = path.posix.join(relDir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectWebsiteSourceFiles(childRel));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      files.push(childRel);
    }
  }
  return files;
}

function readResolvedCss(relPath: string): string {
  const absPath = path.resolve(process.cwd(), relPath);
  const content = fs.readFileSync(absPath, 'utf8');
  return content.replace(/@import\s+['"]([^'"]+)['"]\s*;/g, (_match, importRel: string) => {
    const resolvedAbs = path.resolve(path.dirname(absPath), importRel);
    const resolvedRel = path.relative(process.cwd(), resolvedAbs);
    return readResolvedCss(resolvedRel);
  });
}

describe('Picalu Landing Page & Gated Deployment', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.dataset.theme = 'dark';
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    container.remove();
  });

  it('renders all landing sections, repository/legal references, and compliance notices', async () => {
    let theme: 'dark' | 'light' = 'dark';
    const onToggleTheme = () => {
      theme = theme === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = theme;
    };

    root = createRoot(container);
    await act(async () => {
      root?.render(React.createElement(LandingApp, { theme, onToggleTheme }));
    });

    expect(container.querySelector('.version-pill')?.textContent).toBe(`v${packageJson.version}`);

    const text = container.textContent ?? '';
    expect(text).toContain('Reclaim Your YouTube Feed');
    expect(text).toContain('Play with Picalu Before You Install');
    expect(text).toContain('Built for Signal, Not Endless Scroll');
    expect(text).toContain('From Instant Keywords to Multimodal Vision');
    expect(text).toContain('Transparent Network & Local Storage Boundaries');
    expect(text).toContain('Ready in Minutes on Any Chromium Browser');

    const heroIcon = container.querySelector('#top h1.hero-title img.hero-brand-icon');
    expect(heroIcon).not.toBeNull();
    expect(heroIcon?.getAttribute('src')).toBe('./assets/icon128.png');

    // Compliance & accuracy invariants
    expect(text).toContain(GEMMA_REQUIRED_NOTICE);
    expect(text).toContain(NON_AFFILIATION_DISCLAIMER);
    expect(text.toLowerCase()).toContain('source-available');
    expect(text).toContain('does not block ad network requests');
    expect(text).not.toMatch(/100%\s*local/i);
    expect(text).not.toMatch(/no data sent anywhere/i);
    expect(text).not.toMatch(/\bopen[- ]source\b/i);

    // Repository, Discord & legal links
    const hrefs = Array.from(container.querySelectorAll('a')).map((a) => a.getAttribute('href'));
    expect(hrefs).toContain(REPO_URL);
    expect(hrefs).toContain('./privacy.html');
    expect(hrefs).toContain(PRIVACY_POLICY_URL);
    expect(hrefs).toContain(TERMS_OF_USE_URL);
    const navHrefs = Array.from(container.querySelectorAll('header.navbar a')).map((a) =>
      a.getAttribute('href')
    );
    expect(navHrefs).toContain('https://discord.gg/uF9PNcqjQe');
    const readmeContent = readWorkspaceFile('README.md');
    expect(readmeContent).toContain('https://discord.gg/uF9PNcqjQe');
    expect(readmeContent).toContain('https://picalu.app/');
    expect(readmeContent).not.toContain('https://st1vms.github.io/Picalu/');
    expect(readWorkspaceFile('scripts/build-website.mjs')).toContain('https://picalu.app/');
    expect(readWorkspaceFile('scripts/build-website.mjs')).not.toContain(
      'https://st1vms.github.io/Picalu/'
    );
    expect(readWorkspaceFile('website/vite.config.ts')).toContain('https://picalu.app/');
    expect(readWorkspaceFile('website/vite.config.ts')).not.toContain(
      'https://st1vms.github.io/Picalu/'
    );

    // Get for Chrome placeholder buttons in Navbar, Hero (#top), and Install (#install)
    const navChromeBtns = Array.from(container.querySelectorAll('header.navbar button')).filter(
      (b) => b.textContent?.includes('Get for Chrome')
    );
    const heroChromeBtns = Array.from(container.querySelectorAll('#top button')).filter((b) =>
      b.textContent?.includes('Get for Chrome')
    );
    const installChromeBtns = Array.from(container.querySelectorAll('#install button')).filter(
      (b) => b.textContent?.includes('Get for Chrome')
    );
    expect(navChromeBtns.length).toBeGreaterThanOrEqual(1);
    expect(heroChromeBtns).toHaveLength(1);
    expect(installChromeBtns).toHaveLength(1);
    for (const btn of [...navChromeBtns, ...heroChromeBtns, ...installChromeBtns]) {
      expect(btn.getAttribute('aria-disabled')).toBe('true');
      expect(btn.getAttribute('href')).toBeNull();
      const svgMarkup = btn.querySelector('svg')?.innerHTML ?? '';
      expect(svgMarkup).toContain('#EA4335');
      expect(svgMarkup).toContain('#FBBC05');
      expect(svgMarkup).toContain('#34A853');
      expect(svgMarkup).toContain('#4285F4');
    }
  });

  it('supports theme toggle and Hero Active/Paused preview switch', async () => {
    let currentTheme: 'dark' | 'light' = 'dark';
    const renderWithTheme = async () => {
      await act(async () => {
        root?.render(
          React.createElement(LandingApp, {
            theme: currentTheme,
            onToggleTheme: () => {
              currentTheme = currentTheme === 'dark' ? 'light' : 'dark';
              document.documentElement.dataset.theme = currentTheme;
            },
          })
        );
      });
    };

    root = createRoot(container);
    await renderWithTheme();

    const themeBtn = container.querySelector('button[aria-label="Switch to light theme"]') as HTMLButtonElement;
    expect(themeBtn).not.toBeNull();
    await act(async () => {
      themeBtn.click();
    });
    expect(document.documentElement.dataset.theme).toBe('light');

    const heroToggle = container.querySelector('.power-toggle') as HTMLButtonElement;
    expect(heroToggle.textContent).toContain('Active');
    expect(container.querySelectorAll('.hero-stage .hatched-mask-overlay').length).toBe(2);

    // Reveal one hero card, verify "Hide again" appears and re-masks it
    const heroRevealBtn = container.querySelector('.hero-stage .reveal-btn') as HTMLButtonElement;
    expect(heroRevealBtn.textContent).toBe('Reveal anyway');
    await act(async () => {
      heroRevealBtn.click();
    });
    expect(container.querySelectorAll('.hero-stage .hatched-mask-overlay').length).toBe(1);
    const heroHideAgainBtn = Array.from(container.querySelectorAll('.hero-stage .reveal-btn')).find(
      (b) => b.textContent === 'Hide again'
    ) as HTMLButtonElement;
    expect(heroHideAgainBtn).toBeDefined();
    await act(async () => {
      heroHideAgainBtn.click();
    });
    expect(container.querySelectorAll('.hero-stage .hatched-mask-overlay').length).toBe(2);

    await act(async () => {
      heroToggle.click();
    });
    expect(heroToggle.textContent).toContain('Paused');
    expect(container.querySelectorAll('.hero-stage .hatched-mask-overlay').length).toBe(0);
  });

  it('runs interactive simulator custom rules, Reveal anyway, conflict resolution, and surface tabs', async () => {
    root = createRoot(container);
    await act(async () => {
      root?.render(
        React.createElement(LandingApp, {
          theme: 'dark',
          onToggleTheme: () => {},
        })
      );
    });

    // Conflict resolution: Final Boss video matches both Space Highlight and Game Spoilers Hide -> stays masked & NOT in Highlighted shelf
    const shelf = container.querySelector('.shelf-box');
    expect(shelf).not.toBeNull();
    expect(shelf?.textContent).not.toContain('Final Boss & Secret Ending Explained');
    expect(container.textContent).toContain('Filter overrides Highlight');

    // Add custom Hide keyword for "sourdough" -> masks Sourdough card
    const input = container.querySelector('input[aria-label="Custom rule keyword"]') as HTMLInputElement;
    const form = input.closest('form') as HTMLFormElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input, 'sourdough');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(container.textContent).toContain('Hidden by sourdough');

    // Click Reveal anyway on one masked card, verify "Hide again" and "Hide all revealed", then hide back
    const maskedBefore = container.querySelectorAll('#demo .hatched-mask-overlay').length;
    const revealButtons = Array.from(container.querySelectorAll('#demo .reveal-btn')) as HTMLButtonElement[];
    const revealCardBtn = revealButtons.find((b) => b.textContent === 'Reveal anyway');
    expect(revealCardBtn).toBeDefined();
    await act(async () => {
      revealCardBtn?.click();
    });
    expect(container.querySelectorAll('#demo .hatched-mask-overlay').length).toBe(maskedBefore - 1);
    expect(container.textContent).toContain('Hide all revealed');
    const hideAgainCardBtn = Array.from(container.querySelectorAll('#demo .yt-rehide-chip')).find(
      (b) => b.textContent === 'Hide again'
    ) as HTMLButtonElement;
    expect(hideAgainCardBtn).toBeDefined();
    await act(async () => {
      hideAgainCardBtn.click();
    });
    expect(container.querySelectorAll('#demo .hatched-mask-overlay').length).toBe(maskedBefore);

    // Switch to Shorts Overlay tab (Desktop vertical slider + Highlighted Shorts Queue Panel)
    const tabs = Array.from(container.querySelectorAll('#demo [role="tab"]')) as HTMLButtonElement[];
    const shortsTab = tabs.find((t) => t.textContent === 'Shorts Overlay');
    const watchTab = tabs.find((t) => t.textContent === 'Watch Monitor');
    expect(shortsTab).toBeDefined();
    expect(watchTab).toBeDefined();

    await act(async () => {
      shortsTab?.click();
    });
    expect(container.textContent).toContain('Desktop YouTube /shorts · Reel 1 of 5');
    expect(container.textContent).toContain('Highlighted Shorts');
    expect(container.textContent).toContain('#1/2 · 2 Highlighted · 1 ahead');

    // Slide to Reel 2 (Sponsored Short masked by Hide Sponsored Videos/Shorts), verify "You are here", Reveal / Continue & Hide again
    const nextReelBtn = container.querySelector(
      '#demo button[aria-label="Next Short"]'
    ) as HTMLButtonElement;
    expect(nextReelBtn).not.toBeNull();
    await act(async () => {
      nextReelBtn.click();
    });
    expect(container.textContent).toContain('Desktop YouTube /shorts · Reel 2 of 5');
    expect(container.textContent).toContain('You are here');
    expect(container.textContent).toContain('Blocked by rule: Hide Sponsored Videos/Shorts');

    const shortRevealBtn = Array.from(container.querySelectorAll('#demo .reveal-btn')).find(
      (b) => b.textContent === 'Reveal / Continue'
    ) as HTMLButtonElement;
    expect(shortRevealBtn).toBeDefined();
    await act(async () => {
      shortRevealBtn.click();
    });
    expect(container.querySelectorAll('#demo .yt-shorts-mask-overlay').length).toBe(0);

    const shortHideAgainBtn = container.querySelector('#demo .yt-rehide-chip') as HTMLButtonElement;
    expect(shortHideAgainBtn?.textContent).toBe('Hide again');
    await act(async () => {
      shortHideAgainBtn.click();
    });
    expect(container.querySelectorAll('#demo .yt-shorts-mask-overlay').length).toBe(1);

    // Use Highlighted Shorts Queue "Next" button to jump directly to Reel 4 (Jazz Reharmonization)
    const nextHighlightedBtn = container.querySelector(
      '#demo button[aria-label="Next highlighted Short"]'
    ) as HTMLButtonElement;
    expect(nextHighlightedBtn).not.toBeNull();
    await act(async () => {
      nextHighlightedBtn.click();
    });
    expect(container.textContent).toContain('Desktop YouTube /shorts · Reel 4 of 5');
    expect(container.textContent).toContain('Jazz Reharmonization in 30 Seconds');
    expect(container.textContent).toContain('#2/2 · 2 Highlighted · 0 ahead');

    // Switch to Watch Monitor tab and verify live rule reactivity
    await act(async () => {
      watchTab?.click();
    });
    expect(container.textContent).toContain('Watch Filter Triggered');
    expect(container.textContent).toContain('Paused by rule: Game Spoilers');

    // Toggle "Game Spoilers" OFF -> Watch pause overlay clears immediately
    const spoilerChip = Array.from(container.querySelectorAll('#demo .rule-chip')).find((b) =>
      b.textContent?.includes('Game Spoilers')
    ) as HTMLButtonElement;
    expect(spoilerChip).toBeDefined();
    await act(async () => {
      spoilerChip.click();
    });
    expect(container.querySelector('#demo .yt-watch-overlay')).toBeNull();
    expect(container.textContent).toContain('Playing cleanly — no active filter matched');

    // Toggle "Game Spoilers" back ON -> Watch pause overlay re-triggers immediately
    await act(async () => {
      spoilerChip.click();
    });
    expect(container.querySelector('#demo .yt-watch-overlay')).not.toBeNull();
    expect(container.textContent).toContain('Paused by rule: Game Spoilers');

    // Dismiss on current video via Continue watching, verify Re-enable guard
    const continueBtn = Array.from(container.querySelectorAll('#demo button')).find(
      (b) => b.textContent === 'Continue watching (dismiss until reloaded)'
    ) as HTMLButtonElement;
    expect(continueBtn).toBeDefined();
    await act(async () => {
      continueBtn.click();
    });
    expect(container.querySelector('#demo .yt-watch-overlay')).toBeNull();
    expect(container.textContent).toContain('Re-enable guard');

    // Reveal the custom-rule-masked Sourdough item in Up Next and select it -> Watch triggers custom rule "sourdough"
    const sourdoughMask = Array.from(container.querySelectorAll('#demo .yt-upnext-card.is-masked')).find(
      (c) => c.textContent?.includes('Hidden: sourdough')
    );
    expect(sourdoughMask).toBeDefined();
    const sourdoughRevealBtn = sourdoughMask?.querySelector('.reveal-btn') as HTMLButtonElement;
    await act(async () => {
      sourdoughRevealBtn.click();
    });
    const sourdoughSelectBtn = Array.from(
      container.querySelectorAll('#demo .yt-upnext-select')
    ).find((b) => b.textContent?.includes('Sourdough Hydration Experiments')) as HTMLButtonElement;
    expect(sourdoughSelectBtn).toBeDefined();
    await act(async () => {
      sourdoughSelectBtn.click();
    });
    expect(container.querySelector('#demo .yt-watch-overlay')).not.toBeNull();
    expect(container.textContent).toContain('Paused by rule: sourdough');
  });

  it('switches Smart AI model packs with accurate catalog sizes', async () => {
    root = createRoot(container);
    await act(async () => {
      root?.render(
        React.createElement(LandingApp, {
          theme: 'dark',
          onToggleTheme: () => {},
        })
      );
    });

    const packButtons = Array.from(container.querySelectorAll('#ai [role="radio"]')) as HTMLButtonElement[];
    expect(packButtons).toHaveLength(4);
    const allPackText = container.querySelector('#ai')?.textContent ?? '';
    expect(allPackText).toContain('0 MB download');
    expect(allPackText).toContain('~209 MB');
    expect(allPackText).toContain('~572 MB');
    expect(allPackText).toContain('~796 MB');

    await act(async () => {
      packButtons[0].click();
    });
    expect(packButtons[0].getAttribute('aria-checked')).toBe('true');
    expect(container.querySelector('#ai')?.textContent).toContain(
      'Requires zero model downloads and connects only to YouTube.'
    );
  });

  it('renders on-site PrivacyPage directly from PRIVACY_POLICY.md without dangerouslySetInnerHTML', async () => {
    root = createRoot(container);
    await act(async () => {
      root?.render(
        React.createElement(PrivacyPage, {
          theme: 'dark',
          onToggleTheme: () => {},
        })
      );
    });

    expect(container.querySelector('.version-pill')?.textContent).toBe(`v${packageJson.version}`);

    const text = container.textContent ?? '';
    expect(text).toContain('Picalu Privacy Policy');
    expect(text).toContain('December 18, 2026');
    expect(text).toContain('1. Summary');
    expect(text).toContain('10. The Picalu Website (picalu.app)');
    expect(text).toContain('11. International Data Transfers');
    expect(text).toContain('12. Chrome Web Store User Data Policy');
    expect(text).toContain('18. Non-Affiliation');
    expect(text).toContain('GitHub Pages');
    expect(text).toContain('picalu_site_theme');
    expect(text).toContain('Discord');
    expect(text).toContain('Gmail');
    expect(text).toContain('EU–US Data Privacy Framework');

    const articleLinks = Array.from(
      container.querySelectorAll<HTMLAnchorElement>('.privacy-article a[href^="https://"]')
    );
    expect(articleLinks.length).toBeGreaterThan(0);
    for (const link of articleLinks) {
      const rawHref = link.getAttribute('href') ?? '';
      expect(rawHref).not.toMatch(/[.,;)]$/);
    }

    const hrefs = Array.from(container.querySelectorAll('a')).map((a) => a.getAttribute('href'));
    expect(hrefs).toContain(PRIVACY_POLICY_URL);
    expect(hrefs).toContain(TERMS_OF_USE_URL);

    // Ensure no unsafe DOM injection primitives exist in website/src
    const websiteFiles = collectWebsiteSourceFiles('website/src');
    expect(websiteFiles.length).toBeGreaterThanOrEqual(6);
    for (const file of websiteFiles) {
      const source = readWorkspaceFile(file);
      expect(source).not.toContain('dangerouslySetInnerHTML');
      expect(source).not.toContain('innerHTML');
      expect(source).not.toMatch(/\beval\s*\(/);
    }
  });

  it('gates GitHub Pages deployment strictly on CI & Security Checks succeeding', () => {
    const ciWorkflow = readWorkspaceFile('.github/workflows/ci-checks.yml');
    const deployWorkflow = readWorkspaceFile('.github/workflows/deploy-pages.yml');

    expect(ciWorkflow).toContain('npm run build:website');
    expect(deployWorkflow).toContain('workflows: ["CI & Security Checks"]');
    expect(deployWorkflow).toContain("github.event.workflow_run.conclusion == 'success'");
    expect(deployWorkflow).toContain("github.event.workflow_run.event == 'push'");
    expect(deployWorkflow).toContain("github.event.workflow_run.head_branch == 'main'");
    expect(deployWorkflow).toContain('github.event.workflow_run.head_sha');
    expect(deployWorkflow).toContain('CUSTOM_DOMAIN: ${{ vars.CUSTOM_DOMAIN }}');
    expect(deployWorkflow).toContain('npm run build:website');
    expect(deployWorkflow).toContain('build:');
    expect(deployWorkflow).toContain('deploy:');
    expect(deployWorkflow).toContain('needs: build');
    expect(deployWorkflow).toContain('actions/configure-pages@v6');
    expect(deployWorkflow).toContain('actions/upload-pages-artifact@v5');
    expect(deployWorkflow).toContain('actions/deploy-pages@v5');
    expect(deployWorkflow).toContain('include-hidden-files: true');
  });

  it('enforces mobile-safe responsive CSS invariants without horizontal overflow or overlay clipping', () => {
    const css = readResolvedCss('website/src/styles/landing.css');

    // Single-column @media grids use minmax(0, 1fr) instead of bare 1fr to prevent track blowout
    const mediaSection = css.slice(css.indexOf('@media (max-width: 1024px)'));
    expect(mediaSection).not.toMatch(/grid-template-columns:\s*1fr\s*;/);
    expect(mediaSection).toContain('grid-template-columns: minmax(0, 1fr);');

    // Mobile Shorts layout stacks reel + action rail and uses fluid reel width
    expect(css).toContain('flex-direction: column;');
    expect(css).toContain('width: min(100%, 280px);');

    // Watch Monitor overlays share a CSS grid cell so the dialog never clips on small viewports
    expect(css).toMatch(/\.yt-watch-player-shell\s*\{[^}]*display:\s*grid;/);
    expect(css).toMatch(/\.yt-watch-overlay\s*\{[^}]*grid-area:\s*1\s*\/\s*1;/);

    // Privacy article wraps long URLs cleanly on narrow screens
    expect(css).toMatch(/\.privacy-article\s+a\s*\{[^}]*overflow-wrap:\s*anywhere;/);

    // Hero brand icon flows inline with the headline text and has no outer box-shadow
    const heroIconRule = css.match(/\.hero-brand-icon\s*\{[^}]*\}/)?.[0] ?? '';
    expect(heroIconRule).toContain('display: inline-block;');
    expect(heroIconRule).not.toContain('box-shadow');

    // Eyebrow chips keep dot inline with wrapped text and explicit line-height on all viewports
    const eyebrowRule = css.match(/\.eyebrow\s*\{[^}]*\}/)?.[0] ?? '';
    expect(eyebrowRule).toContain('flex-wrap: nowrap;');
    expect(eyebrowRule).toContain('line-height:');
    const mobile480Section = css.slice(css.indexOf('@media (max-width: 480px)'));
    const mobileEyebrowRule = mobile480Section.match(/\.eyebrow\s*\{[^}]*\}/)?.[0] ?? '';
    expect(mobileEyebrowRule).not.toContain('flex-wrap: wrap');

    const eyebrowTextRule = css.match(/\.eyebrow-text\s*\{[^}]*\}/)?.[0] ?? '';
    expect(eyebrowTextRule).toContain('min-width: 0;');
    expect(eyebrowTextRule).toContain('overflow-wrap: break-word;');

    // Pills and rule chips wrap safely without stretching inside column flex cards
    const pillRule = css.match(/\.pill\s*\{[^}]*\}/)?.[0] ?? '';
    expect(pillRule).toContain('width: fit-content;');
    expect(pillRule).toContain('max-width: 100%;');
    expect(pillRule).toContain('justify-content: center;');
    expect(pillRule).toContain('overflow-wrap: break-word;');

    const ruleChipItemRule = css.match(/\.rule-chip-item\s*\{[^}]*\}/)?.[0] ?? '';
    expect(ruleChipItemRule).toContain('max-width: 100%;');

    const ruleChipRule = css.match(/\.rule-chip\s*\{[^}]*\}/)?.[0] ?? '';
    expect(ruleChipRule).toContain('max-width: 100%;');
    expect(ruleChipRule).toContain('line-height:');
    expect(ruleChipRule).toContain('overflow-wrap: break-word;');
  });

  it('renders every eyebrow chip with a decorative dot and dedicated text wrapper', async () => {
    root = createRoot(container);
    await act(async () => {
      root?.render(React.createElement(LandingApp, { theme: 'dark', onToggleTheme: () => {} }));
    });

    const eyebrows = Array.from(container.querySelectorAll('.eyebrow'));
    expect(eyebrows.length).toBeGreaterThanOrEqual(6);
    for (const eyebrow of eyebrows) {
      const dot = eyebrow.querySelector('.eyebrow-dot');
      const textWrap = eyebrow.querySelector('.eyebrow-text');
      expect(dot).not.toBeNull();
      expect(dot?.getAttribute('aria-hidden')).toBe('true');
      expect(textWrap).not.toBeNull();
      expect(textWrap?.textContent?.trim().length).toBeGreaterThan(0);
    }
  });

  it('uses package.json as the single source of truth for version across website, build scripts, and docs', () => {
    expect(APP_VERSION).toBe(packageJson.version);

    const versionConsumers = [
      'website/src/LandingApp.tsx',
      'website/src/components/Navbar.tsx',
      'website/src/components/PrivacyPage.tsx',
      'website/src/main.tsx',
      'website/src/privacy-main.tsx',
      'website/vite.config.ts',
      'scripts/build.mjs',
      'scripts/build-website.mjs',
      'README.md',
    ];

    for (const relPath of versionConsumers) {
      const source = readWorkspaceFile(relPath);
      expect(source, `${relPath} should not hardcode current version`).not.toContain(
        packageJson.version
      );
      expect(source, `${relPath} should not hardcode version= or version:`).not.toMatch(
        /\bversion\s*[=:]\s*['"]\d+\.\d+\.\d+['"]/
      );
      expect(source, `${relPath} should not hardcode fallback ?? version`).not.toMatch(
        /\?\?\s*['"]\d+\.\d+\.\d+['"]/
      );
      expect(source, `${relPath} should not hardcode versioned dist archive`).not.toMatch(
        /picalu-[a-z-]+-v\d+_\d+_\d+/i
      );
    }
  });

  it('ships a valid multi-resolution root favicon.ico linked across website HTML and localized builds', () => {
    const faviconPath = path.resolve(process.cwd(), 'website/public/favicon.ico');
    expect(fs.existsSync(faviconPath)).toBe(true);

    const ico = fs.readFileSync(faviconPath);
    expect(ico.length).toBeGreaterThan(6 + 16 * 3);
    expect(ico.readUInt16LE(0)).toBe(0); // idReserved
    expect(ico.readUInt16LE(2)).toBe(1); // idType = ICO
    const frameCount = ico.readUInt16LE(4);
    expect(frameCount).toBe(3);

    const sizes: number[] = [];
    for (let i = 0; i < frameCount; i++) {
      const dirOffset = 6 + i * 16;
      const width = ico.readUInt8(dirOffset) || 256;
      const height = ico.readUInt8(dirOffset + 1) || 256;
      const bitCount = ico.readUInt16LE(dirOffset + 6);
      const bytesInRes = ico.readUInt32LE(dirOffset + 8);
      const imgOffset = ico.readUInt32LE(dirOffset + 12);

      expect(width).toBe(height);
      expect(bitCount).toBe(32);
      expect(imgOffset + bytesInRes).toBeLessThanOrEqual(ico.length);

      // Verify embedded 32-bit BGRA BITMAPINFOHEADER
      expect(ico.readUInt32LE(imgOffset)).toBe(40); // biSize
      expect(ico.readInt32LE(imgOffset + 4)).toBe(width);
      expect(ico.readInt32LE(imgOffset + 8)).toBe(height * 2);
      expect(ico.readUInt16LE(imgOffset + 12)).toBe(1); // biPlanes
      expect(ico.readUInt16LE(imgOffset + 14)).toBe(32); // biBitCount
      expect(ico.readUInt32LE(imgOffset + 16)).toBe(0); // BI_RGB

      // Verify transparent corner (bottom-left in bottom-up DIB) and opaque center artwork
      const xorOffset = imgOffset + 40;
      expect(ico[xorOffset + 3]).toBe(0);
      const midRow = Math.floor(height / 2);
      const midCol = Math.floor(width / 2);
      expect(ico[xorOffset + (midRow * width + midCol) * 4 + 3]).toBe(255);

      sizes.push(width);
    }

    expect(sizes).toEqual([16, 32, 48]);

    for (const htmlFile of ['website/index.html', 'website/privacy.html']) {
      const html = readWorkspaceFile(htmlFile);
      expect(html).toContain('<link rel="icon" href="./favicon.ico" sizes="16x16 32x32 48x48" />');
      expect(html).toContain('<link rel="apple-touch-icon" href="./assets/icon128.png" />');
    }

    const buildWebsiteScript = readWorkspaceFile('scripts/build-website.mjs');
    expect(buildWebsiteScript).toContain(".replaceAll('href=\"./favicon.ico\"', 'href=\"../favicon.ico\"')");
    expect(buildWebsiteScript).toContain("path.join(OUT_DIR, 'favicon.ico')");
  });

  it('renders user-friendly installation requirements, 5 steps, and source build commands without npm run icons', async () => {
    root = createRoot(container);
    await act(async () => {
      root?.render(React.createElement(LandingApp, { theme: 'dark', onToggleTheme: () => {} }));
    });

    const installSection = container.querySelector('#install');
    expect(installSection).not.toBeNull();

    const reqItems = Array.from(installSection!.querySelectorAll('.install-req-item'));
    expect(reqItems).toHaveLength(3);
    const reqText = reqItems.map((el) => el.textContent ?? '').join(' ');
    expect(reqText).toContain('Chromium 116+');
    expect(reqText).toContain('209–796 MB');
    expect(reqText).toContain('Node.js 22+');

    const steps = Array.from(installSection!.querySelectorAll('.step-list li'));
    expect(steps).toHaveLength(5);
    const stepsText = steps.map((el) => el.textContent ?? '').join(' ');
    expect(stepsText).toContain('manifest.json');
    expect(stepsText).toContain('Agree and continue');
    expect(installSection!.textContent ?? '').not.toContain('**');
    expect(installSection!.textContent ?? '').not.toContain('`');
    expect(installSection!.querySelectorAll('.step-list strong').length).toBeGreaterThanOrEqual(3);
    expect(installSection!.querySelectorAll('.step-list code').length).toBeGreaterThanOrEqual(6);

    const slimSnippet = installSection!.querySelector('.code-pre')?.textContent ?? '';
    expect(slimSnippet).not.toContain('npm run icons');
    expect(slimSnippet).toContain('npm run build:cws');

    const bundledTab = Array.from(installSection!.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (btn) => btn.textContent?.includes('Bundled')
    );
    expect(bundledTab).toBeDefined();
    await act(async () => {
      bundledTab!.click();
    });
    const bundledSnippet = installSection!.querySelector('.code-pre')?.textContent ?? '';
    expect(bundledSnippet).not.toContain('npm run icons');
    expect(bundledSnippet).toContain('npm run fetch-models');
    expect(bundledSnippet).toContain('npm run build:bundled');

    const readme = readWorkspaceFile('README.md');
    expect(readme).toContain('## Requirements');
    expect(readme).toContain('Chromium');
    expect(readme).toContain('Node.js');
    expect(readme).toContain('manifest.json');
    expect(readme).toContain('Agree and continue');
    expect(readme).not.toContain('npm run icons');

    expect((packageJson as { engines?: { node?: string } }).engines?.node).toBe('>=22.0.0');
  });
});
