import { getContentLocale, tc } from '../../shared/i18n/content-runtime';
import { formatMatchReason } from '../../shared/match-reason';
import type { RuleMatch, VideoEvaluationResult } from '../../shared/types';
import { getMatchedHighlighters } from './highlight-shelf';
import {
  bindTagTooltipEvents,
  dismissDisconnectedTagTooltip,
  getReadablePillTextColor,
} from './tag-tooltip';

export function buildShortsHighlightPill(match: RuleMatch, extraClass = ''): HTMLSpanElement {
  const glow = match.glowColor ?? '#38bdf8';
  const reason = formatMatchReason(match, tc);
  const pill = document.createElement('span');
  pill.className = extraClass ? `ytai-inline-pill ${extraClass}` : 'ytai-inline-pill';
  pill.style.background = glow;
  pill.style.color = getReadablePillTextColor(glow);
  pill.setAttribute('data-ytai-rule-id', match.ruleId);
  if (match.matchSource) {
    pill.setAttribute('data-ytai-match-source', match.matchSource);
  }
  pill.setAttribute('data-ytai-match-reason', reason.summary);
  pill.setAttribute('aria-label', reason.summary);
  pill.textContent = `${Math.round(match.score * 100)}% · ${match.ruleName}`;
  pill.addEventListener('click', (e) => {
    e.stopPropagation();
  });
  bindTagTooltipEvents(pill, match);
  return pill;
}

export function computeShortsHighlightSig(matched: RuleMatch[]): string {
  return (
    `${getContentLocale()}|` +
    matched
      .map(
        (m) =>
          `${m.ruleId}:${m.ruleName}:${Math.round(m.score * 100)}:${m.glowColor ?? ''}:${m.matchSource ?? ''}:${m.matchedExcerpt ?? ''}:${m.matchDetail ?? ''}`
      )
      .join(',')
  );
}

/**
 * Renders a non-intrusive, pointer-passthrough 9:16 highlight outline and matched Highlight rule
 * tags (with hover match-reason tooltips) around a YouTube Short reel.
 * Sized by `PreloadedShortsScanner.syncBlockedMaskSize` via `--ytai-shorts-*` custom properties.
 */
export function applyHighlightedShortState(
  reelEl: HTMLElement,
  result: VideoEvaluationResult
): void {
  const matched = getMatchedHighlighters(result);
  if (matched.length === 0) {
    removeHighlightedShortState(reelEl);
    return;
  }

  const sig = computeShortsHighlightSig(matched);
  if (
    reelEl.dataset.ytaiHighlightedSig === sig &&
    reelEl.querySelector(':scope > [data-ytai-role="highlighted-shorts-frame"]')
  ) {
    reelEl.setAttribute('data-ytai-highlighted-short', 'true');
    return;
  }

  removeHighlightedShortState(reelEl);
  const primaryGlow = matched[0].glowColor ?? '#38bdf8';
  reelEl.dataset.ytaiHighlightedSig = sig;
  reelEl.setAttribute('data-ytai-highlighted-short', 'true');
  reelEl.style.setProperty('--ytai-glow-color', primaryGlow);

  const overlay = document.createElement('div');
  overlay.className = 'ytai-highlighted-shorts-overlay';
  overlay.setAttribute('data-ytai-role', 'highlighted-shorts-frame');
  overlay.style.setProperty('--ytai-glow-color', primaryGlow);

  const box = document.createElement('div');
  box.className = 'ytai-highlighted-shorts-box';

  const pillsWrap = document.createElement('div');
  pillsWrap.className = 'ytai-highlighted-shorts-pills';
  pillsWrap.setAttribute('data-ytai-role', 'highlighted-shorts-pills');
  for (const m of matched) {
    pillsWrap.appendChild(buildShortsHighlightPill(m, 'ytai-highlighted-shorts-pill'));
  }

  box.appendChild(pillsWrap);
  overlay.appendChild(box);
  reelEl.appendChild(overlay);
}

export function removeHighlightedShortState(reelEl: HTMLElement): void {
  reelEl.removeAttribute('data-ytai-highlighted-short');
  delete reelEl.dataset.ytaiHighlightedSig;
  reelEl.style.removeProperty('--ytai-glow-color');
  const existing = reelEl.querySelectorAll(
    ':scope > [data-ytai-role="highlighted-shorts-frame"], :scope > [data-ytai-role="highlighted-shorts-pills"]'
  );
  if (existing.length > 0) {
    for (const node of existing) {
      node.remove();
    }
    dismissDisconnectedTagTooltip();
  }
}
