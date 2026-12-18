import { matchNsfwExplicitMarker } from '../../shared/builtin-rules';
import {
  matchRuleDeterministic,
  meetsThreshold,
  normalizeThreshold,
} from '../../shared/text-matcher';
import {
  NSFW_RULE_ID,
  type MatchModality,
  type Rule,
  type RuleMatch,
  type SurfaceType,
} from '../../shared/types';
import {
  bestEmbeddingSimilarity,
  type RuleEmbeddingBundle,
  type TextCalibrationContext,
  type TextFieldKind,
  type VisualDomainContext,
} from './vector-calibration';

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
        fieldKind,
        kind === 'text_text' ? effectiveRule.keywords : undefined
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
