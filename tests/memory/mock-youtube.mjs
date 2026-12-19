import zlib from 'node:zlib';

const MAIN_WORLD_CHANNEL = 'ytai-main-world-bridge-v1';

// Minimal CRC32 table for valid synthetic PNG thumbnail generation
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

const pngCache = new Map();

/**
 * Generates a valid, deterministic RGB PNG image seeded by `seedStr`
 * so ONNX/SigLIP 2 vision preprocessing decodes real non-blank pixels offline.
 */
export function makeSyntheticThumbnailPng(seedStr, width = 160, height = 90) {
  const bucket = String(seedStr || 'default').slice(-2);
  const cacheKey = `${bucket}:${width}x${height}`;
  const cached = pngCache.get(cacheKey);
  if (cached) return cached;

  let hash = 2166136261;
  for (let i = 0; i < bucket.length; i++) {
    hash ^= bucket.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  const baseR = 40 + (hash % 180);
  const baseG = 40 + ((hash >>> 8) % 180);
  const baseB = 40 + ((hash >>> 16) % 180);

  const rowStride = 1 + width * 3;
  const raw = Buffer.alloc(rowStride * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * rowStride;
    raw[rowStart] = 0; // filter type None
    for (let x = 0; x < width; x++) {
      const px = rowStart + 1 + x * 3;
      const stripe = ((x >> 4) + (y >> 4)) & 1;
      raw[px] = stripe ? baseR : (baseR + 60) & 0xff;
      raw[px + 1] = stripe ? baseG : (baseG + 45) & 0xff;
      raw[px + 2] = stripe ? baseB : (baseB + 70) & 0xff;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 1 });
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  pngCache.set(cacheKey, png);
  return png;
}

/**
 * Generates a deterministic 11-char YouTube-like video ID.
 */
export function makeVideoId(prefix, index) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';
  const raw = `${prefix}${String(index).padStart(8, '0')}`;
  let out = '';
  for (let i = 0; i < 11; i++) {
    const ch = raw[i];
    if (ch && alphabet.includes(ch)) {
      out += ch;
    } else {
      out += alphabet[(i * 13 + index) % alphabet.length];
    }
  }
  return out;
}

function buildMockWatchHtml(videoId, meta = {}) {
  const title = meta.title || `Mock Video ${videoId}`;
  const author = meta.channelName || 'Mock Creator';
  const shortDescription =
    meta.description ||
    `Detailed description for ${title}. Topics covered: ${meta.tags?.join(', ') || 'general discussion'}.`;
  const keywords = meta.tags || ['tutorial', 'overview'];
  const category = meta.category || 'Science & Technology';

  const playerResponse = {
    videoDetails: {
      videoId,
      title,
      author,
      shortDescription,
      keywords,
      isLiveContent: false,
    },
    microformat: {
      playerMicroformatRenderer: {
        category,
        title: { simpleText: title },
        ownerChannelName: author,
      },
    },
    captions: {
      playerCaptionsTracklistRenderer: {
        captionTracks: [
          {
            baseUrl: `https://www.youtube.com/api/timedtext?v=${videoId}&lang=en&fmt=json3`,
            languageCode: 'en',
            name: { simpleText: 'English' },
          },
        ],
      },
    },
  };

  return `<!doctype html><html><head><title>${title} - YouTube</title></head><body><script>var ytInitialPlayerResponse = ${JSON.stringify(playerResponse)};</script></body></html>`;
}

function buildMockTimedTextJson3(videoId, meta = {}) {
  const transcript =
    meta.captionText ||
    `Welcome back everyone to video ${videoId}. Today we explore engineering concepts and hands-on demos.`;
  return JSON.stringify({
    events: [
      { tStartMs: 1000, dDurationMs: 4000, segs: [{ utf8: transcript }] },
      { tStartMs: 6000, dDurationMs: 4000, segs: [{ utf8: 'Let us walk through the key details step by step.' }] },
    ],
  });
}

function buildMockSpaShellHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>YouTube Mock SPA</title>
  <style>
    body { margin: 0; font-family: sans-serif; background: #0f0f0f; color: #f1f1f1; }
    ytd-browse, ytd-search, ytd-watch-flexy, ytd-shorts { display: block; width: 100%; min-height: 900px; }
    ytd-browse[hidden], ytd-search[hidden], ytd-watch-flexy[hidden], ytd-shorts[hidden] { display: none !important; }
    ytd-rich-grid-renderer { display: block; padding: 16px; }
    #contents.ytd-rich-grid-renderer { display: grid; grid-template-columns: repeat(3, 320px); gap: 16px; }
    ytd-rich-item-renderer, yt-lockup-view-model, ytd-video-renderer, ytd-ad-slot-renderer {
      display: block; position: relative; width: 320px; min-height: 240px; background: #181818; border-radius: 12px; padding: 8px; box-sizing: border-box;
    }
    ytd-compact-video-renderer { display: flex; position: relative; gap: 8px; width: 360px; min-height: 94px; margin-bottom: 8px; background: #181818; padding: 4px; }
    ytd-watch-flexy { display: flex; gap: 16px; padding: 16px; }
    #primary { flex: 1; min-width: 640px; }
    #secondary { width: 400px; }
    #movie_player { position: relative; width: 640px; height: 360px; background: #000; }
    #movie_player video { width: 640px; height: 360px; display: block; }
    #shorts-container { position: relative; width: 420px; height: 740px; margin: 0 auto; overflow-y: auto; }
    ytd-reel-video-renderer, ytd-reel-video-ad-renderer {
      display: block; position: relative; width: 400px; height: 700px; margin-bottom: 20px; background: #151515;
    }
    img { display: block; width: 304px; height: 171px; object-fit: cover; }
    ytd-compact-video-renderer img { width: 168px; height: 94px; }
  </style>
</head>
<body>
  <ytd-app>
    <ytd-browse role="main">
      <yt-chip-cloud-renderer id="chips">
        <yt-chip-cloud-chip-renderer role="tab" aria-selected="true">All</yt-chip-cloud-chip-renderer>
        <yt-chip-cloud-chip-renderer role="tab" aria-selected="false">Tech</yt-chip-cloud-chip-renderer>
        <yt-chip-cloud-chip-renderer role="tab" aria-selected="false">Science</yt-chip-cloud-chip-renderer>
      </yt-chip-cloud-renderer>
      <ytd-rich-grid-renderer>
        <div id="contents" class="ytd-rich-grid-renderer"></div>
      </ytd-rich-grid-renderer>
    </ytd-browse>

    <ytd-search role="main" hidden>
      <ytd-two-column-search-results-renderer>
        <div id="primary">
          <ytd-section-list-renderer>
            <div id="contents"></div>
          </ytd-section-list-renderer>
        </div>
      </ytd-two-column-search-results-renderer>
    </ytd-search>

    <ytd-watch-flexy hidden>
      <div id="primary">
        <div id="movie_player">
          <video class="html5-main-video" muted playsinline></video>
          <div class="ytp-caption-window-container"></div>
        </div>
        <ytd-watch-metadata>
          <div id="title"><h1><yt-formatted-string id="watch-title-text"></yt-formatted-string></h1></div>
          <div id="owner"><ytd-channel-name><a id="watch-channel-link" href="/@mock">Mock Channel</a></ytd-channel-name></div>
        </ytd-watch-metadata>
      </div>
      <div id="secondary">
        <div id="secondary-inner">
          <div id="related">
            <ytd-watch-next-secondary-results-renderer>
              <div id="items"></div>
            </ytd-watch-next-secondary-results-renderer>
          </div>
        </div>
      </div>
    </ytd-watch-flexy>

    <ytd-shorts hidden>
      <div id="shorts-container">
        <div id="shorts-inner-container"></div>
      </div>
    </ytd-shorts>
  </ytd-app>
  <script>
    (function () {
      const MAIN_CHANNEL = ${JSON.stringify(MAIN_WORLD_CHANNEL)};
      let streamCanvas = null;
      let streamRaf = null;
      let streamFrameTick = 0;
      let activeMediaStream = null;

      function clearChildren(el) {
        while (el && el.firstChild) el.removeChild(el.firstChild);
      }

      function createFeedCard(item) {
        if (item.isAd) {
          const ad = document.createElement('ytd-ad-slot-renderer');
          const layout = document.createElement('ytd-in-feed-ad-layout-renderer');
          const badge = document.createElement('span');
          badge.setAttribute('aria-label', 'Sponsored');
          badge.textContent = 'Sponsored';
          const title = document.createElement('a');
          title.id = 'video-title-link';
          title.href = '/watch?v=' + item.videoId;
          title.textContent = item.title;
          layout.appendChild(badge);
          layout.appendChild(title);
          ad.appendChild(layout);
          return ad;
        }

        if (item.modernLockup) {
          const card = document.createElement('yt-lockup-view-model');
          const thumbLink = document.createElement('a');
          thumbLink.href = '/watch?v=' + item.videoId;
          const img = document.createElement('img');
          img.src = 'https://i.ytimg.com/vi/' + item.videoId + '/mqdefault.jpg';
          thumbLink.appendChild(img);
          card.appendChild(thumbLink);

          const meta = document.createElement('yt-lockup-metadata-view-model');
          const h3 = document.createElement('h3');
          const titleLink = document.createElement('a');
          titleLink.className = 'yt-lockup-metadata-view-model__title';
          titleLink.href = '/watch?v=' + item.videoId;
          titleLink.textContent = item.title;
          h3.appendChild(titleLink);
          meta.appendChild(h3);

          const cMeta = document.createElement('yt-content-metadata-view-model');
          const row1 = document.createElement('div');
          row1.className = 'ytContentMetadataViewModelMetadataRow';
          const chLink = document.createElement('a');
          chLink.href = '/@' + (item.channelHandle || 'creator');
          chLink.textContent = item.channelName;
          row1.appendChild(chLink);
          cMeta.appendChild(row1);
          meta.appendChild(cMeta);
          card.appendChild(meta);
          return card;
        }

        const tag = item.searchCard ? 'ytd-video-renderer' : item.sidebarCard ? 'ytd-compact-video-renderer' : 'ytd-rich-item-renderer';
        const card = document.createElement(tag);
        const thumbLink = document.createElement('a');
        thumbLink.id = 'thumbnail';
        thumbLink.href = '/watch?v=' + item.videoId;
        const img = document.createElement('img');
        img.src = 'https://i.ytimg.com/vi/' + item.videoId + '/mqdefault.jpg';
        thumbLink.appendChild(img);
        card.appendChild(thumbLink);

        const titleLink = document.createElement('a');
        titleLink.id = item.sidebarCard ? 'video-title' : 'video-title-link';
        titleLink.href = '/watch?v=' + item.videoId;
        titleLink.textContent = item.title;
        if (item.sidebarCard) {
          const span = document.createElement('span');
          span.id = 'video-title';
          span.textContent = item.title;
          thumbLink.appendChild(span);
        } else {
          card.appendChild(titleLink);
        }

        const chWrap = document.createElement('ytd-channel-name');
        const chLink = document.createElement('a');
        chLink.href = '/@' + (item.channelHandle || 'creator');
        chLink.textContent = item.channelName;
        chWrap.appendChild(chLink);
        card.appendChild(chWrap);

        const menuBtn = document.createElement('button');
        menuBtn.setAttribute('aria-label', 'Action menu');
        menuBtn.textContent = '⋮';
        card.appendChild(menuBtn);
        return card;
      }

      function createShortReel(item, idx, isActive) {
        if (item.isAd) {
          const adReel = document.createElement('ytd-reel-video-ad-renderer');
          adReel.id = String(idx);
          if (isActive) adReel.setAttribute('is-active', '');
          const badge = document.createElement('span');
          badge.setAttribute('aria-label', 'Sponsored');
          badge.textContent = 'Sponsored';
          const title = document.createElement('h2');
          title.textContent = item.title;
          adReel.appendChild(badge);
          adReel.appendChild(title);
          return adReel;
        }
        const reel = document.createElement('ytd-reel-video-renderer');
        reel.id = String(idx);
        reel.setAttribute('data-video-id', item.videoId);
        if (isActive) reel.setAttribute('is-active', '');

        const thumbWrap = document.createElement('div');
        thumbWrap.className = 'reel-video-in-sequence-thumbnail';
        const img = document.createElement('img');
        img.src = 'https://i.ytimg.com/vi/' + item.videoId + '/mqdefault.jpg';
        thumbWrap.appendChild(img);
        reel.appendChild(thumbWrap);

        const overlay = document.createElement('ytd-reel-player-overlay-renderer');
        const titleEl = document.createElement('h2');
        titleEl.className = 'title';
        titleEl.textContent = item.title;
        const chWrap = document.createElement('ytd-channel-name');
        const chA = document.createElement('a');
        chA.href = '/@' + (item.channelHandle || 'shortscreator');
        chA.textContent = item.channelName;
        chWrap.appendChild(chA);
        overlay.appendChild(titleEl);
        overlay.appendChild(chWrap);
        reel.appendChild(overlay);
        return reel;
      }

      function stopCanvasVideoStream() {
        if (streamRaf !== null) {
          cancelAnimationFrame(streamRaf);
          streamRaf = null;
        }
        if (activeMediaStream) {
          for (const track of activeMediaStream.getTracks()) track.stop();
          activeMediaStream = null;
        }
        const video = document.querySelector('#movie_player video.html5-main-video');
        if (video) {
          video.pause();
          video.srcObject = null;
        }
      }

      function startAnimatedVideoStream(seedNum) {
        stopCanvasVideoStream();
        const video = document.querySelector('#movie_player video.html5-main-video');
        if (!video || typeof HTMLCanvasElement.prototype.captureStream !== 'function') return;
        if (!streamCanvas) {
          streamCanvas = document.createElement('canvas');
          streamCanvas.width = 320;
          streamCanvas.height = 180;
        }
        const ctx = streamCanvas.getContext('2d');
        const draw = () => {
          streamFrameTick++;
          if (ctx) {
            const hue = (seedNum * 53 + streamFrameTick * 7) % 360;
            ctx.fillStyle = 'hsl(' + hue + ', 70%, 40%)';
            ctx.fillRect(0, 0, 320, 180);
            ctx.fillStyle = '#ffffff';
            ctx.fillRect((streamFrameTick * 11) % 280, 40, 40, 100);
          }
          streamRaf = requestAnimationFrame(draw);
        };
        draw();
        activeMediaStream = streamCanvas.captureStream(10);
        video.srcObject = activeMediaStream;
        video.play().catch(() => {});
      }

      window.__picaluMock = {
        setRoute(route, urlPath) {
          document.dispatchEvent(new CustomEvent('yt-navigate-start'));
          history.pushState({ route }, '', urlPath);
          const browse = document.querySelector('ytd-browse');
          const search = document.querySelector('ytd-search');
          const watch = document.querySelector('ytd-watch-flexy');
          const shorts = document.querySelector('ytd-shorts');
          if (route !== 'watch') stopCanvasVideoStream();
          browse.hidden = route !== 'feed';
          search.hidden = route !== 'search';
          watch.hidden = route !== 'watch';
          shorts.hidden = route !== 'shorts';
          document.dispatchEvent(new CustomEvent('yt-navigate-finish'));
          document.dispatchEvent(new CustomEvent('yt-page-data-updated'));
        },

        populateFeed(items, opts = {}) {
          const isSearch = opts.mode === 'search';
          const container = isSearch
            ? document.querySelector('ytd-search ytd-section-list-renderer > #contents')
            : document.querySelector('ytd-browse ytd-rich-grid-renderer > #contents');
          if (!container) return 0;
          if (opts.clearFirst) clearChildren(container);
          const frag = document.createDocumentFragment();
          for (const item of items) {
            frag.appendChild(createFeedCard({ ...item, searchCard: isSearch }));
          }
          container.appendChild(frag);
          return container.children.length;
        },

        clickFilterChip(index) {
          const chips = document.querySelectorAll('yt-chip-cloud-chip-renderer');
          chips.forEach((c, i) => c.setAttribute('aria-selected', i === index ? 'true' : 'false'));
          const target = chips[index];
          if (target) target.click();
        },

        populateShorts(items, opts = {}) {
          const container = document.querySelector('#shorts-inner-container');
          if (!container) return 0;
          if (opts.clearFirst) clearChildren(container);
          const activeIdx = opts.activeIndex ?? 0;
          const baseIdx = container.children.length;
          const frag = document.createDocumentFragment();
          items.forEach((item, i) => {
            frag.appendChild(createShortReel(item, baseIdx + i, baseIdx + i === activeIdx));
          });
          container.appendChild(frag);

          // Notify MAIN-world bridge protocol with Shorts sequence + metadata
          window.postMessage(
            {
              channel: MAIN_CHANNEL,
              type: 'SHORTS_SEQUENCE',
              items: items
                .filter((it) => !it.isAd)
                .map((it, idx) => ({
                  videoId: it.videoId,
                  title: it.title,
                  channelName: it.channelName,
                  sequenceIndex: baseIdx + idx,
                })),
            },
            window.location.origin
          );
          for (const it of items) {
            if (it.isAd) continue;
            window.postMessage(
              {
                channel: MAIN_CHANNEL,
                type: 'SHORTS_VIDEO_META',
                videoId: it.videoId,
                title: it.title,
                channelName: it.channelName,
                description: it.description || ('Short description for ' + it.title),
                tags: it.tags || ['shorts'],
                category: it.category || 'Entertainment',
                metadataFromPage: true,
              },
              window.location.origin
            );
          }
          return container.children.length;
        },

        activateShort(index) {
          const container = document.querySelector('#shorts-inner-container');
          if (!container) return null;
          const reels = Array.from(container.children);
          let activeVid = null;
          reels.forEach((el, i) => {
            if (i === index) {
              el.setAttribute('is-active', '');
              activeVid = el.getAttribute('data-video-id');
            } else {
              el.removeAttribute('is-active');
            }
          });
          if (activeVid) {
            history.replaceState({ short: activeVid }, '', '/shorts/' + activeVid);
            document.dispatchEvent(new CustomEvent('yt-navigate-finish'));
          }
          const scroller = document.querySelector('#shorts-container');
          if (scroller) {
            scroller.scrollTop = index * 720;
            scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
          }
          window.dispatchEvent(new Event('scroll'));
          return activeVid;
        },

        mountWatchVideo(item, sidebarItems, opts = {}) {
          this.setRoute('watch', '/watch?v=' + item.videoId);
          const titleEl = document.querySelector('#watch-title-text');
          const chEl = document.querySelector('#watch-channel-link');
          if (titleEl) titleEl.textContent = item.title;
          if (chEl) {
            chEl.textContent = item.channelName;
            chEl.setAttribute('href', '/@' + (item.channelHandle || 'creator'));
          }
          const capContainer = document.querySelector('.ytp-caption-window-container');
          if (capContainer) clearChildren(capContainer);

          const sidebar = document.querySelector('#related ytd-watch-next-secondary-results-renderer #items');
          if (sidebar) {
            clearChildren(sidebar);
            const frag = document.createDocumentFragment();
            for (const s of sidebarItems || []) {
              frag.appendChild(createFeedCard({ ...s, sidebarCard: true }));
            }
            sidebar.appendChild(frag);
          }

          if (opts.animateVideo) {
            startAnimatedVideoStream(opts.seedNum || 1);
          } else {
            stopCanvasVideoStream();
          }

          window.postMessage(
            {
              channel: MAIN_CHANNEL,
              type: 'SHORTS_VIDEO_META',
              videoId: item.videoId,
              title: item.title,
              channelName: item.channelName,
              description: item.description || ('Watch description for ' + item.title),
              tags: item.tags || ['video'],
              category: item.category || 'Science & Technology',
              metadataFromPage: true,
            },
            window.location.origin
          );
        },

        emitWatchCaptions(videoId, lines) {
          window.postMessage(
            {
              channel: MAIN_CHANNEL,
              type: 'CAPTION_TRACKS',
              videoId,
              tracks: [
                {
                  baseUrl: 'https://www.youtube.com/api/timedtext?v=' + videoId + '&lang=en&fmt=json3',
                  languageCode: 'en',
                  name: 'English',
                },
              ],
            },
            window.location.origin
          );
          const events = (lines || []).map((text, idx) => ({
            tStartMs: idx * 2000,
            dDurationMs: 1800,
            segs: [{ utf8: text }],
          }));
          window.postMessage(
            {
              channel: MAIN_CHANNEL,
              type: 'CAPTION_PAYLOAD',
              videoId,
              format: 'json3',
              rawPayload: JSON.stringify({ events }),
            },
            window.location.origin
          );
        },

        emitLiveCaption(text) {
          const container = document.querySelector('.ytp-caption-window-container');
          if (!container) return;
          clearChildren(container);
          const seg = document.createElement('span');
          seg.className = 'ytp-caption-segment';
          seg.textContent = text;
          container.appendChild(seg);
        },

        stopVideoStream() {
          stopCanvasVideoStream();
        },
      };
    })();
  </script>
</body>
</html>`;
}

/**
 * Installs deterministic offline route handlers on BOTH the Playwright BrowserContext
 * (for YouTube page navigations & images) AND the Extension Service Worker CDP Fetch domain
 * (for Pass 2 background metadata, captions, and thumbnail fetches).
 */
export async function installMockYouTubeNetwork({ context, inspector, extensionId }) {
  const videoMetaRegistry = new Map();

  function registerVideoMeta(items) {
    for (const item of items) {
      if (item && item.videoId) {
        videoMetaRegistry.set(item.videoId, item);
      }
    }
  }

  function resolveMockResponse(urlStr) {
    let url;
    try {
      url = new URL(urlStr);
    } catch {
      return null;
    }

    if (url.hostname === 'i.ytimg.com' || url.hostname === 'yt3.ggpht.com') {
      const match = /\/vi(?:_webp)?\/([a-zA-Z0-9_-]{11})\//.exec(url.pathname);
      const vid = match ? match[1] : url.pathname;
      return {
        status: 200,
        contentType: 'image/png',
        body: makeSyntheticThumbnailPng(vid),
      };
    }

    if (url.hostname === 'www.youtube.com') {
      if (url.pathname === '/api/timedtext') {
        const vid = url.searchParams.get('v') || 'mock0000001';
        return {
          status: 200,
          contentType: 'application/json',
          body: buildMockTimedTextJson3(vid, videoMetaRegistry.get(vid)),
        };
      }
      if (url.pathname.startsWith('/youtubei/v1/next')) {
        return {
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ contents: {} }),
        };
      }
      if (url.pathname === '/watch') {
        const vid = url.searchParams.get('v') || 'mock0000001';
        return {
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: buildMockWatchHtml(vid, videoMetaRegistry.get(vid)),
        };
      }
      // SPA document entry
      return {
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: buildMockSpaShellHtml(),
      };
    }

    return null;
  }

  // Intercept page-level requests (document navigation, thumbnails, etc.)
  await context.route(/^https:\/\/(?:www\.youtube\.com|i\.ytimg\.com|yt3\.ggpht\.com)\//, (route) => {
    const req = route.request();
    const urlStr = req.url();
    // Always serve full mock SPA HTML for top-level document navigations
    if (req.resourceType() === 'document' && urlStr.startsWith('https://www.youtube.com/')) {
      return route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: buildMockSpaShellHtml(),
      });
    }
    const res = resolveMockResponse(urlStr);
    if (res) {
      return route.fulfill({
        status: res.status,
        contentType: res.contentType,
        body: res.body,
      });
    }
    return route.abort();
  });

  // Also intercept Extension Service Worker background fetches (Pass 2 metadata/captions/thumbnails)
  const detachSwFetch = await inspector.attachServiceWorkerFetchInterceptor(
    extensionId,
    async (request) => resolveMockResponse(request.url)
  );

  return {
    registerVideoMeta,
    async dispose() {
      if (detachSwFetch) await detachSwFetch();
    },
  };
}
