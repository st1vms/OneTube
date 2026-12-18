import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { CardSurfaceScanner } from '../../src/content/scanners/feed-scanner';
import { WatchPageMonitor } from '../../src/content/scanners/watch-monitor';
import {
  classifyYouTubeRoute,
  extractCardInput,
  findFeedScanRoot,
  findFeedShelfMountPoint,
  findSidebarScanRoot,
  isSearchResultsPage,
  YT_SELECTORS,
} from '../../src/content/selectors';
import { DEFAULT_SETTINGS, type VideoCardInput } from '../../src/shared/types';

describe('Feed Navigation, Back/Forward Caching & Metadata Hydration', () => {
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
});
