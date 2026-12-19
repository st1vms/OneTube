import { classifyYouTubePageType } from '../../shared/diagnostics';
import type { ContentToSwMessage } from '../../shared/messages';
import type { PageStats } from '../../shared/types';
import type { PageRoute } from '../selectors';

export interface LivePageCounts {
  scannedIds: Set<string>;
  blockedIds: Set<string>;
  highlightedIds: Set<string>;
}

export class PageStatsPublisher {
  private pageInferences = 0;
  private pageInferenceMsTotal = 0;
  private publishTimer: number | null = null;
  private lastPublishedSig = '';

  constructor(
    private readonly deps: {
      getCurrentRoute: () => PageRoute;
      getCurrentRuleSetHash: () => string;
      isAnyScannerActive: () => boolean;
      getFeedCounts: () => LivePageCounts;
      getWatchCounts: () => LivePageCounts;
      getSidebarCounts: () => LivePageCounts;
      getShortsCounts: () => LivePageCounts;
      postToSw: (msg: ContentToSwMessage) => void;
    }
  ) {}

  public recordInference(inferenceMs: number): void {
    if (inferenceMs >= 0) {
      this.pageInferences++;
      this.pageInferenceMsTotal += inferenceMs;
    }
  }

  public resetInferenceStats(): void {
    this.pageInferences = 0;
    this.pageInferenceMsTotal = 0;
  }

  public collect(): PageStats {
    const currentRoute = this.deps.getCurrentRoute();
    const pageType = classifyYouTubePageType(window.location.pathname);
    const scannedIds = new Set<string>();
    const blockedIds = new Set<string>();
    const highlightedIds = new Set<string>();

    const mergeCounts = (counts: LivePageCounts) => {
      for (const id of counts.scannedIds) scannedIds.add(id);
      for (const id of counts.blockedIds) blockedIds.add(id);
      for (const id of counts.highlightedIds) highlightedIds.add(id);
    };

    if (this.deps.isAnyScannerActive()) {
      if (currentRoute === 'feed') {
        mergeCounts(this.deps.getFeedCounts());
      } else if (currentRoute === 'watch') {
        mergeCounts(this.deps.getWatchCounts());
        mergeCounts(this.deps.getSidebarCounts());
      } else if (currentRoute === 'shorts') {
        mergeCounts(this.deps.getShortsCounts());
      }
    }

    // Ensure Hide takes precedence over Highlight if a video appeared in both Watch & Sidebar
    for (const id of blockedIds) {
      highlightedIds.delete(id);
    }

    return {
      route: currentRoute,
      pageType,
      videosBlocked: blockedIds.size,
      videosHighlighted: highlightedIds.size,
      videosScanned: scannedIds.size,
      avgInferenceMs:
        this.pageInferences > 0 ? Math.round(this.pageInferenceMsTotal / this.pageInferences) : 0,
      ruleSetHash: this.deps.getCurrentRuleSetHash(),
    };
  }

  public publishNow(force = false): void {
    if (this.publishTimer !== null) {
      window.clearTimeout(this.publishTimer);
      this.publishTimer = null;
    }
    const stats = this.collect();
    const sig = `${stats.route}|${stats.pageType}|${stats.videosBlocked}|${stats.videosHighlighted}|${stats.videosScanned}|${stats.avgInferenceMs}|${stats.ruleSetHash}`;
    if (!force && sig === this.lastPublishedSig) return;
    this.lastPublishedSig = sig;
    this.deps.postToSw({ type: 'PAGE_STATS_UPDATED', stats });
  }

  public schedulePublish(): void {
    if (this.publishTimer !== null) return;
    this.publishTimer = window.setTimeout(() => {
      this.publishTimer = null;
      this.publishNow(false);
    }, 80);
  }
}
