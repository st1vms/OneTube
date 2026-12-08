import { formatMatchReason } from '../../shared/match-reason';
import type { RuleMatch, VideoCardInput, VideoEvaluationResult } from '../../shared/types';
import {
  findNativeCardMenuButton,
  isInsideHiddenYouTubePage,
  YT_SELECTORS,
  type ShelfMountPoint,
} from '../selectors';
import { createContentIcon } from './icons';
import {
  createFilterRulePill,
  createMaskOverlayElement,
  createRehideChipButton,
  getMatchedFilters,
} from './mask-overlay';
import {
  dismissDisconnectedTagTooltip,
  getReadablePillTextColor,
  hideTagTooltip,
  showTagTooltip,
} from './tag-tooltip';

export { getReadablePillTextColor, hideTagTooltip, showTagTooltip };

export interface ShelfItemRecord {
  card: VideoCardInput;
  result: VideoEvaluationResult;
  originalElement: HTMLElement;
  originalElements: Set<HTMLElement>;
  orderIndex: number;
  signature: string;
}

const PARENT_SHELF_SELECTOR = [
  'grid-shelf-view-model',
  'ytd-reel-shelf-renderer',
  'ytd-shelf-renderer',
  'ytd-rich-shelf-renderer',
].join(', ');

function syncParentShelfEmptyState(cardEl: HTMLElement): void {
  const shelfWrap = cardEl.closest<HTMLElement>(PARENT_SHELF_SELECTOR);
  if (!shelfWrap) return;
  const cards = shelfWrap.querySelectorAll<HTMLElement>(YT_SELECTORS.feedCards);
  let totalTopLevel = 0;
  let dedupedTopLevel = 0;
  for (const c of cards) {
    if (c.parentElement?.closest(YT_SELECTORS.feedCards)) continue;
    totalTopLevel++;
    if (c.getAttribute('data-ytai-deduped') === 'true') {
      dedupedTopLevel++;
    }
  }
  if (totalTopLevel > 0 && dedupedTopLevel === totalTopLevel) {
    shelfWrap.setAttribute('data-ytai-empty-shelf', 'true');
  } else {
    shelfWrap.removeAttribute('data-ytai-empty-shelf');
  }
}

function setDedupedState(el: HTMLElement, deduped: boolean): void {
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
  syncParentShelfEmptyState(el);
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

function computeShelfItemSignature(card: VideoCardInput, result: VideoEvaluationResult): string {
  // Deliberately exclude card.thumbnailUrl so YouTube lazy-loading/hover thumbnail swaps
  // never tear down and flash already-rendered shelf cards.
  const hlSig = getMatchedHighlighters(result)
    .map(
      (m) =>
        `${m.ruleId}:${m.ruleName}:${Math.round(m.score * 100)}:${m.glowColor ?? ''}:${m.matchSource ?? ''}:${m.matchedExcerpt ?? ''}:${m.matchDetail ?? ''}`
    )
    .join(',');
  const filterSig = result.topFilter
    ? getMatchedFilters(
        result.topFilter,
        result.allMatches.filter((m) => m.ruleType === 'filter')
      )
        .map(
          (m) =>
            `${m.ruleId}:${m.ruleName}:${Math.round(m.score * 100)}:${m.modality}:${m.matchSource ?? ''}:${m.matchedExcerpt ?? ''}:${m.matchDetail ?? ''}`
        )
        .join(',')
    : '';
  return [
    card.videoId,
    card.title,
    result.ruleSetHash,
    hlSig,
    filterSig,
  ].join('|');
}

function normalizeMountPoint(
  resolved: HTMLElement | ShelfMountPoint | null
): ShelfMountPoint | null {
  if (!resolved) return null;
  if ('parent' in resolved) {
    return resolved;
  }
  return { parent: resolved, insertBefore: resolved.firstElementChild };
}

const TOAST_BACKOFF_BASE_MS = 4000;
const TOAST_BACKOFF_MAX_MS = 30000;
const HEADER_SAFE_OFFSET_PX = 56;
const PREVIEW_IMAGE_DELAY_MS = 180;
const PREVIEW_EMBED_DELAY_MS = 450;
const PREVIEW_EMBED_TIMEOUT_MS = 4500;
const PREVIEW_FRAME_CYCLE_MS = 900;
const VALID_YT_VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const HOVER_ISOLATION_EVENTS = [
  'mouseover',
  'mouseenter',
  'mousemove',
  'pointerover',
  'pointerenter',
  'pointermove',
] as const;

interface ActiveHoverPreview {
  videoId: string;
  previewVideoId: string;
  baseVideoUrl: string;
  thumbWrap: HTMLDivElement;
  thumbLink: HTMLAnchorElement;
  imageDelayTimer: number | null;
  embedDelayTimer: number | null;
  embedTimeoutTimer: number | null;
  frameCycleTimer: number | null;
  previewImgEl: HTMLImageElement | null;
  iframeEl: HTMLIFrameElement | null;
  clickCoverEl: HTMLSpanElement | null;
  controlsEl: HTMLDivElement | null;
  volumeBtnEl: HTMLButtonElement | null;
  captionsBtnEl: HTMLButtonElement | null;
  progressTrackEl: HTMLDivElement | null;
  progressBarEl: HTMLDivElement | null;
  widgetId: number;
  embedPlaying: boolean;
  muted: boolean;
  captionsEnabled: boolean;
  captionLangCode: string | null;
  currentTimeSec: number;
  durationSec: number;
  messageListener: ((event: MessageEvent) => void) | null;
}

function buildResumeVideoUrl(baseUrl: string, currentTimeSec: number): string {
  if (!Number.isFinite(currentTimeSec) || currentTimeSec < 3) return baseUrl;
  try {
    const parsed = new URL(baseUrl, 'https://www.youtube.com');
    if (parsed.pathname === '/watch') {
      parsed.searchParams.set('t', `${Math.floor(currentTimeSec)}s`);
      return parsed.toString();
    }
  } catch {
    // Keep original URL
  }
  return baseUrl;
}

function resolvePreviewVideoId(card: VideoCardInput): string | null {
  if (card.isLive) return null;
  if (VALID_YT_VIDEO_ID_RE.test(card.videoId)) return card.videoId;
  if (card.seedVideoId && VALID_YT_VIDEO_ID_RE.test(card.seedVideoId)) return card.seedVideoId;
  return null;
}

export class HighlightShelfController {
  private readonly orientation: 'horizontal' | 'vertical';
  private readonly mountResolver: () => HTMLElement | ShelfMountPoint | null;
  private readonly deduplicateOriginal: () => boolean;
  private readonly maxDisplayedItems: () => number;
  private readonly onRevealConflict?: (videoId: string) => void;
  private readonly onRehideConflict?: (videoId: string) => void;
  private readonly onOpenNativeMenu?: (
    sourceCard: HTMLElement,
    anchorBtn: HTMLElement,
    card: Pick<VideoCardInput, 'videoId' | 'channelName' | 'channelUrl'>
  ) => void;
  private readonly shelfId: string;
  private readonly items = new Map<string, ShelfItemRecord>();
  private readonly revealedIds = new Set<string>();
  private readonly renderedCards = new Map<string, { el: HTMLDivElement; renderSig: string }>();

  private shelfEl: HTMLDivElement | null = null;
  private countBadgeEl: HTMLSpanElement | null = null;
  private toggleBtnEl: HTMLButtonElement | null = null;
  private toggleBtnCollapsedState: boolean | null = null;
  private listEl: HTMLDivElement | null = null;
  private collapsed = false;
  private nextOrder = 0;
  private activePreview: ActiveHoverPreview | null = null;
  private previewWidgetSeq = 0;

  // Off-screen "new highlighted results" toast state (feed/results shelf & Watch Up Next sidebar shelf)
  private readonly unseenOffscreenIds = new Set<string>();
  private toastEl: HTMLDivElement | null = null;
  private toastLabelEl: HTMLSpanElement | null = null;
  private toastDotEl: HTMLSpanElement | null = null;
  private toastActionEl: HTMLSpanElement | null = null;
  private toastArrowDirection: 'up' | 'down' | null = null;
  private toastVisible = false;
  private dismissCount = 0;
  private cooldownUntil = 0;
  private reappearTimer: number | null = null;
  private lastAccentColor = '#38bdf8';
  private shelfVisibilityObserver: IntersectionObserver | null = null;
  private observedShelfEl: HTMLElement | null = null;
  private scrollListenerAttached = false;

  private readonly handleViewportCheck = (): void => {
    if (!this.shelfEl || !this.shelfEl.isConnected) return;
    if (this.isFullscreenActive()) {
      if (this.toastVisible) {
        this.hideToastDom();
      }
      return;
    }
    if (!this.isShelfOffscreen()) {
      this.resetToastState();
      return;
    }
    if (this.toastVisible) {
      this.syncToastContent();
    } else if (
      this.unseenOffscreenIds.size > 0 &&
      this.reappearTimer === null &&
      Date.now() >= this.cooldownUntil
    ) {
      this.showToast();
    }
  };

  constructor(options: {
    orientation: 'horizontal' | 'vertical';
    mountResolver: () => HTMLElement | ShelfMountPoint | null;
    deduplicateOriginal?: () => boolean;
    maxDisplayedItems?: () => number;
    onRevealConflict?: (videoId: string) => void;
    onRehideConflict?: (videoId: string) => void;
    onOpenNativeMenu?: (
      sourceCard: HTMLElement,
      anchorBtn: HTMLElement,
      card: Pick<VideoCardInput, 'videoId' | 'channelName' | 'channelUrl'>
    ) => void;
  }) {
    this.orientation = options.orientation;
    this.mountResolver = options.mountResolver;
    this.deduplicateOriginal = options.deduplicateOriginal ?? (() => true);
    this.maxDisplayedItems = options.maxDisplayedItems ?? (() => Number.POSITIVE_INFINITY);
    this.onRevealConflict = options.onRevealConflict;
    this.onRehideConflict = options.onRehideConflict;
    this.onOpenNativeMenu = options.onOpenNativeMenu;
    this.shelfId =
      options.orientation === 'horizontal'
        ? 'ytai-feed-highlight-shelf'
        : 'ytai-sidebar-highlight-shelf';
  }

  public upsertHighlighted(
    card: VideoCardInput,
    result: VideoEvaluationResult,
    originalElement: HTMLElement,
    allElements?: Iterable<HTMLElement>
  ): void {
    const signature = computeShelfItemSignature(card, result);
    const existing = this.items.get(card.videoId);
    const shouldDedup = this.deduplicateOriginal();

    const elemSet = existing ? existing.originalElements : new Set<HTMLElement>();
    // Prune disconnected elements
    for (const prevEl of [...elemSet]) {
      if (!prevEl.isConnected) {
        elemSet.delete(prevEl);
      }
    }
    elemSet.add(originalElement);
    if (allElements) {
      for (const el of allElements) {
        if (el.isConnected) elemSet.add(el);
      }
    }

    for (const el of elemSet) {
      setDedupedState(el, shouldDedup);
    }

    // Idempotent: avoid touching shelf DOM if nothing changed and shelf is visibly mounted at the target slot
    const mountPoint = normalizeMountPoint(this.mountResolver());
    const isAtTargetSlot =
      !mountPoint ||
      (this.shelfEl?.parentElement === mountPoint.parent &&
        (mountPoint.insertBefore === null
          ? this.shelfEl.nextElementSibling === null
          : this.shelfEl.nextElementSibling === mountPoint.insertBefore ||
            (mountPoint.insertBefore === this.shelfEl &&
              this.shelfEl === mountPoint.parent.firstElementChild)));
    const isShelfHealthy =
      Boolean(this.shelfEl?.isConnected) &&
      !isInsideHiddenYouTubePage(this.shelfEl!) &&
      isAtTargetSlot;
    if (existing && existing.signature === signature && isShelfHealthy) {
      existing.originalElement = originalElement;
      const nextDuration = card.durationText || existing.card.durationText;
      const nextMeta = card.metaText || existing.card.metaText;
      if (nextDuration !== existing.card.durationText || nextMeta !== existing.card.metaText) {
        existing.card = {
          ...existing.card,
          durationText: nextDuration,
          metaText: nextMeta,
        };
      }
      if (card.channelUrl || card.animatedPreviewUrl) {
        this.updateCardInteractionMeta(card.videoId, {
          channelUrl: card.channelUrl,
          animatedPreviewUrl: card.animatedPreviewUrl,
        });
      }
      this.syncCardHydratedFields(card.videoId);
      return;
    }

    const isBrandNewItem = !existing;
    const mergedCard: VideoCardInput = existing
      ? {
          ...card,
          durationText: card.durationText || existing.card.durationText,
          metaText: card.metaText || existing.card.metaText,
          channelUrl: card.isMix
            ? undefined
            : card.channelUrl?.includes('/@')
              ? card.channelUrl
              : existing.card.channelUrl || card.channelUrl,
          animatedPreviewUrl: card.animatedPreviewUrl || existing.card.animatedPreviewUrl,
        }
      : card;

    this.items.set(card.videoId, {
      card: mergedCard,
      result,
      originalElement,
      originalElements: elemSet,
      orderIndex: existing ? existing.orderIndex : this.nextOrder++,
      signature,
    });
    this.render();

    if (isBrandNewItem) {
      if (result.topHighlighter?.glowColor) {
        this.lastAccentColor = result.topHighlighter.glowColor;
      }
      this.notifyNewHighlightedItem(card.videoId);
    }
  }

  public markRevealed(videoId: string): void {
    if (this.revealedIds.has(videoId)) return;
    this.revealedIds.add(videoId);
    if (this.items.has(videoId)) {
      this.render();
    }
  }

  public unmarkRevealed(videoId: string): void {
    if (!this.revealedIds.delete(videoId)) return;
    if (this.items.has(videoId)) {
      this.render();
    }
  }

  public clearRevealed(): void {
    if (this.revealedIds.size === 0) return;
    this.revealedIds.clear();
    let hasConflictItem = false;
    for (const entry of this.items.values()) {
      if (entry.result.topFilter) {
        hasConflictItem = true;
        break;
      }
    }
    if (hasConflictItem) {
      this.render();
    }
  }

  /**
   * Upgrades an already-rendered card's clickable channel link and hover preview URL in place
   * without tearing down or flashing its static thumbnail image.
   */
  public updateCardInteractionMeta(
    videoId: string,
    patch: { channelUrl?: string; animatedPreviewUrl?: string }
  ): void {
    const entry = this.items.get(videoId);
    if (!entry) return;
    const nextChannelUrl = entry.card.isMix
      ? undefined
      : patch.channelUrl?.includes('/@')
        ? patch.channelUrl
        : entry.card.channelUrl || patch.channelUrl;
    const nextPreviewUrl = patch.animatedPreviewUrl || entry.card.animatedPreviewUrl;
    if (
      nextChannelUrl === entry.card.channelUrl &&
      nextPreviewUrl === entry.card.animatedPreviewUrl
    ) {
      return;
    }
    entry.card = {
      ...entry.card,
      channelUrl: nextChannelUrl,
      animatedPreviewUrl: nextPreviewUrl,
    };

    const rendered = this.renderedCards.get(videoId);
    if (!rendered || !rendered.el.isConnected || !nextChannelUrl) return;
    const chanNode = rendered.el.querySelector<HTMLElement>('.ytai-shelf-channel');
    if (!chanNode) return;
    if (chanNode.tagName === 'A') {
      (chanNode as HTMLAnchorElement).href = nextChannelUrl;
      return;
    }
    const chanLink = document.createElement('a');
    chanLink.className = 'ytai-shelf-channel ytai-shelf-channel--link';
    chanLink.href = nextChannelUrl;
    chanLink.textContent = entry.card.channelName;
    if (entry.card.channelName) {
      chanLink.title = entry.card.channelName;
    }
    chanNode.replaceWith(chanLink);
  }

  /**
   * Patches late-hydrating Polymer fields (`⋮` menu button, duration badge, views/date meta)
   * onto an already-rendered shelf card in place without recreating its `<img>` thumbnail.
   */
  private syncCardHydratedFields(videoId: string): void {
    const entry = this.items.get(videoId);
    const rendered = this.renderedCards.get(videoId);
    if (!entry || !rendered || !rendered.el.isConnected) return;

    const isMaskedConflict = Boolean(entry.result.topFilter) && !this.revealedIds.has(videoId);
    if (!isMaskedConflict) {
      const titleRow = rendered.el.querySelector<HTMLElement>('.ytai-shelf-title-row');
      if (
        titleRow &&
        !titleRow.querySelector('.ytai-shelf-menu-btn') &&
        this.findLiveOriginalCardForMenu(videoId)
      ) {
        titleRow.appendChild(this.createCardMenuButton(videoId));
      }
    }

    if (entry.card.durationText) {
      const thumbLink = rendered.el.querySelector<HTMLElement>('.ytai-shelf-thumb-link');
      if (thumbLink) {
        let durEl = thumbLink.querySelector<HTMLElement>('.ytai-shelf-duration');
        if (!durEl) {
          durEl = document.createElement('span');
          durEl.className = 'ytai-shelf-duration';
          thumbLink.appendChild(durEl);
        }
        if (durEl.textContent !== entry.card.durationText) {
          durEl.textContent = entry.card.durationText;
        }
      }
    }

    if (entry.card.metaText) {
      const body = rendered.el.querySelector<HTMLElement>('.ytai-shelf-body');
      if (body) {
        let metaEl = body.querySelector<HTMLElement>('.ytai-shelf-meta');
        if (!metaEl) {
          metaEl = document.createElement('div');
          metaEl.className = 'ytai-shelf-meta';
          const tagsRow = body.querySelector('.ytai-shelf-tags');
          body.insertBefore(metaEl, tagsRow ?? null);
        }
        if (metaEl.textContent !== entry.card.metaText) {
          metaEl.textContent = entry.card.metaText;
        }
      }
    }
  }

  private createCardMenuButton(videoId: string): HTMLButtonElement {
    const menuBtn = document.createElement('button');
    menuBtn.type = 'button';
    menuBtn.className = 'ytai-shelf-menu-btn';
    menuBtn.setAttribute('aria-label', 'Action menu');
    menuBtn.title = 'More actions';
    menuBtn.appendChild(createContentIcon('more-vertical', 15));
    menuBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const sourceCard = this.findLiveOriginalCardForMenu(videoId);
      if (!sourceCard) return;
      if (this.onOpenNativeMenu) {
        const latestCard = this.items.get(videoId)?.card;
        if (latestCard) {
          this.onOpenNativeMenu(sourceCard, menuBtn, {
            videoId: latestCard.videoId,
            channelName: latestCard.channelName,
            channelUrl: latestCard.channelUrl,
          });
          return;
        }
      }
      findNativeCardMenuButton(sourceCard)?.click();
    });
    return menuBtn;
  }

  public removeVideo(videoId: string, options?: { preserveDeduped?: boolean }): void {
    const existing = this.items.get(videoId);
    if (!existing) return;
    if (this.activePreview?.videoId === videoId) {
      this.stopActivePreview();
    }
    if (!options?.preserveDeduped) {
      for (const el of existing.originalElements) {
        setDedupedState(el, false);
      }
    }
    this.items.delete(videoId);
    this.revealedIds.delete(videoId);
    this.unseenOffscreenIds.delete(videoId);
    this.render();
    if (this.items.size === 0 || this.unseenOffscreenIds.size === 0) {
      this.hideToastDom();
      this.clearReappearTimer();
    } else if (this.toastVisible) {
      this.syncToastContent();
    }
  }

  public clear(): void {
    this.stopActivePreview();
    for (const entry of this.items.values()) {
      for (const el of entry.originalElements) {
        setDedupedState(el, false);
      }
    }
    this.items.clear();
    this.revealedIds.clear();
    this.renderedCards.clear();
    hideTagTooltip();
    this.teardownToast();
    if (this.shelfEl) {
      this.shelfEl.remove();
      this.shelfEl = null;
      this.countBadgeEl = null;
      this.toggleBtnEl = null;
      this.toggleBtnCollapsedState = null;
      this.listEl = null;
    }
  }

  /**
   * Shelf ordering:
   * 1. Videos matching the most distinct highlight rules rank first.
   * 2. Within the same rule count, videos whose rules are RAREST across the whole shelf
   *    come next (least frequent → most frequent), so a lone match of a specific rule is
   *    never buried below dozens of matches of a very common rule.
   * 3. Videos with the same rule combination stay grouped together; groups with equal
   *    rarity are ordered by their best combined confidence.
   * 4. Inside a group: highest combined confidence, then top score, then arrival order.
   */
  public getSortedEntries(): ShelfItemRecord[] {
    const entries = [...this.items.values()].map((record) => {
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

  private placeShelfAtMountPoint(el: HTMLDivElement, mountPoint: ShelfMountPoint): void {
    const { parent, insertBefore } = mountPoint;
    if (
      el.parentElement === parent &&
      (insertBefore === null
        ? el === parent.lastElementChild || el.nextElementSibling === null
        : el.nextElementSibling === insertBefore ||
          (insertBefore === el && el === parent.firstElementChild))
    ) {
      return;
    }
    if (insertBefore && insertBefore !== el && insertBefore.parentElement === parent) {
      parent.insertBefore(el, insertBefore);
    } else if (el.parentElement !== parent) {
      parent.prepend(el);
    }
  }

  private ensureMounted(): HTMLDivElement | null {
    const mountPoint = normalizeMountPoint(this.mountResolver());
    if (!mountPoint) {
      if (this.shelfEl && this.shelfEl.isConnected && !isInsideHiddenYouTubePage(this.shelfEl)) {
        return this.shelfEl;
      }
      return null;
    }

    if (!this.shelfEl) {
      const existingDom = document.getElementById(this.shelfId) as HTMLDivElement | null;
      if (existingDom) {
        existingDom.remove();
      }
      const el = document.createElement('div');
      el.id = this.shelfId;
      el.className = `ytai-shelf ${
        this.orientation === 'vertical' ? 'ytai-shelf--vertical' : 'ytai-shelf--horizontal'
      }`;
      // Prevent hover/pointer events from bubbling to YouTube's grid preview controller
      for (const evName of HOVER_ISOLATION_EVENTS) {
        el.addEventListener(evName, (e) => {
          e.stopPropagation();
        });
      }

      const header = document.createElement('div');
      header.className = 'ytai-shelf-header';

      const titleWrap = document.createElement('div');
      titleWrap.className = 'ytai-shelf-title';
      titleWrap.textContent =
        this.orientation === 'vertical' ? 'Highlighted Up Next' : 'Highlighted for you';

      const countBadge = document.createElement('span');
      countBadge.className = 'ytai-shelf-count';
      countBadge.textContent = '0';
      titleWrap.appendChild(countBadge);

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'ytai-btn';
      toggleBtn.addEventListener('click', () => {
        this.collapsed = !this.collapsed;
        this.render();
      });

      header.append(titleWrap, toggleBtn);

      const listEl = document.createElement('div');
      listEl.className =
        this.orientation === 'vertical' ? 'ytai-shelf-list' : 'ytai-shelf-grid';
      listEl.addEventListener(
        'scroll',
        () => {
          hideTagTooltip();
          this.stopActivePreview();
        },
        { passive: true }
      );

      el.append(header, listEl);
      this.shelfEl = el;
      this.countBadgeEl = countBadge;
      this.toggleBtnEl = toggleBtn;
      this.toggleBtnCollapsedState = null;
      this.listEl = listEl;
      this.syncToggleButton();
    }

    // Ensure the shelf is mounted inside the currently active visible route container at the exact target slot
    this.placeShelfAtMountPoint(this.shelfEl, mountPoint);
    this.observeShelfVisibility(this.shelfEl);

    return this.shelfEl;
  }

  private isFullscreenActive(): boolean {
    return typeof document !== 'undefined' && Boolean(document.fullscreenElement);
  }

  private getShelfOffscreenDirection(): 'above' | 'below' | null {
    if (!this.shelfEl || !this.shelfEl.isConnected) return null;
    if (isInsideHiddenYouTubePage(this.shelfEl)) return null;
    const rect = this.shelfEl.getBoundingClientRect();
    const vh = window.innerHeight || document.documentElement.clientHeight || 0;
    const vw = window.innerWidth || document.documentElement.clientWidth || 0;
    // If layout geometry isn't measurable (0x0 in unmocked jsdom), fall back to scrollY
    if (rect.width === 0 && rect.height === 0) {
      return window.scrollY > 400 ? 'above' : null;
    }
    if (rect.bottom <= HEADER_SAFE_OFFSET_PX + 8) return 'above';
    if (vh > 0 && rect.top >= vh - 8) return 'below';
    if (vw > 0 && (rect.right <= 8 || rect.left >= vw - 8)) return 'above';
    return null;
  }

  private isShelfOffscreen(): boolean {
    return this.getShelfOffscreenDirection() !== null;
  }

  private observeShelfVisibility(el: HTMLDivElement): void {
    if (typeof IntersectionObserver === 'undefined') return;
    if (this.observedShelfEl === el && this.shelfVisibilityObserver) return;
    this.shelfVisibilityObserver?.disconnect();
    this.observedShelfEl = el;
    this.shelfVisibilityObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && !this.isShelfOffscreen()) {
            this.resetToastState();
          }
        }
      },
      { rootMargin: `-${HEADER_SAFE_OFFSET_PX}px 0px 0px 0px`, threshold: 0.05 }
    );
    this.shelfVisibilityObserver.observe(el);
  }

  private attachScrollWatcher(): void {
    if (this.scrollListenerAttached || typeof window === 'undefined') return;
    window.addEventListener('scroll', this.handleViewportCheck, { passive: true });
    window.addEventListener('resize', this.handleViewportCheck, { passive: true });
    document.addEventListener('fullscreenchange', this.handleViewportCheck);
    this.scrollListenerAttached = true;
  }

  private detachScrollWatcher(): void {
    if (!this.scrollListenerAttached || typeof window === 'undefined') return;
    window.removeEventListener('scroll', this.handleViewportCheck);
    window.removeEventListener('resize', this.handleViewportCheck);
    document.removeEventListener('fullscreenchange', this.handleViewportCheck);
    this.scrollListenerAttached = false;
  }

  private clearReappearTimer(): void {
    if (this.reappearTimer !== null) {
      window.clearTimeout(this.reappearTimer);
      this.reappearTimer = null;
    }
  }

  private notifyNewHighlightedItem(videoId: string): void {
    if (!this.isShelfOffscreen()) {
      this.resetToastState();
      return;
    }

    this.unseenOffscreenIds.add(videoId);
    this.attachScrollWatcher();

    // Already visible: keep it shown and update the counter live without flicker
    if (this.toastVisible) {
      this.syncToastContent();
      return;
    }

    const remainingMs = this.cooldownUntil - Date.now();
    if (remainingMs > 0) {
      if (this.reappearTimer === null) {
        this.reappearTimer = window.setTimeout(() => {
          this.reappearTimer = null;
          if (
            this.items.size === 0 ||
            this.unseenOffscreenIds.size === 0 ||
            !this.isShelfOffscreen()
          ) {
            this.resetToastState();
            return;
          }
          this.showToast();
        }, remainingMs);
      }
      return;
    }

    this.showToast();
  }

  private ensureToastElement(): HTMLDivElement {
    if (this.toastEl && this.toastEl.isConnected) {
      return this.toastEl;
    }
    const stale = document.getElementById('ytai-highlight-toast');
    if (stale) {
      stale.remove();
    }

    const toast = document.createElement('div');
    toast.id = 'ytai-highlight-toast';
    toast.className = 'ytai-highlight-toast';
    toast.setAttribute('data-ytai-role', 'highlight-toast');
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');

    for (const evName of HOVER_ISOLATION_EVENTS) {
      toast.addEventListener(evName, (e) => {
        e.stopPropagation();
      });
    }

    const jumpBtn = document.createElement('button');
    jumpBtn.type = 'button';
    jumpBtn.className = 'ytai-highlight-toast-main';
    jumpBtn.title =
      this.orientation === 'vertical'
        ? 'Jump to Highlighted Up Next'
        : 'Jump to Highlighted for you';
    jumpBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.jumpToShelf();
    });

    const dot = document.createElement('span');
    dot.className = 'ytai-highlight-toast-dot';
    dot.setAttribute('aria-hidden', 'true');

    const label = document.createElement('span');
    label.className = 'ytai-highlight-toast-label';

    const action = document.createElement('span');
    action.className = 'ytai-highlight-toast-action';
    const actionLabel = document.createElement('span');
    actionLabel.textContent = 'View';
    action.append(actionLabel, createContentIcon('arrow-up', 12));

    jumpBtn.append(dot, label, action);

    const dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'ytai-highlight-toast-close';
    dismissBtn.setAttribute('aria-label', 'Dismiss new highlighted results notification');
    dismissBtn.title = 'Dismiss';
    dismissBtn.appendChild(createContentIcon('x', 13));
    dismissBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.dismissToast();
    });

    toast.append(jumpBtn, dismissBtn);
    document.body.appendChild(toast);

    this.toastEl = toast;
    this.toastLabelEl = label;
    this.toastDotEl = dot;
    this.toastActionEl = action;
    this.toastArrowDirection = 'up';
    return toast;
  }

  private syncToastContent(): void {
    if (!this.toastLabelEl) return;
    const count = this.unseenOffscreenIds.size;
    const text =
      count === 1 ? '1 new highlighted result' : `${count} new highlighted results`;
    if (this.toastLabelEl.textContent !== text) {
      this.toastLabelEl.textContent = text;
    }
    if (this.toastDotEl) {
      this.toastDotEl.style.setProperty('--ytai-glow-color', this.lastAccentColor);
    }
    if (this.toastActionEl) {
      const nextDir: 'up' | 'down' =
        this.getShelfOffscreenDirection() === 'below' ? 'down' : 'up';
      if (this.toastArrowDirection !== nextDir) {
        this.toastArrowDirection = nextDir;
        const actionLabel = document.createElement('span');
        actionLabel.textContent = 'View';
        this.toastActionEl.replaceChildren(
          actionLabel,
          createContentIcon(nextDir === 'down' ? 'arrow-down' : 'arrow-up', 12)
        );
      }
    }
  }

  private showToast(): void {
    if (this.unseenOffscreenIds.size === 0 || !this.isShelfOffscreen()) return;
    if (this.isFullscreenActive()) {
      this.attachScrollWatcher();
      return;
    }
    this.clearReappearTimer();
    this.ensureToastElement();
    this.toastVisible = true;
    this.syncToastContent();
    this.attachScrollWatcher();
  }

  private hideToastDom(): void {
    this.toastVisible = false;
    if (this.toastEl) {
      this.toastEl.remove();
      this.toastEl = null;
      this.toastLabelEl = null;
      this.toastDotEl = null;
      this.toastActionEl = null;
      this.toastArrowDirection = null;
    }
  }

  private dismissToast(): void {
    this.hideToastDom();
    this.clearReappearTimer();
    this.unseenOffscreenIds.clear();
    this.dismissCount++;
    const delayMs = Math.min(
      TOAST_BACKOFF_BASE_MS * Math.pow(2, this.dismissCount - 1),
      TOAST_BACKOFF_MAX_MS
    );
    this.cooldownUntil = Date.now() + delayMs;
    // Keep watching scroll so scrolling back up to the shelf resets backoff immediately
    this.attachScrollWatcher();
  }

  private jumpToShelf(): void {
    if (this.collapsed) {
      this.collapsed = false;
      this.render();
    }
    if (this.shelfEl && typeof this.shelfEl.scrollIntoView === 'function') {
      this.shelfEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    this.resetToastState();
  }

  private resetToastState(): void {
    this.hideToastDom();
    this.clearReappearTimer();
    this.unseenOffscreenIds.clear();
    this.dismissCount = 0;
    this.cooldownUntil = 0;
    this.detachScrollWatcher();
  }

  private teardownToast(): void {
    this.resetToastState();
    this.shelfVisibilityObserver?.disconnect();
    this.shelfVisibilityObserver = null;
    this.observedShelfEl = null;
  }

  /**
   * Re-mounts or re-positions an existing non-empty shelf if YouTube's Polymer DOM
   * hydrated `#contents` later or displaced the shelf node during a search update.
   */
  public ensureVisiblyMounted(): void {
    if (this.items.size === 0) return;
    const mountPoint = normalizeMountPoint(this.mountResolver());
    if (!mountPoint) return;
    if (!this.shelfEl || !this.shelfEl.isConnected || isInsideHiddenYouTubePage(this.shelfEl)) {
      this.render();
      return;
    }
    this.placeShelfAtMountPoint(this.shelfEl, mountPoint);
  }

  private syncToggleButton(): void {
    if (!this.toggleBtnEl) return;
    if (this.toggleBtnCollapsedState === this.collapsed) return;
    this.toggleBtnCollapsedState = this.collapsed;
    const labelEl = document.createElement('span');
    labelEl.textContent = this.collapsed ? 'Expand' : 'Collapse';
    this.toggleBtnEl.setAttribute('aria-expanded', String(!this.collapsed));
    this.toggleBtnEl.replaceChildren(
      createContentIcon(this.collapsed ? 'chevron-down' : 'chevron-up', 13),
      labelEl
    );
  }

  public render(): void {
    const allEntries = this.getSortedEntries();
    if (allEntries.length === 0) {
      this.stopActivePreview();
      hideTagTooltip();
      this.teardownToast();
      if (this.shelfEl) {
        this.shelfEl.remove();
        this.shelfEl = null;
        this.countBadgeEl = null;
        this.toggleBtnEl = null;
        this.toggleBtnCollapsedState = null;
        this.listEl = null;
      }
      this.renderedCards.clear();
      return;
    }

    const container = this.ensureMounted();
    if (!container || !this.listEl || !this.countBadgeEl || !this.toggleBtnEl) return;

    const listClass = this.orientation === 'vertical' ? 'ytai-shelf-list' : 'ytai-shelf-grid';
    if (this.listEl.className !== listClass) {
      this.listEl.className = listClass;
    }

    const maxItems = this.maxDisplayedItems();
    const entries =
      Number.isFinite(maxItems) && allEntries.length > maxItems
        ? allEntries.slice(0, maxItems)
        : allEntries;

    const countText =
      entries.length < allEntries.length
        ? `Top ${entries.length} of ${allEntries.length}`
        : String(entries.length);
    if (this.countBadgeEl.textContent !== countText) {
      this.countBadgeEl.textContent = countText;
    }

    this.syncToggleButton();

    this.listEl.style.display = this.collapsed ? 'none' : '';
    if (this.collapsed) {
      this.stopActivePreview();
      return;
    }

    const activeIds = new Set(entries.map((e) => e.card.videoId));
    for (const [vid, rec] of [...this.renderedCards]) {
      if (!activeIds.has(vid)) {
        if (this.activePreview?.videoId === vid) {
          this.stopActivePreview();
        }
        rec.el.remove();
        this.renderedCards.delete(vid);
      }
    }

    // Patch/reorder card DOM nodes incrementally so existing <img> nodes never flash or reload
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const vid = entry.card.videoId;
      const isMaskedConflict = Boolean(entry.result.topFilter) && !this.revealedIds.has(vid);
      const renderSig = `${entry.signature}|${isMaskedConflict ? 1 : 0}`;

      const cached = this.renderedCards.get(vid);
      let cardEl: HTMLDivElement;
      if (cached && cached.renderSig === renderSig) {
        cardEl = cached.el;
        this.syncCardHydratedFields(vid);
      } else {
        cardEl = this.renderCard(entry);
        if (cached) {
          cached.el.replaceWith(cardEl);
        }
        this.renderedCards.set(vid, { el: cardEl, renderSig });
      }

      const currentAtIndex = this.listEl.children[i];
      if (currentAtIndex !== cardEl) {
        this.listEl.insertBefore(cardEl, currentAtIndex ?? null);
      }
    }
    dismissDisconnectedTagTooltip();
  }

  private canUseLiveEmbedPreview(card: VideoCardInput): boolean {
    if (this.orientation !== 'horizontal') return false;
    if (card.isLive || card.isMix) return false;
    if (card.videoUrl.includes('/shorts/')) return false;
    return Boolean(resolvePreviewVideoId(card));
  }

  private sendEmbedCommand(
    preview: ActiveHoverPreview,
    func: string,
    args: unknown[] = []
  ): void {
    const win = preview.iframeEl?.contentWindow;
    if (!win) return;
    try {
      win.postMessage(
        JSON.stringify({
          event: 'command',
          id: preview.widgetId,
          func,
          args,
        }),
        'https://www.youtube.com'
      );
    } catch {
      // Ignore postMessage errors if iframe is tearing down
    }
  }

  private ensurePreviewProgressBar(preview: ActiveHoverPreview): HTMLDivElement {
    if (preview.progressBarEl && preview.progressTrackEl?.isConnected) {
      return preview.progressBarEl;
    }
    const track = document.createElement('div');
    track.className = 'ytai-shelf-preview-progress';
    const bar = document.createElement('div');
    bar.className = 'ytai-shelf-preview-bar';
    track.appendChild(bar);
    preview.thumbLink.appendChild(track);
    preview.progressTrackEl = track;
    preview.progressBarEl = bar;
    return bar;
  }

  private syncPreviewControlButtons(preview: ActiveHoverPreview): void {
    if (preview.volumeBtnEl) {
      preview.volumeBtnEl.setAttribute('aria-pressed', String(!preview.muted));
      preview.volumeBtnEl.setAttribute(
        'aria-label',
        preview.muted ? 'Unmute preview' : 'Mute preview'
      );
      preview.volumeBtnEl.title = preview.muted ? 'Unmute' : 'Mute';
      preview.volumeBtnEl.classList.toggle('ytai-shelf-preview-btn--active', !preview.muted);
      preview.volumeBtnEl.replaceChildren(
        createContentIcon(preview.muted ? 'volume-x' : 'volume-2', 14)
      );
    }
    if (preview.captionsBtnEl) {
      preview.captionsBtnEl.setAttribute('aria-pressed', String(preview.captionsEnabled));
      preview.captionsBtnEl.setAttribute(
        'aria-label',
        preview.captionsEnabled ? 'Turn off captions' : 'Turn on captions'
      );
      preview.captionsBtnEl.title = preview.captionsEnabled ? 'Captions on' : 'Captions';
      preview.captionsBtnEl.classList.toggle(
        'ytai-shelf-preview-btn--active',
        preview.captionsEnabled
      );
      preview.captionsBtnEl.replaceChildren(createContentIcon('captions', 14));
    }
  }

  private mountLivePreviewControls(preview: ActiveHoverPreview): void {
    if (preview.controlsEl && preview.controlsEl.isConnected) return;
    const controls = document.createElement('div');
    controls.className = 'ytai-shelf-preview-controls';
    controls.setAttribute('data-ytai-role', 'preview-controls');

    const volumeBtn = document.createElement('button');
    volumeBtn.type = 'button';
    volumeBtn.className = 'ytai-shelf-preview-btn';
    volumeBtn.setAttribute('data-ytai-preview-control', 'volume');
    volumeBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (this.activePreview !== preview) return;
      preview.muted = !preview.muted;
      if (preview.muted) {
        this.sendEmbedCommand(preview, 'mute');
      } else {
        this.sendEmbedCommand(preview, 'unMute');
        this.sendEmbedCommand(preview, 'setVolume', [100]);
      }
      this.syncPreviewControlButtons(preview);
    });

    const captionsBtn = document.createElement('button');
    captionsBtn.type = 'button';
    captionsBtn.className = 'ytai-shelf-preview-btn';
    captionsBtn.setAttribute('data-ytai-preview-control', 'captions');
    captionsBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (this.activePreview !== preview) return;
      preview.captionsEnabled = !preview.captionsEnabled;
      if (preview.captionsEnabled) {
        const preferredLang =
          preview.captionLangCode ||
          (typeof navigator !== 'undefined' && navigator.language
            ? navigator.language.split('-')[0].toLowerCase()
            : 'en');
        this.sendEmbedCommand(preview, 'loadModule', ['captions']);
        this.sendEmbedCommand(preview, 'setOption', [
          'captions',
          'track',
          { languageCode: preferredLang },
        ]);
        this.sendEmbedCommand(preview, 'setOption', ['captions', 'reload', true]);
      } else {
        this.sendEmbedCommand(preview, 'setOption', ['captions', 'track', {}]);
        this.sendEmbedCommand(preview, 'unloadModule', ['captions']);
      }
      this.syncPreviewControlButtons(preview);
    });

    controls.append(volumeBtn, captionsBtn);
    preview.thumbWrap.appendChild(controls);
    preview.controlsEl = controls;
    preview.volumeBtnEl = volumeBtn;
    preview.captionsBtnEl = captionsBtn;
    this.syncPreviewControlButtons(preview);
  }

  private teardownEmbedOnly(preview: ActiveHoverPreview): void {
    if (preview.embedDelayTimer !== null) {
      window.clearTimeout(preview.embedDelayTimer);
      preview.embedDelayTimer = null;
    }
    if (preview.embedTimeoutTimer !== null) {
      window.clearTimeout(preview.embedTimeoutTimer);
      preview.embedTimeoutTimer = null;
    }
    if (preview.messageListener) {
      window.removeEventListener('message', preview.messageListener);
      preview.messageListener = null;
    }
    if (preview.iframeEl) {
      preview.iframeEl.remove();
      preview.iframeEl = null;
    }
    if (preview.clickCoverEl) {
      preview.clickCoverEl.remove();
      preview.clickCoverEl = null;
    }
    if (preview.controlsEl) {
      preview.controlsEl.remove();
      preview.controlsEl = null;
      preview.volumeBtnEl = null;
      preview.captionsBtnEl = null;
    }
    preview.embedPlaying = false;
    preview.thumbWrap.classList.remove('ytai-shelf-thumb-wrap--live-preview');
    preview.thumbLink.href = preview.baseVideoUrl;
  }

  private startMultiFrameFallback(preview: ActiveHoverPreview): void {
    if (this.activePreview !== preview || preview.embedPlaying) return;
    if (preview.frameCycleTimer !== null) return;
    const frames = [1, 2, 3].map(
      (idx) => `https://i.ytimg.com/vi/${preview.previewVideoId}/hq${idx}.jpg`
    );
    let step = 0;

    const showStep = () => {
      if (this.activePreview !== preview || preview.embedPlaying || !preview.thumbWrap.isConnected) {
        return;
      }
      const frameUrl = frames[step % frames.length];
      const stepPct = Math.round((((step % frames.length) + 1) / frames.length) * 100);
      step++;

      const probe = document.createElement('img');
      probe.className = 'ytai-shelf-preview-img';
      probe.alt = '';
      probe.setAttribute('aria-hidden', 'true');
      probe.addEventListener('load', () => {
        if (this.activePreview !== preview || preview.embedPlaying) {
          probe.remove();
          return;
        }
        // YouTube returns a 120x90 gray placeholder when a chapter frame doesn't exist
        if (probe.naturalWidth > 0 && probe.naturalWidth <= 120) {
          probe.remove();
          return;
        }
        if (preview.previewImgEl && preview.previewImgEl !== probe) {
          preview.previewImgEl.remove();
        }
        preview.previewImgEl = probe;
        preview.thumbLink.appendChild(probe);
        preview.thumbWrap.classList.add('ytai-shelf-thumb-wrap--previewing');
        const bar = this.ensurePreviewProgressBar(preview);
        bar.style.width = `${stepPct}%`;
      });
      probe.addEventListener('error', () => {
        probe.remove();
      });
      probe.src = frameUrl;
    };

    showStep();
    preview.frameCycleTimer = window.setInterval(showStep, PREVIEW_FRAME_CYCLE_MS);
  }

  private startAnimatedImagePreview(preview: ActiveHoverPreview, animatedPreviewUrl?: string): void {
    if (this.activePreview !== preview || preview.embedPlaying || !preview.thumbWrap.isConnected) {
      return;
    }
    if (!animatedPreviewUrl) {
      this.startMultiFrameFallback(preview);
      return;
    }
    const img = document.createElement('img');
    img.className = 'ytai-shelf-preview-img';
    img.alt = '';
    img.setAttribute('aria-hidden', 'true');
    img.addEventListener('load', () => {
      if (this.activePreview !== preview || preview.embedPlaying) {
        img.remove();
        return;
      }
      preview.thumbWrap.classList.add('ytai-shelf-thumb-wrap--previewing');
    });
    img.addEventListener('error', () => {
      img.remove();
      if (preview.previewImgEl === img) {
        preview.previewImgEl = null;
      }
      this.startMultiFrameFallback(preview);
    });
    img.src = animatedPreviewUrl;
    preview.previewImgEl = img;
    preview.thumbLink.appendChild(img);
  }

  private startLiveEmbedPreview(preview: ActiveHoverPreview): void {
    if (this.activePreview !== preview || !preview.thumbWrap.isConnected) return;
    const origin =
      typeof window !== 'undefined' && window.location?.origin?.startsWith('http')
        ? window.location.origin
        : 'https://www.youtube.com';
    const params = new URLSearchParams({
      enablejsapi: '1',
      autoplay: '1',
      mute: '1',
      controls: '0',
      playsinline: '1',
      rel: '0',
      iv_load_policy: '3',
      disablekb: '1',
      fs: '0',
      cc_load_policy: '0',
      origin,
      widgetid: String(preview.widgetId),
    });

    const iframe = document.createElement('iframe');
    iframe.className = 'ytai-shelf-preview-iframe';
    iframe.src = `https://www.youtube.com/embed/${encodeURIComponent(preview.previewVideoId)}?${params.toString()}`;
    iframe.title = 'Video preview';
    iframe.setAttribute('allow', 'autoplay; encrypted-media');
    iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
    iframe.setAttribute('tabindex', '-1');

    // Transparent cover keeps click / middle-click / Ctrl-click navigating via thumbLink
    // while Volume & CC buttons sit above at higher z-index.
    const clickCover = document.createElement('span');
    clickCover.className = 'ytai-shelf-preview-click-cover';
    clickCover.setAttribute('aria-hidden', 'true');

    const fallbackToVisualPreview = () => {
      if (this.activePreview !== preview) return;
      this.teardownEmbedOnly(preview);
      if (!preview.previewImgEl) {
        const entry = this.items.get(preview.videoId);
        this.startAnimatedImagePreview(preview, entry?.card.animatedPreviewUrl);
      }
    };

    const onMessage = (event: MessageEvent) => {
      if (this.activePreview !== preview || !preview.iframeEl) return;
      if (event.origin && event.origin !== 'https://www.youtube.com') return;
      if (preview.iframeEl.contentWindow && event.source && event.source !== preview.iframeEl.contentWindow) {
        return;
      }
      let payload: Record<string, unknown> | null = null;
      if (typeof event.data === 'string' && event.data.startsWith('{')) {
        try {
          payload = JSON.parse(event.data) as Record<string, unknown>;
        } catch {
          return;
        }
      } else if (event.data && typeof event.data === 'object') {
        payload = event.data as Record<string, unknown>;
      }
      if (!payload) return;
      if (
        payload.id !== undefined &&
        String(payload.id) !== String(preview.widgetId)
      ) {
        return;
      }

      const evName = typeof payload.event === 'string' ? payload.event : '';
      const info =
        payload.info && typeof payload.info === 'object'
          ? (payload.info as Record<string, unknown>)
          : null;

      if (evName === 'onError' || (info && typeof info.playerError === 'number')) {
        fallbackToVisualPreview();
        return;
      }

      const playerState =
        evName === 'onStateChange' && typeof payload.info === 'number'
          ? payload.info
          : info && typeof info.playerState === 'number'
            ? info.playerState
            : null;

      if (info) {
        if (typeof info.muted === 'boolean' && info.muted !== preview.muted) {
          preview.muted = info.muted;
          this.syncPreviewControlButtons(preview);
        }
        if (typeof info.currentTime === 'number' && Number.isFinite(info.currentTime)) {
          preview.currentTimeSec = info.currentTime;
          preview.thumbLink.href = buildResumeVideoUrl(preview.baseVideoUrl, info.currentTime);
        }
        if (typeof info.duration === 'number' && Number.isFinite(info.duration) && info.duration > 0) {
          preview.durationSec = info.duration;
        }
        if (preview.embedPlaying && preview.durationSec > 0) {
          const pct = Math.max(
            0,
            Math.min(100, (preview.currentTimeSec / preview.durationSec) * 100)
          );
          this.ensurePreviewProgressBar(preview).style.width = `${pct.toFixed(1)}%`;
        }
        const captionsInfo = info.captions as
          | { tracklist?: Array<{ languageCode?: unknown }> }
          | undefined;
        const firstTrackLang = captionsInfo?.tracklist?.[0]?.languageCode;
        if (typeof firstTrackLang === 'string' && firstTrackLang.trim()) {
          preview.captionLangCode = firstTrackLang.trim();
        }
      }

      if (playerState === 1 && !preview.embedPlaying) {
        preview.embedPlaying = true;
        if (preview.embedTimeoutTimer !== null) {
          window.clearTimeout(preview.embedTimeoutTimer);
          preview.embedTimeoutTimer = null;
        }
        if (preview.frameCycleTimer !== null) {
          window.clearInterval(preview.frameCycleTimer);
          preview.frameCycleTimer = null;
        }
        preview.thumbWrap.classList.add(
          'ytai-shelf-thumb-wrap--previewing',
          'ytai-shelf-thumb-wrap--live-preview'
        );
        this.mountLivePreviewControls(preview);
        this.ensurePreviewProgressBar(preview);
      }
    };

    preview.messageListener = onMessage;
    window.addEventListener('message', onMessage);

    iframe.addEventListener('load', () => {
      if (this.activePreview !== preview) return;
      const win = iframe.contentWindow;
      if (!win) return;
      try {
        win.postMessage(
          JSON.stringify({ event: 'listening', id: preview.widgetId, channel: 'widget' }),
          'https://www.youtube.com'
        );
      } catch {
        // Ignore
      }
      this.sendEmbedCommand(preview, 'addEventListener', ['onStateChange']);
      this.sendEmbedCommand(preview, 'addEventListener', ['onError']);
      this.sendEmbedCommand(preview, 'addEventListener', ['onApiChange']);
    });

    preview.iframeEl = iframe;
    preview.clickCoverEl = clickCover;
    preview.thumbLink.append(iframe, clickCover);

    preview.embedTimeoutTimer = window.setTimeout(() => {
      preview.embedTimeoutTimer = null;
      if (!preview.embedPlaying) {
        fallbackToVisualPreview();
      }
    }, PREVIEW_EMBED_TIMEOUT_MS);
  }

  private startHoverPreview(
    videoId: string,
    thumbWrap: HTMLDivElement,
    thumbLink: HTMLAnchorElement,
    cardEl: HTMLDivElement
  ): void {
    if (cardEl.classList.contains('ytai-shelf-card--masked')) return;
    const entry = this.items.get(videoId);
    if (!entry) return;
    const previewVideoId = resolvePreviewVideoId(entry.card);
    if (!previewVideoId) return;

    if (this.activePreview?.videoId === videoId && this.activePreview.thumbWrap === thumbWrap) {
      return;
    }
    this.stopActivePreview();

    const preview: ActiveHoverPreview = {
      videoId,
      previewVideoId,
      baseVideoUrl: entry.card.videoUrl,
      thumbWrap,
      thumbLink,
      imageDelayTimer: null,
      embedDelayTimer: null,
      embedTimeoutTimer: null,
      frameCycleTimer: null,
      previewImgEl: null,
      iframeEl: null,
      clickCoverEl: null,
      controlsEl: null,
      volumeBtnEl: null,
      captionsBtnEl: null,
      progressTrackEl: null,
      progressBarEl: null,
      widgetId: ++this.previewWidgetSeq,
      embedPlaying: false,
      muted: true,
      captionsEnabled: false,
      captionLangCode: null,
      currentTimeSec: 0,
      durationSec: 0,
      messageListener: null,
    };
    this.activePreview = preview;

    preview.imageDelayTimer = window.setTimeout(() => {
      preview.imageDelayTimer = null;
      const latest = this.items.get(videoId);
      this.startAnimatedImagePreview(preview, latest?.card.animatedPreviewUrl);
    }, PREVIEW_IMAGE_DELAY_MS);

    if (this.canUseLiveEmbedPreview(entry.card)) {
      preview.embedDelayTimer = window.setTimeout(() => {
        preview.embedDelayTimer = null;
        this.startLiveEmbedPreview(preview);
      }, PREVIEW_EMBED_DELAY_MS);
    }
  }

  private stopActivePreview(): void {
    const preview = this.activePreview;
    if (!preview) return;
    this.activePreview = null;
    if (preview.imageDelayTimer !== null) {
      window.clearTimeout(preview.imageDelayTimer);
      preview.imageDelayTimer = null;
    }
    if (preview.frameCycleTimer !== null) {
      window.clearInterval(preview.frameCycleTimer);
      preview.frameCycleTimer = null;
    }
    this.teardownEmbedOnly(preview);
    if (preview.previewImgEl) {
      preview.previewImgEl.remove();
      preview.previewImgEl = null;
    }
    if (preview.progressTrackEl) {
      preview.progressTrackEl.remove();
      preview.progressTrackEl = null;
      preview.progressBarEl = null;
    }
    preview.thumbWrap.classList.remove(
      'ytai-shelf-thumb-wrap--previewing',
      'ytai-shelf-thumb-wrap--live-preview'
    );
    preview.thumbLink.href = preview.baseVideoUrl;
  }

  private findLiveOriginalCardForMenu(videoId: string): HTMLElement | null {
    const entry = this.items.get(videoId);
    if (!entry) return null;
    if (findNativeCardMenuButton(entry.originalElement)) {
      return entry.originalElement;
    }
    for (const el of entry.originalElements) {
      if (findNativeCardMenuButton(el)) {
        return el;
      }
    }
    return null;
  }

  private renderCard(entry: ShelfItemRecord): HTMLDivElement {
    const { card, result } = entry;
    const matchedHighlighters = getMatchedHighlighters(result);
    const highlighter = matchedHighlighters[0] ?? result.topHighlighter!;
    const filter = result.topFilter;
    const isMaskedConflict = Boolean(filter) && !this.revealedIds.has(card.videoId);
    const isRevealedConflict = Boolean(filter) && this.revealedIds.has(card.videoId);
    const matchedFilters = filter
      ? getMatchedFilters(
          filter,
          result.allMatches.filter((m) => m.ruleType === 'filter')
        )
      : [];

    if (this.activePreview?.videoId === card.videoId) {
      this.stopActivePreview();
    }

    const cardEl = document.createElement('div');
    const compactClass = this.orientation === 'vertical' ? ' ytai-shelf-card--compact' : '';
    // Per locked spec (2A): Filter + Highlighter appears in shelf MASKED and WITHOUT glow.
    // Once revealed, glow + colorized overlay activate.
    const visualClass = isMaskedConflict
      ? ' ytai-shelf-card--masked'
      : ' ytai-shelf-card--glow';

    cardEl.className = `ytai-shelf-card${compactClass}${visualClass}`;
    cardEl.setAttribute('data-ytai-video-id', card.videoId);
    cardEl.style.setProperty('--ytai-glow-color', highlighter.glowColor || '#38bdf8');

    const inner = document.createElement('div');
    inner.className = 'ytai-shelf-card-inner';

    const thumbWrap = document.createElement('div');
    thumbWrap.className =
      isRevealedConflict && matchedFilters.length > 0
        ? 'ytai-shelf-thumb-wrap ytai-shelf-thumb-wrap--has-rehide'
        : 'ytai-shelf-thumb-wrap';

    const thumbLink = document.createElement('a');
    thumbLink.className = 'ytai-shelf-thumb-link';
    thumbLink.href = card.videoUrl;
    if (card.title) {
      thumbLink.setAttribute('aria-label', card.title);
    }

    const img = document.createElement('img');
    img.className = 'ytai-shelf-thumb';
    img.src = card.thumbnailUrl;
    img.alt = card.title;
    img.loading = 'lazy';
    thumbLink.appendChild(img);

    if (!isMaskedConflict && matchedHighlighters.length > 1) {
      const countPill = document.createElement('span');
      countPill.className = 'ytai-shelf-match-count';
      countPill.textContent = `${matchedHighlighters.length} rules matched`;
      thumbLink.appendChild(countPill);
    }

    if (card.durationText) {
      const dur = document.createElement('span');
      dur.className = 'ytai-shelf-duration';
      dur.textContent = card.durationText;
      thumbLink.appendChild(dur);
    }

    thumbWrap.appendChild(thumbLink);

    if (!isMaskedConflict && resolvePreviewVideoId(card)) {
      thumbWrap.addEventListener('mouseenter', () => {
        this.startHoverPreview(card.videoId, thumbWrap, thumbLink, cardEl);
      });
      thumbWrap.addEventListener('mouseleave', () => {
        if (this.activePreview?.videoId === card.videoId) {
          this.stopActivePreview();
        }
      });
    }

    if (isRevealedConflict && matchedFilters.length > 0) {
      thumbWrap.appendChild(
        createRehideChipButton(
          matchedFilters,
          () => {
            this.unmarkRevealed(card.videoId);
            this.onRehideConflict?.(card.videoId);
          },
          'ytai-rehide-chip--shelf'
        )
      );
    }

    const body = document.createElement('div');
    body.className = 'ytai-shelf-body';

    const titleRow = document.createElement('div');
    titleRow.className = 'ytai-shelf-title-row';

    const titleEl = document.createElement('a');
    titleEl.className = 'ytai-shelf-video-title';
    titleEl.href = card.videoUrl;
    titleEl.textContent = card.title;
    if (card.title) {
      titleEl.title = card.title;
    }
    titleRow.appendChild(titleEl);

    if (!isMaskedConflict && this.findLiveOriginalCardForMenu(card.videoId)) {
      titleRow.appendChild(this.createCardMenuButton(card.videoId));
    }

    let channelEl: HTMLElement;
    if (card.channelUrl) {
      const chanLink = document.createElement('a');
      chanLink.className = 'ytai-shelf-channel ytai-shelf-channel--link';
      chanLink.href = card.channelUrl;
      chanLink.textContent = card.channelName;
      if (card.channelName) {
        chanLink.title = card.channelName;
      }
      channelEl = chanLink;
    } else {
      const chanDiv = document.createElement('div');
      chanDiv.className = 'ytai-shelf-channel';
      chanDiv.textContent = card.channelName;
      if (card.channelName) {
        chanDiv.title = card.channelName;
      }
      channelEl = chanDiv;
    }

    body.append(titleRow, channelEl);

    if (card.metaText) {
      const metaEl = document.createElement('div');
      metaEl.className = 'ytai-shelf-meta';
      metaEl.textContent = card.metaText;
      body.appendChild(metaEl);
    }

    if (!isMaskedConflict && (matchedHighlighters.length > 0 || matchedFilters.length > 0)) {
      const tagsRow = document.createElement('div');
      tagsRow.className = 'ytai-shelf-tags';
      for (const hl of matchedHighlighters) {
        const pillColor = hl.glowColor || '#38bdf8';
        const reason = formatMatchReason(hl);
        const pill = document.createElement('span');
        pill.className = 'ytai-shelf-rule-pill';
        pill.setAttribute('data-ytai-rule-id', hl.ruleId);
        if (hl.matchSource) {
          pill.setAttribute('data-ytai-match-source', hl.matchSource);
        }
        pill.setAttribute('data-ytai-match-reason', reason.summary);
        pill.setAttribute('aria-label', reason.summary);
        pill.style.backgroundColor = pillColor;
        pill.style.color = getReadablePillTextColor(pillColor);
        const label = `${Math.round(hl.score * 100)}% · ${hl.ruleName}`;
        pill.textContent = label;
        pill.addEventListener('mouseenter', () => showTagTooltip(pill, hl));
        pill.addEventListener('mouseleave', () => hideTagTooltip(pill));
        tagsRow.appendChild(pill);
      }
      if (isRevealedConflict) {
        for (const f of matchedFilters) {
          tagsRow.appendChild(createFilterRulePill(f));
        }
      }
      body.appendChild(tagsRow);
    }

    inner.append(thumbWrap, body);
    cardEl.appendChild(inner);

    if (isMaskedConflict && filter) {
      const mask = createMaskOverlayElement({
        match: filter,
        allFilterMatches: matchedFilters.length > 0 ? matchedFilters : [filter],
        variant: this.orientation === 'vertical' ? 'compact' : 'feed',
        buttonLabel: 'Reveal anyway',
        onReveal: () => {
          this.revealedIds.add(card.videoId);
          this.render();
          this.onRevealConflict?.(card.videoId);
        },
      });
      cardEl.appendChild(mask);
    }

    return cardEl;
  }
}
