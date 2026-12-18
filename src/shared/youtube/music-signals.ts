import { isYouTubeMusicUrl, YOUTUBE_MUSIC_CHANNEL_ID, YT_VIDEO_ID_RE } from './yt-node-helpers';

const MUSIC_ATTRIBUTION_FORMAT_REGEX =
  /\b(?:lyrics?|lyric|testo|letras?|paroles|karaoke|instrumental|acoustic|cover|remix|mashup|medley|playlist|soundtrack|ost|sped\s+up|slowed|reverb|nightcore|unplugged|album)\b|歌詞/iu;

function normalizeMusicMatchText(text: string): string {
  return text
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function containsNormalizedTerm(haystack: string, needle: string, minLen: number): boolean {
  if (!haystack || !needle || needle.length < minLen) return false;
  return ` ${haystack} `.includes(` ${needle} `);
}

/**
 * Extracts YouTube's language-independent Content-ID Music shelf (`iconName: "MUSIC"` or
 * `browseId: "UC-9-kyTW8ZkZNDHQJ6FgpwQ"`) from `ytInitialData` / `/youtubei/v1/next` and returns
 * `'Music'` ONLY when verified against the video title/channel or compilation markers, preventing
 * non-music vlogs with incidental background music credits from being mislabeled as Music.
 */
export function extractVerifiedMusicCategoryFromInitialData(
  initialData: unknown,
  title: string,
  channelName: string,
  tags: string[] = []
): string | null {
  if (!initialData || typeof initialData !== 'object') return null;

  const tracks: Array<{ title: string; artist: string }> = [];
  const pushTrack = (trackTitle: unknown, artist: unknown) => {
    const cleanTitle = typeof trackTitle === 'string' ? trackTitle.trim() : '';
    const cleanArtist = typeof artist === 'string' ? artist.trim() : '';
    if (cleanTitle || cleanArtist) {
      tracks.push({ title: cleanTitle, artist: cleanArtist });
    }
  };

  const hasMusicFooterRef = (node: unknown, depth = 0): boolean => {
    if (!node || typeof node !== 'object' || depth > 10) return false;
    if (Array.isArray(node)) return node.some((item) => hasMusicFooterRef(item, depth + 1));
    const obj = node as Record<string, unknown>;
    if (
      obj.iconName === 'MUSIC' ||
      obj.iconName === 'YOUTUBE_MUSIC' ||
      obj.browseId === YOUTUBE_MUSIC_CHANNEL_ID
    ) {
      return true;
    }
    if (typeof obj.url === 'string') {
      if (isYouTubeMusicUrl(obj.url)) {
        return true;
      }
    }
    for (const key of Object.keys(obj)) {
      if (hasMusicFooterRef(obj[key], depth + 1)) return true;
    }
    return false;
  };

  const walk = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 14) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (obj.horizontalCardListRenderer && typeof obj.horizontalCardListRenderer === 'object') {
      const hcl = obj.horizontalCardListRenderer as {
        cards?: Array<{ videoAttributeViewModel?: { title?: unknown; subtitle?: unknown } }>;
        footerButton?: unknown;
      };
      if (Array.isArray(hcl.cards) && hcl.cards.length > 0 && hasMusicFooterRef(hcl.footerButton)) {
        for (const card of hcl.cards) {
          if (card?.videoAttributeViewModel) {
            pushTrack(card.videoAttributeViewModel.title, card.videoAttributeViewModel.subtitle);
          }
        }
      }
    }
    if (
      obj.videoAttributesSectionViewModel &&
      typeof obj.videoAttributesSectionViewModel === 'object'
    ) {
      const vas = obj.videoAttributesSectionViewModel as {
        videoAttributeViewModels?: Array<{
          videoAttributeViewModel?: { title?: unknown; subtitle?: unknown };
          title?: unknown;
          subtitle?: unknown;
        }>;
        footerButton?: unknown;
      };
      if (
        Array.isArray(vas.videoAttributeViewModels) &&
        vas.videoAttributeViewModels.length > 0 &&
        hasMusicFooterRef(vas.footerButton)
      ) {
        for (const card of vas.videoAttributeViewModels) {
          const vm = card?.videoAttributeViewModel ?? card;
          if (vm) {
            pushTrack(vm.title, vm.subtitle);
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
  if (tracks.length === 0) return null;

  const normTitle = normalizeMusicMatchText(title);
  const normChannel = normalizeMusicMatchText(channelName);
  const matchesVideoIdentity = tracks.some((t) => {
    const nt = normalizeMusicMatchText(t.title);
    const na = normalizeMusicMatchText(t.artist);
    return (
      containsNormalizedTerm(normTitle, nt, 4) ||
      containsNormalizedTerm(normChannel, nt, 4) ||
      containsNormalizedTerm(normTitle, na, 3) ||
      containsNormalizedTerm(normChannel, na, 3)
    );
  });

  if (matchesVideoIdentity) return 'Music';

  if (
    tracks.length >= 2 &&
    MUSIC_ATTRIBUTION_FORMAT_REGEX.test([title, ...tags].join(' '))
  ) {
    return 'Music';
  }

  return null;
}

const CARD_CONTAINER_RENDERER_KEYS = [
  'videoRenderer',
  'compactVideoRenderer',
  'gridVideoRenderer',
  'playlistVideoRenderer',
  'playlistPanelVideoRenderer',
  'lockupViewModel',
] as const;

const SKIP_MUSIC_SCAN_KEYS = new Set([
  'responseContext',
  'trackingParams',
  'clickTrackingParams',
  'loggingDirectives',
  'serviceTrackingParams',
  'topbar',
  'hotkeyDialog',
  'menu',
  'overflowMenu',
  'actionMenu',
  'engagementPanels',
]);

const SKIP_INSIDE_CARD_MUSIC_KEYS = new Set([
  'relatedResults',
  'secondaryResults',
]);

function hasCardMusicSignal(cardNode: unknown, cardVideoId: string): boolean {
  const visited = new Set<object>();
  let budget = 0;

  const inspect = (node: unknown, depth: number): boolean => {
    if (!node || typeof node !== 'object' || depth > 16 || budget > 600) return false;
    if (visited.has(node as object)) return false;
    visited.add(node as object);
    budget++;

    if (Array.isArray(node)) {
      for (const item of node) {
        if (inspect(item, depth + 1)) return true;
      }
      return false;
    }

    const rec = node as Record<string, unknown>;
    if (
      rec.iconType === 'MUSIC' ||
      rec.iconType === 'AUDIO_BADGE' ||
      rec.imageName === 'MUSIC' ||
      rec.style === 'BADGE_STYLE_TYPE_VERIFIED_ARTIST'
    ) {
      return true;
    }
    const clientResource = rec.clientResource as { imageName?: unknown } | undefined;
    if (clientResource?.imageName === 'MUSIC') {
      return true;
    }
    const we = rec.watchEndpoint as { videoId?: unknown; playlistId?: unknown } | undefined;
    if (
      we &&
      we.videoId === cardVideoId &&
      typeof we.playlistId === 'string' &&
      we.playlistId === `RD${cardVideoId}`
    ) {
      return true;
    }

    for (const key of Object.keys(rec)) {
      if (SKIP_MUSIC_SCAN_KEYS.has(key) || SKIP_INSIDE_CARD_MUSIC_KEYS.has(key)) continue;
      if (depth > 0 && CARD_CONTAINER_RENDERER_KEYS.includes(key as (typeof CARD_CONTAINER_RENDERER_KEYS)[number])) {
        continue;
      }
      const val = rec[key];
      if (val && typeof val === 'object' && inspect(val, depth + 1)) {
        return true;
      }
    }
    return false;
  };

  return inspect(cardNode, 0);
}

/**
 * Scans YouTube `ytInitialData`, `/youtubei/v1/search`, `/browse`, `/next`, or Polymer card data
 * for language-independent card-level Music indicators:
 *   - Thumbnail `♪` time-status/badge icons (`iconType: "MUSIC"`, `clientResource.imageName: "MUSIC"`)
 *   - Official Artist Channel owner badges (`AUDIO_BADGE` / `BADGE_STYLE_TYPE_VERIFIED_ARTIST`)
 *   - Single-track YouTube Music radio endpoints (`watchEndpoint.playlistId === "RD" + videoId`)
 */
export function extractMusicVideoIdsFromYouTubeData(
  root: unknown,
  targetVideoId?: string
): Set<string> {
  const out = new Set<string>();
  if (!root || typeof root !== 'object') return out;
  const visited = new Set<object>();
  let steps = 0;

  const resolveCardVideoId = (rec: Record<string, unknown>, isLockup: boolean): string | null => {
    if (typeof rec.videoId === 'string' && YT_VIDEO_ID_RE.test(rec.videoId)) {
      return rec.videoId;
    }
    if (isLockup && typeof rec.contentId === 'string' && YT_VIDEO_ID_RE.test(rec.contentId)) {
      const ctype = rec.contentType;
      if (!ctype || ctype === 'LOCKUP_CONTENT_TYPE_VIDEO') {
        return rec.contentId;
      }
    }
    return null;
  };

  const walk = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 28 || steps > 40000) return;
    if (targetVideoId && out.has(targetVideoId)) return;
    if (visited.has(node as object)) return;
    visited.add(node as object);
    steps++;

    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }

    const rec = node as Record<string, unknown>;
    // Only treat the root object itself (`depth === 0`) as a direct card renderer (for single-card
    // Polymer data inspection). At `depth > 0` inside full ytInitialData / /browse / /search / /next
    // payloads, strictly inspect known card container keys so non-card wrappers (e.g. watch endpoints)
    // can never inherit a music icon from unrelated nested/sibling subtrees.
    if (depth === 0) {
      const directCardId = resolveCardVideoId(rec, Boolean(rec.contentId));
      if (directCardId && (!targetVideoId || directCardId === targetVideoId)) {
        if (hasCardMusicSignal(rec, directCardId)) {
          out.add(directCardId);
          if (targetVideoId && directCardId === targetVideoId) return;
        }
      }
    }

    for (const key of CARD_CONTAINER_RENDERER_KEYS) {
      const cardObj = rec[key];
      if (cardObj && typeof cardObj === 'object' && !Array.isArray(cardObj)) {
        const vid = resolveCardVideoId(
          cardObj as Record<string, unknown>,
          key === 'lockupViewModel'
        );
        if (vid && (!targetVideoId || vid === targetVideoId)) {
          if (hasCardMusicSignal(cardObj, vid)) {
            out.add(vid);
            if (targetVideoId && vid === targetVideoId) return;
          }
        }
      }
    }

    for (const key of Object.keys(rec)) {
      if (SKIP_MUSIC_SCAN_KEYS.has(key)) continue;
      const val = rec[key];
      if (val && typeof val === 'object') walk(val, depth + 1);
    }
  };

  walk(root, 0);
  return out;
}
