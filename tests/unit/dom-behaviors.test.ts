import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  findNativeMenuButtonInCard,
  notifyYouTubeFeedbackRequest,
  openNativeCardMenuForElements,
  watchNativeMenuDismissal,
} from '../../src/content/native-menu-anchor';
import { HighlightShelfController } from '../../src/content/renderers/highlight-shelf';
import {
  applyRevealedBlockedState,
  createMaskOverlayElement,
  mountMaskOnCard,
} from '../../src/content/renderers/mask-overlay';
import { WatchOverlayController } from '../../src/content/renderers/watch-overlay';
import { CardSurfaceScanner } from '../../src/content/scanners/feed-scanner';
import { PreloadedShortsScanner } from '../../src/content/scanners/shorts-scanner';
import {
  advanceOneShortInFeed,
  getOrderedShortsReels,
  ShortsFeedNavigator,
} from '../../src/content/shorts-navigator';
import { WatchPageMonitor } from '../../src/content/scanners/watch-monitor';
import {
  classifyYouTubeRoute,
  detectShortsAdReason,
  detectSponsoredVideoCard,
  extractCardInput,
  extractPreloadedShortInput,
  extractPreloadedShortVideoId,
  extractReelOwnVideoId,
  extractShortsAdMeta,
  extractSponsoredCardMeta,
  extractVideoIdFromUrl,
  findFeedScanRoot,
  findFeedShelfMountPoint,
  findNativeCardMenuButton,
  findSidebarScanRoot,
  findSidebarSponsoredScanRoot,
  findSidebarShelfMountTarget,
  hasVisibleOrganicShortsChannel,
  isSearchResultsPage,
  isShortsAdElement,
  isSponsoredVideoCardElement,
  YT_SELECTORS,
} from '../../src/content/selectors';
import { extractCardInteractionMetaFromYouTubeData } from '../../src/shared/description-utils';
import { createNewRule } from '../../src/shared/storage';
import {
  DEFAULT_SETTINGS,
  type Rule,
  type VideoCardInput,
  type VideoEvaluationResult,
} from '../../src/shared/types';

function makeCard(videoId: string, title: string): VideoCardInput {
  return {
    videoId,
    surface: 'feed',
    title,
    channelName: 'Creator',
    thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    videoUrl: `https://www.youtube.com/watch?v=${videoId}`,
    priority: 2,
  };
}

describe('Dedicated Highlighted Shelf (Feed & Sidebar)', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="feed-mount"></div><div id="orig-a"></div><div id="orig-b"></div>';
  });

  it('sorts highlighted cards descending by score and deduplicates originals', () => {
    const mount = document.getElementById('feed-mount')!;
    const origA = document.getElementById('orig-a')!;
    const origB = document.getElementById('orig-b')!;

    const shelf = new HighlightShelfController({
      orientation: 'horizontal',
      mountResolver: () => mount,
    });

    shelf.upsertHighlighted(
      makeCard('vidAAAAAAAA', 'Lower Score Video'),
      {
        videoId: 'vidAAAAAAAA',
        surface: 'feed',
        ruleSetHash: 'h1',
        topFilter: null,
        topHighlighter: {
          ruleId: 'r1',
          ruleName: 'Good',
          ruleType: 'highlighter',
          score: 0.72,
          modality: 'exact_text',
          glowColor: '#22c55e',
        },
        allMatches: [],
        inferenceMs: 2,
        fromCache: false,
      },
      origA
    );

    shelf.upsertHighlighted(
      makeCard('vidBBBBBBBB', 'Highest Score Video'),
      {
        videoId: 'vidBBBBBBBB',
        surface: 'feed',
        ruleSetHash: 'h1',
        topFilter: null,
        topHighlighter: {
          ruleId: 'r2',
          ruleName: 'Great',
          ruleType: 'highlighter',
          score: 0.96,
          modality: 'exact_text',
          glowColor: '#38bdf8',
        },
        allMatches: [],
        inferenceMs: 2,
        fromCache: false,
      },
      origB
    );

    expect(origA.getAttribute('data-ytai-deduped')).toBe('true');
    expect(origB.getAttribute('data-ytai-deduped')).toBe('true');

    const renderedCards = [...mount.querySelectorAll('.ytai-shelf-card')];
    expect(renderedCards).toHaveLength(2);
    expect(renderedCards[0].getAttribute('data-ytai-video-id')).toBe('vidBBBBBBBB');
    expect(renderedCards[1].getAttribute('data-ytai-video-id')).toBe('vidAAAAAAAA');

    // Hover events inside the highlighted shelf must not bubble up to YouTube's grid
    const parentHoverSpy = vi.fn();
    mount.addEventListener('mouseover', parentHoverSpy);
    renderedCards[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(parentHoverSpy).not.toHaveBeenCalled();

    shelf.removeVideo('vidBBBBBBBB');
    expect(origB.hasAttribute('data-ytai-deduped')).toBe(false);
  });

  it('never places Filter+Highlighter conflicts in shelf and restores an already-highlighted native card when hidden', () => {
    document.body.innerHTML = `
      <div id="feed-mount"></div>
      <div id="grid-contents">
        <ytd-rich-item-renderer id="prev-card"></ytd-rich-item-renderer>
        <ytd-rich-item-renderer id="orig-native"></ytd-rich-item-renderer>
        <ytd-rich-item-renderer id="next-card"></ytd-rich-item-renderer>
      </div>
    `;
    const mount = document.getElementById('feed-mount')!;
    const grid = document.getElementById('grid-contents')!;
    const prevCard = document.getElementById('prev-card')!;
    const origNative = document.getElementById('orig-native')!;
    const nextCard = document.getElementById('next-card')!;

    const shelf = new HighlightShelfController({
      orientation: 'horizontal',
      mountResolver: () => mount,
    });

    const hlMatch = {
      ruleId: 'h1',
      ruleName: 'Rust',
      ruleType: 'highlighter' as const,
      score: 0.88,
      modality: 'exact_text' as const,
      glowColor: '#a855f7',
    };
    const filterMatch = {
      ruleId: 'f1',
      ruleName: 'Clickbait',
      ruleType: 'filter' as const,
      score: 0.91,
      modality: 'exact_text' as const,
    };

    const conflictResult: VideoEvaluationResult = {
      videoId: 'vidCONFLICT',
      surface: 'feed',
      ruleSetHash: 'h1',
      topFilter: filterMatch,
      topHighlighter: hlMatch,
      allMatches: [filterMatch, hlMatch],
      inferenceMs: 1,
      fromCache: false,
    };

    // 1. Direct conflict is never placed in the shelf and never dedupes/relocates the original card
    shelf.upsertHighlighted(makeCard('vidCONFLICT', 'Rust Clickbait'), conflictResult, origNative);
    expect(mount.querySelector('.ytai-shelf')).toBeNull();
    expect(origNative.parentElement).toBe(grid);
    expect(origNative.hasAttribute('data-ytai-relocated')).toBe(false);
    expect(origNative.hasAttribute('data-ytai-deduped')).toBe(false);

    // 2. Card first highlighted (relocated into shelf), then hidden -> returns to exact original sibling spot
    shelf.upsertHighlighted(
      makeCard('vidCONFLICT', 'Rust Tutorial'),
      {
        ...conflictResult,
        topFilter: null,
        allMatches: [hlMatch],
      },
      origNative
    );
    const shelfEl = mount.querySelector('#ytai-feed-highlight-shelf')!;
    expect(shelfEl).not.toBeNull();
    expect(shelfEl.contains(origNative)).toBe(true);
    expect(origNative.getAttribute('data-ytai-relocated')).toBe('true');

    shelf.upsertHighlighted(makeCard('vidCONFLICT', 'Rust Clickbait'), conflictResult, origNative);
    expect(mount.querySelector('#ytai-feed-highlight-shelf')).toBeNull();
    expect(origNative.parentElement).toBe(grid);
    expect(origNative.previousElementSibling).toBe(prevCard);
    expect(origNative.nextElementSibling).toBe(nextCard);
    expect(origNative.hasAttribute('data-ytai-relocated')).toBe(false);
  });

  it('orders multi-rule highlights by matched rule count first and renders a tag for every matched rule', () => {
    document.body.innerHTML = `
      <div id="feed-mount"></div>
      <div id="orig-1"></div>
      <div id="orig-2a"></div>
      <div id="orig-2b"></div>
      <div id="orig-3"></div>
    `;
    const mount = document.getElementById('feed-mount')!;

    const shelf = new HighlightShelfController({
      orientation: 'horizontal',
      mountResolver: () => mount,
    });

    const hlMusic = (score: number) => ({
      ruleId: 'hl-music',
      ruleName: 'Music',
      ruleType: 'highlighter' as const,
      score,
      modality: 'exact_text' as const,
      glowColor: '#facc15', // bright yellow -> dark readable text
    });
    const hlLive = (score: number) => ({
      ruleId: 'hl-live',
      ruleName: 'Live',
      ruleType: 'highlighter' as const,
      score,
      modality: 'exact_text' as const,
      glowColor: '#1d4ed8', // dark blue -> light readable text
    });
    const hlJazz = (score: number) => ({
      ruleId: 'hl-jazz',
      ruleName: 'Jazz',
      ruleType: 'highlighter' as const,
      score,
      modality: 'semantic_text' as const,
      glowColor: '#22c55e',
    });
    const hlAcoustic = (score: number) => ({
      ruleId: 'hl-acoustic',
      ruleName: 'Acoustic',
      ruleType: 'highlighter' as const,
      score,
      modality: 'exact_text' as const,
      glowColor: '#a855f7',
    });

    // 1 rule with highest single score (0.99)
    shelf.upsertHighlighted(
      makeCard('vid1Rule000', 'Single High Score Match'),
      {
        videoId: 'vid1Rule000',
        surface: 'feed',
        ruleSetHash: 'h-multi',
        topFilter: null,
        topHighlighter: hlMusic(0.99),
        allMatches: [hlMusic(0.99)],
        inferenceMs: 2,
        fromCache: false,
      },
      document.getElementById('orig-1')!
    );

    // 2 rules with lower combined score (0.75 + 0.70 = 1.45)
    shelf.upsertHighlighted(
      makeCard('vid2RuleLow', 'Two Rules Lower Sum'),
      {
        videoId: 'vid2RuleLow',
        surface: 'feed',
        ruleSetHash: 'h-multi',
        topFilter: null,
        topHighlighter: hlMusic(0.75),
        allMatches: [hlMusic(0.75), hlLive(0.7)],
        inferenceMs: 2,
        fromCache: false,
      },
      document.getElementById('orig-2a')!
    );

    // 2 rules with higher combined score (0.85 + 0.80 = 1.65)
    shelf.upsertHighlighted(
      makeCard('vid2RuleHi0', 'Two Rules Higher Sum'),
      {
        videoId: 'vid2RuleHi0',
        surface: 'feed',
        ruleSetHash: 'h-multi',
        topFilter: null,
        topHighlighter: hlLive(0.85),
        allMatches: [hlLive(0.85), hlJazz(0.8)],
        inferenceMs: 2,
        fromCache: false,
      },
      document.getElementById('orig-2b')!
    );

    // 3 rules with modest individual scores (0.72, 0.70, 0.68) -> must still rank #1!
    shelf.upsertHighlighted(
      makeCard('vid3Rules00', 'Three Rules Modest Scores'),
      {
        videoId: 'vid3Rules00',
        surface: 'feed',
        ruleSetHash: 'h-multi',
        topFilter: null,
        topHighlighter: hlMusic(0.72),
        allMatches: [hlMusic(0.72), hlLive(0.7), hlJazz(0.68)],
        inferenceMs: 2,
        fromCache: false,
      },
      document.getElementById('orig-3')!
    );

    const renderedCards = [...mount.querySelectorAll<HTMLElement>('.ytai-shelf-card')];
    expect(renderedCards.map((c) => c.getAttribute('data-ytai-video-id'))).toEqual([
      'vid3Rules00',
      'vid2RuleHi0',
      'vid2RuleLow',
      'vid1Rule000',
    ]);

    // Card #1 (3 matched rules): shows "3 rules matched" badge + all 3 color-coded tags
    const card3 = renderedCards[0];
    expect(card3.querySelector('.ytai-shelf-match-count')?.textContent).toBe('3 rules matched');
    const card3Pills = [...card3.querySelectorAll<HTMLElement>('.ytai-shelf-rule-pill')];
    expect(card3Pills.map((p) => p.getAttribute('data-ytai-rule-id'))).toEqual([
      'hl-music',
      'hl-live',
      'hl-jazz',
    ]);
    expect(card3Pills.map((p) => p.textContent)).toEqual([
      '72% · Music',
      '70% · Live',
      '68% · Jazz',
    ]);
    // Bright yellow gets dark text; dark blue gets light text
    expect(card3Pills[0].style.color).toBe('rgb(15, 23, 42)');
    expect(card3Pills[1].style.color).toBe('rgb(248, 250, 252)');

    // Card #4 (1 matched rule): no multi-rule count badge, 1 tag
    const card1 = renderedCards[3];
    expect(card1.querySelector('.ytai-shelf-match-count')).toBeNull();
    const card1Pills = [...card1.querySelectorAll<HTMLElement>('.ytai-shelf-rule-pill')];
    expect(card1Pills.map((p) => p.textContent)).toEqual(['99% · Music']);

    // Pass 2 enrichment adds 3 more highlight rules to vid1Rule000 (now 4 rules) -> promotes to #1!
    shelf.upsertHighlighted(
      makeCard('vid1Rule000', 'Single High Score Match'),
      {
        videoId: 'vid1Rule000',
        surface: 'feed',
        ruleSetHash: 'h-multi',
        topFilter: null,
        topHighlighter: hlMusic(0.99),
        allMatches: [hlMusic(0.99), hlLive(0.82), hlJazz(0.76), hlAcoustic(0.71)],
        inferenceMs: 4,
        fromCache: false,
      },
      document.getElementById('orig-1')!
    );

    const updatedCards = [...mount.querySelectorAll<HTMLElement>('.ytai-shelf-card')];
    expect(updatedCards.map((c) => c.getAttribute('data-ytai-video-id'))).toEqual([
      'vid1Rule000',
      'vid3Rules00',
      'vid2RuleHi0',
      'vid2RuleLow',
    ]);
    expect(updatedCards[0].querySelector('.ytai-shelf-match-count')?.textContent).toBe(
      '4 rules matched'
    );
    expect(
      [...updatedCards[0].querySelectorAll('.ytai-shelf-rule-pill')].map((p) =>
        p.getAttribute('data-ytai-rule-id')
      )
    ).toEqual(['hl-music', 'hl-live', 'hl-jazz', 'hl-acoustic']);
  });

  it('orders same-rule-count highlights from the rarest rule to the most frequent one', () => {
    document.body.innerHTML = '<div id="feed-mount"></div><div id="orig-x"></div>';
    const mount = document.getElementById('feed-mount')!;
    const orig = document.getElementById('orig-x')!;
    const shelf = new HighlightShelfController({
      orientation: 'horizontal',
      mountResolver: () => mount,
    });

    const hl = (ruleId: string, score: number) => ({
      ruleId,
      ruleName: ruleId,
      ruleType: 'highlighter' as const,
      score,
      modality: 'exact_text' as const,
      glowColor: '#38bdf8',
    });
    const add = (videoId: string, matches: ReturnType<typeof hl>[]) =>
      shelf.upsertHighlighted(
        makeCard(videoId, videoId),
        {
          videoId,
          surface: 'feed',
          ruleSetHash: 'h-rarity',
          topFilter: null,
          topHighlighter: matches[0],
          allMatches: matches,
          inferenceMs: 1,
          fromCache: false,
        },
        orig
      );

    // "common" rule: 4 high-score single matches; "medium": 2; "rare": 1 low-score match
    add('common1', [hl('common', 0.99)]);
    add('medium1', [hl('medium', 0.9)]);
    add('common2', [hl('common', 0.97)]);
    add('rare1', [hl('rare', 0.6)]);
    add('common3', [hl('common', 0.95)]);
    add('medium2', [hl('medium', 0.92)]);
    add('common4', [hl('common', 0.93)]);
    // 2-rule match still ranks first even though it uses the most common rule
    add('both1', [hl('common', 0.7), hl('medium', 0.65)]);

    const order = [...mount.querySelectorAll<HTMLElement>('.ytai-shelf-card')].map((c) =>
      c.getAttribute('data-ytai-video-id')
    );
    expect(order).toEqual([
      'both1',
      'rare1',
      'medium2',
      'medium1',
      'common1',
      'common2',
      'common3',
      'common4',
    ]);
  });

  it('renders a tag for every matched highlight rule on native /results shelf cards and inline Shorts cards and orders the panel by match count', () => {
    window.history.pushState({}, '', '/results?search_query=live+jazz');
    document.body.innerHTML = `
      <ytd-search>
        <ytd-two-column-search-results-renderer>
          <div id="primary">
            <ytd-section-list-renderer id="primary-search-list">
              <div id="contents">
                <ytd-video-renderer id="sr-multi-1">
                  <a id="video-title" href="/watch?v=srOneRule01" title="Jazz Studio Track">Jazz Studio Track</a>
                  <ytd-channel-name><a href="/@jazz">Jazz Club</a></ytd-channel-name>
                </ytd-video-renderer>
                <ytd-video-renderer id="sr-multi-2">
                  <a id="video-title" href="/watch?v=srTwoRule02" title="Live Jazz Concert Music">Live Jazz Concert Music</a>
                  <ytd-channel-name><a href="/@livejazz">Live Jazz</a></ytd-channel-name>
                </ytd-video-renderer>
                <grid-shelf-view-model>
                  <ytm-shorts-lockup-view-model id="sr-multi-short">
                    <a href="/shorts/srShrtRule3" title="Live Jazz Short">Live Jazz Short</a>
                  </ytm-shorts-lockup-view-model>
                </grid-shelf-view-model>
              </div>
            </ytd-section-list-renderer>
          </div>
        </ytd-two-column-search-results-renderer>
      </ytd-search>
    `;

    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: YT_SELECTORS.feedCards,
      scanRootResolver: findFeedScanRoot,
      mountResolver: findFeedShelfMountPoint,
      deduplicateOriginal: () => !isSearchResultsPage(),
      onRequestEvaluate: () => {},
    });

    try {
      scanner.start('hash-sr-multi', true);

      const mMusic = {
        ruleId: 'r-music',
        ruleName: 'Music',
        ruleType: 'highlighter' as const,
        score: 0.96,
        modality: 'exact_text' as const,
        glowColor: '#38bdf8',
      };
      const mLive = {
        ruleId: 'r-live',
        ruleName: 'Live',
        ruleType: 'highlighter' as const,
        score: 0.84,
        modality: 'exact_text' as const,
        glowColor: '#f59e0b',
      };

      scanner.applyEvaluationResult({
        videoId: 'srOneRule01',
        surface: 'feed',
        ruleSetHash: 'hash-sr-multi',
        topFilter: null,
        topHighlighter: mMusic,
        allMatches: [mMusic],
        inferenceMs: 2,
        fromCache: false,
      });

      scanner.applyEvaluationResult({
        videoId: 'srTwoRule02',
        surface: 'feed',
        ruleSetHash: 'hash-sr-multi',
        topFilter: null,
        topHighlighter: { ...mMusic, score: 0.88 },
        allMatches: [{ ...mMusic, score: 0.88 }, mLive],
        inferenceMs: 2,
        fromCache: false,
      });

      scanner.applyEvaluationResult({
        videoId: 'srShrtRule3',
        surface: 'feed',
        ruleSetHash: 'hash-sr-multi',
        topFilter: null,
        topHighlighter: { ...mMusic, score: 0.81 },
        allMatches: [{ ...mMusic, score: 0.81 }, mLive],
        inferenceMs: 2,
        fromCache: false,
      });

      // Highlighted panel uses single-column search list and ranks 2-rule videos ahead of 1-rule video
      const shelfEl = document.getElementById('ytai-feed-highlight-shelf')!;
      expect(shelfEl.querySelector('.ytai-shelf-list--search')).not.toBeNull();
      const shelfCards = [
        ...shelfEl.querySelectorAll<HTMLElement>('.ytai-shelf-card'),
      ];
      expect(shelfCards.map((c) => c.getAttribute('data-ytai-video-id'))).toEqual([
        'srTwoRule02',
        'srShrtRule3',
        'srOneRule01',
      ]);

      // Native video row sr-multi-2 was relocated into the shelf and displays both rule tags in its footer
      const sr2 = document.getElementById('sr-multi-2')!;
      expect(shelfCards[0].classList.contains('ytai-shelf-card--native')).toBe(true);
      expect(shelfCards[0].querySelector('.ytai-shelf-native-host')?.contains(sr2)).toBe(true);
      const footerPills = [
        ...shelfCards[0].querySelectorAll<HTMLElement>('.ytai-shelf-native-footer .ytai-shelf-rule-pill'),
      ];
      expect(footerPills.map((p) => p.getAttribute('data-ytai-rule-id'))).toEqual([
        'r-music',
        'r-live',
      ]);
      expect(footerPills.map((p) => p.textContent)).toEqual(['88% · Music', '84% · Live']);

      // Inline Short card stays inside grid-shelf-view-model and displays both inline rule tags + Short badge in shelf
      expect(shelfCards[1].querySelector('[data-ytai-role="short-badge"]')?.textContent).toBe('Short');
      const inlineWrap = document.querySelector('#sr-multi-short [data-ytai-role="inline-pill"]')!;
      expect(inlineWrap).not.toBeNull();
      const inlinePills = [...inlineWrap.querySelectorAll<HTMLElement>('.ytai-inline-pill')];
      expect(inlinePills.map((p) => p.getAttribute('data-ytai-rule-id'))).toEqual([
        'r-live',
        'r-music',
      ]);
      expect(inlinePills.map((p) => p.textContent)).toEqual(['84% · Live', '81% · Music']);
    } finally {
      scanner.stop();
      window.history.pushState({}, '', '/');
    }
  });

  it('shows a floating match-reason tooltip when hovering a highlight tag and hides it on leave or scroll', () => {
    document.body.innerHTML = '<div id="feed-mount"></div><div id="orig-tip"></div>';
    const mount = document.getElementById('feed-mount')!;
    const orig = document.getElementById('orig-tip')!;

    const shelf = new HighlightShelfController({
      orientation: 'horizontal',
      mountResolver: () => mount,
    });

    const matches = [
      {
        ruleId: 'r-chan',
        ruleName: 'Justice',
        ruleType: 'highlighter' as const,
        score: 0.98,
        modality: 'exact_text' as const,
        matchSource: 'channel' as const,
        matchedExcerpt: 'justice',
        glowColor: '#38bdf8',
      },
      {
        ruleId: 'r-cat',
        ruleName: 'Music',
        ruleType: 'highlighter' as const,
        score: 0.92,
        modality: 'description_tags' as const,
        matchSource: 'category' as const,
        matchedExcerpt: 'Music',
        glowColor: '#22c55e',
      },
      {
        ruleId: 'r-tag',
        ruleName: 'French Electro',
        ruleType: 'highlighter' as const,
        score: 0.59,
        modality: 'description_tags' as const,
        matchSource: 'tag' as const,
        matchedExcerpt: '#electro',
        matchDetail: '1 of 18 tags',
        glowColor: '#f59e0b',
      },
      {
        ruleId: 'r-vis',
        ruleName: 'Neon',
        ruleType: 'highlighter' as const,
        score: 0.81,
        modality: 'visual_thumbnail' as const,
        matchSource: 'thumbnail' as const,
        matchedExcerpt: 'neon',
        glowColor: '#a855f7',
      },
    ];

    shelf.upsertHighlighted(
      makeCard('tipVid00001', 'D.A.N.C.E. (Official Video)'),
      {
        videoId: 'tipVid00001',
        surface: 'feed',
        ruleSetHash: 'h-tip',
        topFilter: null,
        topHighlighter: matches[0],
        allMatches: matches,
        inferenceMs: 3,
        fromCache: false,
      },
      orig
    );

    const pills = [...mount.querySelectorAll<HTMLElement>('.ytai-shelf-rule-pill')];
    expect(pills).toHaveLength(4);
    expect(document.getElementById('ytai-tag-tooltip')).toBeNull();

    // 1. Hover Channel match tag -> tooltip explains Channel name + keyword
    pills[0].dispatchEvent(new MouseEvent('mouseenter'));
    let tooltip = document.getElementById('ytai-tag-tooltip')!;
    expect(tooltip).not.toBeNull();
    expect(tooltip.querySelector('.ytai-tag-tooltip-heading')?.textContent).toBe(
      'Matched in Channel name'
    );
    expect(tooltip.querySelector('.ytai-tag-tooltip-detail')?.textContent).toBe(
      'Keyword: "justice"'
    );

    // 2. Hover Category match tag -> updates tooltip to YouTube Category
    pills[1].dispatchEvent(new MouseEvent('mouseenter'));
    tooltip = document.getElementById('ytai-tag-tooltip')!;
    expect(tooltip.querySelector('.ytai-tag-tooltip-heading')?.textContent).toBe(
      'Matched YouTube Category'
    );
    expect(tooltip.querySelector('.ytai-tag-tooltip-detail')?.textContent).toBe('Category: Music');

    // 3. Hover Visual Thumbnail match (81%, sorted ahead of 59% tag) -> shows Visual AI reason
    pills[2].dispatchEvent(new MouseEvent('mouseenter'));
    tooltip = document.getElementById('ytai-tag-tooltip')!;
    expect(tooltip.querySelector('.ytai-tag-tooltip-heading')?.textContent).toBe(
      'Matched in Thumbnail (Visual AI)'
    );
    expect(tooltip.querySelector('.ytai-tag-tooltip-detail')?.textContent).toBe(
      'Visual match: "neon"'
    );

    // 4. Hover Video Tag match (59%) -> shows tag + crowded count detail
    pills[3].dispatchEvent(new MouseEvent('mouseenter'));
    tooltip = document.getElementById('ytai-tag-tooltip')!;
    expect(tooltip.querySelector('.ytai-tag-tooltip-heading')?.textContent).toBe(
      'Matched in Video Tags'
    );
    expect(tooltip.querySelector('.ytai-tag-tooltip-detail')?.textContent).toBe(
      'Tag: #electro (1 of 18 tags)'
    );

    // 5. Mouseleave dismisses tooltip
    pills[3].dispatchEvent(new MouseEvent('mouseleave'));
    expect(document.getElementById('ytai-tag-tooltip')).toBeNull();

    // 6. Scrolling the highlight grid while hovering dismisses tooltip immediately
    pills[0].dispatchEvent(new MouseEvent('mouseenter'));
    expect(document.getElementById('ytai-tag-tooltip')).not.toBeNull();
    mount.querySelector('.ytai-shelf-grid')!.dispatchEvent(new Event('scroll'));
    expect(document.getElementById('ytai-tag-tooltip')).toBeNull();

    shelf.clear();
  });
});

describe('Preloaded Shorts Scanner', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <div id="shorts-container">
        <ytd-reel-video-renderer is-active data-video-id="active11111">
          <a href="/shorts/active11111"></a>
          <h2 class="title">Currently Visible Short</h2>
          <video></video>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer data-video-id="preld222222">
          <a href="/shorts/preld222222"></a>
          <h2 class="title">Preloaded Blocked Short</h2>
          <video></video>
        </ytd-reel-video-renderer>
      </div>
    `;
  });

  it('evaluates active (priority 0) and preloaded Shorts immediately and masks matching Shorts', () => {
    const requested: VideoCardInput[] = [];
    const scanner = new PreloadedShortsScanner((batch) => requested.push(...batch));
    scanner.start('hash1', true);

    expect(requested.map((v) => v.videoId)).toEqual(['active11111', 'preld222222']);
    expect(requested[0].priority).toBe(0);
    expect(requested[1].priority).toBe(1);

    scanner.applyEvaluationResult({
      videoId: 'preld222222',
      surface: 'shorts',
      ruleSetHash: 'hash1',
      topFilter: {
        ruleId: 'f1',
        ruleName: 'Blocked Topic',
        ruleType: 'filter',
        score: 0.95,
        modality: 'exact_text',
      },
      topHighlighter: null,
      allMatches: [],
      inferenceMs: 1,
      fromCache: false,
    });

    const preloadedReel = document.querySelector('[data-video-id="preld222222"]')!;
    const activeReel = document.querySelector('[data-video-id="active11111"]')!;

    expect(activeReel.querySelector('.ytai-mask-overlay')).toBeNull();
    expect(preloadedReel.querySelector('.ytai-mask-overlay')).not.toBeNull();
    expect(preloadedReel.querySelector('.ytai-shorts-frame')).not.toBeNull();
    expect(preloadedReel.textContent).toContain('Reveal / Continue');

    scanner.stop();
  });

  it('pauses and mutes shared #shorts-player video on scroll-in, blocks play retries, and restores audio on Reveal or scroll-away', () => {
    window.history.pushState({}, '', '/shorts/active11111');
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <div id="shorts-player">
          <video class="video-stream html5-main-video"></video>
        </div>
        <ytd-reel-video-renderer is-active data-video-id="active11111">
          <a href="/shorts/active11111"></a>
          <h2 class="title">Visible First Short</h2>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer data-video-id="blocked2222">
          <a href="/shorts/blocked2222"></a>
          <h2 class="title">Blocked Preloaded Short</h2>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer data-video-id="normal33333">
          <a href="/shorts/normal33333"></a>
          <h2 class="title">Normal Third Short</h2>
        </ytd-reel-video-renderer>
      </ytd-shorts>
    `;

    const sharedVideo = document.querySelector<HTMLVideoElement>('#shorts-player video')!;
    let isPaused = false;
    Object.defineProperty(sharedVideo, 'paused', {
      get: () => isPaused,
      configurable: true,
    });
    const pauseSpy = vi.spyOn(sharedVideo, 'pause').mockImplementation(() => {
      isPaused = true;
    });
    const playSpy = vi.spyOn(sharedVideo, 'play').mockImplementation(async () => {
      isPaused = false;
    });
    sharedVideo.muted = false;

    const playerControls: Array<'pause' | 'play'> = [];
    const requested: VideoCardInput[] = [];
    const scanner = new PreloadedShortsScanner(
      (batch) => requested.push(...batch),
      (action) => playerControls.push(action)
    );
    scanner.start('hash1', true);

    // Block the preloaded reel while it has NO <video> child inside it yet
    scanner.applyEvaluationResult({
      videoId: 'blocked2222',
      surface: 'shorts',
      ruleSetHash: 'hash1',
      topFilter: {
        ruleId: 'f-gta',
        ruleName: 'gta 6',
        ruleType: 'filter',
        score: 0.98,
        modality: 'exact_text',
      },
      topHighlighter: null,
      allMatches: [],
      inferenceMs: 1,
      fromCache: false,
    });

    // User scrolls down onto the blocked Short: YouTube switches [is-active] and updates URL
    const reel1 = document.querySelector('[data-video-id="active11111"]')!;
    const reel2 = document.querySelector('[data-video-id="blocked2222"]')!;
    const reel3 = document.querySelector('[data-video-id="normal33333"]')!;
    reel1.removeAttribute('is-active');
    reel2.setAttribute('is-active', '');
    window.history.pushState({}, '', '/shorts/blocked2222');
    scanner.onShortsUrlChanged();

    expect(pauseSpy).toHaveBeenCalled();
    expect(sharedVideo.muted).toBe(true);
    expect(playerControls).toContain('pause');

    // Simulate YouTube trying to auto-resume playback -> capture-phase listener immediately re-pauses & mutes
    isPaused = false;
    const beforeRetries = pauseSpy.mock.calls.length;
    sharedVideo.dispatchEvent(new Event('play'));
    expect(pauseSpy.mock.calls.length).toBeGreaterThan(beforeRetries);
    expect(sharedVideo.muted).toBe(true);

    // Scroll away to non-blocked Short -> original unmuted audio state is restored!
    reel2.removeAttribute('is-active');
    reel3.setAttribute('is-active', '');
    window.history.pushState({}, '', '/shorts/normal33333');
    scanner.onShortsUrlChanged();
    expect(sharedVideo.muted).toBe(false);

    // Scroll back to blocked Short and click Reveal / Continue -> unmutes & resumes playback
    reel3.removeAttribute('is-active');
    reel2.setAttribute('is-active', '');
    window.history.pushState({}, '', '/shorts/blocked2222');
    isPaused = false;
    scanner.onShortsUrlChanged();
    expect(sharedVideo.muted).toBe(true);

    const revealBtn = reel2.querySelector<HTMLButtonElement>('.ytai-shorts-frame button')!;
    revealBtn.click();
    expect(sharedVideo.muted).toBe(false);
    expect(playSpy).toHaveBeenCalled();
    expect(playerControls[playerControls.length - 1]).toBe('play');
    expect(reel2.querySelector('.ytai-mask-overlay')).toBeNull();

    scanner.stop();
    window.history.pushState({}, '', '/');
  });

  it('ignores Shorts ads (Sponsorizzato / is-ad) and unhydrated preloaded reels instead of sending synthetic Short IDs', () => {
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <ytd-reel-video-renderer is-active data-video-id="actv0000001">
          <a href="/shorts/actv0000001"></a>
          <h2 class="title">Active Short</h2>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer data-video-id="adShort1234">
          <a href="/shorts/adShort1234"></a>
          <div class="badge">Sponsorizzato</div>
          <h2 class="title">Brunello Cucinelli Luxury Ad</h2>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="unhydrated-short" data-video-id="204gQB5A1OI">
          <a href="/shorts/204gQB5A1OI"></a>
        </ytd-reel-video-renderer>
      </ytd-shorts>
    `;

    const requested: VideoCardInput[] = [];
    const scanner = new PreloadedShortsScanner((batch) => requested.push(...batch));
    scanner.start('hash1', true);

    // Neither the Sponsorizzato ad nor the unhydrated reel (which previously fabricated "Short 204gQB5A1OI") is evaluated;
    // only the hydrated organic active Short is queued.
    expect(requested.map((v) => v.videoId)).toEqual(['actv0000001']);
    requested.length = 0;

    // Once MAIN-world videoDetails hydrates real title/channel/description/tags, the organic Short evaluates with all metadata
    scanner.ingestVideoMeta('204gQB5A1OI', {
      title: 'This Simple Root Feeds Millions of People!#cassava',
      channelName: 'Nila Apu Official',
      description: 'Cassava farming documentary #farming #agriculture #shorts',
      tags: ['cassava', 'root crops', 'shorts'],
    });
    scanner.scanNow();

    expect(requested).toHaveLength(1);
    expect(requested[0].videoId).toBe('204gQB5A1OI');
    expect(requested[0].title).toBe('This Simple Root Feeds Millions of People!#cassava');
    expect(requested[0].channelName).toBe('Nila Apu Official');
    expect(requested[0].description).toContain('Cassava farming documentary');
    expect(requested[0].tags).toContain('cassava');
    expect(requested[0].tags).toContain('root crops');
    expect(requested[0].tags).not.toContain('shorts');

    scanner.stop();
  });

  it('aligns Shorts mask pixel-for-pixel to player bounds, hides #shorts-player while blocked, and ignores full-width wrappers', () => {
    window.history.pushState({}, '', '/shorts/actvAlign01');
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <ytd-reel-video-renderer is-active data-video-id="actvAlign01">
          <div id="player-container">
            <div id="shorts-player">
              <video class="html5-main-video"></video>
            </div>
          </div>
          <h2 class="title">Active Normal Short</h2>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="blocked-reel" data-video-id="blkAlign002">
          <div class="player-wrapper">
            <div id="player-container">
              <img src="https://i.ytimg.com/vi/blkAlign002/oar2.jpg" />
            </div>
          </div>
          <h2 class="title">GTA 6 Leak Short</h2>
        </ytd-reel-video-renderer>
      </ytd-shorts>
    `;

    const activeReel = document.querySelector<HTMLElement>('[data-video-id="actvAlign01"]')!;
    const blockedReel = document.getElementById('blocked-reel')!;
    const blockedPlayerContainer = blockedReel.querySelector<HTMLElement>('#player-container')!;
    const blockedWrapper = blockedReel.querySelector<HTMLElement>('.player-wrapper')!;
    const sharedPlayer = document.getElementById('shorts-player')!;
    const sharedVideo = sharedPlayer.querySelector<HTMLVideoElement>('video')!;
    vi.spyOn(sharedVideo, 'pause').mockImplementation(() => {});
    vi.spyOn(sharedVideo, 'play').mockResolvedValue(undefined);

    // Simulate zoomed-out layout (<= 80%): wide 1400x860 reel with offset 484x860 vertical Short player
    vi.spyOn(blockedReel, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 1400, 860)
    );
    vi.spyOn(blockedWrapper, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 1400, 860)
    );
    vi.spyOn(blockedPlayerContainer, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(418.4, 0, 483.2, 860)
    );

    const scanner = new PreloadedShortsScanner(() => {});
    scanner.start('hash-align', true);
    scanner.applyEvaluationResult({
      videoId: 'blkAlign002',
      surface: 'shorts',
      ruleSetHash: 'hash-align',
      topFilter: {
        ruleId: 'f-gta',
        ruleName: 'gta 6',
        ruleType: 'filter',
        score: 0.96,
        modality: 'exact_text',
      },
      topHighlighter: null,
      allMatches: [],
      inferenceMs: 1,
      fromCache: false,
    });

    const overlay = blockedReel.querySelector<HTMLElement>('[data-ytai-role="mask-overlay"]')!;
    expect(overlay).not.toBeNull();
    expect(overlay.getAttribute('data-ytai-positioned')).toBe('true');
    // Subpixel-safe floor(left)=418, ceil(483.2 + 0.4)=484 so zero video pixels leak at edges
    expect(overlay.style.getPropertyValue('--ytai-shorts-left')).toBe('418px');
    expect(overlay.style.getPropertyValue('--ytai-shorts-top')).toBe('0px');
    expect(overlay.style.getPropertyValue('--ytai-shorts-w')).toBe('484px');
    expect(overlay.style.getPropertyValue('--ytai-shorts-h')).toBe('860px');

    // Scroll onto blocked Short -> #shorts-player receives .ytai-shorts-player-hidden
    activeReel.removeAttribute('is-active');
    blockedReel.setAttribute('is-active', '');
    window.history.pushState({}, '', '/shorts/blkAlign002');
    scanner.onShortsUrlChanged();
    expect(sharedPlayer.classList.contains('ytai-shorts-player-hidden')).toBe(true);

    // Reveal -> #shorts-player is immediately visible again
    blockedReel.querySelector<HTMLButtonElement>('.ytai-shorts-frame button')!.click();
    expect(sharedPlayer.classList.contains('ytai-shorts-player-hidden')).toBe(false);

    scanner.stop();
    window.history.pushState({}, '', '/');
  });

  it('keeps revealed Shorts unblocked after skipping, hydrating related /watch?v= links, re-scrolling back, and DOM recycling', () => {
    window.history.pushState({}, '', '/shorts/shortA00001');
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <div id="shorts-player">
          <video class="video-stream html5-main-video"></video>
        </div>
        <ytd-reel-video-renderer id="0" is-active>
          <div id="player-container">
            <img src="https://i.ytimg.com/vi/shortA00001/oar2.jpg" />
          </div>
          <h2 class="title">First Normal Short</h2>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="1">
          <div id="player-container">
            <img src="https://i.ytimg.com/vi_webp/shortB00002/oar2.webp" />
          </div>
          <h2 class="title">GTA 6 Revealed Short</h2>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="2">
          <div id="player-container">
            <img src="https://i.ytimg.com/vi/shortC00003/oar2.jpg" />
          </div>
          <h2 class="title">GTA 6 Adjacent Blocked Short</h2>
        </ytd-reel-video-renderer>
      </ytd-shorts>
    `;

    const reel0 = document.getElementById('0')!;
    const reel1 = document.getElementById('1')!;
    const reel2 = document.getElementById('2')!;
    const sharedPlayer = document.getElementById('shorts-player')!;
    const sharedVideo = sharedPlayer.querySelector<HTMLVideoElement>('video')!;
    let isPaused = false;
    Object.defineProperty(sharedVideo, 'paused', { get: () => isPaused, configurable: true });
    vi.spyOn(sharedVideo, 'pause').mockImplementation(() => {
      isPaused = true;
    });
    vi.spyOn(sharedVideo, 'play').mockImplementation(async () => {
      isPaused = false;
    });
    sharedVideo.muted = false;

    const requested: VideoCardInput[] = [];
    const scanner = new PreloadedShortsScanner((batch) => requested.push(...batch));
    scanner.start('hash-rev', true);
    expect(requested.map((v) => v.videoId)).toEqual(['shortA00001', 'shortB00002', 'shortC00003']);

    const makeBlocked = (videoId: string): VideoEvaluationResult => ({
      videoId,
      surface: 'shorts',
      ruleSetHash: 'hash-rev',
      topFilter: {
        ruleId: 'f-gta',
        ruleName: 'gta 6',
        ruleType: 'filter',
        score: 0.95,
        modality: 'exact_text',
      },
      topHighlighter: null,
      allMatches: [
        {
          ruleId: 'f-gta',
          ruleName: 'gta 6',
          ruleType: 'filter',
          score: 0.95,
          modality: 'exact_text',
        },
      ],
      inferenceMs: 1,
      fromCache: false,
    });

    scanner.applyEvaluationResult(makeBlocked('shortB00002'));
    scanner.applyEvaluationResult(makeBlocked('shortC00003'));

    // 1. Scroll to Short B and click Reveal / Continue
    reel0.removeAttribute('is-active');
    reel1.setAttribute('is-active', '');
    window.history.pushState({}, '', '/shorts/shortB00002');
    scanner.onShortsUrlChanged();
    expect(reel1.querySelector('.ytai-mask-overlay')).not.toBeNull();
    reel1.querySelector<HTMLButtonElement>('.ytai-shorts-frame button')!.click();
    expect(reel1.querySelector('.ytai-mask-overlay')).toBeNull();
    expect(sharedVideo.muted).toBe(false);

    // 2. YouTube hydrates a related full-video <a href="/watch?v=RELATED9999"> inside reel1!
    const relatedLink = document.createElement('a');
    relatedLink.href = '/watch?v=RELATED9999';
    relatedLink.textContent = 'Full Video';
    reel1.appendChild(relatedLink);
    expect(extractPreloadedShortVideoId(reel1)).toBe('shortB00002');

    // 3. Skip Short B -> scroll down to blocked Short C
    reel1.removeAttribute('is-active');
    reel2.setAttribute('is-active', '');
    window.history.pushState({}, '', '/shorts/shortC00003');
    requested.length = 0;
    scanner.onShortsUrlChanged();
    scanner.scanNow();
    // Revealed Short B must NOT be re-queued under RELATED9999 or re-masked!
    expect(requested).toHaveLength(0);
    expect(reel1.querySelector('.ytai-mask-overlay')).toBeNull();
    expect(sharedVideo.muted).toBe(true);
    expect(sharedPlayer.classList.contains('ytai-shorts-player-hidden')).toBe(true);

    // 4. Re-scroll back up to revealed Short B while URL briefly still lags on /shorts/shortC00003
    reel2.removeAttribute('is-active');
    reel1.setAttribute('is-active', '');
    scanner.scanNow();
    expect(reel1.querySelector('.ytai-mask-overlay')).toBeNull();
    expect(sharedVideo.muted).toBe(false);
    expect(sharedPlayer.classList.contains('ytai-shorts-player-hidden')).toBe(false);

    // 5. Even after stop() + start() (e.g. leaving and returning to Shorts), Short B stays revealed
    window.history.pushState({}, '', '/shorts/shortA00001');
    reel1.removeAttribute('is-active');
    reel0.setAttribute('is-active', '');
    scanner.stop();
    requested.length = 0;
    scanner.start('hash-rev', true);
    expect(requested.map((v) => v.videoId)).toEqual(['shortA00001', 'shortC00003']);
    expect(reel1.querySelector('.ytai-mask-overlay')).toBeNull();
    scanner.applyEvaluationResult(makeBlocked('shortC00003'));

    // 6. DOM recycling: YouTube reuses reel1 for a brand-new Short D -> data-ytai-short-id must NOT stick
    const reel1Img = reel1.querySelector<HTMLImageElement>('img')!;
    reel1Img.src = 'https://i.ytimg.com/vi/shortD00004/oar2.jpg';
    expect(extractPreloadedShortVideoId(reel1)).toBe('shortD00004');
    requested.length = 0;
    scanner.scanNow();
    expect(requested.map((v) => v.videoId)).toEqual(['shortD00004']);

    scanner.stop();
    window.history.pushState({}, '', '/');
  });

  it('never blocks the next Short as if it were the previous blocked Short, and keeps the blocked Short paused when scrolling back (even with stale #shorts-player poster and lagging URL)', () => {
    window.history.pushState({}, '', '/shorts/actvPrev001');
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <ytd-reel-video-renderer id="0" is-active>
          <div id="player-container">
            <div id="shorts-player">
              <div class="ytp-cued-thumbnail-overlay-image" style="background-image: url('https://i.ytimg.com/vi/actvPrev001/maxresdefault.jpg')"></div>
              <video class="video-stream html5-main-video"></video>
            </div>
          </div>
          <h2 class="title">First Normal Short</h2>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="1">
          <div id="player-container">
            <div class="reel-video-in-sequence-thumbnail">
              <img src="https://i.ytimg.com/vi/blkShort002/oar2.jpg" />
            </div>
          </div>
          <h2 class="title">GTA 6 Blocked Short</h2>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="2">
          <div id="player-container">
            <div class="reel-video-in-sequence-thumbnail">
              <img src="https://i.ytimg.com/vi/clnShort003/oar2.jpg" />
            </div>
          </div>
          <h2 class="title">Cute Cat Short</h2>
        </ytd-reel-video-renderer>
      </ytd-shorts>
    `;

    const reel0 = document.getElementById('0')!;
    const reel1 = document.getElementById('1')!;
    const reel2 = document.getElementById('2')!;
    const sharedPlayer = document.getElementById('shorts-player')!;
    const playerThumb = sharedPlayer.querySelector<HTMLElement>('.ytp-cued-thumbnail-overlay-image')!;
    const sharedVideo = sharedPlayer.querySelector<HTMLVideoElement>('video')!;
    let isPaused = false;
    Object.defineProperty(sharedVideo, 'paused', { get: () => isPaused, configurable: true });
    const pauseSpy = vi.spyOn(sharedVideo, 'pause').mockImplementation(() => {
      isPaused = true;
    });
    vi.spyOn(sharedVideo, 'play').mockImplementation(async () => {
      isPaused = false;
    });
    sharedVideo.muted = false;

    const controls: Array<'pause' | 'play'> = [];
    const scanner = new PreloadedShortsScanner(
      () => {},
      (action) => controls.push(action)
    );
    scanner.start('hash-cross', true);

    // Block Short B (blkShort002), leave Short C (clnShort003) clean
    scanner.applyEvaluationResult({
      videoId: 'blkShort002',
      surface: 'shorts',
      ruleSetHash: 'hash-cross',
      topFilter: {
        ruleId: 'f-gta',
        ruleName: 'gta 6',
        ruleType: 'filter',
        score: 0.98,
        modality: 'exact_text',
      },
      topHighlighter: null,
      allMatches: [],
      inferenceMs: 1,
      fromCache: false,
    });
    scanner.applyEvaluationResult({
      videoId: 'clnShort003',
      surface: 'shorts',
      ruleSetHash: 'hash-cross',
      topFilter: null,
      topHighlighter: null,
      allMatches: [],
      inferenceMs: 1,
      fromCache: false,
    });

    // 1. Scroll onto Blocked Short B: YouTube moves #shorts-player into reel1 and removes poster <img>
    reel0.removeAttribute('is-active');
    reel1.setAttribute('is-active', '');
    reel1.querySelector('.reel-video-in-sequence-thumbnail')?.remove();
    reel1.querySelector('#player-container')!.appendChild(sharedPlayer);
    playerThumb.setAttribute(
      'style',
      "background-image: url('https://i.ytimg.com/vi/blkShort002/maxresdefault.jpg')"
    );
    window.history.pushState({}, '', '/shorts/blkShort002');
    scanner.onShortsUrlChanged();
    expect(reel1.querySelector('.ytai-mask-overlay')).not.toBeNull();
    expect(sharedPlayer.classList.contains('ytai-shorts-player-hidden')).toBe(true);
    expect(sharedVideo.muted).toBe(true);

    // 2. Scroll down to Clean Short C while:
    //    - #shorts-player (moved into reel2!) STILL has blkShort002's poster background-image!
    //    - reel2's own poster <img> is removed!
    //    - window.location.pathname STILL lags on /shorts/blkShort002!
    reel1.removeAttribute('is-active');
    reel2.setAttribute('is-active', '');
    reel2.querySelector('.reel-video-in-sequence-thumbnail')?.remove();
    reel2.querySelector('#player-container')!.appendChild(sharedPlayer);
    // Crucial check: #shorts-player's stale poster must NEVER be read as reel2's own videoId!
    expect(extractReelOwnVideoId(reel2)).toBeNull();
    scanner.scanNow();

    // Clean Short C MUST NOT be blocked, muted, or hidden as if it were Short B!
    expect(reel2.querySelector('.ytai-mask-overlay')).toBeNull();
    expect(sharedPlayer.classList.contains('ytai-shorts-player-hidden')).toBe(false);
    expect(sharedVideo.muted).toBe(false);

    // Even a brand-new un-preloaded reel3 scrolled into while URL lags at /shorts/blkShort002
    // must NEVER steal blkShort002's blocked record!
    const reel3 = document.createElement('ytd-reel-video-renderer');
    reel3.id = '3';
    reel3.innerHTML = '<div id="player-container"></div><h2 class="title">Brand New Clean Short</h2>';
    document.getElementById('shorts-container')!.appendChild(reel3);
    reel2.removeAttribute('is-active');
    reel3.setAttribute('is-active', '');
    reel3.querySelector('#player-container')!.appendChild(sharedPlayer);
    scanner.scanNow();
    expect(reel3.querySelector('.ytai-mask-overlay')).toBeNull();
    expect(sharedPlayer.classList.contains('ytai-shorts-player-hidden')).toBe(false);
    expect(sharedVideo.muted).toBe(false);

    // URL catches up to Short C, then user scrolls BACK UP to Blocked Short B while URL lags on /shorts/clnShort003
    // and #shorts-player now carries clnShort003's poster!
    reel3.removeAttribute('is-active');
    reel2.setAttribute('is-active', '');
    reel2.querySelector('#player-container')!.appendChild(sharedPlayer);
    playerThumb.setAttribute(
      'style',
      "background-image: url('https://i.ytimg.com/vi/clnShort003/maxresdefault.jpg')"
    );
    window.history.pushState({}, '', '/shorts/clnShort003');
    scanner.onShortsUrlChanged();
    expect(sharedVideo.muted).toBe(false);

    // 3. Scroll BACK UP to Blocked Short B (URL still lagging on /shorts/clnShort003!)
    reel2.removeAttribute('is-active');
    reel1.setAttribute('is-active', '');
    reel1.querySelector('#player-container')!.appendChild(sharedPlayer);
    isPaused = false;
    const pausesBeforeReturn = pauseSpy.mock.calls.length;
    scanner.scanNow();

    // Blocked Short B MUST STILL be masked, hidden, muted, and paused — NEVER allowed to auto-play!
    expect(reel1.querySelector('.ytai-mask-overlay')).not.toBeNull();
    expect(sharedPlayer.classList.contains('ytai-shorts-player-hidden')).toBe(true);
    expect(sharedVideo.muted).toBe(true);
    expect(pauseSpy.mock.calls.length).toBeGreaterThan(pausesBeforeReturn);
    expect(controls[controls.length - 1]).toBe('pause');

    scanner.stop();
    window.history.pushState({}, '', '/');
  });

  it('keeps a revealed Short unblocked after scrolling past and re-scrolling back even when #actions Sound Pivot images, #overlay /shorts/ remix links, or late Polymer IDs hydrate', () => {
    window.history.pushState({}, '', '/shorts/initShrt001');
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <div id="shorts-player">
          <video class="video-stream html5-main-video"></video>
        </div>
        <ytd-reel-video-renderer id="0" is-active>
          <div id="player-container">
            <div class="reel-video-in-sequence-thumbnail" style="background-image: url('https://i.ytimg.com/vi/initShrt001/oar2.jpg')"></div>
          </div>
          <h2 class="title">First Short</h2>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="1">
          <div id="player-container">
            <div class="reel-video-in-sequence-thumbnail" style="background-image: url('https://i.ytimg.com/vi/revShort002/oar2.jpg')"></div>
          </div>
          <div id="overlay">
            <yt-shorts-video-title-view-model><h2>GTA 6 Secret Trailer</h2></yt-shorts-video-title-view-model>
            <yt-reel-channel-bar-view-model><a>GameLeaks</a></yt-reel-channel-bar-view-model>
          </div>
          <div id="actions"></div>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="2">
          <div id="player-container">
            <div class="reel-video-in-sequence-thumbnail" style="background-image: url('https://i.ytimg.com/vi/nextShrt003/oar2.jpg')"></div>
          </div>
          <h2 class="title">Next Normal Short</h2>
        </ytd-reel-video-renderer>
      </ytd-shorts>
    `;

    const reel0 = document.getElementById('0')!;
    const reel1 = document.getElementById('1')!;
    const reel2 = document.getElementById('2')!;
    const sharedPlayer = document.getElementById('shorts-player')!;
    const sharedVideo = sharedPlayer.querySelector<HTMLVideoElement>('video')!;
    vi.spyOn(sharedVideo, 'pause').mockImplementation(() => {});
    vi.spyOn(sharedVideo, 'play').mockResolvedValue(undefined);
    sharedVideo.muted = false;

    const requested: VideoCardInput[] = [];
    const scanner = new PreloadedShortsScanner((batch) => requested.push(...batch));
    scanner.start('hash-pivot', true);
    expect(requested.map((v) => v.videoId)).toEqual(['initShrt001', 'revShort002', 'nextShrt003']);

    // Block Short B, leave Short C clean
    scanner.applyEvaluationResult({
      videoId: 'revShort002',
      surface: 'shorts',
      ruleSetHash: 'hash-pivot',
      topFilter: {
        ruleId: 'f-gta',
        ruleName: 'gta 6',
        ruleType: 'filter',
        score: 0.99,
        modality: 'exact_text',
      },
      topHighlighter: null,
      allMatches: [
        {
          ruleId: 'f-gta',
          ruleName: 'gta 6',
          ruleType: 'filter',
          score: 0.99,
          modality: 'exact_text',
        },
      ],
      inferenceMs: 1,
      fromCache: false,
    });
    scanner.applyEvaluationResult({
      videoId: 'nextShrt003',
      surface: 'shorts',
      ruleSetHash: 'hash-pivot',
      topFilter: null,
      topHighlighter: null,
      allMatches: [],
      inferenceMs: 1,
      fromCache: false,
    });

    // 1. Scroll onto Short B and click Reveal / Continue
    reel0.removeAttribute('is-active');
    reel1.setAttribute('is-active', '');
    window.history.pushState({}, '', '/shorts/revShort002');
    scanner.onShortsUrlChanged();
    expect(reel1.querySelector('.ytai-mask-overlay')).not.toBeNull();
    reel1.querySelector<HTMLButtonElement>('.ytai-shorts-frame button')!.click();
    expect(reel1.querySelector('.ytai-mask-overlay')).toBeNull();

    // 2. While Short B plays, YouTube clears its poster thumbnail AND lazy-loads:
    //    - A Sound Pivot thumbnail in #actions belonging to a DIFFERENT Short (soundSrc999)
    //    - A Remix /shorts/ link in #overlay belonging to a DIFFERENT Short (remixVid888)
    reel1.querySelector('.reel-video-in-sequence-thumbnail')?.remove();
    reel1.querySelector('#actions')!.innerHTML = `
      <pivot-button-view-model>
        <a href="/source/soundSrc999/shorts">
          <img src="https://i.ytimg.com/vi/soundSrc999/hqdefault.jpg" />
        </a>
      </pivot-button-view-model>
    `;
    const remixLink = document.createElement('a');
    remixLink.href = '/shorts/remixVid888';
    remixLink.textContent = 'Remix';
    reel1.querySelector('#overlay')!.appendChild(remixLink);

    // Crucial: #actions Sound Pivot & #overlay /shorts/ remix link must NEVER hijack reel1's videoId!
    expect(extractReelOwnVideoId(reel1)).toBeNull();

    // 3. Scroll past Short B to Short C -> Short B must NOT be re-queued or re-masked!
    reel1.removeAttribute('is-active');
    reel2.setAttribute('is-active', '');
    window.history.pushState({}, '', '/shorts/nextShrt003');
    requested.length = 0;
    scanner.onShortsUrlChanged();
    scanner.scanNow();
    expect(requested).toHaveLength(0);
    expect(reel1.querySelector('.ytai-mask-overlay')).toBeNull();

    // 4. Re-scroll back up to Short B (even after Polymer stamps data-ytai-reel-vid="revShort002")
    //    -> stays unblocked, visible, and unmuted!
    reel1.setAttribute('data-ytai-reel-vid', 'revShort002');
    reel2.removeAttribute('is-active');
    reel1.setAttribute('is-active', '');
    window.history.pushState({}, '', '/shorts/revShort002');
    scanner.onShortsUrlChanged();
    requested.length = 0;
    scanner.scanNow();
    expect(requested).toHaveLength(0);
    expect(reel1.querySelector('.ytai-mask-overlay')).toBeNull();
    expect(sharedPlayer.classList.contains('ytai-shorts-player-hidden')).toBe(false);
    expect(sharedVideo.muted).toBe(false);

    // 5. Genuine DOM recycling to a brand-new Short (new authoritative data-ytai-reel-vid) IS evaluated cleanly!
    reel1.removeAttribute('is-active');
    reel2.setAttribute('is-active', '');
    reel1.setAttribute('data-ytai-reel-vid', 'recycled555');
    reel1.querySelector('#overlay h2')!.textContent = 'Brand New GTA 6 Leak';
    requested.length = 0;
    scanner.scanNow();
    expect(requested.map((v) => v.videoId)).toEqual(['recycled555']);

    scanner.stop();
    window.history.pushState({}, '', '/');
  });

  it('smoothly releases playback lock mid-scroll before [is-active] or URL updates and strips recycled masks synchronously without 200ms lag', async () => {
    window.history.pushState({}, '', '/shorts/smInit00001');
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <div id="shorts-player">
          <video class="video-stream html5-main-video"></video>
        </div>
        <ytd-reel-video-renderer id="0" is-active data-ytai-reel-vid="smInit00001">
          <h2 class="title">Initial Short</h2>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="1" data-ytai-reel-vid="smBlk000002">
          <h2 class="title">GTA 6 Blocked Short</h2>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="2" data-ytai-reel-vid="smCln000003">
          <h2 class="title">Clean Next Short</h2>
        </ytd-reel-video-renderer>
      </ytd-shorts>
    `;

    const container = document.getElementById('shorts-container')!;
    const reel0 = document.getElementById('0')!;
    const reel1 = document.getElementById('1')!;
    const reel2 = document.getElementById('2')!;
    const sharedPlayer = document.getElementById('shorts-player')!;
    const sharedVideo = sharedPlayer.querySelector<HTMLVideoElement>('video')!;
    let isPaused = false;
    Object.defineProperty(sharedVideo, 'paused', { get: () => isPaused, configurable: true });
    const pauseSpy = vi.spyOn(sharedVideo, 'pause').mockImplementation(() => {
      isPaused = true;
    });
    vi.spyOn(sharedVideo, 'play').mockImplementation(async () => {
      isPaused = false;
    });
    sharedVideo.muted = false;

    let r0Top = 0;
    let r1Top = 900;
    let r2Top = 1800;
    vi.spyOn(reel0, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, r0Top, 480, 860));
    vi.spyOn(reel1, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, r1Top, 480, 860));
    vi.spyOn(reel2, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, r2Top, 480, 860));

    const scanner = new PreloadedShortsScanner(() => {});
    scanner.start('hash-smooth', true);

    scanner.applyEvaluationResult({
      videoId: 'smBlk000002',
      surface: 'shorts',
      ruleSetHash: 'hash-smooth',
      topFilter: {
        ruleId: 'f-gta',
        ruleName: 'gta 6',
        ruleType: 'filter',
        score: 0.99,
        modality: 'exact_text',
      },
      topHighlighter: null,
      allMatches: [],
      inferenceMs: 1,
      fromCache: false,
    });
    scanner.applyEvaluationResult({
      videoId: 'smCln000003',
      surface: 'shorts',
      ruleSetHash: 'hash-smooth',
      topFilter: null,
      topHighlighter: null,
      allMatches: [],
      inferenceMs: 1,
      fromCache: false,
    });

    // 1. Scroll onto Blocked Short B -> locked, muted, and #shorts-player hidden
    r0Top = -900;
    r1Top = 0;
    r2Top = 900;
    reel0.removeAttribute('is-active');
    reel1.setAttribute('is-active', '');
    window.history.pushState({}, '', '/shorts/smBlk000002');
    scanner.onShortsUrlChanged();
    expect(sharedPlayer.classList.contains('ytai-shorts-player-hidden')).toBe(true);
    expect(sharedVideo.muted).toBe(true);

    // 2. User scrolls > 50% down onto Clean Short C while YouTube STILL leaves [is-active] on reel1
    //    and URL still lags at /shorts/smBlk000002 (Short C hasn't finished loading yet!)
    r1Top = -560; // 300px visible
    r2Top = 320; // 580px visible -> viewport dominant!
    container.dispatchEvent(new Event('scroll'));

    // Playback lock releases IMMEDIATELY on the very first scroll frame!
    expect(sharedPlayer.classList.contains('ytai-shorts-player-hidden')).toBe(false);
    expect(sharedVideo.muted).toBe(false);
    isPaused = false;
    const pausesBeforePlay = pauseSpy.mock.calls.length;
    sharedVideo.dispatchEvent(new Event('play'));
    expect(pauseSpy.mock.calls.length).toBe(pausesBeforePlay);

    // 3. Even if YouTube removes [is-active] momentarily during scroll snap while URL still lags at /shorts/smBlk000002,
    //    dominant reel2 stays unlocked!
    reel1.removeAttribute('is-active');
    container.dispatchEvent(new Event('scroll'));
    expect(sharedPlayer.classList.contains('ytai-shorts-player-hidden')).toBe(false);
    expect(sharedVideo.muted).toBe(false);

    // 4. Synchronous stale-mask cleanup on DOM recycling (0ms in MutationObserver — NO 200ms timer wait!)
    expect(reel1.querySelector('.ytai-mask-overlay')).not.toBeNull();
    reel1.setAttribute('data-ytai-reel-vid', 'smNew000004');
    await Promise.resolve();
    expect(reel1.querySelector('.ytai-mask-overlay')).toBeNull();

    scanner.stop();
    window.history.pushState({}, '', '/');
  });

  it('never copies a blocked Short overlay onto a neighboring reel with a duplicate ID and auto-resumes playback when leaving a blocked Short', () => {
    window.history.pushState({}, '', '/shorts/dupInit0001');
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <div id="shorts-player">
          <video class="video-stream html5-main-video"></video>
        </div>
        <ytd-reel-video-renderer id="0" is-active data-ytai-reel-vid="dupInit0001">
          <h2 class="title">Initial Short</h2>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="1" data-ytai-reel-vid="dupBlk00002">
          <h2 class="title">GTA 6 Blocked Short</h2>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="2">
          <h2 class="title">Unblocked Next Short</h2>
        </ytd-reel-video-renderer>
      </ytd-shorts>
    `;

    const reel0 = document.getElementById('0')!;
    const reel1 = document.getElementById('1')!;
    const reel2 = document.getElementById('2')!;
    const sharedVideo = document.querySelector<HTMLVideoElement>('#shorts-player video')!;
    let isPaused = false;
    Object.defineProperty(sharedVideo, 'paused', { get: () => isPaused, configurable: true });
    vi.spyOn(sharedVideo, 'pause').mockImplementation(() => {
      isPaused = true;
    });
    const playSpy = vi.spyOn(sharedVideo, 'play').mockImplementation(async () => {
      isPaused = false;
    });
    sharedVideo.muted = false;

    const controls: Array<'pause' | 'play'> = [];
    const scanner = new PreloadedShortsScanner(
      () => {},
      (action) => controls.push(action)
    );
    scanner.start('hash-dup', true);

    scanner.applyEvaluationResult({
      videoId: 'dupBlk00002',
      surface: 'shorts',
      ruleSetHash: 'hash-dup',
      topFilter: {
        ruleId: 'f-gta',
        ruleName: 'gta 6',
        ruleType: 'filter',
        score: 0.99,
        modality: 'exact_text',
      },
      topHighlighter: null,
      allMatches: [],
      inferenceMs: 1,
      fromCache: false,
    });

    // Even if reel2 momentarily gets a duplicate ID matching connected blocked reel1,
    // reel2 MUST NEVER render reel1's block overlay!
    reel2.setAttribute('data-ytai-reel-vid', 'dupBlk00002');
    scanner.scanNow();
    expect(reel1.querySelector('.ytai-mask-overlay')).not.toBeNull();
    expect(reel2.querySelector('.ytai-mask-overlay')).toBeNull();

    // Scroll onto blocked reel1 -> video is paused & muted
    reel0.removeAttribute('is-active');
    reel1.setAttribute('is-active', '');
    window.history.pushState({}, '', '/shorts/dupBlk00002');
    scanner.onShortsUrlChanged();
    expect(isPaused).toBe(true);
    expect(sharedVideo.muted).toBe(true);

    // Now reel2 resolves its real clean ID and user scrolls onto reel2:
    // reel2 must NOT show a block AND must auto-resume playback instead of staying paused!
    reel2.setAttribute('data-ytai-reel-vid', 'dupCln00003');
    reel1.removeAttribute('is-active');
    reel2.setAttribute('is-active', '');
    window.history.pushState({}, '', '/shorts/dupCln00003');
    const playsBeforeScroll = playSpy.mock.calls.length;
    scanner.onShortsUrlChanged();
    expect(reel2.querySelector('.ytai-mask-overlay')).toBeNull();
    expect(sharedVideo.muted).toBe(false);
    expect(playSpy.mock.calls.length).toBeGreaterThan(playsBeforeScroll);
    expect(controls[controls.length - 1]).toBe('play');

    // Manual pause later on clean reel2 must NOT be overridden by auto-resume!
    isPaused = true;
    const playsAfterManualPause = playSpy.mock.calls.length;
    scanner.scanNow();
    expect(playSpy.mock.calls.length).toBe(playsAfterManualPause);

    scanner.stop();
    window.history.pushState({}, '', '/');
  });

  it('never pushes a blocked Short mask downward onto the next Short when #shorts-player stays sticky or reparents during scroll', () => {
    window.history.pushState({}, '', '/shorts/stInit00001');
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <div id="shorts-player">
          <video class="video-stream html5-main-video"></video>
        </div>
        <ytd-reel-video-renderer id="0" is-active data-ytai-reel-vid="stInit00001">
          <h2 class="title">Initial Short</h2>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="1" data-ytai-reel-vid="stBlk000002">
          <h2 class="title">GTA 6 Blocked Short</h2>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="2" data-ytai-reel-vid="stCln000003">
          <h2 class="title">Clean Next Short</h2>
        </ytd-reel-video-renderer>
      </ytd-shorts>
    `;

    const reel0 = document.getElementById('0')!;
    const reel1 = document.getElementById('1')!;
    const reel2 = document.getElementById('2')!;
    const sharedPlayer = document.getElementById('shorts-player')!;
    const sharedVideo = sharedPlayer.querySelector<HTMLVideoElement>('video')!;
    vi.spyOn(sharedVideo, 'pause').mockImplementation(() => {});
    vi.spyOn(sharedVideo, 'play').mockResolvedValue(undefined);

    let r1Top = 0;
    let r2Top = 900;
    // Zoomed-out wide reel (1400x860) where sibling #shorts-player sits centered at left=420, top=40
    vi.spyOn(reel0, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, -900, 1400, 860));
    vi.spyOn(reel1, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, r1Top, 1400, 860));
    vi.spyOn(reel2, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, r2Top, 1400, 860));
    vi.spyOn(sharedPlayer, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(420, 40, 480, 820)
    );

    const scanner = new PreloadedShortsScanner(() => {});
    scanner.start('hash-sticky', true);
    scanner.applyEvaluationResult({
      videoId: 'stBlk000002',
      surface: 'shorts',
      ruleSetHash: 'hash-sticky',
      topFilter: {
        ruleId: 'f-gta',
        ruleName: 'gta 6',
        ruleType: 'filter',
        score: 0.99,
        modality: 'exact_text',
      },
      topHighlighter: null,
      allMatches: [],
      inferenceMs: 1,
      fromCache: false,
    });

    // 1. Blocked reel1 is active and aligned cleanly at top=40 inside reel1 (0..860)
    reel0.removeAttribute('is-active');
    reel1.setAttribute('is-active', '');
    window.history.pushState({}, '', '/shorts/stBlk000002');
    scanner.onShortsUrlChanged();
    const overlay = reel1.querySelector<HTMLElement>('[data-ytai-role="mask-overlay"]')!;
    expect(overlay.style.getPropertyValue('--ytai-shorts-top')).toBe('40px');
    expect(overlay.style.getPropertyValue('--ytai-shorts-left')).toBe('420px');

    // 2. User scrolls down: reel1 scrolls up to top=-800 (only bottom 60px still overlaps sticky #shorts-player at top=40!)
    //    while reel2 is now in the viewport (top=40..900) and reel1 still momentarily holds [is-active].
    r1Top = -800;
    r2Top = 40;
    window.dispatchEvent(new Event('resize'));
    // Must NEVER set --ytai-shorts-top: 840px (which pushed reel1's mask downward onto reel2!)
    const topAfterScroll = parseInt(overlay.style.getPropertyValue('--ytai-shorts-top') || '0', 10);
    expect(topAfterScroll).toBeLessThanOrEqual(40);

    scanner.stop();
    window.history.pushState({}, '', '/');
  });

  it('recognizes Shorts ads reliably while ignoring organic Shorts whose title says "Sponsored"', () => {
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <ytd-reel-video-renderer id="ad-it">
          <yt-reel-metapanel-view-model>
            <ad-avatar-lockup-view-model>
              <span>Brunello Cucinelli</span>
              <span>Sponsorizzato</span>
            </ad-avatar-lockup-view-model>
          </yt-reel-metapanel-view-model>
          <h2 class="title">Un viaggio incantato</h2>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="ad-polymer" data-ytai-reel-ad="true">
          <h2 class="title">Summer Sale</h2>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="organic-sponsored-title" data-ytai-reel-vid="orgSpon0001">
          <yt-shorts-video-title-view-model>
            <h2>Sponsored</h2>
          </yt-shorts-video-title-view-model>
          <yt-reel-channel-bar-view-model><a>Tech Reviewer</a></yt-reel-channel-bar-view-model>
        </ytd-reel-video-renderer>
      </ytd-shorts>
    `;

    expect(isShortsAdElement(document.getElementById('ad-it')!)).toBe(true);
    expect(isShortsAdElement(document.getElementById('ad-polymer')!)).toBe(true);
    expect(isShortsAdElement(document.getElementById('organic-sponsored-title')!)).toBe(false);
  });

  it('ignores hidden ad placeholder templates and substring class collisions while keeping visible Shorts ads blocked', () => {
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <ytd-reel-video-renderer-cow id="hidden-ad-template" data-ytai-reel-vid="orgHidden01">
          <div hidden>
            <ad-avatar-lockup-view-model><span>Placeholder</span></ad-avatar-lockup-view-model>
          </div>
          <div style="display: none;">
            <span aria-label="Sponsored">Sponsored</span>
          </div>
        </ytd-reel-video-renderer-cow>
        <ytd-reel-video-renderer-cow id="organic-class-collision" data-ytai-reel-vid="orgClass002">
          <div class="shorts-adaptive-overlay reel-adaptive-controls">
            <button class="download-button reload-button"></button>
          </div>
        </ytd-reel-video-renderer-cow>
        <ytd-reel-video-renderer-cow id="visible-real-ad">
          <ad-avatar-lockup-view-model><span>Brand</span></ad-avatar-lockup-view-model>
        </ytd-reel-video-renderer-cow>
      </ytd-shorts>
    `;

    expect(isShortsAdElement(document.getElementById('hidden-ad-template')!)).toBe(false);
    expect(isShortsAdElement(document.getElementById('organic-class-collision')!)).toBe(false);
    expect(isShortsAdElement(document.getElementById('visible-real-ad')!)).toBe(true);
  });

  it('detects COW Shorts sibling #ads-overlay ads, multilingual/English Ad badges, standalone ad renderers, hidden-toggle unhides, and ephemeral #shorts-player.ad-showing without organic false positives', async () => {
    window.history.replaceState({}, '', '/shorts/cowAdTest01');
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <div id="shorts-inner-container">
          <div class="reel-video-in-sequence-new" id="slot-cow-sibling">
            <div id="reel-overlay-container">
              <ytd-reel-video-renderer-cow id="cow-sibling-ad">
                <div id="short-video-container">
                  <div id="shorts-player"><video class="video-stream html5-main-video"></video></div>
                </div>
              </ytd-reel-video-renderer-cow>
              <div id="ads-overlay" hidden>
                <ytw-ad-future-promo-view-model>
                  <ad-avatar-lockup-view-model><span>Acme Brand</span></ad-avatar-lockup-view-model>
                  <span class="ytAttributedStringHost">Sponsored · VeryLongAdvertiserDomainNameExample.com</span>
                </ytw-ad-future-promo-view-model>
              </div>
            </div>
          </div>

          <div class="reel-video-in-sequence-new" id="slot-cow-text-ad">
            <div id="reel-overlay-container">
              <ytd-reel-video-renderer-cow id="cow-text-ad"></ytd-reel-video-renderer-cow>
              <div id="ads-overlay">
                <span class="yt-core-attributed-string">Ad · 0:15</span>
                <h2>Spring Collection</h2>
              </div>
            </div>
          </div>

          <div class="reel-video-in-sequence-new" id="slot-organic-ad-channel">
            <div id="reel-overlay-container">
              <ytd-reel-video-renderer-cow id="cow-organic-ad-channel" data-ytai-reel-vid="orgChanAd01"></ytd-reel-video-renderer-cow>
              <div id="ads-overlay"></div>
              <yt-shorts-video-title-view-model><h2>Sponsored video review</h2></yt-shorts-video-title-view-model>
              <yt-reel-channel-bar-view-model><span>Ad</span></yt-reel-channel-bar-view-model>
            </div>
          </div>

          <div class="reel-video-in-sequence-new" id="slot-standalone-ad">
            <ytd-reel-video-ad-renderer id="standalone-reel-ad">
              <h2 class="title">Standalone Shorts Ad</h2>
            </ytd-reel-video-ad-renderer>
          </div>

          <div class="reel-video-in-sequence-new" id="slot-slot-ad">
            <ytd-ad-slot-renderer id="slot-level-ad">
              <span class="yt-core-attributed-string">Sponsored</span>
            </ytd-ad-slot-renderer>
          </div>

          <ytd-reel-video-renderer id="locale-en-badge">
            <badge-shape><span>Ad</span></badge-shape>
          </ytd-reel-video-renderer>
          <ytd-reel-video-renderer id="locale-en-long">
            <reel-metapanel-view-model>
              <span class="ytAttributedStringHost">Sponsored · super-long-advertiser-shop-name.example.com</span>
            </reel-metapanel-view-model>
          </ytd-reel-video-renderer>
          <ytd-reel-video-renderer id="locale-fr-aria">
            <div aria-label="sponsorisé"></div>
          </ytd-reel-video-renderer>
          <ytd-reel-video-renderer id="locale-ja-badge">
            <badge-shape><span>広告</span></badge-shape>
          </ytd-reel-video-renderer>
          <ytd-reel-video-renderer id="locale-el-badge">
            <badge-shape><span>Διαφήμιση</span></badge-shape>
          </ytd-reel-video-renderer>
        </div>
      </ytd-shorts>
    `;

    const cowSiblingAd = document.getElementById('cow-sibling-ad')!;
    const adsOverlay = document.querySelector<HTMLElement>('#slot-cow-sibling #ads-overlay')!;
    const cowTextAd = document.getElementById('cow-text-ad')!;
    const cowOrganic = document.getElementById('cow-organic-ad-channel')!;
    const standaloneAd = document.getElementById('standalone-reel-ad')!;
    const slotLevelAd = document.getElementById('slot-level-ad')!;
    const shortsPlayer = cowSiblingAd.querySelector<HTMLElement>('#shorts-player')!;
    const videoEl = shortsPlayer.querySelector<HTMLVideoElement>('video')!;
    let isPaused = false;
    Object.defineProperty(videoEl, 'paused', {
      configurable: true,
      get: () => isPaused,
    });
    vi.spyOn(videoEl, 'pause').mockImplementation(() => {
      isPaused = true;
    });

    // While #ads-overlay has [hidden], COW reel is NOT flagged as an ad
    expect(detectShortsAdReason(cowSiblingAd)).toBeNull();
    // COW sibling text "Ad · 0:15" inside visible #ads-overlay IS detected and extracts meta
    expect(detectShortsAdReason(cowTextAd)).toBe('cow_sibling_badge_text');
    expect(extractShortsAdMeta(cowTextAd).title).toBe('Spring Collection');
    // Organic COW Short with empty #ads-overlay, "Sponsored" in title, and channel named "Ad" is NEVER flagged
    expect(detectShortsAdReason(cowOrganic)).toBeNull();
    // Standalone ad renderers and multilingual/English Ad badges all detect cleanly
    expect(detectShortsAdReason(standaloneAd)).toBe('dom_attr');
    expect(detectShortsAdReason(slotLevelAd)).toBe('dom_attr');
    expect(detectShortsAdReason(document.getElementById('locale-en-badge')!)).toBe('dom_badge_text');
    expect(detectShortsAdReason(document.getElementById('locale-en-long')!)).toBe('dom_badge_text');
    expect(detectShortsAdReason(document.getElementById('locale-fr-aria')!)).toBe('dom_selector');
    expect(detectShortsAdReason(document.getElementById('locale-ja-badge')!)).toBe('dom_badge_text');
    expect(detectShortsAdReason(document.getElementById('locale-el-badge')!)).toBe('dom_badge_text');

    const diagEvents: Array<{ event: string; data?: Record<string, unknown> }> = [];
    const adBlocked: Array<{ videoId: string; title: string; channelName: string }> = [];
    const scanner = new PreloadedShortsScanner(
      () => {},
      undefined,
      (info) => adBlocked.push(info),
      undefined,
      undefined,
      (_level, event, _message, data) => diagEvents.push({ event, data })
    );

    try {
      scanner.start('hash-cow-ads', true, true);
      expect(cowSiblingAd.hasAttribute('data-ytai-masked')).toBe(false);
      expect(cowTextAd.getAttribute('data-ytai-masked')).toBe('true');
      expect(standaloneAd.getAttribute('data-ytai-masked')).toBe('true');
      expect(slotLevelAd.getAttribute('data-ytai-masked')).toBe('true');
      expect(cowOrganic.hasAttribute('data-ytai-masked')).toBe(false);

      // 1. Ephemeral #shorts-player.ad-showing masks immediately via dedicated class observer,
      //    and removing .ad-showing unmasks immediately without poisoning organic state
      shortsPlayer.classList.add('ad-showing');
      await Promise.resolve();
      expect(cowSiblingAd.getAttribute('data-ytai-masked')).toBe('true');
      expect(isPaused).toBe(true);
      expect(
        diagEvents.some((d) => d.event === 'shorts_ad_detected' && d.data?.reason === 'player_ad_state')
      ).toBe(true);

      shortsPlayer.classList.remove('ad-showing');
      await Promise.resolve();
      expect(cowSiblingAd.hasAttribute('data-ytai-masked')).toBe(false);

      // 2. Removing [hidden] on COW sibling #ads-overlay triggers 0ms masking via hidden MutationObserver
      adsOverlay.removeAttribute('hidden');
      await Promise.resolve();
      expect(detectShortsAdReason(cowSiblingAd)).toBe('cow_sibling_selector');
      expect(extractShortsAdMeta(cowSiblingAd).channelName).toBe('Acme Brand');
      expect(cowSiblingAd.getAttribute('data-ytai-masked')).toBe('true');

      // 3. Privacy-safe shorts_reels_scanned diagnostic includes ad & overlay counters
      scanner.scanNow();
      const latestScan = [...diagEvents].reverse().find((d) => d.event === 'shorts_reels_scanned');
      expect(latestScan?.data?.hideShortsAds).toBe(true);
      expect(Number(latestScan?.data?.adsOverlayPopulated)).toBeGreaterThanOrEqual(2);
      expect(Number(latestScan?.data?.adBlockedCount)).toBeGreaterThanOrEqual(4);
      expect(latestScan?.data?.playerAdShowing).toBe(false);

      // 4. Stylesheet hides COW sibling #ads-overlay when masked so ad UI cannot paint over our mask
      const cssText = fs.readFileSync(
        path.resolve('src/content/renderers/styles.css'),
        'utf8'
      );
      expect(cssText).toContain(
        '#reel-overlay-container:has(> ytd-reel-video-renderer-cow[data-ytai-masked="true"]) > #ads-overlay'
      );
    } finally {
      scanner.stop();
      window.history.replaceState({}, '', '/');
    }
  });

  it('never enters a MutationObserver microtask freeze loop or pause storm when reaching a Shorts ad', async () => {
    window.history.replaceState({}, '', '/shorts/adFreeze001');
    document.body.innerHTML = `
      <div id="unrelated-topbar-tooltip" hidden></div>
      <ytd-shorts id="shorts-container">
        <div class="reel-video-in-sequence-new">
          <div id="reel-overlay-container">
            <ytd-reel-video-renderer-cow id="cow-ad-reel" is-active data-ytai-reel-vid="adFreeze001">
              <div id="short-video-container">
                <div id="shorts-player" class="html5-video-player playing-mode">
                  <video class="video-stream html5-main-video"></video>
                  <div class="ytp-spinner" hidden></div>
                </div>
              </div>
            </ytd-reel-video-renderer-cow>
            <div id="ads-overlay">
              <ytw-ad-badge-view-model><span>Sponsored</span></ytw-ad-badge-view-model>
            </div>
          </div>
          <ytd-ad-slot-renderer id="sibling-slot-ad"></ytd-ad-slot-renderer>
        </div>
      </ytd-shorts>
    `;

    const adReel = document.getElementById('cow-ad-reel')!;
    const siblingSlotAd = document.getElementById('sibling-slot-ad')!;
    const shortsPlayer = document.getElementById('shorts-player')!;
    const playerSpinner = shortsPlayer.querySelector<HTMLElement>('.ytp-spinner')!;
    const unrelatedTooltip = document.getElementById('unrelated-topbar-tooltip')!;
    const video = shortsPlayer.querySelector<HTMLVideoElement>('video')!;

    let isPaused = false;
    Object.defineProperty(video, 'paused', { get: () => isPaused, configurable: true });
    vi.spyOn(video, 'pause').mockImplementation(() => {
      isPaused = true;
      shortsPlayer.classList.remove('playing-mode');
      shortsPlayer.classList.add('paused-mode');
    });

    const playerControls: Array<'pause' | 'play'> = [];
    const statsNotifications: number[] = [];
    let playerClassMutations = 0;
    const externalClassWatcher = new MutationObserver((records) => {
      playerClassMutations += records.length;
    });
    externalClassWatcher.observe(shortsPlayer, {
      attributes: true,
      attributeFilter: ['class'],
    });

    const scanner = new PreloadedShortsScanner(
      () => {},
      (action) => playerControls.push(action),
      undefined,
      () => statsNotifications.push(Date.now())
    );

    try {
      scanner.start('hash-freeze-guard', true, true);
      expect(adReel.getAttribute('data-ytai-masked')).toBe('true');
      // Sibling ytd-ad-slot-renderer sharing a slot with ytd-reel-video-renderer-cow must NOT be double-masked
      expect(siblingSlotAd.hasAttribute('data-ytai-masked')).toBe(false);
      expect(shortsPlayer.classList.contains('ytai-shorts-player-hidden')).toBe(true);
      expect(isPaused).toBe(true);

      const initialOverlay = adReel.querySelector(':scope > [data-ytai-role="mask-overlay"]');
      expect(initialOverlay).not.toBeNull();

      // Yield to a real macrotask — an unguarded classList.add -> playerClassObserver feedback loop
      // would starve macrotasks and hang forever here.
      await new Promise((resolve) => setTimeout(resolve, 25));

      const pauseCountAfterSettle = playerControls.filter((c) => c === 'pause').length;
      const classMutationsAfterSettle = playerClassMutations;
      const statsCountAfterSettle = statsNotifications.length;
      expect(pauseCountAfterSettle).toBeGreaterThanOrEqual(1);
      expect(pauseCountAfterSettle).toBeLessThanOrEqual(3);
      expect(classMutationsAfterSettle).toBeLessThanOrEqual(4);

      // Simulate YouTube toggling unrelated player chrome classes & hidden attributes repeatedly:
      // must NOT trigger extra pause storms, mask remounts, or redundant ytai-shorts-player-hidden mutations.
      for (let i = 0; i < 10; i++) {
        shortsPlayer.classList.toggle('ytp-autohide');
        playerSpinner.toggleAttribute('hidden');
        unrelatedTooltip.toggleAttribute('hidden');
      }
      await new Promise((resolve) => setTimeout(resolve, 25));

      expect(playerControls.filter((c) => c === 'pause').length).toBe(pauseCountAfterSettle);
      expect(statsNotifications.length).toBe(statsCountAfterSettle);
      expect(adReel.querySelector(':scope > [data-ytai-role="mask-overlay"]')).toBe(initialOverlay);
      // Only our 10 deliberate ytp-autohide toggles should have fired class mutations on #shorts-player
      expect(playerClassMutations).toBe(classMutationsAfterSettle + 10);

      // Simulate a stubborn ad player firing 25 rapid `play` events + 40 noisy childList mutations
      // inside #shorts-player and outside ytd-shorts: circuit-breaker must keep the video muted,
      // cap pause calls & main-world pause controls, and never hang or remount overlays.
      const pauseSpy = vi.spyOn(video, 'pause').mockImplementation(() => {
        isPaused = false; // stubborn player immediately resets back to playing
      });
      pauseSpy.mockClear();
      // Keep the 25 rapid play dispatches within a deterministic 50ms burst window so slow or
      // contended CI runners cannot cross the 200ms circuit-breaker window mid-loop.
      let burstNow = Date.now();
      const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => burstNow);
      try {
        for (let i = 0; i < 25; i++) {
          burstNow += 2;
          isPaused = false;
          video.muted = false;
          video.dispatchEvent(new Event('play', { bubbles: true }));
        }
      } finally {
        nowSpy.mockRestore();
      }
      expect(video.muted).toBe(true);
      expect(pauseSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
      expect(pauseSpy.mock.calls.length).toBeLessThanOrEqual(3);
      expect(playerControls.filter((c) => c === 'pause').length).toBeLessThanOrEqual(
        pauseCountAfterSettle + 2
      );

      for (let i = 0; i < 40; i++) {
        const chromeNode = document.createElement('span');
        chromeNode.textContent = `0:${i}`;
        shortsPlayer.appendChild(chromeNode);
        chromeNode.remove();
        const outsideNode = document.createElement('div');
        unrelatedTooltip.appendChild(outsideNode);
        outsideNode.remove();
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(adReel.querySelector(':scope > [data-ytai-role="mask-overlay"]')).toBe(initialOverlay);
    } finally {
      externalClassWatcher.disconnect();
      scanner.stop();
      window.history.replaceState({}, '', '/');
    }
  });

  it('never falsely blocks an organic COW Short as an ad when enabling Hide Ads in Shorts after disabled browsing, and clears prior isAd flags cleanly', () => {
    window.history.replaceState({}, '', '/shorts/Z_3pyxx0_Dc');
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <div id="reel-overlay-container">
          <ytd-reel-video-renderer-cow data-ytai-reel-vid="Z_3pyxx0_Dc">
            <div id="short-video-container">
              <div id="shorts-player">
                <video class="video-stream html5-main-video"></video>
              </div>
            </div>
          </ytd-reel-video-renderer-cow>
          <div id="ads-overlay"></div>
          <yt-shorts-video-title-view-model><h2>Organic Book Short</h2></yt-shorts-video-title-view-model>
          <yt-reel-channel-bar-view-model><a href="/@AlfieCastley">Alfie Castley</a></yt-reel-channel-bar-view-model>
        </div>
      </ytd-shorts>
    `;

    const cowReel = document.querySelector<HTMLElement>('ytd-reel-video-renderer-cow')!;
    const adBlockedEvents: string[] = [];
    const requested: VideoCardInput[] = [];
    const scanner = new PreloadedShortsScanner(
      (batch) => requested.push(...batch),
      undefined,
      (info) => adBlockedEvents.push(info.videoId)
    );

    try {
      // Loaded /shorts/Z_3pyxx0_Dc with master toggle OFF, then enabled with Hide Ads in Shorts ON:
      // an organic COW reel (no ad markers anywhere) must NEVER be blocked as an ad
      scanner.start('hash-off', false, false);
      scanner.ingestVideoMeta('Z_3pyxx0_Dc', {
        title: 'Organic Book Short',
        channelName: 'Alfie Castley',
      });

      scanner.onRulesOrSettingsUpdated('hash-on', true, true);
      expect(cowReel.hasAttribute('data-ytai-masked')).toBe(false);
      expect(adBlockedEvents).toHaveLength(0);
      expect(requested.some((v) => v.videoId === 'Z_3pyxx0_Dc')).toBe(true);

      // A real ad flagged ONLY by authoritative metadata on a COW reel that already has a stamped
      // own videoId (and no DOM ad badge) must still be blocked, and a later non-ad Polymer sync
      // (which passes no isAd) must not clear it
      const adReel = document.createElement('ytd-reel-video-renderer-cow');
      adReel.setAttribute('data-ytai-reel-vid', 'realAdMeta1');
      adReel.innerHTML = `<h2 class="title">Brand Promo</h2>`;
      document.getElementById('shorts-container')!.appendChild(adReel);
      scanner.ingestVideoMeta('realAdMeta1', { title: 'Brand Promo', isAd: true });
      expect(adReel.getAttribute('data-ytai-masked')).toBe('true');
      scanner.ingestVideoMeta('realAdMeta1', { title: 'Brand Promo', channelName: 'Brand' });
      expect(adReel.getAttribute('data-ytai-masked')).toBe('true');

      // Explicit authoritative isAd: false clears a stale ad block immediately
      scanner.ingestVideoMeta('realAdMeta1', { title: 'Brand Promo', isAd: false });
      expect(adReel.hasAttribute('data-ytai-masked')).toBe(false);

      // Even if a non-COW reel lacked data-ytai-reel-vid during a stale isAd block,
      // an explicit isAd: false metadata update clears the stale ad block immediately
      const fallbackReel = document.createElement('ytd-reel-video-renderer');
      fallbackReel.setAttribute('data-video-id', 'staleAdClr1');
      fallbackReel.innerHTML = `<h2 class="title">Organic Short</h2>`;
      document.getElementById('shorts-container')!.appendChild(fallbackReel);

      scanner.ingestVideoMeta('staleAdClr1', { title: 'Organic Short', isAd: true });
      expect(fallbackReel.getAttribute('data-ytai-masked')).toBe('true');

      scanner.ingestVideoMeta('staleAdClr1', { title: 'Organic Short', isAd: false });
      expect(fallbackReel.hasAttribute('data-ytai-masked')).toBe(false);
    } finally {
      scanner.stop();
      window.history.replaceState({}, '', '/');
    }
  });

  it('never blocks the next scrolled organic Short as an ad after revealing a hidden Sponsored Short (even while #shorts-player carries stale .ad-showing / .ytp-ad-player-overlay or lagging ad URL)', async () => {
    window.history.replaceState({}, '', '/shorts/adLagUrl001');
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <div id="shorts-inner-container">
          <div class="reel-video-in-sequence-new" id="slot-revealed-ad">
            <div id="reel-overlay-container">
              <ytd-reel-video-renderer-cow id="reel-ad-0" is-active>
                <div id="short-video-container">
                  <div id="shorts-player" class="html5-video-player playing-mode">
                    <video class="video-stream html5-main-video"></video>
                    <div class="ytp-ad-player-overlay" hidden><span>Ad · 0:15</span></div>
                  </div>
                </div>
              </ytd-reel-video-renderer-cow>
              <div id="ads-overlay">
                <ytw-ad-badge-view-model><span>Sponsored</span></ytw-ad-badge-view-model>
              </div>
            </div>
          </div>

          <div class="reel-video-in-sequence-new" id="slot-next-organic">
            <div id="reel-overlay-container">
              <ytd-reel-video-renderer-cow id="reel-org-1" data-ytai-reel-vid="orgNext0001">
                <div id="short-video-container"></div>
              </ytd-reel-video-renderer-cow>
              <div id="ads-overlay"></div>
              <yt-shorts-video-title-view-model><h2>Next Organic Short</h2></yt-shorts-video-title-view-model>
              <yt-reel-channel-bar-view-model><a href="/@NextCreator">Next Creator</a></yt-reel-channel-bar-view-model>
            </div>
          </div>

          <div class="reel-video-in-sequence-new" id="slot-next-unhydrated">
            <div id="reel-overlay-container">
              <ytd-reel-video-renderer-cow id="reel-org-2">
                <div id="short-video-container"></div>
              </ytd-reel-video-renderer-cow>
              <div id="ads-overlay" hidden></div>
            </div>
          </div>

          <div class="reel-video-in-sequence-new" id="slot-second-ad">
            <div id="reel-overlay-container">
              <ytd-reel-video-renderer-cow id="reel-ad-3">
                <div id="short-video-container"></div>
              </ytd-reel-video-renderer-cow>
              <div id="ads-overlay" hidden></div>
            </div>
          </div>
        </div>
      </ytd-shorts>
    `;

    const reelAd0 = document.getElementById('reel-ad-0')!;
    const reelOrg1 = document.getElementById('reel-org-1')!;
    const reelOrg2 = document.getElementById('reel-org-2')!;
    const reelAd3 = document.getElementById('reel-ad-3')!;
    const shortsPlayer = document.getElementById('shorts-player')!;
    const playerAdOverlay = shortsPlayer.querySelector<HTMLElement>('.ytp-ad-player-overlay')!;
    const video = shortsPlayer.querySelector<HTMLVideoElement>('video')!;

    let isPaused = false;
    Object.defineProperty(video, 'paused', { get: () => isPaused, configurable: true });
    vi.spyOn(video, 'pause').mockImplementation(() => {
      isPaused = true;
    });
    vi.spyOn(video, 'play').mockImplementation(() => {
      isPaused = false;
      return Promise.resolve();
    });

    const playerControls: Array<'pause' | 'play'> = [];
    const adBlockedEvents: string[] = [];
    const scanner = new PreloadedShortsScanner(
      () => {},
      (action) => playerControls.push(action),
      (info) => adBlockedEvents.push(info.videoId)
    );

    try {
      scanner.ingestVideoMeta('adLagUrl001', { title: 'Lagging Ad', isAd: true });
      scanner.start('hash-reveal-ad-next', true, true);

      // 1. Sponsored Short is initially masked and paused
      expect(reelAd0.getAttribute('data-ytai-masked')).toBe('true');
      expect(isPaused).toBe(true);
      expect(adBlockedEvents).toHaveLength(1);

      // 2. User clicks "Reveal / Continue" on the hidden Sponsored Short:
      //    ad unmasks, resumes playback, and YouTube sets #shorts-player.ad-showing + .ytp-ad-player-overlay
      const revealBtn = reelAd0.querySelector<HTMLButtonElement>('[data-ytai-role="mask-overlay"] button')!;
      revealBtn.click();
      expect(reelAd0.hasAttribute('data-ytai-masked')).toBe(false);
      expect(reelAd0.getAttribute('data-ytai-revealed-blocked')).toBe('true');
      expect(isPaused).toBe(false);

      shortsPlayer.classList.add('ad-showing', 'ad-interrupting');
      playerAdOverlay.removeAttribute('hidden');
      await Promise.resolve();
      expect(reelAd0.hasAttribute('data-ytai-masked')).toBe(false);

      const pausesBeforeScroll = playerControls.filter((c) => c === 'pause').length;

      // 3. User scrolls down to the next organic Short while YouTube reparents #shorts-player
      //    into reelOrg1 BEFORE clearing .ad-showing / .ytp-ad-player-overlay
      reelAd0.removeAttribute('is-active');
      reelOrg1.setAttribute('is-active', '');
      reelOrg1.querySelector('#short-video-container')!.appendChild(shortsPlayer);
      window.dispatchEvent(new Event('scroll'));
      await Promise.resolve();
      scanner.scanNow();

      expect(reelOrg1.hasAttribute('data-ytai-masked')).toBe(false);
      expect(shortsPlayer.classList.contains('ytai-shorts-player-hidden')).toBe(false);
      expect(isPaused).toBe(false);
      expect(playerControls.filter((c) => c === 'pause').length).toBe(pausesBeforeScroll);
      expect(adBlockedEvents).toHaveLength(1);

      // 4. Even scrolling onto an unhydrated organic reel (no own ID / no channel bar yet) while
      //    #shorts-player still retains stale .ad-showing AND URL still lags at /shorts/adLagUrl001
      //    must NOT falsely block it or stamp the lagging ad URL ID onto it
      reelOrg1.removeAttribute('is-active');
      reelOrg2.setAttribute('is-active', '');
      reelOrg2.querySelector('#short-video-container')!.appendChild(shortsPlayer);
      scanner.onShortsUrlChanged();
      await Promise.resolve();
      scanner.scanNow();

      expect(reelOrg2.hasAttribute('data-ytai-masked')).toBe(false);
      expect(reelOrg2.getAttribute('data-ytai-short-id')).toBeNull();
      expect(isPaused).toBe(false);
      expect(adBlockedEvents).toHaveLength(1);

      // 5. Once YouTube clears player ad state on the organic Short (and the current animation
      //    frame completes), a genuinely fresh .ad-showing transition on a subsequent ad reel
      //    (reelAd3) still detects & masks at 0ms
      shortsPlayer.classList.remove('ad-showing', 'ad-interrupting');
      playerAdOverlay.setAttribute('hidden', '');
      await new Promise((resolve) => setTimeout(resolve, 20));

      reelOrg2.removeAttribute('is-active');
      reelAd3.setAttribute('is-active', '');
      reelAd3.querySelector('#short-video-container')!.appendChild(shortsPlayer);
      await Promise.resolve();
      expect(reelAd3.hasAttribute('data-ytai-masked')).toBe(false);

      shortsPlayer.classList.add('ad-showing');
      await Promise.resolve();
      expect(reelAd3.getAttribute('data-ytai-masked')).toBe('true');
      expect(isPaused).toBe(true);
      expect(adBlockedEvents).toHaveLength(2);
    } finally {
      scanner.stop();
      window.history.replaceState({}, '', '/');
    }
  });

  it('never blocks subsequent organic Shorts on a single recycled COW reel when #ads-overlay or data-ytai-reel-ad lingers, while still blocking real ads', async () => {
    window.history.replaceState({}, '', '/shorts/V468qeEbXG0');
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <div id="shorts-inner-container">
          <div class="reel-video-in-sequence-new" id="single-cow-slot">
            <div id="reel-overlay-container">
              <ytd-reel-video-renderer-cow id="single-cow-reel" data-ytai-reel-vid="V468qeEbXG0" data-ytai-reel-ad="true">
                <div id="short-video-container">
                  <div id="shorts-player" class="html5-video-player playing-mode">
                    <video class="video-stream html5-main-video"></video>
                  </div>
                </div>
              </ytd-reel-video-renderer-cow>
              <div id="ads-overlay">
                <ytw-ad-badge-view-model><span>Sponsored</span></ytw-ad-badge-view-model>
              </div>
              <div id="metapanel">
                <div class="ytReelChannelBarViewModelChannelName"><a>@Gaspedaal</a></div>
              </div>
            </div>
          </div>
        </div>
      </ytd-shorts>
    `;

    const reel = document.getElementById('single-cow-reel')!;
    const adsOverlay = document.querySelector<HTMLElement>('#single-cow-slot #ads-overlay')!;
    const chanAnchor = document.querySelector<HTMLAnchorElement>('.ytReelChannelBarViewModelChannelName a')!;
    const video = document.querySelector<HTMLVideoElement>('#shorts-player video')!;

    let isPaused = false;
    Object.defineProperty(video, 'paused', { get: () => isPaused, configurable: true });
    vi.spyOn(video, 'pause').mockImplementation(() => {
      isPaused = true;
    });
    vi.spyOn(video, 'play').mockImplementation(() => {
      isPaused = false;
      return Promise.resolve();
    });

    const requested: VideoCardInput[] = [];
    const adBlockedEvents: string[] = [];
    const scanner = new PreloadedShortsScanner(
      (batch) => requested.push(...batch),
      () => {},
      (info) => adBlockedEvents.push(info.videoId)
    );

    try {
      // Real ad #1 arrives with indeterminate isAd (bare /youtubei/v1/player metadata)
      scanner.ingestVideoMeta('V468qeEbXG0', {
        title: '03_AUTO_VAN_JE_OUDERS_v2.mp4',
        channelName: 'Gaspedaal',
      });
      scanner.start('hash-single-cow-recycle', true, true);
      // Preloaded organic Shorts sequence (matching YouTube's reel_watch_sequence feed)
      scanner.ingestSequenceShorts([
        { videoId: 'ywxu_N0Uc2M', title: 'PC build Short', channelName: 'mryeester in Italiano' },
        { videoId: '2AQr7Buz6HM', title: 'How to avoid paying the $5 toll', channelName: 'DoubleJump2K' },
        { videoId: '1xpxlQxwUT0', title: 'That AI Citation Looks Real', channelName: 'Odd Reason' },
      ]);

      // 1. Real ad #1 is masked & paused immediately at 0ms
      expect(reel.getAttribute('data-ytai-masked')).toBe('true');
      expect(isPaused).toBe(true);
      expect(adBlockedEvents).toEqual(['V468qeEbXG0']);

      // 2. Scroll to organic Short #1 on the SAME recycled COW reel while sibling #ads-overlay
      //    still lingers for ~490ms (`cow_sibling_selector` lag)
      window.history.replaceState({}, '', '/shorts/ywxu_N0Uc2M');
      reel.removeAttribute('data-ytai-reel-ad');
      reel.setAttribute('data-ytai-reel-vid', 'ywxu_N0Uc2M');
      chanAnchor.textContent = '@mryeester';
      await Promise.resolve();
      scanner.scanNow();

      expect(reel.hasAttribute('data-ytai-masked')).toBe(false);
      expect(isPaused).toBe(false);
      expect(adBlockedEvents).toEqual(['V468qeEbXG0']);

      // 3. Scroll to organic Short #2 after #ads-overlay empties, while stale data-ytai-reel-ad="true"
      //    lingers on the recycled COW reel (`polymer_attr` lag)
      adsOverlay.innerHTML = '';
      window.history.replaceState({}, '', '/shorts/2AQr7Buz6HM');
      reel.setAttribute('data-ytai-reel-vid', '2AQr7Buz6HM');
      reel.setAttribute('data-ytai-reel-ad', 'true');
      chanAnchor.textContent = '@DoubleJump2K';
      await Promise.resolve();
      scanner.scanNow();

      expect(reel.hasAttribute('data-ytai-masked')).toBe(false);
      expect(isPaused).toBe(false);
      expect(adBlockedEvents).toEqual(['V468qeEbXG0']);
      expect(requested.some((v) => v.videoId === '2AQr7Buz6HM')).toBe(true);

      // 4. Unlisted organic Short (not yet in sequenceByVideoId) transiently gets masked from
      //    stale data-ytai-reel-ad="true" + lingering #ads-overlay, then reel_item_watch arrives
      //    with explicit isAd: false -> MUST unmask immediately, strip data-ytai-reel-ad,
      //    resume playback, and NEVER re-mask on subsequent scanNow() while #ads-overlay lingers!
      adsOverlay.innerHTML = '<ytw-ad-badge-view-model><span>Sponsored</span></ytw-ad-badge-view-model>';
      window.history.replaceState({}, '', '/shorts/orgLateMet1');
      reel.setAttribute('data-ytai-reel-vid', 'orgLateMet1');
      reel.setAttribute('data-ytai-reel-ad', 'true');
      await new Promise((resolve) => setTimeout(resolve, 20));
      scanner.scanNow();
      expect(reel.getAttribute('data-ytai-masked')).toBe('true');

      scanner.ingestVideoMeta('orgLateMet1', {
        title: 'Late Metadata Organic Short',
        channelName: 'Late Creator',
        isAd: false,
      });
      await Promise.resolve();
      scanner.scanNow();
      expect(reel.hasAttribute('data-ytai-masked')).toBe(false);
      expect(reel.hasAttribute('data-ytai-reel-ad')).toBe(false);
      expect(isPaused).toBe(false);

      // 5. Unlisted organic Short transiently masked, then confirmed via ingestSequenceShorts ->
      //    unmasks immediately at 0ms even while #ads-overlay still lingers!
      window.history.replaceState({}, '', '/shorts/orgLateSeq1');
      reel.setAttribute('data-ytai-reel-vid', 'orgLateSeq1');
      reel.setAttribute('data-ytai-reel-ad', 'true');
      await new Promise((resolve) => setTimeout(resolve, 20));
      scanner.scanNow();
      expect(reel.getAttribute('data-ytai-masked')).toBe('true');

      scanner.ingestSequenceShorts([
        { videoId: 'orgLateSeq1', title: 'Late Sequence Short', channelName: 'Seq Creator' },
      ]);
      await Promise.resolve();
      scanner.scanNow();
      expect(reel.hasAttribute('data-ytai-masked')).toBe(false);
      expect(reel.hasAttribute('data-ytai-reel-ad')).toBe(false);
      expect(isPaused).toBe(false);

      // 6. Scroll to a SECOND real ad (Snickers Nederland: not in sequenceByVideoId, bare
      //    /youtubei/v1/player metadata with indeterminate isAd) on the SAME recycled COW reel ->
      //    MUST still be masked & paused immediately at 0ms!
      scanner.ingestVideoMeta('UHyEeqHm5n0', {
        title: 'snickers eu football 1224 going to the gym',
        channelName: 'Snickers Nederland',
      });
      window.history.replaceState({}, '', '/shorts/UHyEeqHm5n0');
      reel.setAttribute('data-ytai-reel-vid', 'UHyEeqHm5n0');
      reel.setAttribute('data-ytai-reel-ad', 'true');
      adsOverlay.innerHTML = '<ytw-ad-badge-view-model><span>Sponsored</span></ytw-ad-badge-view-model>';
      await new Promise((resolve) => setTimeout(resolve, 20));
      scanner.scanNow();

      expect(reel.getAttribute('data-ytai-masked')).toBe('true');
      expect(isPaused).toBe(true);
      expect(adBlockedEvents).toContain('UHyEeqHm5n0');
    } finally {
      scanner.stop();
      window.history.replaceState({}, '', '/');
    }
  });

  it('recognizes camelCase organic channel bars, ignores CSS-invisible #ads-overlay on unmasked reels, and guards mid-scroll play() while #shorts-player sits in a masked reel', () => {
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <div id="shorts-inner-container">
          <div class="reel-video-in-sequence-new" id="slot-css-hidden">
            <div id="reel-overlay-container">
              <ytd-reel-video-renderer-cow id="reel-css-hidden" data-ytai-reel-vid="orgCssHid01"></ytd-reel-video-renderer-cow>
              <div id="ads-overlay" style="visibility: hidden;">
                <ytw-ad-badge-view-model><span>Sponsored</span></ytw-ad-badge-view-model>
              </div>
              <div id="metapanel">
                <div class="ytReelChannelBarViewModelChannelName"><span>@CamelCaseCreator</span></div>
              </div>
            </div>
          </div>

          <div class="reel-video-in-sequence-new" id="slot-opacity-zero">
            <div id="reel-overlay-container">
              <ytd-reel-video-renderer-cow id="reel-opacity-zero" data-ytai-reel-vid="orgOpacZer1"></ytd-reel-video-renderer-cow>
              <div id="ads-overlay" style="opacity: 0;">
                <ytw-ad-badge-view-model><span>Sponsored</span></ytw-ad-badge-view-model>
              </div>
              <div id="ads-overlay-fake-chan">
                <reel-channel-bar-view-model><a>Sponsored</a></reel-channel-bar-view-model>
              </div>
            </div>
          </div>

          <div class="reel-video-in-sequence-new" id="slot-masked-cow">
            <div id="reel-overlay-container">
              <ytd-reel-video-renderer-cow id="reel-masked-cow" data-ytai-masked="true"></ytd-reel-video-renderer-cow>
              <div id="ads-overlay" style="visibility: hidden; opacity: 0;">
                <ytw-ad-badge-view-model><span>Sponsored</span></ytw-ad-badge-view-model>
              </div>
            </div>
          </div>
        </div>
      </ytd-shorts>
    `;

    const reelCssHidden = document.getElementById('reel-css-hidden')!;
    const reelOpacityZero = document.getElementById('reel-opacity-zero')!;
    const reelMaskedCow = document.getElementById('reel-masked-cow')!;

    // CamelCase channel bar recognized outside #ads-overlay; "Sponsored" text rejected
    expect(hasVisibleOrganicShortsChannel(reelCssHidden)).toBe(true);
    expect(hasVisibleOrganicShortsChannel(reelOpacityZero)).toBe(false);

    // Unmasked COW reels with visibility:hidden or opacity:0 #ads-overlay are NOT flagged as ads
    expect(detectShortsAdReason(reelCssHidden)).toBeNull();
    expect(detectShortsAdReason(reelOpacityZero)).toBeNull();

    // Masked COW ad reel STILL detects sibling #ads-overlay even when Picalu's stylesheet sets
    // visibility:hidden + opacity:0 on #ads-overlay while masked
    expect(detectShortsAdReason(reelMaskedCow)).toBe('cow_sibling_selector');

    // Mid-scroll playback handoff: scrolling active reel onto an unblocked reel while #shorts-player
    // is still physically inside the outgoing masked ad reel must NOT call play() on the ad's player
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <div id="shorts-inner-container">
          <div class="reel-video-in-sequence-new" id="slot-outgoing-ad">
            <div id="reel-overlay-container">
              <ytd-reel-video-renderer-cow id="outgoing-ad-reel" is-active data-ytai-reel-vid="adOutHando1">
                <div id="short-video-container">
                  <div id="shorts-player" class="html5-video-player playing-mode">
                    <video class="video-stream html5-main-video"></video>
                  </div>
                </div>
              </ytd-reel-video-renderer-cow>
              <div id="ads-overlay">
                <ytw-ad-badge-view-model><span>Sponsored</span></ytw-ad-badge-view-model>
              </div>
            </div>
          </div>
          <div class="reel-video-in-sequence-new" id="slot-incoming-org">
            <div id="reel-overlay-container">
              <ytd-reel-video-renderer-cow id="incoming-org-reel" data-ytai-reel-vid="orgInHand01">
                <div id="short-video-container"></div>
              </ytd-reel-video-renderer-cow>
              <div id="ads-overlay"></div>
              <div class="ytReelChannelBarViewModelChannelName"><a>@IncomingCreator</a></div>
            </div>
          </div>
        </div>
      </ytd-shorts>
    `;

    const outgoingAd = document.getElementById('outgoing-ad-reel')!;
    const incomingOrg = document.getElementById('incoming-org-reel')!;
    const video = document.querySelector<HTMLVideoElement>('#shorts-player video')!;
    let isPaused = false;
    Object.defineProperty(video, 'paused', { get: () => isPaused, configurable: true });
    vi.spyOn(video, 'pause').mockImplementation(() => {
      isPaused = true;
    });
    const playSpy = vi.spyOn(video, 'play').mockImplementation(() => {
      isPaused = false;
      return Promise.resolve();
    });
    const playerControls: Array<'pause' | 'play'> = [];
    const scanner = new PreloadedShortsScanner(
      () => {},
      (action) => playerControls.push(action)
    );
    try {
      scanner.start('hash-handoff-guard', true, true);
      expect(outgoingAd.getAttribute('data-ytai-masked')).toBe('true');
      expect(isPaused).toBe(true);

      // Active attribute moves to incomingOrg BEFORE YouTube reparents #shorts-player out of outgoingAd
      outgoingAd.removeAttribute('is-active');
      incomingOrg.setAttribute('is-active', '');
      scanner.scanNow();

      expect(playSpy).not.toHaveBeenCalled();
      expect(playerControls.filter((c) => c === 'play')).toHaveLength(0);

      // Stale prevIdOnReel (`meta.isAd = true`) must NOT keep masking a recycled reel once it loses
      // its ad markers and displays a visible camelCase organic channel bar (even before liveOwn hydrates)
      scanner.ingestVideoMeta('adOutHando1', { title: 'Prev Ad', isAd: true });
      outgoingAd.removeAttribute('data-ytai-reel-vid');
      outgoingAd.closest('#reel-overlay-container')!.querySelector('#ads-overlay')!.innerHTML = '';
      const organicBar = document.createElement('div');
      organicBar.className = 'ytReelChannelBarViewModelChannelName';
      organicBar.innerHTML = '<a>@FreshOrganicCreator</a>';
      outgoingAd.closest('#reel-overlay-container')!.appendChild(organicBar);
      scanner.scanNow();
      expect(outgoingAd.hasAttribute('data-ytai-masked')).toBe(false);
    } finally {
      scanner.stop();
    }
  });

  it('hides, mutes, pauses, reveals, and live-toggles Shorts ads (including ads without 11-char IDs) under Hide Ads in Shorts', () => {
    window.history.pushState({}, '', '/shorts/orgInit0001');
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <div id="shorts-player">
          <video class="video-stream html5-main-video"></video>
        </div>
        <ytd-reel-video-renderer id="0" is-active data-ytai-reel-vid="orgInit0001">
          <h2 class="title">Organic First Short</h2>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="1">
          <div id="metapanel">
            <ad-avatar-lockup-view-model>
              <span>Brunello Cucinelli</span>
              <span class="subtitle">Sponsorizzato</span>
            </ad-avatar-lockup-view-model>
          </div>
          <h2 class="title">Un viaggio incantato</h2>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="2" data-ytai-reel-vid="orgNext0002">
          <h2 class="title">Organic Next Short</h2>
        </ytd-reel-video-renderer>
      </ytd-shorts>
    `;

    const reel0 = document.getElementById('0')!;
    const reel1 = document.getElementById('1')!;
    const reel2 = document.getElementById('2')!;
    const sharedVideo = document.querySelector<HTMLVideoElement>('#shorts-player video')!;
    let isPaused = false;
    Object.defineProperty(sharedVideo, 'paused', {
      get: () => isPaused,
      configurable: true,
    });
    const pauseSpy = vi.spyOn(sharedVideo, 'pause').mockImplementation(() => {
      isPaused = true;
    });
    const playSpy = vi.spyOn(sharedVideo, 'play').mockImplementation(() => {
      isPaused = false;
      return Promise.resolve();
    });

    const requested: VideoCardInput[] = [];
    const playerActions: Array<'pause' | 'play'> = [];
    const reportedAds: Array<{ videoId: string; title: string; channelName: string }> = [];

    const scanner = new PreloadedShortsScanner(
      (batch) => requested.push(...batch),
      (action) => playerActions.push(action),
      (info) => reportedAds.push(info)
    );

    // 1. Toggle OFF by default: ad is NOT masked and NEVER sent to AI evaluator
    scanner.start('hash-ads', true, false);
    expect(reel1.getAttribute('data-ytai-masked')).toBeNull();
    expect(requested.map((v) => v.videoId)).toEqual(['orgInit0001', 'orgNext0002']);
    expect(reportedAds).toHaveLength(0);

    // 2. Toggle ON live: preloaded Shorts Ad (with NO 11-char ID!) is masked immediately & reported once
    scanner.onRulesOrSettingsUpdated('hash-ads', true, true);
    expect(reel1.getAttribute('data-ytai-masked')).toBe('true');
    expect(reel1.getAttribute('data-ytai-short-id')).toBeNull(); // never stole orgInit0001 from URL!
    const adOverlay = reel1.querySelector<HTMLElement>('[data-ytai-role="mask-overlay"]')!;
    expect(adOverlay).toBeTruthy();
    expect(adOverlay.textContent).toContain('Blocked by rule: Hide Sponsored Videos');
    expect(adOverlay.textContent).toContain('Sponsored Video / Short');
    expect(adOverlay.textContent).toContain('Brunello Cucinelli');
    expect(reportedAds).toHaveLength(1);
    expect(reportedAds[0].channelName).toBe('Brunello Cucinelli');

    // 3. Scroll onto the hidden Ad: audio muted & video paused immediately!
    reel0.removeAttribute('is-active');
    reel1.setAttribute('is-active', '');
    scanner.onShortsUrlChanged();
    expect(sharedVideo.muted).toBe(true);
    expect(pauseSpy).toHaveBeenCalled();
    expect(playerActions.at(-1)).toBe('pause');

    // 4. Scroll past the hidden Ad onto the next organic Short: immediately unlocks & resumes playback!
    reel1.removeAttribute('is-active');
    reel2.setAttribute('is-active', '');
    window.history.pushState({}, '', '/shorts/orgNext0002');
    scanner.onShortsUrlChanged();
    expect(sharedVideo.muted).toBe(false);
    expect(playSpy).toHaveBeenCalled();
    expect(playerActions.at(-1)).toBe('play');
    expect(reel2.getAttribute('data-ytai-masked')).toBeNull();

    // 5. Scroll back to the Ad and click Reveal / Continue -> unmasks, resumes, and stays revealed on re-scroll!
    reel2.removeAttribute('is-active');
    reel1.setAttribute('is-active', '');
    scanner.onShortsUrlChanged();
    expect(sharedVideo.muted).toBe(true);
    const revealBtn = reel1.querySelector<HTMLButtonElement>('[data-ytai-role="mask-overlay"] button')!;
    revealBtn.click();
    expect(reel1.getAttribute('data-ytai-masked')).toBeNull();
    expect(sharedVideo.muted).toBe(false);
    expect(playerActions.at(-1)).toBe('play');

    // Re-scrolling away and back must keep this revealed ad unmasked
    reel1.removeAttribute('is-active');
    reel2.setAttribute('is-active', '');
    scanner.scanNow();
    reel2.removeAttribute('is-active');
    reel1.setAttribute('is-active', '');
    scanner.scanNow();
    expect(reel1.getAttribute('data-ytai-masked')).toBeNull();

    // 6. Add another ad reel & toggle OFF live -> immediately unmasks the ad!
    const reel3 = document.createElement('ytd-reel-video-renderer');
    reel3.id = '3';
    reel3.setAttribute('is-ad', '');
    reel3.innerHTML = `<h2 class="title">Second Ad</h2>`;
    document.getElementById('shorts-container')!.appendChild(reel3);
    scanner.scanNow();
    expect(reel3.getAttribute('data-ytai-masked')).toBe('true');

    scanner.onRulesOrSettingsUpdated('hash-ads', true, false);
    expect(reel3.getAttribute('data-ytai-masked')).toBeNull();

    scanner.stop();
    window.history.pushState({}, '', '/');
  });

  it('immediately strips the Hide Ads in Shorts mask when an ad reel DOM node is recycled into an organic Short', () => {
    window.history.pushState({}, '', '/shorts/recInit0001');
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <ytd-reel-video-renderer id="0" is-active data-ytai-reel-vid="recInit0001">
          <h2 class="title">Initial Short</h2>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="1" is-ad>
          <yt-ad-badge-view-model>Sponsored</yt-ad-badge-view-model>
          <h2 class="title">Promo Ad</h2>
        </ytd-reel-video-renderer>
      </ytd-shorts>
    `;

    const reel1 = document.getElementById('1')!;
    const requested: VideoCardInput[] = [];
    const scanner = new PreloadedShortsScanner((batch) => requested.push(...batch));
    scanner.start('hash-rec-ad', true, true);
    expect(reel1.getAttribute('data-ytai-masked')).toBe('true');
    expect(requested.map((v) => v.videoId)).toEqual(['recInit0001']);
    requested.length = 0;

    // YouTube recycles reel1 from an Ad into an organic Short
    reel1.removeAttribute('is-ad');
    reel1.setAttribute('data-ytai-reel-vid', 'recOrg00002');
    reel1.innerHTML = `<h2 class="title">Fresh Organic Short</h2>`;
    scanner.scanNow();

    expect(reel1.getAttribute('data-ytai-masked')).toBeNull();
    expect(requested.map((v) => v.videoId)).toEqual(['recOrg00002']);

    scanner.stop();
    window.history.pushState({}, '', '/');
  });
});

describe('Watch Page Pause + Blur + Continue Dismissal', () => {
  beforeEach(() => {
    window.history.pushState({}, '', '/watch?v=watch123456');
    document.body.innerHTML = `
      <div id="movie_player">
        <video class="html5-main-video"></video>
      </div>
      <ytd-watch-metadata>
        <h1><yt-formatted-string>Test Watch Video</yt-formatted-string></h1>
      </ytd-watch-metadata>
    `;
  });

  it('pauses, blurs, and dismisses the triggered rule for the rest of the video on Continue', () => {
    const videoEl = document.querySelector<HTMLVideoElement>('video')!;
    Object.defineProperty(videoEl, 'paused', { value: false, configurable: true });
    const pauseSpy = vi.spyOn(videoEl, 'pause').mockImplementation(() => {});
    const playSpy = vi.spyOn(videoEl, 'play').mockResolvedValue(undefined);
    const recordPause = vi.fn();

    const monitor = new WatchPageMonitor({
      onWatchContext: vi.fn(),
      onEvaluateMetadata: vi.fn(),
      onCaptionTracks: vi.fn(),
      onCaptionPayload: vi.fn(),
      onCaptionCues: vi.fn(),
      onRecheckCaptions: vi.fn(),
      onLiveCaptionText: vi.fn(),
      onSampleFrame: vi.fn(),
      onRecordWatchPause: recordPause,
    });

    monitor.start({ ...DEFAULT_SETTINGS, watchSampleFps: 0.5 }, 'hash-1');

    const match = {
      ruleId: 'rule-spoiler',
      ruleName: 'Spoilers',
      ruleType: 'filter' as const,
      score: 0.94,
      modality: 'caption' as const,
      matchedExcerpt: 'ending explained',
    };

    monitor.onFrameMatchResult('watch123456', match);

    const player = document.getElementById('movie_player')!;
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(player.classList.contains('ytai-player-blurred')).toBe(true);
    expect(player.querySelector('.ytai-watch-overlay')).not.toBeNull();
    expect(recordPause).toHaveBeenCalledTimes(1);

    // Click Continue -> resumes playback and dismisses 'rule-spoiler' for the rest of this video
    const continueBtn = player.querySelector<HTMLButtonElement>('.ytai-watch-overlay button')!;
    continueBtn.click();

    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(player.classList.contains('ytai-player-blurred')).toBe(false);
    expect(player.querySelector('.ytai-watch-overlay')).toBeNull();

    // Same rule firing again on next frame must NOT pause again
    monitor.onFrameMatchResult('watch123456', match);
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(player.querySelector('.ytai-watch-overlay')).toBeNull();

    // A DIFFERENT rule still triggers normally
    monitor.onFrameMatchResult('watch123456', {
      ...match,
      ruleId: 'rule-other',
      ruleName: 'Other Rule',
    });
    expect(pauseSpy).toHaveBeenCalledTimes(2);
    expect(player.querySelector('.ytai-watch-overlay')).not.toBeNull();

    monitor.stop();
  });

  it('re-checks captions and observes live CC subtitles when a Watch filter is added mid-video', () => {
    const videoEl = document.querySelector<HTMLVideoElement>('video')!;
    Object.defineProperty(videoEl, 'paused', { value: false, configurable: true });
    Object.defineProperty(videoEl, 'currentTime', { value: 42.0, configurable: true });
    const pauseSpy = vi.spyOn(videoEl, 'pause').mockImplementation(() => {});
    const onRecheckCaptions = vi.fn();
    const onLiveCaptionText = vi.fn();

    const monitor = new WatchPageMonitor({
      onWatchContext: vi.fn(),
      onEvaluateMetadata: vi.fn(),
      onCaptionTracks: vi.fn(),
      onCaptionPayload: vi.fn(),
      onCaptionCues: vi.fn(),
      onRecheckCaptions,
      onLiveCaptionText,
      onSampleFrame: vi.fn(),
      onRecordWatchPause: vi.fn(),
    });

    monitor.start({ ...DEFAULT_SETTINGS, watchSampleFps: 0.5 }, 'hash-empty');
    expect(onRecheckCaptions).toHaveBeenCalledWith('watch123456');

    // Simulate adding an "AI" filter while already watching the video
    const player = document.getElementById('movie_player')!;
    const ccSpan = document.createElement('span');
    ccSpan.className = 'ytp-caption-segment';
    ccSpan.textContent = "Oggi parliamo dell'AI generativa";
    player.appendChild(ccSpan);

    monitor.onRulesOrSettingsUpdated({ ...DEFAULT_SETTINGS }, 'hash-with-ai');
    expect(onRecheckCaptions).toHaveBeenCalledTimes(2);
    expect(onLiveCaptionText).toHaveBeenCalledWith(
      'watch123456',
      "Oggi parliamo dell'AI generativa",
      42.0
    );

    // Caption match arrives for current playback timestamp -> pauses immediately!
    monitor.onCaptionMatchesReceived('watch123456', [
      {
        startSec: 40,
        endSec: 45,
        match: {
          ruleId: 'rule-ai',
          ruleName: 'AI',
          ruleType: 'filter',
          score: 0.98,
          modality: 'caption',
          matchedExcerpt: 'AI',
        },
      },
    ]);
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(player.classList.contains('ytai-player-blurred')).toBe(true);

    monitor.stop();
  });

  it('pauses Watch immediately on full-transcript caption matches regardless of currentTime and upgrades weaker live-CC overlays', () => {
    const videoEl = document.querySelector<HTMLVideoElement>('video')!;
    Object.defineProperty(videoEl, 'currentTime', { value: 0, configurable: true, writable: true });
    let paused = false;
    Object.defineProperty(videoEl, 'paused', {
      get: () => paused,
      configurable: true,
    });
    const pauseSpy = vi.spyOn(videoEl, 'pause').mockImplementation(() => {
      paused = true;
    });
    const playSpy = vi.spyOn(videoEl, 'play').mockImplementation(async () => {
      paused = false;
    });
    const onRecordWatchPause = vi.fn();

    const monitor = new WatchPageMonitor({
      onWatchContext: vi.fn(),
      onEvaluateMetadata: vi.fn(),
      onCaptionTracks: vi.fn(),
      onCaptionPayload: vi.fn(),
      onCaptionCues: vi.fn(),
      onRecheckCaptions: vi.fn(),
      onLiveCaptionText: vi.fn(),
      onSampleFrame: vi.fn(),
      onRecordWatchPause,
    });

    const aiCaptionRule = createNewRule({
      id: 'rule-ai-cap',
      name: 'AI',
      type: 'filter',
      keywords: ['ai'],
      threshold: 0.35,
      surfaces: { feed: false, sidebar: false, shorts: false, watch: true },
      modalities: { text: false, category: false, description: false, visual: false, captions: true },
    });

    monitor.start({ ...DEFAULT_SETTINGS }, 'hash-ai-cap', [aiCaptionRule]);

    // Simulate a weaker live-CC match arriving first while at t = 0
    monitor.onFrameMatchResult(
      'watch123456',
      {
        ruleId: 'rule-ai-cap',
        ruleName: 'AI',
        ruleType: 'filter',
        score: 0.52,
        modality: 'caption',
        matchSource: 'caption',
        matchedExcerpt: 'ai ("artificial intelligence")',
      },
      { source: 'live_caption' }
    );
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(onRecordWatchPause).toHaveBeenCalledTimes(1);
    const player = document.getElementById('movie_player')!;
    expect(player.querySelector('.ytai-watch-overlay')?.textContent).toContain('52%');

    // Full-transcript caption matches arrive (weak 55% at t=5s and exact 98% at t=185s):
    // pauses immediately at t=0 and upgrades the overlay to the highest-scoring 98% match without double-counting pause
    monitor.onCaptionMatchesReceived('watch123456', [
      {
        startSec: 5,
        endSec: 13,
        match: {
          ruleId: 'rule-ai-cap',
          ruleName: 'AI',
          ruleType: 'filter',
          score: 0.55,
          modality: 'caption',
          matchSource: 'caption',
          matchedExcerpt: 'ai ("tech talk")',
        },
      },
      {
        startSec: 185,
        endSec: 193,
        match: {
          ruleId: 'rule-ai-cap',
          ruleName: 'AI',
          ruleType: 'filter',
          score: 0.98,
          modality: 'caption',
          matchSource: 'caption',
          matchedExcerpt: 'ai ("using AI tools")',
          matchDetail: '@ 3:05',
        },
      },
    ]);
    expect(onRecordWatchPause).toHaveBeenCalledTimes(1);
    expect(player.querySelector('.ytai-watch-overlay')?.textContent).toContain('98%');

    // Dismissing until reload resumes playback and stays dismissed on timeupdate
    const continueBtn = player.querySelector<HTMLButtonElement>('.ytai-watch-overlay button')!;
    continueBtn.click();
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(player.querySelector('.ytai-watch-overlay')).toBeNull();
    videoEl.dispatchEvent(new Event('timeupdate'));
    expect(player.querySelector('.ytai-watch-overlay')).toBeNull();

    monitor.stop();
  });

  it('forwards Watch page video description and tags from MAIN world metadata into evaluation', () => {
    const onEvaluateMetadata = vi.fn();
    const monitor = new WatchPageMonitor({
      onWatchContext: vi.fn(),
      onEvaluateMetadata,
      onCaptionTracks: vi.fn(),
      onCaptionPayload: vi.fn(),
      onCaptionCues: vi.fn(),
      onRecheckCaptions: vi.fn(),
      onLiveCaptionText: vi.fn(),
      onSampleFrame: vi.fn(),
      onRecordWatchPause: vi.fn(),
    });

    monitor.start({ ...DEFAULT_SETTINGS }, 'hash-meta');
    onEvaluateMetadata.mockClear();

    monitor.ingestVideoMeta('watch123456', {
      title: 'Test Watch Video',
      channelName: 'Creator',
      description: 'Full breakdown of the secret ending #spoilers',
      tags: ['ending explained', 'spoiler'],
    });

    expect(onEvaluateMetadata).toHaveBeenCalledTimes(1);
    const evaluated = onEvaluateMetadata.mock.calls[0][0] as VideoCardInput;
    expect(evaluated.description).toBe('Full breakdown of the secret ending #spoilers');
    expect(evaluated.tags).toEqual(['ending explained', 'spoiler']);

    monitor.stop();
  });

  it('gates Watch metadata, captions, and frame sampling by active Watch filter rules and avoids duplicate DOM re-evals', () => {
    const onEvaluateMetadata = vi.fn();
    const onRecheckCaptions = vi.fn();
    const onSampleFrame = vi.fn();

    const monitor = new WatchPageMonitor({
      onWatchContext: vi.fn(),
      onEvaluateMetadata,
      onCaptionTracks: vi.fn(),
      onCaptionPayload: vi.fn(),
      onCaptionCues: vi.fn(),
      onRecheckCaptions,
      onLiveCaptionText: vi.fn(),
      onSampleFrame,
      onRecordWatchPause: vi.fn(),
    });

    // Highlighter-only or non-Watch rules must do zero Watch metadata/caption/frame work
    const feedOnlyAndHighlighter: Rule[] = [
      createNewRule({
        name: 'Feed Highlight',
        type: 'highlighter',
        keywords: ['science'],
        surfaces: { feed: true, sidebar: true, shorts: false, watch: true },
      }),
      createNewRule({
        name: 'Feed Hide',
        type: 'filter',
        keywords: ['spoilers'],
        surfaces: { feed: true, sidebar: true, shorts: true, watch: false },
      }),
    ];

    monitor.start({ ...DEFAULT_SETTINGS, aiEnabled: true }, 'hash-no-watch', feedOnlyAndHighlighter);
    expect(onEvaluateMetadata).not.toHaveBeenCalled();
    expect(onRecheckCaptions).not.toHaveBeenCalled();
    expect(onSampleFrame).not.toHaveBeenCalled();

    // Switching to a Watch text-only filter evaluates metadata once and ignores unchanged refresh()
    const watchTextOnly: Rule[] = [
      createNewRule({
        name: 'Spoilers Text',
        type: 'filter',
        keywords: ['spoilers'],
        surfaces: { feed: true, sidebar: true, shorts: true, watch: true },
        modalities: { text: true, category: true, description: true, visual: false, captions: false },
      }),
    ];
    monitor.onRulesOrSettingsUpdated({ ...DEFAULT_SETTINGS, aiEnabled: true }, 'hash-text-only', watchTextOnly);
    expect(onEvaluateMetadata).toHaveBeenCalledTimes(1);
    expect(onRecheckCaptions).not.toHaveBeenCalled();
    expect(onSampleFrame).not.toHaveBeenCalled();

    monitor.refresh();
    expect(onEvaluateMetadata).toHaveBeenCalledTimes(1);

    // Clear DOM title temporarily -> bindVideoAndMetadata via playing/canplay must not churn metadata
    document.querySelector('h1')!.textContent = '';
    document.title = '';
    const videoEl = document.querySelector<HTMLVideoElement>('video')!;
    videoEl.dispatchEvent(new Event('canplay'));
    expect(onEvaluateMetadata).toHaveBeenCalledTimes(1);

    monitor.stop();
  });

  it('suppresses redundant live CC inference after full captions arrive and throttles tiny rolling prefixes', () => {
    const onLiveCaptionText = vi.fn();
    const monitor = new WatchPageMonitor({
      onWatchContext: vi.fn(),
      onEvaluateMetadata: vi.fn(),
      onCaptionTracks: vi.fn(),
      onCaptionPayload: vi.fn(),
      onCaptionCues: vi.fn(),
      onRecheckCaptions: vi.fn(),
      onLiveCaptionText,
      onSampleFrame: vi.fn(),
      onRecordWatchPause: vi.fn(),
    });

    const captionRule: Rule[] = [
      createNewRule({
        name: 'Spoilers',
        type: 'filter',
        keywords: ['spoiler'],
        surfaces: { feed: false, sidebar: false, shorts: false, watch: true },
        modalities: { text: false, category: false, description: false, visual: false, captions: true },
      }),
    ];

    const player = document.getElementById('movie_player')!;
    const ccSpan = document.createElement('span');
    ccSpan.className = 'ytp-caption-segment';
    ccSpan.textContent = 'First full sentence about this topic';
    player.appendChild(ccSpan);

    monitor.start({ ...DEFAULT_SETTINGS }, 'hash-cap', captionRule);
    expect(onLiveCaptionText).toHaveBeenCalledTimes(1);

    // Tiny rolling suffix (<12 chars) right after the previous emit is throttled
    ccSpan.textContent = 'First full sentence about this topic now';
    monitor.emitVisibleLiveCaption();
    expect(onLiveCaptionText).toHaveBeenCalledTimes(1);

    // Once full video captions are received on non-live videos, live CC inference is suppressed
    monitor.onCaptionMatchesReceived('watch123456', []);
    ccSpan.textContent = 'Completely different next sentence spoken later';
    monitor.emitVisibleLiveCaption();
    expect(onLiveCaptionText).toHaveBeenCalledTimes(1);

    monitor.stop();
  });

  it('skips identical static frames via luma diff, enforces in-flight backpressure, and pauses on noVisualVectors', () => {
    const videoEl = document.querySelector<HTMLVideoElement>('video')!;
    Object.defineProperty(videoEl, 'paused', { value: false, configurable: true });
    Object.defineProperty(videoEl, 'ended', { value: false, configurable: true });
    Object.defineProperty(videoEl, 'readyState', { value: 4, configurable: true });
    Object.defineProperty(videoEl, 'videoWidth', { value: 1280, configurable: true });
    Object.defineProperty(videoEl, 'videoHeight', { value: 720, configurable: true });
    Object.defineProperty(videoEl, 'currentTime', { value: 1.0, configurable: true, writable: true });

    let frameByte = 120;
    const rgba = new Uint8ClampedArray(16 * 9 * 4);
    const fillRgba = (val: number) => {
      for (let i = 0; i < rgba.length; i += 4) {
        rgba[i] = val;
        rgba[i + 1] = val;
        rgba[i + 2] = val;
        rgba[i + 3] = 255;
      }
    };
    fillRgba(frameByte);

    let nowMs = 1000;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
    const ctxSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      (() => ({
        drawImage: vi.fn(),
        getImageData: () => ({ data: rgba }),
      })) as unknown as HTMLCanvasElement['getContext']
    );
    const dataUrlSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
      .mockReturnValue('data:image/jpeg;base64,ZmFrZQ==');

    const onSampleFrame = vi.fn();
    const monitor = new WatchPageMonitor({
      onWatchContext: vi.fn(),
      onEvaluateMetadata: vi.fn(),
      onCaptionTracks: vi.fn(),
      onCaptionPayload: vi.fn(),
      onCaptionCues: vi.fn(),
      onRecheckCaptions: vi.fn(),
      onLiveCaptionText: vi.fn(),
      onSampleFrame,
      onRecordWatchPause: vi.fn(),
    });

    const visualRule: Rule[] = [
      createNewRule({
        name: 'Anime',
        type: 'filter',
        keywords: ['anime'],
        surfaces: { feed: false, sidebar: false, shorts: false, watch: true },
        modalities: { text: false, category: false, description: false, visual: true, captions: false },
      }),
    ];

    try {
      monitor.start({ ...DEFAULT_SETTINGS, aiEnabled: true }, 'hash-vis', visualRule);
      expect(onSampleFrame).toHaveBeenCalledTimes(1);

      // Even if pixel content changes, in-flight backpressure skips overlapping tick before result arrives
      nowMs += 600;
      frameByte = 200;
      fillRgba(frameByte);
      videoEl.dispatchEvent(new Event('playing'));
      expect(onSampleFrame).toHaveBeenCalledTimes(1);

      // Clear in-flight state, changed frame (200) -> dispatches frame 2 (updates luma baseline to 200)
      monitor.onFrameMatchResult('watch123456', null, { source: 'frame' });
      nowMs += 600;
      videoEl.dispatchEvent(new Event('playing'));
      expect(onSampleFrame).toHaveBeenCalledTimes(2);

      // Clear in-flight state, near-identical frame (201 vs 200) -> luma diff skips encoding & IPC
      monitor.onFrameMatchResult('watch123456', null, { source: 'frame' });
      nowMs += 600;
      frameByte = 201;
      fillRgba(frameByte);
      videoEl.dispatchEvent(new Event('playing'));
      expect(onSampleFrame).toHaveBeenCalledTimes(2);

      // Seeking always bypasses static-frame luma diff and dispatches immediately
      videoEl.currentTime = 45.0;
      videoEl.dispatchEvent(new Event('seeked'));
      expect(onSampleFrame).toHaveBeenCalledTimes(3);

      // Worker reporting noVisualVectors stops Watch frame sampling for the active ruleSetHash
      monitor.onFrameMatchResult('watch123456', null, {
        source: 'frame',
        noVisualVectors: true,
      });
      nowMs += 6000;
      frameByte = 250;
      fillRgba(frameByte);
      videoEl.dispatchEvent(new Event('seeked'));
      expect(onSampleFrame).toHaveBeenCalledTimes(3);
    } finally {
      monitor.stop();
      nowSpy.mockRestore();
      ctxSpy.mockRestore();
      dataUrlSpy.mockRestore();
    }
  });

  it('stays completely paused during model loading (masterEnabled: false) and runs checks once resumed', () => {
    vi.useFakeTimers();
    const videoEl = document.querySelector<HTMLVideoElement>('video')!;
    Object.defineProperty(videoEl, 'paused', { value: false, configurable: true });
    Object.defineProperty(videoEl, 'ended', { value: false, configurable: true });
    Object.defineProperty(videoEl, 'readyState', { value: 4, configurable: true });
    Object.defineProperty(videoEl, 'videoWidth', { value: 1280, configurable: true });
    Object.defineProperty(videoEl, 'videoHeight', { value: 720, configurable: true });

    const rgba = new Uint8ClampedArray(16 * 9 * 4);
    rgba.fill(180);
    const ctxSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      (() => ({
        drawImage: vi.fn(),
        getImageData: () => ({ data: rgba }),
      })) as unknown as HTMLCanvasElement['getContext']
    );
    const dataUrlSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
      .mockReturnValue('data:image/jpeg;base64,ZmFrZQ==');

    const onEvaluateMetadata = vi.fn();
    const onRecheckCaptions = vi.fn();
    const onSampleFrame = vi.fn();
    const monitor = new WatchPageMonitor({
      onWatchContext: vi.fn(),
      onEvaluateMetadata,
      onCaptionTracks: vi.fn(),
      onCaptionPayload: vi.fn(),
      onCaptionCues: vi.fn(),
      onRecheckCaptions,
      onLiveCaptionText: vi.fn(),
      onSampleFrame,
      onRecordWatchPause: vi.fn(),
    });

    const watchRule: Rule[] = [
      createNewRule({
        name: 'Spoilers',
        type: 'filter',
        keywords: ['spoilers'],
        surfaces: { feed: false, sidebar: false, shorts: false, watch: true },
        modalities: { text: true, category: true, description: true, visual: true, captions: true },
      }),
    ];

    try {
      monitor.start({ ...DEFAULT_SETTINGS, masterEnabled: false, aiEnabled: true }, 'hash-wait', watchRule);
      vi.advanceTimersByTime(2500);
      expect(onEvaluateMetadata).not.toHaveBeenCalled();
      expect(onRecheckCaptions).not.toHaveBeenCalled();
      expect(onSampleFrame).not.toHaveBeenCalled();

      // Model finishes loading -> resumes with same ruleSetHash and evaluates immediately
      monitor.onRulesOrSettingsUpdated(
        { ...DEFAULT_SETTINGS, masterEnabled: true, aiEnabled: true },
        'hash-wait',
        watchRule
      );
      expect(onEvaluateMetadata).toHaveBeenCalledTimes(1);
      expect(onRecheckCaptions).toHaveBeenCalledTimes(1);
      expect(onSampleFrame).toHaveBeenCalledTimes(1);
    } finally {
      monitor.stop();
      vi.useRealTimers();
      ctxSpy.mockRestore();
      dataUrlSpy.mockRestore();
    }
  });
});

describe('Feed Card Masking, Multi-Filter Support & Hover Isolation', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <div id="feed-root">
        <ytd-rich-item-renderer id="card-1">
          <a id="video-title-link" href="/watch?v=multi111111" title="Politics & Spoilers Video">Politics &amp; Spoilers Video</a>
          <ytd-channel-name><a href="/@news">News Channel</a></ytd-channel-name>
        </ytd-rich-item-renderer>
        <ytd-video-renderer id="card-2">
          <a id="video-title" href="/watch?v=search22222" title="Cooking Video">Cooking Video</a>
        </ytd-video-renderer>
      </div>
    `;
  });

  it('renders two-part native layout (16:9 thumb + custom title), lists multiple filters, and isolates hover', () => {
    const requested: VideoCardInput[] = [];
    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: 'ytd-rich-item-renderer, ytd-video-renderer',
      mountResolver: () => document.getElementById('feed-root'),
      onRequestEvaluate: (batch) => requested.push(...batch),
    });

    scanner.start('hash-v1', true);
    expect(requested.map((v) => v.videoId)).toEqual(['multi111111', 'search22222']);

    // Stale hash result must be ignored
    scanner.applyEvaluationResult({
      videoId: 'multi111111',
      surface: 'feed',
      ruleSetHash: 'stale-hash',
      topFilter: {
        ruleId: 'old',
        ruleName: 'Old',
        ruleType: 'filter',
        score: 0.9,
        modality: 'exact_text',
      },
      topHighlighter: null,
      allMatches: [],
      inferenceMs: 1,
      fromCache: false,
    });
    const card1 = document.getElementById('card-1')!;
    expect(card1.querySelector('.ytai-mask-overlay')).toBeNull();

    // Multiple filters matching the same card
    const filterA = {
      ruleId: 'f-politics',
      ruleName: 'Politics',
      ruleType: 'filter' as const,
      score: 0.98,
      modality: 'exact_text' as const,
      matchedExcerpt: 'politics',
    };
    const filterB = {
      ruleId: 'f-spoilers',
      ruleName: 'Spoilers',
      ruleType: 'filter' as const,
      score: 0.95,
      modality: 'exact_text' as const,
      matchedExcerpt: 'spoilers',
    };

    scanner.applyEvaluationResult({
      videoId: 'multi111111',
      surface: 'feed',
      ruleSetHash: 'hash-v1',
      topFilter: filterA,
      topHighlighter: null,
      allMatches: [filterA, filterB],
      inferenceMs: 1,
      fromCache: false,
    });

    const overlay = card1.querySelector<HTMLElement>('.ytai-mask-overlay')!;
    expect(overlay).not.toBeNull();
    expect(overlay.classList.contains('ytai-mask-overlay--feed')).toBe(true);
    expect(overlay.querySelector('.ytai-mask-thumb')).not.toBeNull();
    expect(overlay.querySelector('.ytai-mask-details')).not.toBeNull();
    expect(overlay.querySelector('.ytai-mask-title')?.textContent).toContain('Politics, Spoilers');

    // Hover events on the Reveal button must NOT bubble up to the YouTube card
    const parentHoverSpy = vi.fn();
    card1.addEventListener('mouseover', parentHoverSpy);
    const revealBtn = overlay.querySelector<HTMLButtonElement>('.ytai-btn')!;
    revealBtn.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    expect(parentHoverSpy).not.toHaveBeenCalled();

    // Repeated scanNow() must NOT destroy & recreate the existing Reveal button DOM node
    scanner.scanNow();
    const revealBtnAfterRescan = card1.querySelector<HTMLButtonElement>('.ytai-mask-overlay .ytai-btn')!;
    expect(revealBtnAfterRescan).toBe(revealBtn);

    // Search row card gets horizontal search-row layout
    scanner.applyEvaluationResult({
      videoId: 'search22222',
      surface: 'feed',
      ruleSetHash: 'hash-v1',
      topFilter: filterB,
      topHighlighter: null,
      allMatches: [filterB],
      inferenceMs: 1,
      fromCache: false,
    });
    const card2Overlay = document.getElementById('card-2')!.querySelector('.ytai-mask-overlay')!;
    expect(card2Overlay.classList.contains('ytai-mask-overlay--search-row')).toBe(true);

    // Reveal card 1, then add a 3rd filter -> card 1 should be masked again by the new rule
    revealBtn.click();
    expect(card1.querySelector('.ytai-mask-overlay')).toBeNull();

    scanner.onRulesOrSettingsUpdated('hash-v2', true);
    const filterC = {
      ruleId: 'f-news',
      ruleName: 'News',
      ruleType: 'filter' as const,
      score: 0.98,
      modality: 'exact_text' as const,
      matchedExcerpt: 'news',
    };
    scanner.applyEvaluationResult({
      videoId: 'multi111111',
      surface: 'feed',
      ruleSetHash: 'hash-v2',
      topFilter: filterA,
      topHighlighter: null,
      allMatches: [filterA, filterB, filterC],
      inferenceMs: 1,
      fromCache: false,
    });
    expect(card1.querySelector('.ytai-mask-title')?.textContent).toContain('News');

    scanner.stop();
  });

  it('re-evaluates a card once YouTube hydrates its title text into the DOM', () => {
    document.body.innerHTML = `
      <div id="feed-root">
        <ytd-rich-item-renderer id="lazy-card">
          <a id="thumbnail" href="/watch?v=lazy9999999"></a>
          <h3 id="lazy-heading"></h3>
        </ytd-rich-item-renderer>
      </div>
    `;
    const requested: VideoCardInput[] = [];
    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: 'ytd-rich-item-renderer',
      mountResolver: () => document.getElementById('feed-root'),
      onRequestEvaluate: (batch) => requested.push(...batch),
    });

    scanner.start('hash-v1', true);
    // Unhydrated skeleton card with no title/channel yet is skipped until hydrated
    expect(requested).toHaveLength(0);

    // YouTube hydrates the title text
    document.getElementById('lazy-heading')!.textContent = 'GTA6 Official Gameplay';
    scanner.scanNow();
    expect(requested).toHaveLength(1);
    expect(requested[0].title).toBe('GTA6 Official Gameplay');

    scanner.stop();
  });

  it('ignores YouTube promoted ads ("Guarda") while scanning Mix, playlist, music, and live video cards', () => {
    document.body.innerHTML = `
      <ytd-rich-item-renderer id="ad-card">
        <ytd-ad-slot-renderer>
          <a href="/watch?v=adVid123456"><h3>Guarda</h3></a>
        </ytd-ad-slot-renderer>
      </ytd-rich-item-renderer>
      <ytd-rich-item-renderer id="cta-card">
        <a id="video-title-link" href="/watch?v=ctaVid12345">Guarda</a>
      </ytd-rich-item-renderer>
      <ytd-rich-item-renderer id="mix-card">
        <yt-collections-stack></yt-collections-stack>
        <a id="video-title-link" href="/watch?v=mixVid12345&list=RDMMmixVid12345&start_radio=1">Il mio mix</a>
        <yt-content-metadata-view-model>
          <div class="ytContentMetadataViewModelMetadataRow"><span>Queen, Coldplay, Muse</span></div>
        </yt-content-metadata-view-model>
      </ytd-rich-item-renderer>
      <ytd-radio-renderer id="radio-card">
        <a id="video-title" href="/watch?v=dvgZkm1xWPE&list=RDdvgZkm1xWPE&start_radio=1">Mix - Coldplay</a>
        <div id="byline-container"><yt-formatted-string>Coldplay, Keane, Travis</yt-formatted-string></div>
      </ytd-radio-renderer>
      <ytd-video-renderer id="standalone-music-card">
        <a id="video-title" href="/watch?v=dvgZkm1xWPE&list=RDdvgZkm1xWPE">Coldplay - Viva La Vida (Official Video)</a>
        <ytd-channel-name><a href="/@coldplay">Coldplay</a></ytd-channel-name>
        <span class="download-badge">HD</span>
      </ytd-video-renderer>
      <ytd-video-renderer id="live-music-card">
        <a id="video-title" href="/live/jfKfPfyJRdk">lofi hip hop radio 📚 beats to relax/study to</a>
        <ytd-channel-name><a href="/@LofiGirl">Lofi Girl</a></ytd-channel-name>
        <ytd-thumbnail-overlay-time-status-renderer overlay-style="LIVE"><span id="text">LIVE</span></ytd-thumbnail-overlay-time-status-renderer>
      </ytd-video-renderer>
      <ytd-playlist-renderer id="playlist-card">
        <a id="video-title" href="/playlist?list=PLmusicHits2026">Top Pop Hits 2026</a>
        <img id="img" src="https://i.ytimg.com/vi/plSeed12345/mqdefault.jpg" />
      </ytd-playlist-renderer>
      <ytd-rich-item-renderer id="real-food-card">
        <a id="video-title-link" href="/watch?v=foodVid1234">Homemade Neapolitan Pizza</a>
        <img id="img" src="https://i.ytimg.com/vi/foodVid1234/hqdefault.jpg" />
      </ytd-rich-item-renderer>
    `;

    // Promoted ads & bare CTA buttons remain ignored
    expect(extractCardInput(document.getElementById('ad-card')!, 'feed', 2)).toBeNull();
    expect(extractCardInput(document.getElementById('cta-card')!, 'feed', 2)).toBeNull();

    // Mix stack card is extracted with dedicated mix:<listId> key & seedVideoId (no collision with standalone video!)
    const mix = extractCardInput(document.getElementById('mix-card')!, 'feed', 2);
    expect(mix).not.toBeNull();
    expect(mix?.videoId).toBe('mix:RDMMmixVid12345');
    expect(mix?.seedVideoId).toBe('mixVid12345');
    expect(mix?.title).toBe('Il mio mix');
    expect(mix?.channelName).toBe('Queen, Coldplay, Muse');
    expect(mix?.tags).toContain('Mix');
    expect(mix?.videoUrl).toContain('list=RDMMmixVid12345');

    // Radio Mix card and standalone music video sharing the SAME seed track get distinct keys!
    const radio = extractCardInput(document.getElementById('radio-card')!, 'feed', 2);
    const standalone = extractCardInput(document.getElementById('standalone-music-card')!, 'feed', 2);
    expect(radio?.videoId).toBe('mix:RDdvgZkm1xWPE');
    expect(radio?.seedVideoId).toBe('dvgZkm1xWPE');
    expect(standalone?.videoId).toBe('dvgZkm1xWPE');
    expect(standalone?.seedVideoId).toBeUndefined();
    expect(standalone?.title).toBe('Coldplay - Viva La Vida (Official Video)');

    // Live stream (/live/<id> + LIVE badge) is extracted with Live tag and /live/ route classification
    const live = extractCardInput(document.getElementById('live-music-card')!, 'feed', 2);
    expect(live).not.toBeNull();
    expect(live?.videoId).toBe('jfKfPfyJRdk');
    expect(live?.videoUrl).toBe('https://www.youtube.com/live/jfKfPfyJRdk');
    expect(live?.durationText).toBe('LIVE');
    expect(live?.tags).toContain('Live');
    expect(extractVideoIdFromUrl('/live/jfKfPfyJRdk?si=abc')).toBe('jfKfPfyJRdk');
    expect(classifyYouTubeRoute('/live/jfKfPfyJRdk')).toBe('watch');

    // Pure /playlist?list=... card gets pl:<listId> + seedVideoId from thumbnail URL
    const playlist = extractCardInput(document.getElementById('playlist-card')!, 'feed', 2);
    expect(playlist).not.toBeNull();
    expect(playlist?.videoId).toBe('pl:PLmusicHits2026');
    expect(playlist?.seedVideoId).toBe('plSeed12345');
    expect(playlist?.videoUrl).toBe('https://www.youtube.com/playlist?list=PLmusicHits2026');

    const real = extractCardInput(document.getElementById('real-food-card')!, 'feed', 2);
    expect(real).not.toBeNull();
    expect(real?.title).toBe('Homemade Neapolitan Pizza');
    // Uncropped 4:3 hqdefault.jpg upgrades to native 16:9 mqdefault.jpg without black bars
    expect(real?.thumbnailUrl).toBe('https://i.ytimg.com/vi/foodVid1234/mqdefault.jpg');
  });

  it('keeps Search Results (/results) shelves intact, ignores hidden ytd-browse, handles duplicate videoIds, and reuses shelf card DOM', () => {
    window.history.pushState({}, '', '/results?search_query=asmr');
    document.body.innerHTML = `
      <ytd-browse hidden>
        <ytd-rich-grid-renderer>
          <ytd-rich-item-renderer id="hidden-home-card">
            <a id="video-title-link" href="/watch?v=homeHidden11">Hidden Home Video</a>
          </ytd-rich-item-renderer>
        </ytd-rich-grid-renderer>
      </ytd-browse>
      <ytd-search>
        <ytd-two-column-search-results-renderer>
          <div id="primary">
            <ytd-section-list-renderer id="search-list">
              <div id="header">Filter Chips</div>
              <div id="contents">
                <ytd-item-section-renderer>
                  <ytd-video-renderer id="sr-1">
                    <a id="video-title" href="/watch?v=asmrVid1111" title="ASMR Triggers">ASMR Triggers</a>
                    <ytd-channel-name><a href="/@c">ASMR Channel</a></ytd-channel-name>
                  </ytd-video-renderer>
                  <grid-shelf-view-model id="shorts-shelf">
                    <div class="header">Shorts</div>
                    <ytm-shorts-lockup-view-model id="sr-short-1">
                      <a href="/shorts/asmrShrt111" title="ASMR Short 1">ASMR Short 1</a>
                    </ytm-shorts-lockup-view-model>
                    <ytm-shorts-lockup-view-model id="sr-dup-1">
                      <a href="/watch?v=asmrVid1111" title="ASMR Triggers">ASMR Triggers</a>
                    </ytm-shorts-lockup-view-model>
                  </grid-shelf-view-model>
                </ytd-item-section-renderer>
              </div>
            </ytd-section-list-renderer>
          </div>
        </ytd-two-column-search-results-renderer>
      </ytd-search>
    `;

    expect(isSearchResultsPage()).toBe(true);
    expect((findFeedScanRoot() as Element | null)?.tagName).toBe('YTD-SEARCH');
    const mountPoint = findFeedShelfMountPoint();
    expect(mountPoint?.parent.id).toBe('search-list');
    expect(mountPoint?.insertBefore?.id).toBe('contents');

    const requested: VideoCardInput[] = [];
    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: YT_SELECTORS.feedCards,
      scanRootResolver: findFeedScanRoot,
      mountResolver: findFeedShelfMountPoint,
      deduplicateOriginal: () => !isSearchResultsPage(),
      onRequestEvaluate: (batch) => requested.push(...batch),
    });

    try {
      scanner.start('hash-search', true);
      // Must ignore hidden ytd-browse card and deduplicate duplicate videoId across shelves!
      expect(requested.map((v) => v.videoId)).toEqual(['asmrVid1111', 'asmrShrt111']);

      scanner.applyEvaluationResult({
        videoId: 'asmrVid1111',
        surface: 'feed',
        ruleSetHash: 'hash-search',
        topFilter: null,
        topHighlighter: {
          ruleId: 'hl-asmr',
          ruleName: 'ASMR',
          ruleType: 'highlighter',
          score: 0.92,
          modality: 'exact_text',
          glowColor: '#38bdf8',
        },
        allMatches: [],
        inferenceMs: 2,
        fromCache: false,
      });
      scanner.applyEvaluationResult({
        videoId: 'asmrShrt111',
        surface: 'feed',
        ruleSetHash: 'hash-search',
        topFilter: null,
        topHighlighter: {
          ruleId: 'hl-asmr',
          ruleName: 'ASMR',
          ruleType: 'highlighter',
          score: 0.85,
          modality: 'exact_text',
          glowColor: '#38bdf8',
        },
        allMatches: [],
        inferenceMs: 2,
        fromCache: false,
      });

      // Shelf mounted right between #header and #contents inside ytd-search
      const shelf = document.getElementById('ytai-feed-highlight-shelf')!;
      expect(shelf).not.toBeNull();
      expect(shelf.previousElementSibling?.id).toBe('header');
      expect(shelf.nextElementSibling?.id).toBe('contents');

      // Original Shorts & duplicate cards stay visible (NOT display:none!) with clean inline glow;
      // primary <ytd-video-renderer> sr-1 is relocated natively into the single-column search shelf,
      // and Short shelf card displays the "Short" indicator badge.
      const sr1 = document.getElementById('sr-1')!;
      const srShort = document.getElementById('sr-short-1')!;
      const srDup = document.getElementById('sr-dup-1')!;
      const shortsShelf = document.getElementById('shorts-shelf')!;
      expect(sr1.hasAttribute('data-ytai-deduped')).toBe(false);
      expect(sr1.getAttribute('data-ytai-relocated')).toBe('true');
      expect(shelf.querySelector('.ytai-shelf-list--search')).not.toBeNull();
      expect(shelf.querySelector('.ytai-shelf-native-host')?.contains(sr1)).toBe(true);
      expect(srShort.hasAttribute('data-ytai-deduped')).toBe(false);
      expect(shortsShelf.hasAttribute('data-ytai-empty-shelf')).toBe(false);
      expect(srShort.getAttribute('data-ytai-inline-highlight')).toBe('true');
      expect(srDup.getAttribute('data-ytai-inline-highlight')).toBe('true');

      const shortShelfCard = shelf.querySelector('[data-ytai-video-id="asmrShrt111"]')!;
      expect(shortShelfCard.classList.contains('ytai-shelf-card--native')).toBe(false);
      expect(shortShelfCard.querySelector('[data-ytai-role="short-badge"]')?.textContent).toBe('Short');

      // Re-scanning must NOT re-request evaluation or recreate existing shelf card DOM nodes!
      const existingCardNode = shelf.querySelector('[data-ytai-video-id="asmrVid1111"]')!;
      requested.length = 0;
      scanner.scanNow();
      expect(requested).toHaveLength(0);
      expect(shelf.querySelector('[data-ytai-video-id="asmrVid1111"]')).toBe(existingCardNode);
    } finally {
      scanner.stop();
      window.history.pushState({}, '', '/');
    }

    const sr1After = document.getElementById('sr-1')!;
    expect(sr1After.parentElement?.tagName).toBe('YTD-ITEM-SECTION-RENDERER');
    expect(sr1After.hasAttribute('data-ytai-relocated')).toBe(false);
    expect(sr1After.hasAttribute('data-ytai-inline-highlight')).toBe(false);
    expect(sr1After.querySelector('[data-ytai-role="inline-pill"]')).toBeNull();
  });

  it('hides orphaned empty Shorts shelf headers on Home page when all Shorts inside are deduped', () => {
    window.history.pushState({}, '', '/');
    document.body.innerHTML = `
      <div id="home-mount">
        <ytd-rich-shelf-renderer id="home-shorts-shelf">
          <ytm-shorts-lockup-view-model id="home-short-1"></ytm-shorts-lockup-view-model>
        </ytd-rich-shelf-renderer>
      </div>
    `;
    const mount = document.getElementById('home-mount')!;
    const shortCard = document.getElementById('home-short-1')!;
    const shortsShelf = document.getElementById('home-shorts-shelf')!;

    const shelf = new HighlightShelfController({
      orientation: 'horizontal',
      mountResolver: () => mount,
    });
    shelf.upsertHighlighted(
      makeCard('shortOnly11', 'Highlighted Home Short'),
      {
        videoId: 'shortOnly11',
        surface: 'feed',
        ruleSetHash: 'h1',
        topFilter: null,
        topHighlighter: {
          ruleId: 'r1',
          ruleName: 'Food',
          ruleType: 'highlighter',
          score: 0.9,
          modality: 'exact_text',
          glowColor: '#38bdf8',
        },
        allMatches: [],
        inferenceMs: 1,
        fromCache: false,
      },
      shortCard
    );

    expect(shortCard.getAttribute('data-ytai-deduped')).toBe('true');
    expect(shortsShelf.getAttribute('data-ytai-empty-shelf')).toBe('true');

    shelf.removeVideo('shortOnly11');
    expect(shortCard.hasAttribute('data-ytai-deduped')).toBe(false);
    expect(shortsShelf.hasAttribute('data-ytai-empty-shelf')).toBe(false);
  });

  it('extracts channelName and metaText from modern camelCase yt-lockup-view-model sidebar/feed cards without misparsing channel-page view counts', () => {
    document.body.innerHTML = `
      <yt-lockup-view-model id="sidebar-lockup">
        <a href="/watch?v=5YG1hMaPWvc"><h3>I Challenged EVERY YouTube Chef</h3></a>
        <yt-content-metadata-view-model class="ytContentMetadataViewModelHost">
          <div class="ytContentMetadataViewModelMetadataRow">
            <span class="ytAttributedStringHost">Max the Meat Guy</span>
          </div>
          <div class="ytContentMetadataViewModelMetadataRow ytContentMetadataViewModelMetadataRowWrap">
            <span class="ytAttributedStringHost">8,7 Mln 2 anni fa</span>
          </div>
          <div class="ytContentMetadataViewModelMetadataRow ytContentMetadataViewModelMetadataRowWrap ytContentMetadataViewModelMetadataRowWrapBadges">
            <span>Doppiaggio automatico</span>
          </div>
        </yt-content-metadata-view-model>
      </yt-lockup-view-model>
      <ytd-rich-item-renderer id="channel-page-lockup">
        <yt-lockup-view-model>
          <a href="/watch?v=chanVid1234"><h3>Steak Experiment</h3></a>
          <yt-content-metadata-view-model class="ytContentMetadataViewModelHost">
            <div class="ytContentMetadataViewModelMetadataRow ytContentMetadataViewModelMetadataRowWrap">
              <span class="ytAttributedStringHost">3,3 Mln 6 gg fa</span>
            </div>
          </yt-content-metadata-view-model>
        </yt-lockup-view-model>
      </ytd-rich-item-renderer>
    `;

    const sidebarCard = extractCardInput(
      document.getElementById('sidebar-lockup')!,
      'sidebar',
      2
    );
    expect(sidebarCard?.channelName).toBe('Max the Meat Guy');
    expect(sidebarCard?.metaText).toBe('8,7 Mln 2 anni fa');

    const channelGridCard = extractCardInput(
      document.getElementById('channel-page-lockup')!,
      'feed',
      2
    );
    expect(channelGridCard?.channelName).toBe('');
    expect(channelGridCard?.metaText).toBe('3,3 Mln 6 gg fa');
  });

  it('keeps revealed feed cards unmasked on the same view, applies new rules, and resets reveals on navigation or Home filter chip switch', () => {
    document.body.innerHTML = `
      <ytd-browse role="main">
        <ytd-feed-filter-chip-bar-renderer>
          <yt-chip-cloud-chip-renderer id="chip-all" selected>All</yt-chip-cloud-chip-renderer>
          <yt-chip-cloud-chip-renderer id="chip-music">Music</yt-chip-cloud-chip-renderer>
        </ytd-feed-filter-chip-bar-renderer>
        <div id="feed-root">
          <ytd-rich-item-renderer id="persist-card">
            <a id="video-title-link" href="/watch?v=persst12345" title="GTA 6 Trailer">GTA 6 Trailer</a>
            <ytd-channel-name><a href="/@rockstar">Rockstar</a></ytd-channel-name>
          </ytd-rich-item-renderer>
        </div>
      </ytd-browse>
    `;

    const requested: VideoCardInput[] = [];
    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: 'ytd-rich-item-renderer',
      scanRootResolver: findFeedScanRoot,
      mountResolver: () => document.getElementById('feed-root'),
      onRequestEvaluate: (batch) => requested.push(...batch),
    });

    const filterGta = {
      ruleId: 'f-gta',
      ruleName: 'gta 6',
      ruleType: 'filter' as const,
      score: 0.99,
      modality: 'exact_text' as const,
    };

    scanner.start('hash-1', true);
    scanner.applyEvaluationResult({
      videoId: 'persst12345',
      surface: 'feed',
      ruleSetHash: 'hash-1',
      topFilter: filterGta,
      topHighlighter: null,
      allMatches: [filterGta],
      inferenceMs: 1,
      fromCache: false,
    });

    const card = document.getElementById('persist-card')!;
    const revealBtn = card.querySelector<HTMLButtonElement>('.ytai-mask-overlay .ytai-btn')!;
    revealBtn.click();
    expect(card.querySelector('.ytai-mask-overlay')).toBeNull();

    // Staying on the same page/chip: re-evaluation for the same rule keeps it revealed
    scanner.applyEvaluationResult({
      videoId: 'persst12345',
      surface: 'feed',
      ruleSetHash: 'hash-1',
      topFilter: filterGta,
      topHighlighter: null,
      allMatches: [filterGta],
      inferenceMs: 1,
      fromCache: false,
    });
    expect(card.querySelector('.ytai-mask-overlay')).toBeNull();

    // A brand-new filter rule still masks it cleanly on the same view
    const filterTrailers = {
      ruleId: 'f-trailers',
      ruleName: 'Trailers',
      ruleType: 'filter' as const,
      score: 0.95,
      modality: 'exact_text' as const,
    };
    scanner.onRulesOrSettingsUpdated('hash-2', true);
    scanner.applyEvaluationResult({
      videoId: 'persst12345',
      surface: 'feed',
      ruleSetHash: 'hash-2',
      topFilter: filterGta,
      topHighlighter: null,
      allMatches: [filterGta, filterTrailers],
      inferenceMs: 1,
      fromCache: false,
    });
    expect(card.querySelector('.ytai-mask-title')?.textContent).toContain('Trailers');

    // Reveal both rules, then switch Home filter chip (All -> Music) -> reveal MUST reset and re-mask!
    card.querySelector<HTMLButtonElement>('.ytai-mask-overlay .ytai-btn')!.click();
    expect(card.querySelector('.ytai-mask-overlay')).toBeNull();
    document.getElementById('chip-all')!.removeAttribute('selected');
    document.getElementById('chip-music')!.setAttribute('selected', '');
    scanner.scanNow();
    expect(card.querySelector('.ytai-mask-overlay')).not.toBeNull();

    // Reveal again, then navigate to another page/section (stop -> start) -> reveal MUST reset!
    card.querySelector<HTMLButtonElement>('.ytai-mask-overlay .ytai-btn')!.click();
    expect(card.querySelector('.ytai-mask-overlay')).toBeNull();
    scanner.stop();
    scanner.start('hash-2', true);
    scanner.applyEvaluationResult({
      videoId: 'persst12345',
      surface: 'feed',
      ruleSetHash: 'hash-2',
      topFilter: filterGta,
      topHighlighter: null,
      allMatches: [filterGta],
      inferenceMs: 1,
      fromCache: false,
    });
    expect(card.querySelector('.ytai-mask-overlay')).not.toBeNull();

    scanner.stop();
  });

  it('mounts "Highlighted for you" immediately on /results when a highlight rule is applied live without reload, ignores #secondary/hidden ytd-search, and rejects empty-hash pre-boot results', () => {
    window.history.pushState({}, '', '/results?search_query=woodworking');
    document.body.innerHTML = `
      <ytd-search style="display: none;">
        <ytd-section-list-renderer id="stale-search-list">
          <div id="contents"></div>
        </ytd-section-list-renderer>
      </ytd-search>
      <ytd-search>
        <ytd-two-column-search-results-renderer>
          <div id="secondary">
            <ytd-section-list-renderer id="secondary-list">
              <div id="contents"></div>
            </ytd-section-list-renderer>
          </div>
          <div id="primary">
            <ytd-section-list-renderer id="primary-search-list">
              <div id="header">Filter Chips</div>
              <div id="contents">
                <ytd-video-renderer id="live-sr-1">
                  <a id="video-title" href="/watch?v=woodVid0001" title="Japanese Joinery Woodworking">Japanese Joinery Woodworking</a>
                  <ytd-channel-name><a href="/@wood">Wood Craft</a></ytd-channel-name>
                </ytd-video-renderer>
              </div>
            </ytd-section-list-renderer>
          </div>
        </ytd-two-column-search-results-renderer>
      </ytd-search>
    `;

    const requested: VideoCardInput[] = [];
    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: YT_SELECTORS.feedCards,
      scanRootResolver: findFeedScanRoot,
      mountResolver: findFeedShelfMountPoint,
      deduplicateOriginal: () => !isSearchResultsPage(),
      onRequestEvaluate: (batch) => requested.push(...batch),
    });

    try {
      // 1. Initial load on /results with NO active highlight rules
      scanner.start('hash-empty', true);
      expect(requested.map((v) => v.videoId)).toEqual(['woodVid0001']);
      scanner.applyEvaluationResult({
        videoId: 'woodVid0001',
        surface: 'feed',
        ruleSetHash: 'hash-empty',
        topFilter: null,
        topHighlighter: null,
        allMatches: [],
        inferenceMs: 0,
        fromCache: false,
      });
      expect(document.getElementById('ytai-feed-highlight-shelf')).toBeNull();

      // 2. User applies a Highlight rule live while viewing /results (no page reload!)
      requested.length = 0;
      scanner.onRulesOrSettingsUpdated('hash-hl', true);
      expect(requested.map((v) => v.videoId)).toEqual(['woodVid0001']);

      // A stale pre-boot empty-hash result must be rejected (never overwrite hash-hl state)
      scanner.applyEvaluationResult({
        videoId: 'woodVid0001',
        surface: 'feed',
        ruleSetHash: '',
        topFilter: null,
        topHighlighter: null,
        allMatches: [],
        inferenceMs: 0,
        fromCache: false,
      });

      // Valid hash-hl result arrives -> "Highlighted for you" mounts IMMEDIATELY in #primary before #contents!
      scanner.applyEvaluationResult({
        videoId: 'woodVid0001',
        surface: 'feed',
        ruleSetHash: 'hash-hl',
        topFilter: null,
        topHighlighter: {
          ruleId: 'hl-wood',
          ruleName: 'Woodworking',
          ruleType: 'highlighter',
          score: 0.96,
          modality: 'exact_text',
          glowColor: '#22c55e',
        },
        allMatches: [],
        inferenceMs: 3,
        fromCache: false,
      });

      const shelf = document.getElementById('ytai-feed-highlight-shelf')!;
      expect(shelf).not.toBeNull();
      expect(shelf.parentElement?.id).toBe('primary-search-list');
      expect(shelf.nextElementSibling?.id).toBe('contents');
      expect(shelf.textContent).toContain('Highlighted for you');
      expect(shelf.textContent).toContain('Japanese Joinery Woodworking');

      // 3. Even if Polymer moves #contents ahead of the shelf, scanNow() snaps the shelf right back before #contents
      const primaryList = document.getElementById('primary-search-list')!;
      primaryList.appendChild(shelf);
      expect(shelf.nextElementSibling).toBeNull();
      scanner.scanNow();
      expect(shelf.nextElementSibling?.id).toBe('contents');
    } finally {
      scanner.stop();
      window.history.pushState({}, '', '/');
    }
  });

  it('shows a dismissable off-screen highlight toast that auto-updates live and reappears with backoff on new results', () => {
    vi.useFakeTimers();
    try {
      Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });
      document.body.innerHTML = `<div id="feed-host"><div id="card-a"></div><div id="card-b"></div><div id="card-c"></div><div id="card-d"></div><div id="card-e"></div><div id="card-f"></div></div>`;

      const host = document.getElementById('feed-host')!;
      let shelfRect = new DOMRect(0, 120, 1000, 260); // initially visible in viewport

      const shelf = new HighlightShelfController({
        orientation: 'horizontal',
        mountResolver: () => host,
        deduplicateOriginal: () => false,
      });

      const makeHighlightResult = (videoId: string, score = 0.9): VideoEvaluationResult => ({
        videoId,
        surface: 'feed',
        ruleSetHash: 'hash-toast',
        topFilter: null,
        topHighlighter: {
          ruleId: 'hl-1',
          ruleName: 'Deep Dives',
          ruleType: 'highlighter',
          score,
          modality: 'exact_text',
          glowColor: '#38bdf8',
        },
        allMatches: [],
        inferenceMs: 1,
        fromCache: false,
      });

      const attachShelfRectMock = () => {
        const shelfEl = document.getElementById('ytai-feed-highlight-shelf');
        if (shelfEl) {
          vi.spyOn(shelfEl, 'getBoundingClientRect').mockImplementation(() => shelfRect);
        }
        return shelfEl;
      };

      // 1. First highlight while shelf is visible at top -> NO toast
      shelf.upsertHighlighted(
        makeCard('toastVid001', 'Visible First Highlight'),
        makeHighlightResult('toastVid001'),
        document.getElementById('card-a')!
      );
      const shelfEl = attachShelfRectMock()!;
      expect(shelfEl).not.toBeNull();
      expect(document.getElementById('ytai-highlight-toast')).toBeNull();

      // 2. User scrolls far down (shelf is now off-screen above masthead) & new highlight arrives -> toast shows!
      shelfRect = new DOMRect(0, -800, 1000, 260);
      shelf.upsertHighlighted(
        makeCard('toastVid002', 'Second Highlight'),
        makeHighlightResult('toastVid002', 0.85),
        document.getElementById('card-b')!
      );
      const toastEl = document.getElementById('ytai-highlight-toast')!;
      expect(toastEl).not.toBeNull();
      expect(toastEl.textContent).toContain('1 new highlighted result');

      // Pass-2 score update for the SAME videoId must NOT double-count
      shelf.upsertHighlighted(
        makeCard('toastVid002', 'Second Highlight'),
        makeHighlightResult('toastVid002', 0.94),
        document.getElementById('card-b')!
      );
      expect(toastEl.textContent).toContain('1 new highlighted result');

      // 3. User keeps scrolling and another new highlight arrives -> stays mounted (same DOM node) & auto-updates counter!
      shelf.upsertHighlighted(
        makeCard('toastVid003', 'Third Highlight'),
        makeHighlightResult('toastVid003'),
        document.getElementById('card-c')!
      );
      expect(document.getElementById('ytai-highlight-toast')).toBe(toastEl);
      expect(toastEl.textContent).toContain('2 new highlighted results');

      // 4. Dismiss via '×' -> hides immediately; stays hidden if no new results arrive
      toastEl.querySelector<HTMLButtonElement>('.ytai-highlight-toast-close')!.click();
      expect(document.getElementById('ytai-highlight-toast')).toBeNull();
      vi.advanceTimersByTime(5000);
      expect(document.getElementById('ytai-highlight-toast')).toBeNull();

      // 5. Re-dismiss after showing again: first dismiss had 4s cooldown (already elapsed),
      //    now new highlight arrives while offscreen -> shows immediately, then dismisses with 8s backoff!
      shelf.upsertHighlighted(
        makeCard('toastVid004', 'Fourth Highlight'),
        makeHighlightResult('toastVid004'),
        document.getElementById('card-d')!
      );
      const toast2 = document.getElementById('ytai-highlight-toast')!;
      expect(toast2).not.toBeNull();
      expect(toast2.textContent).toContain('1 new highlighted result');
      toast2.querySelector<HTMLButtonElement>('.ytai-highlight-toast-close')!.click();
      expect(document.getElementById('ytai-highlight-toast')).toBeNull();

      // New result arrives 1s into the 8s backoff -> must NOT reappear yet at +4s, MUST reappear at +8s!
      vi.advanceTimersByTime(1000);
      shelf.upsertHighlighted(
        makeCard('toastVid005', 'Fifth Highlight'),
        makeHighlightResult('toastVid005'),
        document.getElementById('card-e')!
      );
      expect(document.getElementById('ytai-highlight-toast')).toBeNull();
      vi.advanceTimersByTime(4000);
      expect(document.getElementById('ytai-highlight-toast')).toBeNull();
      vi.advanceTimersByTime(3000);
      const toast3 = document.getElementById('ytai-highlight-toast')!;
      expect(toast3).not.toBeNull();
      expect(toast3.textContent).toContain('1 new highlighted result');

      // 6. Collapse shelf and click the toast main button -> expands shelf, scrolls into view, hides toast & resets backoff!
      shelfEl.querySelector<HTMLButtonElement>('.ytai-shelf-header .ytai-btn')!.click();
      expect(shelfEl.querySelector<HTMLElement>('.ytai-shelf-grid')?.style.display).toBe('none');
      const scrollIntoViewSpy = vi.fn();
      shelfEl.scrollIntoView = scrollIntoViewSpy;
      toast3.querySelector<HTMLButtonElement>('.ytai-highlight-toast-main')!.click();
      expect(scrollIntoViewSpy).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
      expect(shelfEl.querySelector<HTMLElement>('.ytai-shelf-grid')?.style.display).toBe('');
      expect(document.getElementById('ytai-highlight-toast')).toBeNull();

      // 7. Scrolling back into viewport while a toast is open hides it automatically
      shelf.upsertHighlighted(
        makeCard('toastVid006', 'Sixth Highlight'),
        makeHighlightResult('toastVid006'),
        document.getElementById('card-f')!
      );
      expect(document.getElementById('ytai-highlight-toast')).not.toBeNull();
      shelfRect = new DOMRect(0, 90, 1000, 260);
      window.dispatchEvent(new Event('scroll'));
      expect(document.getElementById('ytai-highlight-toast')).toBeNull();

      shelf.clear();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the same off-screen highlight toast on Watch sidebar ("Highlighted Up Next") when scrolled away or below viewport', () => {
    vi.useFakeTimers();
    try {
      Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });
      Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
      document.body.innerHTML = `
        <ytd-watch-flexy>
          <div id="secondary">
            <div id="related">
              <ytd-watch-next-secondary-results-renderer>
                <div id="items">
                  <div id="side-a"></div>
                  <div id="side-b"></div>
                  <div id="side-c"></div>
                  <div id="side-d"></div>
                </div>
              </ytd-watch-next-secondary-results-renderer>
            </div>
          </div>
        </ytd-watch-flexy>
      `;

      const itemsHost = document.querySelector<HTMLElement>('#related #items')!;
      let shelfRect = new DOMRect(860, 80, 400, 260); // visible beside the player initially

      const shelf = new HighlightShelfController({
        orientation: 'vertical',
        mountResolver: () => itemsHost,
        deduplicateOriginal: () => true,
      });

      const makeSidebarResult = (videoId: string, score = 0.91): VideoEvaluationResult => ({
        videoId,
        surface: 'sidebar',
        ruleSetHash: 'hash-watch-toast',
        topFilter: null,
        topHighlighter: {
          ruleId: 'hl-side',
          ruleName: 'GTA',
          ruleType: 'highlighter',
          score,
          modality: 'exact_text',
          glowColor: '#38bdf8',
        },
        allMatches: [],
        inferenceMs: 1,
        fromCache: false,
      });

      // 1. First highlight while sidebar shelf is visible beside player -> NO toast
      shelf.upsertHighlighted(
        makeCard('watchSide01', 'Visible Sidebar Highlight'),
        makeSidebarResult('watchSide01'),
        document.getElementById('side-a')!
      );
      const shelfEl = document.getElementById('ytai-sidebar-highlight-shelf')!;
      expect(shelfEl).not.toBeNull();
      vi.spyOn(shelfEl, 'getBoundingClientRect').mockImplementation(() => shelfRect);
      expect(document.getElementById('ytai-highlight-toast')).toBeNull();

      // 2. Theater mode / narrow Watch layout places the sidebar shelf below the viewport ->
      //    new result shows the toast with arrow-down and "Jump to Highlighted Up Next"!
      shelfRect = new DOMRect(860, 1080, 400, 260);
      shelf.upsertHighlighted(
        makeCard('watchSide02', 'Below-Fold Sidebar Highlight'),
        makeSidebarResult('watchSide02'),
        document.getElementById('side-b')!
      );
      const toastEl = document.getElementById('ytai-highlight-toast')!;
      expect(toastEl).not.toBeNull();
      expect(toastEl.textContent).toContain('1 new highlighted result');
      expect(toastEl.querySelector<HTMLButtonElement>('.ytai-highlight-toast-main')?.title).toBe(
        'Jump to Highlighted Up Next'
      );
      expect(
        toastEl.querySelector('.ytai-highlight-toast-main svg[data-ytai-icon="arrow-down"]')
      ).not.toBeNull();

      // 3. Scrolling down past the shelf (e.g. reading Watch comments, shelf now above viewport) ->
      //    flips arrow to arrow-up and live-updates count when another side highlight arrives!
      shelfRect = new DOMRect(860, -640, 400, 260);
      window.dispatchEvent(new Event('scroll'));
      expect(
        toastEl.querySelector('.ytai-highlight-toast-main svg[data-ytai-icon="arrow-up"]')
      ).not.toBeNull();
      shelf.upsertHighlighted(
        makeCard('watchSide03', 'Second Offscreen Sidebar Highlight'),
        makeSidebarResult('watchSide03'),
        document.getElementById('side-c')!
      );
      expect(document.getElementById('ytai-highlight-toast')).toBe(toastEl);
      expect(toastEl.textContent).toContain('2 new highlighted results');

      // 4. Clicking View expands a collapsed sidebar shelf, scrolls it into view, and hides toast
      shelfEl.querySelector<HTMLButtonElement>('.ytai-shelf-header .ytai-btn')!.click();
      expect(shelfEl.querySelector<HTMLElement>('.ytai-shelf-list')?.style.display).toBe('none');
      const scrollIntoViewSpy = vi.fn();
      shelfEl.scrollIntoView = scrollIntoViewSpy;
      toastEl.querySelector<HTMLButtonElement>('.ytai-highlight-toast-main')!.click();
      expect(scrollIntoViewSpy).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
      expect(shelfEl.querySelector<HTMLElement>('.ytai-shelf-list')?.style.display).toBe('');
      expect(document.getElementById('ytai-highlight-toast')).toBeNull();

      // 5. Resizing back into view (e.g. exiting Theater mode) hides an open toast automatically
      shelf.upsertHighlighted(
        makeCard('watchSide04', 'Third Offscreen Sidebar Highlight'),
        makeSidebarResult('watchSide04'),
        document.getElementById('side-d')!
      );
      expect(document.getElementById('ytai-highlight-toast')).not.toBeNull();
      shelfRect = new DOMRect(860, 80, 400, 260);
      window.dispatchEvent(new Event('resize'));
      expect(document.getElementById('ytai-highlight-toast')).toBeNull();

      shelf.clear();
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders descriptive per-rule match tags and floating tooltips on hidden Feed, Shorts, and Shelf conflict cards', () => {
    document.body.innerHTML = `
      <div id="feed-root">
        <div id="shelf-mount"></div>
        <ytd-rich-item-renderer id="hidden-card-1">
          <a id="video-title-link" href="/watch?v=hidVid00001" title="Finale Ending Explained">Finale Ending Explained</a>
          <ytd-channel-name><a href="/@recaps">Recap Channel</a></ytd-channel-name>
        </ytd-rich-item-renderer>
        <ytd-rich-item-renderer id="conflict-card-2">
          <a id="video-title-link" href="/watch?v=confVid0002" title="Anime Finale Spoilers">Anime Finale Spoilers</a>
          <ytd-channel-name><a href="/@anime">Anime Hub</a></ytd-channel-name>
        </ytd-rich-item-renderer>
      </div>
    `;

    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: YT_SELECTORS.feedCards,
      scanRootResolver: () => document.getElementById('feed-root'),
      mountResolver: () => document.getElementById('shelf-mount'),
      onRequestEvaluate: () => {},
    });

    try {
      scanner.start('hash-hidden-tags', true);

      const fSpoilers = {
        ruleId: 'f-spoilers',
        ruleName: 'Spoilers',
        ruleType: 'filter' as const,
        score: 0.98,
        modality: 'exact_text' as const,
        matchSource: 'title' as const,
        matchedExcerpt: 'ending explained',
      };
      const fLeaks = {
        ruleId: 'f-leaks',
        ruleName: 'Leaks',
        ruleType: 'filter' as const,
        score: 0.84,
        modality: 'description_tags' as const,
        matchSource: 'tag' as const,
        matchedExcerpt: '#leakedfinale',
        matchDetail: '2 matching tags',
      };
      const fVisual = {
        ruleId: 'f-spiders',
        ruleName: 'Spiders',
        ruleType: 'filter' as const,
        score: 0.79,
        modality: 'visual_thumbnail' as const,
        matchSource: 'thumbnail' as const,
        matchedExcerpt: 'tarantula',
      };

      scanner.applyEvaluationResult({
        videoId: 'hidVid00001',
        surface: 'feed',
        ruleSetHash: 'hash-hidden-tags',
        topFilter: fSpoilers,
        topHighlighter: null,
        allMatches: [fVisual, fSpoilers, fLeaks],
        inferenceMs: 2,
        fromCache: false,
      });

      const hiddenCard = document.getElementById('hidden-card-1')!;
      const mask = hiddenCard.querySelector<HTMLElement>('.ytai-mask-overlay')!;
      expect(mask).not.toBeNull();
      expect(mask.querySelector('.ytai-mask-badge')?.textContent).toBe('Hidden · 3 rules');
      expect(mask.querySelector('.ytai-mask-meta')?.textContent).toBe(
        'Matched in Title · Keyword: "ending explained"'
      );

      // Sorted descending by score, one pill per matched filter rule inside the blocked thumbnail window (not below the title)
      expect(mask.querySelectorAll('.ytai-mask-details .ytai-mask-rule-pill')).toHaveLength(0);
      const pills = [...mask.querySelectorAll<HTMLElement>('.ytai-mask-thumb .ytai-mask-rule-pill')];
      expect(pills.map((p) => p.textContent)).toEqual([
        '98% · Spoilers',
        '84% · Leaks',
        '79% · Spiders',
      ]);

      // Hovering pills must NOT bubble hover events to YouTube's underlying card
      const cardHoverSpy = vi.fn();
      hiddenCard.addEventListener('mouseover', cardHoverSpy);
      pills[1].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      expect(cardHoverSpy).not.toHaveBeenCalled();

      // Hovering tag #2 ("Leaks") opens the floating tooltip with rose dot & tag details
      pills[1].dispatchEvent(new MouseEvent('mouseenter'));
      let tooltip = document.getElementById('ytai-tag-tooltip')!;
      expect(tooltip).not.toBeNull();
      expect(tooltip.querySelector<HTMLElement>('.ytai-tag-tooltip-dot')?.style.backgroundColor).toBe(
        'rgb(244, 63, 94)'
      );
      expect(tooltip.querySelector('.ytai-tag-tooltip-rule')?.textContent).toBe('Leaks · 84%');
      expect(tooltip.querySelector('.ytai-tag-tooltip-heading')?.textContent).toBe(
        'Matched in Video Tags'
      );
      expect(tooltip.querySelector('.ytai-tag-tooltip-detail')?.textContent).toBe(
        'Tag: #leakedfinale (2 matching tags)'
      );

      // Hovering tag #3 ("Spiders") updates tooltip to Visual AI reason
      pills[2].dispatchEvent(new MouseEvent('mouseenter'));
      tooltip = document.getElementById('ytai-tag-tooltip')!;
      expect(tooltip.querySelector('.ytai-tag-tooltip-heading')?.textContent).toBe(
        'Matched in Thumbnail (Visual AI)'
      );
      expect(tooltip.querySelector('.ytai-tag-tooltip-detail')?.textContent).toBe(
        'Visual match: "tarantula"'
      );

      // Clicking "Reveal anyway" while tooltip is open removes mask AND cleans up orphaned tooltip!
      mask.querySelector<HTMLButtonElement>('.ytai-btn')!.click();
      expect(hiddenCard.querySelector('.ytai-mask-overlay')).toBeNull();
      expect(document.getElementById('ytai-tag-tooltip')).toBeNull();

      // Filter + Highlighter conflict card stays in #feed-root (never enters Highlighted Shelf) and renders filter match tags + tooltips
      scanner.applyEvaluationResult({
        videoId: 'confVid0002',
        surface: 'feed',
        ruleSetHash: 'hash-hidden-tags',
        topFilter: fSpoilers,
        topHighlighter: {
          ruleId: 'h-anime',
          ruleName: 'Anime',
          ruleType: 'highlighter',
          score: 0.98,
          modality: 'exact_text',
          matchSource: 'title',
          matchedExcerpt: 'anime',
          glowColor: '#38bdf8',
        },
        allMatches: [fSpoilers, fLeaks],
        inferenceMs: 2,
        fromCache: false,
      });

      expect(document.getElementById('ytai-feed-highlight-shelf')).toBeNull();
      const conflictCard = document.getElementById('conflict-card-2')!;
      const conflictPills = [
        ...conflictCard.querySelectorAll<HTMLElement>('.ytai-mask-overlay .ytai-mask-rule-pill'),
      ];
      expect(conflictPills.map((p) => p.textContent)).toEqual([
        '98% · Spoilers',
        '84% · Leaks',
      ]);
    } finally {
      scanner.stop();
    }
  });

  it('retries unevaluated cards after reload and stops retrying once results arrive', () => {
    vi.useFakeTimers();
    const batches: string[][] = [];
    document.body.innerHTML = `
      <div id="feed-root">
        <div id="shelf-mount"></div>
        <ytd-rich-item-renderer id="reload-card-1">
          <a id="video-title-link" href="/watch?v=0rCwP6SnrmM" title="Naruto Shippuden Epic Fight">Naruto Shippuden Epic Fight</a>
          <ytd-channel-name><a href="/@animeclips">Anime Clips</a></ytd-channel-name>
        </ytd-rich-item-renderer>
      </div>
    `;

    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: YT_SELECTORS.feedCards,
      scanRootResolver: () => document.getElementById('feed-root'),
      mountResolver: () => document.getElementById('shelf-mount'),
      onRequestEvaluate: (videos) => {
        batches.push(videos.map((v) => v.videoId));
      },
    });

    try {
      scanner.start('hash-reload', true);
      expect(batches).toEqual([['0rCwP6SnrmM']]);

      // Simulate dropped initial evaluation during reload/worker restart: retry sweep fires at 2s
      vi.advanceTimersByTime(2000);
      expect(batches).toEqual([['0rCwP6SnrmM'], ['0rCwP6SnrmM']]);

      // Once a result arrives, the follow-up 4.5s retry sweep does nothing
      scanner.applyEvaluationResult({
        videoId: '0rCwP6SnrmM',
        surface: 'feed',
        ruleSetHash: 'hash-reload',
        topFilter: null,
        topHighlighter: null,
        allMatches: [],
        inferenceMs: 3,
        fromCache: false,
      });

      vi.advanceTimersByTime(10000);
      expect(batches).toEqual([['0rCwP6SnrmM'], ['0rCwP6SnrmM']]);
    } finally {
      scanner.stop();
      vi.useRealTimers();
    }
  });

  it('prefers active [role="main"] page roots and scans cards via refresh() after Back/Forward transitions', () => {
    window.history.replaceState({}, '', '/');
    document.body.innerHTML = `
      <ytd-browse id="stale-browse" style="display: none">
        <ytd-rich-item-renderer>
          <a id="video-title-link" href="/watch?v=staleVid001" title="Stale Hidden Card">Stale Hidden Card</a>
        </ytd-rich-item-renderer>
      </ytd-browse>
      <ytd-browse id="home-browse" role="main" hidden>
        <div id="shelf-mount"></div>
        <ytd-rich-item-renderer>
          <a id="video-title-link" href="/watch?v=backNav0001" title="Anime Returned After Back">Anime Returned After Back</a>
          <ytd-channel-name><a href="/@anime">Anime Hub</a></ytd-channel-name>
        </ytd-rich-item-renderer>
      </ytd-browse>
      <ytd-watch-flexy id="watch-page" hidden>
        <div id="related">
          <ytd-compact-video-renderer>
            <a id="video-title" href="/watch?v=sideVid0001" title="Sidebar Video">Sidebar Video</a>
          </ytd-compact-video-renderer>
        </div>
      </ytd-watch-flexy>
    `;

    // While transitioning via Back/Forward, hidden browse & watch pages return null scan roots
    expect(findFeedScanRoot()).toBeNull();
    expect(findSidebarScanRoot()).toBeNull();

    const batches: string[][] = [];
    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: YT_SELECTORS.feedCards,
      scanRootResolver: findFeedScanRoot,
      mountResolver: () => document.getElementById('shelf-mount'),
      onRequestEvaluate: (videos) => batches.push(videos.map((v) => v.videoId)),
    });

    try {
      // Simulate start() firing on popstate BEFORE YouTube removes [hidden] from ytd-browse
      scanner.start('hash-back-nav', true);
      expect(batches).toEqual([]);

      // Simulate YouTube revealing ytd-browse[role="main"] via style/attribute swap & firing yt-navigate-finish
      const homeBrowse = document.getElementById('home-browse')!;
      homeBrowse.removeAttribute('hidden');
      // Even if a stale non-main browse temporarily loses display:none, [role="main"] still wins
      document.getElementById('stale-browse')!.removeAttribute('style');
      expect((findFeedScanRoot() as Element | null)?.id).toBe('home-browse');

      scanner.refresh();
      expect(batches).toEqual([['backNav0001']]);

      // Unhiding ytd-watch-flexy makes #related discoverable for sidebar scanning
      document.getElementById('watch-page')!.removeAttribute('hidden');
      expect((findSidebarScanRoot() as Element | null)?.id).toBe('related');
    } finally {
      scanner.stop();
    }
  });

  it('rapidly polls hidden /results root after Back navigation and prevents Pass-1 unhide flicker on Pass-2 masked cards', () => {
    vi.useFakeTimers();
    window.history.replaceState({}, '', '/results?search_query=anime');
    document.body.innerHTML = `
      <ytd-search id="search-page" role="main" hidden>
        <div id="primary">
          <div id="contents">
            <ytd-video-renderer id="res-card-1">
              <a id="video-title" href="/watch?v=flickerVid1" title="Episode Review">Episode Review</a>
              <ytd-channel-name><a href="/@chan">Creator</a></ytd-channel-name>
            </ytd-video-renderer>
          </div>
        </div>
      </ytd-search>
    `;

    const batches: string[][] = [];
    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: YT_SELECTORS.feedCards,
      scanRootResolver: findFeedScanRoot,
      mountResolver: () => document.getElementById('primary'),
      onRequestEvaluate: (videos) => batches.push(videos.map((v) => v.videoId)),
    });

    try {
      // 1. Back navigation lands while <ytd-search> is still hidden -> fast 100ms poll discovers it immediately
      scanner.start('hash-results', true);
      expect(batches).toEqual([]);

      document.getElementById('search-page')!.removeAttribute('hidden');
      vi.advanceTimersByTime(100);
      expect(batches).toEqual([['flickerVid1']]);

      // 2. Card is hidden by Pass 2 (description/tags)
      scanner.applyEvaluationResult({
        videoId: 'flickerVid1',
        surface: 'feed',
        ruleSetHash: 'hash-results',
        topFilter: {
          ruleId: 'f-spoilers',
          ruleName: 'Spoilers',
          ruleType: 'filter',
          score: 0.85,
          modality: 'description_tags',
          matchSource: 'tag',
          matchedExcerpt: '#spoilers',
        },
        topHighlighter: null,
        allMatches: [
          {
            ruleId: 'f-spoilers',
            ruleName: 'Spoilers',
            ruleType: 'filter',
            score: 0.85,
            modality: 'description_tags',
            matchSource: 'tag',
            matchedExcerpt: '#spoilers',
          },
        ],
        inferenceMs: 4,
        fromCache: false,
      });

      const cardEl = document.getElementById('res-card-1')!;
      expect(cardEl.querySelector('[data-ytai-role="mask-overlay"]')).not.toBeNull();

      // 3. A subsequent Pass-1 result (topFilter: null) under the SAME ruleSetHash must NOT flash the card visible!
      scanner.applyEvaluationResult({
        videoId: 'flickerVid1',
        surface: 'feed',
        ruleSetHash: 'hash-results',
        topFilter: null,
        topHighlighter: null,
        allMatches: [],
        inferenceMs: 2,
        fromCache: false,
      });
      expect(cardEl.querySelector('[data-ytai-role="mask-overlay"]')).not.toBeNull();

      // 4. When rules genuinely change, unmasking works cleanly
      scanner.onRulesOrSettingsUpdated('hash-results-v2', true);
      scanner.applyEvaluationResult({
        videoId: 'flickerVid1',
        surface: 'feed',
        ruleSetHash: 'hash-results-v2',
        topFilter: null,
        topHighlighter: null,
        allMatches: [],
        inferenceMs: 2,
        fromCache: false,
      });
      expect(cardEl.querySelector('[data-ytai-role="mask-overlay"]')).toBeNull();
    } finally {
      scanner.stop();
      vi.useRealTimers();
    }
  });

  it('restores /results masks and Highlighted Shelf at 0ms when navigating Back from /watch and prioritizes viewport cards first', () => {
    window.history.replaceState({}, '', '/results?search_query=anime');
    document.body.innerHTML = `
      <ytd-search id="search-page" role="main">
        <div id="primary">
          <div id="contents">
            <ytd-video-renderer id="res-hidden">
              <a id="video-title" href="/watch?v=backHid0001" title="Spoilers Video">Spoilers Video</a>
              <ytd-channel-name><a href="/@chan">Creator</a></ytd-channel-name>
            </ytd-video-renderer>
            <ytd-video-renderer id="res-hl">
              <a id="video-title" href="/watch?v=backHl00002" title="Anime Top 10">Anime Top 10</a>
              <ytd-channel-name><a href="/@anime">Anime Hub</a></ytd-channel-name>
            </ytd-video-renderer>
          </div>
        </div>
      </ytd-search>
    `;

    const batches: string[][] = [];
    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: YT_SELECTORS.feedCards,
      scanRootResolver: findFeedScanRoot,
      mountResolver: findFeedShelfMountPoint,
      deduplicateOriginal: () => !isSearchResultsPage(),
      onRequestEvaluate: (videos) => batches.push(videos.map((v) => v.videoId)),
    });

    try {
      // 1. Initial visit to /results evaluates both cards
      scanner.start('hash-instant-back', true);
      expect(batches).toEqual([['backHid0001', 'backHl00002']]);

      scanner.applyEvaluationResult({
        videoId: 'backHid0001',
        surface: 'feed',
        ruleSetHash: 'hash-instant-back',
        topFilter: {
          ruleId: 'f-spoilers',
          ruleName: 'Spoilers',
          ruleType: 'filter',
          score: 0.96,
          modality: 'exact_text',
          matchSource: 'title',
          matchedExcerpt: 'spoilers',
        },
        topHighlighter: null,
        allMatches: [
          {
            ruleId: 'f-spoilers',
            ruleName: 'Spoilers',
            ruleType: 'filter',
            score: 0.96,
            modality: 'exact_text',
            matchSource: 'title',
            matchedExcerpt: 'spoilers',
          },
        ],
        inferenceMs: 2,
        fromCache: false,
      });
      scanner.applyEvaluationResult({
        videoId: 'backHl00002',
        surface: 'feed',
        ruleSetHash: 'hash-instant-back',
        topFilter: null,
        topHighlighter: {
          ruleId: 'h-anime',
          ruleName: 'Anime',
          ruleType: 'highlighter',
          score: 0.98,
          modality: 'exact_text',
          matchSource: 'title',
          matchedExcerpt: 'anime',
          glowColor: '#38bdf8',
        },
        allMatches: [
          {
            ruleId: 'h-anime',
            ruleName: 'Anime',
            ruleType: 'highlighter',
            score: 0.98,
            modality: 'exact_text',
            matchSource: 'title',
            matchedExcerpt: 'anime',
            glowColor: '#38bdf8',
          },
        ],
        inferenceMs: 2,
        fromCache: false,
      });

      // 2. User clicks a video -> /watch (stop restores relocated card & removes overlays & shelf)
      scanner.stop();
      expect(document.getElementById('res-hidden')!.querySelector('[data-ytai-role="mask-overlay"]')).toBeNull();
      expect(document.getElementById('ytai-feed-highlight-shelf')).toBeNull();
      expect(document.getElementById('res-hl')!.parentElement?.id).toBe('contents');

      // 3. User clicks Back to /results -> BOTH mask and Highlighted Shelf restore at 0ms with ZERO worker calls!
      batches.length = 0;
      scanner.start('hash-instant-back', true);
      expect(batches).toEqual([]);
      expect(document.getElementById('res-hidden')!.querySelector('[data-ytai-role="mask-overlay"]')).not.toBeNull();
      const restoredShelf = document.getElementById('ytai-feed-highlight-shelf')!;
      expect(restoredShelf).not.toBeNull();
      expect(document.getElementById('res-hl')!.getAttribute('data-ytai-relocated')).toBe('true');
      expect(restoredShelf.contains(document.getElementById('res-hl')!)).toBe(true);

      // 4. Editing rules clears the local cache and re-evaluates fresh (including relocated shelf cards)
      scanner.onRulesOrSettingsUpdated('hash-instant-back-v2', true);
      expect(batches).toHaveLength(1);
      expect(new Set(batches[0])).toEqual(new Set(['backHid0001', 'backHl00002']));
    } finally {
      scanner.stop();
      window.history.replaceState({}, '', '/');
    }
  });

  it('prevents quadratic re-queue storms while scrolling /results and re-evaluates lazy-hydrated playlist seedVideoId', () => {
    vi.useFakeTimers();
    window.history.replaceState({}, '', '/results?search_query=music+videos');
    const batches: VideoCardInput[][] = [];

    document.body.innerHTML = `
      <ytd-search role="main">
        <div id="primary">
          <ytd-section-list-renderer>
            <div id="contents">
              <ytd-video-renderer id="scroll-card-1">
                <a id="video-title" href="/watch?v=musicVid001" title="P!nk - Just Give Me A Reason">P!nk - Just Give Me A Reason</a>
                <ytd-channel-name><a href="/@pink">P!NK</a></ytd-channel-name>
              </ytd-video-renderer>
              <ytd-playlist-renderer id="lazy-pl-1">
                <a id="video-title" href="/playlist?list=PLmusicMix99" title="Top Pop Hits 2026">Top Pop Hits 2026</a>
                <ytd-channel-name><a href="/@pop">Pop Hits</a></ytd-channel-name>
                <img id="img" src="" />
              </ytd-playlist-renderer>
            </div>
          </ytd-section-list-renderer>
        </div>
      </ytd-search>
    `;

    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: YT_SELECTORS.feedCards,
      scanRootResolver: findFeedScanRoot,
      mountResolver: findFeedShelfMountPoint,
      deduplicateOriginal: () => !isSearchResultsPage(),
      onRequestEvaluate: (videos) => {
        batches.push(videos.map((v) => ({ ...v })));
      },
    });

    try {
      scanner.start('hash-scroll', true);
      expect(batches.map((b) => b.map((v) => v.videoId))).toEqual([
        ['musicVid001', 'pl:PLmusicMix99'],
      ]);
      expect(batches[0][1].seedVideoId).toBeUndefined();

      // Simulate rapid scroll ticks & DOM insertions while worker is still evaluating batch 1:
      // already in-flight cards MUST NOT be re-sent on every 180ms tick!
      const contents = document.getElementById('contents')!;
      const card2 = document.createElement('ytd-video-renderer');
      card2.innerHTML = `
        <a id="video-title" href="/watch?v=musicVid002" title="Adele - Easy On Me">Adele - Easy On Me</a>
        <ytd-channel-name><a href="/@adele">Adele</a></ytd-channel-name>
      `;
      contents.appendChild(card2);
      scanner.scanNow();
      expect(batches.map((b) => b.map((v) => v.videoId))).toEqual([
        ['musicVid001', 'pl:PLmusicMix99'],
        ['musicVid002'],
      ]);

      // Another scroll scan 200ms later with no changes dispatches ZERO duplicate jobs
      vi.advanceTimersByTime(200);
      scanner.scanNow();
      expect(batches.length).toBe(2);

      // Once YouTube lazy-loads the playlist card's thumbnail URL, seedVideoId hydrates and re-queues!
      const plImg = document.querySelector<HTMLImageElement>('#lazy-pl-1 img#img')!;
      plImg.setAttribute('src', 'https://i.ytimg.com/vi/OpQFFLBMEPI/mqdefault.jpg');
      scanner.scanNow();
      expect(batches.length).toBe(3);
      expect(batches[2].map((v) => v.videoId)).toEqual(['pl:PLmusicMix99']);
      expect(batches[2][0].seedVideoId).toBe('OpQFFLBMEPI');
    } finally {
      scanner.stop();
      vi.useRealTimers();
      window.history.replaceState({}, '', '/');
    }
  });

  it('propagates Watch category into metadata evaluation and ignores stale head meta[name="keywords"] across SPA navigations', () => {
    window.history.replaceState({}, '', '/watch?v=r-6570POcTg');
    document.head.innerHTML = `<meta name="keywords" content="stale_previous_video_tag_1, stale_tag_2">`;
    document.body.innerHTML = `
      <div id="movie_player"><video class="html5-main-video"></video></div>
      <ytd-watch-metadata>
        <h1><yt-formatted-string>Just Give Me A Reason (Lyrics) - P!nk</yt-formatted-string></h1>
        <ytd-channel-name><a href="/@melomosaic">Melo Mosaic</a></ytd-channel-name>
        <div id="description-inline-expander"><yt-attributed-string>Right from the start, you were a thief, you stole my heart and I your willing victim. Just give me a reason just a little bit is enough.</yt-attributed-string></div>
      </ytd-watch-metadata>
    `;

    const evaluated: VideoCardInput[] = [];
    const monitor = new WatchPageMonitor({
      onWatchContext: () => {},
      onEvaluateMetadata: (v) => evaluated.push({ ...v, tags: v.tags ? [...v.tags] : undefined }),
      onCaptionTracks: () => {},
      onCaptionPayload: () => {},
      onCaptionCues: () => {},
      onRecheckCaptions: () => {},
      onLiveCaptionText: () => {},
      onSampleFrame: () => {},
      onRecordWatchPause: () => {},
    });

    try {
      monitor.start({ ...DEFAULT_SETTINGS, masterEnabled: true }, 'hash-watch-music');
      expect(evaluated.length).toBe(1);
      // Stale <meta name="keywords"> from an earlier SPA route must NOT pollute Watch metadata
      expect(evaluated[0].tags).toBeUndefined();
      expect(evaluated[0].category).toBeUndefined();

      // MAIN-world Content-ID / player metadata delivers authoritative Music category + tags
      monitor.ingestVideoMeta('r-6570POcTg', {
        category: 'Music',
        tags: ['just give me a reason lyrics'],
      });
      expect(evaluated.length).toBe(2);
      expect(evaluated[1].category).toBe('Music');
      expect(evaluated[1].tags).toEqual(['just give me a reason lyrics', 'Music']);
    } finally {
      monitor.stop();
      document.head.innerHTML = '';
      window.history.replaceState({}, '', '/');
    }
  });

  it('upgrades visible Watch Pause Overlay score when a higher-confidence match arrives without double-counting watchPauses', () => {
    window.history.replaceState({}, '', '/watch?v=nJN1L3gyyC4');
    document.body.innerHTML = `
      <div id="movie_player"><video class="html5-main-video"></video></div>
      <ytd-watch-metadata>
        <h1><yt-formatted-string>Itachi Making Boiled Eggs While Using The Sharingan!</yt-formatted-string></h1>
        <ytd-channel-name><a href="/@hataco">Hataco</a></ytd-channel-name>
      </ytd-watch-metadata>
    `;

    let pauseCount = 0;
    const monitor = new WatchPageMonitor({
      onWatchContext: () => {},
      onEvaluateMetadata: () => {},
      onCaptionTracks: () => {},
      onCaptionPayload: () => {},
      onCaptionCues: () => {},
      onRecheckCaptions: () => {},
      onLiveCaptionText: () => {},
      onSampleFrame: () => {},
      onRecordWatchPause: () => {
        pauseCount++;
      },
    });

    try {
      monitor.start({ ...DEFAULT_SETTINGS, masterEnabled: true }, 'hash-watch-upgrade');

      // 1. Metadata/keyframe match arrives first at 68%
      monitor.onMetadataEvaluationResult({
        videoId: 'nJN1L3gyyC4',
        surface: 'watch',
        ruleSetHash: 'hash-watch-upgrade',
        topFilter: {
          ruleId: 'r-anime',
          ruleName: 'anime',
          ruleType: 'filter',
          score: 0.68,
          modality: 'visual_thumbnail',
          matchSource: 'thumbnail',
          matchDetail: 'Video keyframe',
        },
        topHighlighter: null,
        allMatches: [],
        inferenceMs: 5,
        fromCache: false,
      });

      expect(pauseCount).toBe(1);
      expect(document.querySelector('[data-ytai-role="watch-overlay"]')?.textContent).toContain(
        '68%'
      );

      // 2. Live video frame arrives moments later at 84% -> overlay upgrades to 84% without incrementing pauseCount
      monitor.onFrameMatchResult('nJN1L3gyyC4', {
        ruleId: 'r-anime',
        ruleName: 'anime',
        ruleType: 'filter',
        score: 0.84,
        modality: 'video_frame',
        matchSource: 'video_frame',
      });

      expect(pauseCount).toBe(1);
      expect(document.querySelector('[data-ytai-role="watch-overlay"]')?.textContent).toContain(
        '84%'
      );
    } finally {
      monitor.stop();
      window.history.replaceState({}, '', '/');
    }
  });

  it('extractCardInput classifies cards with music-note overlays, Artist badges, data-ytai-music, or single-track RD radio links as Music', () => {
    document.body.innerHTML = `
      <div id="grid">
        <ytd-video-renderer id="card-note">
          <a id="video-title" href="/watch?v=pmanD_s7G3U">Demon Slayer | OP | "Gurenge" by LiSA HD</a>
          <ytd-channel-name><a href="/@animelab">animelab</a></ytd-channel-name>
          <ytd-thumbnail-overlay-time-status-renderer overlay-style="MUSIC"><span id="text">1:31</span></ytd-thumbnail-overlay-time-status-renderer>
        </ytd-video-renderer>
        <ytd-video-renderer id="card-stamped" data-ytai-music="r6570POcTg0">
          <a id="video-title" href="/watch?v=r6570POcTg0">Uploaded Fan AMV Track</a>
          <ytd-channel-name><a href="/@uploader">Uploader</a></ytd-channel-name>
        </ytd-video-renderer>
        <ytd-video-renderer id="card-rd-link">
          <a id="video-title" href="/watch?v=tLQLa6lM3Us&list=RDtLQLa6lM3Us&start_radio=1">Aimer - Zankyosanka</a>
          <ytd-channel-name><a href="/@aimer" aria-label="Official Artist Channel">Aimer</a></ytd-channel-name>
        </ytd-video-renderer>
        <ytd-video-renderer id="card-regular">
          <a id="video-title" href="/watch?v=n53gUiJDmXo">Demon Slayer Episode 1</a>
          <ytd-channel-name><a href="/@crunchyroll">Crunchyroll</a></ytd-channel-name>
        </ytd-video-renderer>
      </div>
    `;

    const c1 = extractCardInput(document.getElementById('card-note')!, 'feed', 0)!;
    expect(c1.category).toBe('Music');
    expect(c1.tags).toContain('Music');

    const c2 = extractCardInput(document.getElementById('card-stamped')!, 'feed', 1)!;
    expect(c2.category).toBe('Music');
    expect(c2.tags).toContain('Music');

    const c3 = extractCardInput(document.getElementById('card-rd-link')!, 'feed', 2)!;
    expect(c3.category).toBe('Music');
    expect(c3.tags).toContain('Music');

    const c4 = extractCardInput(document.getElementById('card-regular')!, 'feed', 3)!;
    expect(c4.category).toBeUndefined();
    expect(c4.tags ?? []).not.toContain('Music');
  });

  it('distinguishes single-track RD music videos from Mix lockupViewModels, derives RD seedVideoId, and reads nested data-ytai-music', () => {
    document.body.innerHTML = `
      <div id="results">
        <ytd-video-renderer id="single-rd-no-artist-badge">
          <a id="video-title" href="/watch?v=W3_c4-4OMbM&list=RDW3_c4-4OMbM&start_radio=1&pp=ygUY">Six Days (Remix)</a>
          <ytd-channel-name><a href="/@djshadow">djshadow</a></ytd-channel-name>
        </ytd-video-renderer>
        <yt-lockup-view-model id="mix-lockup-search">
          <a class="yt-lockup-view-model__content-image" href="/watch?v=W3_c4-4OMbM&list=RDW3_c4-4OMbM&start_radio=1">
            <yt-collection-thumbnail-view-model></yt-collection-thumbnail-view-model>
          </a>
          <h3><a class="yt-lockup-metadata-view-model__title" href="/watch?v=W3_c4-4OMbM&list=RDW3_c4-4OMbM&start_radio=1">Mix - Six Days (Remix)</a></h3>
          <yt-content-metadata-view-model>
            <div class="ytContentMetadataViewModelMetadataRow"><span>Linkin Park, Djo, TobyMac, and more</span></div>
          </yt-content-metadata-view-model>
        </yt-lockup-view-model>
        <ytd-rich-item-renderer id="home-mix-stack">
          <yt-lockup-view-model data-ytai-music-mix="W3_c4-4OMbM">
            <yt-collections-stack-view-model></yt-collections-stack-view-model>
            <h3><a href="/playlist?list=RDW3_c4-4OMbM">Mix - Six Days (Remix)</a></h3>
          </yt-lockup-view-model>
        </ytd-rich-item-renderer>
        <ytd-rich-item-renderer id="home-nested-music">
          <yt-lockup-view-model data-ytai-music="IvbabvLutxk">
            <h3><a href="/watch?v=IvbabvLutxk">Your Woman</a></h3>
            <yt-content-metadata-view-model>
              <div class="ytContentMetadataViewModelMetadataRow"><span>White Town</span></div>
            </yt-content-metadata-view-model>
          </yt-lockup-view-model>
        </ytd-rich-item-renderer>
      </div>
    `;

    // Single-video card with list=RD<vid>&start_radio=1 is a single music track (NOT a Mix!)
    const singleTrack = extractCardInput(document.getElementById('single-rd-no-artist-badge')!, 'feed', 0)!;
    expect(singleTrack.videoId).toBe('W3_c4-4OMbM');
    expect(singleTrack.isMix).toBeUndefined();
    expect(singleTrack.category).toBe('Music');
    expect(singleTrack.isOfficialMusicTrack).toBe(true);

    // Search Mix lockupViewModel gets dedicated mix:RD... key and seedVideoId for Pass 2 enrichment
    const mixLockup = extractCardInput(document.getElementById('mix-lockup-search')!, 'feed', 1)!;
    expect(mixLockup.videoId).toBe('mix:RDW3_c4-4OMbM');
    expect(mixLockup.seedVideoId).toBe('W3_c4-4OMbM');
    expect(mixLockup.isMix).toBe(true);
    expect(mixLockup.tags).toContain('Mix');

    // Home yt-collections-stack-view-model Mix derives seedVideoId from RD<11-char> even on /playlist?list=
    const homeMix = extractCardInput(document.getElementById('home-mix-stack')!, 'feed', 2)!;
    expect(homeMix.videoId).toBe('mix:RDW3_c4-4OMbM');
    expect(homeMix.seedVideoId).toBe('W3_c4-4OMbM');
    expect(homeMix.isMix).toBe(true);
    expect(homeMix.category).toBe('Music');

    // Nested data-ytai-music="1" on inner yt-lockup-view-model propagates to outer ytd-rich-item-renderer
    const nestedMusic = extractCardInput(document.getElementById('home-nested-music')!, 'feed', 3)!;
    expect(nestedMusic.videoId).toBe('IvbabvLutxk');
    expect(nestedMusic.category).toBe('Music');
    expect(nestedMusic.isOfficialMusicTrack).toBe(true);
  });

  it('preserves Pass 2 category/description highlighter matches when a Pass 1 rescan returns empty under the same ruleSetHash', () => {
    document.body.innerHTML = `
      <ytd-browse role="main">
        <ytd-rich-grid-renderer>
          <ytd-rich-item-renderer id="yw-card">
            <a id="video-title-link" href="/watch?v=IvbabvLutxk">Your Woman</a>
            <ytd-channel-name><a href="/@whitetown">White Town</a></ytd-channel-name>
          </ytd-rich-item-renderer>
        </ytd-rich-grid-renderer>
      </ytd-browse>
    `;

    const requested: VideoCardInput[][] = [];
    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: YT_SELECTORS.feedCards,
      scanRootResolver: findFeedScanRoot,
      mountResolver: findFeedShelfMountPoint,
      onRequestEvaluate: (batch) => requested.push(batch),
    });

    try {
      scanner.start('hash-music-1', true);
      expect(requested.flat().map((v) => v.videoId)).toContain('IvbabvLutxk');

      // Pass 2A resolves Category: Music highlighter match -> enters Highlighted Shelf
      scanner.applyEvaluationResult({
        videoId: 'IvbabvLutxk',
        surface: 'feed',
        ruleSetHash: 'hash-music-1',
        topFilter: null,
        topHighlighter: {
          ruleId: 'r-music',
          ruleName: 'Music',
          ruleType: 'highlighter',
          score: 0.92,
          modality: 'description_tags',
          matchSource: 'category',
          matchedExcerpt: 'Music',
          glowColor: '#38bdf8',
        },
        allMatches: [
          {
            ruleId: 'r-music',
            ruleName: 'Music',
            ruleType: 'highlighter',
            score: 0.92,
            modality: 'description_tags',
            matchSource: 'category',
            matchedExcerpt: 'Music',
            glowColor: '#38bdf8',
          },
        ],
        inferenceMs: 3,
        fromCache: false,
      });

      expect(document.querySelector('#ytai-feed-highlight-shelf .ytai-shelf-card')).not.toBeNull();

      // A later Pass 1 rescan (e.g. DOM hydration or SW cold wake) arrives empty under same hash ->
      // Pass 2 highlighter match MUST remain intact in the shelf!
      scanner.applyEvaluationResult({
        videoId: 'IvbabvLutxk',
        surface: 'feed',
        ruleSetHash: 'hash-music-1',
        topFilter: null,
        topHighlighter: null,
        allMatches: [],
        inferenceMs: 1,
        fromCache: false,
      });

      const shelfCard = document.querySelector('#ytai-feed-highlight-shelf .ytai-shelf-card');
      expect(shelfCard).not.toBeNull();
      expect(shelfCard?.getAttribute('data-ytai-video-id')).toBe('IvbabvLutxk');
    } finally {
      scanner.stop();
    }
  });

  it('rejects stale data-ytai-music, legacy "1", and hidden MUSIC overlays on recycled Back/Forward cards', () => {
    document.body.innerHTML = `
      <div id="grid">
        <ytd-rich-item-renderer id="recycled-stale-id" data-ytai-music="IvbabvLutxk">
          <yt-lockup-view-model data-ytai-music="IvbabvLutxk">
            <h3><a href="/watch?v=gameVid1234">Elden Ring Boss Guide</a></h3>
            <yt-content-metadata-view-model>
              <div class="ytContentMetadataViewModelMetadataRow"><span>Gaming Channel</span></div>
            </yt-content-metadata-view-model>
          </yt-lockup-view-model>
        </ytd-rich-item-renderer>
        <ytd-video-renderer id="recycled-legacy-flag" data-ytai-music="1">
          <a id="video-title" href="/watch?v=cookVid1234">Homemade Pasta Recipe</a>
          <ytd-channel-name><a href="/@chef">Chef</a></ytd-channel-name>
        </ytd-video-renderer>
        <ytd-video-renderer id="recycled-hidden-badge">
          <a id="video-title" href="/watch?v=techVid1234">Linux Kernel 7.0 Explained</a>
          <ytd-channel-name><a href="/@tech">Tech Talk</a></ytd-channel-name>
          <ytd-thumbnail-overlay-time-status-renderer overlay-style="MUSIC" hidden><span id="text">3:20</span></ytd-thumbnail-overlay-time-status-renderer>
        </ytd-video-renderer>
        <ytd-rich-item-renderer id="recycled-stale-mix" data-ytai-music-mix="W3_c4-4OMbM">
          <yt-lockup-view-model>
            <yt-collection-thumbnail-view-model></yt-collection-thumbnail-view-model>
            <h3><a href="/watch?v=podVid12345&list=RDpodVid12345&start_radio=1">Mix - Tech Podcasts</a></h3>
          </yt-lockup-view-model>
        </ytd-rich-item-renderer>
      </div>
    `;

    const c1 = extractCardInput(document.getElementById('recycled-stale-id')!, 'feed', 0)!;
    expect(c1.videoId).toBe('gameVid1234');
    expect(c1.category).toBeUndefined();
    expect(c1.isOfficialMusicTrack).toBeUndefined();
    expect(c1.tags ?? []).not.toContain('Music');

    const c2 = extractCardInput(document.getElementById('recycled-legacy-flag')!, 'feed', 1)!;
    expect(c2.videoId).toBe('cookVid1234');
    expect(c2.category).toBeUndefined();
    expect(c2.isOfficialMusicTrack).toBeUndefined();

    const c3 = extractCardInput(document.getElementById('recycled-hidden-badge')!, 'feed', 2)!;
    expect(c3.videoId).toBe('techVid1234');
    expect(c3.category).toBeUndefined();
    expect(c3.isOfficialMusicTrack).toBeUndefined();

    const c4 = extractCardInput(document.getElementById('recycled-stale-mix')!, 'feed', 3)!;
    expect(c4.videoId).toBe('mix:RDpodVid12345');
    expect(c4.category).toBeUndefined();
    expect(c4.isOfficialMusicTrack).toBeUndefined();
  });

  it('clears stale match when a recycled card updates its title/category during Back/Forward hydration', () => {
    document.body.innerHTML = `
      <ytd-browse role="main">
        <ytd-rich-grid-renderer>
          <ytd-rich-item-renderer id="slot-1">
            <a id="video-title-link" href="/watch?v=techVid9999">Old Music Title</a>
            <ytd-channel-name><a href="/@band">Band</a></ytd-channel-name>
          </ytd-rich-item-renderer>
        </ytd-rich-grid-renderer>
      </ytd-browse>
    `;

    const requested: VideoCardInput[][] = [];
    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: YT_SELECTORS.feedCards,
      scanRootResolver: findFeedScanRoot,
      mountResolver: findFeedShelfMountPoint,
      onRequestEvaluate: (batch) => requested.push(batch),
    });

    try {
      scanner.start('hash-m2', true);
      // Suppose pre-hydration scan falsely matched Category: Music
      scanner.applyEvaluationResult({
        videoId: 'techVid9999',
        surface: 'feed',
        ruleSetHash: 'hash-m2',
        topFilter: null,
        topHighlighter: {
          ruleId: 'r-music',
          ruleName: 'Music',
          ruleType: 'highlighter',
          score: 0.92,
          modality: 'description_tags',
          matchSource: 'category',
          matchedExcerpt: 'Music',
        },
        allMatches: [
          {
            ruleId: 'r-music',
            ruleName: 'Music',
            ruleType: 'highlighter',
            score: 0.92,
            modality: 'description_tags',
            matchSource: 'category',
            matchedExcerpt: 'Music',
          },
        ],
        inferenceMs: 2,
        fromCache: false,
      });
      expect(document.querySelector('#ytai-feed-highlight-shelf .ytai-shelf-card')).not.toBeNull();

      // Polymer finishes binding the real non-music title on the same element -> metadataChanged!
      const titleLink = document.querySelector('#slot-1 a#video-title-link')!;
      titleLink.textContent = 'Building a Compiler in Rust';
      scanner.scanNow();

      // Clean re-evaluation arrives with empty matches -> MUST remove the stale false positive!
      scanner.applyEvaluationResult({
        videoId: 'techVid9999',
        surface: 'feed',
        ruleSetHash: 'hash-m2',
        topFilter: null,
        topHighlighter: null,
        allMatches: [],
        inferenceMs: 2,
        fromCache: false,
      });
      expect(document.querySelector('#ytai-feed-highlight-shelf .ytai-shelf-card')).toBeNull();
    } finally {
      scanner.stop();
    }
  });

  it('classifies Explore hubs (Music, Gaming, Podcasts) and creator channel pages as feed and extracts grid radio/playlist cards', () => {
    expect(classifyYouTubeRoute('/channel/UC-9-kyTW8ZkZNDHQJ6FgpwQ')).toBe('feed');
    expect(classifyYouTubeRoute('/gaming')).toBe('feed');
    expect(classifyYouTubeRoute('/podcasts')).toBe('feed');
    expect(classifyYouTubeRoute('/news')).toBe('feed');
    expect(classifyYouTubeRoute('/sports')).toBe('feed');
    expect(classifyYouTubeRoute('/@WhiteTown')).toBe('feed');
    expect(classifyYouTubeRoute('/@WhiteTown/videos')).toBe('feed');
    expect(classifyYouTubeRoute('/@WhiteTown/shorts')).toBe('feed');
    expect(classifyYouTubeRoute('/c/SomeCreator')).toBe('feed');
    expect(classifyYouTubeRoute('/user/ClassicChannel')).toBe('feed');
    expect(classifyYouTubeRoute('/watch')).toBe('watch');
    expect(classifyYouTubeRoute('/shorts/abc12345678')).toBe('shorts');
    expect(classifyYouTubeRoute('/account')).toBe('other');

    document.body.innerHTML = `
      <ytd-browse role="main">
        <ytd-section-list-renderer>
          <ytd-grid-radio-renderer id="explore-mix">
            <a id="video-title" href="/watch?v=w6LbRZTqkik&list=RDw6LbRZTqkik&start_radio=1">Mix - Music Hit</a>
            <div id="byline-container"><yt-formatted-string>Artist A, Artist B</yt-formatted-string></div>
          </ytd-grid-radio-renderer>
          <ytd-grid-playlist-renderer id="explore-pl">
            <a id="video-title" href="/playlist?list=PLmusicExplore2026">Top Hits</a>
            <img id="img" src="https://i.ytimg.com/vi/w6LbRZTqkik/mqdefault.jpg" />
          </ytd-grid-playlist-renderer>
        </ytd-section-list-renderer>
      </ytd-browse>
    `;

    const gridMix = extractCardInput(document.getElementById('explore-mix')!, 'feed', 2)!;
    expect(gridMix.videoId).toBe('mix:RDw6LbRZTqkik');
    expect(gridMix.seedVideoId).toBe('w6LbRZTqkik');
    expect(gridMix.isMix).toBe(true);

    const gridPl = extractCardInput(document.getElementById('explore-pl')!, 'feed', 2)!;
    expect(gridPl.videoId).toBe('pl:PLmusicExplore2026');
    expect(gridPl.seedVideoId).toBe('w6LbRZTqkik');
  });

  it('promotes off-screen unmatched cards awaiting visual evaluation when scrolled into viewport, and stops once markVisualEvaluated is received', () => {
    document.body.innerHTML = `
      <ytd-browse role="main">
        <div id="feed-root">
          <ytd-rich-item-renderer id="anime-card">
            <a id="video-title-link" href="/watch?v=STM1CP0i0Ao" title="Giyu x Shinobu Fan Story">Giyu x Shinobu Fan Story</a>
            <ytd-channel-name><a href="/@demonfan">DemonFan</a></ytd-channel-name>
          </ytd-rich-item-renderer>
        </div>
      </ytd-browse>
    `;

    const cardEl = document.getElementById('anime-card')!;
    let isNearViewport = false;
    cardEl.getBoundingClientRect = () =>
      (isNearViewport
        ? { top: 100, bottom: 320, left: 0, right: 320, width: 320, height: 220 }
        : { top: 3000, bottom: 3220, left: 0, right: 320, width: 320, height: 220 }) as DOMRect;

    const dispatched: VideoCardInput[] = [];
    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: 'ytd-rich-item-renderer',
      scanRootResolver: findFeedScanRoot,
      mountResolver: () => document.getElementById('feed-root'),
      onRequestEvaluate: (batch) => dispatched.push(...batch),
    });

    try {
      scanner.start('hash-anime', true);
      expect(dispatched).toHaveLength(1);
      expect(dispatched[0].videoId).toBe('STM1CP0i0Ao');
      expect(dispatched[0].priority).toBe(3);

      // Pass 1 text completes with no match and visualEvaluated = false (visual still pending)
      scanner.applyEvaluationResult({
        videoId: 'STM1CP0i0Ao',
        surface: 'feed',
        ruleSetHash: 'hash-anime',
        topFilter: null,
        topHighlighter: null,
        allMatches: [],
        inferenceMs: 12,
        fromCache: false,
        visualEvaluated: false,
      });

      // Rescan while still off-screen -> no duplicate dispatch
      scanner.scanNow();
      expect(dispatched).toHaveLength(1);

      // User scrolls onto the card -> priority drops 3 -> 1 -> MUST promote to SW!
      isNearViewport = true;
      scanner.scanNow();
      expect(dispatched).toHaveLength(2);
      expect(dispatched[1].videoId).toBe('STM1CP0i0Ao');
      expect(dispatched[1].priority).toBe(1);

      // Visual check finishes cleanly without match -> markVisualEvaluated
      scanner.markVisualEvaluated('STM1CP0i0Ao', 'hash-anime');

      // Scroll away and back into viewport -> MUST NOT re-dispatch once visual is complete!
      isNearViewport = false;
      scanner.scanNow();
      isNearViewport = true;
      scanner.scanNow();
      expect(dispatched).toHaveLength(2);
    } finally {
      scanner.stop();
    }
  });

  it('invokes onFilterChipChanged when switching Home filter chips without firing on initial scan', () => {
    document.body.innerHTML = `
      <ytd-browse role="main">
        <ytd-feed-filter-chip-bar-renderer>
          <yt-chip-cloud-chip-renderer id="chip-all" selected>All</yt-chip-cloud-chip-renderer>
          <yt-chip-cloud-chip-renderer id="chip-anime">Anime</yt-chip-cloud-chip-renderer>
        </ytd-feed-filter-chip-bar-renderer>
        <div id="feed-root">
          <ytd-rich-item-renderer>
            <a id="video-title-link" href="/watch?v=cSO7dFFtJL0" title="Demon Slayer Ending">Demon Slayer Ending</a>
          </ytd-rich-item-renderer>
        </div>
      </ytd-browse>
    `;

    let chipChangeCount = 0;
    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: 'ytd-rich-item-renderer',
      scanRootResolver: findFeedScanRoot,
      mountResolver: () => document.getElementById('feed-root'),
      onRequestEvaluate: () => {},
      onFilterChipChanged: () => {
        chipChangeCount++;
      },
    });

    try {
      scanner.start('hash-chip', true);
      expect(chipChangeCount).toBe(0);

      // Switching active chip from All -> Anime fires onFilterChipChanged once
      document.getElementById('chip-all')!.removeAttribute('selected');
      document.getElementById('chip-anime')!.setAttribute('selected', '');
      scanner.scanNow();
      expect(chipChangeCount).toBe(1);

      // Repeated scan on the same chip does not fire again
      scanner.scanNow();
      expect(chipChangeCount).toBe(1);
    } finally {
      scanner.stop();
    }
  });

  it('extracts channelName from modern Home yt-lockup-view-model even when channel link sits inside MetadataRowWrap or follows an empty avatar anchor', () => {
    document.body.innerHTML = `
      <ytd-rich-item-renderer id="home-wrapped-link-card">
        <yt-lockup-view-model>
          <a href="/watch?v=STM1CP0i0Ao"><h3>Giyu x Shinobu Fan Story</h3></a>
          <yt-lockup-metadata-view-model>
            <yt-decorated-avatar-view-model>
              <a href="/@AnimeStoryKR"><img src="https://yt3.ggpht.com/avatar.jpg" /></a>
            </yt-decorated-avatar-view-model>
            <yt-content-metadata-view-model class="ytContentMetadataViewModelHost">
              <div class="ytContentMetadataViewModelMetadataRow ytContentMetadataViewModelMetadataRowWrap">
                <span class="ytAttributedStringHost">
                  <a class="yt-core-attributed-string__link" href="/@AnimeStoryKR">AnimeStoryKR</a>
                </span>
              </div>
              <div class="ytContentMetadataViewModelMetadataRow ytContentMetadataViewModelMetadataRowWrap">
                <span class="ytAttributedStringHost">245K views · 3 days ago</span>
              </div>
            </yt-content-metadata-view-model>
          </yt-lockup-metadata-view-model>
        </yt-lockup-view-model>
      </ytd-rich-item-renderer>

      <ytd-rich-item-renderer id="home-two-row-wrap-span-card">
        <yt-lockup-view-model>
          <a href="/watch?v=NpJhPiTpkVk"><h3>Sasuke Vs Itachi Full Fight</h3></a>
          <yt-content-metadata-view-model class="ytContentMetadataViewModelHost">
            <div class="ytContentMetadataViewModelMetadataRow ytContentMetadataViewModelMetadataRowWrap">
              <span class="ytAttributedStringHost">Shinobi Clips</span>
            </div>
            <div class="ytContentMetadataViewModelMetadataRow ytContentMetadataViewModelMetadataRowWrap">
              <span class="ytAttributedStringHost">1.2M views · 2 weeks ago</span>
            </div>
          </yt-content-metadata-view-model>
        </yt-lockup-view-model>
      </ytd-rich-item-renderer>
    `;

    const wrappedLinkCard = extractCardInput(
      document.getElementById('home-wrapped-link-card')!,
      'feed',
      2
    );
    expect(wrappedLinkCard?.channelName).toBe('AnimeStoryKR');

    const twoRowSpanCard = extractCardInput(
      document.getElementById('home-two-row-wrap-span-card')!,
      'feed',
      2
    );
    expect(twoRowSpanCard?.channelName).toBe('Shinobi Clips');
  });

  it('applies a rose revealed-blocked highlight with top-right Hide re-hide chip on Feed cards and keeps live page stats aligned with rules', () => {
    document.body.innerHTML = `
      <ytd-browse role="main">
        <div id="mount"></div>
        <div id="grid">
          <ytd-rich-item-renderer id="card-block">
            <a id="video-title-link" href="/watch?v=blkCard0001">Spoiler Finale Leaked</a>
            <ytd-channel-name><a href="/@leaks">Leaks</a></ytd-channel-name>
          </ytd-rich-item-renderer>
          <ytd-rich-item-renderer id="card-hl">
            <a id="video-title-link" href="/watch?v=hlCard00002">Woodworking Desk Build</a>
            <ytd-channel-name><a href="/@craft">Craft</a></ytd-channel-name>
          </ytd-rich-item-renderer>
          <ytd-rich-item-renderer id="card-conflict">
            <a id="video-title-link" href="/watch?v=cnfCard0003">Woodworking Spoiler Finale</a>
            <ytd-channel-name><a href="/@craft">Craft</a></ytd-channel-name>
          </ytd-rich-item-renderer>
        </div>
      </ytd-browse>
    `;

    let statsNotifications = 0;
    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: 'ytd-rich-item-renderer',
      mountResolver: () => document.getElementById('mount'),
      onRequestEvaluate: () => {},
      onPageStatsChanged: () => {
        statsNotifications++;
      },
    });

    try {
      scanner.start('hash-reveal-rehide', true);

      const filterMatch = {
        ruleId: 'r-spoilers',
        ruleName: 'Spoilers',
        ruleType: 'filter' as const,
        score: 0.96,
        modality: 'exact_text' as const,
        matchSource: 'title' as const,
        matchedExcerpt: 'spoiler',
      };
      const hlMatch = {
        ruleId: 'r-wood',
        ruleName: 'Woodworking',
        ruleType: 'highlighter' as const,
        score: 0.95,
        modality: 'exact_text' as const,
        matchSource: 'title' as const,
        matchedExcerpt: 'woodworking',
        glowColor: '#38bdf8',
      };

      scanner.applyEvaluationResult({
        videoId: 'blkCard0001',
        surface: 'feed',
        ruleSetHash: 'hash-reveal-rehide',
        topFilter: filterMatch,
        topHighlighter: null,
        allMatches: [filterMatch],
        inferenceMs: 3,
        fromCache: false,
      });
      scanner.applyEvaluationResult({
        videoId: 'hlCard00002',
        surface: 'feed',
        ruleSetHash: 'hash-reveal-rehide',
        topFilter: null,
        topHighlighter: hlMatch,
        allMatches: [hlMatch],
        inferenceMs: 2,
        fromCache: false,
      });
      scanner.applyEvaluationResult({
        videoId: 'cnfCard0003',
        surface: 'feed',
        ruleSetHash: 'hash-reveal-rehide',
        topFilter: filterMatch,
        topHighlighter: hlMatch,
        allMatches: [filterMatch, hlMatch],
        inferenceMs: 4,
        fromCache: false,
      });

      expect(statsNotifications).toBeGreaterThan(0);

      // Hide + Highlight conflict counts under blockedIds ONLY (not double-counted in highlightedIds)
      const initialCounts = scanner.getLivePageCounts();
      expect(initialCounts.scannedIds.size).toBe(3);
      expect(initialCounts.blockedIds.size).toBe(2);
      expect(initialCounts.highlightedIds.size).toBe(1);
      expect(initialCounts.highlightedIds.has('hlCard00002')).toBe(true);
      expect(initialCounts.highlightedIds.has('cnfCard0003')).toBe(false);

      // 1. Reveal filter-only card -> mask disappears, rose revealed highlight + top-right Hide chip appear
      const blockCard = document.getElementById('card-block')!;
      const revealBtn = blockCard.querySelector<HTMLButtonElement>(
        '[data-ytai-role="mask-overlay"] button'
      )!;
      revealBtn.click();

      expect(blockCard.querySelector('[data-ytai-role="mask-overlay"]')).toBeNull();
      expect(blockCard.getAttribute('data-ytai-revealed-blocked')).toBe('true');
      expect(
        blockCard.querySelector('[data-ytai-role="revealed-filter-pills"]')?.textContent
      ).toContain('Spoilers');
      const rehideChip = blockCard.querySelector<HTMLButtonElement>('[data-ytai-role="rehide-chip"]')!;
      expect(rehideChip).not.toBeNull();
      expect(rehideChip.textContent).toContain('Hide');

      // Live page counts STILL reflect the Hide rule after revealing!
      const afterRevealCounts = scanner.getLivePageCounts();
      expect(afterRevealCounts.blockedIds.size).toBe(2);

      // Click top-right Hide chip -> immediately re-masks the video & removes revealed highlight
      rehideChip.click();
      expect(blockCard.getAttribute('data-ytai-revealed-blocked')).toBeNull();
      expect(blockCard.querySelector('[data-ytai-role="rehide-chip"]')).toBeNull();
      expect(blockCard.querySelector('[data-ytai-role="mask-overlay"]')).not.toBeNull();

      // 2. Conflict card stays out of Highlighted Shelf and is masked/revealed/re-hidden in place!
      const shelf = document.getElementById('ytai-feed-highlight-shelf')!;
      expect(shelf).not.toBeNull();
      expect(shelf.querySelector('.ytai-shelf-count')?.textContent).toBe('1');
      expect(shelf.querySelector('.ytai-shelf-card[data-ytai-video-id="cnfCard0003"]')).toBeNull();

      const conflictCard = document.getElementById('card-conflict')!;
      expect(conflictCard.querySelector('[data-ytai-role="mask-overlay"]')).not.toBeNull();
      conflictCard
        .querySelector<HTMLButtonElement>('[data-ytai-role="mask-overlay"] button')!
        .click();

      expect(shelf.querySelector('.ytai-shelf-card[data-ytai-video-id="cnfCard0003"]')).toBeNull();
      expect(conflictCard.getAttribute('data-ytai-revealed-blocked')).toBe('true');
      expect(
        conflictCard.querySelector('[data-ytai-role="revealed-filter-pills"]')?.textContent
      ).toContain('Spoilers');
      const conflictRehideChip = conflictCard.querySelector<HTMLButtonElement>(
        '[data-ytai-role="rehide-chip"]'
      )!;
      expect(conflictRehideChip).not.toBeNull();

      conflictRehideChip.click();
      expect(conflictCard.getAttribute('data-ytai-revealed-blocked')).toBeNull();
      expect(conflictCard.querySelector('[data-ytai-role="rehide-chip"]')).toBeNull();
      expect(conflictCard.querySelector('[data-ytai-role="mask-overlay"]')).not.toBeNull();

      // 3. Removing a card from the DOM (e.g. Home filter chip swap) immediately updates live page counts
      document.getElementById('card-hl')!.remove();
      scanner.scanNow();
      const afterPrune = scanner.getLivePageCounts();
      expect(afterPrune.scannedIds.size).toBe(2);
      expect(afterPrune.blockedIds.size).toBe(2);
      expect(afterPrune.highlightedIds.size).toBe(0);
    } finally {
      scanner.stop();
    }
  });

  it('shows revealed-blocked highlight and top-right Hide re-hide chip on Shorts (rule-blocked and Shorts Ads) while preserving live page counts', () => {
    window.history.pushState({}, '', '/shorts/shtActv0000');
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <ytd-reel-video-renderer id="short-active" is-active data-ytai-reel-vid="shtActv0000">
          <h2 class="title">Welcome Short</h2>
          <video></video>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="short-rule" data-ytai-reel-vid="shtRule0001">
          <h2 class="title">Spoiler Short</h2>
          <video></video>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="short-ad">
          <ytd-ad-slot-renderer><span>Sponsored</span></ytd-ad-slot-renderer>
          <video></video>
        </ytd-reel-video-renderer>
      </ytd-shorts>
    `;

    const activeReel = document.getElementById('short-active')!;
    const ruleReel = document.getElementById('short-rule')!;
    const adReel = document.getElementById('short-ad')!;
    const activeVid = activeReel.querySelector('video')!;
    const ruleVid = ruleReel.querySelector('video')!;
    const adVid = adReel.querySelector('video')!;
    vi.spyOn(activeVid, 'pause').mockImplementation(() => {});
    vi.spyOn(activeVid, 'play').mockImplementation(() => Promise.resolve());
    vi.spyOn(ruleVid, 'pause').mockImplementation(() => {});
    vi.spyOn(ruleVid, 'play').mockImplementation(() => Promise.resolve());
    vi.spyOn(adVid, 'pause').mockImplementation(() => {});
    vi.spyOn(adVid, 'play').mockImplementation(() => Promise.resolve());

    const scanner = new PreloadedShortsScanner(() => {});
    try {
      scanner.start('hash-shorts-rehide', true, true);

      // Apply rule block on preloaded organic Short
      const filterMatch = {
        ruleId: 'r-spoilers',
        ruleName: 'Spoilers',
        ruleType: 'filter' as const,
        score: 0.95,
        modality: 'exact_text' as const,
        matchSource: 'title' as const,
        matchedExcerpt: 'spoiler',
      };
      scanner.applyEvaluationResult({
        videoId: 'shtRule0001',
        surface: 'shorts',
        ruleSetHash: 'hash-shorts-rehide',
        topFilter: filterMatch,
        topHighlighter: null,
        allMatches: [filterMatch],
        inferenceMs: 2,
        fromCache: false,
      });

      // Both the rule-blocked Short AND the Sponsored Short Ad are counted in live page stats
      expect(scanner.getLivePageCounts().blockedIds.size).toBe(2);

      // 1. Reveal rule-blocked Short -> shows revealed frame + top-right Hide chip, keeps count = 2
      ruleReel
        .querySelector<HTMLButtonElement>('[data-ytai-role="mask-overlay"] button')!
        .click();
      expect(ruleReel.querySelector('[data-ytai-role="mask-overlay"]')).toBeNull();
      expect(ruleReel.getAttribute('data-ytai-revealed-blocked')).toBe('true');
      const ruleRehide = ruleReel.querySelector<HTMLButtonElement>('[data-ytai-role="rehide-chip"]')!;
      expect(ruleRehide).not.toBeNull();
      expect(scanner.getLivePageCounts().blockedIds.size).toBe(2);

      // Clicking Hide chip re-masks the rule-blocked Short immediately!
      ruleRehide.click();
      expect(ruleReel.getAttribute('data-ytai-revealed-blocked')).toBeNull();
      expect(ruleReel.querySelector('[data-ytai-role="mask-overlay"]')).not.toBeNull();

      // 2. Reveal Shorts Ad -> shows revealed frame + top-right Hide chip, clicking Hide re-masks it!
      adReel.querySelector<HTMLButtonElement>('[data-ytai-role="mask-overlay"] button')!.click();
      expect(adReel.querySelector('[data-ytai-role="mask-overlay"]')).toBeNull();
      expect(adReel.getAttribute('data-ytai-revealed-blocked')).toBe('true');
      const adRehide = adReel.querySelector<HTMLButtonElement>('[data-ytai-role="rehide-chip"]')!;
      expect(adRehide).not.toBeNull();
      expect(scanner.getLivePageCounts().blockedIds.size).toBe(2);

      adRehide.click();
      expect(adReel.getAttribute('data-ytai-revealed-blocked')).toBeNull();
      expect(adReel.querySelector('[data-ytai-role="mask-overlay"]')).not.toBeNull();
    } finally {
      scanner.stop();
      window.history.replaceState({}, '', '/');
    }
  });

  it('renders Trusted-Types-safe inline SVG icons in all on-page YouTube buttons', () => {
    // 1. Mask overlay Reveal button (eye) & Revealed-blocked Re-Hide chip (eye-off)
    const cardHost = document.createElement('div');
    document.body.appendChild(cardHost);
    const sampleFilter = {
      ruleId: 'r-icon',
      ruleName: 'Spoilers',
      ruleType: 'filter' as const,
      score: 0.9,
      modality: 'exact_text' as const,
      matchSource: 'title' as const,
      matchedExcerpt: 'spoiler',
    };
    const mask = createMaskOverlayElement({
      match: sampleFilter,
      variant: 'feed',
      onReveal: () => {},
    });
    const revealBtn = mask.querySelector<HTMLButtonElement>('button')!;
    expect(revealBtn.querySelector('svg[data-ytai-icon="eye"]')).not.toBeNull();
    expect(revealBtn.textContent).toBe('Reveal anyway');

    applyRevealedBlockedState(cardHost, {
      match: sampleFilter,
      onRehide: () => {},
    });
    const rehideBtn = cardHost.querySelector<HTMLButtonElement>('[data-ytai-role="rehide-chip"]')!;
    expect(rehideBtn.querySelector('svg[data-ytai-icon="eye-off"]')).not.toBeNull();
    expect(rehideBtn.textContent).toBe('Hide');

    // 2. Highlighted Shelf Collapse/Expand button swaps chevron-up <-> chevron-down cleanly
    const mount = document.createElement('div');
    const origCard = document.createElement('div');
    mount.appendChild(origCard);
    document.body.appendChild(mount);
    const shelf = new HighlightShelfController({
      orientation: 'horizontal',
      mountResolver: () => mount,
    });
    const hlMatch = {
      ruleId: 'r-hl',
      ruleName: 'Jazz',
      ruleType: 'highlighter' as const,
      score: 0.9,
      modality: 'exact_text' as const,
      glowColor: '#38bdf8',
    };
    shelf.upsertHighlighted(
      makeCard('iconShelf01', 'Live Jazz Session'),
      {
        videoId: 'iconShelf01',
        surface: 'feed',
        ruleSetHash: 'h-icon',
        topFilter: null,
        topHighlighter: hlMatch,
        allMatches: [hlMatch],
        inferenceMs: 1,
        fromCache: false,
      },
      origCard
    );
    const shelfToggle = mount.querySelector<HTMLButtonElement>('#ytai-feed-highlight-shelf .ytai-shelf-header button')!;
    expect(shelfToggle.querySelector('svg[data-ytai-icon="chevron-up"]')).not.toBeNull();
    expect(shelfToggle.textContent).toBe('Collapse');
    shelfToggle.click();
    expect(shelfToggle.querySelector('svg[data-ytai-icon="chevron-down"]')).not.toBeNull();
    expect(shelfToggle.textContent).toBe('Expand');

    // Also verify off-screen highlight toast buttons (View arrow-up & Dismiss x)
    const shelfNode = mount.querySelector<HTMLElement>('#ytai-feed-highlight-shelf')!;
    shelfNode.getBoundingClientRect = () =>
      ({ top: -400, bottom: -100, left: 0, right: 800, width: 800, height: 300 } as DOMRect);
    const secondCard = document.createElement('div');
    mount.appendChild(secondCard);
    shelf.upsertHighlighted(
      makeCard('iconShelf02', 'Acoustic Jazz Duo'),
      {
        videoId: 'iconShelf02',
        surface: 'feed',
        ruleSetHash: 'h-icon',
        topFilter: null,
        topHighlighter: hlMatch,
        allMatches: [hlMatch],
        inferenceMs: 1,
        fromCache: false,
      },
      secondCard
    );
    const toast = document.getElementById('ytai-highlight-toast')!;
    expect(toast).not.toBeNull();
    expect(toast.querySelector('.ytai-highlight-toast-main svg[data-ytai-icon="arrow-up"]')).not.toBeNull();
    expect(toast.querySelector('.ytai-highlight-toast-close svg[data-ytai-icon="x"]')).not.toBeNull();
    shelf.clear();

    // 3. Watch Overlay Continue button renders play icon
    const player = document.createElement('div');
    player.id = 'movie_player';
    document.body.appendChild(player);
    const watchOverlay = new WatchOverlayController();
    watchOverlay.show(sampleFilter, () => {});
    const continueBtn = player.querySelector<HTMLButtonElement>('.ytai-watch-overlay button')!;
    expect(continueBtn.querySelector('svg[data-ytai-icon="play"]')).not.toBeNull();
    expect(continueBtn.textContent).toBe('Continue watching (dismiss until reloaded)');
    watchOverlay.hide();
  });

  it('evaluates the first active Short on entry, renders 9:16 highlight frames, and enforces directional Prev/Next timeline navigation without jumping backward on Next', () => {
    window.history.pushState({}, '', '/shorts/actvShort00');
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <ytd-reel-video-renderer id="reel-0" is-active data-video-id="actvShort00">
          <div id="player-container">
            <img src="https://i.ytimg.com/vi/actvShort00/oar2.jpg" />
          </div>
          <h2 class="title">Initial Synthwave Active Short</h2>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="reel-1" data-video-id="hlShort0001">
          <div id="player-container">
            <img src="https://i.ytimg.com/vi/hlShort0001/oar2.jpg" />
          </div>
          <h2 class="title">Synthwave Modular Jam</h2>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="reel-2" data-video-id="cnfShort002">
          <div id="player-container">
            <img src="https://i.ytimg.com/vi/cnfShort002/oar2.jpg" />
          </div>
          <h2 class="title">Synthwave Spoilers Conflict</h2>
        </ytd-reel-video-renderer>
      </ytd-shorts>
    `;

    const reel0 = document.getElementById('reel-0')!;
    const reel1 = document.getElementById('reel-1')!;
    const reel1Player = reel1.querySelector<HTMLElement>('#player-container')!;
    const reel2 = document.getElementById('reel-2')!;

    vi.spyOn(reel1, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1200, 800));
    vi.spyOn(reel1Player, 'getBoundingClientRect').mockReturnValue(new DOMRect(375, 0, 450, 800));

    const requested: VideoCardInput[] = [];
    const navigatedCalls: Array<{ videoId: string; direction: 'prev' | 'next' }> = [];
    const scanner = new PreloadedShortsScanner(
      (batch) => requested.push(...batch),
      undefined,
      undefined,
      undefined,
      (videoId, direction) => navigatedCalls.push({ videoId, direction })
    );

    try {
      scanner.start('hash-shorts-hl', true, true);
      // The very first active Short IS evaluated immediately on entering /shorts (at priority 0)!
      expect(requested.map((v) => v.videoId)).toEqual(['actvShort00', 'hlShort0001', 'cnfShort002']);
      expect(requested[0].priority).toBe(0);

      const synthMatch = {
        ruleId: 'r-synth',
        ruleName: 'Synthwave',
        ruleType: 'highlighter' as const,
        score: 0.91,
        modality: 'exact_text' as const,
        matchSource: 'title' as const,
        matchedExcerpt: 'synthwave',
        glowColor: '#38bdf8',
      };
      const liveMatch = {
        ruleId: 'r-live',
        ruleName: 'Modular',
        ruleType: 'highlighter' as const,
        score: 0.87,
        modality: 'caption' as const,
        matchSource: 'caption' as const,
        matchedExcerpt: 'modular synthesizer',
        glowColor: '#a855f7',
      };
      const spoilerMatch = {
        ruleId: 'r-spoiler',
        ruleName: 'Spoilers',
        ruleType: 'filter' as const,
        score: 0.96,
        modality: 'exact_text' as const,
        matchSource: 'title' as const,
        matchedExcerpt: 'spoilers',
      };

      // 0. First active Short matches immediately on entering /shorts without needing a page refresh!
      scanner.applyEvaluationResult({
        videoId: 'actvShort00',
        surface: 'shorts',
        ruleSetHash: 'hash-shorts-hl',
        topFilter: null,
        topHighlighter: synthMatch,
        allMatches: [synthMatch],
        inferenceMs: 2,
        fromCache: false,
      });
      expect(reel0.getAttribute('data-ytai-highlighted-short')).toBe('true');
      expect(reel0.querySelector('[data-ytai-role="highlighted-shorts-frame"]')).not.toBeNull();

      // 1. Preloaded Short #1 matches Highlight rule -> 9:16 highlight frame, pixel alignment, hover tooltip
      scanner.applyEvaluationResult({
        videoId: 'hlShort0001',
        surface: 'shorts',
        ruleSetHash: 'hash-shorts-hl',
        topFilter: null,
        topHighlighter: synthMatch,
        allMatches: [synthMatch],
        inferenceMs: 2,
        fromCache: false,
      });

      expect(reel1.getAttribute('data-ytai-highlighted-short')).toBe('true');
      const hlOverlay = reel1.querySelector<HTMLElement>('[data-ytai-role="highlighted-shorts-frame"]')!;
      expect(hlOverlay).not.toBeNull();
      expect(hlOverlay.getAttribute('data-ytai-positioned')).toBe('true');
      expect(hlOverlay.style.getPropertyValue('--ytai-shorts-left')).toBe('375px');
      expect(hlOverlay.style.getPropertyValue('--ytai-shorts-w')).toBe('450px');
      expect(hlOverlay.style.getPropertyValue('--ytai-shorts-h')).toBe('800px');

      // Highlight frame must never trigger Shorts ad false positives
      expect(isShortsAdElement(reel1)).toBe(false);

      const framePill = reel1.querySelector<HTMLElement>('[data-ytai-role="highlighted-shorts-pills"] .ytai-inline-pill')!;
      expect(framePill).not.toBeNull();
      expect(framePill.textContent).toBe('91% · Synthwave');
      framePill.dispatchEvent(new MouseEvent('mouseenter'));
      expect(document.getElementById('ytai-tag-tooltip')?.textContent).toContain('Matched in Title');
      framePill.dispatchEvent(new MouseEvent('mouseleave'));

      // 2. Hide + Highlight conflict on Shorts -> Hide wins (no highlight frame, excluded from queue)
      scanner.applyEvaluationResult({
        videoId: 'cnfShort002',
        surface: 'shorts',
        ruleSetHash: 'hash-shorts-hl',
        topFilter: spoilerMatch,
        topHighlighter: synthMatch,
        allMatches: [spoilerMatch, synthMatch],
        inferenceMs: 2,
        fromCache: false,
      });
      expect(reel2.querySelector('[data-ytai-role="mask-overlay"]')).not.toBeNull();
      expect(reel2.querySelector('[data-ytai-role="highlighted-shorts-frame"]')).toBeNull();

      const queueRoot = document.getElementById('ytai-shorts-highlight-queue')!;
      expect(queueRoot).not.toBeNull();
      const prevBtn = queueRoot.querySelector<HTMLButtonElement>('[data-ytai-role="shorts-queue-prev"]')!;
      const nextBtn = queueRoot.querySelector<HTMLButtonElement>('[data-ytai-role="shorts-queue-next"]')!;
      expect(
        queueRoot.querySelector('[data-ytai-role="shorts-queue-toggle"] svg[data-ytai-icon="sparkles"]')
      ).not.toBeNull();
      expect(prevBtn.querySelector('svg[data-ytai-icon="skip-back"]')).not.toBeNull();
      expect(nextBtn.querySelector('svg[data-ytai-icon="skip-forward"]')).not.toBeNull();

      // While watching actvShort00 (pos 0): Prev is disabled (none before), Next targets hlShort0001 (pos 1)
      expect(prevBtn.disabled).toBe(true);
      expect(nextBtn.disabled).toBe(false);
      expect(queueRoot.querySelector('[data-ytai-role="shorts-queue-toggle"]')?.textContent).toContain(
        '2 Highlighted · 1 ahead'
      );

      // 3. Ingest upcoming off-DOM Shorts from YouTube's reel_watch_sequence
      requested.length = 0;
      scanner.ingestSequenceShorts([
        { videoId: 'actvShort00', title: 'Initial Synthwave Active Short' },
        { videoId: 'hlShort0001', title: 'Synthwave Modular Jam' },
        { videoId: 'cnfShort002', title: 'Synthwave Spoilers Conflict' },
        { videoId: 'seqShort003' },
        { videoId: 'seqShort004' },
      ]);
      // Only off-DOM upcoming Shorts are dispatched
      expect(requested.map((v) => v.videoId)).toEqual(['seqShort003', 'seqShort004']);

      // Off-DOM seqShort003 matches TWO highlight rules (with SW-resolved metadata) at pos 3
      scanner.applyEvaluationResult(
        {
          videoId: 'seqShort003',
          surface: 'shorts',
          ruleSetHash: 'hash-shorts-hl',
          topFilter: null,
          topHighlighter: synthMatch,
          allMatches: [synthMatch, liveMatch],
          inferenceMs: 4,
          fromCache: false,
        },
        { title: 'Analog Modular Synth Live', channelName: 'PatchLab' }
      );

      // Off-DOM seqShort004 matches Hide + Highlight -> excluded from queue
      scanner.applyEvaluationResult(
        {
          videoId: 'seqShort004',
          surface: 'shorts',
          ruleSetHash: 'hash-shorts-hl',
          topFilter: spoilerMatch,
          topHighlighter: synthMatch,
          allMatches: [spoilerMatch, synthMatch],
          inferenceMs: 3,
          fromCache: false,
        },
        { title: 'Spoiler Leak Short', channelName: 'Leaks' }
      );

      expect(queueRoot.querySelector('[data-ytai-role="shorts-queue-toggle"]')?.textContent).toContain(
        '3 Highlighted · 2 ahead'
      );
      expect(scanner.getLivePageCounts().highlightedIds.size).toBe(3);
      expect(scanner.getLivePageCounts().blockedIds.size).toBe(2);

      // 4. User scrolls manually past hlShort0001 onto cnfShort002 (pos 2):
      //    actvShort00 (pos 0) and hlShort0001 (pos 1) are now PASSED; only seqShort003 (pos 3) is UP NEXT!
      reel0.removeAttribute('is-active');
      reel2.setAttribute('is-active', '');
      window.history.pushState({}, '', '/shorts/cnfShort002');
      scanner.onShortsUrlChanged();

      expect(prevBtn.disabled).toBe(false);
      expect(nextBtn.disabled).toBe(false);
      expect(queueRoot.querySelector('[data-ytai-role="shorts-queue-toggle"]')?.textContent).toContain(
        '3 Highlighted · 1 ahead'
      );

      // Open drawer -> verify chronological Up next vs Passed classification and SVG icons
      const toggleBtn = queueRoot.querySelector<HTMLButtonElement>('[data-ytai-role="shorts-queue-toggle"]')!;
      toggleBtn.click();
      const drawer = queueRoot.querySelector<HTMLElement>('[data-ytai-role="shorts-queue-drawer"]')!;
      expect(drawer.hidden).toBe(false);
      expect(
        drawer.querySelector('[data-ytai-role="shorts-queue-close"] svg[data-ytai-icon="x"]')
      ).not.toBeNull();

      const items = [...drawer.querySelectorAll<HTMLButtonElement>('[data-ytai-role="shorts-queue-item"]')];
      // Drawer strictly preserves original YouTube Shorts feed order (top-to-bottom) with a clear
      // "You are here" divider between Passed (#1, #2) and Up next (#3) + position subtitle!
      expect(drawer.querySelector('[data-ytai-role="shorts-queue-position"]')?.textContent).toBe(
        'Between #2 & #3 · 1 ahead'
      );
      const listChildren = [...drawer.querySelector('[data-ytai-role="shorts-queue-list"]')!.children];
      expect(listChildren.map((el) => el.getAttribute('data-ytai-role'))).toEqual([
        'shorts-queue-item',
        'shorts-queue-item',
        'shorts-queue-marker',
        'shorts-queue-item',
      ]);
      expect(listChildren[2].textContent).toContain('You are here');
      expect(items.map((el) => el.getAttribute('data-ytai-video-id'))).toEqual([
        'actvShort00',
        'hlShort0001',
        'seqShort003',
      ]);
      expect(items.map((el) => el.getAttribute('data-ytai-queue-index'))).toEqual(['1', '2', '3']);
      expect(items.map((el) => el.getAttribute('data-ytai-relation'))).toEqual([
        'passed',
        'passed',
        'upcoming',
      ]);
      expect(items[0].textContent).toContain('Passed');
      expect(items[0].querySelector('svg[data-ytai-icon="skip-back"]')).not.toBeNull();
      expect(items[2].textContent).toContain('Analog Modular Synth Live');
      expect(items[2].textContent).toContain('PatchLab');
      expect(items[2].textContent).toContain('Up next');
      expect(items[2].querySelector('svg[data-ytai-icon="play"]')).not.toBeNull();

      // 5. Click Next from pos 2 -> jumps strictly forward to seqShort003 (pos 3), NEVER backward!
      nextBtn.click();
      expect(navigatedCalls).toEqual([{ videoId: 'seqShort003', direction: 'next' }]);

      // Simulate YouTube mounting seqShort003 as the active reel -> immediately gets its 9:16 highlight frame!
      reel2.removeAttribute('is-active');
      const reel3 = document.createElement('ytd-reel-video-renderer');
      reel3.id = 'reel-3';
      reel3.setAttribute('is-active', '');
      reel3.setAttribute('data-video-id', 'seqShort003');
      document.getElementById('shorts-container')!.appendChild(reel3);
      window.history.pushState({}, '', '/shorts/seqShort003');
      scanner.onShortsUrlChanged();
      scanner.scanNow();

      expect(reel3.getAttribute('data-ytai-highlighted-short')).toBe('true');
      expect(reel3.querySelectorAll('[data-ytai-role="highlighted-shorts-pills"] .ytai-inline-pill')).toHaveLength(2);

      // Now at the last highlighted Short (pos 3): Next MUST be disabled (never jumps backward to an older Short!),
      // while Prev steps backward strictly in reverse original order (hlShort0001 -> actvShort00)!
      expect(nextBtn.disabled).toBe(true);
      expect(prevBtn.disabled).toBe(false);
      nextBtn.click();
      expect(navigatedCalls).toEqual([{ videoId: 'seqShort003', direction: 'next' }]); // unchanged!

      prevBtn.click();
      expect(navigatedCalls).toEqual([
        { videoId: 'seqShort003', direction: 'next' },
        { videoId: 'hlShort0001', direction: 'prev' },
      ]);
      expect(prevBtn.disabled).toBe(false);
      expect(nextBtn.disabled).toBe(false);

      prevBtn.click();
      expect(navigatedCalls).toEqual([
        { videoId: 'seqShort003', direction: 'next' },
        { videoId: 'hlShort0001', direction: 'prev' },
        { videoId: 'actvShort00', direction: 'prev' },
      ]);
      expect(prevBtn.disabled).toBe(true);
      expect(nextBtn.disabled).toBe(false);

      // Recycling a highlighted reel to a new Short immediately strips its stale highlight frame
      reel1.setAttribute('data-video-id', 'newShort005');
      reel1.querySelector<HTMLImageElement>('img')!.src = 'https://i.ytimg.com/vi/newShort005/oar2.jpg';
      reel1.querySelector('h2')!.textContent = 'Unrelated Cooking Tip';
      scanner.scanNow();
      expect(reel1.getAttribute('data-ytai-highlighted-short')).toBeNull();
      expect(reel1.querySelector('[data-ytai-role="highlighted-shorts-frame"]')).toBeNull();

      // Rule-set hash change clears stale highlight frames and queue, then re-evaluates upcoming Shorts
      requested.length = 0;
      scanner.onRulesOrSettingsUpdated('hash-shorts-hl-v2', true, true);
      expect(reel3.querySelector('[data-ytai-role="highlighted-shorts-frame"]')).toBeNull();
      expect(document.getElementById('ytai-shorts-highlight-queue')).toBeNull();
      expect(requested.some((v) => v.videoId === 'seqShort003')).toBe(true);
      expect(requested.some((v) => v.videoId === 'seqShort004')).toBe(true);

      // Re-apply a highlight under v2, then pausing masterEnabled removes highlight frames and hides the floating queue
      scanner.applyEvaluationResult({
        videoId: 'newShort005',
        surface: 'shorts',
        ruleSetHash: 'hash-shorts-hl-v2',
        topFilter: null,
        topHighlighter: synthMatch,
        allMatches: [synthMatch],
        inferenceMs: 2,
        fromCache: false,
      });
      expect(reel1.querySelector('[data-ytai-role="highlighted-shorts-frame"]')).not.toBeNull();
      expect(document.getElementById('ytai-shorts-highlight-queue')).not.toBeNull();

      scanner.onRulesOrSettingsUpdated('hash-shorts-hl-v2', false, true);
      expect(reel1.querySelector('[data-ytai-role="highlighted-shorts-frame"]')).toBeNull();
      expect(reel3.querySelector('[data-ytai-role="highlighted-shorts-frame"]')).toBeNull();
      expect(document.getElementById('ytai-shorts-highlight-queue')).toBeNull();
    } finally {
      scanner.stop();
      window.history.replaceState({}, '', '/');
    }
  });

  it('heals out-of-order async highlight results and preserves queue position when viewing a Shorts Ad between highlights', () => {
    window.history.pushState({}, '', '/shorts/ordShrt0000');
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <ytd-reel-video-renderer id="0" is-active data-video-id="ordShrt0000">
          <h2 class="title">Opening Short</h2>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="1" data-video-id="ordHl000001">
          <h2 class="title">First Highlight Short</h2>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="2" is-ad>
          <yt-ad-badge-view-model>Sponsored</yt-ad-badge-view-model>
          <h2 class="title">Mid-feed Sponsored Ad</h2>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="3" data-video-id="ordHl000002">
          <h2 class="title">Second Highlight Short</h2>
        </ytd-reel-video-renderer>
      </ytd-shorts>
    `;

    const reel0 = document.getElementById('0')!;
    const reel2Ad = document.getElementById('2')!;
    const navigated: Array<{ videoId: string; direction: 'prev' | 'next' }> = [];
    const scanner = new PreloadedShortsScanner(
      () => {},
      undefined,
      undefined,
      undefined,
      (videoId, direction) => navigated.push({ videoId, direction })
    );

    const hlMatch = {
      ruleId: 'r-synth',
      ruleName: 'Synthwave',
      ruleType: 'highlighter' as const,
      score: 0.9,
      modality: 'exact_text' as const,
      glowColor: '#38bdf8',
    };

    try {
      scanner.start('hash-order-heal', true, true);

      // Apply results OUT OF CHRONOLOGICAL ORDER: #2 finishes (Pass 1) BEFORE #1 finishes (Pass 2C)!
      scanner.applyEvaluationResult({
        videoId: 'ordHl000002',
        surface: 'shorts',
        ruleSetHash: 'hash-order-heal',
        topFilter: null,
        topHighlighter: hlMatch,
        allMatches: [hlMatch],
        inferenceMs: 2,
        fromCache: false,
      });
      scanner.applyEvaluationResult({
        videoId: 'ordHl000001',
        surface: 'shorts',
        ruleSetHash: 'hash-order-heal',
        topFilter: null,
        topHighlighter: hlMatch,
        allMatches: [hlMatch],
        inferenceMs: 12,
        fromCache: false,
      });

      const queueRoot = document.getElementById('ytai-shorts-highlight-queue')!;
      const toggleBtn = queueRoot.querySelector<HTMLButtonElement>('[data-ytai-role="shorts-queue-toggle"]')!;
      const prevBtn = queueRoot.querySelector<HTMLButtonElement>('[data-ytai-role="shorts-queue-prev"]')!;
      const nextBtn = queueRoot.querySelector<HTMLButtonElement>('[data-ytai-role="shorts-queue-next"]')!;
      toggleBtn.click();

      // Queue MUST remain in true original Shorts order [#1, #2], never [#2, #1]!
      let items = [...queueRoot.querySelectorAll<HTMLButtonElement>('[data-ytai-role="shorts-queue-item"]')];
      expect(items.map((el) => el.getAttribute('data-ytai-video-id'))).toEqual([
        'ordHl000001',
        'ordHl000002',
      ]);

      // Scroll onto the Shorts Ad between Highlight #1 and Highlight #2:
      // Queue position MUST stay cleanly "Between #1 & #2 · 1 ahead" (NOT jump back to top!)
      reel0.removeAttribute('is-active');
      reel2Ad.setAttribute('is-active', '');
      scanner.onShortsUrlChanged();

      expect(queueRoot.querySelector('[data-ytai-role="shorts-queue-position"]')?.textContent).toBe(
        'Between #1 & #2 · 1 ahead'
      );
      items = [...queueRoot.querySelectorAll<HTMLButtonElement>('[data-ytai-role="shorts-queue-item"]')];
      expect(items.map((el) => el.getAttribute('data-ytai-relation'))).toEqual([
        'passed',
        'upcoming',
      ]);
      expect(prevBtn.disabled).toBe(false);
      expect(nextBtn.disabled).toBe(false);

      // Prev jumps back to #1; Next jumps forward to #2 (never skipping either!)
      prevBtn.click();
      expect(navigated.at(-1)).toEqual({ videoId: 'ordHl000001', direction: 'prev' });
      scanner.onShortsNavigateDone('ordHl000001', true);
      // Restore active on ad and verify Next goes straight to #2
      scanner.onShortsUrlChanged();
      nextBtn.click();
      expect(navigated.at(-1)).toEqual({ videoId: 'ordHl000002', direction: 'next' });
    } finally {
      scanner.stop();
      window.history.replaceState({}, '', '/');
    }
  });

  it('re-evaluates a sequence-preloaded Short when structured Game info arrives via ingestVideoMeta before or after DOM mount', () => {
    window.history.pushState({}, '', '/shorts/seqOpener01');
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <ytd-reel-video-renderer id="0" is-active data-video-id="seqOpener01">
          <h2 class="title">Opening Short</h2>
        </ytd-reel-video-renderer>
      </ytd-shorts>
    `;

    const requested: VideoCardInput[] = [];
    const scanner = new PreloadedShortsScanner((videos) => {
      requested.push(...videos);
    });

    try {
      scanner.start('hash-gta-seq', true, false);
      scanner.ingestSequenceShorts([
        { videoId: 'seqOpener01', title: 'Opening Short' },
        { videoId: 'hOamRsMd91k', title: "Get Skyrim'd boi!!!" },
      ]);

      // Initial Pass 1 evaluation has no structuredInfo yet and returns no matches
      expect(requested.some((v) => v.videoId === 'hOamRsMd91k')).toBe(true);
      scanner.applyEvaluationResult({
        videoId: 'hOamRsMd91k',
        surface: 'shorts',
        ruleSetHash: 'hash-gta-seq',
        topFilter: null,
        topHighlighter: null,
        allMatches: [],
        inferenceMs: 2,
        fromCache: false,
      });

      requested.length = 0;

      // Later, MAIN world intercepts reel_item_watch with Gaming + Grand Theft Auto V
      scanner.ingestVideoMeta('hOamRsMd91k', {
        title: "Get Skyrim'd boi!!!",
        channelName: 'OneOfManyIdiots',
        category: 'Gaming',
        structuredInfo: [{ kind: 'game', label: 'Grand Theft Auto V' }],
      });

      const reeval = requested.find((v) => v.videoId === 'hOamRsMd91k');
      expect(reeval).toBeDefined();
      expect(reeval?.category).toBe('Gaming');
      expect(reeval?.structuredInfo).toEqual([{ kind: 'game', label: 'Grand Theft Auto V' }]);
    } finally {
      scanner.stop();
      window.history.replaceState({}, '', '/');
    }
  });

  it('never double-scrolls past a mounted highlighted Short (adjacent 1-reel native click or centered multi-reel jump)', () => {
    vi.useFakeTimers();
    window.history.pushState({}, '', '/shorts/navStart000');
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container" style="overflow-y: scroll;">
        <div id="navigation-button-down"><button type="button">Down</button></div>
        <ytd-reel-video-renderer id="0" is-active data-video-id="navStart000"></ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="1" data-video-id="navTarget01"></ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="2" data-video-id="navTarget02"></ytd-reel-video-renderer>
      </ytd-shorts>
    `;

    const container = document.getElementById('shorts-container')!;
    const downBtn = document.querySelector<HTMLButtonElement>('#navigation-button-down button')!;
    const reels = [
      document.getElementById('0')!,
      document.getElementById('1')!,
      document.getElementById('2')!,
    ];

    // Simulate a tall viewport (1000px) with 600px reels so centered offset = 200px (> 15% of 1000px!),
    // which previously caused `isReelActiveOrSnapped` to fail and fire a second `#navigation-button-down` click!
    const containerHeight = 1000;
    const reelHeight = 600;
    const slotStride = 900;
    let simulatedScrollTop = 0;
    Object.defineProperty(container, 'clientHeight', { configurable: true, value: containerHeight });
    Object.defineProperty(container, 'scrollHeight', { configurable: true, value: 3200 });
    Object.defineProperty(container, 'scrollTop', {
      configurable: true,
      get: () => simulatedScrollTop,
      set: (val: number) => {
        simulatedScrollTop = val;
      },
    });
    container.getBoundingClientRect = () =>
      ({ top: 0, bottom: containerHeight, height: containerHeight, left: 0, right: 600, width: 600 }) as DOMRect;
    downBtn.getBoundingClientRect = () =>
      ({ top: 450, bottom: 500, height: 50, left: 520, right: 570, width: 50 }) as DOMRect;

    const bindReelRects = () => {
      reels.forEach((r, idx) => {
        r.getBoundingClientRect = () => {
          const top = idx * slotStride + 200 - simulatedScrollTop;
          return {
            top,
            bottom: top + reelHeight,
            height: reelHeight,
            left: 100,
            right: 450,
            width: 350,
          } as DOMRect;
        };
      });
    };
    bindReelRects();

    let downClicks = 0;
    let scrollToCalls = 0;
    container.scrollTo = ((arg: ScrollToOptions | number) => {
      scrollToCalls++;
      const top = typeof arg === 'number' ? arg : (arg?.top ?? 0);
      simulatedScrollTop = top;
      container.dispatchEvent(new Event('scroll'));
    }) as typeof container.scrollTo;

    downBtn.addEventListener('click', () => {
      downClicks++;
      // Simulate YouTube smooth scroll taking 360ms (slow ease-in + ease-out) before settling on next reel
      const startTop = simulatedScrollTop;
      const targetTop = startTop + slotStride;
      setTimeout(() => {
        simulatedScrollTop = startTop + 300;
        container.dispatchEvent(new Event('scroll'));
      }, 100);
      setTimeout(() => {
        simulatedScrollTop = startTop + 700;
        container.dispatchEvent(new Event('scroll'));
      }, 220);
      setTimeout(() => {
        simulatedScrollTop = targetTop;
        container.dispatchEvent(new Event('scroll'));
        container.dispatchEvent(new Event('scrollend'));
      }, 360);
    });

    const doneEvents: Array<{ videoId: string; found: boolean }> = [];
    const nav = new ShortsFeedNavigator({
      syncReelAttributes: () => {},
      readPolymerVideoId: () => undefined,
      onDone: (videoId, found) => doneEvents.push({ videoId, found }),
    });

    try {
      // 1. Adjacent 1-reel target: clicks native Down ONCE, waits for smooth scroll, stops cleanly without double-clicking!
      nav.navigateTo('navTarget01', 'next');
      vi.advanceTimersByTime(800);
      expect(downClicks).toBe(1);
      expect(scrollToCalls).toBe(0);
      expect(simulatedScrollTop).toBe(slotStride);
      expect(doneEvents.at(-1)).toEqual({ videoId: 'navTarget01', found: true });

      // 2. Multi-reel jump (back to reel 0, then jump 2 reels straight to reel 2):
      //    uses scrollTo ONCE and recognizes centered alignment even with 200px centerOffset — ZERO fallback Down clicks!
      simulatedScrollTop = 0;
      downClicks = 0;
      scrollToCalls = 0;
      nav.navigateTo('navTarget02', 'next');
      vi.advanceTimersByTime(800);
      expect(scrollToCalls).toBe(1);
      expect(downClicks).toBe(0);
      expect(simulatedScrollTop).toBe(2 * slotStride);
      expect(doneEvents.at(-1)).toEqual({ videoId: 'navTarget02', found: true });
    } finally {
      nav.stop();
      vi.useRealTimers();
      window.history.replaceState({}, '', '/');
    }
  });

  it('waits for unhydrated Shorts reel to hydrate after scroll settle instead of double-scrolling past it, and never combines scrollBy + ArrowDown', () => {
    vi.useFakeTimers();
    window.history.pushState({}, '', '/shorts/unhydStart0');
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container" style="overflow-y: scroll;">
        <div id="navigation-button-down"><button type="button">Down</button></div>
        <ytd-reel-video-renderer id="0" is-active data-video-id="unhydStart0"></ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="1"></ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="2"></ytd-reel-video-renderer>
      </ytd-shorts>
    `;

    const container = document.getElementById('shorts-container')!;
    const downBtn = document.querySelector<HTMLButtonElement>('#navigation-button-down button')!;
    const reel0 = document.getElementById('0')!;
    const reel1 = document.getElementById('1')!;
    const reel2 = document.getElementById('2')!;
    const reels = [reel0, reel1, reel2];

    const slotStride = 900;
    let simulatedScrollTop = 0;
    Object.defineProperty(container, 'clientHeight', { configurable: true, value: 900 });
    Object.defineProperty(container, 'scrollHeight', { configurable: true, value: 2700 });
    Object.defineProperty(container, 'scrollTop', {
      configurable: true,
      get: () => simulatedScrollTop,
      set: (val: number) => {
        simulatedScrollTop = val;
      },
    });
    container.getBoundingClientRect = () =>
      ({ top: 0, bottom: 900, height: 900, left: 0, right: 600, width: 600 }) as DOMRect;
    downBtn.getBoundingClientRect = () =>
      ({ top: 450, bottom: 500, height: 50, left: 520, right: 570, width: 50 }) as DOMRect;
    reels.forEach((r, idx) => {
      r.getBoundingClientRect = () => {
        const top = idx * slotStride - simulatedScrollTop;
        return { top, bottom: top + 900, height: 900, left: 100, right: 450, width: 350 } as DOMRect;
      };
    });

    let downClicks = 0;
    downBtn.addEventListener('click', () => {
      downClicks++;
      const nextTop = simulatedScrollTop + slotStride;
      setTimeout(() => {
        simulatedScrollTop = nextTop;
        container.dispatchEvent(new Event('scroll'));
        container.dispatchEvent(new Event('scrollend'));
      }, 200);
      // Simulate YouTube hydrating reel1's videoId 260ms AFTER scrollend!
      if (downClicks === 1) {
        setTimeout(() => {
          reel1.setAttribute('data-video-id', 'unhydTarget');
        }, 460);
      }
    });

    const doneEvents: Array<{ videoId: string; found: boolean }> = [];
    const nav = new ShortsFeedNavigator({
      syncReelAttributes: () => {},
      readPolymerVideoId: () => undefined,
      onDone: (videoId, found) => doneEvents.push({ videoId, found }),
    });

    try {
      // Target 'unhydTarget' is on reel1 (currently unhydrated): navigator must click Down ONCE,
      // wait for scroll settle + hydration, detect 'unhydTarget', and NEVER click a 2nd time!
      nav.navigateTo('unhydTarget', 'next');
      vi.advanceTimersByTime(1000);
      expect(downClicks).toBe(1);
      expect(simulatedScrollTop).toBe(slotStride);
      expect(doneEvents.at(-1)).toEqual({ videoId: 'unhydTarget', found: true });

      // Fallback test: when native button is absent and at end of reels, advanceOneShortInFeed
      // uses container.scrollBy ONLY (never also dispatching ArrowDown in the same step!).
      downBtn.remove();
      simulatedScrollTop = 2 * slotStride;
      let scrollByCalls = 0;
      let arrowDownEvents = 0;
      container.scrollBy = (() => {
        scrollByCalls++;
      }) as typeof container.scrollBy;
      container.addEventListener('keydown', (e) => {
        if ((e as KeyboardEvent).key === 'ArrowDown') arrowDownEvents++;
      });
      advanceOneShortInFeed('next');
      expect(scrollByCalls).toBe(1);
      expect(arrowDownEvents).toBe(0);
    } finally {
      nav.stop();
      vi.useRealTimers();
      window.history.replaceState({}, '', '/');
    }
  });

  it('keeps upcoming reel_watch_sequence Shorts ahead of S0 on bare /shorts entry even before ruleSetHash loads', () => {
    window.history.pushState({}, '', '/shorts');
    document.body.innerHTML = `<ytd-shorts id="shorts-container"></ytd-shorts>`;

    const requested: VideoCardInput[] = [];
    const navigated: Array<{ videoId: string; direction: 'prev' | 'next' }> = [];
    const scanner = new PreloadedShortsScanner(
      (batch) => requested.push(...batch),
      undefined,
      undefined,
      undefined,
      (videoId, direction) => navigated.push({ videoId, direction })
    );

    const gtaMatch = {
      ruleId: 'r-gta',
      ruleName: 'GTA',
      ruleType: 'highlighter' as const,
      score: 0.92,
      modality: 'description_tags' as const,
      matchSource: 'video_info' as const,
      matchedExcerpt: 'Grand Theft Auto VI',
      matchDetail: 'Game',
      glowColor: '#38bdf8',
    };

    try {
      // Boot before RULES_OR_SETTINGS_UPDATED arrives (`ruleSetHash === ''`) and before S0 mounts
      scanner.start('', true, false);

      // Real YouTube `reel_watch_sequence` returns `[S1, S2, S3]` WITHOUT `S0`!
      scanner.ingestSequenceShorts([
        { videoId: 'seqAhead001', thumbnailUrl: 'https://i.ytimg.com/vi/seqAhead001/frame0.jpg' },
        { videoId: 'seqAhead002', thumbnailUrl: 'https://i.ytimg.com/vi/seqAhead002/frame0.jpg' },
        { videoId: 'seqAhead003', thumbnailUrl: 'https://i.ytimg.com/vi/seqAhead003/frame0.jpg' },
      ]);

      // Must dispatch immediately even while ruleSetHash is '' (never skipped by '' === '')
      expect(requested.map((v) => v.videoId)).toEqual([
        'seqAhead001',
        'seqAhead002',
        'seqAhead003',
      ]);
      requested.length = 0;

      // Now S0 mounts alone (before S1 mounts in DOM) and URL updates to `/shorts/seqFirst000`
      window.history.replaceState({}, '', '/shorts/seqFirst000');
      document.getElementById('shorts-container')!.innerHTML = `
        <ytd-reel-video-renderer id="0" is-active data-video-id="seqFirst000">
          <h2 class="title">Opening Unmatched Short</h2>
        </ytd-reel-video-renderer>
      `;
      scanner.onShortsUrlChanged();
      scanner.scanNow();

      // When real ruleSetHash arrives, S0 MUST sit at index 0 BEFORE [S1, S2, S3] so all
      // upcoming Shorts are re-dispatched as ahead (NOT skipped as isBeforeActive!)
      requested.length = 0;
      scanner.onRulesOrSettingsUpdated('hash-bare-shorts', true, false);
      expect(requested.map((v) => v.videoId)).toEqual([
        'seqFirst000',
        'seqAhead001',
        'seqAhead002',
        'seqAhead003',
      ]);

      // Apply highlight on S2 -> MUST appear in floating queue as `upcoming` ("Up next"), NOT `passed`!
      scanner.applyEvaluationResult(
        {
          videoId: 'seqAhead002',
          surface: 'shorts',
          ruleSetHash: 'hash-bare-shorts',
          topFilter: null,
          topHighlighter: gtaMatch,
          allMatches: [gtaMatch],
          inferenceMs: 4,
          fromCache: false,
        },
        { title: 'All that SWAT backup', channelName: 'GamingClips' }
      );

      const queueRoot = document.getElementById('ytai-shorts-highlight-queue')!;
      expect(queueRoot).not.toBeNull();
      const toggleBtn = queueRoot.querySelector<HTMLButtonElement>('[data-ytai-role="shorts-queue-toggle"]')!;
      const nextBtn = queueRoot.querySelector<HTMLButtonElement>('[data-ytai-role="shorts-queue-next"]')!;
      const prevBtn = queueRoot.querySelector<HTMLButtonElement>('[data-ytai-role="shorts-queue-prev"]')!;
      toggleBtn.click();

      const item = queueRoot.querySelector<HTMLButtonElement>('[data-ytai-video-id="seqAhead002"]')!;
      expect(item.getAttribute('data-ytai-relation')).toBe('upcoming');
      expect(nextBtn.disabled).toBe(false);
      expect(prevBtn.disabled).toBe(true);
      nextBtn.click();
      expect(navigated.at(-1)).toEqual({ videoId: 'seqAhead002', direction: 'next' });
    } finally {
      scanner.stop();
      window.history.replaceState({}, '', '/');
    }
  });

  it('evaluates and highlights mounted next Shorts with poster/Polymer IDs before DOM titles hydrate and preserves Pass 2 highlights', () => {
    window.history.pushState({}, '', '/shorts/curActive00');
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <ytd-reel-video-renderer id="0" is-active data-video-id="curActive00">
          <h2 class="title">Current Unmatched Short</h2>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="1">
          <div class="reel-video-in-sequence-thumbnail">
            <img src="https://i.ytimg.com/vi/nextPoster1/oar2.jpg" />
          </div>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="2" data-ytai-reel-vid="nextPolym02">
        </ytd-reel-video-renderer>
      </ytd-shorts>
    `;

    const reel1 = document.getElementById('1')!;
    const requested: VideoCardInput[] = [];
    const scanner = new PreloadedShortsScanner((batch) => requested.push(...batch));

    const gameMatch = {
      ruleId: 'r-gta',
      ruleName: 'GTA',
      ruleType: 'highlighter' as const,
      score: 0.92,
      modality: 'description_tags' as const,
      matchSource: 'video_info' as const,
      matchedExcerpt: 'Grand Theft Auto V',
      matchDetail: 'Game',
      glowColor: '#38bdf8',
    };

    try {
      // Even WITHOUT any `reel_watch_sequence` message, mounted upcoming reels with a poster
      // thumbnail or Polymer-verified `data-ytai-reel-vid` must dispatch immediately with empty title
      // (never synthetic "Short <id>") so SW Pass 2A hydrates and evaluates them ahead of scrolling!
      scanner.start('hash-next-poster', true, false);

      expect(requested.map((v) => v.videoId)).toEqual(['curActive00', 'nextPoster1', 'nextPolym02']);
      const nextPosterReq = requested.find((v) => v.videoId === 'nextPoster1')!;
      const nextPolymReq = requested.find((v) => v.videoId === 'nextPolym02')!;
      expect(nextPosterReq.title).toBe('');
      expect(nextPosterReq.priority).toBe(1);
      expect(nextPosterReq.thumbnailUrl).toBe('https://i.ytimg.com/vi/nextPoster1/oar2.jpg');
      expect(nextPolymReq.title).toBe('');
      expect(nextPolymReq.priority).toBe(1);

      // SW Pass 2A/2Attr resolves real title + Game match -> DOM highlight frame + queue entry appear immediately!
      scanner.applyEvaluationResult(
        {
          videoId: 'nextPoster1',
          surface: 'shorts',
          ruleSetHash: 'hash-next-poster',
          topFilter: null,
          topHighlighter: gameMatch,
          allMatches: [gameMatch],
          inferenceMs: 6,
          fromCache: false,
        },
        { title: "Get Skyrim'd boi!!!", channelName: 'OneOfManyIdiots' }
      );

      expect(reel1.getAttribute('data-ytai-highlighted-short')).toBe('true');
      expect(reel1.querySelector('[data-ytai-role="highlighted-shorts-frame"]')).not.toBeNull();
      const queueRoot = document.getElementById('ytai-shorts-highlight-queue')!;
      expect(queueRoot).not.toBeNull();
      queueRoot.querySelector<HTMLButtonElement>('[data-ytai-role="shorts-queue-toggle"]')!.click();
      const queuedItem = queueRoot.querySelector<HTMLButtonElement>('[data-ytai-video-id="nextPoster1"]')!;
      expect(queuedItem.getAttribute('data-ytai-relation')).toBe('upcoming');
      expect(queuedItem.textContent).toContain("Get Skyrim'd boi!!!");

      // When YouTube later hydrates `<h2>` in DOM and an empty Pass 1 rescan arrives under the SAME
      // ruleSetHash, the Pass 2 Game highlight frame and queue item MUST stay intact!
      const h2 = document.createElement('h2');
      h2.className = 'title';
      h2.textContent = "Get Skyrim'd boi!!!";
      reel1.appendChild(h2);
      scanner.scanNow();
      scanner.applyEvaluationResult({
        videoId: 'nextPoster1',
        surface: 'shorts',
        ruleSetHash: 'hash-next-poster',
        topFilter: null,
        topHighlighter: null,
        allMatches: [],
        inferenceMs: 1,
        fromCache: false,
      });

      expect(reel1.getAttribute('data-ytai-highlighted-short')).toBe('true');
      expect(reel1.querySelector('[data-ytai-role="highlighted-shorts-frame"]')).not.toBeNull();
      expect(
        document.querySelector('#ytai-shorts-highlight-queue [data-ytai-video-id="nextPoster1"]')
      ).not.toBeNull();
    } finally {
      scanner.stop();
      window.history.replaceState({}, '', '/');
    }
  });

  it('binds a mounted DOM reel immediately when an off-DOM sequence evaluation result returns before scanNow tracks it', () => {
    window.history.pushState({}, '', '/shorts/lateActv000');
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <ytd-reel-video-renderer id="0" is-active data-video-id="lateActv000">
          <h2 class="title">Active Short</h2>
        </ytd-reel-video-renderer>
      </ytd-shorts>
    `;

    const scanner = new PreloadedShortsScanner(() => {});
    const hlMatch = {
      ruleId: 'r-synth',
      ruleName: 'Synthwave',
      ruleType: 'highlighter' as const,
      score: 0.91,
      modality: 'exact_text' as const,
      glowColor: '#38bdf8',
    };

    try {
      scanner.start('hash-late-bind', true, false);
      scanner.ingestSequenceShorts([{ videoId: 'lateNext001' }]);

      // YouTube mounts the next reel in DOM right before VIDEO_EVALUATED returns (before debounced scanNow fires)
      const reel1 = document.createElement('ytd-reel-video-renderer');
      reel1.setAttribute('data-video-id', 'lateNext001');
      document.getElementById('shorts-container')!.appendChild(reel1);

      scanner.applyEvaluationResult(
        {
          videoId: 'lateNext001',
          surface: 'shorts',
          ruleSetHash: 'hash-late-bind',
          topFilter: null,
          topHighlighter: hlMatch,
          allMatches: [hlMatch],
          inferenceMs: 3,
          fromCache: false,
        },
        { title: 'Retro Synthwave Mix', channelName: 'NeonFM' }
      );

      // Must bind the connected DOM reel at 0ms AND paint its glow frame + populate the floating queue!
      expect(reel1.getAttribute('data-ytai-highlighted-short')).toBe('true');
      expect(reel1.querySelector('[data-ytai-role="highlighted-shorts-frame"]')).not.toBeNull();
      expect(document.getElementById('ytai-shorts-highlight-queue')).not.toBeNull();
    } finally {
      scanner.stop();
      window.history.replaceState({}, '', '/');
    }
  });

  it('never deletes earlier highlighted Shorts from the queue when YouTube recycles their DOM reels into ads or unrelated Shorts while navigating via the menu', () => {
    window.history.pushState({}, '', '/shorts/keepHl00001');
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <ytd-reel-video-renderer id="0" is-active data-video-id="keepHl00001">
          <h2 class="title">GTA 6 Trailer Breakdown</h2>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="1" data-video-id="keepHl00002">
          <h2 class="title">GTA 6 Map Leak</h2>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="2" data-video-id="keepHl00003">
          <h2 class="title">GTA 6 Release Date</h2>
        </ytd-reel-video-renderer>
      </ytd-shorts>
    `;

    const reel0 = document.getElementById('0')!;
    const reel1 = document.getElementById('1')!;
    const reel2 = document.getElementById('2')!;
    const navigated: Array<{ videoId: string; direction: 'prev' | 'next' }> = [];
    const scanner = new PreloadedShortsScanner(
      () => {},
      undefined,
      undefined,
      undefined,
      (videoId, direction) => navigated.push({ videoId, direction })
    );
    const gtaMatch = {
      ruleId: 'r-gta',
      ruleName: 'GTA',
      ruleType: 'highlighter' as const,
      score: 0.96,
      modality: 'exact_text' as const,
      matchSource: 'title' as const,
      glowColor: '#38bdf8',
    };

    try {
      scanner.start('hash-keep-queue', true, true);
      for (const vid of ['keepHl00001', 'keepHl00002', 'keepHl00003']) {
        scanner.applyEvaluationResult({
          videoId: vid,
          surface: 'shorts',
          ruleSetHash: 'hash-keep-queue',
          topFilter: null,
          topHighlighter: gtaMatch,
          allMatches: [gtaMatch],
          inferenceMs: 2,
          fromCache: false,
        });
      }

      const queueRoot = document.getElementById('ytai-shorts-highlight-queue')!;
      queueRoot.querySelector<HTMLButtonElement>('[data-ytai-role="shorts-queue-toggle"]')!.click();
      // Click #3 in the menu to jump down
      queueRoot.querySelector<HTMLButtonElement>('[data-ytai-video-id="keepHl00003"]')!.click();
      expect(navigated).toEqual([{ videoId: 'keepHl00003', direction: 'next' }]);

      // Simulate YouTube moving active to #3 and recycling:
      // 1) reel0 (previously keepHl00001) into a Sponsored Ad with no 11-char ID
      reel0.removeAttribute('is-active');
      reel0.removeAttribute('data-video-id');
      reel0.setAttribute('is-ad', '');
      reel0.innerHTML = `<yt-ad-badge-view-model>Sponsored</yt-ad-badge-view-model><h2 class="title">Sponsored Ad</h2>`;

      // 2) reel1 (previously keepHl00002) mid-recycle: YouTube swaps <h2> to an unrelated Short
      //    BEFORE updating data-video-id, and an empty evaluation result returns for keepHl00002
      reel1.querySelector('h2')!.textContent = 'Unrelated Cooking Short';
      reel2.setAttribute('is-active', '');
      window.history.replaceState({}, '', '/shorts/keepHl00003');

      scanner.onShortsNavigateDone('keepHl00003', true);
      scanner.scanNow();
      scanner.applyEvaluationResult({
        videoId: 'keepHl00002',
        surface: 'shorts',
        ruleSetHash: 'hash-keep-queue',
        topFilter: null,
        topHighlighter: null,
        allMatches: [],
        inferenceMs: 2,
        fromCache: false,
      });

      // Re-open drawer and verify ALL 3 highlighted Shorts remain in the queue with intact titles!
      queueRoot.querySelector<HTMLButtonElement>('[data-ytai-role="shorts-queue-toggle"]')!.click();
      const items = [...queueRoot.querySelectorAll<HTMLButtonElement>('[data-ytai-role="shorts-queue-item"]')];
      expect(items.map((el) => el.getAttribute('data-ytai-video-id'))).toEqual([
        'keepHl00001',
        'keepHl00002',
        'keepHl00003',
      ]);
      expect(items.map((el) => el.getAttribute('data-ytai-relation'))).toEqual([
        'passed',
        'passed',
        'playing',
      ]);
      expect(items[0].textContent).toContain('GTA 6 Trailer Breakdown');
      expect(items[1].textContent).toContain('GTA 6 Map Leak');
      // And reel0 (now an ad) still has its DOM highlight stripped
      expect(reel0.querySelector('[data-ytai-role="highlighted-shorts-frame"]')).toBeNull();
    } finally {
      scanner.stop();
      window.history.replaceState({}, '', '/');
    }
  });

  it('falls back to opening the direct /shorts/<id> link when an evicted Short is no longer reachable by scrolling, but never on user interruption', () => {
    vi.useFakeTimers();
    window.history.pushState({}, '', '/shorts/curFeed0005');
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container" style="overflow-y: scroll;">
        <ytd-reel-video-renderer id="0" is-active data-video-id="curFeed0005"></ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="1" data-video-id="curFeed0006"></ytd-reel-video-renderer>
      </ytd-shorts>
    `;

    const container = document.getElementById('shorts-container')!;
    const reel0 = document.getElementById('0')!;
    const reel1 = document.getElementById('1')!;
    let simulatedScrollTop = 0;
    Object.defineProperty(container, 'clientHeight', { configurable: true, value: 900 });
    Object.defineProperty(container, 'scrollHeight', { configurable: true, value: 1800 });
    Object.defineProperty(container, 'scrollTop', {
      configurable: true,
      get: () => simulatedScrollTop,
      set: (val: number) => {
        simulatedScrollTop = Math.max(0, Math.min(900, val));
      },
    });
    container.getBoundingClientRect = () =>
      ({ top: 0, bottom: 900, height: 900, left: 0, right: 600, width: 600 }) as DOMRect;
    reel0.getBoundingClientRect = () =>
      ({ top: -simulatedScrollTop, bottom: 900 - simulatedScrollTop, height: 900, left: 100, right: 450, width: 350 }) as DOMRect;
    reel1.getBoundingClientRect = () =>
      ({ top: 900 - simulatedScrollTop, bottom: 1800 - simulatedScrollTop, height: 900, left: 100, right: 450, width: 350 }) as DOMRect;

    const doneEvents: Array<{ videoId: string; found: boolean }> = [];
    const openedLinks: string[] = [];
    const nav = new ShortsFeedNavigator({
      syncReelAttributes: () => {},
      readPolymerVideoId: () => undefined,
      onDone: (videoId, found) => doneEvents.push({ videoId, found }),
      openShortLink: (videoId) => openedLinks.push(videoId),
    });

    try {
      // 1. Target `evictedPrev` was evicted above top of feed (already at scrollTop = 0, no Up button):
      //    after trying once and confirming scroll cannot move up, falls back to direct /shorts link!
      nav.navigateTo('evictedPrev', 'prev');
      vi.advanceTimersByTime(800);
      expect(doneEvents.at(-1)).toEqual({ videoId: 'evictedPrev', found: false });
      expect(openedLinks).toEqual(['evictedPrev']);

      // 2. If user cancels stepping with stop(false) / interruption before fallback triggers,
      //    direct /shorts link MUST NOT be opened!
      openedLinks.length = 0;
      nav.navigateTo('cancelledId', 'prev');
      vi.advanceTimersByTime(100);
      nav.stop(false);
      vi.advanceTimersByTime(1000);
      expect(openedLinks).toEqual([]);

      // 3. Target `missingNext` is unreachable scrolling down (hits bottom boundary and stagnates):
      //    falls back to direct /shorts link cleanly!
      nav.navigateTo('missingNext', 'next');
      vi.advanceTimersByTime(5000);
      expect(doneEvents.at(-1)).toEqual({ videoId: 'missingNext', found: false });
      expect(openedLinks).toEqual(['missingNext']);
    } finally {
      nav.stop();
      vi.useRealTimers();
      window.history.replaceState({}, '', '/');
    }
  });

  it('prevents infinite scrolling loops via beyondTargetIds overshoot detection, tight expectedHops cap, and live menu click direction', () => {
    vi.useFakeTimers();
    window.history.pushState({}, '', '/shorts/loopStart00');
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container" style="overflow-y: scroll;">
        <div id="navigation-button-down"><button type="button">Down</button></div>
        <ytd-reel-video-renderer id="hidden-dup" hidden data-video-id="droppedS001"></ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="0" is-active data-video-id="loopStart00"></ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="1" data-video-id="afterDrop02"></ytd-reel-video-renderer>
      </ytd-shorts>
    `;

    const container = document.getElementById('shorts-container')!;
    const downBtn = document.querySelector<HTMLButtonElement>('#navigation-button-down button')!;
    const hiddenDup = document.getElementById('hidden-dup')!;
    const reel0 = document.getElementById('0')!;
    const reel1 = document.getElementById('1')!;
    const slotStride = 900;
    let simulatedScrollTop = 0;

    Object.defineProperty(container, 'clientHeight', { configurable: true, value: 900 });
    Object.defineProperty(container, 'scrollHeight', { configurable: true, value: 18000 });
    Object.defineProperty(container, 'scrollTop', {
      configurable: true,
      get: () => simulatedScrollTop,
      set: (val: number) => {
        simulatedScrollTop = val;
      },
    });
    container.getBoundingClientRect = () =>
      ({ top: 0, bottom: 900, height: 900, left: 0, right: 600, width: 600 }) as DOMRect;
    downBtn.getBoundingClientRect = () =>
      ({ top: 450, bottom: 500, height: 50, left: 520, right: 570, width: 50 }) as DOMRect;
    hiddenDup.getBoundingClientRect = () =>
      ({ top: 0, bottom: 0, height: 0, left: 0, right: 0, width: 0 }) as DOMRect;

    const visibleReels: HTMLElement[] = [reel0, reel1];
    const bindVisibleRects = () => {
      visibleReels.forEach((r, idx) => {
        r.getBoundingClientRect = () => {
          const top = idx * slotStride - simulatedScrollTop;
          return { top, bottom: top + 900, height: 900, left: 100, right: 450, width: 350 } as DOMRect;
        };
      });
    };
    bindVisibleRects();

    let downClicks = 0;
    downBtn.addEventListener('click', () => {
      downClicks++;
      const nextIdx = Math.round(simulatedScrollTop / slotStride) + 1;
      // Simulate YouTube's infinite Shorts feed appending a brand-new reel on every Down click!
      while (visibleReels.length <= nextIdx) {
        const extra = document.createElement('ytd-reel-video-renderer');
        extra.setAttribute('data-video-id', `infFeed00${String(visibleReels.length).padStart(2, '0')}`);
        container.appendChild(extra);
        visibleReels.push(extra);
      }
      bindVisibleRects();
      simulatedScrollTop = nextIdx * slotStride;
      container.dispatchEvent(new Event('scroll'));
      container.dispatchEvent(new Event('scrollend'));
    });

    const openedLinks: string[] = [];
    const nav = new ShortsFeedNavigator({
      syncReelAttributes: () => {},
      readPolymerVideoId: () => undefined,
      onDone: () => {},
      openShortLink: (vid) => openedLinks.push(vid),
    });

    try {
      // 1. Target `droppedS001` was dropped from YouTube's live sequence (only a hidden 0px dup exists),
      //    and Hop 1 lands on `afterDrop02` (which is in `beyondTargetIds`): MUST stop after 1 hop
      //    instead of scrolling infinitely down the feed, and open `/shorts/droppedS001`!
      nav.navigateTo('droppedS001', 'next', {
        expectedHops: 1,
        beyondTargetIds: ['afterDrop02'],
      });
      vi.advanceTimersByTime(1500);
      expect(downClicks).toBe(1);
      expect(openedLinks).toEqual(['droppedS001']);

      // 2. Even with an infinite stream of unknown Shorts (not in `beyondTargetIds`), a 1-hop target
      //    is tightly bounded to `expectedHops + 4` = 5 hops max (never 30+ hops!) before link fallback!
      downClicks = 0;
      openedLinks.length = 0;
      nav.navigateTo('neverFound9', 'next', { expectedHops: 1 });
      vi.advanceTimersByTime(10000);
      expect(downClicks).toBe(5);
      expect(openedLinks).toEqual(['neverFound9']);

      // 3. Clicking a menu item after scrolling past it while the drawer stayed open recomputes
      //    live direction ('prev' instead of stale 'next') and passes expectedHops + beyondTargetIds!
      vi.useRealTimers();
      window.history.replaceState({}, '', '/shorts/menuDir0000');
      document.body.innerHTML = `
        <ytd-shorts id="shorts-container">
          <ytd-reel-video-renderer id="m0" is-active data-video-id="menuDir0000"><h2 class="title">S0</h2></ytd-reel-video-renderer>
          <ytd-reel-video-renderer id="m1" data-video-id="menuDir0001"><h2 class="title">S1</h2></ytd-reel-video-renderer>
          <ytd-reel-video-renderer id="m2" data-video-id="menuDir0002"><h2 class="title">S2</h2></ytd-reel-video-renderer>
        </ytd-shorts>
      `;
      const navCalls: Array<{
        videoId: string;
        direction: 'prev' | 'next';
        expectedHops?: number;
        beyondTargetIds?: string[];
      }> = [];
      const scanner = new PreloadedShortsScanner(
        () => {},
        undefined,
        undefined,
        undefined,
        (videoId, direction, hint) =>
          navCalls.push({
            videoId,
            direction,
            expectedHops: hint?.expectedHops,
            beyondTargetIds: hint?.beyondTargetIds,
          })
      );
      const hlMatch = {
        ruleId: 'r-menu',
        ruleName: 'MenuRule',
        ruleType: 'highlighter' as const,
        score: 0.95,
        modality: 'exact_text' as const,
        glowColor: '#38bdf8',
      };
      try {
        scanner.start('hash-menu-dir', true, false);
        scanner.applyEvaluationResult({
          videoId: 'menuDir0001',
          surface: 'shorts',
          ruleSetHash: 'hash-menu-dir',
          topFilter: null,
          topHighlighter: hlMatch,
          allMatches: [hlMatch],
          inferenceMs: 1,
          fromCache: false,
        });
        const queueRoot = document.getElementById('ytai-shorts-highlight-queue')!;
        queueRoot.querySelector<HTMLButtonElement>('[data-ytai-role="shorts-queue-toggle"]')!.click();
        const row1 = queueRoot.querySelector<HTMLButtonElement>('[data-ytai-video-id="menuDir0001"]')!;
        expect(row1.getAttribute('data-ytai-relation')).toBe('upcoming');

        // User scrolls past menuDir0001 onto menuDir0002 BEFORE clicking row1 in the open drawer!
        document.getElementById('m0')!.removeAttribute('is-active');
        document.getElementById('m2')!.setAttribute('is-active', '');
        window.history.replaceState({}, '', '/shorts/menuDir0002');

        row1.click();
        expect(navCalls).toEqual([
          {
            videoId: 'menuDir0001',
            direction: 'prev',
            expectedHops: 1,
            beyondTargetIds: ['menuDir0000'],
          },
        ]);
      } finally {
        scanner.stop();
      }
    } finally {
      nav.stop();
      vi.useRealTimers();
      window.history.replaceState({}, '', '/');
    }
  });

  it('prevents recycled Shorts overlay titles from leaking across videoIds and clears stale title highlights when authoritative metadata arrives', () => {
    window.history.pushState({}, '', '/shorts/hOamRsMd91k');
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <ytd-reel-video-renderer id="reel-recycled" is-active>
          <div class="reel-video-in-sequence-thumbnail">
            <img src="https://i.ytimg.com/vi/hOamRsMd91k/oar2.jpg" />
          </div>
          <div id="overlay">
            <yt-shorts-video-title-view-model>
              <h2>GTA 6 Insane Stunt Compilation</h2>
            </yt-shorts-video-title-view-model>
            <yt-reel-channel-bar-view-model>
              <a href="/@gtaclips">GTAClips</a>
            </yt-reel-channel-bar-view-model>
          </div>
        </ytd-reel-video-renderer>
      </ytd-shorts>
    `;

    const reel = document.getElementById('reel-recycled')!;
    const posterImg = reel.querySelector<HTMLImageElement>('img')!;
    const h2 = reel.querySelector('h2')!;
    const chanLink = reel.querySelector('a')!;

    // 1. Authoritative exact-videoId metadata ALWAYS beats a lagging recycled DOM <h2>
    const metaPreferred = extractPreloadedShortInput(
      reel,
      {
        title: 'iShowSpeed Finally Fought Back in 2026 💪🔥',
        channelName: 'deagzzzshorts',
      },
      '5Vh5SU2XL8c'
    );
    expect(metaPreferred).not.toBeNull();
    expect(metaPreferred!.videoId).toBe('5Vh5SU2XL8c');
    expect(metaPreferred!.title).toBe('iShowSpeed Finally Fought Back in 2026 💪🔥');
    expect(metaPreferred!.channelName).toBe('deagzzzshorts');

    // 2. When a reel recycles from GTA Short -> 5Vh5SU2XL8c BEFORE YouTube updates <h2> (and before
    //    metaByVideoId hydrates), PreloadedShortsScanner MUST suppress the outgoing GTA <h2> and
    //    dispatch empty title for Pass 2A hydration instead of poisoning 5Vh5SU2XL8c with "GTA"!
    const requested: VideoCardInput[] = [];
    const scanner = new PreloadedShortsScanner((batch) => requested.push(...batch));
    const gtaTitleMatch = {
      ruleId: 'r-gta',
      ruleName: 'GTA',
      ruleType: 'highlighter' as const,
      score: 0.98,
      modality: 'exact_text' as const,
      matchSource: 'title' as const,
      matchedExcerpt: 'gta',
      glowColor: '#38bdf8',
    };

    try {
      scanner.start('hash-5vh5', true, false);
      expect(requested).toHaveLength(1);
      expect(requested[0].videoId).toBe('hOamRsMd91k');
      expect(requested[0].title).toBe('GTA 6 Insane Stunt Compilation');

      // Recycle reel poster to 5Vh5SU2XL8c while <h2> STILL shows outgoing GTA title!
      requested.length = 0;
      posterImg.src = 'https://i.ytimg.com/vi/5Vh5SU2XL8c/oar2.jpg';
      window.history.replaceState({}, '', '/shorts/5Vh5SU2XL8c');
      scanner.onShortsUrlChanged();
      scanner.scanNow();

      expect(requested).toHaveLength(1);
      expect(requested[0].videoId).toBe('5Vh5SU2XL8c');
      expect(requested[0].title).toBe('');
      expect(requested[0].channelName).toBe('');

      // Once YouTube finishes updating <h2> & channel to 5Vh5SU2XL8c's real text, scanner dispatches the real title!
      requested.length = 0;
      h2.textContent = 'iShowSpeed Finally Fought Back in 2026 💪🔥';
      chanLink.textContent = 'deagzzzshorts';
      scanner.scanNow();

      expect(requested).toHaveLength(1);
      expect(requested[0].videoId).toBe('5Vh5SU2XL8c');
      expect(requested[0].title).toBe('iShowSpeed Finally Fought Back in 2026 💪🔥');
      expect(requested[0].channelName).toBe('deagzzzshorts');

      // 3. Even if a Short had been falsely highlighted with a stale DOM title first, authoritative
      //    resolvedMeta from SW /player returning a non-match MUST clear the stale highlight & queue entry!
      const staleReel = document.createElement('ytd-reel-video-renderer');
      staleReel.setAttribute('data-video-id', 'staleFix001');
      staleReel.innerHTML = `<h2 class="title">GTA 6 Stale Recycled Title</h2>`;
      document.getElementById('shorts-container')!.appendChild(staleReel);
      scanner.scanNow();
      scanner.applyEvaluationResult({
        videoId: 'staleFix001',
        surface: 'shorts',
        ruleSetHash: 'hash-5vh5',
        topFilter: null,
        topHighlighter: gtaTitleMatch,
        allMatches: [gtaTitleMatch],
        inferenceMs: 1,
        fromCache: false,
      });
      expect(staleReel.getAttribute('data-ytai-highlighted-short')).toBe('true');

      // SW Pass 2A corrects the title via authoritative /player metadata -> non-match clears highlight!
      scanner.applyEvaluationResult(
        {
          videoId: 'staleFix001',
          surface: 'shorts',
          ruleSetHash: 'hash-5vh5',
          topFilter: null,
          topHighlighter: null,
          allMatches: [],
          inferenceMs: 2,
          fromCache: false,
        },
        { title: 'iShowSpeed Finally Fought Back in 2026 💪🔥', channelName: 'deagzzzshorts' }
      );
      expect(staleReel.hasAttribute('data-ytai-highlighted-short')).toBe(false);
      expect(
        document.querySelector('#ytai-shorts-highlight-queue [data-ytai-video-id="staleFix001"]')
      ).toBeNull();

      // 4. Feed/Search extractCardInput never fabricates videoId as a synthetic title when only channel hydrated
      const cardNoTitle = document.createElement('ytd-rich-item-renderer');
      cardNoTitle.innerHTML = `
        <a id="thumbnail" href="/shorts/5Vh5SU2XL8c"></a>
        <ytd-channel-name><a href="/@deagzzzshorts">deagzzzshorts</a></ytd-channel-name>
      `;
      const extracted = extractCardInput(cardNoTitle, 'feed', 2);
      expect(extracted).not.toBeNull();
      expect(extracted!.videoId).toBe('5Vh5SU2XL8c');
      expect(extracted!.title).toBe('');

      // 5. Authoritative MAIN-world channel correction clears a stale recycled channel highlight
      //    (even when the Short's title already matched), while benign @handle -> DisplayName keeps valid state!
      const staleChanReel = document.createElement('ytd-reel-video-renderer');
      staleChanReel.setAttribute('data-video-id', '8wt-n6W0aA4');
      staleChanReel.innerHTML = `
        <h2 class="title">Can Games Beat the REAL Nissan 350Z Sound? 🔊</h2>
        <yt-reel-channel-bar-view-model><a href="/@GTAClips">@GTAClips</a></yt-reel-channel-bar-view-model>
      `;
      document.getElementById('shorts-container')!.appendChild(staleChanReel);
      scanner.scanNow();
      const gtaChanMatch = {
        ruleId: 'rule-gta',
        ruleName: 'GTA',
        ruleType: 'highlighter' as const,
        score: 0.98,
        modality: 'exact_text' as const,
        matchSource: 'channel' as const,
        matchedExcerpt: 'gta',
        glowColor: '#38bdf8',
      };
      scanner.applyEvaluationResult({
        videoId: '8wt-n6W0aA4',
        surface: 'shorts',
        ruleSetHash: 'hash-5vh5',
        topFilter: null,
        topHighlighter: gtaChanMatch,
        allMatches: [gtaChanMatch],
        inferenceMs: 1,
        fromCache: false,
      });
      expect(staleChanReel.getAttribute('data-ytai-highlighted-short')).toBe('true');

      requested.length = 0;
      scanner.ingestVideoMeta('8wt-n6W0aA4', {
        title: 'Can Games Beat the REAL Nissan 350Z Sound? 🔊',
        channelName: 'NPCAPIENS',
        category: 'Gaming',
      });
      expect(staleChanReel.hasAttribute('data-ytai-highlighted-short')).toBe(false);
      expect(
        document.querySelector('#ytai-shorts-highlight-queue [data-ytai-video-id="8wt-n6W0aA4"]')
      ).toBeNull();
      scanner.scanNow();
      const reevalChan = requested.find((v) => v.videoId === '8wt-n6W0aA4');
      expect(reevalChan?.channelName).toBe('NPCAPIENS');

      // Benign @NPCAPIENS -> NPCAPIENS handle normalization must NOT wipe an existing valid highlight
      const validChanMatch = {
        ruleId: 'rule-forza',
        ruleName: 'Forza',
        ruleType: 'highlighter' as const,
        score: 0.92,
        modality: 'description_tags' as const,
        matchSource: 'video_info' as const,
        matchedExcerpt: 'Forza Horizon 6',
        matchDetail: 'Game',
        glowColor: '#22c55e',
      };
      scanner.applyEvaluationResult({
        videoId: '8wt-n6W0aA4',
        surface: 'shorts',
        ruleSetHash: 'hash-5vh5',
        topFilter: null,
        topHighlighter: validChanMatch,
        allMatches: [validChanMatch],
        inferenceMs: 1,
        fromCache: false,
      });
      expect(staleChanReel.getAttribute('data-ytai-highlighted-short')).toBe('true');
      scanner.ingestVideoMeta('8wt-n6W0aA4', {
        title: 'Can Games Beat the REAL Nissan 350Z Sound? 🔊',
        channelName: '@NPCAPIENS',
        category: 'Gaming',
      });
      expect(staleChanReel.getAttribute('data-ytai-highlighted-short')).toBe('true');
    } finally {
      scanner.stop();
      window.history.replaceState({}, '', '/');
    }
  });

  it('pauses mounted and sequence Shorts evaluation while gated and re-evaluates cleanly when resumed with same ruleSetHash', () => {
    window.history.replaceState({}, '', '/shorts/pauseSh0001');
    document.body.innerHTML = `
      <ytd-shorts>
        <div id="shorts-container">
          <ytd-reel-video-renderer is-active data-video-id="pauseSh0001">
            <h2 class="title">Mounted Short While Paused</h2>
            <ytd-channel-name><a href="/@creator">Creator</a></ytd-channel-name>
          </ytd-reel-video-renderer>
        </div>
      </ytd-shorts>
    `;

    const requested: VideoCardInput[] = [];
    const scanner = new PreloadedShortsScanner((batch) => requested.push(...batch));
    try {
      scanner.start('hash-same', false, true);
      scanner.ingestSequenceShorts([
        {
          videoId: 'pauseSh0002',
          title: 'Upcoming Short While Paused',
          channelName: 'Next Creator',
          thumbnailUrl: 'https://i.ytimg.com/vi/pauseSh0002/hqdefault.jpg',
        },
      ]);
      expect(requested).toHaveLength(0);

      // Model becomes ready -> resumes with unchanged ruleSetHash and evaluates both mounted & sequence Shorts
      scanner.onRulesOrSettingsUpdated('hash-same', true, true);
      const ids = requested.map((v) => v.videoId);
      expect(ids).toContain('pauseSh0001');
      expect(ids).toContain('pauseSh0002');
    } finally {
      scanner.stop();
      window.history.replaceState({}, '', '/');
    }
  });

  it('persists Hide rules across partial rescans and reel recycling, self-heals stripped masks, and handles live Highlight/Hide rule switches on Shorts', () => {
    window.history.replaceState({}, '', '/shorts/hideSh00001');
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <ytd-reel-video-renderer id="0" is-active data-video-id="hideSh00001">
          <div id="player-container">
            <div id="shorts-player">
              <video class="video-stream html5-main-video"></video>
            </div>
          </div>
          <h2 class="title">Gaming Clips Compilation</h2>
          <ytd-channel-name><a href="/@gamer">Gamer</a></ytd-channel-name>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="1" data-video-id="hideSh00002">
          <h2 class="title">Second Gaming Short</h2>
          <ytd-channel-name><a href="/@gamer2">Gamer2</a></ytd-channel-name>
        </ytd-reel-video-renderer>
      </ytd-shorts>
    `;

    const reel0 = document.getElementById('0')!;
    const reel1 = document.getElementById('1')!;
    const sharedVideo = reel0.querySelector('video')!;
    let isPaused = false;
    Object.defineProperty(sharedVideo, 'paused', {
      configurable: true,
      get: () => isPaused,
    });
    const pauseSpy = vi.spyOn(sharedVideo, 'pause').mockImplementation(() => {
      isPaused = true;
    });

    const requested: VideoCardInput[] = [];
    const scanner = new PreloadedShortsScanner((batch) => requested.push(...batch));

    const makeHide = (
      videoId: string,
      ruleSetHash: string,
      modality: 'exact_text' | 'semantic_text' = 'semantic_text'
    ): VideoEvaluationResult => ({
      videoId,
      surface: 'shorts',
      ruleSetHash,
      topFilter: {
        ruleId: 'r-switch-short',
        ruleName: 'Gaming',
        ruleType: 'filter',
        score: 0.91,
        modality,
      },
      topHighlighter: null,
      allMatches: [
        {
          ruleId: 'r-switch-short',
          ruleName: 'Gaming',
          ruleType: 'filter',
          score: 0.91,
          modality,
        },
      ],
      inferenceMs: 2,
      fromCache: false,
    });

    const makeHighlight = (videoId: string, ruleSetHash: string): VideoEvaluationResult => ({
      videoId,
      surface: 'shorts',
      ruleSetHash,
      topFilter: null,
      topHighlighter: {
        ruleId: 'r-switch-short',
        ruleName: 'Gaming',
        ruleType: 'highlighter',
        score: 0.91,
        modality: 'semantic_text',
        glowColor: '#38bdf8',
      },
      allMatches: [
        {
          ruleId: 'r-switch-short',
          ruleName: 'Gaming',
          ruleType: 'highlighter',
          score: 0.91,
          modality: 'semantic_text',
          glowColor: '#38bdf8',
        },
      ],
      inferenceMs: 2,
      fromCache: false,
    });

    const makeCleanPass1 = (videoId: string, ruleSetHash: string): VideoEvaluationResult => ({
      videoId,
      surface: 'shorts',
      ruleSetHash,
      topFilter: null,
      topHighlighter: null,
      allMatches: [],
      inferenceMs: 1,
      fromCache: false,
    });

    try {
      // 1. Start with Highlight rule -> highlight renders cleanly
      scanner.start('hash-hl', true, false);
      scanner.applyEvaluationResult(makeHighlight('hideSh00001', 'hash-hl'));
      expect(reel0.getAttribute('data-ytai-highlighted-short')).toBe('true');
      expect(reel0.querySelector(':scope > [data-ytai-role="mask-overlay"]')).toBeNull();

      // 2. Switch same rule live to Hide -> highlight removed, mask mounted, video paused
      scanner.onRulesOrSettingsUpdated('hash-hide-1', true, false);
      scanner.applyEvaluationResult(makeHide('hideSh00001', 'hash-hide-1', 'semantic_text'));
      expect(reel0.getAttribute('data-ytai-highlighted-short')).toBeNull();
      expect(reel0.getAttribute('data-ytai-masked')).toBe('true');
      expect(reel0.querySelector(':scope > [data-ytai-role="mask-overlay"]')).not.toBeNull();
      expect(pauseSpy).toHaveBeenCalled();

      // 3. Subsequent empty Pass 1 DOM rescan under same hash must NOT drop semantic_text / exact_text Hide match
      scanner.applyEvaluationResult(makeCleanPass1('hideSh00001', 'hash-hide-1'));
      expect(reel0.getAttribute('data-ytai-masked')).toBe('true');
      expect(reel0.querySelector(':scope > [data-ytai-role="mask-overlay"]')).not.toBeNull();

      // 4. Reveal / Continue unmasks and clears pause, then switching Highlight -> Hide re-masks again!
      reel0.querySelector<HTMLButtonElement>('.ytai-shorts-frame button')!.click();
      expect(reel0.querySelector(':scope > [data-ytai-role="mask-overlay"]')).toBeNull();
      expect(reel0.getAttribute('data-ytai-revealed-blocked')).toBe('true');

      scanner.onRulesOrSettingsUpdated('hash-hl-2', true, false);
      expect(reel0.getAttribute('data-ytai-revealed-blocked')).toBeNull();
      scanner.applyEvaluationResult(makeHighlight('hideSh00001', 'hash-hl-2'));
      expect(reel0.getAttribute('data-ytai-highlighted-short')).toBe('true');

      isPaused = false;
      scanner.onRulesOrSettingsUpdated('hash-hide-2', true, false);
      scanner.applyEvaluationResult(makeHide('hideSh00001', 'hash-hide-2', 'exact_text'));
      expect(reel0.getAttribute('data-ytai-masked')).toBe('true');
      expect(reel0.querySelector(':scope > [data-ytai-role="mask-overlay"]')).not.toBeNull();

      // 5. If YouTube Polymer strips the mask overlay on reel0, scanNow() self-heals & remounts it
      reel0.querySelector(':scope > [data-ytai-role="mask-overlay"]')?.remove();
      reel0.removeAttribute('data-ytai-masked');
      scanner.scanNow();
      expect(reel0.getAttribute('data-ytai-masked')).toBe('true');
      expect(reel0.querySelector(':scope > [data-ytai-role="mask-overlay"]')).not.toBeNull();

      // 6. Switching to Highlight removes mask/blockedResult cleanly even if reel1 hasn't evaluated yet
      scanner.onRulesOrSettingsUpdated('hash-hl-3', true, false);
      expect(reel0.getAttribute('data-ytai-masked')).toBeNull();
      expect(reel0.querySelector(':scope > [data-ytai-role="mask-overlay"]')).toBeNull();

      // 7. Off-DOM Hide result for a non-sequence Short (hideSh00003) persists in blockedResultsByVideoId
      //    and masks immediately when its reel mounts/recycles onto DOM without needing a worker re-emit
      scanner.onRulesOrSettingsUpdated('hash-hide-3', true, false);
      scanner.applyEvaluationResult(makeHide('hideSh00003', 'hash-hide-3', 'exact_text'));

      reel1.setAttribute('data-video-id', 'hideSh00003');
      reel1.querySelector('h2')!.textContent = 'Mounted Later Gaming Short';
      scanner.scanNow();
      expect(reel1.getAttribute('data-ytai-masked')).toBe('true');
      expect(reel1.querySelector(':scope > [data-ytai-role="mask-overlay"]')).not.toBeNull();
    } finally {
      scanner.stop();
      window.history.replaceState({}, '', '/');
    }
  });

  it('supports YouTube COW Shorts DOM (<ytd-reel-video-renderer-cow> without [is-active] inside #reel-overlay-container) for S0 eval, Highlight->Hide switch, pause, reveal/rehide, sequence binding, and navigator discovery', () => {
    window.history.replaceState({}, '', '/shorts/cowShort001');
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <div id="shorts-inner-container">
          <div class="reel-video-in-sequence-new style-scope ytd-shorts" id="12">
            <div id="reel-overlay-container" class="style-scope ytd-shorts">
              <ytd-reel-video-renderer-cow class="ytdReelVideoRendererHost">
                <div id="short-video-container">
                  <div id="player-container">
                    <ytd-player id="player">
                      <div id="container">
                        <div id="shorts-player">
                          <video class="video-stream html5-main-video"></video>
                        </div>
                      </div>
                    </ytd-player>
                  </div>
                </div>
                <div id="experiment-overlay"></div>
              </ytd-reel-video-renderer-cow>
              <div id="ads-overlay"></div>
              <yt-reel-channel-bar-view-model>
                <a href="/@musiccreator">@musiccreator</a>
              </yt-reel-channel-bar-view-model>
            </div>
          </div>
        </div>
      </ytd-shorts>
    `;

    const cowReel = document.querySelector<HTMLElement>('ytd-reel-video-renderer-cow')!;
    const sharedVideo = cowReel.querySelector('video')!;
    let isPaused = false;
    Object.defineProperty(sharedVideo, 'paused', {
      configurable: true,
      get: () => isPaused,
    });
    const pauseSpy = vi.spyOn(sharedVideo, 'pause').mockImplementation(() => {
      isPaused = true;
    });

    // Navigator discovers <ytd-reel-video-renderer-cow>
    expect(getOrderedShortsReels()).toEqual([cowReel]);

    const requested: VideoCardInput[] = [];
    const diagEvents: Array<{ event: string; data?: Record<string, unknown> }> = [];
    const scanner = new PreloadedShortsScanner(
      (batch) => requested.push(...batch),
      undefined,
      undefined,
      undefined,
      undefined,
      (_level, event, _message, data) => diagEvents.push({ event, data })
    );

    const makeHighlight = (videoId: string, ruleSetHash: string): VideoEvaluationResult => ({
      videoId,
      surface: 'shorts',
      ruleSetHash,
      topFilter: null,
      topHighlighter: {
        ruleId: 'r-cow-hl',
        ruleName: 'music',
        ruleType: 'highlighter',
        score: 0.98,
        modality: 'exact_text',
        glowColor: '#38bdf8',
      },
      allMatches: [
        {
          ruleId: 'r-cow-hl',
          ruleName: 'music',
          ruleType: 'highlighter',
          score: 0.98,
          modality: 'exact_text',
          glowColor: '#38bdf8',
        },
      ],
      inferenceMs: 1,
      fromCache: false,
    });

    const makeHide = (videoId: string, ruleSetHash: string): VideoEvaluationResult => ({
      videoId,
      surface: 'shorts',
      ruleSetHash,
      topFilter: {
        ruleId: 'r-cow-hide',
        ruleName: 'Music',
        ruleType: 'filter',
        score: 0.98,
        modality: 'exact_text',
      },
      topHighlighter: null,
      allMatches: [
        {
          ruleId: 'r-cow-hide',
          ruleName: 'Music',
          ruleType: 'filter',
          score: 0.98,
          modality: 'exact_text',
        },
      ],
      inferenceMs: 1,
      fromCache: false,
    });

    try {
      // 1. S0 initial COW Short (no [is-active], no <h2>, no poster <img>, sibling #ads-overlay present)
      //    still dispatches immediately via active URL fallback & logs privacy-safe numeric diagnostic
      scanner.start('hash-cow-hl', true, false);
      expect(requested.some((v) => v.videoId === 'cowShort001' && v.priority === 0)).toBe(true);
      expect(
        diagEvents.some(
          (d) =>
            d.event === 'shorts_reels_scanned' &&
            d.data?.cowCount === 1 &&
            d.data?.activeBound === true
        )
      ).toBe(true);

      // Highlight renders directly on <ytd-reel-video-renderer-cow>
      scanner.applyEvaluationResult(makeHighlight('cowShort001', 'hash-cow-hl'));
      expect(cowReel.getAttribute('data-ytai-highlighted-short')).toBe('true');
      expect(cowReel.querySelector('[data-ytai-role="highlighted-shorts-frame"]')).not.toBeNull();
      expect(cowReel.getAttribute('data-ytai-masked')).toBeNull();

      // 2. Turn OFF Highlight & turn ON Hide -> Highlight removed, Hide mask + pause + hidden player applied!
      scanner.onRulesOrSettingsUpdated('hash-cow-hide', true, false);
      scanner.applyEvaluationResult(makeHide('cowShort001', 'hash-cow-hide'));
      expect(cowReel.getAttribute('data-ytai-highlighted-short')).toBeNull();
      expect(cowReel.getAttribute('data-ytai-masked')).toBe('true');
      expect(cowReel.querySelector(':scope > [data-ytai-role="mask-overlay"]')).not.toBeNull();
      expect(
        cowReel.querySelector('#shorts-player')?.classList.contains('ytai-shorts-player-hidden')
      ).toBe(true);
      expect(pauseSpy).toHaveBeenCalled();

      // 3. Reveal / Continue & Re-hide work cleanly on COW reel
      cowReel.querySelector<HTMLButtonElement>('.ytai-shorts-frame button')!.click();
      expect(cowReel.getAttribute('data-ytai-masked')).toBeNull();
      expect(cowReel.getAttribute('data-ytai-revealed-blocked')).toBe('true');
      cowReel.querySelector<HTMLButtonElement>('[data-ytai-role="rehide-chip"]')!.click();
      expect(cowReel.getAttribute('data-ytai-masked')).toBe('true');

      // 4. Off-DOM sequence result binds directly to a newly mounted COW reel before scanNow tracks it
      scanner.onRulesOrSettingsUpdated('hash-cow-seq', true, false);
      window.history.replaceState({}, '', '/shorts/cowShort002');
      const cowReel2 = document.createElement('ytd-reel-video-renderer-cow');
      cowReel2.className = 'ytdReelVideoRendererHost';
      cowReel.replaceWith(cowReel2);
      scanner.ingestSequenceShorts([
        {
          videoId: 'cowShort002',
          title: 'Official Music Video',
          channelName: 'Artist',
        },
      ]);
      scanner.applyEvaluationResult(makeHide('cowShort002', 'hash-cow-seq'));
      expect(cowReel2.getAttribute('data-ytai-masked')).toBe('true');
      expect(cowReel2.querySelector(':scope > [data-ytai-role="mask-overlay"]')).not.toBeNull();
    } finally {
      scanner.stop();
      window.history.replaceState({}, '', '/');
    }
  });

  it('supports interactive Highlighted Shelf cards: full title tooltips, clickable channel links, native three-dot menus, and tiered hover previews with Volume/CC on Feed/Search and lightweight previews on Watch Sidebar', () => {
    vi.useFakeTimers();
    try {
      // 1. Extract channelUrl, animatedPreviewUrl, and native menu button from modern lockup & classic cards
      const modernLockup = document.createElement('yt-lockup-view-model');
      modernLockup.innerHTML = `
        <a href="/watch?v=interVid001">
          <img src="https://i.ytimg.com/vi/interVid001/mqdefault.jpg" />
        </a>
        <yt-lockup-metadata-view-model>
          <h3><a href="/watch?v=interVid001">A Very Long Highlighted Video Title That Truncates Visually At Two Lines</a></h3>
          <yt-decorated-avatar-view-model><a href="/@kreation_tv"></a></yt-decorated-avatar-view-model>
          <yt-content-metadata-view-model>
            <div class="ytContentMetadataViewModelMetadataRow"><span class="ytAttributedStringHost">Kreation</span></div>
            <div class="ytContentMetadataViewModelMetadataRow ytContentMetadataViewModelMetadataRowWrap"><span>169K views · 1mo ago</span></div>
          </yt-content-metadata-view-model>
          <div class="ytLockupMetadataViewModelMenuButton"><button type="button" aria-label="Action menu">⋮</button></div>
        </yt-lockup-metadata-view-model>
      `;
      document.body.appendChild(modernLockup);
      const extractedModern = extractCardInput(modernLockup, 'feed', 2);
      expect(extractedModern).not.toBeNull();
      expect(extractedModern!.channelUrl).toBe('https://www.youtube.com/@kreation_tv');
      expect(findNativeCardMenuButton(modernLockup)).not.toBeNull();

      // Mix collection cards must NOT attach a bogus single-channel URL
      const mixCard = document.createElement('ytd-radio-renderer');
      mixCard.innerHTML = `
        <a id="video-title" href="/watch?v=mixSeed0001&list=RDmixSeed0001&start_radio=1">Mix - Best Tracks</a>
        <ytd-channel-name><a href="/@SomeArtist">SomeArtist</a></ytd-channel-name>
      `;
      const extractedMix = extractCardInput(mixCard, 'feed', 2);
      expect(extractedMix?.isMix).toBe(true);
      expect(extractedMix?.channelUrl).toBeUndefined();

      // 2. extractCardInteractionMetaFromYouTubeData handles both modern lockupViewModel and classic videoRenderer
      const metaMap = extractCardInteractionMetaFromYouTubeData({
        contents: [
          {
            lockupViewModel: {
              contentId: 'interVid001',
              contentImage: {
                thumbnailViewModel: {
                  overlays: [
                    {
                      animatedThumbnailOverlayViewModel: {
                        thumbnail: {
                          sources: [
                            {
                              url: 'https://i.ytimg.com/an_webp/interVid001/mqdefault_6s.webp?du=3000&sqp=abc&rs=xyz',
                            },
                          ],
                        },
                      },
                    },
                  ],
                },
              },
              metadata: {
                lockupMetadataViewModel: {
                  image: {
                    decoratedAvatarViewModel: {
                      rendererContext: {
                        commandContext: {
                          onTap: {
                            innertubeCommand: {
                              browseEndpoint: {
                                browseId: 'UC1yxYiAT99KI4cAhYosLflw',
                                canonicalBaseUrl: '/@kreation_tv',
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          {
            videoRenderer: {
              videoId: 'classicVid2',
              richThumbnail: {
                movingThumbnailRenderer: {
                  movingThumbnailDetails: {
                    thumbnails: [
                      { url: 'https://i.ytimg.com/an_webp/classicVid2/mqdefault_6s.webp?du=3000' },
                    ],
                  },
                },
              },
              ownerText: {
                runs: [
                  {
                    text: 'ClassicCreator',
                    navigationEndpoint: {
                      browseEndpoint: {
                        browseId: 'UC9999999999999999999999',
                        canonicalBaseUrl: '/@ClassicCreator',
                      },
                    },
                  },
                ],
              },
            },
          },
        ],
      });
      expect(metaMap.get('interVid001')).toEqual({
        channelUrl: 'https://www.youtube.com/@kreation_tv',
        animatedPreviewUrl:
          'https://i.ytimg.com/an_webp/interVid001/mqdefault_6s.webp?du=3000&sqp=abc&rs=xyz',
      });
      expect(metaMap.get('classicVid2')).toEqual({
        channelUrl: 'https://www.youtube.com/@ClassicCreator',
        animatedPreviewUrl: 'https://i.ytimg.com/an_webp/classicVid2/mqdefault_6s.webp?du=3000',
      });

      // 3. Feed Highlighted Shelf: relocates the REAL <yt-lockup-view-model> into .ytai-shelf-native-host,
      //    lets hover events bubble to YouTube's parent <ytd-video-preview> controller, exposes the native ⋮ button,
      //    and keeps Shorts cards on the compact custom fallback card with a "Short" indicator + menu proxy!
      document.body.innerHTML = `<div id="feed-grid"><div id="feed-host"></div><div id="orig-feed-slot"></div><div id="orig-short-slot"></div></div><div id="watch-host"></div><div id="orig-watch-slot"></div>`;
      const feedGrid = document.getElementById('feed-grid')!;
      const feedHost = document.getElementById('feed-host')!;
      const watchHost = document.getElementById('watch-host')!;
      document.getElementById('orig-feed-slot')!.appendChild(modernLockup);

      const shortLockup = document.createElement('ytm-shorts-lockup-view-model');
      shortLockup.innerHTML = `
        <a href="/shorts/shortInter1"><h3>Cool Short</h3><img src="https://i.ytimg.com/vi/shortInter1/mqdefault.jpg" /></a>
        <div class="shortsLockupViewModelHostOutsideMetadataMenu"><button type="button" aria-label="More">⋮</button></div>
      `;
      document.getElementById('orig-short-slot')!.appendChild(shortLockup);
      const extractedShort = extractCardInput(shortLockup, 'feed', 2)!;

      const openedMenus: Array<{ source: HTMLElement; anchor: HTMLElement }> = [];
      const feedShelf = new HighlightShelfController({
        orientation: 'horizontal',
        mountResolver: () => feedHost,
        deduplicateOriginal: () => true,
        onOpenNativeMenu: (source, anchor) => openedMenus.push({ source, anchor }),
      });

      const hlResult = (videoId: string): VideoEvaluationResult => ({
        videoId,
        surface: 'feed',
        ruleSetHash: 'h-inter',
        topFilter: null,
        topHighlighter: {
          ruleId: 'r-cars',
          ruleName: 'Cars',
          ruleType: 'highlighter',
          score: 0.92,
          modality: 'exact_text',
          matchSource: 'title',
          matchedExcerpt: 'car',
          glowColor: '#38bdf8',
        },
        allMatches: [],
        inferenceMs: 1,
        fromCache: false,
      });

      feedShelf.upsertHighlighted(extractedModern!, hlResult('interVid001'), modernLockup);
      feedShelf.upsertHighlighted(
        {
          ...extractedShort,
          channelUrl: undefined,
          animatedPreviewUrl:
            'https://i.ytimg.com/an_webp/shortInter1/mqdefault_6s.webp?du=3000',
        },
        hlResult('shortInter1'),
        shortLockup
      );

      // Native video card was physically moved into .ytai-shelf-card--native > .ytai-shelf-native-host
      const nativeSlot = feedHost.querySelector<HTMLElement>('.ytai-shelf-card--native[data-ytai-video-id="interVid001"]')!;
      expect(nativeSlot).not.toBeNull();
      expect(nativeSlot.querySelector('.ytai-shelf-native-host')?.firstElementChild).toBe(modernLockup);
      expect(modernLockup.getAttribute('data-ytai-relocated')).toBe('true');
      expect(modernLockup.hasAttribute('data-ytai-deduped')).toBe(false);
      // Native preview iframe is NOT injected by Picalu — YouTube's own hover preview controller handles it!
      expect(nativeSlot.querySelector('.ytai-shelf-preview-iframe')).toBeNull();
      const parentHoverSpy = vi.fn();
      feedGrid.addEventListener('mouseover', parentHoverSpy);
      modernLockup.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      expect(parentHoverSpy).toHaveBeenCalledTimes(1);
      // Footer pills isolate hover so hovering rule badges doesn't trigger thumbnail previews
      nativeSlot.querySelector('.ytai-shelf-native-footer')!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      expect(parentHoverSpy).toHaveBeenCalledTimes(1);

      // Shorts card stays in its original slot (deduped) and renders in the shelf with "Short" badge,
      // clickable channel upgrade, ⋮ menu proxy, and lightweight animated preview
      expect(shortLockup.getAttribute('data-ytai-deduped')).toBe('true');
      const shortShelfCard = feedHost.querySelector<HTMLElement>('.ytai-shelf-card[data-ytai-video-id="shortInter1"]')!;
      expect(shortShelfCard.classList.contains('ytai-shelf-card--native')).toBe(false);
      expect(shortShelfCard.querySelector('[data-ytai-role="short-badge"]')?.textContent).toBe('Short');
      const shortMenuBtn = shortShelfCard.querySelector<HTMLButtonElement>('.ytai-shelf-menu-btn')!;
      shortMenuBtn.click();
      expect(openedMenus).toHaveLength(1);
      expect(openedMenus[0].source).toBe(shortLockup);
      expect(openedMenus[0].anchor).toBe(shortMenuBtn);

      const shortThumbWrap = shortShelfCard.querySelector<HTMLElement>('.ytai-shelf-thumb-wrap')!;
      shortThumbWrap.dispatchEvent(new MouseEvent('mouseenter'));
      vi.advanceTimersByTime(220);
      const previewImg = shortThumbWrap.querySelector<HTMLImageElement>('.ytai-shelf-preview-img');
      expect(previewImg).not.toBeNull();
      expect(previewImg!.src).toContain('/an_webp/shortInter1/');
      vi.advanceTimersByTime(400);
      expect(shortThumbWrap.querySelector('.ytai-shelf-preview-iframe')).toBeNull();
      shortThumbWrap.dispatchEvent(new MouseEvent('mouseleave'));
      expect(shortThumbWrap.querySelector('.ytai-shelf-preview-img')).toBeNull();

      // 4. Watch Sidebar (orientation: 'vertical'): also relocates real native compact cards cleanly!
      const sidebarCompactCard = document.createElement('ytd-compact-video-renderer');
      sidebarCompactCard.innerHTML = `
        <a id="video-title" href="/watch?v=sideNat0001" title="Native Sidebar Video">Native Sidebar Video</a>
        <ytd-channel-name><a href="/@sidechan">Side Chan</a></ytd-channel-name>
      `;
      document.getElementById('orig-watch-slot')!.appendChild(sidebarCompactCard);
      const extractedSidebar = extractCardInput(sidebarCompactCard, 'sidebar', 2)!;

      const sidebarShelf = new HighlightShelfController({
        orientation: 'vertical',
        mountResolver: () => watchHost,
        deduplicateOriginal: () => true,
      });
      sidebarShelf.upsertHighlighted(
        extractedSidebar,
        { ...hlResult('sideNat0001'), surface: 'sidebar' },
        sidebarCompactCard
      );
      const sideNativeSlot = watchHost.querySelector<HTMLElement>('.ytai-shelf-card--native[data-ytai-video-id="sideNat0001"]')!;
      expect(sideNativeSlot).not.toBeNull();
      expect(sideNativeSlot.querySelector('.ytai-shelf-native-host')?.firstElementChild).toBe(sidebarCompactCard);

      feedShelf.clear();
      expect(modernLockup.parentElement?.id).toBe('orig-feed-slot');
      expect(modernLockup.hasAttribute('data-ytai-relocated')).toBe(false);
      sidebarShelf.clear();
      expect(sidebarCompactCard.parentElement?.id).toBe('orig-watch-slot');
    } finally {
      vi.useRealTimers();
    }
  });

  it('anchors YouTube native options menus to the shelf button on first paint without jumping', async () => {
    vi.useFakeTimers();
    const origInnerWidth = window.innerWidth;
    const origInnerHeight = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 });

    try {
      document.body.innerHTML = `
        <ytd-rich-item-renderer id="hidden-source" data-ytai-deduped="true" style="display: none;">
          <yt-lockup-view-model>
            <yt-lockup-metadata-view-model>
              <div class="ytLockupMetadataViewModelMenuButton">
                <button-view-model>
                  <button id="native-menu-btn" type="button" aria-label="More actions">⋮</button>
                </button-view-model>
              </div>
            </yt-lockup-metadata-view-model>
          </yt-lockup-view-model>
        </ytd-rich-item-renderer>
        <div class="ytai-shelf">
          <button id="shelf-menu-anchor" type="button" aria-label="Action menu">⋮</button>
        </div>
        <ytd-popup-container>
          <tp-yt-iron-dropdown id="yt-menu-dd" style="display: none; position: fixed; left: 0px; top: 0px;">
            <yt-sheet-view-model></yt-sheet-view-model>
          </tp-yt-iron-dropdown>
        </ytd-popup-container>
      `;

      const sourceCard = document.getElementById('hidden-source')!;
      const nativeBtn = document.getElementById('native-menu-btn') as HTMLButtonElement;
      const anchorBtn = document.getElementById('shelf-menu-anchor') as HTMLButtonElement;
      const dropdown = document.getElementById('yt-menu-dd') as HTMLElement & {
        positionTarget?: Element | null;
        refit?: () => void;
      };

      const anchorRect = new DOMRect(600, 260, 28, 28);
      anchorBtn.getBoundingClientRect = () => anchorRect;
      Object.defineProperty(anchorBtn, 'offsetWidth', { configurable: true, get: () => 28 });
      Object.defineProperty(anchorBtn, 'offsetHeight', { configurable: true, get: () => 28 });

      // Simulate YouTube's Polymer IronFitBehavior: aligns left=target.left, top=target.bottom
      let ddWidth = 250;
      let ddHeight = 280;
      let ddLeft = 0;
      let ddTop = 0;
      const observedFirstTargetRects: DOMRect[] = [];
      let receivedClickCoords: { x: number; y: number } | null = null;

      dropdown.getBoundingClientRect = () => new DOMRect(ddLeft, ddTop, ddWidth, ddHeight);
      dropdown.refit = vi.fn(() => {
        const target = dropdown.positionTarget as HTMLElement | null;
        const r = target ? target.getBoundingClientRect() : new DOMRect(0, 0, 0, 0);
        observedFirstTargetRects.push(r);
        ddLeft = r.left;
        ddTop = r.bottom;
        dropdown.style.left = `${ddLeft}px`;
        dropdown.style.top = `${ddTop}px`;
      });

      // Case 1: Classic synchronous IronFitBehavior open (must open directly at anchorBtn,
      // and helper must NOT overwrite left/top to anchorRect.right - ddWidth and fight refit!)
      nativeBtn.addEventListener('click', (ev: MouseEvent) => {
        receivedClickCoords = { x: ev.clientX, y: ev.clientY };
        dropdown.positionTarget = nativeBtn;
        dropdown.style.display = '';
        dropdown.refit?.();
      });

      const cleanup1 = openNativeCardMenuForElements(sourceCard, anchorBtn, { immediate: true });
      // Very first refit() inside click ALREADY saw anchorBtn's live rect (never 0,0!)
      expect(observedFirstTargetRects[0].left).toBe(600);
      expect(observedFirstTargetRects[0].top).toBe(260);
      expect(receivedClickCoords).toEqual({ x: 614, y: 274 });
      // positionTarget handed off permanently to visible anchorBtn
      expect(dropdown.positionTarget).toBe(anchorBtn);
      // Native refit position (600, 288) preserved without conflicting manual overwrite!
      expect(dropdown.style.left).toBe('600px');
      expect(dropdown.style.top).toBe('288px');
      expect(dropdown.style.visibility).toBe('');

      // Advance past cleanup window -> temporary geometry overrides removed cleanly
      vi.advanceTimersByTime(500);
      expect(Object.prototype.hasOwnProperty.call(nativeBtn, 'getBoundingClientRect')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(sourceCard, 'getBoundingClientRect')).toBe(false);
      cleanup1();

      // Case 2: Async showSheetCommand where dropdown opens unmeasured (0x0 at stale 0,0)
      // and populates items on next mutation -> held visibility:hidden until measured, then refit & shown once
      dropdown.style.display = 'none';
      dropdown.style.left = '0px';
      dropdown.style.top = '0px';
      dropdown.positionTarget = null;
      ddLeft = 0;
      ddTop = 0;
      ddWidth = 0;
      ddHeight = 0;

      const freshNativeBtn = nativeBtn.cloneNode(true) as HTMLButtonElement;
      nativeBtn.replaceWith(freshNativeBtn);
      freshNativeBtn.addEventListener('click', () => {
        dropdown.positionTarget = freshNativeBtn;
        dropdown.style.display = '';
      });

      const cleanup2 = openNativeCardMenuForElements(sourceCard, anchorBtn, { immediate: true });
      expect(dropdown.style.visibility).toBe('hidden');
      expect(dropdown.positionTarget).toBe(anchorBtn);

      // Now simulate YouTube rendering sheet items on the next tick -> real dimensions appear
      ddWidth = 260;
      ddHeight = 300;
      const item = document.createElement('yt-list-item-view-model');
      item.textContent = 'Save to Watch later';
      dropdown.querySelector('yt-sheet-view-model')!.appendChild(item);
      await Promise.resolve();

      expect(dropdown.style.visibility).toBe('');
      expect(dropdown.style.left).toBe('600px');
      expect(dropdown.style.top).toBe('288px');
      cleanup2();

      // Case 3: Fallback dropdown without refit() stuck at (0,0) -> manually aligned near anchorBtn
      const fallbackNativeBtn = freshNativeBtn.cloneNode(true) as HTMLButtonElement;
      freshNativeBtn.replaceWith(fallbackNativeBtn);
      dropdown.style.display = 'none';
      dropdown.style.left = '0px';
      dropdown.style.top = '0px';
      delete dropdown.refit;
      ddLeft = 0;
      ddTop = 0;
      ddWidth = 240;
      ddHeight = 260;

      fallbackNativeBtn.addEventListener('click', () => {
        dropdown.style.display = '';
      });

      const cleanup3 = openNativeCardMenuForElements(sourceCard, anchorBtn, { immediate: true });
      expect(dropdown.style.visibility).toBe('');
      expect(dropdown.style.left).toBe('388px'); // anchorRect.right (628) - 240
      expect(dropdown.style.top).toBe('292px'); // anchorRect.bottom (288) + 4
      cleanup3();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight });
      vi.useRealTimers();
    }
  });

  it('disposes videos and channels from the Highlighted Shelf when clicking Not interested or Don\'t recommend channel', async () => {
    vi.useFakeTimers();
    try {
      document.body.innerHTML = `
        <div id="feed-root">
          <div id="shelf-mount"></div>
          <ytd-rich-item-renderer id="card-v1">
            <a id="video-title-link" href="/watch?v=dismVid0001" title="Alpha Video">Alpha Video</a>
            <ytd-channel-name><a href="/@chanA">Channel A</a></ytd-channel-name>
            <ytd-menu-renderer><button id="button" type="button" aria-label="Action menu">⋮</button></ytd-menu-renderer>
          </ytd-rich-item-renderer>
          <ytd-rich-item-renderer id="card-v2">
            <a id="video-title-link" href="/watch?v=dismVid0002" title="Beta Video 1">Beta Video 1</a>
            <ytd-channel-name><a href="/@chanB">Channel B</a></ytd-channel-name>
            <ytd-menu-renderer><button id="button" type="button" aria-label="Action menu">⋮</button></ytd-menu-renderer>
          </ytd-rich-item-renderer>
          <ytd-rich-item-renderer id="card-v3">
            <a id="video-title-link" href="/watch?v=dismVid0003" title="Beta Video 2">Beta Video 2</a>
            <ytd-channel-name><a href="/@chanB">Channel B</a></ytd-channel-name>
            <ytd-menu-renderer><button id="button" type="button" aria-label="Action menu">⋮</button></ytd-menu-renderer>
          </ytd-rich-item-renderer>
          <ytd-rich-item-renderer id="card-v4">
            <a id="video-title-link" href="/watch?v=dismVid0004" title="Gamma Video">Gamma Video</a>
            <ytd-channel-name><a href="/@chanC">Channel C</a></ytd-channel-name>
            <ytd-menu-renderer><button id="button" type="button" aria-label="Action menu">⋮</button></ytd-menu-renderer>
          </ytd-rich-item-renderer>
          <ytd-rich-item-renderer id="card-v5">
            <a id="video-title-link" href="/watch?v=dismVid0005" title="Delta Video">Delta Video</a>
            <ytd-channel-name><a href="/@chanD">Channel D</a></ytd-channel-name>
            <ytd-menu-renderer><button id="button" type="button" aria-label="Action menu">⋮</button></ytd-menu-renderer>
          </ytd-rich-item-renderer>
        </div>
        <ytd-popup-container>
          <tp-yt-iron-dropdown id="dismiss-dd" style="display: none; position: fixed; left: 0px; top: 0px;">
            <yt-sheet-view-model id="dismiss-sheet"></yt-sheet-view-model>
          </tp-yt-iron-dropdown>
        </ytd-popup-container>
      `;

      const dropdown = document.getElementById('dismiss-dd') as HTMLElement & {
        positionTarget?: Element | null;
        refit?: () => void;
      };
      const sheet = document.getElementById('dismiss-sheet')!;
      dropdown.getBoundingClientRect = () => new DOMRect(400, 200, 240, 220);
      dropdown.refit = () => {};

      const menuCleanups: Array<() => void> = [];
      const scanner = new CardSurfaceScanner({
        surface: 'feed',
        cardSelector: YT_SELECTORS.feedCards,
        scanRootResolver: () => document.getElementById('feed-root'),
        mountResolver: () => document.getElementById('shelf-mount'),
        onRequestEvaluate: () => {},
        onOpenNativeMenu: (source, anchor, card) => {
          menuCleanups.push(
            openNativeCardMenuForElements(source, anchor, {
              immediate: true,
              cardMeta: card,
              onDismissed: (ev) => scanner.dismissVideoOrChannel(ev),
            })
          );
        },
      });

      const hl = (videoId: string): VideoEvaluationResult => ({
        videoId,
        surface: 'feed',
        ruleSetHash: 'hash-dismiss',
        topFilter: null,
        topHighlighter: {
          ruleId: 'h-all',
          ruleName: 'Favorites',
          ruleType: 'highlighter',
          score: 0.94,
          modality: 'exact_text',
          matchSource: 'title',
          matchedExcerpt: 'video',
          glowColor: '#38bdf8',
        },
        allMatches: [],
        inferenceMs: 1,
        fromCache: false,
      });

      // Wire every original native menu button to open the shared dropdown with real menu items
      // and hook watchNativeMenuDismissal just like main-world.ts does on relocated native cards
      for (const id of ['card-v1', 'card-v2', 'card-v3', 'card-v4', 'card-v5']) {
        const cardEl = document.getElementById(id)!;
        cardEl.querySelector<HTMLButtonElement>('ytd-menu-renderer button')!.addEventListener('click', () => {
          sheet.innerHTML = `
            <yt-list-item-view-model id="item-watch-later" role="menuitem">Save to Watch later</yt-list-item-view-model>
            <yt-list-item-view-model id="item-not-interested" role="menuitem">Not interested</yt-list-item-view-model>
            <yt-list-item-view-model id="item-dont-rec" role="menuitem">Don't recommend channel</yt-list-item-view-model>
            <yt-list-item-view-model id="item-opaque-lang" role="menuitem">Custom localized dismiss</yt-list-item-view-model>
          `;
          const watchLaterEl = sheet.querySelector('#item-watch-later') as HTMLElement & {
            data?: unknown;
          };
          watchLaterEl.data = {
            leadingImage: { sources: [{ clientResource: { imageName: 'WATCH_LATER' } }] },
            rendererContext: {
              commandContext: { onTap: { innertubeCommand: { playlistEditEndpoint: {} } } },
            },
          };
          dropdown.style.display = '';
          const slotEl = cardEl.closest<HTMLElement>('.ytai-shelf-card--native');
          const vid = slotEl?.getAttribute('data-ytai-video-id');
          if (vid) {
            menuCleanups.push(
              watchNativeMenuDismissal(cardEl, {
                cardMeta: {
                  videoId: vid,
                  channelName: slotEl?.getAttribute('data-ytai-channel-name') || undefined,
                  channelUrl: slotEl?.getAttribute('data-ytai-channel-url') || undefined,
                },
                onDismissed: (ev) => scanner.dismissVideoOrChannel(ev),
              })
            );
          }
        });
      }

      try {
        scanner.start('hash-dismiss', true);
        for (const vid of ['dismVid0001', 'dismVid0002', 'dismVid0003', 'dismVid0004', 'dismVid0005']) {
          scanner.applyEvaluationResult(hl(vid));
        }

        const shelfCardIds = () =>
          [...document.querySelectorAll<HTMLElement>('#ytai-feed-highlight-shelf .ytai-shelf-card')].map(
            (c) => c.getAttribute('data-ytai-video-id')
          );
        expect(shelfCardIds()).toEqual([
          'dismVid0001',
          'dismVid0002',
          'dismVid0003',
          'dismVid0004',
          'dismVid0005',
        ]);

        // 1. Clicking non-dismissal "Save to Watch later" from the relocated native ⋮ button must NOT remove dismVid0001
        findNativeMenuButtonInCard(document.getElementById('card-v1')!)!.click();
        vi.advanceTimersByTime(1000);
        document.getElementById('item-watch-later')!.click();
        expect(shelfCardIds()).toContain('dismVid0001');
        dropdown.style.display = 'none';
        dropdown.dispatchEvent(new CustomEvent('iron-overlay-closed'));

        // 2. Clicking "Not interested" disposes dismVid0001 immediately, restores card-v1 deduped to feed, and keeps it out on rescan
        findNativeMenuButtonInCard(document.getElementById('card-v1')!)!.click();
        vi.advanceTimersByTime(1200);
        document.getElementById('item-not-interested')!.click();
        expect(shelfCardIds()).not.toContain('dismVid0001');
        expect(document.getElementById('card-v1')?.parentElement?.id).toBe('feed-root');
        expect(document.getElementById('card-v1')?.getAttribute('data-ytai-deduped')).toBe('true');
        scanner.scanNow();
        expect(shelfCardIds()).not.toContain('dismVid0001');
        dropdown.style.display = 'none';
        dropdown.dispatchEvent(new CustomEvent('iron-overlay-closed'));

        // 3. Clicking "Don't recommend channel" on dismVid0002 disposes BOTH dismVid0002 & dismVid0003 (@chanB)
        findNativeMenuButtonInCard(document.getElementById('card-v2')!)!.click();
        document.getElementById('item-dont-rec')!.click();
        expect(shelfCardIds()).not.toContain('dismVid0002');
        expect(shelfCardIds()).not.toContain('dismVid0003');
        expect(shelfCardIds()).toEqual(['dismVid0004', 'dismVid0005']);
        expect(document.getElementById('card-v2')?.parentElement?.id).toBe('feed-root');
        expect(document.getElementById('card-v3')?.parentElement?.id).toBe('feed-root');
        scanner.scanNow();
        expect(shelfCardIds()).toEqual(['dismVid0004', 'dismVid0005']);
        dropdown.style.display = 'none';
        dropdown.dispatchEvent(new CustomEvent('iron-overlay-closed'));

        // 4. Opaque / unknown-language menu item triggering /youtubei/v1/feedback disposes dismVid0004
        findNativeMenuButtonInCard(document.getElementById('card-v4')!)!.click();
        document.getElementById('item-opaque-lang')!.click();
        expect(shelfCardIds()).toContain('dismVid0004');
        notifyYouTubeFeedbackRequest({ feedbackResponses: [{ isProcessed: true }] });
        expect(shelfCardIds()).not.toContain('dismVid0004');
        expect(shelfCardIds()).toEqual(['dismVid0005']);
        dropdown.style.display = 'none';
        dropdown.dispatchEvent(new CustomEvent('iron-overlay-closed'));

        // 5. Direct DOM dismissal (`is-dismissed` attribute mutation) on relocated card-v5 prunes dismVid0005 via MutationObserver
        document.getElementById('card-v5')!.setAttribute('is-dismissed', '');
        await Promise.resolve();
        vi.advanceTimersByTime(250);
        expect(shelfCardIds()).toEqual([]);
        expect(document.getElementById('card-v5')?.parentElement?.id).toBe('feed-root');
      } finally {
        for (const fn of menuCleanups) fn();
        scanner.stop();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('excludes /results #secondary Knowledge/Watch Card side panel from highlights and enables /results video & Shorts options even after late Polymer hydration', () => {
    window.history.pushState({}, '', '/results?search_query=gta+6');
    document.body.innerHTML = `
      <ytd-search role="main">
        <ytd-two-column-search-results-renderer>
          <div id="primary">
            <ytd-section-list-renderer>
              <div id="header">Filter Chips</div>
              <div id="contents">
                <ytd-video-renderer id="sr-late-video">
                  <a id="video-title" href="/watch?v=resVid00001" title="GTA 6 New Patch Breakdown">GTA 6 New Patch Breakdown</a>
                  <ytd-channel-name><a href="/@tgg">TGG</a></ytd-channel-name>
                  <div id="metadata-line"><span></span>·<span></span></div>
                  <div id="menu"><ytd-menu-renderer></ytd-menu-renderer></div>
                </ytd-video-renderer>
                <grid-shelf-view-model>
                  <ytm-shorts-lockup-view-model id="sr-short-card">
                    <a href="/shorts/resShrt0001"><h3>GTA 6 DLSS Comparison #shorts</h3></a>
                    <div class="shortsLockupViewModelHostOutsideMetadataMenu">
                      <button-view-model>
                        <button id="short-native-menu" type="button" aria-label="Altre azioni">⋮</button>
                      </button-view-model>
                    </div>
                  </ytm-shorts-lockup-view-model>
                </grid-shelf-view-model>
              </div>
            </ytd-section-list-renderer>
          </div>
          <div id="secondary">
            <ytd-secondary-search-container-renderer>
              <ytd-universal-watch-card-renderer>
                <ytd-watch-card-compact-video-renderer id="side-watch-card-1">
                  <a href="/watch?v=sideCard001">
                    <span id="title" class="ytd-watch-card-compact-video-renderer">Grand Theft Auto VI: Pre-Load Now</span>
                    <span id="subtitle" class="ytd-watch-card-compact-video-renderer">Rockstar Games</span>
                  </a>
                </ytd-watch-card-compact-video-renderer>
                <ytd-watch-card-compact-video-renderer id="side-watch-card-2">
                  <a href="/watch?v=sideCard002">
                    <span id="title" class="ytd-watch-card-compact-video-renderer">Grand Theft Auto VI Launch Trailer</span>
                    <span id="subtitle" class="ytd-watch-card-compact-video-renderer">Rockstar Games</span>
                  </a>
                </ytd-watch-card-compact-video-renderer>
              </ytd-universal-watch-card-renderer>
            </ytd-secondary-search-container-renderer>
          </div>
        </ytd-two-column-search-results-renderer>
      </ytd-search>
      <ytd-popup-container>
        <tp-yt-iron-dropdown id="res-dd" style="display: none; position: fixed; left: 0px; top: 0px;">
          <ytd-menu-popup-renderer></ytd-menu-popup-renderer>
        </tp-yt-iron-dropdown>
      </ytd-popup-container>
    `;

    const requested: VideoCardInput[] = [];
    const clickedNativeIds: string[] = [];
    const menuCleanups: Array<() => void> = [];

    document.getElementById('short-native-menu')!.addEventListener('click', () => {
      clickedNativeIds.push('short-native-menu');
    });

    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: YT_SELECTORS.feedCards,
      scanRootResolver: findFeedScanRoot,
      mountResolver: findFeedShelfMountPoint,
      deduplicateOriginal: () => !isSearchResultsPage(),
      onRequestEvaluate: (batch) => requested.push(...batch),
      onOpenNativeMenu: (source, anchor, card) => {
        menuCleanups.push(
          openNativeCardMenuForElements(source, anchor, {
            immediate: true,
            cardMeta: card,
          })
        );
      },
    });

    try {
      scanner.start('hash-results-fix', true);

      // 1. Secondary Knowledge/Watch Card videos on the side of /results MUST NOT be scanned or highlighted
      expect(requested.map((v) => v.videoId)).toEqual(['resVid00001', 'resShrt0001']);
      expect(document.getElementById('side-watch-card-1')!.hasAttribute('data-ytai-inline-highlight')).toBe(false);
      expect(document.getElementById('side-watch-card-2')!.hasAttribute('data-ytai-inline-highlight')).toBe(false);

      const hl = (videoId: string): VideoEvaluationResult => ({
        videoId,
        surface: 'feed',
        ruleSetHash: 'hash-results-fix',
        topFilter: null,
        topHighlighter: {
          ruleId: 'h-gta6',
          ruleName: 'Gta 6',
          ruleType: 'highlighter',
          score: 0.98,
          modality: 'exact_text',
          matchSource: 'title',
          matchedExcerpt: 'gta 6',
          glowColor: '#38bdf8',
        },
        allMatches: [],
        inferenceMs: 1,
        fromCache: false,
      });

      scanner.applyEvaluationResult(hl('resVid00001'));
      scanner.applyEvaluationResult(hl('resShrt0001'));

      const shelf = document.getElementById('ytai-feed-highlight-shelf')!;
      const videoShelfCard = shelf.querySelector<HTMLElement>('[data-ytai-video-id="resVid00001"]')!;
      const shortShelfCard = shelf.querySelector<HTMLElement>('[data-ytai-video-id="resShrt0001"]')!;

      // Video row is natively relocated; Shorts card stays on custom shelf card with "Short" badge & ⋮ proxy
      expect(videoShelfCard.classList.contains('ytai-shelf-card--native')).toBe(true);
      expect(videoShelfCard.contains(document.getElementById('sr-late-video')!)).toBe(true);
      expect(shortShelfCard.querySelector('[data-ytai-role="short-badge"]')?.textContent).toBe('Short');
      const shortMenuBtn = shortShelfCard.querySelector<HTMLButtonElement>('.ytai-shelf-menu-btn')!;
      expect(shortMenuBtn).not.toBeNull();
      shortMenuBtn.click();
      expect(clickedNativeIds).toContain('short-native-menu');

      // 2. Polymer hydrates ytd-video-renderer asynchronously with duration, views/date,
      //    a hidden legacy yt-icon-button AND the active modern yt-button-shape menu button
      const videoRow = document.getElementById('sr-late-video')!;
      videoRow.querySelector('#metadata-line')!.innerHTML =
        '<span class="inline-metadata-item">525K</span> · <span class="inline-metadata-item">4 h fa</span>';
      const durBadge = document.createElement('ytd-thumbnail-overlay-time-status-renderer');
      durBadge.innerHTML = '<span id="text">12:34</span>';
      videoRow.appendChild(durBadge);
      videoRow.querySelector('ytd-menu-renderer')!.innerHTML = `
        <yt-icon-button id="button" hidden=""><button id="button" type="button" aria-label="Hidden legacy"></button></yt-icon-button>
        <yt-button-shape id="button-shape"><button id="active-video-menu" type="button" aria-label="Menu delle azioni">⋮</button></yt-button-shape>
      `;
      document.getElementById('active-video-menu')!.addEventListener('click', () => {
        clickedNativeIds.push('active-video-menu');
      });

      scanner.scanNow();

      // Native duration, metadata, and active ⋮ menu button live directly inside the relocated node!
      expect(videoRow.querySelector('ytd-thumbnail-overlay-time-status-renderer #text')?.textContent).toBe('12:34');
      expect(videoRow.querySelector('#metadata-line')?.textContent).toContain('525K');
      const nativeMenuBtn = findNativeMenuButtonInCard(videoRow)!;
      expect(nativeMenuBtn).not.toBeNull();
      expect(nativeMenuBtn.id).toBe('active-video-menu');
      nativeMenuBtn.click();
      expect(clickedNativeIds).toContain('active-video-menu');
    } finally {
      for (const fn of menuCleanups) fn();
      scanner.stop();
      window.history.pushState({}, '', '/');
    }
  });

  it('restores native cards to exact Comment anchor order using moveBefore when available and insertBefore fallback', () => {
    document.body.innerHTML = `
      <div id="mount"></div>
      <div id="grid">
        <ytd-rich-item-renderer id="c1"><a id="video-title-link" href="/watch?v=restVid0001">One</a></ytd-rich-item-renderer>
        <ytd-rich-item-renderer id="c2"><a id="video-title-link" href="/watch?v=restVid0002">Two</a></ytd-rich-item-renderer>
        <ytd-rich-item-renderer id="c3"><a id="video-title-link" href="/watch?v=restVid0003">Three</a></ytd-rich-item-renderer>
      </div>
    `;
    const grid = document.getElementById('grid')!;
    const c1 = document.getElementById('c1')!;
    const c2 = document.getElementById('c2')!;
    const c3 = document.getElementById('c3')!;

    // Verify c2 stays untouched in the grid while c1/c3 relocate
    expect(c2.parentElement?.id).toBe('grid');

    // Simulate Chrome 133+ Element.prototype.moveBefore on grid & list containers
    const moveCalls: string[] = [];
    const origInsert = grid.insertBefore.bind(grid);
    (grid as unknown as { moveBefore?: (n: Node, r: Node | null) => void }).moveBefore = (
      node,
      ref
    ) => {
      moveCalls.push((node as HTMLElement).id);
      origInsert(node, ref);
    };

    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: 'ytd-rich-item-renderer',
      mountResolver: () => document.getElementById('mount'),
      onRequestEvaluate: () => {},
    });

    try {
      scanner.start('hash-restore', true);
      const makeHl = (videoId: string, score: number): VideoEvaluationResult => ({
        videoId,
        surface: 'feed',
        ruleSetHash: 'hash-restore',
        topFilter: null,
        topHighlighter: {
          ruleId: 'r1',
          ruleName: 'Topic',
          ruleType: 'highlighter',
          score,
          modality: 'exact_text',
          glowColor: '#38bdf8',
        },
        allMatches: [],
        inferenceMs: 1,
        fromCache: false,
      });

      scanner.applyEvaluationResult(makeHl('restVid0001', 0.8));
      scanner.applyEvaluationResult(makeHl('restVid0003', 0.95));

      expect([...grid.children].map((el) => el.id)).toEqual(['c2']);
      const shelfIds = [...document.querySelectorAll<HTMLElement>('#ytai-feed-highlight-shelf .ytai-shelf-card')].map(
        (c) => c.getAttribute('data-ytai-video-id')
      );
      expect(shelfIds).toEqual(['restVid0003', 'restVid0001']);

      // Master toggle off restores cards in exact original order [c1, c2, c3] using moveBefore
      scanner.onRulesOrSettingsUpdated('hash-restore', false);
      expect([...grid.children].map((el) => el.id)).toEqual(['c1', 'c2', 'c3']);
      expect(moveCalls).toEqual(['c1', 'c3']);
      expect(c1.hasAttribute('data-ytai-relocated')).toBe(false);
      expect(c3.hasAttribute('data-ytai-relocated')).toBe(false);

      // Re-enable without moveBefore (insertBefore fallback) and then remove rule / stop()
      delete (grid as unknown as { moveBefore?: unknown }).moveBefore;
      scanner.onRulesOrSettingsUpdated('hash-restore-2', true);
      scanner.applyEvaluationResult({ ...makeHl('restVid0002', 0.9), ruleSetHash: 'hash-restore-2' });
      expect([...grid.children].map((el) => el.id)).toEqual(['c1', 'c3']);
      scanner.stop();
      expect([...grid.children].map((el) => el.id)).toEqual(['c1', 'c2', 'c3']);
    } finally {
      scanner.stop();
    }
  });

  it('removes a previously highlighted native card from the shelf, returns it to its original position, and masks it in place when hidden', () => {
    document.body.innerHTML = `
      <div id="feed-outer">
        <div id="mount"></div>
        <div id="grid-contents">
          <ytd-rich-item-renderer id="card-before">
            <a id="video-title-link" href="/watch?v=befCard0001">Neutral Video</a>
            <ytd-channel-name><a href="/@other">Other</a></ytd-channel-name>
          </ytd-rich-item-renderer>
          <ytd-rich-item-renderer id="cnf-native">
            <a id="video-title-link" href="/watch?v=cnfNative01">Spoiler Car Review</a>
            <ytd-channel-name><a href="/@cars">Cars</a></ytd-channel-name>
          </ytd-rich-item-renderer>
          <ytd-rich-item-renderer id="card-after">
            <a id="video-title-link" href="/watch?v=aftCard0003">Another Neutral Video</a>
            <ytd-channel-name><a href="/@other">Other</a></ytd-channel-name>
          </ytd-rich-item-renderer>
          <ytd-rich-item-renderer id="hl-other">
            <a id="video-title-link" href="/watch?v=hlOther0002">Clean Car Build</a>
            <ytd-channel-name><a href="/@cars">Cars</a></ytd-channel-name>
          </ytd-rich-item-renderer>
        </div>
      </div>
    `;
    const outer = document.getElementById('feed-outer')!;
    const gridContents = document.getElementById('grid-contents')!;
    const cardBefore = document.getElementById('card-before')!;
    const card = document.getElementById('cnf-native')!;
    const cardAfter = document.getElementById('card-after')!;
    const hlOtherCard = document.getElementById('hl-other')!;
    const outerHoverSpy = vi.fn();
    outer.addEventListener('mouseover', outerHoverSpy);

    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: 'ytd-rich-item-renderer',
      mountResolver: () => document.getElementById('mount'),
      onRequestEvaluate: () => {},
    });

    try {
      scanner.start('hash-native-cnf', true);
      const filterMatch = {
        ruleId: 'f1',
        ruleName: 'Spoilers',
        ruleType: 'filter' as const,
        score: 0.95,
        modality: 'visual_thumbnail' as const,
      };
      const hlMatch = {
        ruleId: 'h1',
        ruleName: 'Cars',
        ruleType: 'highlighter' as const,
        score: 0.91,
        modality: 'exact_text' as const,
        glowColor: '#38bdf8',
      };

      // 1. Both cards initially highlight and relocate into the shelf
      scanner.applyEvaluationResult({
        videoId: 'cnfNative01',
        surface: 'feed',
        ruleSetHash: 'hash-native-cnf',
        topFilter: null,
        topHighlighter: hlMatch,
        allMatches: [hlMatch],
        inferenceMs: 1,
        fromCache: false,
      });
      scanner.applyEvaluationResult({
        videoId: 'hlOther0002',
        surface: 'feed',
        ruleSetHash: 'hash-native-cnf',
        topFilter: null,
        topHighlighter: hlMatch,
        allMatches: [hlMatch],
        inferenceMs: 1,
        fromCache: false,
      });

      const shelf = document.getElementById('ytai-feed-highlight-shelf')!;
      expect(shelf.querySelector('.ytai-shelf-count')?.textContent).toBe('2');
      expect(shelf.contains(card)).toBe(true);
      expect(shelf.contains(hlOtherCard)).toBe(true);
      expect(card.getAttribute('data-ytai-relocated')).toBe('true');

      // 2. Pass 2 hides cnfNative01 -> removed from shelf, restored to exact original position, and masked in place
      scanner.applyEvaluationResult({
        videoId: 'cnfNative01',
        surface: 'feed',
        ruleSetHash: 'hash-native-cnf',
        topFilter: filterMatch,
        topHighlighter: hlMatch,
        allMatches: [filterMatch, hlMatch],
        inferenceMs: 1,
        fromCache: false,
      });

      expect(shelf.querySelector('.ytai-shelf-count')?.textContent).toBe('1');
      expect(shelf.contains(card)).toBe(false);
      expect(shelf.contains(hlOtherCard)).toBe(true);
      expect(card.parentElement).toBe(gridContents);
      expect(card.previousElementSibling).toBe(cardBefore);
      expect(card.nextElementSibling).toBe(cardAfter);
      expect(card.hasAttribute('data-ytai-relocated')).toBe(false);

      const maskEl = card.querySelector<HTMLElement>('[data-ytai-role="mask-overlay"]')!;
      expect(maskEl).not.toBeNull();
      // Hover over the mask overlay is isolated and never bubbles to YouTube's preview controller
      maskEl.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      expect(outerHoverSpy).not.toHaveBeenCalled();

      // 3. Reveal anyway unmasks in place (stays between cardBefore and cardAfter, NOT in shelf)
      maskEl.querySelector<HTMLButtonElement>('button')!.click();
      expect(shelf.contains(card)).toBe(false);
      expect(card.parentElement).toBe(gridContents);
      expect(card.previousElementSibling).toBe(cardBefore);
      expect(card.nextElementSibling).toBe(cardAfter);
      expect(card.getAttribute('data-ytai-revealed-blocked')).toBe('true');
      const rehideChip = card.querySelector<HTMLButtonElement>('[data-ytai-role="rehide-chip"]')!;
      expect(rehideChip).not.toBeNull();

      // Unmasked native card bubbles hover events normally
      card.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      expect(outerHoverSpy).toHaveBeenCalledTimes(1);

      // Click Hide chip -> re-masks in place
      rehideChip.click();
      expect(card.querySelector('[data-ytai-role="mask-overlay"]')).not.toBeNull();
      expect(card.getAttribute('data-ytai-revealed-blocked')).toBeNull();

      // 4. Collapse shelf, then hide hlOther0002 -> returns to original position masked & empty shelf removed
      shelf.querySelector<HTMLButtonElement>('.ytai-shelf-header .ytai-btn')!.click();
      expect(shelf.querySelector<HTMLElement>('.ytai-shelf-list, .ytai-shelf-grid')?.style.display).toBe('none');

      scanner.applyEvaluationResult({
        videoId: 'hlOther0002',
        surface: 'feed',
        ruleSetHash: 'hash-native-cnf',
        topFilter: filterMatch,
        topHighlighter: hlMatch,
        allMatches: [filterMatch, hlMatch],
        inferenceMs: 1,
        fromCache: false,
      });

      expect(document.getElementById('ytai-feed-highlight-shelf')).toBeNull();
      expect(hlOtherCard.parentElement).toBe(gridContents);
      expect(hlOtherCard.previousElementSibling).toBe(cardAfter);
      expect(hlOtherCard.hasAttribute('data-ytai-relocated')).toBe(false);
      expect(hlOtherCard.querySelector('[data-ytai-role="mask-overlay"]')).not.toBeNull();
    } finally {
      scanner.stop();
    }
  });

  it('uses atomic moveBefore across repeated Hide/Highlight rule toggles and prevents duplicate cards on restoration', () => {
    document.body.innerHTML = `
      <div id="mount"></div>
      <div id="grid-contents">
        <ytd-rich-item-renderer id="card-prev">
          <a id="video-title-link" href="/watch?v=prevVid0001">Previous</a>
        </ytd-rich-item-renderer>
        <ytd-rich-item-renderer id="card-toggle">
          <a id="video-title-link" href="/watch?v=togVid00002">Toggle Rule Video</a>
        </ytd-rich-item-renderer>
        <ytd-rich-item-renderer id="card-next">
          <a id="video-title-link" href="/watch?v=nextVid0003">Next</a>
        </ytd-rich-item-renderer>
      </div>
    `;
    const gridContents = document.getElementById('grid-contents')!;
    const cardPrev = document.getElementById('card-prev')!;
    const cardToggle = document.getElementById('card-toggle')!;
    const cardNext = document.getElementById('card-next')!;

    const origMoveBeforeDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'moveBefore');
    const origInsertBefore = Node.prototype.insertBefore;
    const moveBeforeCalls: Array<{ parentClass: string; parentId: string; nodeId: string }> = [];
    const cardInsertBeforeFallbacks: Array<{ parentId: string; nodeId: string }> = [];

    Object.defineProperty(HTMLElement.prototype, 'moveBefore', {
      configurable: true,
      writable: true,
      value: function (this: HTMLElement, node: Node, ref: Node | null) {
        if (node instanceof HTMLElement && node.tagName.toUpperCase() === 'YTD-RICH-ITEM-RENDERER') {
          moveBeforeCalls.push({
            parentClass: this.className || '',
            parentId: this.id || '',
            nodeId: node.id,
          });
        }
        return origInsertBefore.call(this, node, ref);
      },
    });

    Node.prototype.insertBefore = function <T extends Node>(
      this: Node,
      node: T,
      ref: Node | null
    ): T {
      if (node instanceof HTMLElement && node.tagName.toUpperCase() === 'YTD-RICH-ITEM-RENDERER') {
        cardInsertBeforeFallbacks.push({
          parentId: this instanceof HTMLElement ? this.id || this.className : '',
          nodeId: node.id,
        });
      }
      return origInsertBefore.call(this, node, ref) as T;
    };

    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: 'ytd-rich-item-renderer',
      mountResolver: () => document.getElementById('mount'),
      onRequestEvaluate: () => {},
    });

    try {
      const makeHl = (hash: string): VideoEvaluationResult => ({
        videoId: 'togVid00002',
        surface: 'feed',
        ruleSetHash: hash,
        topFilter: null,
        topHighlighter: {
          ruleId: 'r-toggle',
          ruleName: 'Topic',
          ruleType: 'highlighter',
          score: 0.94,
          modality: 'exact_text',
          glowColor: '#38bdf8',
        },
        allMatches: [],
        inferenceMs: 1,
        fromCache: false,
      });
      const makeHide = (hash: string): VideoEvaluationResult => ({
        videoId: 'togVid00002',
        surface: 'feed',
        ruleSetHash: hash,
        topFilter: {
          ruleId: 'r-toggle',
          ruleName: 'Topic',
          ruleType: 'filter',
          score: 0.94,
          modality: 'exact_text',
        },
        topHighlighter: null,
        allMatches: [],
        inferenceMs: 1,
        fromCache: false,
      });

      scanner.start('hash-hl-1', true);
      scanner.applyEvaluationResult(makeHl('hash-hl-1'));

      // Repeatedly switch the same rule between Hide and Highlight
      scanner.onRulesOrSettingsUpdated('hash-hide-1', true);
      scanner.applyEvaluationResult(makeHide('hash-hide-1'));
      expect([...gridContents.children].map((el) => el.id)).toEqual([
        'card-prev',
        'card-toggle',
        'card-next',
      ]);
      expect(document.getElementById('ytai-feed-highlight-shelf')).toBeNull();
      expect(cardToggle.querySelector('[data-ytai-role="mask-overlay"]')).not.toBeNull();

      scanner.onRulesOrSettingsUpdated('hash-hl-2', true);
      scanner.applyEvaluationResult(makeHl('hash-hl-2'));
      expect([...gridContents.children].map((el) => el.id)).toEqual(['card-prev', 'card-next']);
      expect(document.querySelectorAll('#ytai-feed-highlight-shelf .ytai-shelf-card')).toHaveLength(1);
      expect(cardToggle.querySelector('[data-ytai-role="mask-overlay"]')).toBeNull();

      scanner.onRulesOrSettingsUpdated('hash-hide-2', true);
      scanner.applyEvaluationResult(makeHide('hash-hide-2'));
      expect([...gridContents.children].map((el) => el.id)).toEqual([
        'card-prev',
        'card-toggle',
        'card-next',
      ]);
      expect(cardToggle.previousElementSibling).toBe(cardPrev);
      expect(cardToggle.nextElementSibling).toBe(cardNext);

      scanner.onRulesOrSettingsUpdated('hash-hl-3', true);
      scanner.applyEvaluationResult(makeHl('hash-hl-3'));
      expect([...gridContents.children].map((el) => el.id)).toEqual(['card-prev', 'card-next']);
      expect(document.querySelectorAll('a[href*="/watch?v=togVid00002"]')).toHaveLength(1);

      // Every single move into .ytai-shelf-native-host and back into #grid-contents used moveBefore, never insertBefore
      expect(cardInsertBeforeFallbacks).toEqual([]);
      expect(moveBeforeCalls).toEqual([
        { parentClass: 'ytai-shelf-native-host', parentId: '', nodeId: 'card-toggle' },
        { parentClass: '', parentId: 'grid-contents', nodeId: 'card-toggle' },
        { parentClass: 'ytai-shelf-native-host', parentId: '', nodeId: 'card-toggle' },
        { parentClass: '', parentId: 'grid-contents', nodeId: 'card-toggle' },
        { parentClass: 'ytai-shelf-native-host', parentId: '', nodeId: 'card-toggle' },
      ]);

      // Fallback duplicate guard: if YouTube stamps a replacement card in #grid-contents while card-toggle is in the shelf,
      // switching to Hide must not leave two duplicate cards in #grid-contents
      const stamped = document.createElement('ytd-rich-item-renderer');
      stamped.id = 'card-stamped';
      stamped.innerHTML = '<a id="video-title-link" href="/watch?v=togVid00002">Toggle Rule Video</a>';
      gridContents.insertBefore(stamped, cardNext);
      scanner.scanNow();

      scanner.onRulesOrSettingsUpdated('hash-hide-3', true);
      scanner.applyEvaluationResult(makeHide('hash-hide-3'));

      expect(document.getElementById('ytai-feed-highlight-shelf')).toBeNull();
      expect([...gridContents.children].map((el) => el.id)).toEqual([
        'card-prev',
        'card-stamped',
        'card-next',
      ]);
      expect(document.querySelectorAll('a[href*="/watch?v=togVid00002"]')).toHaveLength(1);
      expect(stamped.hasAttribute('data-ytai-deduped')).toBe(false);
      expect(stamped.querySelector('[data-ytai-role="mask-overlay"]')).not.toBeNull();
    } finally {
      scanner.stop();
      Node.prototype.insertBefore = origInsertBefore;
      if (origMoveBeforeDesc) {
        Object.defineProperty(HTMLElement.prototype, 'moveBefore', origMoveBeforeDesc);
      } else {
        delete (HTMLElement.prototype as unknown as { moveBefore?: unknown }).moveBefore;
      }
    }
  });

  it('keeps relocated native cards mounted when Collapse is toggled, restores on unselected filter chip clicks, and re-evaluates on Polymer recycling', () => {
    document.body.innerHTML = `
      <ytd-browse role="main">
        <ytd-feed-filter-chip-bar-renderer>
          <yt-chip-cloud-chip-renderer id="chip-all" selected>All</yt-chip-cloud-chip-renderer>
          <yt-chip-cloud-chip-renderer id="chip-music">Music</yt-chip-cloud-chip-renderer>
        </ytd-feed-filter-chip-bar-renderer>
        <div id="mount"></div>
        <div id="grid">
          <ytd-rich-item-renderer id="recyc-card">
            <a id="video-title-link" href="/watch?v=keepVid0001">Keep Highlighted</a>
          </ytd-rich-item-renderer>
        </div>
      </ytd-browse>
    `;
    const batches: string[][] = [];
    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: 'ytd-rich-item-renderer',
      mountResolver: () => document.getElementById('mount'),
      onRequestEvaluate: (vids) => batches.push(vids.map((v) => v.videoId)),
    });

    try {
      scanner.start('hash-collapse-recyc', true);
      scanner.applyEvaluationResult({
        videoId: 'keepVid0001',
        surface: 'feed',
        ruleSetHash: 'hash-collapse-recyc',
        topFilter: null,
        topHighlighter: {
          ruleId: 'r1',
          ruleName: 'Topic',
          ruleType: 'highlighter',
          score: 0.9,
          modality: 'exact_text',
          glowColor: '#38bdf8',
        },
        allMatches: [],
        inferenceMs: 1,
        fromCache: false,
      });

      const shelf = document.getElementById('ytai-feed-highlight-shelf')!;
      const card = document.getElementById('recyc-card')!;
      expect(shelf.contains(card)).toBe(true);

      // 1. Collapse shelf -> subsequent scanNow() MUST NOT prune relocated card!
      shelf.querySelector<HTMLButtonElement>('.ytai-shelf-header .ytai-btn')!.click();
      expect(shelf.classList.contains('ytai-shelf--collapsed')).toBe(true);
      expect(shelf.querySelector<HTMLElement>('.ytai-shelf-grid')?.style.display).toBe('none');
      scanner.scanNow();
      expect(document.getElementById('ytai-feed-highlight-shelf')).not.toBeNull();
      expect(shelf.contains(card)).toBe(true);
      // Expand back
      shelf.querySelector<HTMLButtonElement>('.ytai-shelf-header .ytai-btn')!.click();
      expect(shelf.classList.contains('ytai-shelf--collapsed')).toBe(false);

      // 2. Polymer recycles the relocated card in place to another videoId -> restores to anchor & queues new ID
      batches.length = 0;
      const link = card.querySelector<HTMLAnchorElement>('#video-title-link')!;
      link.href = '/watch?v=newRecyc002';
      link.textContent = 'New Recycled Video';
      scanner.scanNow();
      expect(card.parentElement?.id).toBe('grid');
      expect(card.hasAttribute('data-ytai-relocated')).toBe(false);
      expect(document.getElementById('ytai-feed-highlight-shelf')).toBeNull();
      expect(batches).toEqual([['newRecyc002']]);

      // Re-highlight under new videoId, then click unselected filter chip -> restores synchronously!
      scanner.applyEvaluationResult({
        videoId: 'newRecyc002',
        surface: 'feed',
        ruleSetHash: 'hash-collapse-recyc',
        topFilter: null,
        topHighlighter: {
          ruleId: 'r1',
          ruleName: 'Topic',
          ruleType: 'highlighter',
          score: 0.92,
          modality: 'exact_text',
          glowColor: '#38bdf8',
        },
        allMatches: [],
        inferenceMs: 1,
        fromCache: false,
      });
      expect(document.getElementById('ytai-feed-highlight-shelf')?.contains(card)).toBe(true);
      document.getElementById('chip-music')!.click();
      expect(card.parentElement?.id).toBe('grid');
      expect(document.getElementById('ytai-feed-highlight-shelf')).toBeNull();
    } finally {
      scanner.stop();
    }
  });

  it('pauses runaway /results continuation when native shelf absorbs almost all results and resumes on Load more click', () => {
    window.history.replaceState({}, '', '/results?search_query=music');
    document.body.innerHTML = `
      <ytd-search role="main">
        <ytd-two-column-search-results-renderer>
          <div id="primary">
            <ytd-section-list-renderer id="sr-list">
              <div id="header">Chips</div>
              <div id="contents">
                <ytd-video-renderer id="r1"><a id="video-title" href="/watch?v=contVid0001">Song 1</a></ytd-video-renderer>
                <ytd-video-renderer id="r2"><a id="video-title" href="/watch?v=contVid0002">Song 2</a></ytd-video-renderer>
                <ytd-video-renderer id="r3"><a id="video-title" href="/watch?v=contVid0003">Song 3</a></ytd-video-renderer>
                <ytd-continuation-item-renderer id="sr-cont"></ytd-continuation-item-renderer>
              </div>
            </ytd-section-list-renderer>
          </div>
        </ytd-two-column-search-results-renderer>
      </ytd-search>
    `;
    const cont = document.getElementById('sr-cont')!;
    cont.getBoundingClientRect = () => new DOMRect(0, 420, 600, 80);

    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: YT_SELECTORS.feedCards,
      scanRootResolver: findFeedScanRoot,
      mountResolver: findFeedShelfMountPoint,
      deduplicateOriginal: () => !isSearchResultsPage(),
      onRequestEvaluate: () => {},
    });

    try {
      scanner.start('hash-cont-guard', true);
      const hl = (videoId: string): VideoEvaluationResult => ({
        videoId,
        surface: 'feed',
        ruleSetHash: 'hash-cont-guard',
        topFilter: null,
        topHighlighter: {
          ruleId: 'r-song',
          ruleName: 'Song',
          ruleType: 'highlighter',
          score: 0.9,
          modality: 'exact_text',
          glowColor: '#38bdf8',
        },
        allMatches: [],
        inferenceMs: 1,
        fromCache: false,
      });

      scanner.applyEvaluationResult(hl('contVid0001'));
      scanner.applyEvaluationResult(hl('contVid0002'));
      expect(cont.hasAttribute('data-ytai-continuation-paused')).toBe(false);

      // 3rd relocated card leaves < 4 regular cards in #contents -> pauses continuation & shows Load more button
      scanner.applyEvaluationResult(hl('contVid0003'));
      expect(cont.getAttribute('data-ytai-continuation-paused')).toBe('true');
      const loadMoreBtn = document.querySelector<HTMLButtonElement>('[data-ytai-role="search-load-more"] button')!;
      expect(loadMoreBtn).not.toBeNull();
      expect(loadMoreBtn.textContent).toContain('Load more search results');

      // Clicking Load more resumes continuation immediately and keeps it unpaused during scanNow()
      loadMoreBtn.click();
      expect(cont.hasAttribute('data-ytai-continuation-paused')).toBe(false);
      expect(document.querySelector('[data-ytai-role="search-load-more"]')).toBeNull();
      scanner.scanNow();
      expect(cont.hasAttribute('data-ytai-continuation-paused')).toBe(false);
    } finally {
      scanner.stop();
      window.history.replaceState({}, '', '/');
    }
  });

  it('discovers all Watch sidebar videos even when ytd-watch-flexy renders an empty or CSS-hidden #below #related before #secondary #related', () => {
    window.history.replaceState({}, '', '/watch?v=activeWatch1');
    document.body.innerHTML = `
      <ytd-watch-flexy role="main">
        <div id="columns">
          <div id="primary">
            <div id="primary-inner">
              <div id="below">
                <div id="related"></div>
              </div>
            </div>
          </div>
          <div id="secondary">
            <div id="secondary-inner">
              <div id="related">
                <ytd-watch-next-secondary-results-renderer>
                  <div id="items">
                    <yt-lockup-view-model id="upnext-1">
                      <a href="/watch?v=upNextVid01"><h3>First Sidebar Video</h3></a>
                      <yt-content-metadata-view-model><span>Channel A</span></yt-content-metadata-view-model>
                    </yt-lockup-view-model>
                    <yt-lockup-view-model id="upnext-2">
                      <a href="/watch?v=upNextVid02"><h3>Second Sidebar Video</h3></a>
                      <yt-content-metadata-view-model><span>Channel B</span></yt-content-metadata-view-model>
                    </yt-lockup-view-model>
                    <ytd-compact-video-renderer id="upnext-3">
                      <a id="video-title" href="/watch?v=upNextVid03" title="Third Sidebar Video">Third Sidebar Video</a>
                      <ytd-channel-name><a href="/@chanC">Channel C</a></ytd-channel-name>
                    </ytd-compact-video-renderer>
                  </div>
                </ytd-watch-next-secondary-results-renderer>
              </div>
            </div>
          </div>
        </div>
      </ytd-watch-flexy>
    `;

    // Even when #below > #related has no inline style="display:none" (hidden only via stylesheet CSS)
    // and comes first in DOM order, findSidebarScanRoot & findSidebarShelfMountTarget must pick #secondary's populated #related!
    const root = findSidebarScanRoot() as HTMLElement | null;
    expect(root).not.toBeNull();
    expect(root!.closest('#secondary')).not.toBeNull();
    const mountTarget = findSidebarShelfMountTarget();
    expect(mountTarget?.id).toBe('items');
    expect(mountTarget?.closest('#secondary')).not.toBeNull();

    const batches: string[][] = [];
    const scanner = new CardSurfaceScanner({
      surface: 'sidebar',
      cardSelector: YT_SELECTORS.sidebarCards,
      scanRootResolver: findSidebarScanRoot,
      mountResolver: findSidebarShelfMountTarget,
      onRequestEvaluate: (videos) => batches.push(videos.map((v) => v.videoId)),
    });

    try {
      scanner.start('hash-watch-dual', true);
      expect(batches).toEqual([['upNextVid01', 'upNextVid02', 'upNextVid03']]);

      scanner.applyEvaluationResult({
        videoId: 'upNextVid02',
        surface: 'sidebar',
        ruleSetHash: 'hash-watch-dual',
        topFilter: null,
        topHighlighter: {
          ruleId: 'r-watch',
          ruleName: 'Channel B',
          ruleType: 'highlighter',
          score: 0.94,
          modality: 'exact_text',
          glowColor: '#38bdf8',
        },
        allMatches: [],
        inferenceMs: 1,
        fromCache: false,
      });

      const shelf = document.getElementById('ytai-sidebar-highlight-shelf')!;
      expect(shelf).not.toBeNull();
      expect(shelf.parentElement).toBe(mountTarget);
      expect(shelf.contains(document.getElementById('upnext-2')!)).toBe(true);
    } finally {
      scanner.stop();
    }

    // 1-column narrow layout: #secondary is hidden via CSS (display: none) and #below > #related holds the cards
    const belowRelated = document.querySelector<HTMLElement>('#below #related')!;
    const secondary = document.querySelector<HTMLElement>('#secondary')!;
    const secondaryRenderer = document.querySelector<HTMLElement>('#secondary ytd-watch-next-secondary-results-renderer')!;
    belowRelated.appendChild(secondaryRenderer);
    secondary.style.display = 'none';

    const narrowRoot = findSidebarScanRoot() as HTMLElement | null;
    expect(narrowRoot).toBe(belowRelated);
    expect(findSidebarShelfMountTarget()?.id).toBe('items');
    expect(findSidebarShelfMountTarget()?.closest('#related')).toBe(belowRelated);

    batches.length = 0;
    const narrowScanner = new CardSurfaceScanner({
      surface: 'sidebar',
      cardSelector: YT_SELECTORS.sidebarCards,
      scanRootResolver: findSidebarScanRoot,
      mountResolver: findSidebarShelfMountTarget,
      onRequestEvaluate: (videos) => batches.push(videos.map((v) => v.videoId)),
    });
    try {
      narrowScanner.start('hash-watch-narrow', true);
      expect(batches).toEqual([['upNextVid01', 'upNextVid02', 'upNextVid03']]);
    } finally {
      narrowScanner.stop();
      window.history.replaceState({}, '', '/');
    }
  });

  it('clips global ytd-video-preview overlays to shelf scroll bounds and prevents sidebar card flex squishing', async () => {
    document.body.innerHTML = `
      <div id="mount"></div>
      <div id="grid">
        <ytd-rich-item-renderer id="clip-card">
          <a id="video-title-link" href="/watch?v=clipVid0001">Clipped Preview Video</a>
          <ytd-channel-name><a href="/@clip">Clip</a></ytd-channel-name>
        </ytd-rich-item-renderer>
      </div>
      <ytd-video-preview id="global-preview" active>
        <div id="preview-inner"></div>
      </ytd-video-preview>
    `;

    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: 'ytd-rich-item-renderer',
      mountResolver: () => document.getElementById('mount'),
      onRequestEvaluate: () => {},
    });

    try {
      scanner.start('hash-preview-clip', true);
      scanner.applyEvaluationResult({
        videoId: 'clipVid0001',
        surface: 'feed',
        ruleSetHash: 'hash-preview-clip',
        topFilter: null,
        topHighlighter: {
          ruleId: 'r-clip',
          ruleName: 'Topic',
          ruleType: 'highlighter',
          score: 0.95,
          modality: 'exact_text',
          glowColor: '#38bdf8',
        },
        allMatches: [],
        inferenceMs: 1,
        fromCache: false,
      });

      const listEl = document.querySelector<HTMLElement>('#ytai-feed-highlight-shelf .ytai-shelf-grid')!;
      const nativeHost = document.querySelector<HTMLElement>('.ytai-shelf-native-host')!;
      const card = document.getElementById('clip-card')!;
      const preview = document.getElementById('global-preview')!;
      const previewInner = document.getElementById('preview-inner')!;

      const makeRect = (top: number, bottom: number, left = 20, right = 900): DOMRect =>
        ({
          top,
          bottom,
          left,
          right,
          width: right - left,
          height: bottom - top,
          x: left,
          y: top,
          toJSON: () => ({}),
        }) as DOMRect;

      listEl.getBoundingClientRect = () => makeRect(100, 500, 20, 900);
      let currentCardRect = makeRect(400, 560, 30, 390);
      let currentPreviewRect = makeRect(400, 560, 30, 390);
      card.getBoundingClientRect = () => currentCardRect;
      preview.getBoundingClientRect = () => currentPreviewRect;

      // 1. Hovering native card clips overflowing bottom of global ytd-video-preview
      nativeHost.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      expect(preview.style.clipPath).toBe('inset(0px 0px 60px 0px)');

      // 2. Moving pointer from card onto ytd-video-preview keeps clipPath intact
      nativeHost.dispatchEvent(
        new MouseEvent('mouseleave', { bubbles: false, relatedTarget: previewInner })
      );
      expect(preview.style.clipPath).toBe('inset(0px 0px 60px 0px)');

      // 3. Updating card & preview to overflow top + mutating preview style updates clipPath via MutationObserver
      currentCardRect = makeRect(60, 220, 30, 390);
      currentPreviewRect = makeRect(60, 220, 30, 390);
      preview.setAttribute('style', `${preview.getAttribute('style') ?? ''} opacity: 1;`);
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 0));
      expect(preview.style.clipPath).toBe('inset(40px 0px 0px 0px)');

      // 4. Leaving ytd-video-preview to outside shelf clears clipPath
      preview.dispatchEvent(
        new MouseEvent('mouseleave', { bubbles: false, relatedTarget: document.body })
      );
      expect(preview.style.clipPath).toBe('');

      // 5. Non-overlapping ytd-video-preview (outside hovered card) is never clipped
      currentCardRect = makeRect(150, 310, 30, 390);
      currentPreviewRect = makeRect(700, 860, 30, 390);
      nativeHost.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      expect(preview.style.clipPath).toBe('');

      // 6. Shelf scroll suppresses a shelf-owned preview immediately with inset(100%)
      const previewLink = document.createElement('a');
      previewLink.id = 'media-container-link';
      previewLink.href = '/watch?v=clipVid0001';
      previewInner.appendChild(previewLink);
      currentCardRect = makeRect(400, 560, 30, 390);
      currentPreviewRect = makeRect(400, 560, 30, 390);
      nativeHost.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      expect(preview.style.clipPath).toBe('inset(0px 0px 60px 0px)');

      listEl.dispatchEvent(new Event('scroll'));
      expect(preview.style.clipPath).toBe('inset(100%)');

      // 7. Moving pointer over the shelf card again (even without mouseenter) clears scroll suppression & restores bounds clipping
      nativeHost.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
      expect(preview.style.clipPath).toBe('inset(0px 0px 60px 0px)');

      // 8. Wheeling directly over ytd-video-preview while previewing a shelf card suppresses it immediately
      preview.dispatchEvent(new Event('wheel', { bubbles: true }));
      expect(preview.style.clipPath).toBe('inset(100%)');

      // 9. Switching ytd-video-preview to a video outside the shelf immediately clears clipPath
      previewLink.setAttribute('href', '/watch?v=outside0009');
      preview.setAttribute('style', `${preview.getAttribute('style') ?? ''} z-index: 9;`);
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 0));
      expect(preview.style.clipPath).toBe('');
    } finally {
      scanner.stop();
    }

    // 10. Watch Sidebar non-squishing CSS guard
    const stylesCss = fs.readFileSync(
      path.resolve('src/content/renderers/styles.css'),
      'utf8'
    );
    const shelfCardRule = /\.ytai-shelf-card\s*\{([^}]*)\}/.exec(stylesCss)?.[1] ?? '';
    expect(shelfCardRule).toContain('flex-shrink: 0;');
    const verticalNativeRule =
      /\.ytai-shelf--vertical\s+\.ytai-shelf-card--native\s*\{([^}]*)\}/.exec(stylesCss)?.[1] ?? '';
    expect(verticalNativeRule).not.toContain('min-height: 0;');
  });

  it('hides orphaned Watch sidebar continuation spinners and guards runaway Up Next loading', () => {
    window.history.replaceState({}, '', '/watch?v=activeWatch9');
    document.body.innerHTML = `
      <ytd-watch-flexy role="main">
        <div id="secondary">
          <div id="related">
            <ytd-watch-next-secondary-results-renderer>
              <div id="items">
                <yt-lockup-view-model id="up1"><a href="/watch?v=upNextSb001"><h3>Track 1</h3></a></yt-lockup-view-model>
                <yt-lockup-view-model id="up2"><a href="/watch?v=upNextSb002"><h3>Track 2</h3></a></yt-lockup-view-model>
                <yt-lockup-view-model id="up3"><a href="/watch?v=upNextSb003"><h3>Track 3</h3></a></yt-lockup-view-model>
                <yt-lockup-view-model id="up4"><a href="/watch?v=upNextSb004"><h3>Other 4</h3></a></yt-lockup-view-model>
                <ytd-continuation-item-renderer id="cont-1"></ytd-continuation-item-renderer>
              </div>
            </ytd-watch-next-secondary-results-renderer>
          </div>
        </div>
      </ytd-watch-flexy>
    `;

    const itemsEl = document.getElementById('items')!;
    const cont1 = document.getElementById('cont-1')!;
    cont1.getBoundingClientRect = () => new DOMRect(0, 420, 360, 48);

    const scanner = new CardSurfaceScanner({
      surface: 'sidebar',
      cardSelector: YT_SELECTORS.sidebarCards,
      scanRootResolver: findSidebarScanRoot,
      mountResolver: findSidebarShelfMountTarget,
      onRequestEvaluate: () => {},
    });

    try {
      scanner.start('hash-sb-cont', true);
      const makeHl = (videoId: string): VideoEvaluationResult => ({
        videoId,
        surface: 'sidebar',
        ruleSetHash: 'hash-sb-cont',
        topFilter: null,
        topHighlighter: {
          ruleId: 'r-music',
          ruleName: 'Music',
          ruleType: 'highlighter',
          score: 0.92,
          modality: 'exact_text',
          glowColor: '#38bdf8',
        },
        allMatches: [],
        inferenceMs: 1,
        fromCache: false,
      });

      scanner.applyEvaluationResult(makeHl('upNextSb001'));
      scanner.applyEvaluationResult(makeHl('upNextSb002'));
      expect(cont1.hasAttribute('data-ytai-continuation-paused')).toBe(false);

      // 1. 3rd relocated card leaves < 5 remaining Up Next cards -> pauses trailing continuation & shows Load more Up Next
      scanner.applyEvaluationResult(makeHl('upNextSb003'));
      expect(cont1.getAttribute('data-ytai-continuation-paused')).toBe('true');
      const loadMoreBtn = document.querySelector<HTMLButtonElement>(
        '[data-ytai-role="search-load-more"] button'
      )!;
      expect(loadMoreBtn).not.toBeNull();
      expect(loadMoreBtn.textContent).toContain('Load more Up Next');

      // Clicking Load more Up Next resumes continuation cleanly
      loadMoreBtn.click();
      expect(cont1.hasAttribute('data-ytai-continuation-paused')).toBe(false);
      expect(document.querySelector('[data-ytai-role="search-load-more"]')).toBeNull();

      // 2. YouTube appends a second batch after cont1 without removing cont1, plus a new trailing cont2
      const up5 = document.createElement('yt-lockup-view-model');
      up5.id = 'up5';
      up5.innerHTML = '<a href="/watch?v=upNextSb005"><h3>Other 5</h3></a>';
      const cont2 = document.createElement('ytd-continuation-item-renderer');
      cont2.id = 'cont-2';
      cont2.getBoundingClientRect = () => new DOMRect(0, 480, 360, 48);
      itemsEl.append(up5, cont2);

      scanner.scanNow();

      // Orphaned mid-list cont1 is hidden immediately; trailing cont2 remains non-stale
      expect(cont1.getAttribute('data-ytai-stale-continuation')).toBe('true');
      expect(cont2.hasAttribute('data-ytai-stale-continuation')).toBe(false);

      // 3. stop() clears stale continuation attributes cleanly
      scanner.stop();
      expect(cont1.hasAttribute('data-ytai-stale-continuation')).toBe(false);
    } finally {
      scanner.stop();
      window.history.replaceState({}, '', '/');
    }
  });

  it('avoids rescanning or layout thrashing during shelf scroll and toggles Collapse/Expand cleanly when dirty or clean', () => {
    vi.useFakeTimers();
    document.body.innerHTML = `
      <div id="mount"></div>
      <div id="grid">
        <ytd-rich-item-renderer id="lag-card-1">
          <a id="video-title-link" href="/watch?v=lagVid00001">First Highlight</a>
        </ytd-rich-item-renderer>
        <ytd-rich-item-renderer id="lag-card-2">
          <a id="video-title-link" href="/watch?v=lagVid00002">Second Highlight</a>
        </ytd-rich-item-renderer>
      </div>
      <ytd-video-preview id="lag-preview" active>
        <a id="media-container-link" href="/watch?v=lagVid00001"></a>
      </ytd-video-preview>
    `;

    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: 'ytd-rich-item-renderer',
      mountResolver: () => document.getElementById('mount'),
      onRequestEvaluate: () => {},
    });

    try {
      scanner.start('hash-shelf-perf', true);
      const makeHl = (videoId: string): VideoEvaluationResult => ({
        videoId,
        surface: 'feed',
        ruleSetHash: 'hash-shelf-perf',
        topFilter: null,
        topHighlighter: {
          ruleId: 'r-perf',
          ruleName: 'Topic',
          ruleType: 'highlighter',
          score: 0.95,
          modality: 'exact_text',
          glowColor: '#38bdf8',
        },
        allMatches: [],
        inferenceMs: 1,
        fromCache: false,
      });

      scanner.applyEvaluationResult(makeHl('lagVid00001'));

      const shelf = document.getElementById('ytai-feed-highlight-shelf')!;
      const listEl = shelf.querySelector<HTMLElement>('.ytai-shelf-grid')!;
      const toggleBtn = shelf.querySelector<HTMLButtonElement>('.ytai-shelf-header .ytai-btn')!;
      const nativeHost = shelf.querySelector<HTMLElement>('.ytai-shelf-native-host')!;
      const card1 = document.getElementById('lag-card-1')!;
      const card2 = document.getElementById('lag-card-2')!;
      const preview = document.getElementById('lag-preview')!;

      const rectSpy = vi
        .spyOn(listEl, 'getBoundingClientRect')
        .mockReturnValue(new DOMRect(20, 100, 880, 400));
      vi.spyOn(preview, 'getBoundingClientRect').mockReturnValue(new DOMRect(30, 400, 360, 160));
      const previewDispatchSpy = vi.spyOn(preview, 'dispatchEvent');
      const scanSpy = vi.spyOn(scanner, 'scanNow');

      // 1. Hovering native card settles observer; subsequent mousemoves on same card do not re-measure layout
      nativeHost.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      rectSpy.mockClear();
      for (let i = 0; i < 10; i++) {
        nativeHost.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
      }
      expect(rectSpy).not.toHaveBeenCalled();

      // 2. Rapid shelf scrolls neither trigger CardSurfaceScanner.scanNow() nor re-dispatch dismissal past the 1st tick
      previewDispatchSpy.mockClear();
      for (let i = 0; i < 5; i++) {
        listEl.dispatchEvent(new Event('scroll'));
      }
      vi.advanceTimersByTime(500);
      expect(scanSpy).not.toHaveBeenCalled();
      const firstScrollLeaves = previewDispatchSpy.mock.calls.filter(
        ([ev]) => ev instanceof MouseEvent && ev.type === 'mouseleave'
      ).length;
      expect(firstScrollLeaves).toBe(1);

      // Moving pointer again re-arms dismissal for a new scroll gesture
      nativeHost.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
      listEl.dispatchEvent(new Event('scroll'));
      const totalLeaves = previewDispatchSpy.mock.calls.filter(
        ([ev]) => ev instanceof MouseEvent && ev.type === 'mouseleave'
      ).length;
      expect(totalLeaves).toBe(2);

      // 3. O(1) Collapse / Expand without mutations preserves items & updates DOM state
      toggleBtn.click();
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
      expect(shelf.classList.contains('ytai-shelf--collapsed')).toBe(true);
      expect(listEl.style.display).toBe('none');

      toggleBtn.click();
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');
      expect(shelf.classList.contains('ytai-shelf--collapsed')).toBe(false);
      expect(listEl.style.display).toBe('');
      expect(shelf.contains(card1)).toBe(true);

      // 4. Adding a highlighted card while collapsed marks dirty and mounts it cleanly on Expand
      toggleBtn.click();
      scanner.applyEvaluationResult(makeHl('lagVid00002'));
      expect(shelf.querySelector('.ytai-shelf-count')?.textContent).toBe('2');
      expect(listEl.style.display).toBe('none');

      toggleBtn.click();
      expect(listEl.style.display).toBe('');
      expect(shelf.contains(card1)).toBe(true);
      expect(shelf.contains(card2)).toBe(true);
    } finally {
      scanner.stop();
      vi.useRealTimers();
    }
  });

  it('clips and dismisses Mix, Playlist, and expanded hover previews inside the Highlighted Shelf', async () => {
    document.body.innerHTML = `
      <div id="mount"></div>
      <div id="grid">
        <yt-lockup-view-model id="mix-card">
          <yt-collection-thumbnail-view-model></yt-collection-thumbnail-view-model>
          <a href="/watch?v=mixSeed0001&amp;list=RDAMVMmixSeed0001"><h3>My Mix</h3></a>
          <a href="/watch?v=mixTrack002&amp;list=RDAMVMmixSeed0001">Secondary Track</a>
        </yt-lockup-view-model>
        <ytd-playlist-renderer id="pl-card">
          <a href="/playlist?list=PLtest123456"><h3>Saved Playlist</h3></a>
        </ytd-playlist-renderer>
      </div>
      <ytd-video-preview id="coll-preview" active>
        <div id="video-preview-container">
          <a id="media-container-link" href="/watch?v=mixSeed0001&amp;list=RDAMVMmixSeed0001"></a>
        </div>
      </ytd-video-preview>
    `;

    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: 'yt-lockup-view-model, ytd-playlist-renderer',
      mountResolver: () => document.getElementById('mount'),
      onRequestEvaluate: () => {},
    });

    try {
      scanner.start('hash-coll-preview', true);
      const makeHl = (videoId: string): VideoEvaluationResult => ({
        videoId,
        surface: 'feed',
        ruleSetHash: 'hash-coll-preview',
        topFilter: null,
        topHighlighter: {
          ruleId: 'r-mix',
          ruleName: 'Music',
          ruleType: 'highlighter',
          score: 0.96,
          modality: 'exact_text',
          glowColor: '#38bdf8',
        },
        allMatches: [],
        inferenceMs: 1,
        fromCache: false,
      });

      scanner.applyEvaluationResult(makeHl('mix:RDAMVMmixSeed0001'));
      scanner.applyEvaluationResult(makeHl('pl:PLtest123456'));

      const shelf = document.getElementById('ytai-feed-highlight-shelf')!;
      const listEl = shelf.querySelector<HTMLElement>('.ytai-shelf-grid')!;
      const mixCard = document.getElementById('mix-card')!;
      const plCard = document.getElementById('pl-card')!;
      const mixHost = mixCard.closest<HTMLElement>('.ytai-shelf-native-host')!;
      const plHost = plCard.closest<HTMLElement>('.ytai-shelf-native-host')!;
      const preview = document.getElementById('coll-preview')!;
      const previewContainer = document.getElementById('video-preview-container')!;
      const previewLink = preview.querySelector<HTMLAnchorElement>('#media-container-link')!;

      listEl.getBoundingClientRect = () => new DOMRect(20, 100, 880, 400);
      mixCard.getBoundingClientRect = () => new DOMRect(30, 400, 360, 160);
      plCard.getBoundingClientRect = () => new DOMRect(410, 400, 360, 160);
      let currentPreviewRect = new DOMRect(30, 400, 360, 160);
      let currentContainerRect = new DOMRect(30, 400, 360, 160);
      preview.getBoundingClientRect = () => currentPreviewRect;
      previewContainer.getBoundingClientRect = () => currentContainerRect;

      // 1. Mix card preview with list=RD... clips cleanly to shelf bottom
      mixHost.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      expect(preview.style.clipPath).toBe('inset(0px 0px 60px 0px)');

      // 2. Mix preview playing seed track WITHOUT list= parameter still clips
      previewLink.setAttribute('href', '/watch?v=mixSeed0001');
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 0));
      expect(preview.style.clipPath).toBe('inset(0px 0px 60px 0px)');

      // 3. Mix preview playing a secondary track from inside the Mix card still clips
      previewLink.setAttribute('href', '/watch?v=mixTrack002');
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 0));
      expect(preview.style.clipPath).toBe('inset(0px 0px 60px 0px)');

      // 4. Shelf scroll suppresses Mix preview immediately with inset(100%), and wheeling preview also suppresses
      listEl.dispatchEvent(new Event('scroll'));
      expect(preview.style.clipPath).toBe('inset(100%)');
      mixHost.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
      expect(preview.style.clipPath).toBe('inset(0px 0px 60px 0px)');
      preview.dispatchEvent(new Event('wheel', { bubbles: true }));
      expect(preview.style.clipPath).toBe('inset(100%)');

      // 5. Playlist card (/playlist?list=PLtest123456) with expanded #video-preview-container overflows preview box and clips container
      plHost.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      previewLink.setAttribute('href', '/playlist?list=PLtest123456');
      currentPreviewRect = new DOMRect(410, 390, 360, 110);
      currentContainerRect = new DOMRect(400, 380, 400, 190);
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 0));
      expect(previewContainer.style.clipPath).toBe('inset(0px 0px 70px 0px)');

      // 6. Switching to an unrelated video outside the shelf clears clipPath
      previewLink.setAttribute('href', '/watch?v=outside9999');
      currentPreviewRect = new DOMRect(410, 390, 360, 110);
      currentContainerRect = new DOMRect(410, 390, 360, 110);
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 0));
      expect(previewContainer.style.clipPath).toBe('');
      expect(preview.style.clipPath).toBe('');
    } finally {
      scanner.stop();
    }
  });

  it('confines wheel scrolling to Highlighted Shelf even over header, boundaries, non-overflowing list, and hover previews', () => {
    document.body.innerHTML = `
      <div id="mount"></div>
      <div id="grid">
        <ytd-rich-item-renderer id="wh-card-1">
          <a id="video-title-link" href="/watch?v=wheelVid001">Wheel Video 1</a>
        </ytd-rich-item-renderer>
        <ytd-rich-item-renderer id="wh-card-2">
          <a id="video-title-link" href="/watch?v=wheelVid002">Wheel Video 2</a>
        </ytd-rich-item-renderer>
      </div>
      <ytd-video-preview id="wh-preview" active>
        <div id="video-preview-container">
          <a id="media-container-link" href="/watch?v=wheelVid001"></a>
        </div>
      </ytd-video-preview>
    `;

    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: 'ytd-rich-item-renderer',
      mountResolver: () => document.getElementById('mount'),
      onRequestEvaluate: () => {},
    });

    try {
      scanner.start('hash-wheel-lock', true);
      const makeHl = (videoId: string): VideoEvaluationResult => ({
        videoId,
        surface: 'feed',
        ruleSetHash: 'hash-wheel-lock',
        topFilter: null,
        topHighlighter: {
          ruleId: 'r-wheel',
          ruleName: 'Music',
          ruleType: 'highlighter',
          score: 0.95,
          modality: 'exact_text',
          glowColor: '#38bdf8',
        },
        allMatches: [],
        inferenceMs: 1,
        fromCache: false,
      });

      scanner.applyEvaluationResult(makeHl('wheelVid001'));
      scanner.applyEvaluationResult(makeHl('wheelVid002'));

      const shelf = document.getElementById('ytai-feed-highlight-shelf')!;
      const header = shelf.querySelector<HTMLElement>('.ytai-shelf-header')!;
      const listEl = shelf.querySelector<HTMLElement>('.ytai-shelf-grid')!;
      const toggleBtn = shelf.querySelector<HTMLButtonElement>('.ytai-shelf-header .ytai-btn')!;
      const host1 = shelf.querySelector<HTMLElement>('.ytai-shelf-native-host')!;
      const card1 = document.getElementById('wh-card-1')!;
      const preview = document.getElementById('wh-preview')!;
      const previewLink = preview.querySelector<HTMLAnchorElement>('#media-container-link')!;

      let mockScrollHeight = 1000;
      const mockClientHeight = 400;
      Object.defineProperty(listEl, 'scrollHeight', {
        configurable: true,
        get: () => mockScrollHeight,
      });
      Object.defineProperty(listEl, 'clientHeight', {
        configurable: true,
        get: () => mockClientHeight,
      });
      listEl.scrollTop = 0;

      shelf.getBoundingClientRect = () => new DOMRect(20, 60, 880, 460);
      listEl.getBoundingClientRect = () => new DOMRect(20, 100, 880, 400);
      card1.getBoundingClientRect = () => new DOMRect(30, 350, 360, 160);
      preview.getBoundingClientRect = () => new DOMRect(30, 350, 360, 160);

      // 1. Wheeling over shelf header calls preventDefault() and scrolls listEl
      const headerWheel = new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true });
      header.dispatchEvent(headerWheel);
      expect(headerWheel.defaultPrevented).toBe(true);
      expect(listEl.scrollTop).toBe(120);

      // 2. Wheeling inside listEl at top/bottom boundary calls preventDefault(); mid-scroll does not
      const midDown = new WheelEvent('wheel', { deltaY: 80, bubbles: true, cancelable: true });
      listEl.dispatchEvent(midDown);
      expect(midDown.defaultPrevented).toBe(false);

      listEl.scrollTop = 0;
      const atTopUp = new WheelEvent('wheel', { deltaY: -80, bubbles: true, cancelable: true });
      listEl.dispatchEvent(atTopUp);
      expect(atTopUp.defaultPrevented).toBe(true);

      listEl.scrollTop = 600;
      const atBottomDown = new WheelEvent('wheel', { deltaY: 80, bubbles: true, cancelable: true });
      listEl.dispatchEvent(atBottomDown);
      expect(atBottomDown.defaultPrevented).toBe(true);

      // Non-overflowing list also prevents window scroll while cursor is over the shelf
      mockScrollHeight = 400;
      listEl.scrollTop = 0;
      const nonOverflowDown = new WheelEvent('wheel', { deltaY: 80, bubbles: true, cancelable: true });
      listEl.dispatchEvent(nonOverflowDown);
      expect(nonOverflowDown.defaultPrevented).toBe(true);
      mockScrollHeight = 1000;

      // 3. Wheeling directly over ytd-video-preview while previewing a shelf card prevents window scroll,
      //    scrolls listEl, suppresses preview (clipPath = inset(100%)), and sets pointerEvents = 'none'
      host1.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
      const previewWheel = new WheelEvent('wheel', {
        deltaY: 150,
        clientX: 120,
        clientY: 400,
        bubbles: true,
        cancelable: true,
      });
      preview.dispatchEvent(previewWheel);
      expect(previewWheel.defaultPrevented).toBe(true);
      expect(listEl.scrollTop).toBe(150);
      expect(preview.style.clipPath).toBe('inset(100%)');
      expect(preview.style.pointerEvents).toBe('none');

      // Moving pointer over shelf card again clears suppression and removes pointerEvents: none
      host1.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
      expect(preview.style.pointerEvents).toBe('');

      // 4. Wheeling over ytd-video-preview for an unrelated outside card does NOT call preventDefault()
      host1.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false, relatedTarget: document.body }));
      previewLink.setAttribute('href', '/watch?v=outsideVid9');
      const outsideWheel = new WheelEvent('wheel', {
        deltaY: 120,
        clientX: 120,
        clientY: 750,
        bubbles: true,
        cancelable: true,
      });
      preview.dispatchEvent(outsideWheel);
      expect(outsideWheel.defaultPrevented).toBe(false);
      expect(listEl.scrollTop).toBe(150);

      // 5. Collapsed shelf does NOT prevent window scroll
      toggleBtn.click();
      const collapsedWheel = new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true });
      header.dispatchEvent(collapsedWheel);
      expect(collapsedWheel.defaultPrevented).toBe(false);

      // 6. Discrete mouse wheel notches over preview use native smooth scrollTo with cumulative target tracking,
      //    while fine trackpad deltas update scrollTop directly 1:1
      toggleBtn.click();
      listEl.scrollTop = 100;
      const scrollToSpy = vi.fn();
      listEl.scrollTo = scrollToSpy;
      host1.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));

      preview.dispatchEvent(
        new WheelEvent('wheel', {
          deltaY: 120,
          clientX: 120,
          clientY: 400,
          bubbles: true,
          cancelable: true,
        })
      );
      expect(scrollToSpy).toHaveBeenNthCalledWith(1, { top: 220, behavior: 'smooth' });

      // Second rapid notch while scrollTop is still 100 accumulates from previous target (220 + 120 = 340)
      preview.dispatchEvent(
        new WheelEvent('wheel', {
          deltaY: 120,
          clientX: 120,
          clientY: 400,
          bubbles: true,
          cancelable: true,
        })
      );
      expect(scrollToSpy).toHaveBeenNthCalledWith(2, { top: 340, behavior: 'smooth' });

      // Fine trackpad wheel delta updates scrollTop directly without invoking smooth scrollTo
      scrollToSpy.mockClear();
      preview.dispatchEvent(
        new WheelEvent('wheel', {
          deltaY: 12,
          deltaMode: 0,
          clientX: 120,
          clientY: 400,
          bubbles: true,
          cancelable: true,
        })
      );
      expect(scrollToSpy).not.toHaveBeenCalled();
      expect(listEl.scrollTop).toBe(112);
    } finally {
      scanner.stop();
    }
  });
});

describe('Visibility-First Top-to-Bottom Ordering & 0ms Stage 0 Fast Path', () => {
  it('orders visible grid cards top-to-bottom left-to-right before near-below, near-above, and far off-screen cards', () => {
    document.body.innerHTML = `
      <div id="feed-mount"></div>
      <ytd-rich-grid-renderer>
        <div id="contents">
          <ytd-rich-item-renderer id="c-far-above">
            <a id="video-title-link" href="/watch?v=farAbove001" title="Far Above">Far Above</a>
          </ytd-rich-item-renderer>
          <ytd-rich-item-renderer id="c-near-above">
            <a id="video-title-link" href="/watch?v=nearAbove01" title="Near Above">Near Above</a>
          </ytd-rich-item-renderer>
          <ytd-rich-item-renderer id="c-row1-right">
            <a id="video-title-link" href="/watch?v=row1Right01" title="Row 1 Right">Row 1 Right</a>
          </ytd-rich-item-renderer>
          <ytd-rich-item-renderer id="c-row2-left">
            <a id="video-title-link" href="/watch?v=row2Left001" title="Row 2 Left">Row 2 Left</a>
          </ytd-rich-item-renderer>
          <ytd-rich-item-renderer id="c-row1-left">
            <a id="video-title-link" href="/watch?v=row1Left001" title="Row 1 Left">Row 1 Left</a>
          </ytd-rich-item-renderer>
          <ytd-rich-item-renderer id="c-far-below">
            <a id="video-title-link" href="/watch?v=farBelow001" title="Far Below">Far Below</a>
          </ytd-rich-item-renderer>
          <ytd-rich-item-renderer id="c-near-below">
            <a id="video-title-link" href="/watch?v=nearBelow01" title="Near Below">Near Below</a>
          </ytd-rich-item-renderer>
        </div>
      </ytd-rich-grid-renderer>
    `;

    const setRect = (id: string, top: number, bottom: number, left: number, right: number) => {
      const el = document.getElementById(id)!;
      el.getBoundingClientRect = () =>
        ({ top, bottom, left, right, width: right - left, height: bottom - top }) as DOMRect;
    };
    setRect('c-far-above', -900, -680, 0, 320);
    setRect('c-near-above', -200, 0, 0, 320);
    setRect('c-row1-left', 100, 320, 0, 320);
    setRect('c-row1-right', 105, 325, 340, 660);
    setRect('c-row2-left', 360, 580, 0, 320);
    setRect('c-near-below', 900, 1120, 0, 320);
    setRect('c-far-below', 2200, 2420, 0, 320);

    const dispatched: VideoCardInput[] = [];
    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: 'ytd-rich-item-renderer',
      scanRootResolver: () => document.querySelector('ytd-rich-grid-renderer'),
      mountResolver: () => document.getElementById('feed-mount'),
      onRequestEvaluate: (batch) => dispatched.push(...batch),
    });

    try {
      scanner.start('hash-vis', true);
      expect(dispatched.map((v) => v.videoId)).toEqual([
        'row1Left001',
        'row1Right01',
        'row2Left001',
        'nearBelow01',
        'nearAbove01',
        'farBelow001',
        'farAbove001',
      ]);
      expect(dispatched.slice(0, 3).map((v) => v.priority)).toEqual([1, 1, 1]);
      expect(dispatched.slice(3, 5).map((v) => v.priority)).toEqual([2, 2]);
      expect(dispatched.slice(5).map((v) => v.priority)).toEqual([3, 3]);
      expect(dispatched.map((v) => v.visualOrder)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    } finally {
      scanner.stop();
    }
  });

  it('orders Shorts evaluation strictly as active -> next preloaded -> sequence -> already-passed above active', () => {
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <div id="reels">
          <ytd-reel-video-renderer id="reel-passed" data-video-id="passedVid01">
            <h2>Passed Short</h2>
            <ytd-channel-name><a>@passed</a></ytd-channel-name>
          </ytd-reel-video-renderer>
          <ytd-reel-video-renderer id="reel-active" is-active data-video-id="activeVid01">
            <h2>Active Short</h2>
            <ytd-channel-name><a>@active</a></ytd-channel-name>
          </ytd-reel-video-renderer>
          <ytd-reel-video-renderer id="reel-next" data-video-id="nextPreVid1">
            <h2>Next Short</h2>
            <ytd-channel-name><a>@next</a></ytd-channel-name>
          </ytd-reel-video-renderer>
        </div>
      </ytd-shorts>
    `;

    const setRect = (id: string, top: number) => {
      const el = document.getElementById(id)!;
      el.getBoundingClientRect = () =>
        ({ top, bottom: top + 700, left: 100, right: 500, width: 400, height: 700 }) as DOMRect;
    };
    setRect('reel-passed', -720);
    setRect('reel-active', 20);
    setRect('reel-next', 760);

    const requested: VideoCardInput[] = [];
    const scanner = new PreloadedShortsScanner((batch) => requested.push(...batch));
    try {
      scanner.start('hash-shorts-order', true);
      expect(requested.map((v) => v.videoId)).toEqual(['activeVid01', 'nextPreVid1', 'passedVid01']);
      expect(requested.map((v) => v.priority)).toEqual([0, 1, 3]);

      // Sequence Short promoted immediately when becoming active before SW finishes evaluating it
      requested.length = 0;
      scanner.ingestSequenceShorts([
        { videoId: 'seqPromo001', title: 'Seq Title', channelName: 'SeqChan', thumbnailUrl: '' },
      ]);
      expect(requested.some((v) => v.videoId === 'seqPromo001' && v.priority === 2)).toBe(true);

      requested.length = 0;
      const activeReel = document.getElementById('reel-active')!;
      activeReel.removeAttribute('is-active');
      const seqReel = document.createElement('ytd-reel-video-renderer');
      seqReel.setAttribute('is-active', '');
      seqReel.setAttribute('data-video-id', 'seqPromo001');
      seqReel.innerHTML = '<h2>Seq Title</h2><ytd-channel-name><a>SeqChan</a></ytd-channel-name>';
      seqReel.getBoundingClientRect = () =>
        ({ top: 20, bottom: 720, left: 100, right: 500, width: 400, height: 700 }) as DOMRect;
      document.getElementById('reels')!.appendChild(seqReel);
      scanner.onShortsUrlChanged();
      scanner.scanNow();
      expect(requested.some((v) => v.videoId === 'seqPromo001' && v.priority === 0)).toBe(true);
    } finally {
      scanner.stop();
    }
  });

  it('applies 0ms local Stage 0 masks and highlights without cloaking clean videos, and pauses matching Shorts immediately', () => {
    const hideRule = createNewRule({
      name: 'Spoilers',
      type: 'filter',
      keywords: ['spoiler'],
      surfaces: { feed: true, sidebar: true, shorts: true, watch: true },
    });
    const hlRule = createNewRule({
      name: 'RustLang',
      type: 'highlighter',
      keywords: ['rust'],
      surfaces: { feed: true, sidebar: true, shorts: true, watch: true },
    });

    document.body.innerHTML = `
      <div id="feed-mount"></div>
      <ytd-rich-grid-renderer>
        <div id="contents">
          <ytd-rich-item-renderer id="card-spoiler">
            <a id="video-title-link" href="/watch?v=spoilVid001" title="Huge Spoiler Alert">Huge Spoiler Alert</a>
          </ytd-rich-item-renderer>
          <ytd-rich-item-renderer id="card-rust">
            <a id="video-title-link" href="/watch?v=rustVid0001" title="Rust Async Deep Dive">Rust Async Deep Dive</a>
          </ytd-rich-item-renderer>
          <ytd-rich-item-renderer id="card-clean">
            <a id="video-title-link" href="/watch?v=cleanVid001" title="Morning Jazz Piano">Morning Jazz Piano</a>
          </ytd-rich-item-renderer>
        </div>
      </ytd-rich-grid-renderer>
    `;

    const dispatchedFeed: VideoCardInput[] = [];
    const feedScanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: 'ytd-rich-item-renderer',
      scanRootResolver: () => document.querySelector('ytd-rich-grid-renderer'),
      mountResolver: () => document.getElementById('feed-mount'),
      onRequestEvaluate: (batch) => dispatchedFeed.push(...batch),
    });

    try {
      feedScanner.setLocalFastPathConfig([hideRule, hlRule], true);
      feedScanner.start('hash-stage0', true);

      // Masked & highlighted at 0ms synchronously on start(), with NO cloak on clean cards
      const spoilerCard = document.getElementById('card-spoiler')!;
      const rustCard = document.getElementById('card-rust')!;
      const cleanCard = document.getElementById('card-clean')!;
      expect(spoilerCard.getAttribute('data-ytai-masked')).toBe('true');
      expect(rustCard.getAttribute('data-ytai-relocated')).toBe('true');
      expect(document.getElementById('feed-mount')!.textContent).toContain('Rust Async Deep Dive');
      expect(cleanCard.hasAttribute('data-ytai-masked')).toBe(false);
      expect(cleanCard.hasAttribute('data-ytai-eval-state')).toBe(false);
      // Still dispatched all 3 to SW for stats/logging/remaining rules
      expect(dispatchedFeed.map((v) => v.videoId)).toEqual(['spoilVid001', 'rustVid0001', 'cleanVid001']);
    } finally {
      feedScanner.stop();
    }

    // Now test 0ms Stage 0 on Shorts active reel (mask + immediate pause)
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <ytd-reel-video-renderer id="short-spoiler" is-active data-video-id="shortSpoil1">
          <a href="/shorts/shortSpoil1"></a>
          <h2 class="title">Ending Spoiler Breakdown</h2>
          <ytd-channel-name><a>@movies</a></ytd-channel-name>
          <video></video>
        </ytd-reel-video-renderer>
      </ytd-shorts>
    `;
    const shortEl = document.getElementById('short-spoiler')!;
    shortEl.getBoundingClientRect = () =>
      ({ top: 0, bottom: 700, left: 0, right: 400, width: 400, height: 700 }) as DOMRect;
    const playerControl = vi.fn();
    const dispatchedShorts: VideoCardInput[] = [];
    const shortsScanner = new PreloadedShortsScanner(
      (batch) => dispatchedShorts.push(...batch),
      playerControl
    );
    try {
      shortsScanner.setLocalFastPathConfig([hideRule, hlRule], true);
      shortsScanner.start('hash-stage0-shorts', true);
      expect(shortEl.getAttribute('data-ytai-masked')).toBe('true');
      expect(playerControl).toHaveBeenCalledWith('pause');
      expect(dispatchedShorts.map((v) => v.videoId)).toEqual(['shortSpoil1']);
    } finally {
      shortsScanner.stop();
    }
  });

  it('masks Home & Sidebar Shorts shelf cards with shorts-card layout and matches real Shorts thumbnail height', () => {
    // 1. Verify CSS defaults `.ytai-mask-overlay--shorts-card .ytai-mask-thumb` to `--ytai-shorts-thumb-aspect, 2 / 3`
    const css = fs.readFileSync(path.resolve('src/content/renderers/styles.css'), 'utf8');
    expect(css).toMatch(
      /\.ytai-mask-overlay--shorts-card\s+\.ytai-mask-thumb\s*\{[^}]*aspect-ratio:\s*var\(--ytai-shorts-thumb-aspect,\s*2\s*\/\s*3\)/
    );

    // 2. Home Shorts shelf card (<ytd-rich-item-renderer> wrapping <ytm-shorts-lockup-view-model-v2>)
    //    must resolve to `shorts-card` (NOT `feed`, NO `.ytai-mask-avatar`) and capture 2:3 native thumb bounds.
    document.body.innerHTML = `
      <ytd-browse>
        <div id="feed-mount"></div>
        <ytd-rich-grid-renderer>
          <ytd-rich-shelf-renderer is-shorts>
            <ytd-rich-item-renderer id="home-short-item">
              <ytm-shorts-lockup-view-model-v2>
                <ytm-shorts-lockup-view-model>
                  <a href="/shorts/homeShrt001">
                    <div class="shortsLockupViewModelHostThumbnailParentContainer">
                      <img class="ytCoreImageHost" src="https://i.ytimg.com/vi/homeShrt001/oar2.jpg" />
                    </div>
                  </a>
                  <h3>
                    <a class="shortsLockupViewModelHostOutsideMetadataEndpoint" href="/shorts/homeShrt001">
                      <span class="yt-core-attributed-string">AI Cat Robot</span>
                    </a>
                  </h3>
                </ytm-shorts-lockup-view-model>
              </ytm-shorts-lockup-view-model-v2>
            </ytd-rich-item-renderer>
          </ytd-rich-shelf-renderer>
        </ytd-rich-grid-renderer>
      </ytd-browse>
    `;

    const homeShortEl = document.getElementById('home-short-item')!;
    const thumbContainer = homeShortEl.querySelector<HTMLElement>(
      '.shortsLockupViewModelHostThumbnailParentContainer'
    )!;
    thumbContainer.getBoundingClientRect = () =>
      ({ width: 182, height: 273, top: 60, left: 208, right: 390, bottom: 333 }) as DOMRect;

    const feedScanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: YT_SELECTORS.feedCards,
      scanRootResolver: findFeedScanRoot,
      mountResolver: () => document.getElementById('feed-mount'),
      onRequestEvaluate: () => {},
    });

    try {
      feedScanner.start('hash-home-short', true);
      feedScanner.applyEvaluationResult({
        videoId: 'homeShrt001',
        surface: 'feed',
        ruleSetHash: 'hash-home-short',
        topFilter: {
          ruleId: 'f-ai',
          ruleName: 'Ai',
          ruleType: 'filter',
          score: 0.98,
          modality: 'exact_text',
          matchSource: 'title',
          matchedExcerpt: 'ai',
        },
        topHighlighter: null,
        allMatches: [],
        inferenceMs: 1,
        fromCache: false,
      });

      const overlay = homeShortEl.querySelector<HTMLElement>('.ytai-mask-overlay')!;
      expect(overlay).not.toBeNull();
      expect(overlay.classList.contains('ytai-mask-overlay--shorts-card')).toBe(true);
      expect(overlay.classList.contains('ytai-mask-overlay--feed')).toBe(false);
      expect(overlay.querySelector('.ytai-mask-avatar')).toBeNull();
      expect(overlay.style.getPropertyValue('--ytai-shorts-thumb-aspect')).toBe('182 / 273');
    } finally {
      feedScanner.stop();
    }

    // 3. mountMaskOnCard sets 9:16 custom property when host measures 180x320, and omits it when unlaid-out (0x0)
    const box916 = document.createElement('div');
    box916.innerHTML = `<div class="shortsLockupViewModelHostThumbnailParentContainer"></div>`;
    box916.querySelector<HTMLElement>('.shortsLockupViewModelHostThumbnailParentContainer')!.getBoundingClientRect = () =>
      ({ width: 180, height: 320, top: 0, left: 0, right: 180, bottom: 320 }) as DOMRect;
    mountMaskOnCard(box916, {
      match: { ruleId: 'r1', ruleName: 'Ai', ruleType: 'filter', score: 0.98, modality: 'exact_text' },
      variant: 'shorts-card',
      onReveal: () => {},
    });
    expect(box916.querySelector<HTMLElement>('.ytai-mask-overlay')!.style.getPropertyValue('--ytai-shorts-thumb-aspect')).toBe('180 / 320');

    const boxZero = document.createElement('div');
    boxZero.innerHTML = `<div class="shortsLockupViewModelHostThumbnailParentContainer"></div>`;
    mountMaskOnCard(boxZero, {
      match: { ruleId: 'r1', ruleName: 'Ai', ruleType: 'filter', score: 0.98, modality: 'exact_text' },
      variant: 'shorts-card',
      onReveal: () => {},
    });
    expect(boxZero.querySelector<HTMLElement>('.ytai-mask-overlay')!.style.getPropertyValue('--ytai-shorts-thumb-aspect')).toBe('');

    // 4. Horizontal search-result <ytd-video-renderer> linking to /shorts/... outside a Shorts shelf keeps `search-row`
    window.history.pushState({}, '', '/results?search_query=ai');
    document.body.innerHTML = `
      <ytd-search>
        <div id="res-mount"></div>
        <ytd-section-list-renderer>
          <ytd-video-renderer id="search-row-short">
            <a id="video-title" href="/shorts/srchRowSh01">AI Robot Demo</a>
            <ytd-channel-name><a>@tech</a></ytd-channel-name>
          </ytd-video-renderer>
        </ytd-section-list-renderer>
      </ytd-search>
    `;
    const srScanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: YT_SELECTORS.feedCards,
      scanRootResolver: findFeedScanRoot,
      mountResolver: () => document.getElementById('res-mount'),
      onRequestEvaluate: () => {},
    });
    try {
      srScanner.start('hash-srch-row', true);
      srScanner.applyEvaluationResult({
        videoId: 'srchRowSh01',
        surface: 'feed',
        ruleSetHash: 'hash-srch-row',
        topFilter: {
          ruleId: 'f-ai',
          ruleName: 'Ai',
          ruleType: 'filter',
          score: 0.98,
          modality: 'exact_text',
          matchSource: 'title',
          matchedExcerpt: 'ai',
        },
        topHighlighter: null,
        allMatches: [],
        inferenceMs: 1,
        fromCache: false,
      });
      const srOverlay = document
        .getElementById('search-row-short')!
        .querySelector<HTMLElement>('.ytai-mask-overlay')!;
      expect(srOverlay.classList.contains('ytai-mask-overlay--search-row')).toBe(true);
    } finally {
      srScanner.stop();
      window.history.pushState({}, '', '/');
    }

    // 5. Sidebar Shorts shelf item gets `shorts-card`, while regular Sidebar compact item keeps `compact`
    document.body.innerHTML = `
      <div id="related">
        <div id="sb-mount"></div>
        <ytd-watch-next-secondary-results-renderer>
          <div id="items">
            <ytd-compact-video-renderer id="sb-regular">
              <a id="video-title" href="/watch?v=sbReg000001">AI News Recap</a>
              <ytd-channel-name><a>@news</a></ytd-channel-name>
            </ytd-compact-video-renderer>
            <ytd-reel-shelf-renderer>
              <ytm-shorts-lockup-view-model id="sb-short">
                <a href="/shorts/sbShort0001">
                  <span id="video-title">AI Quick Clip</span>
                </a>
              </ytm-shorts-lockup-view-model>
            </ytd-reel-shelf-renderer>
          </div>
        </ytd-watch-next-secondary-results-renderer>
      </div>
    `;
    const sbScanner = new CardSurfaceScanner({
      surface: 'sidebar',
      cardSelector: YT_SELECTORS.sidebarCards,
      scanRootResolver: findSidebarScanRoot,
      mountResolver: () => document.getElementById('sb-mount'),
      onRequestEvaluate: () => {},
    });
    try {
      sbScanner.start('hash-sb-shorts', true);
      for (const vid of ['sbReg000001', 'sbShort0001']) {
        sbScanner.applyEvaluationResult({
          videoId: vid,
          surface: 'sidebar',
          ruleSetHash: 'hash-sb-shorts',
          topFilter: {
            ruleId: 'f-ai',
            ruleName: 'Ai',
            ruleType: 'filter',
            score: 0.98,
            modality: 'exact_text',
            matchSource: 'title',
            matchedExcerpt: 'ai',
          },
          topHighlighter: null,
          allMatches: [],
          inferenceMs: 1,
          fromCache: false,
        });
      }
      expect(
        document.getElementById('sb-regular')!.querySelector('.ytai-mask-overlay')!.classList.contains('ytai-mask-overlay--compact')
      ).toBe(true);
      expect(
        document.getElementById('sb-short')!.querySelector('.ytai-mask-overlay')!.classList.contains('ytai-mask-overlay--shorts-card')
      ).toBe(true);
    } finally {
      sbScanner.stop();
    }
  });

  it('masks sponsored video cards across Feed, Search results, and Watch Up Next sidebar under Hide Sponsored Videos with zero false positives and clean recycling', () => {
    // 1. Feed (Home / Subs / Explore): populated ad slot + empty ad slot + non-video banner + organic card with "Sponsored" in title
    window.history.replaceState({}, '', '/');
    document.body.innerHTML = `
      <div id="feed-mount"></div>
      <ytd-browse role="main">
        <ytd-rich-grid-renderer>
          <div id="contents">
            <ytd-rich-item-renderer id="feed-ad-item">
              <ytd-ad-slot-renderer>
                <ytd-in-feed-ad-layout-renderer>
                  <a href="/watch?v=spFeed00001"><span id="video-title">Cloud Suite Pro</span></a>
                  <ad-badge-view-model><span>Sponsored</span></ad-badge-view-model>
                  <feed-ad-metadata-view-model><span>Acme Cloud</span></feed-ad-metadata-view-model>
                </ytd-in-feed-ad-layout-renderer>
              </ytd-ad-slot-renderer>
            </ytd-rich-item-renderer>
            <ytd-rich-item-renderer id="feed-empty-ad-slot">
              <ytd-ad-slot-renderer></ytd-ad-slot-renderer>
            </ytd-rich-item-renderer>
            <ytd-banner-promo-renderer id="feed-banner-promo">
              <span>YouTube Premium Promo</span>
            </ytd-banner-promo-renderer>
            <ytd-rich-item-renderer id="feed-organic-title-sponsored">
              <a id="video-title-link" href="/watch?v=orgFeed0001" title="Why Sponsored Videos Fail">
                Why Sponsored Videos Fail
              </a>
              <ytd-channel-name><a href="/@TechReview">TechReview</a></ytd-channel-name>
            </ytd-rich-item-renderer>
          </div>
        </ytd-rich-grid-renderer>
      </ytd-browse>
    `;

    const feedRequested: VideoCardInput[] = [];
    const blockedEvents: Array<{
      videoId: string;
      title: string;
      channelName: string;
      surface: 'feed' | 'sidebar';
      reason?: string;
    }> = [];

    const feedScanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: YT_SELECTORS.feedCards,
      sponsoredCardSelector: YT_SELECTORS.feedSponsoredCards,
      scanRootResolver: findFeedScanRoot,
      mountResolver: () => document.getElementById('feed-mount'),
      onRequestEvaluate: (batch) => feedRequested.push(...batch),
      onSponsoredCardBlocked: (info) => blockedEvents.push(info),
    });

    try {
      // Off by default: sponsored card is NOT masked
      feedScanner.start('hash-sp', true, false);
      const feedAdItem = document.getElementById('feed-ad-item')!;
      const emptyAdSlot = document.getElementById('feed-empty-ad-slot')!;
      const bannerPromo = document.getElementById('feed-banner-promo')!;
      const organicItem = document.getElementById('feed-organic-title-sponsored')!;

      expect(feedAdItem.getAttribute('data-ytai-masked')).toBeNull();
      expect(blockedEvents).toHaveLength(0);
      expect(feedRequested.map((v) => v.videoId)).toEqual(['orgFeed0001']);

      // Toggle ON live: populated ad slot masked immediately; empty ad slot, banner promo & organic title untouched
      feedScanner.onRulesOrSettingsUpdated('hash-sp', true, true);
      expect(feedAdItem.getAttribute('data-ytai-masked')).toBe('true');
      expect(emptyAdSlot.getAttribute('data-ytai-masked')).toBeNull();
      expect(bannerPromo.getAttribute('data-ytai-masked')).toBeNull();
      expect(organicItem.getAttribute('data-ytai-masked')).toBeNull();
      expect(isSponsoredVideoCardElement(emptyAdSlot)).toBe(false);
      expect(isSponsoredVideoCardElement(bannerPromo)).toBe(false);
      expect(isSponsoredVideoCardElement(organicItem)).toBe(false);
      expect(detectSponsoredVideoCard(feedAdItem)).toBe('ad_renderer');
      expect(extractSponsoredCardMeta(feedAdItem)).toEqual({
        videoId: 'spFeed00001',
        title: 'Cloud Suite Pro',
        channelName: 'Acme Cloud',
      });

      const feedOverlay = feedAdItem.querySelector<HTMLElement>('[data-ytai-role="mask-overlay"]')!;
      expect(feedOverlay.classList.contains('ytai-mask-overlay--feed')).toBe(true);
      expect(feedOverlay.textContent).toContain('Ad Hidden');
      expect(feedOverlay.textContent).toContain('Hide Sponsored Videos');
      expect(feedOverlay.textContent).toContain('Acme Cloud');
      expect(blockedEvents).toHaveLength(1);
      expect(blockedEvents[0]).toMatchObject({
        videoId: 'spFeed00001',
        surface: 'feed',
        title: 'Cloud Suite Pro',
        channelName: 'Acme Cloud',
      });
      expect(feedScanner.getLivePageCounts().blockedIds.has('spFeed00001')).toBe(true);

      // Reveal anyway -> removes mask, adds revealed state & re-hide chip; clicking Hide re-masks it
      feedOverlay.querySelector<HTMLButtonElement>('button')!.click();
      expect(feedAdItem.getAttribute('data-ytai-masked')).toBeNull();
      expect(feedAdItem.getAttribute('data-ytai-revealed-blocked')).toBe('true');
      const rehideBtn = feedAdItem.querySelector<HTMLButtonElement>('[data-ytai-role="rehide-chip"]')!;
      expect(rehideBtn).toBeTruthy();
      rehideBtn.click();
      expect(feedAdItem.getAttribute('data-ytai-masked')).toBe('true');

      // DOM slot recycled into an organic video -> mask stripped cleanly!
      feedAdItem.innerHTML = `
        <a id="video-title-link" href="/watch?v=orgRecycl01" title="Fresh Organic Video">Fresh Organic Video</a>
        <ytd-channel-name><a href="/@Creator">Creator</a></ytd-channel-name>
      `;
      feedScanner.scanNow();
      expect(feedAdItem.getAttribute('data-ytai-masked')).toBeNull();
      expect(feedAdItem.querySelector('[data-ytai-role="mask-overlay"]')).toBeNull();

      // Toggle OFF clears any remaining sponsored masks
      feedAdItem.innerHTML = `
        <ytd-ad-slot-renderer>
          <ytd-in-feed-ad-layout-renderer>
            <a href="/watch?v=spFeed00002"><span id="video-title">Second Ad</span></a>
            <ad-badge-view-model><span>Sponsored</span></ad-badge-view-model>
          </ytd-in-feed-ad-layout-renderer>
        </ytd-ad-slot-renderer>
      `;
      feedScanner.scanNow();
      expect(feedAdItem.getAttribute('data-ytai-masked')).toBe('true');
      feedScanner.onRulesOrSettingsUpdated('hash-sp', true, false);
      expect(feedAdItem.getAttribute('data-ytai-masked')).toBeNull();
    } finally {
      feedScanner.stop();
    }

    // 2. Search results (/results): ytd-promoted-video-renderer uses search-row mask variant
    window.history.replaceState({}, '', '/results?search_query=cloud');
    document.body.innerHTML = `
      <div id="search-mount"></div>
      <ytd-search role="main">
        <ytd-section-list-renderer>
          <div id="contents">
            <ytd-ad-slot-renderer id="search-ad-slot">
              <ytd-promoted-video-renderer>
                <a id="video-title" href="/watch?v=spSearch001">Search Sponsor Deal</a>
                <span class="badge">Sponsored</span>
                <div id="byline-container"><span>SearchBrand</span></div>
              </ytd-promoted-video-renderer>
            </ytd-ad-slot-renderer>
            <ytd-video-renderer id="search-organic">
              <a id="video-title" href="/watch?v=orgSearch01">Organic Search Result</a>
              <ytd-channel-name><a href="/@Org">OrgChannel</a></ytd-channel-name>
            </ytd-video-renderer>
          </div>
        </ytd-section-list-renderer>
      </ytd-search>
    `;
    const searchScanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: YT_SELECTORS.feedCards,
      sponsoredCardSelector: YT_SELECTORS.feedSponsoredCards,
      scanRootResolver: findFeedScanRoot,
      mountResolver: () => document.getElementById('search-mount'),
      onRequestEvaluate: () => {},
      onSponsoredCardBlocked: (info) => blockedEvents.push(info),
    });
    try {
      searchScanner.start('hash-search-sp', true, true);
      const searchAd = document.getElementById('search-ad-slot')!;
      const searchOrg = document.getElementById('search-organic')!;
      expect(searchAd.getAttribute('data-ytai-masked')).toBe('true');
      expect(
        searchAd.querySelector('.ytai-mask-overlay')!.classList.contains('ytai-mask-overlay--search-row')
      ).toBe(true);
      expect(searchOrg.getAttribute('data-ytai-masked')).toBeNull();
      expect(blockedEvents.some((e) => e.surface === 'feed' && e.videoId === 'spSearch001')).toBe(true);
    } finally {
      searchScanner.stop();
    }

    // 3. Watch Up Next sidebar (/watch): compact promoted renderer & yt-lockup-view-model with ad-badge-view-model use compact variant
    window.history.replaceState({}, '', '/watch?v=mainWatch01');
    document.body.innerHTML = `
      <div id="sb-mount"></div>
      <div id="related">
        <ytd-watch-next-secondary-results-renderer>
          <div id="items">
            <ytd-compact-promoted-video-renderer id="sb-ad-legacy">
              <a id="video-title" href="/watch?v=spSide00001">Sidebar Promo</a>
              <span aria-label="Sponsored">Sponsored</span>
              <div id="byline-container"><span>SideBrand</span></div>
            </ytd-compact-promoted-video-renderer>
            <yt-lockup-view-model id="sb-ad-lockup">
              <a class="yt-lockup-metadata-view-model__title" href="https://www.googleadservices.com/pagead/aclk?adurl=https://example.com">
                Lockup Sponsored Offer
              </a>
              <ad-badge-view-model><span>Sponsored</span></ad-badge-view-model>
            </yt-lockup-view-model>
            <ytd-compact-video-renderer id="sb-organic">
              <a id="video-title" href="/watch?v=orgSide0001">Organic Up Next Video</a>
              <ytd-channel-name><a href="/@NextCreator">NextCreator</a></ytd-channel-name>
            </ytd-compact-video-renderer>
          </div>
        </ytd-watch-next-secondary-results-renderer>
      </div>
    `;
    const sbScanner = new CardSurfaceScanner({
      surface: 'sidebar',
      cardSelector: YT_SELECTORS.sidebarCards,
      sponsoredCardSelector: YT_SELECTORS.sidebarSponsoredCards,
      scanRootResolver: findSidebarScanRoot,
      mountResolver: () => document.getElementById('sb-mount'),
      onRequestEvaluate: () => {},
      onSponsoredCardBlocked: (info) => blockedEvents.push(info),
    });
    try {
      sbScanner.start('hash-sb-sp', true, true);
      const sbLegacy = document.getElementById('sb-ad-legacy')!;
      const sbLockup = document.getElementById('sb-ad-lockup')!;
      const sbOrganic = document.getElementById('sb-organic')!;
      expect(sbLegacy.getAttribute('data-ytai-masked')).toBe('true');
      expect(
        sbLegacy.querySelector('.ytai-mask-overlay')!.classList.contains('ytai-mask-overlay--compact')
      ).toBe(true);
      expect(sbLockup.getAttribute('data-ytai-masked')).toBe('true');
      expect(
        sbLockup.querySelector('.ytai-mask-overlay')!.classList.contains('ytai-mask-overlay--compact')
      ).toBe(true);
      expect(sbOrganic.getAttribute('data-ytai-masked')).toBeNull();
      expect(blockedEvents.some((e) => e.surface === 'sidebar' && e.videoId === 'spSide00001')).toBe(
        true
      );
      expect(
        blockedEvents.some((e) => e.surface === 'sidebar' && e.videoId.startsWith('ytai-ad-'))
      ).toBe(true);
    } finally {
      sbScanner.stop();
    }
  });

  it('masks Feed/Search sponsored cards at 0ms while masterEnabled is false during modelLoading without dispatching organic cards', () => {
    window.history.replaceState({}, '', '/results?search_query=vpn');
    document.body.innerHTML = `
      <ytd-search>
        <div id="mount"></div>
        <ytd-section-list-renderer>
          <div id="contents">
            <ytd-ad-slot-renderer id="modern-ad-slot">
              <video-display-full-layout-view-model>
                <a href="/watch?v=spLoad00001">Sponsored Cloud Offer</a>
                <ytw-feed-ad-metadata-view-model>
                  <span class="yt-core-attributed-string">Sponsored</span>
                  <span>CloudBrand</span>
                </ytw-feed-ad-metadata-view-model>
              </video-display-full-layout-view-model>
            </ytd-ad-slot-renderer>
            <ytd-promoted-sparkles-text-search-renderer id="sparkles-ad">
              <a id="video-title" href="https://www.googleadservices.com/pagead/aclk?adurl=https://example.com">Sparkles Search Ad</a>
              <span class="badge-style-type-ad">Sponsored</span>
            </ytd-promoted-sparkles-text-search-renderer>
            <ytd-ad-slot-renderer id="empty-wrapper-slot">
              <div id="rendering-content"></div>
            </ytd-ad-slot-renderer>
            <ytd-video-renderer id="organic-search-card">
              <a id="video-title" href="/watch?v=orgLoad0001" title="Sponsored vs Ad Documentary">Sponsored vs Ad Documentary</a>
              <ytd-channel-name><a href="/@Ad">Ad</a></ytd-channel-name>
            </ytd-video-renderer>
          </div>
        </ytd-section-list-renderer>
      </ytd-search>
    `;

    const evalBatches: VideoCardInput[][] = [];
    const blockedEvents: Array<{ videoId: string; surface: string }> = [];
    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: YT_SELECTORS.feedCards,
      sponsoredCardSelector: YT_SELECTORS.feedSponsoredCards,
      scanRootResolver: findFeedScanRoot,
      mountResolver: () => document.getElementById('mount'),
      onRequestEvaluate: (videos) => evalBatches.push(videos),
      onSponsoredCardBlocked: (info) => blockedEvents.push(info),
    });

    try {
      scanner.start('hash-loading', false, true);
      expect(document.getElementById('modern-ad-slot')!.getAttribute('data-ytai-masked')).toBe('true');
      expect(document.getElementById('sparkles-ad')!.getAttribute('data-ytai-masked')).toBe('true');
      expect(
        document
          .getElementById('sparkles-ad')!
          .querySelector('.ytai-mask-overlay')!
          .classList.contains('ytai-mask-overlay--search-row')
      ).toBe(true);
      expect(document.getElementById('empty-wrapper-slot')!.getAttribute('data-ytai-masked')).toBeNull();
      expect(document.getElementById('organic-search-card')!.getAttribute('data-ytai-masked')).toBeNull();
      expect(evalBatches).toHaveLength(0);
      expect(blockedEvents).toHaveLength(2);
      expect(scanner.getLivePageCounts().blockedIds.size).toBe(2);

      // Turning Hide Sponsored Videos off clears masks cleanly even while masterEnabled remains false
      scanner.onRulesOrSettingsUpdated('hash-loading', false, false);
      expect(document.getElementById('modern-ad-slot')!.getAttribute('data-ytai-masked')).toBeNull();
      expect(document.getElementById('sparkles-ad')!.getAttribute('data-ytai-masked')).toBeNull();
      expect(scanner.getLivePageCounts().blockedIds.size).toBe(0);
    } finally {
      scanner.stop();
      window.history.replaceState({}, '', '/');
    }
  });

  it('masks and pauses Sponsored Shorts at 0ms while masterEnabled is false during modelLoading without dispatching organic Shorts', () => {
    window.history.replaceState({}, '', '/shorts/spShort0001');
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <ytd-reel-video-renderer id="sponsored-reel" is-active>
          <yt-ad-badge-view-model><span>Sponsored</span></yt-ad-badge-view-model>
          <h2 class="title">Instant Sponsored Short</h2>
          <video></video>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="organic-reel">
          <h2 class="title">Sponsored Documentary Short</h2>
          <ytd-channel-name><a href="/@Creator">Creator</a></ytd-channel-name>
          <a href="/shorts/orgShort001">orgShort001</a>
        </ytd-reel-video-renderer>
      </ytd-shorts>
    `;
    const videoEl = document.querySelector('#sponsored-reel video') as HTMLVideoElement;
    let pausedCalls = 0;
    Object.defineProperty(videoEl, 'paused', { value: false, configurable: true });
    videoEl.pause = () => {
      pausedCalls++;
    };

    const evalBatches: VideoCardInput[][] = [];
    const adEvents: Array<{ videoId: string }> = [];
    const scanner = new PreloadedShortsScanner(
      (videos) => evalBatches.push(videos),
      undefined,
      (info) => adEvents.push(info)
    );

    try {
      scanner.start('hash-shorts-loading', false, true);
      expect(document.getElementById('sponsored-reel')!.getAttribute('data-ytai-masked')).toBe('true');
      expect(document.getElementById('organic-reel')!.getAttribute('data-ytai-masked')).toBeNull();
      expect(pausedCalls).toBeGreaterThan(0);
      expect(evalBatches).toHaveLength(0);
      expect(adEvents).toHaveLength(1);
      expect(scanner.getLivePageCounts().blockedIds.size).toBe(1);

      scanner.onRulesOrSettingsUpdated('hash-shorts-loading', false, false);
      expect(document.getElementById('sponsored-reel')!.getAttribute('data-ytai-masked')).toBeNull();
      expect(scanner.getLivePageCounts().blockedIds.size).toBe(0);
    } finally {
      scanner.stop();
      window.history.replaceState({}, '', '/');
    }
  });

  it('detects #player-ads companion cards on /watch and modern view-model Sponsored badges while guarding organic cards', () => {
    window.history.replaceState({}, '', '/watch?v=watchMain01');
    document.body.innerHTML = `
      <ytd-watch-flexy>
        <div id="secondary">
          <div id="secondary-inner">
            <div id="player-ads">
              <ytd-companion-slot-renderer id="watch-companion-ad">
                <a id="video-title" href="https://www.googleadservices.com/pagead/aclk?adurl=https://example.com">Companion Offer</a>
                <yt-badge-view-model><span>Sponsored</span></yt-badge-view-model>
              </ytd-companion-slot-renderer>
            </div>
            <div id="sb-mount"></div>
            <div id="related">
              <ytd-watch-next-secondary-results-renderer>
                <div id="items">
                  <yt-lockup-view-model id="upnext-ad-lockup">
                    <a id="video-title" href="/watch?v=spSideLock1">Up Next Sponsored Card</a>
                    <span class="yt-core-attributed-string">Sponsored · advertiser.example</span>
                  </yt-lockup-view-model>
                  <ytd-compact-video-renderer id="upnext-organic">
                    <a id="video-title" href="/watch?v=orgSide0002">Ad Tech Talk</a>
                    <ytd-channel-name><a href="/@Ad">Ad</a></ytd-channel-name>
                  </ytd-compact-video-renderer>
                </div>
              </ytd-watch-next-secondary-results-renderer>
            </div>
          </div>
        </div>
      </ytd-watch-flexy>
    `;

    expect(detectSponsoredVideoCard(document.getElementById('watch-companion-ad'))).toBe('ad_renderer');
    expect(detectSponsoredVideoCard(document.getElementById('upnext-ad-lockup'))).toBe('ad_badge_text');
    expect(detectSponsoredVideoCard(document.getElementById('upnext-organic'))).toBeNull();

    const evalBatches: VideoCardInput[][] = [];
    const sbScanner = new CardSurfaceScanner({
      surface: 'sidebar',
      cardSelector: YT_SELECTORS.sidebarCards,
      sponsoredCardSelector: YT_SELECTORS.sidebarSponsoredCards,
      scanRootResolver: findSidebarScanRoot,
      sponsoredScanRootResolver: findSidebarSponsoredScanRoot,
      mountResolver: () => document.getElementById('sb-mount'),
      onRequestEvaluate: (videos) => evalBatches.push(videos),
    });

    try {
      sbScanner.start('hash-watch-player-ads', true, true);
      expect(document.getElementById('watch-companion-ad')!.getAttribute('data-ytai-masked')).toBe('true');
      expect(document.getElementById('upnext-ad-lockup')!.getAttribute('data-ytai-masked')).toBe('true');
      expect(document.getElementById('upnext-organic')!.getAttribute('data-ytai-masked')).toBeNull();
      expect(evalBatches.flat().map((v) => v.videoId)).toEqual(['orgSide0002']);
    } finally {
      sbScanner.stop();
      window.history.replaceState({}, '', '/');
    }
  });

  it('cleans up duplicate-videoId sponsored cards, nested ad-slot takeovers, and stale Reveal clicks when Hide Sponsored Videos toggles off', () => {
    window.history.replaceState({}, '', '/');
    document.body.innerHTML = `
      <ytd-browse role="main">
        <ytd-rich-grid-renderer>
          <div id="mount"></div>
          <div id="contents">
            <ytd-rich-item-renderer id="dup-sp-1">
              <ytd-ad-slot-renderer>
                <ytd-in-feed-ad-layout-renderer>
                  <a id="video-title" href="/watch?v=dupAd000001">Duplicate Promo 1</a>
                  <ad-badge-view-model><span>Sponsored</span></ad-badge-view-model>
                </ytd-in-feed-ad-layout-renderer>
              </ytd-ad-slot-renderer>
            </ytd-rich-item-renderer>
            <ytd-rich-item-renderer id="dup-sp-2">
              <ytd-ad-slot-renderer>
                <ytd-in-feed-ad-layout-renderer>
                  <a id="video-title" href="/watch?v=dupAd000001">Duplicate Promo 2</a>
                  <ad-badge-view-model><span>Sponsored</span></ad-badge-view-model>
                </ytd-in-feed-ad-layout-renderer>
              </ytd-ad-slot-renderer>
            </ytd-rich-item-renderer>
            <div id="nested-host">
              <ytd-ad-slot-renderer id="inner-ad-slot">
                <ytd-in-feed-ad-layout-renderer>
                  <a id="video-title" href="/watch?v=nestAd00001">Nested Ad</a>
                  <ad-badge-view-model><span>Sponsored</span></ad-badge-view-model>
                </ytd-in-feed-ad-layout-renderer>
              </ytd-ad-slot-renderer>
            </div>
          </div>
        </ytd-rich-grid-renderer>
      </ytd-browse>
    `;

    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: YT_SELECTORS.feedCards,
      sponsoredCardSelector: YT_SELECTORS.feedSponsoredCards,
      scanRootResolver: findFeedScanRoot,
      mountResolver: () => document.getElementById('mount'),
      onRequestEvaluate: () => {},
    });

    try {
      scanner.start('hash-orphan-fix', true, true);
      const dup1 = document.getElementById('dup-sp-1')!;
      const dup2 = document.getElementById('dup-sp-2')!;
      const innerSlot = document.getElementById('inner-ad-slot')!;
      expect(dup1.getAttribute('data-ytai-masked')).toBe('true');
      expect(dup2.getAttribute('data-ytai-masked')).toBe('true');
      expect(innerSlot.getAttribute('data-ytai-masked')).toBe('true');

      // 1. Clicking Reveal on one duplicate card reveals cleanly without losing the other, then toggle off cleans all
      (dup1.querySelector('[data-ytai-role="mask-overlay"] button') as HTMLButtonElement).click();
      expect(dup1.getAttribute('data-ytai-masked')).toBeNull();
      expect(dup1.getAttribute('data-ytai-revealed-blocked')).toBe('true');
      expect(dup1.getAttribute('data-ytai-sponsored-mask')).toBe('true');

      // 2. Simulate YouTube wrapping the inner <ytd-ad-slot-renderer> inside an outer <ytd-rich-item-renderer>
      const outerWrapper = document.createElement('ytd-rich-item-renderer');
      outerWrapper.id = 'outer-wrapper';
      document.getElementById('nested-host')!.appendChild(outerWrapper);
      outerWrapper.appendChild(innerSlot);
      scanner.scanNow();
      expect(innerSlot.getAttribute('data-ytai-masked')).toBeNull();
      expect(innerSlot.querySelector('[data-ytai-role="mask-overlay"]')).toBeNull();
      expect(outerWrapper.getAttribute('data-ytai-masked')).toBe('true');

      // 3. Toggle Hide Sponsored Videos OFF -> ALL sponsored masks and revealed frames/chips vanish (even duplicate & wrapped ones)
      scanner.onRulesOrSettingsUpdated('hash-orphan-fix', true, false);
      expect(dup1.getAttribute('data-ytai-masked')).toBeNull();
      expect(dup1.getAttribute('data-ytai-revealed-blocked')).toBeNull();
      expect(dup1.querySelector('[data-ytai-role="rehide-chip"]')).toBeNull();
      expect(dup2.getAttribute('data-ytai-masked')).toBeNull();
      expect(dup2.querySelector('[data-ytai-role="mask-overlay"]')).toBeNull();
      expect(innerSlot.getAttribute('data-ytai-masked')).toBeNull();
      expect(outerWrapper.getAttribute('data-ytai-masked')).toBeNull();
      expect(document.querySelectorAll('[data-ytai-sponsored-mask]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-ytai-masked="true"]')).toHaveLength(0);

      // 4. Stale Reveal button handler invoked AFTER rule is already OFF still unmasks without mounting a re-hide chip
      scanner.onRulesOrSettingsUpdated('hash-orphan-fix', true, true);
      expect(dup2.getAttribute('data-ytai-masked')).toBe('true');
      const revealBtnBeforeOff = dup2.querySelector('[data-ytai-role="mask-overlay"] button') as HTMLButtonElement;
      scanner.onRulesOrSettingsUpdated('hash-orphan-fix', true, false);
      // Even if a stale overlay remained attached externally, clicking its Reveal handler unmasks cleanly and mounts no re-hide chip
      dup2.setAttribute('data-ytai-masked', 'true');
      revealBtnBeforeOff.click();
      expect(dup2.getAttribute('data-ytai-masked')).toBeNull();
      expect(dup2.getAttribute('data-ytai-revealed-blocked')).toBeNull();
      expect(dup2.querySelector('[data-ytai-role="rehide-chip"]')).toBeNull();
    } finally {
      scanner.stop();
      window.history.replaceState({}, '', '/');
    }
  });

  it('removes all sponsored Shorts masks (including duplicate IDs) and resumes playback when Hide Sponsored Videos toggles off', () => {
    window.history.replaceState({}, '', '/shorts/dupShortAd1');
    document.body.innerHTML = `
      <ytd-shorts id="shorts-container">
        <ytd-reel-video-renderer id="ad-reel-1" is-active>
          <yt-ad-badge-view-model><span>Sponsored</span></yt-ad-badge-view-model>
          <h2 class="title">Sponsored Short A</h2>
          <a href="/shorts/dupShortAd1">dupShortAd1</a>
          <video></video>
        </ytd-reel-video-renderer>
        <ytd-reel-video-renderer id="ad-reel-2">
          <yt-ad-badge-view-model><span>Sponsored</span></yt-ad-badge-view-model>
          <h2 class="title">Sponsored Short B</h2>
          <a href="/shorts/dupShortAd1">dupShortAd1</a>
        </ytd-reel-video-renderer>
      </ytd-shorts>
    `;
    const videoEl = document.querySelector('#ad-reel-1 video') as HTMLVideoElement;
    let playCalls = 0;
    Object.defineProperty(videoEl, 'paused', { value: false, configurable: true });
    videoEl.pause = () => {
      Object.defineProperty(videoEl, 'paused', { value: true, configurable: true });
    };
    videoEl.play = () => {
      playCalls++;
      return Promise.resolve();
    };

    const scanner = new PreloadedShortsScanner(() => {});
    try {
      scanner.start('hash-shorts-off', true, true);
      expect(document.getElementById('ad-reel-1')!.getAttribute('data-ytai-masked')).toBe('true');

      // Re-scan if second reel also gets masked directly, then toggle Hide Sponsored Videos OFF
      scanner.onRulesOrSettingsUpdated('hash-shorts-off', true, false);
      expect(document.getElementById('ad-reel-1')!.getAttribute('data-ytai-masked')).toBeNull();
      expect(document.getElementById('ad-reel-2')!.getAttribute('data-ytai-masked')).toBeNull();
      expect(document.querySelectorAll('[data-ytai-sponsored-mask]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-ytai-masked="true"]')).toHaveLength(0);
      expect(playCalls).toBeGreaterThan(0);
    } finally {
      scanner.stop();
      window.history.replaceState({}, '', '/');
    }
  });
});
