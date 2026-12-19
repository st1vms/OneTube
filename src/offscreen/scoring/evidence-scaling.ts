import { normalizeMultilingualText } from '../../shared/text-matcher';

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

export interface MusicEvidenceAssessment {
  isConfirmedMusicCategory: boolean;
  canTrustTagMatch: boolean;
  canTrustDescMatch: boolean;
}

export function assessMusicVideoEvidence(params: {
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
