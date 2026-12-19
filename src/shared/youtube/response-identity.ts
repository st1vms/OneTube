import { readYtTextNode, YT_VIDEO_ID_RE } from './yt-node-helpers';

export const SKIP_STRUCTURED_INFO_KEYS = new Set([
  'secondaryResults',
  'relatedResults',
  'watchNextFeed',
  'comments',
  'liveChat',
  'topbar',
  'hotkeyDialog',
  'menu',
  'overflowMenu',
  'actionMenu',
  'responseContext',
  'trackingParams',
  'clickTrackingParams',
  'loggingDirectives',
  'serviceTrackingParams',
  'videoDescriptionMusicSectionRenderer',
  'merchandiseShelfRenderer',
  'productMetadata',
  'donationShelfRenderer',
  'ticketShelfRenderer',
  'offerModuleRenderer',
  'reelWatchSequence',
  'unserializedPrefetchData',
  'entries',
  'richGridRenderer',
  'reelWatchEndpoint',
  'replacementEndpoint',
  'sequenceContinuation',
  'reelCarouselViewModel',
]);

export interface YouTubeResponseIdentity {
  videoId: string | null;
  title: string | null;
  accessibilityLabel: string | null;
  channelName: string | null;
}

export function normalizeVideoTitleForIdentity(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLocaleLowerCase();
}

export function titlesMatchForIdentity(a?: string | null, b?: string | null): boolean {
  const na = normalizeVideoTitleForIdentity(a);
  const nb = normalizeVideoTitleForIdentity(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const trimEllipsis = (s: string) => s.replace(/(?:\.\.\.|…)+$/u, '').trim();
  if (/(?:\.\.\.|…)$/u.test(na)) {
    const prefix = trimEllipsis(na);
    if (prefix.length >= 12 && nb.startsWith(prefix)) return true;
  }
  if (/(?:\.\.\.|…)$/u.test(nb)) {
    const prefix = trimEllipsis(nb);
    if (prefix.length >= 12 && na.startsWith(prefix)) return true;
  }
  return false;
}

export function extractStructuredDescriptionPanelHeader(sd: unknown): {
  title: string;
  channelName: string;
} {
  if (!sd || typeof sd !== 'object') return { title: '', channelName: '' };
  const items = (sd as { items?: unknown[] }).items;
  if (!Array.isArray(items)) return { title: '', channelName: '' };
  let title = '';
  let channelName = '';
  for (const rawItem of items) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const item = rawItem as {
      videoTitleHeaderViewModel?: { videoTitle?: unknown; title?: unknown };
      videoDescriptionHeaderRenderer?: { title?: unknown; channel?: unknown };
    };
    if (!title && item.videoTitleHeaderViewModel) {
      title =
        readYtTextNode(item.videoTitleHeaderViewModel.videoTitle) ||
        readYtTextNode(item.videoTitleHeaderViewModel.title);
    }
    if (item.videoDescriptionHeaderRenderer) {
      if (!title) {
        title = readYtTextNode(item.videoDescriptionHeaderRenderer.title);
      }
      if (!channelName) {
        channelName = readYtTextNode(item.videoDescriptionHeaderRenderer.channel);
      }
    }
    if (title && channelName) break;
  }
  return { title, channelName };
}

/**
 * Extracts authoritative identity signals owned directly by a YouTube `ytInitialData`,
 * `/youtubei/v1/next`, or `/youtubei/v1/reel/reel_item_watch` response — strictly avoiding
 * multi-video containers (`secondaryResults`, `entries`, `unserializedPrefetchData`,
 * `richGridRenderer` audio-pivot grids, `nextItemButton`/`prevItemButton`).
 */
export function extractYouTubeResponseIdentity(
  resp: unknown,
  options?: { ignorePlayerResponse?: boolean }
): YouTubeResponseIdentity {
  const empty: YouTubeResponseIdentity = {
    videoId: null,
    title: null,
    accessibilityLabel: null,
    channelName: null,
  };
  if (!resp || typeof resp !== 'object') return empty;

  const obj = resp as {
    playerResponse?: {
      videoDetails?: { videoId?: unknown; title?: unknown; author?: unknown };
    };
    currentVideoEndpoint?: {
      watchEndpoint?: { videoId?: unknown };
      reelWatchEndpoint?: { videoId?: unknown };
    };
    replacementEndpoint?: {
      reelWatchEndpoint?: { videoId?: unknown };
    };
    engagementPanels?: unknown[];
    contents?: unknown;
    overlay?: {
      reelPlayerOverlayRenderer?: {
        menu?: unknown;
        likeButton?: unknown;
        metapanel?: unknown;
        reelPlayerHeaderSupportedRenderers?: {
          reelPlayerHeaderRenderer?: {
            reelTitleText?: unknown;
            channelTitleText?: unknown;
            accessibility?: { accessibilityData?: { label?: unknown } };
          };
        };
      };
    };
  };

  const validId = (raw: unknown): string | null =>
    typeof raw === 'string' && YT_VIDEO_ID_RE.test(raw) ? raw : null;

  let videoId: string | null = null;
  let title: string | null = null;
  let accessibilityLabel: string | null = null;
  let channelName: string | null = null;

  if (!options?.ignorePlayerResponse && obj.playerResponse?.videoDetails) {
    const vd = obj.playerResponse.videoDetails;
    videoId = validId(vd.videoId);
    const prTitle = readYtTextNode(vd.title);
    if (prTitle) title = prTitle;
    const prChan = readYtTextNode(vd.author);
    if (prChan) channelName = prChan;
  }

  if (!videoId) {
    videoId =
      validId(obj.currentVideoEndpoint?.watchEndpoint?.videoId) ??
      validId(obj.currentVideoEndpoint?.reelWatchEndpoint?.videoId) ??
      validId(obj.replacementEndpoint?.reelWatchEndpoint?.videoId);
  }

  // Inspect own structuredDescriptionContentRenderer headers inside engagementPanels
  if (Array.isArray(obj.engagementPanels)) {
    for (const ep of obj.engagementPanels) {
      if (!ep || typeof ep !== 'object') continue;
      const sd = (
        ep as {
          engagementPanelSectionListRenderer?: {
            content?: { structuredDescriptionContentRenderer?: unknown };
          };
        }
      ).engagementPanelSectionListRenderer?.content?.structuredDescriptionContentRenderer;
      if (!sd) continue;
      const hdr = extractStructuredDescriptionPanelHeader(sd);
      if (!title && hdr.title) title = hdr.title;
      if (!channelName && hdr.channelName) channelName = hdr.channelName;
      if (title && channelName) break;
    }
  }

  // Inspect own Shorts overlay header, metapanel, feedback menu `video_id`, and likeButton target
  const overlay = obj.overlay?.reelPlayerOverlayRenderer;
  if (overlay && typeof overlay === 'object') {
    const header = overlay.reelPlayerHeaderSupportedRenderers?.reelPlayerHeaderRenderer;
    if (header && typeof header === 'object') {
      if (!title) {
        const headerTitle = readYtTextNode(header.reelTitleText);
        if (headerTitle) title = headerTitle;
      }
      if (!channelName) {
        const headerChan = readYtTextNode(header.channelTitleText);
        if (headerChan) channelName = headerChan;
      }
      const a11y = readYtTextNode(header.accessibility?.accessibilityData?.label);
      if (a11y) accessibilityLabel = a11y;
    }

    if ((!title || !channelName) && overlay.metapanel && typeof overlay.metapanel === 'object') {
      const seenMeta = new Set<object>();
      let metaSteps = 0;
      const walkMeta = (node: unknown, depth: number) => {
        if (!node || typeof node !== 'object' || depth > 8 || metaSteps > 120 || (title && channelName)) {
          return;
        }
        if (seenMeta.has(node as object)) return;
        seenMeta.add(node as object);
        metaSteps++;
        if (Array.isArray(node)) {
          for (let i = 0; i < Math.min(node.length, 12); i++) walkMeta(node[i], depth + 1);
          return;
        }
        const rec = node as Record<string, unknown>;
        if (!title && rec.shortsVideoTitleViewModel && typeof rec.shortsVideoTitleViewModel === 'object') {
          const t = readYtTextNode((rec.shortsVideoTitleViewModel as { text?: unknown }).text);
          if (t) title = t;
        }
        if (!channelName && rec.reelChannelBarViewModel && typeof rec.reelChannelBarViewModel === 'object') {
          const c = readYtTextNode((rec.reelChannelBarViewModel as { channelName?: unknown }).channelName);
          if (c) channelName = c;
        }
        for (const key of Object.keys(rec)) {
          if (key === 'trackingParams' || key === 'loggingDirectives') continue;
          const val = rec[key];
          if (val && typeof val === 'object') walkMeta(val, depth + 1);
        }
      };
      walkMeta(overlay.metapanel, 0);
    }

    if (!videoId && overlay.menu && typeof overlay.menu === 'object') {
      const seenMenu = new Set<object>();
      let menuSteps = 0;
      const walkMenu = (node: unknown, depth: number) => {
        if (!node || typeof node !== 'object' || depth > 9 || menuSteps > 140 || videoId) return;
        if (seenMenu.has(node as object)) return;
        seenMenu.add(node as object);
        menuSteps++;
        if (Array.isArray(node)) {
          for (let i = 0; i < Math.min(node.length, 16); i++) walkMenu(node[i], depth + 1);
          return;
        }
        const rec = node as Record<string, unknown>;
        if (rec.key === 'video_id') {
          const id = validId(rec.value);
          if (id) {
            videoId = id;
            return;
          }
        }
        for (const key of Object.keys(rec)) {
          if (key === 'trackingParams' || key === 'loggingDirectives') continue;
          const val = rec[key];
          if (val && typeof val === 'object') walkMenu(val, depth + 1);
        }
      };
      walkMenu(overlay.menu, 0);
    }

    if (!videoId && overlay.likeButton && typeof overlay.likeButton === 'object') {
      const seenLike = new Set<object>();
      let likeSteps = 0;
      const walkLike = (node: unknown, depth: number) => {
        if (!node || typeof node !== 'object' || depth > 6 || likeSteps > 50 || videoId) return;
        if (seenLike.has(node as object)) return;
        seenLike.add(node as object);
        likeSteps++;
        if (Array.isArray(node)) {
          for (let i = 0; i < Math.min(node.length, 8); i++) walkLike(node[i], depth + 1);
          return;
        }
        const rec = node as Record<string, unknown>;
        const target = (rec.target ?? rec.likeTarget) as { videoId?: unknown } | undefined;
        const id = validId(target?.videoId);
        if (id) {
          videoId = id;
          return;
        }
        for (const key of Object.keys(rec)) {
          if (key === 'trackingParams' || key === 'loggingDirectives') continue;
          const val = rec[key];
          if (val && typeof val === 'object') walkLike(val, depth + 1);
        }
      };
      walkLike(overlay.likeButton, 0);
    }
  }

  // Fallback for Watch `/next` / `ytInitialData`: read own `videoPrimaryInfoRenderer.title`
  if (!title && obj.contents && typeof obj.contents === 'object') {
    const seenContents = new Set<object>();
    let contentSteps = 0;
    const walkContents = (node: unknown, depth: number) => {
      if (!node || typeof node !== 'object' || depth > 8 || contentSteps > 180 || title) return;
      if (seenContents.has(node as object)) return;
      seenContents.add(node as object);
      contentSteps++;
      if (Array.isArray(node)) {
        for (let i = 0; i < Math.min(node.length, 16); i++) walkContents(node[i], depth + 1);
        return;
      }
      const rec = node as Record<string, unknown>;
      if (rec.videoPrimaryInfoRenderer && typeof rec.videoPrimaryInfoRenderer === 'object') {
        const t = readYtTextNode((rec.videoPrimaryInfoRenderer as { title?: unknown }).title);
        if (t) {
          title = t;
          return;
        }
      }
      for (const key of Object.keys(rec)) {
        if (SKIP_STRUCTURED_INFO_KEYS.has(key)) continue;
        const val = rec[key];
        if (val && typeof val === 'object') walkContents(val, depth + 1);
      }
    };
    walkContents(obj.contents, 0);
  }

  return { videoId, title, accessibilityLabel, channelName };
}

export type YouTubeResponseTargetVerdictReason =
  | 'matched_id'
  | 'matched_title'
  | 'matched_a11y'
  | 'unverified_allowed'
  | 'id_mismatch'
  | 'title_mismatch'
  | 'a11y_mismatch'
  | 'uncorroborated';

export function verifyYouTubeResponseTarget(
  resp: unknown,
  target: {
    videoId?: string | null;
    title?: string | null;
    channelName?: string | null;
  },
  options?: {
    ignorePlayerResponse?: boolean;
    requirePositiveCorroboration?: boolean;
  }
): {
  ok: boolean;
  reason: YouTubeResponseTargetVerdictReason;
  identity: YouTubeResponseIdentity;
} {
  const identity = extractYouTubeResponseIdentity(resp, {
    ignorePlayerResponse: options?.ignorePlayerResponse,
  });
  const targetId = target.videoId?.trim() || null;
  const targetTitle = target.title?.trim() || null;

  // 1. Authoritative 11-char videoId takes highest precedence (language-independent).
  if (targetId && identity.videoId) {
    if (identity.videoId !== targetId) {
      return { ok: false, reason: 'id_mismatch', identity };
    }
    return { ok: true, reason: 'matched_id', identity };
  }

  // 2. When no explicit videoId is present on the response (typical on Shorts `ytInitialData` and
  //    `yt-navigate-finish` `detail.response`), verify title / accessibility label agreement.
  if (targetTitle && identity.title) {
    if (!titlesMatchForIdentity(identity.title, targetTitle)) {
      return { ok: false, reason: 'title_mismatch', identity };
    }
    return { ok: true, reason: 'matched_title', identity };
  }

  if (targetTitle && identity.accessibilityLabel) {
    const normTitle = normalizeVideoTitleForIdentity(targetTitle);
    const normA11y = normalizeVideoTitleForIdentity(identity.accessibilityLabel);
    if (normTitle && normA11y) {
      if (!normA11y.startsWith(normTitle)) {
        return { ok: false, reason: 'a11y_mismatch', identity };
      }
      return { ok: true, reason: 'matched_a11y', identity };
    }
  }

  if (options?.requirePositiveCorroboration) {
    return { ok: false, reason: 'uncorroborated', identity };
  }
  return { ok: true, reason: 'unverified_allowed', identity };
}
