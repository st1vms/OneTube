import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UiSnapshotResponse } from '../../src/shared/messages';
import { STORAGE_KEYS } from '../../src/shared/storage';
import { DEFAULT_SETTINGS, type ExtensionSettings, type Rule } from '../../src/shared/types';
import { DashboardApp } from '../../src/ui/dashboard/App';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function createMockChrome(initialSettings: Partial<ExtensionSettings> = {}) {
  const store: Record<string, unknown> = {
    [STORAGE_KEYS.RULES]: [] as Rule[],
    [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, ...initialSettings },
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
      sendMessage: vi.fn(async (msg: { type: string }) => {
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

  it('renders context-aware instructions and syncs automatically as Dashboard tabs change', async () => {
    createMockChrome({ advancedMode: false });

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(DashboardApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    const panel = container.querySelector('#dash-guide-panel')!;
    expect(panel).not.toBeNull();
    expect(panel.textContent).toContain('Managing Topics & Rules');
    expect(panel.textContent).toContain('Hide vs. Highlight');
    expect(panel.textContent).toContain('Strict (80%)');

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
});
