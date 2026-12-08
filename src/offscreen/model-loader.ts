import {
  AutoImageProcessor,
  AutoTokenizer,
  CLIPTextModelWithProjection,
  CLIPVisionModelWithProjection,
  env,
  pipeline,
  RawImage,
  type ImageProcessor,
  type PreTrainedModel,
  type PreTrainedTokenizer,
} from '@huggingface/transformers';
import {
  detectCachedPacksFromUrls,
  getModelPack,
  isPackCachedInUrls,
  type ModelPackDescriptor,
} from '../shared/model-catalog';
import type {
  ActiveBackend,
  DiagnosticLevel,
  HardwareBackend,
  ModelPackId,
  ModelStatus,
} from '../shared/types';
import {
  buildCenteredAnchorBank,
  classifyKeywordVisualFromEmbeddings,
  fallbackClassifyKeywordVisual,
  VISUALIZABILITY_NON_VISUAL_PROMPTS,
  VISUALIZABILITY_VISUAL_PROMPTS,
  type KeywordVisualizabilityItem,
  type VisualizabilityAnchors,
} from '../shared/visualizability';
import { l2Normalize } from './scorer';

const TRANSFORMERS_CACHE_NAME = 'transformers-cache';

/**
 * Generic non-topical YouTube strings encoded once in MiniLM space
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
 * Broad everyday content domains encoded once in MiniLM space for CSLS-style
 * hubness/anisotropy debiasing across titles, channel names, and captions.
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
 * Mutually-exclusive country/region anchors encoded once in MiniLM space so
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
 * Representative short alphanumeric codes, neutral acronyms/slang, and OOV invented handles encoded
 * once in MiniLM space. In paraphrase-multilingual-MiniLM-L12-v2, short acronyms, version codes,
 * and OOV/ALL-CAPS channel handles ("gta", "gta 6", "gpt 5", "ps5", "cod", "ufc", "NPCAPIENS",
 * "KSI", "xQc", "MKBHD", "FORZAHUB") collapse into a single degenerate subword hub; these anchors
 * let the scorer detect when a keyword sits in that hub and require it to beat competing unrelated
 * codes, acronyms, and OOV handles across titles and channel names.
 */
const TEXT_CODE_ANCHOR_PROMPTS = [
  'PS5',
  'GPT 5',
  'RTX 5090',
  'USB 4',
  'iOS 18',
  'COD 6',
  'HDMI 2.1',
  'POV',
  'OMG',
  'FYP',
  'DIY',
  'PDF',
  'VPN',
  'GG',
  'BRUH',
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
 * 14 competing everyday visual domains encoded once in BOTH MiniLM (to exclude
 * a rule's own home category) and CLIP ViT-B/16 using the exact same symmetric
 * prompt ensemble as rule keywords (preventing prompt-template bias).
 */
const VISUAL_COMPETING_DOMAIN_LABELS = [
  'food, meal, cooking, dish',
  'people talking indoors or outdoors',
  'television sitcom, comedy show, movie scene',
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
 * Major regional/country visual scenes encoded in BOTH MiniLM and CLIP ViT-B/16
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
 * OpenAI CLIP ViT-B/16 is English/Latin-trained; purely non-Latin strings tokenize into
 * raw UTF-8 fallback bytes that spuriously fire on faces/scenes from that script's region.
 * Keep visual CLIP matching to Latin/alphanumeric keywords while MiniLM + Stage 0 handle all scripts.
 */
export function isClipCompatibleKeyword(keyword: string): boolean {
  return /[A-Za-z0-9]/.test(keyword);
}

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
  encodeText: (texts: string[]) => Promise<Float32Array[]>;
  /** Returns 1 ensembled 512-d CLIP vector per keyword (or empty Float32Array(0) for non-Latin keywords) */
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
  /** Classifies each keyword as visually observable vs non-visual using local MiniLM + CLIP embeddings */
  classifyKeywordsVisual?: (
    keywords: string[],
    precomputedTextVecs?: Float32Array[]
  ) => Promise<KeywordVisualizabilityItem[]>;
  /** Keywords pre-encoded (or cached) in CLIP ViT-B/16 symmetric ensemble space */
  preEncodedVisualPrompts?: Map<string, Float32Array>;
  dispose: () => Promise<void>;
}

function isDynamicQuantizedDtype(dtype: string): boolean {
  return dtype === 'q8' || dtype === 'uint8' || dtype === 'int8';
}

interface WebGpuCapabilities {
  available: boolean;
  hasF16: boolean;
}

async function detectWebGpuCapabilities(): Promise<WebGpuCapabilities> {
  try {
    const gpu = (
      navigator as Navigator & {
        gpu?: {
          requestAdapter: () => Promise<{ features?: { has?: (name: string) => boolean } } | null>;
        };
      }
    ).gpu;
    if (!gpu) return { available: false, hasF16: false };
    const adapter = await gpu.requestAdapter();
    if (!adapter) return { available: false, hasF16: false };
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
    const res = await fetch(buildMetaUrl);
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
    output.text_embeds ??
    output.image_embeds ??
    output.pooler_output ??
    output.sentence_embedding ??
    output.last_hidden_state;
  if (candidate && typeof candidate === 'object' && 'data' in candidate && 'dims' in candidate) {
    return candidate as TensorLike;
  }
  return null;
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

const CLIP_PROMPT_TEMPLATES: ReadonlyArray<(label: string) => string> = [
  (label) => `a photo of ${label}`,
  (label) => `a scene showing ${label}`,
  (label) => `a thumbnail of ${label}`,
];

function buildSymmetricClipPrompts(labels: string[]): string[] {
  const normalized = labels.map((label) => label.trim().toLowerCase());
  const out: string[] = [];
  for (const template of CLIP_PROMPT_TEMPLATES) {
    for (const label of normalized) {
      out.push(template(label));
    }
  }
  return out;
}

function combineEnsembledClipVectors(
  vecs: Float32Array[],
  labelCount: number,
  templateCount = CLIP_PROMPT_TEMPLATES.length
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
}): Promise<{ engine: LoadedEngine | null; status: ModelStatus }> {
  const {
    packId,
    backendPreference,
    paths,
    downloadIfMissing,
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
  const webgpuCaps = await detectWebGpuCapabilities();
  const webgpuAvailable = webgpuCaps.available;
  const preferWebGpuFp16 = backendPreference !== 'wasm' && webgpuCaps.available && webgpuCaps.hasF16;
  const bundled = isPackBundled(pack, meta.bundledModels);
  const initialInventory = await inspectCachedModelPacks({ preferWebGpuFp16 });
  const isCached = bundled || initialInventory.cachedPacks.includes(pack.id);

  // CRITICAL FOR CHROME MV3:
  // Extension offscreen pages do not have COOP/COEP headers (`crossOriginIsolated === false`),
  // so `numThreads > 1` causes onnxruntime-web to stall trying to spawn pthread workers!
  const isolated = typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated;
  const resolvedNumThreads = isolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
  if (env.backends?.onnx?.wasm) {
    env.backends.onnx.wasm.wasmPaths = paths.ortUrl;
    env.backends.onnx.wasm.numThreads = resolvedNumThreads;
    env.backends.onnx.wasm.proxy = false;
  }
  env.useBrowserCache = true;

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
    wasmNumThreads: resolvedNumThreads,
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
    backend: ActiveBackend = 'wasm'
  ) => {
    if (isCancelled?.()) return;
    highestProgress = Math.max(highestProgress, Math.min(99, Math.round(pct)));
    onStatus({
      ...baseStatus,
      state,
      activeBackend: backend,
      downloadProgress: highestProgress,
      downloadFile: fileLabel,
    });
  };

  const makeProgress =
    (stageLabel: string, basePct: number, spanPct: number, backend: ActiveBackend) =>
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
        const isOnnx = Boolean(info.file?.endsWith('.onnx'));
        const weightedPct = isOnnx
          ? basePct + spanPct * (0.15 + 0.85 * (info.progress / 100))
          : basePct + spanPct * 0.15 * (info.progress / 100);
        const state: 'downloading' | 'loading' =
          isCached || (isOnnx && info.progress >= 100) ? 'loading' : 'downloading';
        emitStage(
          state,
          weightedPct,
          `${stageLabel}${info.file ? ` (${info.file})` : ''}`,
          backend
        );
      }
    };

  try {
    // -------------------------------------------------------------------------
    // STEP 1: Load MiniLM multilingual text encoder (113 MB q8 on WASM SIMD)
    // -------------------------------------------------------------------------
    const totalSteps = pack.visionRepoId ? 3 : 1;
    const textSpan = pack.visionRepoId ? 34 : 95;
    emitStage(
      isCached ? 'loading' : 'downloading',
      2,
      `Step 1/${totalSteps}: Multilingual text AI`,
      'wasm'
    );

    const textExtractor = await pipeline('feature-extraction', pack.textRepoId, {
      device: 'wasm',
      dtype: pack.textDtype as never,
      progress_callback: makeProgress(`Step 1/${totalSteps}: Text AI`, 2, textSpan, 'wasm'),
    });

    if (isCancelled?.()) {
      await (textExtractor as unknown as { dispose?: () => Promise<void> }).dispose?.();
      return { engine: null, status: baseStatus };
    }

    emitStage('loading', 2 + textSpan, `Step 1/${totalSteps}: Warming up text AI...`, 'wasm');

    let textOpQueue: Promise<void> = Promise.resolve();
    let textDisposed = false;
    const runTextSerialized = <T>(fn: () => Promise<T>): Promise<T> => {
      const next = textOpQueue.then(fn);
      textOpQueue = next.then(
        () => undefined,
        () => undefined
      );
      return next;
    };

    const encodeText = (texts: string[]): Promise<Float32Array[]> => {
      if (texts.length === 0) return Promise.resolve([]);
      return runTextSerialized(async () => {
        if (textDisposed) return [];
        const out = (await withTimeout(
          textExtractor(texts, {
            pooling: 'mean',
            normalize: true,
          }) as Promise<unknown>,
          20000,
          'MiniLM text inference'
        )) as TensorLike;
        return extractRowsFromTensor(out);
      });
    };

    // Warmup + encode UI noise anchors, topic, geographic & code-cluster text calibration anchors,
    // visual domain/geo labels, and visualizability concept prototypes in ONE MiniLM pass!
    const initTextBatch = [
      ...TEXT_NOISE_ANCHOR_PROMPTS,
      ...TEXT_TOPIC_ANCHOR_PROMPTS,
      ...TEXT_GEO_ANCHOR_PROMPTS,
      ...TEXT_CODE_ANCHOR_PROMPTS,
      ...VISUAL_COMPETING_DOMAIN_LABELS,
      ...VISUAL_GEO_DOMAIN_LABELS,
      ...VISUALIZABILITY_VISUAL_PROMPTS,
      ...VISUALIZABILITY_NON_VISUAL_PROMPTS,
    ];
    const initTextVecs = await withTimeout(encodeText(initTextBatch), 30000, 'MiniLM warmup');
    if (initTextVecs.length !== initTextBatch.length || initTextVecs[0].length === 0) {
      throw new Error('Text encoder warmup returned empty embedding');
    }
    const uiEnd = TEXT_NOISE_ANCHOR_PROMPTS.length;
    const topicEnd = uiEnd + TEXT_TOPIC_ANCHOR_PROMPTS.length;
    const geoEnd = topicEnd + TEXT_GEO_ANCHOR_PROMPTS.length;
    const codeEnd = geoEnd + TEXT_CODE_ANCHOR_PROMPTS.length;
    const visDomEnd = codeEnd + VISUAL_COMPETING_DOMAIN_LABELS.length;
    const visGeoEnd = visDomEnd + VISUAL_GEO_DOMAIN_LABELS.length;
    const visVisEnd = visGeoEnd + VISUALIZABILITY_VISUAL_PROMPTS.length;
    const visNonVisEnd = visVisEnd + VISUALIZABILITY_NON_VISUAL_PROMPTS.length;

    const textAnchorVectors = initTextVecs.slice(0, uiEnd);
    const textTopicAnchorVectors = initTextVecs.slice(uiEnd, topicEnd);
    const textReferenceVectors = initTextVecs.slice(uiEnd, geoEnd);
    let textCentroidVector: Float32Array | undefined;
    if (textReferenceVectors.length > 0 && textReferenceVectors[0].length > 0) {
      const dim = textReferenceVectors[0].length;
      const sum = new Float32Array(dim);
      for (const rv of textReferenceVectors) {
        if (rv.length !== dim) continue;
        for (let d = 0; d < dim; d++) sum[d] += rv[d];
      }
      textCentroidVector = l2Normalize(sum);
    }
    const textGeoAnchorVectors = initTextVecs.slice(topicEnd, geoEnd);
    const textCodeAnchorVectors = initTextVecs.slice(geoEnd, codeEnd);
    const visualDomainTextVectors = initTextVecs.slice(codeEnd, visDomEnd);
    const visualGeoTextVectors = initTextVecs.slice(visDomEnd, visGeoEnd);
    const minilmVisBank = buildCenteredAnchorBank(
      initTextVecs.slice(visGeoEnd, visVisEnd),
      initTextVecs.slice(visVisEnd, visNonVisEnd)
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
      const uncachedNeedMiniLm: number[] = [];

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
          uncachedNeedMiniLm.push(uncachedKeywords.length - 1);
        }
      }

      if (uncachedKeywords.length === 0) return results;

      try {
        const miniLmVecs = new Array<Float32Array | undefined>(uncachedKeywords.length);
        for (let u = 0; u < uncachedKeywords.length; u++) {
          const origIdx = uncachedIndices[u];
          if (precomputedTextVecs?.[origIdx] && precomputedTextVecs[origIdx].length > 0) {
            miniLmVecs[u] = precomputedTextVecs[origIdx];
          }
        }
        if (uncachedNeedMiniLm.length > 0) {
          const toEncode = uncachedNeedMiniLm.map((u) => uncachedKeywords[u]);
          const encoded = await encodeText(toEncode);
          for (let j = 0; j < uncachedNeedMiniLm.length; j++) {
            miniLmVecs[uncachedNeedMiniLm[j]] = encoded[j];
          }
        }

        const clipVecs = new Array<Float32Array | undefined>(uncachedKeywords.length);
        if (encodeClipTextForVisualizability && visualizabilityAnchors.clipVisual) {
          const latinPos: number[] = [];
          const latinTexts: string[] = [];
          for (let u = 0; u < uncachedKeywords.length; u++) {
            if (isClipCompatibleKeyword(uncachedKeywords[u])) {
              latinPos.push(u);
              latinTexts.push(uncachedKeywords[u]);
            }
          }
          if (latinTexts.length > 0) {
            try {
              const encodedClip = await encodeClipTextForVisualizability(latinTexts);
              for (let j = 0; j < latinPos.length; j++) {
                clipVecs[latinPos[j]] = encodedClip[j];
              }
            } catch {
              // Fall back cleanly to MiniLM-only visualizability
            }
          }
        }

        for (let u = 0; u < uncachedKeywords.length; u++) {
          const kw = uncachedKeywords[u];
          const item = classifyKeywordVisualFromEmbeddings(
            kw,
            miniLmVecs[u],
            clipVecs[u],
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
      embeddingDim: initTextVecs[0].length,
      anchorCount: initTextBatch.length,
      elapsedMs: Math.round(performance.now() - initStartedAt),
    });

    let activeBackend: ActiveBackend = 'wasm';
    let visionWarning: string | undefined;
    let disposeVision: (() => Promise<void>) | undefined;

    const engine: LoadedEngine = {
      pack,
      cacheModelId: `${pack.id}:${pack.cacheVersion}`,
      backend: activeBackend,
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
          const dispText = textExtractor as unknown as { dispose?: () => Promise<void> };
          await dispText.dispose?.();
        });
        await Promise.all([disposeText, disposeVision?.()]);
      },
    };

    // Immediately make text semantic search live so YouTube tabs start matching in seconds!
    onTextEngineReady?.(engine);

    if (!pack.visionRepoId) {
      const readyStatus: ModelStatus = {
        ...baseStatus,
        state: 'ready',
        activeBackend: 'wasm',
        visionReady: false,
        downloadProgress: 100,
      };
      if (!deferReadyStatus) onStatus(readyStatus);
      return { engine, status: readyStatus };
    }

    // -------------------------------------------------------------------------
    // STEP 2 & 3: Load compact CLIP ViT-B/16 encoders (62 MB text + 83 MB vision)
    // Total worker RAM with MiniLM + CLIP text + CLIP vision stays ~480 MB, so both
    // encoders stay resident with zero slow/fragile lazy model reloads.
    // -------------------------------------------------------------------------
    const visionRepo = pack.visionRepoId;
    const visionTextDtype = pack.visionTextDtype ?? 'q8';

    try {
      emitStage(
        isCached ? 'loading' : 'downloading',
        38,
        'Step 2/3: Visual keyword AI (CLIP)',
        'wasm'
      );

      const clipTokenizer = (await AutoTokenizer.from_pretrained(visionRepo, {
        progress_callback: makeProgress('Step 2/3: CLIP tokenizer', 38, 4, 'wasm'),
      })) as PreTrainedTokenizer;

      let clipTextModel: PreTrainedModel | null = (await CLIPTextModelWithProjection.from_pretrained(
        visionRepo,
        {
          device: 'wasm',
          dtype: visionTextDtype as never,
          progress_callback: makeProgress('Step 2/3: Visual prompts AI', 42, 24, 'wasm'),
        }
      )) as PreTrainedModel;

      if (isCancelled?.()) {
        await Promise.all([
          engine.dispose(),
          (clipTextModel as unknown as { dispose?: () => Promise<void> }).dispose?.(),
        ]);
        return { engine: null, status: baseStatus };
      }

      const runClipTextPrompts = async (prompts: string[]): Promise<Float32Array[]> => {
        if (prompts.length === 0 || !clipTextModel) return [];
        const inputs = clipTokenizer(
          prompts.map((p) => p.trim()),
          {
            padding: true,
            truncation: true,
          }
        );
        const out = (await (
          clipTextModel as unknown as (inp: unknown) => Promise<Record<string, unknown>>
        )(inputs)) as Record<string, unknown>;
        const tensor = pickEmbeddingTensor(out);
        return tensor ? extractRowsFromTensor(tensor) : [];
      };

      const encodeEnsembledClipLabels = async (labels: string[]): Promise<Float32Array[]> => {
        if (labels.length === 0 || !clipTextModel) return [];
        const out: Float32Array[] = [];
        const CHUNK = 24;
        for (let i = 0; i < labels.length; i += CHUNK) {
          const slice = labels.slice(i, i + CHUNK);
          const ensembledPrompts = buildSymmetricClipPrompts(slice);
          const rawVecs = await runClipTextPrompts(ensembledPrompts);
          out.push(
            ...combineEnsembledClipVectors(rawVecs, slice.length, CLIP_PROMPT_TEMPLATES.length)
          );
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
      const step2Labels = [
        ...VISUAL_COMPETING_DOMAIN_LABELS,
        ...VISUAL_GEO_DOMAIN_LABELS,
        ...uniqueInitKeywords,
      ];

      emitStage('loading', 68, 'Step 2/3: Encoding visual domains & topics...', 'wasm');
      const step2Vecs = await withTimeout(
        encodeEnsembledClipLabels(step2Labels),
        35000,
        'CLIP text prompt warmup'
      );
      const domCount = VISUAL_COMPETING_DOMAIN_LABELS.length;
      const geoCount = VISUAL_GEO_DOMAIN_LABELS.length;
      if (step2Vecs.length < domCount + geoCount || step2Vecs[0].length === 0) {
        await (clipTextModel as unknown as { dispose?: () => Promise<void> }).dispose?.();
        clipTextModel = null;
        throw new Error('CLIP prompt warmup returned empty embedding');
      }

      const visualDomainAnchorVectors = step2Vecs.slice(0, domCount);
      const visualGeoAnchorVectors = step2Vecs.slice(domCount, domCount + geoCount);
      const preEncodedVisualPrompts = new Map<string, Float32Array>();
      const kwCount = uniqueInitKeywords.length;
      for (let i = 0; i < kwCount; i++) {
        const vec = step2Vecs[domCount + geoCount + i];
        if (vec && vec.length > 0) {
          preEncodedVisualPrompts.set(uniqueInitKeywords[i], vec);
        }
      }

      // Encode visualizability prototypes in CLIP text space (one lightweight batch)
      // to fuse with multilingual MiniLM for 98%+ visual-vs-non-visual keyword classification.
      try {
        const clipVisProtoRaw = await withTimeout(
          runClipTextPrompts([
            ...VISUALIZABILITY_VISUAL_PROMPTS,
            ...VISUALIZABILITY_NON_VISUAL_PROMPTS,
          ]),
          20000,
          'CLIP visualizability anchors'
        );
        const visProtoCount = VISUALIZABILITY_VISUAL_PROMPTS.length;
        if (
          clipVisProtoRaw.length ===
            visProtoCount + VISUALIZABILITY_NON_VISUAL_PROMPTS.length &&
          clipVisProtoRaw[0]?.length > 0
        ) {
          const clipNormed = clipVisProtoRaw.map((v) => l2Normalize(v));
          const clipVisBank = buildCenteredAnchorBank(
            clipNormed.slice(0, visProtoCount),
            clipNormed.slice(visProtoCount)
          );
          visualizabilityAnchors.clipVisual = clipVisBank.visual;
          visualizabilityAnchors.clipNonVisual = clipVisBank.nonVisual;
          visualizabilityAnchors.clipCentroid = clipVisBank.centroid;
          visualizabilityCache.clear();
        }
      } catch (visProtoErr) {
        onDiagnostic?.(
          'warn',
          'model_visualizability_anchors_skipped',
          'CLIP visualizability anchors skipped; using MiniLM visualizability anchors',
          {
            error: visProtoErr instanceof Error ? visProtoErr : String(visProtoErr),
          }
        );
        console.warn('[ytai-loader] CLIP visualizability anchors skipped:', visProtoErr);
      }
      onDiagnostic?.('info', 'model_vision_text_ready', `CLIP text encoder ready`, {
        repo: visionRepo,
        dtype: visionTextDtype,
        embeddingDim: step2Vecs[0].length,
        domainCount: domCount,
        geoDomainCount: geoCount,
        preEncodedKeywords: preEncodedVisualPrompts.size,
        elapsedMs: Math.round(performance.now() - initStartedAt),
      });

      if (isCancelled?.()) {
        await Promise.all([
          engine.dispose(),
          (clipTextModel as unknown as { dispose?: () => Promise<void> }).dispose?.(),
        ]);
        return { engine: null, status: baseStatus };
      }

      emitStage(
        isCached ? 'loading' : 'downloading',
        70,
        'Step 3/3: Thumbnail & video vision AI',
        'wasm'
      );

      // Use AutoImageProcessor (520-byte preprocessor_config.json only — avoids duplicate tokenizer load!)
      const clipImageProcessor = (await AutoImageProcessor.from_pretrained(visionRepo, {
        progress_callback: makeProgress('Step 3/3: Image processor', 70, 3, 'wasm'),
      })) as ImageProcessor;

      // Only attempt WebGPU fp16 if the adapter actually exposes shader-f16; otherwise fall back cleanly to WASM q8
      const canUseWebGpuVision =
        backendPreference !== 'wasm' &&
        webgpuCaps.available &&
        Boolean(pack.webgpuVisionDtype) &&
        !isDynamicQuantizedDtype(pack.webgpuVisionDtype!) &&
        (pack.webgpuVisionDtype !== 'fp16' || webgpuCaps.hasF16);

      const visionCandidates: Array<{ device: 'webgpu' | 'wasm'; dtype: string }> =
        canUseWebGpuVision
          ? [
              { device: 'webgpu', dtype: pack.webgpuVisionDtype! },
              { device: 'wasm', dtype: pack.wasmVisionDtype ?? 'q8' },
            ]
          : [{ device: 'wasm', dtype: pack.wasmVisionDtype ?? 'q8' }];

      const dummyWarmupImg = new RawImage(new Uint8ClampedArray(16 * 16 * 4), 16, 16, 4);
      const dummyInputs = await clipImageProcessor(dummyWarmupImg);

      let clipVisionModel: PreTrainedModel | null = null;
      const visionErrors: string[] = [];
      for (const cand of visionCandidates) {
        try {
          const candidateModel = (await CLIPVisionModelWithProjection.from_pretrained(visionRepo, {
            device: cand.device,
            dtype: cand.dtype as never,
            progress_callback: makeProgress(
              `Step 3/3: Vision AI (${cand.device.toUpperCase()})`,
              73,
              23,
              cand.device
            ),
          })) as PreTrainedModel;

          emitStage(
            'loading',
            96,
            `Step 3/3: Warming up Vision AI (${cand.device.toUpperCase()})...`,
            cand.device
          );
          const warmupOut = (await withTimeout(
            (candidateModel as unknown as (inp: unknown) => Promise<Record<string, unknown>>)(
              dummyInputs
            ),
            30000,
            `CLIP vision warmup (${cand.device})`
          )) as Record<string, unknown>;
          if (!pickEmbeddingTensor(warmupOut)) {
            await (candidateModel as unknown as { dispose?: () => Promise<void> }).dispose?.();
            throw new Error('Vision warmup returned empty tensor');
          }

          clipVisionModel = candidateModel;
          activeBackend = cand.device;
          onDiagnostic?.('info', 'model_vision_ready', `CLIP vision encoder ready on ${cand.device} (${cand.dtype})`, {
            repo: visionRepo,
            device: cand.device,
            dtype: cand.dtype,
            elapsedMs: Math.round(performance.now() - initStartedAt),
          });
          break;
        } catch (vErr) {
          const msg = vErr instanceof Error ? vErr.message : String(vErr);
          visionErrors.push(`${cand.device}/${cand.dtype}: ${msg}`);
          onDiagnostic?.('warn', 'model_vision_candidate_failed', `CLIP vision candidate failed on ${cand.device}/${cand.dtype}`, {
            device: cand.device,
            dtype: cand.dtype,
            error: msg,
          });
          console.warn(`[ytai-loader] CLIP vision failed on ${cand.device} (${cand.dtype}):`, vErr);
        }
      }

      if (!clipVisionModel) {
        await (clipTextModel as unknown as { dispose?: () => Promise<void> }).dispose?.();
        clipTextModel = null;
        throw new Error(
          `Vision encoder could not initialize (${visionErrors.join('; ') || 'unknown error'}).`
        );
      }

      if (isCancelled?.()) {
        await Promise.all([
          engine.dispose(),
          (clipTextModel as unknown as { dispose?: () => Promise<void> }).dispose?.(),
          (clipVisionModel as unknown as { dispose?: () => Promise<void> }).dispose?.(),
        ]);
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
            runClipTextPrompts(texts),
            15000,
            'CLIP visualizability keyword encode'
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
              encodeEnsembledClipLabels(missing),
              25000,
              'CLIP visual prompt encoding'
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
          if (!clipVisionModel) return [];
          const model = clipVisionModel;
          return withTimeout(
            (async () => {
              const images = await Promise.all(blobs.map((b) => RawImage.fromBlob(b)));
              const imageInputs = await clipImageProcessor(images.length === 1 ? images[0] : images);
              const out = (await (
                model as unknown as (inp: unknown) => Promise<Record<string, unknown>>
              )(imageInputs)) as Record<string, unknown>;
              const tensor = pickEmbeddingTensor(out);
              return tensor ? extractRowsFromTensor(tensor) : [];
            })(),
            25000,
            'CLIP batched image encoding'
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
          if (clipTextModel) {
            const dispT = clipTextModel as unknown as { dispose?: () => Promise<void> };
            clipTextModel = null;
            tasks.push(dispT.dispose?.());
          }
          if (clipVisionModel) {
            const dispV = clipVisionModel as unknown as { dispose?: () => Promise<void> };
            clipVisionModel = null;
            tasks.push(dispV.dispose?.());
          }
          await Promise.all(tasks);
        });
    } catch (visionErr) {
      visionWarning = visionErr instanceof Error ? visionErr.message : String(visionErr);
      onDiagnostic?.('warn', 'model_vision_skipped', `Vision stage skipped: ${visionWarning}`, {
        packId,
        error: visionErr instanceof Error ? visionErr : visionWarning,
      });
      console.warn('[ytai-loader] Vision stage skipped; MiniLM text AI remains active:', visionErr);
    }

    const finalInventory = await inspectCachedModelPacks({ preferWebGpuFp16 });
    const readyStatus: ModelStatus = {
      ...baseStatus,
      state: 'ready',
      activeBackend,
      visionReady: Boolean(engine.encodeImage),
      warning: visionWarning,
      downloadProgress: 100,
      cachedPacks: finalInventory.cachedPacks,
      cacheFileCount: finalInventory.fileCount,
      cacheTotalBytes: finalInventory.totalBytes,
    };
    onDiagnostic?.('info', 'model_init_ready', `Engine ready (${activeBackend}, vision=${Boolean(engine.encodeImage)})`, {
      packId,
      activeBackend,
      visionReady: Boolean(engine.encodeImage),
      warning: visionWarning,
      totalMs: Math.round(performance.now() - initStartedAt),
    });
    if (!deferReadyStatus) onStatus(readyStatus);
    return { engine, status: readyStatus };
  } catch (err) {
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
      visionReady: false,
      error: errMsg,
      cachedPacks: errInventory.cachedPacks,
      cacheFileCount: errInventory.fileCount,
      cacheTotalBytes: errInventory.totalBytes,
    };
    onStatus(errStatus);
    return { engine: null, status: errStatus };
  }
}
