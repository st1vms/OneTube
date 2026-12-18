import { tc } from '../../../shared/i18n/content-runtime';
import { formatMatchReason } from '../../../shared/match-reason';
import type { VideoCardInput } from '../../../shared/types';
import { sanitizeYouTubeMediaUrl, sanitizeYouTubeNavigationUrl } from '../../../shared/url-safety';
import { findNativeCardMenuButton, isYouTubeShortCardElement } from '../../selectors';
import { createContentIcon } from '../icons';
import { getReadablePillTextColor, hideTagTooltip, showTagTooltip } from '../tag-tooltip';
import {
  getMatchedHighlighters,
  isolateHoverEvents,
  resolvePreviewVideoId,
  type ShelfItemRecord,
  type ShelfLayoutMode,
} from './shelf-types';

export interface CustomShelfCardCallbacks {
  findLiveOriginalCardForMenu: (videoId: string) => HTMLElement | null;
  getLatestCard: (videoId: string) => VideoCardInput | undefined;
  onOpenNativeMenu?: (
    sourceCard: HTMLElement,
    anchorBtn: HTMLElement,
    card: Pick<VideoCardInput, 'videoId' | 'channelName' | 'channelUrl'>
  ) => void;
  getActivePreviewVideoId: () => string | null;
  startHoverPreview: (
    videoId: string,
    thumbWrap: HTMLDivElement,
    thumbLink: HTMLAnchorElement
  ) => void;
  stopActivePreview: () => void;
}

export function createShelfCardMenuButton(
  videoId: string,
  callbacks: Pick<
    CustomShelfCardCallbacks,
    'findLiveOriginalCardForMenu' | 'getLatestCard' | 'onOpenNativeMenu'
  >
): HTMLButtonElement {
  const menuBtn = document.createElement('button');
  menuBtn.type = 'button';
  menuBtn.className = 'ytai-shelf-menu-btn';
  menuBtn.setAttribute('aria-label', tc('shelf.actionMenuAria'));
  menuBtn.title = tc('shelf.moreActionsTitle');
  menuBtn.appendChild(createContentIcon('more-vertical', 15));
  menuBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const sourceCard = callbacks.findLiveOriginalCardForMenu(videoId);
    if (!sourceCard) return;
    if (callbacks.onOpenNativeMenu) {
      const latestCard = callbacks.getLatestCard(videoId);
      if (latestCard) {
        callbacks.onOpenNativeMenu(sourceCard, menuBtn, {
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

export function upgradeCustomCardChannelLink(
  cardEl: HTMLDivElement,
  channelName: string,
  nextChannelUrl: string
): void {
  const safeChannelUrl = sanitizeYouTubeNavigationUrl(nextChannelUrl);
  if (!safeChannelUrl) return;
  const chanNode = cardEl.querySelector<HTMLElement>('.ytai-shelf-channel');
  if (!chanNode) return;
  if (chanNode.tagName === 'A') {
    (chanNode as HTMLAnchorElement).href = safeChannelUrl;
    return;
  }
  const chanLink = document.createElement('a');
  chanLink.className = 'ytai-shelf-channel ytai-shelf-channel--link';
  chanLink.href = safeChannelUrl;
  chanLink.textContent = channelName;
  if (channelName) {
    chanLink.title = channelName;
  }
  chanNode.replaceWith(chanLink);
}

/**
 * Patches late-hydrating Polymer fields (`⋮` menu button, duration badge, views/date meta)
 * onto an already-rendered fallback shelf card in place without recreating its `<img>` thumbnail.
 */
export function syncCustomCardHydratedFields(
  cardEl: HTMLDivElement,
  entry: ShelfItemRecord,
  callbacks: Pick<
    CustomShelfCardCallbacks,
    'findLiveOriginalCardForMenu' | 'getLatestCard' | 'onOpenNativeMenu'
  >
): void {
  const videoId = entry.card.videoId;
  const titleRow = cardEl.querySelector<HTMLElement>('.ytai-shelf-title-row');
  if (
    titleRow &&
    !titleRow.querySelector('.ytai-shelf-menu-btn') &&
    callbacks.findLiveOriginalCardForMenu(videoId)
  ) {
    titleRow.appendChild(createShelfCardMenuButton(videoId, callbacks));
  }

  if (entry.card.durationText) {
    const thumbLink = cardEl.querySelector<HTMLElement>('.ytai-shelf-thumb-link');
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
    const body = cardEl.querySelector<HTMLElement>('.ytai-shelf-body');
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

export function renderCustomShelfCard(
  entry: ShelfItemRecord,
  layout: ShelfLayoutMode,
  callbacks: CustomShelfCardCallbacks
): HTMLDivElement {
  const { card, result } = entry;
  const matchedHighlighters = getMatchedHighlighters(result);
  const highlighter = matchedHighlighters[0] ?? result.topHighlighter!;
  const isShortCard = isYouTubeShortCardElement(entry.originalElement, card.videoUrl);

  if (callbacks.getActivePreviewVideoId() === card.videoId) {
    callbacks.stopActivePreview();
  }

  const cardEl = document.createElement('div');
  const isCompact = layout === 'vertical' || layout === 'search-list';
  const compactClass = isCompact ? ' ytai-shelf-card--compact' : '';

  cardEl.className = `ytai-shelf-card${compactClass} ytai-shelf-card--glow`;
  cardEl.setAttribute('data-ytai-video-id', card.videoId);
  cardEl.style.setProperty('--ytai-glow-color', highlighter.glowColor || '#38bdf8');
  // Custom fallback / Shorts cards do not use YouTube's parent <ytd-video-preview> controller
  isolateHoverEvents(cardEl);

  const inner = document.createElement('div');
  inner.className = 'ytai-shelf-card-inner';

  const thumbWrap = document.createElement('div');
  thumbWrap.className = 'ytai-shelf-thumb-wrap';

  const safeVideoUrl = sanitizeYouTubeNavigationUrl(card.videoUrl);
  const safeThumbnailUrl = sanitizeYouTubeMediaUrl(card.thumbnailUrl);
  const safeChannelUrl = sanitizeYouTubeNavigationUrl(card.channelUrl);

  const thumbLink = document.createElement('a');
  thumbLink.className = 'ytai-shelf-thumb-link';
  if (safeVideoUrl) {
    thumbLink.href = safeVideoUrl;
  }
  if (card.title) {
    thumbLink.setAttribute('aria-label', card.title);
  }

  const img = document.createElement('img');
  img.className = 'ytai-shelf-thumb';
  if (safeThumbnailUrl) {
    img.src = safeThumbnailUrl;
  }
  img.alt = card.title;
  img.loading = 'lazy';
  thumbLink.appendChild(img);

  if (matchedHighlighters.length > 1) {
    const countPill = document.createElement('span');
    countPill.className = 'ytai-shelf-match-count';
    countPill.textContent = tc('shelf.rulesMatchedCount', {
      count: matchedHighlighters.length,
    });
    thumbLink.appendChild(countPill);
  }

  if (isShortCard) {
    const shortBadge = document.createElement('span');
    shortBadge.className = 'ytai-shelf-short-badge';
    shortBadge.setAttribute('data-ytai-role', 'short-badge');
    shortBadge.setAttribute('aria-label', tc('shelf.shortBadgeAria'));
    shortBadge.title = tc('shelf.shortBadgeAria');
    const shortText = document.createElement('span');
    shortText.textContent = tc('shelf.shortBadgeLabel');
    shortBadge.append(createContentIcon('play', 10), shortText);
    thumbLink.appendChild(shortBadge);
  }

  if (card.durationText) {
    const dur = document.createElement('span');
    dur.className = 'ytai-shelf-duration';
    dur.textContent = card.durationText;
    thumbLink.appendChild(dur);
  }

  thumbWrap.appendChild(thumbLink);

  if (resolvePreviewVideoId(card)) {
    thumbWrap.addEventListener('mouseenter', () => {
      callbacks.startHoverPreview(card.videoId, thumbWrap, thumbLink);
    });
    thumbWrap.addEventListener('mouseleave', () => {
      if (callbacks.getActivePreviewVideoId() === card.videoId) {
        callbacks.stopActivePreview();
      }
    });
  }

  const body = document.createElement('div');
  body.className = 'ytai-shelf-body';

  const titleRow = document.createElement('div');
  titleRow.className = 'ytai-shelf-title-row';

  const titleEl = document.createElement('a');
  titleEl.className = 'ytai-shelf-video-title';
  if (safeVideoUrl) {
    titleEl.href = safeVideoUrl;
  }
  titleEl.textContent = card.title;
  if (card.title) {
    titleEl.title = card.title;
  }
  titleRow.appendChild(titleEl);

  if (callbacks.findLiveOriginalCardForMenu(card.videoId)) {
    titleRow.appendChild(createShelfCardMenuButton(card.videoId, callbacks));
  }

  let channelEl: HTMLElement;
  if (safeChannelUrl) {
    const chanLink = document.createElement('a');
    chanLink.className = 'ytai-shelf-channel ytai-shelf-channel--link';
    chanLink.href = safeChannelUrl;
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

  if (matchedHighlighters.length > 0) {
    const tagsRow = document.createElement('div');
    tagsRow.className = 'ytai-shelf-tags';
    for (const hl of matchedHighlighters) {
      const pillColor = hl.glowColor || '#38bdf8';
      const reason = formatMatchReason(hl, tc);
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
    body.appendChild(tagsRow);
  }

  inner.append(thumbWrap, body);
  cardEl.appendChild(inner);

  return cardEl;
}
