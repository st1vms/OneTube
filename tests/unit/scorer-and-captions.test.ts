import { describe, expect, it } from 'vitest';
import {
  buildCaptionWindows,
  parseCaptions,
  parseJson3Captions,
  parseXmlCaptions,
} from '../../src/offscreen/caption-parser';
import {
  calibrateCosineToConfidence,
  evaluateRulesHybrid,
  evaluateSingleModality,
  l2Normalize,
} from '../../src/offscreen/scorer';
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
  it('calibrates CLIP/SigLIP image-text cosines into intuitive confidence scores', () => {
    const weak = calibrateCosineToConfidence(0.08, 'image_text');
    const strong = calibrateCosineToConfidence(0.26, 'image_text');
    expect(weak).toBeLessThan(0.25);
    expect(strong).toBeGreaterThan(0.85);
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

    const ruleMap = new Map<string, Float32Array[]>([
      [filterRule.id, [spiderVec]],
      [boostA.id, [natureVec]],
      [boostB.id, [docVec]],
    ]);

    // Image matches spider visually (cosine ~0.32 -> calibrated > 0.95), orthogonal to nature/doc
    const imageVec = l2Normalize(new Float32Array([0.32, 0, 0, 0.947]));
    // Text matches nature moderately (cosine ~0.68 -> calibrated ~0.79), while "documentary" is exact 0.98
    const textVec = l2Normalize(new Float32Array([0, 0.68, 0.73, 0]));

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
    const frameVec = l2Normalize(new Float32Array([0.3, 0.95, 0]));
    const frameMatch = evaluateSingleModality(
      [watchFilter],
      'watch',
      'video_frame',
      frameVec,
      undefined,
      new Map([[watchFilter.id, [kwVec]]]),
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
});
