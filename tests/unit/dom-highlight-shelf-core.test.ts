import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { HighlightShelfController } from '../../src/content/renderers/highlight-shelf';
import { CardSurfaceScanner } from '../../src/content/scanners/feed-scanner';
import {
  findFeedScanRoot,
  findFeedShelfMountPoint,
  isSearchResultsPage,
  YT_SELECTORS,
} from '../../src/content/selectors';
import { type VideoCardInput, type VideoEvaluationResult } from '../../src/shared/types';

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
