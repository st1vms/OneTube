import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  findNativeMenuButtonInCard,
  notifyYouTubeFeedbackRequest,
  openNativeCardMenuForElements,
  watchNativeMenuDismissal,
} from '../../src/content/native-menu-anchor';
import { HighlightShelfController } from '../../src/content/renderers/highlight-shelf';
import { CardSurfaceScanner } from '../../src/content/scanners/feed-scanner';
import {
  extractCardInput,
  findFeedScanRoot,
  findFeedShelfMountPoint,
  findNativeCardMenuButton,
  isSearchResultsPage,
  YT_SELECTORS,
} from '../../src/content/selectors';
import { extractCardInteractionMetaFromYouTubeData } from '../../src/shared/description-utils';
import { type VideoCardInput, type VideoEvaluationResult } from '../../src/shared/types';

describe('Highlighted Shelf Native Menus, Disposal & Card Relocation', () => {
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

  it('supports interactive Highlighted Shelf cards: full title tooltips, clickable channel links, native three-dot menus, and tiered hover previews with Volume/CC on Feed/Search and lightweight previews on Watch Sidebar', () => {
    vi.useFakeTimers();
    try {
      // 1. Extract channelUrl, animatedPreviewUrl, and native menu button from modern lockup & classic cards
      const modernLockup = document.createElement('yt-lockup-view-model');
      modernLockup.innerHTML = `
        <a href="/watch?v=interVid001">
          <img src="https://i.ytimg.com/vi/interVid001/mqdefault.jpg" />
        </a>
        <yt-lockup-metadata-view-model>
          <h3><a href="/watch?v=interVid001">A Very Long Highlighted Video Title That Truncates Visually At Two Lines</a></h3>
          <yt-decorated-avatar-view-model><a href="/@kreation_tv"></a></yt-decorated-avatar-view-model>
          <yt-content-metadata-view-model>
            <div class="ytContentMetadataViewModelMetadataRow"><span class="ytAttributedStringHost">Kreation</span></div>
            <div class="ytContentMetadataViewModelMetadataRow ytContentMetadataViewModelMetadataRowWrap"><span>169K views · 1mo ago</span></div>
          </yt-content-metadata-view-model>
          <div class="ytLockupMetadataViewModelMenuButton"><button type="button" aria-label="Action menu">⋮</button></div>
        </yt-lockup-metadata-view-model>
      `;
      document.body.appendChild(modernLockup);
      const extractedModern = extractCardInput(modernLockup, 'feed', 2);
      expect(extractedModern).not.toBeNull();
      expect(extractedModern!.channelUrl).toBe('https://www.youtube.com/@kreation_tv');
      expect(findNativeCardMenuButton(modernLockup)).not.toBeNull();

      // Mix collection cards must NOT attach a bogus single-channel URL
      const mixCard = document.createElement('ytd-radio-renderer');
      mixCard.innerHTML = `
        <a id="video-title" href="/watch?v=mixSeed0001&list=RDmixSeed0001&start_radio=1">Mix - Best Tracks</a>
        <ytd-channel-name><a href="/@SomeArtist">SomeArtist</a></ytd-channel-name>
      `;
      const extractedMix = extractCardInput(mixCard, 'feed', 2);
      expect(extractedMix?.isMix).toBe(true);
      expect(extractedMix?.channelUrl).toBeUndefined();

      // 2. extractCardInteractionMetaFromYouTubeData handles both modern lockupViewModel and classic videoRenderer
      const metaMap = extractCardInteractionMetaFromYouTubeData({
        contents: [
          {
            lockupViewModel: {
              contentId: 'interVid001',
              contentImage: {
                thumbnailViewModel: {
                  overlays: [
                    {
                      animatedThumbnailOverlayViewModel: {
                        thumbnail: {
                          sources: [
                            {
                              url: 'https://i.ytimg.com/an_webp/interVid001/mqdefault_6s.webp?du=3000&sqp=abc&rs=xyz',
                            },
                          ],
                        },
                      },
                    },
                  ],
                },
              },
              metadata: {
                lockupMetadataViewModel: {
                  image: {
                    decoratedAvatarViewModel: {
                      rendererContext: {
                        commandContext: {
                          onTap: {
                            innertubeCommand: {
                              browseEndpoint: {
                                browseId: 'UC1yxYiAT99KI4cAhYosLflw',
                                canonicalBaseUrl: '/@kreation_tv',
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          {
            videoRenderer: {
              videoId: 'classicVid2',
              richThumbnail: {
                movingThumbnailRenderer: {
                  movingThumbnailDetails: {
                    thumbnails: [
                      { url: 'https://i.ytimg.com/an_webp/classicVid2/mqdefault_6s.webp?du=3000' },
                    ],
                  },
                },
              },
              ownerText: {
                runs: [
                  {
                    text: 'ClassicCreator',
                    navigationEndpoint: {
                      browseEndpoint: {
                        browseId: 'UC9999999999999999999999',
                        canonicalBaseUrl: '/@ClassicCreator',
                      },
                    },
                  },
                ],
              },
            },
          },
        ],
      });
      expect(metaMap.get('interVid001')).toEqual({
        channelUrl: 'https://www.youtube.com/@kreation_tv',
        animatedPreviewUrl:
          'https://i.ytimg.com/an_webp/interVid001/mqdefault_6s.webp?du=3000&sqp=abc&rs=xyz',
      });
      expect(metaMap.get('classicVid2')).toEqual({
        channelUrl: 'https://www.youtube.com/@ClassicCreator',
        animatedPreviewUrl: 'https://i.ytimg.com/an_webp/classicVid2/mqdefault_6s.webp?du=3000',
      });

      // 3. Feed Highlighted Shelf: relocates the REAL <yt-lockup-view-model> into .ytai-shelf-native-host,
      //    lets hover events bubble to YouTube's parent <ytd-video-preview> controller, exposes the native ⋮ button,
      //    and keeps Shorts cards on the compact custom fallback card with a "Short" indicator + menu proxy!
      document.body.innerHTML = `<div id="feed-grid"><div id="feed-host"></div><div id="orig-feed-slot"></div><div id="orig-short-slot"></div></div><div id="watch-host"></div><div id="orig-watch-slot"></div>`;
      const feedGrid = document.getElementById('feed-grid')!;
      const feedHost = document.getElementById('feed-host')!;
      const watchHost = document.getElementById('watch-host')!;
      document.getElementById('orig-feed-slot')!.appendChild(modernLockup);

      const shortLockup = document.createElement('ytm-shorts-lockup-view-model');
      shortLockup.innerHTML = `
        <a href="/shorts/shortInter1"><h3>Cool Short</h3><img src="https://i.ytimg.com/vi/shortInter1/mqdefault.jpg" /></a>
        <div class="shortsLockupViewModelHostOutsideMetadataMenu"><button type="button" aria-label="More">⋮</button></div>
      `;
      document.getElementById('orig-short-slot')!.appendChild(shortLockup);
      const extractedShort = extractCardInput(shortLockup, 'feed', 2)!;

      const openedMenus: Array<{ source: HTMLElement; anchor: HTMLElement }> = [];
      const feedShelf = new HighlightShelfController({
        orientation: 'horizontal',
        mountResolver: () => feedHost,
        deduplicateOriginal: () => true,
        onOpenNativeMenu: (source, anchor) => openedMenus.push({ source, anchor }),
      });

      const hlResult = (videoId: string): VideoEvaluationResult => ({
        videoId,
        surface: 'feed',
        ruleSetHash: 'h-inter',
        topFilter: null,
        topHighlighter: {
          ruleId: 'r-cars',
          ruleName: 'Cars',
          ruleType: 'highlighter',
          score: 0.92,
          modality: 'exact_text',
          matchSource: 'title',
          matchedExcerpt: 'car',
          glowColor: '#38bdf8',
        },
        allMatches: [],
        inferenceMs: 1,
        fromCache: false,
      });

      feedShelf.upsertHighlighted(extractedModern!, hlResult('interVid001'), modernLockup);
      feedShelf.upsertHighlighted(
        {
          ...extractedShort,
          channelUrl: undefined,
          animatedPreviewUrl:
            'https://i.ytimg.com/an_webp/shortInter1/mqdefault_6s.webp?du=3000',
        },
        hlResult('shortInter1'),
        shortLockup
      );

      // Native video card was physically moved into .ytai-shelf-card--native > .ytai-shelf-native-host
      const nativeSlot = feedHost.querySelector<HTMLElement>('.ytai-shelf-card--native[data-ytai-video-id="interVid001"]')!;
      expect(nativeSlot).not.toBeNull();
      expect(nativeSlot.querySelector('.ytai-shelf-native-host')?.firstElementChild).toBe(modernLockup);
      expect(modernLockup.getAttribute('data-ytai-relocated')).toBe('true');
      expect(modernLockup.hasAttribute('data-ytai-deduped')).toBe(false);
      // Native preview iframe is NOT injected by Picalu — YouTube's own hover preview controller handles it!
      expect(nativeSlot.querySelector('.ytai-shelf-preview-iframe')).toBeNull();
      const parentHoverSpy = vi.fn();
      feedGrid.addEventListener('mouseover', parentHoverSpy);
      modernLockup.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      expect(parentHoverSpy).toHaveBeenCalledTimes(1);
      // Footer pills isolate hover so hovering rule badges doesn't trigger thumbnail previews
      nativeSlot.querySelector('.ytai-shelf-native-footer')!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      expect(parentHoverSpy).toHaveBeenCalledTimes(1);

      // Shorts card stays in its original slot (deduped) and renders in the shelf with "Short" badge,
      // clickable channel upgrade, ⋮ menu proxy, and lightweight animated preview
      expect(shortLockup.getAttribute('data-ytai-deduped')).toBe('true');
      const shortShelfCard = feedHost.querySelector<HTMLElement>('.ytai-shelf-card[data-ytai-video-id="shortInter1"]')!;
      expect(shortShelfCard.classList.contains('ytai-shelf-card--native')).toBe(false);
      expect(shortShelfCard.querySelector('[data-ytai-role="short-badge"]')?.textContent).toBe('Short');
      const shortMenuBtn = shortShelfCard.querySelector<HTMLButtonElement>('.ytai-shelf-menu-btn')!;
      shortMenuBtn.click();
      expect(openedMenus).toHaveLength(1);
      expect(openedMenus[0].source).toBe(shortLockup);
      expect(openedMenus[0].anchor).toBe(shortMenuBtn);

      const shortThumbWrap = shortShelfCard.querySelector<HTMLElement>('.ytai-shelf-thumb-wrap')!;
      shortThumbWrap.dispatchEvent(new MouseEvent('mouseenter'));
      vi.advanceTimersByTime(220);
      const previewImg = shortThumbWrap.querySelector<HTMLImageElement>('.ytai-shelf-preview-img');
      expect(previewImg).not.toBeNull();
      expect(previewImg!.src).toContain('/an_webp/shortInter1/');
      vi.advanceTimersByTime(400);
      expect(shortThumbWrap.querySelector('.ytai-shelf-preview-iframe')).toBeNull();
      shortThumbWrap.dispatchEvent(new MouseEvent('mouseleave'));
      expect(shortThumbWrap.querySelector('.ytai-shelf-preview-img')).toBeNull();

      // 4. Watch Sidebar (orientation: 'vertical'): also relocates real native compact cards cleanly!
      const sidebarCompactCard = document.createElement('ytd-compact-video-renderer');
      sidebarCompactCard.innerHTML = `
        <a id="video-title" href="/watch?v=sideNat0001" title="Native Sidebar Video">Native Sidebar Video</a>
        <ytd-channel-name><a href="/@sidechan">Side Chan</a></ytd-channel-name>
      `;
      document.getElementById('orig-watch-slot')!.appendChild(sidebarCompactCard);
      const extractedSidebar = extractCardInput(sidebarCompactCard, 'sidebar', 2)!;

      const sidebarShelf = new HighlightShelfController({
        orientation: 'vertical',
        mountResolver: () => watchHost,
        deduplicateOriginal: () => true,
      });
      sidebarShelf.upsertHighlighted(
        extractedSidebar,
        { ...hlResult('sideNat0001'), surface: 'sidebar' },
        sidebarCompactCard
      );
      const sideNativeSlot = watchHost.querySelector<HTMLElement>('.ytai-shelf-card--native[data-ytai-video-id="sideNat0001"]')!;
      expect(sideNativeSlot).not.toBeNull();
      expect(sideNativeSlot.querySelector('.ytai-shelf-native-host')?.firstElementChild).toBe(sidebarCompactCard);

      feedShelf.clear();
      expect(modernLockup.parentElement?.id).toBe('orig-feed-slot');
      expect(modernLockup.hasAttribute('data-ytai-relocated')).toBe(false);
      sidebarShelf.clear();
      expect(sidebarCompactCard.parentElement?.id).toBe('orig-watch-slot');
    } finally {
      vi.useRealTimers();
    }
  });

  it('anchors YouTube native options menus to the shelf button on first paint without jumping', async () => {
    vi.useFakeTimers();
    const origInnerWidth = window.innerWidth;
    const origInnerHeight = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 });

    try {
      document.body.innerHTML = `
        <ytd-rich-item-renderer id="hidden-source" data-ytai-deduped="true" style="display: none;">
          <yt-lockup-view-model>
            <yt-lockup-metadata-view-model>
              <div class="ytLockupMetadataViewModelMenuButton">
                <button-view-model>
                  <button id="native-menu-btn" type="button" aria-label="More actions">⋮</button>
                </button-view-model>
              </div>
            </yt-lockup-metadata-view-model>
          </yt-lockup-view-model>
        </ytd-rich-item-renderer>
        <div class="ytai-shelf">
          <button id="shelf-menu-anchor" type="button" aria-label="Action menu">⋮</button>
        </div>
        <ytd-popup-container>
          <tp-yt-iron-dropdown id="yt-menu-dd" style="display: none; position: fixed; left: 0px; top: 0px;">
            <yt-sheet-view-model></yt-sheet-view-model>
          </tp-yt-iron-dropdown>
        </ytd-popup-container>
      `;

      const sourceCard = document.getElementById('hidden-source')!;
      const nativeBtn = document.getElementById('native-menu-btn') as HTMLButtonElement;
      const anchorBtn = document.getElementById('shelf-menu-anchor') as HTMLButtonElement;
      const dropdown = document.getElementById('yt-menu-dd') as HTMLElement & {
        positionTarget?: Element | null;
        refit?: () => void;
      };

      const anchorRect = new DOMRect(600, 260, 28, 28);
      anchorBtn.getBoundingClientRect = () => anchorRect;
      Object.defineProperty(anchorBtn, 'offsetWidth', { configurable: true, get: () => 28 });
      Object.defineProperty(anchorBtn, 'offsetHeight', { configurable: true, get: () => 28 });

      // Simulate YouTube's Polymer IronFitBehavior: aligns left=target.left, top=target.bottom
      let ddWidth = 250;
      let ddHeight = 280;
      let ddLeft = 0;
      let ddTop = 0;
      const observedFirstTargetRects: DOMRect[] = [];
      let receivedClickCoords: { x: number; y: number } | null = null;

      dropdown.getBoundingClientRect = () => new DOMRect(ddLeft, ddTop, ddWidth, ddHeight);
      dropdown.refit = vi.fn(() => {
        const target = dropdown.positionTarget as HTMLElement | null;
        const r = target ? target.getBoundingClientRect() : new DOMRect(0, 0, 0, 0);
        observedFirstTargetRects.push(r);
        ddLeft = r.left;
        ddTop = r.bottom;
        dropdown.style.left = `${ddLeft}px`;
        dropdown.style.top = `${ddTop}px`;
      });

      // Case 1: Classic synchronous IronFitBehavior open (must open directly at anchorBtn,
      // and helper must NOT overwrite left/top to anchorRect.right - ddWidth and fight refit!)
      nativeBtn.addEventListener('click', (ev: MouseEvent) => {
        receivedClickCoords = { x: ev.clientX, y: ev.clientY };
        dropdown.positionTarget = nativeBtn;
        dropdown.style.display = '';
        dropdown.refit?.();
      });

      const cleanup1 = openNativeCardMenuForElements(sourceCard, anchorBtn, { immediate: true });
      // Very first refit() inside click ALREADY saw anchorBtn's live rect (never 0,0!)
      expect(observedFirstTargetRects[0].left).toBe(600);
      expect(observedFirstTargetRects[0].top).toBe(260);
      expect(receivedClickCoords).toEqual({ x: 614, y: 274 });
      // positionTarget handed off permanently to visible anchorBtn
      expect(dropdown.positionTarget).toBe(anchorBtn);
      // Native refit position (600, 288) preserved without conflicting manual overwrite!
      expect(dropdown.style.left).toBe('600px');
      expect(dropdown.style.top).toBe('288px');
      expect(dropdown.style.visibility).toBe('');

      // Advance past cleanup window -> temporary geometry overrides removed cleanly
      vi.advanceTimersByTime(500);
      expect(Object.prototype.hasOwnProperty.call(nativeBtn, 'getBoundingClientRect')).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(sourceCard, 'getBoundingClientRect')).toBe(false);
      cleanup1();

      // Case 2: Async showSheetCommand where dropdown opens unmeasured (0x0 at stale 0,0)
      // and populates items on next mutation -> held visibility:hidden until measured, then refit & shown once
      dropdown.style.display = 'none';
      dropdown.style.left = '0px';
      dropdown.style.top = '0px';
      dropdown.positionTarget = null;
      ddLeft = 0;
      ddTop = 0;
      ddWidth = 0;
      ddHeight = 0;

      const freshNativeBtn = nativeBtn.cloneNode(true) as HTMLButtonElement;
      nativeBtn.replaceWith(freshNativeBtn);
      freshNativeBtn.addEventListener('click', () => {
        dropdown.positionTarget = freshNativeBtn;
        dropdown.style.display = '';
      });

      const cleanup2 = openNativeCardMenuForElements(sourceCard, anchorBtn, { immediate: true });
      expect(dropdown.style.visibility).toBe('hidden');
      expect(dropdown.positionTarget).toBe(anchorBtn);

      // Now simulate YouTube rendering sheet items on the next tick -> real dimensions appear
      ddWidth = 260;
      ddHeight = 300;
      const item = document.createElement('yt-list-item-view-model');
      item.textContent = 'Save to Watch later';
      dropdown.querySelector('yt-sheet-view-model')!.appendChild(item);
      await Promise.resolve();

      expect(dropdown.style.visibility).toBe('');
      expect(dropdown.style.left).toBe('600px');
      expect(dropdown.style.top).toBe('288px');
      cleanup2();

      // Case 3: Fallback dropdown without refit() stuck at (0,0) -> manually aligned near anchorBtn
      const fallbackNativeBtn = freshNativeBtn.cloneNode(true) as HTMLButtonElement;
      freshNativeBtn.replaceWith(fallbackNativeBtn);
      dropdown.style.display = 'none';
      dropdown.style.left = '0px';
      dropdown.style.top = '0px';
      delete dropdown.refit;
      ddLeft = 0;
      ddTop = 0;
      ddWidth = 240;
      ddHeight = 260;

      fallbackNativeBtn.addEventListener('click', () => {
        dropdown.style.display = '';
      });

      const cleanup3 = openNativeCardMenuForElements(sourceCard, anchorBtn, { immediate: true });
      expect(dropdown.style.visibility).toBe('');
      expect(dropdown.style.left).toBe('388px'); // anchorRect.right (628) - 240
      expect(dropdown.style.top).toBe('292px'); // anchorRect.bottom (288) + 4
      cleanup3();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight });
      vi.useRealTimers();
    }
  });

  it('disposes videos and channels from the Highlighted Shelf when clicking Not interested or Don\'t recommend channel', async () => {
    vi.useFakeTimers();
    try {
      document.body.innerHTML = `
        <div id="feed-root">
          <div id="shelf-mount"></div>
          <ytd-rich-item-renderer id="card-v1">
            <a id="video-title-link" href="/watch?v=dismVid0001" title="Alpha Video">Alpha Video</a>
            <ytd-channel-name><a href="/@chanA">Channel A</a></ytd-channel-name>
            <ytd-menu-renderer><button id="button" type="button" aria-label="Action menu">⋮</button></ytd-menu-renderer>
          </ytd-rich-item-renderer>
          <ytd-rich-item-renderer id="card-v2">
            <a id="video-title-link" href="/watch?v=dismVid0002" title="Beta Video 1">Beta Video 1</a>
            <ytd-channel-name><a href="/@chanB">Channel B</a></ytd-channel-name>
            <ytd-menu-renderer><button id="button" type="button" aria-label="Action menu">⋮</button></ytd-menu-renderer>
          </ytd-rich-item-renderer>
          <ytd-rich-item-renderer id="card-v3">
            <a id="video-title-link" href="/watch?v=dismVid0003" title="Beta Video 2">Beta Video 2</a>
            <ytd-channel-name><a href="/@chanB">Channel B</a></ytd-channel-name>
            <ytd-menu-renderer><button id="button" type="button" aria-label="Action menu">⋮</button></ytd-menu-renderer>
          </ytd-rich-item-renderer>
          <ytd-rich-item-renderer id="card-v4">
            <a id="video-title-link" href="/watch?v=dismVid0004" title="Gamma Video">Gamma Video</a>
            <ytd-channel-name><a href="/@chanC">Channel C</a></ytd-channel-name>
            <ytd-menu-renderer><button id="button" type="button" aria-label="Action menu">⋮</button></ytd-menu-renderer>
          </ytd-rich-item-renderer>
          <ytd-rich-item-renderer id="card-v5">
            <a id="video-title-link" href="/watch?v=dismVid0005" title="Delta Video">Delta Video</a>
            <ytd-channel-name><a href="/@chanD">Channel D</a></ytd-channel-name>
            <ytd-menu-renderer><button id="button" type="button" aria-label="Action menu">⋮</button></ytd-menu-renderer>
          </ytd-rich-item-renderer>
        </div>
        <ytd-popup-container>
          <tp-yt-iron-dropdown id="dismiss-dd" style="display: none; position: fixed; left: 0px; top: 0px;">
            <yt-sheet-view-model id="dismiss-sheet"></yt-sheet-view-model>
          </tp-yt-iron-dropdown>
        </ytd-popup-container>
      `;

      const dropdown = document.getElementById('dismiss-dd') as HTMLElement & {
        positionTarget?: Element | null;
        refit?: () => void;
      };
      const sheet = document.getElementById('dismiss-sheet')!;
      dropdown.getBoundingClientRect = () => new DOMRect(400, 200, 240, 220);
      dropdown.refit = () => {};

      const menuCleanups: Array<() => void> = [];
      const scanner = new CardSurfaceScanner({
        surface: 'feed',
        cardSelector: YT_SELECTORS.feedCards,
        scanRootResolver: () => document.getElementById('feed-root'),
        mountResolver: () => document.getElementById('shelf-mount'),
        onRequestEvaluate: () => {},
        onOpenNativeMenu: (source, anchor, card) => {
          menuCleanups.push(
            openNativeCardMenuForElements(source, anchor, {
              immediate: true,
              cardMeta: card,
              onDismissed: (ev) => scanner.dismissVideoOrChannel(ev),
            })
          );
        },
      });

      const hl = (videoId: string): VideoEvaluationResult => ({
        videoId,
        surface: 'feed',
        ruleSetHash: 'hash-dismiss',
        topFilter: null,
        topHighlighter: {
          ruleId: 'h-all',
          ruleName: 'Favorites',
          ruleType: 'highlighter',
          score: 0.94,
          modality: 'exact_text',
          matchSource: 'title',
          matchedExcerpt: 'video',
          glowColor: '#38bdf8',
        },
        allMatches: [],
        inferenceMs: 1,
        fromCache: false,
      });

      // Wire every original native menu button to open the shared dropdown with real menu items
      // and hook watchNativeMenuDismissal just like main-world.ts does on relocated native cards
      for (const id of ['card-v1', 'card-v2', 'card-v3', 'card-v4', 'card-v5']) {
        const cardEl = document.getElementById(id)!;
        cardEl.querySelector<HTMLButtonElement>('ytd-menu-renderer button')!.addEventListener('click', () => {
          sheet.innerHTML = `
            <yt-list-item-view-model id="item-watch-later" role="menuitem">Save to Watch later</yt-list-item-view-model>
            <yt-list-item-view-model id="item-not-interested" role="menuitem">Not interested</yt-list-item-view-model>
            <yt-list-item-view-model id="item-dont-rec" role="menuitem">Don't recommend channel</yt-list-item-view-model>
            <yt-list-item-view-model id="item-opaque-lang" role="menuitem">Custom localized dismiss</yt-list-item-view-model>
          `;
          const watchLaterEl = sheet.querySelector('#item-watch-later') as HTMLElement & {
            data?: unknown;
          };
          watchLaterEl.data = {
            leadingImage: { sources: [{ clientResource: { imageName: 'WATCH_LATER' } }] },
            rendererContext: {
              commandContext: { onTap: { innertubeCommand: { playlistEditEndpoint: {} } } },
            },
          };
          dropdown.style.display = '';
          const slotEl = cardEl.closest<HTMLElement>('.ytai-shelf-card--native');
          const vid = slotEl?.getAttribute('data-ytai-video-id');
          if (vid) {
            menuCleanups.push(
              watchNativeMenuDismissal(cardEl, {
                cardMeta: {
                  videoId: vid,
                  channelName: slotEl?.getAttribute('data-ytai-channel-name') || undefined,
                  channelUrl: slotEl?.getAttribute('data-ytai-channel-url') || undefined,
                },
                onDismissed: (ev) => scanner.dismissVideoOrChannel(ev),
              })
            );
          }
        });
      }

      try {
        scanner.start('hash-dismiss', true);
        for (const vid of ['dismVid0001', 'dismVid0002', 'dismVid0003', 'dismVid0004', 'dismVid0005']) {
          scanner.applyEvaluationResult(hl(vid));
        }

        const shelfCardIds = () =>
          [...document.querySelectorAll<HTMLElement>('#ytai-feed-highlight-shelf .ytai-shelf-card')].map(
            (c) => c.getAttribute('data-ytai-video-id')
          );
        expect(shelfCardIds()).toEqual([
          'dismVid0001',
          'dismVid0002',
          'dismVid0003',
          'dismVid0004',
          'dismVid0005',
        ]);

        // 1. Clicking non-dismissal "Save to Watch later" from the relocated native ⋮ button must NOT remove dismVid0001
        findNativeMenuButtonInCard(document.getElementById('card-v1')!)!.click();
        vi.advanceTimersByTime(1000);
        document.getElementById('item-watch-later')!.click();
        expect(shelfCardIds()).toContain('dismVid0001');
        dropdown.style.display = 'none';
        dropdown.dispatchEvent(new CustomEvent('iron-overlay-closed'));

        // 2. Clicking "Not interested" disposes dismVid0001 immediately, restores card-v1 deduped to feed, and keeps it out on rescan
        findNativeMenuButtonInCard(document.getElementById('card-v1')!)!.click();
        vi.advanceTimersByTime(1200);
        document.getElementById('item-not-interested')!.click();
        expect(shelfCardIds()).not.toContain('dismVid0001');
        expect(document.getElementById('card-v1')?.parentElement?.id).toBe('feed-root');
        expect(document.getElementById('card-v1')?.getAttribute('data-ytai-deduped')).toBe('true');
        scanner.scanNow();
        expect(shelfCardIds()).not.toContain('dismVid0001');
        dropdown.style.display = 'none';
        dropdown.dispatchEvent(new CustomEvent('iron-overlay-closed'));

        // 3. Clicking "Don't recommend channel" on dismVid0002 disposes BOTH dismVid0002 & dismVid0003 (@chanB)
        findNativeMenuButtonInCard(document.getElementById('card-v2')!)!.click();
        document.getElementById('item-dont-rec')!.click();
        expect(shelfCardIds()).not.toContain('dismVid0002');
        expect(shelfCardIds()).not.toContain('dismVid0003');
        expect(shelfCardIds()).toEqual(['dismVid0004', 'dismVid0005']);
        expect(document.getElementById('card-v2')?.parentElement?.id).toBe('feed-root');
        expect(document.getElementById('card-v3')?.parentElement?.id).toBe('feed-root');
        scanner.scanNow();
        expect(shelfCardIds()).toEqual(['dismVid0004', 'dismVid0005']);
        dropdown.style.display = 'none';
        dropdown.dispatchEvent(new CustomEvent('iron-overlay-closed'));

        // 4. Opaque / unknown-language menu item triggering /youtubei/v1/feedback disposes dismVid0004
        findNativeMenuButtonInCard(document.getElementById('card-v4')!)!.click();
        document.getElementById('item-opaque-lang')!.click();
        expect(shelfCardIds()).toContain('dismVid0004');
        notifyYouTubeFeedbackRequest({ feedbackResponses: [{ isProcessed: true }] });
        expect(shelfCardIds()).not.toContain('dismVid0004');
        expect(shelfCardIds()).toEqual(['dismVid0005']);
        dropdown.style.display = 'none';
        dropdown.dispatchEvent(new CustomEvent('iron-overlay-closed'));

        // 5. Direct DOM dismissal (`is-dismissed` attribute mutation) on relocated card-v5 prunes dismVid0005 via MutationObserver
        document.getElementById('card-v5')!.setAttribute('is-dismissed', '');
        await Promise.resolve();
        vi.advanceTimersByTime(250);
        expect(shelfCardIds()).toEqual([]);
        expect(document.getElementById('card-v5')?.parentElement?.id).toBe('feed-root');
      } finally {
        for (const fn of menuCleanups) fn();
        scanner.stop();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('excludes /results #secondary Knowledge/Watch Card side panel from highlights and enables /results video & Shorts options even after late Polymer hydration', () => {
    window.history.pushState({}, '', '/results?search_query=gta+6');
    document.body.innerHTML = `
      <ytd-search role="main">
        <ytd-two-column-search-results-renderer>
          <div id="primary">
            <ytd-section-list-renderer>
              <div id="header">Filter Chips</div>
              <div id="contents">
                <ytd-video-renderer id="sr-late-video">
                  <a id="video-title" href="/watch?v=resVid00001" title="GTA 6 New Patch Breakdown">GTA 6 New Patch Breakdown</a>
                  <ytd-channel-name><a href="/@tgg">TGG</a></ytd-channel-name>
                  <div id="metadata-line"><span></span>·<span></span></div>
                  <div id="menu"><ytd-menu-renderer></ytd-menu-renderer></div>
                </ytd-video-renderer>
                <grid-shelf-view-model>
                  <ytm-shorts-lockup-view-model id="sr-short-card">
                    <a href="/shorts/resShrt0001"><h3>GTA 6 DLSS Comparison #shorts</h3></a>
                    <div class="shortsLockupViewModelHostOutsideMetadataMenu">
                      <button-view-model>
                        <button id="short-native-menu" type="button" aria-label="Altre azioni">⋮</button>
                      </button-view-model>
                    </div>
                  </ytm-shorts-lockup-view-model>
                </grid-shelf-view-model>
              </div>
            </ytd-section-list-renderer>
          </div>
          <div id="secondary">
            <ytd-secondary-search-container-renderer>
              <ytd-universal-watch-card-renderer>
                <ytd-watch-card-compact-video-renderer id="side-watch-card-1">
                  <a href="/watch?v=sideCard001">
                    <span id="title" class="ytd-watch-card-compact-video-renderer">Grand Theft Auto VI: Pre-Load Now</span>
                    <span id="subtitle" class="ytd-watch-card-compact-video-renderer">Rockstar Games</span>
                  </a>
                </ytd-watch-card-compact-video-renderer>
                <ytd-watch-card-compact-video-renderer id="side-watch-card-2">
                  <a href="/watch?v=sideCard002">
                    <span id="title" class="ytd-watch-card-compact-video-renderer">Grand Theft Auto VI Launch Trailer</span>
                    <span id="subtitle" class="ytd-watch-card-compact-video-renderer">Rockstar Games</span>
                  </a>
                </ytd-watch-card-compact-video-renderer>
              </ytd-universal-watch-card-renderer>
            </ytd-secondary-search-container-renderer>
          </div>
        </ytd-two-column-search-results-renderer>
      </ytd-search>
      <ytd-popup-container>
        <tp-yt-iron-dropdown id="res-dd" style="display: none; position: fixed; left: 0px; top: 0px;">
          <ytd-menu-popup-renderer></ytd-menu-popup-renderer>
        </tp-yt-iron-dropdown>
      </ytd-popup-container>
    `;

    const requested: VideoCardInput[] = [];
    const clickedNativeIds: string[] = [];
    const menuCleanups: Array<() => void> = [];

    document.getElementById('short-native-menu')!.addEventListener('click', () => {
      clickedNativeIds.push('short-native-menu');
    });

    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: YT_SELECTORS.feedCards,
      scanRootResolver: findFeedScanRoot,
      mountResolver: findFeedShelfMountPoint,
      deduplicateOriginal: () => !isSearchResultsPage(),
      onRequestEvaluate: (batch) => requested.push(...batch),
      onOpenNativeMenu: (source, anchor, card) => {
        menuCleanups.push(
          openNativeCardMenuForElements(source, anchor, {
            immediate: true,
            cardMeta: card,
          })
        );
      },
    });

    try {
      scanner.start('hash-results-fix', true);

      // 1. Secondary Knowledge/Watch Card videos on the side of /results MUST NOT be scanned or highlighted
      expect(requested.map((v) => v.videoId)).toEqual(['resVid00001', 'resShrt0001']);
      expect(document.getElementById('side-watch-card-1')!.hasAttribute('data-ytai-inline-highlight')).toBe(false);
      expect(document.getElementById('side-watch-card-2')!.hasAttribute('data-ytai-inline-highlight')).toBe(false);

      const hl = (videoId: string): VideoEvaluationResult => ({
        videoId,
        surface: 'feed',
        ruleSetHash: 'hash-results-fix',
        topFilter: null,
        topHighlighter: {
          ruleId: 'h-gta6',
          ruleName: 'Gta 6',
          ruleType: 'highlighter',
          score: 0.98,
          modality: 'exact_text',
          matchSource: 'title',
          matchedExcerpt: 'gta 6',
          glowColor: '#38bdf8',
        },
        allMatches: [],
        inferenceMs: 1,
        fromCache: false,
      });

      scanner.applyEvaluationResult(hl('resVid00001'));
      scanner.applyEvaluationResult(hl('resShrt0001'));

      const shelf = document.getElementById('ytai-feed-highlight-shelf')!;
      const videoShelfCard = shelf.querySelector<HTMLElement>('[data-ytai-video-id="resVid00001"]')!;
      const shortShelfCard = shelf.querySelector<HTMLElement>('[data-ytai-video-id="resShrt0001"]')!;

      // Video row is natively relocated; Shorts card stays on custom shelf card with "Short" badge & ⋮ proxy
      expect(videoShelfCard.classList.contains('ytai-shelf-card--native')).toBe(true);
      expect(videoShelfCard.contains(document.getElementById('sr-late-video')!)).toBe(true);
      expect(shortShelfCard.querySelector('[data-ytai-role="short-badge"]')?.textContent).toBe('Short');
      const shortMenuBtn = shortShelfCard.querySelector<HTMLButtonElement>('.ytai-shelf-menu-btn')!;
      expect(shortMenuBtn).not.toBeNull();
      shortMenuBtn.click();
      expect(clickedNativeIds).toContain('short-native-menu');

      // 2. Polymer hydrates ytd-video-renderer asynchronously with duration, views/date,
      //    a hidden legacy yt-icon-button AND the active modern yt-button-shape menu button
      const videoRow = document.getElementById('sr-late-video')!;
      videoRow.querySelector('#metadata-line')!.innerHTML =
        '<span class="inline-metadata-item">525K</span> · <span class="inline-metadata-item">4 h fa</span>';
      const durBadge = document.createElement('ytd-thumbnail-overlay-time-status-renderer');
      durBadge.innerHTML = '<span id="text">12:34</span>';
      videoRow.appendChild(durBadge);
      videoRow.querySelector('ytd-menu-renderer')!.innerHTML = `
        <yt-icon-button id="button" hidden=""><button id="button" type="button" aria-label="Hidden legacy"></button></yt-icon-button>
        <yt-button-shape id="button-shape"><button id="active-video-menu" type="button" aria-label="Menu delle azioni">⋮</button></yt-button-shape>
      `;
      document.getElementById('active-video-menu')!.addEventListener('click', () => {
        clickedNativeIds.push('active-video-menu');
      });

      scanner.scanNow();

      // Native duration, metadata, and active ⋮ menu button live directly inside the relocated node!
      expect(videoRow.querySelector('ytd-thumbnail-overlay-time-status-renderer #text')?.textContent).toBe('12:34');
      expect(videoRow.querySelector('#metadata-line')?.textContent).toContain('525K');
      const nativeMenuBtn = findNativeMenuButtonInCard(videoRow)!;
      expect(nativeMenuBtn).not.toBeNull();
      expect(nativeMenuBtn.id).toBe('active-video-menu');
      nativeMenuBtn.click();
      expect(clickedNativeIds).toContain('active-video-menu');
    } finally {
      for (const fn of menuCleanups) fn();
      scanner.stop();
      window.history.pushState({}, '', '/');
    }
  });

  it('restores native cards to exact Comment anchor order using moveBefore when available and insertBefore fallback', () => {
    document.body.innerHTML = `
      <div id="mount"></div>
      <div id="grid">
        <ytd-rich-item-renderer id="c1"><a id="video-title-link" href="/watch?v=restVid0001">One</a></ytd-rich-item-renderer>
        <ytd-rich-item-renderer id="c2"><a id="video-title-link" href="/watch?v=restVid0002">Two</a></ytd-rich-item-renderer>
        <ytd-rich-item-renderer id="c3"><a id="video-title-link" href="/watch?v=restVid0003">Three</a></ytd-rich-item-renderer>
      </div>
    `;
    const grid = document.getElementById('grid')!;
    const c1 = document.getElementById('c1')!;
    const c2 = document.getElementById('c2')!;
    const c3 = document.getElementById('c3')!;

    // Verify c2 stays untouched in the grid while c1/c3 relocate
    expect(c2.parentElement?.id).toBe('grid');

    // Simulate Chrome 133+ Element.prototype.moveBefore on grid & list containers
    const moveCalls: string[] = [];
    const origInsert = grid.insertBefore.bind(grid);
    (grid as unknown as { moveBefore?: (n: Node, r: Node | null) => void }).moveBefore = (
      node,
      ref
    ) => {
      moveCalls.push((node as HTMLElement).id);
      origInsert(node, ref);
    };

    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: 'ytd-rich-item-renderer',
      mountResolver: () => document.getElementById('mount'),
      onRequestEvaluate: () => {},
    });

    try {
      scanner.start('hash-restore', true);
      const makeHl = (videoId: string, score: number): VideoEvaluationResult => ({
        videoId,
        surface: 'feed',
        ruleSetHash: 'hash-restore',
        topFilter: null,
        topHighlighter: {
          ruleId: 'r1',
          ruleName: 'Topic',
          ruleType: 'highlighter',
          score,
          modality: 'exact_text',
          glowColor: '#38bdf8',
        },
        allMatches: [],
        inferenceMs: 1,
        fromCache: false,
      });

      scanner.applyEvaluationResult(makeHl('restVid0001', 0.8));
      scanner.applyEvaluationResult(makeHl('restVid0003', 0.95));

      expect([...grid.children].map((el) => el.id)).toEqual(['c2']);
      const shelfIds = [...document.querySelectorAll<HTMLElement>('#ytai-feed-highlight-shelf .ytai-shelf-card')].map(
        (c) => c.getAttribute('data-ytai-video-id')
      );
      expect(shelfIds).toEqual(['restVid0003', 'restVid0001']);

      // Master toggle off restores cards in exact original order [c1, c2, c3] using moveBefore
      scanner.onRulesOrSettingsUpdated('hash-restore', false);
      expect([...grid.children].map((el) => el.id)).toEqual(['c1', 'c2', 'c3']);
      expect(moveCalls).toEqual(['c1', 'c3']);
      expect(c1.hasAttribute('data-ytai-relocated')).toBe(false);
      expect(c3.hasAttribute('data-ytai-relocated')).toBe(false);

      // Re-enable without moveBefore (insertBefore fallback) and then remove rule / stop()
      delete (grid as unknown as { moveBefore?: unknown }).moveBefore;
      scanner.onRulesOrSettingsUpdated('hash-restore-2', true);
      scanner.applyEvaluationResult({ ...makeHl('restVid0002', 0.9), ruleSetHash: 'hash-restore-2' });
      expect([...grid.children].map((el) => el.id)).toEqual(['c1', 'c3']);
      scanner.stop();
      expect([...grid.children].map((el) => el.id)).toEqual(['c1', 'c2', 'c3']);
    } finally {
      scanner.stop();
    }
  });

  it('removes a previously highlighted native card from the shelf, returns it to its original position, and masks it in place when hidden', () => {
    document.body.innerHTML = `
      <div id="feed-outer">
        <div id="mount"></div>
        <div id="grid-contents">
          <ytd-rich-item-renderer id="card-before">
            <a id="video-title-link" href="/watch?v=befCard0001">Neutral Video</a>
            <ytd-channel-name><a href="/@other">Other</a></ytd-channel-name>
          </ytd-rich-item-renderer>
          <ytd-rich-item-renderer id="cnf-native">
            <a id="video-title-link" href="/watch?v=cnfNative01">Spoiler Car Review</a>
            <ytd-channel-name><a href="/@cars">Cars</a></ytd-channel-name>
          </ytd-rich-item-renderer>
          <ytd-rich-item-renderer id="card-after">
            <a id="video-title-link" href="/watch?v=aftCard0003">Another Neutral Video</a>
            <ytd-channel-name><a href="/@other">Other</a></ytd-channel-name>
          </ytd-rich-item-renderer>
          <ytd-rich-item-renderer id="hl-other">
            <a id="video-title-link" href="/watch?v=hlOther0002">Clean Car Build</a>
            <ytd-channel-name><a href="/@cars">Cars</a></ytd-channel-name>
          </ytd-rich-item-renderer>
        </div>
      </div>
    `;
    const outer = document.getElementById('feed-outer')!;
    const gridContents = document.getElementById('grid-contents')!;
    const cardBefore = document.getElementById('card-before')!;
    const card = document.getElementById('cnf-native')!;
    const cardAfter = document.getElementById('card-after')!;
    const hlOtherCard = document.getElementById('hl-other')!;
    const outerHoverSpy = vi.fn();
    outer.addEventListener('mouseover', outerHoverSpy);

    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: 'ytd-rich-item-renderer',
      mountResolver: () => document.getElementById('mount'),
      onRequestEvaluate: () => {},
    });

    try {
      scanner.start('hash-native-cnf', true);
      const filterMatch = {
        ruleId: 'f1',
        ruleName: 'Spoilers',
        ruleType: 'filter' as const,
        score: 0.95,
        modality: 'visual_thumbnail' as const,
      };
      const hlMatch = {
        ruleId: 'h1',
        ruleName: 'Cars',
        ruleType: 'highlighter' as const,
        score: 0.91,
        modality: 'exact_text' as const,
        glowColor: '#38bdf8',
      };

      // 1. Both cards initially highlight and relocate into the shelf
      scanner.applyEvaluationResult({
        videoId: 'cnfNative01',
        surface: 'feed',
        ruleSetHash: 'hash-native-cnf',
        topFilter: null,
        topHighlighter: hlMatch,
        allMatches: [hlMatch],
        inferenceMs: 1,
        fromCache: false,
      });
      scanner.applyEvaluationResult({
        videoId: 'hlOther0002',
        surface: 'feed',
        ruleSetHash: 'hash-native-cnf',
        topFilter: null,
        topHighlighter: hlMatch,
        allMatches: [hlMatch],
        inferenceMs: 1,
        fromCache: false,
      });

      const shelf = document.getElementById('ytai-feed-highlight-shelf')!;
      expect(shelf.querySelector('.ytai-shelf-count')?.textContent).toBe('2');
      expect(shelf.contains(card)).toBe(true);
      expect(shelf.contains(hlOtherCard)).toBe(true);
      expect(card.getAttribute('data-ytai-relocated')).toBe('true');

      // 2. Pass 2 hides cnfNative01 -> removed from shelf, restored to exact original position, and masked in place
      scanner.applyEvaluationResult({
        videoId: 'cnfNative01',
        surface: 'feed',
        ruleSetHash: 'hash-native-cnf',
        topFilter: filterMatch,
        topHighlighter: hlMatch,
        allMatches: [filterMatch, hlMatch],
        inferenceMs: 1,
        fromCache: false,
      });

      expect(shelf.querySelector('.ytai-shelf-count')?.textContent).toBe('1');
      expect(shelf.contains(card)).toBe(false);
      expect(shelf.contains(hlOtherCard)).toBe(true);
      expect(card.parentElement).toBe(gridContents);
      expect(card.previousElementSibling).toBe(cardBefore);
      expect(card.nextElementSibling).toBe(cardAfter);
      expect(card.hasAttribute('data-ytai-relocated')).toBe(false);

      const maskEl = card.querySelector<HTMLElement>('[data-ytai-role="mask-overlay"]')!;
      expect(maskEl).not.toBeNull();
      // Hover over the mask overlay is isolated and never bubbles to YouTube's preview controller
      maskEl.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      expect(outerHoverSpy).not.toHaveBeenCalled();

      // 3. Reveal anyway unmasks in place (stays between cardBefore and cardAfter, NOT in shelf)
      maskEl.querySelector<HTMLButtonElement>('button')!.click();
      expect(shelf.contains(card)).toBe(false);
      expect(card.parentElement).toBe(gridContents);
      expect(card.previousElementSibling).toBe(cardBefore);
      expect(card.nextElementSibling).toBe(cardAfter);
      expect(card.getAttribute('data-ytai-revealed-blocked')).toBe('true');
      const rehideChip = card.querySelector<HTMLButtonElement>('[data-ytai-role="rehide-chip"]')!;
      expect(rehideChip).not.toBeNull();

      // Unmasked native card bubbles hover events normally
      card.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      expect(outerHoverSpy).toHaveBeenCalledTimes(1);

      // Click Hide chip -> re-masks in place
      rehideChip.click();
      expect(card.querySelector('[data-ytai-role="mask-overlay"]')).not.toBeNull();
      expect(card.getAttribute('data-ytai-revealed-blocked')).toBeNull();

      // 4. Collapse shelf, then hide hlOther0002 -> returns to original position masked & empty shelf removed
      shelf.querySelector<HTMLButtonElement>('.ytai-shelf-header .ytai-btn')!.click();
      expect(shelf.querySelector<HTMLElement>('.ytai-shelf-list, .ytai-shelf-grid')?.style.display).toBe('none');

      scanner.applyEvaluationResult({
        videoId: 'hlOther0002',
        surface: 'feed',
        ruleSetHash: 'hash-native-cnf',
        topFilter: filterMatch,
        topHighlighter: hlMatch,
        allMatches: [filterMatch, hlMatch],
        inferenceMs: 1,
        fromCache: false,
      });

      expect(document.getElementById('ytai-feed-highlight-shelf')).toBeNull();
      expect(hlOtherCard.parentElement).toBe(gridContents);
      expect(hlOtherCard.previousElementSibling).toBe(cardAfter);
      expect(hlOtherCard.hasAttribute('data-ytai-relocated')).toBe(false);
      expect(hlOtherCard.querySelector('[data-ytai-role="mask-overlay"]')).not.toBeNull();
    } finally {
      scanner.stop();
    }
  });

  it('uses atomic moveBefore across repeated Hide/Highlight rule toggles and prevents duplicate cards on restoration', () => {
    document.body.innerHTML = `
      <div id="mount"></div>
      <div id="grid-contents">
        <ytd-rich-item-renderer id="card-prev">
          <a id="video-title-link" href="/watch?v=prevVid0001">Previous</a>
        </ytd-rich-item-renderer>
        <ytd-rich-item-renderer id="card-toggle">
          <a id="video-title-link" href="/watch?v=togVid00002">Toggle Rule Video</a>
        </ytd-rich-item-renderer>
        <ytd-rich-item-renderer id="card-next">
          <a id="video-title-link" href="/watch?v=nextVid0003">Next</a>
        </ytd-rich-item-renderer>
      </div>
    `;
    const gridContents = document.getElementById('grid-contents')!;
    const cardPrev = document.getElementById('card-prev')!;
    const cardToggle = document.getElementById('card-toggle')!;
    const cardNext = document.getElementById('card-next')!;

    const origMoveBeforeDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'moveBefore');
    const origInsertBefore = Node.prototype.insertBefore;
    const moveBeforeCalls: Array<{ parentClass: string; parentId: string; nodeId: string }> = [];
    const cardInsertBeforeFallbacks: Array<{ parentId: string; nodeId: string }> = [];

    Object.defineProperty(HTMLElement.prototype, 'moveBefore', {
      configurable: true,
      writable: true,
      value: function (this: HTMLElement, node: Node, ref: Node | null) {
        if (node instanceof HTMLElement && node.tagName.toUpperCase() === 'YTD-RICH-ITEM-RENDERER') {
          moveBeforeCalls.push({
            parentClass: this.className || '',
            parentId: this.id || '',
            nodeId: node.id,
          });
        }
        return origInsertBefore.call(this, node, ref);
      },
    });

    Node.prototype.insertBefore = function <T extends Node>(
      this: Node,
      node: T,
      ref: Node | null
    ): T {
      if (node instanceof HTMLElement && node.tagName.toUpperCase() === 'YTD-RICH-ITEM-RENDERER') {
        cardInsertBeforeFallbacks.push({
          parentId: this instanceof HTMLElement ? this.id || this.className : '',
          nodeId: node.id,
        });
      }
      return origInsertBefore.call(this, node, ref) as T;
    };

    const scanner = new CardSurfaceScanner({
      surface: 'feed',
      cardSelector: 'ytd-rich-item-renderer',
      mountResolver: () => document.getElementById('mount'),
      onRequestEvaluate: () => {},
    });

    try {
      const makeHl = (hash: string): VideoEvaluationResult => ({
        videoId: 'togVid00002',
        surface: 'feed',
        ruleSetHash: hash,
        topFilter: null,
        topHighlighter: {
          ruleId: 'r-toggle',
          ruleName: 'Topic',
          ruleType: 'highlighter',
          score: 0.94,
          modality: 'exact_text',
          glowColor: '#38bdf8',
        },
        allMatches: [],
        inferenceMs: 1,
        fromCache: false,
      });
      const makeHide = (hash: string): VideoEvaluationResult => ({
        videoId: 'togVid00002',
        surface: 'feed',
        ruleSetHash: hash,
        topFilter: {
          ruleId: 'r-toggle',
          ruleName: 'Topic',
          ruleType: 'filter',
          score: 0.94,
          modality: 'exact_text',
        },
        topHighlighter: null,
        allMatches: [],
        inferenceMs: 1,
        fromCache: false,
      });

      scanner.start('hash-hl-1', true);
      scanner.applyEvaluationResult(makeHl('hash-hl-1'));

      // Repeatedly switch the same rule between Hide and Highlight
      scanner.onRulesOrSettingsUpdated('hash-hide-1', true);
      scanner.applyEvaluationResult(makeHide('hash-hide-1'));
      expect([...gridContents.children].map((el) => el.id)).toEqual([
        'card-prev',
        'card-toggle',
        'card-next',
      ]);
      expect(document.getElementById('ytai-feed-highlight-shelf')).toBeNull();
      expect(cardToggle.querySelector('[data-ytai-role="mask-overlay"]')).not.toBeNull();

      scanner.onRulesOrSettingsUpdated('hash-hl-2', true);
      scanner.applyEvaluationResult(makeHl('hash-hl-2'));
      expect([...gridContents.children].map((el) => el.id)).toEqual(['card-prev', 'card-next']);
      expect(document.querySelectorAll('#ytai-feed-highlight-shelf .ytai-shelf-card')).toHaveLength(1);
      expect(cardToggle.querySelector('[data-ytai-role="mask-overlay"]')).toBeNull();

      scanner.onRulesOrSettingsUpdated('hash-hide-2', true);
      scanner.applyEvaluationResult(makeHide('hash-hide-2'));
      expect([...gridContents.children].map((el) => el.id)).toEqual([
        'card-prev',
        'card-toggle',
        'card-next',
      ]);
      expect(cardToggle.previousElementSibling).toBe(cardPrev);
      expect(cardToggle.nextElementSibling).toBe(cardNext);

      scanner.onRulesOrSettingsUpdated('hash-hl-3', true);
      scanner.applyEvaluationResult(makeHl('hash-hl-3'));
      expect([...gridContents.children].map((el) => el.id)).toEqual(['card-prev', 'card-next']);
      expect(document.querySelectorAll('a[href*="/watch?v=togVid00002"]')).toHaveLength(1);

      // Every single move into .ytai-shelf-native-host and back into #grid-contents used moveBefore, never insertBefore
      expect(cardInsertBeforeFallbacks).toEqual([]);
      expect(moveBeforeCalls).toEqual([
        { parentClass: 'ytai-shelf-native-host', parentId: '', nodeId: 'card-toggle' },
        { parentClass: '', parentId: 'grid-contents', nodeId: 'card-toggle' },
        { parentClass: 'ytai-shelf-native-host', parentId: '', nodeId: 'card-toggle' },
        { parentClass: '', parentId: 'grid-contents', nodeId: 'card-toggle' },
        { parentClass: 'ytai-shelf-native-host', parentId: '', nodeId: 'card-toggle' },
      ]);

      // Fallback duplicate guard: if YouTube stamps a replacement card in #grid-contents while card-toggle is in the shelf,
      // switching to Hide must not leave two duplicate cards in #grid-contents
      const stamped = document.createElement('ytd-rich-item-renderer');
      stamped.id = 'card-stamped';
      stamped.innerHTML = '<a id="video-title-link" href="/watch?v=togVid00002">Toggle Rule Video</a>';
      gridContents.insertBefore(stamped, cardNext);
      scanner.scanNow();

      scanner.onRulesOrSettingsUpdated('hash-hide-3', true);
      scanner.applyEvaluationResult(makeHide('hash-hide-3'));

      expect(document.getElementById('ytai-feed-highlight-shelf')).toBeNull();
      expect([...gridContents.children].map((el) => el.id)).toEqual([
        'card-prev',
        'card-stamped',
        'card-next',
      ]);
      expect(document.querySelectorAll('a[href*="/watch?v=togVid00002"]')).toHaveLength(1);
      expect(stamped.hasAttribute('data-ytai-deduped')).toBe(false);
      expect(stamped.querySelector('[data-ytai-role="mask-overlay"]')).not.toBeNull();
    } finally {
      scanner.stop();
      Node.prototype.insertBefore = origInsertBefore;
      if (origMoveBeforeDesc) {
        Object.defineProperty(HTMLElement.prototype, 'moveBefore', origMoveBeforeDesc);
      } else {
        delete (HTMLElement.prototype as unknown as { moveBefore?: unknown }).moveBefore;
      }
    }
  });
});
