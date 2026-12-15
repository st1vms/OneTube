import {
  AutoImageProcessor,
  AutoModel,
  AutoTokenizer,
  env,
  RawImage,
  SiglipTextModel,
  SiglipVisionModel,
  type ImageProcessor,
  type PreTrainedModel,
  type PreTrainedTokenizer,
} from '@huggingface/transformers';
import {
  detectCachedPacksFromUrls,
  getModelPack,
  hasCachedVisionDtype,
  isPackCachedInUrls,
  type ModelPackDescriptor,
} from '../shared/model-catalog';
import type {
  ActiveBackend,
  DiagnosticLevel,
  HardwareBackend,
  ModelDownloadDetails,
  ModelDownloadPhase,
  ModelPackId,
  ModelStatus,
} from '../shared/types';
import { getModelAnchors, putModelAnchors } from '../shared/idb';
import {
  clearAllPartialDownloads,
  inspectResumablePackProgress,
} from './model-downloader';
import {
  buildCenteredAnchorBank,
  classifyKeywordVisualFromEmbeddings,
  fallbackClassifyKeywordVisual,
  VISUALIZABILITY_NON_VISUAL_PROMPTS,
  VISUALIZABILITY_VISUAL_PROMPTS,
  type KeywordVisualizabilityItem,
  type VisualizabilityAnchors,
} from '../shared/visualizability';
import { cosineSimilarity, l2Normalize } from './scorer';

const TRANSFORMERS_CACHE_NAME = 'transformers-cache';

/**
 * Generic non-topical YouTube strings encoded once in EmbeddingGemma document space
 * so short generic titles ("Il mio mix", "Guarda", "Watch", "Video") do not
 * false-positive against broad topic keywords like "food".
 */
const TEXT_NOISE_ANCHOR_PROMPTS = [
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
const TEXT_TOPIC_ANCHOR_PROMPTS = [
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
const TEXT_GEO_ANCHOR_PROMPTS = [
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
const TEXT_CODE_ANCHOR_PROMPTS = [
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
const VISUAL_COMPETING_DOMAIN_LABELS = [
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
const VISUAL_GEO_DOMAIN_LABELS = [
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

const MAX_PREENCODED_VISUAL_PROMPTS = 500;

export interface LoaderPaths {
  ortUrl: string;
  modelsUrl: string;
  buildMetaUrl: string;
}

interface BuildMeta {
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

export const TEXT_WEBGPU_PARITY_PROBES = {
  qFood: 'task: search result | query: food',
  qNews: 'task: search result | query: breaking news',
  dFood: 'title: Street Food Cooking Recipe | text: Street Food Cooking Recipe',
  dNews: 'title: BBC News | text: BBC News',
  dBrand: 'title: Paramount Plus | text: Paramount Plus',
  dDrama:
    "title: The Twilight Zone | Man Discovers He's Not Actually in Heaven (S1, E28) | Paramount+ | text: The Twilight Zone | Man Discovers He's Not Actually in Heaven (S1, E28) | Paramount+",
} as const;

export type TextParityProbeKey = keyof typeof TEXT_WEBGPU_PARITY_PROBES;

export const TEXT_Q4_WASM_PARITY_REFS: ReadonlyArray<
  readonly [TextParityProbeKey, TextParityProbeKey, number, 'pos' | 'neg']
> = [
  ['qFood', 'dFood', 0.307, 'pos'],
  ['qNews', 'dNews', 0.2677, 'pos'],
  ['qFood', 'dBrand', 0.088, 'neg'],
  ['qFood', 'dDrama', 0.0752, 'neg'],
  ['qFood', 'dNews', 0.0778, 'neg'],
  ['qNews', 'dFood', 0.0249, 'neg'],
  ['qNews', 'dBrand', 0.0402, 'neg'],
];

export interface TextParityCheckResult {
  ok: boolean;
  reason?: 'non_finite' | 'max_drift' | 'low_margin' | 'padded_batch_drift';
  maxDrift: number;
  paddedSelfSim: number;
  minPositive: number;
  maxNegative: number;
}

/**
 * Verifies WebGPU text embeddings against reference EmbeddingGemma parity invariants
 * (unit norm, positive-vs-negative topical separation, q4 WASM cosine parity, and
 * mixed-length padded-batch invariance) so degraded GPU shader kernels fall back to WASM.
 */
export function verifyTextEmbeddingParity(params: {
  vectors: Record<TextParityProbeKey, Float32Array>;
  batchedDramaVec?: Float32Array;
  batchedBrandVec?: Float32Array;
  dtype: string;
}): TextParityCheckResult {
  const { vectors, batchedDramaVec, batchedBrandVec, dtype } = params;
  const probeKeys = Object.keys(TEXT_WEBGPU_PARITY_PROBES) as TextParityProbeKey[];
  for (const key of probeKeys) {
    if (!isValidUnitEmbedding(vectors[key])) {
      return {
        ok: false,
        reason: 'non_finite',
        maxDrift: 1,
        paddedSelfSim: 0,
        minPositive: 0,
        maxNegative: 1,
      };
    }
  }
  if (
    (batchedDramaVec !== undefined && !isValidUnitEmbedding(batchedDramaVec)) ||
    (batchedBrandVec !== undefined && !isValidUnitEmbedding(batchedBrandVec))
  ) {
    return {
      ok: false,
      reason: 'non_finite',
      maxDrift: 1,
      paddedSelfSim: 0,
      minPositive: 0,
      maxNegative: 1,
    };
  }

  let maxDrift = 0;
  let minPositive = Infinity;
  let maxNegative = -Infinity;
  for (const [kA, kB, refCos, polarity] of TEXT_Q4_WASM_PARITY_REFS) {
    const sim = cosineSimilarity(vectors[kA], vectors[kB]);
    const drift = Math.abs(sim - refCos);
    if (drift > maxDrift) maxDrift = drift;
    if (polarity === 'pos') {
      if (sim < minPositive) minPositive = sim;
    } else {
      if (sim > maxNegative) maxNegative = sim;
    }
  }

  const paddedSelfSim =
    batchedDramaVec && batchedBrandVec
      ? Math.min(
          cosineSimilarity(vectors.dBrand, batchedBrandVec),
          cosineSimilarity(vectors.dDrama, batchedDramaVec)
        )
      : 1;

  if (dtype === 'q4' && maxDrift > 0.045) {
    return {
      ok: false,
      reason: 'max_drift',
      maxDrift,
      paddedSelfSim,
      minPositive,
      maxNegative,
    };
  }

  if (minPositive < 0.2 || maxNegative > 0.16 || minPositive - maxNegative < 0.12) {
    return {
      ok: false,
      reason: 'low_margin',
      maxDrift,
      paddedSelfSim,
      minPositive,
      maxNegative,
    };
  }

  if (paddedSelfSim < 0.985) {
    return {
      ok: false,
      reason: 'padded_batch_drift',
      maxDrift,
      paddedSelfSim,
      minPositive,
      maxNegative,
    };
  }

  return {
    ok: true,
    maxDrift,
    paddedSelfSim,
    minPositive,
    maxNegative,
  };
}

function isDynamicQuantizedDtype(dtype: string): boolean {
  return dtype === 'q8' || dtype === 'uint8' || dtype === 'int8';
}

export interface WebGpuCapabilities {
  available: boolean;
  hasF16: boolean;
}

export function resolveVisionCandidates(options: {
  pack: ModelPackDescriptor;
  backendPreference: HardwareBackend;
  webgpuCaps: WebGpuCapabilities;
  bundled: boolean;
  cachedUrls: readonly string[];
  downloadIfMissing: boolean;
}): Array<{ device: 'webgpu' | 'wasm'; dtype: string }> {
  const { pack, backendPreference, webgpuCaps, bundled, cachedUrls, downloadIfMissing } = options;
  const wasmDtype = pack.wasmVisionDtype ?? 'q4';
  const preferredWebGpuDtype = pack.webgpuVisionDtype;
  const canUseWebGpu = backendPreference !== 'wasm' && webgpuCaps.available;
  const canRunOnWebGpu = (dtype: string | undefined): boolean =>
    Boolean(dtype) &&
    canUseWebGpu &&
    !isDynamicQuantizedDtype(dtype!) &&
    (dtype !== 'fp16' || webgpuCaps.hasF16);

  const candidates: Array<{ device: 'webgpu' | 'wasm'; dtype: string }> = [];
  const pushUnique = (device: 'webgpu' | 'wasm', dtype: string) => {
    if (!candidates.some((c) => c.device === device && c.dtype === dtype)) {
      candidates.push({ device, dtype });
    }
  };

  if (bundled || downloadIfMissing) {
    if (canRunOnWebGpu(preferredWebGpuDtype)) {
      pushUnique('webgpu', preferredWebGpuDtype!);
    }
    if (
      pack.visionRepoId &&
      hasCachedVisionDtype(pack.visionRepoId, cachedUrls, wasmDtype) &&
      canRunOnWebGpu(wasmDtype)
    ) {
      pushUnique('webgpu', wasmDtype);
    }
    pushUnique('wasm', wasmDtype);
    return candidates;
  }

  const hasPreferredCached = Boolean(
    pack.visionRepoId &&
      preferredWebGpuDtype &&
      hasCachedVisionDtype(pack.visionRepoId, cachedUrls, preferredWebGpuDtype)
  );
  const hasWasmCached = Boolean(
    pack.visionRepoId && hasCachedVisionDtype(pack.visionRepoId, cachedUrls, wasmDtype)
  );

  // First prioritize WebGPU with weights already present in local browser cache
  if (hasPreferredCached && canRunOnWebGpu(preferredWebGpuDtype)) {
    pushUnique('webgpu', preferredWebGpuDtype!);
  }
  if (hasWasmCached && canRunOnWebGpu(wasmDtype)) {
    pushUnique('webgpu', wasmDtype);
  }

  // Next prioritize WASM with weights already present in local browser cache
  if (hasWasmCached) {
    pushUnique('wasm', wasmDtype);
  }
  if (hasPreferredCached) {
    pushUnique('wasm', preferredWebGpuDtype!);
  }

  // Standard fallbacks if neither cached check matched or WebGPU fallback is needed
  if (canRunOnWebGpu(preferredWebGpuDtype)) {
    pushUnique('webgpu', preferredWebGpuDtype!);
  }
  pushUnique('wasm', wasmDtype);

  return candidates;
}

export function isPoisonedWebGpuSessionError(
  webgpuSessionError: string | null,
  wasmError: string
): boolean {
  if (!webgpuSessionError) return false;
  const cleanWasm = wasmError.trim();
  if (!cleanWasm) return false;
  if (/\[webgpu\]|GPUAdapter|requestDevice|requestAdapter/i.test(cleanWasm)) {
    return true;
  }
  return cleanWasm === webgpuSessionError.trim();
}

export async function detectWebGpuCapabilities(): Promise<WebGpuCapabilities> {
  try {
    const gpu = (
      navigator as Navigator & {
        gpu?: {
          requestAdapter: () => Promise<{
            features?: { has?: (name: string) => boolean };
            requestDevice?: () => Promise<{
              lost?: Promise<unknown>;
              destroy?: () => void;
            } | null>;
          } | null>;
        };
      }
    ).gpu;
    if (!gpu) return { available: false, hasF16: false };
    const adapter = await withTimeout(
      gpu.requestAdapter(),
      5000,
      'WebGPU adapter probe'
    );
    if (!adapter) return { available: false, hasF16: false };
    if (typeof adapter.requestDevice === 'function') {
      const device = await withTimeout(
        adapter.requestDevice(),
        5000,
        'WebGPU device probe'
      );
      if (!device) return { available: false, hasF16: false };
      void device.lost?.catch?.(() => {});
      try {
        device.destroy?.();
      } catch {
        // Ignore probe device cleanup failures
      }
    }
    const hasF16 = Boolean(adapter.features?.has?.('shader-f16'));
    return { available: true, hasF16 };
  } catch {
    return { available: false, hasF16: false };
  }
}

export async function detectWebGpuAvailable(): Promise<boolean> {
  const caps = await detectWebGpuCapabilities();
  return caps.available;
}

export async function readBuildMeta(buildMetaUrl: string): Promise<BuildMeta> {
  try {
    const expectedOrigin = typeof self !== 'undefined' && self.location ? self.location.origin : '';
    const parsed = new URL(buildMetaUrl, expectedOrigin || undefined);
    if (!expectedOrigin || parsed.origin !== expectedOrigin || parsed.pathname !== '/build-meta.json') {
      return { mode: __BUILD_MODE__, bundledModels: [] };
    }
    const safeUrl = new URL('/build-meta.json', expectedOrigin);
    const res = await fetch(safeUrl);
    if (res.ok) {
      const data = (await res.json()) as Partial<BuildMeta>;
      return {
        mode: data.mode === 'bundled' ? 'bundled' : 'cws',
        bundledModels: Array.isArray(data.bundledModels) ? data.bundledModels : [],
      };
    }
  } catch {
    // Fallback to compile-time flag
  }
  return { mode: __BUILD_MODE__, bundledModels: [] };
}

export function isPackBundled(pack: ModelPackDescriptor, bundledModels: string[]): boolean {
  const hasText = bundledModels.includes(pack.textRepoId);
  if (!pack.visionRepoId) return hasText;
  return hasText && bundledModels.includes(pack.visionRepoId);
}

export interface CachedModelInventory {
  cachedPacks: ModelPackId[];
  fileCount: number;
  totalBytes: number;
}

export interface CacheDeleteProgress {
  deletedFiles: number;
  totalFiles: number;
  freedBytes: number;
  currentFile: string;
  progress: number; // 0 - 100
}

function extractReadableCacheFilename(url: string): string {
  try {
    const u = new URL(url);
    const parts = u.pathname.split('/').filter(Boolean);
    return parts[parts.length - 1] || u.pathname;
  } catch {
    const parts = url.split('/').filter(Boolean);
    return parts[parts.length - 1] || 'model file';
  }
}

async function readCachedModelUrls(): Promise<string[]> {
  if (typeof caches === 'undefined') return [];
  try {
    const exists = await caches.has(TRANSFORMERS_CACHE_NAME);
    if (!exists) return [];
    const cache = await caches.open(TRANSFORMERS_CACHE_NAME);
    const keys = await cache.keys();
    return keys.map((req) => req.url);
  } catch {
    return [];
  }
}

export async function inspectCachedModelPacks(options?: {
  preferWebGpuFp16?: boolean;
}): Promise<CachedModelInventory> {
  if (typeof caches === 'undefined') {
    return { cachedPacks: [], fileCount: 0, totalBytes: 0 };
  }
  try {
    const exists = await caches.has(TRANSFORMERS_CACHE_NAME);
    if (!exists) {
      return { cachedPacks: [], fileCount: 0, totalBytes: 0 };
    }
    const cache = await caches.open(TRANSFORMERS_CACHE_NAME);
    const keys = await cache.keys();
    const urls = keys.map((req) => req.url);
    let totalBytes = 0;
    for (const req of keys) {
      try {
        const resp = await cache.match(req);
        const cl = resp?.headers.get('content-length');
        if (cl && /^\d+$/.test(cl)) {
          totalBytes += parseInt(cl, 10);
        }
      } catch {
        // Ignore individual header read failure
      }
    }
    return {
      cachedPacks: detectCachedPacksFromUrls(urls, options),
      fileCount: keys.length,
      totalBytes,
    };
  } catch {
    return { cachedPacks: [], fileCount: 0, totalBytes: 0 };
  }
}

export async function isPackCachedInBrowser(
  pack: ModelPackDescriptor,
  options?: { preferWebGpuFp16?: boolean }
): Promise<boolean> {
  if (typeof caches === 'undefined') return false;
  try {
    const exists = await caches.has(TRANSFORMERS_CACHE_NAME);
    if (!exists) return false;
    const cache = await caches.open(TRANSFORMERS_CACHE_NAME);
    const keys = await cache.keys();
    return isPackCachedInUrls(
      pack,
      keys.map((req) => req.url),
      options
    );
  } catch {
    return false;
  }
}

export async function clearTransformersBrowserCache(
  onProgress?: (info: CacheDeleteProgress) => void
): Promise<{ deletedFiles: number; freedBytes: number }> {
  if (typeof caches === 'undefined') {
    return { deletedFiles: 0, freedBytes: 0 };
  }

  let deletedFiles = 0;
  let freedBytes = 0;

  try {
    const cacheNames = await caches.keys();
    const targetNames = cacheNames.filter(
      (name) => name === TRANSFORMERS_CACHE_NAME || name.toLowerCase().includes('transformers')
    );

    const entries: Array<{ cacheName: string; cache: Cache; req: Request }> = [];
    for (const name of targetNames) {
      try {
        const cache = await caches.open(name);
        const keys = await cache.keys();
        for (const req of keys) {
          entries.push({ cacheName: name, cache, req });
        }
      } catch {
        // Continue clearing remaining caches
      }
    }

    const totalFiles = entries.length;
    for (let i = 0; i < totalFiles; i++) {
      const { cache, req } = entries[i];
      const currentFile = extractReadableCacheFilename(req.url);
      try {
        const resp = await cache.match(req);
        const cl = resp?.headers.get('content-length');
        if (cl && /^\d+$/.test(cl)) {
          freedBytes += parseInt(cl, 10);
        }
      } catch {
        // Ignore header inspection failure
      }
      try {
        await cache.delete(req);
      } catch {
        // Cache bucket deletion below will clean up any stragglers
      }
      deletedFiles++;
      const progress = 18 + Math.round((deletedFiles / Math.max(1, totalFiles)) * 74);
      onProgress?.({
        deletedFiles,
        totalFiles,
        freedBytes,
        currentFile,
        progress,
      });
    }

    for (const name of targetNames) {
      try {
        await caches.delete(name);
      } catch {
        // Ignore bucket delete error
      }
    }
    // Always attempt explicit deletion of primary cache bucket as well
    try {
      await caches.delete(TRANSFORMERS_CACHE_NAME);
    } catch {
      // Ignore
    }

    onProgress?.({
      deletedFiles,
      totalFiles,
      freedBytes,
      currentFile: 'Finalizing storage cleanup',
      progress: 96,
    });
  } catch {
    try {
      await caches.delete(TRANSFORMERS_CACHE_NAME);
    } catch {
      // Ignore
    }
  }

  await clearAllPartialDownloads();
  return { deletedFiles, freedBytes };
}

interface TensorLike {
  data: Float32Array | number[];
  dims: number[];
}

function extractRowsFromTensor(tensor: TensorLike): Float32Array[] {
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

function pickEmbeddingTensor(output: Record<string, unknown>): TensorLike | null {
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

function formatGemmaText(text: string, mode: TextEncodeMode): string {
  const clean = text.trim();
  if (mode === 'query') return `task: search result | query: ${clean}`;
  if (mode === 'passage') return `title: none | text: ${clean}`;
  return `title: ${clean} | text: ${clean}`;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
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

const SIGLIP2_PROMPT_TEMPLATES: ReadonlyArray<(label: string) => string> = [
  (label) => `this is a photo of ${label}.`,
];

function buildSymmetricSiglipPrompts(labels: string[]): string[] {
  const normalized = labels.map((label) => label.trim().toLowerCase());
  const out: string[] = [];
  for (const template of SIGLIP2_PROMPT_TEMPLATES) {
    for (const label of normalized) {
      out.push(template(label));
    }
  }
  return out;
}

function combineEnsembledSiglipVectors(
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

export async function loadInferenceEngine(options: {
  packId: ModelPackId;
  backendPreference: HardwareBackend;
  paths: LoaderPaths;
  downloadIfMissing: boolean;
  webgpuCaps?: WebGpuCapabilities;
  completedDownloadDetails?: ModelDownloadDetails;
  initialVisualKeywords?: string[];
  deferReadyStatus?: boolean;
  isCancelled?: () => boolean;
  onTextEngineReady?: (engine: LoadedEngine) => void;
  onStatus: (status: ModelStatus) => void;
  onDiagnostic?: (
    level: DiagnosticLevel,
    event: string,
    message: string,
    data?: Record<string, unknown>
  ) => void;
}): Promise<{
  engine: LoadedEngine | null;
  status: ModelStatus;
  retryInFreshWasmWorker?: boolean;
}> {
  const {
    packId,
    backendPreference,
    paths,
    downloadIfMissing,
    webgpuCaps: providedWebgpuCaps,
    completedDownloadDetails,
    initialVisualKeywords = [],
    deferReadyStatus = false,
    isCancelled,
    onTextEngineReady,
    onStatus,
    onDiagnostic,
  } = options;

  const initStartedAt = performance.now();
  const pack = getModelPack(packId);
  const meta = await readBuildMeta(paths.buildMetaUrl);
  const webgpuCaps = providedWebgpuCaps ?? (await detectWebGpuCapabilities());
  const webgpuAvailable = webgpuCaps.available;
  const preferWebGpuFp16 = backendPreference !== 'wasm' && webgpuCaps.available && webgpuCaps.hasF16;
  const bundled = isPackBundled(pack, meta.bundledModels);
  const initialInventory = await inspectCachedModelPacks({ preferWebGpuFp16 });
  const isCached = bundled || initialInventory.cachedPacks.includes(pack.id);

  // Use multi-threaded WASM SIMD when COOP/COEP cross-origin isolation is active
  // (unlocked via manifest.json); fall back safely to 1 thread when unavailable.
  const isolated = typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated;
  let activeWasmThreads = resolveWasmThreadCount(
    isolated,
    typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : undefined
  );
  const onnxBackend = env.backends?.onnx as
    | {
        logLevel?: 'verbose' | 'info' | 'warning' | 'error' | 'fatal';
        wasm?: { wasmPaths?: unknown; numThreads?: number; proxy?: boolean };
        webgpu?: { powerPreference?: string };
      }
    | undefined;
  if (onnxBackend) {
    // Suppress benign ORT C++ node-assignment warnings (stderr triggers Chrome's Errors badge).
    onnxBackend.logLevel = 'error';
    if (onnxBackend.wasm) {
      onnxBackend.wasm.wasmPaths = paths.ortUrl;
      onnxBackend.wasm.numThreads = activeWasmThreads;
      onnxBackend.wasm.proxy = false;
    }
    if (onnxBackend.webgpu) {
      // Clear Transformers.js's default powerPreference so Windows Chrome does not warn on requestAdapter().
      onnxBackend.webgpu.powerPreference = undefined;
    }
  }
  const onnxSessionOptions = { logSeverityLevel: 3 as const };
  env.useBrowserCache = !bundled;

  if (bundled) {
    env.allowLocalModels = true;
    env.allowRemoteModels = false;
    env.localModelPath = paths.modelsUrl;
  } else {
    env.allowLocalModels = false;
    env.allowRemoteModels = true;
  }

  onDiagnostic?.('info', 'model_init_start', `Starting engine init for pack "${packId}"`, {
    packId,
    backendPreference,
    downloadIfMissing,
    buildMode: meta.mode,
    bundled,
    isCached,
    webgpuAvailable,
    webgpuHasF16: webgpuCaps.hasF16,
    crossOriginIsolated: isolated,
    wasmNumThreads: activeWasmThreads,
    initialKeywordCount: initialVisualKeywords.length,
  });

  const baseStatus: ModelStatus = {
    state: 'uninitialized',
    buildMode: meta.mode,
    modelPack: packId,
    modelId: pack.repoId,
    activeBackend: 'keyword-only',
    webgpuAvailable,
    visionReady: false,
    downloadProgress: isCached ? 100 : 0,
    bundledModels: meta.bundledModels,
    cachedPacks: initialInventory.cachedPacks,
    cacheFileCount: initialInventory.fileCount,
    cacheTotalBytes: initialInventory.totalBytes,
  };

  if (!isCached && !downloadIfMissing) {
    const resumable = await inspectResumablePackProgress(pack, { preferWebGpuFp16 });
    if (resumable) {
      const pct =
        resumable.totalBytes > 0
          ? Math.max(1, Math.min(99, Math.round((resumable.loadedBytes / resumable.totalBytes) * 100)))
          : 0;
      const status: ModelStatus = {
        ...baseStatus,
        state: 'paused',
        downloadProgress: pct,
        downloadFile: `Download paused (${resumable.completedFiles}/${resumable.totalFiles} files)`,
        loadPhase: 'paused',
        downloadDetails: resumable,
      };
      onDiagnostic?.('info', 'model_download_resumable', `Found paused download for "${packId}" (${pct}%)`, {
        packId,
        loadedBytes: resumable.loadedBytes,
        totalBytes: resumable.totalBytes,
      });
      onStatus(status);
      return { engine: null, status };
    }
    const status: ModelStatus = {
      ...baseStatus,
      state: 'not_downloaded',
    };
    onDiagnostic?.('info', 'model_not_downloaded', `Pack "${packId}" is not cached locally yet`, {
      packId,
      bundled,
    });
    onStatus(status);
    return { engine: null, status };
  }

  let highestProgress = 1;
  const seenDownloadStart = new Set<string>();
  const seenDownloadDone = new Set<string>();
  const emitStage = (
    state: 'downloading' | 'loading',
    pct: number,
    fileLabel: string,
    backend: ActiveBackend = 'wasm',
    phase: ModelDownloadPhase = 'initializing_text'
  ) => {
    if (isCancelled?.()) return;
    highestProgress = Math.max(highestProgress, Math.min(99, Math.round(pct)));
    const resolvedPhase: ModelDownloadPhase = state === 'downloading' ? 'downloading' : phase;
    const downloadDetails: ModelDownloadDetails | undefined = completedDownloadDetails
      ? {
          ...completedDownloadDetails,
          phase: resolvedPhase,
          speedBytesPerSec: 0,
          etaSeconds: null,
          activeConnections: 0,
          canPause: false,
          canResume: false,
          canCancel: state === 'loading' || state === 'downloading',
        }
      : undefined;
    onStatus({
      ...baseStatus,
      state,
      activeBackend: backend,
      downloadProgress: highestProgress,
      downloadFile: fileLabel,
      loadPhase: resolvedPhase,
      downloadDetails,
    });
  };

  const makeProgress =
    (
      stageLabel: string,
      basePct: number,
      spanPct: number,
      backend: ActiveBackend,
      phase: ModelDownloadPhase
    ) =>
    (info: { status?: string; progress?: number; file?: string; loaded?: number; total?: number }) => {
      if (isCancelled?.()) return;
      if (info.file) {
        const fileKey = `${stageLabel}:${info.file}`;
        if ((info.status === 'initiate' || info.status === 'download') && !seenDownloadStart.has(fileKey)) {
          seenDownloadStart.add(fileKey);
          onDiagnostic?.('debug', 'model_file_fetch', `Fetching ${info.file}`, {
            stage: stageLabel,
            file: info.file,
            totalBytes: info.total ?? null,
          });
        } else if ((info.status === 'done' || info.progress === 100) && !seenDownloadDone.has(fileKey)) {
          seenDownloadDone.add(fileKey);
          onDiagnostic?.('info', 'model_file_ready', `Ready: ${info.file}`, {
            stage: stageLabel,
            file: info.file,
            loadedBytes: info.loaded ?? info.total ?? null,
          });
        }
      }
      if (typeof info.progress === 'number') {
        const isOnnx = Boolean(info.file?.endsWith('.onnx') || info.file?.endsWith('.onnx_data'));
        const weightedPct = isOnnx
          ? basePct + spanPct * (0.15 + 0.85 * (info.progress / 100))
          : basePct + spanPct * 0.15 * (info.progress / 100);
        const state: 'downloading' | 'loading' =
          isCached || (isOnnx && info.progress >= 100) ? 'loading' : 'downloading';
        emitStage(
          state,
          weightedPct,
          `${stageLabel}${info.file ? ` (${info.file})` : ''}`,
          backend,
          phase
        );
      }
    };

  const maybeProgress = (
    stageLabel: string,
    basePct: number,
    spanPct: number,
    backend: ActiveBackend,
    phase: ModelDownloadPhase
  ) =>
    bundled
      ? {}
      : {
          progress_callback: makeProgress(stageLabel, basePct, spanPct, backend, phase),
        };

  let textModel: PreTrainedModel | null = null;
  let textDisposed = false;
  let siglipTextModel: PreTrainedModel | null = null;
  let siglipVisionModel: PreTrainedModel | null = null;
  let createdEngine: LoadedEngine | null = null;

  const disposePartialResources = async (): Promise<void> => {
    textDisposed = true;
    const tasks: Array<Promise<void> | undefined> = [];
    if (createdEngine) {
      const eng = createdEngine;
      createdEngine = null;
      textModel = null;
      siglipTextModel = null;
      siglipVisionModel = null;
      tasks.push(eng.dispose().catch(() => {}));
    } else {
      if (textModel) {
        const disp = textModel as unknown as { dispose?: () => Promise<void> };
        textModel = null;
        tasks.push(disp.dispose?.().catch(() => {}));
      }
      if (siglipTextModel) {
        const disp = siglipTextModel as unknown as { dispose?: () => Promise<void> };
        siglipTextModel = null;
        tasks.push(disp.dispose?.().catch(() => {}));
      }
      if (siglipVisionModel) {
        const disp = siglipVisionModel as unknown as { dispose?: () => Promise<void> };
        siglipVisionModel = null;
        tasks.push(disp.dispose?.().catch(() => {}));
      }
    }
    if (tasks.length > 0) {
      await Promise.all(tasks);
    }
  };

  try {
    // -------------------------------------------------------------------------
    // STEP 1: Load EmbeddingGemma-300M multilingual text encoder (q4 188 MB / q8 295 MB)
    // -------------------------------------------------------------------------
    const totalSteps = pack.visionRepoId ? 3 : 1;
    const textSpan = pack.visionRepoId ? 34 : 95;
    emitStage(
      isCached ? 'loading' : 'downloading',
      2,
      `Step 1/${totalSteps}: Multilingual text AI`,
      'wasm',
      'initializing_text'
    );

    const textTokenizer = (await AutoTokenizer.from_pretrained(pack.textRepoId, {
      ...maybeProgress(
        `Step 1/${totalSteps}: Text tokenizer`,
        2,
        4,
        'wasm',
        'initializing_text'
      ),
    })) as PreTrainedTokenizer;

    const canUseWebGpuText =
      backendPreference !== 'wasm' &&
      webgpuCaps.available &&
      !isDynamicQuantizedDtype(pack.textDtype);

    const textCandidates: Array<{ device: 'webgpu' | 'wasm'; dtype: string }> = canUseWebGpuText
      ? [
          { device: 'webgpu', dtype: pack.textDtype },
          { device: 'wasm', dtype: pack.textDtype },
        ]
      : [{ device: 'wasm', dtype: pack.textDtype }];

    let activeTextBackend: ActiveBackend = 'wasm';
    let webgpuSessionCreateError: string | null = null;
    let poisonedWasmInit = false;
    const textErrors: string[] = [];
    const dummyTextInputs = textTokenizer(['task: search result | query: test'], {
      padding: true,
      truncation: true,
    });

    const tryLoadTextCandidate = async (cand: {
      device: 'webgpu' | 'wasm';
      dtype: string;
    }): Promise<PreTrainedModel | null> => {
      let candidateModel: PreTrainedModel;
      try {
        candidateModel = (await AutoModel.from_pretrained(pack.textRepoId, {
          device: cand.device,
          dtype: cand.dtype as never,
          session_options: onnxSessionOptions,
          ...maybeProgress(
            `Step 1/${totalSteps}: Text AI (${cand.device.toUpperCase()})`,
            6,
            Math.max(8, textSpan - 4),
            cand.device,
            'initializing_text'
          ),
        })) as PreTrainedModel;
      } catch (sessionErr) {
        if (cand.device === 'webgpu') {
          webgpuSessionCreateError =
            sessionErr instanceof Error ? sessionErr.message : String(sessionErr);
        }
        throw sessionErr;
      }

      if (isCancelled?.()) {
        await (candidateModel as unknown as { dispose?: () => Promise<void> }).dispose?.();
        return null;
      }

      emitStage(
        'loading',
        2 + textSpan,
        `Step 1/${totalSteps}: Warming up text AI (${cand.device.toUpperCase()})...`,
        cand.device,
        'initializing_text'
      );
      if (cand.device === 'webgpu') {
        const disposeCandidate = async () => {
          await (candidateModel as unknown as { dispose?: () => Promise<void> }).dispose?.();
        };
        const runProbeSingle = async (prompt: string): Promise<Float32Array> => {
          const inputs = textTokenizer([prompt], {
            padding: true,
            truncation: true,
            max_length: 96,
          });
          const out = (await (
            candidateModel as unknown as (inp: unknown) => Promise<Record<string, unknown>>
          )(inputs)) as Record<string, unknown>;
          const tensor = pickEmbeddingTensor(out);
          const rows = tensor ? extractRowsFromTensor(tensor) : [];
          return rows[0] ?? new Float32Array(0);
        };

        let parity: TextParityCheckResult;
        try {
          parity = await withTimeout(
            (async () => {
              const probeEntries = Object.entries(TEXT_WEBGPU_PARITY_PROBES) as Array<
                [TextParityProbeKey, string]
              >;
              const vectors = {} as Record<TextParityProbeKey, Float32Array>;
              for (const [key, prompt] of probeEntries) {
                if (isCancelled?.()) {
                  return null;
                }
                vectors[key] = await runProbeSingle(prompt);
              }
              if (isCancelled?.()) {
                return null;
              }
              const batchInputs = textTokenizer(
                [TEXT_WEBGPU_PARITY_PROBES.dDrama, TEXT_WEBGPU_PARITY_PROBES.dBrand],
                { padding: true, truncation: true, max_length: 96 }
              );
              const batchOut = (await (
                candidateModel as unknown as (inp: unknown) => Promise<Record<string, unknown>>
              )(batchInputs)) as Record<string, unknown>;
              const batchTensor = pickEmbeddingTensor(batchOut);
              const batchRows = batchTensor ? extractRowsFromTensor(batchTensor) : [];
              return verifyTextEmbeddingParity({
                vectors,
                batchedDramaVec: batchRows[0],
                batchedBrandVec: batchRows[1],
                dtype: cand.dtype,
              });
            })(),
            30000,
            'EmbeddingGemma WebGPU accuracy check'
          ).then((res) => {
            if (!res) {
              throw new Error('Cancelled during WebGPU text accuracy check');
            }
            return res;
          });
        } catch (err) {
          await disposeCandidate();
          if (isCancelled?.()) return null;
          throw err;
        }

        if (isCancelled?.()) {
          await disposeCandidate();
          return null;
        }

        if (!parity.ok) {
          await disposeCandidate();
          onDiagnostic?.(
            'warn',
            'model_text_webgpu_parity_failed',
            'WebGPU text embeddings failed accuracy verification; falling back to CPU (WASM)',
            {
              device: cand.device,
              dtype: cand.dtype,
              maxDrift: Number(parity.maxDrift.toFixed(4)),
              paddedSelfSim: Number(parity.paddedSelfSim.toFixed(4)),
              minPositive: Number(parity.minPositive.toFixed(4)),
              maxNegative: Number(parity.maxNegative.toFixed(4)),
              reason: parity.reason,
            }
          );
          throw new Error(
            `WebGPU text accuracy check failed (${parity.reason}, maxDrift=${parity.maxDrift.toFixed(3)})`
          );
        }
      } else {
        let warmupOut: Record<string, unknown>;
        try {
          warmupOut = (await withTimeout(
            (candidateModel as unknown as (inp: unknown) => Promise<Record<string, unknown>>)(
              dummyTextInputs
            ),
            45000,
            `EmbeddingGemma warmup (${cand.device})`
          )) as Record<string, unknown>;
        } catch (err) {
          await (candidateModel as unknown as { dispose?: () => Promise<void> }).dispose?.();
          if (isCancelled?.()) return null;
          throw err;
        }
        if (isCancelled?.()) {
          await (candidateModel as unknown as { dispose?: () => Promise<void> }).dispose?.();
          return null;
        }
        const warmupTensor = pickEmbeddingTensor(warmupOut);
        const warmupRows = warmupTensor ? extractRowsFromTensor(warmupTensor) : [];
        if (!isValidUnitEmbedding(warmupRows[0])) {
          await (candidateModel as unknown as { dispose?: () => Promise<void> }).dispose?.();
          throw new Error('Text warmup returned invalid or empty embedding');
        }
      }
      return candidateModel;
    };

    for (const cand of textCandidates) {
      try {
        const candidateModel = await tryLoadTextCandidate(cand);
        if (!candidateModel) {
          return { engine: null, status: baseStatus };
        }
        textModel = candidateModel;
        activeTextBackend = cand.device;
        break;
      } catch (tErr) {
        const msg = tErr instanceof Error ? tErr.message : String(tErr);
        if (cand.device === 'wasm' && isPoisonedWebGpuSessionError(webgpuSessionCreateError, msg)) {
          poisonedWasmInit = true;
          textErrors.push(`${cand.device}/${cand.dtype}: ${msg}`);
          onDiagnostic?.(
            'warn',
            'model_webgpu_session_poisoned',
            'WebGPU session initialization failed and poisoned the ONNX worker runtime; respawning a fresh CPU (WASM) worker',
            {
              packId,
              webgpuError: webgpuSessionCreateError,
              wasmError: msg,
            }
          );
          console.info(
            `[ytai-loader] WebGPU session init poisoned ORT runtime; switching to a fresh CPU (WASM) worker:`,
            tErr
          );
          break;
        }
        if (cand.device === 'wasm' && activeWasmThreads > 1) {
          onDiagnostic?.(
            'warn',
            'model_wasm_threads_fallback',
            `Multi-threaded WASM (${activeWasmThreads}T) failed; retrying single-threaded WASM`,
            { threads: activeWasmThreads, error: msg }
          );
          activeWasmThreads = 1;
          if (env.backends?.onnx?.wasm) {
            env.backends.onnx.wasm.numThreads = 1;
          }
          try {
            const fallbackModel = await tryLoadTextCandidate(cand);
            if (!fallbackModel) {
              return { engine: null, status: baseStatus };
            }
            textModel = fallbackModel;
            activeTextBackend = cand.device;
            break;
          } catch (fallbackErr) {
            const fbMsg = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
            textErrors.push(`${cand.device}/${cand.dtype}/1T: ${fbMsg}`);
            onDiagnostic?.('warn', 'model_text_candidate_failed', `Text model candidate failed on ${cand.device}/${cand.dtype}`, {
              device: cand.device,
              dtype: cand.dtype,
              error: fbMsg,
            });
            console.info(`[ytai-loader] EmbeddingGemma fallback failed on ${cand.device} (${cand.dtype}):`, fallbackErr);
            continue;
          }
        }
        textErrors.push(`${cand.device}/${cand.dtype}: ${msg}`);
        onDiagnostic?.('warn', 'model_text_candidate_failed', `Text model candidate failed on ${cand.device}/${cand.dtype}`, {
          device: cand.device,
          dtype: cand.dtype,
          error: msg,
        });
        console.info(`[ytai-loader] EmbeddingGemma candidate skipped on ${cand.device} (${cand.dtype}):`, tErr);
      }
    }

    if (!textModel && poisonedWasmInit) {
      return {
        engine: null,
        status: {
          ...baseStatus,
          state: 'loading',
          activeBackend: 'keyword-only',
          textBackend: 'keyword-only',
          visionReady: false,
          downloadProgress: 10,
          downloadFile: 'Switching to CPU (WASM) fallback...',
          loadPhase: 'initializing_text',
        },
        retryInFreshWasmWorker: true,
      };
    }

    if (!textModel) {
      throw new Error(
        `Text encoder could not initialize (${textErrors.join('; ') || 'unknown error'}).`
      );
    }

    if (isCancelled?.()) {
      await disposePartialResources();
      return { engine: null, status: baseStatus };
    }

    let textOpQueue: Promise<void> = Promise.resolve();
    const runTextSerialized = <T>(fn: () => Promise<T>): Promise<T> => {
      const next = textOpQueue.then(fn);
      textOpQueue = next.then(
        () => undefined,
        () => undefined
      );
      return next;
    };

    const yieldToEventLoop = (): Promise<void> =>
      new Promise<void>((resolve) => setTimeout(resolve, 0));

    const encodeTextInternal = (
      texts: string[],
      mode: TextEncodeMode = 'document',
      opts?: {
        perChunkTimeoutMs?: number;
        onChunkProgress?: (done: number, total: number) => void;
        checkCancelled?: () => boolean;
      }
    ): Promise<Float32Array[]> => {
      if (texts.length === 0) return Promise.resolve([]);
      return runTextSerialized(async () => {
        if (textDisposed || !textModel || opts?.checkCancelled?.()) return [];
        const maxChunk =
          activeTextBackend === 'wasm'
            ? mode === 'passage'
              ? 2
              : mode === 'query'
                ? 8
                : 4
            : 12;
        const maxLength = mode === 'query' ? 64 : mode === 'passage' ? 128 : 96;
        const chunkTimeoutMs = opts?.perChunkTimeoutMs ?? 25000;
        const runSingleBatch = async (batch: string[]): Promise<Float32Array[]> => {
          if (textDisposed || !textModel || opts?.checkCancelled?.()) return [];
          const formatted = batch.map((t) => formatGemmaText(t, mode));
          const inputs = textTokenizer(formatted, {
            padding: true,
            truncation: true,
            max_length: maxLength,
          });
          const out = (await withTimeout(
            (textModel as unknown as (inp: unknown) => Promise<Record<string, unknown>>)(inputs),
            chunkTimeoutMs,
            'EmbeddingGemma text inference'
          )) as Record<string, unknown>;
          const tensor = pickEmbeddingTensor(out);
          return tensor ? extractRowsFromTensor(tensor) : [];
        };

        if (texts.length <= maxChunk) {
          const rows = await runSingleBatch(texts);
          opts?.onChunkProgress?.(1, 1);
          return rows;
        }

        const indexChunks = buildLengthSortedChunks(texts, maxChunk);
        const results = new Array<Float32Array>(texts.length);
        for (let c = 0; c < indexChunks.length; c++) {
          if (textDisposed || !textModel || opts?.checkCancelled?.()) return [];
          const chunkIndices = indexChunks[c];
          const rows = await runSingleBatch(chunkIndices.map((idx) => texts[idx]));
          for (let j = 0; j < chunkIndices.length; j++) {
            results[chunkIndices[j]] = rows[j] ?? new Float32Array(0);
          }
          opts?.onChunkProgress?.(c + 1, indexChunks.length);
          if (c + 1 < indexChunks.length) {
            await yieldToEventLoop();
          }
        }
        return results.map((r) => r ?? new Float32Array(0));
      });
    };

    const encodeText = (
      texts: string[],
      mode: TextEncodeMode = 'document'
    ): Promise<Float32Array[]> => encodeTextInternal(texts, mode);

    // Warmup + restore/encode UI noise anchors in 'document' space and topic/geo/code/visual anchors in 'query' space
    const anchorStageBasePct = pack.visionRepoId ? 35 : 90;
    const anchorStageSpanPct = pack.visionRepoId ? 3 : 8;
    emitStage(
      'loading',
      anchorStageBasePct,
      `Step 1/${totalSteps}: Preparing text semantic anchors...`,
      activeTextBackend,
      'initializing_text'
    );
    const hasVisionStageInPack = Boolean(pack.visionRepoId);
    const queryAnchorBatch = hasVisionStageInPack
      ? [
          ...TEXT_TOPIC_ANCHOR_PROMPTS,
          ...TEXT_GEO_ANCHOR_PROMPTS,
          ...TEXT_CODE_ANCHOR_PROMPTS,
          ...VISUAL_COMPETING_DOMAIN_LABELS,
          ...VISUAL_GEO_DOMAIN_LABELS,
          ...VISUALIZABILITY_VISUAL_PROMPTS,
          ...VISUALIZABILITY_NON_VISUAL_PROMPTS,
        ]
      : [
          ...TEXT_TOPIC_ANCHOR_PROMPTS,
          ...TEXT_GEO_ANCHOR_PROMPTS,
          ...TEXT_CODE_ANCHOR_PROMPTS,
          ...VISUALIZABILITY_VISUAL_PROMPTS,
          ...VISUALIZABILITY_NON_VISUAL_PROMPTS,
        ];
    const { unique: uniqueQueryPrompts, indices: queryIndices } =
      deduplicatePrompts(queryAnchorBatch);
    const textAnchorPromptHash = computeAnchorBankHash([
      ...TEXT_NOISE_ANCHOR_PROMPTS,
      '---',
      ...uniqueQueryPrompts,
    ]);
    const textAnchorCacheKey = `text:${pack.textRepoId}:${pack.textDtype}:${activeTextBackend}:${textAnchorPromptHash}`;

    let textAnchorVectors: Float32Array[] = [];
    let uniqueQueryVecs: Float32Array[] = [];
    let textAnchorsFromCache = false;
    try {
      const cachedTextAnchors = await getModelAnchors(textAnchorCacheKey);
      const expectedTotal = TEXT_NOISE_ANCHOR_PROMPTS.length + uniqueQueryPrompts.length;
      if (
        cachedTextAnchors &&
        cachedTextAnchors.vectors.length === expectedTotal &&
        cachedTextAnchors.vectors.every((v) => isValidUnitEmbedding(v))
      ) {
        textAnchorVectors = cachedTextAnchors.vectors.slice(0, TEXT_NOISE_ANCHOR_PROMPTS.length);
        uniqueQueryVecs = cachedTextAnchors.vectors.slice(TEXT_NOISE_ANCHOR_PROMPTS.length);
        textAnchorsFromCache = true;
      }
    } catch {
      // Fall back cleanly to fresh encoding
    }

    if (!textAnchorsFromCache) {
      const perChunkTimeoutMs = activeTextBackend === 'wasm' ? 45_000 : 30_000;
      const estimatedQueryChunks = Math.max(
        1,
        Math.ceil(uniqueQueryPrompts.length / (activeTextBackend === 'wasm' ? 8 : 12))
      );
      const totalAnchorChunks = 1 + estimatedQueryChunks;

      const encodedPair = await withTimeout(
        (async () => {
          const noiseVecs = await encodeTextInternal(TEXT_NOISE_ANCHOR_PROMPTS, 'document', {
            perChunkTimeoutMs,
            checkCancelled: () => Boolean(isCancelled?.()),
            onChunkProgress: () => {
              emitStage(
                'loading',
                anchorStageBasePct + anchorStageSpanPct * (1 / totalAnchorChunks),
                `Step 1/${totalSteps}: Preparing text semantic anchors (1/${totalAnchorChunks})...`,
                activeTextBackend,
                'initializing_text'
              );
            },
          });
          if (isCancelled?.() || textDisposed) {
            return null;
          }
          const qVecs = await encodeTextInternal(uniqueQueryPrompts, 'query', {
            perChunkTimeoutMs,
            checkCancelled: () => Boolean(isCancelled?.()),
            onChunkProgress: (done, total) => {
              const overallDone = 1 + done;
              const overallTotal = 1 + total;
              emitStage(
                'loading',
                anchorStageBasePct + anchorStageSpanPct * (overallDone / overallTotal),
                `Step 1/${totalSteps}: Preparing text semantic anchors (${overallDone}/${overallTotal})...`,
                activeTextBackend,
                'initializing_text'
              );
            },
          });
          if (isCancelled?.() || textDisposed) {
            return null;
          }
          return { noiseVecs, qVecs };
        })(),
        300_000,
        'EmbeddingGemma anchor warmup'
      );

      if (!encodedPair || isCancelled?.()) {
        await disposePartialResources();
        return { engine: null, status: baseStatus };
      }

      textAnchorVectors = encodedPair.noiseVecs;
      uniqueQueryVecs = encodedPair.qVecs;
      if (
        textAnchorVectors.length !== TEXT_NOISE_ANCHOR_PROMPTS.length ||
        uniqueQueryVecs.length !== uniqueQueryPrompts.length ||
        !textAnchorVectors.every((v) => isValidUnitEmbedding(v)) ||
        !uniqueQueryVecs.every((v) => isValidUnitEmbedding(v))
      ) {
        throw new Error('Text encoder warmup returned invalid or empty anchor embedding');
      }

      try {
        await putModelAnchors({
          cacheKey: textAnchorCacheKey,
          modelId: `${pack.id}:${pack.cacheVersion}:${activeTextBackend}`,
          vectors: [...textAnchorVectors, ...uniqueQueryVecs],
          updatedAt: Date.now(),
        });
      } catch {
        // Non-fatal if IndexedDB write fails
      }
    }

    const queryAnchorVecs = queryIndices.map((idx) => uniqueQueryVecs[idx] ?? new Float32Array(0));
    if (
      textAnchorVectors.length !== TEXT_NOISE_ANCHOR_PROMPTS.length ||
      queryAnchorVecs.length !== queryAnchorBatch.length ||
      queryAnchorVecs[0]?.length === 0
    ) {
      throw new Error('Text encoder warmup returned empty embedding');
    }
    const topicEnd = TEXT_TOPIC_ANCHOR_PROMPTS.length;
    const geoEnd = topicEnd + TEXT_GEO_ANCHOR_PROMPTS.length;
    const codeEnd = geoEnd + TEXT_CODE_ANCHOR_PROMPTS.length;
    const visDomEnd = hasVisionStageInPack ? codeEnd + VISUAL_COMPETING_DOMAIN_LABELS.length : codeEnd;
    const visGeoEnd = hasVisionStageInPack ? visDomEnd + VISUAL_GEO_DOMAIN_LABELS.length : visDomEnd;
    const visVisEnd = visGeoEnd + VISUALIZABILITY_VISUAL_PROMPTS.length;
    const visNonVisEnd = visVisEnd + VISUALIZABILITY_NON_VISUAL_PROMPTS.length;

    const textTopicAnchorVectors = queryAnchorVecs.slice(0, topicEnd);
    const textReferenceVectors = queryAnchorVecs.slice(0, geoEnd);
    const textCentroidVector: Float32Array | undefined = undefined;
    const textGeoAnchorVectors = queryAnchorVecs.slice(topicEnd, geoEnd);
    const textCodeAnchorVectors = queryAnchorVecs.slice(geoEnd, codeEnd);
    const visualDomainTextVectors = hasVisionStageInPack
      ? queryAnchorVecs.slice(codeEnd, visDomEnd)
      : undefined;
    const visualGeoTextVectors = hasVisionStageInPack
      ? queryAnchorVecs.slice(visDomEnd, visGeoEnd)
      : undefined;
    const minilmVisBank = buildCenteredAnchorBank(
      queryAnchorVecs.slice(visGeoEnd, visVisEnd),
      queryAnchorVecs.slice(visVisEnd, visNonVisEnd)
    );
    const visualizabilityAnchors: VisualizabilityAnchors = {
      minilmVisual: minilmVisBank.visual,
      minilmNonVisual: minilmVisBank.nonVisual,
      minilmCentroid: minilmVisBank.centroid,
    };
    const visualizabilityCache = new Map<string, KeywordVisualizabilityItem>();
    let encodeClipTextForVisualizability: ((texts: string[]) => Promise<Float32Array[]>) | null =
      null;

    const classifyKeywordsVisual = async (
      keywords: string[],
      precomputedTextVecs?: Float32Array[]
    ): Promise<KeywordVisualizabilityItem[]> => {
      if (keywords.length === 0) return [];
      const results = new Array<KeywordVisualizabilityItem>(keywords.length);
      const uncachedIndices: number[] = [];
      const uncachedKeywords: string[] = [];
      const uncachedNeedText: number[] = [];

      for (let i = 0; i < keywords.length; i++) {
        const trimmed = keywords[i].trim();
        if (!trimmed) {
          results[i] = { keyword: '', visual: false, score: 0 };
          continue;
        }
        const key = trimmed.toLocaleLowerCase();
        const cached = visualizabilityCache.get(key);
        if (cached) {
          results[i] = { ...cached, keyword: trimmed };
          continue;
        }
        uncachedIndices.push(i);
        uncachedKeywords.push(trimmed);
        if (!precomputedTextVecs || !precomputedTextVecs[i] || precomputedTextVecs[i].length === 0) {
          uncachedNeedText.push(uncachedKeywords.length - 1);
        }
      }

      if (uncachedKeywords.length === 0) return results;

      try {
        const textVecs = new Array<Float32Array | undefined>(uncachedKeywords.length);
        for (let u = 0; u < uncachedKeywords.length; u++) {
          const origIdx = uncachedIndices[u];
          if (precomputedTextVecs?.[origIdx] && precomputedTextVecs[origIdx].length > 0) {
            textVecs[u] = precomputedTextVecs[origIdx];
          }
        }
        if (uncachedNeedText.length > 0) {
          const toEncode = uncachedNeedText.map((u) => uncachedKeywords[u]);
          const encoded = await encodeText(toEncode, 'query');
          for (let j = 0; j < uncachedNeedText.length; j++) {
            textVecs[uncachedNeedText[j]] = encoded[j];
          }
        }

        const siglipVecs = new Array<Float32Array | undefined>(uncachedKeywords.length);
        if (encodeClipTextForVisualizability && visualizabilityAnchors.clipVisual) {
          try {
            const encodedSiglip = await encodeClipTextForVisualizability(uncachedKeywords);
            for (let j = 0; j < uncachedKeywords.length; j++) {
              siglipVecs[j] = encodedSiglip[j];
            }
          } catch {
            // Fall back cleanly to EmbeddingGemma-only visualizability
          }
        }

        for (let u = 0; u < uncachedKeywords.length; u++) {
          const kw = uncachedKeywords[u];
          const item = classifyKeywordVisualFromEmbeddings(
            kw,
            textVecs[u],
            siglipVecs[u],
            visualizabilityAnchors
          );
          if (visualizabilityCache.size >= MAX_PREENCODED_VISUAL_PROMPTS) {
            const oldest = visualizabilityCache.keys().next().value;
            if (oldest) visualizabilityCache.delete(oldest);
          }
          visualizabilityCache.set(kw.toLocaleLowerCase(), item);
          results[uncachedIndices[u]] = item;
        }
      } catch {
        for (let u = 0; u < uncachedKeywords.length; u++) {
          results[uncachedIndices[u]] = fallbackClassifyKeywordVisual(uncachedKeywords[u]);
        }
      }

      return results;
    };
    onDiagnostic?.('info', 'model_text_ready', `Text encoder (${pack.textRepoId}) warmed up`, {
      repo: pack.textRepoId,
      dtype: pack.textDtype,
      device: activeTextBackend,
      embeddingDim: queryAnchorVecs[0].length,
      anchorCount: TEXT_NOISE_ANCHOR_PROMPTS.length + queryAnchorBatch.length,
      uniqueAnchorCount: TEXT_NOISE_ANCHOR_PROMPTS.length + uniqueQueryPrompts.length,
      anchorsFromCache: textAnchorsFromCache,
      elapsedMs: Math.round(performance.now() - initStartedAt),
    });

    let activeBackend: ActiveBackend = activeTextBackend;
    let visionWarning: string | undefined;
    let disposeVision: (() => Promise<void>) | undefined;

    const engine: LoadedEngine = {
      pack,
      cacheModelId: `${pack.id}:${pack.cacheVersion}:${activeTextBackend}`,
      backend: activeBackend,
      textBackend: activeTextBackend,
      wasmThreads: activeWasmThreads,
      encodeText,
      textAnchorVectors,
      textTopicAnchorVectors,
      textReferenceVectors,
      textCentroidVector,
      textGeoAnchorVectors,
      textCodeAnchorVectors,
      visualDomainTextVectors,
      visualGeoTextVectors,
      visualizabilityAnchors,
      classifyKeywordsVisual,
      dispose: async () => {
        const disposeText = runTextSerialized(async () => {
          textDisposed = true;
          const dispText = textModel as unknown as { dispose?: () => Promise<void> };
          textModel = null;
          await dispText?.dispose?.();
        });
        await Promise.all([disposeText, disposeVision?.()]);
      },
    };
    createdEngine = engine;

    // Immediately make text semantic search live so YouTube tabs start matching in seconds!
    onTextEngineReady?.(engine);

    if (!pack.visionRepoId) {
      if (deferReadyStatus) {
        emitStage('loading', 98, 'Finalizing topic rules...', activeTextBackend, 'warming_up');
      }
      const readyStatus: ModelStatus = {
        ...baseStatus,
        state: 'ready',
        activeBackend: activeTextBackend,
        textBackend: activeTextBackend,
        wasmThreads: activeWasmThreads,
        visionReady: false,
        downloadProgress: 100,
        loadPhase: undefined,
        downloadDetails: undefined,
      };
      if (!deferReadyStatus) onStatus(readyStatus);
      return { engine, status: readyStatus };
    }

    // -------------------------------------------------------------------------
    // STEP 2 & 3: Load SigLIP 2 Base-16-224 encoders (q8 text 270 MB + q4/fp16 vision)
    // -------------------------------------------------------------------------
    const visionRepo = pack.visionRepoId;
    const visionTextDtype = pack.visionTextDtype ?? 'q8';

    try {
      emitStage(
        isCached ? 'loading' : 'downloading',
        38,
        'Step 2/3: Multilingual visual AI (SigLIP 2)',
        activeTextBackend,
        'initializing_vision'
      );

      const siglipTokenizer = (await AutoTokenizer.from_pretrained(visionRepo, {
        ...maybeProgress(
          'Step 2/3: SigLIP 2 tokenizer',
          38,
          4,
          activeTextBackend,
          'initializing_vision'
        ),
      })) as PreTrainedTokenizer;

      siglipTextModel = (await SiglipTextModel.from_pretrained(
        visionRepo,
        {
          device: 'wasm',
          dtype: visionTextDtype as never,
          session_options: onnxSessionOptions,
          ...maybeProgress(
            'Step 2/3: Visual prompts AI',
            42,
            24,
            'wasm',
            'initializing_vision'
          ),
        }
      )) as PreTrainedModel;

      if (isCancelled?.()) {
        await disposePartialResources();
        return { engine: null, status: baseStatus };
      }

      const runSiglipTextPrompts = async (
        prompts: string[],
        opts?: {
          perChunkTimeoutMs?: number;
          onChunkProgress?: (done: number, total: number) => void;
          checkCancelled?: () => boolean;
        }
      ): Promise<Float32Array[]> => {
        if (prompts.length === 0 || !siglipTextModel || opts?.checkCancelled?.()) return [];
        const chunkTimeoutMs = opts?.perChunkTimeoutMs ?? 30000;
        const runSlice = async (slice: string[]): Promise<Float32Array[]> => {
          if (!siglipTextModel || opts?.checkCancelled?.()) return [];
          const inputs = siglipTokenizer(
            slice.map((p) => p.trim().toLowerCase()),
            {
              padding: 'max_length',
              truncation: true,
              max_length: 64,
            }
          );
          const out = (await withTimeout(
            (siglipTextModel as unknown as (inp: unknown) => Promise<Record<string, unknown>>)(
              inputs
            ),
            chunkTimeoutMs,
            'SigLIP 2 text inference'
          )) as Record<string, unknown>;
          const tensor = pickEmbeddingTensor(out);
          return tensor ? extractRowsFromTensor(tensor) : [];
        };

        const MAX_SIGLIP_PROMPTS = 8;
        if (prompts.length <= MAX_SIGLIP_PROMPTS) {
          const rows = await runSlice(prompts);
          opts?.onChunkProgress?.(1, 1);
          return rows;
        }
        const results: Float32Array[] = [];
        const totalChunks = Math.ceil(prompts.length / MAX_SIGLIP_PROMPTS);
        for (let offset = 0, c = 0; offset < prompts.length; offset += MAX_SIGLIP_PROMPTS, c++) {
          if (!siglipTextModel || opts?.checkCancelled?.()) return [];
          const rows = await runSlice(prompts.slice(offset, offset + MAX_SIGLIP_PROMPTS));
          results.push(...rows);
          opts?.onChunkProgress?.(c + 1, totalChunks);
          if (offset + MAX_SIGLIP_PROMPTS < prompts.length) {
            await yieldToEventLoop();
          }
        }
        return results;
      };

      const encodeEnsembledSiglipLabels = async (
        labels: string[],
        opts?: {
          perChunkTimeoutMs?: number;
          onChunkProgress?: (done: number, total: number) => void;
          checkCancelled?: () => boolean;
        }
      ): Promise<Float32Array[]> => {
        if (labels.length === 0 || !siglipTextModel || opts?.checkCancelled?.()) return [];
        const out: Float32Array[] = [];
        const CHUNK = 8;
        const totalChunks = Math.ceil(labels.length / CHUNK);
        for (let i = 0, c = 0; i < labels.length; i += CHUNK, c++) {
          if (!siglipTextModel || opts?.checkCancelled?.()) return [];
          const slice = labels.slice(i, i + CHUNK);
          const ensembledPrompts = buildSymmetricSiglipPrompts(slice);
          const rawVecs = await runSiglipTextPrompts(ensembledPrompts, {
            perChunkTimeoutMs: opts?.perChunkTimeoutMs,
            checkCancelled: opts?.checkCancelled,
          });
          if (rawVecs.length === 0 && opts?.checkCancelled?.()) return [];
          out.push(
            ...combineEnsembledSiglipVectors(
              rawVecs,
              slice.length,
              SIGLIP2_PROMPT_TEMPLATES.length
            )
          );
          opts?.onChunkProgress?.(c + 1, totalChunks);
          if (i + CHUNK < labels.length) {
            await yieldToEventLoop();
          }
        }
        return out;
      };

      const uniqueInitKeywords = [
        ...new Set(
          initialVisualKeywords
            .map((k) => k.trim().toLowerCase())
            .filter((k) => Boolean(k) && isClipCompatibleKeyword(k))
        ),
      ];
      const staticSiglipLabels = [
        ...VISUAL_COMPETING_DOMAIN_LABELS,
        ...VISUAL_GEO_DOMAIN_LABELS,
      ];
      const staticSiglipVisPrompts = [
        ...VISUALIZABILITY_VISUAL_PROMPTS,
        ...VISUALIZABILITY_NON_VISUAL_PROMPTS,
      ];
      const domCount = VISUAL_COMPETING_DOMAIN_LABELS.length;
      const geoCount = VISUAL_GEO_DOMAIN_LABELS.length;
      const visProtoCount = VISUALIZABILITY_VISUAL_PROMPTS.length;
      const expectedStaticSiglipCount = domCount + geoCount + staticSiglipVisPrompts.length;
      const siglipStaticPromptHash = computeAnchorBankHash([
        ...VISUAL_COMPETING_DOMAIN_LABELS,
        '---',
        ...VISUAL_GEO_DOMAIN_LABELS,
        '---',
        ...VISUALIZABILITY_VISUAL_PROMPTS,
        '---',
        ...VISUALIZABILITY_NON_VISUAL_PROMPTS,
      ]);
      const siglipAnchorCacheKey = `siglip:${visionRepo}:${visionTextDtype}:wasm:${siglipStaticPromptHash}`;

      let visualDomainAnchorVectors: Float32Array[] = [];
      let visualGeoAnchorVectors: Float32Array[] = [];
      let siglipAnchorsFromCache = false;
      let cachedVisProtoNormed: Float32Array[] | null = null;

      try {
        const cachedSiglipAnchors = await getModelAnchors(siglipAnchorCacheKey);
        if (
          cachedSiglipAnchors &&
          cachedSiglipAnchors.vectors.length === expectedStaticSiglipCount &&
          cachedSiglipAnchors.vectors.every((v) => isValidUnitEmbedding(v))
        ) {
          visualDomainAnchorVectors = cachedSiglipAnchors.vectors.slice(0, domCount);
          visualGeoAnchorVectors = cachedSiglipAnchors.vectors.slice(domCount, domCount + geoCount);
          cachedVisProtoNormed = cachedSiglipAnchors.vectors.slice(domCount + geoCount);
          siglipAnchorsFromCache = true;
        }
      } catch {
        // Fall back cleanly to fresh encoding
      }

      emitStage(
        'loading',
        67,
        'Step 2/3: Encoding visual domains & topics...',
        'wasm',
        'initializing_vision'
      );

      if (!siglipAnchorsFromCache) {
        const staticDomainGeoVecs = await withTimeout(
          encodeEnsembledSiglipLabels(staticSiglipLabels, {
            perChunkTimeoutMs: 45_000,
            checkCancelled: () => Boolean(isCancelled?.()),
            onChunkProgress: (done, total) => {
              emitStage(
                'loading',
                67 + 2 * (done / total),
                `Step 2/3: Preparing visual anchors (${done}/${total})...`,
                'wasm',
                'initializing_vision'
              );
            },
          }),
          300_000,
          'SigLIP 2 static anchor warmup'
        );
        if (isCancelled?.()) {
          await disposePartialResources();
          return { engine: null, status: baseStatus };
        }
        if (
          staticDomainGeoVecs.length !== domCount + geoCount ||
          !staticDomainGeoVecs.every((v) => isValidUnitEmbedding(v))
        ) {
          await (siglipTextModel as unknown as { dispose?: () => Promise<void> }).dispose?.();
          siglipTextModel = null;
          throw new Error('SigLIP 2 prompt warmup returned empty embedding');
        }
        visualDomainAnchorVectors = staticDomainGeoVecs.slice(0, domCount);
        visualGeoAnchorVectors = staticDomainGeoVecs.slice(domCount, domCount + geoCount);

        try {
          const siglipVisProtoRaw = await withTimeout(
            runSiglipTextPrompts(staticSiglipVisPrompts, {
              perChunkTimeoutMs: 45_000,
              checkCancelled: () => Boolean(isCancelled?.()),
            }),
            180_000,
            'SigLIP 2 visualizability anchors'
          );
          if (isCancelled?.()) {
            await disposePartialResources();
            return { engine: null, status: baseStatus };
          }
          if (
            siglipVisProtoRaw.length === staticSiglipVisPrompts.length &&
            siglipVisProtoRaw[0]?.length > 0
          ) {
            cachedVisProtoNormed = siglipVisProtoRaw.map((v) => l2Normalize(v));
            try {
              await putModelAnchors({
                cacheKey: siglipAnchorCacheKey,
                modelId: `${visionRepo}:${visionTextDtype}:wasm`,
                vectors: [
                  ...visualDomainAnchorVectors,
                  ...visualGeoAnchorVectors,
                  ...cachedVisProtoNormed,
                ],
                updatedAt: Date.now(),
              });
            } catch {
              // Non-fatal if IndexedDB write fails
            }
          }
        } catch (visProtoErr) {
          if (isCancelled?.()) {
            await disposePartialResources();
            return { engine: null, status: baseStatus };
          }
          onDiagnostic?.(
            'warn',
            'model_visualizability_anchors_skipped',
            'SigLIP 2 visualizability anchors skipped; using EmbeddingGemma visualizability anchors',
            {
              error: visProtoErr instanceof Error ? visProtoErr : String(visProtoErr),
            }
          );
          console.info('[ytai-loader] SigLIP 2 visualizability anchors skipped:', visProtoErr);
        }
      }

      if (cachedVisProtoNormed && cachedVisProtoNormed.length === staticSiglipVisPrompts.length) {
        const siglipVisBank = buildCenteredAnchorBank(
          cachedVisProtoNormed.slice(0, visProtoCount),
          cachedVisProtoNormed.slice(visProtoCount)
        );
        visualizabilityAnchors.clipVisual = siglipVisBank.visual;
        visualizabilityAnchors.clipNonVisual = siglipVisBank.nonVisual;
        visualizabilityAnchors.clipCentroid = siglipVisBank.centroid;
        visualizabilityCache.clear();
      }

      const preEncodedVisualPrompts = new Map<string, Float32Array>();
      if (uniqueInitKeywords.length > 0) {
        const kwVecs = await withTimeout(
          encodeEnsembledSiglipLabels(uniqueInitKeywords, {
            perChunkTimeoutMs: 45_000,
            checkCancelled: () => Boolean(isCancelled?.()),
          }),
          180_000,
          'SigLIP 2 user keyword warmup'
        );
        if (isCancelled?.()) {
          await disposePartialResources();
          return { engine: null, status: baseStatus };
        }
        for (let i = 0; i < uniqueInitKeywords.length; i++) {
          const vec = kwVecs[i];
          if (vec && vec.length > 0) {
            preEncodedVisualPrompts.set(uniqueInitKeywords[i], vec);
          }
        }
      }

      onDiagnostic?.('info', 'model_vision_text_ready', `SigLIP 2 text encoder ready`, {
        repo: visionRepo,
        dtype: visionTextDtype,
        embeddingDim: visualDomainAnchorVectors[0]?.length ?? 0,
        domainCount: domCount,
        geoDomainCount: geoCount,
        anchorsFromCache: siglipAnchorsFromCache,
        preEncodedKeywords: preEncodedVisualPrompts.size,
        elapsedMs: Math.round(performance.now() - initStartedAt),
      });

      if (isCancelled?.()) {
        await disposePartialResources();
        return { engine: null, status: baseStatus };
      }

      emitStage(
        isCached ? 'loading' : 'downloading',
        70,
        'Step 3/3: Thumbnail & video vision AI',
        'wasm',
        'initializing_vision'
      );

      const siglipImageProcessor = (await AutoImageProcessor.from_pretrained(visionRepo, {
        ...maybeProgress(
          'Step 3/3: Image processor',
          70,
          3,
          'wasm',
          'initializing_vision'
        ),
      })) as ImageProcessor;

      const cachedUrls = bundled ? [] : await readCachedModelUrls();
      const visionCandidates = resolveVisionCandidates({
        pack,
        backendPreference,
        webgpuCaps,
        bundled,
        cachedUrls,
        downloadIfMissing,
      });

      const dummyWarmupImg = new RawImage(new Uint8ClampedArray(16 * 16 * 4), 16, 16, 4);
      const dummyInputs = await siglipImageProcessor(dummyWarmupImg);

      const visionErrors: string[] = [];
      for (const cand of visionCandidates) {
        try {
          const candidateModel = (await SiglipVisionModel.from_pretrained(visionRepo, {
            device: cand.device,
            dtype: cand.dtype as never,
            session_options: onnxSessionOptions,
            ...maybeProgress(
              `Step 3/3: Vision AI (${cand.device.toUpperCase()})`,
              73,
              23,
              cand.device,
              'initializing_vision'
            ),
          })) as PreTrainedModel;

          emitStage(
            'loading',
            96,
            `Step 3/3: Warming up Vision AI (${cand.device.toUpperCase()})...`,
            cand.device,
            'initializing_vision'
          );
          const warmupOut = (await withTimeout(
            (candidateModel as unknown as (inp: unknown) => Promise<Record<string, unknown>>)(
              dummyInputs
            ),
            30000,
            `SigLIP 2 vision warmup (${cand.device})`
          )) as Record<string, unknown>;
          const visionWarmupTensor = pickEmbeddingTensor(warmupOut);
          const visionWarmupRows = visionWarmupTensor ? extractRowsFromTensor(visionWarmupTensor) : [];
          if (!isValidUnitEmbedding(visionWarmupRows[0])) {
            await (candidateModel as unknown as { dispose?: () => Promise<void> }).dispose?.();
            throw new Error('Vision warmup returned invalid or empty embedding');
          }

          siglipVisionModel = candidateModel;
          activeBackend = cand.device;
          onDiagnostic?.('info', 'model_vision_ready', `SigLIP 2 vision encoder ready on ${cand.device} (${cand.dtype})`, {
            repo: visionRepo,
            device: cand.device,
            dtype: cand.dtype,
            elapsedMs: Math.round(performance.now() - initStartedAt),
          });
          break;
        } catch (vErr) {
          const msg = vErr instanceof Error ? vErr.message : String(vErr);
          visionErrors.push(`${cand.device}/${cand.dtype}: ${msg}`);
          onDiagnostic?.('warn', 'model_vision_candidate_failed', `SigLIP 2 vision candidate failed on ${cand.device}/${cand.dtype}`, {
            device: cand.device,
            dtype: cand.dtype,
            error: msg,
          });
          console.info(`[ytai-loader] SigLIP 2 vision candidate skipped on ${cand.device} (${cand.dtype}):`, vErr);
        }
      }

      if (!siglipVisionModel) {
        await (siglipTextModel as unknown as { dispose?: () => Promise<void> }).dispose?.();
        siglipTextModel = null;
        throw new Error(
          `Vision encoder could not initialize (${visionErrors.join('; ') || 'unknown error'}).`
        );
      }

      if (isCancelled?.()) {
        await disposePartialResources();
        return { engine: null, status: baseStatus };
      }

      let visionOpQueue: Promise<void> = Promise.resolve();
      const runSerialized = <T>(fn: () => Promise<T>): Promise<T> => {
        const next = visionOpQueue.then(fn);
        visionOpQueue = next.then(
          () => undefined,
          () => undefined
        );
        return next;
      };

      engine.backend = activeBackend;
      engine.visualDomainAnchorVectors = visualDomainAnchorVectors;
      engine.visualGeoAnchorVectors = visualGeoAnchorVectors;
      engine.preEncodedVisualPrompts = preEncodedVisualPrompts;
      encodeClipTextForVisualizability = (texts: string[]) =>
        runSerialized(async () => {
          const raw = await withTimeout(
            runSiglipTextPrompts(texts),
            15000,
            'SigLIP 2 visualizability keyword encode'
          );
          return raw.map((v) => l2Normalize(v));
        });
      visualizabilityCache.clear();
      engine.encodeVisualPrompts = (keywords: string[]) => {
        if (keywords.length === 0) return Promise.resolve([]);
        return runSerialized(async () => {
          const normalized = keywords.map((k) => k.trim().toLowerCase());
          const missing: string[] = [];
          const missingSet = new Set<string>();
          for (const kw of normalized) {
            if (!kw || !isClipCompatibleKeyword(kw)) continue;
            if (!preEncodedVisualPrompts.has(kw) && !missingSet.has(kw)) {
              missingSet.add(kw);
              missing.push(kw);
            }
          }
          if (missing.length > 0) {
            const encoded = await withTimeout(
              encodeEnsembledSiglipLabels(missing),
              60000,
              'SigLIP 2 visual prompt encoding'
            );
            for (let i = 0; i < missing.length; i++) {
              const vec = encoded[i];
              if (vec && vec.length > 0) {
                if (preEncodedVisualPrompts.size >= MAX_PREENCODED_VISUAL_PROMPTS) {
                  const oldest = preEncodedVisualPrompts.keys().next().value;
                  if (oldest) preEncodedVisualPrompts.delete(oldest);
                }
                preEncodedVisualPrompts.set(missing[i], vec);
              }
            }
          }
          return normalized.map((kw) => {
            if (!kw || !isClipCompatibleKeyword(kw)) return new Float32Array(0);
            return preEncodedVisualPrompts.get(kw) ?? new Float32Array(0);
          });
        });
      };
      engine.encodeImages = (blobs: Blob[]) => {
        if (blobs.length === 0) return Promise.resolve([]);
        return runSerialized(async () => {
          if (!siglipVisionModel) return [];
          const model = siglipVisionModel;
          return withTimeout(
            (async () => {
              const images = await Promise.all(blobs.map((b) => RawImage.fromBlob(b)));
              const imageInputs = await siglipImageProcessor(
                images.length === 1 ? images[0] : images
              );
              const out = (await (
                model as unknown as (inp: unknown) => Promise<Record<string, unknown>>
              )(imageInputs)) as Record<string, unknown>;
              const tensor = pickEmbeddingTensor(out);
              return tensor ? extractRowsFromTensor(tensor) : [];
            })(),
            25000,
            'SigLIP 2 batched image encoding'
          );
        });
      };
      engine.encodeImage = async (blob: Blob) => {
        const vecs = await engine.encodeImages!([blob]);
        return vecs[0] ?? new Float32Array(0);
      };
      disposeVision = () =>
        runSerialized(async () => {
          const tasks: Array<Promise<void> | undefined> = [];
          if (siglipTextModel) {
            const dispT = siglipTextModel as unknown as { dispose?: () => Promise<void> };
            siglipTextModel = null;
            tasks.push(dispT.dispose?.());
          }
          if (siglipVisionModel) {
            const dispV = siglipVisionModel as unknown as { dispose?: () => Promise<void> };
            siglipVisionModel = null;
            tasks.push(dispV.dispose?.());
          }
          await Promise.all(tasks);
        });
    } catch (visionErr) {
      if (isCancelled?.()) {
        await disposePartialResources();
        return { engine: null, status: baseStatus };
      }
      visionWarning = visionErr instanceof Error ? visionErr.message : String(visionErr);
      onDiagnostic?.('warn', 'model_vision_skipped', `Vision stage skipped: ${visionWarning}`, {
        packId,
        error: visionErr instanceof Error ? visionErr : visionWarning,
      });
      console.info('[ytai-loader] Vision stage skipped; EmbeddingGemma text AI remains active:', visionErr);
    }

    if (isCancelled?.()) {
      await disposePartialResources();
      return { engine: null, status: baseStatus };
    }

    if (deferReadyStatus) {
      emitStage('loading', 98, 'Finalizing topic rules...', activeBackend, 'warming_up');
    }
    const finalInventory = await inspectCachedModelPacks({ preferWebGpuFp16 });
    const readyStatus: ModelStatus = {
      ...baseStatus,
      state: 'ready',
      activeBackend,
      textBackend: activeTextBackend,
      wasmThreads: activeWasmThreads,
      visionReady: Boolean(engine.encodeImage),
      warning: visionWarning,
      downloadProgress: 100,
      loadPhase: undefined,
      downloadDetails: undefined,
      cachedPacks: finalInventory.cachedPacks,
      cacheFileCount: finalInventory.fileCount,
      cacheTotalBytes: finalInventory.totalBytes,
    };
    onDiagnostic?.('info', 'model_init_ready', `Engine ready (${activeBackend}, vision=${Boolean(engine.encodeImage)})`, {
      packId,
      activeBackend,
      textBackend: activeTextBackend,
      wasmThreads: activeWasmThreads,
      visionReady: Boolean(engine.encodeImage),
      warning: visionWarning,
      totalMs: Math.round(performance.now() - initStartedAt),
    });
    if (!deferReadyStatus) onStatus(readyStatus);
    return { engine, status: readyStatus };
  } catch (err) {
    await disposePartialResources();
    console.warn(`[ytai-loader] Failed initializing ${pack.id}:`, err);
    const errMsg = err instanceof Error ? err.message : String(err);
    onDiagnostic?.('error', 'model_init_error', `Engine init failed for ${pack.id}: ${errMsg}`, {
      packId,
      error: err instanceof Error ? err : errMsg,
      totalMs: Math.round(performance.now() - initStartedAt),
    });
    const errInventory = await inspectCachedModelPacks({ preferWebGpuFp16 });
    const errStatus: ModelStatus = {
      ...baseStatus,
      state: 'error',
      activeBackend: 'keyword-only',
      textBackend: 'keyword-only',
      visionReady: false,
      loadPhase: undefined,
      downloadDetails: undefined,
      error: errMsg,
      cachedPacks: errInventory.cachedPacks,
      cacheFileCount: errInventory.fileCount,
      cacheTotalBytes: errInventory.totalBytes,
    };
    onStatus(errStatus);
    return { engine: null, status: errStatus };
  }
}
