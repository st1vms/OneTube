import type { ModelStatus } from '../shared/types';

export const WORKER_LIVENESS_INITIAL_DELAY_MS = 15_000;
export const WORKER_PING_TIMEOUT_MS = 15_000;
export const WORKER_PING_RETRY_DELAY_MS = 10_000;
export const WORKER_PING_MAX_CONSECUTIVE_TIMEOUTS = 2;

export const WORKER_QUEUE_STALL_READY_MS = 90_000;
export const WORKER_QUEUE_STALL_BUSY_MS = 180_000;

export const OFFSCREEN_READY_RETRY_MS = 4_500;
export const OFFSCREEN_READY_RECOVERY_MS = 15_000;

export function decideWorkerPingTimeout(missedPings: number): 'retry' | 'recover' {
  return missedPings >= WORKER_PING_MAX_CONSECUTIVE_TIMEOUTS ? 'recover' : 'retry';
}

export function shouldOffscreenAutoReconnectOnDisconnect(input: {
  modelState: ModelStatus['state'] | null;
  pendingOutboundCount: number;
}): boolean {
  return (
    input.pendingOutboundCount > 0 ||
    input.modelState === 'downloading' ||
    input.modelState === 'loading' ||
    input.modelState === 'deleting'
  );
}

export function decideWorkerPongStall(input: {
  processingQueue: boolean;
  stalledMs: number;
  modelState: ModelStatus['state'];
}): 'ok' | 'recover' {
  if (
    !input.processingQueue ||
    input.modelState === 'downloading' ||
    input.modelState === 'paused'
  ) {
    return 'ok';
  }
  const maxAllowedStallMs =
    input.modelState === 'loading' || input.modelState === 'deleting'
      ? WORKER_QUEUE_STALL_BUSY_MS
      : WORKER_QUEUE_STALL_READY_MS;
  return input.stalledMs >= maxAllowedStallMs ? 'recover' : 'ok';
}
