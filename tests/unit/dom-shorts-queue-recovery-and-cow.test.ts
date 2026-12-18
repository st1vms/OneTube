import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { PreloadedShortsScanner } from '../../src/content/scanners/shorts-scanner';
import { getOrderedShortsReels, ShortsFeedNavigator } from '../../src/content/shorts-navigator';
import { extractCardInput, extractPreloadedShortInput } from '../../src/content/selectors';
import { type VideoCardInput, type VideoEvaluationResult } from '../../src/shared/types';

describe('Shorts Queue Recovery, Recycling & COW DOM Support', () => {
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
});
