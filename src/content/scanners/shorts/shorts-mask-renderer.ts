import type { VideoEvaluationResult } from '../../../shared/types';
import { YT_SELECTORS } from '../../selectors';
import {
  getActiveReelElement,
  SHORTS_FRAME_SELECTORS,
  type ShortsDiagnosticCallback,
  type TrackedShort,
} from './shorts-types';

export function findVerticalPlayerRect(
  containerReel: HTMLElement
): { left: number; top: number; width: number; height: number } | null {
  const reelRect = containerReel.getBoundingClientRect();
  if (reelRect.width < 150 || reelRect.height < 250) return null;

  const toRelativeBox = (boxRect: DOMRect) => {
    const relLeft = boxRect.left - reelRect.left - containerReel.clientLeft;
    const relTop = boxRect.top - reelRect.top - containerReel.clientTop;
    const maxW = Math.ceil(reelRect.width);
    const maxH = Math.ceil(reelRect.height);
    const floorLeft = Math.max(0, Math.min(maxW, Math.floor(relLeft)));
    const floorTop = Math.max(0, Math.min(maxH, Math.floor(relTop)));
    const rawWidth = Math.ceil(boxRect.width + (relLeft - Math.floor(relLeft)));
    const rawHeight = Math.ceil(boxRect.height + (relTop - Math.floor(relTop)));
    return {
      left: floorLeft,
      top: floorTop,
      width: Math.min(rawWidth, Math.max(0, maxW - floorLeft)),
      height: Math.min(rawHeight, Math.max(0, maxH - floorTop)),
    };
  };

  const isContainedInsideReel = (boxRect: DOMRect): boolean => {
    const relLeft = boxRect.left - reelRect.left - containerReel.clientLeft;
    const relTop = boxRect.top - reelRect.top - containerReel.clientTop;
    // Reject any element shifted outside this reel's bounds (e.g. sticky/reparented #shorts-player
    // during scroll) so a blocked reel's mask frame can NEVER jump downward onto the next Short!
    return (
      relLeft >= -24 &&
      relTop >= -24 &&
      relLeft + boxRect.width <= reelRect.width + 24 &&
      relTop + boxRect.height <= reelRect.height + 24
    );
  };

  const isFullVerticalFrame = (boxRect: DOMRect): boolean => {
    if (boxRect.width < 150 || boxRect.height < 250) return false;
    if (!isContainedInsideReel(boxRect)) return false;
    // Reject small inner previews or letterboxed 16:9 <video> elements shorter than 70% of the Short height
    if (boxRect.height < reelRect.height * 0.7) return false;
    // Ignore full-width horizontal wrappers (e.g. when zoomed out to 80% or less!)
    return boxRect.width <= boxRect.height * 1.15 || boxRect.width < reelRect.width * 0.85;
  };

  for (const sel of SHORTS_FRAME_SELECTORS) {
    const cand = containerReel.querySelector<HTMLElement>(sel);
    if (!cand) continue;
    const boxRect = cand.getBoundingClientRect();
    if (!isFullVerticalFrame(boxRect)) continue;
    return toRelativeBox(boxRect);
  }

  // Also support YouTube builds where #shorts-player is mounted as a sibling of the reel renderer,
  // ONLY when #shorts-player is NOT inside a different reel AND is actually contained inside this reel!
  if (containerReel.hasAttribute('is-active') || containerReel === getActiveReelElement()) {
    const globalPlayer = document.querySelector<HTMLElement>('#shorts-player');
    if (globalPlayer) {
      const playerHostReel = globalPlayer.closest<HTMLElement>(YT_SELECTORS.shortsRenderer);
      if (!playerHostReel || playerHostReel === containerReel) {
        const boxRect = globalPlayer.getBoundingClientRect();
        if (isFullVerticalFrame(boxRect)) {
          return toRelativeBox(boxRect);
        }
      }
    }
  }

  // If the reel element itself IS already the vertical 9:16 Short frame, cover 100% of it
  if (reelRect.width <= reelRect.height * 1.15) {
    return {
      left: 0,
      top: 0,
      width: Math.ceil(reelRect.width),
      height: Math.ceil(reelRect.height),
    };
  }

  return null;
}

export function syncBlockedMaskSize(reelEl: HTMLElement): void {
  const overlays = reelEl.querySelectorAll<HTMLElement>(
    ':scope > [data-ytai-role="mask-overlay"], :scope > [data-ytai-role="revealed-shorts-frame"], :scope > [data-ytai-role="highlighted-shorts-frame"]'
  );
  if (overlays.length === 0) return;

  // 1. Measure this reel's own player box first; if preloaded reel isn't laid out yet,
  //    borrow the exact relative frame offsets from the active or first laid-out sibling reel.
  let box = findVerticalPlayerRect(reelEl);
  if (!box) {
    const siblingCandidates = [
      getActiveReelElement(),
      ...document.querySelectorAll<HTMLElement>(YT_SELECTORS.shortsRenderer),
    ];
    for (const sib of siblingCandidates) {
      if (!sib || sib === reelEl) continue;
      box = findVerticalPlayerRect(sib);
      if (box) break;
    }
  }

  for (const overlay of overlays) {
    if (box) {
      if (overlay.getAttribute('data-ytai-positioned') !== 'true') {
        overlay.setAttribute('data-ytai-positioned', 'true');
      }
      const leftVal = `${box.left}px`;
      const topVal = `${box.top}px`;
      const wVal = `${box.width}px`;
      const hVal = `${box.height}px`;
      if (overlay.style.getPropertyValue('--ytai-shorts-left') !== leftVal) {
        overlay.style.setProperty('--ytai-shorts-left', leftVal);
      }
      if (overlay.style.getPropertyValue('--ytai-shorts-top') !== topVal) {
        overlay.style.setProperty('--ytai-shorts-top', topVal);
      }
      if (overlay.style.getPropertyValue('--ytai-shorts-w') !== wVal) {
        overlay.style.setProperty('--ytai-shorts-w', wVal);
      }
      if (overlay.style.getPropertyValue('--ytai-shorts-h') !== hVal) {
        overlay.style.setProperty('--ytai-shorts-h', hVal);
      }
    } else if (overlay.hasAttribute('data-ytai-positioned')) {
      overlay.removeAttribute('data-ytai-positioned');
      overlay.style.removeProperty('--ytai-shorts-left');
      overlay.style.removeProperty('--ytai-shorts-top');
      overlay.style.removeProperty('--ytai-shorts-w');
      overlay.style.removeProperty('--ytai-shorts-h');
    }
  }
}

export function syncAllBlockedMaskSizes(
  trackedByVideoId: Map<string, TrackedShort>,
  isResultFullyRevealed: (videoId: string, result?: VideoEvaluationResult) => boolean
): void {
  for (const rec of trackedByVideoId.values()) {
    if (!rec.element.isConnected) continue;
    if (
      (rec.blockedResult && !isResultFullyRevealed(rec.videoId, rec.blockedResult)) ||
      rec.element.hasAttribute('data-ytai-revealed-blocked') ||
      rec.element.hasAttribute('data-ytai-highlighted-short')
    ) {
      syncBlockedMaskSize(rec.element);
    }
  }
}

export class ShortsMaskResizeManager {
  private resizeObserver: ResizeObserver | null = null;
  private observedResizeEls = new WeakSet<Element>();
  private resizeSyncRaf: number | null = null;

  public start(isActive: () => boolean, onSyncAll: () => void): void {
    if (typeof ResizeObserver === 'undefined') return;
    this.observedResizeEls = new WeakSet<Element>();
    this.resizeObserver = new ResizeObserver(() => {
      if (!isActive() || this.resizeSyncRaf !== null) return;
      const flush = () => {
        this.resizeSyncRaf = null;
        if (isActive()) {
          onSyncAll();
        }
      };
      if (typeof window.requestAnimationFrame === 'function') {
        this.resizeSyncRaf = window.requestAnimationFrame(flush);
      } else {
        flush();
      }
    });
    const shortsRoot = document.querySelector(YT_SELECTORS.shortsContainer);
    if (shortsRoot) {
      this.observeReelResize(shortsRoot);
    }
  }

  public observeReelResize(el: Element): void {
    if (!this.resizeObserver || this.observedResizeEls.has(el)) return;
    this.observedResizeEls.add(el);
    this.resizeObserver.observe(el);
  }

  public unobserveReelResize(el: Element): void {
    if (!this.resizeObserver || !this.observedResizeEls.has(el)) return;
    this.observedResizeEls.delete(el);
    this.resizeObserver.unobserve(el);
  }

  public stop(): void {
    if (this.resizeSyncRaf !== null && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(this.resizeSyncRaf);
      this.resizeSyncRaf = null;
    }
    this.observedResizeEls = new WeakSet<Element>();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }
}

export function emitShortsScanDiagnostic(options: {
  reels: readonly HTMLElement[];
  trackedByVideoId: Map<string, TrackedShort>;
  sequenceTotal: number;
  hideShortsAds: boolean;
  lastDiagSig: string;
  onDiagnostic?: ShortsDiagnosticCallback;
}): string {
  const { reels, trackedByVideoId, sequenceTotal, hideShortsAds, lastDiagSig, onDiagnostic } =
    options;
  if (!onDiagnostic) return lastDiagSig;
  const reelCount = reels.length;
  let cowCount = 0;
  for (const r of reels) {
    if (r.tagName.toLowerCase() === 'ytd-reel-video-renderer-cow') {
      cowCount++;
    }
  }
  let trackedTotal = 0;
  let adBlockedCount = 0;
  for (const rec of trackedByVideoId.values()) {
    if (rec.element.isConnected) {
      trackedTotal++;
      if (rec.isAdBlock) adBlockedCount++;
    }
  }
  let adsOverlayPopulated = 0;
  for (const overlay of document.querySelectorAll<HTMLElement>(
    '#shorts-container #ads-overlay, ytd-shorts #ads-overlay'
  )) {
    if (
      !overlay.hasAttribute('hidden') &&
      (overlay.childElementCount > 0 || Boolean(overlay.textContent?.trim()))
    ) {
      adsOverlayPopulated++;
    }
  }
  const shortsPlayer = document.querySelector<HTMLElement>('#shorts-player');
  const playerAdShowing = Boolean(
    shortsPlayer &&
      (shortsPlayer.classList.contains('ad-showing') ||
        shortsPlayer.classList.contains('ad-interrupting'))
  );
  const activeBound = Boolean(getActiveReelElement());
  const sig = `${reelCount}|${cowCount}|${trackedTotal}|${adBlockedCount}|${sequenceTotal}|${activeBound ? 1 : 0}|${hideShortsAds ? 1 : 0}|${adsOverlayPopulated}|${playerAdShowing ? 1 : 0}`;
  if (sig === lastDiagSig) return lastDiagSig;
  onDiagnostic(
    'debug',
    'shorts_reels_scanned',
    `Scanned ${reelCount} Shorts reel(s) (${trackedTotal} tracked, ${sequenceTotal} queued)`,
    {
      reelCount,
      cowCount,
      trackedTotal,
      adBlockedCount,
      sequenceTotal,
      activeBound,
      hideShortsAds,
      adsOverlayPopulated,
      playerAdShowing,
    }
  );
  return sig;
}
