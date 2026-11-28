import {
  MAIN_WORLD_CHANNEL,
  type MainWorldBridgePayload,
  type MainWorldRequestPayload,
} from '../shared/messages';
import type { CaptionCue, CaptionTrackInfo } from '../shared/types';

interface RawCaptionTrack {
  baseUrl?: string;
  languageCode?: string;
  kind?: string;
  name?: {
    simpleText?: string;
    runs?: Array<{ text?: string }>;
  };
}

interface RawPlayerResponse {
  videoDetails?: {
    videoId?: string;
  };
  captions?: {
    playerCaptionsTracklistRenderer?: {
      captionTracks?: RawCaptionTrack[];
    };
  };
}

const tracksByVideoId = new Map<string, CaptionTrackInfo[]>();
const payloadByVideoId = new Map<string, { rawPayload: string; format: 'json3' | 'xml' }>();
const cuesByVideoId = new Map<string, CaptionCue[]>();
const transcriptParamsByVideoId = new Map<string, string>();
const inFlightFetchByVideoId = new Set<string>();

function postToIsolated(payload: MainWorldBridgePayload): void {
  window.postMessage(payload, window.location.origin);
}

function getCurrentWatchVideoId(): string | null {
  try {
    const url = new URL(window.location.href);
    const v = url.searchParams.get('v');
    if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
  } catch {
    // Ignore
  }
  return null;
}

function normalizeTracks(rawTracks: RawCaptionTrack[]): CaptionTrackInfo[] {
  const out: CaptionTrackInfo[] = [];
  for (const t of rawTracks) {
    if (!t.baseUrl) continue;
    const name =
      t.name?.simpleText ??
      t.name?.runs?.map((r) => r.text ?? '').join('') ??
      t.languageCode ??
      'unknown';
    out.push({
      baseUrl: t.baseUrl,
      languageCode: t.languageCode ?? 'und',
      name,
      kind: t.kind,
    });
  }
  return out;
}

function extractVideoIdFromTimedtextUrl(urlStr: string): string | null {
  try {
    const url = new URL(urlStr, window.location.origin);
    const v = url.searchParams.get('v');
    if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
  } catch {
    // Ignore
  }
  return getCurrentWatchVideoId();
}

function handleTimedtextBody(videoId: string | null, rawBody: string): void {
  if (!videoId) return;
  const trimmed = rawBody.trim();
  if (!trimmed) return;

  let format: 'json3' | 'xml' | null = null;
  if (trimmed.startsWith('{')) format = 'json3';
  else if (trimmed.startsWith('<')) format = 'xml';
  if (!format) return;

  payloadByVideoId.set(videoId, { rawPayload: trimmed, format });
  postToIsolated({
    channel: MAIN_WORLD_CHANNEL,
    type: 'CAPTION_PAYLOAD',
    videoId,
    rawPayload: trimmed,
    format,
  });
}

function findTranscriptParamsDeep(node: unknown, depth = 0): string | null {
  if (!node || typeof node !== 'object' || depth > 14) return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findTranscriptParamsDeep(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  const obj = node as Record<string, unknown>;
  const endpoint = obj.getTranscriptEndpoint as { params?: unknown } | undefined;
  if (endpoint && typeof endpoint.params === 'string' && endpoint.params.length > 0) {
    return endpoint.params;
  }
  for (const key of Object.keys(obj)) {
    const val = obj[key];
    if (val && typeof val === 'object') {
      const found = findTranscriptParamsDeep(val, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function extractCuesFromTranscriptResponse(json: unknown): CaptionCue[] {
  const cues: CaptionCue[] = [];
  const walk = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 16) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    const obj = node as Record<string, unknown>;
    const seg = obj.transcriptSegmentRenderer as
      | {
          startMs?: string | number;
          endMs?: string | number;
          snippet?: { simpleText?: string; runs?: Array<{ text?: string }> };
        }
      | undefined;
    if (seg) {
      const startMs = Number(seg.startMs);
      const endMs = Number(seg.endMs);
      const text = (
        seg.snippet?.simpleText ??
        seg.snippet?.runs?.map((r) => r.text ?? '').join('') ??
        ''
      )
        .replace(/\s+/g, ' ')
        .trim();
      if (Number.isFinite(startMs) && text) {
        const startSec = startMs / 1000;
        const endSec =
          Number.isFinite(endMs) && endMs > startMs ? endMs / 1000 : startSec + 3.5;
        cues.push({ startSec, endSec, text });
      }
      return;
    }
    for (const key of Object.keys(obj)) {
      const val = obj[key];
      if (val && typeof val === 'object') walk(val, depth + 1);
    }
  };
  walk(json, 0);
  return cues;
}

function inspectNextData(data: unknown, explicitVideoId?: string | null): void {
  if (!data || typeof data !== 'object') return;
  const videoId =
    explicitVideoId ??
    (data as { currentVideoEndpoint?: { watchEndpoint?: { videoId?: string } } })
      .currentVideoEndpoint?.watchEndpoint?.videoId ??
    getCurrentWatchVideoId();
  if (!videoId) return;

  const params = findTranscriptParamsDeep(data);
  if (params) {
    transcriptParamsByVideoId.set(videoId, params);
  }
}

async function fetchTranscriptViaInnertube(videoId: string): Promise<CaptionCue[] | null> {
  const params = transcriptParamsByVideoId.get(videoId);
  if (!params) return null;

  const ytcfg = (
    window as unknown as {
      ytcfg?: { get?: (key: string) => unknown };
    }
  ).ytcfg;
  const apiKey = ytcfg?.get?.('INNERTUBE_API_KEY');
  const context = ytcfg?.get?.('INNERTUBE_CONTEXT');
  if (typeof apiKey !== 'string' || !context) return null;

  try {
    const res = await originalFetch(
      `https://www.youtube.com/youtubei/v1/get_transcript?key=${encodeURIComponent(apiKey)}&prettyPrint=false`,
      {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ context, params }),
      }
    );
    if (!res.ok) return null;
    const json = await res.json();
    const cues = extractCuesFromTranscriptResponse(json);
    if (cues.length > 0) {
      cuesByVideoId.set(videoId, cues);
      postToIsolated({
        channel: MAIN_WORLD_CHANNEL,
        type: 'CAPTION_CUES',
        videoId,
        cues,
      });
      return cues;
    }
  } catch {
    // Ignore transcript API errors
  }
  return null;
}

async function fetchTimedtextInPage(
  videoId: string,
  tracks: CaptionTrackInfo[]
): Promise<boolean> {
  const sorted = [...tracks].sort((a, b) => (a.kind === 'asr' ? 1 : 0) - (b.kind === 'asr' ? 1 : 0));
  for (const track of sorted.slice(0, 3)) {
    if (!track.baseUrl) continue;
    const hasFmt = /[?&]fmt=/.test(track.baseUrl);
    const candidates = hasFmt
      ? [track.baseUrl]
      : [`${track.baseUrl}&fmt=json3`, track.baseUrl];

    for (const url of candidates) {
      try {
        const res = await originalFetch(url, { credentials: 'include' });
        if (!res.ok) continue;
        const text = (await res.text()).trim();
        if (text.startsWith('{') || text.startsWith('<')) {
          handleTimedtextBody(videoId, text);
          return true;
        }
      } catch {
        // Try next candidate
      }
    }
  }
  return false;
}

async function resolveCaptionsForVideo(videoId: string): Promise<void> {
  // 1. Replay already-captured payload or cues immediately
  const cachedPayload = payloadByVideoId.get(videoId);
  if (cachedPayload) {
    postToIsolated({
      channel: MAIN_WORLD_CHANNEL,
      type: 'CAPTION_PAYLOAD',
      videoId,
      rawPayload: cachedPayload.rawPayload,
      format: cachedPayload.format,
    });
    return;
  }
  const cachedCues = cuesByVideoId.get(videoId);
  if (cachedCues && cachedCues.length > 0) {
    postToIsolated({
      channel: MAIN_WORLD_CHANNEL,
      type: 'CAPTION_CUES',
      videoId,
      cues: cachedCues,
    });
    return;
  }

  if (inFlightFetchByVideoId.has(videoId)) return;
  inFlightFetchByVideoId.add(videoId);

  try {
    probeGlobalPlayer();
    const tracks = tracksByVideoId.get(videoId);

    // 2. Try in-page timedtext fetch (same origin + cookies)
    if (tracks && tracks.length > 0) {
      const ok = await fetchTimedtextInPage(videoId, tracks);
      if (ok) return;
    }

    // 3. Fallback: YouTube Innertube get_transcript (works even when timedtext requires `pot` & CC is off!)
    const cues = await fetchTranscriptViaInnertube(videoId);
    if (cues && cues.length > 0) return;

    // 4. Emit raw tracks as final fallback for service worker fetcher
    if (tracks && tracks.length > 0) {
      postToIsolated({
        channel: MAIN_WORLD_CHANNEL,
        type: 'CAPTION_TRACKS',
        videoId,
        tracks,
      });
    }
  } finally {
    inFlightFetchByVideoId.delete(videoId);
  }
}

function inspectPlayerResponse(resp: unknown): void {
  if (!resp || typeof resp !== 'object') return;
  const pr = resp as RawPlayerResponse;
  const videoId = pr.videoDetails?.videoId;
  const rawTracks = pr.captions?.playerCaptionsTracklistRenderer?.captionTracks;
  if (!videoId || !Array.isArray(rawTracks) || rawTracks.length === 0) return;

  const tracks = normalizeTracks(rawTracks);
  if (tracks.length === 0) return;

  tracksByVideoId.set(videoId, tracks);
  postToIsolated({
    channel: MAIN_WORLD_CHANNEL,
    type: 'CAPTION_TRACKS',
    videoId,
    tracks,
  });

  if (videoId === getCurrentWatchVideoId()) {
    void resolveCaptionsForVideo(videoId);
  }
}

function probeGlobalPlayer(): void {
  const win = window as unknown as {
    ytInitialPlayerResponse?: unknown;
    ytInitialData?: unknown;
    ytplayer?: { config?: { args?: { raw_player_response?: unknown } } };
  };
  if (win.ytInitialData) {
    inspectNextData(win.ytInitialData);
  }
  const watchFlexy = document.querySelector('ytd-watch-flexy') as
    | (HTMLElement & { data?: unknown; playerData?: unknown })
    | null;
  if (watchFlexy?.data) {
    inspectNextData(watchFlexy.data);
  }
  if (watchFlexy?.playerData) {
    inspectPlayerResponse(watchFlexy.playerData);
  }
  if (win.ytInitialPlayerResponse) {
    inspectPlayerResponse(win.ytInitialPlayerResponse);
  }
  if (win.ytplayer?.config?.args?.raw_player_response) {
    inspectPlayerResponse(win.ytplayer.config.args.raw_player_response);
  }
  const moviePlayer = document.getElementById('movie_player') as
    | (HTMLElement & { getPlayerResponse?: () => unknown })
    | null;
  if (moviePlayer && typeof moviePlayer.getPlayerResponse === 'function') {
    try {
      inspectPlayerResponse(moviePlayer.getPlayerResponse());
    } catch {
      // Player not initialized yet
    }
  }
}

// 1. Observe fetch('/youtubei/v1/player', '/youtubei/v1/next', '/api/timedtext') non-invasively
const originalFetch = window.fetch.bind(window);
window.fetch = async function ytaiFetch(...args: Parameters<typeof fetch>): Promise<Response> {
  const response = await originalFetch(...args);
  try {
    const reqUrl =
      typeof args[0] === 'string'
        ? args[0]
        : args[0] instanceof Request
          ? args[0].url
          : String(args[0]);

    if (reqUrl.includes('/youtubei/v1/player')) {
      void response
        .clone()
        .json()
        .then((json) => inspectPlayerResponse(json))
        .catch(() => {});
    } else if (reqUrl.includes('/youtubei/v1/next')) {
      void response
        .clone()
        .json()
        .then((json) => {
          inspectNextData(json);
          const curId = getCurrentWatchVideoId();
          if (curId && !payloadByVideoId.has(curId) && !cuesByVideoId.has(curId)) {
            void resolveCaptionsForVideo(curId);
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
  if (
    url.includes('/youtubei/v1/player') ||
    url.includes('/youtubei/v1/next') ||
    url.includes('/api/timedtext')
  ) {
    this.addEventListener('load', () => {
      try {
        if (typeof this.responseText !== 'string' || !this.responseText) return;
        if (url.includes('/api/timedtext')) {
          handleTimedtextBody(extractVideoIdFromTimedtextUrl(url), this.responseText);
        } else if (url.includes('/youtubei/v1/player') && this.responseText.startsWith('{')) {
          inspectPlayerResponse(JSON.parse(this.responseText));
        } else if (url.includes('/youtubei/v1/next') && this.responseText.startsWith('{')) {
          inspectNextData(JSON.parse(this.responseText));
        }
      } catch {
        // Ignore parse errors
      }
    });
  }
  return origSend.call(this, body as Parameters<typeof origSend>[0]);
};

// 3. Respond to on-demand caption requests from Isolated content script (e.g. when user adds a rule mid-video!)
window.addEventListener('message', (event: MessageEvent) => {
  if (event.source !== window || event.origin !== window.location.origin) return;
  const data = event.data as Partial<MainWorldRequestPayload> | null;
  if (!data || data.channel !== MAIN_WORLD_CHANNEL) return;
  if (data.type === 'REQUEST_WATCH_CAPTIONS' && data.videoId) {
    void resolveCaptionsForVideo(data.videoId);
  }
});

// 4. Probe initial globals and SPA navigation events
document.addEventListener('DOMContentLoaded', probeGlobalPlayer);
window.addEventListener('yt-navigate-finish', () => {
  probeGlobalPlayer();
  setTimeout(probeGlobalPlayer, 600);
});
window.addEventListener('yt-page-data-updated', probeGlobalPlayer);
probeGlobalPlayer();
setTimeout(probeGlobalPlayer, 1000);
