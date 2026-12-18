import React, { useMemo, useState } from 'react';
import {
  INITIAL_SIM_RULES,
  SIM_FEED_VIDEOS,
  SIM_SHORTS_ITEMS,
  SIM_WATCH_VIDEOS,
  type SimRule,
} from '../data/site-content';
import { useWebsiteI18n } from '../useWebsiteI18n';
import {
  matchesTarget,
  type EvaluatedShort,
  type EvaluatedVideo,
  type EvaluatedWatch,
  type SurfaceTab,
} from './simulator/simulator-types';
import { SimulatorFeedView } from './simulator/SimulatorFeedView';
import { SimulatorRuleControls } from './simulator/SimulatorRuleControls';
import { SimulatorShortsView } from './simulator/SimulatorShortsView';
import { SimulatorWatchView } from './simulator/SimulatorWatchView';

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
      .map((part) => part.trim())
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

          <SimulatorRuleControls
            rules={rules}
            customText={customText}
            customMode={customMode}
            getRuleLabel={getRuleLabel}
            getRuleNote={getRuleNote}
            onToggleRule={toggleRule}
            onRemoveCustomRule={removeCustomRule}
            onCustomTextChange={setCustomText}
            onCustomModeChange={setCustomMode}
            onAddCustomRule={handleAddCustomRule}
          />

          {surface === 'feed' && (
            <SimulatorFeedView
              highlightedShelfItems={highlightedShelfItems}
              mainFeedItems={mainFeedItems}
              revealedIds={revealedIds}
              openBreakdownId={openBreakdownId}
              getRuleLabel={getRuleLabel}
              onToggleReveal={toggleReveal}
              onToggleBreakdown={setOpenBreakdownId}
            />
          )}

          {surface === 'shorts' && (
            <SimulatorShortsView
              evaluatedShorts={evaluatedShorts}
              queuedShorts={queuedShorts}
              activeShortIndex={activeShortIndex}
              queueDrawerOpen={queueDrawerOpen}
              revealedShortIds={revealedShortIds}
              getRuleLabel={getRuleLabel}
              onSetActiveShortIndex={setActiveShortIndex}
              onSetQueueDrawerOpen={setQueueDrawerOpen}
              onToggleShortReveal={toggleShortReveal}
            />
          )}

          {surface === 'watch' && (
            <SimulatorWatchView
              activeWatchItem={activeWatchItem}
              activeWatchBlockRule={activeWatchBlockRule}
              dismissedWatchBlockRule={dismissedWatchBlockRule}
              upNextHighlighted={upNextHighlighted}
              upNextRegular={upNextRegular}
              revealedUpNextIds={revealedUpNextIds}
              getRuleLabel={getRuleLabel}
              onSelectWatchVideo={setActiveWatchId}
              onDismissWatchRule={dismissWatchRule}
              onRestoreWatchGuard={restoreWatchGuard}
              onToggleUpNextReveal={toggleUpNextReveal}
            />
          )}
        </div>
      </div>
    </section>
  );
}
