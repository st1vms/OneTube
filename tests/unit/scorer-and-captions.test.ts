import { describe, expect, it, vi } from 'vitest';
import {
  extractJsonObjectAfterMarker,
  extractVerifiedMusicCategoryFromInitialData,
  extractVideoIdFromInput,
  fetchCardMusicAttribution,
  fetchThumbnailAsBase64,
  fetchVideoMetadataForCard,
  fetchVideoThumbnailsAsBase64,
  fetchYouTubeVideoBundle,
  getCachedCardMetadata,
  parseYouTubeWatchHtml,
  prioritizeCaptionTracks,
} from '../../src/background/fetcher';
import {
  buildTagsSemanticText,
  extractMusicVideoIdsFromYouTubeData,
  normalizeYouTubeCategoryTag,
  sanitizeVideoDescription,
  sanitizeVideoTags,
  stripCaptionStageCues,
} from '../../src/shared/description-utils';
import {
  buildCaptionWindows,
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
  scaleCategoryMatchScore,
  scaleTagMatchScore,
} from '../../src/offscreen/scorer';
import { isClipCompatibleKeyword } from '../../src/offscreen/model-loader';
import { createNewRule } from '../../src/shared/storage';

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
});

describe('Hybrid Multimodal Scorer', () => {
  it('calibrates MiniLM text-text and CLIP ViT-B/16 image-text cosines cleanly across thresholds', () => {
    // MiniLM text-text: hard negatives (<= 0.24) stay below 40%, genuine concepts (0.39..0.44) pass Balanced (65%),
    // direct synonyms (0.58) pass Strict (80%), and scores cap at 95% so >=96% requires exact match
    expect(calibrateCosineToConfidence(0.18, 'text_text')).toBeLessThan(0.3);
    expect(calibrateCosineToConfidence(0.24, 'text_text')).toBeLessThan(0.4);
    expect(calibrateCosineToConfidence(0.393, 'text_text')).toBeGreaterThanOrEqual(0.65);
    expect(calibrateCosineToConfidence(0.443, 'text_text')).toBeGreaterThanOrEqual(0.75);
    expect(calibrateCosineToConfidence(0.58, 'text_text')).toBeGreaterThanOrEqual(0.88);
    expect(calibrateCosineToConfidence(0.99, 'text_text')).toBeLessThanOrEqual(0.95);

    // CLIP ViT-B/16 contrastive anchor calibration: high raw cosine on a blank/neutral frame (raw=0.245, anchorMean=0.242)
    // is crushed down to ~39% instead of false-positiving, while a real meat/burger thumbnail (raw=0.260, anchorMean=0.210)
    // clears Balanced (>=65%) cleanly and a direct burger match (raw=0.288, anchorMean=0.210) clears Strict (>=80%)!
    expect(calibrateVisualWithAnchors(0.245, 0.242)).toBeLessThan(0.42);
    expect(calibrateVisualWithAnchors(0.239, 0.243)).toBeLessThan(0.35);
    expect(calibrateVisualWithAnchors(0.26, 0.21)).toBeGreaterThanOrEqual(0.68);
    expect(calibrateVisualWithAnchors(0.288, 0.21)).toBeGreaterThanOrEqual(0.82);

    // Generic-UI max noise anchor guard crushes "Il mio mix" (anchorMax=1.0) and "Guarda" (anchorMax=1.0)
    // even against broad topics like "news" (raw=0.54), while leaving real channels like "SAMAA TV" (anchorMax=0.48)
    // and real food titles (anchorMax=0.42) completely unpenalized!
    expect(calibrateTextWithAnchors(0.459, 1.0)).toBeLessThan(0.05);
    expect(calibrateTextWithAnchors(0.541, 1.0)).toBeLessThan(0.05);
    expect(calibrateTextWithAnchors(0.388, 0.793)).toBeLessThan(0.05);
    expect(calibrateTextWithAnchors(0.377, 0.481)).toBeGreaterThanOrEqual(0.64);
    expect(calibrateTextWithAnchors(0.411, 0.42)).toBeGreaterThanOrEqual(0.7);

    // Competing-domain visual zero-shot calibration (CLIP ViT-B/16):
    // Live Urdu news thumbnail Tz6GsQJdlHU for "news" (raw=0.224 vs top2 0.189, mgn +0.035) -> >=68%
    // Max the Meat Guy burger thumbnail for "meat" (0.260 vs top2 0.210, mgn +0.050) -> >=78%
    // Max the Meat Guy burger thumbnail for "burger" (0.288 vs top2 0.210, mgn +0.078) -> >=85%
    // Calzone / Ramen thumbnails for "food" (0.275 vs 0.246, 0.261 vs 0.221) -> >=65%
    // Ads ("Guarda" 0.233 vs 0.232), music cover (0.190 vs 0.255), AI false positive (0.259 vs 0.245) -> <=55%
    expect(calibrateVisualWithCompetingDomains(0.224, 0.189)).toBeGreaterThanOrEqual(0.68);
    expect(calibrateVisualWithCompetingDomains(0.26, 0.21)).toBeGreaterThanOrEqual(0.78);
    expect(calibrateVisualWithCompetingDomains(0.288, 0.21)).toBeGreaterThanOrEqual(0.85);
    expect(calibrateVisualWithCompetingDomains(0.275, 0.246)).toBeGreaterThanOrEqual(0.65);
    expect(calibrateVisualWithCompetingDomains(0.261, 0.221)).toBeGreaterThanOrEqual(0.7);
    expect(calibrateVisualWithCompetingDomains(0.233, 0.232)).toBeLessThan(0.45);
    expect(calibrateVisualWithCompetingDomains(0.19, 0.255)).toBeLessThan(0.15);
    expect(calibrateVisualWithCompetingDomains(0.259, 0.245)).toBeLessThan(0.55);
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
    // Text cosine 0.36 (~61%, below 75%), image cosine 0.245 (~62%, below 75%)
    const textVec = l2Normalize(new Float32Array([0.36, 0.933]));
    const imageVec = l2Normalize(new Float32Array([0.245, 0.9695]));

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

    // Once text reaches >= 75% (cosine 0.46 -> ~79%), it triggers AND gets a small ranking boost from visual agreement
    const strongTextVec = l2Normalize(new Float32Array([0.46, 0.888]));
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
    // Weak/moderate CLIP cosine (0.24 -> ~58%) stays below the 75% threshold
    const weakFrameVec = l2Normalize(new Float32Array([0.24, 0.9708, 0]));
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

    // Strong CLIP visual match cosine (0.285 -> ~83%) clears the 75% threshold
    const frameVec = l2Normalize(new Float32Array([0.285, 0.9585, 0]));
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

  it('competes geographic visual rules against neighboring countries and skips non-Latin CLIP sentinels', () => {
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

    // Indian sitcom thumbnail: raw cosine to Pakistan=0.245, India=0.260, Sitcom=0.255, Food=0.210
    const indianThumb = l2Normalize(new Float32Array([0.245, 0.26, 0.255, 0.21, 0.881]));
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

    // Non-Latin CLIP compatibility check & empty sentinel handling (threshold=0 sandbox probe must not match!)
    expect(isClipCompatibleKeyword('pakistan')).toBe(true);
    expect(isClipCompatibleKeyword('GTA 6')).toBe(true);
    expect(isClipCompatibleKeyword('पाकिस्तान')).toBe(false);
    expect(isClipCompatibleKeyword('پاکستان')).toBe(false);
    expect(isClipCompatibleKeyword('猫')).toBe(false);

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

describe('Descriptions & Tags Sanitization and Scoring', () => {
  it('strips URLs, boilerplate promos, disclaimers, timestamps, and platform spam tags while keeping real topic content', () => {
    const rawDesc = [
      '0:00 Intro',
      'Deep dive into Grand Theft Auto 6 map leaks and Vice City details! #gta6 #shorts #viral #fyp',
      'Follow me on Instagram: https://instagram.com/example',
      'Business inquiries: promo@example.com',
      'Affiliate link: https://amzn.to/3gta6X',
      'Copyright Disclaimer under Section 107 of the copyright act 1976',
      'Subscribe and hit the bell for more!',
    ].join('\n');

    const sanitized = sanitizeVideoDescription(rawDesc);
    expect(sanitized.lines).toHaveLength(1);
    expect(sanitized.lines[0]).toContain('Grand Theft Auto 6 map leaks');
    expect(sanitized.lines[0]).not.toContain('amzn.to');
    expect(sanitized.lines[0]).not.toContain('#shorts');
    expect(sanitized.lines[0]).not.toContain('#viral');
    expect(sanitized.summaryText).toContain('Grand Theft Auto 6 map leaks');

    const tags = sanitizeVideoTags(
      ['shorts', 'viral', 'GTA 6', 'Rockstar Games', 'fyp', '2026', 'gta6'],
      rawDesc
    );
    expect(tags).toEqual(['GTA 6', 'Rockstar Games']);
    expect(buildTagsSemanticText(tags)).toBe('GTA 6, Rockstar Games');
  });

  it('matches video/Shorts via tags and description lines, prevents cross-line false multi-word matches, and respects modalities.description toggle', () => {
    const gtaRule = createNewRule({
      name: 'GTA 6',
      type: 'filter',
      keywords: ['gta 6'],
      threshold: 0.65,
    });
    const ww2Rule = createNewRule({
      name: 'WW2',
      type: 'filter',
      keywords: ['world war 2'],
      threshold: 0.65,
    });

    // 1. Vague clickbait title, but hidden YouTube tag "gta6" triggers description_tags!
    const tagHit = evaluateRulesHybrid({
      videoId: 'vTag1111111',
      surface: 'shorts',
      ruleSetHash: 'h1',
      combinedText: "You Won't Believe What Happened! — RandomCreator",
      descriptionLines: ['Check this out!'],
      tags: ['gta6', 'gaming'],
      rules: [gtaRule],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 1,
      fromCache: false,
    });
    expect(tagHit.topFilter?.modality).toBe('description_tags');
    expect(tagHit.topFilter?.matchSource).toBe('tag');
    expect(tagHit.topFilter?.matchedExcerpt).toBe('#gta6');
    // Focused 2-tag Short clears Balanced (65%) & Strict (80%) while ranking below Title/Channel (98%)
    expect(tagHit.topFilter?.score).toBeGreaterThanOrEqual(0.8);
    expect(tagHit.topFilter?.score).toBeLessThan(0.9);

    // 2. Scattered tokens across SEPARATE lines ("world" on line 1, "war" on line 2, "2" on line 3) must NOT false-positive!
    const scatteredMiss = evaluateRulesHybrid({
      videoId: 'vScat222222',
      surface: 'watch',
      ruleSetHash: 'h1',
      combinedText: 'Daily Vlog — Traveler',
      descriptionLines: [
        'Best street food around the world',
        'Reading War and Peace on the train',
        'Episode 2 of our summer trip',
      ],
      tags: ['world', 'war', '2'],
      rules: [ww2Rule],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 1,
      fromCache: false,
    });
    expect(scatteredMiss.topFilter).toBeNull();

    // 3. Respects modalities.description = false
    const descDisabledRule = createNewRule({
      name: 'GTA 6 Title Only',
      type: 'filter',
      keywords: ['gta 6'],
      threshold: 0.65,
      modalities: { text: true, description: false, visual: false, captions: false },
    });
    const disabledRes = evaluateRulesHybrid({
      videoId: 'vDis3333333',
      surface: 'shorts',
      ruleSetHash: 'h1',
      combinedText: 'Clickbait Title — Creator',
      descriptionLines: ['Full GTA 6 gameplay leak'],
      tags: ['gta 6'],
      rules: [descDisabledRule],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 1,
      fromCache: false,
    });
    expect(disabledRes.topFilter).toBeNull();

    // 4. Semantic MiniLM embedding match on descriptionEmbedding triggers description_tags
    const kwVec = l2Normalize(new Float32Array([1, 0, 0]));
    const descVec = l2Normalize(new Float32Array([0.55, 0.835, 0]));
    const semRes = evaluateRulesHybrid({
      videoId: 'vSem4444444',
      surface: 'watch',
      ruleSetHash: 'h1',
      combinedText: 'Unrelated Title — Creator',
      descriptionLines: ['Exploring Vice City open world gameplay'],
      descriptionEmbedding: descVec,
      rules: [gtaRule],
      ruleEmbeddingsMap: new Map([[gtaRule.id, { textVectors: [kwVec], visualVectors: [] }]]),
      inferenceMs: 2,
      fromCache: false,
    });
    expect(semRes.topFilter?.modality).toBe('description_tags');
    expect(semRes.topFilter?.score).toBeGreaterThanOrEqual(0.8);
  });

  it('extracts topical YouTube categories (like Music) and Live tags while skipping generic categories so Mix, music, and live cards match reliably', () => {
    expect(normalizeYouTubeCategoryTag('Music')).toBe('Music');
    expect(normalizeYouTubeCategoryTag('Gaming')).toBe('Gaming');
    expect(normalizeYouTubeCategoryTag('People & Blogs')).toBeNull();
    expect(normalizeYouTubeCategoryTag('Entertainment')).toBeNull();

    const musicWatchHtml = `
      <script>
        var ytInitialPlayerResponse = {
          "videoDetails": {
            "videoId": "jfKfPfyJRdk",
            "title": "lofi hip hop radio - beats to relax/study to",
            "author": "Lofi Girl",
            "shortDescription": "Listen on Spotify! Chill beats 24/7.",
            "keywords": ["lofi", "beats", "study"],
            "isLiveContent": true
          },
          "microformat": {
            "playerMicroformatRenderer": {
              "category": "Music"
            }
          }
        };
      </script>
    `;
    const parsed = parseYouTubeWatchHtml(musicWatchHtml);
    expect(parsed.category).toBe('Music');
    expect(parsed.isLive).toBe(true);
    expect(parsed.tags).toContain('Music');
    expect(parsed.tags).toContain('Live');

    const musicFilter = createNewRule({
      name: 'Music',
      type: 'filter',
      keywords: ['music'],
      threshold: 0.65,
    });
    const musicHighlighter = createNewRule({
      name: 'Highlight Music',
      type: 'highlighter',
      keywords: ['music'],
      threshold: 0.65,
      glowColor: '#38bdf8',
    });

    // Live music video without "music" in title matches both filter & highlighter via authoritative category!
    const liveRes = evaluateRulesHybrid({
      videoId: 'jfKfPfyJRdk',
      surface: 'feed',
      ruleSetHash: 'h-music',
      combinedText: 'lofi hip hop radio - beats to relax/study to — Lofi Girl',
      titleText: 'lofi hip hop radio - beats to relax/study to',
      channelText: 'Lofi Girl',
      descriptionLines: sanitizeVideoDescription(parsed.description).lines,
      tags: sanitizeVideoTags(parsed.tags, parsed.description),
      category: parsed.category ?? undefined,
      isLive: parsed.isLive,
      rules: [musicFilter, musicHighlighter],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 1,
      fromCache: false,
    });
    expect(liveRes.topFilter?.modality).toBe('description_tags');
    expect(liveRes.topFilter?.matchSource).toBe('category');
    expect(liveRes.topFilter?.matchedExcerpt).toBe('Music');
    expect(liveRes.topFilter?.score).toBeGreaterThanOrEqual(0.9);
    expect(liveRes.topFilter?.score).toBeLessThan(0.95);
    expect(liveRes.topHighlighter?.modality).toBe('description_tags');
    expect(liveRes.topHighlighter?.matchSource).toBe('category');

    // Mix card ("Il mio mix") enriched with seed track's Music category matches "music" (NOT "food"!)
    const foodFilter = createNewRule({
      name: 'Food',
      type: 'filter',
      keywords: ['food'],
      threshold: 0.65,
    });
    const mixRes = evaluateRulesHybrid({
      videoId: 'mix:RDMMmixVid12345',
      surface: 'feed',
      ruleSetHash: 'h-music',
      combinedText: 'Il mio mix — Queen, Coldplay, Muse',
      descriptionLines: ['Queen – Bohemian Rhapsody — Queen Official'],
      tags: ['Mix', 'Queen', 'Rock', 'Music'],
      rules: [musicFilter, foodFilter],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 1,
      fromCache: false,
    });
    expect(mixRes.topFilter?.ruleName).toBe('Music');
    expect(mixRes.allMatches.some((m) => m.ruleName === 'Food')).toBe(false);
  });

  it('fetchVideoMetadataForCard queries WEB Innertube client first to obtain microformat.category ("Music") for videos like Madvillain - All Caps', async () => {
    const mockFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          videoDetails: {
            videoId: 'gSJeHDlhYls',
            title: 'Madvillain - All Caps',
            author: 'Stones Throw',
            shortDescription: 'MF DOOM and Madlib are Madvillain #madvillain #mfdoom',
            keywords: ['Stones Throw', 'Stones Throw Records'],
            isLiveContent: false,
          },
          microformat: {
            playerMicroformatRenderer: {
              category: 'Music',
            },
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );

    try {
      const meta = await fetchVideoMetadataForCard('gSJeHDlhYls');
      expect(mockFetch).toHaveBeenCalledTimes(1);
      const bodyStr = String(mockFetch.mock.calls[0]?.[1]?.body ?? '');
      expect(bodyStr).toContain('"clientName":"WEB"');
      expect(meta?.category).toBe('Music');
      expect(meta?.tags).toContain('Music');

      const musicHighlighter = createNewRule({
        name: 'Music',
        type: 'highlighter',
        keywords: ['music'],
        threshold: 0.65,
        glowColor: '#38bdf8',
      });
      const res = evaluateRulesHybrid({
        videoId: 'gSJeHDlhYls',
        surface: 'feed',
        ruleSetHash: 'h-allcaps',
        combinedText: 'Madvillain - All Caps — Stones Throw',
        titleText: 'Madvillain - All Caps',
        channelText: 'Stones Throw',
        descriptionLines: sanitizeVideoDescription(meta?.description).lines,
        tags: sanitizeVideoTags(meta?.tags, meta?.description),
        category: meta?.category ?? undefined,
        isLive: meta?.isLive,
        rules: [musicHighlighter],
        ruleEmbeddingsMap: new Map(),
        inferenceMs: 1,
        fromCache: false,
      });
      expect(res.topHighlighter?.modality).toBe('description_tags');
      expect(res.topHighlighter?.matchSource).toBe('category');
      expect(res.topHighlighter?.matchedExcerpt).toBe('Music');
      expect(res.topHighlighter?.score).toBeGreaterThanOrEqual(0.9);
      expect(res.topHighlighter?.score).toBeLessThan(0.95);
    } finally {
      mockFetch.mockRestore();
    }
  });

  it('falls back to watch HTML metadata (matching Sandbox) when Innertube /player returns LOGIN_REQUIRED on VEVO/music videos like fcnDmrtj6Sk', async () => {
    const watchHtml = `
      <html><head>
        <meta name="title" content="Shakira, Burna Boy - Dai Dai (Official Video)">
        <meta itemprop="genre" content="Music">
      </head><body>
        <script>
          var ytInitialPlayerResponse = {
            "playabilityStatus": {"status": "OK"},
            "videoDetails": {
              "videoId": "fcnDmrtj6Sk",
              "title": "Shakira, Burna Boy - Dai Dai (Official Video)",
              "author": "shakiraVEVO",
              "shortDescription": "Music: https://songwhip.com/shakira/dai-dai\\n#Shakira #BurnaBoy #DaiDai",
              "keywords": ["Shakira", "Burna Boy", "Afro Pop", "Latin"]
            },
            "microformat": {
              "playerMicroformatRenderer": {
                "category": "Music"
              }
            }
          };
        </script>
      </body></html>
    `;

    const mockFetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            playabilityStatus: {
              status: 'LOGIN_REQUIRED',
              reason: "Sign in to confirm you're not a bot",
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      )
      .mockResolvedValueOnce(
        new Response(watchHtml, { status: 200, headers: { 'content-type': 'text/html' } })
      );

    try {
      const meta = await fetchVideoMetadataForCard('fcnDmrtj6Sk');
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(String(mockFetch.mock.calls[0]?.[0])).toContain('/youtubei/v1/player');
      expect(String(mockFetch.mock.calls[1]?.[0])).toContain('/watch?v=fcnDmrtj6Sk');
      expect(meta?.category).toBe('Music');
      expect(meta?.title).toBe('Shakira, Burna Boy - Dai Dai (Official Video)');
      expect(meta?.tags).toContain('Music');

      const musicHighlighter = createNewRule({
        name: 'Music',
        type: 'highlighter',
        keywords: ['music'],
        threshold: 0.65,
        glowColor: '#38bdf8',
      });
      const res = evaluateRulesHybrid({
        videoId: 'fcnDmrtj6Sk',
        surface: 'feed',
        ruleSetHash: 'h-daidai',
        combinedText: 'Shakira, Burna Boy - Dai Dai (Official Video) — shakiraVEVO',
        titleText: 'Shakira, Burna Boy - Dai Dai (Official Video)',
        channelText: 'shakiraVEVO',
        descriptionLines: sanitizeVideoDescription(meta?.description).lines,
        tags: sanitizeVideoTags(meta?.tags, meta?.description),
        category: meta?.category ?? undefined,
        isLive: meta?.isLive,
        rules: [musicHighlighter],
        ruleEmbeddingsMap: new Map(),
        inferenceMs: 1,
        fromCache: false,
      });
      expect(res.topHighlighter?.matchSource).toBe('category');
      expect(res.topHighlighter?.matchedExcerpt).toBe('Music');
      expect(res.topHighlighter?.score).toBeGreaterThanOrEqual(0.9);
    } finally {
      mockFetch.mockRestore();
    }
  });

  it('discounts crowded SEO tag-stuffing (like #justice on Daft Punk) when Title/Channel corroboration is low, while keeping Title/Channel, Category, and focused tags high', () => {
    expect(scaleCategoryMatchScore(0.98)).toBeCloseTo(0.92, 2);
    expect(scaleTagMatchScore(0.98, 2, 1, 0.15)).toBeGreaterThanOrEqual(0.82);
    expect(scaleTagMatchScore(0.98, 18, 1, 0.2)).toBeLessThan(0.62);
    expect(scaleTagMatchScore(0.98, 18, 2, 0.2)).toBeGreaterThanOrEqual(0.8);
    expect(scaleTagMatchScore(0.98, 18, 1, 0.55)).toBeGreaterThanOrEqual(0.8);

    const justiceBalanced = createNewRule({
      name: 'Justice',
      type: 'highlighter',
      keywords: ['justice'],
      threshold: 0.65,
      glowColor: '#38bdf8',
    });
    const justiceBroad = createNewRule({
      name: 'Justice Broad',
      type: 'highlighter',
      keywords: ['justice'],
      threshold: 0.52,
      glowColor: '#f59e0b',
    });

    const justiceVec = l2Normalize(new Float32Array([1, 0, 0]));
    // Low Title/Channel cosine (~0.15 -> calibrated ~18%) simulating Daft Punk vs "justice"
    const unrelatedTitleVec = l2Normalize(new Float32Array([0.15, 0.988, 0]));
    const unrelatedChannelVec = l2Normalize(new Float32Array([0.18, 0, 0.983]));
    // Corroborated Title cosine (~0.45 -> calibrated ~76%)
    const corroboratedTitleVec = l2Normalize(new Float32Array([0.45, 0.893, 0]));

    const crowdedDaftPunkTags = [
      'daft punk',
      'harder better faster stronger',
      'discovery',
      'interstella 5555',
      'french house',
      'electronic',
      'dance',
      'electro',
      'justice',
      'cassius',
      'modjo',
      'stardust',
      'thomas bangalter',
      'guy-manuel',
      '2001',
      'classic electronic',
    ];
    // Pure hashtag spam line in description must NOT bypass crowded SEO tag discounting
    const spamDesc = sanitizeVideoDescription(
      'Official remastered music video.\n#daftpunk #justice #frenchhouse #electro #electronic #house #dance #music'
    );
    expect(spamDesc.lines).toEqual(['Official remastered music video.']);

    const ruleMap = new Map([
      [justiceBalanced.id, { textVectors: [justiceVec], visualVectors: [] }],
      [justiceBroad.id, { textVectors: [justiceVec], visualVectors: [] }],
    ]);

    // 1. Daft Punk with single #justice inside 15+ SEO tags and low Title/Channel similarity:
    //    must NOT trigger Balanced (65%), only Broad (52%) with honest ~59% score & tag detail!
    const daftRes = evaluateRulesHybrid({
      videoId: 'gAjR4_CbPpQ',
      surface: 'feed',
      ruleSetHash: 'h-justice',
      combinedText: 'Daft Punk - Harder, Better, Faster, Stronger (Official Video) — Daft Punk',
      titleText: 'Daft Punk - Harder, Better, Faster, Stronger (Official Video)',
      channelText: 'Daft Punk',
      descriptionLines: spamDesc.lines,
      tags: sanitizeVideoTags(crowdedDaftPunkTags),
      category: 'Music',
      rules: [justiceBalanced, justiceBroad],
      textEmbedding: unrelatedTitleVec,
      channelEmbedding: unrelatedChannelVec,
      ruleEmbeddingsMap: ruleMap,
      inferenceMs: 2,
      fromCache: false,
    });
    expect(daftRes.allMatches.some((m) => m.ruleId === justiceBalanced.id)).toBe(false);
    const broadMatch = daftRes.allMatches.find((m) => m.ruleId === justiceBroad.id);
    expect(broadMatch).toBeDefined();
    expect(broadMatch?.matchSource).toBe('tag');
    expect(broadMatch?.matchedExcerpt).toBe('#justice');
    expect(broadMatch?.matchDetail).toContain('1 of');
    expect(broadMatch!.score).toBeLessThan(0.65);

    // 2. Actual Justice video with "Justice" in Channel name -> 98% with matchSource: 'channel'
    const channelRes = evaluateRulesHybrid({
      videoId: 'realJust001',
      surface: 'feed',
      ruleSetHash: 'h-justice',
      combinedText: 'D.A.N.C.E. (Official Video) — Justice',
      titleText: 'D.A.N.C.E. (Official Video)',
      channelText: 'Justice',
      rules: [justiceBalanced],
      ruleEmbeddingsMap: ruleMap,
      inferenceMs: 1,
      fromCache: false,
    });
    expect(channelRes.topHighlighter?.matchSource).toBe('channel');
    expect(channelRes.topHighlighter?.score).toBe(0.98);

    // 3. Actual Justice video with "Justice" in Title -> 98% with matchSource: 'title'
    const titleRes = evaluateRulesHybrid({
      videoId: 'realJust002',
      surface: 'feed',
      ruleSetHash: 'h-justice',
      combinedText: 'Justice - Genesis (Audio) — Ed Banger Records',
      titleText: 'Justice - Genesis (Audio)',
      channelText: 'Ed Banger Records',
      rules: [justiceBalanced],
      ruleEmbeddingsMap: ruleMap,
      inferenceMs: 1,
      fromCache: false,
    });
    expect(titleRes.topHighlighter?.matchSource).toBe('title');
    expect(titleRes.topHighlighter?.score).toBe(0.98);

    // 4. Crowded tag list with MULTIPLE matching tags (e.g. concert upload with justice + justice live) still clears Balanced!
    const multiTagRes = evaluateRulesHybrid({
      videoId: 'realJust003',
      surface: 'feed',
      ruleSetHash: 'h-justice',
      combinedText: 'Live at Accor Arena 2024 — ARTE Concert',
      titleText: 'Live at Accor Arena 2024',
      channelText: 'ARTE Concert',
      tags: [...crowdedDaftPunkTags, 'justice live'],
      rules: [justiceBalanced],
      textEmbedding: unrelatedTitleVec,
      channelEmbedding: unrelatedChannelVec,
      ruleEmbeddingsMap: ruleMap,
      inferenceMs: 2,
      fromCache: false,
    });
    expect(multiTagRes.topHighlighter?.matchSource).toBe('tag');
    expect(multiTagRes.topHighlighter?.matchDetail).toBe('2 matching tags');
    expect(multiTagRes.topHighlighter!.score).toBeGreaterThanOrEqual(0.8);

    // 5. Crowded tag list WITH strong Title/Channel corroboration clears Balanced too
    const corroboratedRes = evaluateRulesHybrid({
      videoId: 'realJust004',
      surface: 'feed',
      ruleSetHash: 'h-justice',
      combinedText: 'Cross Full Album Mix — Ed Banger',
      titleText: 'Cross Full Album Mix',
      channelText: 'Ed Banger',
      tags: crowdedDaftPunkTags,
      rules: [justiceBalanced],
      textEmbedding: corroboratedTitleVec,
      channelEmbedding: unrelatedChannelVec,
      ruleEmbeddingsMap: ruleMap,
      inferenceMs: 2,
      fromCache: false,
    });
    expect(corroboratedRes.topHighlighter).not.toBeNull();
    expect(corroboratedRes.topHighlighter!.score).toBeGreaterThanOrEqual(0.75);
  });

  it('prevents ViniiTube-style channel handle & BGM credit false positives on Music while matching Anime cleanly', () => {
    const animeRule = createNewRule({
      name: 'Anime',
      type: 'highlighter',
      keywords: ['anime'],
      threshold: 0.65,
      glowColor: '#38bdf8',
    });
    const musicRule = createNewRule({
      name: 'Music',
      type: 'highlighter',
      keywords: ['music'],
      threshold: 0.65,
      glowColor: '#22c55e',
    });

    // 1. Subword channel-handle overlap ("ViniiTube" vs "music", raw cosine ~0.42..0.48) stays below 50%
    expect(calibrateCosineToConfidence(0.42, 'text_text', 'channel')).toBeLessThan(0.3);
    expect(calibrateCosineToConfidence(0.48, 'text_text', 'channel')).toBeLessThan(0.5);
    // High-hubness proper noun channel (raw=0.53, hubBaseline=0.38, topCompetingTopic=0.54) also stays < 50%
    expect(
      calibrateTextWithContext(
        0.53,
        {
          uiMax: 0.3,
          hubBaseline: 0.38,
          topCompetingTopic: 0.54,
          geoSiblingMax: null,
          geoSiblingSecond: null,
        },
        'channel'
      )
    ).toBeLessThan(0.4);

    // 2. Description sanitizer strips BGM, intro/outro song credits, bare "Music: <url>", and Content ID footers
    const rawAnimeDesc = [
      "Ranking 2026's most insane anime power flexes, domain expansions, and aura reveals!",
      'We break down every major fight scene across winter and spring.',
      'Background music: Epidemic / Anime OST Mix',
      'Outro music: Track 04',
      'Music used in this video: https://youtu.be/example',
      'Music: https://songwhip.com/example',
      'Music in this video',
      'Licensed to YouTube by Sony Music Entertainment',
    ].join('\n');
    const cleanDesc = sanitizeVideoDescription(rawAnimeDesc);
    expect(cleanDesc.lines).toHaveLength(2);
    expect(cleanDesc.lines.join(' ').toLowerCase()).not.toContain('music');

    // 3. Even if one prose sentence in a multi-line anime description casually mentions "music",
    //    uncorroborated Title + Channel keeps it below Balanced (65%)
    const musicVec = l2Normalize(new Float32Array([1, 0, 0]));
    const animeVec = l2Normalize(new Float32Array([0, 1, 0]));
    const titleVec = l2Normalize(new Float32Array([0.08, 0.85, 0.52])); // Anime title, unrelated to music
    const viniChannelVec = l2Normalize(new Float32Array([0.42, 0.55, 0.72])); // Former 72% channel subword false-positive!
    const animeDescVec = l2Normalize(new Float32Array([0.12, 0.82, 0.56]));

    const res = evaluateRulesHybrid({
      videoId: 'taxdHFlIF20',
      surface: 'feed',
      ruleSetHash: 'h-vini',
      combinedText: 'I Ranked the Most Insane Anime Power Flexes of 2026 — ViniiTube',
      titleText: 'I Ranked the Most Insane Anime Power Flexes of 2026',
      channelText: 'ViniiTube',
      descriptionLines: [
        ...cleanDesc.lines,
        'Great voice acting, animation, and music throughout episode 5.',
      ],
      tags: ['anime', 'anime 2026', 'top 10 anime'],
      rules: [animeRule, musicRule],
      textEmbedding: titleVec,
      channelEmbedding: viniChannelVec,
      descriptionEmbedding: animeDescVec,
      ruleEmbeddingsMap: new Map([
        [animeRule.id, { textVectors: [animeVec], visualVectors: [] }],
        [musicRule.id, { textVectors: [musicVec], visualVectors: [] }],
      ]),
      inferenceMs: 2,
      fromCache: false,
    });

    expect(res.allMatches.map((m) => m.ruleName)).toEqual(['Anime']);
    expect(res.topHighlighter?.ruleName).toBe('Anime');
    expect(res.topHighlighter?.matchSource).toBe('title');
  });

  it('fetchYouTubeVideoBundle (Live Rule Sandbox) retrieves description, tags, and category via WEB Innertube even when /watch redirects or fails', async () => {
    const mockFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('i.ytimg.com')) {
        return new Response(new Uint8Array([137, 80, 78, 71]), {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
        });
      }
      if (url.includes('/youtubei/v1/player')) {
        return new Response(
          JSON.stringify({
            videoDetails: {
              videoId: 'sbxVid12345',
              title: "Don't Sleep on These 10 Anime Gems!",
              author: 'ViniiTube',
              shortDescription: 'Top underrated anime series of 2026.\n#anime #manga',
              keywords: ['anime', 'underrated anime', 'manga'],
              isLiveContent: false,
            },
            microformat: {
              playerMicroformatRenderer: {
                category: 'Film & Animation',
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/watch?v=')) {
        throw new TypeError('Failed to fetch (CORS redirect to consent.youtube.com)');
      }
      return new Response('', { status: 404 });
    });

    try {
      const bundle = await fetchYouTubeVideoBundle(
        'https://www.youtube.com/watch?v=sbxVid12345',
        { includeCaptions: false }
      );
      expect('error' in bundle).toBe(false);
      if (!('error' in bundle)) {
        expect(bundle.title).toBe("Don't Sleep on These 10 Anime Gems!");
        expect(bundle.channelName).toBe('ViniiTube');
        expect(bundle.description).toContain('Top underrated anime series of 2026.');
        expect(bundle.tags).toContain('anime');
        expect(bundle.tags).toContain('Film & Animation');
        expect(bundle.category).toBe('Film & Animation');
      }
    } finally {
      mockFetch.mockRestore();
    }

    // Also verify watch HTML parser preserves apostrophes and rejects generic YouTube site descriptions on shell pages
    const shellHtml = `
      <html><head>
        <meta name="title" content="YouTube">
        <meta name="description" content="Goditi i video e la musica che ami, carica contenuti originali e condividi tutto su YouTube.">
      </head><body><script>var ytInitialPlayerResponse = null; var ytInitialData = {"contents":{}};</script></body></html>
    `;
    const parsedShell = parseYouTubeWatchHtml(shellHtml);
    expect(parsedShell.title).toBe('');
    expect(parsedShell.description).toBe('');

    const apostropheHtml = `
      <html><head>
        <meta name="title" content="Don't Miss L'Anime 2026">
        <meta name="description" content="Here's why l'anime scene in 2026 is wild!">
      </head><body></body></html>
    `;
    const parsedApos = parseYouTubeWatchHtml(apostropheHtml);
    expect(parsedApos.title).toBe("Don't Miss L'Anime 2026");
    expect(parsedApos.description).toBe("Here's why l'anime scene in 2026 is wild!");
  });

  it('passes AbortSignal timeouts to YouTube fetches and cleanly recovers when one endpoint aborts', async () => {
    let observedSignalCount = 0;
    const mockFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (init?.signal instanceof AbortSignal) {
        observedSignalCount++;
      }
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/watch?v=')) {
        const abortErr = new Error('The operation was aborted.');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      if (url.includes('/youtubei/v1/player')) {
        return new Response(
          JSON.stringify({
            videoDetails: {
              videoId: '0rCwP6SnrmM',
              title: 'Naruto vs Pain Full Fight',
              author: 'Anime Moments',
              shortDescription: 'Naruto Shippuden iconic anime scene.',
              keywords: ['naruto', 'anime', 'shippuden'],
            },
            microformat: {
              playerMicroformatRenderer: {
                category: 'Film & Animation',
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('i.ytimg.com')) {
        return new Response(new Uint8Array([255, 216, 255]), {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
        });
      }
      return new Response('', { status: 404 });
    });

    try {
      const bundle = await fetchYouTubeVideoBundle(
        'https://www.youtube.com/watch?v=0rCwP6SnrmM',
        { includeCaptions: false }
      );
      expect(observedSignalCount).toBeGreaterThanOrEqual(2);
      expect('error' in bundle).toBe(false);
      if (!('error' in bundle)) {
        expect(bundle.videoId).toBe('0rCwP6SnrmM');
        expect(bundle.title).toBe('Naruto vs Pain Full Fight');
        expect(bundle.tags).toContain('anime');
        expect(bundle.thumbnailBase64).toMatch(/^data:image\/jpeg;base64,/);
      }
    } finally {
      mockFetch.mockRestore();
    }
  });

  it('matches stylized/dark anime thumbnails via top-4 competing visual baseline while rejecting blank/off-topic frames', () => {
    const animeRule = createNewRule({
      name: 'Anime',
      type: 'highlighter',
      keywords: ['anime'],
      threshold: 0.65,
      modalities: { text: true, description: true, visual: true, captions: false },
    });

    // 7-d orthogonal basis: [0]=anime, [1]=gaming, [2]=dark_screen, [3]=music_cover, [4]=logo, [5]=sports, [6]=residual
    const basis = (i: number) => {
      const v = new Float32Array(7);
      v[i] = 1;
      return v;
    };
    const animeVis = basis(0);
    const domainVisualVectors = [basis(1), basis(2), basis(3), basis(4), basis(5)];
    const domainTextVectors = [basis(1), basis(2), basis(3), basis(4), basis(5)];
    const ruleEmbeddingsMap = new Map([
      [animeRule.id, { textVectors: [basis(0)], visualVectors: [animeVis] }],
    ]);
    const visualDomainContext = { domainVisualVectors, domainTextVectors };

    // jfR6zNCLQZ8 real measured CLIP cosines under 3-prompt ensemble:
    // anime=0.246 vs music=0.223, dark=0.214, gaming=0.212, logo=0.197 -> top4=0.2115 -> ~70% (clears Balanced 65%)
    const makeImg = (c: number[]) => {
      const sumSq = c.reduce((s, x) => s + x * x, 0);
      return l2Normalize(new Float32Array([...c, Math.sqrt(Math.max(0.01, 1 - sumSq))]));
    };

    const hinataNarutoThumb = makeImg([0.246, 0.212, 0.214, 0.223, 0.197, 0.18]);
    const hinataRes = evaluateRulesHybrid({
      videoId: 'jfR6zNCLQZ8',
      surface: 'feed',
      ruleSetHash: 'h-anime-vis',
      combinedText: 'Naruto Showed Mercy to No One but Hinata — Plot Jutsu',
      titleText: 'Naruto Showed Mercy to No One but Hinata',
      channelText: 'Plot Jutsu',
      rules: [animeRule],
      imageEmbedding: hinataNarutoThumb,
      visualDomainContext,
      ruleEmbeddingsMap,
      inferenceMs: 3,
      fromCache: false,
    });
    expect(hinataRes.topHighlighter?.ruleName).toBe('Anime');
    expect(hinataRes.topHighlighter?.modality).toBe('visual_thumbnail');
    expect(hinataRes.topHighlighter?.score).toBeGreaterThanOrEqual(0.68);

    // 0rCwP6SnrmM real measured CLIP cosines: anime=0.272 vs gaming=0.235, dark=0.226, music=0.221, sports=0.196 -> ~82%
    const kakashiNarutoThumb = makeImg([0.272, 0.235, 0.226, 0.221, 0.185, 0.196]);
    const kakashiRes = evaluateRulesHybrid({
      videoId: '0rCwP6SnrmM',
      surface: 'feed',
      ruleSetHash: 'h-anime-vis',
      combinedText: "Naruto Granted Kakashi Kurama's Chakra — 777 VINES",
      titleText: "Naruto Granted Kakashi Kurama's Chakra",
      channelText: '777 VINES',
      rules: [animeRule],
      imageEmbedding: kakashiNarutoThumb,
      visualDomainContext,
      ruleEmbeddingsMap,
      inferenceMs: 3,
      fromCache: false,
    });
    expect(kakashiRes.topHighlighter?.ruleName).toBe('Anime');
    expect(kakashiRes.topHighlighter?.score).toBeGreaterThanOrEqual(0.8);

    // Pure black frame (anime=0.239 vs dark=0.279, music=0.254, logo=0.240, gaming=0.240) must NOT match!
    const blackFrame = makeImg([0.239, 0.24, 0.279, 0.254, 0.24, 0.19]);
    const blackRes = evaluateRulesHybrid({
      videoId: 'blackFrm001',
      surface: 'feed',
      ruleSetHash: 'h-anime-vis',
      combinedText: 'Dark Screen',
      rules: [animeRule],
      imageEmbedding: blackFrame,
      visualDomainContext,
      ruleEmbeddingsMap,
      inferenceMs: 2,
      fromCache: false,
    });
    expect(blackRes.topHighlighter).toBeNull();

    // Borderline thumbnail displaying 65% (~0.647 raw score) must satisfy Balanced (0.65 / 65%)
    const borderline65Frame = makeImg([0.25, 0.222, 0.222, 0.222, 0.222, 0.19]);
    const balancedAnimeRule = { ...animeRule, threshold: 0.65 };
    const probe65 = evaluateRulesHybrid({
      videoId: 'dc9Border65',
      surface: 'feed',
      ruleSetHash: 'h-anime-border',
      combinedText: 'What If Naruto Was Reborn',
      rules: [{ ...balancedAnimeRule, threshold: 0 }],
      imageEmbedding: borderline65Frame,
      visualDomainContext,
      ruleEmbeddingsMap,
      inferenceMs: 2,
      fromCache: false,
    });
    expect(Math.round((probe65.topHighlighter?.score ?? 0) * 100)).toBe(65);
    expect(probe65.topHighlighter?.score).toBeLessThan(0.65);

    const balanced65Res = evaluateRulesHybrid({
      videoId: 'dc9Border65',
      surface: 'feed',
      ruleSetHash: 'h-anime-border',
      combinedText: 'What If Naruto Was Reborn',
      rules: [balancedAnimeRule],
      imageEmbedding: borderline65Frame,
      visualDomainContext,
      ruleEmbeddingsMap,
      inferenceMs: 2,
      fromCache: false,
    });
    expect(balanced65Res.topHighlighter?.ruleName).toBe('Anime');
    expect(balanced65Res.topHighlighter?.modality).toBe('visual_thumbnail');

    // Score rounding down to 64% (~0.639) still stays below Balanced (65%)
    const below64Frame = makeImg([0.25, 0.223, 0.223, 0.223, 0.223, 0.19]);
    const below64Res = evaluateRulesHybrid({
      videoId: 'dc9Below64',
      surface: 'feed',
      ruleSetHash: 'h-anime-border',
      combinedText: 'What If Naruto Was Reborn',
      rules: [balancedAnimeRule],
      imageEmbedding: below64Frame,
      visualDomainContext,
      ruleEmbeddingsMap,
      inferenceMs: 2,
      fromCache: false,
    });
    expect(below64Res.topHighlighter).toBeNull();
  });

  it('deduplicates repeated SEO tag permutations in buildTagsSemanticText and verifies Content-ID Music attribution without false-positiving vlogs', async () => {
    // 1. Repetitive song-title SEO tag permutations (e.g. r-6570POcTg) must not drown out unique descriptors like "lyrics"
    const repeatedLyricTags = [
      'just give me a reason',
      'just give me a reason lyrics',
      'lyrics just give me a reason',
      'p!nk just give me a reason',
      'just give me a reason p!nk',
      'lyrics pink just give me a reason',
      'pink lyrics just give me a reason',
      'p!nk - just give me a reason (lyrics) ft. nate ruess',
    ];
    const compactTagsText = buildTagsSemanticText(repeatedLyricTags);
    expect(compactTagsText).toBe('just give me a reason, lyrics, p!nk, pink, ft nate ruess');

    // 2. Language-independent Content-ID Music shelf in ytInitialData promotes "People & Blogs" lyric/song uploads to Music
    const watchHtmlMusic = `
      <html><head>
        <meta name="title" content="Just Give Me A Reason, All Of Me, Easy On Me (Lyrics) - P!nk, Nate Ruess">
        <meta itemprop="genre" content="People &amp; Blogs">
      </head><body>
        <script>
          var ytInitialPlayerResponse = {
            "videoDetails": {
              "videoId": "r-6570POcTg",
              "title": "Just Give Me A Reason, All Of Me, Easy On Me (Lyrics) - P!nk, Nate Ruess",
              "author": "Melo Mosaic",
              "shortDescription": "Right from the start, you were a thief...",
              "keywords": ["just give me a reason", "just give me a reason lyrics"]
            },
            "microformat": { "playerMicroformatRenderer": { "category": "People & Blogs" } }
          };
          var ytInitialData = {
            "engagementPanels": [{
              "engagementPanelSectionListRenderer": {
                "content": {
                  "structuredDescriptionContentRenderer": {
                    "items": [{
                      "horizontalCardListRenderer": {
                        "cards": [
                          { "videoAttributeViewModel": { "title": "Just Give Me a Reason", "subtitle": "P!NK" } },
                          { "videoAttributeViewModel": { "title": "All of Me (Radio Edit)", "subtitle": "John Legend" } }
                        ],
                        "footerButton": {
                          "buttonViewModel": {
                            "iconName": "MUSIC",
                            "onTap": { "innertubeCommand": { "browseEndpoint": { "browseId": "UC-9-kyTW8ZkZNDHQJ6FgpwQ" } } }
                          }
                        }
                      }
                    }]
                  }
                }
              }
            }]
          };
        </script>
      </body></html>
    `;
    const parsedMusic = parseYouTubeWatchHtml(watchHtmlMusic);
    expect(parsedMusic.category).toBe('Music');
    expect(parsedMusic.tags).toContain('Music');

    const musicRule = createNewRule({
      name: 'music',
      type: 'filter',
      keywords: ['music'],
      threshold: 0.65,
    });
    const evalMusic = evaluateRulesHybrid({
      videoId: 'r-6570POcTg',
      surface: 'feed',
      ruleSetHash: 'h-music-attr',
      combinedText: `${parsedMusic.title} — ${parsedMusic.channelName}`,
      titleText: parsedMusic.title,
      channelText: parsedMusic.channelName,
      descriptionLines: sanitizeVideoDescription(parsedMusic.description).lines,
      tags: sanitizeVideoTags(parsedMusic.tags, parsedMusic.description),
      category: parsedMusic.category ?? undefined,
      rules: [musicRule],
      ruleEmbeddingsMap: new Map(),
      inferenceMs: 1,
      fromCache: false,
    });
    expect(evalMusic.topFilter?.matchSource).toBe('category');
    expect(evalMusic.topFilter?.matchedExcerpt).toBe('Music');
    expect(evalMusic.topFilter?.score).toBeGreaterThanOrEqual(0.9);

    // 3. Incidental background BGM Content-ID credit on a travel vlog must NOT be classified as Music
    const vlogInitialData = {
      engagementPanels: [
        {
          engagementPanelSectionListRenderer: {
            content: {
              structuredDescriptionContentRenderer: {
                items: [
                  {
                    horizontalCardListRenderer: {
                      cards: [
                        {
                          videoAttributeViewModel: {
                            title: 'Midnight Stroll',
                            subtitle: 'Chillhop Station',
                          },
                        },
                      ],
                      footerButton: {
                        buttonViewModel: {
                          iconName: 'MUSIC',
                          onTap: {
                            innertubeCommand: {
                              browseEndpoint: { browseId: 'UC-9-kyTW8ZkZNDHQJ6FgpwQ' },
                            },
                          },
                        },
                      },
                    },
                  },
                ],
              },
            },
          },
        },
      ],
    };
    expect(
      extractVerifiedMusicCategoryFromInitialData(
        vlogInitialData,
        '24 Hours in Kyoto | Japan Travel Vlog',
        'Alice Travels'
      )
    ).toBeNull();

    // 4. Sandbox URL bundle enriches category via /next even when includeCaptions is false (e.g. Highlighter rule)
    const mockFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/youtubei/v1/player')) {
        return new Response(
          JSON.stringify({
            videoDetails: {
              videoId: 'r65Sandbox1',
              title: 'Just Give Me A Reason (Lyrics) - P!nk',
              author: 'Melo Mosaic',
              shortDescription: 'Right from the start',
              keywords: ['just give me a reason lyrics'],
            },
            microformat: { playerMicroformatRenderer: { category: 'People & Blogs' } },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('i.ytimg.com')) {
        return new Response(new Uint8Array([255, 216, 255]), {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
        });
      }
      if (url.includes('/youtubei/v1/next')) {
        return new Response(
          JSON.stringify({
            engagementPanels: [
              {
                engagementPanelSectionListRenderer: {
                  content: {
                    structuredDescriptionContentRenderer: {
                      items: [
                        {
                          horizontalCardListRenderer: {
                            cards: [
                              {
                                videoAttributeViewModel: {
                                  title: 'Just Give Me a Reason',
                                  subtitle: 'P!NK',
                                },
                              },
                            ],
                            footerButton: {
                              buttonViewModel: {
                                iconName: 'MUSIC',
                                onTap: {
                                  innertubeCommand: {
                                    browseEndpoint: { browseId: 'UC-9-kyTW8ZkZNDHQJ6FgpwQ' },
                                  },
                                },
                              },
                            },
                          },
                        },
                      ],
                    },
                  },
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('', { status: 404 });
    });

    try {
      const bundle = await fetchYouTubeVideoBundle('https://www.youtube.com/watch?v=r65Sandbox1', {
        includeCaptions: false,
      });
      expect('error' in bundle).toBe(false);
      if (!('error' in bundle)) {
        expect(bundle.category).toBe('Music');
        expect(bundle.tags).toContain('Music');
      }
    } finally {
      mockFetch.mockRestore();
    }
  });

  it('enriches live /results & /watch cards via musicVideoType and cached fetchCardMusicAttribution', async () => {
    let nextCalls = 0;
    const mockFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const bodyStr = String(init?.body ?? '');
      if (url.includes('/youtubei/v1/player') && bodyStr.includes('omvMusic001')) {
        return new Response(
          JSON.stringify({
            videoDetails: {
              videoId: 'omvMusic001',
              title: 'Daft Punk - One More Time',
              author: 'Daft Punk',
              shortDescription: 'Official audio',
              musicVideoType: 'MUSIC_VIDEO_TYPE_ATV',
            },
            microformat: { playerMicroformatRenderer: { category: 'Entertainment' } },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/youtubei/v1/player') && bodyStr.includes('ugcMusic002')) {
        return new Response(
          JSON.stringify({
            videoDetails: {
              videoId: 'ugcMusic002',
              title: 'Easy On Me - Adele',
              author: 'Acoustic Sessions',
              shortDescription: 'Acoustic session',
              keywords: ['easy on me', 'adele'],
            },
            microformat: { playerMicroformatRenderer: { category: 'People & Blogs' } },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/youtubei/v1/next') && bodyStr.includes('ugcMusic002')) {
        nextCalls++;
        return new Response(
          JSON.stringify({
            engagementPanels: [
              {
                engagementPanelSectionListRenderer: {
                  content: {
                    structuredDescriptionContentRenderer: {
                      items: [
                        {
                          horizontalCardListRenderer: {
                            cards: [
                              {
                                videoAttributeViewModel: {
                                  title: 'Easy On Me',
                                  subtitle: 'Adele',
                                },
                              },
                            ],
                            footerButton: {
                              buttonViewModel: {
                                iconName: 'MUSIC',
                                onTap: {
                                  innertubeCommand: {
                                    browseEndpoint: { browseId: 'UC-9-kyTW8ZkZNDHQJ6FgpwQ' },
                                  },
                                },
                              },
                            },
                          },
                        },
                      ],
                    },
                  },
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('', { status: 404 });
    });

    try {
      // 1. Official musicVideoType promotes "Entertainment" upload directly to "Music" on first /player call
      const omvMeta = await fetchVideoMetadataForCard('omvMusic001');
      expect(omvMeta?.category).toBe('Music');
      expect(omvMeta?.tags).toContain('Music');

      // 2. Generic "People & Blogs" music upload upgrades to "Music" via fetchCardMusicAttribution and caches it
      const ugcMeta = await fetchVideoMetadataForCard('ugcMusic002');
      expect(ugcMeta?.category).toBeNull();
      const promoted = await fetchCardMusicAttribution('ugcMusic002', ugcMeta);
      expect(promoted).toBe('Music');
      expect(nextCalls).toBe(1);
      expect(getCachedCardMetadata('ugcMusic002')?.category).toBe('Music');
      expect(getCachedCardMetadata('ugcMusic002')?.tags).toContain('Music');

      // Repeated call uses RAM cache with zero extra /next requests
      const promotedAgain = await fetchCardMusicAttribution('ugcMusic002');
      expect(promotedAgain).toBe('Music');
      expect(nextCalls).toBe(1);
    } finally {
      mockFetch.mockRestore();
    }
  });

  it('prefers canonical mqdefault.jpg over /results hq720.jpg and an_webp hover previews so CLIP scores match Sandbox 100%, while keeping oar2.jpg for Shorts', async () => {
    const requestedUrls: string[] = [];
    const mockFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      return new Response(new Uint8Array([255, 216, 255]), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    });

    try {
      // 1. Search /results hq720.jpg?sqp=... fetches canonical mqdefault.jpg (identical to Sandbox)
      await fetchThumbnailAsBase64(
        'https://i.ytimg.com/vi/TnT9eQqZpeg/hq720.jpg?sqp=-oaymwEcCNAFEJQDSFXyq4qpAw4IARUAAIhCGAFwAcABBg==',
        'TnT9eQqZpeg'
      );
      expect(requestedUrls[0]).toBe('https://i.ytimg.com/vi/TnT9eQqZpeg/mqdefault.jpg');

      // 2. Animated hover preview /an_webp/ also resolves videoId and fetches canonical mqdefault.jpg
      requestedUrls.length = 0;
      await fetchThumbnailAsBase64(
        'https://i.ytimg.com/an_webp/animWebp001/mqdefault_6s.webp?du=3000'
      );
      expect(requestedUrls[0]).toBe('https://i.ytimg.com/vi/animWebp001/mqdefault.jpg');

      // 3. Vertical 9:16 Short poster oar2.jpg stays preferred over pillarboxed mqdefault.jpg
      requestedUrls.length = 0;
      await fetchThumbnailAsBase64(
        'https://i.ytimg.com/vi/shortOar001/oar2.jpg',
        'shortOar001'
      );
      expect(requestedUrls[0]).toBe('https://i.ytimg.com/vi/shortOar001/oar2.jpg');
    } finally {
      mockFetch.mockRestore();
    }
  });

  it('strips non-speech caption stage cues (e.g. [संगीत], [Music], [Applause], ♪) and suppresses live-action TV serial false positives on "anime"', () => {
    // 1. Multilingual ASR stage/sound cues are stripped cleanly while preserving spoken dialogue & sung lyrics
    expect(stripCaptionStageCues('[संगीत]')).toBe('');
    expect(stripCaptionStageCues('[Music] [Applause]')).toBe('');
    expect(stripCaptionStageCues('［音楽］ ♪ ♫')).toBe('');
    expect(stripCaptionStageCues('♪ Never gonna give you up ♪')).toBe('Never gonna give you up');
    expect(stripCaptionStageCues('>> [संगीत] मुकम्मल ड्रामा देखिए')).toBe('मुकम्मल ड्रामा देखिए');

    const json3WithCues = JSON.stringify({
      events: [
        { tStartMs: 58000, dDurationMs: 2500, segs: [{ utf8: '[संगीत]' }] },
        { tStartMs: 61000, dDurationMs: 3000, segs: [{ utf8: '♪ ♪' }] },
        { tStartMs: 65000, dDurationMs: 3000, segs: [{ utf8: '[Music] कुछ रिश्ते खून से लिखे जाते हैं' }] },
      ],
    });
    const parsed = parseCaptions(json3WithCues, 'json3');
    expect(parsed).toHaveLength(1);
    expect(parsed[0].text).toBe('कुछ रिश्ते खून से लिखे जाते हैं');

    // Pre-parsed Innertube transcript cues also strip pure stage-cue entries during windowing
    const windows = buildCaptionWindows([
      { startSec: 10, endSec: 13, text: '[संगीत]' },
      { startSec: 14, endSec: 17, text: 'Dialogue line' },
    ]);
    expect(windows).toHaveLength(1);
    expect(windows[0].text).toBe('Dialogue line');

    // 2. Competing content-topic sibling calibration suppresses live-action Pakistani/South Asian TV drama
    //    descriptions & tags against "anime" below Broad (52%) and Balanced (65%), while preserving
    //    genuine anime matches and dual-topic / geo+topic videos.
    expect(
      calibrateTextWithContext(
        0.408,
        {
          uiMax: 0.25,
          hubBaseline: 0.282,
          topicSiblingMax: 0.365,
          topicSiblingSecond: 0.313,
          geoSiblingMax: null,
          geoSiblingSecond: null,
        },
        'description'
      )
    ).toBeLessThan(0.5);

    // Genuine dual-topic title ("Minecraft Peaceful Piano Soundtrack" vs "music") stays unpenalized via topicSiblingSecond
    expect(
      calibrateTextWithContext(
        0.58,
        {
          uiMax: 0.2,
          hubBaseline: 0.22,
          topicSiblingMax: 0.54,
          topicSiblingSecond: 0.26,
          geoSiblingMax: null,
          geoSiblingSecond: null,
        },
        'title'
      )
    ).toBeGreaterThanOrEqual(0.85);

    // End-to-end evaluateRulesHybrid check on live-action drama metadata (MmMt7OTrPr8 pattern)
    const animeVec = l2Normalize(new Float32Array([1, 0, 0, 0]));
    const tvDramaTopicVec = l2Normalize(new Float32Array([0.38, 0.925, 0, 0])); // cosine(anime, tvDrama) = 0.38 < 0.41
    const sportsTopicVec = l2Normalize(new Float32Array([0.1, 0, 0.995, 0]));
    const dramaTitleVec = l2Normalize(new Float32Array([0.33, 0.35, 0.1, 0.87]));
    const dramaDescVec = l2Normalize(new Float32Array([0.4, 0.42, 0.12, 0.806]));
    const dramaTagsVec = l2Normalize(new Float32Array([0.41, 0.45, 0.1, 0.787]));

    const animeBroadRule = createNewRule({
      name: 'anime',
      type: 'filter',
      keywords: ['anime'],
      threshold: 0.52,
    });

    const dramaEval = evaluateRulesHybrid({
      videoId: 'MmMt7OTrPr8',
      surface: 'watch',
      ruleSetHash: 'h-drama',
      combinedText: 'Mujhe Nikkah Qubool Hai | Dar E Nijaat | Sheheryar Munawar | ARY Digital — ARY Digital HD',
      titleText: 'Mujhe Nikkah Qubool Hai | Dar E Nijaat | Sheheryar Munawar | ARY Digital',
      channelText: 'ARY Digital HD',
      descriptionLines: [
        'Watch the latest Pakistani drama now on ARY Digital.',
        'Dar-e-Nijaat Episode 33 | Sheheryar Munawar | Dur-e-fishan Saleem.',
      ],
      tags: ['Dar e Nijaat Episode 33', 'Pakistani Drama', 'Urdu Drama', 'ARY Digital'],
      category: 'Entertainment',
      rules: [animeBroadRule],
      textEmbedding: dramaTitleVec,
      descriptionEmbedding: dramaDescVec,
      tagsEmbedding: dramaTagsVec,
      textCalibrationContext: {
        topicAnchorVectors: [tvDramaTopicVec, sportsTopicVec],
      },
      ruleEmbeddingsMap: new Map([
        [animeBroadRule.id, { textVectors: [animeVec], visualVectors: [] }],
      ]),
      inferenceMs: 2,
      fromCache: false,
    });

    expect(dramaEval.topFilter).toBeNull();
    expect(dramaEval.allMatches).toHaveLength(0);
  });

  it('fetches deduplicated cover + mid-video keyframes (mqdefault + mq1..mq3) and scores multi-frame imageEmbeddings consistently across feed and watch', async () => {
    const requestedUrls: string[] = [];
    const mockFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      // Simulate mq2.jpg being byte-identical to mqdefault.jpg while mq1.jpg and mq3.jpg are distinct keyframes
      const payload =
        url.endsWith('/mq1.jpg')
          ? new Uint8Array([255, 216, 255, 1])
          : url.endsWith('/mq3.jpg')
            ? new Uint8Array([255, 216, 255, 3])
            : new Uint8Array([255, 216, 255, 0]);
      return new Response(payload, {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    });

    try {
      const frames = await fetchVideoThumbnailsAsBase64(
        'https://i.ytimg.com/vi/nJN1L3gyyC4/hq720.jpg',
        'nJN1L3gyyC4'
      );
      expect(requestedUrls).toEqual(
        expect.arrayContaining([
          'https://i.ytimg.com/vi/nJN1L3gyyC4/mqdefault.jpg',
          'https://i.ytimg.com/vi/nJN1L3gyyC4/mq1.jpg',
          'https://i.ytimg.com/vi/nJN1L3gyyC4/mq2.jpg',
          'https://i.ytimg.com/vi/nJN1L3gyyC4/mq3.jpg',
        ])
      );
      // Duplicate mq2.jpg (identical bytes to mqdefault.jpg) is collapsed cleanly to 3 unique frames
      expect(frames).toHaveLength(3);
    } finally {
      mockFetch.mockRestore();
    }

    // Ambiguous cover frame (40%) + clear anime mid-video keyframe (68%) matches identically on feed and watch
    const animeVisVec = l2Normalize(new Float32Array([1, 0, 0]));
    const coverFrameVec = l2Normalize(new Float32Array([0.21, 0.978, 0])); // ~40%
    const midVideoKeyframeVec = l2Normalize(new Float32Array([0.26, 0.965, 0])); // ~71%
    const animeRule = createNewRule({
      name: 'anime',
      type: 'filter',
      keywords: ['anime'],
      threshold: 0.65,
    });

    const feedRes = evaluateRulesHybrid({
      videoId: 'nJN1L3gyyC4',
      surface: 'feed',
      ruleSetHash: 'h-njn',
      combinedText: 'Itachi Making Boiled Eggs While Using The Sharingan! — Hataco',
      titleText: 'Itachi Making Boiled Eggs While Using The Sharingan!',
      channelText: 'Hataco',
      rules: [animeRule],
      imageEmbedding: coverFrameVec,
      imageEmbeddings: [coverFrameVec, midVideoKeyframeVec],
      ruleEmbeddingsMap: new Map([[animeRule.id, { textVectors: [], visualVectors: [animeVisVec] }]]),
      inferenceMs: 3,
      fromCache: false,
    });
    const watchRes = evaluateRulesHybrid({
      videoId: 'nJN1L3gyyC4',
      surface: 'watch',
      ruleSetHash: 'h-njn',
      combinedText: 'Itachi Making Boiled Eggs While Using The Sharingan! — Hataco',
      titleText: 'Itachi Making Boiled Eggs While Using The Sharingan!',
      channelText: 'Hataco',
      rules: [animeRule],
      imageEmbedding: coverFrameVec,
      imageEmbeddings: [coverFrameVec, midVideoKeyframeVec],
      ruleEmbeddingsMap: new Map([[animeRule.id, { textVectors: [], visualVectors: [animeVisVec] }]]),
      inferenceMs: 3,
      fromCache: false,
    });

    expect(feedRes.topFilter).not.toBeNull();
    expect(feedRes.topFilter?.matchDetail).toBe('Video keyframe');
    expect(feedRes.topFilter?.score).toBeGreaterThanOrEqual(0.65);
    expect(watchRes.topFilter?.score).toBe(feedRes.topFilter?.score);
  });

  it('strips YouTube Art Track boilerplate and applies centroid debiasing so stylized song titles do not match "anime"', () => {
    // 1. Auto-generated "Topic" Art Track boilerplate lines are removed from descriptions
    const artTrack = sanitizeVideoDescription(
      [
        'Provided to YouTube by Warner Records',
        '',
        'Iridescent · Linkin Park',
        '',
        '℗ 2010 Warner Records Inc.',
        '',
        'Released on: 2010-09-08',
        '',
        'Auto-generated by YouTube.',
      ].join('\n')
    );
    expect(artTrack.lines).toEqual(['Iridescent · Linkin Park']);

    // 2. A high debiased cosine leaves genuine matches untouched, while a low debiased cosine
    //    (spurious shared-cone alignment on stylized titles like "Iridescent") caps confidence below Balanced.
    const baseMetrics = {
      uiMax: 0.3,
      hubBaseline: 0.2,
      geoSiblingMax: null,
      geoSiblingSecond: null,
    };
    const spurious = calibrateTextWithContext(0.4, { ...baseMetrics, debiasedCosine: 0.23 }, 'title');
    const genuine = calibrateTextWithContext(0.48, { ...baseMetrics, debiasedCosine: 0.47 }, 'title');
    expect(spurious).toBeLessThan(0.52);
    expect(genuine).toBeGreaterThanOrEqual(0.8);

    // 3. Channel names are never affected by centroid debiasing
    expect(
      calibrateTextWithContext(0.64, { ...baseMetrics, hubBaseline: 0.34, debiasedCosine: 0.1 }, 'channel')
    ).toBeGreaterThanOrEqual(0.88);

    // 4. Geographic rules (e.g. "Italia" vs "Venice and Florence Travel Guide") are exempt
    //    from competing content-topic penalties (`topicSiblingMax`) and centroid debiasing.
    expect(
      calibrateTextWithContext(
        0.455,
        {
          uiMax: 0.25,
          hubBaseline: 0.22,
          debiasedCosine: 0.2,
          topicSiblingMax: 0.56,
          topicSiblingSecond: 0.22,
          geoSiblingMax: 0.36,
          geoSiblingSecond: 0.31,
        },
        'title'
      )
    ).toBeGreaterThanOrEqual(0.7);
  });

  it('rescues real topical prose after leading Subscribe CTAs and detects YouTube Search music-note badges for generic-category videos', async () => {
    // 1. Descriptions starting with a "Subscribe ...: <url>" opener keep trailing topic prose
    const rescued = sanitizeVideoDescription(
      "Subscribe to Funimation's YouTube Channel for trailers, clips & more: https://weareani.me/sjvgdsLiSA is performing the series' opening theme song \"Gurenge\" (紅蓮華). Join us in watching 'Demon Slayer' on FunimationNow: https://weareani.me/DemonSlayerStream#DemonSlayer"
    );
    expect(rescued.lines.join(' ')).toContain('opening theme song');
    expect(rescued.lines.join(' ')).toContain('Demon Slayer');

    // Pure CTA-only subscribe lines remain stripped
    expect(sanitizeVideoDescription('Subscribe and hit the bell for more!').lines).toEqual([]);
    expect(sanitizeVideoDescription('Subscribe to my channel: https://youtube.com/@foo').lines).toEqual([]);

    // 2. Language-independent music-note / AUDIO_BADGE / RD<videoId> detection ignores non-music episodes
    const detected = extractMusicVideoIdsFromYouTubeData({
      contents: [
        {
          videoRenderer: {
            videoId: 'pmanD_s7G3U',
            thumbnailOverlays: [
              { thumbnailOverlayTimeStatusRenderer: { icon: { iconType: 'MUSIC' } } },
            ],
            navigationEndpoint: {
              watchEndpoint: { videoId: 'pmanD_s7G3U', playlistId: 'RDpmanD_s7G3U' },
            },
          },
        },
        {
          lockupViewModel: {
            contentId: 'lockMusic01',
            contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
            contentImage: {
              thumbnailViewModel: {
                overlays: [
                  {
                    thumbnailOverlayBadgeViewModel: {
                      thumbnailBadges: [
                        {
                          thumbnailBadgeViewModel: {
                            icon: { sources: [{ clientResource: { imageName: 'MUSIC' } }] },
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
        {
          videoRenderer: {
            videoId: 'n53gUiJDmXo',
            thumbnailOverlays: [{ thumbnailOverlayTimeStatusRenderer: {} }],
            navigationEndpoint: { watchEndpoint: { videoId: 'n53gUiJDmXo' } },
          },
        },
      ],
    });
    expect(detected.has('pmanD_s7G3U')).toBe(true);
    expect(detected.has('lockMusic01')).toBe(true);
    expect(detected.has('n53gUiJDmXo')).toBe(false);

    // 3. Server-side /youtubei/v1/search fallback promotes generic "Entertainment" music videos in Sandbox & cards
    const mockFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const body = String(init?.body ?? '');
      if (url.includes('i.ytimg.com')) {
        return new Response(new Uint8Array([255, 216, 255]), {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
        });
      }
      if (url.includes('/youtubei/v1/player') && body.includes('pmanD_s7G3U')) {
        return new Response(
          JSON.stringify({
            playabilityStatus: { status: 'OK' },
            videoDetails: {
              videoId: 'pmanD_s7G3U',
              title: 'Demon Slayer | OP | "Gurenge" by LiSA HD',
              author: 'animelab',
              shortDescription:
                "Subscribe to Funimation's YouTube Channel: https://weareani.me/sjvgds LiSA performs Gurenge opening theme song.",
              keywords: ['Anime'],
            },
            microformat: { playerMicroformatRenderer: { category: 'Entertainment' } },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/youtubei/v1/search') && body.includes('pmanD_s7G3U')) {
        return new Response(
          JSON.stringify({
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
                                videoId: 'pmanD_s7G3U',
                                thumbnailOverlays: [
                                  { thumbnailOverlayTimeStatusRenderer: { icon: { iconType: 'MUSIC' } } },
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
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('', { status: 404 });
    });

    try {
      const bundle = await fetchYouTubeVideoBundle('https://www.youtube.com/watch?v=pmanD_s7G3U', {
        includeCaptions: true,
      });
      expect('error' in bundle).toBe(false);
      if (!('error' in bundle)) {
        expect(bundle.category).toBe('Music');
        expect(bundle.tags).toContain('Music');
        expect(bundle.captionsStatus).toBe('no_tracks');
      }

      const promoted = await fetchCardMusicAttribution('pmanD_s7G3U');
      expect(promoted).toBe('Music');
    } finally {
      mockFetch.mockRestore();
    }
  });

  it('prioritizes English/UI caption tracks beyond index 3, reports blocked tracks clearly, and reuses preCapturedCaptions', async () => {
    const ordered = prioritizeCaptionTracks([
      { baseUrl: 'https://www.youtube.com/api/timedtext?lang=ar', languageCode: 'ar', name: 'Arabic' },
      { baseUrl: 'https://www.youtube.com/api/timedtext?lang=zh', languageCode: 'zh-Hans', name: 'Chinese' },
      { baseUrl: 'https://www.youtube.com/api/timedtext?lang=fr', languageCode: 'fr', name: 'French' },
      { baseUrl: 'https://www.youtube.com/api/timedtext?lang=cs', languageCode: 'cs', name: 'Czech' },
      { baseUrl: 'https://www.youtube.com/api/timedtext?lang=en-asr', languageCode: 'en', name: 'English (auto)', kind: 'asr' },
      { baseUrl: 'https://www.youtube.com/api/timedtext?lang=en', languageCode: 'en', name: 'English' },
    ]);
    expect(ordered[0].languageCode).toBe('en');
    expect(ordered[0].kind).toBeUndefined();

    // 1. When tracks exist (e.g. ANDROID has zh, en) but /api/timedtext returns HTTP 429,
    //    report captionsStatus='fetch_blocked' & availableCaptionLangs (and retry later when unblocked).
    const mockBlocked = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const body = String(init?.body ?? '');
      if (url.includes('i.ytimg.com')) {
        return new Response(new Uint8Array([255, 216, 255]), {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
        });
      }
      if (url.includes('/youtubei/v1/player') && body.includes('capBlk00001')) {
        return new Response(
          JSON.stringify({
            playabilityStatus: { status: 'OK' },
            videoDetails: {
              videoId: 'capBlk00001',
              title: 'Captioned Song Video',
              author: 'Artist',
              shortDescription: 'Official release',
            },
            microformat: { playerMicroformatRenderer: { category: 'Music' } },
            captions: {
              playerCaptionsTracklistRenderer: {
                captionTracks: [
                  { baseUrl: 'https://www.youtube.com/api/timedtext?v=capBlk00001&lang=zh', languageCode: 'zh' },
                  { baseUrl: 'https://www.youtube.com/api/timedtext?v=capBlk00001&lang=en', languageCode: 'en' },
                ],
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/api/timedtext')) {
        return new Response('Too Many Requests', { status: 429 });
      }
      return new Response('', { status: 404 });
    });

    try {
      const blockedBundle = await fetchYouTubeVideoBundle('https://www.youtube.com/watch?v=capBlk00001', {
        includeCaptions: true,
      });
      expect('error' in blockedBundle).toBe(false);
      if (!('error' in blockedBundle)) {
        expect(blockedBundle.captionsStatus).toBe('fetch_blocked');
        expect(blockedBundle.availableCaptionLangs).toEqual(['zh', 'en']);
      }

      // 2. When preCapturedCaptions from an open /watch tab are passed, bypass blocked timedtext!
      const reused = await fetchYouTubeVideoBundle('https://www.youtube.com/watch?v=capBlk00001', {
        includeCaptions: true,
        preCapturedCaptions: {
          tracks: [{ baseUrl: 'https://www.youtube.com/api/timedtext?v=capBlk00001&lang=en', languageCode: 'en', name: 'English' }],
          cues: [{ startSec: 12, endSec: 16, text: 'Singing the chorus together' }],
        },
      });
      expect('error' in reused).toBe(false);
      if (!('error' in reused)) {
        expect(reused.captionsStatus).toBe('fetched');
        expect(reused.captionLanguage).toBe('en');
        expect(reused.captionCues?.[0].text).toBe('Singing the chorus together');
      }
    } finally {
      mockBlocked.mockRestore();
    }
  });
});
