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
        // Compound hashtag/attached prefix match like "gta6news", "gta6trailer", "gtavileak", "spiderman2"
        // (restricted to alphanumeric codes with digits or joined multi-word phrases so plain single words
        // like "train" / "inter" / "super" never bypass the strict 0.72 stem ratio guard below!).
        const tok = textTokens[start];
        if (
          (hasDigit || (variantTokens.length >= 2 && compactKw.length >= 5)) &&
          tok.startsWith(compactKw) &&
          tok.length > compactKw.length
        ) {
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

function toArabicSequelNumeral(token: string): string | null {
  if (ARABIC_TO_ROMAN[token]) return token;
  if (ROMAN_TO_ARABIC[token]) return ROMAN_TO_ARABIC[token];
  return null;
}

function tokenizeEntityForInitials(rawEntity: string): string[] {
  const withoutPossessives = rawEntity
    .replace(/['’]s\b/gi, 's')
    .replace(/['’]/g, '');
  return tokenizeNormalized(normalizeMultilingualText(withoutPossessives));
}

function extractInitialismCandidates(entityTokens: string[]): {
  prefixes: Array<{ initials: string; trailingNumeral: string | null }>;
  fullInitials: string;
} {
  const prefixes: Array<{ initials: string; trailingNumeral: string | null }> = [];
  const collect = (tokens: string[]) => {
    if (tokens.length < 2) return;
    // Scan consecutive leading alphabetic words (2..6) and note any sequel numeral right after
    // or at the end of the title (e.g. "Grand Theft Auto V" -> "gta" + "5", "Call of Duty: Black Ops 6" -> "cod" + "6").
    let acc = '';
    const lastNumeral = toArabicSequelNumeral(tokens[tokens.length - 1]);
    for (let i = 0; i < tokens.length && acc.length < 6; i++) {
      const tok = tokens[i];
      if (!/^[a-z]/.test(tok) || toArabicSequelNumeral(tok) !== null) break;
      acc += tok[0];
      if (acc.length >= 2) {
        const nextTok = tokens[i + 1];
        const nextNum = nextTok ? toArabicSequelNumeral(nextTok) : null;
        prefixes.push({
          initials: acc,
          trailingNumeral: nextNum ?? lastNumeral,
        });
      }
    }
  };

  collect(entityTokens);
  if (entityTokens.length >= 3 && /^(?:the|a|an)$/.test(entityTokens[0])) {
    collect(entityTokens.slice(1));
  }

  const fullTokens =
    entityTokens.length >= 3 && /^(?:the|a|an)$/.test(entityTokens[0])
      ? entityTokens.slice(1)
      : entityTokens;
  const fullInitials = fullTokens
    .filter((t) => /^[a-z]/.test(t))
    .map((t) => t[0])
    .join('');

  return { prefixes, fullInitials };
}

/**
 * Scores a rule keyword against a short authoritative YouTube structured entity label
 * (such as an attached Game like "Grand Theft Auto V", Movie/Show, Podcast, Course, or Location).
 * Combines standard deterministic matching with strict, low-false-positive acronym/initialism matching:
 *  - Acronym + exact sequel numeral (`gta 5`, `gta v`, `gtav`, `rdr2`, `cs2`, `bg3`)
 *  - 4+ letter initialism (`csgo`, `lotr`, `gtav`)
 *  - Explicitly ALL-CAPS 3+ letter acronym in the rule (`GTA`, `COD`, `RDR`, `LOL`, `WOW`)
 */
export function scoreKeywordAgainstStructuredEntity(
  rawKeyword: string,
  rawEntityLabel: string
): number {
  const base = scoreKeywordAgainstText(rawKeyword, rawEntityLabel);
  if (base >= 0.94) return base;

  const entityTokens = tokenizeEntityForInitials(rawEntityLabel);
  if (entityTokens.length < 2) return base;

  const kwNorm = normalizeMultilingualText(rawKeyword);
  const kwTokens = tokenizeNormalized(kwNorm);
  if (kwTokens.length === 0) return base;

  const { prefixes, fullInitials } = extractInitialismCandidates(entityTokens);
  if (prefixes.length === 0) return base;

  let best = base;

  // 1. Two-token acronym + sequel numeral (e.g. "gta 5", "gta v", "rdr 2", "cs 2")
  if (kwTokens.length === 2) {
    const [alpha, rawNum] = kwTokens;
    const kwNum = toArabicSequelNumeral(rawNum);
    if (kwNum && /^[a-z]{2,6}$/.test(alpha)) {
      if (prefixes.some((p) => p.initials === alpha && p.trailingNumeral === kwNum)) {
        best = Math.max(best, 0.95);
      }
    }
    return best;
  }

  if (kwTokens.length === 1) {
    const tok = kwTokens[0];

    // 2. Joined acronym + Arabic digit (e.g. "gta5", "rdr2", "cs2", "bg3", "ff7")
    const joinedDigit = /^([a-z]{2,6})(\d{1,2})$/.exec(tok);
    if (joinedDigit && ARABIC_TO_ROMAN[joinedDigit[2]]) {
      const [, alpha, num] = joinedDigit;
      if (prefixes.some((p) => p.initials === alpha && p.trailingNumeral === num)) {
        best = Math.max(best, 0.95);
      }
      return best;
    }

    // 3. Joined acronym + Roman numeral (e.g. "gtav" -> "Grand Theft Auto V", "gtavi" -> "Grand Theft Auto VI")
    const joinedRoman = /^([a-z]{2,5})(i|ii|iii|iv|v|vi|vii|viii|ix|x)$/.exec(tok);
    if (joinedRoman) {
      const [, alpha, roman] = joinedRoman;
      const num = ROMAN_TO_ARABIC[roman];
      if (num && prefixes.some((p) => p.initials === alpha && p.trailingNumeral === num)) {
        best = Math.max(best, 0.95);
      }
    }

    // 4. Bare initialism: 4+ letters ("csgo", "lotr") OR explicitly ALL-CAPS 3+ letters ("GTA", "COD", "RDR")
    if (/^[a-z]{3,6}$/.test(tok)) {
      const rawStripped = rawKeyword.trim().replace(/\./g, '');
      const isExplicitUpperAcronym =
        rawStripped.length >= 3 &&
        rawStripped.length <= 6 &&
        /^\p{Lu}+$/u.test(rawStripped);
      if (tok.length >= 4 || isExplicitUpperAcronym) {
        if (
          fullInitials === tok ||
          prefixes.some((p) => p.initials === tok)
        ) {
          best = Math.max(best, 0.94);
        }
      }
    }
  }

  return best;
}

export function matchRuleAgainstStructuredEntity(
  rule: Rule,
  entityLabel: string,
  modality: MatchModality = 'description_tags'
): RuleMatch | null {
  if (!rule.enabled || !entityLabel || rule.keywords.length === 0) return null;

  let bestScore = 0;
  let bestKeyword = '';

  for (const kw of rule.keywords) {
    const score = scoreKeywordAgainstStructuredEntity(kw, entityLabel);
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
