import type { MatchModality, RuleMatch } from '../../shared/types';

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

function buildRuleSummary(primary: RuleMatch, allMatches?: RuleMatch[]): string {
  const uniqueNames: string[] = [];
  const source = allMatches && allMatches.length > 0 ? allMatches : [primary];
  for (const m of source) {
    if (!uniqueNames.includes(m.ruleName)) {
      uniqueNames.push(m.ruleName);
    }
  }
  if (uniqueNames.length <= 2) {
    return uniqueNames.join(', ');
  }
  return `${uniqueNames.slice(0, 2).join(', ')} +${uniqueNames.length - 2}`;
}

export function createMaskOverlayElement(options: MaskOverlayOptions): HTMLDivElement {
  const { match, allFilterMatches, variant, buttonLabel = 'Reveal anyway', onReveal } = options;
  const pct = Math.round(match.score * 100);
  const rulesText = buildRuleSummary(match, allFilterMatches);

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
    const isShortsAd = match.modality === 'shorts_ad';
    const frame = document.createElement('div');
    frame.className = 'ytai-shorts-frame';
    isolateHoverEvents(frame);

    const badge = document.createElement('span');
    badge.className = 'ytai-mask-badge';
    badge.textContent = isShortsAd ? 'Ad Hidden' : 'Hidden';

    const reason = document.createElement('div');
    reason.className = 'ytai-mask-title';
    reason.textContent = isShortsAd
      ? `Blocked by rule: ${rulesText}`
      : `Blocked by rule: ${rulesText} (${pct}% match)`;

    const meta = document.createElement('div');
    meta.className = 'ytai-mask-meta';
    meta.textContent = match.matchedExcerpt
      ? isShortsAd
        ? `${formatModalityLabel(match.modality)} · ${match.matchedExcerpt}`
        : `${formatModalityLabel(match.modality)} · "${match.matchedExcerpt}"`
      : formatModalityLabel(match.modality);

    frame.append(badge, reason, meta, makeRevealButton(buttonLabel));
    overlay.appendChild(frame);
    return overlay;
  }

  // Two-part native YouTube card layout:
  // 1) Exact aspect-ratio blocked thumbnail (16:9 for videos, 9:16 for feed Shorts)
  // 2) Custom title/metadata section matching surrounding YouTube cards
  const thumbBox = document.createElement('div');
  thumbBox.className = 'ytai-mask-thumb';

  const badge = document.createElement('span');
  badge.className = 'ytai-mask-badge';
  badge.textContent = variant === 'compact' ? 'Hidden' : `Hidden · ${pct}%`;

  thumbBox.append(badge, makeRevealButton(variant === 'compact' ? 'Reveal' : buttonLabel));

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
  meta.textContent = match.matchedExcerpt
    ? `${formatModalityLabel(match.modality)} · "${match.matchedExcerpt}"`
    : `${formatModalityLabel(match.modality)} · ${pct}% match`;

  textCol.append(title, meta);
  details.appendChild(textCol);

  overlay.append(thumbBox, details);
  return overlay;
}

function computeMaskSignature(options: MaskOverlayOptions): string {
  const { match, allFilterMatches, variant, buttonLabel = 'Reveal anyway' } = options;
  const rulesText = buildRuleSummary(match, allFilterMatches);
  const pct = Math.round(match.score * 100);
  return `${variant}|${rulesText}|${pct}|${match.modality}|${match.matchedExcerpt ?? ''}|${buttonLabel}`;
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
  }
}
