import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleContentMessage } from '../../src/background/sw/sw-content-handler';
import { swState } from '../../src/background/sw/sw-state';
import { RememberedRevealsSyncState } from '../../src/content/isolated/remembered-reveals-sync';
import { CardSurfaceScanner } from '../../src/content/scanners/feed-scanner';
import { PreloadedShortsScanner } from '../../src/content/scanners/shorts-scanner';
import { WatchPageMonitor } from '../../src/content/scanners/watch-monitor';
import { buildDiagnosticExportBundle } from '../../src/shared/diagnostics';
import type { UiSnapshotResponse } from '../../src/shared/messages';
import {
  countRememberedRevealsByRule,
  createNewRule,
  deleteRuleAtomic,
  forgetRevealedVideoForRules,
  getRememberedReveals,
  getRememberedRevealsSerialized,
  isVideoRememberedForRule,
  MAX_REMEMBERED_REVEALS_PER_RULE,
  normalizeRememberedReveals,
  normalizeRules,
  rememberRevealedVideoForRules,
  saveRules,
  STORAGE_KEYS,
  updateRuleAtomic,
} from '../../src/shared/storage';
import {
  DEFAULT_SETTINGS,
  type ExtensionSettings,
  type RememberedRevealsByRule,
  type Rule,
  type VideoEvaluationResult,
} from '../../src/shared/types';
import { DashboardApp } from '../../src/ui/dashboard/App';
import { PopupApp } from '../../src/ui/popup/App';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function createStorageMock(
  initialRules: Rule[] = [],
  initialRemembered: RememberedRevealsByRule = {},
  initialSettings: Partial<ExtensionSettings> = {}
) {
  const store: Record<string, unknown> = {
    [STORAGE_KEYS.RULES]: initialRules,
    [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, consentAccepted: true, ...initialSettings },
    [STORAGE_KEYS.REMEMBERED_REVEALS]: initialRemembered,
  };

  const buildSnapshot = (): UiSnapshotResponse => {
    const remembered = normalizeRememberedReveals(store[STORAGE_KEYS.REMEMBERED_REVEALS]);
    return {
      rules: normalizeRules(store[STORAGE_KEYS.RULES]),
      settings: (store[STORAGE_KEYS.SETTINGS] as ExtensionSettings) ?? { ...DEFAULT_SETTINGS },
      stats: {
        videosScanned: 10,
        videosBlocked: 2,
        videosHighlighted: 0,
        watchPauses: 0,
        avgInferenceMs: 5,
        cacheHitRate: 0.5,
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
      rememberedRevealCounts: countRememberedRevealsByRule(remembered),
    };
  };

  const chromeMock = {
    storage: {
      local: {
        get: vi.fn(async (key: string | string[]) => {
          if (Array.isArray(key)) {
            const out: Record<string, unknown> = {};
            for (const k of key) out[k] = store[k];
            return out;
          }
          return { [key]: store[key] };
        }),
        set: vi.fn(async (patch: Record<string, unknown>) => {
          Object.assign(store, patch);
        }),
      },
    },
    runtime: {
      sendMessage: vi.fn(async (msg: { type: string }) => {
        if (msg.type === 'UI_GET_SNAPSHOT') return buildSnapshot();
        if (msg.type === 'UI_CLASSIFY_KEYWORDS_VISUAL') {
          return { anyVisual: true, perKeyword: [], source: 'fallback' };
        }
        return { ok: true };
      }),
      openOptionsPage: vi.fn(),
    },
  };

  (globalThis as unknown as { chrome: unknown }).chrome = chromeMock;
  return { store, chromeMock };
}

describe('Per-Rule "Remember Revealed Videos" — Storage & Cache Lifecycle', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('defaults rememberRevealed off, strips it on highlighters, persists per enabled Hide rule, forgets on re-hide, and clears cache on toggle-off or deletion', async () => {
    const ruleRemember = createNewRule({
      name: 'Spoilers',
      type: 'filter',
      keywords: ['spoiler'],
      rememberRevealed: true,
    });
    const ruleDefaultOff = createNewRule({
      name: 'Politics',
      type: 'filter',
      keywords: ['politics'],
    });
    const ruleHighlight = createNewRule({
      name: 'Cooking',
      type: 'highlighter',
      keywords: ['cooking'],
      rememberRevealed: true, // must be stripped on highlighters
    });

    expect(ruleRemember.rememberRevealed).toBe(true);
    expect(ruleDefaultOff.rememberRevealed).toBeUndefined();
    expect(ruleHighlight.rememberRevealed).toBeUndefined();

    createStorageMock([ruleRemember, ruleDefaultOff, ruleHighlight]);

    // Remembered only for ruleRemember (ignores default-off filter & highlighter)
    await rememberRevealedVideoForRules('vidAAAAAAAA', [
      ruleRemember.id,
      ruleDefaultOff.id,
      ruleHighlight.id,
    ]);
    await rememberRevealedVideoForRules('vidBBBBBBBB', [ruleRemember.id]);

    let map = await getRememberedReveals();
    expect(isVideoRememberedForRule(map, 'vidAAAAAAAA', ruleRemember.id)).toBe(true);
    expect(isVideoRememberedForRule(map, 'vidBBBBBBBB', ruleRemember.id)).toBe(true);
    expect(isVideoRememberedForRule(map, 'vidAAAAAAAA', ruleDefaultOff.id)).toBe(false);
    expect(isVideoRememberedForRule(map, 'vidAAAAAAAA', ruleHighlight.id)).toBe(false);
    expect(countRememberedRevealsByRule(map)).toEqual({ [ruleRemember.id]: 2 });

    // Forgetting a single video (e.g. clicking "Hide" chip) leaves other remembered videos intact
    await forgetRevealedVideoForRules('vidAAAAAAAA', [ruleRemember.id]);
    map = await getRememberedReveals();
    expect(isVideoRememberedForRule(map, 'vidAAAAAAAA', ruleRemember.id)).toBe(false);
    expect(isVideoRememberedForRule(map, 'vidBBBBBBBB', ruleRemember.id)).toBe(true);

    // Toggling rememberRevealed OFF on ruleRemember immediately clears its entire cache
    await updateRuleAtomic({ ...ruleRemember, rememberRevealed: false });
    map = await getRememberedReveals();
    expect(map).toEqual({});

    // Re-enable on both Hide rules, populate both, then delete one -> only deleted rule's cache clears
    const rA = { ...ruleRemember, rememberRevealed: true };
    const rB = { ...ruleDefaultOff, rememberRevealed: true };
    await saveRules([rA, rB]);
    await rememberRevealedVideoForRules('vidCCCCCCCC', [rA.id, rB.id]);
    await deleteRuleAtomic(rA.id);
    map = await getRememberedReveals();
    expect(isVideoRememberedForRule(map, 'vidCCCCCCCC', rA.id)).toBe(false);
    expect(isVideoRememberedForRule(map, 'vidCCCCCCCC', rB.id)).toBe(true);

    // Converting Hide -> Highlight also clears that rule's cache
    await updateRuleAtomic({ ...rB, type: 'highlighter' });
    map = await getRememberedReveals();
    expect(map).toEqual({});
  });

  it('rejects prototype-polluting keys and enforces per-rule LRU bounds', async () => {
    const raw = JSON.parse(
      '{"__proto__":{"vid1":100},"constructor":{"vid2":100},"rule-1":{"__proto__":50,"vidSafe":200,"badTs":-5}}'
    );
    const cleaned = normalizeRememberedReveals(raw);
    expect(Object.keys(cleaned)).toEqual(['rule-1']);
    expect(cleaned['rule-1']).toEqual({ vidSafe: 200 });

    const r = createNewRule({
      name: 'Cap',
      type: 'filter',
      keywords: ['cap'],
      rememberRevealed: true,
    });
    const overfilled: RememberedRevealsByRule = { [r.id]: {} };
    for (let i = 0; i < MAX_REMEMBERED_REVEALS_PER_RULE + 10; i++) {
      overfilled[r.id][`vid_${String(i).padStart(7, '0')}`] = 1000 + i;
    }
    createStorageMock([r], overfilled);
    const next = await rememberRevealedVideoForRules('vid_newest1', [r.id], [r], 999999);
    const keptKeys = Object.keys(next[r.id]);
    expect(keptKeys.length).toBe(MAX_REMEMBERED_REVEALS_PER_RULE);
    expect(next[r.id]['vid_newest1']).toBe(999999);
    expect(next[r.id]['vid_0000000']).toBeUndefined();
  });
});

describe('Per-Rule "Remember Revealed Videos" — Feed, Shorts & Watch Scanners', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    window.history.replaceState({}, '', '/');
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('keeps Feed cards revealed across reloads & isolates multi-rule matches, forgets on Hide, and re-masks live on toggle-off', () => {
    document.body.innerHTML = `
      <ytd-browse page-subtype="home">
        <div id="primary">
          <ytd-rich-grid-renderer>
            <div id="contents">
              <ytd-rich-item-renderer id="card-1">
                <a id="thumbnail" href="/watch?v=vidKeep1111"></a>
                <a id="video-title-link" href="/watch?v=vidKeep1111" title="Episode Spoiler">Episode Spoiler</a>
                <ytd-channel-name><a href="/@chan">Chan</a></ytd-channel-name>
              </ytd-rich-item-renderer>
            </div>
          </ytd-rich-grid-renderer>
        </div>
      </ytd-browse>
    `;

    const rememberedCalls: Array<{ videoId: string; ruleIds: string[] }> = [];
    const forgottenCalls: Array<{ videoId: string; ruleIds: string[] }> = [];
    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: 'ytd-rich-item-renderer',
      mountResolver: () => document.querySelector<HTMLElement>('#contents'),
      onRequestEvaluate: () => {},
      onRememberRevealed: (videoId, ruleIds) => rememberedCalls.push({ videoId, ruleIds }),
      onForgetRevealed: (videoId, ruleIds) => forgottenCalls.push({ videoId, ruleIds }),
    });

    const evalRuleAOnly: VideoEvaluationResult = {
      videoId: 'vidKeep1111',
      surface: 'feed',
      ruleSetHash: 'h1',
      topFilter: {
        ruleId: 'rule-a',
        ruleName: 'Spoilers',
        ruleType: 'filter',
        score: 0.95,
        modality: 'exact_text',
      },
      topHighlighter: null,
      allMatches: [
        {
          ruleId: 'rule-a',
          ruleName: 'Spoilers',
          ruleType: 'filter',
          score: 0.95,
          modality: 'exact_text',
        },
      ],
      inferenceMs: 1,
      fromCache: false,
      visualEvaluated: true,
    };

    scanner.start('h1', true, false);
    scanner.applyEvaluationResult(evalRuleAOnly);

    const card = document.getElementById('card-1')!;
    expect(card.getAttribute('data-ytai-masked')).toBe('true');

    // Click "Reveal anyway" -> records callback & renders revealed state with "Hide" chip
    const revealBtn = card.querySelector<HTMLButtonElement>('[data-ytai-role="mask-overlay"] button')!;
    revealBtn.click();
    expect(card.getAttribute('data-ytai-masked')).toBeNull();
    expect(card.getAttribute('data-ytai-revealed-blocked')).toBe('true');
    expect(rememberedCalls).toEqual([{ videoId: 'vidKeep1111', ruleIds: ['rule-a'] }]);

    // Simulate full reload: stop() clears session reveals, but rememberedReveals keeps rule-a revealed!
    scanner.stop();
    scanner.setRememberedReveals({ 'rule-a': { vidKeep1111: Date.now() } });
    scanner.start('h1', true, false);
    scanner.applyEvaluationResult(evalRuleAOnly);

    expect(card.getAttribute('data-ytai-masked')).toBeNull();
    expect(card.getAttribute('data-ytai-revealed-blocked')).toBe('true');
    expect(card.querySelector('[data-ytai-role="rehide-chip"]')).not.toBeNull();

    // Multi-rule isolation: if the card also matches rule-b (not remembered), rule-b still masks it!
    const evalRuleAAndB: VideoEvaluationResult = {
      ...evalRuleAOnly,
      allMatches: [
        ...evalRuleAOnly.allMatches,
        {
          ruleId: 'rule-b',
          ruleName: 'Drama',
          ruleType: 'filter',
          score: 0.88,
          modality: 'exact_text',
        },
      ],
    };
    scanner.applyEvaluationResult(evalRuleAAndB);
    expect(card.getAttribute('data-ytai-masked')).toBe('true');
    expect(card.querySelector('[data-ytai-role="mask-overlay"]')?.textContent).toContain('Drama');

    // Back to rule-a only (stays revealed), then click "Hide" chip -> forgets & re-masks!
    scanner.applyEvaluationResult(evalRuleAOnly);
    expect(card.getAttribute('data-ytai-masked')).toBeNull();
    card.querySelector<HTMLButtonElement>('[data-ytai-role="rehide-chip"]')!.click();
    expect(forgottenCalls).toEqual([{ videoId: 'vidKeep1111', ruleIds: ['rule-a'] }]);
    expect(card.getAttribute('data-ytai-masked')).toBe('true');

    // Re-remember rule-a, confirm revealed, then toggle OFF live (setRememberedReveals clearedRuleIds) -> immediately re-masks!
    scanner.setRememberedReveals({ 'rule-a': { vidKeep1111: Date.now() } });
    expect(card.getAttribute('data-ytai-masked')).toBeNull();
    scanner.setRememberedReveals({}, ['rule-a']);
    expect(card.getAttribute('data-ytai-masked')).toBe('true');

    scanner.stop();
  });

  it('keeps Shorts revealed across reloads, forgets on Hide chip, and re-masks when cleared', () => {
    window.history.replaceState({}, '', '/shorts/shKeep11111');
    document.body.innerHTML = `
      <ytd-shorts>
        <ytd-reel-video-renderer id="reel-0" is-active>
          <a href="/shorts/shKeep11111"></a>
          <h2 class="title">Spoiler Short</h2>
          <video></video>
        </ytd-reel-video-renderer>
      </ytd-shorts>
    `;
    const video = document.querySelector('video')!;
    Object.defineProperty(video, 'pause', { value: vi.fn(), configurable: true });
    Object.defineProperty(video, 'play', { value: vi.fn().mockResolvedValue(undefined), configurable: true });

    const rememberedCalls: Array<{ ids: string[]; ruleIds: string[] }> = [];
    const forgottenCalls: Array<{ ids: string[]; ruleIds?: string[] }> = [];
    const scanner = new PreloadedShortsScanner(() => {});
    scanner.setRememberedRevealHandlers({
      onRememberRevealed: (ids, ruleIds) => rememberedCalls.push({ ids, ruleIds }),
      onForgetRevealed: (ids, ruleIds) => forgottenCalls.push({ ids, ruleIds }),
    });

    const evalRes: VideoEvaluationResult = {
      videoId: 'shKeep11111',
      surface: 'shorts',
      ruleSetHash: 'hs1',
      topFilter: {
        ruleId: 'rule-short-a',
        ruleName: 'Spoilers',
        ruleType: 'filter',
        score: 0.94,
        modality: 'exact_text',
      },
      topHighlighter: null,
      allMatches: [
        {
          ruleId: 'rule-short-a',
          ruleName: 'Spoilers',
          ruleType: 'filter',
          score: 0.94,
          modality: 'exact_text',
        },
      ],
      inferenceMs: 1,
      fromCache: false,
      visualEvaluated: true,
    };

    scanner.start('hs1', true, false);
    scanner.applyEvaluationResult(evalRes);
    const reel = document.getElementById('reel-0')!;
    expect(reel.getAttribute('data-ytai-masked')).toBe('true');

    // Click "Reveal / Continue"
    reel.querySelector<HTMLButtonElement>('[data-ytai-role="mask-overlay"] button')!.click();
    expect(reel.getAttribute('data-ytai-masked')).toBeNull();
    expect(rememberedCalls.length).toBe(1);
    expect(rememberedCalls[0].ids).toContain('shKeep11111');
    expect(rememberedCalls[0].ruleIds).toEqual(['rule-short-a']);

    // Simulate reload with a fresh scanner instance hydrated with rememberedReveals
    scanner.stop();
    const scanner2 = new PreloadedShortsScanner(() => {});
    scanner2.setRememberedRevealHandlers({
      onForgetRevealed: (ids, ruleIds) => forgottenCalls.push({ ids, ruleIds }),
    });
    scanner2.setRememberedReveals({ 'rule-short-a': { shKeep11111: Date.now() } });
    scanner2.start('hs1', true, false);
    scanner2.applyEvaluationResult(evalRes);

    expect(reel.getAttribute('data-ytai-masked')).toBeNull();
    expect(reel.getAttribute('data-ytai-revealed-blocked')).toBe('true');

    // Click "Hide" chip -> forgets & re-masks
    reel.querySelector<HTMLButtonElement>('[data-ytai-role="rehide-chip"]')!.click();
    expect(forgottenCalls.length).toBe(1);
    expect(forgottenCalls[0].ids).toContain('shKeep11111');
    expect(forgottenCalls[0].ruleIds).toEqual(['rule-short-a']);
    expect(reel.getAttribute('data-ytai-masked')).toBe('true');

    // Re-remember & clear live -> immediately re-masks
    scanner2.setRememberedReveals({ 'rule-short-a': { shKeep11111: Date.now() } });
    expect(reel.getAttribute('data-ytai-masked')).toBeNull();
    scanner2.setRememberedReveals({}, ['rule-short-a']);
    expect(reel.getAttribute('data-ytai-masked')).toBe('true');
    scanner2.stop();
  });

  it('honors remembered reveals on /watch, persists Continue clicks, and isolates unremembered rules', () => {
    window.history.replaceState({}, '', '/watch?v=wKeep111111');
    document.body.innerHTML = `
      <div id="movie_player"><video></video></div>
      <ytd-watch-metadata><h1>Spoiler Breakdown</h1></ytd-watch-metadata>
    `;
    const video = document.querySelector('video')!;
    const pauseSpy = vi.fn();
    Object.defineProperty(video, 'pause', { value: pauseSpy, configurable: true });
    Object.defineProperty(video, 'play', { value: vi.fn().mockResolvedValue(undefined), configurable: true });
    Object.defineProperty(video, 'paused', { value: false, configurable: true });

    const rememberedOnWatch: Array<{ videoId: string; ruleId: string }> = [];
    const pausedRules: string[] = [];
    const ruleA = createNewRule({
      name: 'Spoilers',
      type: 'filter',
      keywords: ['spoiler'],
      rememberRevealed: true,
    });
    const ruleB = createNewRule({
      name: 'Drama',
      type: 'filter',
      keywords: ['drama'],
    });

    const monitor = new WatchPageMonitor({
      onWatchContext: () => {},
      onEvaluateMetadata: () => {},
      onCaptionTracks: () => {},
      onCaptionPayload: () => {},
      onCaptionCues: () => {},
      onRecheckCaptions: () => {},
      onLiveCaptionText: () => {},
      onSampleFrame: () => {},
      onRecordWatchPause: (_vid, _t, _c, match) => pausedRules.push(match.ruleId),
      onRememberRevealed: (videoId, ruleId) => rememberedOnWatch.push({ videoId, ruleId }),
    });

    const settings: ExtensionSettings = { ...DEFAULT_SETTINGS, masterEnabled: true };
    monitor.start(settings, 'hw1', [ruleA, ruleB]);

    // Trigger pause for ruleA and click Continue -> calls onRememberRevealed
    monitor.onMetadataEvaluationResult({
      videoId: 'wKeep111111',
      surface: 'watch',
      ruleSetHash: 'hw1',
      topFilter: {
        ruleId: ruleA.id,
        ruleName: ruleA.name,
        ruleType: 'filter',
        score: 0.92,
        modality: 'exact_text',
      },
      topHighlighter: null,
      allMatches: [
        {
          ruleId: ruleA.id,
          ruleName: ruleA.name,
          ruleType: 'filter',
          score: 0.92,
          modality: 'exact_text',
        },
      ],
      inferenceMs: 1,
      fromCache: false,
    });
    expect(pausedRules).toEqual([ruleA.id]);
    const continueBtn = document.querySelector<HTMLButtonElement>('#movie_player button')!;
    continueBtn.click();
    expect(rememberedOnWatch).toEqual([{ videoId: 'wKeep111111', ruleId: ruleA.id }]);

    // Reload /watch with ruleA remembered -> ruleA does NOT pause again, but unremembered ruleB STILL pauses!
    pausedRules.length = 0;
    monitor.stop();
    monitor.setRememberedReveals({ [ruleA.id]: { wKeep111111: Date.now() } });
    monitor.start(settings, 'hw1', [ruleA, ruleB]);

    monitor.onMetadataEvaluationResult({
      videoId: 'wKeep111111',
      surface: 'watch',
      ruleSetHash: 'hw1',
      topFilter: {
        ruleId: ruleA.id,
        ruleName: ruleA.name,
        ruleType: 'filter',
        score: 0.95,
        modality: 'exact_text',
      },
      topHighlighter: null,
      allMatches: [
        {
          ruleId: ruleA.id,
          ruleName: ruleA.name,
          ruleType: 'filter',
          score: 0.95,
          modality: 'exact_text',
        },
      ],
      inferenceMs: 1,
      fromCache: false,
    });
    expect(pausedRules).toEqual([]);

    // Same video matching BOTH remembered ruleA (higher score) and unremembered ruleB -> pauses for ruleB!
    monitor.onMetadataEvaluationResult({
      videoId: 'wKeep111111',
      surface: 'watch',
      ruleSetHash: 'hw1',
      topFilter: {
        ruleId: ruleA.id,
        ruleName: ruleA.name,
        ruleType: 'filter',
        score: 0.95,
        modality: 'exact_text',
      },
      topHighlighter: null,
      allMatches: [
        {
          ruleId: ruleA.id,
          ruleName: ruleA.name,
          ruleType: 'filter',
          score: 0.95,
          modality: 'exact_text',
        },
        {
          ruleId: ruleB.id,
          ruleName: ruleB.name,
          ruleType: 'filter',
          score: 0.85,
          modality: 'exact_text',
        },
      ],
      inferenceMs: 1,
      fromCache: false,
    });
    expect(pausedRules).toEqual([ruleB.id]);
    monitor.stop();
  });
});

describe('Per-Rule "Remember Revealed Videos" — Popup, Dashboard UI & Diagnostics Privacy', () => {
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
    window.localStorage.clear();
    container.remove();
    vi.restoreAllMocks();
  });

  it('supports Remember revealed videos in Popup New Rule, Inline Edit, and My Rules badge, clearing cache when toggled off', async () => {
    const existingRule = createNewRule({
      name: 'Spoilers',
      type: 'filter',
      keywords: ['spoiler'],
      rememberRevealed: true,
    });
    const { store } = createStorageMock(
      [existingRule],
      { [existingRule.id]: { vid11111111: 1000, vid22222222: 2000 } }
    );

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(PopupApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    // My Rules card shows the "Remember revealed" badge with count tooltip
    const badge = container.querySelector('.remember-revealed-badge')!;
    expect(badge).not.toBeNull();
    expect(badge.textContent).toContain('Remember revealed');
    expect(badge.getAttribute('title')).toContain('2');

    // Open inline edit -> shows checked Remember revealed toggle & count hint; turning off shows clear warning & wipes cache on save
    const editBtn = container.querySelector<HTMLButtonElement>('button[aria-label*="Edit Spoilers"]')!;
    await act(async () => {
      editBtn.click();
    });

    const editCheckbox = container.querySelector<HTMLInputElement>(
      '.remember-revealed-card input[type="checkbox"]'
    )!;
    expect(editCheckbox).not.toBeNull();
    expect(editCheckbox.checked).toBe(true);
    expect(container.textContent).toContain('2 remembered');

    await act(async () => {
      editCheckbox.click();
    });
    expect(editCheckbox.checked).toBe(false);
    expect(container.textContent).toContain('Saving will clear 2 remembered');

    const saveBtn = container.querySelector<HTMLButtonElement>('form button[type="submit"]')!;
    await act(async () => {
      saveBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    const savedRules = store[STORAGE_KEYS.RULES] as Rule[];
    expect(savedRules[0].rememberRevealed).toBeUndefined();
    expect(store[STORAGE_KEYS.REMEMBERED_REVEALS]).toEqual({});
    expect(container.querySelector('.remember-revealed-badge')).toBeNull();

    // New Rule tab: toggle is off by default on Hide, hidden on Highlight
    const newRuleTab = container.querySelector<HTMLButtonElement>('#popup-tab-new-rule')!;
    await act(async () => {
      newRuleTab.click();
    });
    const newCheckbox = container.querySelector<HTMLInputElement>(
      '.remember-revealed-card input[type="checkbox"]'
    )!;
    expect(newCheckbox).not.toBeNull();
    expect(newCheckbox.checked).toBe(false);

    const highlightBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.segmented-btn')).find(
      (b) => b.textContent?.includes('Highlight topic')
    )!;
    await act(async () => {
      highlightBtn.click();
    });
    expect(container.querySelector('.remember-revealed-card')).toBeNull();
  });

  it('supports Remember revealed videos in Dashboard Rule Editor, Saved Topics badge, and Guide panel', async () => {
    const existingRule = createNewRule({
      name: 'Leaks',
      type: 'filter',
      keywords: ['leak'],
      rememberRevealed: true,
    });
    const { store } = createStorageMock(
      [existingRule],
      { [existingRule.id]: { vid33333333: 3000 } }
    );

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(DashboardApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    // Dashboard Rule Editor has the toggle unchecked by default for a new Hide topic
    const editorToggle = container.querySelector<HTMLInputElement>(
      '.remember-revealed-card input[type="checkbox"]'
    )!;
    expect(editorToggle).not.toBeNull();
    expect(editorToggle.checked).toBe(false);

    // Saved Topics renders the Remember revealed badge
    const badge = container.querySelector('.remember-revealed-badge')!;
    expect(badge).not.toBeNull();
    expect(badge.textContent).toContain('Remember revealed');

    // Guide panel documents Remember revealed videos
    expect(container.querySelector('#dash-guide-panel')?.textContent).toContain(
      'Remember revealed videos'
    );

    // Edit existing rule in Dashboard, toggle OFF, save -> clears remembered cache
    const editBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.rule-row-actions button')).find(
      (b) => b.textContent?.includes('Edit')
    )!;
    await act(async () => {
      editBtn.click();
    });
    const loadedToggle = container.querySelector<HTMLInputElement>(
      '.remember-revealed-card input[type="checkbox"]'
    )!;
    expect(loadedToggle.checked).toBe(true);

    await act(async () => {
      loadedToggle.click();
    });
    const submitBtn = container.querySelector<HTMLButtonElement>('form button[type="submit"]')!;
    await act(async () => {
      submitBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect((store[STORAGE_KEYS.RULES] as Rule[])[0].rememberRevealed).toBeUndefined();
    expect(store[STORAGE_KEYS.REMEMBERED_REVEALS]).toEqual({});
  });

  it('includes rememberRevealed metadata in diagnostics without leaking raw video IDs or rule IDs in redacted exports', () => {
    const secretRule = createNewRule({
      name: 'Secret Medical Topic',
      type: 'filter',
      keywords: ['rare condition'],
      rememberRevealed: true,
    });
    const bundle = buildDiagnosticExportBundle({
      redactionMode: 'redacted',
      rules: [secretRule],
      rememberedRevealCounts: { [secretRule.id]: 4 },
      recentActivity: [],
      eventsNewestFirst: [
        {
          timestamp: Date.now(),
          source: 'sw',
          category: 'settings',
          level: 'info',
          event: 'remembered_reveals_cleared',
          message: 'Cleared remembered revealed video cache for updated rules',
          data: {
            clearedRuleCount: 1,
            ruleIds: [secretRule.id],
          },
        },
      ],
      environment: {
        extensionName: 'Picalu',
        extensionVersion: '0.7.5',
        buildMode: 'cws',
        userAgent: 'test',
        platform: 'linux',
        language: 'en-US',
        hardwareConcurrency: 4,
        deviceMemoryGb: 8,
        crossOriginIsolated: false,
        webgpu: { available: false },
        modelStatus: {
          state: 'not_downloaded',
          buildMode: 'cws',
          modelPack: 'multilingual-lite',
          modelId: 'test',
          activeBackend: 'keyword-only',
          webgpuAvailable: false,
          downloadProgress: 0,
          bundledModels: [],
        },
        settings: DEFAULT_SETTINGS,
        cacheStats: { cachedVideos: 0, cachedRules: 0, logEntries: 0 },
        transformersCache: { fileCount: 0, totalBytes: 0, files: [] },
      },
      saltForTests: 'fixed-salt',
    });

    expect(bundle.environment.rules[0].rememberRevealed).toBe(true);
    expect(bundle.environment.rules[0].rememberedRevealCount).toBe(4);
    const json = JSON.stringify(bundle);
    expect(json).not.toContain(secretRule.id);
    expect(json).not.toContain('Secret Medical Topic');
    expect(json).not.toContain('rare condition');
  });
});

describe('Per-Rule "Remember Revealed Videos" — Refresh Races, SW Linearizability & Cross-Navigation Continuity', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    window.history.replaceState({}, '', '/');
    swState.stateLoadedPromise = null;
  });

  afterEach(() => {
    document.body.innerHTML = '';
    swState.stateLoadedPromise = null;
    vi.restoreAllMocks();
  });

  it('reconciles rapid multi-reveal and reveal-then-hide races without clobbering pending reveals or emitting false clearedRuleIds', () => {
    const sync = new RememberedRevealsSyncState();
    const enabledRules = new Set(['rule-a', 'rule-b']);

    // Rapidly reveal V1 on rule-a, then V2 on rule-b before Write 1's storage.onChanged fires
    const afterV1 = sync.recordLocalRemember(['vid11111111'], ['rule-a'], 1000);
    expect(isVideoRememberedForRule(afterV1, 'vid11111111', 'rule-a')).toBe(true);

    const afterV2 = sync.recordLocalRemember(['vid22222222'], ['rule-b'], 1005);
    expect(isVideoRememberedForRule(afterV2, 'vid11111111', 'rule-a')).toBe(true);
    expect(isVideoRememberedForRule(afterV2, 'vid22222222', 'rule-b')).toBe(true);

    // Write 1 finishes first and emits storage.onChanged WITHOUT rule-b yet
    const snap1 = sync.applyPersistedSnapshot(
      { 'rule-a': { vid11111111: 1000 } },
      { rawPreviousPersisted: {}, enabledRememberRuleIds: enabledRules, now: 1010 }
    );
    expect(snap1.clearedRuleIds).toEqual([]);
    expect(snap1.clearedEntries).toEqual([]);
    expect(isVideoRememberedForRule(snap1.effective, 'vid11111111', 'rule-a')).toBe(true);
    expect(isVideoRememberedForRule(snap1.effective, 'vid22222222', 'rule-b')).toBe(true);

    // Write 2 finishes and commits both rules
    const snap2 = sync.applyPersistedSnapshot(
      { 'rule-a': { vid11111111: 1000 }, 'rule-b': { vid22222222: 1005 } },
      {
        rawPreviousPersisted: { 'rule-a': { vid11111111: 1000 } },
        enabledRememberRuleIds: enabledRules,
        now: 1020,
      }
    );
    expect(snap2.clearedRuleIds).toEqual([]);
    expect(isVideoRememberedForRule(snap2.effective, 'vid11111111', 'rule-a')).toBe(true);
    expect(isVideoRememberedForRule(snap2.effective, 'vid22222222', 'rule-b')).toBe(true);

    // Reveal V3 then immediately click Hide before V3's write event arrives
    sync.recordLocalRemember(['vid33333333'], ['rule-a'], 1030);
    const afterForget = sync.recordLocalForget(['vid33333333'], ['rule-a'], 1035);
    expect(isVideoRememberedForRule(afterForget, 'vid33333333', 'rule-a')).toBe(false);

    // Late write event containing V3 must NOT re-reveal V3 while forget is still pending
    const lateRevealSnap = sync.applyPersistedSnapshot(
      {
        'rule-a': { vid11111111: 1000, vid33333333: 1030 },
        'rule-b': { vid22222222: 1005 },
      },
      {
        rawPreviousPersisted: { 'rule-a': { vid11111111: 1000 }, 'rule-b': { vid22222222: 1005 } },
        enabledRememberRuleIds: enabledRules,
        now: 1040,
      }
    );
    expect(isVideoRememberedForRule(lateRevealSnap.effective, 'vid33333333', 'rule-a')).toBe(false);

    // Cross-tab single-video Hide on vid11111111 reports clearedEntries without clearing rule-a if another video exists
    sync.applyPersistedSnapshot(
      { 'rule-a': { vid11111111: 1000, vid44444444: 1045 }, 'rule-b': { vid22222222: 1005 } },
      { enabledRememberRuleIds: enabledRules, now: 1045 }
    );
    const crossTabHide = sync.applyPersistedSnapshot(
      { 'rule-a': { vid44444444: 1045 }, 'rule-b': { vid22222222: 1005 } },
      {
        rawPreviousPersisted: {
          'rule-a': { vid11111111: 1000, vid44444444: 1045 },
          'rule-b': { vid22222222: 1005 },
        },
        enabledRememberRuleIds: enabledRules,
        now: 1050,
      }
    );
    expect(crossTabHide.clearedRuleIds).toEqual([]);
    expect(crossTabHide.clearedEntries).toEqual([{ ruleId: 'rule-a', videoId: 'vid11111111' }]);

    // Disabling rememberRevealed via applyRulesFilter drops both persisted and pending entries for rule-b
    sync.recordLocalRemember(['vidPendingB'], ['rule-b'], 1060);
    const filtered = sync.applyRulesFilter(new Set(['rule-a']), ['rule-b']);
    expect(filtered.clearedRuleIds).toEqual(['rule-b']);
    expect(isVideoRememberedForRule(filtered.effective, 'vid22222222', 'rule-b')).toBe(false);
    expect(isVideoRememberedForRule(filtered.effective, 'vidPendingB', 'rule-b')).toBe(false);
    expect(isVideoRememberedForRule(filtered.effective, 'vid44444444', 'rule-a')).toBe(true);
  });

  it('serializes SW REMEMBER_REVEALED_VIDEOS and FORGET_REVEALED_VIDEOS so an immediate refresh init handshake always observes the write', async () => {
    const ruleA = createNewRule({
      name: 'Spoilers',
      type: 'filter',
      keywords: ['spoiler'],
      rememberRevealed: true,
    });
    const ruleB = createNewRule({
      name: 'Music',
      type: 'filter',
      keywords: ['music'],
      rememberRevealed: true,
    });
    const ruleOff = createNewRule({
      name: 'OffRule',
      type: 'filter',
      keywords: ['off'],
    });
    const { store } = createStorageMock([ruleA, ruleB, ruleOff]);

    // Simulate two rapid reveals (including Mix alias IDs) right before an immediate F5 refresh:
    // invoke handleContentMessage WITHOUT awaiting first, then immediately read getRememberedRevealsSerialized()
    // just like SW's PORT_NAMES.CONTENT init handshake does on the reloaded tab!
    const write1 = handleContentMessage(1, {
      type: 'REMEMBER_REVEALED_VIDEOS',
      videoIds: ['mix:RDseed1234567', 'seed1234567'],
      ruleIds: [ruleA.id, ruleOff.id],
      timestamp: 5000,
    });
    const write2 = handleContentMessage(2, {
      type: 'REMEMBER_REVEALED_VIDEOS',
      videoIds: ['vidOther1234'],
      ruleIds: [ruleB.id],
      timestamp: 5001,
    });
    const handshakeRead = getRememberedRevealsSerialized();

    const [, , initSnapshot] = await Promise.all([write1, write2, handshakeRead]);
    expect(isVideoRememberedForRule(initSnapshot, 'mix:RDseed1234567', ruleA.id)).toBe(true);
    expect(isVideoRememberedForRule(initSnapshot, 'seed1234567', ruleA.id)).toBe(true);
    expect(isVideoRememberedForRule(initSnapshot, 'vidOther1234', ruleB.id)).toBe(true);
    expect(isVideoRememberedForRule(initSnapshot, 'seed1234567', ruleOff.id)).toBe(false);

    // Atomic batched forget removes both Mix key and seedVideoId
    const forgetWrite = handleContentMessage(1, {
      type: 'FORGET_REVEALED_VIDEOS',
      videoIds: ['mix:RDseed1234567', 'seed1234567'],
      ruleIds: [ruleA.id],
    });
    const afterForgetSnapshot = await forgetWrite.then(() => getRememberedRevealsSerialized());
    expect(isVideoRememberedForRule(afterForgetSnapshot, 'mix:RDseed1234567', ruleA.id)).toBe(false);
    expect(isVideoRememberedForRule(afterForgetSnapshot, 'seed1234567', ruleA.id)).toBe(false);
    expect(isVideoRememberedForRule(afterForgetSnapshot, 'vidOther1234', ruleB.id)).toBe(true);
    expect(store[STORAGE_KEYS.REMEMBERED_REVEALS]).toEqual({
      [ruleB.id]: { vidOther1234: 5001 },
    });
  });

  it('preserves Mix seedVideoId reveals across refreshes, rotated Mix IDs, and Feed -> Watch navigations', () => {
    document.body.innerHTML = `
      <ytd-browse page-subtype="home">
        <div id="primary">
          <ytd-rich-grid-renderer>
            <div id="contents">
              <ytd-rich-item-renderer id="mix-card">
                <ytd-radio-renderer>
                  <a id="thumbnail" href="/watch?v=seedMix1234&list=RDseedMix1234&start_radio=1"></a>
                  <a id="video-title-link" href="/watch?v=seedMix1234&list=RDseedMix1234&start_radio=1" title="Mix - Spoiler Track">Mix - Spoiler Track</a>
                </ytd-radio-renderer>
              </ytd-rich-item-renderer>
            </div>
          </ytd-rich-grid-renderer>
        </div>
      </ytd-browse>
    `;

    let rememberedState: RememberedRevealsByRule = {};
    const rememberedEvents: Array<{ videoId: string; ruleIds: string[]; aliasVideoIds?: string[] }> = [];
    const forgottenEvents: Array<{ videoId: string; ruleIds: string[]; aliasVideoIds?: string[] }> = [];

    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: 'ytd-rich-item-renderer',
      mountResolver: () => document.querySelector<HTMLElement>('#contents'),
      onRequestEvaluate: () => {},
      onRememberRevealed: (videoId, ruleIds, aliasVideoIds) => {
        rememberedEvents.push({ videoId, ruleIds, aliasVideoIds });
        const allIds = [videoId, ...(aliasVideoIds ?? [])];
        for (const rId of ruleIds) {
          rememberedState = {
            ...rememberedState,
            [rId]: {
              ...(rememberedState[rId] ?? {}),
              ...Object.fromEntries(allIds.map((id) => [id, Date.now()])),
            },
          };
        }
      },
      onForgetRevealed: (videoId, ruleIds, aliasVideoIds) => {
        forgottenEvents.push({ videoId, ruleIds, aliasVideoIds });
      },
    });

    const ruleA = createNewRule({
      name: 'Spoilers',
      type: 'filter',
      keywords: ['spoiler'],
      rememberRevealed: true,
    });

    scanner.start('hmix1', true, false);
    scanner.applyEvaluationResult({
      videoId: 'mix:RDseedMix1234',
      surface: 'feed',
      ruleSetHash: 'hmix1',
      topFilter: {
        ruleId: ruleA.id,
        ruleName: ruleA.name,
        ruleType: 'filter',
        score: 0.94,
        modality: 'exact_text',
      },
      topHighlighter: null,
      allMatches: [
        {
          ruleId: ruleA.id,
          ruleName: ruleA.name,
          ruleType: 'filter',
          score: 0.94,
          modality: 'exact_text',
        },
      ],
      inferenceMs: 1,
      fromCache: false,
      visualEvaluated: true,
    });

    const mixCard = document.getElementById('mix-card')!;
    expect(mixCard.getAttribute('data-ytai-masked')).toBe('true');

    // Reveal Mix card -> persists BOTH mix:RDseedMix1234 and alias seedMix1234
    mixCard.querySelector<HTMLButtonElement>('[data-ytai-role="mask-overlay"] button')!.click();
    expect(rememberedEvents).toEqual([
      {
        videoId: 'mix:RDseedMix1234',
        ruleIds: [ruleA.id],
        aliasVideoIds: ['seedMix1234'],
      },
    ]);
    expect(mixCard.getAttribute('data-ytai-masked')).toBeNull();
    expect(mixCard.getAttribute('data-ytai-revealed-blocked')).toBe('true');

    // Simulate reload where YouTube rotates the Mix list ID to RDMMrotated1 while keeping the same seed video
    scanner.stop();
    document.body.innerHTML = `
      <ytd-browse page-subtype="home">
        <div id="primary">
          <ytd-rich-grid-renderer>
            <div id="contents">
              <ytd-rich-item-renderer id="mix-card-rotated">
                <ytd-radio-renderer>
                  <a id="thumbnail" href="/watch?v=seedMix1234&list=RDMMrotated1&start_radio=1"></a>
                  <a id="video-title-link" href="/watch?v=seedMix1234&list=RDMMrotated1&start_radio=1" title="Mix - Spoiler Track">Mix - Spoiler Track</a>
                </ytd-radio-renderer>
              </ytd-rich-item-renderer>
            </div>
          </ytd-rich-grid-renderer>
        </div>
      </ytd-browse>
    `;
    scanner.setRememberedReveals(rememberedState);
    scanner.start('hmix1', true, false);
    scanner.applyEvaluationResult({
      videoId: 'mix:RDMMrotated1',
      surface: 'feed',
      ruleSetHash: 'hmix1',
      topFilter: {
        ruleId: ruleA.id,
        ruleName: ruleA.name,
        ruleType: 'filter',
        score: 0.94,
        modality: 'exact_text',
      },
      topHighlighter: null,
      allMatches: [
        {
          ruleId: ruleA.id,
          ruleName: ruleA.name,
          ruleType: 'filter',
          score: 0.94,
          modality: 'exact_text',
        },
      ],
      inferenceMs: 1,
      fromCache: false,
      visualEvaluated: true,
    });
    const rotatedCard = document.getElementById('mix-card-rotated')!;
    expect(rotatedCard.getAttribute('data-ytai-masked')).toBeNull();
    expect(rotatedCard.getAttribute('data-ytai-revealed-blocked')).toBe('true');

    // Clicking "Hide" forgets BOTH the Mix key and seedVideoId
    rotatedCard.querySelector<HTMLButtonElement>('[data-ytai-role="rehide-chip"]')!.click();
    expect(forgottenEvents).toEqual([
      {
        videoId: 'mix:RDMMrotated1',
        ruleIds: [ruleA.id],
        aliasVideoIds: ['seedMix1234'],
      },
    ]);
    expect(rotatedCard.getAttribute('data-ytai-masked')).toBe('true');
    scanner.stop();

    // Navigating to /watch?v=seedMix1234 with rememberedState stays unpaused!
    window.history.replaceState({}, '', '/watch?v=seedMix1234&list=RDseedMix1234');
    document.body.innerHTML = `
      <div id="movie_player"><video class="html5-main-video"></video></div>
      <ytd-watch-metadata><h1>Spoiler Track</h1></ytd-watch-metadata>
    `;
    const pausedRules: string[] = [];
    const monitor = new WatchPageMonitor({
      onWatchContext: () => {},
      onEvaluateMetadata: () => {},
      onCaptionTracks: () => {},
      onCaptionPayload: () => {},
      onCaptionCues: () => {},
      onRecheckCaptions: () => {},
      onLiveCaptionText: () => {},
      onSampleFrame: () => {},
      onRecordWatchPause: (_vid, _t, _c, match) => pausedRules.push(match.ruleId),
    });
    monitor.setRememberedReveals(rememberedState);
    monitor.start({ ...DEFAULT_SETTINGS, masterEnabled: true }, 'hmix1', [ruleA]);
    monitor.onMetadataEvaluationResult({
      videoId: 'seedMix1234',
      surface: 'watch',
      ruleSetHash: 'hmix1',
      topFilter: {
        ruleId: ruleA.id,
        ruleName: ruleA.name,
        ruleType: 'filter',
        score: 0.94,
        modality: 'exact_text',
      },
      topHighlighter: null,
      allMatches: [
        {
          ruleId: ruleA.id,
          ruleName: ruleA.name,
          ruleType: 'filter',
          score: 0.94,
          modality: 'exact_text',
        },
      ],
      inferenceMs: 1,
      fromCache: false,
    });
    expect(pausedRules).toEqual([]);
    monitor.stop();
  });

  it('preserves remembered reveals across Feed -> Watch -> Back to Feed navigations and Home filter chip switches while clearing non-remembered session reveals', () => {
    const renderFeedDom = (activeChip: 'All' | 'Music') => {
      document.body.innerHTML = `
        <ytd-browse page-subtype="home">
          <ytd-feed-filter-chip-bar-renderer id="chips-wrapper">
            <yt-chip-cloud-chip-renderer ${activeChip === 'All' ? 'selected' : ''}><span>All</span></yt-chip-cloud-chip-renderer>
            <yt-chip-cloud-chip-renderer ${activeChip === 'Music' ? 'selected' : ''}><span>Music</span></yt-chip-cloud-chip-renderer>
          </ytd-feed-filter-chip-bar-renderer>
          <div id="primary">
            <ytd-rich-grid-renderer>
              <div id="contents">
                <ytd-rich-item-renderer id="card-rem">
                  <a id="thumbnail" href="/watch?v=vidRem11111"></a>
                  <a id="video-title-link" href="/watch?v=vidRem11111" title="Spoiler Video">Spoiler Video</a>
                  <ytd-channel-name><a href="/@chan1">Chan1</a></ytd-channel-name>
                </ytd-rich-item-renderer>
                <ytd-rich-item-renderer id="card-sess">
                  <a id="thumbnail" href="/watch?v=vidSes22222"></a>
                  <a id="video-title-link" href="/watch?v=vidSes22222" title="Politics Video">Politics Video</a>
                  <ytd-channel-name><a href="/@chan2">Chan2</a></ytd-channel-name>
                </ytd-rich-item-renderer>
              </div>
            </ytd-rich-grid-renderer>
          </div>
        </ytd-browse>
      `;
    };

    renderFeedDom('All');

    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: 'ytd-rich-item-renderer',
      mountResolver: () => document.querySelector<HTMLElement>('#contents'),
      onRequestEvaluate: () => {},
    });

    const evalRem: VideoEvaluationResult = {
      videoId: 'vidRem11111',
      surface: 'feed',
      ruleSetHash: 'hnav1',
      topFilter: {
        ruleId: 'rule-remember',
        ruleName: 'Spoilers',
        ruleType: 'filter',
        score: 0.95,
        modality: 'exact_text',
      },
      topHighlighter: null,
      allMatches: [
        {
          ruleId: 'rule-remember',
          ruleName: 'Spoilers',
          ruleType: 'filter',
          score: 0.95,
          modality: 'exact_text',
        },
      ],
      inferenceMs: 1,
      fromCache: false,
      visualEvaluated: true,
    };
    const evalSess: VideoEvaluationResult = {
      videoId: 'vidSes22222',
      surface: 'feed',
      ruleSetHash: 'hnav1',
      topFilter: {
        ruleId: 'rule-session',
        ruleName: 'Politics',
        ruleType: 'filter',
        score: 0.95,
        modality: 'exact_text',
      },
      topHighlighter: null,
      allMatches: [
        {
          ruleId: 'rule-session',
          ruleName: 'Politics',
          ruleType: 'filter',
          score: 0.95,
          modality: 'exact_text',
        },
      ],
      inferenceMs: 1,
      fromCache: false,
      visualEvaluated: true,
    };

    scanner.start('hnav1', true, false);
    scanner.applyEvaluationResult(evalRem);
    scanner.applyEvaluationResult(evalSess);

    // Reveal both cards on Feed; only rule-remember is persisted into rememberedReveals
    document
      .querySelector<HTMLButtonElement>('#card-rem [data-ytai-role="mask-overlay"] button')!
      .click();
    scanner.setRememberedReveals({ 'rule-remember': { vidRem11111: Date.now() } });
    document
      .querySelector<HTMLButtonElement>('#card-sess [data-ytai-role="mask-overlay"] button')!
      .click();

    expect(document.getElementById('card-rem')!.getAttribute('data-ytai-masked')).toBeNull();
    expect(document.getElementById('card-sess')!.getAttribute('data-ytai-masked')).toBeNull();

    // 1) In-place Home filter chip switch (All -> Music): remembered stays revealed, session re-masks
    const chips = document.querySelectorAll('yt-chip-cloud-chip-renderer');
    chips[0].removeAttribute('selected');
    chips[1].setAttribute('selected', '');
    scanner.scanNow();

    expect(document.getElementById('card-rem')!.getAttribute('data-ytai-masked')).toBeNull();
    expect(document.getElementById('card-rem')!.getAttribute('data-ytai-revealed-blocked')).toBe('true');
    expect(document.getElementById('card-sess')!.getAttribute('data-ytai-masked')).toBe('true');

    // Re-reveal session card, then navigate away (Feed -> Watch -> Back to Feed)
    document
      .querySelector<HTMLButtonElement>('#card-sess [data-ytai-role="mask-overlay"] button')!
      .click();
    expect(document.getElementById('card-sess')!.getAttribute('data-ytai-masked')).toBeNull();

    scanner.stop(); // Leaving Feed for /watch
    renderFeedDom('All');
    scanner.start('hnav1', true, false); // Navigating Back to Feed (hits recentResultsByKey at 0ms!)

    expect(document.getElementById('card-rem')!.getAttribute('data-ytai-masked')).toBeNull();
    expect(document.getElementById('card-rem')!.getAttribute('data-ytai-revealed-blocked')).toBe('true');
    expect(document.getElementById('card-sess')!.getAttribute('data-ytai-masked')).toBe('true');
    scanner.stop();
  });

  it('dismisses an active Watch pause overlay and resumes playback when late setRememberedReveals sync arrives, and preserves Shorts revealed UI across DOM reel replacement', () => {
    // 1) Watch late sync dismisses visible pause overlay & resumes video
    window.history.replaceState({}, '', '/watch?v=wLateSync11');
    document.body.innerHTML = `
      <div id="movie_player"><video class="html5-main-video"></video></div>
      <ytd-watch-metadata><h1>Spoiler Late Sync</h1></ytd-watch-metadata>
    `;
    const video = document.querySelector('video')!;
    let isPaused = false;
    const playSpy = vi.fn().mockImplementation(async () => {
      isPaused = false;
    });
    const pauseSpy = vi.fn().mockImplementation(() => {
      isPaused = true;
    });
    Object.defineProperty(video, 'paused', { get: () => isPaused, configurable: true });
    Object.defineProperty(video, 'pause', { value: pauseSpy, configurable: true });
    Object.defineProperty(video, 'play', { value: playSpy, configurable: true });

    const ruleA = createNewRule({
      name: 'Spoilers',
      type: 'filter',
      keywords: ['spoiler'],
      rememberRevealed: true,
    });
    const monitor = new WatchPageMonitor({
      onWatchContext: () => {},
      onEvaluateMetadata: () => {},
      onCaptionTracks: () => {},
      onCaptionPayload: () => {},
      onCaptionCues: () => {},
      onRecheckCaptions: () => {},
      onLiveCaptionText: () => {},
      onSampleFrame: () => {},
      onRecordWatchPause: () => {},
    });
    monitor.start({ ...DEFAULT_SETTINGS, masterEnabled: true }, 'hwlate', [ruleA]);
    monitor.onMetadataEvaluationResult({
      videoId: 'wLateSync11',
      surface: 'watch',
      ruleSetHash: 'hwlate',
      topFilter: {
        ruleId: ruleA.id,
        ruleName: ruleA.name,
        ruleType: 'filter',
        score: 0.94,
        modality: 'exact_text',
      },
      topHighlighter: null,
      allMatches: [
        {
          ruleId: ruleA.id,
          ruleName: ruleA.name,
          ruleType: 'filter',
          score: 0.94,
          modality: 'exact_text',
        },
      ],
      inferenceMs: 1,
      fromCache: false,
    });
    expect(document.querySelector('#movie_player [data-ytai-role="watch-overlay"]')).not.toBeNull();
    expect(isPaused).toBe(true);

    // Late authoritative rememberedReveals sync arrives from SW init handshake -> hides overlay & resumes!
    monitor.setRememberedReveals({ [ruleA.id]: { wLateSync11: Date.now() } });
    expect(document.querySelector('#movie_player [data-ytai-role="watch-overlay"]')).toBeNull();
    expect(playSpy).toHaveBeenCalledTimes(1);
    monitor.stop();

    // 2) Shorts reel DOM replacement preserves revealed-blocked state for a remembered Short
    window.history.replaceState({}, '', '/shorts/shRepl11111');
    document.body.innerHTML = `
      <ytd-shorts>
        <ytd-reel-video-renderer id="reel-old" is-active>
          <a href="/shorts/shRepl11111"></a>
          <h2 class="title">Spoiler Short</h2>
          <video></video>
        </ytd-reel-video-renderer>
      </ytd-shorts>
    `;
    const shortsScanner = new PreloadedShortsScanner(() => {});
    shortsScanner.setRememberedReveals({ 'rule-short-rem': { shRepl11111: Date.now() } });
    shortsScanner.start('hsrepl', true, false);
    shortsScanner.applyEvaluationResult({
      videoId: 'shRepl11111',
      surface: 'shorts',
      ruleSetHash: 'hsrepl',
      topFilter: {
        ruleId: 'rule-short-rem',
        ruleName: 'Spoilers',
        ruleType: 'filter',
        score: 0.95,
        modality: 'exact_text',
      },
      topHighlighter: null,
      allMatches: [
        {
          ruleId: 'rule-short-rem',
          ruleName: 'Spoilers',
          ruleType: 'filter',
          score: 0.95,
          modality: 'exact_text',
        },
      ],
      inferenceMs: 1,
      fromCache: false,
      visualEvaluated: true,
    });
    expect(document.getElementById('reel-old')!.getAttribute('data-ytai-masked')).toBeNull();
    expect(document.getElementById('reel-old')!.getAttribute('data-ytai-revealed-blocked')).toBe('true');

    // Simulate YouTube replacing the reel DOM node with a fresh element for the same Short
    document.body.innerHTML = `
      <ytd-shorts>
        <ytd-reel-video-renderer id="reel-new" is-active>
          <a href="/shorts/shRepl11111"></a>
          <h2 class="title">Spoiler Short</h2>
          <video></video>
        </ytd-reel-video-renderer>
      </ytd-shorts>
    `;
    shortsScanner.scanNow();
    const newReel = document.getElementById('reel-new')!;
    expect(newReel.getAttribute('data-ytai-masked')).toBeNull();
    expect(newReel.getAttribute('data-ytai-revealed-blocked')).toBe('true');
    expect(newReel.querySelector('[data-ytai-role="rehide-chip"]')).not.toBeNull();
    shortsScanner.stop();
  });

  it('handles cross-tab single-video Hide via clearedEntries and avoids prematurely finalizing Stage 0 provisional results in Feed setRememberedReveals', () => {
    document.body.innerHTML = `
      <ytd-browse page-subtype="home">
        <div id="primary">
          <ytd-rich-grid-renderer>
            <div id="contents">
              <ytd-rich-item-renderer id="card-s0">
                <a id="thumbnail" href="/watch?v=vidProv1111"></a>
                <a id="video-title-link" href="/watch?v=vidProv1111" title="Spoiler Alert">Spoiler Alert</a>
                <ytd-channel-name><a href="/@chan">Chan</a></ytd-channel-name>
              </ytd-rich-item-renderer>
            </div>
          </ytd-rich-grid-renderer>
        </div>
      </ytd-browse>
    `;
    const ruleA = createNewRule({
      name: 'Spoilers',
      type: 'filter',
      keywords: ['spoiler'],
      rememberRevealed: true,
    });
    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: 'ytd-rich-item-renderer',
      mountResolver: () => document.querySelector<HTMLElement>('#contents'),
      onRequestEvaluate: () => {},
    });
    scanner.setLocalFastPathConfig([ruleA], false);
    scanner.start('hprov', true, false);

    // Stage 0 fast-path masked card provisionally before SW init delivered rememberedReveals
    const card = document.getElementById('card-s0')!;
    expect(card.getAttribute('data-ytai-masked')).toBe('true');

    // SW init delivers rememberedReveals -> unmasks immediately
    scanner.setRememberedReveals({ [ruleA.id]: { vidProv1111: Date.now() } });
    expect(card.getAttribute('data-ytai-masked')).toBeNull();
    expect(card.getAttribute('data-ytai-revealed-blocked')).toBe('true');

    // Authoritative SW evaluation arrives with an additional Pass-2 filter rule (rule-b) -> NOT blocked from applying!
    scanner.applyEvaluationResult({
      videoId: 'vidProv1111',
      surface: 'feed',
      ruleSetHash: 'hprov',
      topFilter: {
        ruleId: ruleA.id,
        ruleName: ruleA.name,
        ruleType: 'filter',
        score: 0.95,
        modality: 'exact_text',
      },
      topHighlighter: null,
      allMatches: [
        {
          ruleId: ruleA.id,
          ruleName: ruleA.name,
          ruleType: 'filter',
          score: 0.95,
          modality: 'exact_text',
        },
      ],
      inferenceMs: 2,
      fromCache: false,
      visualEvaluated: true,
    });
    expect(card.getAttribute('data-ytai-masked')).toBeNull();

    // User had revealed vidProv1111 in this tab too (adding to revealedFeedMasks),
    // then another tab clicked Hide on vidProv1111 (emitting clearedEntries while ruleA still has another video)
    scanner.setRememberedReveals(
      { [ruleA.id]: { vidOther999: Date.now() } },
      [],
      [{ ruleId: ruleA.id, videoId: 'vidProv1111' }]
    );
    expect(card.getAttribute('data-ytai-masked')).toBe('true');
    scanner.stop();
  });
});
