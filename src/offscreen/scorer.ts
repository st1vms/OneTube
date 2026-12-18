export {
  bestEmbeddingSimilarity,
  calibrateCosineToConfidence,
  calibrateTextWithAnchors,
  calibrateTextWithContext,
  calibrateVisualWithAnchors,
  calibrateVisualWithCompetingDomains,
  cosineSimilarity,
  l2Normalize,
  type RuleEmbeddingBundle,
  type TextAnchorMetrics,
  type TextCalibrationContext,
  type TextFieldKind,
  type VisualDomainContext,
} from './scoring/vector-calibration';
export {
  isGenericMusicKeyword,
  scaleCardCaptionMatchScore,
  scaleCategoryMatchScore,
  scaleDescriptionMatchScore,
  scaleTagMatchScore,
} from './scoring/evidence-scaling';
export { evaluateRulesHybrid, type ScoreVideoParams } from './scoring/hybrid-rule-evaluator';
export { evaluateSingleModality } from './scoring/single-modality';
