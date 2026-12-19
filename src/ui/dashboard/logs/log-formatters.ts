import { formatMatchReason } from '../../../shared/match-reason';
import type { ActivityLogEntry, DiagnosticLevel } from '../../../shared/types';

export function formatActivityMatchSummary(
  entry: ActivityLogEntry,
  t: (k: string, p?: Record<string, string | number>) => string
): {
  heading: string;
  detail?: string;
} {
  const formatted = formatMatchReason(
    {
      ruleId: entry.ruleId,
      ruleName: entry.ruleName,
      ruleType: entry.action === 'highlighted' ? 'highlighter' : 'filter',
      score: entry.score,
      modality: entry.modality,
      matchSource: entry.matchSource,
      matchedExcerpt: entry.matchedExcerpt,
      matchDetail: entry.matchDetail,
    },
    t
  );
  return { heading: formatted.heading, detail: formatted.detail };
}

export function buildActivityVideoHref(
  videoId: string,
  surface: ActivityLogEntry['surface']
): string | null {
  const clean = videoId.trim();
  if (!clean || /^ytai-ad-\d+$/.test(clean)) return null;
  const mixMatch = /^mix:RD([A-Za-z0-9_-]{11})$/.exec(clean);
  if (mixMatch) {
    const seed = mixMatch[1];
    return `https://www.youtube.com/watch?v=${seed}&list=RD${seed}&start_radio=1`;
  }
  if (/^mix:/.test(clean)) return null;
  if (surface === 'shorts' && /^[A-Za-z0-9_-]{11}$/.test(clean)) {
    return `https://www.youtube.com/shorts/${clean}`;
  }
  return `https://www.youtube.com/watch?v=${encodeURIComponent(clean)}`;
}

export function friendlyActionLabel(
  action: ActivityLogEntry['action'],
  t: (k: string) => string
): string {
  switch (action) {
    case 'blocked':
      return t('logs.action.blocked');
    case 'highlighted':
      return t('logs.action.highlighted');
    case 'watch_paused':
      return t('logs.action.watch_paused');
  }
}

export function levelBadgeClass(level: DiagnosticLevel): string {
  switch (level) {
    case 'error':
      return 'badge-hide';
    case 'warn':
      return 'badge-warn';
    case 'info':
      return 'badge-highlight';
    default:
      return 'badge-neutral';
  }
}

export function formatDiagTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(
    d.getMilliseconds(),
    3
  )}`;
}
