export function getCleanText(el: Element | null | undefined): string {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

export function isHiddenWithinCard(node: Element, cardEl: Element): boolean {
  let cur: Element | null = node;
  while (cur && cur !== cardEl) {
    if (cur.hasAttribute('hidden')) return true;
    const styleAttr = cur.getAttribute('style');
    if (styleAttr && /display\s*:\s*none/i.test(styleAttr)) return true;
    cur = cur.parentElement;
  }
  return false;
}

export function isElementHiddenByCss(el: Element): boolean {
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return false;
  }
  let cur: Element | null = el;
  while (cur && cur.nodeType === 1) {
    const isCollapsedShelfList =
      cur.classList?.contains('ytai-shelf-grid') || cur.classList?.contains('ytai-shelf-list');
    if (!isCollapsedShelfList) {
      try {
        if (window.getComputedStyle(cur).display === 'none') {
          return true;
        }
      } catch {
        // Ignore computed style failures in detached environments
      }
    }
    if (cur === document.documentElement) break;
    cur = cur.parentElement;
  }
  return false;
}

export function isElementHiddenByCssWithinScope(
  el: Element,
  scopeRoot: Element,
  checkVisualHidden = false
): boolean {
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return false;
  }
  let cur: Element | null = el;
  while (cur && cur.nodeType === 1 && cur !== scopeRoot) {
    try {
      const cs = window.getComputedStyle(cur);
      if (cs.display === 'none') {
        return true;
      }
      if (checkVisualHidden && (cs.visibility === 'hidden' || cs.opacity === '0')) {
        return true;
      }
    } catch {
      // Ignore computed style failures in detached environments
    }
    cur = cur.parentElement;
  }
  return false;
}

export function isNodeVisibleWithinScope(
  node: Element,
  scopeRoot: Element,
  checkVisualHidden = false
): boolean {
  return (
    !isHiddenWithinCard(node, scopeRoot) &&
    !isElementHiddenByCssWithinScope(node, scopeRoot, checkVisualHidden)
  );
}

export function isInsideCustomShelfCard(el: Element): boolean {
  return Boolean(el.closest('.ytai-shelf') && !el.closest('.ytai-shelf-native-host'));
}

export function extractYouTubeThumbVideoId(urlOrStyle: string | null | undefined): string | null {
  if (!urlOrStyle) return null;
  const m = /\/(?:vi(?:_webp)?|an_webp)\/([a-zA-Z0-9_-]{11})\//.exec(urlOrStyle);
  return m ? m[1] : null;
}

export const AD_STRUCTURAL_ELEMENT_SELECTOR = [
  'ytd-ad-slot-renderer',
  'ytw-ad-slot-renderer',
  'ytd-in-feed-ad-layout-renderer',
  'ytd-promoted-video-renderer',
  'ytd-compact-promoted-video-renderer',
  'ytd-compact-promoted-item-renderer',
  'ytd-promoted-sparkles-web-renderer',
  'ytd-promoted-sparkles-text-search-renderer',
  'ytd-text-image-no-button-layout-renderer',
  'ytd-display-ad-renderer',
  'ytd-companion-slot-renderer',
  'ytd-action-companion-ad-renderer',
  'ytd-image-companion-ad-renderer',
  'ytd-brand-video-singleton-renderer',
  'ytd-video-display-full-buttoned-layout-renderer',
  'ytd-search-pyv-renderer',
  'ytd-ad-inline-playback-meta-block',
  'ad-badge-view-model',
  'yt-ad-badge-view-model',
  'ytw-ad-badge-view-model',
  'feed-ad-metadata-view-model',
  'ytw-feed-ad-metadata-view-model',
  'video-display-full-layout-view-model',
  'video-display-full-buttoned-layout-view-model',
  '[typography="ad-badge-view-model"]',
  '.badge-style-type-ad',
  '#ad-badge',
  '[class^="ad-badge"]',
  '[class*=" ad-badge"]',
  '[class*="yt-ad-badge"]',
  '[class*="ytAdBadge"]',
  '[class*="AdBadgeViewModel"]',
].join(', ');

export const GENERIC_AD_CTA_TITLE_REGEX =
  /^(?:guarda|watch|play|riproduci|apri|open|sponsored|sponsorizzato|ad|annuncio)$/i;

export const SHORTS_AD_ARIA_LABELS: ReadonlySet<string> = new Set([
  'sponsored',
  'sponsorizzato',
  'anzeige',
  'gesponsert',
  'werbung',
  'gesponsord',
  'advertentie',
  'sponsorisé',
  'sponsorise',
  'annonce',
  'publicité',
  'patrocinado',
  'anuncio',
  'anúncio',
  'publicidad',
  'annuncio',
  'promoted',
  'reklama',
  'sponsorowane',
  'sponsoreret',
  'sponsrad',
  'sponsorisert',
  'annonse',
  'mainos',
  'sponsorlu',
  'sponzorováno',
  'sponzorirano',
  'hirdetés',
  'реклама',
  'оголошення',
  'διαφήμιση',
  'מודעה',
  'スポンサー',
  '広告',
  '광고',
  '贊助',
  '赞助',
  '廣告',
  '广告',
  'إعلان',
  'ممول',
  'प्रायोजित',
  'विज्ञापन',
  'โฆษณา',
  'quảng cáo',
  'được tài trợ',
  'iklan',
  'bersponsor',
]);

export const SPONSORED_BADGE_TEXT_REGEX =
  /^(?:sponsored(?:\s+ad)?|sponsorizzato|anzeige|gesponsert|werbung|gesponsord|advertentie|sponsoris[eé]|annonce|publicit[eé]|patrocinado|an[uú]ncio|publicidad|promoted|annuncio|sponsoreret|sponsrad|sponset|sponsorisert|annonse|annons|mainos|sponsoroitu|sponsorlu|reklam|sponsorowane|reklama|sponzorov[aá]no|sponzorovan[eé]|sponzorirano|hirdet[eé]s|szponzor[aá]lt|sponsorizat|reclam[aă]|реклама|оголошення|спонзорисано|διαφήμιση|χορηγούμενο|מודעה|ממומן|スポンサー|広告|プロモーション|광고|스폰서|贊助|赞助|廣告|广告|إعلان|ممول|محتوى ممول|प्रायोजित|विज्ञापन|โฆษณา|ได้รับการสนับสนุน|được tài trợ|tin tài trợ|quảng cáo|bersponsor|disponsori|iklan|naka-sponsor)(?:\s*[·•|—–-].{0,56})?$/i;

export const SHORT_AD_ONLY_BADGE_REGEX = /^(?:ad|ads)(?:\s*[·•|—–-].{0,56})?$/i;
