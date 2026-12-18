import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { PreloadedShortsScanner } from '../../src/content/scanners/shorts-scanner';
import { advanceOneShortInFeed, ShortsFeedNavigator } from '../../src/content/shorts-navigator';
import { isShortsAdElement } from '../../src/content/selectors';
import { type VideoCardInput } from '../../src/shared/types';

describe('Shorts Highlight Queue & Timeline Navigation', () => {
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
});
