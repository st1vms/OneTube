import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { loadContentStylesheet } from './content-styles.mjs';

const args = process.argv.slice(2);
const modeArg = args.find((a) => a.startsWith('--mode='))?.split('=')[1] ?? 'cws';
const shouldZip = args.includes('--zip');
if (modeArg !== 'cws' && modeArg !== 'bundled') {
  console.error(`Invalid --mode=${modeArg}. Expected "cws" or "bundled".`);
  process.exit(1);
}

const ROOT = path.resolve('.');
const SRC = path.resolve('src');
const PACKAGE_JSON = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const APP_VERSION = String(PACKAGE_JSON.version ?? '').trim();
if (!APP_VERSION) {
  console.error('[build] Missing "version" in package.json.');
  process.exit(1);
}
const APP_NAME =
  String(PACKAGE_JSON.name ?? 'picalu')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'picalu';
const MANIFEST_VERSION = APP_VERSION.split('-')[0].split('+')[0];
const VERSION_SLUG = APP_VERSION.replace(/\./g, '_')
  .replace(/[^a-zA-Z0-9_-]+/g, '-')
  .replace(/^-+|-+$/g, '');
const BUILD_NAME = `${APP_NAME}-${modeArg}-v${VERSION_SLUG}`;
const DIST_ROOT = path.resolve(ROOT, 'dist');
const OUT_DIR = path.join(DIST_ROOT, BUILD_NAME);

function copyDirRecursive(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function copyOrtRuntime(destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const candidateDirs = [
    path.join(ROOT, 'node_modules/@huggingface/transformers/dist'),
    path.join(ROOT, 'node_modules/onnxruntime-web/dist'),
  ];
  let copied = 0;
  for (const dir of candidateDirs) {
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir)) {
      if (
        (file.startsWith('ort-wasm') && (file.endsWith('.wasm') || file.endsWith('.mjs'))) ||
        file === 'ort-wasm-simd-threaded.jsep.wasm' ||
        file === 'ort-wasm-simd-threaded.jsep.mjs'
      ) {
        const target = path.join(destDir, file);
        if (!fs.existsSync(target)) {
          fs.copyFileSync(path.join(dir, file), target);
          copied++;
        }
      }
    }
  }
  console.log(`[build] Copied ${copied} ONNX Runtime Web WASM/MJS files to ${path.relative(ROOT, destDir)}`);
}

function discoverBundledModels(modelsRoot) {
  const discovered = [];
  if (!fs.existsSync(modelsRoot)) return discovered;
  for (const org of fs.readdirSync(modelsRoot, { withFileTypes: true })) {
    if (!org.isDirectory()) continue;
    const orgDir = path.join(modelsRoot, org.name);
    for (const repo of fs.readdirSync(orgDir, { withFileTypes: true })) {
      if (!repo.isDirectory()) continue;
      discovered.push(`${org.name}/${repo.name}`);
    }
  }
  return discovered;
}

function writeExtensionLocales(outDir) {
  const catalogsRoot = path.join(SRC, 'shared', 'i18n', 'catalogs');
  if (!fs.existsSync(catalogsRoot)) {
    throw new Error(`[build] Missing i18n catalogs directory at ${catalogsRoot}`);
  }

  const localeDirs = fs
    .readdirSync(catalogsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  const contentCommonPrefixes = [
    'app.name',
    'action.',
    'matchReason.',
    'modality.',
    'builtin.hideShortsAds.',
    'builtin.hideNsfw.',
  ];

  const builtLocales = [];
  for (const localeCode of localeDirs) {
    const dir = path.join(catalogsRoot, localeCode);
    const manifestPath = path.join(dir, 'manifest.json');
    const commonPath = path.join(dir, 'common.json');
    const contentPath = path.join(dir, 'content.json');
    if (!fs.existsSync(manifestPath) || !fs.existsSync(commonPath) || !fs.existsSync(contentPath)) {
      continue;
    }

    const manifestJson = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const extDescription = String(manifestJson.extDescription ?? '').trim();
    const actionTitle = String(manifestJson.actionTitle ?? 'Picalu').trim() || 'Picalu';
    if (!extDescription) {
      throw new Error(`[build] Missing extDescription in ${manifestPath}`);
    }
    if (extDescription.length > 132) {
      throw new Error(
        `[build] Manifest description for ${localeCode} exceeds 132 characters (${extDescription.length})`
      );
    }

    const chromeLocale = localeCode.replace(/-/g, '_');
    const chromeLocaleDir = path.join(outDir, '_locales', chromeLocale);
    fs.mkdirSync(chromeLocaleDir, { recursive: true });
    fs.writeFileSync(
      path.join(chromeLocaleDir, 'messages.json'),
      JSON.stringify(
        {
          extDescription: { message: extDescription },
          actionTitle: { message: actionTitle },
        },
        null,
        2
      )
    );

    const commonJson = JSON.parse(fs.readFileSync(commonPath, 'utf8'));
    const contentJson = JSON.parse(fs.readFileSync(contentPath, 'utf8'));
    const mergedContentBundle = {};
    for (const [k, v] of Object.entries(commonJson)) {
      if (contentCommonPrefixes.some((p) => (p.endsWith('.') ? k.startsWith(p) : k === p))) {
        mergedContentBundle[k] = v;
      }
    }
    Object.assign(mergedContentBundle, contentJson);

    const contentBundleDir = path.join(outDir, 'locales', localeCode);
    fs.mkdirSync(contentBundleDir, { recursive: true });
    fs.writeFileSync(
      path.join(contentBundleDir, 'content-bundle.json'),
      JSON.stringify(mergedContentBundle)
    );

    builtLocales.push(localeCode);
  }

  if (!builtLocales.includes('en')) {
    throw new Error('[build] Canonical English (en) locale catalog missing.');
  }
  return builtLocales;
}

function writeManifest(outDir, mode) {
  const hostPermissions = [
    'https://www.youtube.com/*',
    'https://i.ytimg.com/*',
  ];
  if (mode === 'cws') {
    hostPermissions.push(
      'https://huggingface.co/*',
      'https://*.huggingface.co/*',
      'https://*.hf.co/*'
    );
  }

  const manifest = {
    manifest_version: 3,
    name: 'Picalu',
    short_name: 'Picalu',
    default_locale: 'en',
    version: MANIFEST_VERSION,
    ...(MANIFEST_VERSION !== APP_VERSION ? { version_name: APP_VERSION } : {}),
    minimum_chrome_version: '116',
    description: '__MSG_extDescription__',
    icons: {
      16: 'icons/icon16.png',
      32: 'icons/icon32.png',
      48: 'icons/icon48.png',
      128: 'icons/icon128.png',
    },
    action: {
      default_title: '__MSG_actionTitle__',
      default_popup: 'ui/popup/index.html',
      default_icon: {
        16: 'icons/icon16.png',
        32: 'icons/icon32.png',
        48: 'icons/icon48.png',
      },
    },
    options_ui: {
      page: 'ui/dashboard/index.html',
      open_in_tab: true,
    },
    background: {
      service_worker: 'background/sw.js',
      type: 'module',
    },
    permissions: ['storage', 'offscreen', 'unlimitedStorage', 'declarativeNetRequestWithHostAccess'],
    host_permissions: hostPermissions,
    content_security_policy: {
      extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
    },
    cross_origin_embedder_policy: {
      value: 'credentialless',
    },
    cross_origin_opener_policy: {
      value: 'same-origin',
    },
    content_scripts: [
      {
        matches: ['https://www.youtube.com/*'],
        js: ['content/main-world.js'],
        run_at: 'document_start',
        world: 'MAIN',
      },
      {
        matches: ['https://www.youtube.com/*'],
        js: ['content/isolated.js'],
        css: ['content/styles.css'],
        run_at: 'document_start',
        world: 'ISOLATED',
      },
    ],
  };

  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
}

async function runBuild() {
  console.log(`[build] Starting ${modeArg.toUpperCase()} build -> ${path.relative(ROOT, OUT_DIR)}`);
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const defineGlobals = {
    __BUILD_MODE__: JSON.stringify(modeArg),
  };

  // 1. HTML pages (Popup, Dashboard, Offscreen)
  await build({
    configFile: false,
    root: SRC,
    base: '',
    plugins: [react()],
    define: defineGlobals,
    build: {
      outDir: OUT_DIR,
      emptyOutDir: false,
      sourcemap: false,
      target: 'es2022',
      rollupOptions: {
        input: {
          popup: path.join(SRC, 'ui/popup/index.html'),
          dashboard: path.join(SRC, 'ui/dashboard/index.html'),
          offscreen: path.join(SRC, 'offscreen/offscreen.html'),
        },
      },
    },
  });

  // 2. Service Worker (ES module, single bundle)
  await build({
    configFile: false,
    root: ROOT,
    define: defineGlobals,
    build: {
      outDir: OUT_DIR,
      emptyOutDir: false,
      sourcemap: false,
      target: 'es2022',
      lib: {
        entry: path.join(SRC, 'background/sw.ts'),
        formats: ['es'],
        fileName: () => 'background/sw.js',
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });

  // 3. Offscreen Inference Web Worker (ES module, without base64-inlining .wasm assets)
  await build({
    configFile: false,
    root: ROOT,
    base: '',
    define: defineGlobals,
    build: {
      outDir: OUT_DIR,
      emptyOutDir: false,
      sourcemap: false,
      target: 'es2022',
      assetsInlineLimit: 0,
      rollupOptions: {
        input: {
          'offscreen/inference.worker': path.join(SRC, 'offscreen/inference.worker.ts'),
        },
        output: {
          format: 'es',
          entryFileNames: '[name].js',
          chunkFileNames: 'offscreen/chunks/[name]-[hash].js',
          assetFileNames: 'ort/[name][extname]',
        },
      },
    },
  });

  // 4. Content Isolated Script (classic IIFE)
  await build({
    configFile: false,
    root: ROOT,
    define: defineGlobals,
    build: {
      outDir: OUT_DIR,
      emptyOutDir: false,
      sourcemap: false,
      target: 'es2022',
      lib: {
        entry: path.join(SRC, 'content/isolated.ts'),
        name: 'PicaluIsolated',
        formats: ['iife'],
        fileName: () => 'content/isolated.js',
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });

  // 5. Content MAIN-World Bridge (classic IIFE)
  await build({
    configFile: false,
    root: ROOT,
    define: defineGlobals,
    build: {
      outDir: OUT_DIR,
      emptyOutDir: false,
      sourcemap: false,
      target: 'es2022',
      lib: {
        entry: path.join(SRC, 'content/main-world.ts'),
        name: 'PicaluMainWorld',
        formats: ['iife'],
        fileName: () => 'content/main-world.js',
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });

  // Concatenate ordered content stylesheet partials
  fs.mkdirSync(path.join(OUT_DIR, 'content'), { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'content/styles.css'), loadContentStylesheet(ROOT), 'utf8');

  // Copy icons
  copyDirRecursive(path.join(ROOT, 'public/icons'), path.join(OUT_DIR, 'icons'));

  // Copy local ONNX Runtime Web WASM binaries
  copyOrtRuntime(path.join(OUT_DIR, 'ort'));

  // Copy local pre-downloaded models in bundled mode
  let bundledModels = [];
  if (modeArg === 'bundled') {
    const modelsSrc = path.join(ROOT, 'models');
    bundledModels = discoverBundledModels(modelsSrc);
    if (bundledModels.length === 0) {
      console.warn(
        '[build] Warning: ./models/ is empty. Run `npm run fetch-models` before `npm run build:bundled` to embed offline model weights.'
      );
    } else {
      copyDirRecursive(modelsSrc, path.join(OUT_DIR, 'models'));
      console.log(`[build] Embedded bundled models: ${bundledModels.join(', ')}`);
    }
  }

  // Copy mandatory legal notices & third-party license attributions into every distribution.
  // Bundled builds distribute EmbeddingGemma-300M weights and therefore also ship a full copy of
  // the Gemma Terms of Use (required by Gemma Terms of Use Section 3.1).
  const legalFiles =
    modeArg === 'bundled'
      ? ['NOTICE', 'THIRD_PARTY_LICENSES.txt', 'GEMMA_TERMS_OF_USE.txt']
      : ['NOTICE', 'THIRD_PARTY_LICENSES.txt'];
  for (const legalFile of legalFiles) {
    const srcPath = path.join(ROOT, legalFile);
    if (!fs.existsSync(srcPath)) {
      throw new Error(`[build] Missing required legal file at ${srcPath}`);
    }
    fs.copyFileSync(srcPath, path.join(OUT_DIR, legalFile));
  }

  writeManifest(OUT_DIR, modeArg);
  const builtLocales = writeExtensionLocales(OUT_DIR);
  console.log(`[build] Generated _locales & content bundles for ${builtLocales.length} locale(s)`);
  fs.writeFileSync(
    path.join(OUT_DIR, 'build-meta.json'),
    JSON.stringify(
      {
        version: APP_VERSION,
        mode: modeArg,
        builtAt: new Date().toISOString(),
        bundledModels,
        locales: builtLocales,
      },
      null,
      2
    )
  );

  console.log(`[build] Completed ${modeArg.toUpperCase()} extension in ${path.relative(ROOT, OUT_DIR)}`);

  if (shouldZip) {
    const zipName = `${BUILD_NAME}.zip`;
    const zipPath = path.join(DIST_ROOT, zipName);
    if (fs.existsSync(zipPath)) {
      fs.rmSync(zipPath);
    }
    execFileSync('zip', ['-rq', zipPath, '.'], { cwd: OUT_DIR });
    console.log(`[build] Packaged ${modeArg.toUpperCase()} archive -> ${path.relative(ROOT, zipPath)}`);
  }
}

runBuild().catch((err) => {
  console.error('[build] Failed:', err);
  process.exit(1);
});
