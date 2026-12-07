import { formatMatchReason } from '../../shared/match-reason';
import type { MatchModality, RuleMatch } from '../../shared/types';
import { bindTagTooltipEvents, dismissDisconnectedTagTooltip } from './tag-tooltip';

export type MaskOverlayVariant = 'feed' | 'search-row' | 'compact' | 'shorts-card' | 'shorts';

export function formatModalityLabel(modality: MatchModality): string {
  switch (modality) {
    case 'exact_text':
      return 'Keyword match';
    case 'semantic_text':
      return 'AI topic match';
    case 'description_tags':
      return 'Description & tags match';
    case 'visual_thumbnail':
      return 'AI thumbnail match';
    case 'caption':
      return 'Caption match';
    case 'video_frame':
      return 'AI video frame match';
    case 'shorts_ad':
      return 'Sponsored Short / Ad';
    case 'nsfw_flag':
      return 'Age-restricted / 18+ flag';
  }
}

export interface MaskOverlayOptions {
  match: RuleMatch;
  allFilterMatches?: RuleMatch[];
  variant: MaskOverlayVariant;
  buttonLabel?: string;
  onReveal: () => void;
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
  const reason = formatMatchReason(match);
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
      ? `Ad · ${match.ruleName}`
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
  const { match, allFilterMatches, variant, buttonLabel = 'Reveal anyway', onReveal } = options;
  const matchedFilters = getMatchedFilters(match, allFilterMatches);
  const topMatch = matchedFilters[0] ?? match;
  const pct = Math.round(topMatch.score * 100);
  const rulesText = buildRuleSummary(matchedFilters);

  const overlay = document.createElement('div') as HTMLDivElement & {
    __ytaiOnReveal?: () => void;
  };
  overlay.className = `ytai-mask-overlay ytai-mask-overlay--${variant}`;
  overlay.setAttribute('data-ytai-role', 'mask-overlay');
  overlay.__ytaiOnReveal = onReveal;
  isolateHoverEvents(overlay);

  const makeRevealButton = (label: string): HTMLButtonElement => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ytai-btn';
    btn.textContent = label;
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
      ? 'Ad Hidden'
      : matchedFilters.length > 1
        ? `Hidden · ${matchedFilters.length} rules`
        : 'Hidden';

    const reason = document.createElement('div');
    reason.className = 'ytai-mask-title';
    reason.textContent = isShortsAd
      ? `Blocked by rule: ${rulesText}`
      : `Blocked by rule: ${rulesText} (${pct}% match)`;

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

  const badge = document.createElement('span');
  badge.className = 'ytai-mask-badge';
  badge.textContent =
    variant === 'compact'
      ? matchedFilters.length > 1
        ? `Hidden · ${matchedFilters.length}`
        : 'Hidden'
      : matchedFilters.length > 1
        ? `Hidden · ${matchedFilters.length} rules`
        : 'Hidden';

  const tagsRow = buildFilterTagsRow(matchedFilters);

  thumbBox.append(badge, tagsRow, makeRevealButton(variant === 'compact' ? 'Reveal' : buttonLabel));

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
  title.textContent = `Hidden by: ${rulesText}`;

  const meta = document.createElement('div');
  meta.className = 'ytai-mask-meta';
  meta.textContent = buildDescriptiveMetaText(topMatch);

  textCol.append(title, meta);
  details.appendChild(textCol);

  overlay.append(thumbBox, details);
  return overlay;
}

function computeMaskSignature(options: MaskOverlayOptions): string {
  const { match, allFilterMatches, variant, buttonLabel = 'Reveal anyway' } = options;
  const matchedFilters = getMatchedFilters(match, allFilterMatches);
  const filterSig = matchedFilters
    .map(
      (m) =>
        `${m.ruleId}:${m.ruleName}:${Math.round(m.score * 100)}:${m.modality}:${m.matchSource ?? ''}:${m.matchedExcerpt ?? ''}:${m.matchDetail ?? ''}`
    )
    .join(',');
  return `${variant}|${filterSig}|${buttonLabel}`;
}

export function mountMaskOnCard(host: HTMLElement, options: MaskOverlayOptions): void {
  const sig = computeMaskSignature(options);
  const existing = host.querySelector<
    HTMLElement & { __ytaiOnReveal?: () => void }
  >(':scope > [data-ytai-role="mask-overlay"]');
  // Idempotent: never destroy & recreate an identical overlay (prevents hover flicker & dropped clicks!),
  // while keeping the latest onReveal handler attached so closures never go stale.
  if (existing && existing.dataset.ytaiMaskSig === sig) {
    existing.__ytaiOnReveal = options.onReveal;
    host.setAttribute('data-ytai-masked', 'true');
    return;
  }
  removeMaskFromCard(host);
  host.setAttribute('data-ytai-masked', 'true');
  const overlay = createMaskOverlayElement(options);
  overlay.dataset.ytaiMaskSig = sig;
  host.appendChild(overlay);
}

export function removeMaskFromCard(host: HTMLElement): void {
  host.removeAttribute('data-ytai-masked');
  const existing = host.querySelector(':scope > [data-ytai-role="mask-overlay"]');
  if (existing) {
    existing.remove();
    dismissDisconnectedTagTooltip();
  }
}
