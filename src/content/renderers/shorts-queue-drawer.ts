import { applyContentDir, getContentLocale, tc } from '../../shared/i18n/content-runtime';
import type { VideoEvaluationResult } from '../../shared/types';
import { getMatchedHighlighters } from './highlight-shelf';
import { createContentIcon } from './icons';
import {
  buildShortsHighlightPill,
  computeShortsHighlightSig,
} from './shorts-highlight-badge';
import {
  dismissDisconnectedTagTooltip,
  getReadablePillTextColor,
  hideTagTooltip,
} from './tag-tooltip';

export type ShortsTimelineRelation = 'upcoming' | 'playing' | 'passed';

export interface QueuedHighlightedShort {
  videoId: string;
  title: string;
  channelName: string;
  thumbnailUrl: string;
  result: VideoEvaluationResult;
  addedOrder: number;
}

export interface ShortsQueueDrawerRenderState {
  ordered: QueuedHighlightedShort[];
  relations: ShortsTimelineRelation[];
  prevTarget: QueuedHighlightedShort | undefined;
  nextTarget: QueuedHighlightedShort | undefined;
  nextTargetId: string | null;
  activeVideoId: string | null;
  activeAnchorPrevId: string | null;
  activeAnchorNextId: string | null;
  drawerOpen: boolean;
}

export interface ShortsQueueDrawerCallbacks {
  isDrawerOpen: () => boolean;
  onToggleDrawer: () => void;
  onCloseDrawer: () => void;
  onJumpPrev: () => void;
  onJumpNext: () => void;
  onSelectItem: (videoId: string) => void;
}

function buildPositionMarker(labelText: string): HTMLDivElement {
  const marker = document.createElement('div');
  marker.className = 'ytai-shorts-queue-marker';
  marker.setAttribute('data-ytai-role', 'shorts-queue-marker');
  const dotEl = document.createElement('span');
  dotEl.className = 'ytai-shorts-queue-marker-dot';
  dotEl.setAttribute('aria-hidden', 'true');
  const txtEl = document.createElement('span');
  txtEl.textContent = labelText;
  marker.append(dotEl, txtEl);
  return marker;
}

export class ShortsQueueDrawerView {
  private readonly callbacks: ShortsQueueDrawerCallbacks;
  private rootEl: HTMLDivElement | null = null;
  private drawerEl: HTMLDivElement | null = null;
  private listEl: HTMLDivElement | null = null;
  private drawerCountEl: HTMLSpanElement | null = null;
  private drawerPositionEl: HTMLDivElement | null = null;
  private toggleBtnEl: HTMLButtonElement | null = null;
  private toggleDotEl: HTMLSpanElement | null = null;
  private toggleLabelEl: HTMLSpanElement | null = null;
  private toggleChevronSlotEl: HTMLSpanElement | null = null;
  private prevBtnEl: HTMLButtonElement | null = null;
  private nextBtnEl: HTMLButtonElement | null = null;
  private renderedChevronOpen: boolean | null = null;
  private lastRenderSig = '';

  constructor(callbacks: ShortsQueueDrawerCallbacks) {
    this.callbacks = callbacks;
  }

  public resetSignature(): void {
    this.lastRenderSig = '';
  }

  public scrollFocusedRowIntoView(): void {
    if (!this.listEl) return;
    const focusRow =
      this.listEl.querySelector<HTMLElement>('[data-ytai-relation="playing"]') ??
      this.listEl.querySelector<HTMLElement>('[data-ytai-role="shorts-queue-marker"]') ??
      this.listEl.querySelector<HTMLElement>('[data-ytai-relation="upcoming"]');
    try {
      focusRow?.scrollIntoView?.({ block: 'center' });
    } catch {
      // Ignore scroll errors on stubbed JSDOM elements
    }
  }

  private ensureMounted(): boolean {
    if (typeof document === 'undefined' || !document.body) return false;
    if (this.rootEl && this.rootEl.isConnected) return true;

    const root = document.createElement('div');
    root.id = 'ytai-shorts-highlight-queue';
    root.className = 'ytai-shorts-queue-root';
    root.setAttribute('data-ytai-role', 'shorts-highlight-queue');
    root.setAttribute('aria-label', tc('shorts.queueAria'));
    applyContentDir(root);

    // Prevent wheel scroll inside the floating drawer from scrolling the Shorts player behind it
    root.addEventListener(
      'wheel',
      (e) => {
        if (this.callbacks.isDrawerOpen()) {
          e.stopPropagation();
        }
      },
      { passive: true }
    );

    const drawer = document.createElement('div');
    drawer.className = 'ytai-shorts-queue-drawer';
    drawer.setAttribute('data-ytai-role', 'shorts-queue-drawer');
    drawer.hidden = true;

    const header = document.createElement('div');
    header.className = 'ytai-shorts-queue-header';

    const headerMain = document.createElement('div');
    headerMain.className = 'ytai-shorts-queue-header-main';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'ytai-shorts-queue-title';
    const titleText = document.createElement('span');
    titleText.textContent = tc('shorts.title');
    const countBadge = document.createElement('span');
    countBadge.className = 'ytai-shorts-queue-count';
    titleWrap.append(createContentIcon('sparkles', 14), titleText, countBadge);

    const posSubtitle = document.createElement('div');
    posSubtitle.className = 'ytai-shorts-queue-position';
    posSubtitle.setAttribute('data-ytai-role', 'shorts-queue-position');

    headerMain.append(titleWrap, posSubtitle);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'ytai-shorts-queue-close';
    closeBtn.setAttribute('data-ytai-role', 'shorts-queue-close');
    closeBtn.setAttribute('aria-label', tc('shorts.closeAria'));
    closeBtn.title = tc('shorts.collapse');
    closeBtn.appendChild(createContentIcon('x', 14));
    closeBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.callbacks.onCloseDrawer();
    });

    header.append(headerMain, closeBtn);

    const list = document.createElement('div');
    list.className = 'ytai-shorts-queue-list';
    list.setAttribute('data-ytai-role', 'shorts-queue-list');
    list.addEventListener('scroll', () => hideTagTooltip(), { passive: true });

    drawer.append(header, list);

    const bar = document.createElement('div');
    bar.className = 'ytai-shorts-queue-bar';

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'ytai-shorts-queue-toggle';
    toggleBtn.setAttribute('data-ytai-role', 'shorts-queue-toggle');
    toggleBtn.setAttribute('aria-expanded', 'false');

    const dot = document.createElement('span');
    dot.className = 'ytai-shorts-queue-dot';
    dot.setAttribute('aria-hidden', 'true');

    const label = document.createElement('span');
    label.className = 'ytai-shorts-queue-label';

    const chevronSlot = document.createElement('span');
    chevronSlot.className = 'ytai-shorts-queue-chevron';
    chevronSlot.setAttribute('aria-hidden', 'true');

    toggleBtn.append(dot, createContentIcon('sparkles', 13), label, chevronSlot);
    toggleBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.callbacks.onToggleDrawer();
    });

    const navGroup = document.createElement('div');
    navGroup.className = 'ytai-shorts-queue-nav';

    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'ytai-shorts-queue-nav-btn ytai-shorts-queue-prev';
    prevBtn.setAttribute('data-ytai-role', 'shorts-queue-prev');
    const prevLabel = document.createElement('span');
    prevLabel.textContent = tc('shorts.prev');
    prevBtn.append(createContentIcon('skip-back', 13), prevLabel);
    prevBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.callbacks.onJumpPrev();
    });

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'ytai-shorts-queue-nav-btn ytai-shorts-queue-next';
    nextBtn.setAttribute('data-ytai-role', 'shorts-queue-next');
    const nextLabel = document.createElement('span');
    nextLabel.textContent = tc('shorts.next');
    nextBtn.append(nextLabel, createContentIcon('skip-forward', 13));
    nextBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.callbacks.onJumpNext();
    });

    navGroup.append(prevBtn, nextBtn);
    bar.append(toggleBtn, navGroup);
    root.append(drawer, bar);
    document.body.appendChild(root);

    this.rootEl = root;
    this.drawerEl = drawer;
    this.listEl = list;
    this.drawerCountEl = countBadge;
    this.drawerPositionEl = posSubtitle;
    this.toggleBtnEl = toggleBtn;
    this.toggleDotEl = dot;
    this.toggleLabelEl = label;
    this.toggleChevronSlotEl = chevronSlot;
    this.prevBtnEl = prevBtn;
    this.nextBtnEl = nextBtn;
    this.renderedChevronOpen = null;
    return true;
  }

  public unmount(): void {
    if (this.rootEl) {
      this.rootEl.remove();
      dismissDisconnectedTagTooltip();
    }
    this.rootEl = null;
    this.drawerEl = null;
    this.listEl = null;
    this.drawerCountEl = null;
    this.drawerPositionEl = null;
    this.toggleBtnEl = null;
    this.toggleDotEl = null;
    this.toggleLabelEl = null;
    this.toggleChevronSlotEl = null;
    this.prevBtnEl = null;
    this.nextBtnEl = null;
    this.renderedChevronOpen = null;
    this.lastRenderSig = '';
  }

  public render(state: ShortsQueueDrawerRenderState): void {
    if (state.ordered.length === 0) {
      this.unmount();
      return;
    }
    if (!this.ensureMounted()) return;

    const {
      ordered,
      relations,
      prevTarget,
      nextTarget,
      nextTargetId,
      activeVideoId,
      activeAnchorPrevId,
      activeAnchorNextId,
      drawerOpen,
    } = state;

    const playingIdx = relations.indexOf('playing');
    const passedCount = relations.filter((r) => r === 'passed').length;
    const upcomingCount = relations.filter((r) => r === 'upcoming').length;

    const activeItem = activeVideoId
      ? ordered.find((it) => it.videoId === activeVideoId)
      : undefined;
    const accentGlow =
      nextTarget?.result.topHighlighter?.glowColor ??
      activeItem?.result.topHighlighter?.glowColor ??
      ordered[0]?.result.topHighlighter?.glowColor ??
      '#38bdf8';

    this.rootEl!.style.setProperty('--ytai-glow-color', accentGlow);
    if (this.rootEl) {
      applyContentDir(this.rootEl);
      this.rootEl.setAttribute('aria-label', tc('shorts.queueAria'));
      const headerTitle = this.rootEl.querySelector(
        '.ytai-shorts-queue-title > span:not(.ytai-shorts-queue-count)'
      );
      if (headerTitle) headerTitle.textContent = tc('shorts.title');
      const closeBtn = this.rootEl.querySelector<HTMLElement>(
        '[data-ytai-role="shorts-queue-close"]'
      );
      if (closeBtn) {
        closeBtn.setAttribute('aria-label', tc('shorts.closeAria'));
        closeBtn.title = tc('shorts.collapse');
      }
      const prevLbl = this.prevBtnEl?.querySelector('span');
      if (prevLbl) prevLbl.textContent = tc('shorts.prev');
      const nextLbl = this.nextBtnEl?.querySelector('span');
      if (nextLbl) nextLbl.textContent = tc('shorts.next');
    }
    if (this.toggleDotEl) {
      this.toggleDotEl.style.background = accentGlow;
    }
    if (this.toggleLabelEl) {
      const total = ordered.length;
      if (playingIdx !== -1) {
        this.toggleLabelEl.textContent = tc('shorts.barPlaying', {
          index: playingIdx + 1,
          total,
          ahead: upcomingCount,
        });
      } else if (upcomingCount === total) {
        this.toggleLabelEl.textContent = tc('shorts.barCount', { total });
      } else {
        this.toggleLabelEl.textContent = tc('shorts.barAhead', {
          total,
          ahead: upcomingCount,
        });
      }
    }
    if (this.drawerCountEl) {
      this.drawerCountEl.textContent = String(ordered.length);
    }
    if (this.drawerPositionEl) {
      const total = ordered.length;
      if (playingIdx !== -1) {
        this.drawerPositionEl.textContent =
          upcomingCount > 0
            ? tc('shorts.posPlayingAhead', {
                index: playingIdx + 1,
                total,
                ahead: upcomingCount,
              })
            : tc('shorts.posPlayingEnd', { index: playingIdx + 1, total });
      } else if (passedCount === 0) {
        this.drawerPositionEl.textContent = tc('shorts.posBeforeFirst', { ahead: upcomingCount });
      } else if (upcomingCount === 0) {
        this.drawerPositionEl.textContent = tc('shorts.posPastAll', { total });
      } else {
        this.drawerPositionEl.textContent = tc('shorts.posBetween', {
          passed: passedCount,
          next: passedCount + 1,
          ahead: upcomingCount,
        });
      }
    }
    if (this.toggleBtnEl) {
      this.toggleBtnEl.setAttribute('aria-expanded', String(drawerOpen));
    }
    if (this.toggleChevronSlotEl && this.renderedChevronOpen !== drawerOpen) {
      this.toggleChevronSlotEl.replaceChildren(
        createContentIcon(drawerOpen ? 'chevron-down' : 'chevron-up', 13)
      );
      this.renderedChevronOpen = drawerOpen;
    }
    if (this.drawerEl) {
      this.drawerEl.hidden = !drawerOpen;
    }

    if (this.prevBtnEl) {
      if (prevTarget) {
        this.prevBtnEl.disabled = false;
        const previewTitle =
          prevTarget.title || prevTarget.channelName || tc('shorts.fallbackTitle');
        const ruleName =
          prevTarget.result.topHighlighter?.ruleName ?? tc('shorts.highlightedFallback');
        this.prevBtnEl.title = tc('shorts.prevTooltip', { title: previewTitle, ruleName });
        this.prevBtnEl.setAttribute('aria-label', tc('shorts.prevAria', { title: previewTitle }));
      } else {
        this.prevBtnEl.disabled = true;
        this.prevBtnEl.title = tc('shorts.noEarlier');
        this.prevBtnEl.setAttribute('aria-label', tc('shorts.noEarlier'));
      }
    }

    if (this.nextBtnEl) {
      if (nextTarget) {
        this.nextBtnEl.disabled = false;
        const previewTitle =
          nextTarget.title || nextTarget.channelName || tc('shorts.fallbackTitle');
        const ruleName =
          nextTarget.result.topHighlighter?.ruleName ?? tc('shorts.highlightedFallback');
        this.nextBtnEl.title = tc('shorts.nextTooltip', { title: previewTitle, ruleName });
        this.nextBtnEl.setAttribute('aria-label', tc('shorts.nextAria', { title: previewTitle }));
      } else {
        this.nextBtnEl.disabled = true;
        this.nextBtnEl.title = tc('shorts.noUpcoming');
        this.nextBtnEl.setAttribute('aria-label', tc('shorts.noUpcoming'));
      }
    }

    if (!drawerOpen || !this.listEl) {
      if (!drawerOpen && this.listEl && this.listEl.childElementCount > 0) {
        this.listEl.replaceChildren();
        this.lastRenderSig = '';
      }
      return;
    }

    const renderSig = [
      getContentLocale(),
      activeVideoId ?? '',
      `${activeAnchorPrevId ?? ''}:${activeAnchorNextId ?? ''}`,
      nextTargetId ?? '',
      `${passedCount}:${playingIdx}:${upcomingCount}`,
      ...ordered.map((it, idx) => {
        const rel = relations[idx];
        const matchesSig = computeShortsHighlightSig(getMatchedHighlighters(it.result));
        return `${it.videoId}:${rel}:${it.title}:${it.channelName}:${matchesSig}`;
      }),
    ].join('|');

    if (renderSig === this.lastRenderSig) return;
    this.lastRenderSig = renderSig;

    const frag = document.createDocumentFragment();
    let markerInserted = playingIdx !== -1;
    for (let i = 0; i < ordered.length; i++) {
      const item = ordered[i];
      const matched = getMatchedHighlighters(item.result);
      const glow = matched[0]?.glowColor ?? '#38bdf8';
      const relation = relations[i];
      const isPlaying = relation === 'playing';
      const isPassed = relation === 'passed';
      const isNextTarget = item.videoId === nextTargetId;

      if (!markerInserted && relation === 'upcoming') {
        frag.appendChild(
          buildPositionMarker(
            passedCount === 0 ? tc('shorts.youAreHereAbove') : tc('shorts.youAreHere')
          )
        );
        markerInserted = true;
      }

      const row = document.createElement('button');
      row.type = 'button';
      row.className = `ytai-shorts-queue-item${isPlaying ? ' ytai-shorts-queue-item--playing' : ''}${isPassed ? ' ytai-shorts-queue-item--passed' : ''}${isNextTarget ? ' ytai-shorts-queue-item--next' : ''}`;
      row.setAttribute('data-ytai-role', 'shorts-queue-item');
      row.setAttribute('data-ytai-video-id', item.videoId);
      row.setAttribute('data-ytai-relation', relation);
      row.setAttribute('data-ytai-queue-index', String(i + 1));
      row.style.setProperty('--ytai-glow-color', glow);

      const thumbWrap = document.createElement('div');
      thumbWrap.className = 'ytai-shorts-queue-thumb-wrap';
      const img = document.createElement('img');
      img.className = 'ytai-shorts-queue-thumb';
      img.src = item.thumbnailUrl;
      img.alt = item.title || tc('shorts.fallbackTitle');
      img.loading = 'lazy';
      const indexBadge = document.createElement('span');
      indexBadge.className = 'ytai-shorts-queue-index';
      indexBadge.textContent = `#${i + 1}`;
      thumbWrap.append(img, indexBadge);

      const body = document.createElement('div');
      body.className = 'ytai-shorts-queue-item-body';

      const titleLine = document.createElement('div');
      titleLine.className = 'ytai-shorts-queue-item-title';
      titleLine.textContent = item.title || item.channelName || tc('shorts.fallbackTitle');
      body.appendChild(titleLine);

      const metaLine = document.createElement('div');
      metaLine.className = 'ytai-shorts-queue-item-meta';
      if (item.channelName) {
        const chan = document.createElement('span');
        chan.className = 'ytai-shorts-queue-item-channel';
        chan.textContent = item.channelName;
        metaLine.appendChild(chan);
      }

      const status = document.createElement('span');
      status.className = isPlaying
        ? 'ytai-shorts-queue-status ytai-shorts-queue-status--playing'
        : isPassed
          ? 'ytai-shorts-queue-status ytai-shorts-queue-status--passed'
          : isNextTarget
            ? 'ytai-shorts-queue-status ytai-shorts-queue-status--next'
            : 'ytai-shorts-queue-status ytai-shorts-queue-status--upcoming';
      status.textContent = isPlaying
        ? tc('shorts.statusPlaying')
        : isPassed
          ? tc('shorts.statusPassed')
          : isNextTarget
            ? tc('shorts.statusUpNext')
            : tc('shorts.statusAhead');
      if (isPlaying) {
        status.style.color = getReadablePillTextColor(glow);
      }
      metaLine.appendChild(status);
      body.appendChild(metaLine);

      const pillsRow = document.createElement('div');
      pillsRow.className = 'ytai-shorts-queue-item-pills';
      for (const m of matched) {
        pillsRow.appendChild(buildShortsHighlightPill(m, 'ytai-shorts-queue-rule-pill'));
      }
      body.appendChild(pillsRow);

      const actionIcon = document.createElement('span');
      actionIcon.className = 'ytai-shorts-queue-item-action';
      actionIcon.setAttribute('aria-hidden', 'true');
      actionIcon.appendChild(createContentIcon(isPassed ? 'skip-back' : 'play', 13));

      row.append(thumbWrap, body, actionIcon);
      row.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.callbacks.onSelectItem(item.videoId);
      });

      frag.appendChild(row);
    }

    if (!markerInserted) {
      frag.appendChild(buildPositionMarker(tc('shorts.youAreHereEnd')));
    }

    this.listEl.replaceChildren(frag);
  }
}
