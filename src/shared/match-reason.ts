import { tc } from './i18n/content-runtime';
import type { TranslateFn } from './i18n/interpolate';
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

export function formatMatchReason(
  match: RuleMatch,
  t: TranslateFn = tc
): FormattedMatchReason {
  const source = inferMatchSource(match);
  const excerpt = match.matchedExcerpt?.trim();
  let extra = match.matchDetail?.trim();

  let heading: string;
  let detail: string | undefined;

  switch (source) {
    case 'title':
      heading = t('matchReason.heading.title');
      if (excerpt) detail = t('matchReason.detail.keyword', { excerpt });
      break;
    case 'channel':
      heading = t('matchReason.heading.channel');
      if (excerpt) detail = t('matchReason.detail.keyword', { excerpt });
      break;
    case 'category': {
      const lower = excerpt?.toLowerCase();
      if (lower === 'live') {
        heading = t('matchReason.heading.live');
        detail = t('matchReason.detail.statusLive');
      } else if (lower === 'mix') {
        heading = t('matchReason.heading.mix');
        detail = t('matchReason.detail.typeMix');
      } else {
        heading = t('matchReason.heading.category');
        if (excerpt) detail = t('matchReason.detail.category', { excerpt });
      }
      break;
    }
    case 'video_info': {
      const kindLower = extra?.toLowerCase();
      if (kindLower === 'game') {
        heading = t('matchReason.heading.game');
        if (excerpt) detail = t('matchReason.detail.game', { excerpt });
        extra = undefined;
      } else if (kindLower === 'location') {
        heading = t('matchReason.heading.location');
        if (excerpt) detail = t('matchReason.detail.location', { excerpt });
        extra = undefined;
      } else {
        heading = t('matchReason.heading.videoInfo');
        if (excerpt) detail = t('matchReason.detail.info', { excerpt });
        if (kindLower === 'video info') extra = undefined;
      }
      break;
    }
    case 'tag': {
      heading = t('matchReason.heading.tag');
      if (excerpt) {
        const tag = excerpt.startsWith('#') ? excerpt : `#${excerpt}`;
        detail = t('matchReason.detail.tag', { tag });
      }
      break;
    }
    case 'description':
      heading = t('matchReason.heading.description');
      if (excerpt) detail = t('matchReason.detail.keyword', { excerpt });
      break;
    case 'title_semantic':
      heading = t('matchReason.heading.titleSemantic');
      if (excerpt) detail = t('matchReason.detail.related', { excerpt });
      break;
    case 'channel_semantic':
      heading = t('matchReason.heading.channelSemantic');
      if (excerpt) detail = t('matchReason.detail.related', { excerpt });
      break;
    case 'description_semantic':
      heading = t('matchReason.heading.descriptionSemantic');
      if (excerpt) detail = t('matchReason.detail.related', { excerpt });
      break;
    case 'tags_semantic':
      heading = t('matchReason.heading.tagsSemantic');
      if (excerpt) detail = t('matchReason.detail.related', { excerpt });
      break;
    case 'thumbnail':
      heading = t('matchReason.heading.thumbnail');
      if (excerpt) detail = t('matchReason.detail.visual', { excerpt });
      break;
    case 'cross_modal':
      heading = t('matchReason.heading.crossModal');
      if (excerpt) detail = t('matchReason.detail.combined', { excerpt });
      break;
    case 'caption':
      heading = t('matchReason.heading.caption');
      if (excerpt) detail = t('matchReason.detail.quote', { excerpt });
      break;
    case 'caption_semantic':
      heading = t('matchReason.heading.captionSemantic');
      if (excerpt) detail = t('matchReason.detail.related', { excerpt });
      break;
    case 'video_frame':
      heading = t('matchReason.heading.videoFrame');
      if (excerpt) detail = t('matchReason.detail.visual', { excerpt });
      break;
    case 'shorts_ad':
      heading = t('matchReason.heading.shortsAd');
      detail = t('matchReason.detail.sponsoredShort');
      break;
    case 'age_restricted':
      heading = t('matchReason.heading.ageRestricted');
      detail = t('matchReason.detail.ageRestricted');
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
