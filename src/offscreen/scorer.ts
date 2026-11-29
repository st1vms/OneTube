import { matchRuleDeterministic } from '../shared/text-matcher';
import type {
  MatchModality,
  Rule,
  RuleMatch,
  SurfaceType,
  VideoEvaluationResult,
} from '../shared/types';

export interface RuleEmbeddingBundle {
  /** Multilingual sentence-embedding vectors (MiniLM, 384-d) for text-to-text matching */
  textVectors: Float32Array[];
  /** Visual-language text prompt vectors (CLIP ViT-B/16, 512-d) for image-to-text matching */
  visualVectors: Float32Array[];
}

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
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

/**
 * Empirically calibrated mapping from raw cosine similarity to [0, 1] confidence
 * aligned with user sensitivity presets (Broad 52% / Balanced 65% / Strict 80% / Exact 96%+):
 *
 * - `text_text` (paraphrase-multilingual-MiniLM-L12-v2 on clean titles):
 *   Spread across the full dynamic range so raising the threshold smoothly filters weaker matches:
 *   Hard negatives across 10 topics [0.00, 0.24] -> 7%..37%.
 *   Related concepts (food -> burger/pasta/ramen/pizza, crypto -> bitcoin) [0.38, 0.46] -> 65%..79%.
 *   Direct synonyms (AI -> Artificial Intelligence, GTA 6 -> GTA VI) [0.50, 0.63] -> 84%..94%.
 *   Capped at 0.95 so thresholds >= 96% act as exact-keyword-only mode.
 *
 * - `image_text` (CLIP ViT-B/16 projected 512-d image_embeds / text_embeds):
 *   Empirically calibrated on real YouTube thumbnails & frames:
 *   Raw cosine gate `(c - 0.228) * 28` AND competing-domain zero-shot margin
 *   `posCosine - top2CompetingMean` `(m - 0.012) * 38` so genuine food/meat thumbnails
 *   (raw ~0.25–0.29, margin +0.029..+0.078) pass Balanced (>=65%) and Strict (>=80%),
 *   while ads, music covers, dark screens, and off-topic frames stay <= 52%.
 *   Capped at 0.94 so high thresholds stay strictly respected.
 */
export function calibrateCosineToConfidence(
  rawCosine: number,
  kind: 'image_text' | 'text_text'
): number {
  const clamped = Math.max(-1, Math.min(1, rawCosine));
  if (kind === 'image_text') {
    const z = (clamped - 0.228) * 28;
    return Math.min(0.94, 1 / (1 + Math.exp(-z)));
  }
  const z = (clamped - 0.305) * 8.5;
  return Math.min(0.95, 1 / (1 + Math.exp(-z)));
}

export type TextFieldKind = 'title' | 'channel' | 'description' | 'tags' | 'caption';

export interface TextCalibrationContext {
  /** Generic non-topical YouTube UI strings ("Watch video", "Guarda", "Il mio mix", ...) */
  uiAnchorVectors?: Float32Array[];
  /** Diverse topic + geographic reference anchors used for CSLS-style hubness debiasing */
  referenceVectors?: Float32Array[];
  /** Mutually-exclusive country/region anchors used to disambiguate geographic rules */
  geoAnchorVectors?: Float32Array[];
  /** Representative alphanumeric model/version code anchors to guard degenerate acronym+digit hubs */
  codeAnchorVectors?: Float32Array[];
}

export interface TextAnchorMetrics {
  uiMax: number | null;
  hubBaseline: number | null;
  geoSiblingMax: number | null;
  geoSiblingSecond: number | null;
  kwCodeHub?: number | null;
  codeSiblingMax?: number | null;
}

export function calibrateTextWithAnchors(
  rawCosine: number,
  textAnchorMaxCosine: number | null
): number {
  const rawConf = calibrateCosineToConfidence(rawCosine, 'text_text');
  // Suppress generic non-topical YouTube UI strings ("Guarda", "Guarda ora", "Watch",
  // "Il mio mix", "My Mix") whose max cosine to generic noise anchors is >= 0.68,
  // without penalizing genuine channel names like "SAMAA TV" or "CNN" (max ~0.48).
  if (textAnchorMaxCosine === null || textAnchorMaxCosine < 0.68) {
    return rawConf;
  }
  const margin = rawCosine - textAnchorMaxCosine;
  const marginConf = Math.min(0.95, 1 / (1 + Math.exp(-(margin - 0.05) * 14)));
  return Math.min(rawConf, marginConf);
}

/**
 * Calibrates MiniLM text-text cosine similarity using three general, language-agnostic guards:
 * 1. Generic YouTube UI noise anchor suppression (`uiMax >= 0.68`).
 * 2. CSLS-style hubness/anisotropy debiasing (`hubBaseline > 0.25`): short proper nouns and
 *    colloquial non-English snippets often act as embedding hubs with inflated similarity to
 *    dozens of unrelated concepts; require `rawCosine` to meaningfully rise above the text's
 *    own background similarity baseline (slightly stricter for channel names & ASR captions).
 * 3. Mutually-exclusive geographic sibling competition: when a rule keyword identifies with a
 *    country/region, require it to remain competitive against other countries (while still
 *    allowing genuine two-country co-mentions like "India vs Pakistan" when `rawCosine` clearly
 *    beats the 2nd-closest competing country).
 */
export function calibrateTextWithContext(
  rawCosine: number,
  metrics: TextAnchorMetrics,
  fieldKind: TextFieldKind = 'title'
): number {
  let conf = calibrateTextWithAnchors(rawCosine, metrics.uiMax);

  if (metrics.hubBaseline !== null && metrics.hubBaseline > 0.25) {
    const hubMid =
      fieldKind === 'channel'
        ? 0.085
        : fieldKind === 'caption' || fieldKind === 'description' || fieldKind === 'tags'
          ? 0.08
          : 0.065;
    const hubMargin = rawCosine - metrics.hubBaseline;
    const hubConf = Math.min(0.95, 1 / (1 + Math.exp(-(hubMargin - hubMid) * 14)));
    conf = Math.min(conf, hubConf);
  }

  if (metrics.geoSiblingMax !== null && metrics.geoSiblingMax >= 0.34) {
    const isLikelyCoMention =
      rawCosine >= 0.52 &&
      metrics.geoSiblingSecond !== null &&
      rawCosine - metrics.geoSiblingSecond >= 0.1 &&
      rawCosine - metrics.geoSiblingMax >= -0.06;
    const refSibling = isLikelyCoMention ? metrics.geoSiblingSecond! : metrics.geoSiblingMax;
    const geoMargin = rawCosine - refSibling;
    const geoConf = Math.min(0.95, 1 / (1 + Math.exp(-(geoMargin + 0.045) * 18)));
    conf = Math.min(conf, geoConf);
  }

  // 4. Alphanumeric code-cluster guard: when a keyword itself collapses into MiniLM's
  //    degenerate acronym+digit cluster (e.g. "gta 6", "gpt 5", "ps5", "rtx 5090", kwCodeHub >= 0.41),
  //    require `rawCosine` to beat competing unrelated code anchors AND clear keyword-side CSLS floor.
  if (
    metrics.kwCodeHub !== undefined &&
    metrics.kwCodeHub !== null &&
    metrics.kwCodeHub >= 0.41 &&
    metrics.codeSiblingMax !== undefined &&
    metrics.codeSiblingMax !== null
  ) {
    const codeSibConf = Math.min(
      0.95,
      1 / (1 + Math.exp(-(rawCosine - metrics.codeSiblingMax - 0.03) * 16))
    );
    const kwCslsConf = Math.min(
      0.95,
      1 / (1 + Math.exp(-(rawCosine - 0.55 * metrics.kwCodeHub - 0.16) * 12))
    );
    conf = Math.min(conf, codeSibConf, kwCslsConf);
  }

  return conf;
}

export function calibrateVisualWithAnchors(
  rawCosine: number,
  anchorMeanCosine: number | null
): number {
  const rawConf = calibrateCosineToConfidence(rawCosine, 'image_text');
  if (anchorMeanCosine === null) {
    return rawConf;
  }
  const margin = rawCosine - anchorMeanCosine;
  const marginConf = Math.min(0.94, 1 / (1 + Math.exp(-(margin - 0.015) * 36)));
  return Math.min(rawConf, marginConf);
}

export function calibrateVisualWithCompetingDomains(
  rawCosine: number,
  top2CompetingMean: number | null
): number {
  if (top2CompetingMean === null) {
    return calibrateCosineToConfidence(rawCosine, 'image_text');
  }
  const clamped = Math.max(-1, Math.min(1, rawCosine));
  // Gentle raw floor (mid=0.198) rejects orthogonal/empty noise while letting clear relative winners
  // on text-heavy / non-English thumbnails (e.g. live Urdu/Hindi news banners at raw~0.224 vs top2~0.189)
  // score cleanly from their competing-domain margin (+0.035 -> ~70%).
  const rawFloor = Math.min(0.94, 1 / (1 + Math.exp(-(clamped - 0.198) * 32)));
  const margin = clamped - top2CompetingMean;
  const compConf = Math.min(0.94, 1 / (1 + Math.exp(-(margin - 0.012) * 38)));
  return Math.min(rawFloor, compConf);
}

function computeMeanCosine(itemVec: Float32Array, anchors?: Float32Array[]): number | null {
  if (!anchors || anchors.length === 0) return null;
  let sum = 0;
  let count = 0;
  for (let i = 0; i < anchors.length; i++) {
    if (anchors[i].length === itemVec.length) {
      sum += cosineSimilarity(itemVec, anchors[i]);
      count++;
    }
  }
  return count > 0 ? sum / count : null;
}

function computeMaxCosine(itemVec: Float32Array, anchors?: Float32Array[]): number | null {
  if (!anchors || anchors.length === 0) return null;
  let best = -Infinity;
  let count = 0;
  for (let i = 0; i < anchors.length; i++) {
    if (anchors[i].length === itemVec.length) {
      const sim = cosineSimilarity(itemVec, anchors[i]);
      if (sim > best) best = sim;
      count++;
    }
  }
  return count > 0 ? best : null;
}

function computeTextAnchorMetricsForKeyword(
  kwVec: Float32Array,
  uiMax: number | null,
  refItemSims: Float32Array | null,
  geoItemSims: Float32Array | null,
  codeItemSims: Float32Array | null,
  ctx?: TextCalibrationContext
): TextAnchorMetrics {
  let hubBaseline: number | null = null;
  const refVecs = ctx?.referenceVectors;
  if (refVecs && refVecs.length > 0 && refItemSims) {
    const bgSims: number[] = [];
    for (let i = 0; i < refVecs.length; i++) {
      const rv = refVecs[i];
      if (rv.length !== kwVec.length) continue;
      // Exclude anchors closely overlapping the target keyword itself
      if (cosineSimilarity(kwVec, rv) >= 0.55) continue;
      bgSims.push(refItemSims[i]);
    }
    if (bgSims.length > 0) {
      bgSims.sort((a, b) => b - a);
      // Skip top 2 anchors so dual-topic videos (e.g. "Lahore Street Food") are not penalized
      // by their legitimate orthogonal topic, then average the next 5 anchors as hub baseline.
      const start = bgSims.length > 2 ? 2 : 0;
      const end = Math.min(start + 5, bgSims.length);
      let sum = 0;
      for (let i = start; i < end; i++) sum += bgSims[i];
      hubBaseline = sum / (end - start);
    }
  }

  let geoSiblingMax: number | null = null;
  let geoSiblingSecond: number | null = null;
  const geoVecs = ctx?.geoAnchorVectors;
  if (geoVecs && geoVecs.length > 1 && geoItemSims) {
    let bestGeoIdx = -1;
    let bestGeoKwSim = -Infinity;
    for (let g = 0; g < geoVecs.length; g++) {
      const gv = geoVecs[g];
      if (gv.length !== kwVec.length) continue;
      const sim = cosineSimilarity(kwVec, gv);
      if (sim > bestGeoKwSim) {
        bestGeoKwSim = sim;
        bestGeoIdx = g;
      }
    }

    if (bestGeoKwSim >= 0.65 && bestGeoIdx >= 0) {
      let g1 = -Infinity;
      let g2 = -Infinity;
      for (let g = 0; g < geoVecs.length; g++) {
        if (g === bestGeoIdx) continue;
        const gv = geoVecs[g];
        if (gv.length !== kwVec.length) continue;
        if (cosineSimilarity(kwVec, gv) >= 0.9) continue;
        const sim = geoItemSims[g];
        if (sim >= g1) {
          g2 = g1;
          g1 = sim;
        } else if (sim > g2) {
          g2 = sim;
        }
      }
      if (g1 > -Infinity) {
        geoSiblingMax = g1;
        geoSiblingSecond = g2 > -Infinity ? g2 : g1;
      }
    }
  }

  let kwCodeHub: number | null = null;
  let codeSiblingMax: number | null = null;
  const codeVecs = ctx?.codeAnchorVectors;
  if (codeVecs && codeVecs.length > 0 && codeItemSims) {
    const nonSelfKwSims: number[] = [];
    let bestCodeItem = -Infinity;
    for (let c = 0; c < codeVecs.length; c++) {
      const cv = codeVecs[c];
      if (cv.length !== kwVec.length) continue;
      const kwSim = cosineSimilarity(kwVec, cv);
      if (kwSim >= 0.88) continue;
      nonSelfKwSims.push(kwSim);
      const itemSim = codeItemSims[c];
      if (itemSim > bestCodeItem) {
        bestCodeItem = itemSim;
      }
    }
    if (nonSelfKwSims.length > 0) {
      nonSelfKwSims.sort((a, b) => b - a);
      const topK = Math.min(3, nonSelfKwSims.length);
      let sum = 0;
      for (let i = 0; i < topK; i++) sum += nonSelfKwSims[i];
      kwCodeHub = sum / topK;
      if (bestCodeItem > -Infinity) {
        codeSiblingMax = bestCodeItem;
      }
    }
  }

  return { uiMax, hubBaseline, geoSiblingMax, geoSiblingSecond, kwCodeHub, codeSiblingMax };
}

export interface VisualDomainContext {
  /** Competing visual domain prompts encoded in CLIP ViT-B/16 512-d space */
  domainVisualVectors?: Float32Array[];
  /** Same competing domain labels encoded in MiniLM 384-d space to exclude a rule's own home category */
  domainTextVectors?: Float32Array[];
  /** Competing geographic/regional prompts encoded in CLIP ViT-B/16 512-d space */
  geoVisualVectors?: Float32Array[];
  /** Same geographic/regional labels encoded in MiniLM 384-d space to identify geographic rules */
  geoTextVectors?: Float32Array[];
}

function computeVisualCompetingBaseline(
  imageVec: Float32Array,
  ruleTextVectors: Float32Array[] | undefined,
  ctx?: VisualDomainContext
): number | null {
  const domVis = ctx?.domainVisualVectors;
  if (!domVis || domVis.length === 0) return null;
  const domTxt = ctx?.domainTextVectors;

  let top1 = -Infinity;
  let top2 = -Infinity;
  let count = 0;

  for (let d = 0; d < domVis.length; d++) {
    const dv = domVis[d];
    if (dv.length !== imageVec.length) continue;

    // Exclude domains that semantically overlap with the rule's own keywords in MiniLM space
    if (domTxt && domTxt[d] && ruleTextVectors && ruleTextVectors.length > 0) {
      let overlapsRule = false;
      for (let k = 0; k < ruleTextVectors.length; k++) {
        if (cosineSimilarity(ruleTextVectors[k], domTxt[d]) >= 0.35) {
          overlapsRule = true;
          break;
        }
      }
      if (overlapsRule) continue;
    }

    const sim = cosineSimilarity(imageVec, dv);
    count++;
    if (sim >= top1) {
      top2 = top1;
      top1 = sim;
    } else if (sim > top2) {
      top2 = sim;
    }
  }

  if (count === 0) return null;
  let baseline = count === 1 ? top1 : (top1 + top2) / 2;

  // If the rule targets a country/region, also compete visually against other countries/regions
  // (e.g. an Indian TV sitcom thumbnail scoring higher on "India" than "Pakistan").
  const geoVis = ctx?.geoVisualVectors;
  const geoTxt = ctx?.geoTextVectors;
  if (geoVis && geoTxt && geoVis.length > 1 && ruleTextVectors && ruleTextVectors.length > 0) {
    let bestGeoIdx = -1;
    let bestGeoKwSim = -Infinity;
    for (let g = 0; g < geoTxt.length; g++) {
      const gt = geoTxt[g];
      if (!gt || gt.length === 0) continue;
      for (let k = 0; k < ruleTextVectors.length; k++) {
        const sim = cosineSimilarity(ruleTextVectors[k], gt);
        if (sim > bestGeoKwSim) {
          bestGeoKwSim = sim;
          bestGeoIdx = g;
        }
      }
    }

    if (bestGeoKwSim >= 0.55 && bestGeoIdx >= 0) {
      let geoBest = -Infinity;
      for (let g = 0; g < geoVis.length; g++) {
        if (g === bestGeoIdx) continue;
        const gv = geoVis[g];
        if (!gv || gv.length !== imageVec.length) continue;
        const sim = cosineSimilarity(imageVec, gv);
        if (sim > geoBest) geoBest = sim;
      }
      if (geoBest > baseline) {
        baseline = geoBest;
      }
    }
  }

  return baseline;
}

export function bestEmbeddingSimilarity(
  itemVec: Float32Array,
  keywordVecs: Float32Array[],
  kind: 'image_text' | 'text_text',
  visualAnchorVectors?: Float32Array[],
  textAnchorVectors?: Float32Array[],
  visualDomainCtx?: VisualDomainContext,
  ruleTextVectors?: Float32Array[],
  textCalibrationCtx?: TextCalibrationContext,
  textFieldKind: TextFieldKind = 'title'
): { score: number; bestIndex: number } {
  let bestScore = 0;
  let bestIndex = -1;

  const uiAnchors = textCalibrationCtx?.uiAnchorVectors ?? textAnchorVectors;
  const textUiMax = kind === 'text_text' ? computeMaxCosine(itemVec, uiAnchors) : null;

  // Precompute item-to-anchor cosines once across all keywords in this rule
  let refItemSims: Float32Array | null = null;
  let geoItemSims: Float32Array | null = null;
  let codeItemSims: Float32Array | null = null;
  if (kind === 'text_text' && textCalibrationCtx) {
    const refVecs = textCalibrationCtx.referenceVectors;
    if (refVecs && refVecs.length > 0) {
      refItemSims = new Float32Array(refVecs.length);
      for (let i = 0; i < refVecs.length; i++) {
        refItemSims[i] =
          refVecs[i].length === itemVec.length ? cosineSimilarity(itemVec, refVecs[i]) : 0;
      }
    }
    const geoVecs = textCalibrationCtx.geoAnchorVectors;
    if (geoVecs && geoVecs.length > 0) {
      geoItemSims = new Float32Array(geoVecs.length);
      for (let i = 0; i < geoVecs.length; i++) {
        geoItemSims[i] =
          geoVecs[i].length === itemVec.length ? cosineSimilarity(itemVec, geoVecs[i]) : 0;
      }
    }
    const codeVecs = textCalibrationCtx.codeAnchorVectors;
    if (codeVecs && codeVecs.length > 0) {
      codeItemSims = new Float32Array(codeVecs.length);
      for (let i = 0; i < codeVecs.length; i++) {
        codeItemSims[i] =
          codeVecs[i].length === itemVec.length ? cosineSimilarity(itemVec, codeVecs[i]) : 0;
      }
    }
  }

  const competingVisualBaseline =
    kind === 'image_text'
      ? computeVisualCompetingBaseline(itemVec, ruleTextVectors, visualDomainCtx)
      : null;
  const legacyAnchorMean =
    kind === 'image_text' && competingVisualBaseline === null
      ? computeMeanCosine(itemVec, visualAnchorVectors)
      : null;

  for (let i = 0; i < keywordVecs.length; i++) {
    const kwVec = keywordVecs[i];
    if (!kwVec || kwVec.length === 0 || kwVec.length !== itemVec.length) continue;

    const raw = cosineSimilarity(itemVec, kwVec);
    let calibrated: number;
    if (kind === 'image_text') {
      calibrated =
        competingVisualBaseline !== null
          ? calibrateVisualWithCompetingDomains(raw, competingVisualBaseline)
          : calibrateVisualWithAnchors(raw, legacyAnchorMean);
    } else if (
      textCalibrationCtx?.referenceVectors ||
      textCalibrationCtx?.geoAnchorVectors ||
      textCalibrationCtx?.codeAnchorVectors
    ) {
      const metrics = computeTextAnchorMetricsForKeyword(
        kwVec,
        textUiMax,
        refItemSims,
        geoItemSims,
        codeItemSims,
        textCalibrationCtx
      );
      calibrated = calibrateTextWithContext(raw, metrics, textFieldKind);
    } else {
      calibrated = calibrateTextWithAnchors(raw, textUiMax);
    }

    if (calibrated > bestScore) {
      bestScore = calibrated;
      bestIndex = i;
    }
  }
  return { score: bestScore, bestIndex };
}

function normalizeThreshold(raw: number): number {
  if (!Number.isFinite(raw)) return 0.65;
  const scaled = raw > 1 ? raw / 100 : raw;
  return Math.max(0, Math.min(0.99, scaled));
}

export interface ScoreVideoParams {
  videoId: string;
  surface: SurfaceType;
  ruleSetHash: string;
  combinedText: string;
  descriptionLines?: string[];
  tags?: string[];
  rules: Rule[];
  textEmbedding?: Float32Array;
  channelEmbedding?: Float32Array;
  descriptionEmbedding?: Float32Array;
  tagsEmbedding?: Float32Array;
  imageEmbedding?: Float32Array;
  textAnchorVectors?: Float32Array[];
  textCalibrationContext?: TextCalibrationContext;
  visualAnchorVectors?: Float32Array[];
  visualDomainContext?: VisualDomainContext;
  ruleEmbeddingsMap: Map<string, RuleEmbeddingBundle>;
  inferenceMs: number;
  fromCache: boolean;
}

export function evaluateRulesHybrid(params: ScoreVideoParams): VideoEvaluationResult {
  const {
    videoId,
    surface,
    ruleSetHash,
    combinedText,
    descriptionLines,
    tags,
    rules,
    textEmbedding,
    channelEmbedding,
    descriptionEmbedding,
    tagsEmbedding,
    imageEmbedding,
    textAnchorVectors,
    textCalibrationContext,
    visualAnchorVectors,
    visualDomainContext,
    ruleEmbeddingsMap,
    inferenceMs,
    fromCache,
  } = params;

  const allMatches: RuleMatch[] = [];

  for (const rule of rules) {
    if (!rule.enabled || !rule.surfaces[surface] || rule.keywords.length === 0) continue;

    const threshold = normalizeThreshold(rule.threshold);
    const effectiveRule = threshold === rule.threshold ? rule : { ...rule, threshold };
    const descriptionEnabled = effectiveRule.modalities.description !== false;
    let bestRuleMatch: RuleMatch | null = null;

    // 1. Stage 0: Deterministic multilingual exact/fuzzy/compound keyword match on Title + Channel
    if (effectiveRule.modalities.text && combinedText) {
      const detMatch = matchRuleDeterministic(effectiveRule, combinedText, 'exact_text');
      if (detMatch) {
        bestRuleMatch = detMatch;
      }
    }

    // 1B. Stage 0: Per-tag and per-line deterministic match on sanitized Description & Tags
    //     (checked individually so unrelated words across distant lines never falsely combine!)
    if (descriptionEnabled && (!bestRuleMatch || bestRuleMatch.score < 0.97)) {
      if (tags && tags.length > 0) {
        for (const tag of tags) {
          const tagHit = matchRuleDeterministic(effectiveRule, tag, 'description_tags');
          if (tagHit && (!bestRuleMatch || tagHit.score > bestRuleMatch.score)) {
            bestRuleMatch = {
              ...tagHit,
              matchedExcerpt: tag.startsWith('#') ? tag : `#${tag}`,
            };
            if (bestRuleMatch.score >= 0.97) break;
          }
        }
      }
      if ((!bestRuleMatch || bestRuleMatch.score < 0.97) && descriptionLines && descriptionLines.length > 0) {
        for (const line of descriptionLines) {
          const lineHit = matchRuleDeterministic(effectiveRule, line, 'description_tags');
          if (lineHit && (!bestRuleMatch || lineHit.score > bestRuleMatch.score)) {
            bestRuleMatch = lineHit;
            if (bestRuleMatch.score >= 0.97) break;
          }
        }
      }
    }

    // Exact phrase match (>= 0.97) already outranks semantic (max 0.95), visual (max 0.94),
    // and cross-modal fusion (max 0.97), so skip redundant embedding dot-products.
    if (bestRuleMatch && bestRuleMatch.score >= 0.97) {
      allMatches.push(bestRuleMatch);
      continue;
    }

    const bundle = ruleEmbeddingsMap.get(effectiveRule.id);

    let semanticTextScore = 0;
    let semanticTextExcerpt: string | undefined;
    let visualScore = 0;
    let visualExcerpt: string | undefined;

    // 2. Stage 1A: Multilingual semantic text embedding match on title AND channel name
    //    (MiniLM + UI noise + CSLS hubness + geographic sibling calibration)
    if (effectiveRule.modalities.text && bundle && bundle.textVectors.length > 0) {
      let bestTextScore = 0;
      let bestTextIdx = -1;

      if (textEmbedding && textEmbedding.length > 0) {
        const res = bestEmbeddingSimilarity(
          textEmbedding,
          bundle.textVectors,
          'text_text',
          undefined,
          textAnchorVectors,
          undefined,
          undefined,
          textCalibrationContext,
          'title'
        );
        if (res.bestIndex >= 0 && res.score > bestTextScore) {
          bestTextScore = res.score;
          bestTextIdx = res.bestIndex;
        }
      }

      if (channelEmbedding && channelEmbedding.length > 0) {
        const res = bestEmbeddingSimilarity(
          channelEmbedding,
          bundle.textVectors,
          'text_text',
          undefined,
          textAnchorVectors,
          undefined,
          undefined,
          textCalibrationContext,
          'channel'
        );
        if (res.bestIndex >= 0 && res.score > bestTextScore) {
          bestTextScore = res.score;
          bestTextIdx = res.bestIndex;
        }
      }

      if (bestTextIdx >= 0) {
        semanticTextScore = bestTextScore;
        semanticTextExcerpt =
          effectiveRule.keywords[bestTextIdx % effectiveRule.keywords.length] ??
          effectiveRule.keywords[0];
        if (bestTextScore >= threshold && (!bestRuleMatch || bestTextScore > bestRuleMatch.score)) {
          bestRuleMatch = {
            ruleId: effectiveRule.id,
            ruleName: effectiveRule.name,
            ruleType: effectiveRule.type,
            score: bestTextScore,
            modality: 'semantic_text',
            matchedExcerpt: semanticTextExcerpt,
            glowColor: effectiveRule.type === 'highlighter' ? effectiveRule.glowColor : undefined,
          };
        }
      }
    }

    // 2B. Stage 1A-desc: Multilingual semantic MiniLM match on sanitized Description & Tags
    if (descriptionEnabled && bundle && bundle.textVectors.length > 0) {
      let bestDescScore = 0;
      let bestDescIdx = -1;

      if (descriptionEmbedding && descriptionEmbedding.length > 0) {
        const res = bestEmbeddingSimilarity(
          descriptionEmbedding,
          bundle.textVectors,
          'text_text',
          undefined,
          textAnchorVectors,
          undefined,
          undefined,
          textCalibrationContext,
          'description'
        );
        if (res.bestIndex >= 0 && res.score > bestDescScore) {
          bestDescScore = res.score;
          bestDescIdx = res.bestIndex;
        }
      }

      if (tagsEmbedding && tagsEmbedding.length > 0) {
        const res = bestEmbeddingSimilarity(
          tagsEmbedding,
          bundle.textVectors,
          'text_text',
          undefined,
          textAnchorVectors,
          undefined,
          undefined,
          textCalibrationContext,
          'tags'
        );
        if (res.bestIndex >= 0 && res.score > bestDescScore) {
          bestDescScore = res.score;
          bestDescIdx = res.bestIndex;
        }
      }

      if (bestDescIdx >= 0) {
        if (bestDescScore > semanticTextScore) {
          semanticTextScore = bestDescScore;
        }
        const descExcerpt =
          effectiveRule.keywords[bestDescIdx % effectiveRule.keywords.length] ??
          effectiveRule.keywords[0];
        if (bestDescScore >= threshold && (!bestRuleMatch || bestDescScore > bestRuleMatch.score)) {
          bestRuleMatch = {
            ruleId: effectiveRule.id,
            ruleName: effectiveRule.name,
            ruleType: effectiveRule.type,
            score: bestDescScore,
            modality: 'description_tags',
            matchedExcerpt: descExcerpt,
            glowColor: effectiveRule.type === 'highlighter' ? effectiveRule.glowColor : undefined,
          };
        }
      }
    }

    // 3. Stage 1B: Visual thumbnail embedding match (CLIP ViT-B/16 + symmetric competing-domain & geo guard)
    if (
      effectiveRule.modalities.visual &&
      imageEmbedding &&
      imageEmbedding.length > 0 &&
      bundle &&
      bundle.visualVectors.length > 0
    ) {
      const { score, bestIndex } = bestEmbeddingSimilarity(
        imageEmbedding,
        bundle.visualVectors,
        'image_text',
        visualAnchorVectors,
        undefined,
        visualDomainContext,
        bundle.textVectors
      );
      if (bestIndex >= 0) {
        visualScore = score;
        visualExcerpt =
          effectiveRule.keywords[bestIndex % effectiveRule.keywords.length] ??
          effectiveRule.keywords[0];
        if (score >= threshold && (!bestRuleMatch || score > bestRuleMatch.score)) {
          bestRuleMatch = {
            ruleId: effectiveRule.id,
            ruleName: effectiveRule.name,
            ruleType: effectiveRule.type,
            score,
            modality: 'visual_thumbnail',
            matchedExcerpt: visualExcerpt,
            glowColor: effectiveRule.type === 'highlighter' ? effectiveRule.glowColor : undefined,
          };
        }
      }
    }

    // 4. Cross-modal ranking bonus ONLY when a modality ALREADY met the user's threshold
    //    (never lets two weak below-threshold scores bypass rule.threshold!).
    if (bestRuleMatch && semanticTextScore >= 0.55 && visualScore >= 0.55) {
      const secondary = Math.min(semanticTextScore, visualScore);
      const boosted = Math.min(0.97, bestRuleMatch.score + 0.06 * secondary);
      if (boosted > bestRuleMatch.score) {
        bestRuleMatch = { ...bestRuleMatch, score: boosted };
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
  ruleEmbeddingsMap: Map<string, RuleEmbeddingBundle>,
  onlyFilters = true,
  visualAnchorVectors?: Float32Array[],
  textAnchorVectors?: Float32Array[],
  visualDomainContext?: VisualDomainContext,
  textCalibrationContext?: TextCalibrationContext
): RuleMatch | null {
  let best: RuleMatch | null = null;

  for (const rule of rules) {
    if (!rule.enabled || !rule.surfaces[surface] || rule.keywords.length === 0) continue;
    if (onlyFilters && rule.type !== 'filter') continue;
    if (modality === 'caption' && !rule.modalities.captions) continue;
    if (modality === 'video_frame' && !rule.modalities.visual) continue;

    const threshold = normalizeThreshold(rule.threshold);
    const effectiveRule = threshold === rule.threshold ? rule : { ...rule, threshold };

    if (modality === 'caption' && rawText) {
      const det = matchRuleDeterministic(effectiveRule, rawText, 'caption');
      if (det && (!best || det.score > best.score)) {
        best = det;
        if (det.score >= 0.97) continue;
      }
    }

    const bundle = ruleEmbeddingsMap.get(effectiveRule.id);
    const kwVecs =
      modality === 'video_frame' ? bundle?.visualVectors : bundle?.textVectors;
    if (itemVec && itemVec.length > 0 && kwVecs && kwVecs.length > 0) {
      const kind = modality === 'video_frame' ? 'image_text' : 'text_text';
      const fieldKind: TextFieldKind = modality === 'caption' ? 'caption' : 'title';
      const { score, bestIndex } = bestEmbeddingSimilarity(
        itemVec,
        kwVecs,
        kind,
        visualAnchorVectors,
        textAnchorVectors,
        visualDomainContext,
        bundle?.textVectors,
        textCalibrationContext,
        fieldKind
      );
      if (bestIndex >= 0 && score >= threshold && (!best || score > best.score)) {
        best = {
          ruleId: effectiveRule.id,
          ruleName: effectiveRule.name,
          ruleType: effectiveRule.type,
          score,
          modality,
          matchedExcerpt:
            effectiveRule.keywords[bestIndex % effectiveRule.keywords.length] ??
            effectiveRule.keywords[0],
        };
      }
    }
  }

  return best;
}
