const ALLOWED_YOUTUBE_NAV_HOSTS: ReadonlyMap<string, string> = new Map([
  ['youtube.com', 'youtube.com'],
  ['www.youtube.com', 'www.youtube.com'],
  ['m.youtube.com', 'm.youtube.com'],
  ['music.youtube.com', 'music.youtube.com'],
  ['youtu.be', 'youtu.be'],
]);

/**
 * Validates and normalizes a YouTube navigation URL (video, Shorts, channel, playlist)
 * before assigning it to an anchor `href`. Rejects non-HTTPS schemes (such as `javascript:`,
 * `data:`, or `http:`), protocol-relative external hosts, and non-YouTube hostnames.
 */
export function sanitizeYouTubeNavigationUrl(rawUrl?: string | null): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
    return null;
  }
  try {
    const parsed = new URL(trimmed, 'https://www.youtube.com');
    if (parsed.protocol !== 'https:') return null;
    const canonicalHost = ALLOWED_YOUTUBE_NAV_HOSTS.get(parsed.hostname.toLowerCase());
    if (!canonicalHost) return null;
    const safePath = parsed.pathname.startsWith('/') ? parsed.pathname : `/${parsed.pathname}`;
    if (safePath.startsWith('//') || safePath.startsWith('/\\')) return null;
    return `https://${canonicalHost}${safePath}${parsed.search}${parsed.hash}`;
  } catch {
    return null;
  }
}

/**
 * Validates a YouTube thumbnail or animated hover-preview image URL before assigning it to
 * an `<img src>` attribute.
 */
export function sanitizeYouTubeMediaUrl(rawUrl?: string | null): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    const isAllowedHost =
      host === 'i.ytimg.com' ||
      /^i\d+\.ytimg\.com$/.test(host) ||
      host.endsWith('.ytimg.com') ||
      host.endsWith('.ggpht.com') ||
      host.endsWith('.googleusercontent.com');
    if (!isAllowedHost) return null;
    return parsed.href;
  } catch {
    return null;
  }
}
