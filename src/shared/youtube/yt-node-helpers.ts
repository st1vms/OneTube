export const YOUTUBE_MUSIC_CHANNEL_ID = 'UC-9-kyTW8ZkZNDHQJ6FgpwQ';
export const YT_VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

export function isYouTubeMusicUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (lower === '/music' || lower.startsWith('/music/') || lower.startsWith('/music?')) {
    return true;
  }
  try {
    const normalized = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
    const parsed = new URL(normalized, 'https://www.youtube.com');
    const host = parsed.hostname.toLowerCase();
    if (host === 'music.youtube.com') return true;
    if (host === 'www.youtube.com' || host === 'youtube.com' || host === 'm.youtube.com') {
      const pathname = parsed.pathname.toLowerCase();
      return pathname === '/music' || pathname.startsWith('/music/');
    }
    return false;
  } catch {
    return false;
  }
}

export function isGoogleMapsUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (lower === '/maps' || lower.startsWith('/maps/') || lower.startsWith('/maps?')) {
    return true;
  }
  try {
    const normalized = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
    const parsed = new URL(normalized, 'https://www.youtube.com');
    const host = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname.toLowerCase();
    if (host === 'maps.google.com') return true;
    if (host === 'google.com' || host === 'www.google.com') {
      return pathname === '/maps' || pathname.startsWith('/maps/');
    }
    return false;
  } catch {
    return false;
  }
}

export function readYtTextNode(node: unknown): string {
  if (typeof node === 'string') return node.replace(/\s+/g, ' ').trim();
  if (!node || typeof node !== 'object') return '';
  const obj = node as {
    simpleText?: unknown;
    content?: unknown;
    runs?: Array<{ text?: unknown }>;
  };
  if (typeof obj.simpleText === 'string' && obj.simpleText.trim()) {
    return obj.simpleText.replace(/\s+/g, ' ').trim();
  }
  if (typeof obj.content === 'string' && obj.content.trim()) {
    return obj.content.replace(/\s+/g, ' ').trim();
  }
  if (Array.isArray(obj.runs)) {
    return obj.runs
      .map((r) => (typeof r?.text === 'string' ? r.text : ''))
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
  }
  return '';
}
