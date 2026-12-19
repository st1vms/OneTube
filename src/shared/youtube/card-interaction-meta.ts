import { readYtTextNode, YT_VIDEO_ID_RE } from './yt-node-helpers';

const VALID_CHANNEL_PATH_RE = /^\/(?:@[^/?#\s]+|channel\/UC[A-Za-z0-9_-]{16,}|c\/[^/?#\s]+|user\/[^/?#\s]+)/;

/**
 * Normalizes a relative or absolute YouTube channel href to a canonical
 * `https://www.youtube.com/...` URL, rejecting non-YouTube origins and non-channel paths.
 */
export function normalizeYouTubeChannelUrl(rawHref?: string | null): string | undefined {
  if (!rawHref || typeof rawHref !== 'string') return undefined;
  const trimmed = rawHref.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed, 'https://www.youtube.com');
    if (
      parsed.protocol !== 'https:' ||
      (parsed.hostname !== 'www.youtube.com' &&
        parsed.hostname !== 'youtube.com' &&
        parsed.hostname !== 'm.youtube.com')
    ) {
      return undefined;
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    if (!VALID_CHANNEL_PATH_RE.test(cleanPath)) {
      return undefined;
    }
    return `https://www.youtube.com${cleanPath}`;
  } catch {
    return undefined;
  }
}

/**
 * Validates YouTube's animated WebP hover preview URL (`https://i.ytimg.com/an_webp/...`).
 */
export function normalizeYouTubeAnimatedPreviewUrl(rawUrl?: string | null): string | undefined {
  if (!rawUrl || typeof rawUrl !== 'string') return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol !== 'https:' ||
      (parsed.hostname !== 'i.ytimg.com' && parsed.hostname !== 'i9.ytimg.com') ||
      !parsed.pathname.startsWith('/an_webp/')
    ) {
      return undefined;
    }
    return parsed.toString();
  } catch {
    return undefined;
  }
}

export interface ExtractedCardInteractionMeta {
  channelUrl?: string;
  animatedPreviewUrl?: string;
  descriptionSnippet?: string;
  isLive?: boolean;
  isAgeRestricted?: boolean;
}

function preferChannelUrl(
  prev: string | undefined,
  next: string | undefined
): string | undefined {
  if (!next) return prev;
  if (!prev) return next;
  // Prefer cleaner /@handle URL over /channel/UC... when both are seen for the same video
  if (next.includes('/@') && !prev.includes('/@')) return next;
  return prev;
}

function readChannelUrlFromEndpointNode(node: unknown, maxDepth = 6): string | undefined {
  if (!node || typeof node !== 'object') return undefined;
  const seen = new Set<object>();
  let steps = 0;
  let fallbackChannelIdUrl: string | undefined;

  const walk = (cur: unknown, depth: number): string | undefined => {
    if (!cur || typeof cur !== 'object' || depth > maxDepth || steps > 120) return undefined;
    if (seen.has(cur as object)) return undefined;
    seen.add(cur as object);
    steps++;
    if (Array.isArray(cur)) {
      for (let i = 0; i < Math.min(cur.length, 8); i++) {
        const hit = walk(cur[i], depth + 1);
        if (hit) return hit;
      }
      return undefined;
    }
    const obj = cur as Record<string, unknown>;
    if (typeof obj.canonicalBaseUrl === 'string') {
      const norm = normalizeYouTubeChannelUrl(obj.canonicalBaseUrl);
      if (norm) return norm;
    }
    if (typeof obj.url === 'string') {
      const norm = normalizeYouTubeChannelUrl(obj.url);
      if (norm) return norm;
    }
    if (!fallbackChannelIdUrl && typeof obj.browseId === 'string' && /^UC[A-Za-z0-9_-]{16,}$/.test(obj.browseId)) {
      fallbackChannelIdUrl = `https://www.youtube.com/channel/${obj.browseId}`;
    }
    for (const key of Object.keys(obj)) {
      if (key === 'trackingParams' || key === 'loggingDirectives' || key === 'clickTrackingParams') {
        continue;
      }
      const val = obj[key];
      if (val && typeof val === 'object') {
        const hit = walk(val, depth + 1);
        if (hit) return hit;
      }
    }
    return undefined;
  };

  return walk(node, 0) ?? fallbackChannelIdUrl;
}

function readAnimatedPreviewFromCardNode(cardObj: Record<string, unknown>): string | undefined {
  // 1. Classic renderers: richThumbnail.movingThumbnailRenderer.movingThumbnailDetails.thumbnails
  const richThumb = cardObj.richThumbnail as
    | {
        movingThumbnailRenderer?: {
          movingThumbnailDetails?: { thumbnails?: Array<{ url?: unknown }> };
        };
      }
    | undefined;
  const movingThumbs = richThumb?.movingThumbnailRenderer?.movingThumbnailDetails?.thumbnails;
  if (Array.isArray(movingThumbs)) {
    for (let i = movingThumbs.length - 1; i >= 0; i--) {
      const norm = normalizeYouTubeAnimatedPreviewUrl(
        typeof movingThumbs[i]?.url === 'string' ? (movingThumbs[i].url as string) : undefined
      );
      if (norm) return norm;
    }
  }

  // 2. Modern lockupViewModel: contentImage.thumbnailViewModel.overlays[*].animatedThumbnailOverlayViewModel
  const overlays = (
    cardObj.contentImage as
      | { thumbnailViewModel?: { overlays?: unknown[] } }
      | undefined
  )?.thumbnailViewModel?.overlays;
  if (Array.isArray(overlays)) {
    for (const ov of overlays) {
      if (!ov || typeof ov !== 'object') continue;
      const sources = (
        ov as {
          animatedThumbnailOverlayViewModel?: {
            thumbnail?: { sources?: Array<{ url?: unknown }> };
          };
        }
      ).animatedThumbnailOverlayViewModel?.thumbnail?.sources;
      if (Array.isArray(sources)) {
        for (let i = sources.length - 1; i >= 0; i--) {
          const norm = normalizeYouTubeAnimatedPreviewUrl(
            typeof sources[i]?.url === 'string' ? (sources[i].url as string) : undefined
          );
          if (norm) return norm;
        }
      }
    }
  }
  return undefined;
}

const CARD_INTERACTION_RENDERER_KEYS = new Set([
  'lockupViewModel',
  'videoRenderer',
  'compactVideoRenderer',
  'gridVideoRenderer',
  'playlistVideoRenderer',
  'playlistPanelVideoRenderer',
]);

const LIVE_BADGE_LABEL_RE =
  /^(?:live|live now|dal vivo|en direct|en vivo|ao vivo|прямой эфир|ライブ|라이브)$/i;
const AGE_RESTRICTED_BADGE_LABEL_RE = /^(?:18\+|age[- ]restricted|vm18|18\s*y\+)$/i;

function readDescriptionSnippetFromCardNode(cardObj: Record<string, unknown>): string | undefined {
  const detailed = cardObj.detailedMetadataSnippets;
  if (Array.isArray(detailed)) {
    for (const item of detailed) {
      if (!item || typeof item !== 'object') continue;
      const snippetObj = item as { snippetText?: unknown };
      const text = readYtTextNode(snippetObj.snippetText ?? item);
      if (text) return text.slice(0, 500);
    }
  }
  const direct = readYtTextNode(cardObj.descriptionSnippet);
  if (direct) return direct.slice(0, 500);
  return undefined;
}

function readCardBadgesFromCardNode(cardObj: Record<string, unknown>): {
  isLive?: boolean;
  isAgeRestricted?: boolean;
} {
  let isLive = false;
  let isAgeRestricted = false;

  const inspectBadgeMeta = (style?: unknown, label?: unknown, iconType?: unknown) => {
    const s = typeof style === 'string' ? style.toUpperCase() : '';
    const icon = typeof iconType === 'string' ? iconType.toUpperCase() : '';
    const text = readYtTextNode(label);
    if (
      s === 'BADGE_STYLE_TYPE_LIVE_NOW' ||
      s === 'LIVE' ||
      s === 'THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE' ||
      icon === 'LIVE' ||
      (text && LIVE_BADGE_LABEL_RE.test(text))
    ) {
      isLive = true;
    }
    if (
      s === 'BADGE_STYLE_TYPE_AGE_RESTRICTED' ||
      (text && AGE_RESTRICTED_BADGE_LABEL_RE.test(text))
    ) {
      isAgeRestricted = true;
    }
  };

  const badges = cardObj.badges;
  if (Array.isArray(badges)) {
    for (const b of badges) {
      if (!b || typeof b !== 'object') continue;
      const mbr = (b as { metadataBadgeRenderer?: Record<string, unknown> }).metadataBadgeRenderer;
      if (!mbr) continue;
      const iconObj = mbr.icon as { iconType?: unknown } | undefined;
      inspectBadgeMeta(mbr.style, mbr.label, iconObj?.iconType);
    }
  }

  const overlays = cardObj.thumbnailOverlays;
  if (Array.isArray(overlays)) {
    for (const ov of overlays) {
      if (!ov || typeof ov !== 'object') continue;
      const tsr = (ov as { thumbnailOverlayTimeStatusRenderer?: Record<string, unknown> })
        .thumbnailOverlayTimeStatusRenderer;
      if (!tsr) continue;
      inspectBadgeMeta(tsr.style, tsr.text, undefined);
    }
  }

  const contentImage = cardObj.contentImage as
    | {
        thumbnailViewModel?: {
          overlays?: Array<{
            thumbnailOverlayBadgeViewModel?: {
              thumbnailBadges?: Array<{
                thumbnailBadgeViewModel?: {
                  badgeStyle?: unknown;
                  text?: unknown;
                  icon?: { sources?: Array<{ clientResource?: { imageName?: unknown } }> };
                };
              }>;
            };
          }>;
        };
      }
    | undefined;
  const vmOverlays = contentImage?.thumbnailViewModel?.overlays;
  if (Array.isArray(vmOverlays)) {
    for (const ov of vmOverlays) {
      const tbList = ov?.thumbnailOverlayBadgeViewModel?.thumbnailBadges;
      if (!Array.isArray(tbList)) continue;
      for (const tb of tbList) {
        const vm = tb?.thumbnailBadgeViewModel;
        if (!vm) continue;
        inspectBadgeMeta(vm.badgeStyle, vm.text, undefined);
      }
    }
  }

  return {
    isLive: isLive || undefined,
    isAgeRestricted: isAgeRestricted || undefined,
  };
}

/**
 * Extracts per-`videoId` interactive card metadata (`channelUrl`, `animatedPreviewUrl`,
 * `descriptionSnippet`, `isLive`, `isAgeRestricted`) directly from YouTube `ytInitialData`,
 * `/browse`, `/search`, `/next`, or Polymer card data with zero additional network requests.
 */
export function extractCardInteractionMetaFromYouTubeData(
  root: unknown,
  fallbackVideoId?: string
): Map<string, ExtractedCardInteractionMeta> {
  const out = new Map<string, ExtractedCardInteractionMeta>();
  if (!root || typeof root !== 'object') return out;

  const mergeEntry = (videoId: string, incoming: ExtractedCardInteractionMeta) => {
    if (!YT_VIDEO_ID_RE.test(videoId)) return;
    if (
      !incoming.channelUrl &&
      !incoming.animatedPreviewUrl &&
      !incoming.descriptionSnippet &&
      !incoming.isLive &&
      !incoming.isAgeRestricted
    ) {
      return;
    }
    const prev = out.get(videoId);
    const nextChannel = preferChannelUrl(prev?.channelUrl, incoming.channelUrl);
    const nextPreview = incoming.animatedPreviewUrl ?? prev?.animatedPreviewUrl;
    const nextSnippet =
      (incoming.descriptionSnippet?.length ?? 0) > (prev?.descriptionSnippet?.length ?? 0)
        ? incoming.descriptionSnippet
        : prev?.descriptionSnippet;
    const nextIsLive = Boolean(prev?.isLive || incoming.isLive) || undefined;
    const nextIsAgeRestricted =
      Boolean(prev?.isAgeRestricted || incoming.isAgeRestricted) || undefined;
    out.set(videoId, {
      channelUrl: nextChannel,
      animatedPreviewUrl: nextPreview,
      descriptionSnippet: nextSnippet,
      isLive: nextIsLive,
      isAgeRestricted: nextIsAgeRestricted,
    });
  };

  const inspectCardObject = (cardObj: Record<string, unknown>, inheritedVid?: string) => {
    const rawVid =
      typeof cardObj.videoId === 'string' && YT_VIDEO_ID_RE.test(cardObj.videoId)
        ? cardObj.videoId
        : typeof cardObj.contentId === 'string' && YT_VIDEO_ID_RE.test(cardObj.contentId)
          ? cardObj.contentId
          : inheritedVid && YT_VIDEO_ID_RE.test(inheritedVid)
            ? inheritedVid
            : undefined;
    if (!rawVid) return;

    const animatedPreviewUrl = readAnimatedPreviewFromCardNode(cardObj);
    const descriptionSnippet = readDescriptionSnippetFromCardNode(cardObj);
    const badgeFlags = readCardBadgesFromCardNode(cardObj);
    const lockupMeta = (
      cardObj.metadata as { lockupMetadataViewModel?: Record<string, unknown> } | undefined
    )?.lockupMetadataViewModel;
    const channelUrl =
      readChannelUrlFromEndpointNode(lockupMeta?.image) ??
      readChannelUrlFromEndpointNode(lockupMeta?.metadata) ??
      readChannelUrlFromEndpointNode(cardObj.ownerText) ??
      readChannelUrlFromEndpointNode(cardObj.longBylineText) ??
      readChannelUrlFromEndpointNode(cardObj.shortBylineText) ??
      readChannelUrlFromEndpointNode(cardObj.channelThumbnailSupportedRenderers);

    mergeEntry(rawVid, {
      channelUrl,
      animatedPreviewUrl,
      descriptionSnippet,
      isLive: badgeFlags.isLive,
      isAgeRestricted: badgeFlags.isAgeRestricted,
    });
  };

  const visited = new Set<object>();
  let steps = 0;

  const walk = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 18 || steps > 12000) return;
    if (visited.has(node as object)) return;
    visited.add(node as object);
    steps++;

    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }

    const obj = node as Record<string, unknown>;
    if (
      ('contentImage' in obj && 'metadata' in obj) ||
      ('richThumbnail' in obj && ('videoId' in obj || 'ownerText' in obj || 'longBylineText' in obj)) ||
      (fallbackVideoId &&
        depth <= 2 &&
        ('ownerText' in obj || 'longBylineText' in obj || 'lockupMetadataViewModel' in obj))
    ) {
      inspectCardObject(obj, depth <= 2 ? fallbackVideoId : undefined);
    }

    for (const key of Object.keys(obj)) {
      if (
        key === 'responseContext' ||
        key === 'trackingParams' ||
        key === 'clickTrackingParams' ||
        key === 'loggingDirectives' ||
        key === 'serviceTrackingParams' ||
        key === 'topbar' ||
        key === 'frameworkUpdates' ||
        key === 'playerResponse'
      ) {
        continue;
      }
      const val = obj[key];
      if (!val || typeof val !== 'object') continue;
      if (CARD_INTERACTION_RENDERER_KEYS.has(key) && !Array.isArray(val)) {
        inspectCardObject(val as Record<string, unknown>, fallbackVideoId);
        continue;
      }
      walk(val, depth + 1);
    }
  };

  walk(root, 0);
  return out;
}
