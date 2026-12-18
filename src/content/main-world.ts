import {
  MAIN_WORLD_CHANNEL,
  type MainWorldRequestPayload,
} from '../shared/messages';
import {
  getCurrentWatchVideoId,
  MAIN_WORLD_YTAI_OWN_ROLES_SELECTOR,
  mainWorldState,
  postToIsolated,
  SHORTS_RENDERER_SELECTOR,
} from './main-world/bridge-channel';
import {
  extractVideoIdFromTimedtextUrl,
  handleTimedtextBody,
  resolveCaptionsForVideo,
} from './main-world/captions-bridge';
import {
  ingestCardMusicData,
  openNativeCardMenu,
  scheduleCardMusicSync,
  syncCardMusicAttributes,
} from './main-world/card-interaction-bridge';
import {
  inspectNextData,
  inspectPlayerResponse,
  inspectReelItemWatchResponse,
  inspectReelWatchSequenceResponse,
  inspectYouTubeNavigationEvent,
} from './main-world/shorts-data-bridge';
import {
  controlShortsPlayer,
  probeGlobalPlayer,
  replayCachedBridgeStateToIsolated,
  scheduleShortsReelSync,
  shortsFeedNavigator,
  syncShortsReelAttributes,
} from './main-world/shorts-polymer-bridge';
import {
  findNativeMenuButtonInCard,
  notifyYouTubeFeedbackRequest,
  watchNativeMenuDismissal,
} from './native-menu-anchor';

let bridgeActivated = false;

function activateMainWorldBridge(): void {
  if (bridgeActivated) return;
  bridgeActivated = true;
  mainWorldState.bridgeActivated = true;

  // 1. Observe fetch('/youtubei/v1/player', '/youtubei/v1/next', '/api/timedtext') non-invasively
  mainWorldState.originalFetch = window.fetch.bind(window);
  window.fetch = async function ytaiFetch(...args: Parameters<typeof fetch>): Promise<Response> {
    let reqUrl = '';
    try {
      reqUrl =
        typeof args[0] === 'string'
          ? args[0]
          : args[0] instanceof Request
            ? args[0].url
            : String(args[0]);
      if (reqUrl.includes('/youtubei/v1/feedback')) {
        notifyYouTubeFeedbackRequest();
      }
    } catch {
      // Never interfere with YouTube's own requests
    }
    const response = await mainWorldState.originalFetch(...args);
    try {
      if (reqUrl.includes('/youtubei/v1/feedback')) {
        void response
          .clone()
          .json()
          .then((json) => notifyYouTubeFeedbackRequest(json))
          .catch(() => {});
      } else if (reqUrl.includes('/youtubei/v1/player')) {
        void response
          .clone()
          .json()
          .then((json) => inspectPlayerResponse(json))
          .catch(() => {});
      } else if (reqUrl.includes('/youtubei/v1/reel/reel_item_watch')) {
        void response
          .clone()
          .json()
          .then((json) => inspectReelItemWatchResponse(json))
          .catch(() => {});
      } else if (reqUrl.includes('/youtubei/v1/reel/reel_watch_sequence')) {
        void response
          .clone()
          .json()
          .then((json) => inspectReelWatchSequenceResponse(json))
          .catch(() => {});
      } else if (reqUrl.includes('/youtubei/v1/next')) {
        void response
          .clone()
          .json()
          .then((json) => {
            inspectNextData(json);
            const curId = getCurrentWatchVideoId();
            if (
              curId &&
              !mainWorldState.payloadByVideoId.has(curId) &&
              !mainWorldState.cuesByVideoId.has(curId)
            ) {
              void resolveCaptionsForVideo(curId);
            }
          })
          .catch(() => {});
      } else if (reqUrl.includes('/youtubei/v1/search') || reqUrl.includes('/youtubei/v1/browse')) {
        void response
          .clone()
          .json()
          .then((json) => {
            ingestCardMusicData(json);
            if (window.location.pathname.startsWith('/shorts')) {
              inspectReelWatchSequenceResponse(json);
            }
          })
          .catch(() => {});
      } else if (reqUrl.includes('/api/timedtext')) {
        const videoId = extractVideoIdFromTimedtextUrl(reqUrl);
        void response
          .clone()
          .text()
          .then((text) => handleTimedtextBody(videoId, text))
          .catch(() => {});
      }
    } catch {
      // Never interfere with YouTube's own requests
    }
    return response;
  };

  // 2. Observe XMLHttpRequest('/youtubei/v1/player', '/youtubei/v1/next', '/api/timedtext')
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function ytaiOpen(
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ) {
    (this as XMLHttpRequest & { __ytaiUrl?: string }).__ytaiUrl = String(url);
    return (origOpen as (...a: unknown[]) => unknown).apply(this, [method, url, ...rest]);
  };

  XMLHttpRequest.prototype.send = function ytaiSend(body?: Document | XMLHttpRequestBodyInit | null) {
    const url = (this as XMLHttpRequest & { __ytaiUrl?: string }).__ytaiUrl ?? '';
    if (url.includes('/youtubei/v1/feedback')) {
      try {
        notifyYouTubeFeedbackRequest();
      } catch {
        // Ignore
      }
    }
    if (
      url.includes('/youtubei/v1/player') ||
      url.includes('/youtubei/v1/reel/reel_item_watch') ||
      url.includes('/youtubei/v1/reel/reel_watch_sequence') ||
      url.includes('/youtubei/v1/next') ||
      url.includes('/youtubei/v1/search') ||
      url.includes('/youtubei/v1/browse') ||
      url.includes('/youtubei/v1/feedback') ||
      url.includes('/api/timedtext')
    ) {
      this.addEventListener('load', () => {
        try {
          if (url.includes('/api/timedtext')) {
            if (
              (this.responseType === '' || this.responseType === 'text') &&
              typeof this.responseText === 'string' &&
              this.responseText
            ) {
              handleTimedtextBody(extractVideoIdFromTimedtextUrl(url), this.responseText);
            }
            return;
          }
          let parsed: unknown = null;
          if (this.responseType === 'json') {
            if (this.response && typeof this.response === 'object') {
              parsed = this.response;
            }
          } else if (
            (this.responseType === '' || this.responseType === 'text') &&
            typeof this.responseText === 'string' &&
            this.responseText.startsWith('{')
          ) {
            parsed = JSON.parse(this.responseText);
          }
          if (!parsed || typeof parsed !== 'object') return;
          if (url.includes('/youtubei/v1/feedback')) {
            notifyYouTubeFeedbackRequest(parsed);
          } else if (url.includes('/youtubei/v1/reel/reel_item_watch')) {
            inspectReelItemWatchResponse(parsed);
          } else if (url.includes('/youtubei/v1/reel/reel_watch_sequence')) {
            inspectReelWatchSequenceResponse(parsed);
          } else if (url.includes('/youtubei/v1/player')) {
            inspectPlayerResponse(parsed);
          } else if (url.includes('/youtubei/v1/next')) {
            inspectNextData(parsed);
          } else if (url.includes('/youtubei/v1/search') || url.includes('/youtubei/v1/browse')) {
            ingestCardMusicData(parsed);
            if (window.location.pathname.startsWith('/shorts')) {
              inspectReelWatchSequenceResponse(parsed);
            }
          }
        } catch {
          // Ignore parse errors
        }
      });
    }
    return origSend.call(this, body as Parameters<typeof origSend>[0]);
  };

  // 4. Probe initial globals, sync Shorts Polymer reel IDs, and handle SPA navigation events
  const onDomContentLoaded = () => {
    probeGlobalPlayer();
    syncShortsReelAttributes();
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', onDomContentLoaded, { once: true });
  }
  window.addEventListener('yt-navigate-start', (event) => {
    mainWorldState.hasSpaNavigated = true;
    const detail = (
      event as CustomEvent<{
        url?: string;
        endpoint?: { commandMetadata?: { webCommandMetadata?: { url?: string } } };
      }>
    ).detail;
    const nextUrl =
      detail?.url ?? detail?.endpoint?.commandMetadata?.webCommandMetadata?.url ?? '';
    if (nextUrl && !nextUrl.startsWith('/shorts')) {
      mainWorldState.cachedShortsSequenceBatches.length = 0;
      mainWorldState.lastPostedSequenceSig = '';
      shortsFeedNavigator.stop(false);
    }
    scheduleCardMusicSync();
  });
  window.addEventListener('popstate', () => {
    syncCardMusicAttributes();
    setTimeout(() => {
      syncCardMusicAttributes();
    }, 150);
  });

  window.addEventListener('yt-navigate-finish', (event) => {
    if (!window.location.pathname.startsWith('/shorts')) {
      mainWorldState.cachedShortsSequenceBatches.length = 0;
      mainWorldState.lastPostedSequenceSig = '';
    } else {
      inspectYouTubeNavigationEvent(event);
    }
    probeGlobalPlayer();
    syncShortsReelAttributes();
    syncCardMusicAttributes();
    setTimeout(() => {
      probeGlobalPlayer();
      syncShortsReelAttributes();
      syncCardMusicAttributes();
    }, 600);
  });
  window.addEventListener('yt-page-data-updated', (event) => {
    inspectYouTubeNavigationEvent(event);
    probeGlobalPlayer();
    syncShortsReelAttributes();
    syncCardMusicAttributes();
  });

  if (typeof MutationObserver !== 'undefined') {
    const SHORTS_MOUNT_MUTATION_SELECTOR =
      '#shorts-container, ytd-shorts, ytd-reel-video-renderer, ytd-reel-video-renderer-cow, ytd-reel-video-ad-renderer';
    const MAX_SYNC_SHORTS_ATTR_PER_FRAME = 3;
    let shortsAttrBurstCount = 0;
    let shortsAttrTrailingPending = false;
    let shortsAttrFlushId: number | null = null;

    const triggerShortsReelSync = (): void => {
      if (shortsAttrBurstCount < MAX_SYNC_SHORTS_ATTR_PER_FRAME) {
        shortsAttrBurstCount++;
        syncShortsReelAttributes();
      } else {
        shortsAttrTrailingPending = true;
      }
      if (shortsAttrFlushId === null) {
        const flush = () => {
          shortsAttrFlushId = null;
          shortsAttrBurstCount = 0;
          const hadTrailing = shortsAttrTrailingPending;
          shortsAttrTrailingPending = false;
          if (hadTrailing && window.location.pathname.startsWith('/shorts')) {
            syncShortsReelAttributes();
          }
        };
        if (typeof window.requestAnimationFrame === 'function') {
          shortsAttrFlushId = window.requestAnimationFrame(flush);
        } else {
          shortsAttrFlushId = window.setTimeout(flush, 16);
        }
      }
    };

    const shortsAttrObserver = new MutationObserver((mutations) => {
      if (window.location.pathname.startsWith('/shorts')) {
        const hasRelevantMutation = mutations.some((m) => {
          const targetEl = m.target instanceof Element ? m.target : m.target.parentElement;
          if (!targetEl) return false;
          if (targetEl.closest(MAIN_WORLD_YTAI_OWN_ROLES_SELECTOR)) {
            return false;
          }
          if (m.type === 'childList') {
            const touched = [...m.addedNodes, ...m.removedNodes];
            if (
              touched.length > 0 &&
              touched.every(
                (n) =>
                  n instanceof Element &&
                  (n.matches(MAIN_WORLD_YTAI_OWN_ROLES_SELECTOR) ||
                    Boolean(n.closest(MAIN_WORLD_YTAI_OWN_ROLES_SELECTOR)))
              )
            ) {
              return false;
            }
            if (targetEl.closest('#shorts-player')) {
              return false;
            }
            if (!targetEl.closest('#shorts-container, ytd-shorts')) {
              return touched.some(
                (n) =>
                  n instanceof Element &&
                  (n.matches(SHORTS_MOUNT_MUTATION_SELECTOR) ||
                    Boolean(n.querySelector(SHORTS_MOUNT_MUTATION_SELECTOR)))
              );
            }
            return true;
          }
          if (m.type === 'attributes') {
            if (targetEl.closest('#shorts-player')) return false;
            if (m.attributeName === 'hidden') {
              return Boolean(
                targetEl.id === 'ads-overlay' ||
                  targetEl.closest(
                    '#ads-overlay, #reel-overlay-container, .reel-video-in-sequence-new, .reel-video-in-sequence, ytd-reel-video-renderer, ytd-reel-video-renderer-cow, ytd-reel-video-ad-renderer, ytd-ad-slot-renderer'
                  )
              );
            }
            if (m.attributeName === 'href') {
              return Boolean(targetEl.closest('#shorts-container, ytd-shorts'));
            }
            return Boolean(
              targetEl.closest('#shorts-container, ytd-shorts') ||
                targetEl.matches(SHORTS_RENDERER_SELECTOR)
            );
          }
          return true;
        });
        if (!hasRelevantMutation) return;
        triggerShortsReelSync();
      } else {
        scheduleCardMusicSync();
      }
    });
    const startShortsObserver = () => {
      const root = document.body || document.documentElement;
      if (!root) return;
      shortsAttrObserver.observe(root, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['is-active', 'is-ad', 'hidden', 'href'],
      });
    };
    if (document.body) {
      startShortsObserver();
    } else {
      document.addEventListener('DOMContentLoaded', startShortsObserver, { once: true });
    }
  }

  if (typeof document !== 'undefined') {
    document.addEventListener(
      'click',
      (event: Event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        const nativeHost = target.closest<HTMLElement>('.ytai-shelf-native-host');
        if (!nativeHost) return;
        const slotEl = nativeHost.closest<HTMLElement>('.ytai-shelf-card--native');
        const videoId = slotEl?.getAttribute('data-ytai-video-id');
        if (!slotEl || !videoId) return;
        const sourceCard =
          nativeHost.firstElementChild instanceof HTMLElement
            ? nativeHost.firstElementChild
            : null;
        if (!sourceCard) return;
        const menuBtn = findNativeMenuButtonInCard(sourceCard);
        if (!menuBtn || (target !== menuBtn && !menuBtn.contains(target))) return;

        watchNativeMenuDismissal(sourceCard, {
          cardMeta: {
            videoId,
            channelName: slotEl.getAttribute('data-ytai-channel-name') || undefined,
            channelUrl: slotEl.getAttribute('data-ytai-channel-url') || undefined,
          },
          onDismissed: (dismissEvent) => {
            postToIsolated({
              channel: MAIN_WORLD_CHANNEL,
              type: 'CARD_DISMISSED',
              videoId: dismissEvent.videoId,
              scope: dismissEvent.scope,
              channelName: dismissEvent.channelName,
              channelUrl: dismissEvent.channelUrl,
            });
          },
        });
      },
      { capture: true }
    );
    document.addEventListener(
      'scroll',
      () => {
        if (window.location.pathname.startsWith('/shorts')) {
          scheduleShortsReelSync();
        } else {
          scheduleCardMusicSync();
        }
      },
      { capture: true, passive: true }
    );
  }

  probeGlobalPlayer();
  syncShortsReelAttributes();
  syncCardMusicAttributes();
  setTimeout(() => {
    probeGlobalPlayer();
    syncShortsReelAttributes();
    syncCardMusicAttributes();
  }, 1000);
}

// 3. Wait passively until Isolated script verifies user consent before touching YouTube pages
window.addEventListener('message', (event: MessageEvent) => {
  if (event.source !== window || event.origin !== window.location.origin) return;
  const data = event.data as Partial<MainWorldRequestPayload> | null;
  if (!data || data.channel !== MAIN_WORLD_CHANNEL) return;
  if (data.type === 'BRIDGE_ACTIVATE') {
    activateMainWorldBridge();
    return;
  }
  if (data.type === 'BRIDGE_READY') {
    activateMainWorldBridge();
    replayCachedBridgeStateToIsolated();
    return;
  }
  if (!bridgeActivated) return;
  if (data.type === 'REQUEST_WATCH_CAPTIONS' && data.videoId) {
    void resolveCaptionsForVideo(data.videoId);
  } else if (data.type === 'SHORTS_PLAYER_CONTROL' && (data.action === 'pause' || data.action === 'play')) {
    controlShortsPlayer(data.action);
  } else if (data.type === 'SHORTS_NAVIGATE_TO_VIDEO' && data.videoId) {
    shortsFeedNavigator.navigateTo(data.videoId, data.direction === 'prev' ? 'prev' : 'next', {
      expectedHops: typeof data.expectedHops === 'number' ? data.expectedHops : undefined,
      beyondTargetIds: Array.isArray(data.beyondTargetIds) ? data.beyondTargetIds : undefined,
    });
  } else if (data.type === 'OPEN_NATIVE_CARD_MENU' && data.requestId) {
    openNativeCardMenu(data.requestId, {
      videoId: data.videoId,
      channelName: data.channelName,
      channelUrl: data.channelUrl,
    });
  }
});
