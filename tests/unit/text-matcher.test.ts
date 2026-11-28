import { describe, expect, it } from 'vitest';
import { createNewRule } from '../../src/shared/storage';
import {
  matchRuleDeterministic,
  normalizeMultilingualText,
  scoreKeywordAgainstText,
} from '../../src/shared/text-matcher';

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

  it('supports minor typo tolerance on longer words', () => {
    expect(scoreKeywordAgainstText('tarantula', 'Giant tarantla spotted')).toBeGreaterThanOrEqual(
      0.85
    );
  });

  it('matches short acronyms like AI, A.I., and Italian elisions like dell\'AI', () => {
    expect(scoreKeywordAgainstText('AI', 'Oggi parliamo di AI e lavoro')).toBeGreaterThanOrEqual(
      0.95
    );
    expect(scoreKeywordAgainstText('AI', 'The rise of A.I. systems')).toBeGreaterThanOrEqual(0.95);
    expect(scoreKeywordAgainstText('AI', "Il futuro dell'AI nel 2026")).toBeGreaterThanOrEqual(
      0.95
    );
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
});
