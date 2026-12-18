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
  classifyYouTubeRoute,
  extractCardInput,
  extractVideoIdFromUrl,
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

describe('Feed Card Masking, Multi-Filter Support & Off-Screen Toasts', () => {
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
});
