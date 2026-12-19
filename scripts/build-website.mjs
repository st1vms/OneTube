import fs from 'node:fs';
import path from 'node:path';
import { build } from 'vite';

const ROOT = path.resolve('.');
const WEBSITE_DIR = path.join(ROOT, 'website');
const CATALOGS_DIR = path.join(ROOT, 'src/shared/i18n/catalogs');
const OUT_DIR = path.join(ROOT, 'dist/website');
const DEFAULT_SITE_URL = 'https://picalu.app/';

const WEBSITE_LOCALES = [
  { code: 'en', dir: 'ltr', ogLocale: 'en_US' },
  { code: 'es', dir: 'ltr', ogLocale: 'es_ES' },
  { code: 'pt-BR', dir: 'ltr', ogLocale: 'pt_BR' },
  { code: 'pt-PT', dir: 'ltr', ogLocale: 'pt_PT' },
  { code: 'fr', dir: 'ltr', ogLocale: 'fr_FR' },
  { code: 'de', dir: 'ltr', ogLocale: 'de_DE' },
  { code: 'it', dir: 'ltr', ogLocale: 'it_IT' },
  { code: 'nl', dir: 'ltr', ogLocale: 'nl_NL' },
  { code: 'pl', dir: 'ltr', ogLocale: 'pl_PL' },
  { code: 'tr', dir: 'ltr', ogLocale: 'tr_TR' },
  { code: 'ru', dir: 'ltr', ogLocale: 'ru_RU' },
  { code: 'uk', dir: 'ltr', ogLocale: 'uk_UA' },
  { code: 'ja', dir: 'ltr', ogLocale: 'ja_JP' },
  { code: 'ko', dir: 'ltr', ogLocale: 'ko_KR' },
  { code: 'zh-CN', dir: 'ltr', ogLocale: 'zh_CN' },
  { code: 'zh-TW', dir: 'ltr', ogLocale: 'zh_TW' },
  { code: 'vi', dir: 'ltr', ogLocale: 'vi_VN' },
  { code: 'id', dir: 'ltr', ogLocale: 'id_ID' },
  { code: 'hi', dir: 'ltr', ogLocale: 'hi_IN' },
  { code: 'ar', dir: 'rtl', ogLocale: 'ar_AR' },
  { code: 'he', dir: 'rtl', ogLocale: 'he_IL' },
];

const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

function normalizeCustomDomain(rawValue) {
  const trimmed = String(rawValue ?? '').trim().replace(/\.+$/, '').toLowerCase();
  if (!trimmed) return '';
  if (!DOMAIN_RE.test(trimmed) || trimmed.length > 253) {
    throw new Error(
      `[build:website] Invalid CUSTOM_DOMAIN "${rawValue}". Expected a bare hostname such as "picalu.app".`
    );
  }
  return trimmed;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function loadLocaleWebsiteStrings(localeCode) {
  const enWebsite = JSON.parse(fs.readFileSync(path.join(CATALOGS_DIR, 'en/website.json'), 'utf8'));
  if (localeCode === 'en') return enWebsite;
  const targetPath = path.join(CATALOGS_DIR, localeCode, 'website.json');
  if (!fs.existsSync(targetPath)) return null;
  const localized = JSON.parse(fs.readFileSync(targetPath, 'utf8'));
  return { ...enWebsite, ...localized };
}

function getPageUrl(siteUrl, localeCode, page) {
  const pageSuffix = page === 'privacy' ? 'privacy.html' : '';
  return localeCode === 'en' ? `${siteUrl}${pageSuffix}` : `${siteUrl}${localeCode}/${pageSuffix}`;
}

function injectSeoTags(templateHtml, { siteUrl, localeMeta, page, builtLocales, strings }) {
  const isSubdir = localeMeta.code !== 'en';
  const seoPrefix = page === 'privacy' ? 'seo.privacy' : 'seo.landing';
  const title = strings[`${seoPrefix}.title`];
  const description = strings[`${seoPrefix}.description`];
  const ogTitle = strings[`${seoPrefix}.ogTitle`];
  const ogDescription = strings[`${seoPrefix}.ogDescription`];
  const twitterDescription = strings[`${seoPrefix}.twitterDescription`] || ogDescription;
  const pageUrl = getPageUrl(siteUrl, localeMeta.code, page);

  let html = templateHtml.replace(
    /<html\b[^>]*>/i,
    `<html lang="${localeMeta.code}" dir="${localeMeta.dir}" data-theme="dark" data-locale="${localeMeta.code}" data-asset-base="${isSubdir ? '..' : '.'}" data-multi-locale="1">`
  );

  html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtml(title)}</title>`);
  html = html.replace(
    /<meta\s+name="description"[\s\S]*?\/>/i,
    `<meta name="description" content="${escapeHtml(description)}" />`
  );
  html = html.replace(
    /<meta\s+property="og:title"[\s\S]*?\/>/i,
    `<meta property="og:title" content="${escapeHtml(ogTitle)}" />`
  );
  html = html.replace(
    /<meta\s+property="og:description"[\s\S]*?\/>/i,
    `<meta property="og:description" content="${escapeHtml(ogDescription)}" />`
  );
  html = html.replace(
    /<meta\s+property="og:url"[\s\S]*?\/>/i,
    `<meta property="og:url" content="${escapeHtml(pageUrl)}" />`
  );
  html = html.replace(
    /<meta\s+name="twitter:title"[\s\S]*?\/>/i,
    `<meta name="twitter:title" content="${escapeHtml(ogTitle)}" />`
  );
  html = html.replace(
    /<meta\s+name="twitter:description"[\s\S]*?\/>/i,
    `<meta name="twitter:description" content="${escapeHtml(twitterDescription)}" />`
  );

  if (isSubdir) {
    html = html
      .replaceAll('href="./assets/', 'href="../assets/')
      .replaceAll('src="./assets/', 'src="../assets/')
      .replaceAll('href="./favicon.ico"', 'href="../favicon.ico"');
  }

  const alternateOgLocales = builtLocales
    .filter((l) => l.code !== localeMeta.code)
    .map((l) => `    <meta property="og:locale:alternate" content="${l.ogLocale}" />`)
    .join('\n');

  const hreflangLinks = builtLocales
    .map(
      (l) =>
        `    <link rel="alternate" hreflang="${l.code}" href="${escapeHtml(getPageUrl(siteUrl, l.code, page))}" />`
    )
    .concat(
      `    <link rel="alternate" hreflang="x-default" href="${escapeHtml(getPageUrl(siteUrl, 'en', page))}" />`
    )
    .join('\n');

  const seoHeadBlock = [
    `    <link rel="canonical" href="${escapeHtml(pageUrl)}" />`,
    `    <meta property="og:locale" content="${localeMeta.ogLocale}" />`,
    alternateOgLocales,
    hreflangLinks,
  ]
    .filter(Boolean)
    .join('\n');

  html = html.replace('  </head>', `${seoHeadBlock}\n  </head>`);
  return html;
}

function buildSitemapXml(siteUrl, builtLocales) {
  const entries = [];
  for (const page of ['index', 'privacy']) {
    const xDefault = getPageUrl(siteUrl, 'en', page);
    const alternateTags = builtLocales
      .map(
        (alt) =>
          `    <xhtml:link rel="alternate" hreflang="${alt.code}" href="${escapeHtml(getPageUrl(siteUrl, alt.code, page))}" />`
      )
      .concat(
        `    <xhtml:link rel="alternate" hreflang="x-default" href="${escapeHtml(xDefault)}" />`
      )
      .join('\n');

    for (const loc of builtLocales) {
      const locUrl = getPageUrl(siteUrl, loc.code, page);
      const priority = page === 'index' ? (loc.code === 'en' ? '1.0' : '0.9') : '0.6';
      entries.push(
        `  <url>\n    <loc>${escapeHtml(locUrl)}</loc>\n    <priority>${priority}</priority>\n${alternateTags}\n  </url>`
      );
    }
  }

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"\n        xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${entries.join('\n')}\n</urlset>\n`;
}

const PACKAGE_JSON = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const APP_VERSION = String(PACKAGE_JSON.version ?? '').trim();
if (!APP_VERSION) {
  console.error('[build:website] Missing "version" in package.json.');
  process.exit(1);
}

const customDomain = normalizeCustomDomain(process.env.CUSTOM_DOMAIN);
const siteUrl = customDomain ? `https://${customDomain}/` : DEFAULT_SITE_URL;

await build({
  configFile: path.join(WEBSITE_DIR, 'vite.config.ts'),
  plugins: [
    {
      name: 'picalu-html-placeholders-override',
      enforce: 'pre',
      transformIndexHtml(html) {
        return html
          .replaceAll('%SITE_URL%', siteUrl)
          .replaceAll('%APP_VERSION%', APP_VERSION);
      },
    },
  ],
});

const assetsOutDir = path.join(OUT_DIR, 'assets');
fs.mkdirSync(assetsOutDir, { recursive: true });

const staticAssets = [
  ['public/icons/icon32.png', 'icon32.png'],
  ['public/icons/icon128.png', 'icon128.png'],
  ['assets/banner_picalu.jpg', 'banner_picalu.jpg'],
];

for (const [srcRel, destName] of staticAssets) {
  const srcPath = path.join(ROOT, srcRel);
  if (!fs.existsSync(srcPath)) {
    throw new Error(`[build:website] Missing required brand asset: ${srcRel}`);
  }
  fs.copyFileSync(srcPath, path.join(assetsOutDir, destName));
}

const rootFaviconPath = path.join(OUT_DIR, 'favicon.ico');
if (!fs.existsSync(rootFaviconPath)) {
  throw new Error('[build:website] Missing required root favicon.ico in dist/website/');
}

// Discover which locales currently have website.json catalogs so we can emit
// localized static SEO pages + hreflang + sitemap entries for all built locales.
const builtLocales = [];
const localeStringsMap = new Map();
for (const localeMeta of WEBSITE_LOCALES) {
  const strings = loadLocaleWebsiteStrings(localeMeta.code);
  if (strings) {
    builtLocales.push(localeMeta);
    localeStringsMap.set(localeMeta.code, strings);
  }
}

const rootIndexHtml = fs.readFileSync(path.join(OUT_DIR, 'index.html'), 'utf8');
const rootPrivacyHtml = fs.readFileSync(path.join(OUT_DIR, 'privacy.html'), 'utf8');

for (const localeMeta of builtLocales) {
  const strings = localeStringsMap.get(localeMeta.code);
  const localizedIndexHtml = injectSeoTags(rootIndexHtml, {
    siteUrl,
    localeMeta,
    page: 'index',
    builtLocales,
    strings,
  });
  const localizedPrivacyHtml = injectSeoTags(rootPrivacyHtml, {
    siteUrl,
    localeMeta,
    page: 'privacy',
    builtLocales,
    strings,
  });

  if (localeMeta.code === 'en') {
    fs.writeFileSync(path.join(OUT_DIR, 'index.html'), localizedIndexHtml, 'utf8');
    fs.writeFileSync(path.join(OUT_DIR, 'privacy.html'), localizedPrivacyHtml, 'utf8');
  } else {
    const localeDir = path.join(OUT_DIR, localeMeta.code);
    fs.mkdirSync(localeDir, { recursive: true });
    fs.writeFileSync(path.join(localeDir, 'index.html'), localizedIndexHtml, 'utf8');
    fs.writeFileSync(path.join(localeDir, 'privacy.html'), localizedPrivacyHtml, 'utf8');
  }
}

fs.writeFileSync(path.join(OUT_DIR, 'sitemap.xml'), buildSitemapXml(siteUrl, builtLocales), 'utf8');
fs.writeFileSync(
  path.join(OUT_DIR, 'robots.txt'),
  `User-agent: *\nAllow: /\nSitemap: ${siteUrl}sitemap.xml\n`,
  'utf8'
);
fs.writeFileSync(path.join(OUT_DIR, '.nojekyll'), '');

if (customDomain) {
  fs.writeFileSync(path.join(OUT_DIR, 'CNAME'), `${customDomain}\n`, 'utf8');
}

console.log(
  `[build:website] Built v${APP_VERSION} -> ${path.relative(ROOT, OUT_DIR)} (siteUrl=${siteUrl}, locales=${builtLocales.length}, cname=${customDomain || 'none'})`
);
