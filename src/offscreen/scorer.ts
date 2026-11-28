import { matchRuleDeterministic } from '../shared/text-matcher';
import type {
  MatchModality,
  Rule,
  RuleMatch,
  SurfaceType,
  VideoEvaluationResult,
} from '../shared/types';

export function l2Normalize(vec: Float32Array): Float32Array {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    sumSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(sumSq);
  if (norm === 0) return vec;
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i++) {
    out[i] = vec[i] / norm;
  }
  return out;
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

/**
 * Calibrates raw embedding cosine similarity into an intuitive [0, 1] confidence score
 * aligned with user-facing percentage thresholds (0% - 100%).
 *
 * Dual-encoder image-text similarity (SigLIP2 / CLIP) lives in a compressed range
 * (~0.08 unrelated -> ~0.26+ strong match), while text-text embeddings span (~0.30 -> ~0.82).
 */
export function calibrateCosineToConfidence(
  rawCosine: number,
  kind: 'image_text' | 'text_text'
): number {
  const clamped = Math.max(-1, Math.min(1, rawCosine));
  if (kind === 'image_text') {
    // Sigmoid centered at ~0.165 so 0.10 -> ~0.18, 0.17 -> ~0.53, 0.24 -> ~0.86, 0.30 -> ~0.96
    const z = (clamped - 0.165) * 24;
    return 1 / (1 + Math.exp(-z));
  }
  // Text-text sigmoid centered at ~0.52 so 0.30 -> ~0.13, 0.52 -> 0.50, 0.72 -> ~0.85, 0.85 -> ~0.95
  const z = (clamped - 0.52) * 8.5;
  return 1 / (1 + Math.exp(-z));
}

export function bestEmbeddingSimilarity(
  itemVec: Float32Array,
  keywordVecs: Float32Array[],
  kind: 'image_text' | 'text_text'
): { score: number; bestIndex: number } {
  let bestScore = 0;
  let bestIndex = -1;
  for (let i = 0; i < keywordVecs.length; i++) {
    const raw = cosineSimilarity(itemVec, keywordVecs[i]);
    const calibrated = calibrateCosineToConfidence(raw, kind);
    if (calibrated > bestScore) {
      bestScore = calibrated;
      bestIndex = i;
    }
  }
  return { score: bestScore, bestIndex };
}

export interface ScoreVideoParams {
  videoId: string;
  surface: SurfaceType;
  ruleSetHash: string;
  combinedText: string;
  rules: Rule[];
  textEmbedding?: Float32Array;
  imageEmbedding?: Float32Array;
  ruleEmbeddingsMap: Map<string, Float32Array[]>;
  inferenceMs: number;
  fromCache: boolean;
}

export function evaluateRulesHybrid(params: ScoreVideoParams): VideoEvaluationResult {
  const {
    videoId,
    surface,
    ruleSetHash,
    combinedText,
    rules,
    textEmbedding,
    imageEmbedding,
    ruleEmbeddingsMap,
    inferenceMs,
    fromCache,
  } = params;

  const allMatches: RuleMatch[] = [];

  for (const rule of rules) {
    if (!rule.enabled || !rule.surfaces[surface] || rule.keywords.length === 0) continue;

    let bestRuleMatch: RuleMatch | null = null;

    // 1. Stage 0: Deterministic multilingual exact/fuzzy keyword match
    if (rule.modalities.text && combinedText) {
      const detMatch = matchRuleDeterministic(rule, combinedText, 'exact_text');
      if (detMatch) {
        bestRuleMatch = detMatch;
      }
    }

    const kwVecs = ruleEmbeddingsMap.get(rule.id);

    // 2. Stage 1A: Multilingual semantic text embedding match
    if (rule.modalities.text && textEmbedding && kwVecs && kwVecs.length > 0) {
      const { score, bestIndex } = bestEmbeddingSimilarity(textEmbedding, kwVecs, 'text_text');
      if (score >= rule.threshold && (!bestRuleMatch || score > bestRuleMatch.score)) {
        bestRuleMatch = {
          ruleId: rule.id,
          ruleName: rule.name,
          ruleType: rule.type,
          score,
          modality: 'semantic_text',
          matchedExcerpt: rule.keywords[bestIndex] ?? rule.keywords[0],
          glowColor: rule.type === 'highlighter' ? rule.glowColor : undefined,
        };
      }
    }

    // 3. Stage 1B: Visual thumbnail embedding match
    if (rule.modalities.visual && imageEmbedding && kwVecs && kwVecs.length > 0) {
      const { score, bestIndex } = bestEmbeddingSimilarity(imageEmbedding, kwVecs, 'image_text');
      if (score >= rule.threshold && (!bestRuleMatch || score > bestRuleMatch.score)) {
        bestRuleMatch = {
          ruleId: rule.id,
          ruleName: rule.name,
          ruleType: rule.type,
          score,
          modality: 'visual_thumbnail',
          matchedExcerpt: rule.keywords[bestIndex] ?? rule.keywords[0],
          glowColor: rule.type === 'highlighter' ? rule.glowColor : undefined,
        };
      }
    }

    if (bestRuleMatch) {
      allMatches.push(bestRuleMatch);
    }
  }

  allMatches.sort((a, b) => b.score - a.score);

  const topFilter = allMatches.find((m) => m.ruleType === 'filter') ?? null;
  const topHighlighter = allMatches.find((m) => m.ruleType === 'highlighter') ?? null;

  return {
    videoId,
    surface,
    ruleSetHash,
    topFilter,
    topHighlighter,
    allMatches,
    inferenceMs,
    fromCache,
  };
}

export function evaluateSingleModality(
  rules: Rule[],
  surface: SurfaceType,
  modality: MatchModality,
  itemVec: Float32Array | undefined,
  rawText: string | undefined,
  ruleEmbeddingsMap: Map<string, Float32Array[]>,
  onlyFilters = true
): RuleMatch | null {
  let best: RuleMatch | null = null;

  for (const rule of rules) {
    if (!rule.enabled || !rule.surfaces[surface] || rule.keywords.length === 0) continue;
    if (onlyFilters && rule.type !== 'filter') continue;
    if (modality === 'caption' && !rule.modalities.captions) continue;
    if (modality === 'video_frame' && !rule.modalities.visual) continue;

    if (modality === 'caption' && rawText) {
      const det = matchRuleDeterministic(rule, rawText, 'caption');
      if (det && (!best || det.score > best.score)) {
        best = det;
      }
    }

    const kwVecs = ruleEmbeddingsMap.get(rule.id);
    if (itemVec && kwVecs && kwVecs.length > 0) {
      const kind = modality === 'video_frame' ? 'image_text' : 'text_text';
      const { score, bestIndex } = bestEmbeddingSimilarity(itemVec, kwVecs, kind);
      if (score >= rule.threshold && (!best || score > best.score)) {
        best = {
          ruleId: rule.id,
          ruleName: rule.name,
          ruleType: rule.type,
          score,
          modality,
          matchedExcerpt: rule.keywords[bestIndex] ?? rule.keywords[0],
        };
      }
    }
  }

  return best;
}
