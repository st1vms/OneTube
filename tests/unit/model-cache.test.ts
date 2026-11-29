import { afterEach, describe, expect, it } from 'vitest';
import {
  clearTransformersBrowserCache,
  inspectCachedModelPacks,
  type CacheDeleteProgress,
} from '../../src/offscreen/model-loader';
import {
  detectCachedPacksFromUrls,
  isPackCachedInUrls,
  MODEL_CATALOG,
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
    const minilmUrl =
      'https://huggingface.co/Xenova/paraphrase-multilingual-MiniLM-L12-v2/resolve/main/onnx/model_quantized.onnx';
    const clipTextUrl =
      'https://huggingface.co/Xenova/clip-vit-base-patch16/resolve/main/onnx/text_model_quantized.onnx';
    const clipVisionQ8Url =
      'https://huggingface.co/Xenova/clip-vit-base-patch16/resolve/main/onnx/vision_model_quantized.onnx';
    const clipVisionFp16Url =
      'https://huggingface.co/Xenova/clip-vit-base-patch16/resolve/main/onnx/vision_model_fp16.onnx';

    // Text-only installed
    expect(detectCachedPacksFromUrls([minilmUrl])).toEqual(['text-only-lite']);

    // Recommended (q8) installed -> on WebGPU+f16 systems, balanced still needs fp16 vision weights
    expect(
      detectCachedPacksFromUrls([minilmUrl, clipTextUrl, clipVisionQ8Url], {
        preferWebGpuFp16: true,
      })
    ).toEqual(['multilingual-lite', 'text-only-lite']);

    // Without WebGPU+f16, balanced falls back to q8 so all 3 packs are already cached locally
    expect(
      detectCachedPacksFromUrls([minilmUrl, clipTextUrl, clipVisionQ8Url], {
        preferWebGpuFp16: false,
      })
    ).toEqual(['multilingual-lite', 'text-only-lite', 'multilingual-balanced']);

    // Once fp16 vision weights are also cached, balanced is detected as installed on WebGPU+f16
    expect(
      isPackCachedInUrls(
        MODEL_CATALOG['multilingual-balanced'],
        [minilmUrl, clipTextUrl, clipVisionFp16Url],
        { preferWebGpuFp16: true }
      )
    ).toBe(true);
  });

  it('deletes cached model files with incremental progress and leaves no empty cache bucket behind', async () => {
    const mockCaches = new MockCacheStorage();
    mockCaches.seed('transformers-cache', [
      {
        url: 'https://huggingface.co/Xenova/paraphrase-multilingual-MiniLM-L12-v2/resolve/main/onnx/model_quantized.onnx',
        size: 113_000_000,
      },
      {
        url: 'https://huggingface.co/Xenova/clip-vit-base-patch16/resolve/main/onnx/text_model_quantized.onnx',
        size: 62_000_000,
      },
      {
        url: 'https://huggingface.co/Xenova/clip-vit-base-patch16/resolve/main/onnx/vision_model_quantized.onnx',
        size: 83_000_000,
      },
    ]);
    (globalThis as { caches?: CacheStorage }).caches = mockCaches as unknown as CacheStorage;

    const before = await inspectCachedModelPacks({ preferWebGpuFp16: true });
    expect(before.fileCount).toBe(3);
    expect(before.totalBytes).toBe(258_000_000);
    expect(before.cachedPacks).toEqual(['multilingual-lite', 'text-only-lite']);

    const updates: CacheDeleteProgress[] = [];
    const result = await clearTransformersBrowserCache((prog) => updates.push(prog));

    expect(result.deletedFiles).toBe(3);
    expect(result.freedBytes).toBe(258_000_000);
    expect(updates.length).toBe(4); // 3 files + finalizing step
    expect(updates[0].deletedFiles).toBe(1);
    expect(updates[0].currentFile).toBe('model_quantized.onnx');
    expect(updates[2].deletedFiles).toBe(3);
    expect(updates[3].progress).toBe(96);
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
});
