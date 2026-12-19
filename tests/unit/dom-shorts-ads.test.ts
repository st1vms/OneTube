import fs from 'node:fs';
import path from 'node:path';
import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { PreloadedShortsScanner } from '../../src/content/scanners/shorts-scanner';
import {
  detectShortsAdReason,
  extractShortsAdMeta,
  hasVisibleOrganicShortsChannel,
  isShortsAdElement,
} from '../../src/content/selectors';
import { type VideoCardInput } from '../../src/shared/types';

describe('Preloaded Shorts Scanner — Shorts Ad Detection & Toggling', () => {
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
      const stylesDir = path.resolve('src/content/renderers/styles');
      const cssOrder = JSON.parse(fs.readFileSync(path.join(stylesDir, 'order.json'), 'utf8')) as string[];
      const cssText = cssOrder.map((f) => fs.readFileSync(path.join(stylesDir, f), 'utf8')).join('');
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
    expect(adOverlay.textContent).toContain('Blocked by rule: Hide Sponsored Videos/Shorts');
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
