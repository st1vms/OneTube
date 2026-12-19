import { matchNsfwExplicitMarker } from '../../shared/builtin-rules';
import {
  matchRuleAgainstStructuredEntity,
  matchRuleDeterministic,
  meetsThreshold,
} from '../../shared/text-matcher';
import type {
  CardCaptionSegment,
  Rule,
  RuleMatch,
  StructuredVideoInfoItem,
} from '../../shared/types';
import {
  isGenericMusicKeyword,
  scaleCardCaptionMatchScore,
  scaleCategoryMatchScore,
  scaleDescriptionMatchScore,
  scaleTagMatchScore,
  type MusicEvidenceAssessment,
} from './evidence-scaling';
import {
  bestEmbeddingSimilarity,
  cosineSimilarity,
  type RuleEmbeddingBundle,
  type TextCalibrationContext,
  type VisualDomainContext,
} from './vector-calibration';

export interface PrimaryDeterministicResult {
  bestRuleMatch: RuleMatch | null;
  primaryDetScore: number;
  titleDetIsMusic: boolean;
  channelDetIsMusic: boolean;
}

export function evaluateDeterministicPrimary(params: {
  effectiveRule: Rule;
  probeRule: Rule;
  threshold: number;
  isNsfwBuiltIn: boolean;
  titleEnabled: boolean;
  channelEnabled: boolean;
  combinedText: string;
  titleText?: string;
  channelText?: string;
}): PrimaryDeterministicResult {
  const {
    effectiveRule,
    probeRule,
    threshold,
    isNsfwBuiltIn,
    titleEnabled,
    channelEnabled,
    combinedText,
    titleText,
    channelText,
  } = params;

  let bestRuleMatch: RuleMatch | null = null;
  let primaryDetScore = 0;
  let titleDetIsMusic = false;
  let channelDetIsMusic = false;

  if (titleText !== undefined || channelText !== undefined) {
    if (titleText) {
      const titleHit = matchRuleDeterministic(probeRule, titleText, 'exact_text');
      if (titleHit) {
        if (isGenericMusicKeyword(titleHit.matchedExcerpt)) titleDetIsMusic = true;
        if (titleEnabled) {
          primaryDetScore = Math.max(primaryDetScore, titleHit.score);
          if (meetsThreshold(titleHit.score, threshold)) {
            bestRuleMatch = { ...titleHit, matchSource: 'title' };
          }
        }
      }
      if (isNsfwBuiltIn && titleEnabled && (!bestRuleMatch || bestRuleMatch.score < 0.98)) {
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
        if (channelEnabled) {
          primaryDetScore = Math.max(primaryDetScore, chanHit.score);
          if (
            meetsThreshold(chanHit.score, threshold) &&
            (!bestRuleMatch || chanHit.score > bestRuleMatch.score)
          ) {
            bestRuleMatch = { ...chanHit, matchSource: 'channel' };
          }
        }
      }
      if (isNsfwBuiltIn && channelEnabled && (!bestRuleMatch || bestRuleMatch.score < 0.98)) {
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
  } else if (combinedText && titleEnabled) {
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

  return { bestRuleMatch, primaryDetScore, titleDetIsMusic, channelDetIsMusic };
}

export interface SemanticPrimaryResult {
  bestRuleMatch: RuleMatch | null;
  nsfwTitleSemCandidate: RuleMatch | null;
  semanticTextScore: number;
  titleSemScore: number;
  channelSemScore: number;
  hasPrimaryEmbeddings: boolean;
}

export function evaluateSemanticPrimary(params: {
  effectiveRule: Rule;
  threshold: number;
  isNsfwBuiltIn: boolean;
  titleEnabled: boolean;
  channelEnabled: boolean;
  bundle?: RuleEmbeddingBundle;
  textEmbedding?: Float32Array;
  channelEmbedding?: Float32Array;
  textAnchorVectors?: Float32Array[];
  textCalibrationContext?: TextCalibrationContext;
  bestRuleMatch: RuleMatch | null;
}): SemanticPrimaryResult {
  const {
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
  } = params;

  let bestRuleMatch = params.bestRuleMatch;
  let nsfwTitleSemCandidate: RuleMatch | null = null;
  let semanticTextScore = 0;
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
        'title',
        effectiveRule.keywords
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
        'channel',
        effectiveRule.keywords
      );
      if (res.bestIndex >= 0) {
        channelSemScore = res.score;
        channelSemIdx = res.bestIndex;
      }
    }

    if (titleEnabled || channelEnabled) {
      // NSFW built-in: channel names are unreliable semantic evidence (handles / brand names like
      // "xplodivity" embed close to "explicit"), and a Title-only embedding match must be
      // corroborated by an independent source before it can hide a video.
      const effTitleScore = titleEnabled && titleSemIdx >= 0 ? titleSemScore : -1;
      const effChannelScore =
        channelEnabled && !isNsfwBuiltIn && channelSemIdx >= 0 ? channelSemScore : -1;
      const useChannel = effChannelScore >= 0 && effChannelScore > effTitleScore;
      const bestTextScore = useChannel ? effChannelScore : effTitleScore;
      const bestTextIdx = useChannel ? channelSemIdx : titleEnabled ? titleSemIdx : -1;
      if (bestTextIdx >= 0) {
        semanticTextScore = bestTextScore;
        const semanticTextExcerpt =
          effectiveRule.keywords[bestTextIdx % effectiveRule.keywords.length] ??
          effectiveRule.keywords[0];
        if (
          meetsThreshold(bestTextScore, threshold) &&
          (!bestRuleMatch || bestTextScore > bestRuleMatch.score)
        ) {
          const semMatch: RuleMatch = {
            ruleId: effectiveRule.id,
            ruleName: effectiveRule.name,
            ruleType: effectiveRule.type,
            score: bestTextScore,
            modality: 'semantic_text',
            matchSource: useChannel ? 'channel_semantic' : 'title_semantic',
            matchedExcerpt: semanticTextExcerpt,
            glowColor: effectiveRule.type === 'highlighter' ? effectiveRule.glowColor : undefined,
          };
          if (isNsfwBuiltIn) {
            nsfwTitleSemCandidate = semMatch;
          } else {
            bestRuleMatch = semMatch;
          }
        }
      }
    }
  }

  return {
    bestRuleMatch,
    nsfwTitleSemCandidate,
    semanticTextScore,
    titleSemScore,
    channelSemScore,
    hasPrimaryEmbeddings,
  };
}

export function evaluateVisualFrames(params: {
  effectiveRule: Rule;
  threshold: number;
  bundle?: RuleEmbeddingBundle;
  imageEmbedding?: Float32Array;
  imageEmbeddings?: Float32Array[];
  visualCorroboration?: number;
  visualAnchorVectors?: Float32Array[];
  visualDomainContext?: VisualDomainContext;
  bestRuleMatch: RuleMatch | null;
}): {
  bestRuleMatch: RuleMatch | null;
  visualScore: number;
  hasVisualCorroborationSignal: boolean;
} {
  const {
    effectiveRule,
    threshold,
    bundle,
    imageEmbedding,
    imageEmbeddings,
    visualCorroboration,
    visualAnchorVectors,
    visualDomainContext,
  } = params;

  let bestRuleMatch = params.bestRuleMatch;
  let visualScore = visualCorroboration ?? 0;
  let hasVisualCorroborationSignal = visualCorroboration !== undefined;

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
      const visualExcerpt =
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

  return { bestRuleMatch, visualScore, hasVisualCorroborationSignal };
}

export function computeTitleCompetingNonMusicTopic(
  effectiveRule: Rule,
  textEmbedding?: Float32Array,
  textCalibrationContext?: TextCalibrationContext,
  bundle?: RuleEmbeddingBundle
): number | null {
  const topicVecs = textCalibrationContext?.topicAnchorVectors;
  if (
    !textEmbedding ||
    textEmbedding.length === 0 ||
    !topicVecs ||
    topicVecs.length === 0 ||
    !bundle?.textVectors.length
  ) {
    return null;
  }
  const genericKwIdx = effectiveRule.keywords.findIndex((kw) => isGenericMusicKeyword(kw));
  const kwVec = genericKwIdx >= 0 ? bundle.textVectors[genericKwIdx] : bundle.textVectors[0];
  if (!kwVec || kwVec.length !== textEmbedding.length) {
    return null;
  }
  let bestComp = -Infinity;
  for (let t = 0; t < topicVecs.length; t++) {
    const tv = topicVecs[t];
    if (tv.length !== textEmbedding.length) continue;
    if (cosineSimilarity(kwVec, tv) >= 0.41) continue;
    const sim = cosineSimilarity(textEmbedding, tv);
    if (sim > bestComp) bestComp = sim;
  }
  return bestComp > -Infinity ? bestComp : null;
}

export function evaluateStructuredCategoryAndInfo(params: {
  probeRule: Rule;
  threshold: number;
  categoryEnabled: boolean;
  structuredLabels: string[];
  structuredInfo?: StructuredVideoInfoItem[];
  musicEvidence: MusicEvidenceAssessment | null;
  bestRuleMatch: RuleMatch | null;
}): RuleMatch | null {
  const {
    probeRule,
    threshold,
    categoryEnabled,
    structuredLabels,
    structuredInfo,
    musicEvidence,
  } = params;
  let bestRuleMatch = params.bestRuleMatch;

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

  return bestRuleMatch;
}

export function evaluateDescriptionAndTagsStage(params: {
  effectiveRule: Rule;
  probeRule: Rule;
  threshold: number;
  isNsfwBuiltIn: boolean;
  descriptionEnabled: boolean;
  descriptionLines?: string[];
  nonStructuredTags: string[];
  descriptionEmbedding?: Float32Array;
  bundle?: RuleEmbeddingBundle;
  bestDescDet: RuleMatch | null;
  matchingDescLineCount: number;
  rawDescSemScore: number;
  rawDescSemIdx: number;
  rawTagsSemScore: number;
  rawTagsSemIdx: number;
  titleChannelCorroboration: number | null;
  hasVisualCorroborationSignal: boolean;
  visualScore: number;
  derivedCaptionCorroboration?: number;
  musicEvidence: MusicEvidenceAssessment | null;
  bestRuleMatch: RuleMatch | null;
  semanticTextScore: number;
}): {
  bestRuleMatch: RuleMatch | null;
  semanticTextScore: number;
  descProseCorroboration: number;
} {
  const {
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
  } = params;

  let bestRuleMatch = params.bestRuleMatch;
  let semanticTextScore = params.semanticTextScore;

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

  // Stage 1A-desc: Multilingual semantic embedding match on sanitized Description & Tags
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

  return { bestRuleMatch, semanticTextScore, descProseCorroboration };
}

export function evaluateCardCaptionsStage(params: {
  effectiveRule: Rule;
  threshold: number;
  isNsfwBuiltIn: boolean;
  captionsEnabled: boolean;
  captionSegments?: CardCaptionSegment[];
  captionEmbeddings?: Float32Array[];
  bestCaptionDet: RuleMatch | null;
  matchingCaptionSegmentCount: number;
  rawCaptionSemScore: number;
  rawCaptionSemIdx: number;
  supportingCaptionChunkCount: number;
  titleChannelCorroboration: number | null;
  hasVisualCorroborationSignal: boolean;
  visualScore: number;
  descProseCorroboration: number;
  musicEvidence: MusicEvidenceAssessment | null;
  bestRuleMatch: RuleMatch | null;
  semanticTextScore: number;
}): { bestRuleMatch: RuleMatch | null; semanticTextScore: number } {
  const {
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
    descProseCorroboration,
    musicEvidence,
  } = params;

  let bestRuleMatch = params.bestRuleMatch;
  let semanticTextScore = params.semanticTextScore;

  if (!captionsEnabled || (!bestCaptionDet && rawCaptionSemIdx < 0)) {
    return { bestRuleMatch, semanticTextScore };
  }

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

  return { bestRuleMatch, semanticTextScore };
}
