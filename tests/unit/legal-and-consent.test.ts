import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DIAGNOSTIC_DISCLAIMER_FULL,
  DIAGNOSTIC_DISCLAIMER_REDACTED,
} from '../../src/shared/diagnostics';
import {
  createConsentAcceptedPatch,
  CURRENT_CONSENT_VERSION,
  GEMMA_REQUIRED_NOTICE,
  hasAcceptedConsent,
  NON_AFFILIATION_DISCLAIMER,
  PRIVACY_POLICY_URL,
  TERMS_OF_USE_URL,
  WEBSITE_URL,
} from '../../src/shared/legal';
import type { UiSnapshotResponse } from '../../src/shared/messages';
import { STORAGE_KEYS } from '../../src/shared/storage';
import {
  DEFAULT_SETTINGS,
  type ExtensionSettings,
  type ModelStatus,
  type Rule,
} from '../../src/shared/types';
import { DashboardApp } from '../../src/ui/dashboard/App';
import { PopupApp } from '../../src/ui/popup/App';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function createMockUiChrome(
  initialSettings: Partial<ExtensionSettings> = {},
  initialModelStatus: Partial<ModelStatus> = {}
) {
  const store: Record<string, unknown> = {
    [STORAGE_KEYS.RULES]: [] as Rule[],
    [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, ...initialSettings },
  };

  const buildSnapshot = (): UiSnapshotResponse => ({
    rules: (store[STORAGE_KEYS.RULES] as Rule[]) ?? [],
    settings: (store[STORAGE_KEYS.SETTINGS] as ExtensionSettings) ?? { ...DEFAULT_SETTINGS },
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
      ...initialModelStatus,
    },
    cacheStats: { cachedVideos: 0, cachedRules: 0, logEntries: 0, diagnosticLogEntries: 0 },
    activeWatchContext: null,
  });

  const chromeMock = {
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
        if (msg.type === 'UI_GET_SNAPSHOT') return buildSnapshot();
        return { ok: true };
      }),
    },
  };

  (globalThis as unknown as { chrome: unknown }).chrome = chromeMock;
  return { store, chromeMock };
}

describe('First-Run Disclosure, Consent Gate & Legal Compliance', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    window.localStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount();
      });
      root = null;
    }
    container.remove();
    vi.restoreAllMocks();
  });

  it('defaults consentAccepted to false (fail-closed) and validates consent version', () => {
    expect(DEFAULT_SETTINGS.consentAccepted).toBe(false);
    expect(hasAcceptedConsent(undefined)).toBe(false);
    expect(hasAcceptedConsent(null)).toBe(false);
    expect(hasAcceptedConsent(DEFAULT_SETTINGS)).toBe(false);
    expect(hasAcceptedConsent({ consentAccepted: true, consentVersion: 0 })).toBe(false);

    const patch = createConsentAcceptedPatch(1700000000000);
    expect(patch).toEqual({
      consentAccepted: true,
      consentAcceptedAt: 1700000000000,
      consentVersion: CURRENT_CONSENT_VERSION,
    });
    expect(hasAcceptedConsent({ ...DEFAULT_SETTINGS, ...patch })).toBe(true);
  });

  it('shows the first-run disclosure screen in Dashboard before unlocking controls and persists consent on Agree and continue', async () => {
    const { store } = createMockUiChrome({ consentAccepted: false });

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(DashboardApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    // Main dashboard shell must NOT render before consent
    expect(container.querySelector('.dash-shell')).toBeNull();
    const consentRegion = container.querySelector('.consent-screen')!;
    expect(consentRegion).not.toBeNull();

    const text = consentRegion.textContent ?? '';
    expect(text).toContain('Welcome to Picalu');
    expect(text).toContain('titles');
    expect(text).toContain('descriptions');
    expect(text).toContain('captions');
    expect(text).toContain('thumbnails');
    expect(text).toContain('video frames');
    expect(text).toContain('YouTube cookies');
    expect(text).toContain('Activity history');
    expect(text).toContain('sends nothing to the developer');
    expect(text).toContain(NON_AFFILIATION_DISCLAIMER);

    const links = [...consentRegion.querySelectorAll<HTMLAnchorElement>('a[href]')];
    expect(links.some((a) => a.href === PRIVACY_POLICY_URL && a.target === '_blank')).toBe(true);
    expect(links.some((a) => a.href === TERMS_OF_USE_URL && a.target === '_blank')).toBe(true);

    const agreeBtn = [...consentRegion.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.includes('Agree and continue')
    )!;
    expect(agreeBtn).toBeDefined();
    expect(agreeBtn.querySelector('svg[data-ui-icon="check"]')).not.toBeNull();

    await act(async () => {
      agreeBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    const saved = store[STORAGE_KEYS.SETTINGS] as ExtensionSettings;
    expect(saved.consentAccepted).toBe(true);
    expect(saved.consentVersion).toBe(CURRENT_CONSENT_VERSION);
    expect(typeof saved.consentAcceptedAt).toBe('number');
    expect(container.querySelector('.consent-screen')).toBeNull();
    expect(container.querySelector('.dash-shell')).not.toBeNull();
  });

  it('shows the compact consent gate in Popup before acceptance and unlocks on Agree and continue', async () => {
    const { store, chromeMock } = createMockUiChrome({ consentAccepted: false });

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(PopupApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(container.querySelector('.popup-header')).toBeNull();
    const consentPopup = container.querySelector('.consent-popup')!;
    expect(consentPopup).not.toBeNull();
    expect(consentPopup.textContent).toContain('YouTube cookies');
    expect(consentPopup.textContent).toContain('Activity history');

    const links = [...consentPopup.querySelectorAll<HTMLAnchorElement>('a[href]')];
    expect(links.some((a) => a.href === PRIVACY_POLICY_URL)).toBe(true);
    expect(links.some((a) => a.href === TERMS_OF_USE_URL)).toBe(true);

    const openFullBtn = [...consentPopup.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.includes('Open full screen')
    )!;
    expect(openFullBtn).toBeDefined();
    await act(async () => {
      openFullBtn.click();
    });
    expect(chromeMock.runtime.openOptionsPage).toHaveBeenCalledTimes(1);

    const agreeBtn = [...consentPopup.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.includes('Agree and continue')
    )!;
    await act(async () => {
      agreeBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect((store[STORAGE_KEYS.SETTINGS] as ExtensionSettings).consentAccepted).toBe(true);
    expect(container.querySelector('.consent-popup')).toBeNull();
    expect(container.querySelector('.popup-header')).not.toBeNull();
    const popupBrandIcon = container.querySelector<HTMLImageElement>('.popup-header img.brand-icon');
    expect(popupBrandIcon).not.toBeNull();
    const popupBrandLink = popupBrandIcon?.closest<HTMLAnchorElement>('a');
    expect(popupBrandLink?.getAttribute('href')).toBe(WEBSITE_URL);
    expect(popupBrandLink?.target).toBe('_blank');
    expect(popupBrandLink?.rel).toContain('noopener');
  });

  it('enforces fail-closed consent gating across main-world, isolated, and background service worker', () => {
    const mainWorldSrc = fs.readFileSync(path.resolve('src/content/main-world.ts'), 'utf8');
    const isolatedSrc = fs.readFileSync(path.resolve('src/content/isolated.ts'), 'utf8');
    const swSrc = fs.readFileSync(path.resolve('src/background/sw.ts'), 'utf8');

    // main-world stays passive until isolated sends BRIDGE_ACTIVATE after confirming consent
    expect(mainWorldSrc).toContain('let bridgeActivated = false;');
    expect(mainWorldSrc).toContain('function activateMainWorldBridge()');
    expect(mainWorldSrc).toContain("if (data.type === 'BRIDGE_ACTIVATE')");

    // isolated reads chrome.storage.local and checks hasAcceptedConsent before activating runtime/bridge
    expect(isolatedSrc).toContain('hasAcceptedConsent');
    expect(isolatedSrc).toContain("type: 'BRIDGE_ACTIVATE'");
    expect(isolatedSrc).toContain('contentDiag.setEnabled(false)');

    // service worker blocks DNR, offscreen, content messages, Sandbox, and downloads until consented
    expect(swSrc).toContain('hasAcceptedConsent');
    expect(swSrc).toContain('swDiag.setEnabled(false)');
    expect(swSrc).toContain("details.reason === 'install'");
    expect(swSrc).toContain("chrome.runtime.getURL('ui/dashboard/index.html')");
  });

  it('enforces accurate privacy wording, source-available phrasing, consistent trademark notice, and manifest limits', () => {
    const buildScript = fs.readFileSync(path.resolve('scripts/build.mjs'), 'utf8');
    const readme = fs.readFileSync(path.resolve('README.md'), 'utf8');
    const notice = fs.readFileSync(path.resolve('NOTICE'), 'utf8');
    const contributing = fs.readFileSync(path.resolve('CONTRIBUTING.md'), 'utf8');
    const cwsDoc = fs.readFileSync(path.resolve('docs/CWS_SUBMISSION.md'), 'utf8');
    const thirdParty = fs.readFileSync(path.resolve('THIRD_PARTY_LICENSES.txt'), 'utf8');
    const gemmaTerms = fs.readFileSync(path.resolve('GEMMA_TERMS_OF_USE.txt'), 'utf8');

    // Approved manifest description <= 132 chars via _locales/en/messages.json, no "100% local"
    const enManifestCatalog = JSON.parse(
      fs.readFileSync(path.resolve('src/shared/i18n/catalogs/en/manifest.json'), 'utf8')
    );
    const expectedDesc =
      'Filter and highlight YouTube videos with your own rules. AI runs on your device, with no developer servers or tracking.';
    expect(expectedDesc.length).toBeLessThanOrEqual(132);
    expect(enManifestCatalog.extDescription).toBe(expectedDesc);
    expect(buildScript).toContain("default_locale: 'en'");
    expect(buildScript).toContain("description: '__MSG_extDescription__'");
    expect(buildScript).toContain("'GEMMA_TERMS_OF_USE.txt'");
    expect(buildScript).toContain("run_at: 'document_start'");

    // Forbidden inaccurate claims removed from user-facing files
    const checkedFiles = [
      'scripts/build.mjs',
      'README.md',
      'NOTICE',
      'docs/CWS_SUBMISSION.md',
      'src/ui/dashboard/App.tsx',
      'src/ui/dashboard/PrivacyLegalModal.tsx',
      'src/ui/dashboard/BuiltInRulesView.tsx',
      'src/ui/dashboard/ModelsView.tsx',
      'src/ui/dashboard/models/ModelPackSelector.tsx',
      'src/ui/dashboard/guide-content.ts',
      'src/ui/shared/ConsentGate.tsx',
      'src/shared/diagnostics.ts',
      'src/shared/diagnostics/constants.ts',
    ];
    for (const rel of checkedFiles) {
      const text = fs.readFileSync(path.resolve(rel), 'utf8');
      expect(text, `${rel} must not claim "100% local"`).not.toMatch(/100%\s*local/i);
      expect(text, `${rel} must not claim "no data sent anywhere"`).not.toMatch(
        /no data sent anywhere/i
      );
      expect(text, `${rel} must use "trademark" consistently (not "registered trademark")`).not.toMatch(
        /registered trademark/i
      );
      expect(text, `${rel} must not use YouTube™`).not.toContain('YouTube™');
    }

    expect(DIAGNOSTIC_DISCLAIMER_REDACTED).not.toMatch(/100%\s*local/i);
    expect(DIAGNOSTIC_DISCLAIMER_FULL).not.toMatch(/100%\s*local/i);

    // Consistent trademark wording
    for (const doc of [notice, readme, cwsDoc, NON_AFFILIATION_DISCLAIMER]) {
      expect(doc).toContain('YouTube is a trademark of Google LLC.');
    }

    // Source-available phrasing
    expect(readme).toContain('source-available');
    expect(contributing).toContain('source-available');
    expect(cwsDoc).toContain('source-available');

    // Contributor terms: warranty disclaimer, moral-rights consent, AI-generated contributions
    expect(contributing).toMatch(/Disclaimer of Warranties/i);
    expect(contributing).toContain('"AS IS"');
    expect(contributing).toMatch(/Moral Rights/i);
    expect(contributing).toMatch(/irrevocably consent/i);
    expect(contributing).toMatch(/AI-Generated/i);
    expect(contributing).toContain('AGENTS.md');

    // NOTICE & bundled Gemma Terms
    expect(notice).toContain(GEMMA_REQUIRED_NOTICE);
    expect(notice).toContain('GEMMA_TERMS_OF_USE.txt');
    expect(notice).toContain('scheduler');
    expect(gemmaTerms).toContain('Section 3: DISTRIBUTION AND RESTRICTIONS');
    expect(gemmaTerms).toContain('EmbeddingGemma');
    expect(gemmaTerms).toContain('Gemma Prohibited Use Policy');

    // Regenerated THIRD_PARTY_LICENSES.txt includes all bundled runtime packages + AI models
    for (const pkg of [
      '@huggingface/transformers',
      '@huggingface/jinja',
      'onnxruntime-web',
      'onnxruntime-common',
      'react',
      'react-dom',
      'scheduler',
      'TensorFlow.js WebGPU Operator Utilities',
      'Google SigLIP 2 Base',
      'Google EmbeddingGemma-300M',
    ]) {
      expect(thirdParty).toContain(pkg);
    }
    expect(thirdParty).toContain('ai.google.dev/gemma/terms');

    // CWS Submission Kit matches Developer Dashboard checklist
    expect(cwsDoc).toContain(PRIVACY_POLICY_URL);
    expect(cwsDoc).toContain(TERMS_OF_USE_URL);
    expect(cwsDoc).toContain('Website content');
    expect(cwsDoc).toContain('Web history');
    expect(cwsDoc).toContain('storage');
    expect(cwsDoc).toContain('unlimitedStorage');
    expect(cwsDoc).toContain('offscreen');
    expect(cwsDoc).toContain('declarativeNetRequestWithHostAccess');
    expect(cwsDoc).toContain('209 to 796 MB');
    expect(cwsDoc).toContain('Origin');

    // Unified Hide Sponsored Videos/Shorts disclosures aligned across Policy, Terms, CWS kit, and README
    const privacyPolicy = fs.readFileSync(path.resolve('PRIVACY_POLICY.md'), 'utf8');
    const termsOfUse = fs.readFileSync(path.resolve('TERMS_OF_USE.md'), 'utf8');
    for (const doc of [privacyPolicy, termsOfUse, cwsDoc, readme]) {
      expect(doc).toContain('Hide Sponsored Videos/Shorts');
      expect(doc).not.toContain('Hide Ads in Shorts');
    }
    expect(termsOfUse).toContain('Shorts, Feeds');
    expect(termsOfUse).toContain('Search results');
    expect(termsOfUse).toContain('Watch Up Next sidebar');
    expect(termsOfUse).toContain('does not block network requests');
  });
});
