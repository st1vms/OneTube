import { classifyYouTubePageType } from '../../shared/diagnostics';
import type { SwToContentMessage } from '../../shared/messages';
import type { PageStats } from '../../shared/types';
import { getOrCreateTabStats, swState } from './sw-state';

export function registerContentPort(tabId: number, port: chrome.runtime.Port): void {
  const pendingTimer = swState.tabDisconnectTimers.get(tabId);
  if (pendingTimer !== undefined) {
    clearTimeout(pendingTimer);
    swState.tabDisconnectTimers.delete(tabId);
  }
  let set = swState.contentPorts.get(tabId);
  if (!set) {
    set = new Set();
    swState.contentPorts.set(tabId, set);
  }
  set.add(port);
}

export function removeContentPort(tabId: number, port: chrome.runtime.Port): boolean {
  const set = swState.contentPorts.get(tabId);
  if (!set) return false;
  set.delete(port);
  if (set.size === 0) {
    swState.contentPorts.delete(tabId);
    return true;
  }
  return false;
}

export function hasLiveContentPort(tabId: number): boolean {
  const set = swState.contentPorts.get(tabId);
  return Boolean(set && set.size > 0);
}

export function hasActiveOrGraceTab(tabId: number): boolean {
  return hasLiveContentPort(tabId) || swState.tabDisconnectTimers.has(tabId);
}

export function sendToTab(tabId: number, msg: SwToContentMessage): void {
  const ports = swState.contentPorts.get(tabId);
  if (!ports || ports.size === 0) return;
  for (const port of [...ports]) {
    try {
      port.postMessage(msg);
    } catch {
      removeContentPort(tabId, port);
    }
  }
}

export function broadcastToAllTabs(msg: SwToContentMessage): void {
  const deliveredTabIds = new Set<number>();
  for (const [tabId] of swState.contentPorts) {
    sendToTab(tabId, msg);
    deliveredTabIds.add(tabId);
  }
  if (
    typeof chrome !== 'undefined' &&
    chrome.tabs?.query &&
    chrome.tabs?.sendMessage
  ) {
    void chrome.tabs
      .query({ url: 'https://www.youtube.com/*' })
      .then((tabs) => {
        for (const tab of tabs) {
          if (typeof tab.id !== 'number' || deliveredTabIds.has(tab.id)) continue;
          try {
            void Promise.resolve(
              chrome.tabs.sendMessage(tab.id, {
                type: 'YTAI_SW_BROADCAST',
                message: msg,
              })
            ).catch(() => {});
          } catch {
            // Tab may not have content script loaded or may be discarded
          }
        }
      })
      .catch(() => {});
  }
}

export function classifyRouteFromPathname(pathname: string): PageStats['route'] {
  const clean = (pathname || '/').trim();
  if (clean.startsWith('/watch')) return 'watch';
  if (clean.startsWith('/shorts')) return 'shorts';
  if (
    clean === '/' ||
    clean === '' ||
    clean.startsWith('/results') ||
    clean.startsWith('/feed') ||
    clean.startsWith('/@') ||
    clean.startsWith('/channel/') ||
    clean.startsWith('/c/') ||
    clean.startsWith('/user/') ||
    clean.startsWith('/gaming') ||
    clean.startsWith('/playlist')
  ) {
    return 'feed';
  }
  return 'other';
}

export function buildTabStatsSnapshot(tabId: number, tabUrl?: string): PageStats | null {
  const swAvgMs = (() => {
    const swStat = swState.tabPageStats.get(tabId);
    return swStat && swStat.inferences > 0
      ? Math.round(swStat.inferenceMsTotal / swStat.inferences)
      : 0;
  })();

  const reported = swState.tabReportedPageStats.get(tabId);
  if (
    reported &&
    (!swState.currentRuleSetHash ||
      !reported.ruleSetHash ||
      reported.ruleSetHash === swState.currentRuleSetHash)
  ) {
    return {
      ...reported,
      avgInferenceMs: reported.avgInferenceMs > 0 ? reported.avgInferenceMs : swAvgMs,
    };
  }

  if (!hasLiveContentPort(tabId)) return null;
  const stats = getOrCreateTabStats(tabId);
  let pathname = '/';
  if (tabUrl) {
    try {
      pathname = new URL(tabUrl).pathname;
    } catch {
      pathname = '/';
    }
  }
  let highlightedOnlyCount = 0;
  for (const id of stats.highlightedIds) {
    if (!stats.blockedIds.has(id)) highlightedOnlyCount++;
  }
  return {
    route: classifyRouteFromPathname(pathname),
    pageType: classifyYouTubePageType(pathname),
    videosScanned: stats.scannedIds.size,
    videosBlocked: stats.blockedIds.size,
    videosHighlighted: highlightedOnlyCount,
    avgInferenceMs: swAvgMs,
    ruleSetHash: swState.currentRuleSetHash,
  };
}
