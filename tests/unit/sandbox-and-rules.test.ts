import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { RulesView } from '../../src/ui/dashboard/RulesView';
import {
  computeSandboxFingerprint,
  formatSandboxTimeoutMessage,
  hasAnyActiveRuleModality,
  isSandboxBundleCacheValid,
  resolveSandboxTimeoutMs,
  SANDBOX_FETCH_BLOCKED_CACHE_TTL_MS,
  SANDBOX_TIMEOUT_DEFAULT_MS,
  SANDBOX_TIMEOUT_WASM_MS,
} from '../../src/shared/sandbox';
import {
  computeRuleSetHash,
  createNewRule,
  findDuplicateRule,
  findOppositeTypeKeywordConflict,
  formatConflictKeywords,
  normalizeRuleKeywordsKey,
  STORAGE_KEYS,
} from '../../src/shared/storage';
import { DEFAULT_SETTINGS, isChannelModalityEnabled } from '../../src/shared/types';

describe('Sandbox Helpers & Duplicate Topic Guards', () => {
  it('uses an extended 120s sandbox timeout on CPU/WASM and state-aware timeout messages', () => {
    expect(resolveSandboxTimeoutMs('wasm')).toBe(SANDBOX_TIMEOUT_WASM_MS);
    expect(resolveSandboxTimeoutMs('webgpu')).toBe(SANDBOX_TIMEOUT_DEFAULT_MS);
    expect(resolveSandboxTimeoutMs('keyword-only')).toBe(SANDBOX_TIMEOUT_DEFAULT_MS);

    expect(
      formatSandboxTimeoutMessage({ state: 'loading', activeBackend: 'wasm' })
    ).toContain('wait for Smart AI to finish loading');
    expect(
      formatSandboxTimeoutMessage({ state: 'downloading', activeBackend: 'keyword-only' })
    ).toContain('wait for Smart AI to finish loading');
    expect(
      formatSandboxTimeoutMessage({ state: 'ready', activeBackend: 'wasm' })
    ).toContain('CPU (WASM)');
    expect(
      formatSandboxTimeoutMessage({ state: 'ready', activeBackend: 'webgpu' })
    ).toBe('Evaluation timed out — please try again.');
  });

  it('detects when zero effective modalities remain active (including unavailable vision)', () => {
    expect(
      hasAnyActiveRuleModality(
        { text: false, category: false, description: false, visual: false, captions: false },
        true
      )
    ).toBe(false);
    expect(
      hasAnyActiveRuleModality(
        { text: false, category: false, description: false, visual: true, captions: false },
        false
      )
    ).toBe(false);
    expect(
      hasAnyActiveRuleModality(
        { text: false, category: false, description: false, visual: true, captions: false },
        true
      )
    ).toBe(true);
    expect(
      hasAnyActiveRuleModality(
        { text: false, category: true, description: false, visual: false, captions: false },
        false
      )
    ).toBe(true);
    expect(
      hasAnyActiveRuleModality(
        { text: false, channel: true, category: false, description: false, visual: false, captions: false },
        false
      )
    ).toBe(true);
    expect(
      hasAnyActiveRuleModality(
        { text: false, channel: false, category: false, description: false, visual: false, captions: false },
        false
      )
    ).toBe(false);
    expect(isChannelModalityEnabled({ text: true, visual: true, captions: true })).toBe(true);
    expect(isChannelModalityEnabled({ text: false, visual: true, captions: true })).toBe(false);
    expect(isChannelModalityEnabled({ text: false, channel: true, visual: true, captions: true })).toBe(true);

    const chOn = createNewRule({
      name: 'Ch',
      type: 'filter',
      keywords: ['creator'],
      modalities: { text: false, channel: true, category: false, description: false, visual: false, captions: false },
    });
    const chOff = { ...chOn, modalities: { ...chOn.modalities, channel: false } };
    expect(computeRuleSetHash([chOn])).not.toBe(computeRuleSetHash([chOff]));
  });

  it('computes stable deterministic fingerprints for sandbox embedding cache keys', () => {
    const a = computeSandboxFingerprint(['pack', 'wasm', 'vid1', 'Title', 'Channel']);
    const b = computeSandboxFingerprint(['pack', 'wasm', 'vid1', 'Title', 'Channel']);
    const c = computeSandboxFingerprint(['pack', 'webgpu', 'vid1', 'Title', 'Channel']);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it('detects duplicate rules by normalized keyword set and rule type while allowing self-edits', () => {
    const existingFilter = createNewRule({
      name: 'Exam',
      type: 'filter',
      keywords: ['exam', 'study tips'],
    });
    const existingHighlight = createNewRule({
      name: 'Jazz',
      type: 'highlighter',
      keywords: ['jazz'],
    });

    expect(normalizeRuleKeywordsKey([' Study Tips ', 'exam', 'EXAM'])).toBe(
      normalizeRuleKeywordsKey(['exam', 'study tips'])
    );

    // Same type + reordered/cased/duplicate keywords -> duplicate found
    expect(
      findDuplicateRule([existingFilter, existingHighlight], {
        type: 'filter',
        keywords: ['Study Tips', 'EXAM', 'exam'],
      })
    ).toBe(existingFilter);

    // Same keywords but opposite rule type (Hide vs Highlight) -> allowed
    expect(
      findDuplicateRule([existingFilter], {
        type: 'highlighter',
        keywords: ['exam', 'study tips'],
      })
    ).toBeNull();

    // Editing the same rule excludes its own ID
    expect(
      findDuplicateRule([existingFilter], {
        id: existingFilter.id,
        type: 'filter',
        keywords: ['exam', 'study tips'],
      })
    ).toBeNull();
  });

  it('detects opposite-type keyword conflicts (Hide vs Highlight) while respecting enabled state and self-edits', () => {
    const activeHide = createNewRule({
      name: 'Spoilers',
      type: 'filter',
      keywords: ['spoiler', 'Ending Explained', 'leaks'],
    });
    const disabledHide = createNewRule({
      name: 'Disabled Hide',
      type: 'filter',
      enabled: false,
      keywords: ['dormant'],
    });
    const activeHighlight = createNewRule({
      name: 'Jazz',
      type: 'highlighter',
      keywords: ['jazz', 'spoiler'],
    });

    // Partial overlap across Hide vs Highlight is detected case-insensitively and preserves candidate casing
    const highlightDraftConflict = findOppositeTypeKeywordConflict([activeHide, disabledHide], {
      type: 'highlighter',
      keywords: ['  ending explained  ', 'music'],
    });
    expect(highlightDraftConflict).not.toBeNull();
    expect(highlightDraftConflict!.conflictingRules).toEqual([activeHide]);
    expect(highlightDraftConflict!.sharedKeywords).toEqual(['ending explained']);

    // Same-type rule is ignored
    expect(
      findOppositeTypeKeywordConflict([activeHide], {
        type: 'filter',
        keywords: ['spoiler'],
      })
    ).toBeNull();

    // Self-ID is excluded during edits
    expect(
      findOppositeTypeKeywordConflict([activeHide], {
        id: activeHide.id,
        type: 'highlighter',
        keywords: ['spoiler'],
      })
    ).toBeNull();

    // Disabled rules are ignored by default (onlyEnabled: true) but surfaced when onlyEnabled: false
    expect(
      findOppositeTypeKeywordConflict([disabledHide], {
        type: 'highlighter',
        keywords: ['dormant'],
      })
    ).toBeNull();
    expect(
      findOppositeTypeKeywordConflict(
        [disabledHide],
        {
          type: 'highlighter',
          keywords: ['dormant'],
        },
        { onlyEnabled: false }
      )?.sharedKeywords
    ).toEqual(['dormant']);

    // Disabled candidate returns null when onlyEnabled: true
    expect(
      findOppositeTypeKeywordConflict([activeHighlight], {
        type: 'filter',
        enabled: false,
        keywords: ['spoiler'],
      })
    ).toBeNull();

    // Formats up to 3 shared keywords cleanly and truncates longer lists with an ellipsis
    expect(formatConflictKeywords(['alpha', 'beta', 'gamma'])).toBe('alpha, beta, gamma');
    expect(formatConflictKeywords(['alpha', 'beta', 'gamma', 'delta'])).toBe('alpha, beta, gamma…');
  });

  it('invalidates cached fetch_blocked sandbox bundles after watch capture or 15s TTL while keeping fetched bundles cached', () => {
    const ttlMs = 300_000;
    const baseTime = 1_000_000;

    // Non-caption test reuses cached bundle for the full TTL
    expect(
      isSandboxBundleCacheValid({
        cachedAt: baseTime,
        now: baseTime + 120_000,
        ttlMs,
        includeCaptions: false,
        cachedIncludedCaptions: false,
        captionsStatus: undefined,
        hasPreCapturedWatchCaptions: false,
      })
    ).toBe(true);

    // Fetched captions remain valid across the full TTL
    expect(
      isSandboxBundleCacheValid({
        cachedAt: baseTime,
        now: baseTime + 120_000,
        ttlMs,
        includeCaptions: true,
        cachedIncludedCaptions: true,
        captionsStatus: 'fetched',
        hasPreCapturedWatchCaptions: true,
      })
    ).toBe(true);

    // Newly captured /watch captions invalidate an earlier fetch_blocked or no_tracks bundle immediately
    expect(
      isSandboxBundleCacheValid({
        cachedAt: baseTime,
        now: baseTime + 2_000,
        ttlMs,
        includeCaptions: true,
        cachedIncludedCaptions: true,
        captionsStatus: 'fetch_blocked',
        hasPreCapturedWatchCaptions: true,
      })
    ).toBe(false);
    expect(
      isSandboxBundleCacheValid({
        cachedAt: baseTime,
        now: baseTime + 2_000,
        ttlMs,
        includeCaptions: true,
        cachedIncludedCaptions: true,
        captionsStatus: 'no_tracks',
        hasPreCapturedWatchCaptions: true,
      })
    ).toBe(false);

    // fetch_blocked expires after 15s even without /watch capture
    expect(
      isSandboxBundleCacheValid({
        cachedAt: baseTime,
        now: baseTime + SANDBOX_FETCH_BLOCKED_CACHE_TTL_MS - 1,
        ttlMs,
        includeCaptions: true,
        cachedIncludedCaptions: true,
        captionsStatus: 'fetch_blocked',
        hasPreCapturedWatchCaptions: false,
      })
    ).toBe(true);
    expect(
      isSandboxBundleCacheValid({
        cachedAt: baseTime,
        now: baseTime + SANDBOX_FETCH_BLOCKED_CACHE_TTL_MS,
        ttlMs,
        includeCaptions: true,
        cachedIncludedCaptions: true,
        captionsStatus: 'fetch_blocked',
        hasPreCapturedWatchCaptions: false,
      })
    ).toBe(false);
  });

  it('fires stacked dashboard toasts from RulesView actions without calling window.alert on invalid imports', async () => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const prevChrome = (globalThis as unknown as { chrome?: unknown }).chrome;
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
    const storedRules = [
      createNewRule({
        id: 'existing-1',
        name: 'Existing Topic',
        type: 'filter',
        keywords: ['existing'],
      }),
    ];
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      (globalThis as unknown as { chrome: unknown }).chrome = {
        storage: {
          local: {
            get: vi.fn(async (key?: string) => {
              if (key === STORAGE_KEYS.RULES) return { [STORAGE_KEYS.RULES]: [...storedRules] };
              if (key === STORAGE_KEYS.SETTINGS) return { [STORAGE_KEYS.SETTINGS]: DEFAULT_SETTINGS };
              return { [STORAGE_KEYS.RULES]: [...storedRules], [STORAGE_KEYS.SETTINGS]: DEFAULT_SETTINGS };
            }),
            set: vi.fn(async (patch: Record<string, unknown>) => {
              if (Array.isArray(patch[STORAGE_KEYS.RULES])) {
                storedRules.splice(0, storedRules.length, ...(patch[STORAGE_KEYS.RULES] as typeof storedRules));
              }
            }),
          },
        },
        runtime: {
          sendMessage: vi.fn(async () => ({ ok: true })),
        },
      };

      const renderView = () => {
        root.render(
          React.createElement(RulesView, {
            rules: [...storedRules],
            settings: DEFAULT_SETTINGS,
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
            advancedMode: true,
            onRefresh: async () => {
              renderView();
            },
          })
        );
      };

      await act(async () => {
        renderView();
        await new Promise((r) => setTimeout(r, 0));
      });

      const findBtn = (label: string) =>
        [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
          b.textContent?.includes(label)
        )!;
      const getToasts = () => [...container.querySelectorAll<HTMLElement>('.dash-toast-stack .dash-toast')];

      // 1. Starter rule button adds topic and fires success toast
      await act(async () => {
        findBtn('+ Example: Hide Spoilers').click();
        await new Promise((r) => setTimeout(r, 20));
      });

      // 2. Delete button fires info toast
      await act(async () => {
        findBtn('Remove').click();
        await new Promise((r) => setTimeout(r, 20));
      });

      // 3. Invalid JSON import fires warn toast instead of window.alert
      const fileInput = container.querySelector<HTMLInputElement>('input[type="file"][accept="application/json"]')!;
      const badFile = new File(['{not valid json'], 'bad.json', { type: 'application/json' });
      Object.defineProperty(fileInput, 'files', { value: [badFile], configurable: true });
      await act(async () => {
        fileInput.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 20));
      });

      expect(alertSpy).not.toHaveBeenCalled();
      const toasts = getToasts();
      expect(toasts).toHaveLength(3);
      expect(toasts[0].textContent).toContain('added.');
      expect(toasts[0].classList.contains('dash-toast--success')).toBe(true);
      expect(toasts[1].textContent).toContain('deleted.');
      expect(toasts[1].classList.contains('dash-toast--info')).toBe(true);
      expect(toasts[2].textContent).toContain('Could not read that rules file.');
      expect(toasts[2].classList.contains('dash-toast--warn')).toBe(true);
    } finally {
      alertSpy.mockRestore();
      await act(async () => {
        root.unmount();
      });
      container.remove();
      (globalThis as unknown as { chrome?: unknown }).chrome = prevChrome;
    }
  });
});
