import type { MatchModality, Rule, RuleMatch } from './types';

const CJK_OR_NOSPACE_REGEX =
  /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\u0e00-\u0e7f]/;

/**
 * Normalizes multilingual strings for deterministic matching:
 * collapses dotted acronyms (e.g. "A.I." -> "AI"), NFKD decomposition + diacritic stripping
 * + Unicode lowercase + whitespace collapse.
 */
export function normalizeMultilingualText(input: string): string {
  const collapsedAcronyms = input.replace(
    /\b(?:[\p{L}]\.){2,}/gu,
    (match) => match.replace(/\./g, '')
  );
  return collapsedAcronyms
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function tokenizeNormalized(normalized: string): string[] {
  if (!normalized) return [];
  return normalized.split(/\s+/).filter(Boolean);
}

/**
 * Bounded Levenshtein distance for lightweight typo tolerance on longer words.
 */
export function levenshteinDistance(a: string, b: string, maxDist = 2): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > maxDist) return maxDist + 1;

  const prev = new Int32Array(b.length + 1);
  const curr = new Int32Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    prev.set(curr);
  }
  return prev[b.length];
}

export interface KeywordHit {
  score: number;
  keyword: string;
}

/**
 * Scores a single keyword/phrase against normalized haystack text.
 * Returns a confidence score in [0, 1] (0 = no deterministic match).
 */
export function scoreKeywordAgainstText(rawKeyword: string, rawText: string): number {
  const kw = normalizeMultilingualText(rawKeyword);
  const text = normalizeMultilingualText(rawText);
  if (!kw || !text) return 0;

  // Non-space-delimited scripts (CJK, Thai, etc.): direct substring match
  if (CJK_OR_NOSPACE_REGEX.test(kw)) {
    const compactKw = kw.replace(/\s+/g, '');
    const compactText = text.replace(/\s+/g, '');
    if (compactKw.length > 0 && compactText.includes(compactKw)) {
      return 0.98;
    }
    return 0;
  }

  // Exact whole-phrase boundary match
  const paddedText = ` ${text} `;
  const paddedKw = ` ${kw} `;
  if (paddedText.includes(paddedKw)) {
    return 0.98;
  }

  const kwTokens = tokenizeNormalized(kw);
  const textTokens = tokenizeNormalized(text);
  if (kwTokens.length === 0 || textTokens.length === 0) return 0;

  // Single-word prefix / stem / fuzzy match
  if (kwTokens.length === 1) {
    const target = kwTokens[0];
    if (target.length < 2) return 0;
    for (const token of textTokens) {
      if (token === target) return 0.98;
      if (target.length >= 4 && (token.startsWith(target) || target.startsWith(token))) {
        const minLen = Math.min(token.length, target.length);
        const maxLen = Math.max(token.length, target.length);
        if (minLen / maxLen >= 0.72) return 0.92;
      }
      if (target.length >= 5 && token.length >= 5) {
        const dist = levenshteinDistance(target, token, 1);
        if (dist === 1) return 0.86;
      }
    }
    return 0;
  }

  // Multi-word phrase: check if all tokens appear (with stem/1-edit tolerance)
  let matchedCount = 0;
  for (const kt of kwTokens) {
    const found = textTokens.some((tt) => {
      if (tt === kt) return true;
      if (kt.length >= 4 && tt.startsWith(kt)) return true;
      if (kt.length >= 5 && tt.length >= 5 && levenshteinDistance(kt, tt, 1) === 1) return true;
      return false;
    });
    if (found) matchedCount++;
  }

  if (matchedCount === kwTokens.length) {
    return 0.94;
  }
  if (kwTokens.length >= 3 && matchedCount / kwTokens.length >= 0.75) {
    return 0.8;
  }
  return 0;
}

export function matchRuleDeterministic(
  rule: Rule,
  text: string,
  modality: MatchModality = 'exact_text'
): RuleMatch | null {
  if (!rule.enabled || !text || rule.keywords.length === 0) return null;

  let bestScore = 0;
  let bestKeyword = '';

  for (const kw of rule.keywords) {
    const score = scoreKeywordAgainstText(kw, text);
    if (score > bestScore) {
      bestScore = score;
      bestKeyword = kw;
    }
  }

  if (bestScore >= rule.threshold && bestScore > 0) {
    return {
      ruleId: rule.id,
      ruleName: rule.name,
      ruleType: rule.type,
      score: bestScore,
      modality,
      matchedExcerpt: bestKeyword,
      glowColor: rule.type === 'highlighter' ? rule.glowColor : undefined,
    };
  }
  return null;
}
