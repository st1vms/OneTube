import type {
  SimRule,
  SimShortItem,
  SimVideoItem,
  SimWatchVideo,
} from '../../data/site-content';

export type SurfaceTab = 'feed' | 'shorts' | 'watch';

export interface MatchableItem {
  title: string;
  channel: string;
  category?: string;
  captionExcerpt?: string;
  tags: string[];
  presetRuleIds: string[];
  isSponsored?: boolean;
  isNsfw?: boolean;
}

export interface EvaluatedVideo {
  video: SimVideoItem;
  highlightRule: SimRule | null;
  hideRule: SimRule | null;
  hasConflict: boolean;
  isHighlighted: boolean;
  isMasked: boolean;
}

export interface EvaluatedShort {
  short: SimShortItem;
  reelIndex: number;
  highlightRule: SimRule | null;
  hideRule: SimRule | null;
  hasConflict: boolean;
  isHighlighted: boolean;
  isMasked: boolean;
}

export interface EvaluatedWatch {
  video: SimWatchVideo;
  highlightRule: SimRule | null;
  matchingHideRules: SimRule[];
  hideRule: SimRule | null;
  hasConflict: boolean;
  isHighlighted: boolean;
  isMasked: boolean;
}

export function matchesTarget(target: MatchableItem, rule: SimRule): boolean {
  if (!rule.active) return false;
  if (rule.id === 'builtin-ads-shorts') return Boolean(target.isSponsored);
  if (rule.id === 'builtin-nsfw') return Boolean(target.isNsfw);
  if (!rule.custom && target.presetRuleIds.includes(rule.id)) return true;
  const haystack = `${target.title} ${target.channel} ${target.category ?? ''} ${target.captionExcerpt ?? ''} ${target.tags.join(' ')}`.toLowerCase();
  return rule.keywords.some((kw) => kw && haystack.includes(kw.toLowerCase()));
}
