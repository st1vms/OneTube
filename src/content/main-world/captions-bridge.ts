import { MAIN_WORLD_CHANNEL } from '../../shared/messages';
import type { CaptionCue, CaptionTrackInfo } from '../../shared/types';
import {
  getCurrentWatchVideoId,
  mainWorldState,
  MAX_CACHED_WATCH_CAPTIONS,
  postToIsolated,
  setBoundedMainWorldEntry,
  type RawCaptionTrack,
} from './bridge-channel';

export function normalizeTracks(rawTracks: RawCaptionTrack[]): CaptionTrackInfo[] {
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

export function extractVideoIdFromTimedtextUrl(urlStr: string): string | null {
  try {
    const url = new URL(urlStr, window.location.origin);
    const v = url.searchParams.get('v');
    if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
  } catch {
    // Ignore
  }
  return getCurrentWatchVideoId();
}

export function handleTimedtextBody(videoId: string | null, rawBody: string): void {
  if (!videoId) return;
  const trimmed = rawBody.trim();
  if (!trimmed) return;

  let format: 'json3' | 'xml' | null = null;
  if (trimmed.startsWith('{')) format = 'json3';
  else if (trimmed.startsWith('<')) format = 'xml';
  if (!format) return;

  setBoundedMainWorldEntry(
    mainWorldState.payloadByVideoId,
    videoId,
    { rawPayload: trimmed, format },
    MAX_CACHED_WATCH_CAPTIONS
  );
  postToIsolated({
    channel: MAIN_WORLD_CHANNEL,
    type: 'CAPTION_PAYLOAD',
    videoId,
    rawPayload: trimmed,
    format,
  });
}

export function findTranscriptParamsDeep(node: unknown, depth = 0): string | null {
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

export function extractCuesFromTranscriptResponse(json: unknown): CaptionCue[] {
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

export function extractWatchNextBasicMeta(initialData: unknown): {
  title: string;
  channelName: string;
  description: string;
} {
  let title = '';
  let channelName = '';
  let description = '';

  const readText = (node: unknown): string => {
    if (!node || typeof node !== 'object') return '';
    const obj = node as {
      simpleText?: unknown;
      content?: unknown;
      runs?: Array<{ text?: unknown }>;
    };
    if (typeof obj.simpleText === 'string' && obj.simpleText.trim()) return obj.simpleText.trim();
    if (typeof obj.content === 'string' && obj.content.trim()) return obj.content.trim();
    if (Array.isArray(obj.runs)) {
      return obj.runs
        .map((r) => (typeof r?.text === 'string' ? r.text : ''))
        .join('')
        .trim();
    }
    return '';
  };

  const walk = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 14) return;
    if (title && channelName && description) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (!title && obj.videoPrimaryInfoRenderer && typeof obj.videoPrimaryInfoRenderer === 'object') {
      title = readText((obj.videoPrimaryInfoRenderer as { title?: unknown }).title);
    }
    if (obj.videoSecondaryInfoRenderer && typeof obj.videoSecondaryInfoRenderer === 'object') {
      const sec = obj.videoSecondaryInfoRenderer as {
        owner?: { videoOwnerRenderer?: { title?: unknown } };
        attributedDescription?: unknown;
        description?: unknown;
      };
      if (!channelName) channelName = readText(sec.owner?.videoOwnerRenderer?.title);
      if (!description) {
        description = readText(sec.attributedDescription) || readText(sec.description);
      }
    }
    for (const key of Object.keys(obj)) {
      const val = obj[key];
      if (val && typeof val === 'object') walk(val, depth + 1);
    }
  };

  walk(initialData, 0);
  return { title, channelName, description };
}

async function fetchTranscriptViaInnertube(videoId: string): Promise<CaptionCue[] | null> {
  const params = mainWorldState.transcriptParamsByVideoId.get(videoId);
  if (!params) return null;

  const ytcfg = (
    window as unknown as {
      ytcfg?: { get?: (key: string) => unknown };
    }
  ).ytcfg;
  const apiKey = ytcfg?.get?.('INNERTUBE_API_KEY');
  const context = ytcfg?.get?.('INNERTUBE_CONTEXT');
  if (typeof apiKey !== 'string' || !context) return null;

  const endpoint = `https://www.youtube.com/youtubei/v1/get_transcript?key=${encodeURIComponent(apiKey)}&prettyPrint=false`;
  // Prefer cookieless first; only fall back to session cookies for the actively watched video.
  for (const credentials of ['omit', 'include'] as const) {
    try {
      const res = await mainWorldState.originalFetch(endpoint, {
        method: 'POST',
        credentials,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ context, params }),
      });
      if (!res.ok) continue;
      const json = await res.json();
      const cues = extractCuesFromTranscriptResponse(json);
      if (cues.length > 0) {
        setBoundedMainWorldEntry(
          mainWorldState.cuesByVideoId,
          videoId,
          cues,
          MAX_CACHED_WATCH_CAPTIONS
        );
        postToIsolated({
          channel: MAIN_WORLD_CHANNEL,
          type: 'CAPTION_CUES',
          videoId,
          cues,
        });
        return cues;
      }
    } catch {
      // Try next credentials mode
    }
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
      // Prefer cookieless first; only fall back to session cookies on active /watch if needed.
      for (const credentials of ['omit', 'include'] as const) {
        try {
          const res = await mainWorldState.originalFetch(url, { credentials });
          if (!res.ok) continue;
          const text = (await res.text()).trim();
          if (text.startsWith('{') || text.startsWith('<')) {
            handleTimedtextBody(videoId, text);
            return true;
          }
        } catch {
          // Try next credentials mode or candidate
        }
      }
    }
  }
  return false;
}

export async function resolveCaptionsForVideo(videoId: string): Promise<void> {
  // 1. Replay already-captured payload or cues immediately
  const cachedPayload = mainWorldState.payloadByVideoId.get(videoId);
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
  const cachedCues = mainWorldState.cuesByVideoId.get(videoId);
  if (cachedCues && cachedCues.length > 0) {
    postToIsolated({
      channel: MAIN_WORLD_CHANNEL,
      type: 'CAPTION_CUES',
      videoId,
      cues: cachedCues,
    });
    return;
  }

  if (mainWorldState.inFlightFetchByVideoId.has(videoId)) return;
  mainWorldState.inFlightFetchByVideoId.add(videoId);

  try {
    mainWorldState.probeGlobalPlayer();
    const tracks = mainWorldState.tracksByVideoId.get(videoId);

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
    mainWorldState.inFlightFetchByVideoId.delete(videoId);
  }
}
