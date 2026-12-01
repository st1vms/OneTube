import { DEFAULT_RULE_THRESHOLD, type MatchModality, type Rule, type RuleMatch } from './types';

const CJK_OR_NOSPACE_REGEX =
  /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\u0e00-\u0e7f]/;

function isMixedCaseText(raw: string): boolean {
  return /\p{Lu}/u.test(raw) && /\p{Ll}/u.test(raw);
}

/**
 * For 2-letter alphabetic keywords like "AI", "IT", "US", "VR" against mixed-case titles,
 * require the matched token in the original text to be ALL-CAPS (e.g. "AI", "A.I.", "dell'AI")
 * so common lowercase prepositions/pronouns (Italian "ai", English "it"/"us") do not false-positive.
 * Still matches case-insensitively on all-lowercase text (such as auto-generated captions)
 * or ALL-UPPERCASE titles.
 */
function hasUppercaseShortAcronym(rawText: string, lowerAcronym: string): boolean {
  const collapsed = rawText
    .replace(/\b(?:[\p{L}]\.){2,}/gu, (m) => m.replace(/\./g, ''))
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '');
  const upperTarget = lowerAcronym.toLocaleUpperCase();
  const tokens = collapsed.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return tokens.some((t) => t === upperTarget);
}

const ARABIC_TO_ROMAN: Record<string, string> = {
  '1': 'i',
  '2': 'ii',
  '3': 'iii',
  '4': 'iv',
  '5': 'v',
  '6': 'vi',
  '7': 'vii',
  '8': 'viii',
  '9': 'ix',
  '10': 'x',
  '11': 'xi',
  '12': 'xii',
  '13': 'xiii',
  '14': 'xiv',
  '15': 'xv',
};

const ROMAN_TO_ARABIC: Record<string, string> = Object.fromEntries(
  Object.entries(ARABIC_TO_ROMAN).map(([a, r]) => [r, a])
);

function expandKeywordVariants(kwTokens: string[]): string[][] {
  const variants: string[][] = [kwTokens];
  if (kwTokens.length >= 2) {
    const last = kwTokens[kwTokens.length - 1];
    const alt = ARABIC_TO_ROMAN[last] ?? ROMAN_TO_ARABIC[last];
    if (alt) {
      variants.push([...kwTokens.slice(0, -1), alt]);
    }
  } else if (kwTokens.length === 1) {
    // Handle single joined token like "gta6" -> also check ["gta", "vi"]
    const m = /^([a-z]{2,})(\d{1,2})$/.exec(kwTokens[0]);
    if (m && ARABIC_TO_ROMAN[m[2]]) {
      variants.push([m[1], m[2]]);
      variants.push([m[1], ARABIC_TO_ROMAN[m[2]]]);
    }
  }
  return variants;
}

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

  // Guard 2-letter alphabetic acronyms (e.g. "AI", "IT", "US") against lowercase prepositions
  // like Italian "ai" ("Rispondo ai commenti") in mixed-case video titles.
  if (kw.length === 2 && /^\p{L}{2}$/u.test(kw) && isMixedCaseText(rawText)) {
    return hasUppercaseShortAcronym(rawText, kw) ? 0.98 : 0;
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

  // Token-boundary compound & sequel numeral matching
  // Handles "gta 6" <-> "GTA6" / "GTA6News" / "GTA VI" / "GTAVI", "spider man" <-> "SpiderMan", etc.
  const variants = expandKeywordVariants(kwTokens);
  for (const variantTokens of variants) {
    const variantPhrase = variantTokens.join(' ');
    if (paddedText.includes(` ${variantPhrase} `)) {
      return 0.98;
    }

    const compactKw = variantTokens.join('');
    if (compactKw.length >= 4) {
      const endsWithDigit = /\d$/.test(compactKw);
      const hasDigit = /\d/.test(compactKw);

      for (let start = 0; start < textTokens.length; start++) {
        let acc = '';
        for (let end = start; end < textTokens.length && acc.length < compactKw.length; end++) {
          acc += textTokens[end];
          if (acc === compactKw) {
            return 0.97;
          }
        }
        // Compound hashtag/attached prefix match like "gta6news", "gta6trailer", "gtavileak"
        const tok = textTokens[start];
        if ((hasDigit || compactKw.length >= 5) && tok.startsWith(compactKw) && tok.length > compactKw.length) {
          const rest = tok.slice(compactKw.length);
          // Avoid matching "gta6" inside "gta60"
          if (!endsWithDigit || !/^\d/.test(rest)) {
            return 0.93;
          }
        }
      }
    }
  }

  // Single-word prefix / plural / strict typo match
  if (kwTokens.length === 1) {
    const target = kwTokens[0];
    if (target.length < 2) return 0;
    for (const token of textTokens) {
      if (token === target) return 0.98;
      // Forward stem/inflection match (e.g. "spider" -> "spiders", "food" -> "foodie")
      // plus simple plural->singular ("spoilers" -> "spoiler"). Never allow arbitrary shorter words ("foo" -> "food").
      if (target.length >= 4) {
        if (token.startsWith(target) && target.length / token.length >= 0.72) {
          return 0.9;
        }
        if (
          target.length >= 5 &&
          target.endsWith('s') &&
          token === target.slice(0, -1)
        ) {
          return 0.9;
        }
      }
      // 1-edit typo tolerance ONLY for longer words (>= 7 chars) sharing the same first 2 letters
      // so unrelated words ("fight"/"night", "sport"/"short", "cooking"/"looking") never false-positive.
      if (
        target.length >= 7 &&
        token.length >= 7 &&
        target.slice(0, 2) === token.slice(0, 2)
      ) {
        const dist = levenshteinDistance(target, token, 1);
        if (dist === 1) return 0.78;
      }
    }
    return 0;
  }

  // Multi-word phrase: check if all tokens appear (with stem/1-edit tolerance)
  let matchedCount = 0;
  for (const kt of kwTokens) {
    const found = textTokens.some((tt) => {
      if (tt === kt) return true;
      if (kt.length >= 4 && tt.startsWith(kt) && kt.length / tt.length >= 0.72) return true;
      if (
        kt.length >= 7 &&
        tt.length >= 7 &&
        kt.slice(0, 2) === tt.slice(0, 2) &&
        levenshteinDistance(kt, tt, 1) === 1
      ) {
        return true;
      }
      return false;
    });
    if (found) matchedCount++;
  }

  if (matchedCount === kwTokens.length) {
    return 0.94;
  }
  if (kwTokens.length >= 3 && matchedCount / kwTokens.length >= 0.75) {
    return 0.72;
  }
  return 0;
}

export function normalizeThreshold(raw: number): number {
  if (!Number.isFinite(raw)) return DEFAULT_RULE_THRESHOLD;
  const scaled = raw > 1 ? raw / 100 : raw;
  return Math.max(0, Math.min(0.99, scaled));
}

/**
 * Compares a raw [0, 1] confidence score against a rule threshold using the same
 * whole-percentage rounding (`Math.round(x * 100)`) displayed across the UI, so a
 * score shown as e.g. `70%` always satisfies a `>= 70%` rule in Sandbox and pages.
 */
export function meetsThreshold(score: number, threshold: number): boolean {
  if (!Number.isFinite(score) || score <= 0) return false;
  const normalized = normalizeThreshold(threshold);
  if (normalized <= 0) return true;
  return Math.round(score * 100) >= Math.round(normalized * 100);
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

  if (meetsThreshold(bestScore, rule.threshold)) {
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
