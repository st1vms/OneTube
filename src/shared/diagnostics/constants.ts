import type { TranslateFn } from '../i18n/interpolate';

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

export const SENSITIVE_ID_KEYS = new Set([
  'videoId',
  'videoid',
  'seedVideoId',
  'fetchVid',
  'shortId',
  'playlistId',
]);

export const SENSITIVE_CHANNEL_KEYS = new Set(['channelName', 'channel', 'sampleChannel', 'author']);

export const SENSITIVE_RULE_KEYS = new Set(['ruleId', 'ruleIds', 'ruleName', 'rule']);

export const SENSITIVE_KEYWORD_KEYS = new Set([
  'keyword',
  'keywords',
  'visualKeywords',
  'skippedNonVisualKeywords',
]);

export const SENSITIVE_TEXT_KEYS = new Set([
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

export const SENSITIVE_DETAIL_KEYS = new Set([
  'descriptionDetail',
  'visionDetail',
  'matchDetail',
  'categoryDetail',
  'captionsDetail',
]);

export const SENSITIVE_URL_KEYS = new Set([
  'url',
  'href',
  'baseUrl',
  'thumbnailUrl',
  'sampleUrl',
  'videoUrl',
  'channelUrl',
  'animatedPreviewUrl',
]);

export const SENSITIVE_PATH_KEYS = new Set(['pathname', 'path']);

export const SENTINEL_IDS = new Set(['__manual__', '__preview__', '']);

export const SAFE_DETAIL_EXACT = new Set([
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
