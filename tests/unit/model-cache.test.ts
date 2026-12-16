import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildLengthSortedChunks,
  clearTransformersBrowserCache,
  computeAnchorBankHash,
  deduplicatePrompts,
  detectWebGpuCapabilities,
  inspectCachedModelPacks,
  isPoisonedWebGpuSessionError,
  isValidUnitEmbedding,
  resolveVisionCandidates,
  resolveWasmThreadCount,
  verifyTextEmbeddingParity,
  type CacheDeleteProgress,
  type TextParityProbeKey,
} from '../../src/offscreen/model-loader';
import { hasNovelTagTerms } from '../../src/shared/description-utils';
import {
  detectCachedPacksFromUrls,
  getCpuOnlyModelGuidance,
  isPackCachedInUrls,
  MODEL_CATALOG,
  resolveModelPackCardState,
} from '../../src/shared/model-catalog';

class MockCacheStorage {
  private readonly buckets = new Map<string, Map<string, { size: number }>>();

  public seed(bucketName: string, entries: Array<{ url: string; size: number }>): void {
    const map = this.buckets.get(bucketName) ?? new Map<string, { size: number }>();
    for (const e of entries) {
      map.set(e.url, { size: e.size });
    }
    this.buckets.set(bucketName, map);
  }

  public async has(name: string): Promise<boolean> {
    return this.buckets.has(name);
  }

  public async keys(): Promise<string[]> {
    return [...this.buckets.keys()];
  }

  public async delete(name: string): Promise<boolean> {
    return this.buckets.delete(name);
  }

  public async open(name: string): Promise<Cache> {
    let map = this.buckets.get(name);
    if (!map) {
      map = new Map<string, { size: number }>();
      this.buckets.set(name, map);
    }
    return {
      keys: async () => [...map!.keys()].map((url) => ({ url }) as Request),
      match: async (req: RequestInfo | URL) => {
        const url = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
        const entry = map!.get(url);
        if (!entry) return undefined;
        return {
          headers: new Headers({ 'content-length': String(entry.size) }),
        } as Response;
      },
      delete: async (req: RequestInfo | URL) => {
        const url = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
        return map!.delete(url);
      },
    } as unknown as Cache;
  }
}

describe('Model Cache Inspection, Switching & Progressive Deletion', () => {
  const originalCaches = (globalThis as { caches?: CacheStorage }).caches;

  afterEach(() => {
    if (originalCaches === undefined) {
      delete (globalThis as { caches?: CacheStorage }).caches;
    } else {
      (globalThis as { caches?: CacheStorage }).caches = originalCaches;
    }
  });

  it('accurately detects installed model packs for text-only, lite multimodal, and fp16 balanced packs', () => {
    const gemmaQ4Url =
      'https://huggingface.co/onnx-community/embeddinggemma-300m-ONNX/resolve/main/onnx/model_q4.onnx';
    const gemmaQ4DataUrl =
      'https://huggingface.co/onnx-community/embeddinggemma-300m-ONNX/resolve/main/onnx/model_q4.onnx_data';
    const gemmaQ8Url =
      'https://huggingface.co/onnx-community/embeddinggemma-300m-ONNX/resolve/main/onnx/model_quantized.onnx';
    const gemmaQ8DataUrl =
      'https://huggingface.co/onnx-community/embeddinggemma-300m-ONNX/resolve/main/onnx/model_quantized.onnx_data';
    const siglipTextUrl =
      'https://huggingface.co/onnx-community/siglip2-base-patch16-224-ONNX/resolve/main/onnx/text_model_quantized.onnx';
    const siglipVisionQ4Url =
      'https://huggingface.co/onnx-community/siglip2-base-patch16-224-ONNX/resolve/main/onnx/vision_model_q4.onnx';
    const siglipVisionFp16Url =
      'https://huggingface.co/onnx-community/siglip2-base-patch16-224-ONNX/resolve/main/onnx/vision_model_fp16.onnx';

    // Partial download (missing external .onnx_data or missing .onnx) must NEVER count as cached
    expect(isPackCachedInUrls(MODEL_CATALOG['text-only-lite'], [gemmaQ4Url])).toBe(false);
    expect(isPackCachedInUrls(MODEL_CATALOG['text-only-lite'], [gemmaQ4DataUrl])).toBe(false);

    // Text-only installed (both .onnx and .onnx_data present)
    expect(detectCachedPacksFromUrls([gemmaQ4Url, gemmaQ4DataUrl])).toEqual(['text-only-lite']);

    // Recommended (q4 text + SigLIP2 text q8 + SigLIP2 vision q4) installed
    expect(
      detectCachedPacksFromUrls(
        [gemmaQ4Url, gemmaQ4DataUrl, siglipTextUrl, siglipVisionQ4Url],
        { preferWebGpuFp16: true }
      )
    ).toEqual(['multilingual-lite', 'text-only-lite']);

    // High Precision pack requires q8 EmbeddingGemma (.onnx + .onnx_data) and either q4 or fp16 SigLIP2 vision;
    // toggling browser graphics acceleration (WebGPU) ON or OFF must never hide an already-installed pack.
    expect(
      isPackCachedInUrls(
        MODEL_CATALOG['multilingual-balanced'],
        [gemmaQ8Url, gemmaQ8DataUrl, siglipTextUrl, siglipVisionQ4Url],
        { preferWebGpuFp16: false }
      )
    ).toBe(true);
    expect(
      isPackCachedInUrls(
        MODEL_CATALOG['multilingual-balanced'],
        [gemmaQ8Url, gemmaQ8DataUrl, siglipTextUrl, siglipVisionQ4Url],
        { preferWebGpuFp16: true }
      )
    ).toBe(true);
    expect(
      isPackCachedInUrls(
        MODEL_CATALOG['multilingual-balanced'],
        [gemmaQ8Url, gemmaQ8DataUrl, siglipTextUrl, siglipVisionQ4Url],
        { preferWebGpuFp16: true, requirePreferredVisionVariant: true }
      )
    ).toBe(false);

    // Once q8 text + fp16 vision weights are cached, balanced is detected under both WebGPU+f16 and WASM-only
    expect(
      isPackCachedInUrls(
        MODEL_CATALOG['multilingual-balanced'],
        [gemmaQ8Url, gemmaQ8DataUrl, siglipTextUrl, siglipVisionFp16Url],
        { preferWebGpuFp16: true }
      )
    ).toBe(true);
    expect(
      isPackCachedInUrls(
        MODEL_CATALOG['multilingual-balanced'],
        [gemmaQ8Url, gemmaQ8DataUrl, siglipTextUrl, siglipVisionFp16Url],
        { preferWebGpuFp16: false }
      )
    ).toBe(true);
    expect(
      isPackCachedInUrls(
        MODEL_CATALOG['multilingual-balanced'],
        [gemmaQ8Url, gemmaQ8DataUrl, siglipTextUrl, siglipVisionFp16Url],
        { preferWebGpuFp16: true, requirePreferredVisionVariant: true }
      )
    ).toBe(true);
  });

  it('selects already-cached vision weights across WebGPU/WASM graphics acceleration toggles', () => {
    const balancedPack = MODEL_CATALOG['multilingual-balanced'];
    const siglipVisionQ4Url =
      'https://huggingface.co/onnx-community/siglip2-base-patch16-224-ONNX/resolve/main/onnx/vision_model_q4.onnx';
    const siglipVisionFp16Url =
      'https://huggingface.co/onnx-community/siglip2-base-patch16-224-ONNX/resolve/main/onnx/vision_model_fp16.onnx';

    // Installed with graphics acceleration OFF (q4 cached), then restarted with WebGPU+f16 ON:
    // loads cached q4 on WebGPU/WASM before attempting uncached fp16
    expect(
      resolveVisionCandidates({
        pack: balancedPack,
        backendPreference: 'auto',
        webgpuCaps: { available: true, hasF16: true },
        bundled: false,
        cachedUrls: [siglipVisionQ4Url],
        downloadIfMissing: false,
      })
    ).toEqual([
      { device: 'webgpu', dtype: 'q4' },
      { device: 'wasm', dtype: 'q4' },
      { device: 'webgpu', dtype: 'fp16' },
    ]);

    // Installed with graphics acceleration ON (fp16 cached), then restarted with graphics acceleration OFF:
    // tries cached fp16 on WASM before falling back to q4
    expect(
      resolveVisionCandidates({
        pack: balancedPack,
        backendPreference: 'auto',
        webgpuCaps: { available: false, hasF16: false },
        bundled: false,
        cachedUrls: [siglipVisionFp16Url],
        downloadIfMissing: false,
      })
    ).toEqual([
      { device: 'wasm', dtype: 'fp16' },
      { device: 'wasm', dtype: 'q4' },
    ]);

    // Installed with graphics acceleration ON (fp16 cached) and WebGPU+f16 ON: uses webgpu/fp16 first
    expect(
      resolveVisionCandidates({
        pack: balancedPack,
        backendPreference: 'auto',
        webgpuCaps: { available: true, hasF16: true },
        bundled: false,
        cachedUrls: [siglipVisionFp16Url],
        downloadIfMissing: false,
      })
    ).toEqual([
      { device: 'webgpu', dtype: 'fp16' },
      { device: 'wasm', dtype: 'fp16' },
      { device: 'wasm', dtype: 'q4' },
    ]);

    // Fresh download with graphics acceleration ON prefers downloading webgpu/fp16 first
    expect(
      resolveVisionCandidates({
        pack: balancedPack,
        backendPreference: 'auto',
        webgpuCaps: { available: true, hasF16: true },
        bundled: false,
        cachedUrls: [],
        downloadIfMissing: true,
      })
    ).toEqual([
      { device: 'webgpu', dtype: 'fp16' },
      { device: 'wasm', dtype: 'q4' },
    ]);
  });

  it('deletes cached model files with incremental progress and leaves no empty cache bucket behind', async () => {
    const mockCaches = new MockCacheStorage();
    mockCaches.seed('transformers-cache', [
      {
        url: 'https://huggingface.co/onnx-community/embeddinggemma-300m-ONNX/resolve/main/onnx/model_q4.onnx',
        size: 1_200_000,
      },
      {
        url: 'https://huggingface.co/onnx-community/embeddinggemma-300m-ONNX/resolve/main/onnx/model_q4.onnx_data',
        size: 186_800_000,
      },
      {
        url: 'https://huggingface.co/onnx-community/siglip2-base-patch16-224-ONNX/resolve/main/onnx/text_model_quantized.onnx',
        size: 270_000_000,
      },
      {
        url: 'https://huggingface.co/onnx-community/siglip2-base-patch16-224-ONNX/resolve/main/onnx/vision_model_q4.onnx',
        size: 60_000_000,
      },
    ]);
    (globalThis as { caches?: CacheStorage }).caches = mockCaches as unknown as CacheStorage;

    const before = await inspectCachedModelPacks({ preferWebGpuFp16: true });
    expect(before.fileCount).toBe(4);
    expect(before.totalBytes).toBe(518_000_000);
    expect(before.cachedPacks).toEqual(['multilingual-lite', 'text-only-lite']);

    const updates: CacheDeleteProgress[] = [];
    const result = await clearTransformersBrowserCache((prog) => updates.push(prog));

    expect(result.deletedFiles).toBe(4);
    expect(result.freedBytes).toBe(518_000_000);
    expect(updates.length).toBe(5); // 4 files + finalizing step
    expect(updates[0].deletedFiles).toBe(1);
    expect(updates[0].currentFile).toBe('model_q4.onnx');
    expect(updates[3].deletedFiles).toBe(4);
    expect(updates[4].progress).toBe(96);
    // Progress strictly monotonic
    for (let i = 1; i < updates.length; i++) {
      expect(updates[i].progress).toBeGreaterThanOrEqual(updates[i - 1].progress);
    }

    // Cache bucket is completely deleted and inspecting afterward does NOT re-create it
    expect(await mockCaches.has('transformers-cache')).toBe(false);
    const after = await inspectCachedModelPacks();
    expect(after).toEqual({ cachedPacks: [], fileCount: 0, totalBytes: 0 });
    expect(await mockCaches.has('transformers-cache')).toBe(false);
  });

  it('groups interleaved text strings by length into micro-chunks without losing indices', () => {
    const inputs = [
      'A full length video title about quantum mechanics', // 49 (idx 0)
      'MKBHD', // 5 (idx 1)
      'tech, review, gadgets, smartphone, camera, battery, benchmark, comparison, unboxing, flagship', // 92 (idx 2)
      'Linus', // 5 (idx 3)
      'How bridges survive earthquakes and resonance', // 45 (idx 4)
      'NASA', // 4 (idx 5)
    ];

    const chunks = buildLengthSortedChunks(inputs, 2);
    expect(chunks).toEqual([
      [5, 1],
      [3, 4],
      [0, 2],
    ]);

    const flattened = chunks.flat().sort((a, b) => a - b);
    expect(flattened).toEqual([0, 1, 2, 3, 4, 5]);
    expect(buildLengthSortedChunks([], 4)).toEqual([]);
  });

  it('resolves multi-threaded WASM thread counts only when cross-origin isolated', () => {
    expect(resolveWasmThreadCount(false, 8)).toBe(1);
    expect(resolveWasmThreadCount(false, 2)).toBe(1);
    expect(resolveWasmThreadCount(true, 2)).toBe(2);
    expect(resolveWasmThreadCount(true, 4)).toBe(3);
    expect(resolveWasmThreadCount(true, 8)).toBe(4);
    expect(resolveWasmThreadCount(true, 16)).toBe(4);
  });

  it('skips separate tag encoding when tags repeat title or description terms', () => {
    expect(
      hasNovelTagTerms(
        'quantum physics, mechanics lecture, MIT',
        'Quantum Physics & Mechanics Lecture',
        'Full MIT lecture on quantum mechanics'
      )
    ).toBe(false);

    expect(
      hasNovelTagTerms(
        'anime, shonen, fighting tournament, manga adaptation',
        'Episode 12 Breakdown',
        'Weekly review and analysis'
      )
    ).toBe(true);

    expect(hasNovelTagTerms('gaming, speedrun', '', '')).toBe(true);
    expect(hasNovelTagTerms('', 'Some Title', 'Some Summary')).toBe(false);
  });

  it('validates unit embeddings and detects WebGPU text parity drift for WASM fallback', () => {
    const makeUnit = (x: number, y: number, orthoIdx: number): Float32Array => {
      const vec = new Float32Array(8);
      vec[0] = x;
      vec[1] = y;
      vec[orthoIdx] = Math.sqrt(Math.max(0, 1 - x * x - y * y));
      return vec;
    };

    expect(isValidUnitEmbedding(undefined)).toBe(false);
    expect(isValidUnitEmbedding(new Float32Array(0))).toBe(false);
    expect(isValidUnitEmbedding(new Float32Array(8))).toBe(false);
    expect(isValidUnitEmbedding(new Float32Array([NaN, 0, 0, 1]))).toBe(false);
    expect(isValidUnitEmbedding(new Float32Array([2, 0, 0, 0]))).toBe(false);

    const healthyVectors: Record<TextParityProbeKey, Float32Array> = {
      qFood: makeUnit(1, 0, 2),
      qNews: makeUnit(0, 1, 2),
      dFood: makeUnit(0.307, 0.0249, 3),
      dNews: makeUnit(0.0778, 0.2677, 4),
      dBrand: makeUnit(0.088, 0.0402, 5),
      dDrama: makeUnit(0.0752, 0, 6),
    };
    expect(isValidUnitEmbedding(healthyVectors.dBrand)).toBe(true);

    const healthy = verifyTextEmbeddingParity({
      vectors: healthyVectors,
      batchedDramaVec: healthyVectors.dDrama,
      batchedBrandVec: healthyVectors.dBrand,
      dtype: 'q4',
    });
    expect(healthy.ok).toBe(true);
    expect(healthy.maxDrift).toBeLessThan(0.001);
    expect(healthy.paddedSelfSim).toBeGreaterThanOrEqual(0.999);

    // Reproduces WebGPU Paramount Plus -> food (~77% / cosine 0.275 vs WASM 0.088) corruption
    const corruptedBrand = verifyTextEmbeddingParity({
      vectors: {
        ...healthyVectors,
        dBrand: makeUnit(0.275, 0.0402, 5),
      },
      batchedDramaVec: healthyVectors.dDrama,
      batchedBrandVec: makeUnit(0.275, 0.0402, 5),
      dtype: 'q4',
    });
    expect(corruptedBrand.ok).toBe(false);
    expect(corruptedBrand.reason).toBe('max_drift');
    expect(corruptedBrand.maxDrift).toBeGreaterThan(0.18);

    // Detects non-finite / zero embeddings
    const nonFinite = verifyTextEmbeddingParity({
      vectors: {
        ...healthyVectors,
        dDrama: new Float32Array(8),
      },
      dtype: 'q4',
    });
    expect(nonFinite.ok).toBe(false);
    expect(nonFinite.reason).toBe('non_finite');

    // Detects mixed-length padded batch divergence relative to batch_size=1
    const tiltedBrand = makeUnit(0.088, 0.0402, 7);
    const paddedDrift = verifyTextEmbeddingParity({
      vectors: healthyVectors,
      batchedDramaVec: healthyVectors.dDrama,
      batchedBrandVec: tiltedBrand,
      dtype: 'q4',
    });
    expect(paddedDrift.ok).toBe(false);
    expect(paddedDrift.reason).toBe('padded_batch_drift');

    // Detects collapsed positive-vs-negative topical separation
    const lowMargin = verifyTextEmbeddingParity({
      vectors: {
        ...healthyVectors,
        dFood: makeUnit(0.15, 0.0249, 3),
      },
      dtype: 'q8',
    });
    expect(lowMargin.ok).toBe(false);
    expect(lowMargin.reason).toBe('low_margin');
  });

  it('deduplicates repeated static anchor prompts cleanly and hashes banks deterministically', () => {
    const prompts = ['India', 'Pakistan', 'India', 'anime, manga', 'Pakistan', 'Japan'];
    const { unique, indices } = deduplicatePrompts(prompts);
    expect(unique).toEqual(['India', 'Pakistan', 'anime, manga', 'Japan']);
    expect(indices).toEqual([0, 1, 0, 2, 1, 3]);
    expect(indices.map((i) => unique[i])).toEqual(prompts);

    const h1 = computeAnchorBankHash(unique);
    const h2 = computeAnchorBankHash([...unique]);
    const h3 = computeAnchorBankHash([...unique, 'extra']);
    expect(h1).toHaveLength(16);
    expect(h1).toBe(h2);
    expect(h3).not.toBe(h1);
  });

  it('resolves pack card buttons and dropdown suffixes accurately in error, ai-off, and ready states', () => {
    const recommended = MODEL_CATALOG['multilingual-lite'];
    const textOnly = MODEL_CATALOG['text-only-lite'];
    const balanced = MODEL_CATALOG['multilingual-balanced'];

    // Selected installed pack in error state shows Retry Loading + Load Failed (never "Switch to this Model")
    const errRec = resolveModelPackCardState({
      pack: recommended,
      selectedPackId: 'multilingual-lite',
      aiEnabled: true,
      modelStatus: {
        state: 'error',
        visionReady: false,
        downloadProgress: 37,
        bundledModels: [],
        cachedPacks: ['multilingual-lite', 'text-only-lite'],
      },
      isDeleting: false,
      isModelBusy: false,
      busyAction: null,
      hasAnyInstalledPack: true,
    });
    expect(errRec.buttonLabel).toBe('Retry Loading');
    expect(errRec.buttonIcon).toBe('refresh-cw');
    expect(errRec.statusBadge).toBe('Load Failed');
    expect(errRec.dropdownSuffix).toBe('Installed · Failed to load');
    expect(errRec.buttonDisabled).toBe(false);

    // Other installed pack shows Switch to this Model (and tooltip explains shared weights)
    const errTextOnly = resolveModelPackCardState({
      pack: textOnly,
      selectedPackId: 'multilingual-lite',
      aiEnabled: true,
      modelStatus: {
        state: 'error',
        visionReady: false,
        downloadProgress: 37,
        bundledModels: [],
        cachedPacks: ['multilingual-lite', 'text-only-lite'],
      },
      isDeleting: false,
      isModelBusy: false,
      busyAction: null,
      hasAnyInstalledPack: true,
    });
    expect(errTextOnly.buttonLabel).toBe('Switch to this Model');
    expect(errTextOnly.dropdownSuffix).toBe('Installed');
    expect(errTextOnly.installedBadgeTooltip).toContain('Shares downloaded EmbeddingGemma weights');

    // Uninstalled pack shows Download & Switch
    const errBalanced = resolveModelPackCardState({
      pack: balanced,
      selectedPackId: 'multilingual-lite',
      aiEnabled: true,
      modelStatus: {
        state: 'error',
        visionReady: false,
        downloadProgress: 37,
        bundledModels: [],
        cachedPacks: ['multilingual-lite', 'text-only-lite'],
      },
      isDeleting: false,
      isModelBusy: false,
      busyAction: null,
      hasAnyInstalledPack: true,
    });
    expect(errBalanced.buttonLabel).toBe('Download & Switch');
    expect(errBalanced.dropdownSuffix).toBe('Download ~796 MB');

    // Selected pack when AI is off shows Enable & Use
    const aiOffSelected = resolveModelPackCardState({
      pack: recommended,
      selectedPackId: 'multilingual-lite',
      aiEnabled: false,
      modelStatus: {
        state: 'ready',
        visionReady: false,
        downloadProgress: 100,
        bundledModels: [],
        cachedPacks: ['multilingual-lite'],
      },
      isDeleting: false,
      isModelBusy: false,
      busyAction: null,
      hasAnyInstalledPack: true,
    });
    expect(aiOffSelected.buttonLabel).toBe('Enable & Use');
    expect(aiOffSelected.statusBadge).toBe('Selected (AI Off)');
    expect(aiOffSelected.dropdownSuffix).toBe('Installed · AI Off');

    // Selected ready pack is Active and disabled
    const readyRec = resolveModelPackCardState({
      pack: recommended,
      selectedPackId: 'multilingual-lite',
      aiEnabled: true,
      modelStatus: {
        state: 'ready',
        visionReady: true,
        downloadProgress: 100,
        bundledModels: [],
        cachedPacks: ['multilingual-lite'],
      },
      isDeleting: false,
      isModelBusy: false,
      busyAction: null,
      hasAnyInstalledPack: true,
    });
    expect(readyRec.buttonLabel).toBe('Active');
    expect(readyRec.statusBadge).toBe('Active');
    expect(readyRec.buttonDisabled).toBe(true);
  });

  describe('WebGPU capability probing & poisoned session detection', () => {
    const originalGpuDescriptor = Object.getOwnPropertyDescriptor(navigator, 'gpu');

    afterEach(() => {
      if (originalGpuDescriptor) {
        Object.defineProperty(navigator, 'gpu', originalGpuDescriptor);
      } else {
        delete (navigator as { gpu?: unknown }).gpu;
      }
    });

    it('detectWebGpuCapabilities verifies requestDevice() and cleans up the probe device', async () => {
      const destroy = vi.fn();
      Object.defineProperty(navigator, 'gpu', {
        configurable: true,
        value: {
          requestAdapter: async () => ({
            features: { has: (name: string) => name === 'shader-f16' },
            requestDevice: async () => ({
              lost: Promise.resolve({}),
              destroy,
            }),
          }),
        },
      });

      await expect(detectWebGpuCapabilities()).resolves.toEqual({
        available: true,
        hasF16: true,
      });
      expect(destroy).toHaveBeenCalledTimes(1);
    });

    it('detectWebGpuCapabilities returns unavailable when requestDevice() throws or returns null', async () => {
      Object.defineProperty(navigator, 'gpu', {
        configurable: true,
        value: {
          requestAdapter: async () => ({
            features: { has: () => true },
            requestDevice: async () => {
              throw new Error(
                "OperationError: Failed to execute 'requestDevice' on 'GPUAdapter': A valid external Instance reference no longer exists."
              );
            },
          }),
        },
      });

      await expect(detectWebGpuCapabilities()).resolves.toEqual({
        available: false,
        hasF16: false,
      });

      Object.defineProperty(navigator, 'gpu', {
        configurable: true,
        value: {
          requestAdapter: async () => ({
            features: { has: () => true },
            requestDevice: async () => null,
          }),
        },
      });

      await expect(detectWebGpuCapabilities()).resolves.toEqual({
        available: false,
        hasF16: false,
      });
    });

    it('isPoisonedWebGpuSessionError detects poisoned WebGPU errors propagated into WASM fallback', () => {
      const webgpuErr =
        "no available backend found. ERR: [webgpu] OperationError: Failed to execute 'requestDevice' on 'GPUAdapter': A valid external Instance reference no longer exists.";
      expect(isPoisonedWebGpuSessionError(null, webgpuErr)).toBe(false);
      expect(isPoisonedWebGpuSessionError(webgpuErr, webgpuErr)).toBe(true);
      expect(
        isPoisonedWebGpuSessionError(
          'WebGPU session init failed',
          'ERR: [webgpu] Failed to get GPU adapter'
        )
      ).toBe(true);
      expect(
        isPoisonedWebGpuSessionError(webgpuErr, 'Out of memory compiling WASM module')
      ).toBe(false);
    });

    it('getCpuOnlyModelGuidance shows pre-download CPU notice and recommends text-only-lite only after probe settles without WebGPU', () => {
      expect(
        getCpuOnlyModelGuidance({ state: 'uninitialized', webgpuAvailable: false })
      ).toEqual({
        showNotice: false,
        recommendedPackId: 'text-only-lite',
      });
      expect(
        getCpuOnlyModelGuidance({ state: 'not_downloaded', webgpuAvailable: false })
      ).toEqual({
        showNotice: true,
        recommendedPackId: 'text-only-lite',
      });
      expect(
        getCpuOnlyModelGuidance({ state: 'not_downloaded', webgpuAvailable: true })
      ).toEqual({
        showNotice: false,
        recommendedPackId: 'text-only-lite',
      });
    });
  });
});
