import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  fetchCardCaptionsForVideo,
  fetchVideoMetadataForCard,
  isCardTimedtextCooldownActive,
  resetCardCaptionCachesForTests,
} from '../../src/background/fetcher';
import {
  buildCardCaptionSegments,
  computeCaptionSegmentsHash,
  selectCaptionSemanticChunks,
} from '../../src/offscreen/caption-parser';
import {
  calibrateTextWithContext,
  evaluateRulesHybrid,
  l2Normalize,
  scaleCardCaptionMatchScore,
} from '../../src/offscreen/scorer';
import { createNewRule } from '../../src/shared/storage';
import { NSFW_RULE_ID, NSFW_RULE_NAME } from '../../src/shared/types';

describe('Card-Level Captions & Transcript Scoring (Hide & Highlight)', () => {
  it('segments transcripts into non-overlapping ~25s buckets, strips stage cues, and caps semantic chunks at 6', () => {
    const cues = [
      { startSec: 0, endSec: 4, text: '[Music]' },
      { startSec: 2, endSec: 6, text: 'Welcome back to our woodworking workshop' },
      { startSec: 12, endSec: 16, text: 'Today we build a walnut table' },
      { startSec: 26, endSec: 30, text: '[Applause] Next let us cut the dovetail joints' },
      { startSec: 55, endSec: 60, text: 'Apply oil finish to the walnut wood' },
    ];
    const segments = buildCardCaptionSegments(cues, 25, 90);
    expect(segments).toHaveLength(3);
    expect(segments[0].startSec).toBe(2);
    expect(segments[0].text).not.toContain('[Music]');
    expect(segments[0].text).toContain('woodworking workshop');
    expect(segments[1].text).not.toContain('[Applause]');
    expect(segments[1].text).toContain('dovetail joints');

    // Long transcript (> 120 buckets) is subsampled cleanly to <= 90 segments & <= 6 semantic chunks with intro preserved
    const longCues = Array.from({ length: 120 }, (_, i) => ({
      startSec: i * 30,
      endSec: i * 30 + 10,
      text: `Segment number ${i} discussing engineering topic details`,
    }));
    const cappedSegs = buildCardCaptionSegments(longCues, 25, 90);
    expect(cappedSegs.length).toBeLessThanOrEqual(90);
    expect(cappedSegs[0].text).toContain('Segment number 0');

    const chunks = selectCaptionSemanticChunks(cappedSegs, 6, 420);
    expect(chunks).toHaveLength(6);
    expect(chunks[0].text).toContain('Segment number 0');
    expect(chunks[5].text).toContain('Segment number 119');
    expect(computeCaptionSegmentsHash(chunks)).toMatch(/^6:[0-9a-f]{8}$/);
  });

  it('uses sustained-topic weighting for both Hide and Highlight card rules while blocking isolated passing mentions on Balanced/Strict', () => {
    const hlBalanced = createNewRule({
      name: 'Woodworking',
      type: 'highlighter',
      keywords: ['woodworking'],
      threshold: 0.7,
    });
    const hlStrict = createNewRule({
      name: 'Woodworking Strict',
      type: 'highlighter',
      keywords: ['woodworking'],
      threshold: 0.85,
    });
    const hlBroad = createNewRule({
      name: 'Woodworking Broad',
      type: 'highlighter',
      keywords: ['woodworking'],
      threshold: 0.52,
    });
    const hideBalanced = createNewRule({
      name: 'Hide Spoilers',
      type: 'filter',
      keywords: ['spoiler'],
      threshold: 0.7,
    });

    // 1. Clickbait title with 3+ spoken caption segments -> Highlights cleanly on Balanced AND Strict!
    const sustainedSegments = [
      { startSec: 0, text: 'Today we start an ambitious woodworking project in the garage.' },
      { startSec: 25, text: 'Selecting dry walnut lumber is essential for clean woodworking.' },
      { startSec: 50, text: 'Let us check our chisel sharpness and clamp setup.' },
      { startSec: 75, text: 'This woodworking technique prevents cracking over winter.' },
      { startSec: 100, text: 'Thanks for watching and see you next week.' },
    ];
    const sustainedEval = evaluateRulesHybrid({
      videoId: 'clickbait01',
      surface: 'feed',
      ruleSetHash: 'h-cap-1',
      combinedText: 'I tried this for 30 days and could not believe the result — Maker Lab',
      titleText: 'I tried this for 30 days and could not believe the result',
      channelText: 'Maker Lab',
      captionSegments: sustainedSegments,
      rules: [hlBalanced, hlStrict],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 1,
      fromCache: false,
    });
    expect(sustainedEval.topHighlighter).not.toBeNull();
    expect(sustainedEval.topHighlighter?.matchSource).toBe('caption');
    expect(sustainedEval.topHighlighter?.matchDetail).toBe('3 caption segments');
    expect(sustainedEval.allMatches).toHaveLength(2);
    expect(sustainedEval.topHighlighter!.score).toBeGreaterThanOrEqual(0.85);

    // 2. Single isolated passing mention in an 8-segment unrelated video -> does NOT trigger Balanced/Strict,
    //    only passes Broad (52%) unless corroborated!
    const passingMentionSegments = Array.from({ length: 8 }, (_, i) => ({
      startSec: i * 25,
      text:
        i === 3
          ? 'By the way my cousin got into woodworking last summer anyway back to the race.'
          : 'Formula One tire strategy and aerodynamics breakdown for Monaco qualifying.',
    }));
    const isolatedEval = evaluateRulesHybrid({
      videoId: 'passing0001',
      surface: 'feed',
      ruleSetHash: 'h-cap-2',
      combinedText: 'Monaco Qualifying Strategy Breakdown — Motorsport Daily',
      titleText: 'Monaco Qualifying Strategy Breakdown',
      channelText: 'Motorsport Daily',
      captionSegments: passingMentionSegments,
      rules: [hlBalanced, hlStrict, hlBroad],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 1,
      fromCache: false,
    });
    expect(isolatedEval.allMatches.map((m) => m.ruleId)).toEqual([hlBroad.id]);
    expect(isolatedEval.topHighlighter!.score).toBeLessThan(0.65);

    // 3. Same 1 isolated mention in a short video / Short (2 segments) clears Balanced (70%)!
    const shortSegments = [
      { startSec: 0, text: 'Huge spoiler for the finale right here.' },
      { startSec: 25, text: 'Let me know what you thought in the comments.' },
    ];
    const shortEval = evaluateRulesHybrid({
      videoId: 'shortCap001',
      surface: 'shorts',
      ruleSetHash: 'h-cap-3',
      combinedText: 'Wait until the end! — ClipChannel',
      titleText: 'Wait until the end!',
      channelText: 'ClipChannel',
      captionSegments: shortSegments,
      rules: [hideBalanced],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 1,
      fromCache: false,
    });
    expect(shortEval.topFilter?.ruleId).toBe(hideBalanced.id);
    expect(shortEval.topFilter?.matchSource).toBe('caption');
    expect(shortEval.topFilter!.score).toBeGreaterThanOrEqual(0.7);

    // 4. Built-in Hide NSFW Content keeps high recall on explicit 18+ caption markers even in 1 segment
    const nsfwRule = createNewRule({
      name: NSFW_RULE_NAME,
      type: 'filter',
      keywords: ['nsfw', 'pornography'],
      threshold: 0.72,
    });
    nsfwRule.id = NSFW_RULE_ID;
    const nsfwEval = evaluateRulesHybrid({
      videoId: 'nsfwCap0001',
      surface: 'feed',
      ruleSetHash: 'h-cap-4',
      combinedText: 'Late night stream highlights — Streamer',
      titleText: 'Late night stream highlights',
      channelText: 'Streamer',
      captionSegments: [
        ...Array.from({ length: 5 }, (_, i) => ({ startSec: i * 25, text: 'Just chatting with everyone tonight.' })),
        { startSec: 150, text: 'Warning this clip is strictly [18+] explicit content.' },
      ],
      rules: [nsfwRule],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 1,
      fromCache: false,
    });
    expect(nsfwEval.topFilter?.ruleId).toBe(NSFW_RULE_ID);
    expect(nsfwEval.topFilter!.score).toBeGreaterThanOrEqual(0.92);

    // 5. Generic "music" rule does NOT false-positive on a casual spoken "music" mention in a non-music vlog
    const musicHighlight = createNewRule({
      name: 'Music',
      type: 'highlighter',
      keywords: ['music'],
      threshold: 0.7,
    });
    const vlogEval = evaluateRulesHybrid({
      videoId: 'vlogMus0001',
      surface: 'feed',
      ruleSetHash: 'h-cap-5',
      combinedText: 'My Morning Routine Vlog — Daily Life',
      titleText: 'My Morning Routine Vlog',
      channelText: 'Daily Life',
      category: 'People & Blogs',
      captionSegments: [
        { startSec: 0, text: 'Good morning everyone time to make some coffee.' },
        { startSec: 25, text: 'I like putting on quiet music while answering emails.' },
        { startSec: 50, text: 'Now heading out for groceries and gym.' },
        { startSec: 75, text: 'Cooking pasta for lunch today.' },
      ],
      rules: [musicHighlight],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 1,
      fromCache: false,
    });
    expect(vlogEval.topHighlighter).toBeNull();

    // Direct sanity check on scaleCardCaptionMatchScore helper
    expect(scaleCardCaptionMatchScore(0.98, 10, 1, null)).toBeLessThan(0.65);
    expect(scaleCardCaptionMatchScore(0.98, 10, 1, 0.45)).toBeGreaterThanOrEqual(0.8);
    expect(scaleCardCaptionMatchScore(0.98, 10, 3, null)).toBeGreaterThanOrEqual(0.9);
  });

  it('scores semantic caption embeddings with caption_semantic matchSource and respects multi-chunk support', () => {
    const hlRule = createNewRule({
      name: 'Cooking',
      type: 'highlighter',
      keywords: ['cooking'],
      threshold: 0.7,
    });
    const cookingVec = l2Normalize(new Float32Array([1, 0, 0, 0]));
    const neutralVec = l2Normalize(new Float32Array([0, 1, 0, 0]));
    const ruleMap = new Map([
      [hlRule.id, { textVectors: [cookingVec], visualVectors: [] }],
    ]);

    // 2+ supporting chunks out of 4 -> clears Balanced (70%) with caption_semantic
    const multiChunk = evaluateRulesHybrid({
      videoId: 'semCap00001',
      surface: 'feed',
      ruleSetHash: 'h-sem-cap-1',
      combinedText: 'Weekend Project — Creator',
      titleText: 'Weekend Project',
      channelText: 'Creator',
      captionEmbeddings: [cookingVec, neutralVec, cookingVec, neutralVec],
      rules: [hlRule],
      textEmbedding: neutralVec,
      ruleEmbeddingsMap: ruleMap,
      inferenceMs: 2,
      fromCache: false,
    });
    expect(multiChunk.topHighlighter?.matchSource).toBe('caption_semantic');
    expect(multiChunk.topHighlighter?.matchDetail).toBe('2 caption sections');
    expect(multiChunk.topHighlighter!.score).toBeGreaterThanOrEqual(0.75);

    // 1 isolated chunk out of 4 with unrelated title -> dampened below Balanced (70%)
    const singleChunk = evaluateRulesHybrid({
      videoId: 'semCap00002',
      surface: 'feed',
      ruleSetHash: 'h-sem-cap-2',
      combinedText: 'Weekend Project — Creator',
      titleText: 'Weekend Project',
      channelText: 'Creator',
      captionEmbeddings: [neutralVec, cookingVec, neutralVec, neutralVec],
      rules: [hlRule],
      textEmbedding: neutralVec,
      ruleEmbeddingsMap: ruleMap,
      inferenceMs: 2,
      fromCache: false,
    });
    expect(singleChunk.topHighlighter).toBeNull();
  });

  it('extracts captionTracks for free in fetchVideoMetadataForCard and enforces timedtext cooldown & caching in fetchCardCaptionsForVideo', async () => {
    resetCardCaptionCachesForTests();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/youtubei/v1/player')) {
        return new Response(
          JSON.stringify({
            videoDetails: {
              title: 'Hidden Topic Video',
              author: 'Creator',
              shortDescription: 'Short video description.',
              keywords: ['vlog'],
            },
            microformat: {
              playerMicroformatRenderer: { category: 'Education' },
            },
            captions: {
              playerCaptionsTracklistRenderer: {
                captionTracks: [
                  {
                    baseUrl: 'https://www.youtube.com/api/timedtext?v=capMeta0001&lang=en&sig=secret',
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
      if (url.includes('/api/timedtext?v=capMeta0001')) {
        return new Response(
          JSON.stringify({
            events: [
              { tStartMs: 0, dDurationMs: 3000, segs: [{ utf8: 'Woodworking joinery guide' }] },
              { tStartMs: 30000, dDurationMs: 3000, segs: [{ utf8: 'More woodworking tips' }] },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/api/timedtext?v=rateLimit')) {
        return new Response('Too Many Requests', { status: 429 });
      }
      return new Response('', { status: 404 });
    });
    const prevFetch = globalThis.fetch;
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    try {
      // 1. fetchVideoMetadataForCard extracts captionTracks from /player with zero extra requests
      const meta = await fetchVideoMetadataForCard('capMeta0001');
      expect(meta).not.toBeNull();
      expect(meta?.captionTracks).toHaveLength(1);
      expect(meta?.captionTracks?.[0].languageCode).toBe('en');

      // 2. fetchCardCaptionsForVideo fetches top-1 track once, parses segments, and caches in RAM
      const cap1 = await fetchCardCaptionsForVideo('capMeta0001', meta?.captionTracks);
      expect(cap1?.segments).toHaveLength(2);
      expect(cap1?.segments[0].text).toContain('Woodworking joinery guide');
      const callsAfterFirst = fetchMock.mock.calls.length;
      const cap2 = await fetchCardCaptionsForVideo('capMeta0001', meta?.captionTracks);
      expect(cap2?.segments).toHaveLength(2);
      expect(fetchMock.mock.calls.length).toBe(callsAfterFirst); // 100% RAM cache hit

      // 3. First HTTP 429 immediately triggers backoff & cooldown circuit breaker (zero extra retries)
      expect(isCardTimedtextCooldownActive()).toBe(false);
      await fetchCardCaptionsForVideo('rateLimit01', [
        { baseUrl: 'https://www.youtube.com/api/timedtext?v=rateLimit01&lang=en', languageCode: 'en', name: 'English' },
      ]);
      expect(isCardTimedtextCooldownActive()).toBe(true);

      // While cooldown is active, subsequent card caption requests make zero network calls
      const callsBeforeCooldownSkip = fetchMock.mock.calls.length;
      const skipped = await fetchCardCaptionsForVideo('rateLimit02', [
        { baseUrl: 'https://www.youtube.com/api/timedtext?v=rateLimit02&lang=en', languageCode: 'en', name: 'English' },
      ]);
      expect(skipped).toBeNull();
      expect(fetchMock.mock.calls.length).toBe(callsBeforeCooldownSkip);
    } finally {
      globalThis.fetch = prevFetch;
      resetCardCaptionCachesForTests();
    }
  });

  it('suppresses generic streaming and brand channel false positives while preserving genuine topical channels', () => {
    // 1. Short brand / streaming channels with sub-0.26 competing topics and moderate hubness
    //    (e.g. "paramount plus" -> "tech"/"food", "Max" -> "food"/"tech", "Red Bull" -> "food")
    //    must stay well below Broad (52%) and Balanced (70%).
    expect(
      calibrateTextWithContext(
        0.254,
        {
          uiMax: 0.45,
          hubBaseline: 0.201,
          homeTopicSim: 0.145,
          topicSiblingMax: 0.241,
          topicSiblingSecond: 0.229,
          geoSiblingMax: null,
          geoSiblingSecond: null,
        },
        'channel'
      )
    ).toBeLessThan(0.25); // "Max" -> "food" (~14%)

    expect(
      calibrateTextWithContext(
        0.287,
        {
          uiMax: 0.5,
          hubBaseline: 0.182,
          homeTopicSim: 0.168,
          topicSiblingMax: 0.241,
          topicSiblingSecond: 0.221,
          geoSiblingMax: null,
          geoSiblingSecond: null,
        },
        'channel'
      )
    ).toBeLessThan(0.3); // "paramount plus" -> "tech" (~20%)

    expect(
      calibrateTextWithContext(
        0.233,
        {
          uiMax: 0.42,
          hubBaseline: 0.113,
          homeTopicSim: 0.152,
          topicSiblingMax: 0.224,
          topicSiblingSecond: 0.195,
          geoSiblingMax: null,
          geoSiblingSecond: null,
        },
        'channel'
      )
    ).toBeLessThan(0.3); // "Red Bull" -> "food" (~20%)

    // 2. Niche non-home-topic keywords (homeTopicSim: null) on multi-topic channels ("TLC", "Netflix", "Showtime")
    //    still compete against the channel's winning topic anchor + hubness baseline.
    expect(
      calibrateTextWithContext(
        0.255,
        {
          uiMax: 0.45,
          hubBaseline: 0.201,
          homeTopicSim: null,
          topicSiblingMax: 0.261,
          topicSiblingSecond: 0.249,
          geoSiblingMax: null,
          geoSiblingSecond: null,
        },
        'channel'
      )
    ).toBeLessThan(0.45); // "Netflix" -> "minecraft" (~38%)

    // 3. Genuine topical channels ("Food Network" -> "food", "Bon Appétit" -> "food",
    //    "IGN" -> "gaming", "Chess.com" -> "chess") clear Balanced (>= 70%) cleanly.
    expect(
      calibrateTextWithContext(
        0.309,
        {
          uiMax: 0.4,
          hubBaseline: 0.112,
          homeTopicSim: 0.284,
          topicSiblingMax: 0.147,
          topicSiblingSecond: 0.14,
          geoSiblingMax: null,
          geoSiblingSecond: null,
        },
        'channel'
      )
    ).toBeGreaterThanOrEqual(0.84); // "Food Network" -> "food" (~85%)

    expect(
      calibrateTextWithContext(
        0.275,
        {
          uiMax: 0.38,
          hubBaseline: 0.088,
          homeTopicSim: 0.287,
          topicSiblingMax: 0.121,
          topicSiblingSecond: 0.11,
          geoSiblingMax: null,
          geoSiblingSecond: null,
        },
        'channel'
      )
    ).toBeGreaterThanOrEqual(0.75); // "Bon Appétit" -> "food" (~77%)

    expect(
      calibrateTextWithContext(
        0.409,
        {
          uiMax: 0.45,
          hubBaseline: 0.196,
          homeTopicSim: 0.331,
          topicSiblingMax: 0.271,
          topicSiblingSecond: 0.24,
          geoSiblingMax: null,
          geoSiblingSecond: null,
        },
        'channel'
      )
    ).toBeGreaterThanOrEqual(0.75); // "IGN" -> "gaming" (~78%)

    expect(
      calibrateTextWithContext(
        0.391,
        {
          uiMax: 0.42,
          hubBaseline: 0.117,
          homeTopicSim: null,
          topicSiblingMax: 0.207,
          topicSiblingSecond: 0.18,
          geoSiblingMax: null,
          geoSiblingSecond: null,
        },
        'channel'
      )
    ).toBeGreaterThanOrEqual(0.88); // "Chess.com" -> "chess" (~92%)
  });
});
