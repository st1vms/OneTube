import React, { useMemo, useState } from 'react';
import {
  INITIAL_SIM_RULES,
  SIM_FEED_VIDEOS,
  SIM_SHORTS_ITEMS,
  SIM_WATCH_VIDEOS,
  type SimRule,
  type SimShortItem,
  type SimVideoItem,
  type SimWatchVideo,
} from '../data/site-content';
import { EyeOffIcon, PlayIcon, SparklesIcon } from './Icons';
import { useWebsiteI18n } from '../useWebsiteI18n';

type SurfaceTab = 'feed' | 'shorts' | 'watch';

interface MatchableItem {
  title: string;
  channel: string;
  category?: string;
  captionExcerpt?: string;
  tags: string[];
  presetRuleIds: string[];
  isSponsored?: boolean;
  isNsfw?: boolean;
}

interface EvaluatedVideo {
  video: SimVideoItem;
  highlightRule: SimRule | null;
  hideRule: SimRule | null;
  hasConflict: boolean;
  isHighlighted: boolean;
  isMasked: boolean;
}

interface EvaluatedShort {
  short: SimShortItem;
  reelIndex: number;
  highlightRule: SimRule | null;
  hideRule: SimRule | null;
  hasConflict: boolean;
  isHighlighted: boolean;
  isMasked: boolean;
}

interface EvaluatedWatch {
  video: SimWatchVideo;
  highlightRule: SimRule | null;
  matchingHideRules: SimRule[];
  hideRule: SimRule | null;
  hasConflict: boolean;
  isHighlighted: boolean;
  isMasked: boolean;
}

function matchesTarget(target: MatchableItem, rule: SimRule): boolean {
  if (!rule.active) return false;
  if (rule.id === 'builtin-ads-shorts') return Boolean(target.isSponsored);
  if (rule.id === 'builtin-nsfw') return Boolean(target.isNsfw);
  if (!rule.custom && target.presetRuleIds.includes(rule.id)) return true;
  const haystack = `${target.title} ${target.channel} ${target.category ?? ''} ${target.captionExcerpt ?? ''} ${target.tags.join(' ')}`.toLowerCase();
  return rule.keywords.some((kw) => kw && haystack.includes(kw.toLowerCase()));
}

export function InteractiveSimulator(): React.JSX.Element {
  const { t } = useWebsiteI18n();
  const [surface, setSurface] = useState<SurfaceTab>('feed');

  const getRuleLabel = (rule: SimRule) =>
    rule.custom ? rule.label : t(`sim.rule.${rule.id}.label`);
  const getRuleNote = (rule: SimRule) =>
    rule.builtinNote ? t(`sim.rule.${rule.id}.note`) : undefined;
  const [rules, setRules] = useState<SimRule[]>(INITIAL_SIM_RULES);
  const [customText, setCustomText] = useState('');
  const [customMode, setCustomMode] = useState<'hide' | 'highlight'>('hide');

  // Home feed state
  const [revealedIds, setRevealedIds] = useState<string[]>([]);
  const [openBreakdownId, setOpenBreakdownId] = useState<string | null>(null);

  // Desktop Shorts slider + Queue Drawer state
  const [activeShortIndex, setActiveShortIndex] = useState(0);
  const [queueDrawerOpen, setQueueDrawerOpen] = useState(true);
  const [revealedShortIds, setRevealedShortIds] = useState<string[]>([]);

  // Desktop Watch Monitor + Up Next state
  const [activeWatchId, setActiveWatchId] = useState<string>(SIM_WATCH_VIDEOS[0].id);
  const [dismissedWatchRules, setDismissedWatchRules] = useState<Record<string, string[]>>({});
  const [revealedUpNextIds, setRevealedUpNextIds] = useState<string[]>([]);

  const toggleRule = (id: string) => {
    setRules((prev) => prev.map((r) => (r.id === id ? { ...r, active: !r.active } : r)));
  };

  const removeCustomRule = (id: string) => {
    setRules((prev) => prev.filter((r) => r.id !== id));
  };

  const handleAddCustomRule = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = customText.trim();
    if (!cleaned) return;
    const tokens = cleaned
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    const newRule: SimRule = {
      id: `custom-${Date.now()}`,
      label: cleaned,
      mode: customMode,
      keywords: tokens.length > 0 ? tokens : [cleaned],
      active: true,
      custom: true,
    };
    setRules((prev) => [...prev, newRule]);
    setCustomText('');
  };

  const toggleReveal = (id: string) => {
    setRevealedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleShortReveal = (id: string) => {
    setRevealedShortIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const toggleUpNextReveal = (id: string) => {
    setRevealedUpNextIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const activeHighlightRules = useMemo(
    () => rules.filter((r) => r.active && r.mode === 'highlight'),
    [rules]
  );
  const activeFilterRules = useMemo(
    () => rules.filter((r) => r.active && (r.mode === 'hide' || r.mode === 'builtin')),
    [rules]
  );

  // 1. Evaluate Home Feed
  const evaluatedVideos = useMemo<EvaluatedVideo[]>(() => {
    return SIM_FEED_VIDEOS.map((video) => {
      const highlightRule = activeHighlightRules.find((r) => matchesTarget(video, r)) ?? null;
      const hideRule = activeFilterRules.find((r) => matchesTarget(video, r)) ?? null;
      const hasConflict = Boolean(highlightRule && hideRule);
      const isMasked = Boolean(hideRule);
      const isHighlighted = Boolean(highlightRule && !hideRule);
      return { video, highlightRule, hideRule, hasConflict, isHighlighted, isMasked };
    });
  }, [activeHighlightRules, activeFilterRules]);

  const highlightedShelfItems = evaluatedVideos.filter((item) => item.isHighlighted);
  const mainFeedItems = evaluatedVideos.filter((item) => !item.isHighlighted);
  const maskedCount = evaluatedVideos.filter((item) => item.isMasked).length;
  const conflictCount = evaluatedVideos.filter((item) => item.hasConflict).length;

  // 2. Evaluate Desktop Shorts Timeline & Queue
  const evaluatedShorts = useMemo<EvaluatedShort[]>(() => {
    return SIM_SHORTS_ITEMS.map((short, reelIndex) => {
      const highlightRule = activeHighlightRules.find((r) => matchesTarget(short, r)) ?? null;
      const hideRule = activeFilterRules.find((r) => matchesTarget(short, r)) ?? null;
      const hasConflict = Boolean(highlightRule && hideRule);
      const isMasked = Boolean(hideRule);
      const isHighlighted = Boolean(highlightRule && !hideRule);
      return { short, reelIndex, highlightRule, hideRule, hasConflict, isHighlighted, isMasked };
    });
  }, [activeHighlightRules, activeFilterRules]);

  const queuedShorts = useMemo(
    () => evaluatedShorts.filter((s) => s.isHighlighted),
    [evaluatedShorts]
  );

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

  // 3. Evaluate Watch Video & Up Next
  const evaluatedWatchVideos = useMemo<EvaluatedWatch[]>(() => {
    return SIM_WATCH_VIDEOS.map((video) => {
      const highlightRule = activeHighlightRules.find((r) => matchesTarget(video, r)) ?? null;
      const matchingHideRules = activeFilterRules.filter((r) => matchesTarget(video, r));
      const hideRule = matchingHideRules[0] ?? null;
      const hasConflict = Boolean(highlightRule && hideRule);
      const isMasked = Boolean(hideRule);
      const isHighlighted = Boolean(highlightRule && !hideRule);
      return {
        video,
        highlightRule,
        matchingHideRules,
        hideRule,
        hasConflict,
        isHighlighted,
        isMasked,
      };
    });
  }, [activeHighlightRules, activeFilterRules]);

  const activeWatchItem =
    evaluatedWatchVideos.find((w) => w.video.id === activeWatchId) ?? evaluatedWatchVideos[0];
  const dismissedForActiveWatch = dismissedWatchRules[activeWatchItem.video.id] ?? [];
  const activeWatchBlockRule =
    activeWatchItem.matchingHideRules.find((r) => !dismissedForActiveWatch.includes(r.id)) ?? null;
  const dismissedWatchBlockRule = !activeWatchBlockRule
    ? (activeWatchItem.matchingHideRules.find((r) => dismissedForActiveWatch.includes(r.id)) ?? null)
    : null;

  const upNextOthers = evaluatedWatchVideos.filter((w) => w.video.id !== activeWatchItem.video.id);
  const upNextHighlighted = upNextOthers.filter((w) => w.isHighlighted);
  const upNextRegular = upNextOthers.filter((w) => !w.isHighlighted);

  const hasAnyOverride =
    revealedIds.length > 0 ||
    revealedShortIds.length > 0 ||
    revealedUpNextIds.length > 0 ||
    Object.values(dismissedWatchRules).some((list) => list.length > 0);

  const resetAllOverrides = () => {
    setRevealedIds([]);
    setRevealedShortIds([]);
    setRevealedUpNextIds([]);
    setDismissedWatchRules({});
  };

  const dismissWatchRule = (videoId: string, ruleId: string) => {
    setDismissedWatchRules((prev) => {
      const current = prev[videoId] ?? [];
      if (current.includes(ruleId)) return prev;
      return { ...prev, [videoId]: [...current, ruleId] };
    });
  };

  const restoreWatchGuard = (videoId: string) => {
    setDismissedWatchRules((prev) => {
      const next = { ...prev };
      delete next[videoId];
      return next;
    });
  };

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
              onClick={() => toggleReveal(video.id)}
            >
              {t('hero.revealAnyway')}
            </button>
          </div>
        )}

        {isRevealedBlocked && (
          <button
            type="button"
            className="yt-rehide-chip"
            onClick={() => toggleReveal(video.id)}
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
                setOpenBreakdownId(isBreakdownOpen ? null : `${location}-${video.id}`)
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

  const renderUpNextItem = (item: EvaluatedWatch, inShelf: boolean) => {
    const { video, highlightRule, hideRule } = item;
    const revealed = revealedUpNextIds.includes(video.id);
    const showMask = item.isMasked && !revealed;

    return (
      <div
        key={`${inShelf ? 'shelf' : 'upnext'}-${video.id}`}
        className={`yt-upnext-card${item.isHighlighted ? ' is-highlighted' : ''}${showMask ? ' is-masked' : ''}${item.isMasked && revealed ? ' is-revealed-blocked' : ''}`}
      >
        {showMask && hideRule ? (
          <div className="yt-upnext-mask">
            <div className="yt-upnext-mask-text">
              <strong>{t('sim.hiddenPrefix', { label: getRuleLabel(hideRule) })}</strong>
              <span>{t(`sim.watch.${video.id}.modality`)}</span>
            </div>
            <button
              type="button"
              className="reveal-btn"
              onClick={() => toggleUpNextReveal(video.id)}
            >
              {t('hero.revealAnyway')}
            </button>
          </div>
        ) : (
          <div className="yt-upnext-row">
            <button
              type="button"
              className="yt-upnext-select"
              onClick={() => setActiveWatchId(video.id)}
            >
              <span className={`yt-upnext-thumb accent-${video.thumbGradient}`}>
                <PlayIcon size={14} />
                <span className="yt-upnext-dur">{video.duration}</span>
              </span>
              <span className="yt-upnext-info">
                <span className="yt-upnext-title">{t(`sim.watch.${video.id}.title`)}</span>
                <span className="yt-upnext-meta">
                  {video.channel} · {t(`sim.watch.${video.id}.views`)}
                </span>
                <span className="yt-upnext-badges">
                  {item.isHighlighted && highlightRule && (
                    <span className="pill pill-accent">
                      {Math.round(video.score * 100)}% · {getRuleLabel(highlightRule)}
                    </span>
                  )}
                  {item.isMasked && revealed && hideRule && (
                    <span className="pill pill-hide">
                      {t('sim.revealedLabel', { label: getRuleLabel(hideRule) })}
                    </span>
                  )}
                </span>
              </span>
            </button>
            {item.isMasked && revealed && (
              <button
                type="button"
                className="reveal-btn"
                onClick={() => toggleUpNextReveal(video.id)}
              >
                {t('hero.hideAgain')}
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <section className="section" id="demo">
      <div className="container">
        <div className="section-header">
          <span className="eyebrow">
            <span className="eyebrow-dot" aria-hidden="true" />
            <span className="eyebrow-text">{t('sim.eyebrow')}</span>
          </span>
          <h2 className="section-title">{t('sim.title')}</h2>
          <p className="section-subtitle">
            {t('sim.subtitlePre')} <code>sourdough</code> {t('sim.subtitleOr')} <code>jwst</code>
            {t('sim.subtitlePost')}
          </p>
        </div>

        <div className="sim-shell">
          <div className="sim-topbar">
            <div className="tablist" role="tablist" aria-label={t('sim.tabsAria')}>
              <button
                type="button"
                role="tab"
                aria-selected={surface === 'feed'}
                className="tab-btn"
                onClick={() => setSurface('feed')}
              >
                {t('sim.tabFeed')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={surface === 'shorts'}
                className="tab-btn"
                onClick={() => setSurface('shorts')}
              >
                {t('sim.tabShorts')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={surface === 'watch'}
                className="tab-btn"
                onClick={() => setSurface('watch')}
              >
                {t('sim.tabWatch')}
              </button>
            </div>

            <div className="sim-stats-strip">
              <span className="pill pill-accent">
                {t('sim.statHighlighted', { count: highlightedShelfItems.length })}
              </span>
              <span className="pill pill-hide">{t('sim.statMasked', { count: maskedCount })}</span>
              <span className="pill pill-warn">
                {t('sim.statConflict', { count: conflictCount })}
              </span>
              {hasAnyOverride && (
                <button type="button" className="reveal-btn" onClick={resetAllOverrides}>
                  {t('sim.hideAllRevealed')}
                </button>
              )}
            </div>
          </div>

          <div className="sim-controls">
            <div>
              <p className="control-group-title">{t('sim.activeRulesTitle')}</p>
              <div className="chip-wrap">
                {rules.map((rule) => {
                  const activeClass = !rule.active
                    ? ''
                    : rule.mode === 'highlight'
                      ? ' active-highlight'
                      : rule.mode === 'hide'
                        ? ' active-hide'
                        : ' active-builtin';

                  const prefix =
                    rule.mode === 'highlight' ? '★ ' : rule.mode === 'hide' ? '✕ ' : '⚙ ';
                  const label = getRuleLabel(rule);

                  return (
                    <span
                      key={rule.id}
                      className="rule-chip-item"
                    >
                      <button
                        type="button"
                        className={`rule-chip${activeClass}`}
                        aria-pressed={rule.active}
                        title={getRuleNote(rule)}
                        onClick={() => toggleRule(rule.id)}
                      >
                        <span>
                          {prefix}
                          {label}
                        </span>
                      </button>
                      {rule.custom && (
                        <button
                          type="button"
                          className="reveal-btn"
                          aria-label={t('sim.removeRuleAria', { label })}
                          onClick={() => removeCustomRule(rule.id)}
                        >
                          ×
                        </button>
                      )}
                    </span>
                  );
                })}
              </div>
            </div>

            <div>
              <p className="control-group-title">{t('sim.addCustomTitle')}</p>
              <form className="custom-rule-form" onSubmit={handleAddCustomRule}>
                <input
                  type="text"
                  className="text-input"
                  value={customText}
                  onChange={(e) => setCustomText(e.target.value)}
                  placeholder={t('sim.customPlaceholder')}
                  aria-label={t('sim.customInputAria')}
                />
                <div className="mode-select" role="group" aria-label={t('sim.customActionAria')}>
                  <button
                    type="button"
                    className={customMode === 'hide' ? 'selected-hide' : ''}
                    onClick={() => setCustomMode('hide')}
                  >
                    {t('sim.actionHide')}
                  </button>
                  <button
                    type="button"
                    className={customMode === 'highlight' ? 'selected-highlight' : ''}
                    onClick={() => setCustomMode('highlight')}
                  >
                    {t('sim.actionHighlight')}
                  </button>
                </div>
                <button type="submit" className="btn btn-primary btn-sm">
                  {t('sim.addRuleBtn')}
                </button>
              </form>
            </div>
          </div>

          {surface === 'feed' && (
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
          )}

          {surface === 'shorts' && (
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
                            onClick={() => toggleShortReveal(currentShort.short.id)}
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
                              onClick={() => toggleShortReveal(currentShort.short.id)}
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
                      onClick={() => setActiveShortIndex((i) => Math.max(0, i - 1))}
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
                        setActiveShortIndex((i) => Math.min(SIM_SHORTS_ITEMS.length - 1, i + 1))
                      }
                    >
                      {t('sim.nextShortBtn')}
                    </button>
                  </div>
                </div>

                {queuedShorts.length > 0 && (
                  <aside
                    className="yt-shorts-queue-panel"
                    aria-label={t('sim.queuePanelAria')}
                  >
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
                            onClick={() => setQueueDrawerOpen(false)}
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
                                  onClick={() => setActiveShortIndex(q.reelIndex)}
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
                        onClick={() => setQueueDrawerOpen((open) => !open)}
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
                            if (prevQueuedShort) setActiveShortIndex(prevQueuedShort.reelIndex);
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
                            if (nextQueuedShort) setActiveShortIndex(nextQueuedShort.reelIndex);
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
          )}

          {surface === 'watch' && (
            <div role="tabpanel" aria-label={t('sim.watchTabPanelAria')} className="yt-watch-desktop">
              <div className="yt-watch-primary">
                <div className="yt-watch-player-shell">
                  <div
                    className={`yt-watch-video-canvas accent-${activeWatchItem.video.thumbGradient}${activeWatchBlockRule ? ' is-blurred' : ''}`}
                  >
                    <div className="yt-watch-canvas-top">
                      <span className="pill pill-accent">{t('sim.watchMonitorPill')}</span>
                      <span className="pill pill-success">{t('sim.watchFpsPill')}</span>
                    </div>

                    <div className="yt-watch-caption-strip">
                      <span>{t(`sim.watch.${activeWatchItem.video.id}.caption`)}</span>
                    </div>

                    <div className="yt-watch-controls-bar">
                      <div className="yt-watch-scrubber" aria-hidden="true">
                        <div className="yt-watch-scrubber-fill" />
                      </div>
                      <div className="yt-watch-controls-row">
                        <span>
                          {activeWatchBlockRule ? t('sim.watchPaused') : t('sim.watchPlaying')} ·
                          04:12 / {activeWatchItem.video.duration}
                        </span>
                        <span>{t('sim.watchCcPill')}</span>
                      </div>
                    </div>
                  </div>

                  {activeWatchBlockRule && (
                    <div className="yt-watch-overlay">
                      <div className="yt-watch-dialog">
                        <span className="pill pill-hide">{t('sim.watchBadge')}</span>
                        <h3 className="yt-watch-dialog-title">
                          {t('sim.watchPausedBy', { label: getRuleLabel(activeWatchBlockRule) })}
                        </h3>
                        <span className="pill pill-hide">
                          {Math.round(activeWatchItem.video.score * 100)}% ·{' '}
                          {getRuleLabel(activeWatchBlockRule)}
                        </span>
                        <p className="yt-watch-dialog-reason">
                          {t('sim.watchConfidence', {
                            modality: t(`sim.watch.${activeWatchItem.video.id}.modality`),
                            pct: Math.round(activeWatchItem.video.score * 100),
                          })}
                        </p>
                        <div className="yt-watch-dialog-excerpt">
                          {t(`sim.watch.${activeWatchItem.video.id}.caption`)}
                        </div>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() =>
                            dismissWatchRule(activeWatchItem.video.id, activeWatchBlockRule.id)
                          }
                        >
                          {t('sim.watchContinue')}
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                <div className="yt-watch-meta-bar">
                  <h3 className="sim-card-title" style={{ fontSize: '1.08rem' }}>
                    {t(`sim.watch.${activeWatchItem.video.id}.title`)}
                  </h3>
                  <div className="yt-watch-status-row">
                    <span className="sim-card-channel">
                      {activeWatchItem.video.channel} ·{' '}
                      {t(`sim.watch.${activeWatchItem.video.id}.views`)}
                    </span>

                    <div className="mini-badge-row" style={{ marginTop: 0 }}>
                      {activeWatchBlockRule ? (
                        <span className="pill pill-hide">
                          {t('sim.watchPausedBy', { label: getRuleLabel(activeWatchBlockRule) })}
                        </span>
                      ) : dismissedWatchBlockRule ? (
                        <>
                          <span className="pill pill-warn">
                            {t('sim.watchDismissed', {
                              label: getRuleLabel(dismissedWatchBlockRule),
                            })}
                          </span>
                          <button
                            type="button"
                            className="reveal-btn"
                            onClick={() => restoreWatchGuard(activeWatchItem.video.id)}
                          >
                            {t('sim.watchReenable')}
                          </button>
                        </>
                      ) : activeWatchItem.highlightRule ? (
                        <span className="pill pill-accent">
                          {t('sim.watchHighlighted', {
                            label: getRuleLabel(activeWatchItem.highlightRule),
                          })}
                        </span>
                      ) : (
                        <span className="pill pill-success">{t('sim.watchClean')}</span>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              <aside className="yt-upnext-col" aria-label={t('sim.upNextAria')}>
                {upNextHighlighted.length > 0 && (
                  <div className="yt-upnext-shelf">
                    <div className="shelf-header" style={{ marginBottom: 10 }}>
                      <span className="shelf-title" style={{ fontSize: '0.88rem' }}>
                        <SparklesIcon size={15} />
                        <span>{t('sim.shelfTitle')}</span>
                      </span>
                      <span className="pill pill-accent">{upNextHighlighted.length}</span>
                    </div>
                    <div className="yt-upnext-list">
                      {upNextHighlighted.map((item) => renderUpNextItem(item, true))}
                    </div>
                  </div>
                )}

                <div className="yt-upnext-regular">
                  <p className="control-group-title" style={{ marginBottom: 10 }}>
                    {t('sim.upNextTitle')}
                  </p>
                  <div className="yt-upnext-list">
                    {upNextRegular.map((item) => renderUpNextItem(item, false))}
                  </div>
                </div>
              </aside>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
