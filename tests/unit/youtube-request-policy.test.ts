import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  areYouTubeDnrRulesRegistered,
  configureYouTubeRequestLimiter,
  ensureYouTubeInnertubeHeaderRule,
  fetchCardCaptionsForVideo,
  fetchCardStructuredAttribution,
  fetchVideoMetadataForCard,
  fetchVideoThumbnailsAsBase64,
  fetchWatchCaptionsFallback,
  fetchYouTubeVideoBundle,
  getYouTubeRateLimitState,
  removeYouTubeDnrRules,
  resetCardCaptionCachesForTests,
  YouTubeRequestLimiter,
  YT_DNR_RULE_IDS,
} from '../../src/background/fetcher';
import { extractCardInteractionMetaFromYouTubeData } from '../../src/shared/description-utils';
import { createNewRule } from '../../src/shared/storage';
import { DEFAULT_SETTINGS } from '../../src/shared/types';

describe('YouTube Request Minimization, Cookie Hygiene, Rate Limits & DNR Policy', () => {
  beforeEach(() => {
    resetCardCaptionCachesForTests();
    configureYouTubeRequestLimiter({ lowTrafficMode: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetCardCaptionCachesForTests();
    delete (globalThis as unknown as { chrome?: unknown }).chrome;
  });

  it('keeps safe defaults: lowTrafficMode=true, pageDataOnlyMode=false, hideShortsAds=false, and leaves new-rule captions untouched', () => {
    expect(DEFAULT_SETTINGS.lowTrafficMode).toBe(true);
    expect(DEFAULT_SETTINGS.pageDataOnlyMode).toBe(false);
    expect(DEFAULT_SETTINGS.hideShortsAds).toBe(false);

    const rule = createNewRule({ name: 'Test Topic', type: 'filter', keywords: ['cooking'] });
    expect(rule.modalities.captions).toBe(true);
  });

  it('sends strictly cookieless requests (credentials: omit) on all background card lookups and never cascades into /watch when WEB /player succeeds', async () => {
    const calls: Array<{ url: string; credentials?: RequestCredentials; body: string }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const body = String(init?.body ?? '');
      calls.push({ url, credentials: init?.credentials, body });

      if (url.includes('/youtubei/v1/player')) {
        return new Response(
          JSON.stringify({
            playabilityStatus: { status: 'OK' },
            videoDetails: {
              videoId: 'noCasc00001',
              title: 'Minimal Video Title',
              author: 'Creator Channel',
              shortDescription: '',
              keywords: [],
            },
            // Omitted microformat.category + empty description used to cascade into GET /watch?v=...
            captions: {
              playerCaptionsTracklistRenderer: {
                captionTracks: [
                  {
                    baseUrl: 'https://www.youtube.com/api/timedtext?v=noCasc00001&lang=en',
                    languageCode: 'en',
                    name: { simpleText: 'English' },
                  },
                ],
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (url.includes('/youtubei/v1/next')) {
        return new Response(
          JSON.stringify({
            currentVideoEndpoint: { watchEndpoint: { videoId: 'noCasc00001' } },
            contents: {
              twoColumnWatchNextResults: {
                results: {
                  results: {
                    contents: [
                      {
                        videoPrimaryInfoRenderer: {
                          title: { runs: [{ text: 'Minimal Video Title' }] },
                        },
                      },
                    ],
                  },
                },
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      if (url.includes('/api/timedtext')) {
        return new Response(
          JSON.stringify({
            events: [{ tStartMs: 0, dDurationMs: 4000, segs: [{ utf8: 'Hello cookieless world' }] }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }

      return new Response('', { status: 404 });
    });

    // 1. Metadata lookup stops after 1 WEB /player call (no cascade into /watch HTML)
    const meta = await fetchVideoMetadataForCard('noCasc00001');
    expect(meta?.title).toBe('Minimal Video Title');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain('/youtubei/v1/player');
    expect(calls[0].credentials).toBe('omit');

    // 2. Structured attribution (/next) is strictly cookieless and never hits /search
    await fetchCardStructuredAttribution('noCasc00001', meta);
    // 3. Card captions (/api/timedtext) is strictly cookieless
    const caps = await fetchCardCaptionsForVideo('noCasc00001', meta?.captionTracks);
    expect(caps?.segments[0].text).toContain('Hello cookieless world');

    for (const c of calls) {
      expect(c.credentials).toBe('omit');
      expect(c.url).not.toContain('/youtubei/v1/search');
      expect(c.url).not.toContain('/watch?v=');
      expect(c.body).not.toContain('"clientName":"ANDROID"');
      expect(c.body).not.toContain('"clientName":"IOS"');
    }
  });

  it('never calls ANDROID/IOS mobile clients or /youtubei/v1/search during watch caption fallbacks or Sandbox bundles', async () => {
    const calls: Array<{ url: string; body: string }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const body = String(init?.body ?? '');
      calls.push({ url, body });
      let hostname = '';
      try {
        hostname = new URL(url).hostname;
      } catch {
        hostname = '';
      }
      if (hostname === 'i.ytimg.com') {
        return new Response(new Uint8Array([255, 216, 255]), {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
        });
      }
      return new Response('', { status: 404 });
    });

    await fetchWatchCaptionsFallback('noMobCap001');
    await fetchYouTubeVideoBundle('https://www.youtube.com/watch?v=noMobCap002', {
      includeCaptions: true,
    });

    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) {
      expect(c.url).not.toContain('/youtubei/v1/search');
      expect(c.body).not.toContain('"clientName":"ANDROID"');
      expect(c.body).not.toContain('"clientName":"IOS"');
    }
  });

  it('enforces single-cover thumbnail fetching in Low-Traffic mode vs 4 keyframes in Standard mode (all cookieless)', async () => {
    const thumbCalls: Array<{ url: string; credentials?: RequestCredentials }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      thumbCalls.push({ url, credentials: init?.credentials });
      // Return distinct byte payloads per URL so deduplication keeps distinct frames
      const seed = url.charCodeAt(url.length - 5) & 0xff;
      return new Response(new Uint8Array([255, 216, 255, seed]), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    });

    const single = await fetchVideoThumbnailsAsBase64(
      'https://i.ytimg.com/vi/thumbLow001/mqdefault.jpg',
      'thumbLow001',
      { singleCoverOnly: true }
    );
    expect(single).toHaveLength(1);
    expect(thumbCalls).toHaveLength(1);
    expect(thumbCalls[0].url).toContain('/mqdefault.jpg');
    expect(thumbCalls[0].credentials).toBe('omit');

    thumbCalls.length = 0;
    const multi = await fetchVideoThumbnailsAsBase64(
      'https://i.ytimg.com/vi/thumbStd002/mqdefault.jpg',
      'thumbStd002',
      { singleCoverOnly: false }
    );
    expect(multi).toHaveLength(4);
    expect(thumbCalls).toHaveLength(4);
    expect(thumbCalls.every((c) => c.credentials === 'omit')).toBe(true);
  });

  it('enforces YouTubeRequestLimiter concurrency, per-navigation tab budget, Retry-After backoff, and exponential escalation', async () => {
    let now = 1_000_000;
    const sleeps: number[] = [];
    const limiter = new YouTubeRequestLimiter({
      lowTrafficMode: true,
      nowFn: () => now,
      sleepFn: async (ms) => {
        sleeps.push(ms);
        now += ms;
      },
    });

    expect(limiter.getConfig()).toMatchObject({
      lowTrafficMode: true,
      maxConcurrent: 1,
      burst: 2,
      maxPerNavPerTab: 18,
    });

    // Concurrency cap = 1 in Low-Traffic mode
    let active = 0;
    let maxObservedActive = 0;
    await Promise.all(
      [1, 2, 3].map((i) =>
        limiter.run({ priority: 'background', tabBudgetKey: '7:1' }, async () => {
          active++;
          maxObservedActive = Math.max(maxObservedActive, active);
          await Promise.resolve();
          active--;
          return i;
        })
      )
    );
    expect(maxObservedActive).toBe(1);
    expect(sleeps.length).toBeGreaterThanOrEqual(1); // 3rd call waited for token refill after burst=2

    // Per-navigation budget cap (18 in Low-Traffic mode)
    for (let i = 0; i < 15; i++) {
      const r = await limiter.run({ priority: 'background', tabBudgetKey: '7:1' }, async () => i);
      expect(r.ok).toBe(true);
    }
    const overBudget = await limiter.run({ priority: 'background', tabBudgetKey: '7:1' }, async () => 99);
    expect(overBudget).toEqual({ ok: false, reason: 'budget_exhausted' });

    // Resetting tab budget restores eligibility
    limiter.resetTabBudget(7);
    const afterReset = await limiter.run({ priority: 'background', tabBudgetKey: '7:1' }, async () => 1);
    expect(afterReset.ok).toBe(true);

    // Immediate exponential backoff on 1st 429 (honoring Retry-After when larger than 60s)
    const d1 = limiter.recordRateLimit(429, '120');
    expect(d1).toBe(120_000);
    expect(limiter.isBackoffActive()).toBe(true);
    const blockedRes = await limiter.run({ priority: 'background' }, async () => 'nope');
    expect(blockedRes).toEqual({ ok: false, reason: 'backoff_active' });

    // Escalates on subsequent 429s: step 1 -> 180s, step 2 -> 600s
    now += 120_001;
    expect(limiter.isBackoffActive()).toBe(false);
    expect(limiter.recordRateLimit(429)).toBe(180_000);
    now += 180_001;
    expect(limiter.recordRateLimit(503)).toBe(600_000);

    // Success resets escalation back to 60s
    now += 600_001;
    limiter.recordSuccess();
    expect(limiter.recordRateLimit(429)).toBe(60_000);

    // Standard mode raises caps (2 concurrent, 30 per nav)
    limiter.configure(false);
    expect(limiter.getConfig()).toMatchObject({
      lowTrafficMode: false,
      maxConcurrent: 2,
      burst: 4,
      maxPerNavPerTab: 30,
    });
    expect(getYouTubeRateLimitState().lowTrafficMode).toBe(true);
  });

  it('registers narrowed per-endpoint DNR header rules strictly for chrome.runtime.id (zero BLOCK rules) and unregisters cleanly', async () => {
    let dynamicRules: chrome.declarativeNetRequest.Rule[] = [];
    (globalThis as unknown as { chrome: unknown }).chrome = {
      runtime: { id: 'test-onevision-ext-id' },
      declarativeNetRequest: {
        RuleActionType: { MODIFY_HEADERS: 'modifyHeaders', BLOCK: 'block' },
        HeaderOperation: { SET: 'set', REMOVE: 'remove' },
        ResourceType: { XMLHTTPREQUEST: 'xmlhttprequest', OTHER: 'other' },
        updateDynamicRules: vi.fn(
          async (opts: {
            removeRuleIds?: number[];
            addRules?: chrome.declarativeNetRequest.Rule[];
          }) => {
            const removeSet = new Set(opts.removeRuleIds ?? []);
            dynamicRules = dynamicRules.filter((r) => !removeSet.has(r.id));
            if (opts.addRules) {
              dynamicRules.push(...opts.addRules);
            }
          }
        ),
        getDynamicRules: vi.fn(async () => [...dynamicRules]),
      },
    };

    await ensureYouTubeInnertubeHeaderRule();
    expect(await areYouTubeDnrRulesRegistered()).toBe(true);
    expect(dynamicRules).toHaveLength(YT_DNR_RULE_IDS.length);

    // Repeating ensure after a simulated SW wake skips redundant updateDynamicRules writes
    await removeYouTubeDnrRules();
    expect(dynamicRules).toHaveLength(0);
    const updateSpy = (globalThis as unknown as {
      chrome: { declarativeNetRequest: { updateDynamicRules: ReturnType<typeof vi.fn> } };
    }).chrome.declarativeNetRequest.updateDynamicRules;
    updateSpy.mockClear();

    // Calling remove when already empty is a no-op
    await removeYouTubeDnrRules();
    expect(updateSpy).not.toHaveBeenCalled();

    // First register calls updateDynamicRules once; clearing headerRuleInitPromise via remove wasn't done
    await ensureYouTubeInnertubeHeaderRule();
    expect(updateSpy).toHaveBeenCalledTimes(1);

    const urlFilters = dynamicRules.map((r) => r.condition.urlFilter).sort();
    expect(urlFilters).toEqual([
      '||www.youtube.com/api/timedtext',
      '||www.youtube.com/youtubei/v1/get_transcript',
      '||www.youtube.com/youtubei/v1/next',
      '||www.youtube.com/youtubei/v1/player',
    ]);
    // No wildcard /youtubei/v1/ rule, zero BLOCK rules, all strictly scoped to our extension ID
    expect(urlFilters).not.toContain('||www.youtube.com/youtubei/v1/');
    for (const rule of dynamicRules) {
      expect(rule.action.type).toBe('modifyHeaders');
      expect(rule.condition.initiatorDomains).toEqual(['test-onevision-ext-id']);
    }

    // Unregistering cleans up all 4 rules (used when paused, unconsented, or in Page-Data-Only mode)
    await removeYouTubeDnrRules();
    expect(dynamicRules).toHaveLength(0);
    expect(await areYouTubeDnrRulesRegistered()).toBe(false);

    // Calling remove again when already unregistered does not invoke updateDynamicRules
    updateSpy.mockClear();
    await removeYouTubeDnrRules();
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('passively harvests descriptionSnippet, isLive, and isAgeRestricted from YouTube feed JSON with zero extra network calls', () => {
    const feedJson = {
      contents: {
        twoColumnSearchResultsRenderer: {
          primaryContents: {
            sectionListRenderer: {
              contents: [
                {
                  itemSectionRenderer: {
                    contents: [
                      {
                        videoRenderer: {
                          videoId: 'liveSnip001',
                          ownerText: {
                            runs: [
                              {
                                text: 'News Live',
                                navigationEndpoint: {
                                  browseEndpoint: { canonicalBaseUrl: '/@NewsLive' },
                                },
                              },
                            ],
                          },
                          detailedMetadataSnippets: [
                            {
                              snippetText: {
                                runs: [
                                  { text: 'Breaking coverage of ' },
                                  { text: '#Formula1' },
                                  { text: ' qualifying live from Monza.' },
                                ],
                              },
                            },
                          ],
                          badges: [
                            {
                              metadataBadgeRenderer: {
                                style: 'BADGE_STYLE_TYPE_LIVE_NOW',
                                label: 'LIVE',
                              },
                            },
                          ],
                        },
                      },
                      {
                        videoRenderer: {
                          videoId: 'ageRestr002',
                          descriptionSnippet: {
                            simpleText: 'Viewer discretion advised for mature themes.',
                          },
                          badges: [
                            {
                              metadataBadgeRenderer: {
                                style: 'BADGE_STYLE_TYPE_AGE_RESTRICTED',
                                label: '18+',
                              },
                            },
                          ],
                        },
                      },
                    ],
                  },
                },
              ],
            },
          },
        },
      },
    };

    const extracted = extractCardInteractionMetaFromYouTubeData(feedJson);
    const liveEntry = extracted.get('liveSnip001');
    expect(liveEntry?.channelUrl).toBe('https://www.youtube.com/@NewsLive');
    expect(liveEntry?.descriptionSnippet).toContain('#Formula1');
    expect(liveEntry?.isLive).toBe(true);
    expect(liveEntry?.isAgeRestricted).toBeUndefined();

    const ageEntry = extracted.get('ageRestr002');
    expect(ageEntry?.descriptionSnippet).toContain('Viewer discretion advised');
    expect(ageEntry?.isAgeRestricted).toBe(true);
    expect(ageEntry?.isLive).toBeUndefined();
  });
});
