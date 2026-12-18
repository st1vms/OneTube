import type { RuleMatch, VideoCardInput, VideoEvaluationResult } from '../../../shared/types';
import { isYouTubeShortCardElement, type ShelfMountPoint } from '../../selectors';

export type ShelfLayoutMode = 'grid' | 'search-list' | 'vertical';

export interface ShelfItemRecord {
  card: VideoCardInput;
  result: VideoEvaluationResult;
  originalElement: HTMLElement;
  originalElements: Set<HTMLElement>;
  orderIndex: number;
  signature: string;
}

export interface NativeCardRelocation {
  videoId: string;
  el: HTMLElement;
  anchor: Comment;
  originalParent: Node;
  parentShelfWrap: HTMLElement | null;
  fallbackGridContents: HTMLElement | null;
  slotEl: HTMLDivElement;
  nativeHostEl: HTMLDivElement;
  footerEl: HTMLDivElement;
  renderSig: string;
}

export interface ActiveHoverPreview {
  videoId: string;
  previewVideoId: string;
  baseVideoUrl: string;
  thumbWrap: HTMLDivElement;
  thumbLink: HTMLAnchorElement;
  imageDelayTimer: number | null;
  frameCycleTimer: number | null;
  previewImgEl: HTMLImageElement | null;
  progressTrackEl: HTMLDivElement | null;
  progressBarEl: HTMLDivElement | null;
}

export interface HighlightShelfOptions {
  orientation: 'horizontal' | 'vertical';
  layoutMode?: () => ShelfLayoutMode;
  mountResolver: () => HTMLElement | ShelfMountPoint | null;
  deduplicateOriginal?: () => boolean;
  maxDisplayedItems?: () => number;
  onOpenNativeMenu?: (
    sourceCard: HTMLElement,
    anchorBtn: HTMLElement,
    card: Pick<VideoCardInput, 'videoId' | 'channelName' | 'channelUrl'>
  ) => void;
}

export const PARENT_SHELF_SELECTOR = [
  'grid-shelf-view-model',
  'ytd-reel-shelf-renderer',
  'ytd-shelf-renderer',
  'ytd-rich-shelf-renderer',
].join(', ');

export const NATIVE_REPARENTABLE_CARD_SELECTOR = [
  'ytd-rich-item-renderer',
  'ytd-video-renderer',
  'ytd-radio-renderer',
  'ytd-playlist-renderer',
  'ytd-grid-video-renderer',
  'ytd-grid-radio-renderer',
  'ytd-grid-playlist-renderer',
  'ytd-playlist-video-renderer',
  'ytd-compact-video-renderer',
  'ytd-compact-radio-renderer',
  'ytd-compact-playlist-renderer',
  'yt-lockup-view-model',
].join(', ');

export const TOAST_BACKOFF_BASE_MS = 4000;
export const TOAST_BACKOFF_MAX_MS = 30000;
export const HEADER_SAFE_OFFSET_PX = 56;
export const PREVIEW_IMAGE_DELAY_MS = 180;
export const PREVIEW_FRAME_CYCLE_MS = 900;
export const VALID_YT_VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

const HOVER_ISOLATION_EVENTS = [
  'mouseover',
  'mouseenter',
  'mousemove',
  'pointerover',
  'pointerenter',
  'pointermove',
] as const;

export function isolateHoverEvents(el: HTMLElement): void {
  for (const evName of HOVER_ISOLATION_EVENTS) {
    el.addEventListener(evName, (e) => {
      e.stopPropagation();
    });
  }
}

export function moveDomNode(parent: Node, node: Node, beforeNode: Node | null): void {
  const ref = beforeNode && beforeNode.parentNode === parent ? beforeNode : null;
  if (node.parentNode === parent && node.nextSibling === ref) {
    return;
  }
  const parentWithMove = parent as Node & {
    moveBefore?: (movedNode: Node, referenceNode: Node | null) => void;
  };
  if (
    typeof parentWithMove.moveBefore === 'function' &&
    (node as Element).isConnected &&
    (parent as Element).isConnected
  ) {
    try {
      parentWithMove.moveBefore(node, ref);
      return;
    } catch {
      // Fall back to insertBefore if moveBefore is unsupported for this node pair
    }
  }
  parent.insertBefore(node, ref);
}

export function canReparentNativeCard(
  card: VideoCardInput,
  el: HTMLElement | null | undefined,
  shelfEl: HTMLElement | null
): boolean {
  if (!el || !el.isConnected || !el.parentNode) return false;
  if (isYouTubeShortCardElement(el, card.videoUrl)) return false;
  if (!el.matches(NATIVE_REPARENTABLE_CARD_SELECTOR)) return false;
  if (shelfEl && el.contains(shelfEl)) return false;
  return true;
}

export function setDedupedState(el: HTMLElement, deduped: boolean): void {
  // Never hide original cards inside YouTube Search Results (<ytd-search>) — doing so
  // empties Shorts shelves and triggers YouTube's infinite-scroll continuation loop.
  const effectiveDeduped = deduped && !el.closest('ytd-search');
  if (effectiveDeduped) {
    if (el.getAttribute('data-ytai-deduped') !== 'true') {
      el.setAttribute('data-ytai-deduped', 'true');
    }
  } else if (el.hasAttribute('data-ytai-deduped')) {
    el.removeAttribute('data-ytai-deduped');
  }
}

export function clearInlineDecorationsFromNativeCard(el: HTMLElement): void {
  if (el.hasAttribute('data-ytai-deduped')) {
    el.removeAttribute('data-ytai-deduped');
  }
  if (el.hasAttribute('data-ytai-inline-highlight')) {
    el.removeAttribute('data-ytai-inline-highlight');
    el.style.removeProperty('--ytai-glow-color');
  }
  const inlinePill = el.querySelector(':scope > [data-ytai-role="inline-pill"]');
  if (inlinePill) {
    inlinePill.remove();
  }
  if (el.hasAttribute('data-ytai-masked')) {
    el.removeAttribute('data-ytai-masked');
  }
  const maskOverlay = el.querySelector(':scope > [data-ytai-role="mask-overlay"]');
  if (maskOverlay) {
    maskOverlay.remove();
  }
  if (el.hasAttribute('data-ytai-revealed-blocked')) {
    el.removeAttribute('data-ytai-revealed-blocked');
  }
  delete el.dataset.ytaiRevealedSig;
  for (const node of el.querySelectorAll(
    ':scope > [data-ytai-role="rehide-chip"], :scope > [data-ytai-role="revealed-filter-pills"]'
  )) {
    node.remove();
  }
}

/**
 * Returns all distinct matched highlighter rules for a video, deduplicated by `ruleId`
 * (keeping the highest-scoring match per rule) and sorted descending by confidence score.
 */
export function getMatchedHighlighters(result: VideoEvaluationResult): RuleMatch[] {
  const byRuleId = new Map<string, RuleMatch>();
  for (const m of result.allMatches) {
    if (m.ruleType !== 'highlighter') continue;
    const prev = byRuleId.get(m.ruleId);
    if (!prev || m.score > prev.score) {
      byRuleId.set(m.ruleId, m);
    }
  }
  if (byRuleId.size === 0 && result.topHighlighter) {
    byRuleId.set(result.topHighlighter.ruleId, result.topHighlighter);
  }
  return [...byRuleId.values()].sort((a, b) => b.score - a.score);
}

export function computeShelfItemSignature(
  card: VideoCardInput,
  result: VideoEvaluationResult
): string {
  // Deliberately exclude card.thumbnailUrl so YouTube lazy-loading/hover thumbnail swaps
  // never tear down and flash already-rendered shelf cards.
  const hlSig = getMatchedHighlighters(result)
    .map(
      (m) =>
        `${m.ruleId}:${m.ruleName}:${Math.round(m.score * 100)}:${m.glowColor ?? ''}:${m.matchSource ?? ''}:${m.matchedExcerpt ?? ''}:${m.matchDetail ?? ''}`
    )
    .join(',');
  return [card.videoId, card.title, result.ruleSetHash, hlSig].join('|');
}

export function normalizeMountPoint(
  resolved: HTMLElement | ShelfMountPoint | null
): ShelfMountPoint | null {
  if (!resolved) return null;
  if ('parent' in resolved) {
    return resolved;
  }
  return { parent: resolved, insertBefore: resolved.firstElementChild };
}

export function resolvePreviewVideoId(card: VideoCardInput): string | null {
  if (card.isLive) return null;
  if (VALID_YT_VIDEO_ID_RE.test(card.videoId)) return card.videoId;
  if (card.seedVideoId && VALID_YT_VIDEO_ID_RE.test(card.seedVideoId)) return card.seedVideoId;
  return null;
}

/**
 * Shelf ordering:
 * 1. Videos matching the most distinct highlight rules rank first.
 * 2. Within the same rule count, videos whose rules are RAREST across the whole shelf
 *    come next (least frequent -> most frequent), so a lone match of a specific rule is
 *    never buried below dozens of matches of a very common rule.
 * 3. Videos with the same rule combination stay grouped together; groups with equal
 *    rarity are ordered by their best combined confidence.
 * 4. Inside a group: highest combined confidence, then top score, then arrival order.
 */
export function sortShelfEntries(items: Iterable<ShelfItemRecord>): ShelfItemRecord[] {
  const entries = [...items].map((record) => {
    const hl = getMatchedHighlighters(record.result);
    const ruleIds = [...new Set(hl.map((m) => m.ruleId))].sort();
    return {
      record,
      hl,
      ruleIds,
      groupKey: ruleIds.join('\u0000'),
      total: hl.reduce((sum, m) => sum + m.score, 0),
      top: hl[0]?.score ?? record.result.topHighlighter?.score ?? 0,
      rarity: [] as number[],
    };
  });

  // How many shelf videos matched each highlight rule
  const ruleFrequency = new Map<string, number>();
  for (const e of entries) {
    for (const id of e.ruleIds) {
      ruleFrequency.set(id, (ruleFrequency.get(id) ?? 0) + 1);
    }
  }

  // Best combined confidence per rule-combination group (keeps groups contiguous)
  const groupBest = new Map<string, number>();
  for (const e of entries) {
    e.rarity = e.ruleIds.map((id) => ruleFrequency.get(id) ?? 0).sort((x, y) => x - y);
    groupBest.set(e.groupKey, Math.max(groupBest.get(e.groupKey) ?? 0, e.total));
  }

  entries.sort((a, b) => {
    // 1. Most matched rules first
    if (b.hl.length !== a.hl.length) return b.hl.length - a.hl.length;
    // 2. Rarest rules first (lexicographic over ascending rule frequencies)
    const len = Math.min(a.rarity.length, b.rarity.length);
    for (let i = 0; i < len; i++) {
      if (a.rarity[i] !== b.rarity[i]) return a.rarity[i] - b.rarity[i];
    }
    // 3. Keep identical rule combinations grouped; stronger groups first
    if (a.groupKey !== b.groupKey) {
      const bestA = groupBest.get(a.groupKey) ?? 0;
      const bestB = groupBest.get(b.groupKey) ?? 0;
      if (Math.abs(bestB - bestA) > 1e-9) return bestB - bestA;
      return a.groupKey < b.groupKey ? -1 : 1;
    }
    // 4. Within a group: combined confidence, top score, arrival order
    if (Math.abs(b.total - a.total) > 1e-9) return b.total - a.total;
    if (b.top !== a.top) return b.top - a.top;
    return a.record.orderIndex - b.record.orderIndex;
  });

  return entries.map((e) => e.record);
}
