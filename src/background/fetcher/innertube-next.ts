import {
  appendUniqueChaptersToDescription,
  extractStructuredVideoInfoFromInitialData,
  extractVerifiedMusicCategoryFromInitialData,
  extractYouTubeResponseIdentity,
} from '../../shared/description-utils';
import type { CaptionCue, StructuredVideoInfoItem } from '../../shared/types';
import {
  buildInnertubeUrl,
  ensureYouTubeInnertubeHeaderRule,
  getWebInnertubeContext,
} from './dnr-policy';
import { fetchWithTimeout } from './fetcher-context';
import { youtubeRequestLimiter, type YouTubeRequestPriority } from './rate-limiter';
import {
  extractCuesFromTranscriptResponse,
  extractWatchNextDetails,
  findTranscriptParamsDeep,
} from './watch-html-parser';

export async function fetchWatchNextInnertube(
  videoId: string,
  fallbackMeta?: { title?: string; channelName?: string; tags?: string[]; category?: string | null },
  timeoutMs = 7000,
  options?: {
    priority?: YouTubeRequestPriority;
    tabBudgetKey?: string;
    allowCookieFallback?: boolean;
  }
): Promise<{
  title: string;
  channelName: string;
  description: string;
  category: string | null;
  structuredInfo: StructuredVideoInfoItem[];
  hashtags: string[];
  chapters: string[];
  transcriptParams: string | null;
} | null> {
  await ensureYouTubeInnertubeHeaderRule();
  const priority = options?.priority ?? 'background';
  const allowCookieFallback = options?.allowCookieFallback === true;
  const endpoint = buildInnertubeUrl('/youtubei/v1/next');
  const body = JSON.stringify({
    videoId,
    context: getWebInnertubeContext(),
  });
  const gated = await youtubeRequestLimiter.run(
    { priority, tabBudgetKey: options?.tabBudgetKey },
    async () => {
      try {
        let res = await fetchWithTimeout(
          endpoint,
          {
            method: 'POST',
            credentials: 'omit',
            headers: { 'content-type': 'application/json' },
            body,
          },
          timeoutMs
        );
        if (res.status === 429 || res.status === 503) {
          youtubeRequestLimiter.recordRateLimit(res.status, res.headers.get('retry-after'));
          return null;
        }
        if (!res.ok && allowCookieFallback) {
          res = await fetchWithTimeout(
            endpoint,
            {
              method: 'POST',
              credentials: 'include',
              headers: { 'content-type': 'application/json' },
              body,
            },
            timeoutMs
          );
          if (res.status === 429 || res.status === 503) {
            youtubeRequestLimiter.recordRateLimit(res.status, res.headers.get('retry-after'));
            return null;
          }
        }
        if (res.status === 401 || res.status === 403) {
          youtubeRequestLimiter.recordAuthBlock(`next_http_${res.status}`);
          return null;
        }
        if (!res.ok) return null;
        const json = await res.json();
        const nextIdentity = extractYouTubeResponseIdentity(json, { ignorePlayerResponse: true });
        if (nextIdentity.videoId && nextIdentity.videoId !== videoId) {
          return null;
        }
        youtubeRequestLimiter.recordSuccess();
        const details = extractWatchNextDetails(json);
        const transcriptParams = findTranscriptParamsDeep(json);
        const structured = extractStructuredVideoInfoFromInitialData(json, {
          category: fallbackMeta?.category,
          expectedVideoId: videoId,
          expectedTitle: details.title || fallbackMeta?.title || null,
        });
        const verifiedMusicCategory = extractVerifiedMusicCategoryFromInitialData(
          json,
          details.title || fallbackMeta?.title || '',
          details.channelName || fallbackMeta?.channelName || '',
          fallbackMeta?.tags ?? []
        );
        const category = verifiedMusicCategory ?? structured.fallbackCategory;
        const description = appendUniqueChaptersToDescription(
          details.description,
          structured.chapters,
          3000
        );
        if (
          !details.title &&
          !description &&
          !transcriptParams &&
          !category &&
          structured.items.length === 0 &&
          structured.hashtags.length === 0 &&
          structured.chapters.length === 0
        ) {
          return null;
        }
        return {
          title: details.title,
          channelName: details.channelName,
          description,
          category,
          structuredInfo: structured.items,
          hashtags: structured.hashtags,
          chapters: structured.chapters,
          transcriptParams,
        };
      } catch {
        return null;
      }
    }
  );
  return gated.ok ? gated.value : null;
}

export async function fetchTranscriptInnertubeFromSw(
  apiKey: string | null,
  context: unknown,
  params: string,
  options?: { allowCookieFallback?: boolean }
): Promise<CaptionCue[] | null> {
  await ensureYouTubeInnertubeHeaderRule();
  const endpoint = buildInnertubeUrl('/youtubei/v1/get_transcript', apiKey);
  const modes: readonly RequestCredentials[] =
    options?.allowCookieFallback === true ? ['omit', 'include'] : ['omit'];

  for (const credentials of modes) {
    try {
      const res = await fetchWithTimeout(endpoint, {
        method: 'POST',
        credentials,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ context: context ?? getWebInnertubeContext(), params }),
      });
      if (res.status === 429 || res.status === 503) {
        youtubeRequestLimiter.recordRateLimit(res.status, res.headers.get('retry-after'));
        return null;
      }
      if (!res.ok) continue;
      const json = await res.json();
      const cues = extractCuesFromTranscriptResponse(json);
      if (cues.length > 0) return cues;
    } catch {
      // Try next credentials mode
    }
  }
  return null;
}
