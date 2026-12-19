export interface RuleEmbeddingBundle {
  /** Multilingual sentence-embedding vectors (EmbeddingGemma-300M, 768-d) for text-to-text matching */
  textVectors: Float32Array[];
  /** Visual-language text prompt vectors (SigLIP 2 Base-16-224, 768-d) for image-to-text matching */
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
 * - `text_text` (EmbeddingGemma-300M-ONNX with asymmetric query/document prompts):
 *   Spread across the dynamic range so raising the threshold smoothly filters weaker matches:
 *   Hard negatives across unrelated titles [0.05, 0.16] -> 9%..34%.
 *   Related concepts / cross-lingual matches [0.23, 0.30] -> 60%..80%.
 *   Direct entity/franchise matches [0.35, 0.48] -> 89%..95%.
 *   Capped at 0.95 so thresholds >= 96% act as exact-keyword-only mode.
 *
 * - `image_text` (SigLIP 2 Base-16-224 pooled 768-d embeddings):
 *   Empirically calibrated on real YouTube thumbnails & frames:
 *   Raw cosine gate `(c - 0.088) * 55` AND competing-domain zero-shot margin
 *   `posCosine - topCompetingMean` `(m - 0.024) * 75` so genuine thumbnails
 *   pass Balanced (>=70%) and Strict (>=85%), while ads, music covers, dark screens,
 *   and off-topic frames stay <= 52%. Capped at 0.94 so high thresholds stay respected.
 */
export type TextFieldKind = 'title' | 'channel' | 'description' | 'tags' | 'caption';

export function calibrateCosineToConfidence(
  rawCosine: number,
  kind: 'image_text' | 'text_text',
  fieldKind: TextFieldKind = 'title'
): number {
  const clamped = Math.max(-1, Math.min(1, rawCosine));
  if (kind === 'image_text') {
    const z = (clamped - 0.088) * 55;
    return Math.min(0.94, 1 / (1 + Math.exp(-z)));
  }
  if (fieldKind === 'channel') {
    const z = (clamped - 0.2) * 16;
    return Math.min(0.92, 1 / (1 + Math.exp(-z)));
  }
  const z = (clamped - 0.205) * 15;
  return Math.min(0.95, 1 / (1 + Math.exp(-z)));
}

export interface TextCalibrationContext {
  /** Generic non-topical YouTube UI strings ("Watch video", "Guarda", "Il mio mix", ...) */
  uiAnchorVectors?: Float32Array[];
  /** Content topic/genre anchors (without geographic countries) for competing-domain checks */
  topicAnchorVectors?: Float32Array[];
  /** Diverse topic + geographic reference anchors used for optional hubness checks */
  referenceVectors?: Float32Array[];
  /** Optional L2-normalized mean direction of `referenceVectors` */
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
  codeGuardApplicable?: boolean;
}

function isShortCodeOrHandleKeyword(keyword: string): boolean {
  const trimmed = keyword.trim();
  if (!trimmed) return false;
  const tokens = trimmed.split(/\s+/);
  return tokens.length <= 3 && (/\d/.test(trimmed) || tokens.some((t) => t.length <= 4));
}

export function calibrateTextWithAnchors(
  rawCosine: number,
  textAnchorMaxCosine: number | null,
  fieldKind: TextFieldKind = 'title'
): number {
  const rawConf = calibrateCosineToConfidence(rawCosine, 'text_text', fieldKind);
  // In EmbeddingGemma document space real titles score ~0.38–0.71 against "Watch video",
  // while actual UI noise strings hit ~1.00; only engage the UI gate at >= 0.78.
  if (textAnchorMaxCosine === null || textAnchorMaxCosine < 0.78) {
    return rawConf;
  }
  const margin = rawCosine - textAnchorMaxCosine;
  const marginConf = Math.min(0.95, 1 / (1 + Math.exp(-(margin + 0.2) * 14)));
  return Math.min(rawConf, marginConf);
}

/**
 * Calibrates EmbeddingGemma text-text cosine similarity using general, language-agnostic guards:
 * 1. Generic YouTube UI noise anchor suppression (`uiMax >= 0.78`).
 * 2. Asymmetric home-topic blend + competing content-topic exclusion.
 * 3. Mutually-exclusive geographic sibling competition.
 * 4. Alphanumeric code-cluster & channel-handle guard.
 */
export function calibrateTextWithContext(
  rawCosine: number,
  metrics: TextAnchorMetrics,
  fieldKind: TextFieldKind = 'title'
): number {
  const hasHomeTopic =
    fieldKind !== 'channel' &&
    metrics.geoSiblingMax === null &&
    metrics.homeTopicSim !== undefined &&
    metrics.homeTopicSim !== null;
  const effectiveRaw = hasHomeTopic
    ? Math.max(rawCosine, 0.55 * rawCosine + 0.45 * metrics.homeTopicSim!)
    : rawCosine;

  let conf = calibrateTextWithAnchors(effectiveRaw, metrics.uiMax, fieldKind);

  if (
    fieldKind !== 'channel' &&
    metrics.geoSiblingMax === null &&
    metrics.debiasedCosine !== undefined &&
    metrics.debiasedCosine !== null
  ) {
    const debiasedConf = calibrateCosineToConfidence(metrics.debiasedCosine + 0.03, 'text_text', fieldKind);
    conf = Math.min(conf, debiasedConf);
  }

  if (
    metrics.geoSiblingMax === null &&
    metrics.hubBaseline !== null &&
    metrics.hubBaseline >= 0.14
  ) {
    if (fieldKind === 'channel') {
      const hubMargin = rawCosine - metrics.hubBaseline;
      const hubConf = Math.min(0.92, 1 / (1 + Math.exp(-(hubMargin - 0.05) * 20)));
      conf = Math.min(conf, hubConf);
    } else {
      const hubMid =
        fieldKind === 'caption' || fieldKind === 'description' || fieldKind === 'tags' ? 0.035 : 0.02;
      const hubMargin = effectiveRaw - metrics.hubBaseline;
      const hubConf = Math.min(0.95, 1 / (1 + Math.exp(-(hubMargin - hubMid) * 15)));
      conf = Math.min(conf, hubConf);
    }
  }

  if (fieldKind === 'channel') {
    if (
      metrics.geoSiblingMax === null &&
      metrics.topicSiblingMax !== undefined &&
      metrics.topicSiblingMax !== null
    ) {
      if (
        metrics.homeTopicSim !== undefined &&
        metrics.homeTopicSim !== null &&
        metrics.topicSiblingMax >= 0.16
      ) {
        const homeChannelConf = Math.min(
          0.92,
          1 / (1 + Math.exp(-(metrics.homeTopicSim - metrics.topicSiblingMax + 0.015) * 22))
        );
        conf = Math.min(conf, homeChannelConf);
      } else if (
        (metrics.homeTopicSim === undefined || metrics.homeTopicSim === null) &&
        metrics.topicSiblingMax >= 0.2
      ) {
        const channelSibConf = Math.min(
          0.92,
          1 / (1 + Math.exp(-(rawCosine - metrics.topicSiblingMax - 0.025) * 16))
        );
        conf = Math.min(conf, channelSibConf);
      }
    }
  } else if (
    metrics.geoSiblingMax === null &&
    metrics.topicSiblingMax !== undefined &&
    metrics.topicSiblingMax !== null &&
    metrics.topicSiblingMax >= 0.26
  ) {
    const useHomeTopic =
      metrics.homeTopicSim !== undefined && metrics.homeTopicSim !== null;
    const topicLhs = useHomeTopic ? metrics.homeTopicSim! : rawCosine;
    const isDualTopic =
      topicLhs >= 0.27 &&
      metrics.topicSiblingSecond !== undefined &&
      metrics.topicSiblingSecond !== null &&
      topicLhs - metrics.topicSiblingSecond >= 0.08 &&
      topicLhs - metrics.topicSiblingMax >= -0.04;
    const refTopic = isDualTopic ? metrics.topicSiblingSecond! : metrics.topicSiblingMax;
    const topicMid = fieldKind === 'description' || fieldKind === 'tags' ? 0.02 : 0.01;
    const topicConf = Math.min(
      0.95,
      1 / (1 + Math.exp(-(topicLhs - refTopic - topicMid) * 16))
    );
    conf = Math.min(conf, topicConf);
  }

  if (metrics.geoSiblingMax !== null && metrics.geoSiblingMax >= 0.24) {
    const isLikelyCoMention =
      rawCosine >= 0.34 &&
      metrics.geoSiblingSecond !== null &&
      rawCosine - metrics.geoSiblingSecond >= 0.08 &&
      rawCosine - metrics.geoSiblingMax >= -0.05;
    const refSibling = isLikelyCoMention ? metrics.geoSiblingSecond! : metrics.geoSiblingMax;
    const geoMargin = rawCosine - refSibling;
    const geoConf = Math.min(0.95, 1 / (1 + Math.exp(-(geoMargin - 0.01) * 18)));
    conf = Math.min(conf, geoConf);
  }

  // Alphanumeric code, short-acronym & OOV-handle cluster guard
  if (
    (metrics.homeTopicSim === undefined || metrics.homeTopicSim === null) &&
    metrics.kwCodeHub !== undefined &&
    metrics.kwCodeHub !== null &&
    metrics.kwCodeHub >= 0.36 &&
    metrics.codeSiblingMax !== undefined &&
    metrics.codeSiblingMax !== null &&
    (metrics.codeGuardApplicable !== false || fieldKind === 'channel')
  ) {
    const codeSibMid = fieldKind === 'channel' ? 0.035 : 0.025;
    const codeSibConf = Math.min(
      0.95,
      1 / (1 + Math.exp(-(rawCosine - metrics.codeSiblingMax - codeSibMid) * 16))
    );
    conf = Math.min(conf, codeSibConf);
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
  const marginConf = Math.min(0.94, 1 / (1 + Math.exp(-(margin - 0.02) * 70)));
  return Math.min(rawConf, marginConf);
}

export function calibrateVisualWithCompetingDomains(
  rawCosine: number,
  topCompetingMean: number | null
): number {
  if (topCompetingMean === null) {
    return calibrateCosineToConfidence(rawCosine, 'image_text');
  }
  const clamped = Math.max(-1, Math.min(1, rawCosine));
  const rawFloor = Math.min(0.94, 1 / (1 + Math.exp(-(clamped - 0.072) * 58)));
  const margin = clamped - topCompetingMean;
  const compConf = Math.min(0.94, 1 / (1 + Math.exp(-(margin - 0.024) * 75)));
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
  ctx?: TextCalibrationContext,
  keywordText?: string
): TextAnchorMetrics {
  let hubBaseline: number | null = null;
  let debiasedCosine: number | null = null;
  let topCompetingTopic: number | null = null;
  let homeTopicSim: number | null = null;
  let topicSiblingMax: number | null = null;
  let topicSiblingSecond: number | null = null;

  const topicVecs = ctx?.topicAnchorVectors;
  let bestTopicIdx = -1;
  let bestTopicKwSim = -Infinity;
  const topicKwSims: number[] = [];
  if (topicVecs && topicVecs.length > 0 && topicItemSims) {
    for (let t = 0; t < topicVecs.length; t++) {
      const tv = topicVecs[t];
      const kwTopicSim = tv.length === kwVec.length ? cosineSimilarity(kwVec, tv) : -Infinity;
      topicKwSims.push(kwTopicSim);
      if (kwTopicSim > bestTopicKwSim) {
        bestTopicKwSim = kwTopicSim;
        bestTopicIdx = t;
      }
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

    // In EmbeddingGemma query space everyday topics can hit ~0.63 against country names
    // (e.g. cos("food", "France") = 0.627); require >= 0.76 AND clear separation from topics.
    const exceedsTopic = bestTopicKwSim === -Infinity || bestGeoKwSim > bestTopicKwSim + 0.04;
    if (bestGeoKwSim >= 0.76 && bestGeoIdx >= 0 && exceedsTopic) {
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

  const nonGeoTopicBgSims: number[] = [];
  if (!isGeoKeyword && topicVecs && topicVecs.length > 0 && topicItemSims) {
    let t1 = -Infinity;
    let t2 = -Infinity;
    for (let t = 0; t < topicVecs.length; t++) {
      const kwTopicSim = topicKwSims[t];
      if (kwTopicSim === -Infinity) continue;
      if (kwTopicSim >= 0.62) continue;
      const sim = topicItemSims[t];
      nonGeoTopicBgSims.push(sim);
      if (sim >= t1) {
        t2 = t1;
        t1 = sim;
      } else if (sim > t2) {
        t2 = sim;
      }
    }
    if (bestTopicKwSim >= 0.65 && bestTopicIdx >= 0) {
      homeTopicSim = topicItemSims[bestTopicIdx];
    }
    if (t1 > -Infinity) {
      topicSiblingMax = t1;
      topicSiblingSecond = t2 > -Infinity ? t2 : t1;
    }
  }

  if (!isGeoKeyword && nonGeoTopicBgSims.length > 0) {
    nonGeoTopicBgSims.sort((a, b) => b - a);
    topCompetingTopic = nonGeoTopicBgSims[0];
    const start = nonGeoTopicBgSims.length > 2 ? 2 : 0;
    const end = Math.min(start + 5, nonGeoTopicBgSims.length);
    let sum = 0;
    for (let i = start; i < end; i++) sum += nonGeoTopicBgSims[i];
    hubBaseline = sum / (end - start);
  } else if (!isGeoKeyword && ctx?.referenceVectors && ctx.referenceVectors.length > 0 && refItemSims) {
    const bgSims: number[] = [];
    for (let i = 0; i < ctx.referenceVectors.length; i++) {
      const rv = ctx.referenceVectors[i];
      if (rv.length !== kwVec.length) continue;
      if (cosineSimilarity(kwVec, rv) >= 0.62) continue;
      bgSims.push(refItemSims[i]);
    }
    if (bgSims.length > 0) {
      bgSims.sort((a, b) => b - a);
      topCompetingTopic = bgSims[0];
      const start = bgSims.length > 2 ? 2 : 0;
      const end = Math.min(start + 5, bgSims.length);
      let sum = 0;
      for (let i = start; i < end; i++) sum += bgSims[i];
      hubBaseline = sum / (end - start);
    }
  }

  if (!isGeoKeyword && centroidVec && centroidVec.length === kwVec.length) {
    debiasedCosine = computeCentroidDebiasedCosine(itemVec, kwVec, centroidVec, 0.5);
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
    codeGuardApplicable: keywordText !== undefined ? isShortCodeOrHandleKeyword(keywordText) : undefined,
  };
}

export interface VisualDomainContext {
  /** Competing visual domain prompts encoded in SigLIP 2 768-d space */
  domainVisualVectors?: Float32Array[];
  /** Same competing domain labels encoded in EmbeddingGemma 768-d space to exclude a rule's own home category */
  domainTextVectors?: Float32Array[];
  /** Competing geographic/regional prompts encoded in SigLIP 2 768-d space */
  geoVisualVectors?: Float32Array[];
  /** Same geographic/regional labels encoded in EmbeddingGemma 768-d space to identify geographic rules */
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

    // Exclude domains that semantically overlap with the rule's own keywords in EmbeddingGemma query space
    if (domTxt && domTxt[d] && ruleTextVectors && ruleTextVectors.length > 0) {
      let overlapsRule = false;
      for (let k = 0; k < ruleTextVectors.length; k++) {
        if (cosineSimilarity(ruleTextVectors[k], domTxt[d]) >= 0.52) {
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
  const topK = Math.min(4, competingSims.length);
  let sum = 0;
  for (let i = 0; i < topK; i++) {
    sum += competingSims[i];
  }
  let baseline = sum / topK;

  // If the rule targets a country/region, also compete visually against other countries/regions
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

    if (bestGeoKwSim >= 0.72 && bestGeoIdx >= 0) {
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
  textFieldKind: TextFieldKind = 'title',
  keywordTexts?: readonly string[]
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
        textCalibrationCtx,
        keywordTexts?.[i]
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
