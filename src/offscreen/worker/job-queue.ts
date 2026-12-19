import { mergeStructuredVideoInfo } from '../../shared/description-utils';
import { compareEvalQueueItems, mergeVisibilityRank } from '../../shared/eval-priority';
import type { SwToOffscreenMessage } from '../../shared/messages';
import type { VideoCardInput } from '../../shared/types';
import { handleRuleTest } from './rule-sandbox';
import { processVideoJobBatch } from './video-batch-evaluator';
import { processVideoCaptionsJob, processVideoVisualJob } from './visual-caption-evaluator';
import {
  processLiveCaptionJob,
  processWatchCaptionsJob,
  processWatchFrameJob,
} from './watch-evaluator';
import {
  isVideoEvalBlockedByModelLoad,
  MAX_VISUAL_QUEUE_PER_TAB,
  MICRO_BATCH_MAX_JOBS,
  workerDiag,
  workerState,
  type QueuedJob,
} from './worker-state';

function mergeQueuedVideoInputs(prev: VideoCardInput, next: VideoCardInput): VideoCardInput {
  const mergedTags: string[] = [];
  const seen = new Set<string>();
  for (const t of [...(prev.tags ?? []), ...(next.tags ?? [])]) {
    const clean = t.trim();
    if (!clean) continue;
    const k = clean.toLocaleLowerCase();
    if (!seen.has(k)) {
      seen.add(k);
      mergedTags.push(clean);
    }
  }
  const channelName =
    /-\s*topic\s*$/i.test(next.channelName) && !/-\s*topic\s*$/i.test(prev.channelName)
      ? next.channelName
      : /-\s*topic\s*$/i.test(prev.channelName)
        ? prev.channelName
        : next.channelName || prev.channelName;
  const mergedStructuredInfo = mergeStructuredVideoInfo(prev.structuredInfo, next.structuredInfo);
  const rank = mergeVisibilityRank(prev, next);
  return {
    ...prev,
    ...next,
    seedVideoId: next.seedVideoId ?? prev.seedVideoId,
    title: next.title || prev.title,
    channelName,
    description:
      (next.description?.length ?? 0) >= (prev.description?.length ?? 0)
        ? next.description
        : prev.description,
    tags: mergedTags.length > 0 ? mergedTags : undefined,
    category: next.category ?? prev.category,
    structuredInfo: mergedStructuredInfo.length > 0 ? mergedStructuredInfo : undefined,
    isLive: Boolean(prev.isLive || next.isLive) || undefined,
    isMix: Boolean(prev.isMix || next.isMix) || undefined,
    isOfficialMusicTrack:
      Boolean(prev.isOfficialMusicTrack || next.isOfficialMusicTrack) || undefined,
    isAgeRestricted:
      Boolean(prev.isAgeRestricted || next.isAgeRestricted) || undefined,
    priority: rank.priority,
    visualOrder: rank.visualOrder,
    scanGen: rank.scanGen,
  };
}

function sortJobQueue(): void {
  workerState.jobQueue.sort((a, b) =>
    compareEvalQueueItems(
      {
        priority: a.priority,
        scanGen: a.scanGen,
        visualOrder: a.visualOrder,
        enqueueSeq: a.enqueueSeq ?? 0,
      },
      {
        priority: b.priority,
        scanGen: b.scanGen,
        visualOrder: b.visualOrder,
        enqueueSeq: b.enqueueSeq ?? 0,
      }
    )
  );
}

export function enqueueJob(job: QueuedJob): void {
  const incomingSeq = job.enqueueSeq ?? workerState.nextWorkerEnqueueSeq++;
  job.enqueueSeq = incomingSeq;
  const queue = workerState.jobQueue;

  // Drop stale duplicate live frame jobs for same videoId so live sampling never backs up
  if (job.message.type === 'EVALUATE_FRAME_JOB') {
    for (let i = queue.length - 1; i >= 0; i--) {
      const existing = queue[i].message;
      if (
        existing.type === 'EVALUATE_FRAME_JOB' &&
        existing.tabId === job.tabId &&
        existing.videoId === job.message.videoId
      ) {
        queue.splice(i, 1);
      }
    }
  } else if (job.message.type === 'EVALUATE_CAPTIONS_JOB') {
    for (let i = queue.length - 1; i >= 0; i--) {
      const existing = queue[i].message;
      if (
        (existing.type === 'EVALUATE_CAPTIONS_JOB' ||
          existing.type === 'WATCH_CAPTION_SEMANTIC_CHUNK') &&
        existing.tabId === job.tabId &&
        existing.videoId === job.message.videoId
      ) {
        queue.splice(i, 1);
      }
    }
  } else if (job.message.type === 'EVALUATE_LIVE_CAPTION_JOB') {
    for (let i = queue.length - 1; i >= 0; i--) {
      const existing = queue[i].message;
      if (
        existing.type === 'EVALUATE_LIVE_CAPTION_JOB' &&
        existing.tabId === job.tabId &&
        existing.videoId === job.message.videoId
      ) {
        queue.splice(i, 1);
      }
    }
  } else if (job.message.type === 'EVALUATE_VIDEO_JOB') {
    const incoming = job.message;
    for (let i = 0; i < queue.length; i++) {
      const existingJob = queue[i];
      const existing = existingJob.message;
      if (
        existing.type === 'EVALUATE_VIDEO_JOB' &&
        existing.tabId === incoming.tabId &&
        existing.video.videoId === incoming.video.videoId &&
        existing.ruleSetHash === incoming.ruleSetHash
      ) {
        const prevGen = existingJob.scanGen ?? 0;
        const nextGen = job.scanGen ?? 0;
        const mergedVideo = mergeQueuedVideoInputs(existing.video, incoming.video);
        existingJob.message = {
          ...incoming,
          video: mergedVideo,
          workerPriority: incoming.workerPriority ?? existing.workerPriority,
          thumbnailBase64: incoming.thumbnailBase64 ?? existing.thumbnailBase64,
          resetSettled: Boolean(existing.resetSettled || incoming.resetSettled) || undefined,
        };
        existingJob.priority =
          nextGen > prevGen ? job.priority : Math.min(existingJob.priority, job.priority);
        existingJob.scanGen = mergedVideo.scanGen ?? (nextGen > prevGen ? job.scanGen : existingJob.scanGen);
        existingJob.visualOrder = mergedVideo.visualOrder ?? existingJob.visualOrder;
        existingJob.enqueuedAt = job.enqueuedAt;
        if (nextGen > prevGen || job.priority < existingJob.priority) {
          existingJob.enqueueSeq = incomingSeq;
        }
        sortJobQueue();
        void drainQueue();
        return;
      }
    }
  } else if (job.message.type === 'EVALUATE_VIDEO_VISUAL_JOB') {
    const incoming = job.message;
    for (let i = 0; i < queue.length; i++) {
      const existingJob = queue[i];
      const existing = existingJob.message;
      if (
        existing.type === 'EVALUATE_VIDEO_VISUAL_JOB' &&
        existing.tabId === incoming.tabId &&
        existing.video.videoId === incoming.video.videoId &&
        existing.ruleSetHash === incoming.ruleSetHash
      ) {
        const prevGen = existingJob.scanGen ?? 0;
        const nextGen = job.scanGen ?? 0;
        const mergedVideo = mergeQueuedVideoInputs(existing.video, incoming.video);
        existingJob.message = {
          ...incoming,
          video: mergedVideo,
          workerPriority: incoming.workerPriority ?? existing.workerPriority,
          thumbnailBase64: incoming.thumbnailBase64 || existing.thumbnailBase64,
        };
        existingJob.priority =
          nextGen > prevGen ? job.priority : Math.min(existingJob.priority, job.priority);
        existingJob.scanGen = mergedVideo.scanGen ?? (nextGen > prevGen ? job.scanGen : existingJob.scanGen);
        existingJob.visualOrder = mergedVideo.visualOrder ?? existingJob.visualOrder;
        existingJob.enqueuedAt = job.enqueuedAt;
        if (nextGen > prevGen || job.priority < existingJob.priority) {
          existingJob.enqueueSeq = incomingSeq;
        }
        sortJobQueue();
        void drainQueue();
        return;
      }
    }
  } else if (job.message.type === 'EVALUATE_VIDEO_CAPTIONS_JOB') {
    const incoming = job.message;
    for (let i = 0; i < queue.length; i++) {
      const existingJob = queue[i];
      const existing = existingJob.message;
      if (
        existing.type === 'EVALUATE_VIDEO_CAPTIONS_JOB' &&
        existing.tabId === incoming.tabId &&
        existing.video.videoId === incoming.video.videoId &&
        existing.ruleSetHash === incoming.ruleSetHash
      ) {
        const prevGen = existingJob.scanGen ?? 0;
        const nextGen = job.scanGen ?? 0;
        const mergedVideo = mergeQueuedVideoInputs(existing.video, incoming.video);
        existingJob.message = {
          ...incoming,
          video: mergedVideo,
          workerPriority: incoming.workerPriority ?? existing.workerPriority,
          captionSegments:
            incoming.captionSegments.length >= existing.captionSegments.length
              ? incoming.captionSegments
              : existing.captionSegments,
        };
        existingJob.priority =
          nextGen > prevGen ? job.priority : Math.min(existingJob.priority, job.priority);
        existingJob.scanGen = mergedVideo.scanGen ?? (nextGen > prevGen ? job.scanGen : existingJob.scanGen);
        existingJob.visualOrder = mergedVideo.visualOrder ?? existingJob.visualOrder;
        existingJob.enqueuedAt = job.enqueuedAt;
        if (nextGen > prevGen || job.priority < existingJob.priority) {
          existingJob.enqueueSeq = incomingSeq;
        }
        sortJobQueue();
        void drainQueue();
        return;
      }
    }
  }

  queue.push(job);
  sortJobQueue();

  // Bound per-tab queued CLIP visual jobs and card caption jobs so scrolling past hundreds of
  // results never builds up a multi-minute off-screen backlog behind the user's current viewport.
  if (
    job.message.type === 'EVALUATE_VIDEO_VISUAL_JOB' ||
    job.message.type === 'EVALUATE_VIDEO_CAPTIONS_JOB'
  ) {
    const targetType = job.message.type;
    let tabTypeCount = 0;
    for (let i = 0; i < queue.length; i++) {
      if (queue[i].tabId === job.tabId && queue[i].message.type === targetType) {
        tabTypeCount++;
        if (tabTypeCount > MAX_VISUAL_QUEUE_PER_TAB) {
          queue.splice(i, 1);
          i--;
        }
      }
    }
  }

  void drainQueue();
}

async function processJob(job: QueuedJob): Promise<void> {
  const { message } = job;

  if (message.type === 'TEST_RULE_PREVIEW') {
    await handleRuleTest(message, job.sandboxGen);
    return;
  }

  if (isVideoEvalBlockedByModelLoad()) {
    return;
  }

  switch (message.type) {
    case 'EVALUATE_VIDEO_JOB':
      await processVideoJobBatch([
        job as QueuedJob & {
          message: Extract<SwToOffscreenMessage, { type: 'EVALUATE_VIDEO_JOB' }>;
        },
      ]);
      return;

    case 'EVALUATE_VIDEO_VISUAL_JOB':
      await processVideoVisualJob(message);
      return;

    case 'EVALUATE_VIDEO_CAPTIONS_JOB':
      await processVideoCaptionsJob(message);
      return;

    case 'EVALUATE_CAPTIONS_JOB':
    case 'WATCH_CAPTION_SEMANTIC_CHUNK':
      await processWatchCaptionsJob(message, enqueueJob);
      return;

    case 'EVALUATE_LIVE_CAPTION_JOB':
      await processLiveCaptionJob(message);
      return;

    case 'EVALUATE_FRAME_JOB':
      await processWatchFrameJob(message);
      return;
  }
}

export async function drainQueue(): Promise<void> {
  if (workerState.processingQueue) return;
  workerState.processingQueue = true;

  try {
    while (workerState.jobQueue.length > 0) {
      const next = workerState.jobQueue.shift()!;
      if (next.message.type !== 'TEST_RULE_PREVIEW' && isVideoEvalBlockedByModelLoad()) {
        continue;
      }
      if (next.message.type === 'EVALUATE_VIDEO_JOB') {
        const batch: Array<
          QueuedJob & { message: Extract<SwToOffscreenMessage, { type: 'EVALUATE_VIDEO_JOB' }> }
        > = [
          next as QueuedJob & {
            message: Extract<SwToOffscreenMessage, { type: 'EVALUATE_VIDEO_JOB' }>;
          },
        ];
        // Strictly preserve priority boundaries and keep the very first active/top-visible cards
        // responsive without waiting for off-screen cards to pad the micro-batch.
        const maxBatchJobs =
          next.priority === 0
            ? 1
            : next.priority === 2 &&
                (next.visualOrder ?? 99) < 4 &&
                workerState.engine?.textBackend === 'wasm'
              ? 2
              : workerState.engine?.textBackend === 'wasm'
                ? workerState.engine.wasmThreads > 1
                  ? 3
                  : 2
                : MICRO_BATCH_MAX_JOBS;
        while (batch.length < maxBatchJobs && workerState.jobQueue.length > 0) {
          const head = workerState.jobQueue[0];
          if (
            head.message.type === 'EVALUATE_VIDEO_JOB' &&
            head.priority === next.priority &&
            head.message.ruleSetHash === next.message.ruleSetHash
          ) {
            batch.push(
              workerState.jobQueue.shift()! as QueuedJob & {
                message: Extract<SwToOffscreenMessage, { type: 'EVALUATE_VIDEO_JOB' }>;
              }
            );
          } else {
            break;
          }
        }

        let processedCount = 0;
        try {
          processedCount = await processVideoJobBatch(batch);
        } catch (err) {
          workerDiag.log('eval', 'warn', 'worker_job_error', `Job EVALUATE_VIDEO_JOB batch failed`, {
            jobType: 'EVALUATE_VIDEO_JOB',
            batchSize: batch.length,
            error: err instanceof Error ? err : String(err),
          });
          console.warn('[ytai-worker] Video job batch error:', err);
          processedCount = batch.length;
        } finally {
          workerState.completedJobsCount += Math.max(1, processedCount);
        }
      } else {
        try {
          await processJob(next);
        } catch (err) {
          workerDiag.log('eval', 'warn', 'worker_job_error', `Job ${next.message.type} failed`, {
            jobType: next.message.type,
            tabId: next.tabId,
            error: err instanceof Error ? err : String(err),
          });
          console.warn('[ytai-worker] Job processing error:', next.message.type, err);
        } finally {
          workerState.completedJobsCount++;
        }
      }
      // Yield a macrotask between batches so high-priority Sandbox previews, cancellations,
      // and rule updates are ingested by self.onmessage immediately without waiting on backlog.
      if (workerState.jobQueue.length > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }
  } finally {
    workerState.processingQueue = false;
    if (workerState.jobQueue.length > 0) {
      void drainQueue();
    }
  }
}
