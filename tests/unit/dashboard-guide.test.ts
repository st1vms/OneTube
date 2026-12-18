import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import packageJson from '../../package.json';
import {
  ISSUES_URL,
  PRIVACY_POLICY_URL,
  REPO_URL,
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
import { THEME_STORAGE_KEY } from '../../src/ui/shared/theme';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function createMockChrome(
  initialSettings: Partial<ExtensionSettings> = {},
  initialModelStatus: Partial<ModelStatus> = {}
) {
  const store: Record<string, unknown> = {
    [STORAGE_KEYS.RULES]: [] as Rule[],
    [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, consentAccepted: true, ...initialSettings },
  };

  const buildSnapshot = (): UiSnapshotResponse => ({
    rules: (store[STORAGE_KEYS.RULES] as Rule[]) ?? [],
    settings: (store[STORAGE_KEYS.SETTINGS] as ExtensionSettings) ?? { ...DEFAULT_SETTINGS },
    stats: {
      videosScanned: 12,
      videosBlocked: 3,
      videosHighlighted: 4,
      watchPauses: 1,
      avgInferenceMs: 5,
      cacheHitRate: 0.75,
      activeBackend: 'wasm',
      modelState: 'ready',
    },
    pageStats: null,
    modelStatus: {
      state: 'ready',
      buildMode: 'cws',
      modelPack: 'multilingual-lite',
      modelId: 'test',
      activeBackend: 'wasm',
      webgpuAvailable: false,
      visionReady: true,
      downloadProgress: 100,
      bundledModels: [],
      cachedPacks: ['multilingual-lite'],
      cacheFileCount: 4,
      cacheTotalBytes: 1024 * 1024 * 60,
      ...initialModelStatus,
    },
    cacheStats: { cachedVideos: 8, cachedRules: 2, logEntries: 3, diagnosticLogEntries: 5 },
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
      sendMessage: vi.fn(async (msg: Record<string, unknown>): Promise<unknown> => {
        if (msg.type === 'UI_GET_SNAPSHOT') return buildSnapshot();
        if (msg.type === 'UI_GET_LOGS') return { logs: [] };
        if (msg.type === 'UI_GET_DIAGNOSTIC_LOGS') return { logs: [], totalCount: 0 };
        return { ok: true };
      }),
    },
  };

  (globalThis as unknown as { chrome: unknown }).chrome = chromeMock;
  return { store, chromeMock };
}

describe('Dashboard Right-Hand Guide & Tips Side Panel', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    window.localStorage.clear();
    delete document.documentElement.dataset.theme;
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
    window.localStorage.clear();
    delete document.documentElement.dataset.theme;
    container.remove();
    vi.restoreAllMocks();
  });

  it('renders context-aware instructions and syncs automatically as Dashboard tabs change', async () => {
    createMockChrome({ advancedMode: false });

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(DashboardApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    const sidebar = container.querySelector('.dash-sidebar')!;
    expect(sidebar.textContent).toContain('Picalu');
    expect(sidebar.textContent).toContain(`v${packageJson.version}`);
    expect(sidebar.textContent).toContain('Not affiliated with Google LLC or YouTube.');

    const panel = container.querySelector('#dash-guide-panel')!;
    expect(panel).not.toBeNull();
    expect(panel.textContent).toContain('Managing Topics & Rules');
    expect(panel.textContent).toContain('Hide vs. Highlight');
    expect(panel.textContent).toContain('Strict (85%)');
    expect(panel.textContent).toContain('Balanced (70%, Recommended)');

    // In Easy mode, Advanced section is hidden behind the callout CTA
    expect(panel.textContent).not.toContain('Exact threshold & backups');
    expect(panel.textContent).toContain('Enable Advanced mode');

    // Switch Dashboard nav to Smart AI -> guide follows automatically
    const navButtons = [...container.querySelectorAll<HTMLButtonElement>('.dash-nav-btn')];
    const smartAiBtn = navButtons.find((b) => b.textContent?.includes('Smart AI'))!;
    await act(async () => {
      smartAiBtn.click();
      await Promise.resolve();
    });
    expect(container.querySelector('#dash-guide-panel')?.textContent).toContain(
      'Choosing & Tuning Smart AI'
    );

    // Users can also peek at Activity tips inside the guide panel without leaving Smart AI
    const guideTabButtons = [
      ...container.querySelectorAll<HTMLButtonElement>('#dash-guide-panel [role="tab"]'),
    ];
    const activityGuideTab = guideTabButtons.find((b) => b.textContent === 'Activity')!;
    await act(async () => {
      activityGuideTab.click();
    });
    expect(container.querySelector('#dash-guide-panel')?.textContent).toContain(
      'Auditing Activity & Debugging'
    );
    // Main view stays on Smart AI
    expect(container.querySelector('.dash-main .section-title')?.textContent).toBe('Smart AI');
  });

  it('unlocks Advanced guide sections via the callout button and persists Hide / Show state', async () => {
    createMockChrome({ advancedMode: false });

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(DashboardApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    // Enable Advanced mode directly from the guide callout
    const enableAdvBtn = [
      ...container.querySelectorAll<HTMLButtonElement>('#dash-guide-panel button'),
    ].find((b) => b.textContent === 'Enable Advanced mode')!;
    await act(async () => {
      enableAdvBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.querySelector('#dash-guide-panel')?.textContent).toContain(
      'Advanced Mode & Live Rule Sandbox'
    );
    expect(container.querySelector('#dash-guide-panel')?.textContent).toContain(
      'Exact threshold & backups'
    );

    // Collapse the guide panel
    const hideBtn = [
      ...container.querySelectorAll<HTMLButtonElement>('#dash-guide-panel button'),
    ].find((b) => b.textContent === 'Hide')!;
    await act(async () => {
      hideBtn.click();
    });

    expect(container.querySelector('#dash-guide-panel')).toBeNull();
    expect(
      container.querySelector('.dash-shell')?.classList.contains('dash-shell--guide-collapsed')
    ).toBe(true);
    expect(window.localStorage.getItem('ytai_dash_guide_collapsed')).toBe('1');

    // Reopen button lives at the top of .dash-main (before .section-header) so it never floats over
    // section action buttons or drops to the bottom on narrower viewports, and example buttons stay aligned with the title.
    const mainEl = container.querySelector('.dash-main')!;
    const reopenEl = mainEl.querySelector('.dash-guide-reopen')!;
    const sectionHeaderEl = mainEl.querySelector('.section-header')!;
    expect(reopenEl).not.toBeNull();
    expect(
      reopenEl.compareDocumentPosition(sectionHeaderEl) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    const headerTop = sectionHeaderEl.querySelector('.section-header-top')!;
    expect(headerTop.querySelector('.section-title')?.textContent).toBe('My Topics');
    expect(headerTop.querySelector('.section-header-actions')?.textContent).toContain(
      '+ Example: Hide Spoilers'
    );

    // Reopen the guide panel
    const showBtn = reopenEl.querySelector<HTMLButtonElement>('button')!;
    expect(showBtn.textContent).toContain('Show Guide & Tips');
    await act(async () => {
      showBtn.click();
    });
    expect(container.querySelector('#dash-guide-panel')).not.toBeNull();
    expect(window.localStorage.getItem('ytai_dash_guide_collapsed')).toBe('0');
  });

  it('syncs Match Modalities checkboxes (including YouTube Category) live with Sandbox evaluation and auto-toggles Thumbnails for non-visual keywords', async () => {
    vi.useFakeTimers();
    try {
      const { chromeMock } = createMockChrome({ advancedMode: true });
      const testCalls: Rule[] = [];
      chromeMock.runtime.sendMessage.mockImplementation(async (msg: Record<string, unknown>) => {
        if (msg.type === 'UI_GET_SNAPSHOT') {
          return {
            rules: [],
            settings: { ...DEFAULT_SETTINGS, consentAccepted: true, advancedMode: true },
            stats: {
              videosScanned: 0,
              videosBlocked: 0,
              videosHighlighted: 0,
              watchPauses: 0,
              avgInferenceMs: 0,
              cacheHitRate: 0,
              activeBackend: 'wasm',
              modelState: 'ready',
            },
            pageStats: null,
            modelStatus: {
              state: 'ready',
              buildMode: 'cws',
              modelPack: 'multilingual-lite',
              modelId: 'test',
              activeBackend: 'wasm',
              webgpuAvailable: false,
              visionReady: true,
              downloadProgress: 100,
              bundledModels: [],
            },
            cacheStats: { cachedVideos: 0, cachedRules: 0, logEntries: 0, diagnosticLogEntries: 0 },
            activeWatchContext: null,
          };
        }
        if (msg.type === 'UI_CLASSIFY_KEYWORDS_VISUAL') {
          const kws = (msg.keywords as string[]) ?? [];
          const perKeyword = kws.map((k) => ({
            keyword: k,
            visual: k.toLowerCase() !== 'music',
            score: k.toLowerCase() === 'music' ? -0.3 : 0.3,
          }));
          return {
            anyVisual: perKeyword.some((p) => p.visual),
            perKeyword,
            source: 'model',
          };
        }
        if (msg.type === 'UI_TEST_RULE') {
          const rule = msg.rule as Rule;
          testCalls.push(rule);
          return {
            type: 'TEST_RULE_RESULT',
            requestId: 'req-1',
            match: rule.modalities.category !== false
              ? {
                  ruleId: rule.id,
                  ruleName: rule.name,
                  ruleType: rule.type,
                  score: 0.92,
                  modality: 'description_tags',
                  matchSource: 'category',
                  matchedExcerpt: 'Music',
                }
              : null,
            textScore: rule.modalities.category !== false ? 0.92 : 0,
            titleScore: rule.modalities.text ? 0.1 : null,
            titleModality: rule.modalities.text ? undefined : 'Title unchecked',
            channelScore: rule.modalities.channel !== false ? 0.1 : null,
            channelModality: rule.modalities.channel !== false ? undefined : 'Channel Name unchecked',
            categoryScore: rule.modalities.category !== false ? 0.92 : null,
            categoryDetail:
              rule.modalities.category !== false ? 'Category: Music' : 'YouTube Category unchecked',
            descriptionScore: rule.modalities.description !== false ? 0.72 : null,
            descriptionDetail:
              rule.modalities.description !== false
                ? 'music · 2 tags'
                : 'Descriptions & Tags unchecked',
            imageScore: null,
            visionDetail: rule.modalities.visual
              ? 'Skipped — non-visual topic ("music")'
              : 'Thumbnails & Video Frames unchecked',
            captionsScore: null,
            captionsAvailable: false,
            inferenceMs: 12,
          };
        }
        return { ok: true };
      });

      root = createRoot(container);
      await act(async () => {
        root!.render(React.createElement(DashboardApp));
      });
      await act(async () => {
        await Promise.resolve();
      });

      const kwTextarea = container.querySelector<HTMLTextAreaElement>('form textarea')!;
      const nativeTextAreaSetter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        'value'
      )?.set;
      const nativeInputSetter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value'
      )?.set;

      // Typing "music" auto-unchecks Thumbnails & Video Frames
      await act(async () => {
        nativeTextAreaSetter?.call(kwTextarea, 'music');
        kwTextarea.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => {
        vi.advanceTimersByTime(220);
        await Promise.resolve();
        await Promise.resolve();
      });

      const findCheckbox = (labelText: string) =>
        [...container.querySelectorAll<HTMLLabelElement>('label.checkbox-item')]
          .find((l) => l.textContent?.includes(labelText))
          ?.querySelector<HTMLInputElement>('input[type="checkbox"]');

      const thumbCheckbox = findCheckbox('Thumbnails & Video Frames')!;
      const categoryCheckbox = findCheckbox('YouTube Category')!;
      const titleCheckbox = findCheckbox('Video Title')!;
      const channelCheckbox = findCheckbox('Channel Name')!;
      expect(thumbCheckbox).not.toBeNull();
      expect(categoryCheckbox).not.toBeNull();
      expect(titleCheckbox).not.toBeNull();
      expect(channelCheckbox).not.toBeNull();
      expect(titleCheckbox.checked).toBe(true);
      expect(channelCheckbox.checked).toBe(true);
      expect(thumbCheckbox.checked).toBe(false);
      expect(categoryCheckbox.checked).toBe(true);

      // Run Sandbox test with a sample YouTube URL
      const urlInput = container.querySelector<HTMLInputElement>('input[type="url"]')!;
      await act(async () => {
        nativeInputSetter?.call(urlInput, 'https://www.youtube.com/watch?v=pmanD_s7G3U');
        urlInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
      const testBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
        b.textContent?.includes('Test YouTube Video URL')
      )!;
      await act(async () => {
        testBtn.click();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(testCalls).toHaveLength(1);
      expect(testCalls[0].modalities.visual).toBe(false);
      expect(testCalls[0].modalities.category).toBe(true);
      expect(container.textContent).toContain('YouTube Category');
      expect(container.textContent).toContain('92%');

      // Unchecking YouTube Category checkbox coalesces rapid toggles (300ms) before re-evaluating Sandbox!
      await act(async () => {
        categoryCheckbox.click();
      });
      await act(async () => {
        vi.advanceTimersByTime(150);
        await Promise.resolve();
      });
      expect(testCalls).toHaveLength(1);
      await act(async () => {
        vi.advanceTimersByTime(180);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(testCalls).toHaveLength(2);
      expect(testCalls[1].modalities.category).toBe(false);
      expect(container.textContent).toContain('YouTube Category unchecked');

      // Unchecking Channel Name independently re-evaluates with channel: false while Video Title stays true
      await act(async () => {
        channelCheckbox.click();
      });
      await act(async () => {
        vi.advanceTimersByTime(330);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(testCalls).toHaveLength(3);
      expect(testCalls[2].modalities.channel).toBe(false);
      expect(testCalls[2].modalities.text).toBe(true);
      expect(container.textContent).toContain('Channel Name unchecked');

      // Watch Playback (/watch) checkbox is present on Hide rules and omitted on Highlight rules
      expect(findCheckbox('Watch Playback (/watch)')).toBeDefined();

      // Switch to Highlight rule -> Captions & Transcript checkbox and Sandbox Captions chip remain enabled,
      // while Watch Playback (/watch) surface checkbox is omitted!
      const highlightModeBtn = [...container.querySelectorAll<HTMLButtonElement>('.segmented-btn')].find(
        (b) => b.textContent?.includes('Highlight & pin to top')
      )!;
      await act(async () => {
        highlightModeBtn.click();
      });
      expect(findCheckbox('Watch Playback (/watch)')).toBeUndefined();
      const captionsCheckbox = findCheckbox('Captions & Transcript')!;
      expect(captionsCheckbox).not.toBeNull();
      expect(captionsCheckbox.disabled).toBe(false);
      expect(captionsCheckbox.checked).toBe(true);
      const sandboxSourceLabels = [
        ...container.querySelectorAll<HTMLButtonElement>('[aria-label="Sandbox active sources"] button'),
      ].map((b) => b.textContent);
      expect(sandboxSourceLabels).toEqual([
        'Title',
        'Channel',
        'Category',
        'Desc/Tags',
        'Thumbnails',
        'Captions',
      ]);
      expect(container.querySelector('#dash-guide-panel')?.textContent).toContain('Captions & Transcript');
      expect(container.querySelector('#dash-guide-panel')?.textContent).toContain('Channel Name');
    } finally {
      vi.useRealTimers();
    }
  });

  it('describes the High Precision pack accurately as a higher-precision 8-bit text + FP16 WebGPU visual upgrade', async () => {
    createMockChrome({ advancedMode: false });

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(DashboardApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    const navButtons = [...container.querySelectorAll<HTMLButtonElement>('.dash-nav-btn')];
    const smartAiBtn = navButtons.find((b) => b.textContent?.includes('Smart AI'))!;
    await act(async () => {
      smartAiBtn.click();
    });

    const mainText = container.querySelector('.dash-main')?.textContent ?? '';
    const guideText = container.querySelector('#dash-guide-panel')?.textContent ?? '';

    expect(mainText).toContain('High Precision (q8 Text + WebGPU Visual)');
    expect(mainText).toContain('8-bit EmbeddingGemma text AI');
    expect(mainText).toContain('FP16');
    expect(mainText).not.toContain('Extra visual and language accuracy');
    expect(mainText).toContain('huggingface.co');
    expect(mainText).toContain('ai.google.dev/gemma/terms');

    expect(guideText).toContain('High Precision (q8 Text + WebGPU Visual)');
    expect(guideText).toContain('8-bit EmbeddingGemma text AI');
    expect(guideText).not.toContain('Extra visual and language accuracy');
  });

  it('opens the Privacy & Legal modal with mandatory model notices, non-affiliation disclaimer, and icon-bearing close button', async () => {
    createMockChrome({ advancedMode: false });

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(DashboardApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    const legalBtn = [...container.querySelectorAll<HTMLButtonElement>('.dash-sidebar button')].find(
      (b) => b.textContent?.includes('Privacy & Legal')
    )!;
    expect(legalBtn).toBeDefined();
    expect(legalBtn.querySelector('svg[data-ui-icon]')).not.toBeNull();

    await act(async () => {
      legalBtn.click();
    });

    const dialog = container.querySelector('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain('Privacy, Terms & Licenses');
    expect(dialog.textContent).toContain(
      'Gemma is provided under and subject to the Gemma Terms of Use found at ai.google.dev/gemma/terms'
    );
    expect(dialog.textContent).toContain('Apache License, Version 2.0');
    expect(dialog.textContent).toContain('not affiliated with, endorsed by, or sponsored by Google LLC or YouTube');
    expect(dialog.textContent).toContain('YouTube is a trademark of Google LLC.');
    expect(dialog.textContent).not.toContain('registered trademark');
    expect(dialog.textContent).not.toMatch(/100%\s*local/i);
    expect(dialog.textContent).toContain('source-available');
    expect(dialog.textContent).toContain('scheduler');
    expect(dialog.textContent).toContain('YouTube cookies');
    expect(dialog.textContent).toContain('Activity history');

    const links = [...dialog.querySelectorAll<HTMLAnchorElement>('a[href]')];
    expect(links.some((a) => a.href === PRIVACY_POLICY_URL && a.target === '_blank')).toBe(true);
    expect(links.some((a) => a.href === TERMS_OF_USE_URL && a.target === '_blank')).toBe(true);

    const closeBtn = dialog.querySelector<HTMLButtonElement>(
      'button[aria-label="Close Privacy and Legal dialog"]'
    )!;
    expect(closeBtn).not.toBeNull();
    expect(closeBtn.querySelector('svg[data-ui-icon]')).not.toBeNull();

    await act(async () => {
      closeBtn.click();
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it('organizes built-in rules into a dedicated Built-in Rules Dashboard tab and syncs the 4-tab Guide panel', async () => {
    const { store } = createMockChrome({
      advancedMode: false,
      hideShortsAds: false,
      hideNsfwContent: false,
    });

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(DashboardApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    // My Topics no longer renders the inline Hide Sponsored Videos/Shorts card
    const mainOnTopics = container.querySelector('.dash-main')!.textContent ?? '';
    expect(mainOnTopics).toContain('My Topics');
    expect(mainOnTopics).not.toContain('Hide Sponsored Videos/Shorts');

    // Guide panel offers all 4 tabs: Topics, Built-in, Smart AI, Activity
    const guideTabLabels = [
      ...container.querySelectorAll<HTMLButtonElement>('#dash-guide-panel [role="tab"]'),
    ].map((b) => b.textContent);
    expect(guideTabLabels).toEqual(['Topics', 'Built-in', 'Smart AI', 'Activity']);

    // Switch Dashboard sidebar to Built-in Rules tab
    const navButtons = [...container.querySelectorAll<HTMLButtonElement>('.dash-nav-btn')];
    const builtInNavBtn = navButtons.find((b) => b.textContent?.includes('Built-in Rules'))!;
    expect(builtInNavBtn).toBeDefined();

    await act(async () => {
      builtInNavBtn.click();
      await Promise.resolve();
    });

    // Main view renders the Built-in Rule Selector with Hide Sponsored Videos/Shorts + Hide NSFW Content
    const mainBuiltIn = container.querySelector('.dash-main')!;
    expect(mainBuiltIn.querySelector('.section-title')?.textContent).toBe('Built-in Rules');
    expect(mainBuiltIn.textContent).toContain('0 of 2 enabled');
    expect(mainBuiltIn.textContent).toContain('Hide Sponsored Videos/Shorts');
    expect(mainBuiltIn.textContent).toContain('Hide NSFW Content');

    // Guide panel automatically follows to Using Built-in Rules
    const guideBuiltIn = container.querySelector('#dash-guide-panel')!.textContent ?? '';
    expect(guideBuiltIn).toContain('Using Built-in Rules');
    expect(guideBuiltIn).toContain('Hide Sponsored Videos/Shorts');
    expect(guideBuiltIn).toContain('Hide NSFW Content');

    // Category filter tabs narrow the catalog cleanly
    const safetyTab = [
      ...mainBuiltIn.querySelectorAll<HTMLButtonElement>('.builtin-category-tabs [role="tab"]'),
    ].find((b) => b.textContent === 'Safety')!;
    await act(async () => {
      safetyTab.click();
    });
    expect(mainBuiltIn.textContent).toContain('Hide NSFW Content');
    expect(mainBuiltIn.textContent).not.toContain('Hide Sponsored Videos/Shorts');

    const allTab = [
      ...mainBuiltIn.querySelectorAll<HTMLButtonElement>('.builtin-category-tabs [role="tab"]'),
    ].find((b) => b.textContent === 'All')!;
    await act(async () => {
      allTab.click();
    });

    // Toggling both rules persists settings and updates sidebar + header counts
    const shortsToggle = mainBuiltIn.querySelector<HTMLInputElement>(
      'input[aria-label="Hide Sponsored Videos/Shorts"]'
    )!;
    const nsfwToggle = mainBuiltIn.querySelector<HTMLInputElement>(
      'input[aria-label="Hide NSFW Content"]'
    )!;
    await act(async () => {
      shortsToggle.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect((store[STORAGE_KEYS.SETTINGS] as ExtensionSettings).hideShortsAds).toBe(true);
    expect(builtInNavBtn.textContent).toContain('Built-in Rules (1/2)');

    await act(async () => {
      nsfwToggle.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect((store[STORAGE_KEYS.SETTINGS] as ExtensionSettings).hideNsfwContent).toBe(true);
    expect(builtInNavBtn.textContent).toContain('Built-in Rules (2/2)');
    expect(mainBuiltIn.textContent).toContain('2 of 2 enabled');

    // Recent Activity tab displays All-Time Stats from snapshot.stats & synchronized Guide copy
    const activityNavBtn = navButtons.find((b) => b.textContent?.includes('Activity'))!;
    await act(async () => {
      activityNavBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    const mainActivity = container.querySelector('.dash-main')!.textContent ?? '';
    const guideActivity = container.querySelector('#dash-guide-panel')!.textContent ?? '';
    expect(mainActivity).toContain('All-Time Stats');
    expect(mainActivity).toContain('Total Hidden');
    expect(mainActivity).toContain('Total Highlighted');
    expect(guideActivity).toContain('All-Time Stats vs. Popup');
  });

  it('renders a decorative inline SVG icon inside every Dashboard and Guide button across all tabs', async () => {
    createMockChrome({ advancedMode: true });

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(DashboardApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    const assertAllButtonsHaveIcons = (contextLabel: string) => {
      const controls = [
        ...container.querySelectorAll<HTMLElement>('button, label.btn, a.btn'),
      ];
      expect(controls.length).toBeGreaterThan(0);
      for (const ctrl of controls) {
        const icon = ctrl.querySelector('svg[data-ui-icon]');
        expect(
          icon,
          `Missing icon in ${contextLabel} control "${ctrl.textContent || ctrl.getAttribute('aria-label')}"`
        ).not.toBeNull();
        expect(icon?.getAttribute('aria-hidden')).toBe('true');
      }
    };

    // Check every Dashboard tab in Advanced mode (including Sandbox, Built-in Rules, Smart AI, Diagnostics)
    assertAllButtonsHaveIcons('My Topics');

    const navButtons = [...container.querySelectorAll<HTMLButtonElement>('.dash-nav-btn')];
    for (const navBtn of navButtons.slice(1)) {
      const label = navBtn.textContent ?? 'tab';
      await act(async () => {
        navBtn.click();
        await Promise.resolve();
        await Promise.resolve();
      });
      assertAllButtonsHaveIcons(label);
    }
  });

  it('disables the Thumbnails checkbox and Sandbox Thumbnails button with a tooltip when visual Smart AI is disabled', async () => {
    createMockChrome(
      { advancedMode: true, aiEnabled: true, modelPack: 'text-only-lite' },
      { state: 'ready', modelPack: 'text-only-lite', visionReady: false }
    );

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(DashboardApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    const thumbLabel = [...container.querySelectorAll<HTMLLabelElement>('label.checkbox-item')].find(
      (l) => l.textContent?.includes('Thumbnails & Video Frames')
    )!;
    const thumbCheckbox = thumbLabel.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(thumbCheckbox.disabled).toBe(true);
    expect(thumbCheckbox.checked).toBe(false);
    expect(thumbLabel.classList.contains('checkbox-item--disabled')).toBe(true);
    expect(thumbCheckbox.title.toLowerCase()).toContain('smart ai');
    expect(thumbCheckbox.title.toLowerCase()).toContain('vision');
    expect(thumbLabel.getAttribute('data-tooltip')).toBe(thumbCheckbox.title);

    const sandboxGroup = container.querySelector('[aria-label="Sandbox active sources"]')!;
    const sandboxThumbBtn = [...sandboxGroup.querySelectorAll('button')].find(
      (b) => b.textContent === 'Thumbnails'
    )!;
    expect(sandboxThumbBtn.disabled).toBe(true);
    expect(sandboxThumbBtn.getAttribute('aria-pressed')).toBe('false');
    expect(sandboxThumbBtn.title.toLowerCase()).toContain('smart ai');
    expect(sandboxThumbBtn.title.toLowerCase()).toContain('vision');
    const slot = sandboxThumbBtn.closest('.source-chip-slot')!;
    expect(slot.classList.contains('source-chip-slot--disabled')).toBe(true);
    expect(slot.getAttribute('data-tooltip')).toBe(sandboxThumbBtn.title);
  });

  it('displays rich download telemetry, stage stepper, per-file breakdown, and working Pause/Resume/Cancel buttons in Smart AI', async () => {
    const downloadDetails = {
      packId: 'multilingual-lite' as const,
      phase: 'downloading' as const,
      loadedBytes: 280 * 1024 * 1024,
      totalBytes: 572 * 1024 * 1024,
      networkLoadedBytes: 280 * 1024 * 1024,
      networkTotalBytes: 572 * 1024 * 1024,
      speedBytesPerSec: 12.5 * 1024 * 1024,
      etaSeconds: 23,
      completedFiles: 4,
      totalFiles: 11,
      cachedFiles: 2,
      activeConnections: 3,
      startedAt: Date.now() - 10_000,
      files: [
        {
          id: 'config',
          file: 'config.json',
          label: 'Text AI config',
          stage: 'text' as const,
          loadedBytes: 1765,
          totalBytes: 1765,
          progress: 100,
          status: 'cached' as const,
        },
        {
          id: 'weights',
          file: 'onnx/model_q4.onnx_data',
          label: 'EmbeddingGemma-300M weights (q4)',
          stage: 'text' as const,
          loadedBytes: 120 * 1024 * 1024,
          totalBytes: 188 * 1024 * 1024,
          progress: 64,
          status: 'downloading' as const,
          speedBytesPerSec: 8.2 * 1024 * 1024,
        },
      ],
      canPause: true,
      canResume: false,
      canCancel: true,
    };

    const { chromeMock } = createMockChrome(
      { advancedMode: false, aiEnabled: true, modelPack: 'multilingual-lite' },
      {
        state: 'downloading',
        modelPack: 'multilingual-lite',
        visionReady: false,
        downloadProgress: 49,
        downloadFile: 'EmbeddingGemma-300M weights (q4)',
        downloadDetails,
      }
    );

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(DashboardApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    const smartAiNav = [...container.querySelectorAll<HTMLButtonElement>('.dash-nav-btn')].find((b) =>
      b.textContent?.includes('Smart AI')
    )!;
    await act(async () => {
      smartAiNav.click();
    });

    const mainText = container.querySelector('.dash-main')!.textContent ?? '';
    expect(mainText).toContain('1. Download Weights');
    expect(mainText).toContain('2. Load Text AI');
    expect(mainText).toContain('3. Load Vision AI');
    expect(mainText).toContain('280.0 MB / 572.0 MB');
    expect(mainText).toContain('12.5 MB/s');
    expect(mainText).toContain('~23s');
    expect(mainText).toContain('4 / 11');
    expect(mainText).toContain('2 from cache');
    expect(mainText).toContain('EmbeddingGemma-300M weights (q4)');

    const pauseBtn = [...container.querySelectorAll<HTMLButtonElement>('.download-controls button')].find(
      (b) => b.textContent === 'Pause'
    )!;
    const cancelBtn = [...container.querySelectorAll<HTMLButtonElement>('.download-controls button')].find(
      (b) => b.textContent === 'Cancel'
    )!;
    expect(pauseBtn).toBeDefined();
    expect(cancelBtn).toBeDefined();

    await act(async () => {
      pauseBtn.click();
      cancelBtn.click();
      await Promise.resolve();
    });
    expect(chromeMock.runtime.sendMessage).toHaveBeenCalledWith({
      type: 'UI_PAUSE_MODEL_DOWNLOAD',
    });
    expect(chromeMock.runtime.sendMessage).toHaveBeenCalledWith({
      type: 'UI_CANCEL_MODEL_DOWNLOAD',
    });

    // Also test Paused state shows Resume button and triggers UI_RESUME_MODEL_DOWNLOAD
    await act(async () => {
      root!.unmount();
    });
    createMockChrome(
      { advancedMode: false, aiEnabled: true, modelPack: 'multilingual-lite' },
      {
        state: 'paused',
        modelPack: 'multilingual-lite',
        visionReady: false,
        downloadProgress: 49,
        downloadDetails: {
          ...downloadDetails,
          phase: 'paused',
          speedBytesPerSec: 0,
          etaSeconds: null,
          activeConnections: 0,
          canPause: false,
          canResume: true,
          canCancel: true,
        },
      }
    );
    const { chromeMock: pausedMock } = createMockChrome(
      { advancedMode: false, aiEnabled: true, modelPack: 'multilingual-lite' },
      {
        state: 'paused',
        modelPack: 'multilingual-lite',
        visionReady: false,
        downloadProgress: 49,
        downloadDetails: {
          ...downloadDetails,
          phase: 'paused',
          speedBytesPerSec: 0,
          etaSeconds: null,
          activeConnections: 0,
          canPause: false,
          canResume: true,
          canCancel: true,
        },
      }
    );
    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(DashboardApp));
    });
    await act(async () => {
      await Promise.resolve();
    });
    const smartAiNavPaused = [
      ...container.querySelectorAll<HTMLButtonElement>('.dash-nav-btn'),
    ].find((b) => b.textContent?.includes('Smart AI'))!;
    await act(async () => {
      smartAiNavPaused.click();
    });

    const resumeBtn = [
      ...container.querySelectorAll<HTMLButtonElement>('.download-controls button'),
    ].find((b) => b.textContent === 'Resume')!;
    expect(resumeBtn).toBeDefined();
    await act(async () => {
      resumeBtn.click();
      await Promise.resolve();
    });
    expect(pausedMock.runtime.sendMessage).toHaveBeenCalledWith({
      type: 'UI_RESUME_MODEL_DOWNLOAD',
      modelPack: 'multilingual-lite',
    });
  });

  it('keeps unfinished setup stages active rather than completed while loading and switching models', async () => {
    const baseCompletedDetails = {
      packId: 'multilingual-balanced' as const,
      phase: 'initializing_text' as const,
      loadedBytes: 679.1 * 1024 * 1024,
      totalBytes: 679.1 * 1024 * 1024,
      networkLoadedBytes: 679.1 * 1024 * 1024,
      networkTotalBytes: 679.1 * 1024 * 1024,
      speedBytesPerSec: 0,
      etaSeconds: null,
      completedFiles: 11,
      totalFiles: 11,
      cachedFiles: 0,
      activeConnections: 0,
      startedAt: Date.now() - 20_000,
      files: [],
      canPause: false,
      canResume: false,
      canCancel: true,
    };

    const renderSmartAi = async (modelStatusOverride: Record<string, unknown>, modelPack = 'multilingual-balanced') => {
      if (root) {
        await act(async () => {
          root!.unmount();
        });
      }
      createMockChrome(
        { advancedMode: false, aiEnabled: true, modelPack: modelPack as 'multilingual-balanced' | 'text-only-lite' },
        modelStatusOverride
      );
      root = createRoot(container);
      await act(async () => {
        root!.render(React.createElement(DashboardApp));
      });
      await act(async () => {
        await Promise.resolve();
      });
      const smartAiNav = [...container.querySelectorAll<HTMLButtonElement>('.dash-nav-btn')].find(
        (b) => b.textContent?.includes('Smart AI')
      )!;
      await act(async () => {
        smartAiNav.click();
      });
    };

    const getStepClasses = () =>
      [...container.querySelectorAll<HTMLElement>('.download-stepper .download-step')].map((el) => ({
        text: el.textContent ?? '',
        done: el.classList.contains('download-step--done'),
        active: el.classList.contains('download-step--active'),
      }));

    // 1. Step 1/3 text AI warmup at 36%: only Download Weights is done; Load Text AI is active; Load Vision AI is pending
    await renderSmartAi({
      state: 'loading',
      modelPack: 'multilingual-balanced',
      visionReady: false,
      downloadProgress: 36,
      downloadFile: 'Step 1/3: Warming up text AI (WASM)...',
      loadPhase: 'initializing_text',
      downloadDetails: baseCompletedDetails,
    });

    const step1States = getStepClasses();
    expect(step1States).toHaveLength(3);
    expect(step1States[0]).toMatchObject({ text: '1. Download Weights', done: true, active: false });
    expect(step1States[1]).toMatchObject({ text: '2. Load Text AI', done: false, active: true });
    expect(step1States[2]).toMatchObject({ text: '3. Load Vision AI', done: false, active: false });

    const step1Text = container.querySelector('.download-panel')!.textContent ?? '';
    expect(step1Text).toContain('Initializing EmbeddingGemma text engine...');
    expect(step1Text).toContain('100% downloaded');
    expect(step1Text).not.toContain('36% complete');
    expect(step1Text).toContain('Loading Text AI');
    expect(step1Text).toContain('Initializing');

    // 2. Step 2/3 & 3/3 vision init at 72%: Download Weights and Load Text AI are done; Load Vision AI is active
    await renderSmartAi({
      state: 'loading',
      modelPack: 'multilingual-balanced',
      visionReady: false,
      downloadProgress: 72,
      downloadFile: 'Step 3/3: Vision AI (WEBGPU) (vision_model_fp16.onnx)',
      loadPhase: 'initializing_vision',
      downloadDetails: { ...baseCompletedDetails, phase: 'initializing_vision' },
    });

    const step2States = getStepClasses();
    expect(step2States[0]).toMatchObject({ done: true, active: false });
    expect(step2States[1]).toMatchObject({ done: true, active: false });
    expect(step2States[2]).toMatchObject({ done: false, active: true });

    // 3. Finalizing rules (warming_up) at 98%: final step remains active until state === 'ready'
    await renderSmartAi({
      state: 'loading',
      modelPack: 'multilingual-balanced',
      visionReady: true,
      downloadProgress: 98,
      downloadFile: 'Finalizing topic rules...',
      loadPhase: 'warming_up',
      downloadDetails: { ...baseCompletedDetails, phase: 'warming_up' },
    });

    const step3States = getStepClasses();
    expect(step3States[0]).toMatchObject({ done: true, active: false });
    expect(step3States[1]).toMatchObject({ done: true, active: false });
    expect(step3States[2]).toMatchObject({ done: false, active: true });

    // 4. Text-only pack during warming_up at 98%: Step 2 remains active (never all steps done while loading)
    await renderSmartAi(
      {
        state: 'loading',
        modelPack: 'text-only-lite',
        visionReady: false,
        downloadProgress: 98,
        downloadFile: 'Finalizing topic rules...',
        loadPhase: 'warming_up',
        downloadDetails: { ...baseCompletedDetails, packId: 'text-only-lite', phase: 'warming_up' },
      },
      'text-only-lite'
    );

    const textOnlyStates = getStepClasses();
    expect(textOnlyStates).toHaveLength(2);
    expect(textOnlyStates[0]).toMatchObject({ text: '1. Download Weights', done: true, active: false });
    expect(textOnlyStates[1]).toMatchObject({ text: '2. Load Text AI', done: false, active: true });

    // 5. Switching between already-cached packs (no downloadDetails, uses ModelStatus.loadPhase)
    await renderSmartAi({
      state: 'loading',
      modelPack: 'multilingual-balanced',
      visionReady: false,
      downloadProgress: 70,
      downloadFile: 'Step 3/3: Thumbnail & video vision AI',
      loadPhase: 'initializing_vision',
      downloadDetails: undefined,
    });

    const cachedSwitchStates = getStepClasses();
    expect(cachedSwitchStates[0]).toMatchObject({ done: true, active: false });
    expect(cachedSwitchStates[1]).toMatchObject({ done: true, active: false });
    expect(cachedSwitchStates[2]).toMatchObject({ done: false, active: true });
    expect(container.querySelector('.download-panel')!.textContent).toContain(
      'Initializing SigLIP 2 vision engine...'
    );
  });

  it('renders YouTube Requests & Privacy toggles with On/Off guidance in Smart AI (Easy & Advanced) and syncs Guide & Tips', async () => {
    const { chromeMock, store } = createMockChrome({ advancedMode: false });

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(DashboardApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    // Switch to Smart AI tab in Easy mode
    const smartAiNavBtn = [...container.querySelectorAll<HTMLButtonElement>('.dash-nav-btn')].find(
      (b) => b.textContent?.includes('Smart AI')
    )!;
    await act(async () => {
      smartAiNavBtn.click();
      await Promise.resolve();
    });

    // Card renders in Easy mode with both toggles and clear Turn On / Turn Off explanations
    const cardText = container.querySelector('.request-policy-card')?.textContent ?? '';
    expect(cardText).toContain('YouTube Requests & Privacy');
    expect(cardText).toContain('Low-Traffic (Recommended)');
    expect(cardText).toContain('Page-Data-Only mode');
    expect(cardText).toContain('Low-Traffic mode');
    expect(cardText).toContain('Turn On when');
    expect(cardText).toContain('Turn Off when');
    expect(cardText).toContain('request captions for the video you are watching from within the YouTube page');
    expect(cardText).toContain('Live Rule Sandbox lookups you start');
    expect(cardText).not.toContain('zero background youtube.com API or caption lookups');

    // Guide & Tips panel on Smart AI tab includes synchronized YouTube Requests & Privacy section
    const guideText = container.querySelector('#dash-guide-panel')?.textContent ?? '';
    expect(guideText).toContain('YouTube Requests & Privacy');
    expect(guideText).toContain('Page-Data-Only mode');
    expect(guideText).toContain('Low-Traffic mode (Recommended)');
    expect(guideText).toContain('request captions for the video you are watching from within the YouTube page');
    expect(guideText).toContain('Live Rule Sandbox lookups you start');

    const pageDataToggle = container.querySelector<HTMLInputElement>(
      'input[aria-label="Page-Data-Only mode"]'
    )!;
    const lowTrafficToggle = container.querySelector<HTMLInputElement>(
      'input[aria-label="Low-Traffic mode"]'
    )!;
    expect(pageDataToggle.checked).toBe(false);
    expect(lowTrafficToggle.checked).toBe(true);

    // Toggle Page-Data-Only mode ON
    await act(async () => {
      pageDataToggle.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect((store[STORAGE_KEYS.SETTINGS] as ExtensionSettings).pageDataOnlyMode).toBe(true);
    const updatedCardText = container.querySelector('.request-policy-card')?.textContent ?? '';
    expect(updatedCardText).toContain('Page-Data Only');
    expect(updatedCardText).toContain('No background lookups');
    expect(updatedCardText).not.toContain('Zero youtube.com API calls');
    expect(container.querySelector('.request-policy-note')?.textContent).toContain(
      'i.ytimg.com'
    );

    // Toggle Page-Data-Only OFF and Low-Traffic OFF
    await act(async () => {
      pageDataToggle.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      lowTrafficToggle.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect((store[STORAGE_KEYS.SETTINGS] as ExtensionSettings).pageDataOnlyMode).toBe(false);
    expect((store[STORAGE_KEYS.SETTINGS] as ExtensionSettings).lowTrafficMode).toBe(false);
    expect(container.querySelector('.request-policy-card')?.textContent).toContain(
      'Standard (Rate-Limited)'
    );
    expect(chromeMock.storage.local.set).toHaveBeenCalled();

    // Every button on the Smart AI tab still has an inline decorative UiIcon SVG
    const buttons = [...container.querySelectorAll<HTMLButtonElement>('button')];
    for (const btn of buttons) {
      expect(btn.querySelector('svg[data-ui-icon]')).not.toBeNull();
    }
  });

  it('renders the state-aware extension icon, Light/Dark theme switch, GitHub repo button, and Bug issues link in the Dashboard sidebar', async () => {
    createMockChrome({ masterEnabled: true, aiEnabled: true }, { state: 'ready' });

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(DashboardApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    const sidebar = container.querySelector('.dash-sidebar')!;
    expect(sidebar.querySelector('.status-dot')).toBeNull();
    const brandIcon = sidebar.querySelector<HTMLImageElement>('img.brand-icon')!;
    expect(brandIcon).not.toBeNull();
    expect(brandIcon.getAttribute('src')).toContain('icon48.png');
    expect(brandIcon.getAttribute('data-brand-icon-mode')).toBe('active');
    const brandIconLink = brandIcon.closest<HTMLAnchorElement>('a');
    expect(brandIconLink).not.toBeNull();
    expect(brandIconLink?.getAttribute('href')).toBe(WEBSITE_URL);
    expect(brandIconLink?.target).toBe('_blank');
    expect(brandIconLink?.rel).toContain('noopener');

    // GitHub repository button & Bug issues icon link
    const repoLink = sidebar.querySelector<HTMLAnchorElement>(`a[href="${REPO_URL}"]`)!;
    const bugLink = sidebar.querySelector<HTMLAnchorElement>(`a[href="${ISSUES_URL}"]`)!;
    expect(repoLink).not.toBeNull();
    expect(repoLink.textContent).toContain('GitHub');
    expect(repoLink.target).toBe('_blank');
    expect(repoLink.rel).toContain('noopener');
    expect(repoLink.querySelector('svg[data-ui-icon="github"]')).not.toBeNull();

    expect(bugLink).not.toBeNull();
    expect(bugLink.getAttribute('aria-label')).toBe('Report a bug on GitHub Issues');
    expect(bugLink.target).toBe('_blank');
    expect(bugLink.rel).toContain('noopener');
    expect(bugLink.querySelector('svg[data-ui-icon="bug"]')).not.toBeNull();

    // Theme toggle defaults to browser dark when matchMedia is absent -> clicking switches to light & persists
    expect(document.documentElement.dataset.theme).toBeUndefined();
    const toLightBtn = sidebar.querySelector<HTMLButtonElement>(
      'button[aria-label="Switch to light mode"]'
    )!;
    expect(toLightBtn).not.toBeNull();
    expect(toLightBtn.querySelector('svg[data-ui-icon="sun"]')).not.toBeNull();

    await act(async () => {
      toLightBtn.click();
    });
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');

    const toDarkBtn = sidebar.querySelector<HTMLButtonElement>(
      'button[aria-label="Switch to dark mode"]'
    )!;
    expect(toDarkBtn).not.toBeNull();
    expect(toDarkBtn.querySelector('svg[data-ui-icon="moon"]')).not.toBeNull();

    // Guide & Tips reflects updated 3-tab Popup, Light/Dark theme, and GitHub/Bug links
    const guideText = container.querySelector('#dash-guide-panel')?.textContent ?? '';
    expect(guideText).toContain('My Rules, New Rule, and Built-in Rules tabs');
    expect(guideText).toContain('Light/Dark theme');
    expect(guideText).toContain('GitHub and Bug buttons');
  });

  it('clearly links Live Rule Sandbox to the left rule editor without requiring saving first', async () => {
    createMockChrome({ advancedMode: true }, { state: 'ready', visionReady: true });

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(DashboardApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    const getSandboxCard = () =>
      [...container.querySelectorAll<HTMLElement>('.card')].find((c) =>
        c.textContent?.includes('Live Rule Sandbox')
      )!;

    // 1. Before typing any keywords on the left, Sandbox explains left-panel linkage & Step 1/Step 2 without saving
    const initialSandboxText = getSandboxCard().textContent ?? '';
    expect(initialSandboxText).toContain('Add a New Topic on the left');
    expect(initialSandboxText).toContain('no need to save it first');
    expect(initialSandboxText).toContain('Step 1:');
    expect(initialSandboxText).toContain('Type at least one topic or keyword in the left panel first');

    const guideText = container.querySelector('#dash-guide-panel')?.textContent ?? '';
    expect(guideText).toContain('Type any topics or keywords into the rule editor on the left (no need to save first)');

    // 2. Typing keywords into the left textarea updates Sandbox live to show the unsaved draft keywords
    const kwTextarea = container.querySelector<HTMLTextAreaElement>(
      'textarea[placeholder*="spiders"]'
    )!;
    const nativeTextAreaSetter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      'value'
    )?.set;
    await act(async () => {
      nativeTextAreaSetter?.call(kwTextarea, 'food, ramen');
      kwTextarea.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const liveSandboxText = getSandboxCard().textContent ?? '';
    expect(liveSandboxText).toContain('Testing live draft from left panel (unsaved):');
    expect(liveSandboxText).toContain('food, ramen');
    expect(liveSandboxText).not.toContain('Step 1:');
    expect(liveSandboxText).not.toContain('Type at least one topic or keyword in the left panel first');

    // 3. Unchecking all active source chips disables Sandbox Test & Save buttons with a clear warning
    const sourceChips = [...getSandboxCard().querySelectorAll<HTMLButtonElement>('.source-chip')];
    for (const chip of sourceChips) {
      if (chip.getAttribute('aria-pressed') === 'true') {
        await act(async () => {
          chip.click();
        });
      }
    }
    const testBtn = [...getSandboxCard().querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Test')
    )!;
    expect(testBtn.disabled).toBe(true);
    expect(getSandboxCard().textContent).toContain(
      'Select at least one Match Modality / source above to test this rule.'
    );
    const saveBtn = container.querySelector<HTMLButtonElement>('form.card button[type="submit"]')!;
    expect(saveBtn.disabled).toBe(true);
    expect(container.querySelector('form.card')?.textContent).toContain(
      'Enable at least one Match Modality to test or save this topic.'
    );

    // Re-enable Title chip so form can be saved and test duplicate-topic detection
    await act(async () => {
      sourceChips[0].click();
    });
    expect(saveBtn.disabled).toBe(false);
    await act(async () => {
      saveBtn.click();
    });
    await act(async () => {
      await Promise.resolve();
    });

    // Attempting to save an identical duplicate Hide rule (even reordered/capitalized) shows warning + Edit existing
    await act(async () => {
      nativeTextAreaSetter?.call(kwTextarea, 'Ramen, FOOD');
      kwTextarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      saveBtn.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    const alertBanner = container.querySelector('form.card [role="alert"]');
    expect(alertBanner?.textContent).toContain('already exists');
    expect(alertBanner?.textContent).toContain('Edit existing');
  });

  it('shows pre-download CPU-only guidance and Best for CPU-only badge in Smart AI when WebGPU is unavailable', async () => {
    createMockChrome(
      { advancedMode: false },
      { state: 'not_downloaded', webgpuAvailable: false, visionReady: false }
    );

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(DashboardApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    const smartAiBtn = [...container.querySelectorAll<HTMLButtonElement>('.dash-nav-btn')].find(
      (b) => b.textContent?.includes('Smart AI')
    )!;
    await act(async () => {
      smartAiBtn.click();
    });

    const mainText = container.querySelector('.dash-main')?.textContent ?? '';
    expect(mainText).toContain('CPU-only device detected (WebGPU unavailable)');
    expect(mainText).toContain('Best for CPU-only');

    const guideText = container.querySelector('#dash-guide-panel')?.textContent ?? '';
    expect(guideText).toContain('Best for CPU-only');
  });

  it('shows a Hide-precedence warning banner in My Topics editor and on conflicting topic cards without blocking save', async () => {
    createMockChrome({ advancedMode: false });

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(DashboardApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    const nativeTextAreaSetter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      'value'
    )?.set;
    const getForm = () => container.querySelector<HTMLFormElement>('form.card')!;
    const getKwTextarea = () => getForm().querySelector<HTMLTextAreaElement>('textarea')!;
    const getSaveBtn = () => getForm().querySelector<HTMLButtonElement>('button[type="submit"]')!;

    // 1. Save a Hide rule for "spoilers, leaks"
    await act(async () => {
      nativeTextAreaSetter?.call(getKwTextarea(), 'spoilers, leaks');
      getKwTextarea().dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      getSaveBtn().click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(container.querySelectorAll('.rule-row')).toHaveLength(1);
    expect(container.querySelector('.rule-conflict-banner')).toBeNull();

    // 2. Switch editor to Highlight and type overlapping keyword "Spoilers" -> warning banner appears, Save remains enabled
    const highlightToggleBtn = [...getForm().querySelectorAll<HTMLButtonElement>('.segmented-btn')].find(
      (b) => b.textContent?.includes('Highlight')
    )!;
    await act(async () => {
      highlightToggleBtn.click();
    });
    await act(async () => {
      nativeTextAreaSetter?.call(getKwTextarea(), 'Spoilers, trailers');
      getKwTextarea().dispatchEvent(new Event('input', { bubbles: true }));
    });
    const draftConflictBanner = getForm().querySelector<HTMLElement>('.rule-conflict-banner');
    expect(draftConflictBanner).not.toBeNull();
    expect(draftConflictBanner?.getAttribute('role')).toBe('status');
    expect(draftConflictBanner?.textContent).toContain('Spoilers');
    expect(draftConflictBanner?.textContent).toContain('Hide rule takes precedence');
    expect(getSaveBtn().disabled).toBe(false);

    // 3. Save the Highlight rule -> both Hide and Highlight topic cards show the warning banner
    await act(async () => {
      getSaveBtn().click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    const ruleRows = [...container.querySelectorAll<HTMLElement>('.rule-row')];
    expect(ruleRows).toHaveLength(2);
    for (const row of ruleRows) {
      const banner = row.querySelector<HTMLElement>('.rule-conflict-banner');
      expect(banner).not.toBeNull();
      expect(banner?.textContent).toContain('Hide rule takes precedence');
    }

    // 4. Disabling one conflicting rule clears the warning banner from both cards; re-enabling restores it
    const firstSwitch = ruleRows[0].querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => {
      firstSwitch.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(container.querySelectorAll('.rule-row .rule-conflict-banner')).toHaveLength(0);

    const refreshedFirstSwitch = container.querySelector<HTMLInputElement>(
      '.rule-row input[type="checkbox"]'
    )!;
    await act(async () => {
      refreshedFirstSwitch.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(container.querySelectorAll('.rule-row .rule-conflict-banner')).toHaveLength(2);

    // 5. Guide panel documents the Hide + Highlight keyword conflict banner
    const guideText = container.querySelector('#dash-guide-panel')?.textContent ?? '';
    expect(guideText).toContain('Hide rule takes precedence');
  });

  it('displays a small banner in Dashboard editor (Simple & Advanced) and saved topic cards when Thumbnails is auto-disabled for non-visual-only keywords', async () => {
    vi.useFakeTimers();
    try {
      const { store } = createMockChrome({ advancedMode: false });

      root = createRoot(container);
      await act(async () => {
        root!.render(React.createElement(DashboardApp));
      });
      await act(async () => {
        await Promise.resolve();
      });

      const nativeTextAreaSetter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        'value'
      )?.set;
      const getForm = () => container.querySelector<HTMLFormElement>('form.card')!;
      const getKwTextarea = () => getForm().querySelector<HTMLTextAreaElement>('textarea')!;
      const getSaveBtn = () => getForm().querySelector<HTMLButtonElement>('button[type="submit"]')!;

      // 1. Simple mode: typing non-visual-only "music" shows the small banner in the editor
      await act(async () => {
        nativeTextAreaSetter?.call(getKwTextarea(), 'music');
        getKwTextarea().dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => {
        vi.advanceTimersByTime(220);
        await Promise.resolve();
        await Promise.resolve();
      });
      const editorBannerSimple = getForm().querySelector<HTMLElement>('.rule-visual-auto-banner');
      expect(editorBannerSimple).not.toBeNull();
      expect(editorBannerSimple?.textContent).toContain(
        'Non-visual keywords only — Thumbnails source has been auto-disabled.'
      );

      // Adding a visual keyword ("music, sunset") clears the banner
      await act(async () => {
        nativeTextAreaSetter?.call(getKwTextarea(), 'music, sunset');
        getKwTextarea().dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => {
        vi.advanceTimersByTime(220);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(getForm().querySelector('.rule-visual-auto-banner')).toBeNull();

      // Switch back to non-visual-only "music, podcast" and save -> saved card displays the banner
      await act(async () => {
        nativeTextAreaSetter?.call(getKwTextarea(), 'music, podcast');
        getKwTextarea().dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => {
        vi.advanceTimersByTime(220);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(getForm().querySelector('.rule-visual-auto-banner')).not.toBeNull();

      await act(async () => {
        getSaveBtn().click();
        await Promise.resolve();
        await Promise.resolve();
      });
      const savedRule = (store[STORAGE_KEYS.RULES] as Rule[])[0];
      expect(savedRule.visualAutoDisabled).toBe(true);
      expect(savedRule.modalities.visual).toBe(false);

      const cardBanner = container.querySelector<HTMLElement>('.rule-row .rule-visual-auto-banner');
      expect(cardBanner).not.toBeNull();
      expect(cardBanner?.textContent).toContain(
        'Non-visual keywords only — Thumbnails source has been auto-disabled.'
      );

      // 2. Starter non-visual example rule ("+ Example: Hide Spoilers") also shows the banner on its card
      const spoilersBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
        b.textContent?.includes('Example: Hide Spoilers')
      )!;
      await act(async () => {
        spoilersBtn.click();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(container.querySelectorAll('.rule-row .rule-visual-auto-banner')).toHaveLength(2);

      // 3. Switch to Advanced mode: editor keeps showing banner on non-visual keywords and hides it when manually toggled
      const enableAdvBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent === 'Enable Advanced mode'
      )!;
      await act(async () => {
        enableAdvBtn.click();
        await Promise.resolve();
        await Promise.resolve();
      });

      await act(async () => {
        nativeTextAreaSetter?.call(getKwTextarea(), 'podcast');
        getKwTextarea().dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => {
        vi.advanceTimersByTime(220);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(getForm().querySelector('.rule-visual-auto-banner')).not.toBeNull();

      const thumbCheckbox = [...getForm().querySelectorAll<HTMLLabelElement>('label.checkbox-item')]
        .find((l) => l.textContent?.includes('Thumbnails & Video Frames'))!
        .querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      expect(thumbCheckbox.checked).toBe(false);
      await act(async () => {
        thumbCheckbox.click();
      });
      expect(thumbCheckbox.checked).toBe(true);
      expect(getForm().querySelector('.rule-visual-auto-banner')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
