import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import packageJson from '../../package.json';
import { ISSUES_URL, REPO_URL } from '../../src/shared/legal';
import type { UiSnapshotResponse } from '../../src/shared/messages';
import {
  createNewRule,
  STORAGE_KEYS,
  updateRuleModalitiesAtomic,
  updateRuleThresholdAtomic,
} from '../../src/shared/storage';
import {
  DEFAULT_SETTINGS,
  type ExtensionSettings,
  type ModelStatus,
  type PageStats,
  type Rule,
} from '../../src/shared/types';
import { PopupApp } from '../../src/ui/popup/App';
import { THEME_STORAGE_KEY } from '../../src/ui/shared/theme';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function createMockChrome(
  initialRules: Rule[],
  advancedMode: boolean,
  options: {
    pageStats?: PageStats | null;
    allTimeStats?: Partial<UiSnapshotResponse['stats']>;
    settings?: Partial<ExtensionSettings>;
    modelStatus?: Partial<ModelStatus>;
  } = {}
) {
  const store: Record<string, unknown> = {
    [STORAGE_KEYS.RULES]: initialRules,
    [STORAGE_KEYS.SETTINGS]: {
      ...DEFAULT_SETTINGS,
      consentAccepted: true,
      advancedMode,
      ...(options.settings ?? {}),
    },
  };

  const buildSnapshot = (): UiSnapshotResponse => ({
    rules: (store[STORAGE_KEYS.RULES] as Rule[]) ?? [],
    settings: (store[STORAGE_KEYS.SETTINGS] as typeof DEFAULT_SETTINGS) ?? { ...DEFAULT_SETTINGS },
    stats: {
      videosScanned: 0,
      videosBlocked: 0,
      videosHighlighted: 0,
      watchPauses: 0,
      avgInferenceMs: 0,
      cacheHitRate: 0,
      activeBackend: 'keyword-only',
      modelState: 'ready',
      ...(options.allTimeStats ?? {}),
    },
    pageStats: options.pageStats ?? null,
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
      ...(options.modelStatus ?? {}),
    },
    cacheStats: { cachedVideos: 0, cachedRules: 0, logEntries: 0 },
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
    tabs: {
      create: vi.fn(async () => ({})),
    },
    runtime: {
      sendMessage: vi.fn(async (msg: { type: string }) => {
        if (msg.type === 'UI_GET_SNAPSHOT') return buildSnapshot();
        return { ok: true };
      }),
      openOptionsPage: vi.fn(),
    },
  };

  (globalThis as unknown as { chrome: unknown }).chrome = chromeMock;
  return { store, chromeMock };
}

function clickPopupTab(container: HTMLElement, tabLabel: 'My Rules' | 'New Rule' | 'Built-in Rules'): void {
  const tabBtn = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) =>
    b.textContent?.includes(tabLabel)
  );
  if (!tabBtn) {
    throw new Error(`Popup tab "${tabLabel}" not found`);
  }
  tabBtn.click();
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const proto = HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('Popup Rule Threshold Picker', () => {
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

  it('updateRuleThresholdAtomic updates only the targeted rule and clamps values safely', async () => {
    const r1 = createNewRule({ name: 'Spoilers', type: 'filter', keywords: ['spoiler'] });
    const r2 = createNewRule({ name: 'Jazz', type: 'highlighter', keywords: ['jazz'] });
    expect(r1.threshold).toBe(0.7);
    expect(r2.threshold).toBe(0.7);
    const { store } = createMockChrome([r1, r2], false);

    const updated = await updateRuleThresholdAtomic(r1.id, 0.85);
    expect(updated.find((r) => r.id === r1.id)?.threshold).toBe(0.85);
    expect(updated.find((r) => r.id === r2.id)?.threshold).toBe(0.7);

    const clamped = await updateRuleThresholdAtomic(r2.id, 5); // 5 -> 0.05 via >1 percent normalization
    expect(clamped.find((r) => r.id === r2.id)?.threshold).toBe(0.05);
    expect((store[STORAGE_KEYS.RULES] as Rule[]).find((r) => r.id === r1.id)?.threshold).toBe(0.85);
  });

  it('renders 3 preset buttons (Strict / Balanced / Broad) for new topics and every rule in Easy mode', async () => {
    const r1 = createNewRule({ name: 'Spoilers', type: 'filter', keywords: ['spoiler'], threshold: 0.7 });
    const r2 = createNewRule({ name: 'Cooking', type: 'highlighter', keywords: ['cooking'], threshold: 0.85 });
    const { store } = createMockChrome([r1, r2], false);

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(PopupApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    // No range sliders in Easy mode
    expect(container.querySelectorAll('input[type="range"]')).toHaveLength(0);

    // My Rules tab is active by default: 2 saved sensitivity groups (Spoilers + Cooking)
    const spoilersGroup = container.querySelector('[aria-label="Spoilers sensitivity"]')!;
    const cookingGroup = container.querySelector('[aria-label="Cooking sensitivity"]')!;
    expect(spoilersGroup.querySelectorAll('button')).toHaveLength(3);
    expect(cookingGroup.querySelectorAll('button')).toHaveLength(3);

    // Initial active preset states match each rule's threshold
    const spoilersBalanced = [...spoilersGroup.querySelectorAll('button')].find(
      (b) => b.textContent === 'Balanced'
    )!;
    const cookingStrict = [...cookingGroup.querySelectorAll('button')].find(
      (b) => b.textContent === 'Strict'
    )!;
    expect(spoilersBalanced.getAttribute('aria-pressed')).toBe('true');
    expect(cookingStrict.getAttribute('aria-pressed')).toBe('true');

    // Click "Broad" on Spoilers -> persists 0.52 for Spoilers without changing Cooking
    const spoilersBroad = [...spoilersGroup.querySelectorAll('button')].find(
      (b) => b.textContent === 'Broad'
    )!;
    await act(async () => {
      spoilersBroad.click();
      await Promise.resolve();
    });

    const rulesAfterClick = store[STORAGE_KEYS.RULES] as Rule[];
    expect(rulesAfterClick.find((r) => r.id === r1.id)?.threshold).toBe(0.52);
    expect(rulesAfterClick.find((r) => r.id === r2.id)?.threshold).toBe(0.85);

    // Click "Balanced" on Spoilers -> persists 0.70
    await act(async () => {
      spoilersBalanced.click();
      await Promise.resolve();
    });
    expect((store[STORAGE_KEYS.RULES] as Rule[]).find((r) => r.id === r1.id)?.threshold).toBe(0.7);

    // Switch to New Rule tab, pick "Strict", add a new topic -> created with 0.85 and auto-returns to My Rules
    await act(async () => {
      clickPopupTab(container, 'New Rule');
    });
    const newTopicGroup = container.querySelector('[aria-label="New topic sensitivity"]')!;
    expect(newTopicGroup.querySelectorAll('button')).toHaveLength(3);
    const newStrict = [...newTopicGroup.querySelectorAll('button')].find(
      (b) => b.textContent === 'Strict'
    )!;
    const kwInput = container.querySelector<HTMLInputElement>('form input[required]')!;
    const form = container.querySelector<HTMLFormElement>('form')!;
    await act(async () => {
      newStrict.click();
      setInputValue(kwInput, 'chess');
    });
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    const rulesAfterAdd = store[STORAGE_KEYS.RULES] as Rule[];
    const added = rulesAfterAdd.find((r) => r.keywords.includes('chess'));
    expect(added).toBeDefined();
    expect(added?.threshold).toBe(0.85);
    expect(container.querySelector('#popup-panel-my-rules')).not.toBeNull();
  });

  it('renders percentage sliders for new topics and every saved rule in Advanced mode', async () => {
    const r1 = createNewRule({ name: 'Spoilers', type: 'filter', keywords: ['spoiler'], threshold: 0.7 });
    const r2 = createNewRule({ name: 'Cooking', type: 'highlighter', keywords: ['cooking'], threshold: 0.85 });
    const { store } = createMockChrome([r1, r2], true);

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(PopupApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    // No Easy-mode 3-button preset groups in Advanced mode
    expect(container.querySelector('[aria-label="Spoilers sensitivity"]')).toBeNull();

    // 2 saved rule sliders on My Rules tab: Spoilers + Cooking
    const spoilersSlider = container.querySelector<HTMLInputElement>('input[aria-label="Spoilers threshold"]')!;
    const cookingSlider = container.querySelector<HTMLInputElement>('input[aria-label="Cooking threshold"]')!;
    expect(spoilersSlider).not.toBeNull();
    expect(cookingSlider).not.toBeNull();
    expect(spoilersSlider.value).toBe('0.7');
    expect(cookingSlider.value).toBe('0.85');

    // Drag Spoilers slider to 0.77 and release -> updates readout & persists 0.77 atomically
    await act(async () => {
      setInputValue(spoilersSlider, '0.77');
    });
    expect(spoilersSlider.parentElement?.textContent).toContain('77%');

    await act(async () => {
      spoilersSlider.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      await Promise.resolve();
    });

    const rulesAfterSlide = store[STORAGE_KEYS.RULES] as Rule[];
    expect(rulesAfterSlide.find((r) => r.id === r1.id)?.threshold).toBe(0.77);
    expect(rulesAfterSlide.find((r) => r.id === r2.id)?.threshold).toBe(0.85);

    // New Rule tab renders New topic threshold slider
    await act(async () => {
      clickPopupTab(container, 'New Rule');
    });
    const newSlider = container.querySelector<HTMLInputElement>('input[aria-label="New topic threshold"]')!;
    expect(newSlider).not.toBeNull();
    expect(newSlider.value).toBe('0.7');

    const footer = container.querySelector('.popup-footer');
    expect(footer?.textContent).toContain(`v${packageJson.version}`);
    expect(footer?.textContent).not.toContain('100% private & local');
  });

  it('supports configuring per-rule sources before and after creation in the popup', async () => {
    const rFilter = createNewRule({
      name: 'Music',
      type: 'filter',
      keywords: ['music'],
      threshold: 0.65,
    });
    const rHighlight = createNewRule({
      name: 'Anime',
      type: 'highlighter',
      keywords: ['anime'],
      threshold: 0.65,
    });
    const { store } = createMockChrome([rFilter, rHighlight], false);

    // 1. Atomic storage helper updates only the targeted rule's requested modality flags
    const afterAtomic = await updateRuleModalitiesAtomic(rFilter.id, { visual: false });
    expect(afterAtomic.find((r) => r.id === rFilter.id)?.modalities).toEqual({
      text: true,
      channel: true,
      category: true,
      description: true,
      visual: false,
      captions: true,
    });
    expect(afterAtomic.find((r) => r.id === rHighlight.id)?.modalities.visual).toBe(true);

    // 2. Render popup and verify source chips for saved rules on My Rules tab
    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(PopupApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    const musicSourcesGroup = container.querySelector('[aria-label="Music sources"]')!;
    const animeSourcesGroup = container.querySelector('[aria-label="Anime sources"]')!;

    // Both Hide and Highlight rules show all 6 sources (Title, Channel, Category, Desc/Tags, Thumbnails, Captions)
    expect([...musicSourcesGroup.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'Title',
      'Channel',
      'Category',
      'Desc/Tags',
      'Thumbnails',
      'Captions',
    ]);
    expect([...animeSourcesGroup.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'Title',
      'Channel',
      'Category',
      'Desc/Tags',
      'Thumbnails',
      'Captions',
    ]);
    expect(
      [...animeSourcesGroup.querySelectorAll('button')].map((b) => b.classList.contains('source-chip--sm'))
    ).toEqual([false, false, false, false, false, false]);

    // Saved Music rule reflects visual=false initially
    const musicThumbBtn = [...musicSourcesGroup.querySelectorAll('button')].find(
      (b) => b.textContent === 'Thumbnails'
    )!;
    expect(musicThumbBtn.getAttribute('aria-pressed')).toBe('false');

    // 3. Toggle Channel, Category & Desc/Tags OFF on saved Anime rule -> persists without touching Music or Title
    const animeChannelBtn = [...animeSourcesGroup.querySelectorAll('button')].find(
      (b) => b.textContent === 'Channel'
    )!;
    const animeCategoryBtn = [...animeSourcesGroup.querySelectorAll('button')].find(
      (b) => b.textContent === 'Category'
    )!;
    const animeDescBtn = [...animeSourcesGroup.querySelectorAll('button')].find(
      (b) => b.textContent === 'Desc/Tags'
    )!;
    await act(async () => {
      animeChannelBtn.click();
      animeCategoryBtn.click();
      animeDescBtn.click();
      await Promise.resolve();
    });
    const rulesAfterEdit = store[STORAGE_KEYS.RULES] as Rule[];
    expect(rulesAfterEdit.find((r) => r.id === rHighlight.id)?.modalities.text).toBe(true);
    expect(rulesAfterEdit.find((r) => r.id === rHighlight.id)?.modalities.channel).toBe(false);
    expect(rulesAfterEdit.find((r) => r.id === rHighlight.id)?.modalities.category).toBe(false);
    expect(rulesAfterEdit.find((r) => r.id === rHighlight.id)?.modalities.description).toBe(false);
    expect(rulesAfterEdit.find((r) => r.id === rFilter.id)?.modalities.channel).toBe(true);
    expect(rulesAfterEdit.find((r) => r.id === rFilter.id)?.modalities.category).toBe(true);
    expect(rulesAfterEdit.find((r) => r.id === rFilter.id)?.modalities.description).toBe(true);
    expect(rulesAfterEdit.find((r) => r.id === rFilter.id)?.modalities.visual).toBe(false);

    // 4. Switch to New Rule tab, configure sources BEFORE creation: switch to Highlight topic, turn off Thumbnails & Title, keep Channel on, and create "music"
    await act(async () => {
      clickPopupTab(container, 'New Rule');
    });
    const newSourcesGroup = container.querySelector('[aria-label="New topic sources"]')!;
    expect([...newSourcesGroup.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'Title',
      'Channel',
      'Category',
      'Desc/Tags',
      'Thumbnails',
      'Captions',
    ]);
    expect(
      [...newSourcesGroup.querySelectorAll('button')].map((b) => b.classList.contains('source-chip--sm'))
    ).toEqual([false, false, false, false, false, false]);
    const highlightTabBtn = [...container.querySelectorAll('form .segmented-btn')].find(
      (b) => b.textContent === 'Highlight topic'
    ) as HTMLButtonElement;
    await act(async () => {
      highlightTabBtn.click();
    });
    const newHighlightSources = container.querySelector('[aria-label="New topic sources"]')!;
    expect([...newHighlightSources.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'Title',
      'Channel',
      'Category',
      'Desc/Tags',
      'Thumbnails',
      'Captions',
    ]);

    const newTitleBtn = [...newHighlightSources.querySelectorAll('button')].find(
      (b) => b.textContent === 'Title'
    )!;
    const newThumbBtn = [...newHighlightSources.querySelectorAll('button')].find(
      (b) => b.textContent === 'Thumbnails'
    )!;
    const kwInput = container.querySelector<HTMLInputElement>('form input[required]')!;
    const form = container.querySelector<HTMLFormElement>('form')!;
    await act(async () => {
      newTitleBtn.click();
      newThumbBtn.click();
      setInputValue(kwInput, 'music');
    });
    expect(newTitleBtn.getAttribute('aria-pressed')).toBe('false');
    expect(newThumbBtn.getAttribute('aria-pressed')).toBe('false');

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    const rulesAfterAdd = store[STORAGE_KEYS.RULES] as Rule[];
    const createdRule = rulesAfterAdd[0];
    expect(createdRule.type).toBe('highlighter');
    expect(createdRule.keywords).toEqual(['music']);
    expect(createdRule.modalities).toEqual({
      text: false,
      channel: true,
      category: true,
      description: true,
      visual: false,
      captions: true,
    });

    // 5. Turning off all visible sources in New Rule disables form submission cleanly
    await act(async () => {
      clickPopupTab(container, 'New Rule');
    });
    const resetButtons = [...container.querySelectorAll('[aria-label="New topic sources"] button')];
    const submitBtn = container.querySelector<HTMLButtonElement>('form button[type="submit"]')!;
    expect(submitBtn.disabled).toBe(false);
    await act(async () => {
      for (const btn of resetButtons) (btn as HTMLButtonElement).click();
    });
    expect(submitBtn.disabled).toBe(true);
  });

  it('auto-toggles Thumbnails on new rule keywords based on visualizability while respecting manual overrides', async () => {
    vi.useFakeTimers();
    try {
      const { store } = createMockChrome([], false);
      root = createRoot(container);
      await act(async () => {
        root!.render(React.createElement(PopupApp));
      });
      await act(async () => {
        await Promise.resolve();
      });
      await act(async () => {
        clickPopupTab(container, 'New Rule');
      });

      const kwInput = container.querySelector<HTMLInputElement>('form input[required]')!;
      const getThumbBtn = () =>
        [...container.querySelectorAll('[aria-label="New topic sources"] button')].find(
          (b) => b.textContent === 'Thumbnails'
        ) as HTMLButtonElement;

      // 1. Typing non-visual "music" auto-disables Thumbnails
      await act(async () => {
        setInputValue(kwInput, 'music');
      });
      await act(async () => {
        vi.advanceTimersByTime(220);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(getThumbBtn().getAttribute('aria-pressed')).toBe('false');
      const autoBanner = container.querySelector<HTMLElement>('.rule-visual-auto-banner');
      expect(autoBanner).not.toBeNull();
      expect(autoBanner?.textContent).toContain(
        'Non-visual keywords only — Thumbnails source has been auto-disabled.'
      );

      // 2. Adding a visual keyword ("music, anime") auto-re-enables Thumbnails with partial-visual hint
      await act(async () => {
        setInputValue(kwInput, 'music, anime');
      });
      await act(async () => {
        vi.advanceTimersByTime(220);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(getThumbBtn().getAttribute('aria-pressed')).toBe('true');
      expect(container.textContent).toContain('Thumbnails active for anime');

      // 3. Submitting saves "music, anime" with visual: true and category: true
      const form = container.querySelector<HTMLFormElement>('form')!;
      await act(async () => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await Promise.resolve();
        await Promise.resolve();
      });
      const saved = (store[STORAGE_KEYS.RULES] as Rule[])[0];
      expect(saved.keywords).toEqual(['music', 'anime']);
      expect(saved.modalities.visual).toBe(true);
      expect(saved.modalities.category).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('strictly separates Popup current-page stats from Dashboard all-time totals and shows Open YouTube on non-YouTube tabs', async () => {
    // 1. On a non-YouTube tab (pageStats: null), Popup must NEVER fall back to Dashboard all-time totals
    const { chromeMock } = createMockChrome([], false, {
      pageStats: null,
      allTimeStats: {
        videosBlocked: 42,
        videosHighlighted: 18,
        videosScanned: 210,
      },
    });

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(PopupApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(container.querySelector('.stats-grid')).toBeNull();
    expect(container.textContent).not.toContain('42');
    expect(container.textContent).not.toContain('210');
    const openYtBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Open YouTube'
    )!;
    expect(openYtBtn).toBeDefined();

    await act(async () => {
      openYtBtn.click();
    });
    expect(chromeMock.tabs.create).toHaveBeenCalledWith({ url: 'https://www.youtube.com/' });

    await act(async () => {
      root!.unmount();
    });

    // 2. On an active YouTube tab, Popup shows strictly current-page counts, never Dashboard totals
    createMockChrome([], true, {
      pageStats: {
        route: 'feed',
        pageType: 'search',
        videosBlocked: 2,
        videosHighlighted: 1,
        videosScanned: 9,
        avgInferenceMs: 11,
        ruleSetHash: 'h-search',
      },
      allTimeStats: {
        videosBlocked: 99,
        videosHighlighted: 50,
        videosScanned: 400,
        avgInferenceMs: 35,
      },
    });

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(PopupApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(container.querySelector('.popup-open-yt')).toBeNull();
    const header = container.querySelector('.popup-stats-header')!;
    expect(header.textContent).toContain('This page');
    expect(header.textContent).toContain('Search');

    const values = [...container.querySelectorAll('.stats-grid .stat-value')].map(
      (el) => el.textContent
    );
    expect(values).toEqual(['2', '1', '9', '11ms']);
    expect(container.textContent).not.toContain('99');
    expect(container.textContent).not.toContain('400');
  });

  it('renders a decorative inline SVG icon inside every Popup button across all three tabs', async () => {
    const r1 = createNewRule({ name: 'Spoilers', type: 'filter', keywords: ['spoiler'] });
    const r2 = createNewRule({ name: 'Jazz', type: 'highlighter', keywords: ['jazz'] });
    createMockChrome([r1, r2], false, { pageStats: null });

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(PopupApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    const assertAllButtonsHaveIcons = (tabName: string) => {
      const buttons = [...container.querySelectorAll<HTMLButtonElement>('button')];
      expect(buttons.length).toBeGreaterThan(5);
      for (const btn of buttons) {
        const icon = btn.querySelector('svg[data-ui-icon]');
        expect(
          icon,
          `Missing icon in ${tabName} popup button "${btn.textContent || btn.getAttribute('aria-label')}"`
        ).not.toBeNull();
        expect(icon?.getAttribute('aria-hidden')).toBe('true');
      }
    };

    assertAllButtonsHaveIcons('My Rules');

    // Switch to New Rule and also toggle Highlight topic to reveal glow color swatch buttons
    await act(async () => {
      clickPopupTab(container, 'New Rule');
    });
    const highlightBtn = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Highlight topic'
    )!;
    await act(async () => {
      highlightBtn.click();
    });
    assertAllButtonsHaveIcons('New Rule');

    // Switch to Built-in Rules tab
    await act(async () => {
      clickPopupTab(container, 'Built-in Rules');
    });
    assertAllButtonsHaveIcons('Built-in Rules');
  });

  it('supports editing saved rules in place in the Popup (label, keywords, type, threshold, sources, glow, surfaces, cancel/escape)', async () => {
    const r1 = createNewRule({
      name: 'Spoilers',
      type: 'filter',
      keywords: ['spoiler', 'ending'],
      threshold: 0.7,
    });
    const r2 = createNewRule({
      name: 'Cooking',
      type: 'highlighter',
      keywords: ['cooking'],
      threshold: 0.85,
    });
    const { store } = createMockChrome([r1, r2], true);

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(PopupApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    // 1. Open inline editor on "Spoilers"
    const editBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Edit Spoilers"]')!;
    expect(editBtn).not.toBeNull();
    expect(editBtn.querySelector('svg[data-ui-icon="pencil"]')).not.toBeNull();

    await act(async () => {
      editBtn.click();
    });

    const editForm = container.querySelector<HTMLFormElement>('form[aria-label="Edit Spoilers"]')!;
    expect(editForm).not.toBeNull();

    // Every button inside the inline edit form has an inline SVG icon
    for (const btn of editForm.querySelectorAll<HTMLButtonElement>('button')) {
      expect(btn.querySelector('svg[data-ui-icon]')).not.toBeNull();
    }

    const labelInput = editForm.querySelector<HTMLInputElement>('input[aria-label="Edit Spoilers label"]')!;
    const keywordsInput = editForm.querySelector<HTMLInputElement>('input[aria-label="Edit Spoilers keywords"]')!;
    const slider = editForm.querySelector<HTMLInputElement>('input[aria-label="Edit Spoilers threshold"]')!;
    expect(labelInput.value).toBe('Spoilers');
    expect(keywordsInput.value).toBe('spoiler, ending');
    expect(slider.value).toBe('0.7');

    // In Advanced mode, Filter rule shows Watch Playback surface toggle
    const surfacesGroup = editForm.querySelector('[aria-label="Edit Spoilers surfaces"]')!;
    expect([...surfacesGroup.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'Feed & Search',
      'Up Next',
      'Shorts',
      'Watch Playback',
    ]);

    // 2. Edit label, keywords, switch to Highlight (hides Watch Playback & reveals Glow swatches),
    //    update threshold, toggle Thumbnails OFF, pick emerald glow, and turn off Shorts surface
    const highlightSwitchBtn = [...editForm.querySelectorAll<HTMLButtonElement>('.segmented-btn')].find(
      (b) => b.textContent === 'Highlight'
    )!;
    await act(async () => {
      highlightSwitchBtn.click();
    });

    // Switching to Highlight hides Watch Playback surface
    expect(
      [...editForm.querySelectorAll('[aria-label="Edit Spoilers surfaces"] button')].map(
        (b) => b.textContent
      )
    ).toEqual(['Feed & Search', 'Up Next', 'Shorts']);

    const thumbChip = [...editForm.querySelectorAll<HTMLButtonElement>('[aria-label="Edit Spoilers sources"] button')].find(
      (b) => b.textContent === 'Thumbnails'
    )!;
    const shortsSurfaceBtn = [
      ...editForm.querySelectorAll<HTMLButtonElement>('[aria-label="Edit Spoilers surfaces"] button'),
    ].find((b) => b.textContent === 'Shorts')!;
    const greenSwatch = editForm.querySelector<HTMLButtonElement>(
      'button[aria-label="Edit Spoilers glow color #22c55e"]'
    )!;

    await act(async () => {
      setInputValue(labelInput, 'Anime Lore');
      setInputValue(keywordsInput, 'anime, manga, ost');
      setInputValue(slider, '0.82');
      thumbChip.click();
      shortsSurfaceBtn.click();
      greenSwatch.click();
    });

    // Blank keywords disables Save button cleanly
    const saveBtn = editForm.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(saveBtn.disabled).toBe(false);
    await act(async () => {
      setInputValue(keywordsInput, '   ');
    });
    expect(saveBtn.disabled).toBe(true);

    await act(async () => {
      setInputValue(keywordsInput, 'anime, manga, ost');
    });
    expect(saveBtn.disabled).toBe(false);

    // 3. Submit inline edit -> persists updated rule atomically & exits edit mode without touching Cooking
    await act(async () => {
      editForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    expect(container.querySelector('form[aria-label="Edit Spoilers"]')).toBeNull();
    const rulesAfterSave = store[STORAGE_KEYS.RULES] as Rule[];
    const updatedR1 = rulesAfterSave.find((r) => r.id === r1.id)!;
    expect(updatedR1.name).toBe('Anime Lore');
    expect(updatedR1.type).toBe('highlighter');
    expect(updatedR1.keywords).toEqual(['anime', 'manga', 'ost']);
    expect(updatedR1.threshold).toBe(0.82);
    expect(updatedR1.glowColor).toBe('#22c55e');
    expect(updatedR1.modalities.visual).toBe(false);
    expect(updatedR1.surfaces).toEqual({
      feed: true,
      sidebar: true,
      shorts: false,
      watch: false,
    });
    // Sibling rule remains untouched
    expect(rulesAfterSave.find((r) => r.id === r2.id)?.name).toBe('Cooking');

    // 4. Pressing Escape cancels editing without persisting changes
    const editCookingBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Edit Cooking"]')!;
    await act(async () => {
      editCookingBtn.click();
    });
    const cookingForm = container.querySelector<HTMLFormElement>('form[aria-label="Edit Cooking"]')!;
    const cookingLabel = cookingForm.querySelector<HTMLInputElement>('input[aria-label="Edit Cooking label"]')!;
    await act(async () => {
      setInputValue(cookingLabel, 'Should Not Save');
      cookingForm.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('form[aria-label="Edit Cooking"]')).toBeNull();
    expect((store[STORAGE_KEYS.RULES] as Rule[]).find((r) => r.id === r2.id)?.name).toBe('Cooking');
  });

  it('disables Thumbnail source buttons with a Smart AI vision tooltip whenever vision detection is disabled', async () => {
    const r1 = createNewRule({ name: 'Spiders', type: 'filter', keywords: ['spider'] });
    expect(r1.modalities.visual).toBe(true);

    // Case 1: Text-Only pack selected (vision unsupported even though AI is on)
    const { store } = createMockChrome([r1], false, {
      settings: { aiEnabled: true, modelPack: 'text-only-lite' },
      modelStatus: { state: 'ready', modelPack: 'text-only-lite', visionReady: false },
    });

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(PopupApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    const checkDisabledThumbButton = (groupSelector: string) => {
      const group = container.querySelector(groupSelector)!;
      const thumbBtn = [...group.querySelectorAll('button')].find(
        (b) => b.textContent === 'Thumbnails'
      )!;
      expect(thumbBtn.disabled).toBe(true);
      expect(thumbBtn.getAttribute('aria-pressed')).toBe('false');
      expect(thumbBtn.title.toLowerCase()).toContain('smart ai');
      expect(thumbBtn.title.toLowerCase()).toContain('vision');
      const slot = thumbBtn.closest('.source-chip-slot')!;
      expect(slot.classList.contains('source-chip-slot--disabled')).toBe(true);
      expect(slot.getAttribute('data-tooltip')).toBe(thumbBtn.title);
      return thumbBtn;
    };

    const savedThumbBtn = checkDisabledThumbButton('[aria-label="Spiders sources"]');

    // Clicking disabled Thumbnail button does not alter saved rule.modalities.visual
    await act(async () => {
      savedThumbBtn.click();
      await Promise.resolve();
    });
    expect((store[STORAGE_KEYS.RULES] as Rule[])[0].modalities.visual).toBe(true);

    // Inline Edit also shows Thumbnails disabled with tooltip
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Edit Spiders"]')!.click();
    });
    checkDisabledThumbButton('[aria-label="Edit Spiders sources"]');

    // New Rule tab also shows Thumbnails disabled with tooltip
    await act(async () => {
      clickPopupTab(container, 'New Rule');
    });
    const newThumbBtn = checkDisabledThumbButton('[aria-label="New topic sources"]');
    await act(async () => {
      newThumbBtn.click();
      await Promise.resolve();
    });

    // Case 2: Smart AI disabled (aiEnabled: false) also disables Thumbnails
    store[STORAGE_KEYS.SETTINGS] = {
      ...DEFAULT_SETTINGS,
      consentAccepted: true,
      aiEnabled: false,
      modelPack: 'multilingual-lite',
    };
    await act(async () => {
      root!.unmount();
    });
    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(PopupApp));
    });
    await act(async () => {
      await Promise.resolve();
    });
    checkDisabledThumbButton('[aria-label="Spiders sources"]');
  });

  it('displays download progress telemetry and Pause/Resume/Cancel buttons inside the Popup', async () => {
    const dlDetails = {
      packId: 'text-only-lite' as const,
      phase: 'downloading' as const,
      loadedBytes: 100 * 1024 * 1024,
      totalBytes: 209 * 1024 * 1024,
      networkLoadedBytes: 100 * 1024 * 1024,
      networkTotalBytes: 209 * 1024 * 1024,
      speedBytesPerSec: 10 * 1024 * 1024,
      etaSeconds: 11,
      completedFiles: 2,
      totalFiles: 5,
      cachedFiles: 1,
      activeConnections: 2,
      startedAt: Date.now() - 5000,
      files: [],
      canPause: true,
      canResume: false,
      canCancel: true,
    };

    const { chromeMock } = createMockChrome([], false, {
      settings: { aiEnabled: true, modelPack: 'text-only-lite' },
      modelStatus: {
        state: 'downloading',
        modelPack: 'text-only-lite',
        downloadProgress: 48,
        downloadDetails: dlDetails,
      },
    });

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(PopupApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    const banner = container.querySelector('.popup-download-banner')!;
    expect(banner.textContent).toContain('Downloading Smart AI · 48%');
    expect(banner.textContent).toContain('100.0 MB / 209.0 MB');
    expect(banner.textContent).toContain('10.0 MB/s');
    expect(banner.textContent).toContain('~11s left');

    const pauseBtn = [...banner.querySelectorAll('button')].find((b) => b.textContent === 'Pause')!;
    const cancelBtn = [...banner.querySelectorAll('button')].find(
      (b) => b.textContent === 'Cancel'
    )!;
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

    await act(async () => {
      root!.unmount();
    });
    const { chromeMock: pausedMock } = createMockChrome([], false, {
      settings: { aiEnabled: true, modelPack: 'text-only-lite' },
      modelStatus: {
        state: 'paused',
        modelPack: 'text-only-lite',
        downloadProgress: 48,
        downloadDetails: {
          ...dlDetails,
          phase: 'paused',
          speedBytesPerSec: 0,
          etaSeconds: null,
          activeConnections: 0,
          canPause: false,
          canResume: true,
          canCancel: true,
        },
      },
    });
    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(PopupApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    const pausedBanner = container.querySelector('.popup-download-banner')!;
    expect(pausedBanner.textContent).toContain('Smart AI download paused · 48%');
    const resumeBtn = [...pausedBanner.querySelectorAll('button')].find(
      (b) => b.textContent === 'Resume'
    )!;
    await act(async () => {
      resumeBtn.click();
      await Promise.resolve();
    });
    expect(pausedMock.runtime.sendMessage).toHaveBeenCalledWith({
      type: 'UI_RESUME_MODEL_DOWNLOAD',
      modelPack: 'text-only-lite',
    });

    await act(async () => {
      root!.unmount();
    });
    createMockChrome([], false, {
      settings: { aiEnabled: true, modelPack: 'multilingual-balanced' },
      modelStatus: {
        state: 'loading',
        modelPack: 'multilingual-balanced',
        downloadProgress: 74,
        downloadFile: 'Step 3/3: Vision AI (WEBGPU)',
        loadPhase: 'initializing_vision',
        downloadDetails: {
          ...dlDetails,
          packId: 'multilingual-balanced',
          phase: 'initializing_vision',
          loadedBytes: 679.1 * 1024 * 1024,
          totalBytes: 679.1 * 1024 * 1024,
          speedBytesPerSec: 0,
          etaSeconds: null,
          canPause: false,
        },
      },
    });
    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(PopupApp));
    });
    await act(async () => {
      await Promise.resolve();
    });
    const loadingTop = container.querySelector('.popup-top')!;
    const loadingHeader = loadingTop.querySelector('.popup-header')!;
    const loadingBanner = loadingTop.querySelector('.popup-download-banner')!;
    const loadingOpenYt = loadingTop.querySelector('.popup-open-yt')!;
    expect(loadingBanner).not.toBeNull();
    expect(container.querySelector('.popup-body .popup-download-banner')).toBeNull();
    expect(
      loadingHeader.compareDocumentPosition(loadingBanner) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      loadingBanner.compareDocumentPosition(loadingOpenYt) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(loadingBanner.textContent).toContain('Getting Smart AI ready · 74%');
    expect(loadingBanner.textContent).toContain('Loading Vision AI');
  });

  it('replaces the brand green dot with the state-aware extension icon and organizes controls into 3 tabs with a pinned footer', async () => {
    // 1. Active state -> icon48.png, no .status-dot
    createMockChrome([], false, {
      settings: { masterEnabled: true, aiEnabled: true },
      modelStatus: { state: 'ready' },
    });

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(PopupApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(container.querySelector('.status-dot')).toBeNull();
    const brandIcon = container.querySelector<HTMLImageElement>('.popup-brand img.brand-icon')!;
    expect(brandIcon).not.toBeNull();
    expect(brandIcon.getAttribute('src')).toContain('icon48.png');
    expect(brandIcon.getAttribute('data-brand-icon-mode')).toBe('active');

    // Extension enable/disable switch displays power on/off icon
    const powerSwitch = container.querySelector('.popup-header .switch--power')!;
    expect(powerSwitch).not.toBeNull();
    expect(powerSwitch.querySelector('svg[data-ui-icon="power"]')).not.toBeNull();

    // Empty My Rules tab offers "+ Create a rule" shortcut into New Rule tab
    expect(container.querySelector('#popup-panel-my-rules')).not.toBeNull();
    expect(container.querySelector('#popup-panel-new-rule')).toBeNull();
    expect(container.querySelector('#popup-panel-builtin')).toBeNull();
    const createCta = [...container.querySelectorAll<HTMLButtonElement>('#popup-panel-my-rules button')].find(
      (b) => b.textContent?.includes('Create a rule')
    )!;
    expect(createCta).toBeDefined();
    await act(async () => {
      createCta.click();
    });
    expect(container.querySelector('#popup-panel-new-rule')).not.toBeNull();

    // 2. Busy state -> icon_busy48.png; Paused state -> icon_disabled48.png
    await act(async () => {
      root!.unmount();
    });
    createMockChrome([], false, {
      settings: { masterEnabled: true, aiEnabled: true },
      modelStatus: { state: 'downloading', downloadProgress: 30 },
    });
    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(PopupApp));
    });
    await act(async () => {
      await Promise.resolve();
    });
    const busyIcon = container.querySelector<HTMLImageElement>('.popup-brand img.brand-icon')!;
    expect(busyIcon.getAttribute('src')).toContain('icon_busy48.png');
    expect(busyIcon.getAttribute('data-brand-icon-mode')).toBe('busy');

    await act(async () => {
      root!.unmount();
    });
    const manyRules = Array.from({ length: 25 }, (_, i) =>
      createNewRule({ name: `Topic ${i + 1}`, type: 'filter', keywords: [`kw${i + 1}`] })
    );
    createMockChrome(manyRules, false, {
      settings: { masterEnabled: false, aiEnabled: true },
      modelStatus: { state: 'ready' },
    });
    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(PopupApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    const disabledIcon = container.querySelector<HTMLImageElement>('.popup-brand img.brand-icon')!;
    expect(disabledIcon.getAttribute('src')).toContain('icon_disabled48.png');
    expect(disabledIcon.getAttribute('data-brand-icon-mode')).toBe('disabled');

    // Footer sits directly under .popup-root outside .popup-body scroll container even with 25 rules
    const popupRoot = container.querySelector('.popup-root')!;
    const popupBody = container.querySelector('.popup-body')!;
    const popupFooter = container.querySelector('.popup-footer')!;
    expect(popupFooter.parentElement).toBe(popupRoot);
    expect(popupBody.contains(popupFooter)).toBe(false);
    expect(container.querySelectorAll('.popup-body .rule-row')).toHaveLength(25);
    expect(container.querySelector('#popup-tab-my-rules')?.textContent).toContain('25');

    // Switching to Built-in Rules keeps footer outside .popup-body
    await act(async () => {
      clickPopupTab(container, 'Built-in Rules');
    });
    expect(container.querySelector('#popup-panel-builtin')).not.toBeNull();
    expect(container.querySelector('.popup-footer')?.parentElement).toBe(popupRoot);
  });

  it('syncs Light/Dark theme with browser preference by default and persists manual override in localStorage', async () => {
    // Mock browser preference = light initially
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query === '(prefers-color-scheme: light)',
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });

    createMockChrome([], false);
    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(PopupApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    // No manual override -> data-theme unset (CSS prefers-color-scheme: light applies), button sits in footer beside version
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
    expect(
      container.querySelector('.popup-header button[aria-label="Switch to dark mode"]')
    ).toBeNull();
    const toDarkBtn = container.querySelector<HTMLButtonElement>(
      '.popup-footer .popup-footer-meta button[aria-label="Switch to dark mode"]'
    )!;
    expect(toDarkBtn).not.toBeNull();
    expect(toDarkBtn.querySelector('svg[data-ui-icon="moon"]')).not.toBeNull();

    // GitHub & Bug icon links sit alongside the theme toggle in .popup-footer-meta
    const githubLink = container.querySelector<HTMLAnchorElement>(
      '.popup-footer .popup-footer-meta a[aria-label="Open Picalu GitHub repository"]'
    )!;
    const bugLink = container.querySelector<HTMLAnchorElement>(
      '.popup-footer .popup-footer-meta a[aria-label="Report a bug on GitHub Issues"]'
    )!;
    expect(githubLink).not.toBeNull();
    expect(githubLink.getAttribute('href')).toBe(REPO_URL);
    expect(githubLink.getAttribute('target')).toBe('_blank');
    expect(githubLink.getAttribute('rel')).toBe('noopener noreferrer');
    expect(githubLink.querySelector('svg[data-ui-icon="github"]')).not.toBeNull();
    expect(bugLink).not.toBeNull();
    expect(bugLink.getAttribute('href')).toBe(ISSUES_URL);
    expect(bugLink.getAttribute('target')).toBe('_blank');
    expect(bugLink.getAttribute('rel')).toBe('noopener noreferrer');
    expect(bugLink.querySelector('svg[data-ui-icon="bug"]')).not.toBeNull();

    // Click toggle -> overrides to dark and persists in localStorage
    await act(async () => {
      toDarkBtn.click();
    });
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');

    const toLightBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Switch to light mode"]'
    )!;
    expect(toLightBtn).not.toBeNull();
    expect(toLightBtn.querySelector('svg[data-ui-icon="sun"]')).not.toBeNull();

    // Click toggle again -> switches back to light and persists in localStorage
    await act(async () => {
      toLightBtn.click();
    });
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
  });

  it('places the Set up Smart AI banner below the header and above Open YouTube / page stats, and renders the compact New Rule form', async () => {
    createMockChrome([], false, {
      pageStats: null,
      settings: { masterEnabled: true, aiEnabled: true },
      modelStatus: { state: 'not_downloaded', visionReady: false },
    });

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(PopupApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    const popupTop = container.querySelector('.popup-top')!;
    const header = popupTop.querySelector('.popup-header')!;
    const setupBanner = popupTop.querySelector('.popup-setup-banner')!;
    const openYt = popupTop.querySelector('.popup-open-yt')!;
    expect(setupBanner).not.toBeNull();
    expect(setupBanner.textContent).toContain('Set up Smart AI');
    expect(container.querySelector('.popup-body .popup-setup-banner')).toBeNull();
    expect(
      header.compareDocumentPosition(setupBanner) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      setupBanner.compareDocumentPosition(openYt) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    await act(async () => {
      clickPopupTab(container, 'New Rule');
    });
    expect(container.querySelector('#popup-panel-new-rule form.popup-new-rule-form')).not.toBeNull();

    // Also verify placement directly above .popup-stats-section on YouTube tabs
    await act(async () => {
      root!.unmount();
    });
    createMockChrome([], false, {
      pageStats: {
        route: 'feed',
        pageType: 'home',
        videosBlocked: 1,
        videosHighlighted: 2,
        videosScanned: 5,
        avgInferenceMs: 4,
        ruleSetHash: 'h-home',
      },
      settings: { masterEnabled: true, aiEnabled: true },
      modelStatus: { state: 'not_downloaded', visionReady: false },
    });
    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(PopupApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    const ytTop = container.querySelector('.popup-top')!;
    const ytBanner = ytTop.querySelector('.popup-setup-banner')!;
    const ytStats = ytTop.querySelector('.popup-stats-section')!;
    expect(
      ytBanner.compareDocumentPosition(ytStats) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('shows Hide-precedence warning banner in New Rule and My Rules when Hide and Highlight share keywords', async () => {
    const existingHide = createNewRule({
      name: 'Spoilers',
      type: 'filter',
      keywords: ['spoilers', 'leaks'],
    });
    createMockChrome([existingHide], false);

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(PopupApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    // No conflict banner yet with only the Hide rule
    expect(container.querySelectorAll('.rule-conflict-banner')).toHaveLength(0);

    // Switch to New Rule -> Highlight topic -> type overlapping keyword "Spoilers"
    await act(async () => {
      clickPopupTab(container, 'New Rule');
    });
    const newRuleForm = container.querySelector<HTMLFormElement>('#popup-panel-new-rule form.popup-new-rule-form')!;
    const highlightBtn = [...newRuleForm.querySelectorAll<HTMLButtonElement>('.segmented-btn')].find(
      (b) => b.textContent?.includes('Highlight')
    )!;
    await act(async () => {
      highlightBtn.click();
    });
    const kwInput = newRuleForm.querySelector<HTMLInputElement>('input.input')!;
    await act(async () => {
      setInputValue(kwInput, 'Spoilers, jazz');
    });
    const quickBanner = newRuleForm.querySelector<HTMLElement>('.rule-conflict-banner');
    expect(quickBanner).not.toBeNull();
    expect(quickBanner?.textContent).toContain('Spoilers');
    expect(quickBanner?.textContent).toContain('Hide rule takes precedence');

    // Submit creates the Highlight rule and switches to My Rules, showing banner on both cards
    const submitBtn = newRuleForm.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(submitBtn.disabled).toBe(false);
    await act(async () => {
      submitBtn.click();
    });
    await act(async () => {
      await Promise.resolve();
    });

    const ruleCards = [...container.querySelectorAll<HTMLElement>('#popup-panel-my-rules .rule-row')];
    expect(ruleCards).toHaveLength(2);
    for (const card of ruleCards) {
      const banner = card.querySelector<HTMLElement>('.rule-conflict-banner');
      expect(banner).not.toBeNull();
      expect(banner?.textContent).toContain('Hide rule takes precedence');
    }

    // Disabling one conflicting rule clears the warning banners
    const toggleSwitch = ruleCards[0].querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => {
      toggleSwitch.click();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(container.querySelectorAll('#popup-panel-my-rules .rule-conflict-banner')).toHaveLength(0);
  });

  it('displays a small banner in Popup New Rule and saved cards when Thumbnails is auto-disabled for non-visual-only keywords', async () => {
    vi.useFakeTimers();
    try {
      const legacyNonVisualRule = createNewRule({
        name: 'Podcasts',
        type: 'filter',
        keywords: ['podcast', 'audiobook'],
        modalities: {
          text: true,
          channel: true,
          category: true,
          description: true,
          visual: false,
          captions: true,
        },
      });
      const manualOffVisualRule = createNewRule({
        name: 'Cats manual off',
        type: 'filter',
        keywords: ['cats'],
        modalities: {
          text: true,
          channel: true,
          category: true,
          description: true,
          visual: false,
          captions: true,
        },
        visualAutoDisabled: false,
      });
      const { store } = createMockChrome([legacyNonVisualRule, manualOffVisualRule], false);

      root = createRoot(container);
      await act(async () => {
        root!.render(React.createElement(PopupApp));
      });
      await act(async () => {
        await Promise.resolve();
      });

      // 1. Legacy non-visual saved rule shows the banner; manual-off visual rule does NOT
      const initialCards = [...container.querySelectorAll<HTMLElement>('#popup-panel-my-rules .rule-row')];
      expect(initialCards).toHaveLength(2);
      expect(initialCards[0].querySelector('.rule-visual-auto-banner')?.textContent).toContain(
        'Non-visual keywords only — Thumbnails source has been auto-disabled.'
      );
      expect(initialCards[1].querySelector('.rule-visual-auto-banner')).toBeNull();

      // 2. New Rule tab shows the small banner when typing non-visual-only keyword "music", and saves with banner
      await act(async () => {
        clickPopupTab(container, 'New Rule');
      });
      const newForm = container.querySelector<HTMLFormElement>('#popup-panel-new-rule form.popup-new-rule-form')!;
      const kwInput = newForm.querySelector<HTMLInputElement>('input[required]')!;
      await act(async () => {
        setInputValue(kwInput, 'music');
      });
      await act(async () => {
        vi.advanceTimersByTime(220);
        await Promise.resolve();
        await Promise.resolve();
      });
      const newBanner = newForm.querySelector<HTMLElement>('.rule-visual-auto-banner');
      expect(newBanner).not.toBeNull();
      expect(newBanner?.textContent).toContain(
        'Non-visual keywords only — Thumbnails source has been auto-disabled.'
      );

      const submitBtn = newForm.querySelector<HTMLButtonElement>('button[type="submit"]')!;
      await act(async () => {
        submitBtn.click();
        await Promise.resolve();
        await Promise.resolve();
      });

      const savedMusicRule = (store[STORAGE_KEYS.RULES] as Rule[]).find((r) => r.name === 'Music')!;
      expect(savedMusicRule.modalities.visual).toBe(false);
      expect(savedMusicRule.visualAutoDisabled).toBe(true);

      const updatedCards = [...container.querySelectorAll<HTMLElement>('#popup-panel-my-rules .rule-row')];
      const musicCard = updatedCards.find((c) => c.textContent?.includes('Music'))!;
      expect(musicCard.querySelector('.rule-visual-auto-banner')?.textContent).toContain(
        'Non-visual keywords only — Thumbnails source has been auto-disabled.'
      );

      // 3. Re-enabling Thumbnails on that saved card clears the banner
      const thumbBtn = [...musicCard.querySelectorAll<HTMLButtonElement>('[aria-label="Music sources"] button')].find(
        (b) => b.textContent === 'Thumbnails'
      )!;
      await act(async () => {
        thumbBtn.click();
        await Promise.resolve();
        await Promise.resolve();
      });
      const refreshedCards = [...container.querySelectorAll<HTMLElement>('#popup-panel-my-rules .rule-row')];
      const refreshedMusicCard = refreshedCards.find((c) => c.textContent?.includes('Music'))!;
      expect(refreshedMusicCard.querySelector('.rule-visual-auto-banner')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
