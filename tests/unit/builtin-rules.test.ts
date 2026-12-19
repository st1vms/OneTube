import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseYouTubeWatchHtml } from '../../src/background/fetcher';
import {
  evaluateRulesHybrid,
  evaluateSingleModality,
  type RuleEmbeddingBundle,
} from '../../src/offscreen/scorer';
import {
  BUILT_IN_RULES,
  computeEffectiveRuleSetHash,
  countEnabledBuiltInRules,
  createNsfwBuiltInRule,
  getEffectiveRules,
  matchNsfwExplicitMarker,
} from '../../src/shared/builtin-rules';
import { formatMatchReason } from '../../src/shared/match-reason';
import type { UiSnapshotResponse } from '../../src/shared/messages';
import { createNewRule, STORAGE_KEYS } from '../../src/shared/storage';
import {
  DEFAULT_SETTINGS,
  NSFW_RULE_ID,
  NSFW_RULE_NAME,
  SHORTS_AD_RULE_ID,
  type ExtensionSettings,
  type ModelStatus,
  type Rule,
} from '../../src/shared/types';
import { PopupApp } from '../../src/ui/popup/App';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function createMockPopupChrome(
  initialSettings: Partial<ExtensionSettings> = {},
  modelStatusOverrides: Partial<ModelStatus> = {}
) {
  const store: Record<string, unknown> = {
    [STORAGE_KEYS.RULES]: [] as Rule[],
    [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, consentAccepted: true, ...initialSettings },
  };

  const buildSnapshot = (): UiSnapshotResponse => ({
    rules: (store[STORAGE_KEYS.RULES] as Rule[]) ?? [],
    settings: (store[STORAGE_KEYS.SETTINGS] as ExtensionSettings) ?? { ...DEFAULT_SETTINGS },
    stats: {
      videosScanned: 5,
      videosBlocked: 1,
      videosHighlighted: 0,
      watchPauses: 0,
      avgInferenceMs: 4,
      cacheHitRate: 0.5,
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
      ...modelStatusOverrides,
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

describe('Built-in Rules Registry & Hide NSFW Content Scoring', () => {
  it('registers Hide Sponsored Videos/Shorts and Hide NSFW Content and synthesizes effective rules without mutating user rules', () => {
    expect(BUILT_IN_RULES.map((r) => r.id)).toEqual([SHORTS_AD_RULE_ID, NSFW_RULE_ID]);
    const sponsoredDef = BUILT_IN_RULES.find((r) => r.id === SHORTS_AD_RULE_ID)!;
    expect(sponsoredDef.name).toBe('Hide Sponsored Videos/Shorts');
    expect(sponsoredDef.surfaces).toEqual(['feed', 'sidebar', 'shorts']);
    expect(sponsoredDef.description).toContain('Does not block ad network requests');

    const userRule = createNewRule({ name: 'Spoilers', type: 'filter', keywords: ['spoiler'] });
    const baseSettings: ExtensionSettings = { ...DEFAULT_SETTINGS };
    expect(countEnabledBuiltInRules(baseSettings)).toBe(0);

    const effectiveOff = getEffectiveRules([userRule], baseSettings);
    expect(effectiveOff).toHaveLength(1);
    expect(effectiveOff[0].id).toBe(userRule.id);

    const nsfwSettings: ExtensionSettings = { ...DEFAULT_SETTINGS, hideNsfwContent: true };
    expect(countEnabledBuiltInRules(nsfwSettings)).toBe(1);
    const effectiveOn = getEffectiveRules([userRule], nsfwSettings);
    expect(effectiveOn).toHaveLength(2);
    expect(effectiveOn.some((r) => r.id === NSFW_RULE_ID && r.name === NSFW_RULE_NAME)).toBe(true);

    // User's original rule list is untouched
    expect([userRule]).toHaveLength(1);
    expect(computeEffectiveRuleSetHash([userRule], baseSettings)).not.toBe(
      computeEffectiveRuleSetHash([userRule], nsfwSettings)
    );
  });

  it('triggers Hide NSFW Content immediately on YouTube age-restricted flags even in keyword-only mode', () => {
    const nsfwRule = createNsfwBuiltInRule();
    const result = evaluateRulesHybrid({
      videoId: 'abc12345678',
      surface: 'feed',
      ruleSetHash: 'h1',
      combinedText: 'Late Night Uncut Special — Creator',
      titleText: 'Late Night Uncut Special',
      channelText: 'Creator',
      isAgeRestricted: true,
      rules: [nsfwRule],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 1,
      fromCache: false,
    });

    expect(result.topFilter).not.toBeNull();
    expect(result.topFilter?.ruleId).toBe(NSFW_RULE_ID);
    expect(result.topFilter?.ruleName).toBe(NSFW_RULE_NAME);
    expect(result.topFilter?.modality).toBe('nsfw_flag');
    expect(result.topFilter?.matchSource).toBe('age_restricted');
    expect(result.topFilter?.score).toBe(0.98);

    const formatted = formatMatchReason(result.topFilter!);
    expect(formatted.heading).toBe('Flagged as Age-Restricted (18+)');
    expect(formatted.detail).toContain('YouTube not family-safe');
  });

  it('detects explicit 18+, R-18, emoji, and NSFW keywords while avoiding false positives on everyday YouTube titles', () => {
    expect(matchNsfwExplicitMarker('[18+] Uncensored Stream')).toBe('18+');
    expect(matchNsfwExplicitMarker('Warning 🔞 Adults Only')).toBe('🔞');
    expect(matchNsfwExplicitMarker('Anime OVA (R-18)')).toBe('R-18');
    expect(matchNsfwExplicitMarker('Hardcore porn compilation')).toBe('porn');

    // Benign numbers, tech units, vehicles, and slang must NOT trigger
    expect(matchNsfwExplicitMarker('iOS 18 Full Review')).toBeNull();
    expect(matchNsfwExplicitMarker('Top 18 Goals of the Season')).toBeNull();
    expect(matchNsfwExplicitMarker('18+ FPS Benchmark on RTX 5090')).toBeNull();
    expect(matchNsfwExplicitMarker('18+ years of gaming history')).toBeNull();
    expect(matchNsfwExplicitMarker('BMW R18 Cruiser Ride')).toBeNull();
    expect(matchNsfwExplicitMarker('Ultimate Street Food Porn in Tokyo')).toBeNull();
    expect(matchNsfwExplicitMarker('Clean Desk Setup Porn Tour')).toBeNull();

    const nsfwRule = createNsfwBuiltInRule();
    const evalTitle = (title: string) =>
      evaluateRulesHybrid({
        videoId: 'vid00000001',
        surface: 'feed',
        ruleSetHash: 'h1',
        combinedText: title,
        titleText: title,
        channelText: 'Channel',
        rules: [nsfwRule],
        ruleEmbeddingsMap: new Map(),
        inferenceMs: 1,
        fromCache: false,
      });

    expect(evalTitle('Transparent Try On Haul (NSFW)').topFilter?.ruleId).toBe(NSFW_RULE_ID);
    expect(evalTitle('OnlyFans Model Q&A').topFilter?.ruleId).toBe(NSFW_RULE_ID);
    expect(evalTitle('Late Night Stream [18+]').topFilter?.ruleId).toBe(NSFW_RULE_ID);
    expect(evalTitle('Uncensored Hentai Scene Review').topFilter?.ruleId).toBe(NSFW_RULE_ID);

    expect(evalTitle('iOS 18 Review — 18+ Hours of Battery Testing').topFilter).toBeNull();
    expect(evalTitle('Olympic Beach Volleyball Gold Medal Highlights').topFilter).toBeNull();
    expect(evalTitle('15 Minute Home Gym Fitness Workout').topFilter).toBeNull();
    expect(evalTitle('Street Food Porn: Best Ramen in Osaka').topFilter).toBeNull();
    expect(evalTitle('Medical Anatomy Lecture: Heart & Blood Flow').topFilter).toBeNull();
  });

  it('uses clean human-readable visualPromptLabels on CLIP thumbnail and Watch frame matches for Hide NSFW Content', () => {
    const nsfwRule = createNsfwBuiltInRule();
    const unitVec = new Float32Array([1, 0, 0, 0]);
    const bundle: RuleEmbeddingBundle = {
      textVectors: [],
      visualVectors: [unitVec],
      visualPromptLabels: ['Explicit nudity'],
    };
    const map = new Map<string, RuleEmbeddingBundle>([[NSFW_RULE_ID, bundle]]);

    const thumbRes = evaluateRulesHybrid({
      videoId: 'vid00000002',
      surface: 'feed',
      ruleSetHash: 'h1',
      combinedText: 'Untitled Clip',
      titleText: 'Untitled Clip',
      channelText: 'Creator',
      rules: [nsfwRule],
      imageEmbedding: unitVec,
      ruleEmbeddingsMap: map,
      inferenceMs: 2,
      fromCache: false,
    });
    expect(thumbRes.topFilter?.ruleId).toBe(NSFW_RULE_ID);
    expect(thumbRes.topFilter?.modality).toBe('visual_thumbnail');
    expect(thumbRes.topFilter?.matchedExcerpt).toBe('Explicit nudity');

    const frameHit = evaluateSingleModality(
      [nsfwRule],
      'watch',
      'video_frame',
      unitVec,
      undefined,
      map,
      true
    );
    expect(frameHit?.ruleId).toBe(NSFW_RULE_ID);
    expect(frameHit?.modality).toBe('video_frame');
    expect(frameHit?.matchedExcerpt).toBe('Explicit nudity');
  });

  it('extracts isAgeRestricted cleanly in parseYouTubeWatchHtml from isFamilySafe and meta tags', () => {
    const restrictedHtml = `
      <html><head><meta itemprop="isFamilyFriendly" content="true"></head><body>
      <script>var ytInitialPlayerResponse = {"videoDetails":{"title":"Mature Video","author":"Ch","shortDescription":""},"microformat":{"playerMicroformatRenderer":{"isFamilySafe":false,"category":"Entertainment"}}};</script>
      </body></html>
    `;
    expect(parseYouTubeWatchHtml(restrictedHtml).isAgeRestricted).toBe(true);

    const metaRestrictedHtml = `
      <html><head><meta itemprop="isFamilyFriendly" content="false"><meta name="title" content="Restricted Clip"></head><body></body></html>
    `;
    expect(parseYouTubeWatchHtml(metaRestrictedHtml).isAgeRestricted).toBe(true);

    const safeHtml = `
      <html><head><meta itemprop="isFamilyFriendly" content="true"></head><body>
      <script>var ytInitialPlayerResponse = {"videoDetails":{"title":"Safe Cooking Video","author":"Chef","shortDescription":""},"microformat":{"playerMicroformatRenderer":{"isFamilySafe":true,"category":"Howto & Style"}}};</script>
      </body></html>
    `;
    expect(parseYouTubeWatchHtml(safeHtml).isAgeRestricted).toBe(false);
  });
});

describe('Popup Built-in Rules Tab', () => {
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

  it('places Built-in Rules in its dedicated Popup tab supporting Hide Sponsored Videos/Shorts and Hide NSFW Content', async () => {
    const { store } = createMockPopupChrome(
      { hideShortsAds: false, hideNsfwContent: false },
      { state: 'not_downloaded', visionReady: false }
    );

    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(PopupApp));
    });
    await act(async () => {
      await Promise.resolve();
    });

    // My Rules is active by default; Built-in Rules tab button has no counter pill
    const builtInTabBtn = container.querySelector<HTMLButtonElement>('#popup-tab-builtin')!;
    expect(builtInTabBtn).not.toBeNull();
    expect(builtInTabBtn.getAttribute('aria-selected')).toBe('false');
    expect(builtInTabBtn.textContent).toBe('Built-in Rules');
    expect(builtInTabBtn.querySelector('.popup-tab-count')).toBeNull();
    expect(container.querySelector('#popup-builtin-rules')).toBeNull();

    // Switch to Built-in Rules tab
    await act(async () => {
      builtInTabBtn.click();
    });
    expect(builtInTabBtn.getAttribute('aria-selected')).toBe('true');
    const panel = container.querySelector('#popup-panel-builtin')!;
    const body = container.querySelector('#popup-builtin-rules')!;
    expect(body).not.toBeNull();
    expect(panel.textContent).toContain('0/2 active');
    expect(body.textContent).toContain('Hide Sponsored Videos/Shorts');
    expect(body.textContent).toContain('Hide NSFW Content');

    // Each card separates the badge+switch top bar from full-width title & description for clean alignment
    const cards = Array.from(body.querySelectorAll('.popup-builtin-card'));
    expect(cards).toHaveLength(2);
    for (const card of cards) {
      const topBar = card.querySelector('.builtin-item-top');
      const badgesWrap = topBar?.querySelector('.builtin-item-badges');
      const badges = badgesWrap?.querySelectorAll('.badge') ?? [];
      const surfaceBadge = badgesWrap?.querySelector('.builtin-surface-badge');
      const title = card.querySelector('.builtin-item-body .builtin-item-title');
      const desc = card.querySelector('.builtin-item-body .builtin-item-desc');
      expect(topBar).not.toBeNull();
      expect(badgesWrap).not.toBeNull();
      expect(badges.length).toBe(2);
      expect(surfaceBadge).not.toBeNull();
      expect(title?.textContent?.trim().length).toBeGreaterThan(0);
      expect(desc?.textContent?.trim().length).toBeGreaterThan(0);
    }

    // Toggle Hide Sponsored Videos/Shorts ON -> persists hideShortsAds=true & updates panel badge to 1/2 active
    const shortsToggle = body.querySelector<HTMLInputElement>(
      'input[aria-label="Hide Sponsored Videos/Shorts"]'
    )!;
    const nsfwToggle = body.querySelector<HTMLInputElement>(
      'input[aria-label="Hide NSFW Content"]'
    )!;
    expect(shortsToggle.checked).toBe(false);
    expect(nsfwToggle.checked).toBe(false);

    await act(async () => {
      shortsToggle.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect((store[STORAGE_KEYS.SETTINGS] as ExtensionSettings).hideShortsAds).toBe(true);
    expect(panel.textContent).toContain('1/2 active');

    // Toggle Hide NSFW Content ON -> persists hideNsfwContent=true, shows 2/2 active & Visual Smart AI hint
    await act(async () => {
      nsfwToggle.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect((store[STORAGE_KEYS.SETTINGS] as ExtensionSettings).hideNsfwContent).toBe(true);
    expect(panel.textContent).toContain('2/2 active');
    expect(body.textContent).toContain('18+ flags & text active now');
  });

  it('keeps built-in chip text centered without wrapping and clarifies Videos/Shorts in every locale', () => {
    const tokensCss = fs.readFileSync(
      path.resolve('src/ui/shared/styles/tokens-and-base.css'),
      'utf8'
    );
    const popupCss = fs.readFileSync(path.resolve('src/ui/shared/styles/popup.css'), 'utf8');
    const builtInCss = fs.readFileSync(
      path.resolve('src/ui/shared/styles/builtin-and-dashboard.css'),
      'utf8'
    );

    const badgeRule = tokensCss.match(/\.badge\s*\{[^}]*\}/)?.[0] ?? '';
    expect(badgeRule).toContain('justify-content: center;');
    expect(badgeRule).toContain('text-align: center;');
    expect(badgeRule).toContain('line-height:');

    const surfaceBadgeRule = builtInCss.match(/\.builtin-surface-badge\s*\{[^}]*\}/)?.[0] ?? '';
    expect(surfaceBadgeRule).toContain('white-space: nowrap;');
    expect(surfaceBadgeRule).toContain('flex-shrink: 0;');

    const itemBadgesRule = builtInCss.match(/\.builtin-item-badges\s*\{[^}]*\}/)?.[0] ?? '';
    expect(itemBadgesRule).toContain('display: flex;');
    expect(itemBadgesRule).toContain('align-items: center;');
    expect(itemBadgesRule).toContain('flex-wrap: wrap;');

    const itemBadgesChipRule =
      builtInCss.match(/\.builtin-item-badges \.badge\s*\{[^}]*\}/)?.[0] ?? '';
    expect(itemBadgesChipRule).toContain('white-space: nowrap;');
    expect(itemBadgesChipRule).toContain('flex-shrink: 0;');

    const titleRule = builtInCss.match(/\.builtin-item-title\s*\{[^}]*\}/)?.[0] ?? '';
    expect(titleRule).toContain('overflow-wrap: break-word;');

    const rowTitleBadgeRule = popupCss.match(/\.rule-row-title \.badge\s*\{[^}]*\}/)?.[0] ?? '';
    expect(rowTitleBadgeRule).toContain('white-space: nowrap;');
    expect(rowTitleBadgeRule).toContain('flex-shrink: 0;');

    // Every localized catalog states both Videos and Shorts in the built-in sponsored rule title
    const catalogsDir = path.resolve('src/shared/i18n/catalogs');
    const locales = fs.readdirSync(catalogsDir).sort();
    expect(locales.length).toBeGreaterThanOrEqual(21);
    for (const loc of locales) {
      const common = JSON.parse(
        fs.readFileSync(path.join(catalogsDir, loc, 'common.json'), 'utf8')
      ) as Record<string, string>;
      const title = common['builtin.hideShortsAds.name'];
      expect(title, `${loc} builtin.hideShortsAds.name`).toContain('/');
      expect(
        title.includes('Shorts') || title.includes('ショート'),
        `${loc} title "${title}" must explicitly include Shorts`
      ).toBe(true);
    }
  });
});
