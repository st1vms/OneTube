import { isLocalePreference } from './i18n/locales';
import {
  DEFAULT_RULE_THRESHOLD,
  DEFAULT_SETTINGS,
  isChannelModalityEnabled,
  type ExtensionSettings,
  type RememberedRevealsByRule,
  type Rule,
  type RuleType,
} from './types';
import { fallbackClassifyKeywordsVisual } from './visualizability';

export const STORAGE_KEYS = {
  RULES: 'ytai_rules',
  SETTINGS: 'ytai_settings',
  TOTAL_STATS: 'ytai_total_stats',
  REMEMBERED_REVEALS: 'ytai_remembered_reveals',
} as const;

export const MAX_REMEMBERED_REVEALS_PER_RULE = 1000;
export const MAX_REMEMBERED_REVEALS_TOTAL = 5000;

const FORBIDDEN_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isSafeRecordKey(key: string): boolean {
  return key.length > 0 && !FORBIDDEN_RECORD_KEYS.has(key);
}

export interface PersistedTotals {
  videosScanned: number;
  videosBlocked: number;
  videosHighlighted: number;
  watchPauses: number;
}

export const DEFAULT_TOTALS: PersistedTotals = {
  videosScanned: 0,
  videosBlocked: 0,
  videosHighlighted: 0,
  watchPauses: 0,
};

function fnv1aHash(str: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function computeKeywordsHash(keywords: string[]): string {
  // Preserve exact keyword order so cached rule embeddings (`vectors[i]`) always stay aligned with `rule.keywords[i]`
  const canonical = keywords
    .map((k) => k.trim().toLocaleLowerCase())
    .filter(Boolean)
    .join('|');
  return fnv1aHash(canonical);
}

/**
 * Returns a canonical order- and case-insensitive key for comparing whether two rules
 * cover the same set of keywords/phrases.
 */
export function normalizeRuleKeywordsKey(keywords: readonly string[]): string {
  const unique = new Set<string>();
  for (const raw of keywords) {
    const clean = raw.trim().toLocaleLowerCase();
    if (clean) unique.add(clean);
  }
  return [...unique].sort().join('\u0000');
}

/**
 * Finds an existing rule of the same `type` whose normalized keyword set matches `candidate`.
 * Excludes `candidate.id` when editing an existing rule.
 */
export function findDuplicateRule(
  rules: readonly Rule[],
  candidate: { id?: string | null; type: RuleType; keywords: readonly string[] }
): Rule | null {
  const targetKey = normalizeRuleKeywordsKey(candidate.keywords);
  if (!targetKey) return null;
  for (const rule of rules) {
    if (candidate.id && rule.id === candidate.id) continue;
    if (rule.type !== candidate.type) continue;
    if (normalizeRuleKeywordsKey(rule.keywords) === targetKey) {
      return rule;
    }
  }
  return null;
}

export function parseRuleKeywordsInput(raw: string): string[] {
  return raw
    .split(/[,\n;]+/)
    .map((k) => k.trim())
    .filter(Boolean);
}

export interface OppositeTypeKeywordConflict {
  conflictingRules: Rule[];
  sharedKeywords: string[];
}

/**
 * Finds existing rules of the opposite `type` (Hide vs Highlight) sharing at least one
 * normalized keyword with `candidate`. Excludes `candidate.id` when editing an existing rule.
 */
export function findOppositeTypeKeywordConflict(
  rules: readonly Rule[],
  candidate: {
    id?: string | null;
    type: RuleType;
    keywords: readonly string[];
    enabled?: boolean;
  },
  options: { onlyEnabled?: boolean } = {}
): OppositeTypeKeywordConflict | null {
  const onlyEnabled = options.onlyEnabled ?? true;
  if (onlyEnabled && candidate.enabled === false) return null;

  const candidateKeywordMap = new Map<string, string>();
  for (const raw of candidate.keywords) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const normalized = trimmed.toLocaleLowerCase();
    if (!candidateKeywordMap.has(normalized)) {
      candidateKeywordMap.set(normalized, trimmed);
    }
  }
  if (candidateKeywordMap.size === 0) return null;

  const conflictingRules: Rule[] = [];
  const sharedKeywordMap = new Map<string, string>();

  for (const rule of rules) {
    if (candidate.id && rule.id === candidate.id) continue;
    if (rule.type === candidate.type) continue;
    if (onlyEnabled && !rule.enabled) continue;

    let ruleMatches = false;
    for (const raw of rule.keywords) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const normalized = trimmed.toLocaleLowerCase();
      const candidateDisplay = candidateKeywordMap.get(normalized);
      if (candidateDisplay !== undefined) {
        ruleMatches = true;
        if (!sharedKeywordMap.has(normalized)) {
          sharedKeywordMap.set(normalized, candidateDisplay);
        }
      }
    }
    if (ruleMatches) {
      conflictingRules.push(rule);
    }
  }

  if (conflictingRules.length === 0) return null;
  return {
    conflictingRules,
    sharedKeywords: [...sharedKeywordMap.values()],
  };
}

export function formatConflictKeywords(sharedKeywords: readonly string[], maxVisible = 3): string {
  if (sharedKeywords.length <= maxVisible) {
    return sharedKeywords.join(', ');
  }
  return `${sharedKeywords.slice(0, maxVisible).join(', ')}…`;
}

export function isRuleVisualAutoDisabled(
  rule: Pick<Rule, 'keywords' | 'modalities' | 'visualAutoDisabled'>
): boolean {
  if (rule.modalities.visual) return false;
  if (rule.visualAutoDisabled === true) return true;
  if (rule.visualAutoDisabled === false) return false;
  return rule.keywords.length > 0 && !fallbackClassifyKeywordsVisual(rule.keywords).anyVisual;
}

export function computeRuleSetHash(rules: Rule[]): string {
  const activeSignature = rules
    .filter((r) => r.enabled)
    .map((r) => ({
      id: r.id,
      type: r.type,
      kw: r.keywords.map((k) => k.trim().toLocaleLowerCase()).sort(),
      th: Math.round(r.threshold * 1000),
      s: r.surfaces,
      m: {
        text: Boolean(r.modalities.text),
        channel: isChannelModalityEnabled(r.modalities),
        category: r.modalities.category !== false,
        description: r.modalities.description !== false,
        visual: Boolean(r.modalities.visual),
        captions: Boolean(r.modalities.captions),
      },
      c: r.glowColor,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return fnv1aHash(JSON.stringify(activeSignature));
}

export function normalizeRules(raw: unknown): Rule[] {
  if (!Array.isArray(raw)) return [];
  return (raw as Rule[]).map((r) => {
    const text = r.modalities?.text ?? true;
    const normalized: Rule = {
      ...r,
      modalities: {
        text,
        channel: r.modalities?.channel ?? text,
        category: r.modalities?.category ?? true,
        description: r.modalities?.description ?? true,
        visual: r.modalities?.visual ?? true,
        captions: r.modalities?.captions ?? true,
      },
    };
    if (normalized.type === 'filter' && normalized.rememberRevealed === true) {
      normalized.rememberRevealed = true;
    } else if ('rememberRevealed' in normalized) {
      delete normalized.rememberRevealed;
    }
    return normalized;
  });
}

export function normalizeRememberedReveals(raw: unknown): RememberedRevealsByRule {
  const out: RememberedRevealsByRule = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [rawRuleId, rawBucket] of Object.entries(raw as Record<string, unknown>)) {
    const ruleId = rawRuleId.trim();
    if (!isSafeRecordKey(ruleId) || !rawBucket || typeof rawBucket !== 'object' || Array.isArray(rawBucket)) {
      continue;
    }
    const bucket: Record<string, number> = {};
    let count = 0;
    for (const [rawVideoId, rawTs] of Object.entries(rawBucket as Record<string, unknown>)) {
      const videoId = rawVideoId.trim();
      if (!isSafeRecordKey(videoId)) continue;
      if (typeof rawTs !== 'number' || !Number.isFinite(rawTs) || rawTs < 0) continue;
      bucket[videoId] = Math.floor(rawTs);
      count++;
    }
    if (count > 0) {
      out[ruleId] = bucket;
    }
  }
  return out;
}

export function isVideoRememberedForRule(
  map: RememberedRevealsByRule,
  videoId: string,
  ruleId: string
): boolean {
  if (!isSafeRecordKey(ruleId) || !isSafeRecordKey(videoId)) return false;
  const bucket = Object.prototype.hasOwnProperty.call(map, ruleId) ? map[ruleId] : undefined;
  return Boolean(bucket && Object.prototype.hasOwnProperty.call(bucket, videoId));
}

export function countRememberedRevealsByRule(
  map: RememberedRevealsByRule
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const [ruleId, bucket] of Object.entries(map)) {
    if (!isSafeRecordKey(ruleId)) continue;
    const count = Object.keys(bucket).length;
    if (count > 0) {
      counts[ruleId] = count;
    }
  }
  return counts;
}

function enforceRememberedRevealBounds(map: RememberedRevealsByRule): RememberedRevealsByRule {
  const bounded: RememberedRevealsByRule = {};
  const allEntries: Array<{ ruleId: string; videoId: string; ts: number }> = [];

  for (const [ruleId, bucket] of Object.entries(map)) {
    if (!isSafeRecordKey(ruleId)) continue;
    const pairs = Object.entries(bucket)
      .filter(([vid, ts]) => isSafeRecordKey(vid) && typeof ts === 'number' && Number.isFinite(ts))
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_REMEMBERED_REVEALS_PER_RULE);
    if (pairs.length === 0) continue;
    const nextBucket: Record<string, number> = {};
    for (const [vid, ts] of pairs) {
      nextBucket[vid] = ts;
      allEntries.push({ ruleId, videoId: vid, ts });
    }
    bounded[ruleId] = nextBucket;
  }

  if (allEntries.length > MAX_REMEMBERED_REVEALS_TOTAL) {
    allEntries.sort((a, b) => a.ts - b.ts);
    const excess = allEntries.length - MAX_REMEMBERED_REVEALS_TOTAL;
    for (let i = 0; i < excess; i++) {
      const entry = allEntries[i];
      const bucket = bounded[entry.ruleId];
      if (!bucket) continue;
      delete bucket[entry.videoId];
      if (Object.keys(bucket).length === 0) {
        delete bounded[entry.ruleId];
      }
    }
  }

  return bounded;
}

export function cloneRememberedReveals(map: RememberedRevealsByRule): RememberedRevealsByRule {
  const copy: RememberedRevealsByRule = {};
  for (const [ruleId, bucket] of Object.entries(map)) {
    if (!isSafeRecordKey(ruleId) || !bucket || typeof bucket !== 'object') continue;
    const nextBucket: Record<string, number> = {};
    let count = 0;
    for (const [videoId, ts] of Object.entries(bucket)) {
      if (!isSafeRecordKey(videoId)) continue;
      nextBucket[videoId] = ts;
      count++;
    }
    if (count > 0) {
      copy[ruleId] = nextBucket;
    }
  }
  return copy;
}

export async function getRememberedReveals(): Promise<RememberedRevealsByRule> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local?.get) return {};
  const data = await chrome.storage.local.get(STORAGE_KEYS.REMEMBERED_REVEALS);
  return normalizeRememberedReveals(data?.[STORAGE_KEYS.REMEMBERED_REVEALS]);
}

let rememberedRevealsWriteQueue: Promise<unknown> = Promise.resolve();

function runRememberedRevealsWriteSerialized<T>(fn: () => Promise<T>): Promise<T> {
  const next = rememberedRevealsWriteQueue.then(fn, fn);
  rememberedRevealsWriteQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

export async function getRememberedRevealsSerialized(): Promise<RememberedRevealsByRule> {
  return runRememberedRevealsWriteSerialized(() => getRememberedReveals());
}

export async function saveRememberedReveals(map: RememberedRevealsByRule): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local?.set) return;
  await chrome.storage.local.set({
    [STORAGE_KEYS.REMEMBERED_REVEALS]: enforceRememberedRevealBounds(map),
  });
}

export async function rememberRevealedVideosForRules(
  videoIds: readonly string[],
  ruleIds: readonly string[],
  rulesOrLoader?: readonly Rule[] | (() => Promise<readonly Rule[] | null>),
  now = Date.now()
): Promise<RememberedRevealsByRule> {
  const cleanVideos = [
    ...new Set(videoIds.map((v) => v.trim()).filter((v) => isSafeRecordKey(v))),
  ];
  if (cleanVideos.length === 0 || ruleIds.length === 0) {
    return getRememberedRevealsSerialized();
  }
  return runRememberedRevealsWriteSerialized(async () => {
    const activeRules =
      typeof rulesOrLoader === 'function'
        ? await rulesOrLoader()
        : (rulesOrLoader ?? (await getRules()));
    const current = await getRememberedReveals();
    if (!activeRules) return current;
    const allowedIds = new Set(
      activeRules
        .filter((r) => r.type === 'filter' && r.rememberRevealed === true && isSafeRecordKey(r.id))
        .map((r) => r.id)
    );
    const targetIds = [...new Set(ruleIds.filter((id) => allowedIds.has(id)))];
    if (targetIds.length === 0) return current;

    const ts = Math.floor(Number.isFinite(now) ? now : Date.now());
    for (const ruleId of targetIds) {
      if (!Object.prototype.hasOwnProperty.call(current, ruleId)) {
        current[ruleId] = {};
      }
      for (const cleanVid of cleanVideos) {
        current[ruleId][cleanVid] = ts;
      }
    }
    const next = enforceRememberedRevealBounds(current);
    await saveRememberedReveals(next);
    return next;
  });
}

export async function rememberRevealedVideoForRules(
  videoId: string,
  ruleIds: readonly string[],
  rules?: readonly Rule[],
  now = Date.now()
): Promise<RememberedRevealsByRule> {
  return rememberRevealedVideosForRules([videoId], ruleIds, rules, now);
}

export async function forgetRevealedVideosForRules(
  videoIds: readonly string[],
  ruleIds?: readonly string[],
  guard?: () => Promise<boolean>
): Promise<RememberedRevealsByRule> {
  const cleanVideos = [
    ...new Set(videoIds.map((v) => v.trim()).filter((v) => isSafeRecordKey(v))),
  ];
  if (cleanVideos.length === 0) {
    return getRememberedRevealsSerialized();
  }
  return runRememberedRevealsWriteSerialized(async () => {
    if (guard && !(await guard())) {
      return getRememberedReveals();
    }
    const current = await getRememberedReveals();
    const targetIds = ruleIds
      ? [...new Set(ruleIds.filter((id) => isSafeRecordKey(id)))]
      : Object.keys(current);
    let changed = false;
    for (const ruleId of targetIds) {
      const bucket = Object.prototype.hasOwnProperty.call(current, ruleId)
        ? current[ruleId]
        : undefined;
      if (!bucket) continue;
      for (const cleanVid of cleanVideos) {
        if (!Object.prototype.hasOwnProperty.call(bucket, cleanVid)) continue;
        delete bucket[cleanVid];
        changed = true;
      }
      if (Object.keys(bucket).length === 0) {
        delete current[ruleId];
      }
    }
    if (changed) {
      await saveRememberedReveals(current);
    }
    return current;
  });
}

export async function forgetRevealedVideoForRules(
  videoId: string,
  ruleIds?: readonly string[]
): Promise<RememberedRevealsByRule> {
  return forgetRevealedVideosForRules([videoId], ruleIds);
}

export async function clearRememberedRevealsForRule(ruleId: string): Promise<boolean> {
  const cleanRuleId = ruleId.trim();
  if (!isSafeRecordKey(cleanRuleId)) return false;
  return runRememberedRevealsWriteSerialized(async () => {
    const current = await getRememberedReveals();
    if (!Object.prototype.hasOwnProperty.call(current, cleanRuleId)) return false;
    delete current[cleanRuleId];
    await saveRememberedReveals(current);
    return true;
  });
}

export async function pruneRememberedRevealsToRules(rules: readonly Rule[]): Promise<string[]> {
  return runRememberedRevealsWriteSerialized(async () => {
    const current = await getRememberedReveals();
    const existingRuleIds = Object.keys(current);
    if (existingRuleIds.length === 0) return [];
    const allowedIds = new Set(
      rules
        .filter((r) => r.type === 'filter' && r.rememberRevealed === true && isSafeRecordKey(r.id))
        .map((r) => r.id)
    );
    const pruned: string[] = [];
    for (const ruleId of existingRuleIds) {
      if (!allowedIds.has(ruleId)) {
        delete current[ruleId];
        pruned.push(ruleId);
      }
    }
    if (pruned.length > 0) {
      await saveRememberedReveals(current);
    }
    return pruned;
  });
}

export async function getRules(): Promise<Rule[]> {
  const data = await chrome.storage.local.get(STORAGE_KEYS.RULES);
  return normalizeRules(data[STORAGE_KEYS.RULES]);
}

export async function saveRules(rules: Rule[]): Promise<void> {
  const normalized = normalizeRules(rules);
  await chrome.storage.local.set({ [STORAGE_KEYS.RULES]: normalized });
  await pruneRememberedRevealsToRules(normalized);
}

let rulesWriteQueue: Promise<unknown> = Promise.resolve();

function runRulesWriteSerialized<T>(fn: () => Promise<T>): Promise<T> {
  const next = rulesWriteQueue.then(fn, fn);
  rulesWriteQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

export async function addRuleAtomic(rule: Rule): Promise<Rule[]> {
  return runRulesWriteSerialized(async () => {
    const latest = await getRules();
    const next = [rule, ...latest.filter((r) => r.id !== rule.id)];
    await saveRules(next);
    return next;
  });
}

export async function updateRuleAtomic(updatedRule: Rule): Promise<Rule[]> {
  return runRulesWriteSerialized(async () => {
    const latest = await getRules();
    const exists = latest.some((r) => r.id === updatedRule.id);
    const next = exists
      ? latest.map((r) => (r.id === updatedRule.id ? updatedRule : r))
      : [updatedRule, ...latest];
    await saveRules(next);
    return next;
  });
}

export async function toggleRuleAtomic(ruleId: string, enabled: boolean): Promise<Rule[]> {
  return runRulesWriteSerialized(async () => {
    const latest = await getRules();
    const next = latest.map((r) =>
      r.id === ruleId ? { ...r, enabled, updatedAt: Date.now() } : r
    );
    await saveRules(next);
    return next;
  });
}

export async function updateRuleThresholdAtomic(
  ruleId: string,
  threshold: number
): Promise<Rule[]> {
  return runRulesWriteSerialized(async () => {
    const normalized = Number.isFinite(threshold)
      ? Math.max(0.05, Math.min(0.99, threshold > 1 ? threshold / 100 : threshold))
      : DEFAULT_RULE_THRESHOLD;
    const latest = await getRules();
    const next = latest.map((r) =>
      r.id === ruleId ? { ...r, threshold: normalized, updatedAt: Date.now() } : r
    );
    await saveRules(next);
    return next;
  });
}

export async function updateRuleModalitiesAtomic(
  ruleId: string,
  patch: Partial<Rule['modalities']>
): Promise<Rule[]> {
  return runRulesWriteSerialized(async () => {
    const latest = await getRules();
    const next = latest.map((r) => {
      if (r.id !== ruleId) return r;
      const currentChannel = isChannelModalityEnabled(r.modalities);
      return {
        ...r,
        modalities: {
          text: patch.text ?? r.modalities.text,
          channel: patch.channel ?? currentChannel,
          category: patch.category ?? (r.modalities.category ?? true),
          description: patch.description ?? (r.modalities.description ?? true),
          visual: patch.visual ?? r.modalities.visual,
          captions: patch.captions ?? r.modalities.captions,
        },
        ...(patch.visual !== undefined ? { visualAutoDisabled: false } : {}),
        updatedAt: Date.now(),
      };
    });
    await saveRules(next);
    return next;
  });
}

export async function deleteRuleAtomic(ruleId: string): Promise<Rule[]> {
  return runRulesWriteSerialized(async () => {
    const latest = await getRules();
    const next = latest.filter((r) => r.id !== ruleId);
    await saveRules(next);
    return next;
  });
}

export async function appendRulesAtomic(newRules: Rule[]): Promise<Rule[]> {
  return runRulesWriteSerialized(async () => {
    const latest = await getRules();
    const next = [...newRules, ...latest];
    await saveRules(next);
    return next;
  });
}

export async function getSettings(): Promise<ExtensionSettings> {
  const data = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS);
  const raw = data[STORAGE_KEYS.SETTINGS] as Partial<ExtensionSettings> | undefined;
  return {
    ...DEFAULT_SETTINGS,
    ...(raw ?? {}),
    language: isLocalePreference(raw?.language) ? raw.language : DEFAULT_SETTINGS.language,
  };
}

export async function saveSettings(patch: Partial<ExtensionSettings>): Promise<ExtensionSettings> {
  const current = await getSettings();
  const next = { ...current, ...patch };
  await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: next });
  return next;
}

export async function getPersistedTotals(): Promise<PersistedTotals> {
  const data = await chrome.storage.local.get(STORAGE_KEYS.TOTAL_STATS);
  const raw = data[STORAGE_KEYS.TOTAL_STATS] as Partial<PersistedTotals> | undefined;
  return { ...DEFAULT_TOTALS, ...(raw ?? {}) };
}

export async function incrementPersistedTotals(delta: Partial<PersistedTotals>): Promise<PersistedTotals> {
  const current = await getPersistedTotals();
  const next: PersistedTotals = {
    videosScanned: current.videosScanned + (delta.videosScanned ?? 0),
    videosBlocked: current.videosBlocked + (delta.videosBlocked ?? 0),
    videosHighlighted: current.videosHighlighted + (delta.videosHighlighted ?? 0),
    watchPauses: current.watchPauses + (delta.watchPauses ?? 0),
  };
  await chrome.storage.local.set({ [STORAGE_KEYS.TOTAL_STATS]: next });
  return next;
}

export async function resetPersistedTotals(): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.TOTAL_STATS]: { ...DEFAULT_TOTALS } });
}

export function createNewRule(partial: Partial<Rule> & Pick<Rule, 'name' | 'type' | 'keywords'>): Rule {
  const now = Date.now();
  const rawThreshold = partial.threshold ?? DEFAULT_RULE_THRESHOLD;
  const normalizedThreshold = Number.isFinite(rawThreshold)
    ? Math.max(0.05, Math.min(0.99, rawThreshold > 1 ? rawThreshold / 100 : rawThreshold))
    : DEFAULT_RULE_THRESHOLD;
    const textModality = partial.modalities?.text ?? true;
    return {
    id: crypto.randomUUID(),
    name: partial.name.trim(),
    type: partial.type,
    enabled: partial.enabled ?? true,
    keywords: partial.keywords.map((k) => k.trim()).filter(Boolean),
    threshold: normalizedThreshold,
    surfaces: partial.surfaces ?? {
      feed: true,
      sidebar: true,
      shorts: true,
      watch: partial.type === 'filter',
    },
    modalities: {
      text: textModality,
      channel: partial.modalities?.channel ?? textModality,
      category: partial.modalities?.category ?? true,
      description: partial.modalities?.description ?? true,
      visual: partial.modalities?.visual ?? true,
      captions: partial.modalities?.captions ?? true,
    },
    ...(partial.modalities?.visual === false && partial.visualAutoDisabled === true
      ? { visualAutoDisabled: true }
      : partial.visualAutoDisabled === false
        ? { visualAutoDisabled: false }
        : {}),
    ...(partial.type === 'filter' && partial.rememberRevealed === true
      ? { rememberRevealed: true }
      : {}),
    glowColor: partial.glowColor ?? '#38bdf8',
    createdAt: partial.createdAt ?? now,
    updatedAt: now,
  };
}
