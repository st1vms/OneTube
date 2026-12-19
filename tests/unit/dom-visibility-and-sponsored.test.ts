import fs from 'node:fs';
import path from 'node:path';
import {
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { mountMaskOnCard } from '../../src/content/renderers/mask-overlay';
import { CardSurfaceScanner } from '../../src/content/scanners/feed-scanner';
import { PreloadedShortsScanner } from '../../src/content/scanners/shorts-scanner';
import {
  detectSponsoredVideoCard,
  extractSponsoredCardMeta,
  findFeedScanRoot,
  findSidebarScanRoot,
  findSidebarSponsoredScanRoot,
  isSponsoredVideoCardElement,
  YT_SELECTORS,
} from '../../src/content/selectors';
import { createNewRule } from '../../src/shared/storage';
import { type VideoCardInput } from '../../src/shared/types';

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
    const stylesDir = path.resolve('src/content/renderers/styles');
    const cssOrder = JSON.parse(fs.readFileSync(path.join(stylesDir, 'order.json'), 'utf8')) as string[];
    const css = cssOrder.map((f) => fs.readFileSync(path.join(stylesDir, f), 'utf8')).join('');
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
      expect(feedOverlay.textContent).toContain('Hide Sponsored Videos/Shorts');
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
