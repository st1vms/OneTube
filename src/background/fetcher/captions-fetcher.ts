import { buildCardCaptionSegments, parseCaptions } from '../../offscreen/caption-parser';
import type { CaptionCue, CaptionTrackInfo } from '../../shared/types';
import { ensureYouTubeInnertubeHeaderRule } from './dnr-policy';
import {
  fetchWithTimeout,
  logFetcherDiag,
  type CardCaptionsData,
  type FetchedCaptions,
  type PreCapturedWatchCaptions,
} from './fetcher-context';
import { fetchTranscriptInnertubeFromSw } from './innertube-next';
import { youtubeRequestLimiter } from './rate-limiter';
import { parseYouTubeWatchHtml, type ParsedWatchHtml } from './watch-html-parser';

const MAX_CARD_CAPTIONS_CACHE = 300;
const CARD_CAPTIONS_CACHE_TTL_MS = 30 * 60 * 1000;
const cardCaptionsCache = new Map<string, { data: CardCaptionsData | null; fetchedAt: number }>();
const cardCaptionsInFlight = new Map<string, Promise<CardCaptionsData | null>>();
const TIMEDTEXT_CARD_COOLDOWN_MS = 90 * 1000;
let consecutiveTimedtextCardBlocks = 0;
let timedtextCardBlockedUntil = 0;

export function clearCardCaptionCachesInternalForTests(): void {
  cardCaptionsCache.clear();
  cardCaptionsInFlight.clear();
  consecutiveTimedtextCardBlocks = 0;
  timedtextCardBlockedUntil = 0;
}

export interface CaptionsFetchOutcome {
  captions: FetchedCaptions | null;
  blockedByRateLimit: boolean;
}

function getPreferredCaptionLangPrefix(): string {
  try {
    if (typeof chrome !== 'undefined' && chrome.i18n?.getUILanguage) {
      const ui = chrome.i18n.getUILanguage().toLowerCase().split(/[-_]/)[0];
      if (ui) return ui;
    }
    if (typeof navigator !== 'undefined' && navigator.language) {
      const nav = navigator.language.toLowerCase().split(/[-_]/)[0];
      if (nav) return nav;
    }
  } catch {
    // Ignore environment access issues
  }
  return 'en';
}

export function prioritizeCaptionTracks(tracks: CaptionTrackInfo[]): CaptionTrackInfo[] {
  const uiLang = getPreferredCaptionLangPrefix();
  const isLang = (code: string, target: string) => {
    const low = code.toLowerCase();
    return low === target || low.startsWith(`${target}-`) || low.startsWith(`${target}_`);
  };
  const rank = (t: CaptionTrackInfo): number => {
    const isAsr = t.kind === 'asr';
    const matchesUi = isLang(t.languageCode, uiLang);
    const matchesEn = isLang(t.languageCode, 'en');
    if (!isAsr && matchesUi) return 0;
    if (!isAsr && matchesEn) return 1;
    if (!isAsr) return 2;
    if (matchesUi) return 3;
    if (matchesEn) return 4;
    return 5;
  };
  return [...tracks].sort((a, b) => rank(a) - rank(b));
}

async function fetchTimedtextUrl(
  url: string,
  languageCode: string,
  credentials: RequestCredentials
): Promise<{ captions: FetchedCaptions | null; status: number; retryAfter: string | null }> {
  try {
    const res = await fetchWithTimeout(url, { credentials });
    const retryAfter = res.headers.get('retry-after');
    if (!res.ok) {
      return { captions: null, status: res.status, retryAfter };
    }
    const text = await res.text();
    const trimmed = text.trim();
    if (trimmed.startsWith('{')) {
      return {
        captions: { rawPayload: text, format: 'json3', languageCode },
        status: res.status,
        retryAfter,
      };
    }
    if (trimmed.startsWith('<')) {
      return {
        captions: { rawPayload: text, format: 'xml', languageCode },
        status: res.status,
        retryAfter,
      };
    }
    return { captions: null, status: res.status, retryAfter };
  } catch {
    return { captions: null, status: 0, retryAfter: null };
  }
}

export async function fetchCaptionsPayloadWithStatus(
  tracks: CaptionTrackInfo[],
  credentials: RequestCredentials = 'omit',
  options?: { allowCookieFallback?: boolean }
): Promise<CaptionsFetchOutcome> {
  if (!tracks || tracks.length === 0) {
    return { captions: null, blockedByRateLimit: false };
  }
  await ensureYouTubeInnertubeHeaderRule();

  const sorted = prioritizeCaptionTracks(tracks);
  let rateLimitedCount = 0;
  let loggedBlock = false;
  const allowCookieFallback = options?.allowCookieFallback === true;

  for (const track of sorted.slice(0, 6)) {
    if (!track.baseUrl) continue;
    const hasFmt = /[?&]fmt=/.test(track.baseUrl);
    const json3Url = hasFmt ? track.baseUrl : `${track.baseUrl}&fmt=json3`;

    let attempt = await fetchTimedtextUrl(json3Url, track.languageCode, credentials);
    if (attempt.captions) {
      return { captions: attempt.captions, blockedByRateLimit: false };
    }

    // Only retry with session cookies when explicitly opted in (active /watch or Sandbox)
    // and only if cookieless returned HTTP 403/401 (never hammer after HTTP 429).
    if (attempt.status === 403 && credentials === 'omit' && allowCookieFallback) {
      attempt = await fetchTimedtextUrl(json3Url, track.languageCode, 'include');
      if (attempt.captions) {
        return { captions: attempt.captions, blockedByRateLimit: false };
      }
    }

    if (attempt.status === 429 || attempt.status === 503) {
      youtubeRequestLimiter.recordRateLimit(attempt.status, attempt.retryAfter);
      logFetcherDiag(
        'network',
        'warn',
        'caption_timedtext_http_blocked',
        `Timedtext fetch returned HTTP ${attempt.status}`,
        {
          languageCode: track.languageCode,
          httpStatus: attempt.status,
          credentials,
        }
      );
      return { captions: null, blockedByRateLimit: true };
    }

    if (attempt.status === 403) {
      rateLimitedCount++;
      if (!loggedBlock) {
        loggedBlock = true;
        logFetcherDiag(
          'network',
          'warn',
          'caption_timedtext_http_blocked',
          `Timedtext fetch returned HTTP ${attempt.status}`,
          {
            languageCode: track.languageCode,
            httpStatus: attempt.status,
            credentials,
          }
        );
      }
      if (rateLimitedCount >= 2) {
        return { captions: null, blockedByRateLimit: true };
      }
      continue;
    }

    if (!hasFmt) {
      const xmlAttempt = await fetchTimedtextUrl(track.baseUrl, track.languageCode, credentials);
      if (xmlAttempt.captions) {
        return { captions: xmlAttempt.captions, blockedByRateLimit: false };
      }
      if (xmlAttempt.status === 429 || xmlAttempt.status === 503) {
        youtubeRequestLimiter.recordRateLimit(xmlAttempt.status, xmlAttempt.retryAfter);
        return { captions: null, blockedByRateLimit: true };
      }
      if (xmlAttempt.status === 403) {
        rateLimitedCount++;
        if (rateLimitedCount >= 2) {
          return { captions: null, blockedByRateLimit: true };
        }
      }
    }
  }

  return { captions: null, blockedByRateLimit: rateLimitedCount > 0 };
}

/**
 * Fetches YouTube timedtext captions reusing the exact signed baseUrl
 * intercepted from MAIN world, watch HTML, or Innertube player API.
 * Defaults to cookieless (`credentials: 'omit'`).
 */
export async function fetchCaptionsPayload(
  tracks: CaptionTrackInfo[],
  credentials: RequestCredentials = 'omit',
  options?: { allowCookieFallback?: boolean }
): Promise<FetchedCaptions | null> {
  const outcome = await fetchCaptionsPayloadWithStatus(tracks, credentials, options);
  return outcome.captions;
}

export function isCardTimedtextCooldownActive(): boolean {
  return Date.now() < timedtextCardBlockedUntil || youtubeRequestLimiter.isBackoffActive();
}

export function getCachedCardCaptions(videoId: string): CardCaptionsData | null | undefined {
  if (!videoId || !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return undefined;
  const cached = cardCaptionsCache.get(videoId);
  if (cached && Date.now() - cached.fetchedAt < CARD_CAPTIONS_CACHE_TTL_MS) {
    return cached.data;
  }
  return undefined;
}

function upsertCardCaptionsCache(
  videoId: string,
  data: CardCaptionsData | null
): CardCaptionsData | null {
  if (cardCaptionsCache.size >= MAX_CARD_CAPTIONS_CACHE && !cardCaptionsCache.has(videoId)) {
    const oldest = cardCaptionsCache.keys().next().value;
    if (oldest) cardCaptionsCache.delete(oldest);
  }
  cardCaptionsCache.set(videoId, { data, fetchedAt: Date.now() });
  return data;
}

/**
 * Polite, cookieless, rate-limited Pass 2C card caption fetcher for Feed / Search / Sidebar / Shorts cards.
 * - Reuses RAM cache (30 min TTL) & pre-captured /watch captions at 0ms.
 * - Strictly cookieless (`credentials: 'omit'`) and gated by `YouTubeRequestLimiter`.
 * - Fetches ONLY the top-1 prioritized track (with at most 1 fallback on non-429 empty body).
 * - Immediately parses cues into compact non-overlapping ~25s `CardCaptionSegment[]` and discards raw XML/JSON3.
 * - Immediately enters exponential backoff on the first HTTP 429/503 (or 2 consecutive 403 blocks).
 */
export async function fetchCardCaptionsForVideo(
  videoId: string,
  tracks?: CaptionTrackInfo[],
  preCaptured?: PreCapturedWatchCaptions,
  options?: { tabBudgetKey?: string }
): Promise<CardCaptionsData | null> {
  if (!videoId || !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return null;

  const cached = getCachedCardCaptions(videoId);
  if (cached !== undefined) {
    return cached;
  }

  // Zero-network reuse if already captured on /watch or Sandbox
  if (preCaptured) {
    let preCues: CaptionCue[] = [];
    if (preCaptured.cues && preCaptured.cues.length > 0) {
      preCues = preCaptured.cues;
    } else if (preCaptured.rawPayload && preCaptured.format) {
      preCues = parseCaptions(preCaptured.rawPayload, preCaptured.format);
    }
    if (preCues.length > 0) {
      const segments = buildCardCaptionSegments(preCues);
      if (segments.length > 0) {
        return upsertCardCaptionsCache(videoId, {
          segments,
          languageCode: preCaptured.languageCode,
        });
      }
    }
  }

  const effectiveTracks =
    tracks && tracks.length > 0
      ? tracks
      : preCaptured?.tracks && preCaptured.tracks.length > 0
        ? preCaptured.tracks
        : [];
  if (effectiveTracks.length === 0) {
    return null;
  }

  if (isCardTimedtextCooldownActive()) {
    return null;
  }

  const inFlight = cardCaptionsInFlight.get(videoId);
  if (inFlight) return inFlight;

  const promise = (async (): Promise<CardCaptionsData | null> => {
    try {
      await ensureYouTubeInnertubeHeaderRule();
      const gated = await youtubeRequestLimiter.run(
        { priority: 'background', tabBudgetKey: options?.tabBudgetKey },
        async () => {
          const prioritized = prioritizeCaptionTracks(effectiveTracks).slice(0, 2);
          let fetched: FetchedCaptions | null = null;
          let hitRateLimitStatus = 0;
          let hitRetryAfter: string | null = null;
          let hitForbidden = false;

          for (const track of prioritized) {
            if (!track.baseUrl) continue;
            const hasFmt = /[?&]fmt=/.test(track.baseUrl);
            const json3Url = hasFmt ? track.baseUrl : `${track.baseUrl}&fmt=json3`;
            const attempt = await fetchTimedtextUrl(json3Url, track.languageCode, 'omit');
            if (attempt.captions) {
              fetched = attempt.captions;
              break;
            }
            if (attempt.status === 429 || attempt.status === 503) {
              hitRateLimitStatus = attempt.status;
              hitRetryAfter = attempt.retryAfter;
              break;
            }
            if (attempt.status === 403) {
              hitForbidden = true;
              break;
            }
            if (!hasFmt) {
              const xmlAttempt = await fetchTimedtextUrl(track.baseUrl, track.languageCode, 'omit');
              if (xmlAttempt.captions) {
                fetched = xmlAttempt.captions;
                break;
              }
              if (xmlAttempt.status === 429 || xmlAttempt.status === 503) {
                hitRateLimitStatus = xmlAttempt.status;
                hitRetryAfter = xmlAttempt.retryAfter;
                break;
              }
              if (xmlAttempt.status === 403) {
                hitForbidden = true;
                break;
              }
            }
          }

          if (hitRateLimitStatus > 0) {
            const backoffMs = youtubeRequestLimiter.recordRateLimit(
              hitRateLimitStatus,
              hitRetryAfter
            );
            timedtextCardBlockedUntil = Math.max(
              timedtextCardBlockedUntil,
              Date.now() + Math.max(TIMEDTEXT_CARD_COOLDOWN_MS, backoffMs)
            );
            logFetcherDiag(
              'network',
              'warn',
              'card_caption_timedtext_cooldown',
              'Timedtext card caption fetch hit HTTP 429/503; pausing card caption fetches temporarily',
              {
                httpStatus: hitRateLimitStatus,
                cooldownMs: Math.max(TIMEDTEXT_CARD_COOLDOWN_MS, backoffMs),
              }
            );
            return null;
          }

          if (hitForbidden) {
            consecutiveTimedtextCardBlocks++;
            youtubeRequestLimiter.recordAuthBlock('timedtext_403');
            if (consecutiveTimedtextCardBlocks >= 2) {
              timedtextCardBlockedUntil = Date.now() + TIMEDTEXT_CARD_COOLDOWN_MS;
              logFetcherDiag(
                'network',
                'warn',
                'card_caption_timedtext_cooldown',
                'Timedtext card caption fetch hit repeated HTTP 403; pausing card caption fetches temporarily',
                {
                  consecutiveBlocks: consecutiveTimedtextCardBlocks,
                  cooldownMs: TIMEDTEXT_CARD_COOLDOWN_MS,
                }
              );
            }
            return null;
          }

          if (!fetched) {
            return upsertCardCaptionsCache(videoId, null);
          }

          consecutiveTimedtextCardBlocks = 0;
          youtubeRequestLimiter.recordSuccess();
          const cues = parseCaptions(fetched.rawPayload, fetched.format);
          const segments = buildCardCaptionSegments(cues);
          if (segments.length === 0) {
            return upsertCardCaptionsCache(videoId, null);
          }
          return upsertCardCaptionsCache(videoId, {
            segments,
            languageCode: fetched.languageCode,
          });
        }
      );
      return gated.ok ? gated.value : null;
    } catch {
      return null;
    } finally {
      cardCaptionsInFlight.delete(videoId);
    }
  })();

  cardCaptionsInFlight.set(videoId, promise);
  return promise;
}

export interface WatchCaptionsFallbackResult {
  tracks?: CaptionTrackInfo[];
  rawPayload?: string;
  format?: 'json3' | 'xml';
  cues?: CaptionCue[];
  languageCode?: string;
}

/**
 * Service-worker-side fallback caption extractor for active `/watch` pages when passive
 * in-page capture hasn't produced captions within the grace window.
 * Tries cookieless first; only falls back to session cookies for the actively watched video.
 */
export async function fetchWatchCaptionsFallback(
  videoId: string
): Promise<WatchCaptionsFallbackResult | null> {
  let parsed: ParsedWatchHtml | null = null;
  for (const credentials of ['omit', 'include'] as const) {
    try {
      const res = await fetchWithTimeout(
        `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
        { credentials },
        10000
      );
      if (res.status === 429 || res.status === 503) {
        youtubeRequestLimiter.recordRateLimit(res.status, res.headers.get('retry-after'));
        return null;
      }
      if (!res.ok) continue;
      const html = await res.text();
      const candidate = parseYouTubeWatchHtml(html);
      if (candidate.captionTracks.length > 0 || candidate.transcriptParams || candidate.title) {
        parsed = candidate;
        break;
      }
    } catch {
      // Try next credentials mode
    }
  }

  if (parsed && parsed.captionTracks.length > 0) {
    const payload = await fetchCaptionsPayload(parsed.captionTracks, 'omit', {
      allowCookieFallback: true,
    });
    if (payload) {
      return {
        tracks: parsed.captionTracks,
        rawPayload: payload.rawPayload,
        format: payload.format,
        languageCode: payload.languageCode,
      };
    }
  }

  if (parsed?.transcriptParams && parsed.innertubeApiKey && parsed.innertubeContext) {
    const cues = await fetchTranscriptInnertubeFromSw(
      parsed.innertubeApiKey,
      parsed.innertubeContext,
      parsed.transcriptParams,
      { allowCookieFallback: true }
    );
    if (cues && cues.length > 0) {
      return {
        tracks: parsed.captionTracks,
        cues,
        languageCode: prioritizeCaptionTracks(parsed.captionTracks)[0]?.languageCode,
      };
    }
  }

  if (parsed && parsed.captionTracks.length > 0) {
    return { tracks: parsed.captionTracks };
  }
  return null;
}
