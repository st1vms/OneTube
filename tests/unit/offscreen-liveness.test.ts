import { describe, expect, it } from 'vitest';
import {
  decideWorkerPingTimeout,
  decideWorkerPongStall,
  shouldOffscreenAutoReconnectOnDisconnect,
  WORKER_PING_MAX_CONSECUTIVE_TIMEOUTS,
  WORKER_QUEUE_STALL_BUSY_MS,
  WORKER_QUEUE_STALL_READY_MS,
} from '../../src/background/offscreen-liveness';

describe('offscreen liveness policy', () => {
  it('retries on the first missed worker ping and only recovers after consecutive timeouts', () => {
    expect(WORKER_PING_MAX_CONSECUTIVE_TIMEOUTS).toBe(2);
    expect(decideWorkerPingTimeout(0)).toBe('retry');
    expect(decideWorkerPingTimeout(1)).toBe('retry');
    expect(decideWorkerPingTimeout(2)).toBe('recover');
    expect(decideWorkerPingTimeout(3)).toBe('recover');
  });

  it('never recovers while downloading, paused, or when queue is idle', () => {
    expect(
      decideWorkerPongStall({
        processingQueue: false,
        stalledMs: 600_000,
        modelState: 'ready',
      })
    ).toBe('ok');

    expect(
      decideWorkerPongStall({
        processingQueue: true,
        stalledMs: 300_000,
        modelState: 'downloading',
      })
    ).toBe('ok');

    expect(
      decideWorkerPongStall({
        processingQueue: true,
        stalledMs: 300_000,
        modelState: 'paused',
      })
    ).toBe('ok');
  });

  it('tolerates slow single-threaded WASM batches up to configured stall thresholds', () => {
    expect(WORKER_QUEUE_STALL_READY_MS).toBe(90_000);
    expect(WORKER_QUEUE_STALL_BUSY_MS).toBe(180_000);

    expect(
      decideWorkerPongStall({
        processingQueue: true,
        stalledMs: 60_000,
        modelState: 'ready',
      })
    ).toBe('ok');
    expect(
      decideWorkerPongStall({
        processingQueue: true,
        stalledMs: 90_000,
        modelState: 'ready',
      })
    ).toBe('recover');

    expect(
      decideWorkerPongStall({
        processingQueue: true,
        stalledMs: 120_000,
        modelState: 'loading',
      })
    ).toBe('ok');
    expect(
      decideWorkerPongStall({
        processingQueue: true,
        stalledMs: 180_000,
        modelState: 'loading',
      })
    ).toBe('recover');
    expect(
      decideWorkerPongStall({
        processingQueue: true,
        stalledMs: 180_000,
        modelState: 'deleting',
      })
    ).toBe('recover');
  });

  it('stays passive on idle disconnect so suspended MV3 service workers do not wake in a loop', () => {
    for (const idleState of ['ready', 'not_downloaded', 'paused', 'error', 'uninitialized', null] as const) {
      expect(
        shouldOffscreenAutoReconnectOnDisconnect({
          modelState: idleState,
          pendingOutboundCount: 0,
        })
      ).toBe(false);
    }

    for (const busyState of ['downloading', 'loading', 'deleting'] as const) {
      expect(
        shouldOffscreenAutoReconnectOnDisconnect({
          modelState: busyState,
          pendingOutboundCount: 0,
        })
      ).toBe(true);
    }

    expect(
      shouldOffscreenAutoReconnectOnDisconnect({
        modelState: 'ready',
        pendingOutboundCount: 1,
      })
    ).toBe(true);
  });
});
