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
  const [surface, setSurface] = useState<SurfaceTab>('feed');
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

  let queueBarLabel = `${queuedShorts.length} Highlighted`;
  let queuePositionSubtitle = `Before #1 · ${upcomingQueueCount} ahead`;
  if (queuedShorts.length > 0) {
    if (playingQueueIdx !== -1) {
      queueBarLabel = `#${playingQueueIdx + 1}/${queuedShorts.length} · ${queuedShorts.length} Highlighted · ${upcomingQueueCount} ahead`;
      queuePositionSubtitle =
        upcomingQueueCount > 0
          ? `Playing #${playingQueueIdx + 1} of ${queuedShorts.length} · ${upcomingQueueCount} ahead`
          : `Playing #${playingQueueIdx + 1} of ${queuedShorts.length} · end of list`;
    } else if (passedQueueCount === 0) {
      queueBarLabel = `${queuedShorts.length} Highlighted`;
      queuePositionSubtitle = `Before #1 · ${upcomingQueueCount} ahead`;
    } else if (upcomingQueueCount === 0) {
      queueBarLabel = `${queuedShorts.length} Highlighted · ${upcomingQueueCount} ahead`;
      queuePositionSubtitle = `Past all ${queuedShorts.length} · scroll down for more`;
    } else {
      queueBarLabel = `${queuedShorts.length} Highlighted · ${upcomingQueueCount} ahead`;
      queuePositionSubtitle = `Between #${passedQueueCount} & #${passedQueueCount + 1} · ${upcomingQueueCount} ahead`;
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
            <div className="mask-rule-name">Hidden by {hideRule.label}</div>
            <div className="mask-reason">{video.modalityLabel}</div>
            {hasConflict && <span className="pill pill-warn">Filter overrides Highlight</span>}
            <button
              type="button"
              className="reveal-btn"
              onClick={() => toggleReveal(video.id)}
            >
              Reveal anyway
            </button>
          </div>
        )}

        {isRevealedBlocked && (
          <button
            type="button"
            className="yt-rehide-chip"
            onClick={() => toggleReveal(video.id)}
          >
            Hide again
          </button>
        )}

        <div className={`sim-thumb mini-thumb accent-${video.thumbGradient}`}>
          <span className="sim-thumb-tag">{video.category}</span>
          <PlayIcon size={28} />
          <span className="mini-duration">{video.duration}</span>
        </div>

        <div className="sim-card-body">
          <h3 className="sim-card-title">{video.title}</h3>
          <div className="sim-card-channel">
            {video.channel} · {video.views}
          </div>

          <div className="mini-badge-row">
            {item.isHighlighted && highlightRule && (
              <span className="pill pill-accent">
                {highlightRule.label} · {video.score.toFixed(2)}
              </span>
            )}
            {isRevealedBlocked && hideRule && (
              <span className="pill pill-hide">Revealed ({hideRule.label})</span>
            )}
            {hasConflict && <span className="pill pill-warn">Highlight suppressed</span>}
            {!item.isHighlighted && !item.isMasked && (
              <span className="pill">Passed through</span>
            )}

            <button
              type="button"
              className="pill"
              style={{ cursor: 'pointer' }}
              onClick={() =>
                setOpenBreakdownId(isBreakdownOpen ? null : `${location}-${video.id}`)
              }
            >
              {isBreakdownOpen ? 'Hide scores' : 'Inspect score'}
            </button>
          </div>

          {isBreakdownOpen && (
            <div className="breakdown-drawer">
              Title/Channel: {video.breakdown.titleChannel.toFixed(2)} · Semantic:{' '}
              {video.breakdown.semantic.toFixed(2)} · Visual: {video.breakdown.visual.toFixed(2)}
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
              <strong>Hidden: {hideRule.label}</strong>
              <span>{video.modalityLabel}</span>
            </div>
            <button
              type="button"
              className="reveal-btn"
              onClick={() => toggleUpNextReveal(video.id)}
            >
              Reveal anyway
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
                <span className="yt-upnext-title">{video.title}</span>
                <span className="yt-upnext-meta">
                  {video.channel} · {video.views}
                </span>
                <span className="yt-upnext-badges">
                  {item.isHighlighted && highlightRule && (
                    <span className="pill pill-accent">
                      {Math.round(video.score * 100)}% · {highlightRule.label}
                    </span>
                  )}
                  {item.isMasked && revealed && hideRule && (
                    <span className="pill pill-hide">Revealed ({hideRule.label})</span>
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
                Hide again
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
            <span className="eyebrow-dot" />
            Interactive Simulator
          </span>
          <h2 className="section-title">Play with Picalu Before You Install</h2>
          <p className="section-subtitle">
            Toggle topics, add your own Hide or Highlight keyword (try <code>sourdough</code> or{' '}
            <code>jwst</code>), test conflict safety, and inspect Desktop Shorts and Watch playback
            guards.
          </p>
        </div>

        <div className="sim-shell">
          <div className="sim-topbar">
            <div className="tablist" role="tablist" aria-label="YouTube surface simulations">
              <button
                type="button"
                role="tab"
                aria-selected={surface === 'feed'}
                className="tab-btn"
                onClick={() => setSurface('feed')}
              >
                Home Feed
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={surface === 'shorts'}
                className="tab-btn"
                onClick={() => setSurface('shorts')}
              >
                Shorts Overlay
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={surface === 'watch'}
                className="tab-btn"
                onClick={() => setSurface('watch')}
              >
                Watch Monitor
              </button>
            </div>

            <div className="sim-stats-strip">
              <span className="pill pill-accent">{highlightedShelfItems.length} Highlighted</span>
              <span className="pill pill-hide">{maskedCount} Masked</span>
              <span className="pill pill-warn">{conflictCount} Conflict Guarded</span>
              {hasAnyOverride && (
                <button type="button" className="reveal-btn" onClick={resetAllOverrides}>
                  Hide all revealed
                </button>
              )}
            </div>
          </div>

          <div className="sim-controls">
            <div>
              <p className="control-group-title">Active Rules &amp; Built-in Presets</p>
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

                  return (
                    <span
                      key={rule.id}
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                    >
                      <button
                        type="button"
                        className={`rule-chip${activeClass}`}
                        aria-pressed={rule.active}
                        title={rule.builtinNote}
                        onClick={() => toggleRule(rule.id)}
                      >
                        <span>
                          {prefix}
                          {rule.label}
                        </span>
                      </button>
                      {rule.custom && (
                        <button
                          type="button"
                          className="reveal-btn"
                          aria-label={`Remove custom rule ${rule.label}`}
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
              <p className="control-group-title">Add Custom Keyword Rule</p>
              <form className="custom-rule-form" onSubmit={handleAddCustomRule}>
                <input
                  type="text"
                  className="text-input"
                  value={customText}
                  onChange={(e) => setCustomText(e.target.value)}
                  placeholder="e.g. sourdough, jwst, shader"
                  aria-label="Custom rule keyword"
                />
                <div className="mode-select" role="group" aria-label="Custom rule action">
                  <button
                    type="button"
                    className={customMode === 'hide' ? 'selected-hide' : ''}
                    onClick={() => setCustomMode('hide')}
                  >
                    Hide
                  </button>
                  <button
                    type="button"
                    className={customMode === 'highlight' ? 'selected-highlight' : ''}
                    onClick={() => setCustomMode('highlight')}
                  >
                    Highlight
                  </button>
                </div>
                <button type="submit" className="btn btn-primary btn-sm">
                  Add Rule
                </button>
              </form>
            </div>
          </div>

          {surface === 'feed' && (
            <div role="tabpanel" aria-label="Home Feed simulation">
              {highlightedShelfItems.length > 0 && (
                <div className="shelf-box">
                  <div className="shelf-header">
                    <span className="shelf-title">
                      <SparklesIcon size={17} />
                      <span>Highlighted for you</span>
                    </span>
                    <span className="pill pill-accent">
                      Native cards relocated · Conflict-safe
                    </span>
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
            <div role="tabpanel" aria-label="Shorts Overlay simulation">
              <div className="shelf-header" style={{ marginBottom: 14 }}>
                <span className="pill pill-accent">
                  Desktop YouTube /shorts · Reel {safeShortIndex + 1} of {SIM_SHORTS_ITEMS.length}
                </span>
                <span className="pill">
                  Hide Ads in Shorts is optional (off by default) and does not block ad network
                  requests
                </span>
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
                            {currentShort.highlightRule.label}
                          </span>
                        </div>
                      )}

                      {currentShortRevealed && currentShort.hideRule && (
                        <>
                          <div className="yt-shorts-highlight-pills">
                            <span className="pill pill-hide">
                              {currentShort.short.isSponsored
                                ? `Ad · ${currentShort.hideRule.label}`
                                : `${Math.round(currentShort.short.score * 100)}% · ${currentShort.hideRule.label}`}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="yt-rehide-chip"
                            onClick={() => toggleShortReveal(currentShort.short.id)}
                          >
                            Hide again
                          </button>
                        </>
                      )}

                      {showCurrentShortMask && currentShort.hideRule && (
                        <div className="hatched-mask-overlay yt-shorts-mask-overlay">
                          <div className="yt-shorts-mask-card">
                            <EyeOffIcon size={24} />
                            <span className="pill pill-hide">
                              {currentShort.short.isSponsored ? 'Ad Hidden' : 'Hidden'}
                            </span>
                            <div className="mask-rule-name">
                              Blocked by rule: {currentShort.hideRule.label}
                              {!currentShort.short.isSponsored &&
                                ` (${Math.round(currentShort.short.score * 100)}% match)`}
                            </div>
                            <div className="mask-reason">
                              {currentShort.short.modalityLabel}
                              {currentShort.short.reasonDetail
                                ? ` · ${currentShort.short.reasonDetail}`
                                : ''}
                            </div>
                            {currentShort.hasConflict && (
                              <span className="pill pill-warn">Filter overrides Highlight</span>
                            )}
                            <button
                              type="button"
                              className="reveal-btn"
                              onClick={() => toggleShortReveal(currentShort.short.id)}
                            >
                              Reveal / Continue
                            </button>
                          </div>
                        </div>
                      )}

                      <div className="yt-shorts-reel-top">
                        <span className="pill">
                          Shorts {safeShortIndex + 1}/{SIM_SHORTS_ITEMS.length}
                        </span>
                        {currentShort.short.isSponsored && (
                          <span className="pill pill-warn">Sponsored</span>
                        )}
                        {currentShort.short.isNsfw && (
                          <span className="pill pill-hide">18+ Flagged</span>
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
                          <strong>{currentShort.short.channel}</strong>
                          <span className="yt-shorts-sub-pill">Subscribe</span>
                        </div>
                        <h3 className="yt-shorts-reel-title">{currentShort.short.title}</h3>
                        <div className="yt-shorts-reel-meta">{currentShort.short.views}</div>
                        <div className="yt-shorts-progress" aria-hidden="true">
                          <div className="yt-shorts-progress-bar" />
                        </div>
                      </div>
                    </article>

                    <div className="yt-shorts-action-rail" aria-label="YouTube Shorts actions">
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
                        <span>Dislike</span>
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
                        <span>Share</span>
                      </div>
                    </div>
                  </div>

                  <div className="yt-shorts-step-controls">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      aria-label="Previous Short"
                      disabled={safeShortIndex === 0}
                      onClick={() => setActiveShortIndex((i) => Math.max(0, i - 1))}
                    >
                      ↑ Previous Short
                    </button>
                    <span className="pill">
                      Slide {safeShortIndex + 1} / {SIM_SHORTS_ITEMS.length}
                    </span>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      aria-label="Next Short"
                      disabled={safeShortIndex === SIM_SHORTS_ITEMS.length - 1}
                      onClick={() =>
                        setActiveShortIndex((i) => Math.min(SIM_SHORTS_ITEMS.length - 1, i + 1))
                      }
                    >
                      ↓ Next Short
                    </button>
                  </div>
                </div>

                {queuedShorts.length > 0 && (
                  <aside
                    className="yt-shorts-queue-panel"
                    aria-label="Highlighted Shorts Queue Panel"
                  >
                    {queueDrawerOpen && (
                      <div className="yt-shorts-queue-drawer">
                        <div className="yt-shorts-queue-header">
                          <div className="yt-shorts-queue-header-main">
                            <div className="yt-shorts-queue-title">
                              <span className="yt-shorts-queue-dot" aria-hidden="true" />
                              <span>Highlighted Shorts</span>
                              <span className="yt-shorts-queue-count">{queuedShorts.length}</span>
                            </div>
                            <div className="yt-shorts-queue-position">{queuePositionSubtitle}</div>
                          </div>
                          <button
                            type="button"
                            className="yt-shorts-queue-close"
                            aria-label="Close highlighted Shorts drawer"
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
                                        ? 'You are here (above #1)'
                                        : 'You are here'}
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
                                      {q.short.title}
                                    </span>
                                    <span className="yt-shorts-queue-item-meta">
                                      <span>{q.short.channel}</span>
                                      <span
                                        className={`yt-shorts-queue-status is-${isPlaying ? 'playing' : isPassed ? 'passed' : isNextTarget ? 'next' : 'upcoming'}`}
                                      >
                                        {isPlaying
                                          ? 'Playing'
                                          : isPassed
                                            ? 'Passed'
                                            : isNextTarget
                                              ? 'Up next'
                                              : 'Ahead'}
                                      </span>
                                    </span>
                                    {q.highlightRule && (
                                      <span className="pill pill-accent" style={{ fontSize: 10 }}>
                                        {Math.round(q.short.score * 100)}% ·{' '}
                                        {q.highlightRule.label}
                                      </span>
                                    )}
                                  </span>
                                </button>
                              );
                            });

                            if (!markerInserted) {
                              rows.push(
                                <div key="you-are-here-end" className="yt-shorts-queue-marker">
                                  <span>You are here (scroll down for more)</span>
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
                          aria-label="Previous highlighted Short"
                          disabled={!prevQueuedShort}
                          onClick={() => {
                            if (prevQueuedShort) setActiveShortIndex(prevQueuedShort.reelIndex);
                          }}
                        >
                          ⏮ Prev
                        </button>
                        <button
                          type="button"
                          className="yt-shorts-queue-nav-btn is-primary"
                          aria-label="Next highlighted Short"
                          disabled={!nextQueuedShort}
                          onClick={() => {
                            if (nextQueuedShort) setActiveShortIndex(nextQueuedShort.reelIndex);
                          }}
                        >
                          Next ⏭
                        </button>
                      </div>
                    </div>
                  </aside>
                )}
              </div>
            </div>
          )}

          {surface === 'watch' && (
            <div role="tabpanel" aria-label="Watch Monitor simulation" className="yt-watch-desktop">
              <div className="yt-watch-primary">
                <div className="yt-watch-player-shell">
                  <div
                    className={`yt-watch-video-canvas accent-${activeWatchItem.video.thumbGradient}${activeWatchBlockRule ? ' is-blurred' : ''}`}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <span className="pill pill-accent">/watch Playback Monitor</span>
                      <span className="pill pill-success">0.5 FPS · In-Memory Only</span>
                    </div>

                    <div className="yt-watch-caption-strip">
                      <span>{activeWatchItem.video.captionExcerpt}</span>
                    </div>

                    <div className="yt-watch-controls-bar">
                      <div className="yt-watch-scrubber" aria-hidden="true">
                        <div className="yt-watch-scrubber-fill" />
                      </div>
                      <div className="yt-watch-controls-row">
                        <span>
                          {activeWatchBlockRule ? '⏸ Paused' : '▶ Playing'} · 04:12 /{' '}
                          {activeWatchItem.video.duration}
                        </span>
                        <span>CC ON · Live Frame Guard</span>
                      </div>
                    </div>
                  </div>

                  {activeWatchBlockRule && (
                    <div className="yt-watch-overlay">
                      <div className="yt-watch-dialog">
                        <span className="pill pill-hide">Watch Filter Triggered</span>
                        <h3 className="yt-watch-dialog-title">
                          Paused by rule: {activeWatchBlockRule.label}
                        </h3>
                        <span className="pill pill-hide">
                          {Math.round(activeWatchItem.video.score * 100)}% ·{' '}
                          {activeWatchBlockRule.label}
                        </span>
                        <p className="yt-watch-dialog-reason">
                          {activeWatchItem.video.modalityLabel} (
                          {Math.round(activeWatchItem.video.score * 100)}% confidence)
                        </p>
                        <div className="yt-watch-dialog-excerpt">
                          {activeWatchItem.video.captionExcerpt}
                        </div>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() =>
                            dismissWatchRule(activeWatchItem.video.id, activeWatchBlockRule.id)
                          }
                        >
                          Continue watching (dismiss until reloaded)
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                <div className="yt-watch-meta-bar">
                  <h3 className="sim-card-title" style={{ fontSize: '1.08rem' }}>
                    {activeWatchItem.video.title}
                  </h3>
                  <div className="yt-watch-status-row">
                    <span className="sim-card-channel">
                      {activeWatchItem.video.channel} · {activeWatchItem.video.views}
                    </span>

                    <div className="mini-badge-row" style={{ marginTop: 0 }}>
                      {activeWatchBlockRule ? (
                        <span className="pill pill-hide">
                          Paused by rule: {activeWatchBlockRule.label}
                        </span>
                      ) : dismissedWatchBlockRule ? (
                        <>
                          <span className="pill pill-warn">
                            Dismissed for this video ({dismissedWatchBlockRule.label})
                          </span>
                          <button
                            type="button"
                            className="reveal-btn"
                            onClick={() => restoreWatchGuard(activeWatchItem.video.id)}
                          >
                            Re-enable guard
                          </button>
                        </>
                      ) : activeWatchItem.highlightRule ? (
                        <span className="pill pill-accent">
                          Highlighted: {activeWatchItem.highlightRule.label}
                        </span>
                      ) : (
                        <span className="pill pill-success">
                          Playing cleanly — no active filter matched
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              <aside className="yt-upnext-col" aria-label="Up Next sidebar">
                {upNextHighlighted.length > 0 && (
                  <div className="yt-upnext-shelf">
                    <div className="shelf-header" style={{ marginBottom: 10 }}>
                      <span className="shelf-title" style={{ fontSize: '0.88rem' }}>
                        <SparklesIcon size={15} />
                        <span>Highlighted for you</span>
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
                    Up Next (click any video to test on /watch)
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
