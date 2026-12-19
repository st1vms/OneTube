import type { TranslateFn } from '../../../shared/i18n/interpolate';
import {
  DEFAULT_GLOW_PRESETS,
  DEFAULT_RULE_THRESHOLD,
  getSensitivityPresetKey,
  SENSITIVITY_PRESETS,
  type RuleType,
  type SurfaceType,
} from '../../../shared/types';
import type { UiIconName } from '../../shared/Icons';

export const SENSITIVITY_ICONS: Record<(typeof SENSITIVITY_PRESETS)[number]['key'], UiIconName> = {
  strict: 'target',
  balanced: 'sliders',
  broad: 'radio',
};

export const SANDBOX_SOURCE_ICONS: Record<
  'text' | 'channel' | 'category' | 'description' | 'visual' | 'captions',
  UiIconName
> = {
  text: 'type',
  channel: 'user',
  category: 'tag',
  description: 'file-text',
  visual: 'image',
  captions: 'captions',
};

export interface DraftState {
  id: string | null;
  name: string;
  type: RuleType;
  keywordsText: string;
  threshold: number;
  glowColor: string;
  surfaces: Record<SurfaceType, boolean>;
  modalities: {
    text: boolean;
    channel: boolean;
    category: boolean;
    description: boolean;
    visual: boolean;
    captions: boolean;
  };
  visualAutoDisabled: boolean;
  rememberRevealed: boolean;
}

export function sensitivityLabel(threshold: number, t: TranslateFn): string {
  const key = getSensitivityPresetKey(threshold);
  return t(`sensitivity.${key}.label`);
}

export function createEmptyDraft(type: RuleType = 'filter'): DraftState {
  return {
    id: null,
    name: '',
    type,
    keywordsText: '',
    threshold: DEFAULT_RULE_THRESHOLD,
    glowColor: DEFAULT_GLOW_PRESETS[0],
    surfaces: {
      feed: true,
      sidebar: true,
      shorts: true,
      watch: type === 'filter',
    },
    modalities: {
      text: true,
      channel: true,
      category: true,
      description: true,
      visual: true,
      captions: true,
    },
    visualAutoDisabled: false,
    rememberRevealed: false,
  };
}

export function formatTimestamp(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return '';
  const total = Math.max(0, Math.floor(sec));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}
