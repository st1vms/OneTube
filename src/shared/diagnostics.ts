import type { TranslateFn } from './i18n/interpolate';
import {
  buildActiveBuiltInEngineRules,
  hasAnyEnabledBuiltInRule,
  isBuiltInRuleId,
  isBuiltInRuleName,
} from './builtin-rules';
import {
  isChannelModalityEnabled,
  type ActivityLogEntry,
  type DiagnosticCategory,
  type DiagnosticEnvironmentSnapshot,
  type DiagnosticExportBundle,
  type DiagnosticExportSummary,
  type DiagnosticLevel,
  type DiagnosticLogEntry,
  type DiagnosticRedactionMode,
  type DiagnosticRuntimeState,
  type DiagnosticSource,
  type ExtensionSettings,
  type MatchModality,
  type MatchSource,
  type ModelStatus,
  type Rule,
} from './types';
import { fallbackClassifyKeywordVisual } from './visualizability';

export const DIAGNOSTIC_DISCLAIMER_REDACTED =
  'PRIVACY NOTICE (Privacy-Safe / Redacted Export — Default): Picalu stores activity history and diagnostic logs locally in your browser profile and never sends them anywhere automatically. This exported file contains technical and scoring telemetry (extension version & build mode, browser/OS/CPU/RAM/WebGPU capabilities, local AI model & cache inventory, settings, queue/tab state, inference timings, per-source scores, match sources, YouTube categories, DOM/network diagnostics, and error messages). Video IDs, Mix seed IDs, titles, channel names/handles, structured video info labels (game, show, podcast, course, location), matched text/tag/caption excerpts, and your custom rule names/keywords have been replaced with consistent one-way per-export pseudonyms (vid_*, chan_*, rule_*, kw_*) so developers or AI agents can trace timelines without seeing what you watched or filtered. Cookies, auth tokens, API keys, URL search queries, signed timedtext URLs, raw images/frames, and full transcripts are never logged. Please review this file before sharing it publicly.';

export const DIAGNOSTIC_DISCLAIMER_FULL =
  'PRIVACY NOTICE (Sensitive Data Opt-In — Unredacted Export): Picalu stores activity history and diagnostic logs locally in your browser profile and never sends them anywhere automatically. Because you checked the sensitive-data opt-in box, this exported file includes UNREDACTED YouTube video IDs, video titles, channel names/handles, structured video info labels (game/show/location), short matched text/tag/description/caption excerpts, and your custom topic/rule names & keywords alongside technical telemetry (browser/OS/GPU info, model cache state, settings, timings, scores, and errors). This data can reveal videos that appeared on your YouTube pages and personal topics you chose to hide or highlight—do not post unredacted exports publicly (e.g. on public GitHub issues) unless you are comfortable sharing that content. Cookies, auth headers, API keys, URL search queries, signed timedtext URLs, raw images/frames, and full transcripts remain excluded. Please review this file carefully before sharing it.';

export const DIAGNOSTIC_SENSITIVE_CHECKBOX_LABEL =
  'Include sensitive data: unredacted YouTube video IDs, titles, channel names, matched excerpts & rule keywords';

export const DIAGNOSTIC_SENSITIVE_CHECKBOX_NOTE =
  'Optional — enable only when troubleshooting a content-specific false positive or missed video that requires exact titles or keywords to reproduce. Never sent anywhere automatically (applies only to the JSON you export/copy now and resets when you leave this tab). Avoid uploading unredacted files to public issue trackers.';

export function getLocalizedDiagnosticUiCopy(t: TranslateFn): {
  disclaimerRedacted: string;
  disclaimerFull: string;
  sensitiveCheckboxLabel: string;
  sensitiveCheckboxNote: string;
} {
  return {
    disclaimerRedacted: t('diagnostics.disclaimerRedacted'),
    disclaimerFull: t('diagnostics.disclaimerFull'),
    sensitiveCheckboxLabel: t('diagnostics.sensitiveLabel'),
    sensitiveCheckboxNote: t('diagnostics.sensitiveNote'),
  };
}

const SENSITIVE_ID_KEYS = new Set([
  'videoId',
  'videoid',
  'seedVideoId',
  'fetchVid',
  'shortId',
  'playlistId',
]);
const SENSITIVE_CHANNEL_KEYS = new Set(['channelName', 'channel', 'sampleChannel', 'author']);
const SENSITIVE_RULE_KEYS = new Set(['ruleId', 'ruleName', 'rule']);
const SENSITIVE_KEYWORD_KEYS = new Set([
  'keyword',
  'keywords',
  'visualKeywords',
  'skippedNonVisualKeywords',
]);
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
  'description',
  'sampleDescription',
  'descriptionPreview',
  'gameTitle',
  'videoInfo',
  'location',
  'chapters',
  'chipLabel',
  'activeChip',
]);
const SENSITIVE_DETAIL_KEYS = new Set([
  'descriptionDetail',
  'visionDetail',
  'matchDetail',
  'categoryDetail',
  'captionsDetail',
]);
const SENSITIVE_URL_KEYS = new Set([
  'url',
  'href',
  'baseUrl',
  'thumbnailUrl',
  'sampleUrl',
  'videoUrl',
  'channelUrl',
  'animatedPreviewUrl',
]);
const SENSITIVE_PATH_KEYS = new Set(['pathname', 'path']);

const SENTINEL_IDS = new Set(['__manual__', '__preview__', '']);

const SAFE_DETAIL_EXACT = new Set([
  'Thumbnails & Video Frames unchecked',
  'Title unchecked',
  'Channel Name unchecked',
  'Title & Channel unchecked',
  'YouTube Category unchecked',
  'Descriptions & Tags unchecked',
  'Captions unchecked',
  'Watch Captions unchecked',
  'Not used for Highlighters (filters /watch only)',
  'Watch Playback (/watch) unchecked',
  'Video has no YouTube caption tracks (burnt-in screen text is not CC)',
  'No category available',
  'No description or tags available',
  'Scanned description',
  'No thumbnail fetched',
  'Smart AI is turned off',
  'Download Recommended mode in Smart AI to enable vision',
  'Text-Only mode active — switch to Recommended in Smart AI',
  'CLIP visual matches Latin/English keywords (text AI active in all languages)',
  'No visual keywords configured',
  'Vision AI inactive',
  'Vision encoder returned empty embedding',
  'Game',
  'Location',
  'Video info',
]);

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
  return (
    (h1 >>> 0).toString(16).padStart(8, '0').slice(0, 4) +
    (h2 >>> 0).toString(16).padStart(8, '0').slice(0, 4)
  );
}

class ExportRedactor {
  private readonly salt: string;
  private readonly ruleLabelByIdOrName = new Map<string, string>();
  private readonly knownSensitiveTerms = new Map<string, string>();
  private nextRuleIndex = 1;

  constructor(salt: string, rules: Rule[]) {
    this.salt = salt;
    for (const r of rules) {
      if (isBuiltInRuleId(r.id)) continue;
      const label = `rule_${this.nextRuleIndex++}`;
      this.ruleLabelByIdOrName.set(r.id, label);
      if (r.name && r.name.trim()) {
        const lowerName = r.name.trim().toLowerCase();
        this.ruleLabelByIdOrName.set(lowerName, label);
        this.knownSensitiveTerms.set(lowerName, label);
      }
      for (const kw of r.keywords) {
        const cleanKw = kw.trim().toLowerCase();
        if (cleanKw) {
          this.knownSensitiveTerms.set(cleanKw, this.pseudonymize('kw', cleanKw));
        }
      }
    }
  }

  public pseudonymize(prefix: string, raw: string): string {
    const clean = raw.trim();
    if (!clean) return '';
    return `${prefix}_${fnv1aHex(`${this.salt}:${prefix}:${clean.toLowerCase()}`)}`;
  }

  public redactVideoId(raw: string): string {
    const clean = raw.trim();
    if (SENTINEL_IDS.has(clean)) return clean;
    if (/^ytai-ad-\d+$/.test(clean)) return clean;
    const mixSeed = /^mix:RD([A-Za-z0-9_-]{11})$/.exec(clean);
    if (mixSeed) {
      return `mix:${this.pseudonymize('vid', mixSeed[1])}`;
    }
    const mixGeneric = /^mix:(.+)$/.exec(clean);
    if (mixGeneric) {
      return `mix:${this.pseudonymize('vid', mixGeneric[1])}`;
    }
    return this.pseudonymize('vid', clean);
  }

  public redactChannel(raw: string): string {
    const clean = raw.trim();
    if (!clean) return '';
    if (clean === 'Sponsored') return clean;
    const isTopic = /-\s*topic\s*$/i.test(clean);
    const pseudo = this.pseudonymize('chan', clean);
    return isTopic ? `${pseudo} [Topic]` : pseudo;
  }

  public redactRuleName(nameOrId: string): string {
    const clean = nameOrId.trim();
    if (!clean) return '';
    if (isBuiltInRuleId(clean) || isBuiltInRuleName(clean)) return clean;
    const existing =
      this.ruleLabelByIdOrName.get(clean) ?? this.ruleLabelByIdOrName.get(clean.toLowerCase());
    if (existing) return existing;
    return this.pseudonymize('rule', clean);
  }

  public redactKeyword(raw: string): string {
    const clean = raw.trim();
    if (!clean) return '';
    return `${this.pseudonymize('kw', clean)} (len=${clean.length})`;
  }

  public redactText(raw: string, label: string): string {
    const clean = raw.trim();
    if (!clean) return '';
    return `[redacted ${label}, ${clean.length} chars, ${this.pseudonymize('txt', clean)}]`;
  }

  public redactYouTubePathname(rawPath: string): string {
    if (!rawPath) return '';
    let p = rawPath;
    const qIdx = p.indexOf('?');
    if (qIdx >= 0) p = p.slice(0, qIdx);
    const hIdx = p.indexOf('#');
    if (hIdx >= 0) p = p.slice(0, hIdx);

    p = p.replace(
      /\/(shorts|live|embed|v)\/([A-Za-z0-9_-]{11})(?=\/|$)/g,
      (_m, seg: string, vid: string) => `/${seg}/${this.redactVideoId(vid)}`
    );
    p = p.replace(
      /\/(vi(?:_webp)?|an_webp)\/([A-Za-z0-9_-]{11})(?=\/|$)/g,
      (_m, seg: string, vid: string) => `/${seg}/${this.redactVideoId(vid)}`
    );
    p = p.replace(/\/@([^/?#\s)]+)/g, (_m, handle: string) => `/@${this.pseudonymize('chan', handle)}`);
    p = p.replace(
      /\/(channel|c|user)\/([^/?#\s)]+)/g,
      (_m, kind: string, id: string) => `/${kind}/${this.pseudonymize('chan', id)}`
    );
    return p;
  }

  public redactUrl(rawUrl: string): string {
    const sanitized = sanitizeUrlForLog(rawUrl);
    if (!sanitized || sanitized.startsWith('data:') || sanitized.startsWith('blob:')) {
      return sanitized;
    }
    try {
      const parsed = new URL(sanitized, 'https://www.youtube.com');
      return `${parsed.origin}${this.redactYouTubePathname(parsed.pathname)}`;
    } catch {
      return this.redactYouTubePathname(sanitized);
    }
  }

  public redactDetail(raw: string, keyName: string): string {
    const clean = raw.trim();
    if (!clean) return '';
    if (SAFE_DETAIL_EXACT.has(clean)) return clean;

    if (/^Smart AI is loading \(\d+%\)\.\.\.$/.test(clean)) return clean;
    if (/^YouTube listed tracks \([A-Za-z0-9_,\s-]+\) but blocked offline fetch/.test(clean)) {
      return clean;
    }
    if (/^Scanned description & \d+ tags?$/.test(clean)) return clean;
    if (/^\d+\s+(?:of\s+\d+\s+)?(?:matching\s+)?tags?$/i.test(clean)) return clean;

    if (keyName === 'categoryDetail' && /^Category:\s*[A-Za-z0-9 &/-]+(?:\s*\(no match\))?$/.test(clean)) {
      return clean;
    }

    if (keyName === 'visionDetail') {
      if (clean.startsWith('SigLIP 2 visual (') || clean.startsWith('CLIP ViT-B/16 visual (')) {
        // Strip listed visual keyword names while preserving backend, keyframe count, and active ratio
        return clean.replace(/(\d+\/\d+\s+visual)\s*\([^)]*\)/, '$1 [redacted]');
      }
      if (clean.startsWith('Skipped — non-visual topic')) {
        return 'Skipped — non-visual topic ([redacted])';
      }
      if (clean.startsWith('Vision error:')) {
        return this.redactMessage(clean);
      }
    }

    if (keyName === 'descriptionDetail') {
      const tagSuffixMatch = /^(.*?)\s*·\s*(\d+\s+(?:of\s+\d+\s+)?(?:matching\s+)?tags?)$/i.exec(clean);
      if (tagSuffixMatch) {
        return `${this.redactText(tagSuffixMatch[1], 'matchedExcerpt')} · ${tagSuffixMatch[2]}`;
      }
    }

    return this.redactText(clean, keyName);
  }

  public redactMessage(rawMessage: string): string {
    if (!rawMessage) return rawMessage;
    let out = rawMessage.replace(/https?:\/\/[^\s"'<>)]+/gi, (u) => this.redactUrl(u));
    out = this.redactYouTubePathname(out);
    // Redact any quoted user rule name or keyword inside messages
    out = out.replace(/"([^"]{1,80})"/g, (full, inner: string) => {
      const replacement = this.knownSensitiveTerms.get(inner.trim().toLowerCase());
      return replacement ? `"${replacement}"` : full;
    });
    return out;
  }

  public redactData(value: unknown, keyName = ''): unknown {
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') {
      if (SENSITIVE_ID_KEYS.has(keyName)) return this.redactVideoId(value);
      if (SENSITIVE_CHANNEL_KEYS.has(keyName)) return this.redactChannel(value);
      if (SENSITIVE_RULE_KEYS.has(keyName)) return this.redactRuleName(value);
      if (SENSITIVE_KEYWORD_KEYS.has(keyName)) return this.redactKeyword(value);
      if (SENSITIVE_DETAIL_KEYS.has(keyName)) return this.redactDetail(value, keyName);
      if (SENSITIVE_TEXT_KEYS.has(keyName)) return this.redactText(value, keyName);
      if (SENSITIVE_URL_KEYS.has(keyName) || /^https?:\/\//i.test(value)) {
        return this.redactUrl(value);
      }
      if (SENSITIVE_PATH_KEYS.has(keyName)) return this.redactYouTubePathname(value);
      return this.redactMessage(value);
    }
    if (Array.isArray(value)) {
      return value.map((item) => this.redactData(item, keyName));
    }
    if (typeof value === 'object') {
      if (keyName === 'structuredInfo' || keyName === 'sampleStructuredInfo') {
        const rec = value as Record<string, unknown>;
        return {
          kind: typeof rec.kind === 'string' ? rec.kind : 'entity',
          label:
            typeof rec.label === 'string'
              ? this.redactText(rec.label, 'videoInfo')
              : rec.label,
        };
      }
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

function computeRuleKeywordStats(keywords: string[]): {
  total: number;
  multiWordCount: number;
  nonLatinCount: number;
  likelyVisualCount: number;
} {
  let multiWordCount = 0;
  let nonLatinCount = 0;
  let likelyVisualCount = 0;
  for (const raw of keywords) {
    const clean = raw.trim();
    if (!clean) continue;
    if (/\s/.test(clean)) multiWordCount++;
    const hasLatinOrDigit = /[A-Za-z0-9]/.test(clean);
    if (!hasLatinOrDigit) nonLatinCount++;
    if (fallbackClassifyKeywordVisual(clean).visual) {
      likelyVisualCount++;
    }
  }
  return {
    total: keywords.length,
    multiWordCount,
    nonLatinCount,
    likelyVisualCount,
  };
}

/**
 * Generates actionable, privacy-safe troubleshooting hints for both Dashboard users
 * and developers/AI agents inspecting an exported diagnostic bundle.
 */
export function computeDiagnosticHints(params: {
  settings: ExtensionSettings;
  modelStatus: ModelStatus;
  rules: Rule[];
  runtimeState?: DiagnosticRuntimeState;
  workerCrashes?: number;
  webgpuTextFallbacks?: number;
  webgpuSessionRecoveries?: number;
  p95LatencyMs?: number;
  networkHealth?: DiagnosticExportSummary['networkHealth'];
}): string[] {
  const {
    settings,
    modelStatus,
    rules,
    runtimeState,
    workerCrashes = 0,
    webgpuTextFallbacks = 0,
    webgpuSessionRecoveries = 0,
    p95LatencyMs = 0,
    networkHealth,
  } = params;
  const hints: string[] = [];
  const enabledRules = rules.filter((r) => r.enabled);
  const builtInEngineRules = buildActiveBuiltInEngineRules(settings);
  const effectiveEnabledRules = [...enabledRules, ...builtInEngineRules];
  const anyBuiltInEnabled = hasAnyEnabledBuiltInRule(settings);

  if (!settings.masterEnabled) {
    hints.push(
      'Picalu is currently Paused (master switch is Off). Turn it back On in the sidebar or popup to resume filtering and highlighting.'
    );
  }

  if (enabledRules.length === 0 && !anyBuiltInEnabled) {
    hints.push(
      'No active topics or built-in rules are enabled yet. Add or enable a topic in My Topics, or turn on a filter in Built-in Rules.'
    );
  }

  const anySemanticRule = effectiveEnabledRules.some((r) => r.threshold < 0.96);
  const anyVisualRule = effectiveEnabledRules.some((r) => r.modalities.visual && r.threshold < 0.95);

  if (settings.aiEnabled && modelStatus.state === 'not_downloaded' && (anySemanticRule || anyVisualRule)) {
    hints.push(
      'Smart AI is enabled, but the selected model pack has not been downloaded yet—Picalu is currently running in Basic keyword-only mode. Open the Smart AI tab to download the pack.'
    );
  } else if (modelStatus.state === 'paused') {
    hints.push(
      'Smart AI model download is paused. Open the Smart AI tab (or toolbar popup) to resume or cancel it.'
    );
  } else if (modelStatus.state === 'error') {
    if (/timed out|warmup/i.test(modelStatus.error || '')) {
      hints.push(
        `Smart AI warmup timed out (${modelStatus.error}). Click Retry Loading in Smart AI (cached startup anchors skip re-encoding after the first load), or try Fast & Lightweight (Text Only) on slower CPUs.`
      );
    } else {
      hints.push(
        `Smart AI reported an initialization or worker error (${modelStatus.error || 'unknown'}). Click Retry Loading in Smart AI, or try Fast & Lightweight (Text Only) or WASM backend.`
      );
    }
  } else if (!settings.aiEnabled && anyVisualRule) {
    hints.push(
      'One or more active rules have Thumbnails & Video Frames checked, but Smart AI is turned Off (visual matching requires Smart AI with a visual model pack).'
    );
  } else if (settings.aiEnabled && anyVisualRule && settings.modelPack === 'text-only-lite') {
    hints.push(
      'One or more active rules have Thumbnails & Video Frames checked, but the active pack is Fast & Lightweight (Text Only). Switch to Recommended (Smart & Visual) to scan thumbnails and video frames.'
    );
  } else if (settings.aiEnabled && anyVisualRule && modelStatus.state === 'ready' && !modelStatus.visionReady) {
    hints.push(
      `Vision AI is currently inactive (${modelStatus.warning || 'vision stage skipped'}); text, category, description, and caption matching remain active.`
    );
  }

  if (
    runtimeState &&
    settings.masterEnabled &&
    (enabledRules.length > 0 || anyBuiltInEnabled) &&
    runtimeState.connectedYouTubeTabs === 0
  ) {
    hints.push(
      'No active YouTube tab is currently connected to Picalu. Open YouTube—or reload an already-open YouTube tab if Picalu was just installed or updated.'
    );
  }

  if (webgpuTextFallbacks > 0) {
    hints.push(
      'WebGPU text embeddings failed accuracy verification on this GPU/driver, so Picalu automatically switched EmbeddingGemma text AI to CPU (WASM SIMD) while keeping WebGPU available for visual scanning.'
    );
  }

  if (webgpuSessionRecoveries > 0) {
    hints.push(
      'WebGPU failed to initialize a GPU device/session on this system, so Picalu automatically respawned the inference worker in CPU (WASM SIMD) mode.'
    );
  }

  if (workerCrashes > 0) {
    hints.push(
      `The inference worker crashed and respawned ${workerCrashes} time(s). If crashes persist, switch Hardware Backend to WASM or select Fast & Lightweight (Text Only) in Smart AI.`
    );
  }

  if (settings.pageDataOnlyMode) {
    hints.push(
      'Page-Data-Only mode is enabled: background youtube.com metadata and caption requests while browsing are stopped, so Picalu relies on data already loaded in the YouTube page (while still allowing i.ytimg.com thumbnails, in-page captions for the video being watched, and Live Rule Sandbox lookups you start).'
    );
  }

  if (runtimeState?.youtubeRateLimitBackoffActive) {
    const remainingSec = Math.max(
      1,
      Math.ceil((runtimeState.youtubeRateLimitBackoffRemainingMs ?? 0) / 1000)
    );
    hints.push(
      `YouTube rate-limit backoff is currently active (~${remainingSec}s remaining). Background metadata/caption lookups are temporarily paused while passive page-data matching continues normally.`
    );
  }

  if (networkHealth) {
    if (
      networkHealth.playerBotCooldowns > 0 ||
      networkHealth.timedtextBlocks > 0 ||
      (networkHealth.cardCaptionCooldowns ?? 0) > 0
    ) {
      hints.push(
        'YouTube temporarily rate-limited or bot-gated one or more background metadata/caption requests (HTTP 403/429/503); Picalu automatically backed off background requests and continued using passive page data.'
      );
    }
    if (networkHealth.drmFrameBlocks > 0) {
      hints.push(
        'Live /watch frame sampling encountered DRM-protected or blank video frames (expected on DRM movies/streams); title, category, description, and caption filtering still work normally.'
      );
    }
  }

  if (p95LatencyMs > 1500) {
    hints.push(
      `95th-percentile evaluation latency is ${p95LatencyMs}ms. Enabling WebGPU (if available) or lowering Watch Frame Sampling FPS can improve responsiveness.`
    );
  }

  return hints;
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
  let webgpuTextFallbacks = 0;
  let webgpuSessionRecoveries = 0;
  const latencies: number[] = [];
  const recentErrors: DiagnosticExportSummary['recentErrors'] = [];
  const networkHealth: DiagnosticExportSummary['networkHealth'] = {
    timedtextBlocks: 0,
    cardCaptionCooldowns: 0,
    playerHttpErrors: 0,
    playerBotCooldowns: 0,
    emptyCardMetaLookups: 0,
    emptyThumbnailFetches: 0,
    drmFrameBlocks: 0,
  };

  const formattedEvents: Array<DiagnosticLogEntry & { iso: string }> = chronological.map((ev) => {
    byLevel[ev.level] = (byLevel[ev.level] ?? 0) + 1;
    byCategory[ev.category] = (byCategory[ev.category] ?? 0) + 1;
    bySource[ev.source] = (bySource[ev.source] ?? 0) + 1;

    if (ev.event === 'worker_crash' || ev.event === 'worker_unhandled_rejection') {
      workerCrashes++;
    }
    if (ev.event === 'model_text_webgpu_parity_failed') {
      webgpuTextFallbacks++;
    }
    if (ev.event === 'model_webgpu_session_poisoned' || ev.event === 'worker_respawn_wasm') {
      webgpuSessionRecoveries++;
    }
    if (ev.event === 'caption_timedtext_http_blocked') networkHealth.timedtextBlocks++;
    if (ev.event === 'card_caption_timedtext_cooldown') {
      networkHealth.cardCaptionCooldowns = (networkHealth.cardCaptionCooldowns ?? 0) + 1;
    }
    if (ev.event === 'caption_android_player_http_error') networkHealth.playerHttpErrors++;
    if (
      ev.event === 'innertube_player_bot_cooldown' ||
      ev.event === 'youtube_rate_limit_backoff' ||
      ev.event === 'youtube_auth_block_backoff'
    ) {
      networkHealth.playerBotCooldowns++;
    }
    if (ev.event === 'card_meta_fetch_empty') networkHealth.emptyCardMetaLookups++;
    if (ev.event === 'pass2_thumbnail_fetch_empty') networkHealth.emptyThumbnailFetches++;
    if (ev.event === 'watch_drm_or_blank_frames_blocked') networkHealth.drmFrameBlocks++;

    const ms = ev.data?.inferenceMs;
    if (typeof ms === 'number' && Number.isFinite(ms) && ms >= 0) {
      latencies.push(ms);
    }

    const iso = new Date(ev.timestamp).toISOString();
    const safeMessage = isRedacted ? redactor.redactMessage(ev.message) : ev.message;
    const redactedData = isRedacted
      ? (redactor.redactData(ev.data) as Record<string, unknown> | undefined)
      : ev.data;

    if (ev.level === 'error' || ev.level === 'warn') {
      recentErrors.push({
        iso,
        source: ev.source,
        category: ev.category,
        event: ev.event,
        message: safeMessage,
      });
    }

    return {
      ...ev,
      iso,
      message: safeMessage,
      data: redactedData,
    };
  });

  latencies.sort((a, b) => a - b);
  const avgLatency =
    latencies.length > 0
      ? Math.round(latencies.reduce((sum, x) => sum + x, 0) / latencies.length)
      : 0;
  const p95Latency = percentile(latencies, 95);

  const formattedRules: DiagnosticEnvironmentSnapshot['rules'] = rules.map((r) => ({
    id: isRedacted ? redactor.redactRuleName(r.id) : r.id,
    name: isRedacted ? redactor.redactRuleName(r.id) : r.name,
    type: r.type,
    enabled: r.enabled,
    threshold: r.threshold,
    keywordCount: r.keywords.length,
    keywords: isRedacted ? r.keywords.map((k) => redactor.redactKeyword(k)) : r.keywords,
    keywordStats: computeRuleKeywordStats(r.keywords),
    surfaces: { ...r.surfaces },
    modalities: {
      text: Boolean(r.modalities.text),
      channel: isChannelModalityEnabled(r.modalities),
      category: r.modalities.category !== false,
      description: r.modalities.description !== false,
      visual: Boolean(r.modalities.visual),
      captions: Boolean(r.modalities.captions),
    },
  }));

  const byModality: Partial<Record<MatchModality, number>> = {};
  const byMatchSource: Partial<Record<MatchSource, number>> = {};
  let actBlocked = 0;
  let actHighlighted = 0;
  let actWatchPauses = 0;

  const formattedActivity: ActivityLogEntry[] = recentActivity.map((item) => {
    if (item.action === 'blocked') actBlocked++;
    else if (item.action === 'highlighted') actHighlighted++;
    else if (item.action === 'watch_paused') actWatchPauses++;

    byModality[item.modality] = (byModality[item.modality] ?? 0) + 1;
    if (item.matchSource) {
      byMatchSource[item.matchSource] = (byMatchSource[item.matchSource] ?? 0) + 1;
    }

    if (!isRedacted) return item;

    return {
      ...item,
      videoId: redactor.redactVideoId(item.videoId),
      title: redactor.redactText(item.title, 'title'),
      channelName: item.channelName ? redactor.redactChannel(item.channelName) : '',
      ruleId: redactor.redactRuleName(item.ruleId),
      ruleName: redactor.redactRuleName(item.ruleName),
      matchedExcerpt: item.matchedExcerpt
        ? item.matchSource === 'category'
          ? item.matchedExcerpt
          : redactor.redactText(item.matchedExcerpt, 'matchedExcerpt')
        : undefined,
      matchDetail: item.matchDetail
        ? redactor.redactDetail(item.matchDetail, 'matchDetail')
        : undefined,
    };
  });

  const diagnosticHints = computeDiagnosticHints({
    settings: environment.settings,
    modelStatus: environment.modelStatus,
    rules,
    runtimeState: environment.runtimeState,
    workerCrashes,
    webgpuTextFallbacks,
    webgpuSessionRecoveries,
    p95LatencyMs: p95Latency,
    networkHealth,
  });

  const safeModelStatus: ModelStatus = isRedacted
    ? {
        ...environment.modelStatus,
        warning: environment.modelStatus.warning
          ? redactor.redactMessage(environment.modelStatus.warning)
          : undefined,
        error: environment.modelStatus.error
          ? redactor.redactMessage(environment.modelStatus.error)
          : undefined,
      }
    : environment.modelStatus;

  return {
    schemaVersion: '1.1',
    app: 'Picalu',
    exportedAt: new Date().toISOString(),
    redactionMode,
    disclaimer: isRedacted ? DIAGNOSTIC_DISCLAIMER_REDACTED : DIAGNOSTIC_DISCLAIMER_FULL,
    environment: {
      ...environment,
      modelStatus: safeModelStatus,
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
        p95: p95Latency,
        max: latencies.length > 0 ? Math.round(latencies[latencies.length - 1]) : 0,
      },
      activityCounts: {
        total: formattedActivity.length,
        blocked: actBlocked,
        highlighted: actHighlighted,
        watchPauses: actWatchPauses,
        byModality,
        byMatchSource,
      },
      networkHealth,
      diagnosticHints,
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
  return `picalu-diagnostics-${redactionMode}-${stamp}.json`;
}
