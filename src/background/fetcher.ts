import type { CaptionTrackInfo } from '../shared/types';

const MAX_THUMBNAIL_CACHE = 150;
const thumbnailCache = new Map<string, string>();

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

/**
 * Fetches a YouTube thumbnail via extension host_permissions (CORS-safe)
 * and returns a base64 data URL.
 */
export async function fetchThumbnailAsBase64(url: string): Promise<string | undefined> {
  if (!url) return undefined;
  const cached = thumbnailCache.get(url);
  if (cached) return cached;

  try {
    const res = await fetch(url, { credentials: 'omit' });
    if (!res.ok) return undefined;
    const contentType = res.headers.get('content-type') || 'image/jpeg';
    const buf = await res.arrayBuffer();
    if (buf.byteLength === 0 || buf.byteLength > 2 * 1024 * 1024) return undefined;
    const dataUrl = `data:${contentType};base64,${arrayBufferToBase64(buf)}`;

    if (thumbnailCache.size >= MAX_THUMBNAIL_CACHE) {
      const oldestKey = thumbnailCache.keys().next().value;
      if (oldestKey) thumbnailCache.delete(oldestKey);
    }
    thumbnailCache.set(url, dataUrl);
    return dataUrl;
  } catch {
    return undefined;
  }
}

export interface FetchedCaptions {
  rawPayload: string;
  format: 'json3' | 'xml';
  languageCode: string;
}

/**
 * Fetches YouTube timedtext captions reusing the exact signed baseUrl
 * intercepted from MAIN world (preserving `pot` and signature tokens).
 */
export async function fetchCaptionsPayload(
  tracks: CaptionTrackInfo[]
): Promise<FetchedCaptions | null> {
  if (!tracks || tracks.length === 0) return null;

  // Prefer human-authored tracks over ASR when available
  const sorted = [...tracks].sort((a, b) => {
    const aAsr = a.kind === 'asr' ? 1 : 0;
    const bAsr = b.kind === 'asr' ? 1 : 0;
    return aAsr - bAsr;
  });

  for (const track of sorted.slice(0, 3)) {
    if (!track.baseUrl) continue;
    // Try json3 first (unless fmt is already pinned in the signed URL)
    const hasFmt = /[?&]fmt=/.test(track.baseUrl);
    const json3Url = hasFmt ? track.baseUrl : `${track.baseUrl}&fmt=json3`;

    try {
      const res = await fetch(json3Url, { credentials: 'include' });
      if (res.ok) {
        const text = await res.text();
        if (text.trim().startsWith('{')) {
          return { rawPayload: text, format: 'json3', languageCode: track.languageCode };
        }
        if (text.trim().startsWith('<')) {
          return { rawPayload: text, format: 'xml', languageCode: track.languageCode };
        }
      }
    } catch {
      // Fallback to raw untouched signed URL
    }

    if (!hasFmt) {
      try {
        const res = await fetch(track.baseUrl, { credentials: 'include' });
        if (res.ok) {
          const text = await res.text();
          if (text.trim().length > 0) {
            return {
              rawPayload: text,
              format: text.trim().startsWith('{') ? 'json3' : 'xml',
              languageCode: track.languageCode,
            };
          }
        }
      } catch {
        // Try next track
      }
    }
  }

  return null;
}
