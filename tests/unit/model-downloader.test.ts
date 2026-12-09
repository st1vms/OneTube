import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  clearAllPartialDownloads,
  inspectResumablePackProgress,
  ModelPackDownloader,
} from '../../src/offscreen/model-downloader';
import { getPackDownloadFiles, MODEL_CATALOG } from '../../src/shared/model-catalog';

class MockCacheStorage {
  private readonly buckets = new Map<string, Map<string, { data: Uint8Array; headers: Headers }>>();

  public async seed(url: string, data: Uint8Array): Promise<void> {
    const map = this.buckets.get('transformers-cache') ?? new Map();
    map.set(url, {
      data,
      headers: new Headers({
        'content-length': String(data.byteLength),
        'content-type': 'application/octet-stream',
      }),
    });
    this.buckets.set('transformers-cache', map);
  }

  public getEntry(url: string): { data: Uint8Array; headers: Headers } | undefined {
    return this.buckets.get('transformers-cache')?.get(url);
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
      map = new Map();
      this.buckets.set(name, map);
    }
    return {
      keys: async () => [...map!.keys()].map((url) => ({ url }) as Request),
      match: async (req: RequestInfo | URL) => {
        const url = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
        const entry = map!.get(url);
        if (!entry) return undefined;
        const copy = entry.data.slice();
        return new Response(copy.buffer as ArrayBuffer, {
          status: 200,
          headers: new Headers(entry.headers),
        });
      },
      put: async (req: RequestInfo | URL, res: Response) => {
        const url = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
        const buf = new Uint8Array(await res.arrayBuffer());
        const headers = new Headers(res.headers);
        if (!headers.has('content-length')) {
          headers.set('content-length', String(buf.byteLength));
        }
        map!.set(url, { data: buf, headers });
      },
      delete: async (req: RequestInfo | URL) => {
        const url = typeof req === 'string' ? req : req instanceof URL ? req.href : req.url;
        return map!.delete(url);
      },
    } as unknown as Cache;
  }
}

function makePatternBytes(size: number, seed = 7): Uint8Array {
  const out = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    out[i] = (i * 31 + seed) & 0xff;
  }
  return out;
}

describe('Parallel Resumable Model Downloader', () => {
  const originalCaches = (globalThis as { caches?: CacheStorage }).caches;
  let mockCache: MockCacheStorage;

  beforeEach(async () => {
    mockCache = new MockCacheStorage();
    (globalThis as { caches?: CacheStorage }).caches = mockCache as unknown as CacheStorage;
    await clearAllPartialDownloads();
  });

  afterEach(async () => {
    await clearAllPartialDownloads();
    if (originalCaches === undefined) {
      delete (globalThis as { caches?: CacheStorage }).caches;
    } else {
      (globalThis as { caches?: CacheStorage }).caches = originalCaches;
    }
  });

  it('downloads assets in parallel, skips already-cached files, and commits to transformers-cache', async () => {
    const pack = MODEL_CATALOG['text-only-lite'];
    const assets = getPackDownloadFiles(pack);
    const payloads = new Map<string, Uint8Array>();
    assets.forEach((a, idx) => payloads.set(a.url, makePatternBytes(1200 + idx * 100, idx + 1)));

    // Pre-cache the first asset (config.json)
    await mockCache.seed(assets[0].url, payloads.get(assets[0].url)!);

    let activeFetches = 0;
    let maxConcurrent = 0;
    const requestedUrls: string[] = [];

    const mockFetch = async (input: RequestInfo | URL): Promise<Response> => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);
      activeFetches++;
      maxConcurrent = Math.max(maxConcurrent, activeFetches);
      await new Promise((r) => setTimeout(r, 15));
      activeFetches--;
      const bytes = payloads.get(url)!;
      return new Response(bytes.slice().buffer as ArrayBuffer, {
        status: 200,
        headers: {
          'content-length': String(bytes.byteLength),
          'content-type': 'application/octet-stream',
        },
      });
    };

    const progressUpdates: Array<{ pct: number; completed: number; total: number }> = [];
    const dl = new ModelPackDownloader({
      pack,
      concurrency: 3,
      fetchImpl: mockFetch,
      onProgress: (details, pct) => {
        progressUpdates.push({
          pct,
          completed: details.completedFiles,
          total: details.totalFiles,
        });
      },
    });

    const outcome = await dl.start();
    expect(outcome).toBe('completed');
    expect(maxConcurrent).toBeGreaterThanOrEqual(2);
    expect(requestedUrls).not.toContain(assets[0].url);
    expect(requestedUrls).toHaveLength(assets.length - 1);

    const finalSnap = dl.getSnapshot();
    expect(finalSnap.completedFiles).toBe(assets.length);
    expect(finalSnap.cachedFiles).toBe(1);
    expect(finalSnap.files[0].status).toBe('cached');
    expect(finalSnap.files.slice(1).every((f) => f.status === 'done')).toBe(true);
    expect(progressUpdates[progressUpdates.length - 1].pct).toBe(100);

    // Every asset is stored cleanly in transformers-cache with exact byte integrity
    for (const asset of assets) {
      const entry = mockCache.getEntry(asset.url);
      expect(entry).toBeDefined();
      expect(entry!.data).toEqual(payloads.get(asset.url)!);
    }
  });

  it('pauses mid-transfer preserving partial chunks in IDB and resumes via HTTP Range 206 with exact byte integrity', async () => {
    const pack = MODEL_CATALOG['text-only-lite'];
    const assets = getPackDownloadFiles(pack);
    const payloads = new Map<string, Uint8Array>();
    assets.forEach((a, idx) => payloads.set(a.url, makePatternBytes(2048 + idx * 128, idx + 3)));

    const bigAsset = assets[assets.length - 1];
    const bigPayload = payloads.get(bigAsset.url)!;
    const rangeHeadersSeen: string[] = [];

    let downloader: ModelPackDownloader | null = null;
    let sentFirstChunk = false;

    const pauseableFetch = async (
      input: RequestInfo | URL,
      init?: RequestInit
    ): Promise<Response> => {
      const url = typeof input === 'string' ? input : input.toString();
      const rawHeaders = init?.headers;
      const rangeHeader =
        rawHeaders instanceof Headers
          ? (rawHeaders.get('Range') ?? rawHeaders.get('range'))
          : Array.isArray(rawHeaders)
            ? rawHeaders.find(([k]) => k.toLowerCase() === 'range')?.[1] ?? null
            : rawHeaders
              ? ((rawHeaders as Record<string, string>).Range ??
                (rawHeaders as Record<string, string>).range ??
                null)
              : null;
      if (rangeHeader) {
        rangeHeadersSeen.push(`${url}|${rangeHeader}`);
      }
      const fullBytes = payloads.get(url)!;

      // Return HTTP 206 Partial Content when resuming with Range: bytes=<offset>-
      if (rangeHeader) {
        const m = /^bytes=(\d+)-$/.exec(rangeHeader);
        const start = m ? parseInt(m[1], 10) : 0;
        const slice = fullBytes.slice(start);
        return new Response(slice.buffer as ArrayBuffer, {
          status: 206,
          headers: {
            'content-length': String(slice.byteLength),
            'content-range': `bytes ${start}-${fullBytes.byteLength - 1}/${fullBytes.byteLength}`,
            etag: '"v1"',
          },
        });
      }

      // First run: stream bigAsset slowly in 2 halves so we can pause right after half 1 arrives
      if (url === bigAsset.url && !sentFirstChunk) {
        const half = Math.floor(fullBytes.byteLength / 2);
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(fullBytes.slice(0, half));
            sentFirstChunk = true;
            setTimeout(() => {
              downloader?.pause();
            }, 15);
            // If not aborted, would enqueue second half later
            init?.signal?.addEventListener('abort', () => {
              try {
                controller.error(new DOMException('Aborted', 'AbortError'));
              } catch {
                // Ignore closed stream
              }
            });
          },
        });
        return new Response(stream, {
          status: 200,
          headers: {
            'content-length': String(fullBytes.byteLength),
            etag: '"v1"',
          },
        });
      }

      return new Response(fullBytes.slice().buffer as ArrayBuffer, {
        status: 200,
        headers: {
          'content-length': String(fullBytes.byteLength),
          etag: '"v1"',
        },
      });
    };

    downloader = new ModelPackDownloader({
      pack,
      concurrency: 1,
      fetchImpl: pauseableFetch,
      onProgress: () => undefined,
    });

    const firstOutcome = await downloader.start();
    expect(firstOutcome).toBe('paused');
    const pausedSnap = downloader.getSnapshot();
    expect(pausedSnap.phase).toBe('paused');
    expect(pausedSnap.canResume).toBe(true);
    expect(pausedSnap.canPause).toBe(false);
    expect(pausedSnap.speedBytesPerSec).toBe(0);
    expect(pausedSnap.loadedBytes).toBeGreaterThan(0);
    // Partial file is not yet committed to transformers-cache
    expect(mockCache.getEntry(bigAsset.url)).toBeUndefined();

    // Resumable state persists in IndexedDB even across a fresh inspector / restart
    const inspected = await inspectResumablePackProgress(pack);
    expect(inspected).not.toBeNull();
    expect(inspected!.phase).toBe('paused');
    const expectedResumeOffset = Math.floor(bigPayload.byteLength / 2);
    expect(inspected!.files[inspected!.files.length - 1].loadedBytes).toBe(expectedResumeOffset);

    // Resume in a brand new ModelPackDownloader instance
    const resumedDownloader = new ModelPackDownloader({
      pack,
      concurrency: 2,
      fetchImpl: pauseableFetch,
      onProgress: () => undefined,
    });
    const secondOutcome = await resumedDownloader.start();
    expect(secondOutcome).toBe('completed');
    expect(rangeHeadersSeen).toContain(`${bigAsset.url}|bytes=${expectedResumeOffset}-`);
    expect(await inspectResumablePackProgress(pack)).toBeNull();

    // Reassembled payload matches original byte-for-byte!
    const storedBig = mockCache.getEntry(bigAsset.url);
    expect(storedBig).toBeDefined();
    expect(storedBig!.data).toEqual(bigPayload);
  });

  it('cancels mid-download, aborts network streams, and cleans up partial chunks cleanly', async () => {
    const pack = MODEL_CATALOG['text-only-lite'];
    const assets = getPackDownloadFiles(pack);
    const bigAsset = assets[assets.length - 1];
    const fullBytes = makePatternBytes(2048, 9);

    let downloader: ModelPackDownloader | null = null;
    let abortedSignal = false;

    const cancellableFetch = async (
      input: RequestInfo | URL,
      init?: RequestInit
    ): Promise<Response> => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === bigAsset.url) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(fullBytes.slice(0, 512));
            init?.signal?.addEventListener('abort', () => {
              abortedSignal = true;
              try {
                controller.error(new DOMException('Aborted', 'AbortError'));
              } catch {
                // Ignore
              }
            });
            setTimeout(() => {
              void downloader?.cancel();
            }, 15);
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'content-length': String(fullBytes.byteLength) },
        });
      }
      const small = makePatternBytes(256, 1);
      return new Response(small.buffer as ArrayBuffer, {
        status: 200,
        headers: { 'content-length': String(small.byteLength) },
      });
    };

    downloader = new ModelPackDownloader({
      pack,
      concurrency: 1,
      fetchImpl: cancellableFetch,
      onProgress: () => undefined,
    });

    const outcome = await downloader.start();
    expect(outcome).toBe('cancelled');
    expect(abortedSignal).toBe(true);
    await downloader.cancel();
    expect(mockCache.getEntry(bigAsset.url)).toBeUndefined();
    expect(await inspectResumablePackProgress(pack)).toBeNull();
  });

  it('handles HTTP 200 OK full-body fallback cleanly when a server ignores Range during resume', async () => {
    const pack = MODEL_CATALOG['text-only-lite'];
    const assets = getPackDownloadFiles(pack);
    const payloads = new Map<string, Uint8Array>();
    assets.forEach((a, idx) => payloads.set(a.url, makePatternBytes(1600, idx + 5)));
    const bigAsset = assets[assets.length - 1];
    const bigPayload = payloads.get(bigAsset.url)!;

    let downloader: ModelPackDownloader | null = null;
    let firstAttempt = true;

    const noRangeFetch = async (
      input: RequestInfo | URL,
      init?: RequestInit
    ): Promise<Response> => {
      const url = typeof input === 'string' ? input : input.toString();
      const bytes = payloads.get(url)!;
      if (url === bigAsset.url && firstAttempt) {
        firstAttempt = false;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes.slice(0, 600));
            setTimeout(() => downloader?.pause(), 15);
            init?.signal?.addEventListener('abort', () => {
              try {
                controller.error(new DOMException('Aborted', 'AbortError'));
              } catch {
                // Ignore
              }
            });
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'content-length': String(bytes.byteLength) },
        });
      }
      // Even when Range header is sent, return 200 full body
      return new Response(bytes.slice().buffer as ArrayBuffer, {
        status: 200,
        headers: { 'content-length': String(bytes.byteLength) },
      });
    };

    downloader = new ModelPackDownloader({
      pack,
      concurrency: 1,
      fetchImpl: noRangeFetch,
      onProgress: () => undefined,
    });
    expect(await downloader.start()).toBe('paused');

    const resumed = new ModelPackDownloader({
      pack,
      concurrency: 2,
      fetchImpl: noRangeFetch,
      onProgress: () => undefined,
    });
    expect(await resumed.start()).toBe('completed');
    expect(mockCache.getEntry(bigAsset.url)!.data).toEqual(bigPayload);
  });
});
