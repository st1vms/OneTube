import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { HighlightShelfController } from '../../src/content/renderers/highlight-shelf';
import { applyRevealedBlockedState, createMaskOverlayElement } from '../../src/content/renderers/mask-overlay';
import { WatchOverlayController } from '../../src/content/renderers/watch-overlay';
import { CardSurfaceScanner } from '../../src/content/scanners/feed-scanner';
import { PreloadedShortsScanner } from '../../src/content/scanners/shorts-scanner';
import { extractCardInput } from '../../src/content/selectors';
import { type VideoCardInput } from '../../src/shared/types';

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

describe('Revealed-Blocked Re-Hide Chips & Trusted-Types SVG Icons', () => {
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
});
