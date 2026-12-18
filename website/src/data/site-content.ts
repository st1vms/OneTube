import {
  GEMMA_PROHIBITED_USE_URL,
  GEMMA_REQUIRED_NOTICE,
  GEMMA_TERMS_URL,
  ISSUES_URL,
  NON_AFFILIATION_DISCLAIMER,
  PRIVACY_POLICY_URL,
  REPO_URL,
  TERMS_OF_USE_URL,
} from '../../../src/shared/legal';
import { MODEL_CATALOG } from '../../../src/shared/model-catalog';
import type { ModelPackId } from '../../../src/shared/types';
import { APP_VERSION } from '../../../src/shared/version';

export {
  APP_VERSION,
  GEMMA_PROHIBITED_USE_URL,
  GEMMA_REQUIRED_NOTICE,
  GEMMA_TERMS_URL,
  ISSUES_URL,
  NON_AFFILIATION_DISCLAIMER,
  PRIVACY_POLICY_URL,
  REPO_URL,
  TERMS_OF_USE_URL,
};

export const RELEASES_URL = `${REPO_URL}/releases`;
export const LICENSE_URL = `${REPO_URL}/blob/main/LICENSE.md`;
export const NOTICE_URL = `${REPO_URL}/blob/main/NOTICE`;
export const CONTRIBUTING_URL = `${REPO_URL}/blob/main/CONTRIBUTING.md`;
export const LOCAL_PRIVACY_PAGE_HREF = './privacy.html';
export const DISCORD_URL = 'https://discord.gg/uF9PNcqjQe';
export const CHROME_WEB_STORE_URL: string | null = null as string | null;

export type SimRuleMode = 'highlight' | 'hide' | 'builtin';

export interface SimRule {
  id: string;
  label: string;
  mode: SimRuleMode;
  keywords: string[];
  active: boolean;
  custom?: boolean;
  builtinNote?: string;
}

export interface SimVideoItem {
  id: string;
  title: string;
  channel: string;
  duration: string;
  views: string;
  category: string;
  tags: string[];
  presetRuleIds: string[];
  modalityLabel: string;
  score: number;
  breakdown: {
    titleChannel: number;
    semantic: number;
    visual: number;
  };
  thumbGradient: 'a' | 'b' | 'c' | 'd';
}

export interface SimShortItem {
  id: string;
  title: string;
  channel: string;
  views: string;
  likes: string;
  comments: string;
  tags: string[];
  presetRuleIds: string[];
  isSponsored?: boolean;
  isNsfw?: boolean;
  modalityLabel: string;
  reasonDetail?: string;
  score: number;
  thumbGradient: 'a' | 'b' | 'c' | 'd';
}

export interface SimWatchVideo {
  id: string;
  title: string;
  channel: string;
  views: string;
  duration: string;
  captionExcerpt: string;
  tags: string[];
  presetRuleIds: string[];
  isNsfw?: boolean;
  modalityLabel: string;
  score: number;
  thumbGradient: 'a' | 'b' | 'c' | 'd';
}

export interface BentoFeatureItem {
  id: string;
  span: 'span-7' | 'span-5' | 'span-6' | 'span-4';
  title: string;
  description: string;
  note: string;
  icon: 'sparkles' | 'shelf' | 'shield' | 'shorts' | 'watch' | 'sliders';
}

export interface AiPackOption {
  id: 'basic-keyword' | ModelPackId;
  label: string;
  badge: string;
  sizeLabel: string;
  hardwareNote: string;
  languages: string;
  description: string;
  modalities: string[];
}

export const INITIAL_SIM_RULES: SimRule[] = [
  {
    id: 'hl-space',
    label: 'Space & Astrophysics',
    mode: 'highlight',
    keywords: ['space', 'jwst', 'telescope', 'nebula', 'astrophysics', 'orbit', 'exoplanet'],
    active: true,
  },
  {
    id: 'hl-piano',
    label: 'Piano & Music Theory',
    mode: 'highlight',
    keywords: ['piano', 'chord', 'harmony', 'sonata', 'jazz', 'music theory'],
    active: true,
  },
  {
    id: 'hl-devlog',
    label: 'Indie Devlogs',
    mode: 'highlight',
    keywords: ['devlog', 'shader', 'game engine', 'pixel art', 'indie game'],
    active: false,
  },
  {
    id: 'hide-spoilers',
    label: 'Game Spoilers',
    mode: 'hide',
    keywords: ['ending', 'final boss', 'spoiler', 'leaked', 'plot twist'],
    active: true,
  },
  {
    id: 'hide-clickbait',
    label: 'Clickbait & Drama',
    mode: 'hide',
    keywords: ['you wont believe', 'gone wrong', 'exposed', 'drama', 'shocking'],
    active: true,
  },
  {
    id: 'builtin-ads-shorts',
    label: 'Hide Sponsored Videos/Shorts',
    mode: 'builtin',
    keywords: ['sponsored'],
    active: true,
    builtinNote: 'Optional (off by default in app). Does not block ad network requests or alter video player ad playback.',
  },
  {
    id: 'builtin-nsfw',
    label: 'Hide NSFW Content',
    mode: 'builtin',
    keywords: ['age-restricted', 'nsfw'],
    active: false,
    builtinNote: 'Optional (off by default in app). Not a parental-control tool.',
  },
];

export const SIM_FEED_VIDEOS: SimVideoItem[] = [
  {
    id: 'vid-jwst',
    title: 'JWST Captures Carbon Molecules in a Distant Exoplanet Atmosphere',
    channel: 'Deep Sky Observatory',
    duration: '18:42',
    views: '412K views',
    category: 'Science & Technology',
    tags: ['space', 'jwst', 'exoplanet', 'astrophysics'],
    presetRuleIds: ['hl-space'],
    modalityLabel: 'Semantic · 0.91',
    score: 0.91,
    breakdown: { titleChannel: 0.78, semantic: 0.91, visual: 0.84 },
    thumbGradient: 'a',
  },
  {
    id: 'vid-spoiler-conflict',
    title: 'Final Boss & Secret Ending Explained (Deep Space Horizon)',
    channel: 'LoreVault Gaming',
    duration: '24:10',
    views: '680K views',
    category: 'Gaming',
    tags: ['final boss', 'ending', 'spoiler', 'space'],
    presetRuleIds: ['hl-space', 'hide-spoilers'],
    modalityLabel: 'Keyword + Semantic · 0.95',
    score: 0.95,
    breakdown: { titleChannel: 0.95, semantic: 0.89, visual: 0.42 },
    thumbGradient: 'b',
  },
  {
    id: 'vid-piano',
    title: 'Why Bill Evans Voiced Minor Ninth Chords Like Watercolors',
    channel: 'Harmonic Studio',
    duration: '14:19',
    views: '198K views',
    category: 'Music',
    tags: ['piano', 'chord', 'harmony', 'jazz', 'music theory'],
    presetRuleIds: ['hl-piano'],
    modalityLabel: 'Semantic · 0.88',
    score: 0.88,
    breakdown: { titleChannel: 0.82, semantic: 0.88, visual: 0.79 },
    thumbGradient: 'd',
  },
  {
    id: 'vid-clickbait',
    title: 'EXPOSED!! Everything Went GONE WRONG in 24 Hours (Shocking Drama)',
    channel: 'Daily Hype Clips',
    duration: '10:04',
    views: '1.2M views',
    category: 'Entertainment',
    tags: ['exposed', 'gone wrong', 'drama', 'shocking'],
    presetRuleIds: ['hide-clickbait'],
    modalityLabel: 'Keyword · 1.00',
    score: 1.0,
    breakdown: { titleChannel: 1.0, semantic: 0.86, visual: 0.61 },
    thumbGradient: 'c',
  },
  {
    id: 'vid-devlog',
    title: 'Writing a Raymarched Cloud Shader from Scratch — Indie Devlog #12',
    channel: 'Voxel & Light',
    duration: '16:33',
    views: '94K views',
    category: 'Science & Technology',
    tags: ['devlog', 'shader', 'indie game'],
    presetRuleIds: ['hl-devlog'],
    modalityLabel: 'Semantic · 0.86',
    score: 0.86,
    breakdown: { titleChannel: 0.81, semantic: 0.86, visual: 0.74 },
    thumbGradient: 'a',
  },
  {
    id: 'vid-neutral',
    title: 'Sourdough Hydration Experiments: 68% vs 82% Crumb Comparison',
    channel: 'Bench & Oven',
    duration: '11:50',
    views: '265K views',
    category: 'Howto & Style',
    tags: ['baking', 'bread', 'cooking'],
    presetRuleIds: [],
    modalityLabel: 'No rule matched',
    score: 0.14,
    breakdown: { titleChannel: 0.08, semantic: 0.14, visual: 0.11 },
    thumbGradient: 'd',
  },
];

export const SIM_SHORTS_ITEMS: SimShortItem[] = [
  {
    id: 'short-nebula',
    title: '60s Tour of the Pillars of Creation in Infrared',
    channel: '@DeepSkyShort',
    views: '890K views',
    likes: '84K',
    comments: '1.2K',
    tags: ['space', 'nebula', 'infrared', 'jwst'],
    presetRuleIds: ['hl-space'],
    modalityLabel: 'AI topic match',
    score: 0.9,
    thumbGradient: 'a',
  },
  {
    id: 'short-ad',
    title: 'Sponsored Short — Cloud Wallet Promo',
    channel: 'Sponsored',
    views: 'Ad label detected',
    likes: '1.1K',
    comments: '48',
    tags: ['sponsored', 'ad', 'promo'],
    presetRuleIds: ['builtin-ads-shorts'],
    isSponsored: true,
    modalityLabel: 'Sponsored Short / Ad',
    reasonDetail: 'Sponsored badge detected in page',
    score: 1.0,
    thumbGradient: 'c',
  },
  {
    id: 'short-spoiler',
    title: 'Secret Post-Credit Twist Leaked!',
    channel: '@SpoilerClips',
    views: '310K views',
    likes: '19K',
    comments: '2.4K',
    tags: ['spoiler', 'ending', 'leaked', 'twist'],
    presetRuleIds: ['hide-spoilers'],
    modalityLabel: 'Keyword match',
    reasonDetail: 'Evaluated while preloaded before scroll-into-view',
    score: 0.96,
    thumbGradient: 'b',
  },
  {
    id: 'short-piano',
    title: 'Jazz Reharmonization in 30 Seconds (Minor 9ths)',
    channel: '@HarmonicStudio',
    views: '420K views',
    likes: '52K',
    comments: '890',
    tags: ['piano', 'jazz', 'chord', 'harmony'],
    presetRuleIds: ['hl-piano'],
    modalityLabel: 'AI topic match',
    score: 0.89,
    thumbGradient: 'd',
  },
  {
    id: 'short-nsfw',
    title: 'Late-Night Age-Restricted Club Clip (18+)',
    channel: '@AfterHoursClips',
    views: '215K views',
    likes: '14K',
    comments: '610',
    tags: ['18+', 'age-restricted', 'nsfw'],
    presetRuleIds: ['builtin-nsfw'],
    isNsfw: true,
    modalityLabel: 'Age-restricted / 18+ flag',
    reasonDetail: 'YouTube age-restriction signal detected',
    score: 0.93,
    thumbGradient: 'c',
  },
];

export const SIM_WATCH_VIDEOS: SimWatchVideo[] = [
  {
    id: 'watch-boss',
    title: 'Late-Game Boss & Secret Ending Walkthrough',
    channel: 'LoreVault Gaming',
    views: '680K views',
    duration: '24:10',
    captionExcerpt: 'Caption [04:12]: "And right after the final boss falls, the secret ending reveals..."',
    tags: ['final boss', 'ending', 'spoiler', 'walkthrough'],
    presetRuleIds: ['hide-spoilers'],
    modalityLabel: 'Caption + Video frame',
    score: 0.92,
    thumbGradient: 'b',
  },
  {
    id: 'watch-jwst',
    title: 'JWST Deep Field Spectra — Detecting Exoplanet Biosignatures',
    channel: 'Deep Sky Observatory',
    views: '412K views',
    duration: '18:42',
    captionExcerpt: 'Caption [02:35]: "Infrared spectroscopy from JWST resolves methane and carbon dioxide..."',
    tags: ['space', 'jwst', 'exoplanet', 'astrophysics'],
    presetRuleIds: ['hl-space'],
    modalityLabel: 'AI topic match',
    score: 0.91,
    thumbGradient: 'a',
  },
  {
    id: 'watch-piano',
    title: 'Bill Evans Harmony Breakdown — Minor Ninths & Rootless Voicings',
    channel: 'Harmonic Studio',
    views: '198K views',
    duration: '14:19',
    captionExcerpt: 'Caption [01:48]: "Notice how this rootless piano chord resolves smoothly into the ii-V-I..."',
    tags: ['piano', 'chord', 'harmony', 'jazz'],
    presetRuleIds: ['hl-piano'],
    modalityLabel: 'AI topic match',
    score: 0.88,
    thumbGradient: 'd',
  },
  {
    id: 'watch-clickbait',
    title: 'EXPOSED!! Everything Went GONE WRONG in 24 Hours (Shocking Drama)',
    channel: 'Daily Hype Clips',
    views: '1.2M views',
    duration: '10:04',
    captionExcerpt: 'Caption [00:18]: "You will not believe what happened next in this shocking drama..."',
    tags: ['exposed', 'gone wrong', 'drama', 'shocking'],
    presetRuleIds: ['hide-clickbait'],
    modalityLabel: 'Keyword + Caption',
    score: 0.98,
    thumbGradient: 'c',
  },
  {
    id: 'watch-sourdough',
    title: 'Sourdough Hydration Experiments: 68% vs 82% Crumb Comparison',
    channel: 'Bench & Oven',
    views: '265K views',
    duration: '11:50',
    captionExcerpt: 'Caption [03:04]: "At 82% hydration, coil folds build gluten tension without tearing..."',
    tags: ['sourdough', 'baking', 'bread', 'cooking'],
    presetRuleIds: [],
    modalityLabel: 'Caption match',
    score: 0.87,
    thumbGradient: 'd',
  },
];

export const BENTO_FEATURES: BentoFeatureItem[] = [
  {
    id: 'hybrid-ai',
    span: 'span-7',
    icon: 'sparkles',
    title: 'Hybrid Multilingual Rules (100+ Languages)',
    description:
      'Combine instant Unicode-normalized keyword matching with on-device EmbeddingGemma-300M semantic embeddings and SigLIP 2 Base visual understanding across titles, channels, categories, structured tags, descriptions, captions, thumbnails, and playback frames.',
    note: 'Works immediately in Basic keyword mode with zero downloads, or upgrade to Smart AI anytime.',
  },
  {
    id: 'highlighted-shelves',
    span: 'span-5',
    icon: 'shelf',
    title: 'Native Glowing Highlighted Shelves',
    description:
      'Relocates original YouTube video cards into a dedicated "Highlighted for you" shelf at the top of Home, Subscriptions, Search, and Watch Up Next—so native hover previews, queue buttons, and menus work identically.',
    note: 'Shorts stay compact with a badge; matched Shorts get a floating Highlighted Shorts navigator.',
  },
  {
    id: 'non-destructive',
    span: 'span-4',
    icon: 'shield',
    title: 'Non-Destructive Masking & Conflict Safety',
    description:
      'Hidden videos stay masked in place with the rule name, modality, score, and a one-click Reveal anyway button. When a video matches both a Filter and a Highlighter, Hide always wins.',
    note: 'Highlighted videos that later match a Filter return immediately to their original slot masked.',
  },
  {
    id: 'shorts-builtins',
    span: 'span-4',
    icon: 'shorts',
    title: 'Preloaded Shorts & Optional Built-in Rules',
    description:
      'Evaluates preloaded Shorts before they scroll into view so matched clips pause behind a mask. Optional Hide Sponsored Videos/Shorts detects Sponsored videos across Feeds, Search results, Watch Up Next, and Shorts, masking cards and pausing/muting Shorts.',
    note: 'Hide Sponsored Videos/Shorts does not block ad network requests or alter video player ad playback. Hide NSFW Content is optional and not a parental-control tool.',
  },
  {
    id: 'watch-guard',
    span: 'span-4',
    icon: 'watch',
    title: 'Watch Page Multimodal Guard',
    description:
      'Screens active /watch playback using metadata, captions/transcripts, and low-FPS sampled <video> frames processed purely in memory. Matches pause and blur the player with a Continue override.',
    note: 'Sampled frames are never saved to disk or sent off your device.',
  },
  {
    id: 'dashboard-sandbox',
    span: 'span-6',
    icon: 'sliders',
    title: 'Popup, Live Rule Sandbox & Redacted Diagnostics',
    description:
      'Test any rule against pasted YouTube links, custom titles, or local images before enabling it. Review local Activity history and copy redacted-by-default diagnostic reports with pseudonyms.',
    note: 'Includes JSON rule backup/import, threshold tuning, and hardware WebGPU/WASM controls.',
  },
  {
    id: 'first-run-consent',
    span: 'span-6',
    icon: 'shield',
    title: 'First-Run Consent Gate & Traffic Controls',
    description:
      'Before reading or modifying a single YouTube page, Picalu shows a clear disclosure screen. Low-Traffic mode is enabled by default, and Page-Data-Only mode stops background youtube.com lookups.',
    note: 'Zero developer servers, zero analytics, and zero remote executable code.',
  },
];

export const AI_PACK_OPTIONS: AiPackOption[] = [
  {
    id: 'basic-keyword',
    label: 'Basic Keyword Mode',
    badge: 'Default · Instant',
    sizeLabel: '0 MB download',
    hardwareNote: 'Runs everywhere immediately — no AI model weights needed',
    languages: '100+ scripts (Unicode-normalized)',
    description:
      'Instant exact and fuzzy keyword, channel, category, structured metadata, and caption matching directly in the extension with zero model downloads.',
    modalities: ['Title & Channel', 'Tags & Descriptions', 'Captions & Categories'],
  },
  {
    id: 'text-only-lite',
    label: MODEL_CATALOG['text-only-lite'].label,
    badge: 'CPU / Laptop Friendly',
    sizeLabel: `~${MODEL_CATALOG['text-only-lite'].estimatedDownloadMb} MB`,
    hardwareNote: 'Great for WASM SIMD CPUs or lightweight setups',
    languages: '100+ languages (EmbeddingGemma-300M q4)',
    description: MODEL_CATALOG['text-only-lite'].description,
    modalities: ['Semantic Text', 'Multilingual Entities', 'Captions & Metadata'],
  },
  {
    id: 'multilingual-lite',
    label: MODEL_CATALOG['multilingual-lite'].label,
    badge: 'Recommended',
    sizeLabel: `~${MODEL_CATALOG['multilingual-lite'].estimatedDownloadMb} MB`,
    hardwareNote: 'Best balance for WebGPU & modern WASM SIMD browsers',
    languages: '100+ languages (EmbeddingGemma q4 + SigLIP 2)',
    description: MODEL_CATALOG['multilingual-lite'].description,
    modalities: ['Semantic Text', 'Thumbnails', 'Memory-Only /watch Frames'],
  },
  {
    id: 'multilingual-balanced',
    label: MODEL_CATALOG['multilingual-balanced'].label,
    badge: 'Max Precision',
    sizeLabel: `~${MODEL_CATALOG['multilingual-balanced'].estimatedDownloadMb} MB`,
    hardwareNote: 'Ideal for discrete GPUs with WebGPU FP16 acceleration',
    languages: '100+ languages (EmbeddingGemma q8 + SigLIP 2 FP16)',
    description: MODEL_CATALOG['multilingual-balanced'].description,
    modalities: ['High-Precision Text', 'FP16 WebGPU Vision', 'Memory-Only Frames'],
  },
];
