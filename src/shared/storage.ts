import { isLocalePreference } from './i18n/locales';
import {
  DEFAULT_RULE_THRESHOLD,
  DEFAULT_SETTINGS,
  isChannelModalityEnabled,
  type ExtensionSettings,
  type Rule,
  type RuleType,
} from './types';
import { fallbackClassifyKeywordsVisual } from './visualizability';

export const STORAGE_KEYS = {
  RULES: 'ytai_rules',
  SETTINGS: 'ytai_settings',
  TOTAL_STATS: 'ytai_total_stats',
} as const;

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
    return {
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
  });
}

export async function getRules(): Promise<Rule[]> {
  const data = await chrome.storage.local.get(STORAGE_KEYS.RULES);
  return normalizeRules(data[STORAGE_KEYS.RULES]);
}

export async function saveRules(rules: Rule[]): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.RULES]: rules });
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
    glowColor: partial.glowColor ?? '#38bdf8',
    createdAt: partial.createdAt ?? now,
    updatedAt: now,
  };
}
