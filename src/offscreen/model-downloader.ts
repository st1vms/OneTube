import {
  getPackDownloadFiles,
  type ModelPackDescriptor,
  type PackDownloadAsset,
} from '../shared/model-catalog';
import type {
  DiagnosticLevel,
  DownloadFileProgress,
  ModelDownloadDetails,
} from '../shared/types';
import {
  appendPartialDownloadChunk,
  clearAllPartialDownloads,
  clearPartialDownloadsForUrls,
  computeFilePercent,
  concatUint8Arrays,
  getPartialDownloadMeta,
  inferContentType,
  inspectResumablePackProgress,
  openTransformersCache,
  parseContentRangeHeader,
  readCachedAssetSize,
  readPartialDownloadChunks,
  type FetchLike,
  type PartialDownloadMeta,
} from './downloader/partial-store';

export {
  clearAllPartialDownloads,
  clearPartialDownloadsForUrls,
  getPartialDownloadMeta,
  inspectResumablePackProgress,
  type FetchLike,
  type PartialDownloadMeta,
};

const DEFAULT_CONCURRENCY = 3;
const CHUNK_FLUSH_BYTES = 4 * 1024 * 1024; // 4 MiB
const PROGRESS_EMIT_INTERVAL_MS = 150;
const SPEED_WINDOW_MS = 2500;
const MAX_TRANSIENT_RETRIES = 3;

export interface ModelPackDownloaderOptions {
  pack: ModelPackDescriptor;
  preferWebGpuFp16?: boolean;
  concurrency?: number;
  fetchImpl?: FetchLike;
  onProgress: (details: ModelDownloadDetails, overallPercent: number, currentFileSummary: string) => void;
  onDiagnostic?: (
    level: DiagnosticLevel,
    event: string,
    message: string,
    data?: Record<string, unknown>
  ) => void;
}

/**
 * Parallel, HTTP Range-resumable Hugging Face pack pre-downloader that writes
 * completed files into `transformers-cache` under `@huggingface/transformers`'s exact
 * cache URLs and streams in-flight files in 4 MiB IndexedDB chunks to keep RAM bounded
 * and allow instant Pause / Resume / Cancel across sessions.
 */
export class ModelPackDownloader {
  private readonly pack: ModelPackDescriptor;
  private readonly preferWebGpuFp16: boolean;
  private readonly concurrency: number;
  private readonly fetchFn: FetchLike;
  private readonly onProgress: ModelPackDownloaderOptions['onProgress'];
  private readonly onDiagnostic?: ModelPackDownloaderOptions['onDiagnostic'];
  private readonly assets: PackDownloadAsset[];

  private fileStates: DownloadFileProgress[] = [];
  private activeControllers = new Set<AbortController>();
  private state: 'idle' | 'downloading' | 'paused' | 'cancelled' | 'completed' = 'idle';
  private startedAt = 0;
  private lastEmitAt = 0;
  private runPromise: Promise<'completed' | 'paused' | 'cancelled'> | null = null;

  // Throughput tracking (sliding 2.5s window + EMA)
  private speedSamples: Array<{ ts: number; bytes: number }> = [];
  private smoothedSpeed = 0;
  private perFileSamples = new Map<string, Array<{ ts: number; bytes: number }>>();
  private perFileSmoothedSpeed = new Map<string, number>();

  constructor(options: ModelPackDownloaderOptions) {
    this.pack = options.pack;
    this.preferWebGpuFp16 = Boolean(options.preferWebGpuFp16);
    this.concurrency = Math.max(1, Math.min(6, options.concurrency ?? DEFAULT_CONCURRENCY));
    this.fetchFn = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.onProgress = options.onProgress;
    this.onDiagnostic = options.onDiagnostic;
    this.assets = getPackDownloadFiles(this.pack, {
      preferWebGpuFp16: this.preferWebGpuFp16,
    });
    this.fileStates = this.assets.map((asset) => ({
      id: asset.id,
      file: asset.file,
      label: asset.label,
      stage: asset.stage,
      loadedBytes: 0,
      totalBytes: asset.expectedBytes,
      progress: 0,
      status: 'queued',
    }));
  }

  public getAssets(): readonly PackDownloadAsset[] {
    return this.assets;
  }

  private currentState(): 'idle' | 'downloading' | 'paused' | 'cancelled' | 'completed' {
    return this.state;
  }

  public pause(): void {
    if (this.state !== 'downloading') return;
    this.state = 'paused';
    for (const ctrl of this.activeControllers) {
      ctrl.abort();
    }
    this.onDiagnostic?.('info', 'model_download_paused', `Paused download for "${this.pack.id}"`, {
      packId: this.pack.id,
    });
  }

  public async cancel(): Promise<void> {
    if (this.state === 'cancelled') return;
    this.state = 'cancelled';
    for (const ctrl of this.activeControllers) {
      ctrl.abort();
    }
    try {
      await this.runPromise;
    } catch {
      // Ignore abort errors during cancellation unwinding
    }
    await clearPartialDownloadsForUrls(this.assets.map((a) => a.url));
    this.onDiagnostic?.('info', 'model_download_cancelled', `Cancelled download for "${this.pack.id}"`, {
      packId: this.pack.id,
    });
  }

  public getSnapshot(): ModelDownloadDetails {
    let loadedBytes = 0;
    let totalBytes = 0;
    let networkLoadedBytes = 0;
    let networkTotalBytes = 0;
    let completedFiles = 0;
    let cachedFiles = 0;
    let activeConnections = 0;

    for (const f of this.fileStates) {
      totalBytes += f.totalBytes;
      loadedBytes += Math.min(f.loadedBytes, f.totalBytes);
      if (f.status === 'cached') {
        cachedFiles++;
        completedFiles++;
      } else {
        networkTotalBytes += f.totalBytes;
        networkLoadedBytes += Math.min(f.loadedBytes, f.totalBytes);
        if (f.status === 'done') {
          completedFiles++;
        } else if (f.status === 'downloading') {
          activeConnections++;
        }
      }
    }

    const isPaused = this.state === 'paused';
    const remainingBytes = Math.max(0, totalBytes - loadedBytes);
    const speed = isPaused || this.state !== 'downloading' ? 0 : Math.round(this.smoothedSpeed);
    const etaSeconds =
      this.state === 'downloading' && speed > 1024 ? Math.ceil(remainingBytes / speed) : null;

    return {
      packId: this.pack.id,
      phase: isPaused
        ? 'paused'
        : this.state === 'completed'
          ? 'verifying'
          : 'downloading',
      loadedBytes,
      totalBytes,
      networkLoadedBytes,
      networkTotalBytes,
      speedBytesPerSec: speed,
      etaSeconds,
      completedFiles,
      totalFiles: this.fileStates.length,
      cachedFiles,
      activeConnections: this.state === 'downloading' ? activeConnections : 0,
      startedAt: this.startedAt || Date.now(),
      files: this.fileStates.map((f) => ({
        ...f,
        speedBytesPerSec:
          f.status === 'downloading' ? Math.round(f.speedBytesPerSec ?? 0) : undefined,
      })),
      canPause: this.state === 'downloading',
      canResume: isPaused,
      canCancel: this.state === 'downloading' || isPaused,
    };
  }

  private emitSnapshot(force = false): void {
    const now = Date.now();
    if (!force && now - this.lastEmitAt < PROGRESS_EMIT_INTERVAL_MS) {
      return;
    }
    this.lastEmitAt = now;
    const details = this.getSnapshot();
    const overallPct =
      details.totalBytes > 0
        ? Math.max(
            1,
            Math.min(
              details.completedFiles === details.totalFiles ? 100 : 99,
              Math.round((details.loadedBytes / details.totalBytes) * 100)
            )
          )
        : Math.round((details.completedFiles / Math.max(1, details.totalFiles)) * 100);

    const active = details.files.filter((f) => f.status === 'downloading');
    const summary =
      details.phase === 'paused'
        ? `Download paused (${details.completedFiles}/${details.totalFiles} files)`
        : active.length > 0
          ? `${active[0].label}${active.length > 1 ? ` + ${active.length - 1} more` : ''}`
          : details.completedFiles === details.totalFiles
            ? 'All model files cached locally'
            : `Downloading (${details.completedFiles}/${details.totalFiles} files)`;

    this.onProgress(details, overallPct, summary);
  }

  private recordBytesTransferred(fileId: string, bytesDelta: number): void {
    if (bytesDelta <= 0) return;
    const now = Date.now();
    const cutoff = now - SPEED_WINDOW_MS;

    this.speedSamples.push({ ts: now, bytes: bytesDelta });
    while (this.speedSamples.length > 0 && this.speedSamples[0].ts < cutoff) {
      this.speedSamples.shift();
    }
    const windowSum = this.speedSamples.reduce((acc, s) => acc + s.bytes, 0);
    const spanSec = Math.max(
      0.25,
      (now - (this.speedSamples[0]?.ts ?? now - 250)) / 1000
    );
    const instantSpeed = windowSum / spanSec;
    this.smoothedSpeed =
      this.smoothedSpeed > 0 ? this.smoothedSpeed * 0.65 + instantSpeed * 0.35 : instantSpeed;

    let fSamples = this.perFileSamples.get(fileId);
    if (!fSamples) {
      fSamples = [];
      this.perFileSamples.set(fileId, fSamples);
    }
    fSamples.push({ ts: now, bytes: bytesDelta });
    while (fSamples.length > 0 && fSamples[0].ts < cutoff) {
      fSamples.shift();
    }
    const fSum = fSamples.reduce((acc, s) => acc + s.bytes, 0);
    const fSpan = Math.max(0.25, (now - (fSamples[0]?.ts ?? now - 250)) / 1000);
    const fInstant = fSum / fSpan;
    const prevF = this.perFileSmoothedSpeed.get(fileId) ?? 0;
    const nextF = prevF > 0 ? prevF * 0.65 + fInstant * 0.35 : fInstant;
    this.perFileSmoothedSpeed.set(fileId, nextF);

    const fileState = this.fileStates.find((f) => f.id === fileId);
    if (fileState) {
      fileState.speedBytesPerSec = nextF;
    }
  }

  public start(): Promise<'completed' | 'paused' | 'cancelled'> {
    if (this.runPromise) return this.runPromise;
    this.state = 'downloading';
    this.startedAt = Date.now();
    this.runPromise = this.executeRun();
    return this.runPromise;
  }

  private async executeRun(): Promise<'completed' | 'paused' | 'cancelled'> {
    const cache = await openTransformersCache();
    const pendingIndices: number[] = [];

    // 1. Initialize per-file states from transformers-cache + IDB partial progress
    for (let i = 0; i < this.assets.length; i++) {
      const asset = this.assets[i];
      const fs = this.fileStates[i];

      const cachedSize = await readCachedAssetSize(cache, asset.url);
      if (cachedSize !== null) {
        const resolvedSize = cachedSize > 0 ? cachedSize : asset.expectedBytes;
        fs.status = 'cached';
        fs.loadedBytes = resolvedSize;
        fs.totalBytes = resolvedSize;
        fs.progress = 100;
        continue;
      }

      const partial = await getPartialDownloadMeta(asset.url);
      if (partial) {
        if (partial.totalBytes > 0) fs.totalBytes = partial.totalBytes;
        fs.loadedBytes = Math.min(fs.totalBytes, partial.downloadedBytes);
        fs.progress = computeFilePercent(fs.loadedBytes, fs.totalBytes, 'queued');
      }
      pendingIndices.push(i);
    }

    this.emitSnapshot(true);

    if (pendingIndices.length === 0) {
      this.state = 'completed';
      return 'completed';
    }

    let cursor = 0;
    let firstFatalError: Error | null = null;

    const workerLoop = async (): Promise<void> => {
      while (true) {
        if (this.state !== 'downloading' || firstFatalError) return;
        const nextPos = cursor++;
        if (nextPos >= pendingIndices.length) return;
        const assetIdx = pendingIndices[nextPos];
        try {
          await this.downloadAssetWithRetries(assetIdx, cache);
        } catch (err) {
          const st = this.currentState();
          if (st === 'paused' || st === 'cancelled') {
            return;
          }
          firstFatalError = err instanceof Error ? err : new Error(String(err));
          for (const ctrl of this.activeControllers) {
            ctrl.abort();
          }
          return;
        }
      }
    };

    const workerCount = Math.min(this.concurrency, pendingIndices.length);
    await Promise.all(Array.from({ length: workerCount }, () => workerLoop()));

    if (this.state === 'cancelled') {
      return 'cancelled';
    }

    if (this.state === 'paused') {
      for (const f of this.fileStates) {
        if (f.status === 'downloading') {
          f.status = f.loadedBytes > 0 ? 'paused' : 'queued';
          f.speedBytesPerSec = 0;
        }
      }
      this.emitSnapshot(true);
      return 'paused';
    }

    if (firstFatalError) {
      throw firstFatalError;
    }

    this.state = 'completed';
    this.emitSnapshot(true);
    return 'completed';
  }

  private async downloadAssetWithRetries(assetIdx: number, cache: Cache | null): Promise<void> {
    const asset = this.assets[assetIdx];
    const fs = this.fileStates[assetIdx];
    let attempt = 0;

    while (true) {
      try {
        await this.downloadSingleAssetAttempt(assetIdx, cache);
        return;
      } catch (err) {
        if (this.state === 'paused' || this.state === 'cancelled') {
          throw err;
        }
        attempt++;
        if (attempt > MAX_TRANSIENT_RETRIES) {
          fs.status = 'error';
          fs.speedBytesPerSec = 0;
          this.emitSnapshot(true);
          throw err;
        }
        const backoffMs = 1000 * Math.pow(2, attempt - 1);
        this.onDiagnostic?.(
          'warn',
          'model_file_retry',
          `Retrying ${asset.file} (attempt ${attempt}/${MAX_TRANSIENT_RETRIES})`,
          {
            file: asset.file,
            attempt,
            backoffMs,
            error: err instanceof Error ? err.message : String(err),
          }
        );
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
      }
    }
  }

  private async downloadSingleAssetAttempt(assetIdx: number, cache: Cache | null): Promise<void> {
    const asset = this.assets[assetIdx];
    const fs = this.fileStates[assetIdx];

    let existingMeta = await getPartialDownloadMeta(asset.url);
    let resumeOffset = existingMeta?.downloadedBytes ?? 0;
    let nextChunkIndex = existingMeta?.chunkCount ?? 0;
    let retried416 = false;

    while (true) {
      if (this.state !== 'downloading') return;

      fs.status = 'downloading';
      this.emitSnapshot(true);

      const ctrl = new AbortController();
      this.activeControllers.add(ctrl);

      let response: Response;
      try {
        const headers: Record<string, string> = {};
        if (resumeOffset > 0) {
          headers.Range = `bytes=${resumeOffset}-`;
          if (existingMeta?.etag) {
            headers['If-Range'] = existingMeta.etag;
          }
        }
        response = await this.fetchFn(asset.url, {
          signal: ctrl.signal,
          headers: Object.keys(headers).length > 0 ? headers : undefined,
        });
      } finally {
        // Keep ctrl in activeControllers while reading body so pause/cancel aborts streaming
      }

      if (response.status === 416 && resumeOffset > 0 && !retried416) {
        this.activeControllers.delete(ctrl);
        retried416 = true;
        await clearPartialDownloadsForUrls([asset.url]);
        existingMeta = null;
        resumeOffset = 0;
        nextChunkIndex = 0;
        fs.loadedBytes = 0;
        continue;
      }

      if (!response.ok) {
        this.activeControllers.delete(ctrl);
        throw new Error(`HTTP ${response.status} while downloading ${asset.file}`);
      }

      const contentType = inferContentType(asset.url, response.headers.get('content-type'));
      const etag = response.headers.get('etag') ?? existingMeta?.etag ?? undefined;
      const clHeader = response.headers.get('content-length');
      const contentLength = clHeader && /^\d+$/.test(clHeader) ? parseInt(clHeader, 10) : null;

      if (response.status === 206) {
        const rangeInfo = parseContentRangeHeader(response.headers.get('content-range'));
        if (rangeInfo && rangeInfo.start !== resumeOffset) {
          await clearPartialDownloadsForUrls([asset.url]);
          existingMeta = null;
          resumeOffset = 0;
          nextChunkIndex = 0;
          fs.loadedBytes = 0;
          this.activeControllers.delete(ctrl);
          continue;
        }
        if (rangeInfo && rangeInfo.total > 0) {
          fs.totalBytes = rangeInfo.total;
        } else if (contentLength !== null) {
          fs.totalBytes = resumeOffset + contentLength;
        }
      } else {
        if (resumeOffset > 0 || nextChunkIndex > 0) {
          await clearPartialDownloadsForUrls([asset.url]);
          existingMeta = null;
          resumeOffset = 0;
          nextChunkIndex = 0;
          fs.loadedBytes = 0;
        }
        if (contentLength !== null && contentLength > 0) {
          fs.totalBytes = contentLength;
        }
      }

      const bufferedParts: Uint8Array[] = [];
      let bufferedBytes = 0;
      let fileBytesOnNetwork = 0;

      const flushPendingToIdb = async (): Promise<void> => {
        if (bufferedBytes <= 0) return;
        const merged = concatUint8Arrays(bufferedParts, bufferedBytes);
        bufferedParts.length = 0;
        bufferedBytes = 0;
        const newDownloaded = resumeOffset + merged.byteLength;
        const meta: PartialDownloadMeta = {
          url: asset.url,
          packId: this.pack.id,
          totalBytes: fs.totalBytes,
          downloadedBytes: newDownloaded,
          chunkCount: nextChunkIndex + 1,
          etag,
          contentType,
          updatedAt: Date.now(),
        };
        await appendPartialDownloadChunk(
          meta,
          nextChunkIndex,
          merged.buffer.slice(merged.byteOffset, merged.byteOffset + merged.byteLength) as ArrayBuffer
        );
        resumeOffset = newDownloaded;
        nextChunkIndex++;
        existingMeta = meta;
      };

      try {
        if (response.body) {
          const reader = response.body.getReader();
          while (true) {
            const loopState = this.currentState();
            if (loopState !== 'downloading') {
              if (loopState === 'paused') {
                await flushPendingToIdb();
                fs.status = fs.loadedBytes > 0 ? 'paused' : 'queued';
                fs.speedBytesPerSec = 0;
                fs.progress = computeFilePercent(fs.loadedBytes, fs.totalBytes, fs.status);
              }
              return;
            }
            const { done, value } = await reader.read();
            if (done) break;
            if (value && value.byteLength > 0) {
              bufferedParts.push(value);
              bufferedBytes += value.byteLength;
              fileBytesOnNetwork += value.byteLength;
              const nextLoaded = resumeOffset + bufferedBytes;
              fs.loadedBytes = nextLoaded;
              if (nextLoaded > fs.totalBytes) {
                fs.totalBytes = nextLoaded;
              }
              fs.progress = computeFilePercent(fs.loadedBytes, fs.totalBytes, 'downloading');
              this.recordBytesTransferred(asset.id, value.byteLength);
              this.emitSnapshot(false);

              if (bufferedBytes >= CHUNK_FLUSH_BYTES) {
                await flushPendingToIdb();
              }
            }
          }
        } else {
          const arr = new Uint8Array(await response.arrayBuffer());
          if (arr.byteLength > 0) {
            bufferedParts.push(arr);
            bufferedBytes += arr.byteLength;
            fileBytesOnNetwork += arr.byteLength;
            fs.loadedBytes = resumeOffset + bufferedBytes;
            if (fs.loadedBytes > fs.totalBytes) {
              fs.totalBytes = fs.loadedBytes;
            }
            this.recordBytesTransferred(asset.id, arr.byteLength);
          }
        }
      } catch (streamErr) {
        const st = this.currentState();
        if (st === 'paused') {
          await flushPendingToIdb();
          fs.status = fs.loadedBytes > 0 ? 'paused' : 'queued';
          fs.speedBytesPerSec = 0;
          fs.progress = computeFilePercent(fs.loadedBytes, fs.totalBytes, fs.status);
          return;
        }
        if (st === 'cancelled') {
          return;
        }
        await flushPendingToIdb();
        throw streamErr;
      } finally {
        this.activeControllers.delete(ctrl);
      }

      const postState = this.currentState();
      if (postState === 'paused') {
        await flushPendingToIdb();
        fs.status = fs.loadedBytes > 0 ? 'paused' : 'queued';
        fs.speedBytesPerSec = 0;
        return;
      }
      if (postState === 'cancelled') {
        return;
      }

      // Completed! Commit full payload into 'transformers-cache'
      const totalFinalBytes = resumeOffset + bufferedBytes;
      if (cache) {
        let finalResponse: Response;
        if (nextChunkIndex === 0) {
          const single = concatUint8Arrays(bufferedParts, bufferedBytes);
          const buf = single.buffer.slice(
            single.byteOffset,
            single.byteOffset + single.byteLength
          ) as ArrayBuffer;
          finalResponse = new Response(buf, {
            status: 200,
            headers: {
              'content-length': String(buf.byteLength),
              'content-type': contentType,
            },
          });
        } else {
          await flushPendingToIdb();
          const orderedChunks = await readPartialDownloadChunks(asset.url);
          const totalChunkBytes = orderedChunks.reduce((sum, buf) => sum + buf.byteLength, 0);
          let chunkIdx = 0;
          const bodyStream = new ReadableStream<Uint8Array>({
            pull(controller) {
              if (chunkIdx < orderedChunks.length) {
                const chunkBuf = orderedChunks[chunkIdx];
                orderedChunks[chunkIdx] = new ArrayBuffer(0);
                chunkIdx++;
                controller.enqueue(new Uint8Array(chunkBuf));
              } else {
                controller.close();
              }
            },
          });
          finalResponse = new Response(bodyStream, {
            status: 200,
            headers: {
              'content-length': String(totalChunkBytes || totalFinalBytes),
              'content-type': contentType,
            },
          });
        }
        await cache.put(asset.url, finalResponse);
      }

      if (nextChunkIndex > 0) {
        await clearPartialDownloadsForUrls([asset.url]);
      }

      fs.totalBytes = Math.max(fs.totalBytes, totalFinalBytes);
      fs.loadedBytes = fs.totalBytes;
      fs.status = 'done';
      fs.progress = 100;
      fs.speedBytesPerSec = 0;
      this.onDiagnostic?.('info', 'model_file_ready', `Downloaded ${asset.file}`, {
        file: asset.file,
        totalBytes: fs.totalBytes,
        networkBytes: fileBytesOnNetwork,
      });
      this.emitSnapshot(true);
      return;
    }
  }
}
