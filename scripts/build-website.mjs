import fs from 'node:fs';
import path from 'node:path';
import { build } from 'vite';

const ROOT = path.resolve('.');
const WEBSITE_DIR = path.join(ROOT, 'website');
const OUT_DIR = path.join(ROOT, 'dist/website');
const DEFAULT_SITE_URL = 'https://st1vms.github.io/Picalu/';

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

fs.writeFileSync(path.join(OUT_DIR, '.nojekyll'), '');

if (customDomain) {
  fs.writeFileSync(path.join(OUT_DIR, 'CNAME'), `${customDomain}\n`, 'utf8');
}

console.log(
  `[build:website] Built v${APP_VERSION} -> ${path.relative(ROOT, OUT_DIR)} (siteUrl=${siteUrl}, cname=${customDomain || 'none'})`
);
