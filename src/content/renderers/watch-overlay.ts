import { applyContentDir, tc } from '../../shared/i18n/content-runtime';
import { formatMatchReason } from '../../shared/match-reason';
import type { RuleMatch } from '../../shared/types';
import { YT_SELECTORS } from '../selectors';
import { createContentIcon } from './icons';
import { createFilterRulePill, formatModalityLabel } from './mask-overlay';
import { dismissDisconnectedTagTooltip } from './tag-tooltip';

export class WatchOverlayController {
  private overlayEl: HTMLDivElement | null = null;
  private activeMatch: RuleMatch | null = null;

  public isVisible(): boolean {
    return Boolean(this.overlayEl && this.overlayEl.isConnected);
  }

  public getActiveMatch(): RuleMatch | null {
    return this.activeMatch;
  }

  public show(match: RuleMatch, onContinue: (ruleId: string) => void): void {
    const playerContainer = document.querySelector<HTMLElement>(YT_SELECTORS.watchPlayerContainer);
    if (!playerContainer) return;

    this.hide();
    this.activeMatch = match;
    playerContainer.classList.add('ytai-player-blurred');

    const formatted = formatMatchReason(match, tc);

    const overlay = document.createElement('div');
    overlay.className = 'ytai-watch-overlay';
    overlay.setAttribute('data-ytai-role', 'watch-overlay');
    applyContentDir(overlay);

    // Prevent clicks on backdrop from toggling YouTube's play/pause underneath
    overlay.addEventListener('click', (e) => {
      e.stopPropagation();
    });

    const dialog = document.createElement('div');
    dialog.className = 'ytai-watch-dialog';

    const badge = document.createElement('span');
    badge.className = 'ytai-mask-badge';
    badge.textContent = tc('watch.badge');

    const title = document.createElement('h3');
    title.className = 'ytai-watch-dialog-title';
    title.textContent = tc('watch.pausedBy', { ruleName: match.ruleName });

    const tagsRow = document.createElement('div');
    tagsRow.className = 'ytai-mask-tags ytai-mask-tags--centered';
    tagsRow.appendChild(createFilterRulePill(match));

    const reason = document.createElement('p');
    reason.className = 'ytai-watch-dialog-reason';
    reason.textContent = tc('watch.reasonFormat', {
      heading: formatted.heading,
      modality: formatModalityLabel(match.modality),
      pct: Math.round(match.score * 100),
    });

    dialog.append(badge, title, tagsRow, reason);

    if (formatted.detail || match.matchedExcerpt) {
      const excerpt = document.createElement('div');
      excerpt.className = 'ytai-watch-dialog-excerpt';
      excerpt.textContent =
        formatted.detail ?? tc('watch.reasonPrefix', { excerpt: match.matchedExcerpt ?? '' });
      dialog.appendChild(excerpt);
    }

    const actions = document.createElement('div');
    actions.className = 'ytai-watch-dialog-actions';

    const continueBtn = document.createElement('button');
    continueBtn.type = 'button';
    continueBtn.className = 'ytai-btn ytai-btn--primary';
    const continueLabel = document.createElement('span');
    continueLabel.textContent = tc('watch.continue');
    continueBtn.append(createContentIcon('play', 14), continueLabel);
    continueBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const ruleId = match.ruleId;
      this.hide();
      onContinue(ruleId);
    });

    actions.appendChild(continueBtn);
    dialog.appendChild(actions);
    overlay.appendChild(dialog);
    playerContainer.appendChild(overlay);
    this.overlayEl = overlay;
  }

  public hide(): void {
    const playerContainer = document.querySelector<HTMLElement>(YT_SELECTORS.watchPlayerContainer);
    playerContainer?.classList.remove('ytai-player-blurred');
    if (this.overlayEl) {
      this.overlayEl.remove();
      this.overlayEl = null;
      dismissDisconnectedTagTooltip();
    }
    this.activeMatch = null;
  }
}
