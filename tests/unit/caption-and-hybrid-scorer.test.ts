import { describe, expect, it } from 'vitest';
import {
  extractJsonObjectAfterMarker,
  extractVideoIdFromInput,
  parseYouTubeWatchHtml,
} from '../../src/background/fetcher';
import {
  buildCaptionWindows,
  buildWatchSemanticCaptionWindows,
  parseCaptions,
  parseJson3Captions,
  parseXmlCaptions,
} from '../../src/offscreen/caption-parser';
import {
  calibrateCosineToConfidence,
  calibrateTextWithAnchors,
  calibrateTextWithContext,
  calibrateVisualWithAnchors,
  calibrateVisualWithCompetingDomains,
  evaluateRulesHybrid,
  evaluateSingleModality,
  l2Normalize,
} from '../../src/offscreen/scorer';
import { isClipCompatibleKeyword } from '../../src/offscreen/model-loader';
import { createNewRule } from '../../src/shared/storage';
import { NSFW_RULE_ID, NSFW_RULE_NAME } from '../../src/shared/types';

describe('Caption Parser & Windowing', () => {
  it('parses YouTube json3 timedtext payloads', () => {
    const payload = JSON.stringify({
      events: [
        { tStartMs: 1000, dDurationMs: 2500, segs: [{ utf8: 'Hello ' }, { utf8: 'world' }] },
        { tStartMs: 4000, dDurationMs: 3000, segs: [{ utf8: 'Big spoiler alert here' }] },
      ],
    });
    const cues = parseJson3Captions(payload);
    expect(cues).toHaveLength(2);
    expect(cues[0]).toEqual({ startSec: 1, endSec: 3.5, text: 'Hello world' });
    expect(cues[1].text).toBe('Big spoiler alert here');
  });

  it('parses XML timedtext payloads and decodes entities', () => {
    const xml = `<transcript><text start="2.5" dur="3.0">Rock &amp; Roll&#39;s best</text></transcript>`;
    const cues = parseXmlCaptions(xml);
    expect(cues).toHaveLength(1);
    expect(cues[0].text).toBe("Rock & Roll's best");
    expect(cues[0].startSec).toBe(2.5);
    expect(cues[0].endSec).toBe(5.5);
  });

  it('parses modern YouTube timedtext format="3" XML with <p t d> and <s> segments', () => {
    const xml = `<?xml version="1.0" encoding="utf-8" ?><timedtext format="3"><head></head><body><p t="120" d="4560"><s>Today</s><s t="240"> we</s><s t="480"> grill</s><s t="700"> wagyu</s><s t="950"> beef &amp; burgers</s></p><p t="5000" d="2500"><s>It&#39;s</s><s t="300"> amazing</s></p><p t="8000" d="1000"></p></body></timedtext>`;
    const cues = parseCaptions(xml, 'xml');
    expect(cues).toHaveLength(2);
    expect(cues[0].startSec).toBeCloseTo(0.12, 3);
    expect(cues[0].endSec).toBeCloseTo(4.68, 3);
    expect(cues[0].text).toBe('Today we grill wagyu beef & burgers');
    expect(cues[1].startSec).toBe(5);
    expect(cues[1].endSec).toBe(7.5);
    expect(cues[1].text).toBe("It's amazing");
  });

  it('merges adjacent cues into overlapping sliding windows', () => {
    const cues = parseCaptions(
      JSON.stringify({
        events: [
          { tStartMs: 0, dDurationMs: 3000, segs: [{ utf8: 'First part' }] },
          { tStartMs: 3000, dDurationMs: 3000, segs: [{ utf8: 'Second part' }] },
          { tStartMs: 10000, dDurationMs: 3000, segs: [{ utf8: 'Later part' }] },
        ],
      }),
      'json3'
    );
    const windows = buildCaptionWindows(cues, 8, 4);
    expect(windows.length).toBeGreaterThanOrEqual(2);
    expect(windows[0].text).toContain('First part Second part');
  });

  it('builds compact non-overlapping 16s semantic Watch caption windows with dedup and word-boundary trim', () => {
    const cues = Array.from({ length: 40 }, (_, i) => ({
      startSec: i * 2,
      endSec: i * 2 + 2,
      text:
        i === 1
          ? '[Music]'
          : i === 2 || i === 3
            ? 'repeated spoken phrase'
            : `segment ${i} talking about artificial intelligence research and workflows`,
    }));

    const detWindows = buildCaptionWindows(cues, 8, 4);
    const semWindows = buildWatchSemanticCaptionWindows(cues, 16, 120);

    expect(semWindows.length).toBeLessThanOrEqual(Math.ceil(detWindows.length / 3));
    expect(semWindows.length).toBe(5);
    expect(semWindows[0].text).not.toContain('[Music]');
    // Consecutive identical cues inside the same 16s bucket are collapsed once
    expect(semWindows[0].text.match(/repeated spoken phrase/g)?.length).toBe(1);
    for (const w of semWindows) {
      expect(w.text.length).toBeLessThanOrEqual(120);
      expect(w.endSec).toBeGreaterThan(w.startSec);
    }
  });
});

describe('Hybrid Multimodal Scorer', () => {
  it('calibrates EmbeddingGemma text-text and SigLIP 2 image-text cosines cleanly across thresholds', () => {
    // EmbeddingGemma text-text: hard negatives (<= 0.15) stay below 35%, genuine concepts (0.26..0.30) pass Balanced (68%),
    // direct synonyms (0.38) pass Strict (90%), and scores cap at 95% so >=96% requires exact match
    expect(calibrateCosineToConfidence(0.1, 'text_text')).toBeLessThan(0.25);
    expect(calibrateCosineToConfidence(0.15, 'text_text')).toBeLessThan(0.35);
    expect(calibrateCosineToConfidence(0.26, 'text_text')).toBeGreaterThanOrEqual(0.68);
    expect(calibrateCosineToConfidence(0.3, 'text_text')).toBeGreaterThanOrEqual(0.78);
    expect(calibrateCosineToConfidence(0.38, 'text_text')).toBeGreaterThanOrEqual(0.9);
    expect(calibrateCosineToConfidence(0.99, 'text_text')).toBeLessThanOrEqual(0.95);

    // SigLIP 2 contrastive anchor calibration: high raw cosine on a blank/neutral frame (raw=0.095, anchorMean=0.092)
    // is crushed down below 30%, while a real match (raw=0.115, anchorMean=0.065)
    // clears Balanced (>=75%) cleanly and a direct strong match (raw=0.135, anchorMean=0.065) clears Strict (>=88%)!
    expect(calibrateVisualWithAnchors(0.095, 0.092)).toBeLessThan(0.3);
    expect(calibrateVisualWithAnchors(0.085, 0.09)).toBeLessThan(0.2);
    expect(calibrateVisualWithAnchors(0.115, 0.065)).toBeGreaterThanOrEqual(0.75);
    expect(calibrateVisualWithAnchors(0.135, 0.065)).toBeGreaterThanOrEqual(0.88);

    // Generic-UI max noise anchor guard crushes "Il mio mix" (anchorMax=1.0) and "Guarda" (anchorMax=1.0)
    // while leaving real channels like "SAMAA TV" and real food titles unpenalized!
    expect(calibrateTextWithAnchors(0.28, 1.0)).toBeLessThan(0.05);
    expect(calibrateTextWithAnchors(0.35, 1.0)).toBeLessThan(0.05);
    expect(calibrateTextWithAnchors(0.26, 0.82)).toBeLessThan(0.05);
    expect(calibrateTextWithAnchors(0.26, 0.55)).toBeGreaterThanOrEqual(0.65);
    expect(calibrateTextWithAnchors(0.3, 0.48)).toBeGreaterThanOrEqual(0.75);

    // Competing-domain visual zero-shot calibration (SigLIP 2 Base-16-224):
    expect(calibrateVisualWithCompetingDomains(0.105, 0.06)).toBeGreaterThanOrEqual(0.8);
    expect(calibrateVisualWithCompetingDomains(0.132, 0.064)).toBeGreaterThanOrEqual(0.88);
    expect(calibrateVisualWithCompetingDomains(0.1, 0.06)).toBeGreaterThanOrEqual(0.72);
    expect(calibrateVisualWithCompetingDomains(0.092, 0.055)).toBeGreaterThanOrEqual(0.68);
    expect(calibrateVisualWithCompetingDomains(0.078, 0.077)).toBeLessThan(0.3);
    expect(calibrateVisualWithCompetingDomains(0.05, 0.09)).toBeLessThan(0.1);
    expect(calibrateVisualWithCompetingDomains(0.085, 0.075)).toBeLessThan(0.4);
  });

  it('strictly respects rule.threshold and never lets two below-threshold scores bypass it', () => {
    const strictRule = createNewRule({
      name: 'Food',
      type: 'filter',
      keywords: ['food'],
      threshold: 0.75,
    });
    const textKw = l2Normalize(new Float32Array([1, 0]));
    const visKw = l2Normalize(new Float32Array([1, 0]));
    // Text cosine 0.22 (~56%, below 75%), image cosine 0.092 (~55%, below 75%)
    const textVec = l2Normalize(new Float32Array([0.22, 0.975]));
    const imageVec = l2Normalize(new Float32Array([0.092, 0.9958]));

    const res = evaluateRulesHybrid({
      videoId: 'belowThresh1',
      surface: 'feed',
      ruleSetHash: 'h',
      combinedText: 'Random Unrelated Video Title',
      rules: [strictRule],
      textEmbedding: textVec,
      imageEmbedding: imageVec,
      ruleEmbeddingsMap: new Map([
        [strictRule.id, { textVectors: [textKw], visualVectors: [visKw] }],
      ]),
      inferenceMs: 5,
      fromCache: false,
    });

    // Neither modality reached 75% -> MUST NOT trigger!
    expect(res.topFilter).toBeNull();
    expect(res.allMatches).toHaveLength(0);

    // Once text reaches >= 75% (cosine 0.32 -> ~85%), it triggers AND gets a small ranking boost from visual agreement
    const strongTextVec = l2Normalize(new Float32Array([0.32, 0.947]));
    const matchedRes = evaluateRulesHybrid({
      videoId: 'aboveThresh1',
      surface: 'feed',
      ruleSetHash: 'h',
      combinedText: 'Homemade Neapolitan Pizza',
      rules: [strictRule],
      textEmbedding: strongTextVec,
      imageEmbedding: imageVec,
      ruleEmbeddingsMap: new Map([
        [strictRule.id, { textVectors: [textKw], visualVectors: [visKw] }],
      ]),
      inferenceMs: 5,
      fromCache: false,
    });
    expect(matchedRes.topFilter?.ruleId).toBe(strictRule.id);
    expect(matchedRes.topFilter!.score).toBeGreaterThanOrEqual(0.75);
  });

  it('rejects visual false positives when contrastive neutral anchors score similarly to the keyword', () => {
    const aiFilter = createNewRule({
      name: 'AI',
      type: 'filter',
      keywords: ['AI'],
      threshold: 0.65,
    });
    const kwVec = l2Normalize(new Float32Array([1, 0, 0]));
    const anchorVec = l2Normalize(new Float32Array([0.99, 0.14, 0]));
    // Dark/abstract frame with raw cosine 0.25 to keyword AND ~0.249 to neutral anchor -> margin ~0.001!
    const darkFrameVec = l2Normalize(new Float32Array([0.25, 0.01, 0.968]));

    const res = evaluateSingleModality(
      [aiFilter],
      'watch',
      'video_frame',
      darkFrameVec,
      undefined,
      new Map([[aiFilter.id, { textVectors: [kwVec], visualVectors: [kwVec] }]]),
      true,
      [anchorVec]
    );
    expect(res).toBeNull();
  });

  it('combines deterministic, semantic text, and visual thumbnail matches cleanly', () => {
    const filterRule = createNewRule({
      name: 'Spiders',
      type: 'filter',
      keywords: ['spider'],
      threshold: 0.7,
    });
    const boostA = createNewRule({
      name: 'Nature Low',
      type: 'highlighter',
      keywords: ['wildlife'],
      threshold: 0.6,
      glowColor: '#22c55e',
    });
    const boostB = createNewRule({
      name: 'Documentary High',
      type: 'highlighter',
      keywords: ['documentary'],
      threshold: 0.6,
      glowColor: '#a855f7',
    });

    const spiderVec = l2Normalize(new Float32Array([1, 0, 0, 0]));
    const natureVec = l2Normalize(new Float32Array([0, 1, 0, 0]));
    const docVec = l2Normalize(new Float32Array([0, 0, 1, 0]));

    const ruleMap = new Map([
      [filterRule.id, { textVectors: [spiderVec], visualVectors: [spiderVec] }],
      [boostA.id, { textVectors: [natureVec], visualVectors: [natureVec] }],
      [boostB.id, { textVectors: [docVec], visualVectors: [docVec] }],
    ]);

    // Image matches spider visually (CLIP ViT-B/16 cosine ~0.29 -> calibrated ~0.85), orthogonal to nature/doc
    const imageVec = l2Normalize(new Float32Array([0.29, 0, 0, 0.957]));
    // Text matches nature semantically (MiniLM cosine ~0.40 -> calibrated ~0.69), while "documentary" is exact 0.98
    const textVec = l2Normalize(new Float32Array([0, 0.4, 0.916, 0]));

    const result = evaluateRulesHybrid({
      videoId: 'abc12345678',
      surface: 'feed',
      ruleSetHash: 'hash1',
      combinedText: 'Amazing Forest Documentary in 4K',
      rules: [filterRule, boostA, boostB],
      textEmbedding: textVec,
      imageEmbedding: imageVec,
      ruleEmbeddingsMap: ruleMap,
      inferenceMs: 12,
      fromCache: false,
    });

    expect(result.topFilter?.ruleId).toBe(filterRule.id);
    expect(result.topFilter?.modality).toBe('visual_thumbnail');
    expect(result.topHighlighter?.ruleId).toBe(boostB.id);
    expect(result.topHighlighter?.glowColor).toBe('#a855f7');
  });

  it('matches via semantic channelEmbedding even when the video title is unrelated', () => {
    const newsRule = createNewRule({
      name: 'News',
      type: 'filter',
      keywords: ['news'],
      threshold: 0.65,
    });
    const newsKw = l2Normalize(new Float32Array([1, 0]));
    const unrelatedTitleVec = l2Normalize(new Float32Array([0.1, 0.995]));
    const newsChannelVec = l2Normalize(new Float32Array([0.62, 0.785]));

    const res = evaluateRulesHybrid({
      videoId: 'Tz6GsQJdlHU',
      surface: 'feed',
      ruleSetHash: 'h',
      combinedText: 'Live Ceremony — CNN',
      rules: [newsRule],
      textEmbedding: unrelatedTitleVec,
      channelEmbedding: newsChannelVec,
      ruleEmbeddingsMap: new Map([[newsRule.id, { textVectors: [newsKw], visualVectors: [] }]]),
      inferenceMs: 3,
      fromCache: false,
    });

    expect(res.topFilter?.ruleId).toBe(newsRule.id);
    expect(res.topFilter?.modality).toBe('semantic_text');
    expect(res.topFilter!.score).toBeGreaterThanOrEqual(0.85);
  });

  it('Hide NSFW ignores channel-name embeddings and requires corroboration for Title-only semantic matches', () => {
    const nsfwRule = createNewRule({
      name: NSFW_RULE_NAME,
      type: 'filter',
      keywords: ['nsfw'],
      threshold: 0.75,
    });
    nsfwRule.id = NSFW_RULE_ID;
    const kw = l2Normalize(new Float32Array([1, 0]));
    const closeVec = l2Normalize(new Float32Array([0.95, 0.31]));
    const farVec = l2Normalize(new Float32Array([0.05, 0.999]));
    const bundleMap = new Map([[nsfwRule.id, { textVectors: [kw], visualVectors: [] }]]);
    const base = {
      videoId: 'nsfwFalse01',
      surface: 'shorts' as const,
      ruleSetHash: 'h',
      rules: [nsfwRule],
      ruleEmbeddingsMap: bundleMap,
      inferenceMs: 1,
      fromCache: false,
    };

    // Channel name (e.g. "xplodivity") embedding close to the keyword must NOT hide the video
    const chanOnly = evaluateRulesHybrid({
      ...base,
      combinedText: 'Prompt Engineer vs Senior Dev',
      titleText: 'Prompt Engineer vs Senior Dev',
      channelText: 'xplodivity',
      textEmbedding: farVec,
      channelEmbedding: closeVec,
    });
    expect(chanOnly.topFilter).toBeNull();

    // A Title-only semantic hit with no corroborating source must NOT hide the video either
    const titleOnly = evaluateRulesHybrid({
      ...base,
      combinedText: 'Some ordinary title',
      titleText: 'Some ordinary title',
      textEmbedding: closeVec,
    });
    expect(titleOnly.topFilter).toBeNull();

    // Explicit markers still hide immediately
    const explicit = evaluateRulesHybrid({
      ...base,
      combinedText: '🔞 clip',
      titleText: '🔞 clip',
    });
    expect(explicit.topFilter?.ruleId).toBe(NSFW_RULE_ID);
  });

  it('evaluates watch-page caption and video frame rules', () => {
    const watchFilter = createNewRule({
      name: 'No Gore',
      type: 'filter',
      keywords: ['blood'],
      threshold: 0.75,
      surfaces: { feed: false, sidebar: false, shorts: false, watch: true },
    });

    const capMatch = evaluateSingleModality(
      [watchFilter],
      'watch',
      'caption',
      undefined,
      'Suddenly there was blood everywhere in the scene',
      new Map(),
      true
    );
    expect(capMatch?.ruleId).toBe(watchFilter.id);
    expect(capMatch?.modality).toBe('caption');

    const kwVec = l2Normalize(new Float32Array([1, 0, 0]));
    // Weak/moderate SigLIP 2 cosine (0.09 -> ~53%) stays below the 75% threshold
    const weakFrameVec = l2Normalize(new Float32Array([0.09, 0.9959, 0]));
    expect(
      evaluateSingleModality(
        [watchFilter],
        'watch',
        'video_frame',
        weakFrameVec,
        undefined,
        new Map([[watchFilter.id, { textVectors: [kwVec], visualVectors: [kwVec] }]]),
        true
      )
    ).toBeNull();

    // Strong SigLIP 2 visual match cosine (0.125 -> ~88%) clears the 75% threshold
    const frameVec = l2Normalize(new Float32Array([0.125, 0.9922, 0]));
    const frameMatch = evaluateSingleModality(
      [watchFilter],
      'watch',
      'video_frame',
      frameVec,
      undefined,
      new Map([[watchFilter.id, { textVectors: [kwVec], visualVectors: [kwVec] }]]),
      true
    );
    expect(frameMatch?.ruleId).toBe(watchFilter.id);
    expect(frameMatch?.modality).toBe('video_frame');
  });

  it('evaluates multiple separate Filter rules independently across videos and together on one video', () => {
    const f1 = createNewRule({ name: 'Politics', type: 'filter', keywords: ['election'] });
    const f2 = createNewRule({ name: 'Gaming', type: 'filter', keywords: ['minecraft'] });
    const f3 = createNewRule({ name: 'Crypto', type: 'filter', keywords: ['bitcoin'] });

    const r1 = evaluateRulesHybrid({
      videoId: 'v1111111111',
      surface: 'feed',
      ruleSetHash: 'h',
      combinedText: 'Election debate tonight',
      rules: [f1, f2, f3],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 0,
      fromCache: false,
    });
    const r2 = evaluateRulesHybrid({
      videoId: 'v2222222222',
      surface: 'feed',
      ruleSetHash: 'h',
      combinedText: 'Minecraft survival guide',
      rules: [f1, f2, f3],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 0,
      fromCache: false,
    });
    const rBoth = evaluateRulesHybrid({
      videoId: 'v3333333333',
      surface: 'feed',
      ruleSetHash: 'h',
      combinedText: 'Bitcoin & Election Minecraft mod',
      rules: [f1, f2, f3],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 0,
      fromCache: false,
    });

    expect(r1.topFilter?.ruleId).toBe(f1.id);
    expect(r2.topFilter?.ruleId).toBe(f2.id);
    expect(rBoth.allMatches.map((m) => m.ruleId).sort()).toEqual([f1.id, f2.id, f3.id].sort());
  });

  it('suppresses high-hubness proper nouns, colloquial captions, and neighboring-country false positives', () => {
    // High-hubness channel name (e.g. Indian sitcom channel vs "pakistan"): raw=0.49, hub=0.43, geoSib=0.50 -> crushed below 50%
    expect(
      calibrateTextWithContext(
        0.49,
        { uiMax: 0.41, hubBaseline: 0.43, geoSiblingMax: 0.5, geoSiblingSecond: 0.47 },
        'channel'
      )
    ).toBeLessThan(0.45);

    // High-hubness Hindi sitcom caption vs "pakistan": raw=0.40, hub=0.41, geoSib=0.51 -> crushed below 30%
    expect(
      calibrateTextWithContext(
        0.4,
        { uiMax: 0.46, hubBaseline: 0.41, geoSiblingMax: 0.51, geoSiblingSecond: 0.47 },
        'caption'
      )
    ).toBeLessThan(0.3);

    // Neighboring-country title ("Kyiv Ukraine Frontline Update" vs "russia"): raw=0.45, geoSib=0.73 -> crushed below 5%
    expect(
      calibrateTextWithContext(
        0.45,
        { uiMax: 0.25, hubBaseline: 0.34, geoSiblingMax: 0.73, geoSiblingSecond: 0.35 },
        'title'
      )
    ).toBeLessThan(0.05);

    // Genuine country winner ("Venice and Florence" vs "Italia"): raw=0.44, hub=0.20, geoSib=0.41 -> passes Balanced (>=65%)
    expect(
      calibrateTextWithContext(
        0.44,
        { uiMax: 0.2, hubBaseline: 0.2, geoSiblingMax: 0.41, geoSiblingSecond: 0.3 },
        'title'
      )
    ).toBeGreaterThanOrEqual(0.7);

    // Genuine two-country co-mention ("India vs Pakistan" in Hindi): raw=0.56, hub=0.41, g1=0.59, g2=0.45 -> passes Balanced (>=65%)
    expect(
      calibrateTextWithContext(
        0.56,
        { uiMax: 0.3, hubBaseline: 0.41, geoSiblingMax: 0.59, geoSiblingSecond: 0.45 },
        'title'
      )
    ).toBeGreaterThanOrEqual(0.72);

    // Clean non-geo title ("Homemade Pizza" vs "food") and genuine news channel ("CNN" vs "news") remain unpenalized
    expect(
      calibrateTextWithContext(
        0.41,
        { uiMax: 0.2, hubBaseline: 0.16, geoSiblingMax: null, geoSiblingSecond: null },
        'title'
      )
    ).toBeGreaterThanOrEqual(0.7);
    expect(
      calibrateTextWithContext(
        0.64,
        { uiMax: 0.49, hubBaseline: 0.34, geoSiblingMax: null, geoSiblingSecond: null },
        'channel'
      )
    ).toBeGreaterThanOrEqual(0.88);

    // Alphanumeric code-cluster guard: crushes "gta 6" vs "What's inside the ps5?" (raw=0.52, kwCodeHub=0.67, codeSiblingMax=0.82)
    // and "gta 6" vs PS5 captions (raw=0.42, kwCodeHub=0.67, codeSiblingMax=0.69), while preserving genuine "ps5" matches!
    expect(
      calibrateTextWithContext(
        0.524,
        {
          uiMax: 0.2,
          hubBaseline: 0.18,
          geoSiblingMax: null,
          geoSiblingSecond: null,
          kwCodeHub: 0.67,
          codeSiblingMax: 0.815,
        },
        'title'
      )
    ).toBeLessThan(0.05);
    expect(
      calibrateTextWithContext(
        0.422,
        {
          uiMax: 0.25,
          hubBaseline: 0.2,
          geoSiblingMax: null,
          geoSiblingSecond: null,
          kwCodeHub: 0.67,
          codeSiblingMax: 0.691,
        },
        'caption'
      )
    ).toBeLessThan(0.05);
    expect(
      calibrateTextWithContext(
        0.846,
        {
          uiMax: 0.2,
          hubBaseline: 0.18,
          geoSiblingMax: null,
          geoSiblingSecond: null,
          kwCodeHub: 0.51,
          codeSiblingMax: 0.471,
        },
        'title'
      )
    ).toBeGreaterThanOrEqual(0.9);
  });

  it('competes geographic visual rules against neighboring countries and supports multilingual visual keywords while skipping empty sentinels', () => {
    const pakRule = createNewRule({
      name: 'Pakistan',
      type: 'highlighter',
      keywords: ['pakistan'],
      threshold: 0.65,
    });

    // Orthogonal 5-d basis: [0]=Pakistan, [1]=India, [2]=Sitcom, [3]=Food, [4]=residual
    const pakTxt = l2Normalize(new Float32Array([1, 0, 0, 0, 0]));
    const indTxt = l2Normalize(new Float32Array([0, 1, 0, 0, 0]));
    const sitTxt = l2Normalize(new Float32Array([0, 0, 1, 0, 0]));

    const pakVis = l2Normalize(new Float32Array([1, 0, 0, 0, 0]));
    const indVis = l2Normalize(new Float32Array([0, 1, 0, 0, 0]));
    const sitVis = l2Normalize(new Float32Array([0, 0, 1, 0, 0]));
    const foodVis = l2Normalize(new Float32Array([0, 0, 0, 1, 0]));

    // Indian sitcom thumbnail in SigLIP 2 scale: Pakistan=0.095, India=0.115, Sitcom=0.105, Food=0.065
    const indianThumb = l2Normalize(new Float32Array([0.095, 0.115, 0.105, 0.065, 0.981]));
    const res = evaluateRulesHybrid({
      videoId: 'cRaDLf0cRqs',
      surface: 'feed',
      ruleSetHash: 'h',
      combinedText: 'Episode 891 - Taarak Mehta Ka Ooltah Chashmah',
      rules: [pakRule],
      imageEmbedding: indianThumb,
      visualDomainContext: {
        domainVisualVectors: [sitVis, foodVis],
        domainTextVectors: [sitTxt, l2Normalize(new Float32Array([0, 0, 0, 1, 0]))],
        geoVisualVectors: [pakVis, indVis],
        geoTextVectors: [pakTxt, indTxt],
      },
      ruleEmbeddingsMap: new Map([[pakRule.id, { textVectors: [pakTxt], visualVectors: [pakVis] }]]),
      inferenceMs: 5,
      fromCache: false,
    });
    expect(res.topHighlighter).toBeNull();

    // Multilingual SigLIP 2 visual compatibility check (all non-empty scripts supported; empty rejected)
    expect(isClipCompatibleKeyword('pakistan')).toBe(true);
    expect(isClipCompatibleKeyword('GTA 6')).toBe(true);
    expect(isClipCompatibleKeyword('पाकिस्तान')).toBe(true);
    expect(isClipCompatibleKeyword('پاکستان')).toBe(true);
    expect(isClipCompatibleKeyword('猫')).toBe(true);
    expect(isClipCompatibleKeyword('')).toBe(false);
    expect(isClipCompatibleKeyword('   ')).toBe(false);

    const nonLatinRule = createNewRule({
      name: 'Hindi Pakistan',
      type: 'highlighter',
      keywords: ['पाकिस्तान'],
      threshold: 0,
      modalities: { text: false, visual: true, captions: false },
    });
    const sentinelRes = evaluateRulesHybrid({
      videoId: 'cRaDLf0cRqs',
      surface: 'feed',
      ruleSetHash: 'h',
      combinedText: '',
      rules: [nonLatinRule],
      imageEmbedding: indianThumb,
      ruleEmbeddingsMap: new Map([
        [nonLatinRule.id, { textVectors: [pakTxt], visualVectors: [new Float32Array(0)] }],
      ]),
      inferenceMs: 1,
      fromCache: false,
    });
    expect(sentinelRes.allMatches).toHaveLength(0);
  });
});

describe('YouTube URL & Watch HTML Extractor', () => {
  it('extracts video IDs from watch, youtu.be, shorts, embed, and raw ID inputs', () => {
    expect(extractVideoIdFromInput('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s')).toBe(
      'dQw4w9WgXcQ'
    );
    expect(extractVideoIdFromInput('https://youtu.be/dQw4w9WgXcQ?si=abc')).toBe('dQw4w9WgXcQ');
    expect(extractVideoIdFromInput('https://www.youtube.com/shorts/AbCdEfGhI_1')).toBe(
      'AbCdEfGhI_1'
    );
    expect(extractVideoIdFromInput('dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
    expect(extractVideoIdFromInput('https://example.com/not-youtube')).toBeNull();
  });

  it('parses ytInitialPlayerResponse title, channel, description, tags, and caption tracks from watch HTML', () => {
    const html = `
      <script>
        var ytInitialPlayerResponse = {"videoDetails":{"title":"Smoked Brisket {Texas Style}","author":"BBQ Pitmasters","shortDescription":"Low and slow oak smoked brisket recipe!\\n#brisket #bbq #shorts","keywords":["texas brisket","smoking meat","bbq","shorts"]},"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"baseUrl":"https://www.youtube.com/api/timedtext?v=abc12345678","languageCode":"en","name":{"simpleText":"English"}}]}}};
        var ytInitialData = {"nested":{"getTranscriptEndpoint":{"params":"Cg1hYmMxMjM0NTY3OA=="}}};
        ytcfg.set({"INNERTUBE_API_KEY":"AIzaTestKey","INNERTUBE_CONTEXT":{"client":{"clientName":"WEB"}}});
      </script>
    `;
    expect(extractJsonObjectAfterMarker(html, 'var ytInitialPlayerResponse =')).not.toBeNull();
    const parsed = parseYouTubeWatchHtml(html);
    expect(parsed.title).toBe('Smoked Brisket {Texas Style}');
    expect(parsed.channelName).toBe('BBQ Pitmasters');
    expect(parsed.description).toContain('Low and slow oak smoked brisket recipe!');
    expect(parsed.tags).toEqual(['texas brisket', 'smoking meat', 'bbq', 'shorts']);
    expect(parsed.captionTracks).toHaveLength(1);
    expect(parsed.captionTracks[0].languageCode).toBe('en');
    expect(parsed.transcriptParams).toBe('Cg1hYmMxMjM0NTY3OA==');
    expect(parsed.innertubeApiKey).toBe('AIzaTestKey');
  });
});
