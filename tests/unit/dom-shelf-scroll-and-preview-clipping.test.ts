import fs from 'node:fs';
import path from 'node:path';
import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { CardSurfaceScanner } from '../../src/content/scanners/feed-scanner';
import {
  findFeedScanRoot,
  findFeedShelfMountPoint,
  findSidebarScanRoot,
  findSidebarShelfMountTarget,
  isSearchResultsPage,
  YT_SELECTORS,
} from '../../src/content/selectors';
import { type VideoEvaluationResult } from '../../src/shared/types';

describe('Highlighted Shelf Scroll, Continuation Guard & Preview Clipping', () => {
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
    const stylesDir = path.resolve('src/content/renderers/styles');
    const cssOrder = JSON.parse(fs.readFileSync(path.join(stylesDir, 'order.json'), 'utf8')) as string[];
    const stylesCss = cssOrder.map((f) => fs.readFileSync(path.join(stylesDir, f), 'utf8')).join('');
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
