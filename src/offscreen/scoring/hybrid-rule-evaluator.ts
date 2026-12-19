import { matchNsfwExplicitMarker } from '../../shared/builtin-rules';
import {
  matchRuleDeterministic,
  normalizeThreshold,
} from '../../shared/text-matcher';
import {
  isChannelModalityEnabled,
  NSFW_RULE_ID,
  type CardCaptionSegment,
  type Rule,
  type RuleMatch,
  type StructuredVideoInfoItem,
  type SurfaceType,
  type VideoEvaluationResult,
} from '../../shared/types';
import {
  assessMusicVideoEvidence,
  isGenericMusicKeyword,
  scaleCardCaptionMatchScore,
  type MusicEvidenceAssessment,
} from './evidence-scaling';
import {
  computeTitleCompetingNonMusicTopic,
  evaluateCardCaptionsStage,
  evaluateDescriptionAndTagsStage,
  evaluateDeterministicPrimary,
  evaluateSemanticPrimary,
  evaluateStructuredCategoryAndInfo,
  evaluateVisualFrames,
} from './hybrid-modality-evaluators';
import {
  bestEmbeddingSimilarity,
  type RuleEmbeddingBundle,
  type TextCalibrationContext,
  type VisualDomainContext,
} from './vector-calibration';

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
    const titleEnabled = Boolean(effectiveRule.modalities.text);
    const channelEnabled = isChannelModalityEnabled(effectiveRule.modalities);
    const categoryEnabled = effectiveRule.modalities.category !== false;
    const descriptionEnabled = effectiveRule.modalities.description !== false;
    const ruleHasGenericMusicKw = effectiveRule.keywords.some((kw) => isGenericMusicKeyword(kw));

    // 1. Stage 0A: Deterministic multilingual exact/fuzzy/compound keyword match on Title & Channel
    const primaryDet = evaluateDeterministicPrimary({
      effectiveRule,
      probeRule,
      threshold,
      isNsfwBuiltIn,
      titleEnabled,
      channelEnabled,
      combinedText,
      titleText,
      channelText,
    });
    let bestRuleMatch = primaryDet.bestRuleMatch;

    // Exact Title/Channel match (>= 0.97) already outranks Category (max 0.92), Tags/Desc (max 0.86),
    // Semantic (max 0.95), Visual (max 0.94), and Cross-modal fusion (max 0.97).
    if (bestRuleMatch && bestRuleMatch.score >= 0.97) {
      allMatches.push(bestRuleMatch);
      continue;
    }

    const bundle = ruleEmbeddingsMap.get(effectiveRule.id);

    // 2. Stage 1A: Multilingual semantic text embedding match on Title AND Channel name
    const primarySem = evaluateSemanticPrimary({
      effectiveRule,
      threshold,
      isNsfwBuiltIn,
      titleEnabled,
      channelEnabled,
      bundle,
      textEmbedding,
      channelEmbedding,
      textAnchorVectors,
      textCalibrationContext,
      bestRuleMatch,
    });
    bestRuleMatch = primarySem.bestRuleMatch;
    const nsfwTitleSemCandidate = primarySem.nsfwTitleSemCandidate;
    let semanticTextScore = primarySem.semanticTextScore;

    const titleChannelCorroboration: number | null = primarySem.hasPrimaryEmbeddings
      ? Math.max(primarySem.titleSemScore, primarySem.channelSemScore, primaryDet.primaryDetScore)
      : corroborationScore !== undefined
        ? Math.max(corroborationScore, primaryDet.primaryDetScore)
        : primaryDet.primaryDetScore > 0
          ? primaryDet.primaryDetScore
          : null;

    // 3. Stage 1B: Visual thumbnail & keyframe embedding match
    const visualStage = evaluateVisualFrames({
      effectiveRule,
      threshold,
      bundle,
      imageEmbedding,
      imageEmbeddings,
      visualCorroboration,
      visualAnchorVectors,
      visualDomainContext,
      bestRuleMatch,
    });
    bestRuleMatch = visualStage.bestRuleMatch;
    const visualScore = visualStage.visualScore;
    const hasVisualCorroborationSignal = visualStage.hasVisualCorroborationSignal;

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
          'description',
          effectiveRule.keywords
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
          'tags',
          effectiveRule.keywords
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
          'caption',
          effectiveRule.keywords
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

    // Derive sustained caption corroboration for cross-source verification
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

    // For generic "music" rules, evaluate cross-source corroboration
    let musicEvidence: MusicEvidenceAssessment | null = null;
    if (ruleHasGenericMusicKw && (descriptionEnabled || categoryEnabled || captionsEnabled)) {
      const titleCompetingNonMusicTopic = computeTitleCompetingNonMusicTopic(
        effectiveRule,
        textEmbedding,
        textCalibrationContext,
        bundle
      );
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
        titleDetIsMusic: primaryDet.titleDetIsMusic,
        channelDetIsMusic: primaryDet.channelDetIsMusic,
        descDetLines:
          bestDescDet && isGenericMusicKeyword(bestDescDet.matchedExcerpt)
            ? matchingDescLineCount
            : 0,
        titleSemScore: primarySem.titleSemScore,
        channelSemScore: primarySem.channelSemScore,
        rawDescSemScore,
        rawTagsSemScore,
        visualScore,
        captionCorroboration: derivedCaptionCorroboration,
        hasSemanticEmbeddings: Boolean(
          primarySem.hasPrimaryEmbeddings ||
            (descriptionEmbedding && descriptionEmbedding.length > 0) ||
            (tagsEmbedding && tagsEmbedding.length > 0) ||
            hasCardCaptionEmbeddings
        ),
        titleCompetingNonMusicTopic,
      });
    }

    // 1B. Stage 0B: Authoritative YouTube Category / Structured Video Info / Live / Mix status
    bestRuleMatch = evaluateStructuredCategoryAndInfo({
      probeRule,
      threshold,
      categoryEnabled,
      structuredLabels,
      structuredInfo,
      musicEvidence,
      bestRuleMatch,
    });

    // 2A + 2B. Stage 0C & 1A-desc: Deterministic & semantic Description + Tags scoring
    const descStage = evaluateDescriptionAndTagsStage({
      effectiveRule,
      probeRule,
      threshold,
      isNsfwBuiltIn,
      descriptionEnabled,
      descriptionLines,
      nonStructuredTags,
      descriptionEmbedding,
      bundle,
      bestDescDet,
      matchingDescLineCount,
      rawDescSemScore,
      rawDescSemIdx,
      rawTagsSemScore,
      rawTagsSemIdx,
      titleChannelCorroboration,
      hasVisualCorroborationSignal,
      visualScore,
      derivedCaptionCorroboration,
      musicEvidence,
      bestRuleMatch,
      semanticTextScore,
    });
    bestRuleMatch = descStage.bestRuleMatch;
    semanticTextScore = descStage.semanticTextScore;

    // 2C. Card Captions & Transcript scoring
    const capStage = evaluateCardCaptionsStage({
      effectiveRule,
      threshold,
      isNsfwBuiltIn,
      captionsEnabled,
      captionSegments,
      captionEmbeddings,
      bestCaptionDet,
      matchingCaptionSegmentCount,
      rawCaptionSemScore,
      rawCaptionSemIdx,
      supportingCaptionChunkCount,
      titleChannelCorroboration,
      hasVisualCorroborationSignal,
      visualScore,
      descProseCorroboration: descStage.descProseCorroboration,
      musicEvidence,
      bestRuleMatch,
      semanticTextScore,
    });
    bestRuleMatch = capStage.bestRuleMatch;
    semanticTextScore = capStage.semanticTextScore;

    // NSFW built-in: a Title-only semantic match is only trusted when corroborated
    if (nsfwTitleSemCandidate) {
      const corroborated = Boolean(
        bestRuleMatch ||
          visualScore >= 0.5 ||
          rawDescSemScore >= 0.5 ||
          rawTagsSemScore >= 0.5 ||
          (derivedCaptionCorroboration !== undefined && derivedCaptionCorroboration >= 0.5)
      );
      if (corroborated && (!bestRuleMatch || nsfwTitleSemCandidate.score > bestRuleMatch.score)) {
        bestRuleMatch = nsfwTitleSemCandidate;
      }
    }

    // 4. Cross-modal ranking bonus ONLY when a modality ALREADY met the user's threshold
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
