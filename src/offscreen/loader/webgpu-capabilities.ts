import { hasCachedVisionDtype, type ModelPackDescriptor } from '../../shared/model-catalog';
import type { HardwareBackend } from '../../shared/types';
import { cosineSimilarity } from '../scorer';
import { isValidUnitEmbedding, withTimeout } from './anchor-prompts';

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

export function isDynamicQuantizedDtype(dtype: string): boolean {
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
