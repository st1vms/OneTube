import type { TranslateFn } from '../../shared/i18n/interpolate';
import { SENSITIVITY_PRESETS, type Rule, type RuleType } from '../../shared/types';
import type { UiIconName } from '../shared/Icons';

export type ModalityKey = keyof Rule['modalities'];
export type PopupTabKey = 'my-rules' | 'new-rule' | 'builtin';

export interface InlineEditDraft {
  id: string;
  type: RuleType;
  name: string;
  keywordsText: string;
  threshold: number;
  modalities: Required<Rule['modalities']>;
  visualAutoDisabled: boolean;
  rememberRevealed: boolean;
  glowColor: string;
  surfaces: Rule['surfaces'];
}

export const DEFAULT_MODALITIES: Required<Rule['modalities']> = {
  text: true,
  channel: true,
  category: true,
  description: true,
  visual: true,
  captions: true,
};

export const SOURCE_OPTIONS: ReadonlyArray<{
  key: ModalityKey;
  labelKey: string;
  titleKey: string;
  icon: UiIconName;
}> = [
  { key: 'text', labelKey: 'source.title.label', titleKey: 'source.title.title', icon: 'type' },
  { key: 'channel', labelKey: 'source.channel.label', titleKey: 'source.channel.title', icon: 'user' },
  { key: 'category', labelKey: 'source.category.label', titleKey: 'source.category.title', icon: 'tag' },
  {
    key: 'description',
    labelKey: 'source.description.label',
    titleKey: 'source.description.title',
    icon: 'file-text',
  },
  { key: 'visual', labelKey: 'source.visual.label', titleKey: 'source.visual.title', icon: 'image' },
  { key: 'captions', labelKey: 'source.captions.label', titleKey: 'source.captions.title', icon: 'captions' },
];

export const SENSITIVITY_ICONS: Record<(typeof SENSITIVITY_PRESETS)[number]['key'], UiIconName> = {
  strict: 'target',
  balanced: 'sliders',
  broad: 'radio',
};

export const SURFACE_OPTIONS: ReadonlyArray<{
  key: keyof Rule['surfaces'];
  labelKey: string;
  filterOnly?: boolean;
}> = [
  { key: 'feed', labelKey: 'surface.feed' },
  { key: 'sidebar', labelKey: 'surface.sidebar' },
  { key: 'shorts', labelKey: 'surface.shorts' },
  { key: 'watch', labelKey: 'surface.watchPlayback', filterOnly: true },
];

export function formatCompactBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatCompactSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '—';
  if (bytesPerSec < 1024 * 1024) return `${Math.max(1, Math.round(bytesPerSec / 1024))} KB/s`;
  return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
}

export function formatCompactEta(sec: number | null | undefined, t: TranslateFn): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return t('eta.calculating');
  if (sec <= 1) return t('eta.almostDone');
  if (sec < 60) return t('eta.secondsLeft', { secs: Math.round(sec) });
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return rem > 0
    ? t('eta.minutesSecondsLeft', { mins, secs: rem })
    : t('eta.minutesLeft', { mins });
}

export function formatPageTypeLabel(pageType: string, t: TranslateFn): string {
  switch (pageType) {
    case 'home':
    case 'search':
    case 'subscriptions':
    case 'watch':
    case 'shorts':
    case 'channel':
    case 'explore':
    case 'live':
    case 'playlist':
      return t(`pageType.${pageType}`);
    default:
      return t('pageType.other');
  }
}
