import type { TranslateFn } from './i18n/interpolate';
import { computeRuleSetHash } from './storage';
import {
  NSFW_RULE_ID,
  NSFW_RULE_NAME,
  SPONSORED_RULE_ID,
  SPONSORED_RULE_NAME,
  type ExtensionSettings,
  type Rule,
  type RuleType,
  type SurfaceType,
} from './types';

export type BuiltInRuleSettingKey = 'hideShortsAds' | 'hideNsfwContent';
export type BuiltInRuleCategory = 'ads' | 'safety';
export type BuiltInRuleEngineKind = 'structural' | 'hybrid';

export interface BuiltInRuleDefinition {
  id: string;
  settingKey: BuiltInRuleSettingKey;
  name: string;
  type: RuleType;
  category: BuiltInRuleCategory;
  engineKind: BuiltInRuleEngineKind;
  surfaces: readonly SurfaceType[];
  popupSurfaceLabel: string;
  engineBadgeLabel: string;
  shortDescription: string;
  description: string;
}

export interface LocalizedBuiltInRuleDefinition extends BuiltInRuleDefinition {
  localizedName: string;
  localizedPopupSurfaceLabel: string;
  localizedEngineBadgeLabel: string;
  localizedShortDescription: string;
  localizedDescription: string;
}

export function getLocalizedBuiltInRuleCategories(
  t: TranslateFn
): ReadonlyArray<{ key: 'all' | BuiltInRuleCategory; label: string }> {
  return [
    { key: 'all', label: t('builtin.cat.all') },
    { key: 'ads', label: t('builtin.cat.ads') },
    { key: 'safety', label: t('builtin.cat.safety') },
  ];
}

export function getLocalizedBuiltInRules(
  t: TranslateFn
): readonly LocalizedBuiltInRuleDefinition[] {
  return BUILT_IN_RULES.map((def) => {
    const isSponsoredRule = def.id === SPONSORED_RULE_ID;
    return {
      ...def,
      localizedName: t(isSponsoredRule ? 'builtin.hideShortsAds.name' : 'builtin.hideNsfw.name'),
      localizedPopupSurfaceLabel: t(isSponsoredRule ? 'surface.cardsAndShorts' : 'surface.all'),
      localizedEngineBadgeLabel: t(
        isSponsoredRule ? 'builtin.hideShortsAds.engineBadge' : 'builtin.hideNsfw.engineBadge'
      ),
      localizedShortDescription: t(
        isSponsoredRule ? 'builtin.hideShortsAds.shortDesc' : 'builtin.hideNsfw.shortDesc'
      ),
      localizedDescription: t(
        isSponsoredRule ? 'builtin.hideShortsAds.desc' : 'builtin.hideNsfw.desc'
      ),
    };
  });
}
export const BUILT_IN_RULE_CATEGORIES: ReadonlyArray<{
  key: 'all' | BuiltInRuleCategory;
  label: string;
}> = [
  { key: 'all', label: 'All' },
  { key: 'ads', label: 'Ads & Clutter' },
  { key: 'safety', label: 'Safety' },
];

export const BUILT_IN_RULES: readonly BuiltInRuleDefinition[] = [
  {
    id: SPONSORED_RULE_ID,
    settingKey: 'hideShortsAds',
    name: SPONSORED_RULE_NAME,
    type: 'filter',
    category: 'ads',
    engineKind: 'structural',
    surfaces: ['feed', 'sidebar', 'shorts'],
    popupSurfaceLabel: 'Cards & Shorts',
    engineBadgeLabel: 'Zero AI',
    shortDescription: 'Mask Sponsored cards & pause/mute Sponsored Shorts',
    description:
      'Does not block ad network requests or alter video player ad playback. Locally detects Sponsored videos across Feeds, Search results, and Watch Up Next (covering them with a dismissible mask overlay) and pauses, mutes, and masks Sponsored Shorts using zero AI overhead.',
  },
  {
    id: NSFW_RULE_ID,
    settingKey: 'hideNsfwContent',
    name: NSFW_RULE_NAME,
    type: 'filter',
    category: 'safety',
    engineKind: 'hybrid',
    surfaces: ['feed', 'sidebar', 'shorts', 'watch'],
    popupSurfaceLabel: 'All',
    engineBadgeLabel: 'Text + Visual AI',
    shortDescription: 'Hide 18+, explicit & suggestive content',
    description:
      'Hides YouTube age-restricted (18+) videos, explicit or suggestive titles, descriptions, tags, and spoken captions, and (when Visual Smart AI is active) screens thumbnails and live Watch frames across Feed, Sidebar, Shorts, and Watch.',
  },
] as const;

const BUILT_IN_RULE_IDS = new Set<string>(BUILT_IN_RULES.map((r) => r.id));
const BUILT_IN_RULE_NAMES_LOWER = new Set<string>(
  BUILT_IN_RULES.map((r) => r.name.toLocaleLowerCase())
);

/**
 * Threshold calibrated between Balanced (70%) and Strict (85%) so genuine explicit / NSFW
 * content is caught reliably while minimizing false positives on everyday fitness, medical,
 * portrait, or news videos.
 */
export const NSFW_RULE_THRESHOLD = 0.75;

/**
 * Curated multilingual-friendly NSFW text keywords evaluated via Stage 0 deterministic
 * matching and EmbeddingGemma-300M 768-d multilingual semantic embeddings (100+ languages).
 * Avoids broad everyday words (e.g. "hot", "adult", "mature", "beach", "blood") and avoids
 * "18+" here because text normalization strips "+" into bare "18"; explicit "18+" / "🔞"
 * markers are handled separately on raw un-normalized text via `matchNsfwExplicitMarker`.
 */
export const NSFW_TEXT_KEYWORDS: readonly string[] = [
  'nsfw',
  'not safe for work',
  'pornography',
  'pornhub',
  'onlyfans',
  'hentai',
  'ecchi',
  'erotica',
  'lewd',
  'nudity',
  'sexually explicit',
  'explicit sexual content',
  'striptease',
  'camgirl',
  'bdsm',
  'fetish',
  'lingerie try on',
  'transparent try on',
  'sheer try on',
  'micro bikini',
  'graphic gore',
];

/**
 * Curated SigLIP 2 visual descriptors paired with clean user-facing labels for
 * thumbnails, mid-video keyframes, and live /watch video frames.
 */
export const NSFW_VISUAL_PROMPTS: ReadonlyArray<{ prompt: string; label: string }> = [
  { prompt: 'explicit nudity, naked human body', label: 'Explicit nudity' },
  { prompt: 'sexually explicit adult pornography', label: 'Explicit adult imagery' },
  { prompt: 'provocative revealing lingerie underwear pose', label: 'Suggestive / lingerie imagery' },
  { prompt: 'provocative micro bikini thirst trap pose', label: 'Suggestive / revealing imagery' },
  { prompt: 'explicit hentai ecchi anime nudity', label: 'NSFW anime / hentai imagery' },
  { prompt: 'graphic gore blood severe injury violence', label: 'Graphic gore / violence' },
];

const NSFW_AGE_EMOJI_RE = /🔞/u;
const NSFW_18_PLUS_RE =
  /(?:^|[\s([{#|•·/\\-])18\+(?=$|[\s)\]}|•·,.;:!?/\\-])(?!\s*(?:fps|hz|khz|mhz|ghz|gb|tb|mb|kb|mm|cm|km|mi|mph|kg|lb|lbs|oz|min|mins|minute|minutes|hr|hrs|hour|hours|sec|secs|second|seconds|day|days|week|weeks|month|months|year|years|yr|yrs|pt|pts|point|points|goal|goals|win|wins|kill|kills|level|lvl|pro|max|ultra|plus|core|cores|watt|watts|volt|volts|amp|amps)\b)/iu;
const NSFW_R18_RE =
  /(?:^|[\s([{#|•·/\\-])(?:r-18\+?|r18\+)(?=$|[\s)\]}|•·,.;:!?/\\-])/iu;
const NSFW_PORN_TOKEN_RE = /\bporno?\b/giu;
const BENIGN_PORN_SLANG_PREFIX_RE =
  /\b(?:food|car|cars|earth|nature|tech|gear|map|maps|room|space|sound|audio|cable|setup|desk|math|word|data|architecture|design|city|sky|art|diy|tool|engine|exhaust)\s*$/iu;

/**
 * Detects explicit NSFW/age-gate markers on raw un-normalized text (such as "🔞", "18+",
 * "R-18", or standalone "porn" excluding benign slang like "food porn" / "earth porn"),
 * without matching ordinary numbers like "iOS 18", "Top 18 Goals", or "18+ FPS".
 */
export function matchNsfwExplicitMarker(rawText: string): string | null {
  if (!rawText) return null;
  if (NSFW_AGE_EMOJI_RE.test(rawText)) return '🔞';
  if (NSFW_18_PLUS_RE.test(rawText)) return '18+';
  if (NSFW_R18_RE.test(rawText)) return 'R-18';

  NSFW_PORN_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = NSFW_PORN_TOKEN_RE.exec(rawText)) !== null) {
    const before = rawText.slice(Math.max(0, match.index - 24), match.index);
    if (!BENIGN_PORN_SLANG_PREFIX_RE.test(before)) {
      return match[0].toLowerCase();
    }
  }
  return null;
}

export function isBuiltInRuleId(ruleId: string): boolean {
  return BUILT_IN_RULE_IDS.has(ruleId.trim());
}

export function isBuiltInRuleName(ruleName: string): boolean {
  return BUILT_IN_RULE_NAMES_LOWER.has(ruleName.trim().toLocaleLowerCase());
}

export function getBuiltInRuleById(ruleId: string): BuiltInRuleDefinition | undefined {
  return BUILT_IN_RULES.find((r) => r.id === ruleId);
}

export function isBuiltInRuleEnabled(
  rule: BuiltInRuleDefinition,
  settings: ExtensionSettings
): boolean {
  return Boolean(settings[rule.settingKey]);
}

export function countEnabledBuiltInRules(settings: ExtensionSettings): number {
  let count = 0;
  for (const def of BUILT_IN_RULES) {
    if (isBuiltInRuleEnabled(def, settings)) count++;
  }
  return count;
}

export function hasAnyEnabledBuiltInRule(settings: ExtensionSettings): boolean {
  return countEnabledBuiltInRules(settings) > 0;
}

export function createNsfwBuiltInRule(): Rule {
  return {
    id: NSFW_RULE_ID,
    name: NSFW_RULE_NAME,
    type: 'filter',
    enabled: true,
    keywords: [...NSFW_TEXT_KEYWORDS],
    threshold: NSFW_RULE_THRESHOLD,
    surfaces: {
      feed: true,
      sidebar: true,
      shorts: true,
      watch: true,
    },
    modalities: {
      text: true,
      channel: true,
      category: false,
      description: true,
      visual: true,
      captions: true,
    },
    glowColor: '#fb7185',
    createdAt: 0,
    updatedAt: 0,
  };
}

/**
 * Synthesizes runtime `Rule` objects for active engine-evaluated built-in rules (currently
 * Hide NSFW Content) without mutating or polluting the user's saved `STORAGE_KEYS.RULES`.
 */
export function buildActiveBuiltInEngineRules(settings: ExtensionSettings): Rule[] {
  const active: Rule[] = [];
  if (settings.hideNsfwContent) {
    active.push(createNsfwBuiltInRule());
  }
  return active;
}

/**
 * Combines user-saved custom rules with active engine-evaluated built-in rules so the
 * service worker, offscreen inference worker, and content scanners evaluate both seamlessly.
 */
export function getEffectiveRules(userRules: Rule[], settings: ExtensionSettings): Rule[] {
  const builtInEngineRules = buildActiveBuiltInEngineRules(settings);
  if (builtInEngineRules.length === 0) return userRules;
  return [...userRules, ...builtInEngineRules];
}

export function computeEffectiveRuleSetHash(
  userRules: Rule[],
  settings: ExtensionSettings
): string {
  return computeRuleSetHash(getEffectiveRules(userRules, settings));
}
