import { normalizeMultilingualText } from './text-matcher';

/**
 * Concise, non-overlapping visual/concrete concept clusters encoded once at engine startup
 * in both MiniLM (multilingual) and CLIP (vision-language) spaces to determine whether
 * a rule keyword represents something visually observable in a thumbnail or video frame.
 */
export const VISUALIZABILITY_VISUAL_PROMPTS: readonly string[] = [
  'anime, manga, cartoon, animation',
  'drawing, painting, illustration, sculpture, craft, origami',
  'animals, pets, wildlife, mammals, birds, fish',
  'insects, spiders, snakes, reptiles',
  'food, meal, dish, cooking, baking, noodles, bread',
  'drinks, coffee, dessert, fruit, restaurant',
  'cars, motorcycle, truck, racing vehicle',
  'airplane, helicopter, train, ship, boat',
  'mountain, ocean, forest, plant, tree, volcano',
  'fire, snow, storm, sky, outer space',
  'sports, football, basketball, boxing, surfing, skating',
  'gym workout, martial arts, cycling, swimming',
  'video game, gameplay, gaming character, toy, plastic blocks',
  'board game, chess, cards, puzzle',
  'guitar, piano, drums, violin, cello, ukulele',
  'stage concert, live performance, festival crowd',
  'clothing, fashion, sneakers, makeup, costume, tattoo',
  'woodworking, tools, furniture, architecture, building',
  'robots, smartphone, camera, drone, computer hardware',
  'monster, zombie, clown, blood, medical needle, horror',
  'city skyline, landmark, country travel, scenery',
];

/**
 * Concise, non-overlapping non-visual (audio, narrative, abstract, commentary) concept clusters
 * contrasted against VISUALIZABILITY_VISUAL_PROMPTS via mean-centered cosine similarity.
 */
export const VISUALIZABILITY_NON_VISUAL_PROMPTS: readonly string[] = [
  'music, song, melody, lyrics',
  'soundtrack, album, playlist, audio track',
  'music genre, rock, pop, jazz, hip hop, classical, blues, kpop',
  'electronic music, edm, techno, lofi, remix, beats, dubstep',
  'singing, karaoke, cover song, vocal track, chorus',
  'podcast, audiobook, radio talk, voice narration',
  'asmr, white noise, rain sounds, sound effect, audio',
  'spoilers, plot twist, ending explained, story leak',
  'movie review, book summary, lore, recap, tier list',
  'politics, election, government, law, legislation, policy',
  'economics, finance, investing, stock market, banking, mortgage',
  'cryptocurrency, bitcoin, inflation, taxes, business',
  'philosophy, psychology, ethics, religion, mindset, meditation',
  'motivation, self improvement, productivity, therapy, advice',
  'breaking news, journalism, commentary, opinion, editorial, clickbait',
  'gossip, drama, scandal, controversy, rumors',
  'debate, discussion, interview, reaction, lecture, monologue',
  'history, biography, sociology, documentary story',
  'comedy, jokes, humor, satire, parody, sarcasm',
  'math, algebra, calculus, grammar, language lesson',
];

export interface VisualizabilityAnchors {
  minilmVisual: Float32Array[];
  minilmNonVisual: Float32Array[];
  minilmCentroid: Float32Array;
  clipVisual?: Float32Array[];
  clipNonVisual?: Float32Array[];
  clipCentroid?: Float32Array;
}

export interface KeywordVisualizabilityItem {
  keyword: string;
  visual: boolean;
  score: number;
}

export interface KeywordsVisualizabilitySummary {
  anyVisual: boolean;
  perKeyword: KeywordVisualizabilityItem[];
  source: 'model' | 'fallback';
}

function l2NormalizeVec(v: Float32Array): Float32Array {
  let sumSq = 0;
  for (let i = 0; i < v.length; i++) sumSq += v[i] * v[i];
  const norm = Math.sqrt(sumSq);
  if (norm === 0) return v;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / norm;
  return out;
}

function dotProduct(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < len; i++) sum += a[i] * b[i];
  return sum;
}

export function computeVectorCentroid(vectors: readonly Float32Array[]): Float32Array {
  if (vectors.length === 0 || vectors[0].length === 0) return new Float32Array(0);
  const dim = vectors[0].length;
  const centroid = new Float32Array(dim);
  let count = 0;
  for (const v of vectors) {
    if (v.length !== dim) continue;
    for (let d = 0; d < dim; d++) centroid[d] += v[d];
    count++;
  }
  if (count > 0) {
    for (let d = 0; d < dim; d++) centroid[d] /= count;
  }
  return centroid;
}

export function centerAndNormalize(v: Float32Array, centroid: Float32Array): Float32Array {
  if (v.length === 0 || centroid.length !== v.length) return v;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] - centroid[i];
  return l2NormalizeVec(out);
}

/**
 * Pre-centers visual & non-visual anchor banks around their shared centroid so
 * anisotropic embedding hubness does not bias unfamiliar entities toward either side.
 */
export function buildCenteredAnchorBank(
  rawVisual: readonly Float32Array[],
  rawNonVisual: readonly Float32Array[]
): { visual: Float32Array[]; nonVisual: Float32Array[]; centroid: Float32Array } {
  const centroid = computeVectorCentroid([...rawVisual, ...rawNonVisual]);
  return {
    visual: rawVisual.map((v) => centerAndNormalize(v, centroid)),
    nonVisual: rawNonVisual.map((v) => centerAndNormalize(v, centroid)),
    centroid,
  };
}

function scoreCenteredBank(
  centeredVec: Float32Array,
  anchors: readonly Float32Array[]
): { max: number; blend: number } {
  let max1 = -2;
  let max2 = -2;
  for (let i = 0; i < anchors.length; i++) {
    const s = dotProduct(centeredVec, anchors[i]);
    if (s >= max1) {
      max2 = max1;
      max1 = s;
    } else if (s > max2) {
      max2 = s;
    }
  }
  if (max1 <= -2) return { max: 0, blend: 0 };
  const top2 = max2 > -2 ? (max1 + max2) / 2 : max1;
  return { max: max1, blend: 0.75 * max1 + 0.25 * top2 };
}

/**
 * Classifies whether a single rule keyword represents something visually observable in a
 * thumbnail or video frame using confidence-weighted mean-centered MiniLM + CLIP prototypes.
 *
 * - CLIP excels on English & pop-culture concrete entities (e.g. "naruto", "ramen", "fortnite")
 *   and non-visual audio/abstract genres (e.g. "music", "lofi", "ost", "symphony", "astrology").
 * - MiniLM excels on 50+ non-English languages (e.g. "ragni", "gatti", "musica", "politica", "音楽").
 * - Works cleanly with MiniLM alone (Text-Only pack) when CLIP vectors are omitted.
 */
export function classifyKeywordVisualFromEmbeddings(
  keyword: string,
  minilmVec: Float32Array | undefined,
  clipVec: Float32Array | undefined,
  anchors: VisualizabilityAnchors
): KeywordVisualizabilityItem {
  const trimmed = keyword.trim();
  if (!trimmed) {
    return { keyword: trimmed, visual: false, score: 0 };
  }

  const hasMiniLm = Boolean(
    minilmVec &&
      minilmVec.length > 0 &&
      anchors.minilmVisual.length > 0 &&
      anchors.minilmNonVisual.length > 0 &&
      anchors.minilmCentroid.length === minilmVec.length
  );
  if (!hasMiniLm) {
    return fallbackClassifyKeywordVisual(trimmed);
  }

  const cMini = centerAndNormalize(minilmVec!, anchors.minilmCentroid);
  const mv = scoreCenteredBank(cMini, anchors.minilmVisual);
  const mnv = scoreCenteredBank(cMini, anchors.minilmNonVisual);
  const mMargin = mv.blend - mnv.blend;
  const mConf = Math.max(0, Math.max(mv.max, mnv.max));

  const isLatin = /[A-Za-z0-9]/.test(trimmed);
  const hasClip = Boolean(
    isLatin &&
      clipVec &&
      clipVec.length > 0 &&
      anchors.clipVisual &&
      anchors.clipNonVisual &&
      anchors.clipCentroid &&
      anchors.clipVisual.length > 0 &&
      anchors.clipNonVisual.length > 0 &&
      anchors.clipCentroid.length === clipVec.length
  );

  if (!hasClip) {
    const mUnknown = mConf < 0.14 && Math.abs(mMargin) < 0.03;
    return {
      keyword: trimmed,
      visual: mUnknown ? true : mMargin >= -0.015,
      score: Number(mMargin.toFixed(4)),
    };
  }

  const cClip = centerAndNormalize(clipVec!, anchors.clipCentroid!);
  const cv = scoreCenteredBank(cClip, anchors.clipVisual!);
  const cnv = scoreCenteredBank(cClip, anchors.clipNonVisual!);
  const cMargin = cv.blend - cnv.blend;
  const cConf = Math.max(0, Math.max(cv.max, cnv.max));

  // Weight each model by squared peak similarity (giving vision-language CLIP 2.5x priority
  // when confident on English terms while letting multilingual MiniLM dominate on non-English words).
  const wM = Math.max(0.04, mConf * mConf);
  const wC = Math.max(0.04, cConf * cConf * 2.5);
  const fused = (wM * mMargin + wC * cMargin) / (wM + wC);

  const bothWeak = mConf < 0.14 && cConf < 0.14 && Math.abs(fused) < 0.02;
  return {
    keyword: trimmed,
    visual: bothWeak ? true : fused >= -0.015,
    score: Number(fused.toFixed(4)),
  };
}

// Lightweight fallback used ONLY when Smart AI models are off or not yet loaded.
const FALLBACK_NON_VISUAL_RE =
  /^(?:music|musica|musik|musique|muziek|muzyka|музыка|音楽|音乐|音樂|음악|संगीत|موسيقى|เพลง|songs?|canzon[ei]|cancion(?:es)?|chansons?|audio|melod(?:y|ies)|lyrics?|soundtrack|ost|playlist|album|lofi|lo-fi|jazz|hip[\s-]?hop|rap|edm|techno|dubstep|synthwave|remix(?:es)?|karaoke|singing|vocals?|symphony|opera|k-?pop|j-?pop|podcast|audiobook|asmr|white\s+noise|rain\s+sounds?|spoilers?|ending\s+explained|leaked(?:\s+finale)?|plot\s+twist|lore|recap|movie\s+review|book\s+summary|politics|politica|elections?|geopolitics|economics|finance|investing|stocks?|crypto(?:currency)?|bitcoin|inflation|philosophy|psychology|motivation|self\s+improvement|productivity|therapy|drama|gossip|controversy|debate|interview|reaction|breaking\s+news|news|noticias|history|comedy|jokes?|math|algebra|calculus|grammar|religion|coding|programming|machine\s+learning|live\s+stream)$/iu;

export function fallbackClassifyKeywordVisual(keyword: string): KeywordVisualizabilityItem {
  const trimmed = keyword.trim();
  if (!trimmed) return { keyword: trimmed, visual: false, score: 0 };
  const norm = normalizeMultilingualText(trimmed);
  const isNonVisual =
    FALLBACK_NON_VISUAL_RE.test(norm) ||
    /\b(?:music|musica|song|lyrics?|soundtrack|podcast|audiobook|asmr|spoilers?|ending\s+explained|plot\s+twist|politics|economics|finance|review|commentary|gossip|drama)\b/i.test(
      norm
    );
  return {
    keyword: trimmed,
    visual: !isNonVisual,
    score: isNonVisual ? -0.3 : 0.2,
  };
}

export function fallbackClassifyKeywordsVisual(
  keywords: readonly string[]
): KeywordsVisualizabilitySummary {
  const cleaned = keywords.map((k) => k.trim()).filter(Boolean);
  const perKeyword = cleaned.map((kw) => fallbackClassifyKeywordVisual(kw));
  return {
    anyVisual: perKeyword.some((item) => item.visual),
    perKeyword,
    source: 'fallback',
  };
}
