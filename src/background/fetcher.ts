import {
  extractVerifiedMusicCategoryFromInitialData,
  normalizeYouTubeCategoryTag,
} from '../shared/description-utils';

export { extractVerifiedMusicCategoryFromInitialData };
import type {
  CaptionCue,
  CaptionTrackInfo,
  DiagnosticCategory,
  DiagnosticLevel,
} from '../shared/types';

type FetcherDiagLogger = (
  category: DiagnosticCategory,
  level: DiagnosticLevel,
  event: string,
  message: string,
  data?: Record<string, unknown>
) => void;

let diagLog: FetcherDiagLogger | null = null;

export function setFetcherDiagnosticLogger(logger: FetcherDiagLogger | null): void {
  diagLog = logger;
}

const MAX_THUMBNAIL_CACHE = 150;
const thumbnailCache = new Map<string, string>();
const MAX_VIDEO_BUNDLE_CACHE = 20;
const VIDEO_BUNDLE_CACHE_TTL_MS = 5 * 60 * 1000;
const videoBundleCache = new Map<
  string,
  { bundle: FetchedYouTubeVideoBundle; hasCaptionsFetched: boolean; fetchedAt: number }
>();

export interface CardVideoMetadata {
  title: string;
  channelName: string;
  description: string;
  tags: string[];
  category: string | null;
  isLive: boolean;
  musicAttributionChecked?: boolean;
}

const MAX_CARD_META_CACHE = 600;
const CARD_META_CACHE_TTL_MS = 30 * 60 * 1000;
const cardMetaCache = new Map<string, { meta: CardVideoMetadata | null; fetchedAt: number }>();
const cardMetaInFlight = new Map<string, Promise<CardVideoMetadata | null>>();
const cardMusicAttrInFlight = new Map<string, Promise<string | null>>();
const PLAYER_BOT_BLOCK_COOLDOWN_MS = 3 * 60 * 1000;
let consecutivePlayerBotBlocks = 0;
let playerBotBlockedUntil = 0;
const YT_INNERTUBE_DNR_RULE_ID = 1001;
const YT_TIMEDTEXT_DNR_RULE_ID = 1002;
let headerRuleInitPromise: Promise<void> | null = null;

/**
 * Chrome automatically attaches `Origin: chrome-extension://<id>` to POST fetches from
 * the extension service worker, which YouTube's `/youtubei/v1/*` endpoints reject with HTTP 403.
 * Register a dynamic declarativeNetRequest rule scoped strictly to our own extension
 * (`initiatorDomains: [chrome.runtime.id]`) so YouTube Innertube & timedtext caption requests
 * succeed without ever affecting user tabs.
 */
export function ensureYouTubeInnertubeHeaderRule(): Promise<void> {
  if (headerRuleInitPromise) return headerRuleInitPromise;
  headerRuleInitPromise = (async () => {
    if (
      typeof chrome === 'undefined' ||
      !chrome.runtime?.id ||
      !chrome.declarativeNetRequest?.updateDynamicRules
    ) {
      return;
    }
    try {
      const extDomain = chrome.runtime.id;
      await chrome.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: [YT_INNERTUBE_DNR_RULE_ID, YT_TIMEDTEXT_DNR_RULE_ID],
        addRules: [
          {
            id: YT_INNERTUBE_DNR_RULE_ID,
            priority: 1,
            action: {
              type: chrome.declarativeNetRequest.RuleActionType.MODIFY_HEADERS,
              requestHeaders: [
                {
                  header: 'origin',
                  operation: chrome.declarativeNetRequest.HeaderOperation.SET,
                  value: 'https://www.youtube.com',
                },
                {
                  header: 'referer',
                  operation: chrome.declarativeNetRequest.HeaderOperation.SET,
                  value: 'https://www.youtube.com/',
                },
              ],
            },
            condition: {
              urlFilter: '||www.youtube.com/youtubei/v1/',
              initiatorDomains: [extDomain],
              resourceTypes: [
                chrome.declarativeNetRequest.ResourceType.XMLHTTPREQUEST,
                chrome.declarativeNetRequest.ResourceType.OTHER,
              ],
            },
          },
          {
            id: YT_TIMEDTEXT_DNR_RULE_ID,
            priority: 1,
            action: {
              type: chrome.declarativeNetRequest.RuleActionType.MODIFY_HEADERS,
              requestHeaders: [
                {
                  header: 'origin',
                  operation: chrome.declarativeNetRequest.HeaderOperation.REMOVE,
                },
                {
                  header: 'referer',
                  operation: chrome.declarativeNetRequest.HeaderOperation.SET,
                  value: 'https://www.youtube.com/',
                },
              ],
            },
            condition: {
              urlFilter: '||www.youtube.com/api/timedtext',
              initiatorDomains: [extDomain],
              resourceTypes: [
                chrome.declarativeNetRequest.ResourceType.XMLHTTPREQUEST,
                chrome.declarativeNetRequest.ResourceType.OTHER,
              ],
            },
          },
        ],
      });
      diagLog?.('network', 'info', 'dnr_rules_registered', 'Registered YouTube Innertube & timedtext DNR header rules');
    } catch (err) {
      headerRuleInitPromise = null;
      diagLog?.('network', 'error', 'dnr_rules_error', 'Failed registering YouTube DNR header rules', {
        error: err instanceof Error ? err : String(err),
      });
      console.warn('[ytai-fetcher] Failed registering YouTube DNR header rule:', err);
    }
  })();
  return headerRuleInitPromise;
}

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

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 10000
): Promise<Response> {
  if (typeof AbortController === 'undefined') {
    return fetch(url, init);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Extracts an 11-character YouTube video ID from any YouTube URL (watch, shorts,
 * youtu.be, embed, live, m.youtube.com) or a raw 11-character ID.
 */
export function extractVideoIdFromInput(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;

  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const url = new URL(withProto);
    const v = url.searchParams.get('v');
    if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;

    if (url.hostname === 'youtu.be' || url.hostname.endsWith('.youtu.be')) {
      const seg = url.pathname.replace(/^\/+/, '').split('/')[0];
      if (seg && /^[a-zA-Z0-9_-]{11}$/.test(seg)) return seg;
    }

    const pathMatch = /^\/(?:shorts|embed|live|v)\/([a-zA-Z0-9_-]{11})/.exec(url.pathname);
    if (pathMatch) return pathMatch[1];
  } catch {
    const fallback = /(?:v=|\/shorts\/|youtu\.be\/|\/embed\/|\/live\/)([a-zA-Z0-9_-]{11})/.exec(
      trimmed
    );
    if (fallback) return fallback[1];
  }
  return null;
}

/**
 * Safely extracts and parses a balanced JSON object literal immediately following `marker`
 * inside an HTML/JS document, properly handling nested braces and escaped string literals.
 */
export function extractJsonObjectAfterMarker(source: string, marker: string): unknown | null {
  const idx = source.indexOf(marker);
  if (idx === -1) return null;
  const startBrace = source.indexOf('{', idx + marker.length);
  if (startBrace === -1) return null;
  // Reject non-whitespace tokens (such as `null;` before a later variable) between marker and `{`
  if (source.slice(idx + marker.length, startBrace).trim().length > 0) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = startBrace; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        const jsonText = source.slice(startBrace, i + 1);
        try {
          return JSON.parse(jsonText);
        } catch {
          return null;
        }
      }
    }
  }
  return null;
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

export interface ParsedWatchHtml {
  title: string;
  channelName: string;
  description: string;
  tags: string[];
  category: string | null;
  isLive: boolean;
  captionTracks: CaptionTrackInfo[];
  transcriptParams: string | null;
  innertubeApiKey: string | null;
  innertubeContext: unknown | null;
}

function decodeHtmlAttrEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function extractAttrFromTag(tag: string, attrName: string): string {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = re.exec(tag);
  const raw = m?.[1] ?? m?.[2] ?? '';
  return raw ? decodeHtmlAttrEntities(raw).trim() : '';
}

function extractMetaContent(html: string, metaName: string): string {
  const tagRe = /<(?:meta|link)\s+[^>]*>/gi;
  const target = metaName.toLowerCase();
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(html)) !== null) {
    const tag = match[0];
    if (extractAttrFromTag(tag, 'name').toLowerCase() === target) {
      const val = extractAttrFromTag(tag, 'content');
      if (val) return val;
    }
  }
  return '';
}

function extractMetaItemprop(html: string, propName: string): string {
  const tagRe = /<(?:meta|link)\s+[^>]*>/gi;
  const target = propName.toLowerCase();
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(html)) !== null) {
    const tag = match[0];
    if (extractAttrFromTag(tag, 'itemprop').toLowerCase() === target) {
      const val = extractAttrFromTag(tag, 'content');
      if (val) return val;
    }
  }
  return '';
}

const GENERIC_YOUTUBE_SITE_DESCRIPTION_REGEX =
  /^(?:enjoy the videos and music you love|goditi i video e la musica che ami|profitez des vid[eé]os et de la musique que vous aimez|disfruta de los v[ií]deos y la m[uú]sica que te gustan|auf youtube findest du die angesagtesten videos und musik|aproveite os v[ií]deos e m[uú]sicas que voc[eê] ama)/i;

function extractWatchNextDetails(initialData: unknown): {
  title: string;
  channelName: string;
  description: string;
} {
  let title = '';
  let channelName = '';
  let description = '';

  const readRunsText = (node: unknown): string => {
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
      const prim = obj.videoPrimaryInfoRenderer as { title?: unknown };
      title = readRunsText(prim.title);
    }
    if (obj.videoSecondaryInfoRenderer && typeof obj.videoSecondaryInfoRenderer === 'object') {
      const sec = obj.videoSecondaryInfoRenderer as {
        owner?: { videoOwnerRenderer?: { title?: unknown } };
        attributedDescription?: unknown;
        description?: unknown;
      };
      if (!channelName) {
        channelName = readRunsText(sec.owner?.videoOwnerRenderer?.title);
      }
      if (!description) {
        description = readRunsText(sec.attributedDescription) || readRunsText(sec.description);
      }
    }
    if (!description && obj.structuredDescriptionContentRenderer && typeof obj.structuredDescriptionContentRenderer === 'object') {
      const sdc = obj.structuredDescriptionContentRenderer as { items?: unknown[] };
      if (Array.isArray(sdc.items)) {
        for (const it of sdc.items) {
          if (it && typeof it === 'object' && 'expandableVideoDescriptionBodyRenderer' in it) {
            const body = (it as { expandableVideoDescriptionBodyRenderer?: { attributedDescriptionBodyText?: unknown; descriptionBodyText?: unknown } }).expandableVideoDescriptionBodyRenderer;
            const text = readRunsText(body?.attributedDescriptionBodyText) || readRunsText(body?.descriptionBodyText);
            if (text) {
              description = text;
              break;
            }
          }
        }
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

export function parseYouTubeWatchHtml(
  html: string,
  options?: { skipInitialDataWhenComplete?: boolean }
): ParsedWatchHtml {
  const playerResp = (extractJsonObjectAfterMarker(html, 'var ytInitialPlayerResponse =') ??
    extractJsonObjectAfterMarker(html, 'var ytInitialPlayerResponse=') ??
    extractJsonObjectAfterMarker(html, 'ytInitialPlayerResponse =') ??
    extractJsonObjectAfterMarker(html, 'ytInitialPlayerResponse=')) as {
    videoDetails?: {
      title?: string;
      author?: string;
      shortDescription?: string;
      keywords?: string[];
      musicVideoType?: string;
      isLive?: boolean;
      isLiveContent?: boolean;
    };
    microformat?: {
      playerMicroformatRenderer?: {
        description?: { simpleText?: string; runs?: Array<{ text?: string }> };
        category?: string;
      };
    };
    captions?: {
      playerCaptionsTracklistRenderer?: {
        captionTracks?: Array<{
          baseUrl?: string;
          languageCode?: string;
          kind?: string;
          name?: { simpleText?: string; runs?: Array<{ text?: string }> };
        }>;
      };
    };
  } | null;

  const musicVideoType = playerResp?.videoDetails?.musicVideoType;
  const isOfficialMusicVideoType =
    typeof musicVideoType === 'string' && musicVideoType.startsWith('MUSIC_VIDEO_TYPE_');
  const prelimCategory = normalizeYouTubeCategoryTag(
    playerResp?.microformat?.playerMicroformatRenderer?.category ||
      extractMetaItemprop(html, 'genre') ||
      (isOfficialMusicVideoType ? 'Music' : '')
  );
  const canSkipInitialData = Boolean(
    options?.skipInitialDataWhenComplete &&
      prelimCategory &&
      playerResp?.videoDetails?.title &&
      playerResp?.videoDetails?.shortDescription !== undefined
  );

  const initialData = canSkipInitialData
    ? null
    : (extractJsonObjectAfterMarker(html, 'var ytInitialData =') ??
      extractJsonObjectAfterMarker(html, 'var ytInitialData=') ??
      extractJsonObjectAfterMarker(html, 'ytInitialData =') ??
      extractJsonObjectAfterMarker(html, 'ytInitialData='));
  const nextDetails = initialData
    ? extractWatchNextDetails(initialData)
    : { title: '', channelName: '', description: '' };

  const metaTitleRaw = extractMetaContent(html, 'title');
  const validMetaTitle = /^youtube$/i.test(metaTitleRaw) ? '' : metaTitleRaw;
  const title = (
    playerResp?.videoDetails?.title ||
    nextDetails.title ||
    validMetaTitle
  ).trim();
  const channelName = (
    playerResp?.videoDetails?.author ||
    nextDetails.channelName ||
    extractMetaItemprop(html, 'name')
  ).trim();
  const microDesc =
    playerResp?.microformat?.playerMicroformatRenderer?.description?.simpleText ??
    playerResp?.microformat?.playerMicroformatRenderer?.description?.runs
      ?.map((r) => r.text ?? '')
      .join('') ??
    '';
  const metaDescRaw = extractMetaContent(html, 'description');
  const validMetaDesc =
    title && metaDescRaw && !GENERIC_YOUTUBE_SITE_DESCRIPTION_REGEX.test(metaDescRaw)
      ? metaDescRaw
      : '';
  const rawDesc = (
    playerResp?.videoDetails?.shortDescription ||
    microDesc ||
    nextDetails.description ||
    validMetaDesc
  ).trim();
  const description = rawDesc.length > 3000 ? rawDesc.slice(0, 3000) : rawDesc;

  const rawKeywords = Array.isArray(playerResp?.videoDetails?.keywords)
    ? playerResp.videoDetails.keywords
    : title
      ? extractMetaContent(html, 'keywords')
          .split(',')
          .map((k) => k.trim())
          .filter(Boolean)
      : [];
  const tags: string[] = [];
  for (const k of rawKeywords) {
    if (typeof k === 'string') {
      const t = k.trim();
      if (t && tags.length < 40) tags.push(t);
    }
  }
  let categoryTag = prelimCategory;
  if (!categoryTag && initialData) {
    categoryTag = extractVerifiedMusicCategoryFromInitialData(initialData, title, channelName, tags);
  }
  if (categoryTag && !tags.some((t) => t.toLocaleLowerCase() === categoryTag.toLocaleLowerCase())) {
    tags.push(categoryTag);
  }
  const isLive = Boolean(playerResp?.videoDetails?.isLive || playerResp?.videoDetails?.isLiveContent);
  if (isLive && !tags.some((t) => t.toLocaleLowerCase() === 'live')) {
    tags.push('Live');
  }

  const rawTracks = playerResp?.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? [];
  const captionTracks: CaptionTrackInfo[] = [];
  for (const t of rawTracks) {
    if (!t.baseUrl) continue;
    const name =
      t.name?.simpleText ??
      t.name?.runs?.map((r) => r.text ?? '').join('') ??
      t.languageCode ??
      'unknown';
    captionTracks.push({
      baseUrl: t.baseUrl,
      languageCode: t.languageCode ?? 'und',
      name,
      kind: t.kind,
    });
  }

  const transcriptParams = initialData ? findTranscriptParamsDeep(initialData) : null;

  const apiKeyMatch = /"INNERTUBE_API_KEY"\s*:\s*"([^"]+)"/.exec(html);
  const innertubeApiKey = apiKeyMatch ? apiKeyMatch[1] : null;
  const innertubeContext = extractJsonObjectAfterMarker(html, '"INNERTUBE_CONTEXT":');

  return {
    title,
    channelName,
    description,
    tags,
    category: categoryTag,
    isLive,
    captionTracks,
    transcriptParams,
    innertubeApiKey,
    innertubeContext,
  };
}

/**
 * Lightweight, cached, in-flight-deduplicated metadata lookup for Feed / Search / Sidebar / Mix / Live cards.
 * 1. Tries Innertube `WEB` player with `credentials: 'include'` (~9 KB JSON, includes `microformat.category`).
 * 2. If YouTube bot-gates `/youtubei/v1/player` (e.g. `LOGIN_REQUIRED` on VEVO/major-label music videos or
 *    logged-out sessions), falls back to `/watch?v=<id>` parsed via `parseYouTubeWatchHtml()` (matching
 *    Live Rule Sandbox 100%, including `category` / `<meta itemprop="genre">`).
 * 3. Falls back to Innertube `ANDROID` player only if both WEB and watch HTML fail.
 */
/**
 * Synchronous RAM lookup for recently fetched card metadata so Pass 1 can enrich
 * previously visited cards (e.g. navigating Back to /results) with zero delay and zero flicker.
 * Returns `undefined` on cache miss, or `CardVideoMetadata | null` on cache hit.
 */
export function getCachedCardMetadata(videoId: string): CardVideoMetadata | null | undefined {
  if (!videoId || !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return undefined;
  const cached = cardMetaCache.get(videoId);
  if (cached && Date.now() - cached.fetchedAt < CARD_META_CACHE_TTL_MS) {
    return cached.meta;
  }
  return undefined;
}

export async function fetchVideoMetadataForCard(
  videoId: string
): Promise<CardVideoMetadata | null> {
  if (!videoId || !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return null;

  const cached = cardMetaCache.get(videoId);
  if (cached && Date.now() - cached.fetchedAt < CARD_META_CACHE_TTL_MS) {
    return cached.meta;
  }

  const inFlight = cardMetaInFlight.get(videoId);
  if (inFlight) return inFlight;

  const fetchWithClient = async (
    clientName: 'WEB' | 'ANDROID',
    clientVersion: string,
    credentials: RequestCredentials
  ): Promise<{ meta: CardVideoMetadata | null; botBlocked: boolean; hasRawCategory: boolean }> => {
    try {
      const res = await fetchWithTimeout(
        'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
        {
          method: 'POST',
          credentials,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            videoId,
            context: {
              client: {
                clientName,
                clientVersion,
                hl: 'en',
                gl: 'US',
              },
            },
          }),
        },
        6000
      );
      if (!res.ok) return { meta: null, botBlocked: false, hasRawCategory: false };

      const data = (await res.json()) as {
        playabilityStatus?: { status?: string; reason?: string };
        videoDetails?: {
          title?: string;
          author?: string;
          shortDescription?: string;
          keywords?: string[];
          musicVideoType?: string;
          isLive?: boolean;
          isLiveContent?: boolean;
        };
        microformat?: {
          playerMicroformatRenderer?: {
            description?: { simpleText?: string; runs?: Array<{ text?: string }> };
            category?: string;
            liveBroadcastDetails?: { isLiveNow?: boolean };
          };
        };
      };

      const microDesc =
        data.microformat?.playerMicroformatRenderer?.description?.simpleText ??
        data.microformat?.playerMicroformatRenderer?.description?.runs
          ?.map((r) => r.text ?? '')
          .join('') ??
        '';
      const rawDesc = (data.videoDetails?.shortDescription || microDesc || '').trim();
      const description = rawDesc.length > 2500 ? rawDesc.slice(0, 2500) : rawDesc;

      const tags: string[] = [];
      if (Array.isArray(data.videoDetails?.keywords)) {
        for (const k of data.videoDetails.keywords) {
          if (typeof k === 'string') {
            const t = k.trim();
            if (t && tags.length < 40) tags.push(t);
          }
        }
      }

      const rawCategory = data.microformat?.playerMicroformatRenderer?.category;
      const mvt = data.videoDetails?.musicVideoType;
      const isMusicType = typeof mvt === 'string' && mvt.startsWith('MUSIC_VIDEO_TYPE_');
      const hasRawCategory = Boolean((rawCategory && rawCategory.trim()) || isMusicType);
      const category =
        normalizeYouTubeCategoryTag(rawCategory) ?? (isMusicType ? 'Music' : null);
      if (category && !tags.some((t) => t.toLocaleLowerCase() === category.toLocaleLowerCase())) {
        tags.push(category);
      }

      const isLive = Boolean(
        data.videoDetails?.isLive ||
          data.videoDetails?.isLiveContent ||
          data.microformat?.playerMicroformatRenderer?.liveBroadcastDetails?.isLiveNow
      );
      if (isLive && !tags.some((t) => t.toLocaleLowerCase() === 'live')) {
        tags.push('Live');
      }

      const title = data.videoDetails?.title?.trim() ?? '';
      const channelName = data.videoDetails?.author?.trim() ?? '';

      if (!description && tags.length === 0 && !title && !channelName) {
        const botBlocked = data.playabilityStatus?.status === 'LOGIN_REQUIRED';
        return { meta: null, botBlocked, hasRawCategory: false };
      }

      return {
        meta: {
          title,
          channelName,
          description,
          tags,
          category,
          isLive,
        },
        botBlocked: false,
        hasRawCategory,
      };
    } catch {
      return { meta: null, botBlocked: false, hasRawCategory: false };
    }
  };

  const fetchFromWatchHtml = async (): Promise<CardVideoMetadata | null> => {
    try {
      const res = await fetchWithTimeout(
        `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
        { credentials: 'include' },
        6500
      );
      if (!res.ok) return null;
      const html = await res.text();
      const parsed = parseYouTubeWatchHtml(html, { skipInitialDataWhenComplete: true });
      if (!parsed.description && parsed.tags.length === 0 && !parsed.title && !parsed.category) {
        return null;
      }
      return {
        title: parsed.title,
        channelName: parsed.channelName,
        description: parsed.description,
        tags: parsed.tags,
        category: parsed.category,
        isLive: parsed.isLive,
        musicAttributionChecked: true,
      };
    } catch {
      return null;
    }
  };

  const promise = (async (): Promise<CardVideoMetadata | null> => {
    await ensureYouTubeInnertubeHeaderRule();
    try {
      let meta: CardVideoMetadata | null = null;
      let hasRawCategory = false;

      if (Date.now() >= playerBotBlockedUntil) {
        const webRes = await fetchWithClient('WEB', '2.20250101.00.00', 'include');
        if (webRes.meta) {
          consecutivePlayerBotBlocks = 0;
          meta = webRes.meta;
          hasRawCategory = webRes.hasRawCategory;
        } else if (webRes.botBlocked) {
          consecutivePlayerBotBlocks++;
          if (consecutivePlayerBotBlocks >= 3) {
            playerBotBlockedUntil = Date.now() + PLAYER_BOT_BLOCK_COOLDOWN_MS;
          }
        }
      }

      // If Innertube WEB was bot-gated (e.g. LOGIN_REQUIRED on VEVO/music videos) or omitted microformat.category,
      // fall back to watch HTML (identical to Live Rule Sandbox) so category/tags/description always match!
      if (!meta || !hasRawCategory) {
        const watchMeta = await fetchFromWatchHtml();
        if (watchMeta) {
          meta = meta
            ? {
                title: meta.title || watchMeta.title,
                channelName: meta.channelName || watchMeta.channelName,
                description: meta.description || watchMeta.description,
                tags: meta.tags.length >= watchMeta.tags.length ? meta.tags : watchMeta.tags,
                category: meta.category ?? watchMeta.category,
                isLive: meta.isLive || watchMeta.isLive,
                musicAttributionChecked: Boolean(watchMeta.musicAttributionChecked),
              }
            : watchMeta;
        }
      }

      if (!meta) {
        const nextMeta = await fetchWatchNextInnertube(videoId);
        if (nextMeta && (nextMeta.title || nextMeta.description || nextMeta.category)) {
          meta = {
            title: nextMeta.title,
            channelName: nextMeta.channelName,
            description: nextMeta.description,
            tags: nextMeta.category ? [nextMeta.category] : [],
            category: nextMeta.category,
            isLive: false,
            musicAttributionChecked: true,
          };
        }
      }

      if (!meta) {
        const androidRes = await fetchWithClient('ANDROID', '20.10.38', 'omit');
        meta = androidRes.meta;
      }

      if (!meta) return null;

      if (cardMetaCache.size >= MAX_CARD_META_CACHE) {
        const oldest = cardMetaCache.keys().next().value;
        if (oldest) cardMetaCache.delete(oldest);
      }
      cardMetaCache.set(videoId, { meta, fetchedAt: Date.now() });
      return meta;
    } catch {
      return null;
    } finally {
      cardMetaInFlight.delete(videoId);
    }
  })();

  cardMetaInFlight.set(videoId, promise);
  return promise;
}

/**
 * Checks YouTube's Innertube `/youtubei/v1/next` Content-ID Music shelf for videos whose
 * upload category was generic (`People & Blogs` / `Entertainment`, `category === null`),
 * bringing live `/results`, Feed, Sidebar, and `/watch` cards to 100% parity with Live Rule Sandbox.
 * Cached and in-flight-deduplicated per `videoId` so `/next` is queried at most once.
 */
export async function fetchCardMusicAttribution(
  videoId: string,
  baseMeta?: CardVideoMetadata | null
): Promise<string | null> {
  if (!videoId || !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return null;

  const cachedEntry = cardMetaCache.get(videoId);
  const currentMeta = cachedEntry?.meta ?? baseMeta ?? null;
  if (currentMeta?.category) return currentMeta.category;
  if (currentMeta?.musicAttributionChecked) return null;

  const inflight = cardMusicAttrInFlight.get(videoId);
  if (inflight) return inflight;

  const run = (async (): Promise<string | null> => {
    try {
      const nextRes = await fetchWatchNextInnertube(
        videoId,
        currentMeta
          ? {
              title: currentMeta.title,
              channelName: currentMeta.channelName,
              tags: currentMeta.tags,
            }
          : undefined,
        4500
      );
      const promotedCategory = nextRes?.category ?? null;
      const existing = cardMetaCache.get(videoId)?.meta ?? currentMeta;
      if (existing) {
        const nextTags =
          promotedCategory &&
          !existing.tags.some((t) => t.toLocaleLowerCase() === promotedCategory.toLocaleLowerCase())
            ? [...existing.tags, promotedCategory]
            : existing.tags;
        const updatedMeta: CardVideoMetadata = {
          ...existing,
          category: existing.category ?? promotedCategory,
          tags: nextTags,
          musicAttributionChecked: true,
        };
        cardMetaCache.set(videoId, { meta: updatedMeta, fetchedAt: Date.now() });
      }
      return promotedCategory;
    } catch {
      return null;
    } finally {
      cardMusicAttrInFlight.delete(videoId);
    }
  })();

  cardMusicAttrInFlight.set(videoId, run);
  return run;
}

/**
 * Fetches a YouTube thumbnail via extension host_permissions (CORS-safe) and returns a
 * base64 data URL. For standard 16:9 videos, prefers canonical `mqdefault.jpg` (320x180, ~10 KB)
 * FIRST so `/results`, Home Feed, Sidebar, and Live Rule Sandbox evaluate the exact same image
 * (eliminating `hq720.jpg` subtitle-aliasing score drops, animated `an_webp` hover frames, and
 * 10x larger image downloads), while keeping vertical `oar2.jpg` first for Shorts.
 */
async function fetchSingleImageAsBase64(candidateUrl: string): Promise<string | undefined> {
  const cached = thumbnailCache.get(candidateUrl);
  if (cached) return cached;

  try {
    const res = await fetchWithTimeout(candidateUrl, { credentials: 'omit' }, 8000);
    if (!res.ok) return undefined;
    const contentType = res.headers.get('content-type') || 'image/jpeg';
    const buf = await res.arrayBuffer();
    if (buf.byteLength === 0 || buf.byteLength > 2 * 1024 * 1024) return undefined;
    const dataUrl = `data:${contentType};base64,${arrayBufferToBase64(buf)}`;

    if (thumbnailCache.size >= MAX_THUMBNAIL_CACHE) {
      const oldestKey = thumbnailCache.keys().next().value;
      if (oldestKey) thumbnailCache.delete(oldestKey);
    }
    thumbnailCache.set(candidateUrl, dataUrl);
    return dataUrl;
  } catch {
    return undefined;
  }
}

export async function fetchThumbnailAsBase64(
  url: string,
  fallbackVideoId?: string
): Promise<string | undefined> {
  const candidates: string[] = [];
  const resolvedVid =
    fallbackVideoId && /^[a-zA-Z0-9_-]{11}$/.test(fallbackVideoId)
      ? fallbackVideoId
      : (/\/(?:vi(?:_webp)?|an_webp)\/([a-zA-Z0-9_-]{11})\//.exec(url)?.[1] ?? null);
  const isVerticalShortThumb = Boolean(url && !url.includes('/an_webp/') && /\/oar(?:2|default)?\./i.test(url));

  if (isVerticalShortThumb) {
    candidates.push(url);
  }
  if (resolvedVid) {
    const mq = `https://i.ytimg.com/vi/${resolvedVid}/mqdefault.jpg`;
    if (!candidates.includes(mq)) candidates.push(mq);
  }
  if (url && !url.includes('/an_webp/') && !candidates.includes(url)) {
    candidates.push(url);
  }
  if (resolvedVid) {
    const hq = `https://i.ytimg.com/vi/${resolvedVid}/hqdefault.jpg`;
    if (!candidates.includes(hq)) candidates.push(hq);
  }

  for (const candidateUrl of candidates) {
    const dataUrl = await fetchSingleImageAsBase64(candidateUrl);
    if (dataUrl) return dataUrl;
  }
  return undefined;
}

/**
 * Fetches the canonical cover thumbnail PLUS YouTube's built-in 25%/50%/75% mid-video keyframes
 * (`mq1.jpg`, `mq2.jpg`, `mq3.jpg` — ~4–12 KB each on `i.ytimg.com`) in parallel and deduplicates
 * identical frames, so `/results`, Home Feed, Sidebar, `/watch`, and Live Rule Sandbox all score
 * representative scenes across the video rather than relying on a single ambiguous cover frame.
 */
export async function fetchVideoThumbnailsAsBase64(
  url: string,
  fallbackVideoId?: string
): Promise<string[]> {
  const resolvedVid =
    fallbackVideoId && /^[a-zA-Z0-9_-]{11}$/.test(fallbackVideoId)
      ? fallbackVideoId
      : (/\/(?:vi(?:_webp)?|an_webp)\/([a-zA-Z0-9_-]{11})\//.exec(url)?.[1] ?? null);
  const isVerticalShortThumb = Boolean(url && !url.includes('/an_webp/') && /\/oar(?:2|default)?\./i.test(url));

  if (!resolvedVid || isVerticalShortThumb) {
    const primary = await fetchThumbnailAsBase64(url, fallbackVideoId);
    return primary ? [primary] : [];
  }

  const [primary, mq1, mq2, mq3] = await Promise.all([
    fetchThumbnailAsBase64(url, resolvedVid),
    fetchSingleImageAsBase64(`https://i.ytimg.com/vi/${resolvedVid}/mq1.jpg`),
    fetchSingleImageAsBase64(`https://i.ytimg.com/vi/${resolvedVid}/mq2.jpg`),
    fetchSingleImageAsBase64(`https://i.ytimg.com/vi/${resolvedVid}/mq3.jpg`),
  ]);

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const frame of [primary, mq1, mq2, mq3]) {
    if (frame && !seen.has(frame)) {
      seen.add(frame);
      unique.push(frame);
    }
  }
  return unique;
}

export interface FetchedCaptions {
  rawPayload: string;
  format: 'json3' | 'xml';
  languageCode: string;
}

/**
 * Fetches YouTube timedtext captions reusing the exact signed baseUrl
 * intercepted from MAIN world, watch HTML, or Innertube player API.
 */
export async function fetchCaptionsPayload(
  tracks: CaptionTrackInfo[],
  credentials: RequestCredentials = 'include'
): Promise<FetchedCaptions | null> {
  if (!tracks || tracks.length === 0) return null;
  await ensureYouTubeInnertubeHeaderRule();

  // Prefer human-authored tracks over ASR when available (stable sort keeps YouTube's default language first)
  const sorted = [...tracks].sort((a, b) => {
    const aAsr = a.kind === 'asr' ? 1 : 0;
    const bAsr = b.kind === 'asr' ? 1 : 0;
    return aAsr - bAsr;
  });

  for (const track of sorted.slice(0, 3)) {
    if (!track.baseUrl) continue;
    const hasFmt = /[?&]fmt=/.test(track.baseUrl);
    const json3Url = hasFmt ? track.baseUrl : `${track.baseUrl}&fmt=json3`;

    try {
      const res = await fetchWithTimeout(json3Url, { credentials });
      if (res.ok) {
        const text = await res.text();
        const trimmed = text.trim();
        if (trimmed.startsWith('{')) {
          return { rawPayload: text, format: 'json3', languageCode: track.languageCode };
        }
        if (trimmed.startsWith('<')) {
          return { rawPayload: text, format: 'xml', languageCode: track.languageCode };
        }
      }
    } catch {
      // Fallback to raw untouched signed URL
    }

    if (!hasFmt) {
      try {
        const res = await fetchWithTimeout(track.baseUrl, { credentials });
        if (res.ok) {
          const text = await res.text();
          const trimmed = text.trim();
          if (trimmed.length > 0) {
            return {
              rawPayload: text,
              format: trimmed.startsWith('{') ? 'json3' : 'xml',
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

interface AndroidPlayerBundle {
  title: string;
  channelName: string;
  description: string;
  tags: string[];
  tracks: CaptionTrackInfo[];
  captions: FetchedCaptions | null;
}

/**
 * Queries YouTube's Innertube ANDROID player endpoint, whose captionTrack baseUrls
 * do not require a web `pot` token (web HTML timedtext URLs return empty 0-byte bodies
 * without a browser-minted `pot`).
 */
async function fetchAndroidPlayerCaptions(
  videoId: string,
  apiKey?: string | null
): Promise<AndroidPlayerBundle | null> {
  await ensureYouTubeInnertubeHeaderRule();
  try {
    const endpoint = apiKey
      ? `https://www.youtube.com/youtubei/v1/player?key=${encodeURIComponent(apiKey)}&prettyPrint=false`
      : 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';
    const res = await fetchWithTimeout(endpoint, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        videoId,
        context: {
          client: {
            clientName: 'ANDROID',
            clientVersion: '20.10.38',
            hl: 'en',
            gl: 'US',
          },
        },
      }),
    });
    if (!res.ok) {
      diagLog?.('network', 'warn', 'caption_android_player_http_error', `ANDROID player HTTP ${res.status}`, {
        videoId,
        httpStatus: res.status,
      });
      return null;
    }
    const data = (await res.json()) as {
      playabilityStatus?: { status?: string; reason?: string };
      videoDetails?: {
        title?: string;
        author?: string;
        shortDescription?: string;
        keywords?: string[];
        isLive?: boolean;
        isLiveContent?: boolean;
      };
      microformat?: {
        playerMicroformatRenderer?: {
          description?: { simpleText?: string; runs?: Array<{ text?: string }> };
          category?: string;
        };
      };
      captions?: {
        playerCaptionsTracklistRenderer?: {
          captionTracks?: Array<{
            baseUrl?: string;
            languageCode?: string;
            kind?: string;
            name?: { simpleText?: string; runs?: Array<{ text?: string }> };
          }>;
        };
      };
    };

    const rawTracks = data.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? [];
    const tracks: CaptionTrackInfo[] = [];
    for (const t of rawTracks) {
      if (!t.baseUrl) continue;
      const name =
        t.name?.simpleText ??
        t.name?.runs?.map((r) => r.text ?? '').join('') ??
        t.languageCode ??
        'unknown';
      tracks.push({
        baseUrl: t.baseUrl,
        languageCode: t.languageCode ?? 'und',
        name,
        kind: t.kind,
      });
    }

    const captions = tracks.length > 0 ? await fetchCaptionsPayload(tracks, 'omit') : null;
    diagLog?.(
      'network',
      captions ? 'info' : 'warn',
      'caption_android_player_result',
      captions
        ? `Fetched ANDROID captions (${captions.format}, ${captions.rawPayload.length} bytes)`
        : `ANDROID player returned ${tracks.length} track(s) but no caption payload`,
      {
        videoId,
        playabilityStatus: data.playabilityStatus?.status ?? null,
        trackCount: tracks.length,
        hasCaptions: Boolean(captions),
        captionFormat: captions?.format ?? null,
        captionBytes: captions?.rawPayload.length ?? 0,
        languageCode: captions?.languageCode ?? tracks[0]?.languageCode ?? null,
      }
    );
    const androidMicroDesc =
      data.microformat?.playerMicroformatRenderer?.description?.simpleText ??
      data.microformat?.playerMicroformatRenderer?.description?.runs
        ?.map((r) => r.text ?? '')
        .join('') ??
      '';
    const androidDescRaw = (data.videoDetails?.shortDescription || androidMicroDesc || '').trim();
    const androidTags = Array.isArray(data.videoDetails?.keywords)
      ? data.videoDetails.keywords
          .filter((k): k is string => typeof k === 'string' && Boolean(k.trim()))
          .map((k) => k.trim())
          .slice(0, 40)
      : [];
    const androidCategory = normalizeYouTubeCategoryTag(
      data.microformat?.playerMicroformatRenderer?.category
    );
    if (
      androidCategory &&
      !androidTags.some((t) => t.toLocaleLowerCase() === androidCategory.toLocaleLowerCase())
    ) {
      androidTags.push(androidCategory);
    }
    if (
      (data.videoDetails?.isLive || data.videoDetails?.isLiveContent) &&
      !androidTags.some((t) => t.toLocaleLowerCase() === 'live')
    ) {
      androidTags.push('Live');
    }
    return {
      title: data.videoDetails?.title?.trim() ?? '',
      channelName: data.videoDetails?.author?.trim() ?? '',
      description: androidDescRaw.length > 3000 ? androidDescRaw.slice(0, 3000) : androidDescRaw,
      tags: androidTags,
      tracks,
      captions,
    };
  } catch (err) {
    diagLog?.('network', 'warn', 'caption_android_player_exception', 'ANDROID player fetch threw', {
      videoId,
      error: err instanceof Error ? err : String(err),
    });
    return null;
  }
}

const WEB_INNERTUBE_CONTEXT = {
  client: {
    clientName: 'WEB',
    clientVersion: '2.20250101.00.00',
    hl: 'en',
    gl: 'US',
  },
};

async function fetchWatchNextInnertube(
  videoId: string,
  fallbackMeta?: { title?: string; channelName?: string; tags?: string[] },
  timeoutMs = 7000
): Promise<{
  title: string;
  channelName: string;
  description: string;
  category: string | null;
  transcriptParams: string | null;
} | null> {
  await ensureYouTubeInnertubeHeaderRule();
  try {
    const res = await fetchWithTimeout(
      'https://www.youtube.com/youtubei/v1/next?prettyPrint=false',
      {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          videoId,
          context: WEB_INNERTUBE_CONTEXT,
        }),
      },
      timeoutMs
    );
    if (!res.ok) return null;
    const json = await res.json();
    const details = extractWatchNextDetails(json);
    const transcriptParams = findTranscriptParamsDeep(json);
    const category = extractVerifiedMusicCategoryFromInitialData(
      json,
      details.title || fallbackMeta?.title || '',
      details.channelName || fallbackMeta?.channelName || '',
      fallbackMeta?.tags ?? []
    );
    if (!details.title && !details.description && !transcriptParams && !category) return null;
    return {
      title: details.title,
      channelName: details.channelName,
      description:
        details.description.length > 3000 ? details.description.slice(0, 3000) : details.description,
      category,
      transcriptParams,
    };
  } catch {
    return null;
  }
}

async function fetchTranscriptInnertubeFromSw(
  apiKey: string | null,
  context: unknown,
  params: string
): Promise<CaptionCue[] | null> {
  await ensureYouTubeInnertubeHeaderRule();
  try {
    const endpoint = apiKey
      ? `https://www.youtube.com/youtubei/v1/get_transcript?key=${encodeURIComponent(apiKey)}&prettyPrint=false`
      : 'https://www.youtube.com/youtubei/v1/get_transcript?prettyPrint=false';
    const res = await fetchWithTimeout(endpoint, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ context: context ?? WEB_INNERTUBE_CONTEXT, params }),
    });
    if (!res.ok) return null;
    const json = await res.json();
    const cues = extractCuesFromTranscriptResponse(json);
    return cues.length > 0 ? cues : null;
  } catch {
    return null;
  }
}

export interface WatchCaptionsFallbackResult {
  tracks?: CaptionTrackInfo[];
  rawPayload?: string;
  format?: 'json3' | 'xml';
  cues?: CaptionCue[];
  languageCode?: string;
}

/**
 * Service-worker-side fallback caption extractor for /watch pages so caption
 * filtering starts immediately even before YouTube's player fetches /api/timedtext.
 */
export async function fetchWatchCaptionsFallback(
  videoId: string
): Promise<WatchCaptionsFallbackResult | null> {
  let parsed: ParsedWatchHtml | null = null;
  try {
    const res = await fetchWithTimeout(
      `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
      {
        credentials: 'include',
      },
      10000
    );
    if (res.ok) {
      const html = await res.text();
      parsed = parseYouTubeWatchHtml(html);

      if (parsed.captionTracks.length > 0) {
        const payload = await fetchCaptionsPayload(parsed.captionTracks, 'include');
        if (payload) {
          return {
            tracks: parsed.captionTracks,
            rawPayload: payload.rawPayload,
            format: payload.format,
            languageCode: payload.languageCode,
          };
        }
      }
    }
  } catch {
    // Fall through to Innertube ANDROID player fallback
  }

  // Primary reliable fallback: Innertube ANDROID player tracks work without web `pot` tokens
  const androidBundle = await fetchAndroidPlayerCaptions(videoId, parsed?.innertubeApiKey);
  if (androidBundle?.captions) {
    return {
      tracks: androidBundle.tracks,
      rawPayload: androidBundle.captions.rawPayload,
      format: androidBundle.captions.format,
      languageCode: androidBundle.captions.languageCode,
    };
  }

  if (parsed?.transcriptParams && parsed.innertubeApiKey && parsed.innertubeContext) {
    const cues = await fetchTranscriptInnertubeFromSw(
      parsed.innertubeApiKey,
      parsed.innertubeContext,
      parsed.transcriptParams
    );
    if (cues && cues.length > 0) {
      return {
        tracks: parsed.captionTracks,
        cues,
        languageCode: parsed.captionTracks[0]?.languageCode,
      };
    }
  }

  if (parsed && parsed.captionTracks.length > 0) {
    return { tracks: parsed.captionTracks };
  }
  return androidBundle && androidBundle.tracks.length > 0 ? { tracks: androidBundle.tracks } : null;
}

export interface FetchedYouTubeVideoBundle {
  videoId: string;
  title: string;
  channelName: string;
  description?: string;
  tags?: string[];
  category?: string;
  isLive?: boolean;
  thumbnailUrl: string;
  thumbnailBase64?: string;
  thumbnailFramesBase64?: string[];
  rawCaptionPayload?: string;
  captionFormat?: 'json3' | 'xml';
  captionCues?: CaptionCue[];
  captionLanguage?: string;
}

export interface FetchVideoBundleOptions {
  /** Whether to fetch timedtext/Innertube captions (skip when rule does not scan watch captions) */
  includeCaptions?: boolean;
}

/**
 * Fetches full YouTube video metadata (title, channel, description, tags, native 16:9 thumbnail,
 * and optionally captions) locally from youtube.com / i.ytimg.com for the Advanced Mode Live Rule Sandbox URL tester.
 */
export async function fetchYouTubeVideoBundle(
  urlOrId: string,
  options: FetchVideoBundleOptions = {}
): Promise<FetchedYouTubeVideoBundle | { error: string }> {
  const includeCaptions = options.includeCaptions ?? true;
  const videoId = extractVideoIdFromInput(urlOrId);
  if (!videoId) {
    return {
      error: 'Could not recognize a YouTube video ID from that URL (try a youtube.com/watch?v=... or youtu.be/... link).',
    };
  }

  const cachedEntry = videoBundleCache.get(videoId);
  if (
    cachedEntry &&
    Date.now() - cachedEntry.fetchedAt < VIDEO_BUNDLE_CACHE_TTL_MS &&
    (!includeCaptions || cachedEntry.hasCaptionsFetched)
  ) {
    return cachedEntry.bundle;
  }

  const isShortsInput = /\/shorts\//i.test(urlOrId);
  const thumbnailUrl = `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`;
  const fetchThumbCandidate = isShortsInput
    ? `https://i.ytimg.com/vi/${videoId}/oar2.jpg`
    : thumbnailUrl;
  const thumbFramesPromise = fetchVideoThumbnailsAsBase64(fetchThumbCandidate, videoId);

  let title = '';
  let channelName = '';
  let description = '';
  let tags: string[] = [];
  let category: string | null = null;
  let isLive = false;
  let rawCaptionPayload: string | undefined;
  let captionFormat: 'json3' | 'xml' | undefined;
  let captionCues: CaptionCue[] | undefined;
  let captionLanguage: string | undefined;
  let parsedWatch: ParsedWatchHtml | null = null;
  const applyCategoryTag = (nextCategory?: string | null) => {
    if (!nextCategory) return;
    if (!category) category = nextCategory;
    if (!tags.some((t) => t.toLocaleLowerCase() === nextCategory.toLocaleLowerCase())) {
      tags.push(nextCategory);
    }
  };

  // 1. Primary metadata lookup shared 100% with Live Feed / Search / Sidebar (`WEB` /youtubei/v1/player + cache).
  //    Unlike `GET /watch?v=...`, JSON Innertube POST requests never HTTP-302 redirect to `consent.youtube.com`,
  //    ensuring Sandbox always receives descriptions, tags, and YouTube categories consistently with live pages.
  const cardMeta = await fetchVideoMetadataForCard(videoId);
  if (cardMeta) {
    title = cardMeta.title;
    channelName = cardMeta.channelName;
    description = cardMeta.description;
    tags = [...cardMeta.tags];
    category = cardMeta.category;
    isLive = cardMeta.isLive;
  }

  // 2. Fetch watch HTML only when captions are requested or metadata fields are still missing
  if (includeCaptions || !title || !channelName || (!description && tags.length === 0)) {
    try {
      const res = await fetchWithTimeout(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, {
        credentials: 'include',
      });
      if (res.ok) {
        const html = await res.text();
        parsedWatch = parseYouTubeWatchHtml(html);
        if (!title && parsedWatch.title) title = parsedWatch.title;
        if (!channelName && parsedWatch.channelName) channelName = parsedWatch.channelName;
        if (!description && parsedWatch.description) description = parsedWatch.description;
        if (tags.length === 0 && parsedWatch.tags.length > 0) tags = parsedWatch.tags;
        applyCategoryTag(parsedWatch.category);
        if (!isLive && parsedWatch.isLive) isLive = true;

        if (includeCaptions && parsedWatch.captionTracks.length > 0) {
          const fetched = await fetchCaptionsPayload(parsedWatch.captionTracks, 'include');
          if (fetched) {
            rawCaptionPayload = fetched.rawPayload;
            captionFormat = fetched.format;
            captionLanguage = fetched.languageCode;
          }
        }
      }
    } catch {
      // Fall through to Innertube /next, ANDROID player, and oEmbed fallbacks
    }
  }

  // 3. Innertube ANDROID player fallback for captions (or missing metadata)
  if ((includeCaptions && !rawCaptionPayload) || !title || !channelName || (!description && tags.length === 0)) {
    const androidBundle = await fetchAndroidPlayerCaptions(videoId, parsedWatch?.innertubeApiKey);
    if (androidBundle) {
      if (!title && androidBundle.title) title = androidBundle.title;
      if (!channelName && androidBundle.channelName) channelName = androidBundle.channelName;
      if (!description && androidBundle.description) description = androidBundle.description;
      if (tags.length === 0 && androidBundle.tags.length > 0) tags = androidBundle.tags;
      if (includeCaptions && !rawCaptionPayload && androidBundle.captions) {
        rawCaptionPayload = androidBundle.captions.rawPayload;
        captionFormat = androidBundle.captions.format;
        captionLanguage = androidBundle.captions.languageCode;
      }
    }
  }

  // 4. Innertube /next enrichment:
  //    - Checks Content-ID Music attribution when upload category was generic/missing (e.g. "People & Blogs")
  //    - Fetches /get_transcript params if watch captions are enabled and still missing
  let transcriptParams = parsedWatch?.transcriptParams ?? null;
  const needNextForCaptions = Boolean(
    includeCaptions && !rawCaptionPayload && (!transcriptParams || (!title && !description))
  );
  const needNextForCategory = Boolean(!category && !parsedWatch);
  if (needNextForCaptions || needNextForCategory) {
    const nextRes = await fetchWatchNextInnertube(videoId, { title, channelName, tags });
    if (nextRes) {
      if (!title && nextRes.title) title = nextRes.title;
      if (!channelName && nextRes.channelName) channelName = nextRes.channelName;
      if (!description && nextRes.description) description = nextRes.description;
      applyCategoryTag(nextRes.category);
      if (!transcriptParams && nextRes.transcriptParams) {
        transcriptParams = nextRes.transcriptParams;
      }
    }
  }
  if (includeCaptions && !rawCaptionPayload && transcriptParams) {
    const cues = await fetchTranscriptInnertubeFromSw(
      parsedWatch?.innertubeApiKey ?? null,
      parsedWatch?.innertubeContext ?? WEB_INNERTUBE_CONTEXT,
      transcriptParams
    );
    if (cues && cues.length > 0) {
      captionCues = cues;
      captionLanguage = parsedWatch?.captionTracks[0]?.languageCode;
    }
  }

  // Fallback to YouTube oEmbed if watch HTML didn't expose videoDetails (e.g. consent screen)
  if (!title || !channelName) {
    try {
      const oembedRes = await fetchWithTimeout(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(
          `https://www.youtube.com/watch?v=${videoId}`
        )}&format=json`,
        { credentials: 'omit' }
      );
      if (oembedRes.ok) {
        const data = (await oembedRes.json()) as { title?: string; author_name?: string };
        if (!title && data.title) title = data.title;
        if (!channelName && data.author_name) channelName = data.author_name;
      }
    } catch {
      // Ignore
    }
  }

  const thumbnailFramesBase64 = await thumbFramesPromise;
  const thumbnailBase64 = thumbnailFramesBase64[0];

  diagLog?.(
    'network',
    title || thumbnailBase64 ? 'info' : 'warn',
    'video_bundle_fetched',
    `Fetched video bundle for sandbox test`,
    {
      videoId,
      includeCaptions,
      hasTitle: Boolean(title),
      hasChannel: Boolean(channelName),
      hasDescription: Boolean(description),
      tagsCount: tags.length,
      hasThumb: Boolean(thumbnailBase64),
      hasCaptions: Boolean(rawCaptionPayload || (captionCues && captionCues.length > 0)),
      captionFormat: captionFormat ?? (captionCues ? 'cues' : null),
      captionBytes: rawCaptionPayload?.length ?? 0,
      captionLanguage: captionLanguage ?? null,
    }
  );

  if (!title && !thumbnailBase64) {
    return {
      error: `Failed to fetch video details for ${videoId}. Make sure the video is public and reachable.`,
    };
  }

  const bundle: FetchedYouTubeVideoBundle = {
    videoId,
    title: title || videoId,
    channelName,
    description: description || undefined,
    tags: tags.length > 0 ? tags : undefined,
    category: category ?? undefined,
    isLive: isLive || undefined,
    thumbnailUrl,
    thumbnailBase64,
    thumbnailFramesBase64: thumbnailFramesBase64.length > 0 ? thumbnailFramesBase64 : undefined,
    rawCaptionPayload,
    captionFormat,
    captionCues,
    captionLanguage,
  };

  if (videoBundleCache.size >= MAX_VIDEO_BUNDLE_CACHE) {
    const oldest = videoBundleCache.keys().next().value;
    if (oldest) videoBundleCache.delete(oldest);
  }
  videoBundleCache.set(videoId, {
    bundle,
    hasCaptionsFetched: includeCaptions,
    fetchedAt: Date.now(),
  });

  return bundle;
}
