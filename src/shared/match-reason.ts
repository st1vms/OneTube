import type { MatchSource, RuleMatch } from './types';

export interface FormattedMatchReason {
  /** Primary reason label (e.g. "Matched in Channel name", "Matched in Title", "Matched in Video Tags") */
  heading: string;
  /** Optional supporting detail (e.g. 'Tag: #justice (1 of 18 tags)', 'Keyword: "music"') */
  detail?: string;
  /** Single-line summary for aria-label / fallback text */
  summary: string;
}

function inferMatchSource(match: RuleMatch): MatchSource {
  if (match.matchSource) return match.matchSource;
  switch (match.modality) {
    case 'exact_text':
      return 'title';
    case 'semantic_text':
      return 'title_semantic';
    case 'description_tags':
      return match.matchedExcerpt?.startsWith('#') ? 'tag' : 'description';
    case 'visual_thumbnail':
      return 'thumbnail';
    case 'caption':
      return 'caption';
    case 'video_frame':
      return 'video_frame';
    case 'shorts_ad':
      return 'shorts_ad';
    case 'nsfw_flag':
      return 'age_restricted';
    default:
      return 'title';
  }
}

export function formatMatchReason(match: RuleMatch): FormattedMatchReason {
  const source = inferMatchSource(match);
  const excerpt = match.matchedExcerpt?.trim();
  let extra = match.matchDetail?.trim();

  let heading: string;
  let detail: string | undefined;

  switch (source) {
    case 'title':
      heading = 'Matched in Title';
      if (excerpt) detail = `Keyword: "${excerpt}"`;
      break;
    case 'channel':
      heading = 'Matched in Channel name';
      if (excerpt) detail = `Keyword: "${excerpt}"`;
      break;
    case 'category': {
      const lower = excerpt?.toLowerCase();
      if (lower === 'live') {
        heading = 'Matched YouTube Live status';
        detail = 'Status: Live';
      } else if (lower === 'mix') {
        heading = 'Matched YouTube Mix playlist';
        detail = 'Type: Mix';
      } else {
        heading = 'Matched YouTube Category';
        if (excerpt) detail = `Category: ${excerpt}`;
      }
      break;
    }
    case 'video_info': {
      const kindLower = extra?.toLowerCase();
      if (kindLower === 'game') {
        heading = 'Matched YouTube Game';
        if (excerpt) detail = `Game: ${excerpt}`;
        extra = undefined;
      } else if (kindLower === 'location') {
        heading = 'Matched Video Location';
        if (excerpt) detail = `Location: ${excerpt}`;
        extra = undefined;
      } else {
        heading = 'Matched YouTube Video Info';
        if (excerpt) detail = `Info: ${excerpt}`;
        if (kindLower === 'video info') extra = undefined;
      }
      break;
    }
    case 'tag':
      heading = 'Matched in Video Tags';
      if (excerpt) detail = `Tag: ${excerpt.startsWith('#') ? excerpt : `#${excerpt}`}`;
      break;
    case 'description':
      heading = 'Matched in Description';
      if (excerpt) detail = `Keyword: "${excerpt}"`;
      break;
    case 'title_semantic':
      heading = 'Matched in Title (AI)';
      if (excerpt) detail = `Related to "${excerpt}"`;
      break;
    case 'channel_semantic':
      heading = 'Matched in Channel name (AI)';
      if (excerpt) detail = `Related to "${excerpt}"`;
      break;
    case 'description_semantic':
      heading = 'Matched in Description (AI)';
      if (excerpt) detail = `Related to "${excerpt}"`;
      break;
    case 'tags_semantic':
      heading = 'Matched in Video Tags (AI)';
      if (excerpt) detail = `Related to "${excerpt}"`;
      break;
    case 'thumbnail':
      heading = 'Matched in Thumbnail (Visual AI)';
      if (excerpt) detail = `Visual match: "${excerpt}"`;
      break;
    case 'cross_modal':
      heading = 'Matched in Text + Thumbnail (AI)';
      if (excerpt) detail = `Combined match: "${excerpt}"`;
      break;
    case 'caption':
      heading = 'Matched in Captions';
      if (excerpt) detail = `"${excerpt}"`;
      break;
    case 'caption_semantic':
      heading = 'Matched in Captions (AI)';
      if (excerpt) detail = `Related to "${excerpt}"`;
      break;
    case 'video_frame':
      heading = 'Matched in Video Frame (Visual AI)';
      if (excerpt) detail = `Visual match: "${excerpt}"`;
      break;
    case 'shorts_ad':
      heading = 'Detected as Shorts Ad';
      detail = 'Sponsored Short';
      break;
    case 'age_restricted':
      heading = 'Flagged as Age-Restricted (18+)';
      detail = 'YouTube not family-safe';
      break;
  }

  if (extra) {
    detail = detail ? `${detail} (${extra})` : extra;
  }

  const pct = Math.round(match.score * 100);
  const summary = detail
    ? `${match.ruleName} (${pct}%) — ${heading} · ${detail}`
    : `${match.ruleName} (${pct}%) — ${heading}`;

  return { heading, detail, summary };
}
