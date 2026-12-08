import { describe, expect, it } from 'vitest';
import { computeKeywordsHash, createNewRule } from '../../src/shared/storage';
import {
  matchRuleDeterministic,
  meetsThreshold,
  normalizeMultilingualText,
  normalizeThreshold,
  scoreKeywordAgainstText,
} from '../../src/shared/text-matcher';
import { DEFAULT_RULE_THRESHOLD, getSensitivityPresetKey, SENSITIVITY_PRESETS } from '../../src/shared/types';

describe('Multilingual Stage 0 Text Matcher', () => {
  it('normalizes diacritics and punctuation across European languages', () => {
    expect(normalizeMultilingualText('Politica & Caffè: Perché?!')).toBe(
      'politica caffe perche'
    );
    expect(normalizeMultilingualText('Überraschung für München')).toBe(
      'uberraschung fur munchen'
    );
  });

  it('matches exact keywords with diacritic insensitivity', () => {
    expect(scoreKeywordAgainstText('política', 'Ultime notizie di politica italiana')).toBeGreaterThanOrEqual(
      0.95
    );
  });

  it('matches CJK / Japanese / Chinese substrings without spaces', () => {
    expect(scoreKeywordAgainstText('猫', 'かわいい猫の動画まとめ')).toBeGreaterThanOrEqual(0.95);
    expect(scoreKeywordAgainstText('政治', '最新政治新闻分析')).toBeGreaterThanOrEqual(0.95);
    expect(scoreKeywordAgainstText('料理', '最新政治新闻分析')).toBe(0);
  });

  it('matches Cyrillic and Arabic scripts', () => {
    expect(scoreKeywordAgainstText('программирование', 'Уроки программирование Rust')).toBeGreaterThanOrEqual(
      0.95
    );
    expect(scoreKeywordAgainstText('برمجة', 'تعلم برمجة المواقع')).toBeGreaterThanOrEqual(0.95);
  });

  it('supports minor typo tolerance on longer words without false positives on short words', () => {
    expect(scoreKeywordAgainstText('tarantula', 'Giant tarantla spotted')).toBeGreaterThanOrEqual(
      0.75
    );
    expect(scoreKeywordAgainstText('tarantula', 'Giant tarantla spotted')).toBeLessThan(0.8);
    // Unrelated short/medium words must NEVER match via 1-edit typo or shorter-token prefix
    expect(scoreKeywordAgainstText('fight', 'Late night vlog right now')).toBe(0);
    expect(scoreKeywordAgainstText('sport', 'New YouTube short uploaded')).toBe(0);
    expect(scoreKeywordAgainstText('cooking', 'Looking at my desk setup')).toBe(0);
    expect(scoreKeywordAgainstText('money', 'Cute monkey eating honey')).toBe(0);
    expect(scoreKeywordAgainstText('food', 'foo bar baz')).toBe(0);
    // Plurals and forward stems still work cleanly
    expect(scoreKeywordAgainstText('spider', 'Giant spiders documentary')).toBeGreaterThanOrEqual(0.9);
    expect(scoreKeywordAgainstText('spoilers', 'Huge spoiler warning')).toBeGreaterThanOrEqual(0.9);
  });

  it('matches short acronyms like AI, A.I., and Italian elisions without matching lowercase Italian preposition "ai"', () => {
    expect(scoreKeywordAgainstText('AI', 'Oggi parliamo di AI e lavoro')).toBeGreaterThanOrEqual(
      0.95
    );
    expect(scoreKeywordAgainstText('AI', 'The rise of A.I. systems')).toBeGreaterThanOrEqual(0.95);
    expect(scoreKeywordAgainstText('AI', "Il futuro dell'AI nel 2026")).toBeGreaterThanOrEqual(
      0.95
    );
    // All-lowercase captions (e.g. auto-generated YouTube CC) still match
    expect(scoreKeywordAgainstText('AI', 'today we talk about ai models')).toBeGreaterThanOrEqual(
      0.95
    );
    // Mixed-case Italian titles containing the preposition "ai" must NOT false-positive
    expect(scoreKeywordAgainstText('AI', 'Rispondo ai commenti degli iscritti')).toBe(0);
    expect(scoreKeywordAgainstText('AI', 'Sfida ai fornelli con mia nonna')).toBe(0);
    expect(scoreKeywordAgainstText('AI', 'Consigli ai principianti')).toBe(0);
  });

  it('matches joined/spaced compounds, hashtags, and Roman/Arabic sequel numbers without false positives', () => {
    expect(scoreKeywordAgainstText('gta VI', 'GTAVI Official Trailer 2')).toBeGreaterThanOrEqual(
      0.95
    );
    expect(scoreKeywordAgainstText('GTAVI', 'New GTA VI Gameplay Leak')).toBeGreaterThanOrEqual(
      0.95
    );
    expect(scoreKeywordAgainstText('gta 6', 'GTA6 Release Date')).toBeGreaterThanOrEqual(0.95);
    expect(scoreKeywordAgainstText('gta 6', '#GTA6News Everything We Know')).toBeGreaterThanOrEqual(
      0.9
    );
    expect(scoreKeywordAgainstText('gta 6', 'GTAVI Official Trailer')).toBeGreaterThanOrEqual(0.95);
    expect(scoreKeywordAgainstText('gta VI', 'GTA6 Leak Explained')).toBeGreaterThanOrEqual(0.95);
    expect(scoreKeywordAgainstText('GTA6', 'GTA VI Gameplay')).toBeGreaterThanOrEqual(0.95);
    expect(scoreKeywordAgainstText('spider man', 'SpiderMan 2 Review')).toBeGreaterThanOrEqual(
      0.95
    );
    expect(
      scoreKeywordAgainstText('Grand Theft Auto VI', 'Grand Theft AutoVI trailer')
    ).toBeGreaterThanOrEqual(0.95);
    // Must not false-positive inside unrelated words or different numbers
    expect(scoreKeywordAgainstText('gta 6', 'GTA60 concept car')).toBe(0);
    expect(scoreKeywordAgainstText('AI', 'Training my dog in Spain')).toBe(0);
    expect(scoreKeywordAgainstText('cat', 'Education Documentary')).toBe(0);
  });

  it('respects rule threshold and enabled flag', () => {
    const rule = createNewRule({
      name: 'Rust Boost',
      type: 'highlighter',
      keywords: ['rust programming'],
      threshold: 0.75,
      glowColor: '#38bdf8',
    });

    const hit = matchRuleDeterministic(rule, 'Complete Rust Programming Tutorial 2026');
    expect(hit).not.toBeNull();
    expect(hit?.ruleName).toBe('Rust Boost');
    expect(hit?.glowColor).toBe('#38bdf8');

    const disabledHit = matchRuleDeterministic({ ...rule, enabled: false }, 'Rust Programming');
    expect(disabledHit).toBeNull();
  });

  it('aligns meetsThreshold with rounded percentage UI comparisons and exposes Balanced 70% / Strict 85% presets', () => {
    expect(DEFAULT_RULE_THRESHOLD).toBe(0.7);
    expect(normalizeThreshold(Number.NaN)).toBe(0.7);
    expect(SENSITIVITY_PRESETS.find((p) => p.key === 'balanced')?.value).toBe(0.7);
    expect(SENSITIVITY_PRESETS.find((p) => p.key === 'strict')?.value).toBe(0.85);
    expect(SENSITIVITY_PRESETS.find((p) => p.key === 'broad')?.value).toBe(0.52);

    // Preset mapping covers both new (70%/85%) and legacy (65%/80%) saved rules cleanly
    expect(getSensitivityPresetKey(0.85)).toBe('strict');
    expect(getSensitivityPresetKey(0.8)).toBe('strict');
    expect(getSensitivityPresetKey(0.7)).toBe('balanced');
    expect(getSensitivityPresetKey(0.65)).toBe('balanced');
    expect(getSensitivityPresetKey(0.52)).toBe('broad');

    expect(meetsThreshold(0.7, 0.7)).toBe(true);
    expect(meetsThreshold(0.695, 0.7)).toBe(true);
    expect(meetsThreshold(0.6949, 0.7)).toBe(false);
    expect(meetsThreshold(0.845, 0.85)).toBe(true);
    expect(meetsThreshold(0.8449, 0.85)).toBe(false);
    // Floating-point range slider inaccuracies still match equal UI percentages
    expect(meetsThreshold(0.7, 0.7000000000000001)).toBe(true);
    // Threshold 0 (probe mode) matches any positive score
    expect(meetsThreshold(0.01, 0)).toBe(true);
    expect(meetsThreshold(0, 0)).toBe(false);
    // 96%+ still blocks capped AI scores (0.95 -> 95% < 96%)
    expect(meetsThreshold(0.95, 0.96)).toBe(false);
  });

  it('prevents plain single-word prefix false positives and preserves keyword order in computeKeywordsHash', () => {
    // Regression: Short 5Vh5SU2XL8c ("iShowSpeed Finally Fought Back in 2026 💪🔥") must never match GTA keywords
    for (const kw of ['gta 6', 'gta VI', 'gta', 'grand theft auto']) {
      expect(scoreKeywordAgainstText(kw, 'iShowSpeed Finally Fought Back in 2026 💪🔥')).toBe(0);
      expect(scoreKeywordAgainstText(kw, 'deagzzzshorts')).toBe(0);
    }

    // Plain single words (>= 5 letters) must respect the 0.72 stem ratio guard and never match unrelated longer words
    expect(scoreKeywordAgainstText('train', 'Dog training tips for beginners')).toBe(0);
    expect(scoreKeywordAgainstText('inter', 'Exclusive international interview')).toBe(0);
    expect(scoreKeywordAgainstText('super', 'Best supermarket haul in Italy')).toBe(0);
    expect(scoreKeywordAgainstText('short', 'Chip shortage update 2026')).toBe(0);
    expect(scoreKeywordAgainstText('react', 'My honest reaction to the trailer')).toBe(0);
    expect(scoreKeywordAgainstText('india', 'Indianapolis 500 race highlights')).toBe(0);

    // Genuine plurals/tight stems and multi-word/digit compound hashtags continue to match cleanly
    expect(scoreKeywordAgainstText('train', 'Fastest trains in Japan')).toBeGreaterThanOrEqual(0.9);
    expect(scoreKeywordAgainstText('gta 6', '#GTA6Trailer breakdown')).toBeGreaterThanOrEqual(0.9);
    expect(scoreKeywordAgainstText('gta VI', '#GTAVILeak confirmed')).toBeGreaterThanOrEqual(0.9);
    expect(scoreKeywordAgainstText('spider man', 'SpiderMan2 PS5 review')).toBeGreaterThanOrEqual(0.9);

    // Reordering keywords must produce a different hash so cached rule vectors stay index-aligned
    expect(computeKeywordsHash(['gta 6', 'gta'])).not.toBe(computeKeywordsHash(['gta', 'gta 6']));
  });
});
