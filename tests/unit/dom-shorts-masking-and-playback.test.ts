import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { PreloadedShortsScanner } from '../../src/content/scanners/shorts-scanner';
import { extractPreloadedShortVideoId, extractReelOwnVideoId } from '../../src/content/selectors';
import { type VideoCardInput, type VideoEvaluationResult } from '../../src/shared/types';

describe('Preloaded Shorts Scanner — Masking & Playback Lock', () => {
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
});
