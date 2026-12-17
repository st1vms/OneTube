import { applyContentDir, tc } from '../../shared/i18n/content-runtime';
import { formatMatchReason } from '../../shared/match-reason';
import type { RuleMatch } from '../../shared/types';

const HEADER_SAFE_OFFSET_PX = 56;

let activeTooltipEl: HTMLDivElement | null = null;
let activeTooltipAnchor: HTMLElement | null = null;
let tooltipGlobalListenersAttached = false;

const dismissTooltipOnScrollOrBlur = (): void => {
  hideTagTooltip();
};

function positionTagTooltip(tooltip: HTMLDivElement, anchor: HTMLElement): void {
  const rect = anchor.getBoundingClientRect();
  const vw = window.innerWidth || document.documentElement.clientWidth || 1024;
  const tipRect = tooltip.getBoundingClientRect();
  const tipWidth = tipRect.width || 220;
  const tipHeight = tipRect.height || 56;

  let left = rect.left + rect.width / 2 - tipWidth / 2;
  left = Math.max(10, Math.min(left, Math.max(10, vw - tipWidth - 10)));

  const aboveTop = rect.top - tipHeight - 8;
  const placeBelow = aboveTop < HEADER_SAFE_OFFSET_PX + 8;
  const top = placeBelow ? rect.bottom + 8 : aboveTop;

  tooltip.classList.toggle('ytai-tag-tooltip--below', placeBelow);
  tooltip.style.left = `${Math.round(left)}px`;
  tooltip.style.top = `${Math.round(Math.max(8, top))}px`;
}

export function showTagTooltip(anchor: HTMLElement, match: RuleMatch): void {
  if (!anchor.isConnected) return;
  const reason = formatMatchReason(match, tc);
  const hostRoot =
    (typeof document.fullscreenElement === 'object' && document.fullscreenElement instanceof HTMLElement
      ? document.fullscreenElement
      : null) ?? document.body;

  if (!activeTooltipEl || !activeTooltipEl.isConnected || activeTooltipEl.parentElement !== hostRoot) {
    const stale = document.getElementById('ytai-tag-tooltip');
    if (stale) stale.remove();
    const el = document.createElement('div');
    el.id = 'ytai-tag-tooltip';
    el.className = 'ytai-tag-tooltip';
    el.setAttribute('role', 'tooltip');
    el.setAttribute('data-ytai-role', 'tag-tooltip');
    applyContentDir(el);
    hostRoot.appendChild(el);
    activeTooltipEl = el;
  } else {
    applyContentDir(activeTooltipEl);
  }

  activeTooltipAnchor = anchor;
  const pillColor = match.glowColor || (match.ruleType === 'filter' ? '#f43f5e' : '#38bdf8');
  const pct = Math.round(match.score * 100);

  const header = document.createElement('div');
  header.className = 'ytai-tag-tooltip-header';

  const dot = document.createElement('span');
  dot.className = 'ytai-tag-tooltip-dot';
  dot.style.backgroundColor = pillColor;

  const ruleLabel = document.createElement('span');
  ruleLabel.className = 'ytai-tag-tooltip-rule';
  ruleLabel.textContent =
    match.modality === 'shorts_ad' ? match.ruleName : `${match.ruleName} · ${pct}%`;

  header.append(dot, ruleLabel);

  const heading = document.createElement('div');
  heading.className = 'ytai-tag-tooltip-heading';
  heading.textContent = reason.heading;

  const children: HTMLElement[] = [header, heading];
  if (reason.detail) {
    const detail = document.createElement('div');
    detail.className = 'ytai-tag-tooltip-detail';
    detail.textContent = reason.detail;
    children.push(detail);
  }

  activeTooltipEl.replaceChildren(...children);
  activeTooltipEl.setAttribute('data-ytai-rule-id', match.ruleId);
  positionTagTooltip(activeTooltipEl, anchor);

  if (!tooltipGlobalListenersAttached && typeof window !== 'undefined') {
    window.addEventListener('scroll', dismissTooltipOnScrollOrBlur, { passive: true });
    window.addEventListener('blur', dismissTooltipOnScrollOrBlur);
    tooltipGlobalListenersAttached = true;
  }
}

export function hideTagTooltip(anchor?: HTMLElement): void {
  if (anchor && activeTooltipAnchor && activeTooltipAnchor !== anchor) return;
  activeTooltipAnchor = null;
  if (activeTooltipEl) {
    activeTooltipEl.remove();
    activeTooltipEl = null;
  }
  if (tooltipGlobalListenersAttached && typeof window !== 'undefined') {
    window.removeEventListener('scroll', dismissTooltipOnScrollOrBlur);
    window.removeEventListener('blur', dismissTooltipOnScrollOrBlur);
    tooltipGlobalListenersAttached = false;
  }
}

export function dismissDisconnectedTagTooltip(): void {
  if (activeTooltipAnchor && !activeTooltipAnchor.isConnected) {
    hideTagTooltip();
  }
}

export function bindTagTooltipEvents(pill: HTMLElement, match: RuleMatch): void {
  pill.addEventListener('mouseenter', () => showTagTooltip(pill, match));
  pill.addEventListener('mouseleave', () => hideTagTooltip(pill));
}

export function getReadablePillTextColor(hexColor: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hexColor.trim());
  if (!m) return '#0f172a';
  const num = parseInt(m[1], 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
  return luminance >= 145 ? '#0f172a' : '#f8fafc';
}
