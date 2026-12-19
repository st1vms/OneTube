import type { ModelPackDescriptor } from '../../shared/model-catalog';
import type { ActiveBackend, DiagnosticLevel, ModelDownloadPhase } from '../../shared/types';
import type { KeywordVisualizabilityItem, VisualizabilityAnchors } from '../../shared/visualizability';
import { l2Normalize } from '../scorer';

/**
 * Generic non-topical YouTube strings encoded once in EmbeddingGemma document space
 * so short generic titles ("Il mio mix", "Guarda", "Watch", "Video") do not
 * false-positive against broad topic keywords like "food".
 */
export const TEXT_NOISE_ANCHOR_PROMPTS = [
  'Watch video',
  'Guarda',
  'Il mio mix',
  'My Mix',
  'New YouTube video',
  'Subscribe to channel',
];

/**
 * Broad everyday content domains encoded once in EmbeddingGemma space for
 * competing-topic disambiguation across titles, channel names, and captions.
 */
export const TEXT_TOPIC_ANCHOR_PROMPTS = [
  'food, cooking, recipe, restaurant',
  'breaking news, journalism, headlines',
  'television sitcom, comedy show, standup',
  'television drama serial, soap opera, episode, cast actors',
  'live action movie, cinema film, bollywood hollywood',
  'anime, manga, cartoon, animation',
  'music song, concert, album',
  'video game, gaming, gameplay',
  'sports match, football, basketball, cricket',
  'computer, software, technology, gadget',
  'car, automotive, racing, motorcycle',
  'animals, pets, dogs, cats, wildlife',
  'finance, stock market, investing, banking',
  'travel vlog, tourism, hiking, city tour',
  'everyday casual conversation, greeting, chat',
];

/**
 * Mutually-exclusive country/region anchors encoded once in EmbeddingGemma space so
 * geographic rules (in any language) disambiguate neighboring countries/cultures
 * (e.g. Indian/Hindi content vs "pakistan", Korean vs "japan", Ukrainian vs "russia").
 */
export const TEXT_GEO_ANCHOR_PROMPTS = [
  'India',
  'Pakistan',
  'Bangladesh',
  'Nepal',
  'Sri Lanka',
  'Afghanistan',
  'Iran',
  'China',
  'Japan',
  'South Korea',
  'Thailand',
  'Vietnam',
  'Indonesia',
  'Russia',
  'Ukraine',
  'Poland',
  'Turkey',
  'Saudi Arabia',
  'Egypt',
  'Israel',
  'Palestine',
  'Greece',
  'Italy',
  'France',
  'Spain',
  'Germany',
  'United Kingdom',
  'United States',
  'Canada',
  'Brazil',
  'Mexico',
  'Australia',
  'Nigeria',
];

/**
 * Representative short alphanumeric codes and OOV invented handles encoded once in
 * EmbeddingGemma space so bare acronyms, version codes, and OOV channel handles
 * (e.g. "gta 6", "gpt 5", "NPCAPIENS") compete against unrelated codes/handles.
 */
export const TEXT_CODE_ANCHOR_PROMPTS = [
  'PS5',
  'GPT 5',
  'RTX 5090',
  'USB 4',
  'iOS 18',
  'COD 6',
  'HDMI 2.1',
  'XYZ',
  'QWER',
  'ZXC',
  'JKL',
  'WXYZ',
  'KLM',
  'NTV',
  'XYZQRT',
  'KROXEN',
  'ZYPHER',
];

/**
 * Competing everyday visual domains encoded once in BOTH EmbeddingGemma (to exclude
 * a rule's own home category) and SigLIP 2 using the official prompt template.
 */
export const VISUAL_COMPETING_DOMAIN_LABELS = [
  'food, meal, cooking, dish',
  'people talking indoors or outdoors',
  'television sitcom, comedy show, movie scene',
  'anime, manga, cartoon, animation',
  'news broadcast, TV anchor, studio report',
  'music album cover, song, concert',
  'video game, gaming screen',
  'computer, software, artificial intelligence, technology',
  'sports match, football, cricket, athletes',
  'car, automotive, vehicle',
  'animal, pet, wildlife',
  'landscape, city, nature travel',
  'logo, poster, text graphic',
  'solid black empty screen with nothing on it',
  'abstract solid color geometric pattern',
];

/**
 * Major regional/country visual scenes encoded in BOTH EmbeddingGemma and SigLIP 2
 * so country rules compete visually against neighboring countries (e.g. India vs Pakistan).
 */
export const VISUAL_GEO_DOMAIN_LABELS = [
  'India',
  'Pakistan',
  'China',
  'Japan',
  'South Korea',
  'Russia',
  'Middle East',
  'Europe',
  'United States',
  'Latin America',
  'Africa',
];

/**
 * SigLIP 2 uses Gemma's multilingual 256k tokenizer across 100+ languages and scripts,
 * so any non-empty keyword can be matched visually.
 */
export function isClipCompatibleKeyword(keyword: string): boolean {
  return Boolean(keyword.trim());
}

export type TextEncodeMode = 'query' | 'document' | 'passage';

export const MAX_PREENCODED_VISUAL_PROMPTS = 500;

export interface LoaderPaths {
  ortUrl: string;
  modelsUrl: string;
  buildMetaUrl: string;
}

export interface BuildMeta {
  mode: 'cws' | 'bundled';
  bundledModels: string[];
}

export interface LoadedEngine {
  pack: ModelPackDescriptor;
  cacheModelId: string;
  backend: ActiveBackend;
  textBackend: ActiveBackend;
  wasmThreads: number;
  encodeText: (texts: string[], mode?: TextEncodeMode) => Promise<Float32Array[]>;
  /** Returns 1 L2-normalized 768-d SigLIP 2 vector per keyword (or empty Float32Array(0) when blank) */
  encodeVisualPrompts?: (keywords: string[]) => Promise<Float32Array[]>;
  encodeImage?: (blob: Blob) => Promise<Float32Array>;
  encodeImages?: (blobs: Blob[]) => Promise<Float32Array[]>;
  textAnchorVectors?: Float32Array[];
  textTopicAnchorVectors?: Float32Array[];
  textReferenceVectors?: Float32Array[];
  textCentroidVector?: Float32Array;
  textGeoAnchorVectors?: Float32Array[];
  textCodeAnchorVectors?: Float32Array[];
  visualDomainTextVectors?: Float32Array[];
  visualDomainAnchorVectors?: Float32Array[];
  visualGeoTextVectors?: Float32Array[];
  visualGeoAnchorVectors?: Float32Array[];
  visualizabilityAnchors?: VisualizabilityAnchors;
  /** Classifies each keyword as visually observable vs non-visual using local EmbeddingGemma + SigLIP 2 embeddings */
  classifyKeywordsVisual?: (
    keywords: string[],
    precomputedTextVecs?: Float32Array[]
  ) => Promise<KeywordVisualizabilityItem[]>;
  /** Keywords pre-encoded (or cached) in SigLIP 2 prompt space */
  preEncodedVisualPrompts?: Map<string, Float32Array>;
  dispose: () => Promise<void>;
}

export type LoaderStageEmitter = (
  state: 'downloading' | 'loading',
  pct: number,
  fileLabel: string,
  backend?: ActiveBackend,
  phase?: ModelDownloadPhase
) => void;

export type LoaderProgressFactory = (
  stageLabel: string,
  basePct: number,
  spanPct: number,
  backend: ActiveBackend,
  phase: ModelDownloadPhase
) => {
  progress_callback?: (info: {
    status?: string;
    progress?: number;
    file?: string;
    loaded?: number;
    total?: number;
  }) => void;
};

export type LoaderDiagnosticCallback = (
  level: DiagnosticLevel,
  event: string,
  message: string,
  data?: Record<string, unknown>
) => void;

export function resolveWasmThreadCount(
  isolated: boolean,
  hardwareConcurrency?: number
): number {
  if (!isolated) return 1;
  return Math.min(4, Math.max(2, Math.floor((hardwareConcurrency || 4) - 1)));
}

export function buildLengthSortedChunks(
  texts: readonly string[],
  maxChunk: number
): number[][] {
  if (texts.length === 0) return [];
  const step = Math.max(1, maxChunk);
  const indices = Array.from({ length: texts.length }, (_, i) => i);
  indices.sort((a, b) => texts[a].length - texts[b].length);
  const chunks: number[][] = [];
  for (let offset = 0; offset < indices.length; offset += step) {
    chunks.push(indices.slice(offset, offset + step));
  }
  return chunks;
}

export function deduplicatePrompts(prompts: readonly string[]): {
  unique: string[];
  indices: number[];
} {
  const unique: string[] = [];
  const indices: number[] = [];
  const seen = new Map<string, number>();
  for (const prompt of prompts) {
    let idx = seen.get(prompt);
    if (idx === undefined) {
      idx = unique.length;
      unique.push(prompt);
      seen.set(prompt, idx);
    }
    indices.push(idx);
  }
  return { unique, indices };
}

export function computeAnchorBankHash(prompts: readonly string[]): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  const feed = (str: string) => {
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      h1 ^= code;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= code + i;
      h2 = Math.imul(h2, 0x85ebca6b);
    }
  };
  feed(`${prompts.length}:`);
  for (const prompt of prompts) {
    feed(prompt);
    feed('\0');
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

export function isValidUnitEmbedding(vec: Float32Array | undefined): boolean {
  if (!vec || vec.length === 0) return false;
  let normSq = 0;
  for (let i = 0; i < vec.length; i++) {
    const v = vec[i];
    if (!Number.isFinite(v)) return false;
    normSq += v * v;
  }
  return normSq >= 0.98 && normSq <= 1.02;
}

export interface TensorLike {
  data: Float32Array | number[];
  dims: number[];
}

export function extractRowsFromTensor(tensor: TensorLike): Float32Array[] {
  const data = tensor.data instanceof Float32Array ? tensor.data : Float32Array.from(tensor.data);
  const dims = tensor.dims;
  if (dims.length === 1) {
    return [l2Normalize(data)];
  }
  if (dims.length === 2) {
    const [batch, hidden] = dims;
    const out: Float32Array[] = [];
    for (let b = 0; b < batch; b++) {
      out.push(l2Normalize(data.slice(b * hidden, (b + 1) * hidden)));
    }
    return out;
  }
  const [batch, seq, hidden] = dims;
  const out: Float32Array[] = [];
  for (let b = 0; b < batch; b++) {
    const pooled = new Float32Array(hidden);
    for (let s = 0; s < seq; s++) {
      const offset = (b * seq + s) * hidden;
      for (let h = 0; h < hidden; h++) {
        pooled[h] += data[offset + h];
      }
    }
    for (let h = 0; h < hidden; h++) pooled[h] /= Math.max(1, seq);
    out.push(l2Normalize(pooled));
  }
  return out;
}

export function pickEmbeddingTensor(output: Record<string, unknown>): TensorLike | null {
  const candidate =
    output.sentence_embedding ??
    output.pooler_output ??
    output.text_embeds ??
    output.image_embeds ??
    output.last_hidden_state;
  if (candidate && typeof candidate === 'object' && 'data' in candidate && 'dims' in candidate) {
    return candidate as TensorLike;
  }
  return null;
}

export function formatGemmaText(text: string, mode: TextEncodeMode): string {
  const clean = text.trim();
  if (mode === 'query') return `task: search result | query: ${clean}`;
  if (mode === 'passage') return `title: none | text: ${clean}`;
  return `title: ${clean} | text: ${clean}`;
}

export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms / 1000}s`)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export function yieldToEventLoop(): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

export const SIGLIP2_PROMPT_TEMPLATES: ReadonlyArray<(label: string) => string> = [
  (label) => `this is a photo of ${label}.`,
];

export function buildSymmetricSiglipPrompts(labels: string[]): string[] {
  const normalized = labels.map((label) => label.trim().toLowerCase());
  const out: string[] = [];
  for (const template of SIGLIP2_PROMPT_TEMPLATES) {
    for (const label of normalized) {
      out.push(template(label));
    }
  }
  return out;
}

export function combineEnsembledSiglipVectors(
  vecs: Float32Array[],
  labelCount: number,
  templateCount = SIGLIP2_PROMPT_TEMPLATES.length
): Float32Array[] {
  const out: Float32Array[] = [];
  for (let i = 0; i < labelCount; i++) {
    let dim = 0;
    let sum: Float32Array | null = null;
    for (let t = 0; t < templateCount; t++) {
      const v = vecs[t * labelCount + i];
      if (!v || v.length === 0) continue;
      if (!sum) {
        dim = v.length;
        sum = new Float32Array(dim);
      }
      if (v.length !== dim) continue;
      for (let j = 0; j < dim; j++) {
        sum[j] += v[j];
      }
    }
    out.push(sum ? l2Normalize(sum) : new Float32Array(0));
  }
  return out;
}
