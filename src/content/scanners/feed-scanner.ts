import { extractHashtagsFromText } from '../../shared/description-utils';
import { classifyYouTubePageType } from '../../shared/diagnostics';
import { formatMatchReason } from '../../shared/match-reason';
import type { CardInteractionMetaItem } from '../../shared/messages';
import { evaluateStage0Deterministic } from '../../shared/stage0-fastpath';
import {
  SPONSORED_RULE_ID,
  SPONSORED_RULE_NAME,
  type DiagnosticLevel,
  type Rule,
  type RuleMatch,
  type SurfaceType,
  type VideoCardInput,
  type VideoEvaluationResult,
} from '../../shared/types';
import {
  hasCardLostVideoLinkToNotice,
  isYouTubeCardElementDismissed,
} from '../native-menu-anchor';
import {
  getMatchedHighlighters,
  getReadablePillTextColor,
  hideTagTooltip,
  HighlightShelfController,
  showTagTooltip,
} from '../renderers/highlight-shelf';
import { createContentIcon } from '../renderers/icons';
import {
  applyRevealedBlockedState,
  mountMaskOnCard,
  removeMaskFromCard,
  removeRevealedBlockedState,
  type MaskOverlayVariant,
} from '../renderers/mask-overlay';
import {
  detectSponsoredVideoCard,
  extractCardInput,
  extractSponsoredCardMeta,
  isInsideHiddenYouTubePage,
  isInsideSearchSecondaryPanel,
  isSearchResultsPage,
  isYouTubeShortCardElement,
  type ShelfMountPoint,
} from '../selectors';

interface TrackedCard {
  videoId: string;
  element: HTMLElement;
  elements: Set<HTMLElement>;
  input: VideoCardInput;
  lastEvaluatedHash: string;
  inFlightHash: string;
  inFlightAt: number;
  lastDispatchedPriority: number;
  bestEvaluatedPriority: number;
  lastResult?: VideoEvaluationResult;
}

interface CardVisibilityMetrics {
  priority: 1 | 2 | 3;
  band: 0 | 1 | 2 | 3 | 4;
  rowBucket: number;
  left: number;
  top: number;
  distancePx: number;
  domIndex: number;
}

function compareCardMetrics(a: CardVisibilityMetrics, b: CardVisibilityMetrics): number {
  if (a.band !== b.band) return a.band - b.band;
  if (a.band === 2 || a.band === 4) {
    return a.distancePx - b.distancePx || a.left - b.left || a.domIndex - b.domIndex;
  }
  return (
    a.rowBucket - b.rowBucket ||
    a.left - b.left ||
    a.top - b.top ||
    a.domIndex - b.domIndex
  );
}

const IN_FLIGHT_RETRY_TIMEOUT_MS = 15000;

interface CachedCardResult {
  result: VideoEvaluationResult;
  title: string;
  channelName: string;
  category: string;
  evalCount: number;
}

function clearMismatchedStampedMusicAttrs(
  cardEl: HTMLElement,
  expectedVideoId: string,
  expectedSeedId?: string
): void {
  const cleanNode = (node: Element) => {
    const m = node.getAttribute('data-ytai-music');
    if (m !== null && m !== expectedVideoId) {
      node.removeAttribute('data-ytai-music');
    }
    const mm = node.getAttribute('data-ytai-music-mix');
    if (mm !== null && (!expectedSeedId || mm !== expectedSeedId)) {
      node.removeAttribute('data-ytai-music-mix');
    }
  };
  cleanNode(cardEl);
  for (const child of cardEl.querySelectorAll('[data-ytai-music], [data-ytai-music-mix]')) {
    cleanNode(child);
  }
}

const OWN_OVERLAY_SELECTOR =
  '.ytai-shelf, [data-ytai-role="mask-overlay"], [data-ytai-role="inline-pill"], [data-ytai-role="rehide-chip"], [data-ytai-role="revealed-filter-pills"], [data-ytai-role="highlight-toast"], [data-ytai-role="tag-tooltip"], [data-ytai-role="search-load-more"], [data-ytai-role="shelf-native-footer"]';

const ALLOWED_NATIVE_HOST_ATTRS = new Set([
  'is-dismissed',
  'dismissed',
  'hidden',
  'href',
  'data-ytai-music',
  'data-ytai-music-mix',
]);

const NATIVE_HOST_DISMISSAL_SELECTOR = [
  'ytd-notification-multi-action-renderer',
  'yt-notification-multi-action-renderer',
  'notification-multi-action-renderer',
  'ytd-dismissal-follow-up-renderer',
  'yt-dismissed-content-view-model',
  'dismissed-content-view-model',
  'feed-nudge-view-model',
  '[is-dismissed]',
  '[dismissed]',
].join(', ');

const FILTER_CHIP_CONTAINER_SELECTOR =
  'ytd-feed-filter-chip-bar-renderer, yt-chip-cloud-renderer, yt-tab-group-shape, tp-yt-paper-tabs';

const SELECTED_FILTER_CHIP_SELECTOR = [
  'ytd-feed-filter-chip-bar-renderer yt-chip-cloud-chip-renderer[selected]',
  'ytd-feed-filter-chip-bar-renderer yt-chip-cloud-chip-renderer[aria-selected="true"]',
  'yt-chip-cloud-renderer yt-chip-cloud-chip-renderer[selected]',
  'yt-chip-cloud-renderer yt-chip-cloud-chip-renderer[aria-selected="true"]',
  'yt-chip-cloud-renderer chip-shape[aria-selected="true"]',
  'yt-chip-cloud-renderer button[aria-selected="true"]',
  'yt-tab-group-shape [role="tab"][aria-selected="true"]',
  'tp-yt-paper-tabs tp-yt-paper-tab[aria-selected="true"]',
].join(', ');

function readActiveFilterChipSignature(scanRoot: ParentNode): string {
  const seen = new Set<Element>();
  const labels: string[] = [];
  const matches = scanRoot.querySelectorAll(SELECTED_FILTER_CHIP_SELECTOR);
  for (const el of matches) {
    if (seen.has(el) || isInsideHiddenYouTubePage(el)) continue;
    seen.add(el);
    const label = (el.getAttribute('aria-label') || el.textContent || '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLocaleLowerCase();
    if (label) labels.push(label);
  }
  return labels.join('|');
}

const ROOT_PENDING_RETRY_DELAYS_MS = [50, 100, 150, 250, 400, 700, 1200] as const;
const UNEVALUATED_RETRY_DELAYS_MS = [2000, 4500] as const;
const MAX_RECENT_RESULTS = 400;

function applyInlineHighlight(el: HTMLElement, highlighters: RuleMatch[]): void {
  if (highlighters.length === 0) return;
  const primary = highlighters[0];
  const primaryColor = primary.glowColor || '#38bdf8';
  const sig = highlighters
    .map(
      (h) =>
        `${h.ruleId}|${h.glowColor || '#38bdf8'}|${Math.round(h.score * 100)}|${h.ruleName}|${h.matchSource ?? ''}|${h.matchedExcerpt ?? ''}|${h.matchDetail ?? ''}`
    )
    .join(';');

  if (el.getAttribute('data-ytai-inline-highlight') !== 'true') {
    el.setAttribute('data-ytai-inline-highlight', 'true');
  }
  if (el.style.getPropertyValue('--ytai-glow-color') !== primaryColor) {
    el.style.setProperty('--ytai-glow-color', primaryColor);
  }

  const existingWrap = el.querySelector<HTMLDivElement>(':scope > [data-ytai-role="inline-pill"]');
  if (existingWrap && existingWrap.dataset.ytaiPillSig === sig) {
    return;
  }

  const wrap = existingWrap ?? document.createElement('div');
  wrap.className = 'ytai-inline-pills';
  wrap.setAttribute('data-ytai-role', 'inline-pill');
  wrap.dataset.ytaiPillSig = sig;
  wrap.replaceChildren();

  for (const h of highlighters) {
    const pillColor = h.glowColor || '#38bdf8';
    const reason = formatMatchReason(h);
    const pill = document.createElement('span');
    pill.className = 'ytai-inline-pill';
    pill.setAttribute('data-ytai-rule-id', h.ruleId);
    if (h.matchSource) {
      pill.setAttribute('data-ytai-match-source', h.matchSource);
    }
    pill.setAttribute('data-ytai-match-reason', reason.summary);
    pill.setAttribute('aria-label', reason.summary);
    pill.style.backgroundColor = pillColor;
    pill.style.color = getReadablePillTextColor(pillColor);
    pill.textContent = `${Math.round(h.score * 100)}% · ${h.ruleName}`;
    pill.addEventListener('mouseenter', () => showTagTooltip(pill, h));
    pill.addEventListener('mouseleave', () => hideTagTooltip(pill));
    wrap.appendChild(pill);
  }

  if (!existingWrap) {
    el.appendChild(wrap);
  }
}

function removeInlineHighlight(el: HTMLElement): void {
  if (el.hasAttribute('data-ytai-inline-highlight')) {
    el.removeAttribute('data-ytai-inline-highlight');
    el.style.removeProperty('--ytai-glow-color');
  }
  const pill = el.querySelector(':scope > [data-ytai-role="inline-pill"]');
  if (pill) {
    pill.remove();
  }
}

const GENERIC_CHANNEL_NAMES = new Set(['youtube', 'mix', 'unknown', 'music']);

function collectNormalizedChannelKeys(channelUrl?: string, channelName?: string): string[] {
  const keys: string[] = [];
  if (channelUrl) {
    try {
      const parsed = new URL(channelUrl, 'https://www.youtube.com');
      const path = parsed.pathname.replace(/\/+$/, '').toLowerCase();
      if (path && path !== '/') {
        keys.push(`url:${path}`);
      }
    } catch {
      const clean = channelUrl.trim().replace(/\/+$/, '').toLowerCase();
      if (clean) keys.push(`url:${clean}`);
    }
  }
  if (channelName) {
    const clean = channelName.replace(/\s+/g, ' ').trim().toLocaleLowerCase();
    if (clean.length >= 2 && !GENERIC_CHANNEL_NAMES.has(clean)) {
      keys.push(`name:${clean}`);
    }
  }
  return keys;
}

function preferChannelUrl(prev?: string, next?: string): string | undefined {
  if (!next) return prev;
  if (!prev) return next;
  if (next.includes('/@') && !prev.includes('/@')) return next;
  return prev;
}

export class CardSurfaceScanner {
  private readonly surface: Extract<SurfaceType, 'feed' | 'sidebar'>;
  private readonly cardSelector: string;
  private readonly sponsoredCardSelector?: string;
  private readonly scanRootResolver: () => ParentNode | null;
  private readonly sponsoredScanRootResolver?: () => ParentNode | null;
  private readonly deduplicateOriginal: () => boolean;
  private readonly shelf: HighlightShelfController;
  private readonly interactionMetaByVideoId = new Map<string, CardInteractionMetaItem>();
  private readonly onRequestEvaluate: (videos: VideoCardInput[]) => void;
  private readonly onSponsoredCardBlocked?: (info: {
    videoId: string;
    title: string;
    channelName: string;
    surface: Extract<SurfaceType, 'feed' | 'sidebar'>;
    reason?: string;
  }) => void;
  private readonly onFilterChipChanged?: () => void;
  private readonly onPageStatsChanged?: () => void;
  private readonly onDiagnostic?: (
    level: DiagnosticLevel,
    event: string,
    message: string,
    data?: Record<string, unknown>
  ) => void;
  private lastScanMissingRootLogged = false;

  private readonly trackedByVideoId = new Map<string, TrackedCard>();
  private readonly elementToVideoId = new WeakMap<HTMLElement, string>();
  private readonly trackedSponsoredById = new Map<
    string,
    {
      element: HTMLElement;
      elements: Set<HTMLElement>;
      match: RuleMatch;
      title: string;
      channelName: string;
    }
  >();
  private readonly maskedSponsoredElements = new Set<HTMLElement>();
  private readonly sponsoredIdByElement = new WeakMap<HTMLElement, string>();
  private readonly reportedSponsoredIds = new Set<string>();
  private sponsoredAdSeq = 0;
  private readonly revealedFeedMasks = new Set<string>();
  private readonly dismissedVideoIds = new Set<string>();
  private readonly dismissedChannelKeys = new Set<string>();
  private readonly recentResultsByKey = new Map<string, CachedCardResult>();
  private readonly visibleElements = new WeakSet<Element>();
  private readonly staleContinuationEls = new Set<HTMLElement>();

  private mutationObserver: MutationObserver | null = null;
  private intersectionObserver: IntersectionObserver | null = null;
  private scanTimer: number | null = null;
  private scanTimerDelay = Infinity;
  private rootRetryTimer: number | null = null;
  private rootRetryAttempt = 0;
  private retryTimer: number | null = null;
  private retryAttempt = 0;
  private active = false;
  private ruleSetHash = '';
  private masterEnabled = true;
  private hideSponsoredVideos = false;
  private localRules: Rule[] = [];
  private localAiEnabled = false;
  private scanGeneration = 1;
  private lastScrollScanAt = 0;
  private scrollTrailingTimer: number | null = null;
  private lastActiveChipSignature: string | null = null;
  private searchLoadMoreRequested = false;
  private searchLastScrollY: number | null = null;
  private searchPausedContinuationEl: HTMLElement | null = null;
  private searchLoadMoreWrapEl: HTMLDivElement | null = null;
  private readonly onScroll = (event: Event) => {
    if (event.target instanceof Element && event.target.closest('.ytai-shelf')) {
      return;
    }
    this.scanGeneration++;
    if (
      typeof window !== 'undefined' &&
      this.searchLastScrollY !== null &&
      Math.abs(window.scrollY - this.searchLastScrollY) >= 120
    ) {
      this.searchLastScrollY = window.scrollY;
    }
    const now = Date.now();
    if (now - this.lastScrollScanAt >= 50) {
      this.lastScrollScanAt = now;
      if (this.scrollTrailingTimer !== null) {
        window.clearTimeout(this.scrollTrailingTimer);
        this.scrollTrailingTimer = null;
      }
      this.scheduleScan(16);
    } else if (this.scrollTrailingTimer === null) {
      const remaining = Math.max(10, 50 - (now - this.lastScrollScanAt));
      this.scrollTrailingTimer = window.setTimeout(() => {
        this.scrollTrailingTimer = null;
        this.lastScrollScanAt = Date.now();
        this.scanNow();
      }, remaining);
    }
  };
  private readonly onFilterChipClick = (event: Event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest(FILTER_CHIP_CONTAINER_SELECTOR)) {
      const chip = target.closest(
        'yt-chip-cloud-chip-renderer, chip-shape, [role="tab"], tp-yt-paper-tab'
      );
      const isSelected =
        chip &&
        (chip.hasAttribute('selected') || chip.getAttribute('aria-selected') === 'true');
      if (chip && !isSelected) {
        this.scanGeneration++;
        this.shelf.clear();
        this.clearSearchContinuationGuard();
        this.clearStaleContinuationSpinners();
      }
      this.scheduleScan(30);
    }
  };

  private isAnyRuleExecutionEnabled(): boolean {
    return this.masterEnabled || this.hideSponsoredVideos;
  }

  public setLocalFastPathConfig(rules: Rule[], aiEnabled: boolean): void {
    this.localRules = rules;
    this.localAiEnabled = aiEnabled;
  }

  constructor(options: {
    surface: Extract<SurfaceType, 'feed' | 'sidebar'>;
    cardSelector: string;
    sponsoredCardSelector?: string;
    scanRootResolver?: () => ParentNode | null;
    sponsoredScanRootResolver?: () => ParentNode | null;
    mountResolver: () => HTMLElement | ShelfMountPoint | null;
    deduplicateOriginal?: () => boolean;
    maxShelfItems?: () => number;
    onRequestEvaluate: (videos: VideoCardInput[]) => void;
    onSponsoredCardBlocked?: (info: {
      videoId: string;
      title: string;
      channelName: string;
      surface: Extract<SurfaceType, 'feed' | 'sidebar'>;
      reason?: string;
    }) => void;
    onOpenNativeMenu?: (
      sourceCard: HTMLElement,
      anchorBtn: HTMLElement,
      card: Pick<VideoCardInput, 'videoId' | 'channelName' | 'channelUrl'>
    ) => void;
    onFilterChipChanged?: () => void;
    onPageStatsChanged?: () => void;
    onDiagnostic?: (
      level: DiagnosticLevel,
      event: string,
      message: string,
      data?: Record<string, unknown>
    ) => void;
  }) {
    this.surface = options.surface;
    this.cardSelector = options.cardSelector;
    this.sponsoredCardSelector = options.sponsoredCardSelector;
    this.scanRootResolver = options.scanRootResolver ?? (() => document);
    this.sponsoredScanRootResolver = options.sponsoredScanRootResolver;
    this.deduplicateOriginal = options.deduplicateOriginal ?? (() => true);
    this.onRequestEvaluate = options.onRequestEvaluate;
    this.onSponsoredCardBlocked = options.onSponsoredCardBlocked;
    this.onFilterChipChanged = options.onFilterChipChanged;
    this.onPageStatsChanged = options.onPageStatsChanged;
    this.onDiagnostic = options.onDiagnostic;
    this.shelf = new HighlightShelfController({
      orientation: options.surface === 'sidebar' ? 'vertical' : 'horizontal',
      layoutMode: () =>
        options.surface === 'sidebar'
          ? 'vertical'
          : isSearchResultsPage()
            ? 'search-list'
            : 'grid',
      mountResolver: options.mountResolver,
      deduplicateOriginal: this.deduplicateOriginal,
      maxDisplayedItems: options.maxShelfItems,
      onOpenNativeMenu: options.onOpenNativeMenu,
    });
  }

  public ingestCardInteractionMeta(items: CardInteractionMetaItem[]): void {
    let shouldRescan = false;
    for (const item of items) {
      if (
        !item?.videoId ||
        (!item.channelUrl &&
          !item.animatedPreviewUrl &&
          !item.descriptionSnippet &&
          !item.isLive &&
          !item.isAgeRestricted)
      ) {
        continue;
      }
      const prev = this.interactionMetaByVideoId.get(item.videoId);
      const merged: CardInteractionMetaItem = {
        videoId: item.videoId,
        channelUrl: preferChannelUrl(prev?.channelUrl, item.channelUrl),
        animatedPreviewUrl: item.animatedPreviewUrl || prev?.animatedPreviewUrl,
        descriptionSnippet:
          (item.descriptionSnippet?.length ?? 0) > (prev?.descriptionSnippet?.length ?? 0)
            ? item.descriptionSnippet
            : prev?.descriptionSnippet,
        isLive: Boolean(prev?.isLive || item.isLive) || undefined,
        isAgeRestricted: Boolean(prev?.isAgeRestricted || item.isAgeRestricted) || undefined,
      };
      if (
        this.interactionMetaByVideoId.size >= 1500 &&
        !this.interactionMetaByVideoId.has(item.videoId)
      ) {
        const oldest = this.interactionMetaByVideoId.keys().next().value;
        if (oldest) this.interactionMetaByVideoId.delete(oldest);
      }
      this.interactionMetaByVideoId.set(item.videoId, merged);

      const tracked = this.trackedByVideoId.get(item.videoId);
      if (tracked) {
        const nextChannelUrl = tracked.input.isMix
          ? undefined
          : preferChannelUrl(tracked.input.channelUrl, merged.channelUrl);
        const nextPreviewUrl = merged.animatedPreviewUrl || tracked.input.animatedPreviewUrl;
        if (
          nextChannelUrl !== tracked.input.channelUrl ||
          nextPreviewUrl !== tracked.input.animatedPreviewUrl
        ) {
          tracked.input = {
            ...tracked.input,
            channelUrl: nextChannelUrl,
            animatedPreviewUrl: nextPreviewUrl,
          };
          this.shelf.updateCardInteractionMeta(item.videoId, {
            channelUrl: nextChannelUrl,
            animatedPreviewUrl: nextPreviewUrl,
          });
        }
        const enrichesEvalInput =
          ((merged.descriptionSnippet?.length ?? 0) > (tracked.input.snippet?.length ?? 0)) ||
          (Boolean(merged.isLive) && !tracked.input.isLive) ||
          (Boolean(merged.isAgeRestricted) && !tracked.input.isAgeRestricted);
        if (enrichesEvalInput && this.active && this.masterEnabled) {
          shouldRescan = true;
        }
      }
    }
    if (shouldRescan) {
      this.scheduleScan(60);
    }
  }

  private isInputDismissed(
    input: Pick<VideoCardInput, 'videoId' | 'channelName' | 'channelUrl' | 'isMix'>
  ): boolean {
    if (this.dismissedVideoIds.has(input.videoId)) return true;
    if (!input.isMix && this.dismissedChannelKeys.size > 0) {
      for (const key of collectNormalizedChannelKeys(input.channelUrl, input.channelName)) {
        if (this.dismissedChannelKeys.has(key)) return true;
      }
    }
    return false;
  }

  private disposeDismissedVideo(videoId: string, preserveDeduped: boolean): boolean {
    const rec = this.trackedByVideoId.get(videoId);
    const wasInShelf = this.shelf.getSortedEntries().some((e) => e.card.videoId === videoId);
    this.shelf.removeVideo(videoId, { preserveDeduped });
    this.clearRevealedForVideo(videoId);
    if (this.ruleSetHash) {
      this.recentResultsByKey.delete(`${this.ruleSetHash}:${videoId}`);
    }
    if (!rec) {
      return wasInShelf;
    }
    for (const el of rec.elements) {
      if (!el.isConnected) continue;
      removeMaskFromCard(el);
      removeRevealedBlockedState(el);
      removeInlineHighlight(el);
      if (!preserveDeduped) {
        el.removeAttribute('data-ytai-deduped');
      }
    }
    this.trackedByVideoId.delete(videoId);
    return true;
  }

  /**
   * Immediately disposes a video (or all videos from the same channel on this page)
   * when the user clicks "Not interested" or "Don't recommend channel" in YouTube's
   * native options menu from the Highlighted Shelf.
   */
  public dismissVideoOrChannel(info: {
    videoId: string;
    scope: 'video' | 'channel';
    channelName?: string;
    channelUrl?: string;
  }): void {
    if (!info.videoId) return;
    const preserveDeduped = this.deduplicateOriginal();
    const primaryRec = this.trackedByVideoId.get(info.videoId);
    this.dismissedVideoIds.add(info.videoId);

    const channelKeys = new Set<string>();
    if (info.scope === 'channel' && !primaryRec?.input.isMix) {
      for (const key of collectNormalizedChannelKeys(info.channelUrl, info.channelName)) {
        channelKeys.add(key);
      }
      if (primaryRec) {
        for (const key of collectNormalizedChannelKeys(
          primaryRec.input.channelUrl,
          primaryRec.input.channelName
        )) {
          channelKeys.add(key);
        }
      }
      for (const key of channelKeys) {
        this.dismissedChannelKeys.add(key);
      }
    }

    let changed = this.disposeDismissedVideo(info.videoId, preserveDeduped);

    if (channelKeys.size > 0) {
      for (const [vid, rec] of [...this.trackedByVideoId]) {
        if (rec.input.isMix) continue;
        const recKeys = collectNormalizedChannelKeys(rec.input.channelUrl, rec.input.channelName);
        if (recKeys.some((k) => channelKeys.has(k))) {
          this.dismissedVideoIds.add(vid);
          if (this.disposeDismissedVideo(vid, preserveDeduped)) {
            changed = true;
          }
        }
      }
    }

    if (changed) {
      this.onPageStatsChanged?.();
    }
  }

  public getLivePageCounts(): {
    scannedIds: Set<string>;
    blockedIds: Set<string>;
    highlightedIds: Set<string>;
  } {
    const scannedIds = new Set<string>();
    const blockedIds = new Set<string>();
    const highlightedIds = new Set<string>();
    if (!this.active || !this.isAnyRuleExecutionEnabled()) {
      return { scannedIds, blockedIds, highlightedIds };
    }
    if (this.masterEnabled) {
      for (const rec of this.trackedByVideoId.values()) {
        const res = rec.lastResult;
        if (!res) continue;
        if (this.ruleSetHash && res.ruleSetHash && res.ruleSetHash !== this.ruleSetHash) continue;
        let hasVisibleEl = false;
        for (const el of rec.elements) {
          if (el.isConnected && !isInsideHiddenYouTubePage(el)) {
            hasVisibleEl = true;
            break;
          }
        }
        if (!hasVisibleEl) continue;
        scannedIds.add(rec.videoId);
        if (res.topFilter) {
          blockedIds.add(rec.videoId);
        } else if (res.topHighlighter) {
          highlightedIds.add(rec.videoId);
        }
      }
    }
    if (this.hideSponsoredVideos) {
      for (const [spId, rec] of this.trackedSponsoredById) {
        let hasVisibleEl = false;
        for (const el of rec.elements) {
          if (el.isConnected && !isInsideHiddenYouTubePage(el)) {
            hasVisibleEl = true;
            break;
          }
        }
        if (!hasVisibleEl) continue;
        scannedIds.add(spId);
        blockedIds.add(spId);
      }
    }
    return { scannedIds, blockedIds, highlightedIds };
  }

  private clearSponsoredElement(el: HTMLElement): void {
    this.maskedSponsoredElements.delete(el);
    removeMaskFromCard(el);
    removeRevealedBlockedState(el);
    el.removeAttribute('data-ytai-sponsored-mask');
    el.removeAttribute('data-ytai-sponsored-surface');
  }

  private clearAllSponsoredMasks(): void {
    for (const rec of this.trackedSponsoredById.values()) {
      for (const el of rec.elements) {
        this.clearSponsoredElement(el);
      }
    }
    for (const el of this.maskedSponsoredElements) {
      this.clearSponsoredElement(el);
    }
    if (typeof document !== 'undefined') {
      for (const el of document.querySelectorAll<HTMLElement>(
        `[data-ytai-sponsored-surface="${this.surface}"]`
      )) {
        this.clearSponsoredElement(el);
      }
    }
    this.trackedSponsoredById.clear();
    this.maskedSponsoredElements.clear();
    this.reportedSponsoredIds.clear();
    const suffix = `:${SPONSORED_RULE_ID}`;
    for (const key of this.revealedFeedMasks) {
      if (key.endsWith(suffix)) {
        this.revealedFeedMasks.delete(key);
      }
    }
  }

  private rehideSponsoredCard(spId: string, clickedEl?: HTMLElement): void {
    this.clearRevealedForVideo(spId);
    const rec = this.trackedSponsoredById.get(spId);
    if (!this.active || !this.hideSponsoredVideos) {
      if (clickedEl) {
        this.clearSponsoredElement(clickedEl);
      }
      if (rec) {
        for (const targetEl of rec.elements) {
          this.clearSponsoredElement(targetEl);
        }
      }
      return;
    }
    const match: RuleMatch = rec?.match ?? {
      ruleId: SPONSORED_RULE_ID,
      ruleName: SPONSORED_RULE_NAME,
      ruleType: 'filter',
      score: 1,
      modality: 'shorts_ad',
      matchSource: 'shorts_ad',
    };
    const targets = new Set<HTMLElement>();
    if (rec) {
      for (const el of rec.elements) {
        if (el.isConnected) targets.add(el);
      }
    }
    if (clickedEl && clickedEl.isConnected) {
      targets.add(clickedEl);
    }
    for (const targetEl of targets) {
      removeRevealedBlockedState(targetEl);
      mountMaskOnCard(targetEl, {
        match,
        allFilterMatches: [match],
        variant: this.resolveMaskVariant(targetEl),
        buttonLabel: 'Reveal anyway',
        onReveal: () => this.revealSponsoredCard(spId, targetEl),
      });
      targetEl.setAttribute('data-ytai-sponsored-mask', 'true');
      targetEl.setAttribute('data-ytai-sponsored-surface', this.surface);
      this.maskedSponsoredElements.add(targetEl);
    }
  }

  private revealSponsoredCard(spId: string, clickedEl?: HTMLElement): void {
    const rec = this.trackedSponsoredById.get(spId);
    if (clickedEl && clickedEl.isConnected) {
      removeMaskFromCard(clickedEl);
    }
    if (!this.active || !this.hideSponsoredVideos) {
      if (clickedEl) {
        this.clearSponsoredElement(clickedEl);
      }
      if (rec) {
        for (const targetEl of rec.elements) {
          this.clearSponsoredElement(targetEl);
        }
      }
      return;
    }
    this.revealedFeedMasks.add(`${spId}:${SPONSORED_RULE_ID}`);
    const match: RuleMatch = rec?.match ?? {
      ruleId: SPONSORED_RULE_ID,
      ruleName: SPONSORED_RULE_NAME,
      ruleType: 'filter',
      score: 1,
      modality: 'shorts_ad',
      matchSource: 'shorts_ad',
    };
    const targets = new Set<HTMLElement>();
    if (rec) {
      for (const el of rec.elements) {
        if (el.isConnected) targets.add(el);
      }
    }
    if (clickedEl && clickedEl.isConnected) {
      targets.add(clickedEl);
    }
    for (const targetEl of targets) {
      removeMaskFromCard(targetEl);
      const variant =
        this.resolveMaskVariant(targetEl) === 'compact' ? 'compact' : 'card';
      applyRevealedBlockedState(targetEl, {
        match,
        allFilterMatches: [match],
        variant,
        onRehide: () => this.rehideSponsoredCard(spId, targetEl),
      });
      targetEl.setAttribute('data-ytai-sponsored-mask', 'true');
      targetEl.setAttribute('data-ytai-sponsored-surface', this.surface);
      this.maskedSponsoredElements.add(targetEl);
    }
  }

  private scanSponsoredCards(scanRoot: ParentNode): void {
    if (!this.hideSponsoredVideos || !this.sponsoredCardSelector) {
      const hasAnyMasked =
        this.trackedSponsoredById.size > 0 ||
        this.maskedSponsoredElements.size > 0 ||
        (typeof document !== 'undefined' &&
          Boolean(document.querySelector(`[data-ytai-sponsored-surface="${this.surface}"]`)));
      if (hasAnyMasked) {
        this.clearAllSponsoredMasks();
        this.onPageStatsChanged?.();
      }
      return;
    }

    const candidates = scanRoot.querySelectorAll<HTMLElement>(this.sponsoredCardSelector);
    const detectedSet = new Set<HTMLElement>();
    const detectedList: Array<{ el: HTMLElement; reason: string }> = [];

    for (const el of candidates) {
      if (el.closest('.ytai-shelf') && !el.closest('.ytai-shelf-native-host')) continue;
      if (isInsideHiddenYouTubePage(el)) continue;
      if (this.surface === 'feed' && isInsideSearchSecondaryPanel(el)) continue;
      const reason = detectSponsoredVideoCard(el);
      if (reason) {
        detectedSet.add(el);
        detectedList.push({ el, reason });
      }
    }

    const topLevelDetected: Array<{ el: HTMLElement; reason: string }> = [];
    const activeTopLevelEls = new Set<HTMLElement>();
    for (const item of detectedList) {
      // Skip nested sponsored sub-renderers when an ancestor card is already detected as sponsored
      let ancestor: HTMLElement | null = item.el.parentElement;
      let hasSponsoredAncestor = false;
      while (ancestor) {
        if (detectedSet.has(ancestor)) {
          hasSponsoredAncestor = true;
          break;
        }
        ancestor = ancestor.parentElement;
      }
      if (!hasSponsoredAncestor) {
        topLevelDetected.push(item);
        activeTopLevelEls.add(item.el);
      }
    }

    let statsChanged = false;
    for (const [spId, rec] of [...this.trackedSponsoredById]) {
      for (const prevEl of [...rec.elements]) {
        if (!activeTopLevelEls.has(prevEl)) {
          this.clearSponsoredElement(prevEl);
          rec.elements.delete(prevEl);
          statsChanged = true;
        }
      }
      if (rec.elements.size === 0) {
        this.trackedSponsoredById.delete(spId);
      } else if (!rec.elements.has(rec.element)) {
        rec.element = rec.elements.values().next().value!;
      }
    }
    for (const maskedEl of [...this.maskedSponsoredElements]) {
      if (!activeTopLevelEls.has(maskedEl)) {
        this.clearSponsoredElement(maskedEl);
      }
    }

    for (const { el, reason } of topLevelDetected) {
      for (const nestedMasked of el.querySelectorAll<HTMLElement>('[data-ytai-sponsored-mask="true"]')) {
        this.clearSponsoredElement(nestedMasked);
      }

      const meta = extractSponsoredCardMeta(el);
      const existingMappedId = this.sponsoredIdByElement.get(el);
      const spId =
        meta.videoId ??
        (existingMappedId && existingMappedId.startsWith('ytai-ad-')
          ? existingMappedId
          : `ytai-ad-${++this.sponsoredAdSeq}`);
      if (existingMappedId && existingMappedId !== spId) {
        const prevSponsored = this.trackedSponsoredById.get(existingMappedId);
        if (prevSponsored) {
          prevSponsored.elements.delete(el);
          if (prevSponsored.elements.size === 0) {
            this.trackedSponsoredById.delete(existingMappedId);
          } else if (prevSponsored.element === el) {
            prevSponsored.element = prevSponsored.elements.values().next().value!;
          }
        }
      }
      this.sponsoredIdByElement.set(el, spId);

      // If an organic tracked record previously lived on this DOM slot, detach it cleanly
      const prevOrganicId = this.elementToVideoId.get(el);
      if (prevOrganicId) {
        this.elementToVideoId.delete(el);
        const prevRec = this.trackedByVideoId.get(prevOrganicId);
        if (prevRec) {
          prevRec.elements.delete(el);
          if (prevRec.elements.size === 0) {
            this.shelf.removeVideo(prevOrganicId);
            this.clearRevealedForVideo(prevOrganicId);
            this.trackedByVideoId.delete(prevOrganicId);
          } else if (prevRec.element === el) {
            prevRec.element = prevRec.elements.values().next().value!;
          }
        }
      }

      const advertiserLabel = meta.channelName || meta.title || undefined;
      const match: RuleMatch = {
        ruleId: SPONSORED_RULE_ID,
        ruleName: SPONSORED_RULE_NAME,
        ruleType: 'filter',
        score: 1,
        modality: 'shorts_ad',
        matchSource: 'shorts_ad',
        matchedExcerpt: advertiserLabel,
      };
      const existingRec = this.trackedSponsoredById.get(spId);
      const elementsSet = existingRec?.elements ?? new Set<HTMLElement>();
      const isNew = !existingRec;
      const elementAdded = !elementsSet.has(el);
      elementsSet.add(el);
      this.trackedSponsoredById.set(spId, {
        element: existingRec?.element && elementsSet.has(existingRec.element) ? existingRec.element : el,
        elements: elementsSet,
        match,
        title: meta.title || existingRec?.title || 'Sponsored Video',
        channelName: meta.channelName || existingRec?.channelName || 'Sponsored',
      });
      if (isNew || elementAdded) {
        statsChanged = true;
      }

      for (const video of el.querySelectorAll('video')) {
        try {
          if (!video.paused) video.pause();
        } catch {
          // Ignore pause errors on stubbed media elements
        }
      }

      if (this.revealedFeedMasks.has(`${spId}:${SPONSORED_RULE_ID}`)) {
        removeMaskFromCard(el);
        const variant = this.resolveMaskVariant(el) === 'compact' ? 'compact' : 'card';
        applyRevealedBlockedState(el, {
          match,
          allFilterMatches: [match],
          variant,
          onRehide: () => this.rehideSponsoredCard(spId, el),
        });
      } else {
        removeRevealedBlockedState(el);
        mountMaskOnCard(el, {
          match,
          allFilterMatches: [match],
          variant: this.resolveMaskVariant(el),
          buttonLabel: 'Reveal anyway',
          onReveal: () => this.revealSponsoredCard(spId, el),
        });
      }
      el.setAttribute('data-ytai-sponsored-mask', 'true');
      el.setAttribute('data-ytai-sponsored-surface', this.surface);
      this.maskedSponsoredElements.add(el);

      if (!this.reportedSponsoredIds.has(spId)) {
        this.reportedSponsoredIds.add(spId);
        this.onSponsoredCardBlocked?.({
          videoId: spId,
          title: meta.title || 'Sponsored Video',
          channelName: meta.channelName || 'Sponsored',
          surface: this.surface,
          reason,
        });
      }
    }

    if (statsChanged) {
      this.onPageStatsChanged?.();
    }
  }

  private rehideVideo(videoId: string): void {
    this.clearRevealedForVideo(videoId);
    const rec = this.trackedByVideoId.get(videoId);
    if (!rec) return;
    for (const targetEl of rec.elements) {
      if (targetEl.isConnected) {
        removeRevealedBlockedState(targetEl);
      }
    }
    if (rec.lastResult && (!this.ruleSetHash || rec.lastResult.ruleSetHash === this.ruleSetHash)) {
      this.applyEvaluationResult(rec.lastResult, true);
    }
  }

  public start(ruleSetHash: string, masterEnabled: boolean, hideSponsoredVideos = false): void {
    this.stop();
    this.active = true;
    this.ruleSetHash = ruleSetHash;
    this.masterEnabled = masterEnabled;
    this.hideSponsoredVideos = hideSponsoredVideos;

    if (typeof IntersectionObserver !== 'undefined') {
      this.intersectionObserver = new IntersectionObserver(
        (entries) => {
          let needsViewportScan = false;
          for (const entry of entries) {
            if (entry.isIntersecting) {
              this.visibleElements.add(entry.target);
              if (entry.target instanceof HTMLElement) {
                const vid = this.elementToVideoId.get(entry.target);
                const rec = vid ? this.trackedByVideoId.get(vid) : undefined;
                if (!vid || !rec || (rec.input.priority > 1 && !rec.lastResult?.topFilter)) {
                  needsViewportScan = true;
                }
              }
            } else {
              this.visibleElements.delete(entry.target);
            }
          }
          if (needsViewportScan) {
            this.scanGeneration++;
            this.scheduleScan(20);
          }
        },
        { rootMargin: '250px' }
      );
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('scroll', this.onScroll, { capture: true, passive: true });
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('click', this.onFilterChipClick, { capture: true, passive: true });
    }

    this.mutationObserver = new MutationObserver((mutations) => {
      // Ignore mutations caused by our own mask overlays, inline pills, or Highlighted Shelf,
      // while still watching relocated native cards inside `.ytai-shelf-native-host` for dismissals/recycling.
      const hasExternalMutation = mutations.some((m) => {
        const targetEl = m.target instanceof Element ? m.target : m.target.parentElement;
        if (!targetEl) return false;
        if (
          targetEl.closest(
            '[data-ytai-role="shelf-native-footer"], [data-ytai-role="mask-overlay"], [data-ytai-role="search-load-more"]'
          )
        ) {
          return false;
        }
        if (targetEl.closest('.ytai-shelf-native-host')) {
          if (m.type === 'attributes') {
            return Boolean(m.attributeName && ALLOWED_NATIVE_HOST_ATTRS.has(m.attributeName));
          }
          if (m.type === 'childList') {
            return [...m.addedNodes].some(
              (n) =>
                n instanceof Element &&
                (n.matches(NATIVE_HOST_DISMISSAL_SELECTOR) ||
                  Boolean(n.querySelector(NATIVE_HOST_DISMISSAL_SELECTOR)))
            );
          }
          return false;
        }
        if (targetEl.closest(OWN_OVERLAY_SELECTOR)) return false;
        if (m.type === 'childList') {
          const touched = [...m.addedNodes, ...m.removedNodes];
          if (
            touched.length > 0 &&
            touched.every(
              (n) =>
                n instanceof Element &&
                (n.matches(OWN_OVERLAY_SELECTOR) || Boolean(n.closest(OWN_OVERLAY_SELECTOR)))
            )
          ) {
            return false;
          }
        }
        return true;
      });
      if (hasExternalMutation) {
        this.scheduleScan();
      }
    });
    this.mutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: [
        'href',
        'title',
        'src',
        'hidden',
        'is-dismissed',
        'dismissed',
        'role',
        'selected',
        'aria-selected',
        'aria-label',
        'is-ad',
        'data-ytai-music',
        'data-ytai-music-mix',
      ],
    });
    // Also observe inline `style` visibility toggles directly on YouTube top-level page shells
    // (`subtree: false` keeps zero noise from video players while catching display:none swaps at 0ms!)
    for (const pageEl of document.querySelectorAll('ytd-search, ytd-browse, ytd-watch-flexy, ytd-watch-grid')) {
      this.mutationObserver.observe(pageEl, {
        attributes: true,
        attributeFilter: ['hidden', 'style', 'role'],
      });
    }

    this.scanNow();
    this.scheduleUnevaluatedRetry(true);
  }

  /**
   * Called after YouTube SPA navigation finishes (`yt-navigate-finish` / `yt-page-data-updated`)
   * or when a tab returns from visibility/BFCache so cards revealed after `popstate` are scanned immediately.
   */
  public refresh(): void {
    if (!this.active || !this.isAnyRuleExecutionEnabled()) return;
    this.scanNow();
    if (this.hasPendingOrMissingCards()) {
      this.scheduleUnevaluatedRetry(true);
    }
  }

  private clearRootRetryTimer(): void {
    if (this.rootRetryTimer !== null) {
      window.clearTimeout(this.rootRetryTimer);
      this.rootRetryTimer = null;
    }
    this.rootRetryAttempt = 0;
  }

  private scheduleRootDiscoveryRetry(resetAttempts = false): void {
    if (!this.active || !this.isAnyRuleExecutionEnabled()) return;
    if (resetAttempts) {
      this.clearRootRetryTimer();
    }
    if (this.rootRetryTimer !== null) return;
    if (this.rootRetryAttempt >= ROOT_PENDING_RETRY_DELAYS_MS.length) return;
    const delayMs = ROOT_PENDING_RETRY_DELAYS_MS[this.rootRetryAttempt];
    this.rootRetryTimer = window.setTimeout(() => {
      this.rootRetryTimer = null;
      if (!this.active || !this.isAnyRuleExecutionEnabled()) return;
      this.rootRetryAttempt++;
      const hasDiscovered =
        this.trackedByVideoId.size > 0 ||
        (this.hideSponsoredVideos && !this.masterEnabled && this.trackedSponsoredById.size > 0);
      if (hasDiscovered) {
        this.clearRootRetryTimer();
        return;
      }
      this.scanNow();
      const hasDiscoveredAfterScan =
        this.trackedByVideoId.size > 0 ||
        (this.hideSponsoredVideos && !this.masterEnabled && this.trackedSponsoredById.size > 0);
      if (!hasDiscoveredAfterScan) {
        this.scheduleRootDiscoveryRetry(false);
      } else {
        this.clearRootRetryTimer();
        this.scheduleUnevaluatedRetry(true);
      }
    }, delayMs);
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.retryAttempt = 0;
  }

  private clearAllRetryTimers(): void {
    this.clearRootRetryTimer();
    this.clearRetryTimer();
  }

  private hasPendingOrMissingCards(): boolean {
    if (this.trackedByVideoId.size === 0 && this.trackedSponsoredById.size === 0) return true;
    for (const rec of this.trackedByVideoId.values()) {
      if (rec.lastResult !== undefined) continue;
      for (const el of rec.elements) {
        if (el.isConnected && !isInsideHiddenYouTubePage(el)) {
          return true;
        }
      }
    }
    return false;
  }

  private scheduleUnevaluatedRetry(resetAttempts = false): void {
    if (!this.active || !this.masterEnabled) return;
    if (resetAttempts) {
      this.clearRetryTimer();
    }
    if (this.retryTimer !== null) return;
    if (this.retryAttempt >= UNEVALUATED_RETRY_DELAYS_MS.length) return;
    const delayMs = UNEVALUATED_RETRY_DELAYS_MS[this.retryAttempt];
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      if (!this.active || !this.masterEnabled) return;
      this.retryAttempt++;
      if (!this.hasPendingOrMissingCards()) {
        return;
      }
      this.onDiagnostic?.(
        'debug',
        'unevaluated_retry_sweep',
        `Retrying scan for unevaluated ${this.surface} cards (attempt ${this.retryAttempt})`,
        {
          surface: this.surface,
          trackedTotal: this.trackedByVideoId.size,
        }
      );
      this.scanNow(true);
      if (this.hasPendingOrMissingCards()) {
        this.scheduleUnevaluatedRetry(false);
      }
    }, delayMs);
  }

  public stop(): void {
    this.active = false;
    if (this.scanTimer !== null) {
      window.clearTimeout(this.scanTimer);
      this.scanTimer = null;
      this.scanTimerDelay = Infinity;
    }
    if (this.scrollTrailingTimer !== null) {
      window.clearTimeout(this.scrollTrailingTimer);
      this.scrollTrailingTimer = null;
    }
    this.clearAllRetryTimers();
    if (typeof window !== 'undefined') {
      window.removeEventListener('scroll', this.onScroll, { capture: true });
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('click', this.onFilterChipClick, { capture: true });
    }
    this.mutationObserver?.disconnect();
    this.mutationObserver = null;
    this.intersectionObserver?.disconnect();
    this.intersectionObserver = null;

    for (const rec of this.trackedByVideoId.values()) {
      for (const el of rec.elements) {
        removeMaskFromCard(el);
        removeRevealedBlockedState(el);
        removeInlineHighlight(el);
        el.removeAttribute('data-ytai-deduped');
      }
    }
    this.trackedByVideoId.clear();
    this.clearAllSponsoredMasks();
    this.hideSponsoredVideos = false;
    // Reset manual "Reveal anyway" and page dismissal state whenever switching pages/routes
    this.revealedFeedMasks.clear();
    this.dismissedVideoIds.clear();
    this.dismissedChannelKeys.clear();
    this.lastActiveChipSignature = null;
    this.clearSearchContinuationGuard(true);
    this.clearStaleContinuationSpinners();
    this.shelf.clear();
    this.onPageStatsChanged?.();
  }

  public restoreRelocatedCards(): void {
    this.clearSearchContinuationGuard(true);
    this.clearStaleContinuationSpinners();
    this.shelf.clear();
  }

  private clearStaleContinuationSpinners(): void {
    for (const el of this.staleContinuationEls) {
      el.removeAttribute('data-ytai-stale-continuation');
    }
    this.staleContinuationEls.clear();
  }

  private syncStaleContinuationSpinners(scanRoot: ParentNode): void {
    for (const el of [...this.staleContinuationEls]) {
      if (!el.isConnected) {
        this.staleContinuationEls.delete(el);
      }
    }
    for (const cont of scanRoot.querySelectorAll<HTMLElement>('ytd-continuation-item-renderer')) {
      if (isInsideHiddenYouTubePage(cont)) continue;
      let isStale = false;
      let sib = cont.nextElementSibling;
      while (sib) {
        if (
          !sib.matches(OWN_OVERLAY_SELECTOR) &&
          (sib.matches('ytd-continuation-item-renderer') ||
            sib.matches(this.cardSelector) ||
            Boolean(sib.querySelector(this.cardSelector)))
        ) {
          isStale = true;
          break;
        }
        sib = sib.nextElementSibling;
      }
      if (!isStale) {
        const section = cont.closest('ytd-item-section-renderer');
        let secSib = section?.nextElementSibling ?? null;
        while (secSib) {
          if (
            !secSib.matches(OWN_OVERLAY_SELECTOR) &&
            Boolean(
              secSib.querySelector(`ytd-continuation-item-renderer, ${this.cardSelector}`)
            )
          ) {
            isStale = true;
            break;
          }
          secSib = secSib.nextElementSibling;
        }
      }
      if (isStale) {
        if (cont.getAttribute('data-ytai-stale-continuation') !== 'true') {
          cont.setAttribute('data-ytai-stale-continuation', 'true');
        }
        this.staleContinuationEls.add(cont);
      } else {
        if (cont.hasAttribute('data-ytai-stale-continuation')) {
          cont.removeAttribute('data-ytai-stale-continuation');
        }
        this.staleContinuationEls.delete(cont);
      }
    }
  }

  private clearSearchContinuationGuard(resetRequested = true): void {
    if (this.searchPausedContinuationEl) {
      this.searchPausedContinuationEl.removeAttribute('data-ytai-continuation-paused');
      this.searchPausedContinuationEl = null;
    }
    if (this.searchLoadMoreWrapEl) {
      this.searchLoadMoreWrapEl.remove();
      this.searchLoadMoreWrapEl = null;
    }
    if (resetRequested) {
      this.searchLoadMoreRequested = false;
      this.searchLastScrollY = null;
    }
  }

  private syncSearchContinuationGuard(scanRoot: ParentNode, newlyDiscoveredCount: number): void {
    this.syncStaleContinuationSpinners(scanRoot);
    const isSearchFeed = this.surface === 'feed' && isSearchResultsPage();
    const isWatchSidebar = this.surface === 'sidebar';
    if ((!isSearchFeed && !isWatchSidebar) || this.shelf.getRelocatedCount() < 3) {
      this.clearSearchContinuationGuard(true);
      return;
    }

    const liveContinuations = [
      ...scanRoot.querySelectorAll<HTMLElement>('ytd-continuation-item-renderer'),
    ].filter(
      (el) =>
        !isInsideHiddenYouTubePage(el) &&
        el.getAttribute('data-ytai-stale-continuation') !== 'true'
    );
    const continuationEl = liveContinuations[liveContinuations.length - 1] ?? null;
    if (!continuationEl) {
      this.clearSearchContinuationGuard(true);
      return;
    }

    if (this.searchLoadMoreRequested && newlyDiscoveredCount > 0) {
      this.searchLoadMoreRequested = false;
    }
    if (this.searchLoadMoreRequested) {
      this.clearSearchContinuationGuard(false);
      return;
    }

    const contentsEl = isSearchFeed
      ? scanRoot.querySelector<HTMLElement>('ytd-section-list-renderer > #contents')
      : (scanRoot.querySelector<HTMLElement>(
          'ytd-watch-next-secondary-results-renderer > #items, #related #items, ytd-watch-next-secondary-results-renderer > #contents'
        ) ?? (scanRoot instanceof HTMLElement ? scanRoot : null));
    let remainingRegularCards = 0;
    if (contentsEl) {
      for (const c of contentsEl.querySelectorAll<HTMLElement>(this.cardSelector)) {
        if (c.closest('.ytai-shelf')) continue;
        if (c.parentElement?.closest(this.cardSelector)) continue;
        if (c.getAttribute('data-ytai-deduped') === 'true') continue;
        if (c.getAttribute('data-ytai-relocated') === 'true') continue;
        if (isInsideHiddenYouTubePage(c)) continue;
        if (isYouTubeShortCardElement(c)) continue;
        remainingRegularCards++;
      }
    }

    const minRemaining = isWatchSidebar ? 5 : 4;
    if (remainingRegularCards >= minRemaining) {
      this.clearSearchContinuationGuard(true);
      return;
    }

    if (
      this.searchPausedContinuationEl === continuationEl &&
      this.searchLoadMoreWrapEl?.isConnected
    ) {
      return;
    }

    const rect = continuationEl.getBoundingClientRect();
    const isMeasurable = rect.width > 0 || rect.height > 0;
    const vh =
      (typeof window !== 'undefined'
        ? window.innerHeight || document.documentElement.clientHeight
        : 0) || 900;
    const nearViewport = rect.top <= vh + 250;
    const scrollY = typeof window !== 'undefined' ? window.scrollY || 0 : 0;
    const unscrolledNearTop =
      scrollY <= 160 ||
      (this.searchLastScrollY !== null && Math.abs(scrollY - this.searchLastScrollY) < 120);

    if (!isMeasurable || !nearViewport || !unscrolledNearTop) {
      return;
    }

    this.clearSearchContinuationGuard(false);
    this.searchLastScrollY = scrollY;
    continuationEl.setAttribute('data-ytai-continuation-paused', 'true');
    this.searchPausedContinuationEl = continuationEl;

    const wrap = document.createElement('div');
    wrap.className = 'ytai-search-load-more-wrap';
    wrap.setAttribute('data-ytai-role', 'search-load-more');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ytai-btn ytai-search-load-more';
    const label = document.createElement('span');
    label.textContent = isWatchSidebar ? 'Load more Up Next' : 'Load more search results';
    btn.append(createContentIcon('chevron-down', 13), label);
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.searchLoadMoreRequested = true;
      this.searchLastScrollY = typeof window !== 'undefined' ? window.scrollY || 0 : 0;
      this.clearSearchContinuationGuard(false);
    });
    wrap.appendChild(btn);
    continuationEl.parentNode?.insertBefore(wrap, continuationEl);
    this.searchLoadMoreWrapEl = wrap;
  }

  private clearRevealedForVideo(videoId: string): void {
    const prefix = `${videoId}:`;
    for (const key of this.revealedFeedMasks) {
      if (key.startsWith(prefix)) {
        this.revealedFeedMasks.delete(key);
      }
    }
  }

  private resetAllRevealedMasks(): void {
    if (this.revealedFeedMasks.size === 0) {
      return;
    }
    this.revealedFeedMasks.clear();
    for (const rec of this.trackedByVideoId.values()) {
      if (rec.lastResult && rec.lastEvaluatedHash === this.ruleSetHash) {
        this.applyEvaluationResult(rec.lastResult, true);
      }
    }
    for (const spId of this.trackedSponsoredById.keys()) {
      this.rehideSponsoredCard(spId);
    }
  }

  public onRulesOrSettingsUpdated(
    ruleSetHash: string,
    masterEnabled: boolean,
    hideSponsoredVideos = this.hideSponsoredVideos
  ): void {
    this.ruleSetHash = ruleSetHash;
    this.masterEnabled = masterEnabled;
    this.hideSponsoredVideos = hideSponsoredVideos;
    this.recentResultsByKey.clear();
    if (!this.active) return;

    if (!masterEnabled) {
      this.clearRetryTimer();
      this.clearSearchContinuationGuard(true);
      this.clearStaleContinuationSpinners();
      this.shelf.clear();
      if (!hideSponsoredVideos) {
        this.clearRootRetryTimer();
        this.clearAllSponsoredMasks();
      }
      for (const rec of this.trackedByVideoId.values()) {
        for (const el of rec.elements) {
          removeMaskFromCard(el);
          removeRevealedBlockedState(el);
          removeInlineHighlight(el);
        }
      }
      if (hideSponsoredVideos) {
        this.scanNow();
      }
      this.onPageStatsChanged?.();
      return;
    }

    if (!hideSponsoredVideos) {
      this.clearAllSponsoredMasks();
    }

    // Reset cached evaluation results & prune detached cards so threshold/rule changes apply cleanly
    this.scanGeneration++;
    for (const [videoId, rec] of this.trackedByVideoId) {
      rec.lastEvaluatedHash = '';
      rec.inFlightHash = '';
      rec.inFlightAt = 0;
      rec.lastDispatchedPriority = 3;
      rec.bestEvaluatedPriority = 3;
      rec.lastResult = undefined;
      for (const el of [...rec.elements]) {
        if (!el.isConnected) {
          rec.elements.delete(el);
        } else {
          removeRevealedBlockedState(el);
        }
      }
      if (rec.elements.size === 0) {
        this.shelf.removeVideo(videoId);
        this.trackedByVideoId.delete(videoId);
      } else if (!rec.element.isConnected) {
        rec.element = rec.elements.values().next().value!;
      }
    }
    this.onPageStatsChanged?.();
    this.scanNow();
    this.scheduleUnevaluatedRetry(true);
  }

  private resolveMaskVariant(el: HTMLElement, videoUrl?: string): MaskOverlayVariant {
    const tag = el.tagName.toUpperCase();
    const shortLockupSelector =
      'ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2, ytd-reel-item-renderer';
    if (
      el.matches(shortLockupSelector) ||
      Boolean(el.querySelector(shortLockupSelector)) ||
      Boolean(el.closest('ytd-rich-shelf-renderer[is-shorts], ytd-reel-shelf-renderer')) ||
      (tag === 'YTD-RICH-ITEM-RENDERER' && isYouTubeShortCardElement(el, videoUrl))
    ) {
      return 'shorts-card';
    }
    if (
      this.surface === 'sidebar' ||
      tag === 'YTD-COMPACT-VIDEO-RENDERER' ||
      tag === 'YTD-COMPACT-PROMOTED-VIDEO-RENDERER' ||
      tag === 'YTD-COMPACT-PROMOTED-ITEM-RENDERER' ||
      tag === 'YTD-COMPANION-SLOT-RENDERER' ||
      tag === 'YTD-ACTION-COMPANION-AD-RENDERER' ||
      tag === 'YTD-IMAGE-COMPANION-AD-RENDERER' ||
      tag === 'YTD-COMPACT-RADIO-RENDERER' ||
      tag === 'YTD-COMPACT-PLAYLIST-RENDERER' ||
      tag === 'YTD-WATCH-CARD-COMPACT-VIDEO-RENDERER'
    ) {
      return 'compact';
    }
    if (
      tag === 'YTD-VIDEO-RENDERER' ||
      tag === 'YTD-RADIO-RENDERER' ||
      tag === 'YTD-PLAYLIST-RENDERER' ||
      (isSearchResultsPage() &&
        (tag === 'YTD-AD-SLOT-RENDERER' ||
          tag === 'YTW-AD-SLOT-RENDERER' ||
          tag === 'YTD-IN-FEED-AD-LAYOUT-RENDERER' ||
          tag === 'YTD-PROMOTED-VIDEO-RENDERER' ||
          tag === 'YTD-PROMOTED-SPARKLES-WEB-RENDERER' ||
          tag === 'YTD-PROMOTED-SPARKLES-TEXT-SEARCH-RENDERER' ||
          tag === 'YTD-TEXT-IMAGE-NO-BUTTON-LAYOUT-RENDERER' ||
          tag === 'YTD-DISPLAY-AD-RENDERER' ||
          tag === 'YTD-SEARCH-PYV-RENDERER' ||
          (tag === 'YT-LOCKUP-VIEW-MODEL' &&
            !el.closest('grid-shelf-view-model, ytd-reel-shelf-renderer'))))
    ) {
      return 'search-row';
    }
    return 'feed';
  }

  public applyEvaluationResult(
    result: VideoEvaluationResult,
    fromLocalCache = false,
    resolvedMeta?: { title?: string; channelName?: string; channelUrl?: string },
    isProvisionalStage0 = false
  ): void {
    if (!this.active || result.surface !== this.surface) return;
    if (!this.masterEnabled) return;
    // Ignore stale in-flight or pre-boot empty-hash results from a previous ruleset
    if (this.ruleSetHash && result.ruleSetHash !== this.ruleSetHash) return;

    const rec = this.trackedByVideoId.get(result.videoId);
    if (!rec) return;
    if (resolvedMeta?.channelUrl && !rec.input.isMix) {
      const nextChannelUrl = preferChannelUrl(rec.input.channelUrl, resolvedMeta.channelUrl);
      if (nextChannelUrl !== rec.input.channelUrl) {
        rec.input = { ...rec.input, channelUrl: nextChannelUrl };
      }
    }

    const connectedEls: HTMLElement[] = [];
    for (const el of [...rec.elements]) {
      if (el.isConnected && !isInsideHiddenYouTubePage(el)) {
        connectedEls.push(el);
      } else {
        rec.elements.delete(el);
      }
    }
    if (connectedEls.length === 0) return;
    if (!rec.element.isConnected || isInsideHiddenYouTubePage(rec.element)) {
      rec.element = connectedEls[0];
    }

    const prevResult = rec.lastResult;
    const isPass2Modality = (mod?: string) =>
      mod === 'visual_thumbnail' || mod === 'description_tags' || mod === 'caption';
    let effectiveResult = result;
    if (
      prevResult &&
      (!prevResult.ruleSetHash || !result.ruleSetHash || prevResult.ruleSetHash === result.ruleSetHash) &&
      !isProvisionalStage0
    ) {
      const mergedByRuleId = new Map<string, RuleMatch>();
      for (const m of prevResult.allMatches) {
        if (isPass2Modality(m.modality)) {
          mergedByRuleId.set(m.ruleId, m);
        }
      }
      for (const topM of [prevResult.topFilter, prevResult.topHighlighter]) {
        if (topM && isPass2Modality(topM.modality)) {
          const prevM = mergedByRuleId.get(topM.ruleId);
          if (!prevM || topM.score > prevM.score) {
            mergedByRuleId.set(topM.ruleId, topM);
          }
        }
      }
      if (mergedByRuleId.size > 0 || result.allMatches.length > 0) {
        for (const m of result.allMatches) {
          const existingMatch = mergedByRuleId.get(m.ruleId);
          if (!existingMatch || m.score >= existingMatch.score) {
            mergedByRuleId.set(m.ruleId, m);
          }
        }
        const mergedMatches = [...mergedByRuleId.values()].sort((a, b) => b.score - a.score);
        const topFilter = mergedMatches.find((m) => m.ruleType === 'filter') ?? result.topFilter ?? null;
        const topHighlighter =
          mergedMatches.find((m) => m.ruleType === 'highlighter') ?? result.topHighlighter ?? null;
        effectiveResult = {
          ...result,
          topFilter,
          topHighlighter,
          allMatches: mergedMatches.length > 0 ? mergedMatches : result.allMatches,
        };
      }
    }

    const prevHadVisualEval = Boolean(
      prevResult && prevResult.ruleSetHash === result.ruleSetHash && prevResult.visualEvaluated
    );
    if (prevHadVisualEval && !effectiveResult.visualEvaluated) {
      effectiveResult = { ...effectiveResult, visualEvaluated: true };
    }

    rec.lastResult = effectiveResult;
    if (!isProvisionalStage0) {
      rec.lastEvaluatedHash = effectiveResult.ruleSetHash;
      rec.inFlightAt = 0;
      rec.bestEvaluatedPriority = Math.min(rec.bestEvaluatedPriority, rec.input.priority);
    }

    // Cache evaluated result for this ruleSetHash so Back/Forward navigation restores masks &
    // Highlighted Shelf synchronously at 0ms without waiting on a full worker round-trip!
    if (!fromLocalCache && !isProvisionalStage0 && effectiveResult.ruleSetHash) {
      const cacheKey = `${effectiveResult.ruleSetHash}:${effectiveResult.videoId}`;
      const prevCached = this.recentResultsByKey.get(cacheKey);
      if (this.recentResultsByKey.size >= MAX_RECENT_RESULTS && !prevCached) {
        const oldestKey = this.recentResultsByKey.keys().next().value;
        if (oldestKey) this.recentResultsByKey.delete(oldestKey);
      }
      this.recentResultsByKey.set(cacheKey, {
        result: effectiveResult,
        title: rec.input.title,
        channelName: rec.input.channelName,
        category: rec.input.category ?? '',
        evalCount: (prevCached?.evalCount ?? 0) + 1,
      });
    }

    const allFilters = effectiveResult.allMatches.filter((m) => m.ruleType === 'filter');
    const activeFilters =
      allFilters.length > 0
        ? allFilters
        : effectiveResult.topFilter
          ? [effectiveResult.topFilter]
          : [];
    const unrevealedFilters = activeFilters.filter(
      (f) => !this.revealedFeedMasks.has(`${effectiveResult.videoId}:${f.ruleId}`)
    );

    const shouldDedup = this.deduplicateOriginal();
    const applyFilterRevealedOnElements = (
      els: HTMLElement[],
      opts: { skipOutline?: boolean; skipFilterPills?: boolean } = {}
    ) => {
      if (!effectiveResult.topFilter || activeFilters.length === 0) return;
      for (const el of els) {
        if (!el.isConnected) continue;
        const variant =
          this.resolveMaskVariant(el, rec.input.videoUrl) === 'compact' ? 'compact' : 'card';
        applyRevealedBlockedState(el, {
          match: activeFilters[0],
          allFilterMatches: activeFilters,
          variant,
          skipOutline: opts.skipOutline,
          skipFilterPills: opts.skipFilterPills,
          onRehide: () => this.rehideVideo(effectiveResult.videoId),
        });
      }
    };

    // 1. Hide (Filter) ALWAYS wins over Highlight: remove from Highlighted Shelf (returning any
    //    relocated card to its original position) and mask/reveal in place.
    if (effectiveResult.topFilter) {
      this.shelf.removeVideo(effectiveResult.videoId);
      this.syncSearchContinuationGuard(this.scanRootResolver() ?? document, 0);
      const liveConnectedEls = connectedEls.filter((el) => el.isConnected);
      for (const el of liveConnectedEls) {
        removeInlineHighlight(el);
      }

      if (unrevealedFilters.length > 0) {
        const primaryFilter = unrevealedFilters[0];
        for (const el of liveConnectedEls) {
          mountMaskOnCard(el, {
            match: primaryFilter,
            allFilterMatches: unrevealedFilters,
            variant: this.resolveMaskVariant(el, rec.input.videoUrl),
            buttonLabel: 'Reveal anyway',
            onReveal: () => {
              for (const f of activeFilters) {
                this.revealedFeedMasks.add(`${effectiveResult.videoId}:${f.ruleId}`);
              }
              const liveEls = [...rec.elements].filter((targetEl) => targetEl.isConnected);
              for (const targetEl of liveEls) {
                removeMaskFromCard(targetEl);
              }
              applyFilterRevealedOnElements(liveEls);
            },
          });
        }
        this.onPageStatsChanged?.();
        return;
      }

      if (activeFilters.length > 0) {
        for (const el of liveConnectedEls) {
          removeMaskFromCard(el);
        }
        applyFilterRevealedOnElements(liveConnectedEls);
        this.onPageStatsChanged?.();
        return;
      }
    }

    // 2. Highlighted video (without any Filter match) -> moves original native card into dedicated
    //    Highlighted Shelf (excluding Shorts). On Home/Subs/Sidebar, duplicate copies & Shorts fallback
    //    originals are deduplicated via attribute. On Search Results (/results), Shorts shelves &
    //    duplicate copies stay intact with zero-layout-shift inline glow.
    if (effectiveResult.topHighlighter) {
      const matchedHighlighters = getMatchedHighlighters(effectiveResult);
      this.shelf.upsertHighlighted(rec.input, effectiveResult, rec.element, connectedEls);
      const relocatedEl = this.shelf.getRelocatedElement(effectiveResult.videoId);

      if (shouldDedup) {
        for (const el of connectedEls) {
          removeMaskFromCard(el);
          removeRevealedBlockedState(el);
          removeInlineHighlight(el);
        }
      } else {
        for (const el of connectedEls) {
          if (el === relocatedEl) {
            removeMaskFromCard(el);
            removeRevealedBlockedState(el);
            removeInlineHighlight(el);
            continue;
          }
          removeMaskFromCard(el);
          removeRevealedBlockedState(el);
          applyInlineHighlight(el, matchedHighlighters);
        }
      }
      this.syncSearchContinuationGuard(this.scanRootResolver() ?? document, 0);
      this.onPageStatsChanged?.();
      return;
    }

    // 3. Clean video -> remove from shelf & remove any stale overlay, inline highlight, or revealed-blocked state
    this.shelf.removeVideo(effectiveResult.videoId);
    this.syncSearchContinuationGuard(this.scanRootResolver() ?? document, 0);
    for (const el of connectedEls) {
      if (!el.isConnected) continue;
      removeInlineHighlight(el);
      removeMaskFromCard(el);
      removeRevealedBlockedState(el);
    }
    this.onPageStatsChanged?.();
  }

  public markVisualEvaluated(videoId: string, ruleSetHash: string): void {
    if (!this.active) return;
    if (this.ruleSetHash && ruleSetHash && ruleSetHash !== this.ruleSetHash) return;
    const rec = this.trackedByVideoId.get(videoId);
    if (!rec || !rec.lastResult) return;
    if (ruleSetHash && rec.lastResult.ruleSetHash !== ruleSetHash) return;
    if (!rec.lastResult.visualEvaluated) {
      rec.lastResult = { ...rec.lastResult, visualEvaluated: true };
    }
    rec.bestEvaluatedPriority = Math.min(rec.bestEvaluatedPriority, rec.input.priority);
    const cacheKey = `${rec.lastResult.ruleSetHash}:${videoId}`;
    const cached = this.recentResultsByKey.get(cacheKey);
    if (cached && !cached.result.visualEvaluated) {
      cached.result = { ...cached.result, visualEvaluated: true };
    }
  }

  private hasPendingVisibleCard(): boolean {
    for (const rec of this.trackedByVideoId.values()) {
      if (rec.input.priority > 1) continue;
      if (!rec.lastResult) return true;
      if (
        !rec.lastResult.visualEvaluated &&
        !rec.lastResult.topFilter &&
        !rec.lastResult.topHighlighter
      ) {
        return true;
      }
    }
    return false;
  }

  private measureCardVisibility(el: HTMLElement, domIndex: number): CardVisibilityMetrics {
    if (typeof window === 'undefined' || typeof el.getBoundingClientRect !== 'function') {
      const visible = this.visibleElements.has(el);
      return {
        priority: visible ? 1 : 3,
        band: visible ? 0 : 3,
        rowBucket: 0,
        left: 0,
        top: 0,
        distancePx: visible ? 0 : domIndex,
        domIndex,
      };
    }
    const rect = el.getBoundingClientRect();
    const vh = window.innerHeight || document.documentElement.clientHeight || 0;
    if ((rect.width === 0 && rect.height === 0) || vh <= 0) {
      const visible = this.visibleElements.has(el);
      return {
        priority: visible ? 1 : 3,
        band: visible ? 0 : 3,
        rowBucket: 0,
        left: 0,
        top: 0,
        distancePx: visible ? 0 : domIndex,
        domIndex,
      };
    }
    const isRtl =
      typeof document !== 'undefined' && document.documentElement?.dir === 'rtl';
    const readingX = isRtl ? -rect.right : rect.left;

    // Band 0: Currently visible in viewport
    if (rect.bottom > 4 && rect.top < vh - 4) {
      return {
        priority: 1,
        band: 0,
        rowBucket: Math.floor(Math.max(0, rect.top) / 28),
        left: readingX,
        top: rect.top,
        distancePx: Math.max(0, rect.top),
        domIndex,
      };
    }
    // Band 1: Near-viewport below the fold (lookahead in scroll direction)
    if (rect.top >= vh - 4 && rect.top <= vh + 400) {
      return {
        priority: 2,
        band: 1,
        rowBucket: Math.floor(rect.top / 28),
        left: readingX,
        top: rect.top,
        distancePx: rect.top - vh,
        domIndex,
      };
    }
    // Band 2: Near-viewport just above the fold (strictly behind visible & near-below cards)
    if (rect.bottom <= 4 && rect.bottom >= -250) {
      return {
        priority: 2,
        band: 2,
        rowBucket: Math.floor(Math.abs(rect.bottom) / 28),
        left: readingX,
        top: rect.top,
        distancePx: Math.abs(rect.bottom),
        domIndex,
      };
    }
    // Band 3: Far off-screen below fold
    if (rect.top > vh + 400) {
      return {
        priority: 3,
        band: 3,
        rowBucket: Math.floor(rect.top / 28),
        left: readingX,
        top: rect.top,
        distancePx: rect.top - vh,
        domIndex,
      };
    }
    // Band 4: Far off-screen above fold (already scrolled past)
    return {
      priority: 3,
      band: 4,
      rowBucket: Math.floor(Math.abs(rect.bottom) / 28),
      left: readingX,
      top: rect.top,
      distancePx: Math.abs(rect.bottom),
      domIndex,
    };
  }

  private scheduleScan(customDelayMs?: number): void {
    if (!this.active) return;
    const delayMs =
      customDelayMs ??
      (this.trackedByVideoId.size === 0 || this.hasPendingVisibleCard() ? 20 : 60);
    if (this.scanTimer !== null) {
      if (delayMs >= this.scanTimerDelay) return;
      window.clearTimeout(this.scanTimer);
    }
    this.scanTimerDelay = delayMs;
    this.scanTimer = window.setTimeout(() => {
      this.scanTimer = null;
      this.scanTimerDelay = Infinity;
      this.scanNow();
    }, delayMs);
  }

  public scanNow(isRetrySweep = false): void {
    if (!this.active || !this.isAnyRuleExecutionEnabled()) return;

    const scanRoot = this.scanRootResolver();
    const sponsoredRoot = this.sponsoredScanRootResolver?.() ?? scanRoot;
    if (sponsoredRoot) {
      this.scanSponsoredCards(sponsoredRoot);
    }
    if (!this.masterEnabled) {
      if (!sponsoredRoot || this.trackedSponsoredById.size === 0) {
        this.scheduleRootDiscoveryRetry(false);
      } else {
        this.clearRootRetryTimer();
      }
      return;
    }

    if (!scanRoot) {
      if (!this.lastScanMissingRootLogged) {
        this.lastScanMissingRootLogged = true;
        const pathname = typeof window !== 'undefined' ? window.location.pathname : '';
        this.onDiagnostic?.('debug', 'scan_root_pending', `Scan root not visible yet for ${this.surface}`, {
          surface: this.surface,
          pageType: classifyYouTubePageType(pathname),
          pathname,
        });
      }
      this.scheduleRootDiscoveryRetry(false);
      return;
    }
    this.lastScanMissingRootLogged = false;

    // Detect in-place YouTube Home/Feed filter chip or channel tab switches (e.g. All -> Music)
    // and reset "Reveal anyway" overrides + stale off-chip SW/worker backlog.
    const activeChipSig = readActiveFilterChipSignature(scanRoot);
    if (activeChipSig) {
      if (this.lastActiveChipSignature !== null && activeChipSig !== this.lastActiveChipSignature) {
        this.lastActiveChipSignature = activeChipSig;
        this.resetAllRevealedMasks();
        this.onFilterChipChanged?.();
        for (const rec of this.trackedByVideoId.values()) {
          if (!rec.lastResult) {
            rec.inFlightHash = '';
            rec.inFlightAt = 0;
          } else if (
            !rec.lastResult.visualEvaluated &&
            !rec.lastResult.topFilter &&
            !rec.lastResult.topHighlighter &&
            rec.element.isConnected &&
            !isInsideHiddenYouTubePage(rec.element) &&
            this.measureCardVisibility(rec.element, 0).priority <= 2
          ) {
            rec.lastEvaluatedHash = '';
            rec.inFlightHash = '';
            rec.inFlightAt = 0;
          }
        }
      } else if (this.lastActiveChipSignature === null) {
        this.lastActiveChipSignature = activeChipSig;
      }
    }

    // Prune tracked cards detached, hidden by filter chips, or dismissed via YouTube's native menu
    let prunedTracked = false;
    const preserveDedupedOnDismiss = this.deduplicateOriginal();
    for (const [vid, rec] of [...this.trackedByVideoId]) {
      if (!this.shelf.isAnchorAlive(vid)) {
        this.shelf.removeVideo(vid);
        this.clearRevealedForVideo(vid);
        this.trackedByVideoId.delete(vid);
        prunedTracked = true;
        continue;
      }
      let dismissedInDom = false;
      for (const prevEl of [...rec.elements]) {
        const elDismissed =
          prevEl.isConnected &&
          (isYouTubeCardElementDismissed(prevEl) || hasCardLostVideoLinkToNotice(prevEl));
        if (elDismissed) {
          dismissedInDom = true;
        }
        if (
          !prevEl.isConnected ||
          isInsideHiddenYouTubePage(prevEl) ||
          (this.surface === 'feed' && isInsideSearchSecondaryPanel(prevEl)) ||
          elDismissed
        ) {
          rec.elements.delete(prevEl);
        }
      }
      if (rec.elements.size === 0) {
        if (dismissedInDom) {
          this.dismissedVideoIds.add(vid);
        }
        this.shelf.removeVideo(vid, {
          preserveDeduped: dismissedInDom && preserveDedupedOnDismiss,
        });
        this.clearRevealedForVideo(vid);
        this.trackedByVideoId.delete(vid);
        prunedTracked = true;
      } else if (
        !rec.element.isConnected ||
        isInsideHiddenYouTubePage(rec.element) ||
        isYouTubeCardElementDismissed(rec.element) ||
        hasCardLostVideoLinkToNotice(rec.element)
      ) {
        rec.element = rec.elements.values().next().value!;
      }
    }
    if (prunedTracked) {
      this.onPageStatsChanged?.();
    }

    if (this.shelf.getSortedEntries().length > 0) {
      this.shelf.ensureVisiblyMounted();
    }

    const elements = scanRoot.querySelectorAll<HTMLElement>(this.cardSelector);
    const toEvaluate: VideoCardInput[] = [];
    const seenInThisScan = new Set<string>();
    const activeDispatchHash = this.ruleSetHash || '__boot__';
    const now = Date.now();
    const scanGen = this.scanGeneration;
    let newlyDiscoveredOrHydrated = false;
    let brandNewDiscoveredCount = 0;

    // Sort candidate DOM cards strictly by visual visibility order (currently visible top-to-bottom /
    // left-to-right -> near-viewport below -> near-viewport above -> off-screen) BEFORE running
    // 0ms Stage 0 checks or building the dispatch batch.
    const candidateEntries: Array<{ el: HTMLElement; metrics: CardVisibilityMetrics }> = [];
    let domIndex = 0;
    for (const el of elements) {
      if (el.closest('.ytai-shelf') && !el.closest('.ytai-shelf-native-host')) continue;
      if (isInsideHiddenYouTubePage(el)) continue;
      if (this.surface === 'feed' && isInsideSearchSecondaryPanel(el)) continue;
      if (isYouTubeCardElementDismissed(el)) continue;
      // Avoid nested card matching (e.g., yt-lockup inside ytd-rich-item-renderer)
      if (el.parentElement?.closest(this.cardSelector)) continue;

      this.intersectionObserver?.observe(el);
      candidateEntries.push({
        el,
        metrics: this.measureCardVisibility(el, domIndex++),
      });
    }
    candidateEntries.sort((a, b) => compareCardMetrics(a.metrics, b.metrics));

    let visualRank = 0;
    for (const { el, metrics } of candidateEntries) {
      const priority = metrics.priority;
      const rawInput = extractCardInput(el, this.surface, priority);
      if (!rawInput) {
        continue;
      }
      const cachedInteraction =
        this.interactionMetaByVideoId.get(rawInput.videoId) ??
        (rawInput.seedVideoId
          ? this.interactionMetaByVideoId.get(rawInput.seedVideoId)
          : undefined);
      const mergedSnippet =
        cachedInteraction?.descriptionSnippet &&
        cachedInteraction.descriptionSnippet.length > (rawInput.snippet?.length ?? 0)
          ? cachedInteraction.descriptionSnippet
          : rawInput.snippet;
      const mergedTags = (() => {
        const base = rawInput.tags ? [...rawInput.tags] : [];
        if (cachedInteraction?.descriptionSnippet) {
          for (const ht of extractHashtagsFromText(cachedInteraction.descriptionSnippet)) {
            if (!base.some((t) => t.toLocaleLowerCase() === ht.toLocaleLowerCase())) {
              base.push(ht);
            }
          }
        }
        return base.length > 0 ? base : undefined;
      })();
      const currentVisualOrder = visualRank++;
      const input: VideoCardInput = cachedInteraction
        ? {
            ...rawInput,
            visualOrder: currentVisualOrder,
            scanGen,
            snippet: mergedSnippet,
            tags: mergedTags,
            isLive: Boolean(rawInput.isLive || cachedInteraction.isLive) || undefined,
            isAgeRestricted:
              Boolean(rawInput.isAgeRestricted || cachedInteraction.isAgeRestricted) || undefined,
            channelUrl: rawInput.isMix
              ? undefined
              : preferChannelUrl(rawInput.channelUrl, cachedInteraction.channelUrl),
            animatedPreviewUrl:
              rawInput.animatedPreviewUrl || cachedInteraction.animatedPreviewUrl,
          }
        : {
            ...rawInput,
            visualOrder: currentVisualOrder,
            scanGen,
          };
      if (this.isInputDismissed(input)) {
        continue;
      }

      // Handle SPA DOM node recycling: if this element previously held a different videoId
      const prevIdOnElement = this.elementToVideoId.get(el);
      if (prevIdOnElement && prevIdOnElement !== input.videoId) {
        removeMaskFromCard(el);
        removeRevealedBlockedState(el);
        removeInlineHighlight(el);
        el.removeAttribute('data-ytai-deduped');
        clearMismatchedStampedMusicAttrs(el, input.videoId, input.seedVideoId);
        const prevRec = this.trackedByVideoId.get(prevIdOnElement);
        if (prevRec) {
          if (this.shelf.getRelocatedElement(prevIdOnElement) === el) {
            this.shelf.removeVideo(prevIdOnElement);
            this.clearRevealedForVideo(prevIdOnElement);
            this.trackedByVideoId.delete(prevIdOnElement);
          } else {
            prevRec.elements.delete(el);
            if (prevRec.elements.size === 0) {
              this.shelf.removeVideo(prevIdOnElement);
              this.clearRevealedForVideo(prevIdOnElement);
              this.trackedByVideoId.delete(prevIdOnElement);
            } else if (prevRec.element === el) {
              prevRec.element = prevRec.elements.values().next().value!;
            }
          }
        }
      }
      this.elementToVideoId.set(el, input.videoId);

      const existing = this.trackedByVideoId.get(input.videoId);
      let targetRec: TrackedCard;
      let runLocalStage0FastPath = false;
      if (existing) {
        targetRec = existing;
        const isDuplicateCopy = existing.elements.has(el)
          ? el !== existing.element
          : existing.element.isConnected && !isInsideHiddenYouTubePage(existing.element);

        existing.elements.add(el);

        if (isDuplicateCopy) {
          // Another DOM copy of the same videoId (common on /results across shelves):
          // apply existing result directly without overwriting primary metadata or re-evaluating!
          if (existing.lastResult) {
            this.applyEvaluationResult(
              existing.lastResult,
              true,
              undefined,
              existing.lastEvaluatedHash !== this.ruleSetHash
            );
          }
          continue;
        }

        const metadataChanged =
          existing.input.title !== input.title ||
          existing.input.channelName !== input.channelName ||
          existing.input.snippet !== input.snippet ||
          existing.input.seedVideoId !== input.seedVideoId ||
          (existing.input.category ?? '') !== (input.category ?? '') ||
          Boolean(existing.input.isMix) !== Boolean(input.isMix) ||
          Boolean(existing.input.isOfficialMusicTrack) !== Boolean(input.isOfficialMusicTrack) ||
          Boolean(existing.input.isLive) !== Boolean(input.isLive) ||
          Boolean(existing.input.isAgeRestricted) !== Boolean(input.isAgeRestricted) ||
          (existing.input.tags?.join('|') ?? '') !== (input.tags?.join('|') ?? '');
        const hydratedOrChanged =
          metadataChanged || (!existing.input.thumbnailUrl && Boolean(input.thumbnailUrl));

        // Promote a previously off-screen or near-viewport card immediately when it scrolls into
        // the visible viewport (or from off-screen 3 -> near-viewport 2) until Pass 2 completes.
        const needsPass2Upgrade =
          !existing.lastResult ||
          (!existing.lastResult.visualEvaluated && !existing.lastResult.topFilter);
        const improvedToVisible =
          input.priority === 1 &&
          existing.lastDispatchedPriority > 1 &&
          needsPass2Upgrade &&
          (!existing.lastResult || now - existing.inFlightAt >= 150);
        const promotedToViewport =
          improvedToVisible ||
          (input.priority <= 2 &&
            existing.bestEvaluatedPriority > 2 &&
            !existing.lastResult?.topFilter &&
            needsPass2Upgrade &&
            (!existing.lastResult || now - existing.inFlightAt >= 1200));

        existing.element = el;
        existing.input = {
          ...input,
          priority: input.priority,
          visualOrder: input.visualOrder,
          scanGen: input.scanGen,
          durationText: input.durationText || existing.input.durationText,
          metaText: input.metaText || existing.input.metaText,
          channelUrl: input.isMix
            ? undefined
            : preferChannelUrl(existing.input.channelUrl, input.channelUrl),
          animatedPreviewUrl: input.animatedPreviewUrl || existing.input.animatedPreviewUrl,
        };

        if (hydratedOrChanged) {
          existing.lastEvaluatedHash = '';
          existing.inFlightHash = '';
          existing.inFlightAt = 0;
          existing.bestEvaluatedPriority = 3;
          if (metadataChanged) {
            // Card text/category genuinely changed (e.g. Polymer finished rebinding a recycled card
            // after Back/Forward): discard stale pre-hydration matches so they are never preserved!
            existing.lastResult = undefined;
            if (this.ruleSetHash) {
              this.recentResultsByKey.delete(`${this.ruleSetHash}:${input.videoId}`);
            }
          }
          newlyDiscoveredOrHydrated = true;
          runLocalStage0FastPath = true;
        } else if (promotedToViewport) {
          // Card just entered the viewport while awaiting initial or Pass 2 visual evaluation:
          // preserve current DOM rendering and re-dispatch with higher priority so SW/worker promotes it.
          if (existing.lastEvaluatedHash === this.ruleSetHash && existing.lastResult) {
            this.applyEvaluationResult(existing.lastResult, true);
          }
        } else if (existing.lastEvaluatedHash === this.ruleSetHash && existing.lastResult) {
          // Re-apply in case Polymer re-rendered the DOM element
          this.applyEvaluationResult(existing.lastResult, true);
          continue;
        } else if (
          !isRetrySweep &&
          existing.inFlightHash === activeDispatchHash &&
          now - existing.inFlightAt < IN_FLIGHT_RETRY_TIMEOUT_MS
        ) {
          // Already dispatched & awaiting worker result — never flood duplicate jobs on scroll mutations!
          continue;
        }
      } else {
        newlyDiscoveredOrHydrated = true;
        brandNewDiscoveredCount++;
        targetRec = {
          videoId: input.videoId,
          element: el,
          elements: new Set([el]),
          input,
          lastEvaluatedHash: '',
          inFlightHash: '',
          inFlightAt: 0,
          lastDispatchedPriority: input.priority,
          bestEvaluatedPriority: 3,
        };
        this.trackedByVideoId.set(input.videoId, targetRec);

        // Instant 0ms Back/Forward restoration: if we already matched this exact card under
        // the current ruleSetHash, re-apply its masks & shelf entry synchronously right now!
        // Never short-circuit empty results across SPA navigations so cards whose Pass 2
        // metadata fetch was interrupted or pending always get a clean cache-backed recheck.
        let hitRecentMatch = false;
        if (this.ruleSetHash) {
          const cached = this.recentResultsByKey.get(`${this.ruleSetHash}:${input.videoId}`);
          if (
            cached &&
            cached.title === input.title &&
            cached.channelName === input.channelName &&
            cached.category === (input.category ?? '') &&
            cached.result.ruleSetHash === this.ruleSetHash
          ) {
            this.applyEvaluationResult(cached.result, true);
            if (cached.result.topFilter || cached.result.topHighlighter) {
              hitRecentMatch = true;
              continue;
            }
          }
        }
        if (!hitRecentMatch) {
          runLocalStage0FastPath = true;
        }
      }

      // 0ms synchronous Stage 0 deterministic fast path (exact keywords/channels/categories/18+)
      // renders hides & highlights on the exact discovery frame while still dispatching to SW for
      // stats, activity logs, Pass 2 gating, and any remaining Smart AI rules.
      if (runLocalStage0FastPath && this.localRules.length > 0 && this.masterEnabled) {
        const { authoritativeResult } = evaluateStage0Deterministic({
          video: targetRec.input,
          rules: this.localRules,
          ruleSetHash: this.ruleSetHash,
          aiEnabled: this.localAiEnabled,
        });
        if (authoritativeResult.topFilter || authoritativeResult.topHighlighter) {
          this.applyEvaluationResult(authoritativeResult, true, undefined, true);
        }
      }

      if (!seenInThisScan.has(input.videoId)) {
        seenInThisScan.add(input.videoId);
        targetRec.inFlightHash = activeDispatchHash;
        targetRec.inFlightAt = now;
        targetRec.lastDispatchedPriority = targetRec.input.priority;
        toEvaluate.push(targetRec.input);
      }
    }

    if (this.trackedByVideoId.size === 0 && this.trackedSponsoredById.size === 0) {
      this.scheduleRootDiscoveryRetry(false);
    } else {
      this.clearRootRetryTimer();
    }

    if (!isRetrySweep && newlyDiscoveredOrHydrated && this.hasPendingOrMissingCards()) {
      this.scheduleUnevaluatedRetry(true);
    }

    if (toEvaluate.length > 0) {
      // Evaluate strictly in visibility order (priority tier -> top-to-bottom visualOrder)
      toEvaluate.sort(
        (a, b) =>
          a.priority - b.priority ||
          (a.visualOrder ?? Number.MAX_SAFE_INTEGER) - (b.visualOrder ?? Number.MAX_SAFE_INTEGER)
      );
      const pathname = typeof window !== 'undefined' ? window.location.pathname : '';
      this.onDiagnostic?.('debug', 'cards_queued_for_eval', `Queued ${toEvaluate.length} card(s) on ${this.surface}`, {
        surface: this.surface,
        pageType: classifyYouTubePageType(pathname),
        pathname,
        scanRootTag: scanRoot instanceof Element ? scanRoot.tagName : 'DOCUMENT',
        domElementsFound: elements.length,
        queuedCount: toEvaluate.length,
        trackedTotal: this.trackedByVideoId.size,
        shelfItems: this.shelf.getSortedEntries().length,
      });
      this.onRequestEvaluate(toEvaluate);
    }

    this.syncSearchContinuationGuard(scanRoot, brandNewDiscoveredCount);
  }
}
