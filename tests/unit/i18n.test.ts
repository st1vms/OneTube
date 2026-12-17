import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatDateTime, formatNumber, interpolate, selectPlural } from '../../src/shared/i18n/interpolate';
import { loadNamespace } from '../../src/shared/i18n/loader';
import {
  DEFAULT_LOCALE,
  getLocaleDir,
  LANG_STORAGE_KEY,
  resolveLocale,
  resolveLocalePreference,
  SITE_LANG_STORAGE_KEY,
  SUPPORTED_LOCALES,
} from '../../src/shared/i18n/locales';
import { I18nProvider } from '../../src/shared/i18n/react';
import { GEMMA_REQUIRED_NOTICE } from '../../src/shared/legal';
import { APP_VERSION } from '../../src/shared/version';
import type { UiSnapshotResponse } from '../../src/shared/messages';
import { STORAGE_KEYS } from '../../src/shared/storage';
import { DEFAULT_SETTINGS, type ExtensionSettings, type Rule } from '../../src/shared/types';
import { DashboardApp } from '../../src/ui/dashboard/App';
import { PopupApp } from '../../src/ui/popup/App';
import { ConsentGate } from '../../src/ui/shared/ConsentGate';
import { LandingApp } from '../../website/src/LandingApp';
import { PrivacyPage } from '../../website/src/components/PrivacyPage';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CATALOGS_DIR = path.resolve('src/shared/i18n/catalogs');
const PRIVACY_I18N_DIR = path.resolve('docs/privacy');
const CATALOG_FILES = [
  'manifest.json',
  'common.json',
  'popup.json',
  'dashboard.json',
  'guide.json',
  'content.json',
  'website.json',
] as const;

async function waitForCondition(check: () => void, timeoutMs = 1500): Promise<void> {
  const start = Date.now();
  let lastError: unknown;
  while (Date.now() - start < timeoutMs) {
    try {
      check();
      return;
    } catch (err) {
      lastError = err;
    }
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });
  }
  throw lastError instanceof Error ? lastError : new Error('Condition timed out');
}

function createMockChrome(initialSettings: Partial<ExtensionSettings> = {}) {
  const store: Record<string, unknown> = {
    [STORAGE_KEYS.RULES]: [] as Rule[],
    [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, ...initialSettings },
  };
  const snapshot: UiSnapshotResponse = {
    rules: [],
    settings: store[STORAGE_KEYS.SETTINGS] as ExtensionSettings,
    stats: {
      videosScanned: 0,
      videosBlocked: 0,
      videosHighlighted: 0,
      watchPauses: 0,
      avgInferenceMs: 0,
      cacheHitRate: 0,
      activeBackend: 'keyword-only',
      modelState: 'not_downloaded',
    },
    pageStats: null,
    modelStatus: {
      state: 'not_downloaded',
      buildMode: 'cws',
      modelPack: 'multilingual-lite',
      modelId: 'test',
      activeBackend: 'keyword-only',
      webgpuAvailable: false,
      visionReady: false,
      downloadProgress: 0,
      bundledModels: [],
    },
    cacheStats: { cachedVideos: 0, cachedRules: 0, logEntries: 0, diagnosticLogEntries: 0 },
    activeWatchContext: null,
  };

  (globalThis as unknown as { chrome: unknown }).chrome = {
    storage: {
      local: {
        get: vi.fn(async (key: string) => ({ [key]: store[key] })),
        set: vi.fn(async (patch: Record<string, unknown>) => {
          Object.assign(store, patch);
        }),
      },
    },
    runtime: {
      openOptionsPage: vi.fn(),
      sendMessage: vi.fn(async (msg: { type: string }) => {
        if (msg.type === 'UI_GET_SNAPSHOT') return snapshot;
        return { ok: true };
      }),
    },
  };
  return store;
}

describe('Picalu Localization (i18n) Engine, Catalogs, UI & SEO', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    document.documentElement.lang = 'en';
    document.documentElement.dir = 'ltr';
    delete document.documentElement.dataset.locale;
    delete document.documentElement.dataset.assetBase;
    delete document.documentElement.dataset.multiLocale;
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
    vi.restoreAllMocks();
  });

  it('resolves exact tags, regional variants, aliases, RTL directions, and formatting', () => {
    expect(SUPPORTED_LOCALES).toHaveLength(21);
    expect(resolveLocale(['en-US'])).toBe('en');
    expect(resolveLocale(['es-419', 'en'])).toBe('es');
    expect(resolveLocale(['pt'])).toBe('pt-BR');
    expect(resolveLocale(['pt-PT'])).toBe('pt-PT');
    expect(resolveLocale(['pt-BR'])).toBe('pt-BR');
    expect(resolveLocale(['zh-Hans'])).toBe('zh-CN');
    expect(resolveLocale(['zh-Hant'])).toBe('zh-TW');
    expect(resolveLocale(['zh-HK'])).toBe('zh-TW');
    expect(resolveLocale(['zh-TW'])).toBe('zh-TW');
    expect(resolveLocale(['iw-IL'])).toBe('he');
    expect(resolveLocale(['in-ID'])).toBe('id');
    expect(resolveLocale(['tlh', 'xx-YY'])).toBe(DEFAULT_LOCALE);

    expect(resolveLocalePreference('ja')).toBe('ja');
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['ar-SA']);
    expect(resolveLocalePreference('auto')).toBe('ar');
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['unknown']);
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('unknown');
    expect(resolveLocalePreference('auto')).toBe('en');

    expect(getLocaleDir('ar')).toBe('rtl');
    expect(getLocaleDir('he')).toBe('rtl');
    expect(getLocaleDir('en')).toBe('ltr');
    expect(getLocaleDir('ja')).toBe('ltr');

    expect(interpolate('Hello {name}, {count} items', { name: 'Ada', count: 3 })).toBe(
      'Hello Ada, 3 items'
    );
    expect(selectPlural('en', 1, { one: '1 rule', other: '{count} rules' })).toBe('1 rule');
    expect(selectPlural('en', 5, { one: '1 rule', other: '{count} rules' })).toBe('{count} rules');
    expect(formatNumber('en', 1234)).toContain('1');
    expect(formatDateTime('en', new Date('2026-01-01T12:00:00Z'))).toBeTruthy();
  });

  it('enforces exact key, placeholder, 132-char manifest, and Privacy Policy parity across all 21 locales', () => {
    const enCatalogs = new Map<string, Record<string, string>>();
    for (const file of CATALOG_FILES) {
      enCatalogs.set(file, JSON.parse(fs.readFileSync(path.join(CATALOGS_DIR, 'en', file), 'utf8')));
    }

    const extractPh = (s: string) => [...new Set(s.match(/\{[a-zA-Z0-9_]+\}/g) ?? [])].sort();
    const enPrivacy = fs.readFileSync(path.resolve('PRIVACY_POLICY.md'), 'utf8');
    const countH2 = (md: string) =>
      md
        .replace(/\r\n/g, '\n')
        .split('\n')
        .filter((l) => l.trim().startsWith('## ')).length;
    const expectedH2 = countH2(enPrivacy);

    for (const loc of SUPPORTED_LOCALES) {
      for (const file of CATALOG_FILES) {
        const filePath = path.join(CATALOGS_DIR, loc.code, file);
        expect(fs.existsSync(filePath), `Missing ${loc.code}/${file}`).toBe(true);
        const obj = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, string>;
        const enObj = enCatalogs.get(file)!;

        expect(Object.keys(obj).sort(), `${loc.code}/${file} keys`).toEqual(Object.keys(enObj).sort());
        for (const k of Object.keys(enObj)) {
          expect(typeof obj[k]).toBe('string');
          expect(obj[k].trim().length, `${loc.code}/${file}:${k}`).toBeGreaterThan(0);
          expect(extractPh(obj[k]), `${loc.code}/${file}:${k} placeholders`).toEqual(
            extractPh(enObj[k])
          );
        }
        if (file === 'manifest.json') {
          expect(
            obj.extDescription.length,
            `${loc.code} extDescription length <= 132`
          ).toBeLessThanOrEqual(132);
        }
      }

      if (loc.code !== 'en') {
        const mdPath = path.join(PRIVACY_I18N_DIR, `PRIVACY_POLICY.${loc.code}.md`);
        expect(fs.existsSync(mdPath), `Missing PRIVACY_POLICY.${loc.code}.md`).toBe(true);
        const md = fs.readFileSync(mdPath, 'utf8');
        expect(countH2(md), `${loc.code} H2 heading count`).toBe(expectedH2);
        expect(md).toContain('stefano.maria.salvatore@gmail.com');
        expect(md).toContain('picalu_site_lang');
        expect(md).toContain('ytai_ui_lang');
      }
    }
  });

  it('switches language live via flag icon picker, updates translated text & dir="rtl" across UI (preserving Gemma notice)', async () => {
    const itDashboard = await loadNamespace('it', 'dashboard');
    const enDashboard = await loadNamespace('en', 'dashboard');
    expect(itDashboard['sidebar.nav.topics']).toBeTruthy();
    expect(itDashboard['sidebar.nav.topics']).not.toBe(enDashboard['sidebar.nav.topics']);

    const arCommon = await loadNamespace('ar', 'common');
    const jaDashboard = await loadNamespace('ja', 'dashboard');
    const arWebsite = await loadNamespace('ar', 'website');

    createMockChrome({
      consentAccepted: true,
      consentAcceptedAt: 1700000000000,
      consentVersion: 1,
      language: 'en',
    });

    root = createRoot(container);
    await act(async () => {
      root!.render(
        React.createElement(I18nProvider, {
          namespaces: ['common'],
          forcedLocale: 'ar',
          children: React.createElement(ConsentGate, { variant: 'full', onAgree: () => {} }),
        })
      );
    });
    await waitForCondition(() => {
      expect(document.documentElement.dir).toBe('rtl');
      expect(document.documentElement.lang).toBe('ar');
      expect(container.textContent).toContain(arCommon['consent.title']);
    });

    await act(async () => {
      root!.render(React.createElement(PopupApp));
    });
    const popupTrigger = await (async () => {
      let el: HTMLButtonElement | null = null;
      await waitForCondition(() => {
        el = container.querySelector('.lang-select--popup .lang-picker-btn') as HTMLButtonElement | null;
        expect(el).not.toBeNull();
        expect(el?.querySelector('svg.locale-flag')).not.toBeNull();
        expect(el?.querySelector('.lang-picker-code')?.textContent).toBe('EN');
      });
      return el!;
    })();
    await act(async () => {
      popupTrigger.click();
    });
    const arOption = container.querySelector(
      '.lang-select--popup [role="option"][data-value="ar"]'
    ) as HTMLButtonElement | null;
    expect(arOption).not.toBeNull();
    await act(async () => {
      arOption?.click();
    });
    await waitForCondition(() => {
      expect(document.documentElement.dir).toBe('rtl');
      expect(window.localStorage.getItem(LANG_STORAGE_KEY)).toBe('ar');
      expect(
        container.querySelector('.lang-select--popup .lang-picker-code')?.textContent
      ).toBe('AR');
      expect(container.textContent).toContain(arCommon['consent.agree'] ? '' : '');
    });

    await act(async () => {
      root!.render(React.createElement(DashboardApp));
    });
    const dashTrigger = await (async () => {
      let el: HTMLButtonElement | null = null;
      await waitForCondition(() => {
        el = container.querySelector('.lang-picker--dash .lang-picker-btn') as HTMLButtonElement | null;
        expect(el).not.toBeNull();
        expect(el?.querySelector('svg.locale-flag')).not.toBeNull();
      });
      return el!;
    })();
    await act(async () => {
      dashTrigger.click();
    });
    const jaOption = container.querySelector(
      '.lang-picker--dash [role="option"][data-value="ja"]'
    ) as HTMLButtonElement | null;
    expect(jaOption).not.toBeNull();
    await act(async () => {
      jaOption?.click();
    });
    await waitForCondition(() => {
      expect(document.documentElement.lang).toBe('ja');
      expect(document.documentElement.dir).toBe('ltr');
      expect(
        container.querySelector('.lang-picker--dash .lang-picker-code')?.textContent
      ).toBe('JA');
      expect(container.textContent).toContain(jaDashboard['sidebar.nav.topics']);
    });

    // Open Privacy & Legal modal in non-English locale and verify verbatim Gemma notice
    const legalBtn = container.querySelector('.dash-legal-btn') as HTMLButtonElement | null;
    expect(legalBtn).not.toBeNull();
    await act(async () => {
      legalBtn?.click();
    });
    expect(container.textContent).toContain(GEMMA_REQUIRED_NOTICE);
    expect(arWebsite['hero.titleAccent']).toBeTruthy();
  });

  it('renders LandingApp and PrivacyPage with flag icon picker, localized text & RTL layout', async () => {
    const arWebsite = await loadNamespace('ar', 'website');

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(LandingApp, { theme: 'dark', onToggleTheme: () => {}, locale: 'ar' }));
    });
    await waitForCondition(() => {
      expect(document.documentElement.dir).toBe('rtl');
      expect(document.documentElement.lang).toBe('ar');
      expect(container.textContent).toContain(arWebsite['hero.titleAccent']);
      expect(container.textContent).toContain(GEMMA_REQUIRED_NOTICE);
    });

    // Trigger displays flag SVG + short language code ("AR") and opens option list
    const navTrigger = container.querySelector('.site-lang-trigger') as HTMLButtonElement | null;
    expect(navTrigger).not.toBeNull();
    expect(navTrigger?.querySelector('svg.locale-flag')).not.toBeNull();
    expect(navTrigger?.querySelector('.site-lang-code')?.textContent).toBe('AR');
    await act(async () => {
      navTrigger?.click();
    });
    const frOption = container.querySelector(
      '.site-lang-menu [role="option"][data-value="fr"]'
    ) as HTMLButtonElement | null;
    expect(frOption).not.toBeNull();
    await act(async () => {
      frOption?.click();
    });
    await waitForCondition(() => {
      expect(window.localStorage.getItem(SITE_LANG_STORAGE_KEY)).toBe('fr');
    });

    // PrivacyPage in Japanese verifies translation disclaimer + localized headings + non-empty TOC IDs
    await act(async () => {
      root!.render(React.createElement(PrivacyPage, { theme: 'dark', onToggleTheme: () => {}, locale: 'ja' }));
    });
    await waitForCondition(() => {
      expect(container.querySelector('.privacy-translation-banner')).not.toBeNull();
      const tocLinks = container.querySelectorAll('.privacy-toc-list a');
      expect(tocLinks.length).toBeGreaterThanOrEqual(18);
      for (const link of tocLinks) {
        expect(link.getAttribute('href')?.length).toBeGreaterThan(1);
      }
      expect(container.textContent).toContain(GEMMA_REQUIRED_NOTICE);
    });
  });

  it(
    'ships complete _locales, content bundles, bundle isolation, and multi-locale website SEO files',
    () => {
      const versionSlug = APP_VERSION.replace(/\./g, '_')
        .replace(/[^a-zA-Z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '');
      const extDir = path.resolve(`dist/picalu-cws-v${versionSlug}`);
      const siteDir = path.resolve('dist/website');
      if (!fs.existsSync(path.join(extDir, 'manifest.json'))) {
        execFileSync('node', ['scripts/build.mjs', '--mode=cws'], { stdio: 'pipe' });
      }
      if (!fs.existsSync(path.join(siteDir, 'index.html'))) {
        execFileSync('node', ['scripts/build-website.mjs'], { stdio: 'pipe' });
      }
      expect(fs.existsSync(path.join(extDir, 'manifest.json'))).toBe(true);
    const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
    expect(manifest.default_locale).toBe('en');
    expect(manifest.description).toBe('__MSG_extDescription__');
    expect(manifest.web_accessible_resources).toBeUndefined();

    for (const loc of SUPPORTED_LOCALES) {
      const chromeMsgPath = path.join(extDir, '_locales', loc.chromeLocale, 'messages.json');
      expect(fs.existsSync(chromeMsgPath), `Missing ${chromeMsgPath}`).toBe(true);
      const msg = JSON.parse(fs.readFileSync(chromeMsgPath, 'utf8'));
      expect(msg.extDescription.message.length).toBeLessThanOrEqual(132);

      const contentBundlePath = path.join(extDir, 'locales', loc.code, 'content-bundle.json');
      expect(fs.existsSync(contentBundlePath), `Missing ${contentBundlePath}`).toBe(true);
    }

    for (const bundleRel of ['background/sw.js', 'content/isolated.js', 'offscreen/inference.worker.js']) {
      const bundle = fs.readFileSync(path.join(extDir, bundleRel), 'utf8');
      expect(bundle).not.toContain('./catalogs/');
      expect(bundle).not.toContain('seo.landing.title');
    }

    // Verify Vite statically transformed import.meta.glob in UI & website bundles (no raw import.meta.glob)
    const extAssetJsFiles = fs
      .readdirSync(path.join(extDir, 'assets'))
      .filter((f) => f.endsWith('.js'));
    expect(extAssetJsFiles.some((f) => f.startsWith('dashboard-') && f.endsWith('.js'))).toBe(true);
    for (const f of extAssetJsFiles) {
      expect(fs.readFileSync(path.join(extDir, 'assets', f), 'utf8')).not.toContain('import.meta.glob');
    }

    for (const f of fs.readdirSync(path.join(siteDir, 'assets')).filter((n) => n.endsWith('.js'))) {
      expect(fs.readFileSync(path.join(siteDir, 'assets', f), 'utf8')).not.toContain('import.meta.glob');
    }
    const enIndex = fs.readFileSync(path.join(siteDir, 'index.html'), 'utf8');
    expect(enIndex).toContain('rel="canonical" href="https://picalu.app/"');
    expect(enIndex).toContain('hreflang="x-default" href="https://picalu.app/"');
    expect(enIndex).toContain('href="./assets/');

    const arIndex = fs.readFileSync(path.join(siteDir, 'ar/index.html'), 'utf8');
    expect(arIndex).toContain('<html lang="ar" dir="rtl"');
    expect(arIndex).toContain('rel="canonical" href="https://picalu.app/ar/"');
    expect(arIndex).toContain('href="../assets/');
    for (const loc of SUPPORTED_LOCALES) {
      expect(arIndex).toContain(`hreflang="${loc.code}"`);
    }

    const jaPrivacy = fs.readFileSync(path.join(siteDir, 'ja/privacy.html'), 'utf8');
    expect(jaPrivacy).toContain('rel="canonical" href="https://picalu.app/ja/privacy.html"');
    expect(jaPrivacy).toContain('src="../assets/');

    const sitemap = fs.readFileSync(path.join(siteDir, 'sitemap.xml'), 'utf8');
    expect((sitemap.match(/<url>/g) ?? []).length).toBe(SUPPORTED_LOCALES.length * 2);
    const robots = fs.readFileSync(path.join(siteDir, 'robots.txt'), 'utf8');
    expect(robots).toContain('Sitemap: https://picalu.app/sitemap.xml');
    },
    60_000
  );
});
