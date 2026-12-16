import React, { useMemo, useState } from 'react';
import {
  INITIAL_SIM_RULES,
  SIM_FEED_VIDEOS,
  SIM_SHORTS_ITEMS,
  type SimRule,
  type SimVideoItem,
} from '../data/site-content';
import { EyeOffIcon, PlayIcon, SparklesIcon } from './Icons';

type SurfaceTab = 'feed' | 'shorts' | 'watch';

interface EvaluatedVideo {
  video: SimVideoItem;
  highlightRule: SimRule | null;
  hideRule: SimRule | null;
  hasConflict: boolean;
  isHighlighted: boolean;
  isMasked: boolean;
}

function matchesRule(video: SimVideoItem, rule: SimRule): boolean {
  if (!rule.active) return false;
  if (!rule.custom && video.presetRuleIds.includes(rule.id)) return true;
  const haystack = `${video.title} ${video.channel} ${video.category} ${video.tags.join(' ')}`.toLowerCase();
  return rule.keywords.some((kw) => kw && haystack.includes(kw.toLowerCase()));
}

export function InteractiveSimulator(): React.JSX.Element {
  const [surface, setSurface] = useState<SurfaceTab>('feed');
  const [rules, setRules] = useState<SimRule[]>(INITIAL_SIM_RULES);
  const [customText, setCustomText] = useState('');
  const [customMode, setCustomMode] = useState<'hide' | 'highlight'>('hide');
  const [revealedIds, setRevealedIds] = useState<string[]>([]);
  const [openBreakdownId, setOpenBreakdownId] = useState<string | null>(null);
  const [revealedShortIds, setRevealedShortIds] = useState<string[]>([]);
  const [watchPaused, setWatchPaused] = useState(true);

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

  const evaluatedVideos = useMemo<EvaluatedVideo[]>(() => {
    const activeHighlightRules = rules.filter((r) => r.active && r.mode === 'highlight');
    const activeHideRules = rules.filter((r) => r.active && r.mode === 'hide');

    return SIM_FEED_VIDEOS.map((video) => {
      const highlightRule = activeHighlightRules.find((r) => matchesRule(video, r)) ?? null;
      const hideRule = activeHideRules.find((r) => matchesRule(video, r)) ?? null;
      const hasConflict = Boolean(highlightRule && hideRule);
      const isMasked = Boolean(hideRule);
      const isHighlighted = Boolean(highlightRule && !hideRule);
      return { video, highlightRule, hideRule, hasConflict, isHighlighted, isMasked };
    });
  }, [rules]);

  const highlightedShelfItems = evaluatedVideos.filter((item) => item.isHighlighted);
  const mainFeedItems = evaluatedVideos.filter((item) => !item.isHighlighted);
  const maskedCount = evaluatedVideos.filter((item) => item.isMasked).length;
  const conflictCount = evaluatedVideos.filter((item) => item.hasConflict).length;

  const adsInShortsEnabled = rules.find((r) => r.id === 'builtin-ads-shorts')?.active ?? false;
  const spoilersEnabled = rules.find((r) => r.id === 'hide-spoilers')?.active ?? false;
  const spaceHighlightEnabled = rules.find((r) => r.id === 'hl-space')?.active ?? false;

  const renderVideoCard = (item: EvaluatedVideo, location: 'shelf' | 'feed') => {
    const { video, highlightRule, hideRule, hasConflict } = item;
    const revealed = revealedIds.includes(video.id);
    const showMask = item.isMasked && !revealed;
    const isBreakdownOpen = openBreakdownId === `${location}-${video.id}`;

    return (
      <article
        key={`${location}-${video.id}`}
        className={`sim-video-card${item.isHighlighted ? ' highlighted' : ''}${showMask ? ' masked' : ''}`}
      >
        {showMask && hideRule && (
          <div className="hatched-mask-overlay">
            <EyeOffIcon size={22} />
            <div className="mask-rule-name">Hidden by {hideRule.label}</div>
            <div className="mask-reason">{video.modalityLabel}</div>
            {hasConflict && (
              <span className="pill pill-warn">Filter overrides Highlight</span>
            )}
            <button
              type="button"
              className="reveal-btn"
              onClick={() => toggleReveal(video.id)}
            >
              Reveal anyway
            </button>
          </div>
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
            {item.isMasked && revealed && hideRule && (
              <>
                <span className="pill pill-hide">Revealed ({hideRule.label})</span>
                <button
                  type="button"
                  className="reveal-btn"
                  onClick={() => toggleReveal(video.id)}
                >
                  Hide again
                </button>
              </>
            )}
            {hasConflict && (
              <span className="pill pill-warn">Highlight suppressed</span>
            )}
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
            <code>jwst</code>), test conflict safety, and inspect Shorts and Watch playback guards.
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
              <span className="pill pill-accent">
                {highlightedShelfItems.length} Highlighted
              </span>
              <span className="pill pill-hide">{maskedCount} Masked</span>
              <span className="pill pill-warn">
                {conflictCount} Conflict Guarded
              </span>
              {(revealedIds.length > 0 || revealedShortIds.length > 0) && (
                <button
                  type="button"
                  className="reveal-btn"
                  onClick={() => {
                    setRevealedIds([]);
                    setRevealedShortIds([]);
                  }}
                >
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
                    <span key={rule.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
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
              <div className="shelf-header" style={{ marginBottom: 16 }}>
                <span className="pill pill-accent">
                  Floating Highlighted Shorts Navigator:{' '}
                  {spaceHighlightEnabled ? '1 Short queued' : '0 queued'}
                </span>
                <span className="pill">
                  Hide Ads in Shorts is optional (off by default) and does not block ad network requests
                </span>
              </div>

              <div className="shorts-grid">
                {SIM_SHORTS_ITEMS.map((short) => {
                  const isRuleMatched =
                    (short.kind === 'sponsored' && adsInShortsEnabled) ||
                    (short.kind === 'filtered' && spoilersEnabled);
                  const isShortRevealed = isRuleMatched && revealedShortIds.includes(short.id);
                  const shouldMask = isRuleMatched && !isShortRevealed;
                  const isHighlighted = short.kind === 'highlighted' && spaceHighlightEnabled;

                  return (
                    <article
                      key={short.id}
                      className={`short-phone-card${isHighlighted ? ' highlighted' : ''}`}
                    >
                      {shouldMask && (
                        <div className="hatched-mask-overlay">
                          <EyeOffIcon size={24} />
                          <div className="mask-rule-name">{short.ruleName}</div>
                          <div className="mask-reason">{short.reason}</div>
                          <button
                            type="button"
                            className="reveal-btn"
                            onClick={() => toggleShortReveal(short.id)}
                          >
                            Reveal / Continue
                          </button>
                        </div>
                      )}

                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                        <span className="pill">9:16 Short</span>
                        {isHighlighted && <span className="pill pill-accent">Highlighted</span>}
                        {short.kind === 'sponsored' && <span className="pill pill-warn">Sponsored</span>}
                      </div>

                      <div>
                        <h3 className="sim-card-title">{short.title}</h3>
                        <p className="sim-card-channel" style={{ margin: '6px 0 0' }}>
                          {short.channel} · {short.views}
                        </p>
                        {isShortRevealed && (
                          <div className="mini-badge-row">
                            <span className="pill pill-hide">Revealed</span>
                            <button
                              type="button"
                              className="reveal-btn"
                              onClick={() => toggleShortReveal(short.id)}
                            >
                              Hide again
                            </button>
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          )}

          {surface === 'watch' && (
            <div role="tabpanel" aria-label="Watch Monitor simulation" className="watch-stage">
              <div className="watch-player">
                {watchPaused && (
                  <div className="watch-blur-overlay">
                    <EyeOffIcon size={28} />
                    <div className="mask-rule-name" style={{ fontSize: '1rem' }}>
                      Playback Paused &amp; Blurred — Game Spoilers
                    </div>
                    <p className="mask-reason" style={{ maxWidth: 420, margin: 0 }}>
                      Matched spoken caption &amp; sampled video frame (analyzed in memory only,
                      never saved). Score: 0.92
                    </p>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => setWatchPaused(false)}
                    >
                      Continue
                    </button>
                  </div>
                )}

                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <span className="pill pill-accent">/watch Playback Monitor</span>
                  <span className="pill pill-success">0.5 FPS · In-Memory Only</span>
                </div>

                <div>
                  <h3 style={{ margin: '0 0 6px' }}>Late-Game Boss Walkthrough</h3>
                  <p style={{ margin: 0, color: '#cbd5e1', fontSize: '0.88rem' }}>
                    {watchPaused
                      ? 'Player paused behind blur guard.'
                      : 'Rule dismissed for the rest of this video.'}
                  </p>
                </div>
              </div>

              <div className="watch-sidebar">
                <h3 style={{ margin: 0, fontSize: '1rem' }}>How Watch Monitoring Protects You</h3>
                <p style={{ margin: 0, fontSize: '0.9rem', color: 'var(--text-muted)' }}>
                  When a rule enables Watch monitoring, Picalu evaluates video metadata, spoken
                  captions/transcripts, and optional low-FPS sampled frames in memory only.
                </p>
                <p style={{ margin: 0, fontSize: '0.9rem', color: 'var(--text-muted)' }}>
                  Clicking <strong>Continue</strong> dismisses that rule for the current video
                  without leaving YouTube.
                </p>
                {!watchPaused && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setWatchPaused(true)}
                  >
                    Re-trigger Watch Guard Demo
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
