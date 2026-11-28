import {
  AutoModel,
  AutoProcessor,
  AutoTokenizer,
  env,
  pipeline,
  RawImage,
  type PreTrainedModel,
  type PreTrainedTokenizer,
  type Processor,
} from '@huggingface/transformers';
import { getModelPack, type ModelPackDescriptor } from '../shared/model-catalog';
import type { ActiveBackend, HardwareBackend, ModelPackId, ModelStatus } from '../shared/types';
import { l2Normalize } from './scorer';

const TRANSFORMERS_CACHE_NAME = 'transformers-cache';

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
  backend: ActiveBackend;
  encodeText: (texts: string[]) => Promise<Float32Array[]>;
  encodeImage?: (blob: Blob) => Promise<Float32Array>;
  dispose: () => Promise<void>;
}

export async function detectWebGpuAvailable(): Promise<boolean> {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter: () => Promise<unknown> } }).gpu;
    if (!gpu) return false;
    const adapter = await gpu.requestAdapter();
    return Boolean(adapter);
  } catch {
    return false;
  }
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

export async function isRepoCachedInBrowser(repoId: string): Promise<boolean> {
  if (typeof caches === 'undefined') return false;
  try {
    const cache = await caches.open(TRANSFORMERS_CACHE_NAME);
    const keys = await cache.keys();
    return keys.some((req) => req.url.includes(repoId) && req.url.endsWith('.onnx'));
  } catch {
    return false;
  }
}

export async function clearTransformersBrowserCache(): Promise<void> {
  if (typeof caches === 'undefined') return;
  await caches.delete(TRANSFORMERS_CACHE_NAME);
}

function extractRowsFromTensor(tensor: { data: Float32Array | number[]; dims: number[] }): Float32Array[] {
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
  // 3D [batch, seq, hidden] -> mean pool over seq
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

export async function loadInferenceEngine(options: {
  packId: ModelPackId;
  backendPreference: HardwareBackend;
  paths: LoaderPaths;
  downloadIfMissing: boolean;
  onStatus: (status: ModelStatus) => void;
}): Promise<{ engine: LoadedEngine | null; status: ModelStatus }> {
  const { packId, backendPreference, paths, downloadIfMissing, onStatus } = options;
  const pack = getModelPack(packId);
  const meta = await readBuildMeta(paths.buildMetaUrl);
  const webgpuAvailable = await detectWebGpuAvailable();
  const isBundled = meta.bundledModels.includes(pack.repoId);
  const isCached = isBundled || (await isRepoCachedInBrowser(pack.repoId));

  // Configure local ONNX Runtime WASM binaries (required by MV3 CSP)
  if (env.backends?.onnx?.wasm) {
    env.backends.onnx.wasm.wasmPaths = paths.ortUrl;
    env.backends.onnx.wasm.numThreads = Math.min(4, navigator.hardwareConcurrency || 2);
  }
  env.useBrowserCache = true;

  if (isBundled) {
    env.allowLocalModels = true;
    env.allowRemoteModels = false;
    env.localModelPath = paths.modelsUrl;
  } else {
    env.allowLocalModels = false;
    env.allowRemoteModels = true;
  }

  const baseStatus: ModelStatus = {
    state: 'uninitialized',
    buildMode: meta.mode,
    modelPack: packId,
    modelId: pack.repoId,
    activeBackend: 'keyword-only',
    webgpuAvailable,
    downloadProgress: isCached ? 100 : 0,
    bundledModels: meta.bundledModels,
  };

  if (!isCached && !downloadIfMissing) {
    const status: ModelStatus = {
      ...baseStatus,
      state: 'not_downloaded',
    };
    onStatus(status);
    return { engine: null, status };
  }

  const preferredDevices: Array<'webgpu' | 'wasm'> =
    backendPreference === 'wasm'
      ? ['wasm']
      : backendPreference === 'webgpu'
        ? webgpuAvailable
          ? ['webgpu', 'wasm']
          : ['wasm']
        : webgpuAvailable
          ? ['webgpu', 'wasm']
          : ['wasm'];

  let lastError: unknown = null;

  for (const device of preferredDevices) {
    const dtype = device === 'webgpu' ? pack.webgpuDtype : pack.wasmDtype;
    onStatus({
      ...baseStatus,
      state: isCached ? 'loading' : 'downloading',
      activeBackend: device,
    });

    const progressCallback = (info: { status?: string; progress?: number; file?: string }) => {
      if (typeof info.progress === 'number') {
        onStatus({
          ...baseStatus,
          state: info.progress >= 100 ? 'loading' : 'downloading',
          activeBackend: device,
          downloadProgress: Math.round(info.progress),
          downloadFile: info.file,
        });
      }
    };

    try {
      if (pack.kind === 'siglip2') {
        const [tokenizer, processor, model] = (await Promise.all([
          AutoTokenizer.from_pretrained(pack.repoId, { progress_callback: progressCallback }),
          AutoProcessor.from_pretrained(pack.repoId, { progress_callback: progressCallback }),
          AutoModel.from_pretrained(pack.repoId, {
            device,
            dtype: dtype as never,
            progress_callback: progressCallback,
          }),
        ])) as [PreTrainedTokenizer, Processor, PreTrainedModel];

        const engine: LoadedEngine = {
          pack,
          backend: device,
          encodeText: async (texts: string[]) => {
            if (texts.length === 0) return [];
            const inputs = tokenizer(texts, {
              padding: 'max_length',
              truncation: true,
            });
            const modelAny = model as unknown as {
              get_text_features?: (inp: unknown) => Promise<{ data: Float32Array; dims: number[] }>;
              (inp: unknown): Promise<{ text_embeds?: { data: Float32Array; dims: number[] } }>;
            };
            if (typeof modelAny.get_text_features === 'function') {
              const embeds = await modelAny.get_text_features(inputs);
              return extractRowsFromTensor(embeds);
            }
            // Fallback: forward pass with dummy pixel_values if get_text_features unavailable
            const out = await modelAny(inputs);
            if (out.text_embeds) {
              return extractRowsFromTensor(out.text_embeds);
            }
            return [];
          },
          encodeImage: async (blob: Blob) => {
            const image = await RawImage.fromBlob(blob);
            const imageInputs = await processor(image);
            const modelAny = model as unknown as {
              get_image_features?: (inp: unknown) => Promise<{ data: Float32Array; dims: number[] }>;
              (inp: unknown): Promise<{ image_embeds?: { data: Float32Array; dims: number[] } }>;
            };
            if (typeof modelAny.get_image_features === 'function') {
              const embeds = await modelAny.get_image_features(imageInputs);
              return extractRowsFromTensor(embeds)[0];
            }
            const out = await modelAny(imageInputs);
            if (out.image_embeds) {
              return extractRowsFromTensor(out.image_embeds)[0];
            }
            return new Float32Array(0);
          },
          dispose: async () => {
            const disposable = model as unknown as { dispose?: () => Promise<void> };
            if (typeof disposable.dispose === 'function') {
              await disposable.dispose();
            }
          },
        };

        const readyStatus: ModelStatus = {
          ...baseStatus,
          state: 'ready',
          activeBackend: device,
          downloadProgress: 100,
        };
        onStatus(readyStatus);
        return { engine, status: readyStatus };
      }

      // Text-only multilingual embedding model
      const extractor = await pipeline('feature-extraction', pack.repoId, {
        device,
        dtype: dtype as never,
        progress_callback: progressCallback,
      });

      const engine: LoadedEngine = {
        pack,
        backend: device,
        encodeText: async (texts: string[]) => {
          if (texts.length === 0) return [];
          const out = (await extractor(texts, {
            pooling: 'mean',
            normalize: true,
          })) as unknown as { data: Float32Array; dims: number[] };
          return extractRowsFromTensor(out);
        },
        dispose: async () => {
          const disposable = extractor as unknown as { dispose?: () => Promise<void> };
          if (typeof disposable.dispose === 'function') {
            await disposable.dispose();
          }
        },
      };

      const readyStatus: ModelStatus = {
        ...baseStatus,
        state: 'ready',
        activeBackend: device,
        downloadProgress: 100,
      };
      onStatus(readyStatus);
      return { engine, status: readyStatus };
    } catch (err) {
      lastError = err;
      console.warn(`[ytai-loader] Failed initializing ${pack.repoId} on ${device}:`, err);
    }
  }

  const errStatus: ModelStatus = {
    ...baseStatus,
    state: 'error',
    activeBackend: 'keyword-only',
    error: lastError instanceof Error ? lastError.message : String(lastError),
  };
  onStatus(errStatus);
  return { engine: null, status: errStatus };
}
