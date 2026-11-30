/**
 * Utilities for extracting, sanitizing, and chunking YouTube video/Shorts descriptions
 * and tags so they add high-signal topical matching with minimal boilerplate false positives.
 */

const PLATFORM_SPAM_TAGS = new Set([
  'short',
  'shorts',
  'ytshort',
  'ytshorts',
  'youtubeshort',
  'youtubeshorts',
  'youtube',
  'viral',
  'viralshorts',
  'viralvideos',
  'viralvideo',
  'fyp',
  'fypシ',
  'foryou',
  'foryoupage',
  'trending',
  'trendingshorts',
  'trendingvideo',
  'explore',
  'explorepage',
  'reels',
  'reel',
  'subscribe',
  'sub',
  'like',
  'share',
  'comment',
  'video',
  'videos',
  'feed',
  'shortsfeed',
  'algorithm',
  'tiktok',
  'instagram',
  'instareels',
  'new',
  'latest',
  'official',
]);

const BOILERPLATE_LINE_PATTERNS: readonly RegExp[] = [
  /\b(?:copyright\s+disclaimer|section\s+107|fair\s+use|all\s+rights?\s+reserved)\b/i,
  /\b(?:business\s+inquir(?:y|ies)|for\s+business|sponsorships?|collab(?:oration)?s?\s*:|contact\s+me\s*:)\b/i,
  /\b(?:affiliate\s+links?|amazon\s+associates?|commission\s+at\s+no\s+extra\s+cost|paid\s+promotion)\b/i,
  /\b(?:music\s+(?:provided|licensed|used|credits?|courtesy)\b|background\s+music\b|(?:intro|outro)\s+(?:music|song|track)s?\b|songs?\s+used\b|tracks?\s+used\b|music\s+in\s+this\s+video\b|licensed\s+to\s+youtube\s+by\b|epidemic\s+sound|artlist\.io|audio\s+library|ncs\s+release)\b/i,
  /^(?:background\s+music|bgm|music\s+by|audio\s+by|soundtrack\s+used|ost\s+used|music\s*(?:&|and|\/)\s*sfx)\b/i,
  /^(?:follow\s+(?:me|us)|connect\s+with\s+(?:me|us)|social\s+media|my\s+socials?|links?\s*:|gear\s+i\s+use|equipment\s*:|camera\s+gear|chapters?\s*:|timestamps?\s*:|credits?\s*:)\b/i,
  /^(?:instagram|tiktok|twitter|x|facebook|snapchat|discord|twitch|patreon|paypal|venmo|cashapp|spotify|soundcloud|bandcamp|apple\s+music|linktree|merch|shop|store|website|music|song|songs|track|tracks|bgm|ost|audio|soundtrack)\s*[:|\-–—]?\s*$/i,
  /^(?:intro|outro|introduction|conclusion|credits?)\s*[:|\-–—]?\s*$/i,
  /^(?:please\s+)?(?:don'?t\s+forget\s+to\s+)?(?:like|subscribe|hit\s+the\s+bell|turn\s+on\s+notifications|comment\s+below|thanks?\s+for\s+watching)\b/i,
  /^(?:provided\s+to\s+youtube\s+by|auto-generated\s+by\s+youtube)\b/i,
  /^℗(?=\s|$)/,
  /^released\s+on:\s*\d{4}-\d{2}-\d{2}\b/i,
];

const URL_REGEX = /(?:https?:\/\/|www\.)\S+/gi;
const EMAIL_REGEX = /\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/g;
const TIMESTAMP_REGEX = /(?:^|\s)\d{1,2}:\d{2}(?::\d{2})?(?=\s|$|[-–—])/g;
const HASHTAG_REGEX = /#([\p{L}\p{N}_]{2,40})/gu;

const GENERIC_YOUTUBE_CATEGORIES = new Set([
  'people & blogs',
  'entertainment',
]);

/**
 * Returns YouTube's authoritative microformat category (e.g. "Music", "Gaming", "Sports")
 * as a clean metadata tag while skipping overly generic catch-all categories.
 */
export function normalizeYouTubeCategoryTag(category?: string | null): string | null {
  if (!category || typeof category !== 'string') return null;
  const trimmed = category.replace(/\s+/g, ' ').trim();
  if (!trimmed || trimmed.length > 48) return null;
  if (GENERIC_YOUTUBE_CATEGORIES.has(trimmed.toLocaleLowerCase())) return null;
  return trimmed;
}

const YOUTUBE_MUSIC_CHANNEL_ID = 'UC-9-kyTW8ZkZNDHQJ6FgpwQ';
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
    if (!node || typeof node !== 'object' || depth > 8) return false;
    if (Array.isArray(node)) return node.some((item) => hasMusicFooterRef(item, depth + 1));
    const obj = node as Record<string, unknown>;
    if (obj.iconName === 'MUSIC' || obj.browseId === YOUTUBE_MUSIC_CHANNEL_ID) return true;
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

const MAX_CLEAN_TAGS = 30;
const MAX_TAG_LENGTH = 60;
const MAX_DESCRIPTION_LINES = 16;
const MAX_LINE_LENGTH = 220;
const MAX_DESCRIPTION_SUMMARY_CHARS = 360;
const MAX_TAGS_SEMANTIC_CHARS = 240;

function normalizeTagKey(tag: string): string {
  return tag
    .replace(/^#+/, '')
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toLocaleLowerCase()
    .replace(/[^a-z0-9\p{L}\p{N}]+/gu, '');
}

function isSpamTag(tag: string): boolean {
  const key = normalizeTagKey(tag);
  if (!key || key.length < 2) return true;
  if (/^\d{4}$/.test(key)) return true; // Bare year tags like "2025", "2026"
  return PLATFORM_SPAM_TAGS.has(key);
}

/**
 * Extracts non-spam hashtags from text (description or title) without the leading `#`.
 */
export function extractHashtagsFromText(text?: string | null): string[] {
  if (!text) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const cleaned = text.replace(URL_REGEX, ' ');
  for (const match of cleaned.matchAll(HASHTAG_REGEX)) {
    const raw = match[1]?.trim();
    if (!raw || raw.length > MAX_TAG_LENGTH) continue;
    if (isSpamTag(raw)) continue;
    const key = normalizeTagKey(raw);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(raw);
    }
  }
  return out;
}

/**
 * Combines explicit YouTube video tags (`videoDetails.keywords`) with non-spam `#hashtags`
 * found in the description, removing duplicates and platform-meta spam tags.
 */
export function sanitizeVideoTags(rawTags?: string[], rawDescription?: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();

  const pushTag = (raw: string) => {
    if (out.length >= MAX_CLEAN_TAGS) return;
    const trimmed = raw
      .replace(/^#+/, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!trimmed || trimmed.length > MAX_TAG_LENGTH) return;
    if (isSpamTag(trimmed)) return;
    const key = normalizeTagKey(trimmed);
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(trimmed);
  };

  if (Array.isArray(rawTags)) {
    for (const t of rawTags) {
      if (typeof t === 'string') pushTag(t);
    }
  }
  if (rawDescription) {
    for (const ht of extractHashtagsFromText(rawDescription)) {
      pushTag(ht);
    }
  }
  return out;
}

export interface SanitizedDescription {
  /** Clean short description lines/sentences safe for per-line deterministic matching */
  lines: string[];
  /** Concise top-of-description summary (<= 360 chars) for MiniLM semantic embedding */
  summaryText: string;
}

function splitLongLine(line: string, maxLen: number): string[] {
  if (line.length <= maxLen) return [line];
  const sentences = line.split(/(?<=[.!?।。！？])\s+/u).filter(Boolean);
  const chunks: string[] = [];
  let buf = '';
  for (const s of sentences) {
    if (s.length > maxLen) {
      if (buf) {
        chunks.push(buf);
        buf = '';
      }
      for (let i = 0; i < s.length; i += maxLen) {
        chunks.push(s.slice(i, i + maxLen).trim());
      }
      continue;
    }
    if (!buf) {
      buf = s;
    } else if (buf.length + 1 + s.length <= maxLen) {
      buf = `${buf} ${s}`;
    } else {
      chunks.push(buf);
      buf = s;
    }
  }
  if (buf) chunks.push(buf);
  return chunks.filter(Boolean);
}

/**
 * Strips URLs, emails, timestamps, copyright/promo boilerplate, and generic viral hashtags
 * from a YouTube description so matching focuses on actual topic content.
 */
export function sanitizeVideoDescription(rawDescription?: string | null): SanitizedDescription {
  if (!rawDescription || !rawDescription.trim()) {
    return { lines: [], summaryText: '' };
  }

  const rawLines = rawDescription.split(/\r?\n/);
  const lines: string[] = [];
  const seenLines = new Set<string>();

  for (const rawLine of rawLines) {
    if (lines.length >= MAX_DESCRIPTION_LINES) break;
    const trimmedRaw = rawLine.trim();
    if (!trimmedRaw) continue;
    if (BOILERPLATE_LINE_PATTERNS.some((re) => re.test(trimmedRaw))) continue;

    // Strip URLs, emails, timestamps, and generic spam hashtags
    let cleaned = trimmedRaw
      .replace(URL_REGEX, ' ')
      .replace(EMAIL_REGEX, ' ')
      .replace(TIMESTAMP_REGEX, ' ')
      .replace(HASHTAG_REGEX, (full, tag: string) => (isSpamTag(tag) ? ' ' : full))
      .replace(/\s+/g, ' ')
      .trim();

    if (!cleaned || cleaned.length < 3) continue;
    // Skip lines that became bare social labels once URLs were stripped (e.g. "Instagram:" or "Follow me:")
    if (BOILERPLATE_LINE_PATTERNS.some((re) => re.test(cleaned))) continue;
    // Pure hashtag-only lines (e.g. "#daftpunk #justice #electro ...") are already extracted into `tags`
    // by `sanitizeVideoTags()` — skip them from prose `lines` so hashtag dumps cannot bypass SEO tag weighting.
    const withoutHashtags = cleaned.replace(HASHTAG_REGEX, '').replace(/\s+/g, ' ').trim();
    if (!withoutHashtags || !/[\p{L}\p{N}]/u.test(withoutHashtags)) continue;
    // Also strip trailing SEO hashtag clusters (3+ consecutive hashtags at end of a prose line)
    cleaned = cleaned.replace(/(?:\s+#[\p{L}\p{N}_]{2,40}){3,}\s*$/u, '').trim();
    if (!cleaned || cleaned.length < 3) continue;
    // Skip lines that are ONLY punctuation/emojis/separators
    if (!/[\p{L}\p{N}]/u.test(cleaned)) continue;

    for (const chunk of splitLongLine(cleaned, MAX_LINE_LENGTH)) {
      if (lines.length >= MAX_DESCRIPTION_LINES) break;
      const dedupKey = chunk.toLocaleLowerCase();
      if (seenLines.has(dedupKey)) continue;
      seenLines.add(dedupKey);
      lines.push(chunk);
    }
  }

  // Build concise semantic summary from the top lines (excluding pure hashtag-only lines,
  // since hashtags are scored cleanly in the tags vector!).
  const proseParts: string[] = [];
  let charBudget = 0;
  for (const line of lines) {
    const withoutHashtags = line.replace(HASHTAG_REGEX, '').replace(/\s+/g, ' ').trim();
    if (withoutHashtags.length < 6) continue;
    if (charBudget + withoutHashtags.length > MAX_DESCRIPTION_SUMMARY_CHARS) {
      const remaining = MAX_DESCRIPTION_SUMMARY_CHARS - charBudget;
      if (remaining >= 40) {
        proseParts.push(withoutHashtags.slice(0, remaining).trim());
      }
      break;
    }
    proseParts.push(withoutHashtags);
    charBudget += withoutHashtags.length + 2;
  }

  return {
    lines,
    summaryText: proseParts.join('. '),
  };
}

/**
 * Formats sanitized tags into a compact comma-separated summary for MiniLM semantic embedding,
 * deduplicating repeated words across multi-tag SEO permutations so distinctive topic terms
 * (e.g. "lyrics", "acoustic", "gameplay") are preserved instead of getting crowded out.
 */
export function buildTagsSemanticText(tags: string[]): string {
  if (!tags || tags.length === 0) return '';
  const seenWords = new Set<string>();
  const picked: string[] = [];
  let len = 0;

  for (const rawTag of tags) {
    const clean = rawTag.replace(/\s+/g, ' ').trim();
    if (!clean) continue;

    const rawWords = clean.split(/[\s,]+/).filter(Boolean);
    const unseenWords: string[] = [];
    for (const word of rawWords) {
      const stripped = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
      const key = normalizeTagKey(stripped || word);
      if (!key) continue;
      if (!seenWords.has(key)) {
        seenWords.add(key);
        unseenWords.push(stripped || word);
      }
    }

    if (unseenWords.length === 0) continue;
    const candidate =
      unseenWords.length >= rawWords.length * 0.6 ? clean : unseenWords.join(' ');
    const addition = picked.length === 0 ? candidate.length : candidate.length + 2;
    if (len + addition > MAX_TAGS_SEMANTIC_CHARS) {
      if (MAX_TAGS_SEMANTIC_CHARS - len < 8) break;
      continue;
    }
    picked.push(candidate);
    len += addition;
  }

  return picked.join(', ');
}

/**
 * Strips non-speech closed-caption / ASR sound & stage cues across all languages
 * (e.g. `[Music]`, `[संगीत]`, `[Applause]`, `[Música]`, `［音楽］`, `【음악】`, `♪`, `>>`)
 * while preserving actual spoken words and sung lyrics. Returns `''` if only cues or
 * punctuation remain.
 */
export function stripCaptionStageCues(text: string): string {
  if (!text) return '';
  const cleaned = text
    .replace(/\[[^\]]{1,48}\]|［[^］]{1,48}］|【[^】]{1,48}】/g, ' ')
    .replace(/[♪♫♬♩]+/g, ' ')
    .replace(/(?:^|\s)>>+(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || !/[\p{L}\p{N}]/u.test(cleaned)) {
    return '';
  }
  return cleaned;
}

/**
 * Lightweight FNV-1a hash of sanitized description summary + tags text for cache invalidation
 * when a video transitions from title-only (Feed) to full metadata (Shorts/Watch).
 */
export function computeDescriptionCacheHash(summaryText: string, tagsText: string): string {
  const input = `${summaryText}|${tagsText}`;
  if (input === '|') return '';
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}
