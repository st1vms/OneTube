import type { VideoCardInput } from './types';

/**
 * Unified non-inverting priority ladder shared between Service Worker Pass 2 queues
 * and the Offscreen inference worker queue.
 *
 * Lower numbers execute strictly first:
 *  -100: Live Rule Sandbox preview
 *     0: Active Short (0) / Watch metadata (0) — Pass 1
 *     1: Watch live captions / captions / video frames
 *     2: Currently visible viewport cards (1) & next preloaded Shorts (1) — Pass 1
 *     3: Active Short (0) & currently visible cards (1) — Pass 2A metadata/attribution
 *     4: Active Short (0) & currently visible cards (1) — Pass 2B visual & Pass 2C captions
 *     5: Near-viewport cards (2) & Shorts sequence lookahead (2) — Pass 1
 *     6: Near-viewport (2) & Shorts sequence (2) — Pass 2A metadata/attribution
 *     7: Near-viewport (2) & Shorts sequence (2) — Pass 2B visual & Pass 2C captions
 *    10: Far off-screen / passed cards (3) — Pass 1
 *   15+: Already-masked secondary rechecks & off-screen Pass 2
 */
export function mapPass1WorkerPriority(cardPriority: number): number {
  if (cardPriority <= 0) return 0;
  if (cardPriority === 1) return 2;
  if (cardPriority === 2) return 5;
  return 10;
}

export function mapPass2MetaWorkerPriority(cardPriority: number, alreadyMasked: boolean): number {
  if (alreadyMasked) {
    return 15 + Math.max(0, cardPriority);
  }
  if (cardPriority <= 1) return 3;
  if (cardPriority === 2) return 6;
  return 16;
}

export function mapPass2SecondaryWorkerPriority(
  cardPriority: number,
  alreadyMasked: boolean
): number {
  if (alreadyMasked) {
    return 18 + Math.max(0, cardPriority);
  }
  if (cardPriority <= 1) return 4;
  if (cardPriority === 2) return 7;
  return 19;
}

export interface EvalQueueSortableItem {
  priority: number;
  masked?: boolean;
  scanGen?: number;
  visualOrder?: number;
  enqueueSeq: number;
}

/**
 * Deterministic queue comparator that avoids wall-clock bucket inversion while
 * keeping the current scroll viewport (`scanGen`) strictly ordered top-to-bottom (`visualOrder`).
 */
export function compareEvalQueueItems(
  a: EvalQueueSortableItem,
  b: EvalQueueSortableItem,
  options?: { alwaysPreferNewerScanGen?: boolean }
): number {
  const aMasked = Boolean(a.masked);
  const bMasked = Boolean(b.masked);
  if (aMasked !== bMasked) {
    return aMasked ? 1 : -1;
  }

  if (a.priority !== b.priority) {
    return a.priority - b.priority;
  }

  const aGen = a.scanGen ?? 0;
  const bGen = b.scanGen ?? 0;
  const shouldPreemptOlderScan =
    options?.alwaysPreferNewerScanGen || a.priority >= 0;
  if (shouldPreemptOlderScan && aGen !== bGen) {
    return bGen - aGen;
  }

  const aOrder = a.visualOrder ?? Number.MAX_SAFE_INTEGER;
  const bOrder = b.visualOrder ?? Number.MAX_SAFE_INTEGER;
  if (aOrder !== bOrder) {
    return aOrder - bOrder;
  }

  if (aGen !== bGen) {
    return bGen - aGen;
  }

  return a.enqueueSeq - b.enqueueSeq;
}

/**
 * Merges live visibility metadata (`priority`, `visualOrder`, `scanGen`) when combining
 * queued video updates so newly scrolled-in cards promote and scrolled-past cards demote.
 */
export function mergeVisibilityRank(
  prev: Pick<VideoCardInput, 'priority' | 'visualOrder' | 'scanGen'>,
  next: Pick<VideoCardInput, 'priority' | 'visualOrder' | 'scanGen'>
): Pick<VideoCardInput, 'priority' | 'visualOrder' | 'scanGen'> {
  const prevGen = prev.scanGen ?? 0;
  const nextGen = next.scanGen ?? 0;
  if (nextGen > prevGen) {
    return {
      priority: next.priority,
      visualOrder: next.visualOrder,
      scanGen: next.scanGen,
    };
  }
  if (nextGen < prevGen) {
    return {
      priority: prev.priority,
      visualOrder: prev.visualOrder,
      scanGen: prev.scanGen,
    };
  }
  const priority = Math.min(prev.priority, next.priority);
  let visualOrder: number | undefined;
  if (next.priority < prev.priority) {
    visualOrder = next.visualOrder ?? prev.visualOrder;
  } else if (prev.priority < next.priority) {
    visualOrder = prev.visualOrder ?? next.visualOrder;
  } else if (prev.visualOrder !== undefined && next.visualOrder !== undefined) {
    visualOrder = Math.min(prev.visualOrder, next.visualOrder);
  } else {
    visualOrder = next.visualOrder ?? prev.visualOrder;
  }
  return {
    priority,
    visualOrder,
    scanGen: next.scanGen ?? prev.scanGen,
  };
}
