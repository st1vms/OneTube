import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import packageJson from '../../package.json';
import type { UiSnapshotResponse } from '../../src/shared/messages';
import {
  createNewRule,
  STORAGE_KEYS,
  updateRuleThresholdAtomic,
} from '../../src/shared/storage';
import { DEFAULT_SETTINGS, type Rule } from '../../src/shared/types';
import { PopupApp } from '../../src/ui/popup/App';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function createMockChrome(initialRules: Rule[], advancedMode: boolean) {
  const store: Record<string, unknown> = {
    [STORAGE_KEYS.RULES]: initialRules,
    [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, advancedMode },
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
    },
    pageStats: null,
    modelStatus: {
      state: 'ready',
      buildMode: 'cws',
      modelPack: 'multilingual-lite',
      modelId: 'test',
      activeBackend: 'wasm',
      webgpuAvailable: false,
      downloadProgress: 100,
      bundledModels: [],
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

  it('updateRuleThresholdAtomic updates only the targeted rule and clamps values safely', async () => {
    const r1 = createNewRule({ name: 'Spoilers', type: 'filter', keywords: ['spoiler'], threshold: 0.65 });
    const r2 = createNewRule({ name: 'Jazz', type: 'highlighter', keywords: ['jazz'], threshold: 0.65 });
    const { store } = createMockChrome([r1, r2], false);

    const updated = await updateRuleThresholdAtomic(r1.id, 0.8);
    expect(updated.find((r) => r.id === r1.id)?.threshold).toBe(0.8);
    expect(updated.find((r) => r.id === r2.id)?.threshold).toBe(0.65);

    const clamped = await updateRuleThresholdAtomic(r2.id, 5); // 5 -> 0.05 via >1 percent normalization
    expect(clamped.find((r) => r.id === r2.id)?.threshold).toBe(0.05);
    expect((store[STORAGE_KEYS.RULES] as Rule[]).find((r) => r.id === r1.id)?.threshold).toBe(0.8);
  });

  it('renders 3 preset buttons (Strict / Balanced / Broad) for new topics and every rule in Easy mode', async () => {
    const r1 = createNewRule({ name: 'Spoilers', type: 'filter', keywords: ['spoiler'], threshold: 0.65 });
    const r2 = createNewRule({ name: 'Cooking', type: 'highlighter', keywords: ['cooking'], threshold: 0.8 });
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

    // 3 sensitivity groups: New topic + Spoilers + Cooking
    const newTopicGroup = container.querySelector('[aria-label="New topic sensitivity"]')!;
    const spoilersGroup = container.querySelector('[aria-label="Spoilers sensitivity"]')!;
    const cookingGroup = container.querySelector('[aria-label="Cooking sensitivity"]')!;
    expect(newTopicGroup.querySelectorAll('button')).toHaveLength(3);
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
    expect(rulesAfterClick.find((r) => r.id === r2.id)?.threshold).toBe(0.8);

    // Pick "Strict" in the quick-add form and add a new topic -> created with 0.80 threshold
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
    expect(added?.threshold).toBe(0.8);
  });

  it('renders percentage sliders for new topics and every saved rule in Advanced mode', async () => {
    const r1 = createNewRule({ name: 'Spoilers', type: 'filter', keywords: ['spoiler'], threshold: 0.65 });
    const r2 = createNewRule({ name: 'Cooking', type: 'highlighter', keywords: ['cooking'], threshold: 0.82 });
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

    // 3 sliders: New topic + Spoilers + Cooking
    const newSlider = container.querySelector<HTMLInputElement>('input[aria-label="New topic threshold"]')!;
    const spoilersSlider = container.querySelector<HTMLInputElement>('input[aria-label="Spoilers threshold"]')!;
    const cookingSlider = container.querySelector<HTMLInputElement>('input[aria-label="Cooking threshold"]')!;
    expect(newSlider).not.toBeNull();
    expect(spoilersSlider).not.toBeNull();
    expect(cookingSlider).not.toBeNull();
    expect(spoilersSlider.value).toBe('0.65');
    expect(cookingSlider.value).toBe('0.82');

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
    expect(rulesAfterSlide.find((r) => r.id === r2.id)?.threshold).toBe(0.82);

    const footer = container.querySelector('.popup-footer');
    expect(footer?.textContent).toContain(`v${packageJson.version}`);
    expect(footer?.textContent).not.toContain('100% private & local');
  });
});
