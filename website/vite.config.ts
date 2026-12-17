import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const WEBSITE_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(WEBSITE_DIR, '..');
const PACKAGE_JSON = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
const APP_VERSION = String(PACKAGE_JSON.version ?? '').trim();
if (!APP_VERSION) {
  throw new Error('[website/vite.config] Missing "version" in package.json.');
}
const DEFAULT_SITE_URL = 'https://picalu.app/';

const DEV_BRAND_ASSETS: Record<string, { filePath: string; contentType: string }> = {
  '/assets/icon32.png': {
    filePath: path.join(ROOT_DIR, 'public/icons/icon32.png'),
    contentType: 'image/png',
  },
  '/assets/icon128.png': {
    filePath: path.join(ROOT_DIR, 'public/icons/icon128.png'),
    contentType: 'image/png',
  },
  '/assets/banner_picalu.jpg': {
    filePath: path.join(ROOT_DIR, 'assets/banner_picalu.jpg'),
    contentType: 'image/jpeg',
  },
};

function brandAssetsDevPlugin(): Plugin {
  return {
    name: 'picalu-brand-assets-dev',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawUrl = (req.url ?? '').split('?')[0];
        const asset = DEV_BRAND_ASSETS[rawUrl];
        if (!asset || !fs.existsSync(asset.filePath)) {
          next();
          return;
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', asset.contentType);
        fs.createReadStream(asset.filePath).pipe(res);
      });
    },
  };
}

function htmlPlaceholderFallbackPlugin(): Plugin {
  return {
    name: 'picalu-html-placeholders-fallback',
    transformIndexHtml(html) {
      return html
        .replaceAll('%SITE_URL%', DEFAULT_SITE_URL)
        .replaceAll('%APP_VERSION%', APP_VERSION);
    },
  };
}

export default defineConfig({
  root: WEBSITE_DIR,
  base: './',
  plugins: [react(), brandAssetsDevPlugin(), htmlPlaceholderFallbackPlugin()],
  server: {
    fs: {
      allow: [ROOT_DIR],
    },
  },
  build: {
    outDir: path.join(ROOT_DIR, 'dist/website'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: path.join(WEBSITE_DIR, 'index.html'),
        privacy: path.join(WEBSITE_DIR, 'privacy.html'),
      },
    },
  },
});
