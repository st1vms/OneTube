import {
  applyContentDir,
  getContentLocale,
  tc,
} from '../../shared/i18n/content-runtime';
import { formatMatchReason } from '../../shared/match-reason';
import type { MatchModality, RuleMatch } from '../../shared/types';
import { createContentIcon } from './icons';
import { bindTagTooltipEvents, dismissDisconnectedTagTooltip } from './tag-tooltip';

export type MaskOverlayVariant = 'feed' | 'search-row' | 'compact' | 'shorts-card' | 'shorts';

export function formatModalityLabel(modality: MatchModality): string {
  return tc(`modality.${modality}`);
}

export interface MaskOverlayOptions {
  match: RuleMatch;
  allFilterMatches?: RuleMatch[];
  variant: MaskOverlayVariant;
  buttonLabel?: string;
  onReveal: () => void;
}

export interface RevealedBlockedOptions {
  match: RuleMatch;
  allFilterMatches?: RuleMatch[];
  variant?: 'card' | 'compact' | 'shorts';
  /** Set true when another highlight (e.g. Search inline highlighter) already owns the card outline */
  skipOutline?: boolean;
  /** Set true when top-left pills are already occupied by highlighter pills */
  skipFilterPills?: boolean;
  onRehide: () => void;
}

const HOVER_ISOLATION_EVENTS = [
  'mouseover',
  'mouseenter',
  'mousemove',
  'pointerover',
  'pointerenter',
  'pointermove',
] as const;

function isolateHoverEvents(el: HTMLElement): void {
  for (const evName of HOVER_ISOLATION_EVENTS) {
    el.addEventListener(evName, (e) => {
      e.stopPropagation();
    });
  }
  el.addEventListener('click', (e) => {
    e.stopPropagation();
  });
}

/**
 * Returns all distinct matched filter rules deduplicated by `ruleId`
 * (keeping the highest-scoring match per rule) and sorted descending by confidence score.
 */
export function getMatchedFilters(primary: RuleMatch, allMatches?: RuleMatch[]): RuleMatch[] {
  const byRuleId = new Map<string, RuleMatch>();
  const source = allMatches && allMatches.length > 0 ? allMatches : [primary];
  for (const m of source) {
    const prev = byRuleId.get(m.ruleId);
    if (!prev || m.score > prev.score) {
      byRuleId.set(m.ruleId, m);
    }
  }
  if (byRuleId.size === 0) {
    byRuleId.set(primary.ruleId, primary);
  }
  return [...byRuleId.values()].sort((a, b) => b.score - a.score);
}

function buildRuleSummary(matchedFilters: RuleMatch[]): string {
  const uniqueNames: string[] = [];
  for (const m of matchedFilters) {
    if (!uniqueNames.includes(m.ruleName)) {
      uniqueNames.push(m.ruleName);
    }
  }
  if (uniqueNames.length <= 2) {
    return uniqueNames.join(', ');
  }
  return `${uniqueNames.slice(0, 2).join(', ')} +${uniqueNames.length - 2}`;
}

function buildDescriptiveMetaText(match: RuleMatch): string {
  if (match.modality === 'shorts_ad') {
    return match.matchedExcerpt
      ? `${formatModalityLabel(match.modality)} · ${match.matchedExcerpt}`
      : formatModalityLabel(match.modality);
  }
  const reason = formatMatchReason(match);
  return reason.detail ? `${reason.heading} · ${reason.detail}` : reason.heading;
}

export function createFilterRulePill(match: RuleMatch): HTMLSpanElement {
  const reason = formatMatchReason(match, tc);
  const pill = document.createElement('span');
  pill.className = 'ytai-mask-rule-pill';
  pill.setAttribute('data-ytai-rule-id', match.ruleId);
  if (match.matchSource) {
    pill.setAttribute('data-ytai-match-source', match.matchSource);
  }
  pill.setAttribute('data-ytai-match-reason', reason.summary);
  pill.setAttribute('aria-label', reason.summary);
  pill.textContent =
    match.modality === 'shorts_ad'
      ? tc('mask.adPill', { ruleName: match.ruleName })
      : `${Math.round(match.score * 100)}% · ${match.ruleName}`;
  bindTagTooltipEvents(pill, match);
  return pill;
}

function buildFilterTagsRow(matchedFilters: RuleMatch[]): HTMLDivElement {
  const tagsRow = document.createElement('div');
  tagsRow.className = 'ytai-mask-tags';
  for (const f of matchedFilters) {
    tagsRow.appendChild(createFilterRulePill(f));
  }
  return tagsRow;
}

export function createMaskOverlayElement(options: MaskOverlayOptions): HTMLDivElement {
  const { match, allFilterMatches, variant, buttonLabel = tc('mask.revealAnyway'), onReveal } = options;
  const matchedFilters = getMatchedFilters(match, allFilterMatches);
  const topMatch = matchedFilters[0] ?? match;
  const pct = Math.round(topMatch.score * 100);
  const rulesText = buildRuleSummary(matchedFilters);

  const overlay = document.createElement('div') as HTMLDivElement & {
    __ytaiOnReveal?: () => void;
  };
  overlay.className = `ytai-mask-overlay ytai-mask-overlay--${variant}`;
  overlay.setAttribute('data-ytai-role', 'mask-overlay');
  applyContentDir(overlay);
  overlay.__ytaiOnReveal = onReveal;
  isolateHoverEvents(overlay);

  const makeRevealButton = (label: string): HTMLButtonElement => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ytai-btn';
    const labelEl = document.createElement('span');
    labelEl.textContent = label;
    btn.append(createContentIcon('eye', variant === 'compact' ? 12 : 13), labelEl);
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      overlay.__ytaiOnReveal?.();
    });
    return btn;
  };

  // Preloaded Shorts player: centered 9:16 frame matching surrounding Shorts at any zoom level
  if (variant === 'shorts') {
    const isShortsAd = topMatch.modality === 'shorts_ad';
    const frame = document.createElement('div');
    frame.className = 'ytai-shorts-frame';
    isolateHoverEvents(frame);

    const badge = document.createElement('span');
    badge.className = 'ytai-mask-badge';
    badge.textContent = isShortsAd
      ? tc('mask.adHidden')
      : matchedFilters.length > 1
        ? tc('mask.hiddenCountRules', { count: matchedFilters.length })
        : tc('mask.hidden');

    const reason = document.createElement('div');
    reason.className = 'ytai-mask-title';
    reason.textContent = isShortsAd
      ? tc('mask.blockedByRule', { rules: rulesText })
      : tc('mask.blockedByRulePct', { rules: rulesText, pct });

    const meta = document.createElement('div');
    meta.className = 'ytai-mask-meta';
    meta.textContent = buildDescriptiveMetaText(topMatch);

    const tagsRow = buildFilterTagsRow(matchedFilters);

    frame.append(badge, reason, meta, tagsRow, makeRevealButton(buttonLabel));
    overlay.appendChild(frame);
    return overlay;
  }

  // Two-part native YouTube card layout:
  // 1) Exact aspect-ratio blocked thumbnail window with status badge, per-rule match tags, and Reveal button
  // 2) Clean title/metadata section matching surrounding YouTube cards
  const thumbBox = document.createElement('div');
  thumbBox.className = 'ytai-mask-thumb';

  const isSponsoredAd = topMatch.modality === 'shorts_ad';
  const badge = document.createElement('span');
  badge.className = 'ytai-mask-badge';
  badge.textContent = isSponsoredAd
    ? tc('mask.adHidden')
    : variant === 'compact'
      ? matchedFilters.length > 1
        ? tc('mask.hiddenCount', { count: matchedFilters.length })
        : tc('mask.hidden')
      : matchedFilters.length > 1
        ? tc('mask.hiddenCountRules', { count: matchedFilters.length })
        : tc('mask.hidden');

  const tagsRow = buildFilterTagsRow(matchedFilters);

  thumbBox.append(
    badge,
    tagsRow,
    makeRevealButton(variant === 'compact' ? tc('mask.reveal') : buttonLabel)
  );

  const details = document.createElement('div');
  details.className = 'ytai-mask-details';

  if (variant === 'feed') {
    const avatar = document.createElement('div');
    avatar.className = 'ytai-mask-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.textContent = '⊘';
    details.appendChild(avatar);
  }

  const textCol = document.createElement('div');
  textCol.className = 'ytai-mask-text';

  const title = document.createElement('div');
  title.className = 'ytai-mask-title';
  title.textContent = tc('mask.hiddenBy', { rules: rulesText });

  const meta = document.createElement('div');
  meta.className = 'ytai-mask-meta';
  meta.textContent = buildDescriptiveMetaText(topMatch);

  textCol.append(title, meta);
  details.appendChild(textCol);

  overlay.append(thumbBox, details);
  return overlay;
}

function computeMaskSignature(options: MaskOverlayOptions): string {
  const { match, allFilterMatches, variant, buttonLabel = tc('mask.revealAnyway') } = options;
  const matchedFilters = getMatchedFilters(match, allFilterMatches);
  const filterSig = matchedFilters
    .map(
      (m) =>
        `${m.ruleId}:${m.ruleName}:${Math.round(m.score * 100)}:${m.modality}:${m.matchSource ?? ''}:${m.matchedExcerpt ?? ''}:${m.matchDetail ?? ''}`
    )
    .join(',');
  return `${getContentLocale()}|${variant}|${filterSig}|${buttonLabel}`;
}

export function createRehideChipButton(
  matchedFilters: RuleMatch[],
  onRehide: () => void,
  extraClass = ''
): HTMLButtonElement {
  const rulesText = buildRuleSummary(matchedFilters);
  const btn = document.createElement('button') as HTMLButtonElement & {
    __ytaiOnRehide?: () => void;
  };
  btn.type = 'button';
  btn.className = `ytai-rehide-chip${extraClass ? ` ${extraClass}` : ''}`;
  btn.setAttribute('data-ytai-role', 'rehide-chip');
  applyContentDir(btn);
  btn.setAttribute('aria-label', tc('mask.hideAgainAria', { rules: rulesText }));
  btn.title = tc('mask.hideAgainTitle', { rules: rulesText });
  const isCompact = extraClass.includes('ytai-rehide-chip--compact');
  const labelEl = document.createElement('span');
  labelEl.textContent = tc('mask.hideAgainBtn');
  btn.append(createContentIcon('eye-off', isCompact ? 11 : 12), labelEl);
  btn.__ytaiOnRehide = onRehide;
  btn.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
  });
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    btn.__ytaiOnRehide?.();
  });
  return btn;
}

function computeRevealedSignature(options: RevealedBlockedOptions): string {
  const matchedFilters = getMatchedFilters(options.match, options.allFilterMatches);
  const filterSig = matchedFilters
    .map(
      (m) =>
        `${m.ruleId}:${m.ruleName}:${Math.round(m.score * 100)}:${m.modality}:${m.matchSource ?? ''}:${m.matchedExcerpt ?? ''}:${m.matchDetail ?? ''}`
    )
    .join(',');
  return `${getContentLocale()}|${options.variant ?? 'card'}|${options.skipOutline ? 1 : 0}|${options.skipFilterPills ? 1 : 0}|${filterSig}`;
}

/**
 * Renders the coherent revealed-blocked visual state: a rose filter highlight echoing
 * highlighted cards, matched Hide-rule pills with tooltips, and a top-right "⊘ Hide" chip
 * button allowing the user to immediately re-mask the video.
 */
export function applyRevealedBlockedState(
  host: HTMLElement,
  options: RevealedBlockedOptions
): void {
  const sig = computeRevealedSignature(options);
  const variant = options.variant ?? 'card';
  const matchedFilters = getMatchedFilters(options.match, options.allFilterMatches);

  if (host.dataset.ytaiRevealedSig === sig) {
    const existingBtn = host.querySelector<
      HTMLButtonElement & { __ytaiOnRehide?: () => void }
    >('[data-ytai-role="rehide-chip"]');
    if (existingBtn) {
      existingBtn.__ytaiOnRehide = options.onRehide;
      if (!options.skipOutline) {
        host.setAttribute('data-ytai-revealed-blocked', 'true');
      }
      return;
    }
  }

  removeRevealedBlockedState(host);
  host.dataset.ytaiRevealedSig = sig;

  if (!options.skipOutline) {
    host.setAttribute('data-ytai-revealed-blocked', 'true');
  }

  if (variant === 'shorts') {
    const overlay = document.createElement('div');
    overlay.className = 'ytai-revealed-shorts-overlay';
    overlay.setAttribute('data-ytai-role', 'revealed-shorts-frame');

    const box = document.createElement('div');
    box.className = 'ytai-revealed-shorts-box';

    if (!options.skipFilterPills && matchedFilters.length > 0) {
      const pillsWrap = document.createElement('div');
      pillsWrap.className = 'ytai-revealed-pills';
      pillsWrap.setAttribute('data-ytai-role', 'revealed-filter-pills');
      for (const f of matchedFilters) {
        pillsWrap.appendChild(createFilterRulePill(f));
      }
      box.appendChild(pillsWrap);
    }

    box.appendChild(createRehideChipButton(matchedFilters, options.onRehide));
    overlay.appendChild(box);
    host.appendChild(overlay);
    return;
  }

  if (!options.skipFilterPills && matchedFilters.length > 0) {
    const pillsWrap = document.createElement('div');
    pillsWrap.className =
      variant === 'compact' ? 'ytai-revealed-pills ytai-revealed-pills--compact' : 'ytai-revealed-pills';
    pillsWrap.setAttribute('data-ytai-role', 'revealed-filter-pills');
    for (const f of matchedFilters) {
      pillsWrap.appendChild(createFilterRulePill(f));
    }
    host.appendChild(pillsWrap);
  }

  host.appendChild(
    createRehideChipButton(
      matchedFilters,
      options.onRehide,
      variant === 'compact' ? 'ytai-rehide-chip--compact' : ''
    )
  );
}

export function removeRevealedBlockedState(host: HTMLElement): void {
  if (host.hasAttribute('data-ytai-revealed-blocked')) {
    host.removeAttribute('data-ytai-revealed-blocked');
  }
  if ('ytaiRevealedSig' in host.dataset) {
    delete host.dataset.ytaiRevealedSig;
  }
  const nodes = host.querySelectorAll(
    ':scope > [data-ytai-role="rehide-chip"], :scope > [data-ytai-role="revealed-filter-pills"], :scope > [data-ytai-role="revealed-shorts-frame"]'
  );
  if (nodes.length > 0) {
    for (const node of nodes) {
      node.remove();
    }
    dismissDisconnectedTagTooltip();
  }
  if (!host.hasAttribute('data-ytai-masked')) {
    host.removeAttribute('data-ytai-sponsored-mask');
    host.removeAttribute('data-ytai-sponsored-surface');
  }
}

const SHORTS_CARD_THUMB_SELECTOR = [
  '[class*="ThumbnailParentContainer"]',
  '[class*="ThumbnailContainer"]',
  '[class*="thumbnail-container"]',
  'ytd-thumbnail',
  'yt-thumbnail-view-model',
  'img.ytCoreImageHost',
  'img.yt-core-image',
  'img#img',
].join(', ');

function measureShortCardThumbAspectRatio(host: HTMLElement): string | null {
  for (const el of host.querySelectorAll<HTMLElement>(SHORTS_CARD_THUMB_SELECTOR)) {
    if (el.closest('[data-ytai-role]')) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width >= 40 && rect.height >= 40 && rect.height > rect.width) {
      const ratio = rect.width / rect.height;
      if (ratio >= 0.45 && ratio <= 0.85) {
        return `${Number(rect.width.toFixed(2))} / ${Number(rect.height.toFixed(2))}`;
      }
    }
  }
  return null;
}

function syncShortsCardAspect(overlay: HTMLElement, host: HTMLElement): void {
  if (overlay.style.getPropertyValue('--ytai-shorts-thumb-aspect')) return;
  const aspect = measureShortCardThumbAspectRatio(host);
  if (aspect) {
    overlay.style.setProperty('--ytai-shorts-thumb-aspect', aspect);
  }
}

export function mountMaskOnCard(host: HTMLElement, options: MaskOverlayOptions): void {
  removeRevealedBlockedState(host);
  const sig = computeMaskSignature(options);
  const existing = host.querySelector<
    HTMLElement & { __ytaiOnReveal?: () => void }
  >(':scope > [data-ytai-role="mask-overlay"]');
  // Idempotent: never destroy & recreate an identical overlay (prevents hover flicker & dropped clicks!),
  // while keeping the latest onReveal handler attached so closures never go stale.
  if (existing && existing.dataset.ytaiMaskSig === sig) {
    existing.__ytaiOnReveal = options.onReveal;
    if (options.variant === 'shorts-card') {
      syncShortsCardAspect(existing, host);
    }
    if (host.getAttribute('data-ytai-masked') !== 'true') {
      host.setAttribute('data-ytai-masked', 'true');
    }
    return;
  }
  removeMaskFromCard(host);
  if (host.getAttribute('data-ytai-masked') !== 'true') {
    host.setAttribute('data-ytai-masked', 'true');
  }
  const overlay = createMaskOverlayElement(options);
  overlay.dataset.ytaiMaskSig = sig;
  if (options.variant === 'shorts-card') {
    syncShortsCardAspect(overlay, host);
  }
  host.appendChild(overlay);
}

export function removeMaskFromCard(host: HTMLElement): void {
  if (host.hasAttribute('data-ytai-masked')) {
    host.removeAttribute('data-ytai-masked');
  }
  const existing = host.querySelector(':scope > [data-ytai-role="mask-overlay"]');
  if (existing) {
    existing.remove();
    dismissDisconnectedTagTooltip();
  }
  if (!host.hasAttribute('data-ytai-revealed-blocked')) {
    host.removeAttribute('data-ytai-sponsored-mask');
    host.removeAttribute('data-ytai-sponsored-surface');
  }
}
