import {
  SPONSORED_RULE_ID,
  SPONSORED_RULE_NAME,
  type RuleMatch,
} from '../../../shared/types';
import {
  applyRevealedBlockedState,
  mountMaskOnCard,
  removeMaskFromCard,
  removeRevealedBlockedState,
} from '../../renderers/mask-overlay';
import {
  detectSponsoredVideoCard,
  extractSponsoredCardMeta,
  isInsideHiddenYouTubePage,
  isInsideSearchSecondaryPanel,
} from '../../selectors';
import { resolveCardMaskVariant } from './card-visibility';
import type {
  FeedSurface,
  SponsoredCardBlockedInfo,
  SponsoredCardRecord,
} from './feed-types';

export interface SponsoredCardHandlerHooks {
  surface: FeedSurface;
  sponsoredCardSelector?: string;
  revealedFeedMasks: Set<string>;
  isActive: () => boolean;
  isHideSponsoredEnabled: () => boolean;
  clearRevealedForVideo: (videoId: string) => void;
  detachOrganicElement: (el: HTMLElement) => void;
  onSponsoredCardBlocked?: (info: SponsoredCardBlockedInfo) => void;
  onPageStatsChanged?: () => void;
}

export class SponsoredCardHandler {
  private readonly hooks: SponsoredCardHandlerHooks;
  private readonly trackedSponsoredById = new Map<string, SponsoredCardRecord>();
  private readonly maskedSponsoredElements = new Set<HTMLElement>();
  private readonly sponsoredIdByElement = new WeakMap<HTMLElement, string>();
  private readonly reportedSponsoredIds = new Set<string>();
  private sponsoredAdSeq = 0;

  constructor(hooks: SponsoredCardHandlerHooks) {
    this.hooks = hooks;
  }

  public getTrackedCount(): number {
    return this.trackedSponsoredById.size;
  }

  public appendLiveCounts(scannedIds: Set<string>, blockedIds: Set<string>): void {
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

  private clearSponsoredElement(el: HTMLElement): void {
    this.maskedSponsoredElements.delete(el);
    removeMaskFromCard(el);
    removeRevealedBlockedState(el);
    el.removeAttribute('data-ytai-sponsored-mask');
    el.removeAttribute('data-ytai-sponsored-surface');
  }

  public clearAll(): void {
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
        `[data-ytai-sponsored-surface="${this.hooks.surface}"]`
      )) {
        this.clearSponsoredElement(el);
      }
    }
    this.trackedSponsoredById.clear();
    this.maskedSponsoredElements.clear();
    this.reportedSponsoredIds.clear();
    const suffix = `:${SPONSORED_RULE_ID}`;
    for (const key of this.hooks.revealedFeedMasks) {
      if (key.endsWith(suffix)) {
        this.hooks.revealedFeedMasks.delete(key);
      }
    }
  }

  public rehideAll(): void {
    for (const spId of this.trackedSponsoredById.keys()) {
      this.rehideCard(spId);
    }
  }

  public rehideCard(spId: string, clickedEl?: HTMLElement): void {
    this.hooks.clearRevealedForVideo(spId);
    const rec = this.trackedSponsoredById.get(spId);
    if (!this.hooks.isActive() || !this.hooks.isHideSponsoredEnabled()) {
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
        variant: resolveCardMaskVariant(this.hooks.surface, targetEl),
        buttonLabel: 'Reveal anyway',
        onReveal: () => this.revealCard(spId, targetEl),
      });
      targetEl.setAttribute('data-ytai-sponsored-mask', 'true');
      targetEl.setAttribute('data-ytai-sponsored-surface', this.hooks.surface);
      this.maskedSponsoredElements.add(targetEl);
    }
  }

  private revealCard(spId: string, clickedEl?: HTMLElement): void {
    const rec = this.trackedSponsoredById.get(spId);
    if (clickedEl && clickedEl.isConnected) {
      removeMaskFromCard(clickedEl);
    }
    if (!this.hooks.isActive() || !this.hooks.isHideSponsoredEnabled()) {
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
    this.hooks.revealedFeedMasks.add(`${spId}:${SPONSORED_RULE_ID}`);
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
        resolveCardMaskVariant(this.hooks.surface, targetEl) === 'compact' ? 'compact' : 'card';
      applyRevealedBlockedState(targetEl, {
        match,
        allFilterMatches: [match],
        variant,
        onRehide: () => this.rehideCard(spId, targetEl),
      });
      targetEl.setAttribute('data-ytai-sponsored-mask', 'true');
      targetEl.setAttribute('data-ytai-sponsored-surface', this.hooks.surface);
      this.maskedSponsoredElements.add(targetEl);
    }
  }

  public scan(scanRoot: ParentNode): void {
    const selector = this.hooks.sponsoredCardSelector;
    if (!this.hooks.isHideSponsoredEnabled() || !selector) {
      const hasAnyMasked =
        this.trackedSponsoredById.size > 0 ||
        this.maskedSponsoredElements.size > 0 ||
        (typeof document !== 'undefined' &&
          Boolean(document.querySelector(`[data-ytai-sponsored-surface="${this.hooks.surface}"]`)));
      if (hasAnyMasked) {
        this.clearAll();
        this.hooks.onPageStatsChanged?.();
      }
      return;
    }

    const candidates = scanRoot.querySelectorAll<HTMLElement>(selector);
    const detectedSet = new Set<HTMLElement>();
    const detectedList: Array<{ el: HTMLElement; reason: string }> = [];

    for (const el of candidates) {
      if (el.closest('.ytai-shelf') && !el.closest('.ytai-shelf-native-host')) continue;
      if (isInsideHiddenYouTubePage(el)) continue;
      if (this.hooks.surface === 'feed' && isInsideSearchSecondaryPanel(el)) continue;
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
      this.hooks.detachOrganicElement(el);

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

      if (this.hooks.revealedFeedMasks.has(`${spId}:${SPONSORED_RULE_ID}`)) {
        removeMaskFromCard(el);
        const variant =
          resolveCardMaskVariant(this.hooks.surface, el) === 'compact' ? 'compact' : 'card';
        applyRevealedBlockedState(el, {
          match,
          allFilterMatches: [match],
          variant,
          onRehide: () => this.rehideCard(spId, el),
        });
      } else {
        removeRevealedBlockedState(el);
        mountMaskOnCard(el, {
          match,
          allFilterMatches: [match],
          variant: resolveCardMaskVariant(this.hooks.surface, el),
          buttonLabel: 'Reveal anyway',
          onReveal: () => this.revealCard(spId, el),
        });
      }
      el.setAttribute('data-ytai-sponsored-mask', 'true');
      el.setAttribute('data-ytai-sponsored-surface', this.hooks.surface);
      this.maskedSponsoredElements.add(el);

      if (!this.reportedSponsoredIds.has(spId)) {
        if (this.reportedSponsoredIds.size >= 300) {
          const oldest = this.reportedSponsoredIds.values().next().value;
          if (oldest) this.reportedSponsoredIds.delete(oldest);
        }
        this.reportedSponsoredIds.add(spId);
        this.hooks.onSponsoredCardBlocked?.({
          videoId: spId,
          title: meta.title || 'Sponsored Video',
          channelName: meta.channelName || 'Sponsored',
          surface: this.hooks.surface,
          reason,
        });
      }
    }

    if (statsChanged) {
      this.hooks.onPageStatsChanged?.();
    }
  }
}
