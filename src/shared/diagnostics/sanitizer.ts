import type {
  DiagnosticCategory,
  DiagnosticLevel,
  DiagnosticLogEntry,
  DiagnosticSource,
} from '../types';
import { SENSITIVE_URL_KEYS } from './constants';

/**
 * Classifies a YouTube pathname into a privacy-safe route bucket so diagnostic messages
 * never need to embed raw `/shorts/<videoId>` or `/@ChannelHandle` strings.
 */
export function classifyYouTubePageType(pathname: string): string {
  const clean = (pathname || '/').trim();
  if (clean === '/' || clean === '') return 'home';
  if (clean.startsWith('/results')) return 'search';
  if (clean.startsWith('/watch')) return 'watch';
  if (clean.startsWith('/shorts')) return 'shorts';
  if (clean.startsWith('/live')) return 'live';
  if (clean.startsWith('/playlist')) return 'playlist';
  if (clean.startsWith('/feed/subscriptions')) return 'subscriptions';
  if (clean.startsWith('/feed/')) return 'explore';
  if (
    clean.startsWith('/@') ||
    clean.startsWith('/channel/') ||
    clean.startsWith('/c/') ||
    clean.startsWith('/user/')
  ) {
    return 'channel';
  }
  return 'other';
}

/**
 * Strips query strings and fragments from URLs at capture time so YouTube search queries,
 * signed `pot` / `sig` timedtext tokens, client IP parameters, and API keys are never persisted into IndexedDB.
 */
export function sanitizeUrlForLog(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('data:')) {
    return `data:[omitted, ${trimmed.length} chars]`;
  }
  if (trimmed.startsWith('blob:')) {
    return 'blob:[omitted]';
  }
  try {
    const parsed = new URL(trimmed, 'https://www.youtube.com');
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    const qIdx = trimmed.indexOf('?');
    const hIdx = trimmed.indexOf('#');
    const cut =
      qIdx >= 0 && hIdx >= 0 ? Math.min(qIdx, hIdx) : qIdx >= 0 ? qIdx : hIdx >= 0 ? hIdx : -1;
    return cut >= 0 ? trimmed.slice(0, cut) : trimmed.slice(0, 120);
  }
}

function scrubInlineSecretsAndUrls(raw: string): string {
  // First strip query/hash parameters from any full URLs embedded inside error/log strings
  const withSanitizedUrls = raw.replace(/https?:\/\/[^\s"'<>)]+/gi, (match) =>
    sanitizeUrlForLog(match)
  );
  // Also scrub any standalone or relative query parameters carrying tokens, keys, IPs, or queries
  return withSanitizedUrls.replace(
    /([?&](?:key|pot|sig|signature|expire|sparams|ip|token|access_token|auth|sid|sapisid|search_query|list|v)=)[^&\s"']+/gi,
    '$1[redacted]'
  );
}

function isCaptureOmittedKey(keyName: string): boolean {
  const lower = keyName.toLowerCase();
  return (
    lower.includes('cookie') ||
    lower.includes('token') ||
    lower.includes('authorization') ||
    lower.includes('apikey') ||
    lower.includes('api_key') ||
    lower.includes('secret') ||
    lower.includes('password') ||
    lower.includes('passwd') ||
    lower.includes('sapisid') ||
    lower === 'rawcaptionpayload' ||
    lower === 'rawpayload' ||
    lower === 'captionsegments' ||
    lower === 'captiontracks' ||
    lower === 'framebase64' ||
    lower === 'thumbnailbase64' ||
    lower === 'thumbnailframesbase64' ||
    lower === 'sampleimagebase64' ||
    lower === 'sampleimagesbase64'
  );
}

function sanitizeValue(value: unknown, keyName: string, depth: number): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'boolean' || typeof value === 'number') {
    return Number.isFinite(value as number) || typeof value === 'boolean' ? value : String(value);
  }
  if (typeof value === 'string') {
    if (value.startsWith('data:')) {
      return `data:[omitted, ${value.length} chars]`;
    }
    if (value.startsWith('blob:')) {
      return 'blob:[omitted]';
    }
    if (SENSITIVE_URL_KEYS.has(keyName) || /^https?:\/\//i.test(value)) {
      return sanitizeUrlForLog(value);
    }
    const scrubbed = scrubInlineSecretsAndUrls(value);
    return scrubbed.length > 320 ? `${scrubbed.slice(0, 320)}…` : scrubbed;
  }
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
    const byteLen = 'byteLength' in value ? value.byteLength : 0;
    return `[binary ${byteLen} bytes]`;
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: sanitizeValue(value.message, 'message', depth + 1),
      stack: value.stack
        ? sanitizeValue(value.stack.split('\n').slice(0, 4).join(' | '), 'stack', depth + 1)
        : undefined,
    };
  }
  if (depth >= 5) return '[max-depth]';
  if (Array.isArray(value)) {
    const sliced = value.slice(0, 25).map((item) => sanitizeValue(item, keyName, depth + 1));
    if (value.length > 25) sliced.push(`[+${value.length - 25} more]`);
    return sliced;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    const keys = Object.keys(value as Record<string, unknown>).slice(0, 40);
    for (const k of keys) {
      if (isCaptureOmittedKey(k)) {
        out[k] = '[omitted]';
        continue;
      }
      out[k] = sanitizeValue((value as Record<string, unknown>)[k], k, depth + 1);
    }
    return out;
  }
  return String(value);
}

export function sanitizeDiagnosticData(
  data?: Record<string, unknown>
): Record<string, unknown> | undefined {
  if (!data) return undefined;
  return sanitizeValue(data, '', 0) as Record<string, unknown>;
}

export function createDiagnosticEntry(
  source: DiagnosticSource,
  category: DiagnosticCategory,
  level: DiagnosticLevel,
  event: string,
  message: string,
  data?: Record<string, unknown>
): Omit<DiagnosticLogEntry, 'id'> {
  return {
    timestamp: Date.now(),
    source,
    category,
    level,
    event,
    message: sanitizeValue(message, 'message', 0) as string,
    data: sanitizeDiagnosticData(data),
  };
}

/**
 * Lightweight batching diagnostic log buffer usable from Service Worker, Offscreen,
 * Web Worker, and Content Scripts without flooding Chrome ports or IndexedDB.
 */
export class DiagnosticBuffer {
  private readonly source: DiagnosticSource;
  private readonly onFlush: (entries: Array<Omit<DiagnosticLogEntry, 'id'>>) => void;
  private readonly flushIntervalMs: number;
  private readonly maxBatchSize: number;
  private enabled = true;
  private queue: Array<Omit<DiagnosticLogEntry, 'id'>> = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: {
    source: DiagnosticSource;
    onFlush: (entries: Array<Omit<DiagnosticLogEntry, 'id'>>) => void;
    flushIntervalMs?: number;
    maxBatchSize?: number;
  }) {
    this.source = options.source;
    this.onFlush = options.onFlush;
    this.flushIntervalMs = options.flushIntervalMs ?? 300;
    this.maxBatchSize = options.maxBatchSize ?? 25;
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.queue = [];
      if (this.timer !== null) {
        clearTimeout(this.timer);
        this.timer = null;
      }
    }
  }

  public log(
    category: DiagnosticCategory,
    level: DiagnosticLevel,
    event: string,
    message: string,
    data?: Record<string, unknown>
  ): void {
    if (!this.enabled) return;
    this.queue.push(createDiagnosticEntry(this.source, category, level, event, message, data));
    if (level === 'error' || this.queue.length >= this.maxBatchSize) {
      this.flush();
    } else if (this.timer === null) {
      this.timer = setTimeout(() => {
        this.timer = null;
        this.flush();
      }, this.flushIntervalMs);
    }
  }

  public flush(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.queue.length === 0) return;
    const batch = this.queue;
    this.queue = [];
    try {
      this.onFlush(batch);
    } catch {
      // Never let telemetry failures break extension execution
    }
  }
}
