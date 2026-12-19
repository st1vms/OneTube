import React from 'react';
import type { SimRule } from '../../data/site-content';
import { useWebsiteI18n } from '../../useWebsiteI18n';
import { EyeOffIcon, PlayIcon, SparklesIcon } from '../Icons';
import type { EvaluatedVideo } from './simulator-types';

interface SimulatorFeedViewProps {
  highlightedShelfItems: EvaluatedVideo[];
  mainFeedItems: EvaluatedVideo[];
  revealedIds: string[];
  openBreakdownId: string | null;
  getRuleLabel: (rule: SimRule) => string;
  onToggleReveal: (id: string) => void;
  onToggleBreakdown: (key: string | null) => void;
}

export function SimulatorFeedView({
  highlightedShelfItems,
  mainFeedItems,
  revealedIds,
  openBreakdownId,
  getRuleLabel,
  onToggleReveal,
  onToggleBreakdown,
}: SimulatorFeedViewProps): React.JSX.Element {
  const { t } = useWebsiteI18n();

  const renderVideoCard = (item: EvaluatedVideo, location: 'shelf' | 'feed') => {
    const { video, highlightRule, hideRule, hasConflict } = item;
    const revealed = revealedIds.includes(video.id);
    const showMask = item.isMasked && !revealed;
    const isRevealedBlocked = item.isMasked && revealed;
    const isBreakdownOpen = openBreakdownId === `${location}-${video.id}`;

    return (
      <article
        key={`${location}-${video.id}`}
        className={`sim-video-card${item.isHighlighted ? ' highlighted' : ''}${showMask ? ' masked' : ''}${isRevealedBlocked ? ' revealed-blocked' : ''}`}
      >
        {showMask && hideRule && (
          <div className="hatched-mask-overlay">
            <EyeOffIcon size={22} />
            <div className="mask-rule-name">
              {t('sim.hiddenBy', { label: getRuleLabel(hideRule) })}
            </div>
            <div className="mask-reason">{t(`sim.feed.${video.id}.modality`)}</div>
            {hasConflict && <span className="pill pill-warn">{t('sim.conflictOverride')}</span>}
            <button
              type="button"
              className="reveal-btn"
              onClick={() => onToggleReveal(video.id)}
            >
              {t('hero.revealAnyway')}
            </button>
          </div>
        )}

        {isRevealedBlocked && (
          <button
            type="button"
            className="yt-rehide-chip"
            onClick={() => onToggleReveal(video.id)}
          >
            {t('hero.hideAgain')}
          </button>
        )}

        <div className={`sim-thumb mini-thumb accent-${video.thumbGradient}`}>
          <span className="sim-thumb-tag">{t(`sim.feed.${video.id}.category`)}</span>
          <PlayIcon size={28} />
          <span className="mini-duration">{video.duration}</span>
        </div>

        <div className="sim-card-body">
          <h3 className="sim-card-title">{t(`sim.feed.${video.id}.title`)}</h3>
          <div className="sim-card-channel">
            {video.channel} · {t(`sim.feed.${video.id}.views`)}
          </div>

          <div className="mini-badge-row">
            {item.isHighlighted && highlightRule && (
              <span className="pill pill-accent">
                {getRuleLabel(highlightRule)} · {video.score.toFixed(2)}
              </span>
            )}
            {isRevealedBlocked && hideRule && (
              <span className="pill pill-hide">
                {t('sim.revealedLabel', { label: getRuleLabel(hideRule) })}
              </span>
            )}
            {hasConflict && <span className="pill pill-warn">{t('sim.conflictSuppressed')}</span>}
            {!item.isHighlighted && !item.isMasked && (
              <span className="pill">{t('sim.passedThrough')}</span>
            )}

            <button
              type="button"
              className="pill"
              style={{ cursor: 'pointer' }}
              onClick={() =>
                onToggleBreakdown(isBreakdownOpen ? null : `${location}-${video.id}`)
              }
            >
              {isBreakdownOpen ? t('sim.hideScores') : t('sim.inspectScore')}
            </button>
          </div>

          {isBreakdownOpen && (
            <div className="breakdown-drawer">
              {t('sim.breakdown', {
                title: video.breakdown.titleChannel.toFixed(2),
                semantic: video.breakdown.semantic.toFixed(2),
                visual: video.breakdown.visual.toFixed(2),
              })}
            </div>
          )}
        </div>
      </article>
    );
  };

  return (
    <div role="tabpanel" aria-label={t('sim.feedTabPanelAria')}>
      {highlightedShelfItems.length > 0 && (
        <div className="shelf-box">
          <div className="shelf-header">
            <span className="shelf-title">
              <SparklesIcon size={17} />
              <span>{t('sim.shelfTitle')}</span>
            </span>
            <span className="pill pill-accent">{t('sim.shelfMeta')}</span>
          </div>
          <div className="feed-grid">
            {highlightedShelfItems.map((item) => renderVideoCard(item, 'shelf'))}
          </div>
        </div>
      )}

      <div className="feed-grid">
        {mainFeedItems.map((item) => renderVideoCard(item, 'feed'))}
      </div>
    </div>
  );
}
