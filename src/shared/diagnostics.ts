import type {
  ActivityLogEntry,
  DiagnosticCategory,
  DiagnosticEnvironmentSnapshot,
  DiagnosticExportBundle,
  DiagnosticExportSummary,
  DiagnosticLevel,
  DiagnosticLogEntry,
  DiagnosticRedactionMode,
  DiagnosticSource,
  Rule,
} from './types';

export const DIAGNOSTIC_DISCLAIMER_REDACTED =
  'PRIVACY NOTICE (Privacy-Safe / Redacted Export): YoutubeOne stores all diagnostic logs 100% locally on your device and never transmits data automatically. This exported file contains technical telemetry (extension version, browser/OS version, CPU/GPU/WebGPU capabilities, local AI model download & cache state, inference timings, scores, DOM/caption diagnostics, and error messages). Video IDs, titles, channel names, excerpts, and your rule names/keywords have been replaced with consistent one-way per-export pseudonyms so developers or AI agents can diagnose issues without seeing what you searched or watched. Cookies, tokens, signed URLs, and full transcripts are never logged. Please review this file before sharing it.';

export const DIAGNOSTIC_DISCLAIMER_FULL =
  'PRIVACY NOTICE (Full / Unredacted Content Export): YoutubeOne stores all diagnostic logs 100% locally on your device and never transmits data automatically. You opted to include unredacted video IDs, titles, channel names, short matched excerpts, and rule names/keywords in addition to technical telemetry (browser/OS version, GPU/WebGPU info, model cache state, timings, scores, and errors). Cookies, auth headers, signed timedtext URLs, and full transcripts are still excluded. Please review this file carefully before sharing it with developers or AI agents.';

const SENSITIVE_ID_KEYS = new Set(['videoId', 'videoid']);
const SENSITIVE_CHANNEL_KEYS = new Set(['channelName', 'channel', 'sampleChannel', 'author']);
const SENSITIVE_RULE_KEYS = new Set(['ruleName', 'rule']);
const SENSITIVE_TEXT_KEYS = new Set([
  'title',
  'sampleTitle',
  'sampleText',
  'matchedExcerpt',
  'excerpt',
  'captionExcerpt',
  'snippet',
  'query',
  'text',
  'keyword',
  'keywords',
]);
const SENSITIVE_URL_KEYS = new Set(['url', 'href', 'baseUrl', 'thumbnailUrl', 'sampleUrl']);

/**
 * Strips query strings and fragments from URLs at capture time so YouTube search queries,
 * signed `pot` / `sig` timedtext tokens, and API keys are never persisted into IndexedDB.
 */
export function sanitizeUrlForLog(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('data:')) {
    return `data:[omitted, ${trimmed.length} chars]`;
  }
  try {
    const parsed = new URL(trimmed, 'https://www.youtube.com');
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    const qIdx = trimmed.indexOf('?');
    return qIdx >= 0 ? trimmed.slice(0, qIdx) : trimmed.slice(0, 120);
  }
}

function sanitizeValue(value: unknown, keyName: string, depth: number): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'boolean' || typeof value === 'number') {
    return Number.isFinite(value as number) || typeof value === 'boolean' ? value : String(value);
  }
  if (typeof value === 'string') {
    if (value.startsWith('data:') && value.length > 64) {
      return `data:[omitted, ${value.length} chars]`;
    }
    if (SENSITIVE_URL_KEYS.has(keyName) || /^https?:\/\//i.test(value)) {
      return sanitizeUrlForLog(value);
    }
    // Strip inline query tokens if embedded inside a message/error string
    const scrubbed = value.replace(/([?&](?:key|pot|sig|signature|expire|sparams)=)[^&\s"']+/gi, '$1[redacted]');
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
      stack: value.stack ? sanitizeValue(value.stack.split('\n').slice(0, 4).join(' | '), 'stack', depth + 1) : undefined,
    };
  }
  if (depth >= 4) return '[max-depth]';
  if (Array.isArray(value)) {
    const sliced = value.slice(0, 20).map((item) => sanitizeValue(item, keyName, depth + 1));
    if (value.length > 20) sliced.push(`[+${value.length - 20} more]`);
    return sliced;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    const keys = Object.keys(value as Record<string, unknown>).slice(0, 24);
    for (const k of keys) {
      const lower = k.toLowerCase();
      if (lower.includes('cookie') || lower.includes('token') || lower.includes('authorization') || lower.includes('apikey')) {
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

function generateExportSalt(): string {
  try {
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      const bytes = new Uint8Array(8);
      crypto.getRandomValues(bytes);
      return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    // Fallback
  }
  return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}`;
}

function fnv1aHex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0').slice(0, 4) +
    (h2 >>> 0).toString(16).padStart(8, '0').slice(0, 4);
}

class ExportRedactor {
  private readonly salt: string;
  private readonly ruleLabelByIdOrName = new Map<string, string>();
  private nextRuleIndex = 1;

  constructor(salt: string, rules: Rule[]) {
    this.salt = salt;
    for (const r of rules) {
      const label = `rule_${this.nextRuleIndex++}`;
      this.ruleLabelByIdOrName.set(r.id, label);
      if (r.name) this.ruleLabelByIdOrName.set(r.name.toLowerCase(), label);
    }
  }

  public pseudonymize(prefix: string, raw: string): string {
    const clean = raw.trim();
    if (!clean) return '';
    return `${prefix}_${fnv1aHex(`${this.salt}:${prefix}:${clean.toLowerCase()}`)}`;
  }

  public redactRuleName(nameOrId: string): string {
    const clean = nameOrId.trim();
    if (!clean) return '';
    const existing =
      this.ruleLabelByIdOrName.get(clean) ?? this.ruleLabelByIdOrName.get(clean.toLowerCase());
    if (existing) return existing;
    return this.pseudonymize('rule', clean);
  }

  public redactText(raw: string, label: string): string {
    const clean = raw.trim();
    if (!clean) return '';
    return `[redacted ${label}, ${clean.length} chars, ${this.pseudonymize('txt', clean)}]`;
  }

  public redactData(value: unknown, keyName = ''): unknown {
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') {
      if (SENSITIVE_ID_KEYS.has(keyName)) return this.pseudonymize('vid', value);
      if (SENSITIVE_CHANNEL_KEYS.has(keyName)) return this.pseudonymize('chan', value);
      if (SENSITIVE_RULE_KEYS.has(keyName)) return this.redactRuleName(value);
      if (SENSITIVE_TEXT_KEYS.has(keyName)) return this.redactText(value, keyName);
      if (SENSITIVE_URL_KEYS.has(keyName)) return sanitizeUrlForLog(value);
      return value;
    }
    if (Array.isArray(value)) {
      return value.map((item) => this.redactData(item, keyName));
    }
    if (typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        out[k] = this.redactData(v, k);
      }
      return out;
    }
    return value;
  }
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Math.round(sorted[idx]);
}

export function buildDiagnosticExportBundle(params: {
  redactionMode: DiagnosticRedactionMode;
  environment: Omit<DiagnosticEnvironmentSnapshot, 'rules'>;
  rules: Rule[];
  recentActivity: ActivityLogEntry[];
  eventsNewestFirst: DiagnosticLogEntry[];
  saltForTests?: string;
}): DiagnosticExportBundle {
  const { redactionMode, environment, rules, recentActivity, eventsNewestFirst } = params;
  const isRedacted = redactionMode === 'redacted';
  const redactor = new ExportRedactor(params.saltForTests ?? generateExportSalt(), rules);

  // Chronological order (oldest -> newest) so an agent can read execution timelines top-down
  const chronological = [...eventsNewestFirst].sort((a, b) => a.timestamp - b.timestamp);

  const byLevel: Record<DiagnosticLevel, number> = { debug: 0, info: 0, warn: 0, error: 0 };
  const byCategory: Record<DiagnosticCategory, number> = {
    lifecycle: 0,
    model: 0,
    network: 0,
    eval: 0,
    dom: 0,
    settings: 0,
  };
  const bySource: Record<DiagnosticSource, number> = {
    sw: 0,
    offscreen: 0,
    worker: 0,
    content: 0,
    ui: 0,
  };

  let workerCrashes = 0;
  const latencies: number[] = [];
  const recentErrors: DiagnosticExportSummary['recentErrors'] = [];

  const formattedEvents: Array<DiagnosticLogEntry & { iso: string }> = chronological.map((ev) => {
    byLevel[ev.level] = (byLevel[ev.level] ?? 0) + 1;
    byCategory[ev.category] = (byCategory[ev.category] ?? 0) + 1;
    bySource[ev.source] = (bySource[ev.source] ?? 0) + 1;

    if (ev.event === 'worker_crash' || ev.event === 'worker_unhandled_rejection') {
      workerCrashes++;
    }
    const ms = ev.data?.inferenceMs;
    if (typeof ms === 'number' && Number.isFinite(ms) && ms >= 0) {
      latencies.push(ms);
    }

    const iso = new Date(ev.timestamp).toISOString();
    const redactedData = isRedacted
      ? (redactor.redactData(ev.data) as Record<string, unknown> | undefined)
      : ev.data;

    if (ev.level === 'error' || ev.level === 'warn') {
      recentErrors.push({
        iso,
        source: ev.source,
        category: ev.category,
        event: ev.event,
        message: ev.message,
      });
    }

    return {
      ...ev,
      iso,
      data: redactedData,
    };
  });

  latencies.sort((a, b) => a - b);
  const avgLatency =
    latencies.length > 0
      ? Math.round(latencies.reduce((sum, x) => sum + x, 0) / latencies.length)
      : 0;

  const formattedRules: DiagnosticEnvironmentSnapshot['rules'] = rules.map((r) => ({
    id: isRedacted ? redactor.redactRuleName(r.id) : r.id,
    name: isRedacted ? redactor.redactRuleName(r.id) : r.name,
    type: r.type,
    enabled: r.enabled,
    threshold: r.threshold,
    keywordCount: r.keywords.length,
    keywords: isRedacted
      ? r.keywords.map((k) => `${redactor.pseudonymize('kw', k)} (len=${k.length})`)
      : r.keywords,
    surfaces: r.surfaces,
    modalities: r.modalities,
  }));

  const formattedActivity: ActivityLogEntry[] = recentActivity.map((item) =>
    isRedacted
      ? {
          ...item,
          videoId: redactor.pseudonymize('vid', item.videoId),
          title: redactor.redactText(item.title, 'title'),
          channelName: item.channelName ? redactor.pseudonymize('chan', item.channelName) : '',
          ruleId: redactor.redactRuleName(item.ruleId),
          ruleName: redactor.redactRuleName(item.ruleName),
        }
      : item
  );

  return {
    schemaVersion: '1.0',
    app: 'YoutubeOne',
    exportedAt: new Date().toISOString(),
    redactionMode,
    disclaimer: isRedacted ? DIAGNOSTIC_DISCLAIMER_REDACTED : DIAGNOSTIC_DISCLAIMER_FULL,
    environment: {
      ...environment,
      rules: formattedRules,
    },
    summary: {
      totalEvents: formattedEvents.length,
      byLevel,
      byCategory,
      bySource,
      errorCount: byLevel.error,
      warnCount: byLevel.warn,
      workerCrashes,
      evalLatencyMs: {
        samples: latencies.length,
        avg: avgLatency,
        p50: percentile(latencies, 50),
        p95: percentile(latencies, 95),
        max: latencies.length > 0 ? Math.round(latencies[latencies.length - 1]) : 0,
      },
      recentErrors: recentErrors.slice(-30),
    },
    recentActivity: formattedActivity,
    events: formattedEvents,
  };
}

export function buildDiagnosticExportFilename(redactionMode: DiagnosticRedactionMode): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(
    now.getHours()
  )}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `youtubeone-diagnostics-${redactionMode}-${stamp}.json`;
}
