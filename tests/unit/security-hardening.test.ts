import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseYouTubeWatchHtml } from '../../src/background/fetcher';
import { upgradeCustomCardChannelLink } from '../../src/content/renderers/shelf/custom-card-renderer';
import { parseXmlCaptions } from '../../src/offscreen/caption-parser';
import { readBuildMeta } from '../../src/offscreen/model-loader';
import { extractVerifiedMusicCategoryFromInitialData } from '../../src/shared/description-utils';
import { getEnglishNamespace, loadNamespace, type I18nNamespace } from '../../src/shared/i18n/loader';
import { normalizeSupportedLocale, type SupportedLocale } from '../../src/shared/i18n/locales';
import {
  sanitizeYouTubeMediaUrl,
  sanitizeYouTubeNavigationUrl,
} from '../../src/shared/url-safety';
import { detectInitialSiteLocale } from '../../website/src/useSiteLocale';

describe('Security Hardening Regressions', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('Single-pass entity decoding & tag stripping', () => {
    it('decodes XML entities in a single pass without double-unescaping', () => {
      const xml =
        `<transcript><text start="1.0" dur="2.0">Rock &amp; Roll &amp;lt;script&amp;gt; &amp;#39;test&#39;</text></transcript>`;
      const cues = parseXmlCaptions(xml);
      expect(cues).toHaveLength(1);
      expect(cues[0].text).toBe("Rock & Roll &lt;script&gt; &#39;test'");
    });

    it('prevents nested tag injection while preserving <s> word joins in format="3" XML', () => {
      const injectedXml =
        `<timedtext format="3"><body><p t="100" d="2000"><scr<s>ipt>alert(1)</scr<s>ipt><s>don</s><s>&#39;t</s></p></body></timedtext>`;
      const cues = parseXmlCaptions(injectedXml);
      expect(cues).toHaveLength(1);
      expect(cues[0].text).not.toContain('<script');
      expect(cues[0].text).toContain("don't");
    });

    it('decodes HTML meta attribute entities in a single pass without double-unescaping', () => {
      const html = `<!doctype html><html><head>
        <meta name="title" content="Rock &amp;amp; Roll &amp;lt;demo&amp;gt;">
      </head><body></body></html>`;
      const parsed = parseYouTubeWatchHtml(html);
      expect(parsed.title).toBe('Rock &amp; Roll &lt;demo&gt;');
    });
  });

  describe('URL host validation (anti-spoofing)', () => {
    const buildMusicFooterInitialData = (url: string) => ({
      horizontalCardListRenderer: {
        cards: [
          {
            videoAttributeViewModel: {
              title: 'Gurenge',
              subtitle: 'LiSA',
            },
          },
        ],
        footerButton: {
          url,
        },
      },
    });

    it('accepts official music.youtube.com and relative /music/ URLs', () => {
      expect(
        extractVerifiedMusicCategoryFromInitialData(
          buildMusicFooterInitialData('https://music.youtube.com/watch?v=abc'),
          'LiSA - Gurenge',
          'LiSA'
        )
      ).toBe('Music');

      expect(
        extractVerifiedMusicCategoryFromInitialData(
          buildMusicFooterInitialData('/music/track/123'),
          'LiSA - Gurenge',
          'LiSA'
        )
      ).toBe('Music');
    });

    it('rejects spoofed hostnames and query-string music.youtube.com substrings', () => {
      expect(
        extractVerifiedMusicCategoryFromInitialData(
          buildMusicFooterInitialData('https://evil.com/?next=music.youtube.com'),
          'LiSA - Gurenge',
          'LiSA'
        )
      ).toBeNull();

      expect(
        extractVerifiedMusicCategoryFromInitialData(
          buildMusicFooterInitialData('https://music.youtube.com.evil.com/watch'),
          'LiSA - Gurenge',
          'LiSA'
        )
      ).toBeNull();
    });
  });

  describe('readBuildMeta same-origin & path enforcement', () => {
    it('refuses cross-origin or unexpected buildMetaUrl paths without calling fetch', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');

      const crossOrigin = await readBuildMeta('https://evil.example.com/build-meta.json');
      expect(crossOrigin).toEqual({ mode: 'cws', bundledModels: [] });

      const wrongPath = await readBuildMeta(new URL('/other.json', self.location.origin).href);
      expect(wrongPath).toEqual({ mode: 'cws', bundledModels: [] });

      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('fetches /build-meta.json when URL is same-origin and path matches', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ mode: 'bundled', bundledModels: ['org/model'] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );

      const meta = await readBuildMeta(new URL('/build-meta.json', self.location.origin).href);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(meta).toEqual({ mode: 'bundled', bundledModels: ['org/model'] });
    });
  });

  describe('i18n catalog loader dynamic dispatch hardening (CodeQL #18)', () => {
    it('falls back safely without throwing for prototype-chain names, traversal strings, or invalid namespaces', async () => {
      const enCommon = getEnglishNamespace('common');
      const untrustedLocales = ['__proto__', 'constructor', 'toString', 'valueOf', '../en', ''];

      for (const badLocale of untrustedLocales) {
        const dict = await loadNamespace(badLocale as SupportedLocale, 'common');
        expect(dict).toBe(enCommon);
      }

      const badNsDict = await loadNamespace('fr', '__proto__' as I18nNamespace);
      expect(badNsDict).toBe(enCommon);
    });

    it('canonicalizes mixed-case locale codes when loading localized catalogs', async () => {
      const dict = await loadNamespace('pt-br' as SupportedLocale, 'dashboard');
      const canonicalDict = await loadNamespace('pt-BR', 'dashboard');
      expect(dict).toBe(canonicalDict);
      expect(dict['sidebar.nav.topics']).toBeTruthy();
    });

    it('canonicalizes ?lang= query values and rejects prototype-chain names in detectInitialSiteLocale', () => {
      const originalHref = window.location.href;
      try {
        window.history.replaceState(null, '', '/?lang=pt-br');
        expect(normalizeSupportedLocale('  PT-br  ')).toBe('pt-BR');
        expect(detectInitialSiteLocale()).toBe('pt-BR');

        window.history.replaceState(null, '', '/?lang=__proto__');
        expect(detectInitialSiteLocale()).toBe('en');

        window.history.replaceState(null, '', '/?lang=toString');
        expect(detectInitialSiteLocale()).toBe('en');
      } finally {
        window.history.replaceState(null, '', originalHref);
      }
    });
  });

  describe('Shelf & bridge YouTube URL sanitization (anti-XSS / open redirect)', () => {
    it('allows only HTTPS YouTube hosts and relative YouTube paths for navigation links', () => {
      expect(sanitizeYouTubeNavigationUrl('https://www.youtube.com/@creator')).toBe(
        'https://www.youtube.com/@creator'
      );
      expect(sanitizeYouTubeNavigationUrl('/@creator')).toBe('https://www.youtube.com/@creator');
      expect(sanitizeYouTubeNavigationUrl('https://music.youtube.com/watch?v=abc12345678')).toBe(
        'https://music.youtube.com/watch?v=abc12345678'
      );

      expect(sanitizeYouTubeNavigationUrl('javascript:alert(1)')).toBeNull();
      expect(sanitizeYouTubeNavigationUrl('JAVASCRIPT:alert(1)')).toBeNull();
      expect(sanitizeYouTubeNavigationUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
      expect(sanitizeYouTubeNavigationUrl('http://www.youtube.com/@creator')).toBeNull();
      expect(sanitizeYouTubeNavigationUrl('https://evil.example/@creator')).toBeNull();
      expect(sanitizeYouTubeNavigationUrl('https://www.youtube.com.evil.example/@creator')).toBeNull();
      expect(sanitizeYouTubeNavigationUrl('//evil.example/@creator')).toBeNull();
      expect(sanitizeYouTubeNavigationUrl('/\\evil.example/@creator')).toBeNull();
    });

    it('allows only HTTPS YouTube CDN hosts for media preview URLs', () => {
      expect(
        sanitizeYouTubeMediaUrl('https://i.ytimg.com/an_webp/abc12345678/mqdefault_6s.webp')
      ).toBe('https://i.ytimg.com/an_webp/abc12345678/mqdefault_6s.webp');
      expect(sanitizeYouTubeMediaUrl('https://yt3.ggpht.com/avatar=s88')).toBe(
        'https://yt3.ggpht.com/avatar=s88'
      );

      expect(sanitizeYouTubeMediaUrl('javascript:alert(1)')).toBeNull();
      expect(sanitizeYouTubeMediaUrl('http://i.ytimg.com/vi/abc/hqdefault.jpg')).toBeNull();
      expect(sanitizeYouTubeMediaUrl('https://evil.example/preview.webp')).toBeNull();
      expect(sanitizeYouTubeMediaUrl('https://i.ytimg.com.evil.example/preview.webp')).toBeNull();
    });

    it('refuses to apply unsafe URLs when upgrading custom shelf card channel links', () => {
      const cardEl = document.createElement('div');
      const channelDiv = document.createElement('div');
      channelDiv.className = 'ytai-shelf-channel';
      channelDiv.textContent = 'Creator';
      cardEl.appendChild(channelDiv);

      upgradeCustomCardChannelLink(cardEl, 'Creator', 'javascript:alert(1)');
      expect(cardEl.querySelector('a')).toBeNull();

      upgradeCustomCardChannelLink(cardEl, 'Creator', 'https://evil.example/@phish');
      expect(cardEl.querySelector('a')).toBeNull();

      upgradeCustomCardChannelLink(cardEl, 'Creator', '/@Creator');
      const link = cardEl.querySelector<HTMLAnchorElement>('a.ytai-shelf-channel--link');
      expect(link).not.toBeNull();
      expect(link?.getAttribute('href')).toBe('https://www.youtube.com/@Creator');

      upgradeCustomCardChannelLink(cardEl, 'Creator', 'javascript:alert(2)');
      expect(link?.getAttribute('href')).toBe('https://www.youtube.com/@Creator');
    });
  });
});
