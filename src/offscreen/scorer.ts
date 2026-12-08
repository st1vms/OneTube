import { matchNsfwExplicitMarker } from '../shared/builtin-rules';
import {
  matchRuleAgainstStructuredEntity,
  matchRuleDeterministic,
  meetsThreshold,
  normalizeMultilingualText,
  normalizeThreshold,
} from '../shared/text-matcher';
import {
  NSFW_RULE_ID,
  type CardCaptionSegment,
  type MatchModality,
  type Rule,
  type RuleMatch,
  type StructuredVideoInfoItem,
  type SurfaceType,
  type VideoEvaluationResult,
} from '../shared/types';

export interface RuleEmbeddingBundle {
  /** Multilingual sentence-embedding vectors (MiniLM, 384-d) for text-to-text matching */
  textVectors: Float32Array[];
  /** Visual-language text prompt vectors (CLIP ViT-B/16, 512-d) for image-to-text matching */
  visualVectors: Float32Array[];
  /** Optional human-readable labels aligned with `visualVectors` (used by curated built-in rules) */
  visualPromptLabels?: string[];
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
 * aligned with user sensitivity presets (Broad 52% / Balanced 70% / Strict 85% / Exact 96%+):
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
 *   (raw ~0.25–0.29, margin +0.029..+0.078) pass Balanced (>=70%) and Strict (>=85%),
 *   while ads, music covers, dark screens, and off-topic frames stay <= 52%.
 *   Capped at 0.94 so high thresholds stay strictly respected.
 */
export type TextFieldKind = 'title' | 'channel' | 'description' | 'tags' | 'caption';

export function calibrateCosineToConfidence(
  rawCosine: number,
  kind: 'image_text' | 'text_text',
  fieldKind: TextFieldKind = 'title'
): number {
  const clamped = Math.max(-1, Math.min(1, rawCosine));
  if (kind === 'image_text') {
    const z = (clamped - 0.228) * 28;
    return Math.min(0.94, 1 / (1 + Math.exp(-z)));
  }
  // Bare YouTube channel handles/usernames ("ViniiTube", "Muse Asia", "Gigguk") are short proper nouns
  // prone to subword hubness (~0.38..0.48) in MiniLM; require genuine semantic synonymy (>= ~0.54)
  // while Stage 0A deterministic keyword matching still catches exact/prefix channel names at 90%–98%.
  if (fieldKind === 'channel') {
    const z = (clamped - 0.5) * 15;
    return Math.min(0.92, 1 / (1 + Math.exp(-z)));
  }
  const z = (clamped - 0.305) * 8.5;
  return Math.min(0.95, 1 / (1 + Math.exp(-z)));
}

export interface TextCalibrationContext {
  /** Generic non-topical YouTube UI strings ("Watch video", "Guarda", "Il mio mix", ...) */
  uiAnchorVectors?: Float32Array[];
  /** Content topic/genre anchors (without geographic countries) for competing-domain checks */
  topicAnchorVectors?: Float32Array[];
  /** Diverse topic + geographic reference anchors used for CSLS-style hubness debiasing */
  referenceVectors?: Float32Array[];
  /** L2-normalized mean direction of `referenceVectors` for shared anisotropic-cone debiasing */
  centroidVector?: Float32Array;
  /** Mutually-exclusive country/region anchors used to disambiguate geographic rules */
  geoAnchorVectors?: Float32Array[];
  /** Representative alphanumeric model/version code anchors to guard degenerate acronym+digit hubs */
  codeAnchorVectors?: Float32Array[];
}

export interface TextAnchorMetrics {
  uiMax: number | null;
  hubBaseline: number | null;
  debiasedCosine?: number | null;
  topCompetingTopic?: number | null;
  homeTopicSim?: number | null;
  topicSiblingMax?: number | null;
  topicSiblingSecond?: number | null;
  geoSiblingMax: number | null;
  geoSiblingSecond: number | null;
  kwCodeHub?: number | null;
  codeSiblingMax?: number | null;
}

export function calibrateTextWithAnchors(
  rawCosine: number,
  textAnchorMaxCosine: number | null,
  fieldKind: TextFieldKind = 'title'
): number {
  const rawConf = calibrateCosineToConfidence(rawCosine, 'text_text', fieldKind);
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
 * Calibrates MiniLM text-text cosine similarity using general, language-agnostic guards:
 * 1. Generic YouTube UI noise anchor suppression (`uiMax >= 0.68`).
 * 2. CSLS-style hubness/anisotropy debiasing & competing-domain check for short channel handles.
 * 3. Mutually-exclusive geographic sibling competition.
 * 4. Alphanumeric code-cluster guard.
 */
export function calibrateTextWithContext(
  rawCosine: number,
  metrics: TextAnchorMetrics,
  fieldKind: TextFieldKind = 'title'
): number {
  let conf = calibrateTextWithAnchors(rawCosine, metrics.uiMax, fieldKind);

  if (
    fieldKind !== 'channel' &&
    metrics.geoSiblingMax === null &&
    metrics.debiasedCosine !== undefined &&
    metrics.debiasedCosine !== null
  ) {
    // Projecting out MiniLM's shared anisotropic cone (`centroidVector`) + gentle keyword-side CSLS
    // excess removes spurious alignment on isolated/stylized song titles ("Iridescent", "Flower In A Hurricane..."),
    // shifted +0.04 onto the standard text_text confidence curve (midpoint ~0.265).
    const debiasedConf = calibrateCosineToConfidence(metrics.debiasedCosine + 0.04, 'text_text', fieldKind);
    conf = Math.min(conf, debiasedConf);
  }

  const hubFloor = fieldKind === 'channel' ? 0.2 : 0.25;
  if (metrics.hubBaseline !== null && metrics.hubBaseline > hubFloor) {
    const hubMid =
      fieldKind === 'channel'
        ? 0.155
        : fieldKind === 'caption' || fieldKind === 'description' || fieldKind === 'tags'
          ? 0.08
          : 0.065;
    const hubMargin = rawCosine - metrics.hubBaseline;
    const hubConf = Math.min(0.95, 1 / (1 + Math.exp(-(hubMargin - hubMid) * 14)));
    conf = Math.min(conf, hubConf);
  }

  if (
    fieldKind === 'channel' &&
    metrics.topCompetingTopic !== undefined &&
    metrics.topCompetingTopic !== null
  ) {
    const topicMargin = rawCosine - metrics.topCompetingTopic;
    const topicConf = Math.min(0.92, 1 / (1 + Math.exp(-(topicMargin - 0.03) * 14)));
    conf = Math.min(conf, topicConf);
    // Also apply symmetric home-topic comparison on channel names (excluding geographic rules)
    // so non-matching TV show / drama channel names ("Taarak Mehta Ka Ooltah Chashmah Episodes")
    // cannot rely on bare-word hubness when a competing content topic anchor clearly wins.
    if (
      metrics.geoSiblingMax === null &&
      metrics.homeTopicSim !== undefined &&
      metrics.homeTopicSim !== null &&
      metrics.topicSiblingMax !== undefined &&
      metrics.topicSiblingMax !== null &&
      metrics.topicSiblingMax >= 0.32
    ) {
      const homeChannelConf = Math.min(
        0.92,
        1 / (1 + Math.exp(-(metrics.homeTopicSim - metrics.topicSiblingMax - 0.015) * 15))
      );
      conf = Math.min(conf, homeChannelConf);
    }
  } else if (
    fieldKind !== 'channel' &&
    metrics.geoSiblingMax === null &&
    metrics.topicSiblingMax !== undefined &&
    metrics.topicSiblingMax !== null &&
    metrics.topicSiblingMax >= 0.32
  ) {
    // Symmetric competing content-topic guard (excluding geographic anchors so geo+topic titles like
    // "Lahore Street Food" are never penalized, and preserving true dual-topic co-mentions like
    // "Minecraft Piano Soundtrack" via the second-highest competing topic).
    // When the keyword maps strongly to a home topic anchor (e.g. "anime", "music", "food", "gaming"),
    // compare apples-to-apples (`homeTopicSim` vs competing multi-word topic anchors) so bare-word
    // hubness on foreign/live-action titles cannot beat a higher-scoring competing topic anchor.
    // Require genuinely strong home-topic alignment (>= 0.43) and tight closeness to topicSiblingMax
    // (>= -0.025) before invoking dual-topic forgiveness so single-topic foreign drama titles with
    // lukewarm hubness (~0.38–0.41) cannot discard their winning competing drama/movie anchor.
    const useHomeTopic =
      metrics.homeTopicSim !== undefined && metrics.homeTopicSim !== null;
    const topicLhs = useHomeTopic ? metrics.homeTopicSim! : rawCosine;
    const isDualTopic =
      topicLhs >= (useHomeTopic ? 0.43 : 0.48) &&
      metrics.topicSiblingSecond !== undefined &&
      metrics.topicSiblingSecond !== null &&
      topicLhs - metrics.topicSiblingSecond >= 0.09 &&
      topicLhs - metrics.topicSiblingMax >= (useHomeTopic ? -0.025 : -0.06);
    const refTopic = isDualTopic ? metrics.topicSiblingSecond! : metrics.topicSiblingMax;
    const topicMid = useHomeTopic
      ? fieldKind === 'description' || fieldKind === 'tags'
        ? 0.03
        : 0.015
      : fieldKind === 'description' || fieldKind === 'tags'
        ? 0.05
        : 0.025;
    const topicConf = Math.min(
      0.95,
      1 / (1 + Math.exp(-(topicLhs - refTopic - topicMid) * 15))
    );
    conf = Math.min(conf, topicConf);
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

  // 4. Alphanumeric code, short-acronym & OOV-handle cluster guard: when a non-home-topic keyword
  //    collapses into MiniLM's degenerate code/acronym hub (e.g. "gta", "gta 6", "gpt 5", "ps5",
  //    "cod", "ufc", kwCodeHub >= 0.41), require `rawCosine` to beat competing unrelated code,
  //    acronym, and OOV handle anchors (with a stricter +0.08 margin on bare channel handles like
  //    "NPCAPIENS", "KSI", "xQc", "IGN") AND clear the keyword-side CSLS floor.
  if (
    (metrics.homeTopicSim === undefined || metrics.homeTopicSim === null) &&
    metrics.kwCodeHub !== undefined &&
    metrics.kwCodeHub !== null &&
    metrics.kwCodeHub >= 0.41 &&
    metrics.codeSiblingMax !== undefined &&
    metrics.codeSiblingMax !== null
  ) {
    const codeSibMid = fieldKind === 'channel' ? 0.08 : 0.03;
    const codeSibConf = Math.min(
      0.95,
      1 / (1 + Math.exp(-(rawCosine - metrics.codeSiblingMax - codeSibMid) * 16))
    );
    const effectiveHub = Math.min(0.46, metrics.kwCodeHub);
    const kwCslsConf = Math.min(
      0.95,
      1 / (1 + Math.exp(-(rawCosine - 0.55 * effectiveHub - 0.16) * 12))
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

function computeCentroidDebiasedCosine(
  a: Float32Array,
  b: Float32Array,
  mu: Float32Array,
  alpha = 0.85
): number {
  const len = a.length;
  if (len === 0 || b.length !== len || mu.length !== len) return 0;
  const da = cosineSimilarity(a, mu);
  const db = cosineSimilarity(b, mu);
  let dot = 0;
  let normSqA = 0;
  let normSqB = 0;
  for (let i = 0; i < len; i++) {
    const ai = a[i] - alpha * da * mu[i];
    const bi = b[i] - alpha * db * mu[i];
    dot += ai * bi;
    normSqA += ai * ai;
    normSqB += bi * bi;
  }
  const denom = Math.sqrt(normSqA) * Math.sqrt(normSqB);
  return denom > 0 ? dot / denom : 0;
}

function computeTextAnchorMetricsForKeyword(
  itemVec: Float32Array,
  kwVec: Float32Array,
  uiMax: number | null,
  centroidVec: Float32Array | null,
  topicItemSims: Float32Array | null,
  refItemSims: Float32Array | null,
  geoItemSims: Float32Array | null,
  codeItemSims: Float32Array | null,
  ctx?: TextCalibrationContext
): TextAnchorMetrics {
  let hubBaseline: number | null = null;
  let debiasedCosine: number | null = null;
  let topCompetingTopic: number | null = null;
  let homeTopicSim: number | null = null;
  let topicSiblingMax: number | null = null;
  let topicSiblingSecond: number | null = null;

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

  // Geographic rules already compete mutually exclusively via `geoSiblingMax` (`Italy` vs `France`),
  // so travel/food/news videos in that country must never be penalized by `topicSiblingMax` or the
  // country-weighted global centroid.
  const isGeoKeyword = geoSiblingMax !== null;

  const topicVecs = ctx?.topicAnchorVectors;
  if (!isGeoKeyword && topicVecs && topicVecs.length > 0 && topicItemSims) {
    let bestTopicIdx = -1;
    let bestTopicKwSim = -Infinity;
    let t1 = -Infinity;
    let t2 = -Infinity;
    for (let t = 0; t < topicVecs.length; t++) {
      const tv = topicVecs[t];
      if (tv.length !== kwVec.length) continue;
      const kwTopicSim = cosineSimilarity(kwVec, tv);
      if (kwTopicSim > bestTopicKwSim) {
        bestTopicKwSim = kwTopicSim;
        bestTopicIdx = t;
      }
      // Exclude home/adjacent topic anchors overlapping the keyword itself (e.g. drama <-> soap opera/movie, politics <-> news)
      if (kwTopicSim >= 0.41) continue;
      const sim = topicItemSims[t];
      if (sim >= t1) {
        t2 = t1;
        t1 = sim;
      } else if (sim > t2) {
        t2 = sim;
      }
    }
    if (bestTopicKwSim >= 0.56 && bestTopicIdx >= 0) {
      homeTopicSim = topicItemSims[bestTopicIdx];
    }
    if (t1 > -Infinity) {
      topicSiblingMax = t1;
      topicSiblingSecond = t2 > -Infinity ? t2 : t1;
    }
  }

  const refVecs = ctx?.referenceVectors;
  const kwRefNonOverlappingSims: number[] = [];
  if (refVecs && refVecs.length > 0 && refItemSims) {
    const bgSims: number[] = [];
    for (let i = 0; i < refVecs.length; i++) {
      const rv = refVecs[i];
      if (rv.length !== kwVec.length) continue;
      const kwRefSim = cosineSimilarity(kwVec, rv);
      // Exclude anchors closely overlapping the target keyword itself
      if (kwRefSim >= 0.48) continue;
      bgSims.push(refItemSims[i]);
      kwRefNonOverlappingSims.push(kwRefSim);
    }
    if (bgSims.length > 0) {
      bgSims.sort((a, b) => b - a);
      topCompetingTopic = bgSims[0];
      // Skip top 2 anchors so dual-topic videos (e.g. "Lahore Street Food") are not penalized
      // by their legitimate orthogonal topic, then average the next 5 anchors as hub baseline.
      const start = bgSims.length > 2 ? 2 : 0;
      const end = Math.min(start + 5, bgSims.length);
      let sum = 0;
      for (let i = start; i < end; i++) sum += bgSims[i];
      hubBaseline = sum / (end - start);
    }
  }

  if (!isGeoKeyword && centroidVec && centroidVec.length === kwVec.length) {
    let rawDebiased = computeCentroidDebiasedCosine(itemVec, kwVec, centroidVec, 0.85);
    if (kwRefNonOverlappingSims.length > 0) {
      kwRefNonOverlappingSims.sort((a, b) => b - a);
      const topK = Math.min(7, kwRefNonOverlappingSims.length);
      let kwHubSum = 0;
      for (let i = 0; i < topK; i++) kwHubSum += kwRefNonOverlappingSims[i];
      const kwHub = kwHubSum / topK;
      rawDebiased -= 0.3 * Math.max(0, kwHub - 0.34);
    }
    debiasedCosine = rawDebiased;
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
      const topK = Math.min(codeVecs.length >= 10 ? 5 : 3, nonSelfKwSims.length);
      let sum = 0;
      for (let i = 0; i < topK; i++) sum += nonSelfKwSims[i];
      kwCodeHub = sum / topK;
      if (bestCodeItem > -Infinity) {
        codeSiblingMax = bestCodeItem;
      }
    }
  }

  return {
    uiMax,
    hubBaseline,
    debiasedCosine,
    topCompetingTopic,
    homeTopicSim,
    topicSiblingMax,
    topicSiblingSecond,
    geoSiblingMax,
    geoSiblingSecond,
    kwCodeHub,
    codeSiblingMax,
  };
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

  const competingSims: number[] = [];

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

    competingSims.push(cosineSimilarity(imageVec, dv));
  }

  if (competingSims.length === 0) return null;
  competingSims.sort((a, b) => b - a);
  // Average up to top-4 competing domains so one adjacent sibling (e.g. gaming or album art on
  // stylized dark anime thumbnails) cannot single-handedly veto a clear visual winner while
  // blank/dark frames and unrelated topics remain strongly suppressed.
  const topK = Math.min(4, competingSims.length);
  let sum = 0;
  for (let i = 0; i < topK; i++) {
    sum += competingSims[i];
  }
  let baseline = sum / topK;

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
  let topicItemSims: Float32Array | null = null;
  let refItemSims: Float32Array | null = null;
  let geoItemSims: Float32Array | null = null;
  let codeItemSims: Float32Array | null = null;
  if (kind === 'text_text' && textCalibrationCtx) {
    const topicVecs = textCalibrationCtx.topicAnchorVectors;
    if (topicVecs && topicVecs.length > 0) {
      topicItemSims = new Float32Array(topicVecs.length);
      for (let i = 0; i < topicVecs.length; i++) {
        topicItemSims[i] =
          topicVecs[i].length === itemVec.length ? cosineSimilarity(itemVec, topicVecs[i]) : 0;
      }
    }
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

  // Resolve centroid vector (either precomputed at model load or derived on real high-dim ref anchors)
  let resolvedCentroid: Float32Array | null = null;
  if (kind === 'text_text' && textCalibrationCtx) {
    if (
      textCalibrationCtx.centroidVector &&
      textCalibrationCtx.centroidVector.length === itemVec.length
    ) {
      resolvedCentroid = textCalibrationCtx.centroidVector;
    } else if (
      textCalibrationCtx.referenceVectors &&
      textCalibrationCtx.referenceVectors.length >= 16 &&
      itemVec.length >= 64
    ) {
      const sum = new Float32Array(itemVec.length);
      for (const rv of textCalibrationCtx.referenceVectors) {
        if (rv.length !== itemVec.length) continue;
        for (let d = 0; d < itemVec.length; d++) sum[d] += rv[d];
      }
      resolvedCentroid = l2Normalize(sum);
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
      textCalibrationCtx?.centroidVector ||
      textCalibrationCtx?.topicAnchorVectors ||
      textCalibrationCtx?.referenceVectors ||
      textCalibrationCtx?.geoAnchorVectors ||
      textCalibrationCtx?.codeAnchorVectors
    ) {
      const metrics = computeTextAnchorMetricsForKeyword(
        itemVec,
        kwVec,
        textUiMax,
        resolvedCentroid,
        topicItemSims,
        refItemSims,
        geoItemSims,
        codeItemSims,
        textCalibrationCtx
      );
      calibrated = calibrateTextWithContext(raw, metrics, textFieldKind);
    } else {
      calibrated = calibrateTextWithAnchors(raw, textUiMax, textFieldKind);
    }

    if (calibrated > bestScore) {
      bestScore = calibrated;
      bestIndex = i;
    }
  }
  return { score: bestScore, bestIndex };
}

export function scaleCategoryMatchScore(rawScore: number): number {
  return Math.min(0.92, rawScore * 0.94);
}

const GENERIC_MUSIC_KEYWORDS = new Set([
  'music',
  'musica',
  'musique',
  'musik',
  'muzyka',
  'muzik',
  'μουσικη',
  'музыка',
  '音楽',
  '音乐',
  '音樂',
  '음악',
  'संगीत',
  'موسيقى',
  'เพลง',
  'song',
  'songs',
  'canzone',
  'canzoni',
  'cancion',
  'canciones',
  'chanson',
  'chansons',
]);

/**
 * Returns true when a keyword is a broad generic "music" / "song" umbrella term
 * (multilingual). Generic music keywords are uniquely noisy on YouTube because
 * non-music vlogs, Shorts, gaming clips, and workouts routinely carry `#music`
 * hashtags or incidental background-music category tags.
 */
export function isGenericMusicKeyword(keyword?: string | null): boolean {
  if (!keyword) return false;
  return GENERIC_MUSIC_KEYWORDS.has(normalizeMultilingualText(keyword));
}

const MUSIC_CHANNEL_CUE_RE =
  /\b(?:vevo|records|recordings|music|musica|musik|musique|melody|melodies|beats|soundtrack|sounds|audio|symphony|orchestra|philharmonic|concert|concerts|quartet|choir|opera|acoustic|piano|guitar|dj|mtv|tiny\s+desk|colorsxstudios)\b|-\s*topic\s*$|音楽|음악|музык/iu;

const MUSIC_CONTENT_CUE_RE =
  /\b(?:official\s+(?:music\s+)?video|official\s+audio|official\s+mv|official\s+lyric|official\s+single|new\s+single|m\/v|music\s+video|lyrics?|lyric|testo|letras?|paroles|karaoke|feat\.?|ft\.?|remix|remixes|mashup|medley|(?:guitar|piano|violin|drum|vocal|acoustic|song|music|band|metal|rock|pop|full)\s+cover|cover\s+(?:by|song|version)|acoustic|unplugged|instrumental|soundtrack|ost|theme\s+song|opening\s+theme|ending\s+theme|album|mixtape|playlist|concert|live\s+(?:session|performance|concert|acoustic|unplugged)|spotify|apple\s+music|soundcloud|bandcamp|deezer|tidal|provided\s+to\s+youtube\s+by|auto-generated\s+by\s+youtube|composed\s+by|arranged\s+by|music\s+by|song|songs|canzone|cancion|chanson|lied|tracklist|bonus\s+track|title\s+track|art\s+track|backing\s+track|vocal|vocals|singer|chorus|lofi|lo-fi|(?:chill|lofi|lo-fi|trap|rap|hip[\s-]?hop|study|type)\s+beats|beats\s+to\s+(?:relax|study|sleep|chill)|hip\s*hop|hip-hop|rap\s+(?:song|music|battle|beat|album)|(?:hard|soft|classic|indie|alt(?:ernative)?|punk|prog(?:ressive)?|pop)\s+rock|rock\s+(?:band|song|music|concert|n\s*roll|anthem|ballad)|(?:heavy|death|black|thrash|nu|power|symphonic)\s+metal|metal\s+(?:band|song|music|cover|concert)|(?:deep|tech|french|progressive|electro|future)\s+house|house\s+music|(?:k-?pop|j-?pop|c-?pop|afro\s*pop|synth\s*pop|indie\s*pop)|pop\s+(?:song|music|hits?|stars?|ballad)|latin\s+(?:music|pop|hits?|jazz|beats?)|folk\s+(?:music|song|band|rock|singer)|country\s+(?:music|song|singer|hits?)|soul\s+(?:music|singer|jazz|r&b)|jazz|edm|techno|trance|dubstep|synthwave|reggaeton|afrobeats?|classical\s+music|blues\s+music|r&b|piano|guitar|violin|drums|cello|saxophone|trumpet|orchestra|symphony|choir|opera|dj\s+set|sped\s+up|slowed|reverb|nightcore|synth|electronic\s+music|record\s+label)\b|℗|\|\s*(?:op|ed)\s*\||\b(?:op|ed)\s*\d+\s*(?:full|hd|ver|version|\|)|\[\s*mv\s*\]|\(\s*mv\s*\)|歌詞|主題歌|歌ってみた|ミュージック|노래|뮤직/iu;

const MUSIC_TAG_EXTRA_CUE_RE =
  /\b(?:pop|rock|rap|hip\s*hop|hip-hop|electronic|indie|beats|latin|classical|blues|punk|metal|folk|r&b|soul|reggaeton|kpop|jpop|records|recordings|music\s+video|ost|lofi|lo-fi|mix)\b/i;

const NON_MUSIC_TITLE_CUE_RE =
  /\b(?:episode|ep\.?\s*\d+|part\s*\d+|tutorial|how\s+to|guide|review|unboxing|vlog|routine|workout|hiit|exercise|recipe|cooking|gameplay|walkthrough|playthrough|survival|highlights|goals|fails|compilation|prank|challenge|drama|serial|sitcom|comedy|podcast|interview|news|breaking|reaction|explained|tier\s+list|ranked|ranking|trailer|scene|clip|exhaust|engine|acceleration|supercar|test\s+drive|benchmark|vs\.?)\b/i;

const ARTIST_DASH_TITLE_RE = /^[^|]{2,40}\s+[-–—]\s+[^|]{2,44}$/;

interface MusicEvidenceAssessment {
  isConfirmedMusicCategory: boolean;
  canTrustTagMatch: boolean;
  canTrustDescMatch: boolean;
}

function assessMusicVideoEvidence(params: {
  videoId: string;
  titleText?: string;
  channelText?: string;
  descriptionLines?: string[];
  allTags?: string[];
  nonStructuredTags: string[];
  category?: string;
  allowMusicCategoryEvidence?: boolean;
  isMix?: boolean;
  isOfficialMusicTrack?: boolean;
  titleDetIsMusic: boolean;
  channelDetIsMusic: boolean;
  descDetLines: number;
  titleSemScore: number;
  channelSemScore: number;
  rawDescSemScore: number;
  rawTagsSemScore: number;
  visualScore: number;
  captionCorroboration?: number;
  hasSemanticEmbeddings: boolean;
  titleCompetingNonMusicTopic: number | null;
}): MusicEvidenceAssessment {
  const {
    videoId,
    titleText,
    channelText,
    descriptionLines,
    allTags,
    nonStructuredTags,
    category,
    allowMusicCategoryEvidence = true,
    isMix,
    isOfficialMusicTrack,
    titleDetIsMusic,
    channelDetIsMusic,
    descDetLines,
    titleSemScore,
    channelSemScore,
    rawDescSemScore,
    rawTagsSemScore,
    visualScore,
    captionCorroboration,
    hasSemanticEmbeddings,
    titleCompetingNonMusicTopic,
  } = params;

  const trimmedTitle = titleText?.trim() ?? '';
  const trimmedChannel = channelText?.trim() ?? '';
  const descProse = (descriptionLines ?? []).join(' ');
  const isMixSignal = Boolean(isMix || videoId.startsWith('mix:'));
  const hasExplicitNonMusicCategory = Boolean(
    category && category.trim() && category.trim().toLocaleLowerCase() !== 'music'
  );

  const titleHasNonMusicCue = Boolean(trimmedTitle && NON_MUSIC_TITLE_CUE_RE.test(trimmedTitle));
  const titleLexCue = Boolean(trimmedTitle && MUSIC_CONTENT_CUE_RE.test(trimmedTitle));
  const channelLexCue = Boolean(trimmedChannel && MUSIC_CHANNEL_CUE_RE.test(trimmedChannel));
  const descLexCue = Boolean(descProse && MUSIC_CONTENT_CUE_RE.test(descProse));

  // Check ALL tags (including category tag if duplicated into tags) before trusting `rawTagsSemScore`,
  // because `tagsEmbedding` is encoded over the full sanitized tag list.
  const hasAnyGenericMusicTag = (allTags ?? nonStructuredTags).some((t) =>
    isGenericMusicKeyword(t)
  );
  const nonGenericTags = nonStructuredTags.filter((t) => !isGenericMusicKeyword(t));
  const nonGenericTagLexCue = nonGenericTags.some(
    (t) =>
      !/world\s+records/i.test(t) &&
      (MUSIC_CONTENT_CUE_RE.test(t) || MUSIC_TAG_EXTRA_CUE_RE.test(t))
  );
  const nonGenericTagSemCue = !hasAnyGenericMusicTag && rawTagsSemScore >= 0.35;

  const hasStrongCompetingNonMusicTitle =
    titleCompetingNonMusicTopic !== null &&
    titleCompetingNonMusicTopic >= 0.3 &&
    titleSemScore < 0.25;
  const titleDashArtistFormat = Boolean(
    trimmedTitle &&
      trimmedTitle.length <= 52 &&
      ARTIST_DASH_TITLE_RE.test(trimmedTitle) &&
      !titleHasNonMusicCue &&
      !hasStrongCompetingNonMusicTitle
  );

  const titleSemConfirmsCategory = titleHasNonMusicCue
    ? titleSemScore >= 0.65
    : titleSemScore >= 0.28;
  const descSemConfirmsCategory =
    titleHasNonMusicCue || hasStrongCompetingNonMusicTitle
      ? rawDescSemScore >= 0.55
      : rawDescSemScore >= 0.35;
  const descTagPairConfirmsCategory = Boolean(
    !titleHasNonMusicCue &&
      !hasStrongCompetingNonMusicTitle &&
      descDetLines >= 1 &&
      (hasAnyGenericMusicTag || rawDescSemScore >= 0.25)
  );

  // Corroborators for YouTube's `category === "Music"` (prevents non-music videos flagged
  // with Music category due to background music from unconditionally scoring 92%).
  const hasAnyMetadataText = Boolean(
    trimmedTitle || trimmedChannel || descProse || nonGenericTags.length > 0
  );
  const officialMusicTrackConfirmed = Boolean(
    isOfficialMusicTrack && !titleHasNonMusicCue && !hasStrongCompetingNonMusicTitle
  );
  const isConfirmedMusicCategory = Boolean(
    isMixSignal ||
      officialMusicTrackConfirmed ||
      !hasAnyMetadataText ||
      titleDetIsMusic ||
      titleSemConfirmsCategory ||
      titleLexCue ||
      titleDashArtistFormat ||
      channelDetIsMusic ||
      channelSemScore >= 0.55 ||
      channelLexCue ||
      descDetLines >= 2 ||
      descSemConfirmsCategory ||
      descTagPairConfirmsCategory ||
      descLexCue ||
      nonGenericTagLexCue ||
      nonGenericTagSemCue ||
      visualScore >= 0.45 ||
      (captionCorroboration !== undefined && captionCorroboration >= 0.5)
  );

  // Independent source counts for non-category (tag / description) matches:
  // a lone `#music` hashtag or isolated description mention on a non-music video never passes.
  const titleSource =
    titleDetIsMusic ||
    titleLexCue ||
    (titleHasNonMusicCue ? titleSemScore >= 0.65 : titleSemScore >= 0.42);
  const channelSource = channelDetIsMusic || channelSemScore >= 0.55 || channelLexCue;
  const descSource =
    descDetLines >= 2 ||
    rawDescSemScore >= 0.45 ||
    descLexCue ||
    (descDetLines === 1 && !hasExplicitNonMusicCategory && !hasStrongCompetingNonMusicTitle);
  const nonGenericTagSource =
    nonGenericTagLexCue || (!hasAnyGenericMusicTag && rawTagsSemScore >= 0.48);
  const visualSource = visualScore >= 0.5;
  const captionSource = captionCorroboration !== undefined && captionCorroboration >= 0.55;
  const musicCategoryTrust =
    allowMusicCategoryEvidence &&
    category?.trim().toLocaleLowerCase() === 'music' &&
    isConfirmedMusicCategory;

  const canTrustTagMatch = Boolean(
    musicCategoryTrust ||
      officialMusicTrackConfirmed ||
      isMixSignal ||
      (hasExplicitNonMusicCategory
        ? titleSource || channelSource || captionSource || (descSource && nonGenericTagSource)
        : titleSource ||
          channelSource ||
          captionSource ||
          visualSource ||
          (descSource && (nonGenericTagSource || descLexCue || rawDescSemScore >= 0.45 || descDetLines >= 2)) ||
          (!hasSemanticEmbeddings && nonGenericTagLexCue && descDetLines >= 1))
  );

  const canTrustDescMatch = Boolean(
    musicCategoryTrust ||
      officialMusicTrackConfirmed ||
      isMixSignal ||
      (hasExplicitNonMusicCategory
        ? titleSource ||
          channelSource ||
          captionSource ||
          (nonGenericTagSource && (rawDescSemScore >= 0.45 || descLexCue))
        : titleSource ||
          channelSource ||
          nonGenericTagSource ||
          visualSource ||
          captionSource ||
          (descDetLines >= 2 && (rawDescSemScore >= 0.45 || descLexCue)))
  );

  return {
    isConfirmedMusicCategory,
    canTrustTagMatch,
    canTrustDescMatch,
  };
}

export function scaleDescriptionMatchScore(
  rawScore: number,
  corroboration: number | null
): number {
  if (corroboration !== null && corroboration >= 0.4) {
    return Math.min(0.86, rawScore * 0.88);
  }
  if (corroboration !== null && corroboration < 0.3) {
    return Math.min(0.75, rawScore * 0.77);
  }
  return Math.min(0.8, rawScore * 0.82);
}

/**
 * Scales deterministic video tag / hashtag match confidence based on tag-list density,
 * how many distinct tags matched the rule, and Title/Channel semantic corroboration.
 * Prevents single hidden SEO/related-artist tags buried in 10–30 tag blocks from claiming
 * 98% certainty or bypassing Balanced/Strict thresholds when Title/Channel are unrelated.
 */
export function scaleTagMatchScore(
  rawScore: number,
  tagCount: number,
  matchingTagCount: number,
  corroboration: number | null
): number {
  // Focused tag list (e.g., 1–4 hashtags on a Short or minimal-tag video): strong signal
  if (tagCount <= 4) {
    return Math.min(0.85, rawScore * 0.86);
  }

  // Multiple distinct tags matching the same rule
  if (matchingTagCount >= 2) {
    if (corroboration !== null && corroboration >= 0.45) {
      return Math.min(0.86, rawScore * 0.88);
    }
    const matchRatio = tagCount > 0 ? matchingTagCount / tagCount : 1;
    // Crowded SEO tag block (10+ tags) where only a sparse minority (< 35%) of tags match
    // (e.g. live-action K-drama stuffing 2–3 "anime ..." SEO phrases inside 20+ tags):
    // require independent corroboration from Title, Channel, Description, Thumbnail, or Captions
    // before clearing Balanced (70%) or Strict (85%).
    if (tagCount >= 10 && matchRatio < 0.35) {
      if (corroboration !== null && corroboration >= 0.32) {
        return Math.min(0.75, rawScore * 0.77);
      }
      if (corroboration !== null) {
        const crowdPenalty = Math.min(0.05, Math.max(0, tagCount - 10) * 0.003);
        const factor = Math.max(0.58, 0.64 - crowdPenalty);
        return Math.min(0.62, rawScore * factor);
      }
      // Keyword-only mode (no AI embeddings available to verify corroboration): stay below Strict (85%)
      return Math.min(0.72, rawScore * 0.74);
    }
    // Medium tag list (5–9 tags) or dense topical tag block (>= 35% of tags match)
    if (corroboration !== null && corroboration < 0.3) {
      return Math.min(0.74, rawScore * 0.76);
    }
    return Math.min(0.8, rawScore * 0.82);
  }

  // Medium tag list (5–9 tags), single matching tag
  if (tagCount <= 9) {
    if (corroboration !== null && corroboration >= 0.45) {
      return Math.min(0.84, rawScore * 0.85);
    }
    if (corroboration !== null && corroboration < 0.3) {
      return Math.min(0.69, rawScore * 0.71);
    }
    return Math.min(0.76, rawScore * 0.78);
  }

  // Crowded SEO tag list (10+ tags), single matching tag (e.g. related-artist tag stuffing like #justice on Daft Punk)
  if (corroboration !== null && corroboration >= 0.5) {
    return Math.min(0.82, rawScore * 0.84);
  }
  if (corroboration !== null && corroboration >= 0.35) {
    return Math.min(0.7, rawScore * 0.72);
  }
  if (corroboration !== null) {
    const crowdPenalty = Math.min(0.06, Math.max(0, tagCount - 10) * 0.004);
    const factor = Math.max(0.56, 0.63 - crowdPenalty);
    return Math.min(0.62, rawScore * factor);
  }
  // Keyword-only mode (no AI embeddings available to measure corroboration)
  return Math.min(0.7, rawScore * 0.71);
}

/**
 * Scales deterministic card-level caption match confidence using sustained-topic weighting:
 * repeated mentions across distinct ~25s segments, short-video/Short coverage, or cross-source
 * corroboration score full strength (clearing Balanced 70% and Strict 85%), whereas a single
 * isolated passing mention in a long video is scaled down (~60% uncorroborated) so sponsor reads
 * and side comments don't misfire Balanced/Strict.
 */
export function scaleCardCaptionMatchScore(
  rawScore: number,
  totalSegments: number,
  matchingSegmentCount: number,
  corroboration: number | null
): number {
  const safeTotal = Math.max(1, totalSegments);
  const safeMatches = Math.max(1, matchingSegmentCount);
  const matchRatio = safeMatches / safeTotal;

  // Short videos / Shorts (<= 3 segments, ~<= 75s): 1-2 mentions cover a large share of the video
  if (safeTotal <= 3) {
    if (safeMatches >= 2) {
      if (corroboration !== null && corroboration >= 0.35) {
        return Math.min(0.94, rawScore * 0.96);
      }
      return Math.min(0.92, rawScore * 0.95);
    }
    if (corroboration !== null && corroboration >= 0.35) {
      return Math.min(0.88, rawScore * 0.9);
    }
    return Math.min(0.82, rawScore * 0.84);
  }

  // Standard / long videos (4+ segments):
  // 1. Sustained coverage (3+ distinct segments, or 2+ segments covering >= 20% of the video)
  if (safeMatches >= 3 || (safeMatches >= 2 && matchRatio >= 0.2)) {
    if (corroboration !== null && corroboration >= 0.35) {
      return Math.min(0.94, rawScore * 0.96);
    }
    return Math.min(0.92, rawScore * 0.95);
  }

  // 2. Moderate coverage (2 distinct segments in a longer video)
  if (safeMatches === 2) {
    if (corroboration !== null && corroboration >= 0.35) {
      return Math.min(0.88, rawScore * 0.9);
    }
    return Math.min(0.82, rawScore * 0.84);
  }

  // 3. Single isolated mention in a 4+ segment video (sponsor read / offhand remark guard)
  if (corroboration !== null && corroboration >= 0.4) {
    return Math.min(0.82, rawScore * 0.84);
  }
  if (corroboration !== null && corroboration >= 0.3) {
    return Math.min(0.72, rawScore * 0.74);
  }
  return Math.min(0.6, rawScore * 0.62);
}

export interface ScoreVideoParams {
  videoId: string;
  surface: SurfaceType;
  ruleSetHash: string;
  combinedText: string;
  /** Optional separated Title (+ snippet) text so exact matches distinguish Title vs Channel name */
  titleText?: string;
  /** Optional separated Channel name text so exact matches distinguish Channel name vs Title */
  channelText?: string;
  descriptionLines?: string[];
  tags?: string[];
  /** Authoritative YouTube microformat category (e.g. "Music", "Gaming", "Sports") */
  category?: string;
  /** Authoritative non-music structured YouTube video info (e.g. attached Game, Movie/Show, Podcast, Course, or Location) */
  structuredInfo?: StructuredVideoInfoItem[];
  /** Structured YouTube Live broadcast status */
  isLive?: boolean;
  /** Structured YouTube Mix playlist status */
  isMix?: boolean;
  /** True when YouTube explicitly classifies the video as an official music track / Art Track / ♪ card */
  isOfficialMusicTrack?: boolean;
  /** True when YouTube flags the video as age-restricted / not family-safe (18+) */
  isAgeRestricted?: boolean;
  /** Optional precomputed Title/Channel semantic corroboration (used by standalone Sandbox description probes) */
  corroborationScore?: number;
  /** Optional precomputed Visual thumbnail corroboration (used by standalone Sandbox description probes) */
  visualCorroboration?: number;
  /** Optional precomputed Watch/Sandbox caption corroboration for cross-source verification */
  captionCorroboration?: number;
  /** Optional non-overlapping ~25s spoken caption segments for card-level Hide & Highlight scoring */
  captionSegments?: CardCaptionSegment[];
  /** Optional MiniLM embeddings for representative caption chunks (up to 6 chunks, cached in IDB) */
  captionEmbeddings?: Float32Array[];
  /** Optional override for standalone Sandbox description probes so Category corroboration matches production */
  allowMusicCategoryCorroboration?: boolean;
  rules: Rule[];
  textEmbedding?: Float32Array;
  channelEmbedding?: Float32Array;
  descriptionEmbedding?: Float32Array;
  tagsEmbedding?: Float32Array;
  imageEmbedding?: Float32Array;
  /** Optional multi-keyframe visual embeddings (cover thumbnail + mid-video keyframes) */
  imageEmbeddings?: Float32Array[];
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
    titleText,
    channelText,
    descriptionLines,
    tags,
    category,
    structuredInfo,
    isLive,
    isMix,
    isOfficialMusicTrack,
    isAgeRestricted,
    corroborationScore,
    visualCorroboration,
    captionCorroboration,
    captionSegments,
    captionEmbeddings,
    allowMusicCategoryCorroboration,
    rules,
    textEmbedding,
    channelEmbedding,
    descriptionEmbedding,
    tagsEmbedding,
    imageEmbedding,
    imageEmbeddings,
    textAnchorVectors,
    textCalibrationContext,
    visualAnchorVectors,
    visualDomainContext,
    ruleEmbeddingsMap,
    inferenceMs,
    fromCache,
  } = params;

  // Build authoritative YouTube structured labels (Category, Live, Mix) separately from uploader SEO tags
  const structuredLabels: string[] = [];
  const structuredKeys = new Set<string>();
  const pushStructured = (label?: string | null) => {
    const clean = label?.trim();
    if (!clean) return;
    const key = clean.toLocaleLowerCase();
    if (!structuredKeys.has(key)) {
      structuredKeys.add(key);
      structuredLabels.push(clean);
    }
  };
  const isMixSignal = Boolean(isMix || videoId.startsWith('mix:'));
  pushStructured(category);
  if (isLive) pushStructured('Live');
  if (isMixSignal) {
    pushStructured('Mix');
    pushStructured('Music');
  }
  if (isOfficialMusicTrack) {
    pushStructured('Music');
  }

  const nonStructuredTags = (tags ?? []).filter(
    (t) => Boolean(t?.trim()) && !structuredKeys.has(t.trim().toLocaleLowerCase())
  );

  const allMatches: RuleMatch[] = [];

  for (const rule of rules) {
    if (!rule.enabled || !rule.surfaces[surface] || rule.keywords.length === 0) continue;

    const isNsfwBuiltIn = rule.id === NSFW_RULE_ID;
    if (isNsfwBuiltIn && isAgeRestricted) {
      allMatches.push({
        ruleId: rule.id,
        ruleName: rule.name,
        ruleType: rule.type,
        score: 0.98,
        modality: 'nsfw_flag',
        matchSource: 'age_restricted',
        matchedExcerpt: 'Age-restricted (18+)',
      });
      continue;
    }

    const threshold = normalizeThreshold(rule.threshold);
    const effectiveRule = threshold === rule.threshold ? rule : { ...rule, threshold };
    const probeRule: Rule = { ...effectiveRule, threshold: 0 };
    const categoryEnabled = effectiveRule.modalities.category !== false;
    const descriptionEnabled = effectiveRule.modalities.description !== false;
    const ruleHasGenericMusicKw = effectiveRule.keywords.some((kw) => isGenericMusicKeyword(kw));
    let bestRuleMatch: RuleMatch | null = null;
    let primaryDetScore = 0;
    let titleDetIsMusic = false;
    let channelDetIsMusic = false;

    // 1. Stage 0A: Deterministic multilingual exact/fuzzy/compound keyword match on Title & Channel
    if (titleText !== undefined || channelText !== undefined) {
      if (titleText) {
        const titleHit = matchRuleDeterministic(probeRule, titleText, 'exact_text');
        if (titleHit) {
          if (isGenericMusicKeyword(titleHit.matchedExcerpt)) titleDetIsMusic = true;
          if (effectiveRule.modalities.text) {
            primaryDetScore = Math.max(primaryDetScore, titleHit.score);
            if (meetsThreshold(titleHit.score, threshold)) {
              bestRuleMatch = { ...titleHit, matchSource: 'title' };
            }
          }
        }
        if (isNsfwBuiltIn && effectiveRule.modalities.text && (!bestRuleMatch || bestRuleMatch.score < 0.98)) {
          const explicitMarker = matchNsfwExplicitMarker(titleText);
          if (explicitMarker) {
            primaryDetScore = Math.max(primaryDetScore, 0.98);
            bestRuleMatch = {
              ruleId: effectiveRule.id,
              ruleName: effectiveRule.name,
              ruleType: effectiveRule.type,
              score: 0.98,
              modality: 'exact_text',
              matchSource: 'title',
              matchedExcerpt: explicitMarker,
            };
          }
        }
      }
      if (channelText) {
        const chanHit = matchRuleDeterministic(probeRule, channelText, 'exact_text');
        if (chanHit) {
          if (isGenericMusicKeyword(chanHit.matchedExcerpt)) channelDetIsMusic = true;
          if (effectiveRule.modalities.text) {
            primaryDetScore = Math.max(primaryDetScore, chanHit.score);
            if (
              meetsThreshold(chanHit.score, threshold) &&
              (!bestRuleMatch || chanHit.score > bestRuleMatch.score)
            ) {
              bestRuleMatch = { ...chanHit, matchSource: 'channel' };
            }
          }
        }
        if (isNsfwBuiltIn && effectiveRule.modalities.text && (!bestRuleMatch || bestRuleMatch.score < 0.98)) {
          const explicitMarker = matchNsfwExplicitMarker(channelText);
          if (explicitMarker) {
            primaryDetScore = Math.max(primaryDetScore, 0.98);
            bestRuleMatch = {
              ruleId: effectiveRule.id,
              ruleName: effectiveRule.name,
              ruleType: effectiveRule.type,
              score: 0.98,
              modality: 'exact_text',
              matchSource: 'channel',
              matchedExcerpt: explicitMarker,
            };
          }
        }
      }
    } else if (combinedText && effectiveRule.modalities.text) {
      const detMatch = matchRuleDeterministic(probeRule, combinedText, 'exact_text');
      if (detMatch) {
        if (isGenericMusicKeyword(detMatch.matchedExcerpt)) titleDetIsMusic = true;
        primaryDetScore = Math.max(primaryDetScore, detMatch.score);
        if (meetsThreshold(detMatch.score, threshold)) {
          bestRuleMatch = { ...detMatch, matchSource: 'title' };
        }
      }
      if (isNsfwBuiltIn && (!bestRuleMatch || bestRuleMatch.score < 0.98)) {
        const explicitMarker = matchNsfwExplicitMarker(combinedText);
        if (explicitMarker) {
          primaryDetScore = Math.max(primaryDetScore, 0.98);
          bestRuleMatch = {
            ruleId: effectiveRule.id,
            ruleName: effectiveRule.name,
            ruleType: effectiveRule.type,
            score: 0.98,
            modality: 'exact_text',
            matchSource: 'title',
            matchedExcerpt: explicitMarker,
          };
        }
      }
    }

    // Exact Title/Channel match (>= 0.97) already outranks Category (max 0.92), Tags/Desc (max 0.86),
    // Semantic (max 0.95), Visual (max 0.94), and Cross-modal fusion (max 0.97).
    if (bestRuleMatch && bestRuleMatch.score >= 0.97) {
      allMatches.push(bestRuleMatch);
      continue;
    }

    const bundle = ruleEmbeddingsMap.get(effectiveRule.id);

    let semanticTextScore = 0;
    let semanticTextExcerpt: string | undefined;
    let visualScore = visualCorroboration ?? 0;
    let hasVisualCorroborationSignal = visualCorroboration !== undefined;
    let visualExcerpt: string | undefined;

    // 2. Stage 1A: Multilingual semantic text embedding match on Title AND Channel name
    //    (computed before category/tag/description weighting so we know whether Title/Channel corroborate!)
    let titleSemScore = 0;
    let titleSemIdx = -1;
    let channelSemScore = 0;
    let channelSemIdx = -1;
    const hasPrimaryEmbeddings = Boolean(
      bundle &&
        bundle.textVectors.length > 0 &&
        ((textEmbedding && textEmbedding.length > 0) ||
          (channelEmbedding && channelEmbedding.length > 0))
    );

    if (hasPrimaryEmbeddings && bundle) {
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
        if (res.bestIndex >= 0) {
          titleSemScore = res.score;
          titleSemIdx = res.bestIndex;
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
        if (res.bestIndex >= 0) {
          channelSemScore = res.score;
          channelSemIdx = res.bestIndex;
        }
      }

      if (effectiveRule.modalities.text) {
        const useChannel = channelSemIdx >= 0 && channelSemScore > titleSemScore;
        const bestTextScore = useChannel ? channelSemScore : titleSemScore;
        const bestTextIdx = useChannel ? channelSemIdx : titleSemIdx;
        if (bestTextIdx >= 0) {
          semanticTextScore = bestTextScore;
          semanticTextExcerpt =
            effectiveRule.keywords[bestTextIdx % effectiveRule.keywords.length] ??
            effectiveRule.keywords[0];
          if (
            meetsThreshold(bestTextScore, threshold) &&
            (!bestRuleMatch || bestTextScore > bestRuleMatch.score)
          ) {
            bestRuleMatch = {
              ruleId: effectiveRule.id,
              ruleName: effectiveRule.name,
              ruleType: effectiveRule.type,
              score: bestTextScore,
              modality: 'semantic_text',
              matchSource: useChannel ? 'channel_semantic' : 'title_semantic',
              matchedExcerpt: semanticTextExcerpt,
              glowColor: effectiveRule.type === 'highlighter' ? effectiveRule.glowColor : undefined,
            };
          }
        }
      }
    }

    const titleChannelCorroboration: number | null = hasPrimaryEmbeddings
      ? Math.max(titleSemScore, channelSemScore, primaryDetScore)
      : corroborationScore !== undefined
        ? Math.max(corroborationScore, primaryDetScore)
        : primaryDetScore > 0
          ? primaryDetScore
          : null;

    // 3. Stage 1B: Visual thumbnail & keyframe embedding match (computed before generic-music
    //    category/tag verification so visual concert/music frames can corroborate music identity)
    const candidateImageVecs =
      imageEmbeddings && imageEmbeddings.length > 0
        ? imageEmbeddings
        : imageEmbedding && imageEmbedding.length > 0
          ? [imageEmbedding]
          : [];
    if (
      effectiveRule.modalities.visual &&
      candidateImageVecs.length > 0 &&
      bundle &&
      bundle.visualVectors.length > 0
    ) {
      let bestVisScore = 0;
      let bestVisIdx = -1;
      let bestFrameIdx = 0;
      for (let f = 0; f < candidateImageVecs.length; f++) {
        const frameVec = candidateImageVecs[f];
        if (!frameVec || frameVec.length === 0) continue;
        const { score, bestIndex } = bestEmbeddingSimilarity(
          frameVec,
          bundle.visualVectors,
          'image_text',
          visualAnchorVectors,
          undefined,
          visualDomainContext,
          bundle.textVectors
        );
        if (bestIndex >= 0 && score > bestVisScore) {
          bestVisScore = score;
          bestVisIdx = bestIndex;
          bestFrameIdx = f;
        }
      }
      if (bestVisIdx >= 0) {
        visualScore = bestVisScore;
        hasVisualCorroborationSignal = true;
        visualExcerpt =
          bundle.visualPromptLabels?.[bestVisIdx] ??
          effectiveRule.keywords[bestVisIdx % effectiveRule.keywords.length] ??
          effectiveRule.keywords[0];
        if (
          meetsThreshold(bestVisScore, threshold) &&
          (!bestRuleMatch || bestVisScore > bestRuleMatch.score)
        ) {
          bestRuleMatch = {
            ruleId: effectiveRule.id,
            ruleName: effectiveRule.name,
            ruleType: effectiveRule.type,
            score: bestVisScore,
            modality: 'visual_thumbnail',
            matchSource: 'thumbnail',
            matchedExcerpt: visualExcerpt,
            matchDetail: bestFrameIdx > 0 ? 'Video keyframe' : undefined,
            glowColor: effectiveRule.type === 'highlighter' ? effectiveRule.glowColor : undefined,
          };
        }
      }
    }

    // Precompute semantic Description & Tags scores so deterministic line/category/tag weighting
    // can also check whether the overall description summary & tags corroborate the rule topic.
    const needDescContext = descriptionEnabled || (categoryEnabled && ruleHasGenericMusicKw);
    let rawDescSemScore = 0;
    let rawDescSemIdx = -1;
    let rawTagsSemScore = 0;
    let rawTagsSemIdx = -1;
    if (needDescContext && bundle && bundle.textVectors.length > 0) {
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
        if (res.bestIndex >= 0) {
          rawDescSemScore = res.score;
          rawDescSemIdx = res.bestIndex;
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
        if (res.bestIndex >= 0) {
          rawTagsSemScore = res.score;
          rawTagsSemIdx = res.bestIndex;
        }
      }
    }

    // Pre-scan deterministic description lines once so music evidence assessment knows line counts
    let bestDescDet: RuleMatch | null = null;
    let matchingDescLineCount = 0;
    if (needDescContext && descriptionLines && descriptionLines.length > 0) {
      for (const line of descriptionLines) {
        let lineHit = matchRuleDeterministic(probeRule, line, 'description_tags');
        if (isNsfwBuiltIn && (!lineHit || lineHit.score < 0.98)) {
          const explicitMarker = matchNsfwExplicitMarker(line);
          if (explicitMarker) {
            lineHit = {
              ruleId: effectiveRule.id,
              ruleName: effectiveRule.name,
              ruleType: effectiveRule.type,
              score: 0.98,
              modality: 'description_tags',
              matchedExcerpt: explicitMarker,
            };
          }
        }
        if (lineHit) {
          if (lineHit.score >= 0.72) matchingDescLineCount++;
          if (!bestDescDet || lineHit.score > bestDescDet.score) {
            bestDescDet = lineHit;
          }
        }
      }
    }

    // Pre-scan card caption segments & representative caption chunk embeddings when enabled
    // so caption signals can both score the card directly (Hide + Highlight) and corroborate metadata.
    const captionsEnabled = Boolean(effectiveRule.modalities.captions);
    const hasCardCaptionSegments = Boolean(captionSegments && captionSegments.length > 0);
    const hasCardCaptionEmbeddings = Boolean(captionEmbeddings && captionEmbeddings.length > 0);
    let bestCaptionDet: RuleMatch | null = null;
    let matchingCaptionSegmentCount = 0;
    let rawCaptionSemScore = 0;
    let rawCaptionSemIdx = -1;
    let supportingCaptionChunkCount = 0;

    if (captionsEnabled && hasCardCaptionSegments && captionSegments) {
      for (const seg of captionSegments) {
        let segHit = matchRuleDeterministic(probeRule, seg.text, 'caption');
        if (isNsfwBuiltIn && (!segHit || segHit.score < 0.96)) {
          const explicitMarker = matchNsfwExplicitMarker(seg.text);
          if (explicitMarker) {
            segHit = {
              ruleId: effectiveRule.id,
              ruleName: effectiveRule.name,
              ruleType: effectiveRule.type,
              score: 0.96,
              modality: 'caption',
              matchSource: 'caption',
              matchedExcerpt: explicitMarker,
            };
          }
        }
        if (segHit && segHit.score >= 0.72) {
          matchingCaptionSegmentCount++;
          if (!bestCaptionDet || segHit.score > bestCaptionDet.score) {
            bestCaptionDet = segHit;
          }
        }
      }
    }

    if (
      captionsEnabled &&
      hasCardCaptionEmbeddings &&
      captionEmbeddings &&
      bundle &&
      bundle.textVectors.length > 0
    ) {
      const supportFloor = captionEmbeddings.length <= 2 ? 0.5 : 0.55;
      for (let c = 0; c < captionEmbeddings.length; c++) {
        const chunkVec = captionEmbeddings[c];
        if (!chunkVec || chunkVec.length === 0) continue;
        const res = bestEmbeddingSimilarity(
          chunkVec,
          bundle.textVectors,
          'text_text',
          undefined,
          textAnchorVectors,
          undefined,
          undefined,
          textCalibrationContext,
          'caption'
        );
        if (res.bestIndex >= 0) {
          if (res.score >= supportFloor) {
            supportingCaptionChunkCount++;
          }
          if (res.score > rawCaptionSemScore) {
            rawCaptionSemScore = res.score;
            rawCaptionSemIdx = res.bestIndex;
          }
        }
      }
    }

    // Derive sustained caption corroboration for cross-source verification (only sustained or short-video
    // hits corroborate generic "music" rules so a lone casual mention in a vlog never misfires).
    let derivedCaptionCorroboration: number | undefined = captionCorroboration;
    if (captionsEnabled && (bestCaptionDet || rawCaptionSemIdx >= 0)) {
      const totalSegs = captionSegments?.length ?? 0;
      const sustainedCaptionDet =
        bestCaptionDet &&
        (matchingCaptionSegmentCount >= 2 || (totalSegs > 0 && totalSegs <= 3))
          ? scaleCardCaptionMatchScore(bestCaptionDet.score, totalSegs || 1, matchingCaptionSegmentCount, null)
          : 0;
      const sustainedCaptionSem =
        rawCaptionSemIdx >= 0 &&
        (supportingCaptionChunkCount >= 2 || (captionEmbeddings?.length ?? 0) <= 2)
          ? Math.min(0.88, rawCaptionSemScore * 0.96)
          : 0;
      const candidateCapCorr = Math.max(sustainedCaptionDet, sustainedCaptionSem);
      if (candidateCapCorr > 0) {
        derivedCaptionCorroboration =
          derivedCaptionCorroboration !== undefined
            ? Math.max(derivedCaptionCorroboration, candidateCapCorr)
            : candidateCapCorr;
      }
    }

    // For generic "music" rules, evaluate cross-source corroboration to prevent stray `#music`
    // hashtags and background-music category tags on non-music videos from false-positiving.
    let musicEvidence: MusicEvidenceAssessment | null = null;
    if (ruleHasGenericMusicKw && (descriptionEnabled || categoryEnabled || captionsEnabled)) {
      let titleCompetingNonMusicTopic: number | null = null;
      const topicVecs = textCalibrationContext?.topicAnchorVectors;
      if (textEmbedding && textEmbedding.length > 0 && topicVecs && topicVecs.length > 0 && bundle?.textVectors.length) {
        const genericKwIdx = effectiveRule.keywords.findIndex((kw) => isGenericMusicKeyword(kw));
        const kwVec = genericKwIdx >= 0 ? bundle.textVectors[genericKwIdx] : bundle.textVectors[0];
        if (kwVec && kwVec.length === textEmbedding.length) {
          let bestComp = -Infinity;
          for (let t = 0; t < topicVecs.length; t++) {
            const tv = topicVecs[t];
            if (tv.length !== textEmbedding.length) continue;
            if (cosineSimilarity(kwVec, tv) >= 0.41) continue;
            const sim = cosineSimilarity(textEmbedding, tv);
            if (sim > bestComp) bestComp = sim;
          }
          if (bestComp > -Infinity) titleCompetingNonMusicTopic = bestComp;
        }
      }
      musicEvidence = assessMusicVideoEvidence({
        videoId,
        titleText: titleText ?? (combinedText || undefined),
        channelText,
        descriptionLines,
        allTags: tags,
        nonStructuredTags,
        category,
        allowMusicCategoryEvidence: allowMusicCategoryCorroboration ?? categoryEnabled,
        isMix,
        isOfficialMusicTrack,
        titleDetIsMusic,
        channelDetIsMusic,
        descDetLines:
          bestDescDet && isGenericMusicKeyword(bestDescDet.matchedExcerpt)
            ? matchingDescLineCount
            : 0,
        titleSemScore,
        channelSemScore,
        rawDescSemScore,
        rawTagsSemScore,
        visualScore,
        captionCorroboration: derivedCaptionCorroboration,
        hasSemanticEmbeddings: Boolean(
          hasPrimaryEmbeddings ||
            (descriptionEmbedding && descriptionEmbedding.length > 0) ||
            (tagsEmbedding && tagsEmbedding.length > 0) ||
            hasCardCaptionEmbeddings
        ),
        titleCompetingNonMusicTopic,
      });
    }

    // 1B. Stage 0B: Authoritative YouTube Category / Structured Video Info (Game, Show, Podcast, Course, Location) / Live / Mix status
    if (categoryEnabled && structuredLabels.length > 0) {
      for (const label of structuredLabels) {
        const rawHit = matchRuleDeterministic(probeRule, label, 'description_tags');
        if (!rawHit) continue;
        let scaled = scaleCategoryMatchScore(rawHit.score);
        if (
          musicEvidence &&
          label.toLocaleLowerCase() === 'music' &&
          isGenericMusicKeyword(rawHit.matchedExcerpt) &&
          !musicEvidence.isConfirmedMusicCategory
        ) {
          // Discount uncorroborated `category: "Music"` (e.g. non-music uploads flagged due to background music)
          scaled = Math.min(0.48, rawHit.score * 0.49);
        }
        if (
          meetsThreshold(scaled, threshold) &&
          (!bestRuleMatch || scaled > bestRuleMatch.score)
        ) {
          bestRuleMatch = {
            ...rawHit,
            score: scaled,
            matchSource: 'category',
            matchedExcerpt: label,
          };
        }
      }
    }

    if (categoryEnabled && structuredInfo && structuredInfo.length > 0) {
      for (const info of structuredInfo) {
        const rawHit = matchRuleAgainstStructuredEntity(probeRule, info.label, 'description_tags');
        if (!rawHit) continue;
        const scaled = scaleCategoryMatchScore(rawHit.score);
        if (
          meetsThreshold(scaled, threshold) &&
          (!bestRuleMatch || scaled > bestRuleMatch.score)
        ) {
          bestRuleMatch = {
            ...rawHit,
            score: scaled,
            matchSource: 'video_info',
            matchedExcerpt: info.label,
            matchDetail:
              info.kind === 'game'
                ? 'Game'
                : info.kind === 'location'
                  ? 'Location'
                  : 'Video info',
          };
        }
      }
    }

    // 2A. Stage 0C: Tiered deterministic match on sanitized Description lines & uploader Video Tags
    //     (weighted by tag/line density & cross-source corroboration to prevent incidental/SEO false positives)
    const hasDescExternalCorroboration =
      titleChannelCorroboration !== null ||
      hasVisualCorroborationSignal ||
      derivedCaptionCorroboration !== undefined;
    const descExternalCorroboration: number | null = hasDescExternalCorroboration
      ? Math.max(
          titleChannelCorroboration ?? 0,
          hasVisualCorroborationSignal ? visualScore : 0,
          derivedCaptionCorroboration ?? 0
        )
      : null;

    const isIsolatedUncorroboratedDescMention = Boolean(
      bestDescDet &&
        (descriptionLines?.length ?? 0) >= 2 &&
        matchingDescLineCount <= 1 &&
        descExternalCorroboration !== null &&
        descExternalCorroboration < 0.3 &&
        (!descriptionEmbedding ||
          descriptionEmbedding.length === 0 ||
          rawDescSemScore < 0.55)
    );
    const untrustedMusicDescDet = Boolean(
      bestDescDet &&
        musicEvidence &&
        isGenericMusicKeyword(bestDescDet.matchedExcerpt) &&
        !musicEvidence.canTrustDescMatch
    );
    const descProseCorroboration = Math.max(
      rawDescSemIdx >= 0 ? rawDescSemScore : 0,
      bestDescDet &&
        bestDescDet.score >= 0.72 &&
        !isIsolatedUncorroboratedDescMention &&
        !untrustedMusicDescDet
        ? matchingDescLineCount >= 2
          ? 0.65
          : 0.48
        : 0
    );
    const hasTagCorroborationSignal =
      hasDescExternalCorroboration ||
      rawDescSemIdx >= 0 ||
      Boolean(bestDescDet && !isIsolatedUncorroboratedDescMention && !untrustedMusicDescDet);
    const tagCorroboration: number | null = hasTagCorroborationSignal
      ? Math.max(descExternalCorroboration ?? 0, descProseCorroboration)
      : null;

    if (descriptionEnabled) {
      if (bestDescDet) {
        let scaled = isIsolatedUncorroboratedDescMention
          ? Math.min(0.62, bestDescDet.score * 0.63)
          : scaleDescriptionMatchScore(bestDescDet.score, descExternalCorroboration);
        if (untrustedMusicDescDet) {
          scaled = Math.min(0.48, scaled * 0.62);
        }
        if (
          meetsThreshold(scaled, threshold) &&
          (!bestRuleMatch || scaled > bestRuleMatch.score)
        ) {
          bestRuleMatch = {
            ...bestDescDet,
            score: scaled,
            matchSource: 'description',
          };
        }
      }

      if (nonStructuredTags.length > 0) {
        let bestTagHit: { tag: string; hit: RuleMatch } | null = null;
        let matchingTagCount = 0;
        for (const tag of nonStructuredTags) {
          let tagHit = matchRuleDeterministic(probeRule, tag, 'description_tags');
          if (isNsfwBuiltIn && (!tagHit || tagHit.score < 0.98)) {
            const explicitMarker = matchNsfwExplicitMarker(tag);
            if (explicitMarker) {
              tagHit = {
                ruleId: effectiveRule.id,
                ruleName: effectiveRule.name,
                ruleType: effectiveRule.type,
                score: 0.98,
                modality: 'description_tags',
                matchedExcerpt: explicitMarker,
              };
            }
          }
          if (tagHit && tagHit.score >= 0.72) {
            matchingTagCount++;
            if (!bestTagHit || tagHit.score > bestTagHit.hit.score) {
              bestTagHit = { tag, hit: tagHit };
            }
          }
        }
        if (bestTagHit) {
          let scaled = scaleTagMatchScore(
            bestTagHit.hit.score,
            nonStructuredTags.length,
            matchingTagCount,
            tagCorroboration
          );
          if (
            musicEvidence &&
            isGenericMusicKeyword(bestTagHit.hit.matchedExcerpt) &&
            !musicEvidence.canTrustTagMatch
          ) {
            scaled = Math.min(0.46, scaled * 0.55);
          }
          const matchDetail =
            matchingTagCount >= 2
              ? nonStructuredTags.length >= 10
                ? `${matchingTagCount} of ${nonStructuredTags.length} tags`
                : `${matchingTagCount} matching tags`
              : nonStructuredTags.length >= 10
                ? `1 of ${nonStructuredTags.length} tags`
                : undefined;
          if (
            meetsThreshold(scaled, threshold) &&
            (!bestRuleMatch || scaled > bestRuleMatch.score)
          ) {
            bestRuleMatch = {
              ...bestTagHit.hit,
              score: scaled,
              matchSource: 'tag',
              matchedExcerpt: bestTagHit.tag.startsWith('#')
                ? bestTagHit.tag
                : `#${bestTagHit.tag}`,
              matchDetail,
            };
          }
        }
      }
    }

    // 2B. Stage 1A-desc: Multilingual semantic MiniLM match on sanitized Description & Tags
    if (descriptionEnabled && bundle && bundle.textVectors.length > 0) {
      let bestDescScore = 0;
      let bestDescIdx = -1;
      let bestDescSource: 'description_semantic' | 'tags_semantic' = 'description_semantic';

      if (rawDescSemIdx >= 0) {
        const descKw =
          effectiveRule.keywords[rawDescSemIdx % effectiveRule.keywords.length] ??
          effectiveRule.keywords[0];
        let descSemScore =
          descExternalCorroboration !== null && descExternalCorroboration < 0.32
            ? Math.min(0.62, rawDescSemScore * 0.74)
            : descExternalCorroboration !== null && descExternalCorroboration < 0.48
              ? Math.min(0.76, rawDescSemScore * 0.86)
              : Math.min(0.85, rawDescSemScore);
        if (musicEvidence && isGenericMusicKeyword(descKw) && !musicEvidence.canTrustDescMatch) {
          descSemScore = Math.min(0.48, descSemScore * 0.65);
        }
        if (descSemScore > bestDescScore) {
          bestDescScore = descSemScore;
          bestDescIdx = rawDescSemIdx;
          bestDescSource = 'description_semantic';
        }
      }

      if (rawTagsSemIdx >= 0) {
        const tagKw =
          effectiveRule.keywords[rawTagsSemIdx % effectiveRule.keywords.length] ??
          effectiveRule.keywords[0];
        let tagSemScore = Math.min(0.84, rawTagsSemScore);
        if (tagCorroboration !== null && tagCorroboration < 0.35) {
          tagSemScore =
            nonStructuredTags.length >= 10
              ? Math.min(0.6, rawTagsSemScore * 0.72)
              : Math.min(0.76, rawTagsSemScore * 0.86);
        } else if (tagCorroboration !== null && tagCorroboration < 0.48) {
          tagSemScore = Math.min(0.76, rawTagsSemScore * 0.86);
        }
        if (musicEvidence && isGenericMusicKeyword(tagKw) && !musicEvidence.canTrustTagMatch) {
          tagSemScore = Math.min(0.46, tagSemScore * 0.58);
        }
        if (tagSemScore > bestDescScore) {
          bestDescScore = tagSemScore;
          bestDescIdx = rawTagsSemIdx;
          bestDescSource = 'tags_semantic';
        }
      }

      if (bestDescIdx >= 0) {
        if (bestDescScore > semanticTextScore) {
          semanticTextScore = bestDescScore;
        }
        const descExcerpt =
          effectiveRule.keywords[bestDescIdx % effectiveRule.keywords.length] ??
          effectiveRule.keywords[0];
        if (
          meetsThreshold(bestDescScore, threshold) &&
          (!bestRuleMatch || bestDescScore > bestRuleMatch.score)
        ) {
          bestRuleMatch = {
            ruleId: effectiveRule.id,
            ruleName: effectiveRule.name,
            ruleType: effectiveRule.type,
            score: bestDescScore,
            modality: 'description_tags',
            matchSource: bestDescSource,
            matchedExcerpt: descExcerpt,
            glowColor: effectiveRule.type === 'highlighter' ? effectiveRule.glowColor : undefined,
          };
        }
      }
    }

    // 2C. Card Captions & Transcript scoring (both Hide & Highlight rules) with sustained-topic weighting
    if (captionsEnabled && (bestCaptionDet || rawCaptionSemIdx >= 0)) {
      const hasCaptionExtCorr =
        titleChannelCorroboration !== null ||
        hasVisualCorroborationSignal ||
        descProseCorroboration > 0;
      const captionExternalCorroboration: number | null = hasCaptionExtCorr
        ? Math.max(
            titleChannelCorroboration ?? 0,
            hasVisualCorroborationSignal ? visualScore : 0,
            descProseCorroboration
          )
        : null;

      if (bestCaptionDet && captionSegments && captionSegments.length > 0) {
        const totalSegs = captionSegments.length;
        let scaled =
          isNsfwBuiltIn && bestCaptionDet.score >= 0.92
            ? Math.min(0.95, bestCaptionDet.score)
            : scaleCardCaptionMatchScore(
                bestCaptionDet.score,
                totalSegs,
                matchingCaptionSegmentCount,
                captionExternalCorroboration
              );
        if (
          musicEvidence &&
          isGenericMusicKeyword(bestCaptionDet.matchedExcerpt) &&
          !musicEvidence.canTrustDescMatch &&
          matchingCaptionSegmentCount < 3
        ) {
          scaled = Math.min(0.48, scaled * 0.65);
        }
        const matchDetail =
          matchingCaptionSegmentCount >= 2
            ? `${matchingCaptionSegmentCount} caption segments`
            : totalSegs >= 4
              ? `1 of ${totalSegs} segments`
              : undefined;
        if (
          meetsThreshold(scaled, threshold) &&
          (!bestRuleMatch || scaled > bestRuleMatch.score)
        ) {
          bestRuleMatch = {
            ...bestCaptionDet,
            score: scaled,
            modality: 'caption',
            matchSource: 'caption',
            matchDetail,
            glowColor: effectiveRule.type === 'highlighter' ? effectiveRule.glowColor : undefined,
          };
        }
      }

      if (rawCaptionSemIdx >= 0 && captionEmbeddings && captionEmbeddings.length > 0) {
        const totalChunks = captionEmbeddings.length;
        const captionKw =
          effectiveRule.keywords[rawCaptionSemIdx % effectiveRule.keywords.length] ??
          effectiveRule.keywords[0];
        let capSemScore: number;
        if (
          supportingCaptionChunkCount >= 2 ||
          totalChunks <= 2 ||
          (captionExternalCorroboration !== null && captionExternalCorroboration >= 0.4)
        ) {
          capSemScore = Math.min(0.88, rawCaptionSemScore * 0.96);
        } else if (
          captionExternalCorroboration !== null &&
          captionExternalCorroboration >= 0.3
        ) {
          capSemScore = Math.min(0.76, rawCaptionSemScore * 0.88);
        } else {
          capSemScore = Math.min(0.64, rawCaptionSemScore * 0.8);
        }

        if (
          musicEvidence &&
          isGenericMusicKeyword(captionKw) &&
          !musicEvidence.canTrustDescMatch &&
          supportingCaptionChunkCount < 2
        ) {
          capSemScore = Math.min(0.48, capSemScore * 0.65);
        }

        if (capSemScore > semanticTextScore) {
          semanticTextScore = capSemScore;
        }
        const matchDetail =
          supportingCaptionChunkCount >= 2
            ? `${supportingCaptionChunkCount} caption sections`
            : totalChunks >= 3
              ? `1 of ${totalChunks} sections`
              : undefined;
        if (
          meetsThreshold(capSemScore, threshold) &&
          (!bestRuleMatch || capSemScore > bestRuleMatch.score)
        ) {
          bestRuleMatch = {
            ruleId: effectiveRule.id,
            ruleName: effectiveRule.name,
            ruleType: effectiveRule.type,
            score: capSemScore,
            modality: 'caption',
            matchSource: 'caption_semantic',
            matchedExcerpt: captionKw,
            matchDetail,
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
        bestRuleMatch = {
          ...bestRuleMatch,
          score: boosted,
          matchSource: 'cross_modal',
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
        best = { ...det, matchSource: 'caption' };
        if (det.score >= 0.97) continue;
      }
      if (effectiveRule.id === NSFW_RULE_ID) {
        const explicitMarker = matchNsfwExplicitMarker(rawText);
        if (explicitMarker && meetsThreshold(0.96, threshold) && (!best || 0.96 > best.score)) {
          best = {
            ruleId: effectiveRule.id,
            ruleName: effectiveRule.name,
            ruleType: effectiveRule.type,
            score: 0.96,
            modality: 'caption',
            matchSource: 'caption',
            matchedExcerpt: explicitMarker,
          };
          continue;
        }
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
      if (bestIndex >= 0 && meetsThreshold(score, threshold) && (!best || score > best.score)) {
        best = {
          ruleId: effectiveRule.id,
          ruleName: effectiveRule.name,
          ruleType: effectiveRule.type,
          score,
          modality,
          matchSource:
            modality === 'caption'
              ? 'caption'
              : modality === 'video_frame'
                ? 'video_frame'
                : undefined,
          matchedExcerpt:
            (modality === 'video_frame' ? bundle?.visualPromptLabels?.[bestIndex] : undefined) ??
            effectiveRule.keywords[bestIndex % effectiveRule.keywords.length] ??
            effectiveRule.keywords[0],
        };
      }
    }
  }

  return best;
}
