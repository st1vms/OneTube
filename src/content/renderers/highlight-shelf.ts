import type { VideoCardInput, VideoEvaluationResult } from '../../shared/types';
import { createMaskOverlayElement } from './mask-overlay';

export interface ShelfItemRecord {
  card: VideoCardInput;
  result: VideoEvaluationResult;
  originalElement: HTMLElement;
  orderIndex: number;
}

export class HighlightShelfController {
  private readonly orientation: 'horizontal' | 'vertical';
  private readonly mountResolver: () => HTMLElement | null;
  private readonly shelfId: string;
  private readonly items = new Map<string, ShelfItemRecord>();
  private readonly revealedIds = new Set<string>();
  private shelfEl: HTMLDivElement | null = null;
  private collapsed = false;
  private nextOrder = 0;

  constructor(options: {
    orientation: 'horizontal' | 'vertical';
    mountResolver: () => HTMLElement | null;
  }) {
    this.orientation = options.orientation;
    this.mountResolver = options.mountResolver;
    this.shelfId =
      options.orientation === 'horizontal' ? 'ytai-feed-highlight-shelf' : 'ytai-sidebar-highlight-shelf';
  }

  public upsertHighlighted(
    card: VideoCardInput,
    result: VideoEvaluationResult,
    originalElement: HTMLElement
  ): void {
    const existing = this.items.get(card.videoId);
    if (existing && existing.originalElement !== originalElement) {
      existing.originalElement.removeAttribute('data-ytai-deduped');
    }

    // Deduplicate from original grid/sidebar slot cleanly via attribute
    originalElement.setAttribute('data-ytai-deduped', 'true');

    this.items.set(card.videoId, {
      card,
      result,
      originalElement,
      orderIndex: existing ? existing.orderIndex : this.nextOrder++,
    });
    this.render();
  }

  public removeVideo(videoId: string): void {
    const existing = this.items.get(videoId);
    if (!existing) return;
    existing.originalElement.removeAttribute('data-ytai-deduped');
    this.items.delete(videoId);
    this.render();
  }

  public clear(): void {
    for (const entry of this.items.values()) {
      entry.originalElement.removeAttribute('data-ytai-deduped');
    }
    this.items.clear();
    this.revealedIds.clear();
    if (this.shelfEl) {
      this.shelfEl.remove();
      this.shelfEl = null;
    }
  }

  public getSortedEntries(): ShelfItemRecord[] {
    return [...this.items.values()].sort((a, b) => {
      const scoreA = a.result.topHighlighter?.score ?? 0;
      const scoreB = b.result.topHighlighter?.score ?? 0;
      if (scoreB !== scoreA) return scoreB - scoreA;
      return a.orderIndex - b.orderIndex;
    });
  }

  private ensureMounted(): HTMLDivElement | null {
    if (this.shelfEl && this.shelfEl.isConnected) {
      return this.shelfEl;
    }
    const target = this.mountResolver();
    if (!target) return null;

    const existingDom = document.getElementById(this.shelfId) as HTMLDivElement | null;
    if (existingDom) {
      this.shelfEl = existingDom;
      return existingDom;
    }

    const el = document.createElement('div');
    el.id = this.shelfId;
    el.className = `ytai-shelf ${
      this.orientation === 'vertical' ? 'ytai-shelf--vertical' : 'ytai-shelf--horizontal'
    }`;
    target.prepend(el);
    this.shelfEl = el;
    return el;
  }

  public render(): void {
    const entries = this.getSortedEntries();
    if (entries.length === 0) {
      if (this.shelfEl) {
        this.shelfEl.remove();
        this.shelfEl = null;
      }
      return;
    }

    const container = this.ensureMounted();
    if (!container) return;

    container.replaceChildren();

    // Header
    const header = document.createElement('div');
    header.className = 'ytai-shelf-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'ytai-shelf-title';
    titleWrap.textContent =
      this.orientation === 'vertical' ? 'Highlighted Up Next' : 'Highlighted for you';

    const countBadge = document.createElement('span');
    countBadge.className = 'ytai-shelf-count';
    countBadge.textContent = String(entries.length);
    titleWrap.appendChild(countBadge);

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'ytai-btn';
    toggleBtn.textContent = this.collapsed ? 'Expand' : 'Collapse';
    toggleBtn.addEventListener('click', () => {
      this.collapsed = !this.collapsed;
      this.render();
    });

    header.append(titleWrap, toggleBtn);
    container.appendChild(header);

    if (this.collapsed) return;

    const listEl = document.createElement('div');
    listEl.className =
      this.orientation === 'vertical' ? 'ytai-shelf-list' : 'ytai-shelf-grid';

    for (const entry of entries) {
      listEl.appendChild(this.renderCard(entry));
    }

    container.appendChild(listEl);
  }

  private renderCard(entry: ShelfItemRecord): HTMLDivElement {
    const { card, result } = entry;
    const highlighter = result.topHighlighter!;
    const filter = result.topFilter;
    const isMaskedConflict = Boolean(filter) && !this.revealedIds.has(card.videoId);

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

    const link = document.createElement('a');
    link.className = 'ytai-shelf-link';
    link.href = card.videoUrl;

    const thumbWrap = document.createElement('div');
    thumbWrap.className = 'ytai-shelf-thumb-wrap';

    const img = document.createElement('img');
    img.className = 'ytai-shelf-thumb';
    img.src = card.thumbnailUrl;
    img.alt = card.title;
    img.loading = 'lazy';
    thumbWrap.appendChild(img);

    if (!isMaskedConflict) {
      const pill = document.createElement('span');
      pill.className = 'ytai-shelf-rule-pill';
      pill.textContent = `${Math.round(highlighter.score * 100)}% · ${highlighter.ruleName}`;
      thumbWrap.appendChild(pill);
    }

    if (card.durationText) {
      const dur = document.createElement('span');
      dur.className = 'ytai-shelf-duration';
      dur.textContent = card.durationText;
      thumbWrap.appendChild(dur);
    }

    const body = document.createElement('div');
    body.className = 'ytai-shelf-body';

    const titleEl = document.createElement('div');
    titleEl.className = 'ytai-shelf-video-title';
    titleEl.textContent = card.title;

    const channelEl = document.createElement('div');
    channelEl.className = 'ytai-shelf-channel';
    channelEl.textContent = card.channelName;

    body.append(titleEl, channelEl);

    if (card.metaText) {
      const metaEl = document.createElement('div');
      metaEl.className = 'ytai-shelf-meta';
      metaEl.textContent = card.metaText;
      body.appendChild(metaEl);
    }

    link.append(thumbWrap, body);
    cardEl.appendChild(link);

    if (isMaskedConflict && filter) {
      const allFilters = result.allMatches.filter((m) => m.ruleType === 'filter');
      const mask = createMaskOverlayElement({
        match: filter,
        allFilterMatches: allFilters.length > 0 ? allFilters : [filter],
        variant: this.orientation === 'vertical' ? 'compact' : 'feed',
        buttonLabel: 'Reveal anyway',
        onReveal: () => {
          this.revealedIds.add(card.videoId);
          this.render();
        },
      });
      cardEl.appendChild(mask);
    }

    return cardEl;
  }
}
