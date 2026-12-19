import React from 'react';
import { SIM_SHORTS_ITEMS, type SimRule } from '../../data/site-content';
import { useWebsiteI18n } from '../../useWebsiteI18n';
import { EyeOffIcon, PlayIcon } from '../Icons';
import type { EvaluatedShort } from './simulator-types';

interface SimulatorShortsViewProps {
  evaluatedShorts: EvaluatedShort[];
  queuedShorts: EvaluatedShort[];
  activeShortIndex: number;
  queueDrawerOpen: boolean;
  revealedShortIds: string[];
  getRuleLabel: (rule: SimRule) => string;
  onSetActiveShortIndex: (next: number | ((prev: number) => number)) => void;
  onSetQueueDrawerOpen: (next: boolean | ((prev: boolean) => boolean)) => void;
  onToggleShortReveal: (id: string) => void;
}

export function SimulatorShortsView({
  evaluatedShorts,
  queuedShorts,
  activeShortIndex,
  queueDrawerOpen,
  revealedShortIds,
  getRuleLabel,
  onSetActiveShortIndex,
  onSetQueueDrawerOpen,
  onToggleShortReveal,
}: SimulatorShortsViewProps): React.JSX.Element {
  const { t } = useWebsiteI18n();

  const safeShortIndex = Math.max(0, Math.min(activeShortIndex, SIM_SHORTS_ITEMS.length - 1));
  const currentShort = evaluatedShorts[safeShortIndex];
  const currentShortRevealed =
    currentShort.isMasked && revealedShortIds.includes(currentShort.short.id);
  const showCurrentShortMask = currentShort.isMasked && !currentShortRevealed;

  const queueRelations = queuedShorts.map((q) =>
    q.reelIndex === safeShortIndex
      ? 'playing'
      : q.reelIndex < safeShortIndex
        ? 'passed'
        : 'upcoming'
  );
  const playingQueueIdx = queueRelations.indexOf('playing');
  const passedQueueCount = queueRelations.filter((r) => r === 'passed').length;
  const upcomingQueueCount = queueRelations.filter((r) => r === 'upcoming').length;
  const prevQueuedShort = [...queuedShorts]
    .reverse()
    .find((q) => q.reelIndex < safeShortIndex);
  const nextQueuedShort = queuedShorts.find((q) => q.reelIndex > safeShortIndex);

  let queueBarLabel = t('sim.queueBarHighlighted', { total: queuedShorts.length });
  let queuePositionSubtitle = t('sim.queuePosBeforeFirst', { ahead: upcomingQueueCount });
  if (queuedShorts.length > 0) {
    if (playingQueueIdx !== -1) {
      queueBarLabel = t('sim.queueBarPlaying', {
        index: playingQueueIdx + 1,
        total: queuedShorts.length,
        ahead: upcomingQueueCount,
      });
      queuePositionSubtitle =
        upcomingQueueCount > 0
          ? t('sim.queuePosPlayingAhead', {
              index: playingQueueIdx + 1,
              total: queuedShorts.length,
              ahead: upcomingQueueCount,
            })
          : t('sim.queuePosPlayingEnd', {
              index: playingQueueIdx + 1,
              total: queuedShorts.length,
            });
    } else if (passedQueueCount === 0) {
      queueBarLabel = t('sim.queueBarHighlighted', { total: queuedShorts.length });
      queuePositionSubtitle = t('sim.queuePosBeforeFirst', { ahead: upcomingQueueCount });
    } else if (upcomingQueueCount === 0) {
      queueBarLabel = t('sim.queueBarAhead', {
        total: queuedShorts.length,
        ahead: upcomingQueueCount,
      });
      queuePositionSubtitle = t('sim.queuePosPastAll', { total: queuedShorts.length });
    } else {
      queueBarLabel = t('sim.queueBarAhead', {
        total: queuedShorts.length,
        ahead: upcomingQueueCount,
      });
      queuePositionSubtitle = t('sim.queuePosBetween', {
        passed: passedQueueCount,
        next: passedQueueCount + 1,
        ahead: upcomingQueueCount,
      });
    }
  }

  return (
    <div role="tabpanel" aria-label={t('sim.shortsTabPanelAria')}>
      <div className="shelf-header" style={{ marginBottom: 14 }}>
        <span className="pill pill-accent">
          {t('sim.shortsBanner', {
            current: safeShortIndex + 1,
            total: SIM_SHORTS_ITEMS.length,
          })}
        </span>
        <span className="pill">{t('sim.shortsAdNote')}</span>
      </div>

      <div className="yt-shorts-desktop-stage">
        <div className="yt-shorts-viewport-col">
          <div className="yt-shorts-reel-group">
            <article
              className={`yt-shorts-reel-frame accent-${currentShort.short.thumbGradient}${currentShort.isHighlighted ? ' is-highlighted' : ''}${currentShortRevealed ? ' is-revealed-blocked' : ''}`}
            >
              {currentShort.isHighlighted && currentShort.highlightRule && (
                <div className="yt-shorts-highlight-pills">
                  <span className="pill pill-accent">
                    {Math.round(currentShort.short.score * 100)}% ·{' '}
                    {getRuleLabel(currentShort.highlightRule)}
                  </span>
                </div>
              )}

              {currentShortRevealed && currentShort.hideRule && (
                <>
                  <div className="yt-shorts-highlight-pills">
                    <span className="pill pill-hide">
                      {currentShort.short.isSponsored
                        ? t('sim.adPill', { label: getRuleLabel(currentShort.hideRule) })
                        : `${Math.round(currentShort.short.score * 100)}% · ${getRuleLabel(currentShort.hideRule)}`}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="yt-rehide-chip"
                    onClick={() => onToggleShortReveal(currentShort.short.id)}
                  >
                    {t('hero.hideAgain')}
                  </button>
                </>
              )}

              {showCurrentShortMask && currentShort.hideRule && (
                <div className="hatched-mask-overlay yt-shorts-mask-overlay">
                  <div className="yt-shorts-mask-card">
                    <EyeOffIcon size={24} />
                    <span className="pill pill-hide">
                      {currentShort.short.isSponsored ? t('sim.adHidden') : t('sim.hidden')}
                    </span>
                    <div className="mask-rule-name">
                      {t('sim.blockedByRule', {
                        label: getRuleLabel(currentShort.hideRule),
                      })}
                      {!currentShort.short.isSponsored &&
                        ` ${t('sim.blockedMatchPct', { pct: Math.round(currentShort.short.score * 100) })}`}
                    </div>
                    <div className="mask-reason">
                      {t(`sim.short.${currentShort.short.id}.modality`)}
                      {currentShort.short.reasonDetail
                        ? ` · ${t(`sim.short.${currentShort.short.id}.reasonDetail`)}`
                        : ''}
                    </div>
                    {currentShort.hasConflict && (
                      <span className="pill pill-warn">{t('sim.conflictOverride')}</span>
                    )}
                    <button
                      type="button"
                      className="reveal-btn"
                      onClick={() => onToggleShortReveal(currentShort.short.id)}
                    >
                      {t('sim.revealContinue')}
                    </button>
                  </div>
                </div>
              )}

              <div className="yt-shorts-reel-top">
                <span className="pill">
                  {t('sim.shortsCounter', {
                    current: safeShortIndex + 1,
                    total: SIM_SHORTS_ITEMS.length,
                  })}
                </span>
                {currentShort.short.isSponsored && (
                  <span className="pill pill-warn">{t('sim.sponsored')}</span>
                )}
                {currentShort.short.isNsfw && (
                  <span className="pill pill-hide">{t('sim.nsfwFlagged')}</span>
                )}
              </div>

              <div className="yt-shorts-reel-center-play" aria-hidden="true">
                <PlayIcon size={34} />
              </div>

              <div className="yt-shorts-reel-bottom">
                <div className="yt-shorts-channel-row">
                  <span className="yt-shorts-avatar" aria-hidden="true">
                    {currentShort.short.channel.slice(0, 2).toUpperCase()}
                  </span>
                  <strong>
                    {currentShort.short.isSponsored
                      ? t(`sim.short.${currentShort.short.id}.channel`)
                      : currentShort.short.channel}
                  </strong>
                  <span className="yt-shorts-sub-pill">{t('sim.subscribe')}</span>
                </div>
                <h3 className="yt-shorts-reel-title">
                  {t(`sim.short.${currentShort.short.id}.title`)}
                </h3>
                <div className="yt-shorts-reel-meta">
                  {t(`sim.short.${currentShort.short.id}.views`)}
                </div>
                <div className="yt-shorts-progress" aria-hidden="true">
                  <div className="yt-shorts-progress-bar" />
                </div>
              </div>
            </article>

            <div className="yt-shorts-action-rail" aria-label={t('sim.shortsActionsAria')}>
              <div className="yt-shorts-rail-item">
                <span className="yt-shorts-rail-circle" aria-hidden="true">
                  ▲
                </span>
                <span>{currentShort.short.likes}</span>
              </div>
              <div className="yt-shorts-rail-item">
                <span className="yt-shorts-rail-circle" aria-hidden="true">
                  ▼
                </span>
                <span>{t('sim.dislike')}</span>
              </div>
              <div className="yt-shorts-rail-item">
                <span className="yt-shorts-rail-circle" aria-hidden="true">
                  💬
                </span>
                <span>{currentShort.short.comments}</span>
              </div>
              <div className="yt-shorts-rail-item">
                <span className="yt-shorts-rail-circle" aria-hidden="true">
                  ↗
                </span>
                <span>{t('sim.share')}</span>
              </div>
            </div>
          </div>

          <div className="yt-shorts-step-controls">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              aria-label={t('sim.prevShortAria')}
              disabled={safeShortIndex === 0}
              onClick={() => onSetActiveShortIndex((i) => Math.max(0, i - 1))}
            >
              {t('sim.prevShortBtn')}
            </button>
            <span className="pill">
              {t('sim.slideCounter', {
                current: safeShortIndex + 1,
                total: SIM_SHORTS_ITEMS.length,
              })}
            </span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              aria-label={t('sim.nextShortAria')}
              disabled={safeShortIndex === SIM_SHORTS_ITEMS.length - 1}
              onClick={() =>
                onSetActiveShortIndex((i) => Math.min(SIM_SHORTS_ITEMS.length - 1, i + 1))
              }
            >
              {t('sim.nextShortBtn')}
            </button>
          </div>
        </div>

        {queuedShorts.length > 0 && (
          <aside className="yt-shorts-queue-panel" aria-label={t('sim.queuePanelAria')}>
            {queueDrawerOpen && (
              <div className="yt-shorts-queue-drawer">
                <div className="yt-shorts-queue-header">
                  <div className="yt-shorts-queue-header-main">
                    <div className="yt-shorts-queue-title">
                      <span className="yt-shorts-queue-dot" aria-hidden="true" />
                      <span>{t('sim.highlightedShortsTitle')}</span>
                      <span className="yt-shorts-queue-count">{queuedShorts.length}</span>
                    </div>
                    <div className="yt-shorts-queue-position">{queuePositionSubtitle}</div>
                  </div>
                  <button
                    type="button"
                    className="yt-shorts-queue-close"
                    aria-label={t('sim.closeShortsDrawerAria')}
                    onClick={() => onSetQueueDrawerOpen(false)}
                  >
                    ×
                  </button>
                </div>

                <div className="yt-shorts-queue-list">
                  {(() => {
                    let markerInserted = playingQueueIdx !== -1;
                    const rows: React.ReactNode[] = [];

                    queuedShorts.forEach((q, idx) => {
                      const relation = queueRelations[idx];
                      const isPlaying = relation === 'playing';
                      const isPassed = relation === 'passed';
                      const isNextTarget = q.short.id === nextQueuedShort?.short.id;

                      if (!markerInserted && relation === 'upcoming') {
                        rows.push(
                          <div key="you-are-here" className="yt-shorts-queue-marker">
                            <span>
                              {passedQueueCount === 0
                                ? t('sim.youAreHereAbove')
                                : t('sim.youAreHere')}
                            </span>
                          </div>
                        );
                        markerInserted = true;
                      }

                      rows.push(
                        <button
                          key={q.short.id}
                          type="button"
                          className={`yt-shorts-queue-item${isPlaying ? ' is-playing' : ''}${isPassed ? ' is-passed' : ''}${isNextTarget ? ' is-next' : ''}`}
                          onClick={() => onSetActiveShortIndex(q.reelIndex)}
                        >
                          <span
                            className={`yt-shorts-queue-thumb accent-${q.short.thumbGradient}`}
                          >
                            <span className="yt-shorts-queue-idx">#{idx + 1}</span>
                          </span>
                          <span className="yt-shorts-queue-item-body">
                            <span className="yt-shorts-queue-item-title">
                              {t(`sim.short.${q.short.id}.title`)}
                            </span>
                            <span className="yt-shorts-queue-item-meta">
                              <span>{q.short.channel}</span>
                              <span
                                className={`yt-shorts-queue-status is-${isPlaying ? 'playing' : isPassed ? 'passed' : isNextTarget ? 'next' : 'upcoming'}`}
                              >
                                {isPlaying
                                  ? t('sim.statusPlaying')
                                  : isPassed
                                    ? t('sim.statusPassed')
                                    : isNextTarget
                                      ? t('sim.statusUpNext')
                                      : t('sim.statusAhead')}
                              </span>
                            </span>
                            {q.highlightRule && (
                              <span className="pill pill-accent" style={{ fontSize: 10 }}>
                                {Math.round(q.short.score * 100)}% ·{' '}
                                {getRuleLabel(q.highlightRule)}
                              </span>
                            )}
                          </span>
                        </button>
                      );
                    });

                    if (!markerInserted) {
                      rows.push(
                        <div key="you-are-here-end" className="yt-shorts-queue-marker">
                          <span>{t('sim.youAreHereEnd')}</span>
                        </div>
                      );
                    }

                    return rows;
                  })()}
                </div>
              </div>
            )}

            <div className="yt-shorts-queue-bar">
              <button
                type="button"
                className="yt-shorts-queue-toggle"
                aria-expanded={queueDrawerOpen}
                onClick={() => onSetQueueDrawerOpen((open) => !open)}
              >
                <span className="yt-shorts-queue-dot" aria-hidden="true" />
                <span>{queueBarLabel}</span>
                <span aria-hidden="true">{queueDrawerOpen ? '▾' : '▴'}</span>
              </button>

              <div className="yt-shorts-queue-nav">
                <button
                  type="button"
                  className="yt-shorts-queue-nav-btn"
                  aria-label={t('sim.prevHighlightedAria')}
                  disabled={!prevQueuedShort}
                  onClick={() => {
                    if (prevQueuedShort) onSetActiveShortIndex(prevQueuedShort.reelIndex);
                  }}
                >
                  {t('sim.prevBtn')}
                </button>
                <button
                  type="button"
                  className="yt-shorts-queue-nav-btn is-primary"
                  aria-label={t('sim.nextHighlightedAria')}
                  disabled={!nextQueuedShort}
                  onClick={() => {
                    if (nextQueuedShort) onSetActiveShortIndex(nextQueuedShort.reelIndex);
                  }}
                >
                  {t('sim.nextBtn')}
                </button>
              </div>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
