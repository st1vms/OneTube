import fs from 'node:fs';
import path from 'node:path';
import { build } from 'vite';
import react from '@vitejs/plugin-react';

const ROOT = path.resolve('.');
const SRC = path.resolve('src');
const OUT_FILE = path.join(ROOT, 'THIRD_PARTY_LICENSES.txt');
const CHECK_ONLY = process.argv.includes('--check');

const MIT_FALLBACK_COPYRIGHT = {
  'onnxruntime-web': 'Copyright (c) Microsoft Corporation',
  'onnxruntime-common': 'Copyright (c) Microsoft Corporation',
};

function normalizeRepoUrl(repo) {
  if (!repo) return null;
  const raw = typeof repo === 'string' ? repo : repo.url;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  return raw
    .trim()
    .replace(/^git\+/, '')
    .replace(/^git:\/\//, 'https://')
    .replace(/\.git$/, '');
}

function readRegularFileUtf8(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    if (!fs.fstatSync(fd).isFile()) {
      return null;
    }
    return fs.readFileSync(fd, 'utf8');
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'EISDIR' || err.code === 'ENOTDIR')) {
      return null;
    }
    throw err;
  } finally {
    if (fd !== undefined) {
      fs.closeSync(fd);
    }
  }
}

function readPackageLicenseText(pkgDir, pkgName, spdx) {
  const candidates = ['LICENSE', 'LICENSE.txt', 'LICENSE.md', 'license', 'license.txt', 'License.txt'];
  for (const name of candidates) {
    const full = path.join(pkgDir, name);
    const text = readRegularFileUtf8(full);
    if (text !== null) {
      return text.replace(/^\r?\n+|\s+$/g, '');
    }
  }
  if (spdx === 'MIT') {
    const copyright = MIT_FALLBACK_COPYRIGHT[pkgName] ?? `Copyright (c) ${pkgName} contributors`;
    return [
      'MIT License',
      '',
      copyright,
      '',
      'Permission is hereby granted, free of charge, to any person obtaining a copy',
      'of this software and associated documentation files (the "Software"), to deal',
      'in the Software without restriction, including without limitation the rights',
      'to use, copy, modify, merge, publish, distribute, sublicense, and/or sell',
      'copies of the Software, and to permit persons to whom the Software is',
      'furnished to do so, subject to the following conditions:',
      '',
      'The above copyright notice and this permission notice shall be included in all',
      'copies or substantial portions of the Software.',
      '',
      'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR',
      'IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,',
      'FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE',
      'AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER',
      'LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,',
      'OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN',
      'THE SOFTWARE.',
    ].join('\n');
  }
  throw new Error(`No LICENSE file found for bundled package "${pkgName}" (${spdx}) in ${pkgDir}`);
}

function parseNodeModuleFromPath(filePath) {
  const normalized = filePath.replace(/\\/g, '/');
  const idx = normalized.lastIndexOf('node_modules/');
  if (idx === -1) return null;
  const rest = normalized.slice(idx + 'node_modules/'.length).split('?')[0];
  const parts = rest.split('/');
  if (parts.length === 0 || !parts[0]) return null;
  const pkgName = parts[0].startsWith('@') && parts[1] ? `${parts[0]}/${parts[1]}` : parts[0];
  const pkgDir = path.join(normalized.slice(0, idx), 'node_modules', pkgName);
  return { pkgName, pkgDir, relFile: rest };
}

async function discoverBundledRuntimePackages() {
  const discoveredFilesByPkg = new Map();
  const discoveredPkgDirs = new Map();
  const embeddedNotices = [];

  const recordPackage = (pkgName, pkgDir, relFile) => {
    const resolvedDir = fs.existsSync(path.join(pkgDir, 'package.json'))
      ? pkgDir
      : path.join(ROOT, 'node_modules', pkgName);
    if (!fs.existsSync(path.join(resolvedDir, 'package.json'))) return;
    if (!discoveredFilesByPkg.has(pkgName)) {
      discoveredFilesByPkg.set(pkgName, new Set());
      discoveredPkgDirs.set(pkgName, resolvedDir);
    }
    if (relFile) {
      discoveredFilesByPkg.get(pkgName).add(relFile);
    }
  };

  const trackerPlugin = {
    name: 'onevision-third-party-license-tracker',
    moduleParsed(info) {
      const parsed = parseNodeModuleFromPath(info.id);
      if (parsed) {
        recordPackage(parsed.pkgName, parsed.pkgDir, parsed.relFile);
      }
    },
  };

  const common = {
    configFile: false,
    logLevel: 'silent',
    define: { __BUILD_MODE__: JSON.stringify('cws') },
  };

  // Mirror all 5 Vite builds in scripts/build.mjs with write: false
  await build({
    ...common,
    root: SRC,
    base: '',
    plugins: [react(), trackerPlugin],
    build: {
      write: false,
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

  await build({
    ...common,
    root: ROOT,
    plugins: [trackerPlugin],
    build: {
      write: false,
      sourcemap: false,
      target: 'es2022',
      lib: {
        entry: path.join(SRC, 'background/sw.ts'),
        formats: ['es'],
        fileName: () => 'background/sw.js',
      },
      rollupOptions: { output: { inlineDynamicImports: true } },
    },
  });

  await build({
    ...common,
    root: ROOT,
    base: '',
    plugins: [trackerPlugin],
    build: {
      write: false,
      sourcemap: false,
      target: 'es2022',
      assetsInlineLimit: 0,
      rollupOptions: {
        input: {
          'offscreen/inference.worker': path.join(SRC, 'offscreen/inference.worker.ts'),
        },
        output: { format: 'es' },
      },
    },
  });

  await build({
    ...common,
    root: ROOT,
    plugins: [trackerPlugin],
    build: {
      write: false,
      sourcemap: false,
      target: 'es2022',
      lib: {
        entry: path.join(SRC, 'content/isolated.ts'),
        name: 'OneVisionIsolated',
        formats: ['iife'],
        fileName: () => 'content/isolated.js',
      },
      rollupOptions: { output: { inlineDynamicImports: true } },
    },
  });

  await build({
    ...common,
    root: ROOT,
    plugins: [trackerPlugin],
    build: {
      write: false,
      sourcemap: false,
      target: 'es2022',
      lib: {
        entry: path.join(SRC, 'content/main-world.ts'),
        name: 'OneVisionMainWorld',
        formats: ['iife'],
        fileName: () => 'content/main-world.js',
      },
      rollupOptions: { output: { inlineDynamicImports: true } },
    },
  });

  // Inspect adjacent source maps of pre-bundled dist files (e.g. transformers.web.js, ort.bundle.min.mjs)
  // to uncover sub-packages and third-party license headers compiled into upstream dist bundles.
  const seenEmbeddedGoogleWebgpu = new Set();
  for (const [pkgName, files] of [...discoveredFilesByPkg.entries()]) {
    const pkgDir = discoveredPkgDirs.get(pkgName);
    for (const relFile of files) {
      const subPath = relFile.startsWith(`${pkgName}/`) ? relFile.slice(pkgName.length + 1) : relFile;
      const mapPath = path.join(pkgDir, `${subPath}.map`);
      const rawMap = readRegularFileUtf8(mapPath);
      if (rawMap === null) continue;
      let map;
      try {
        map = JSON.parse(rawMap);
      } catch {
        continue;
      }
      const sources = Array.isArray(map.sources) ? map.sources : [];
      const sourcesContent = Array.isArray(map.sourcesContent) ? map.sourcesContent : [];
      for (let i = 0; i < sources.length; i++) {
        const srcEntry = String(sources[i] ?? '');
        const subMod = srcEntry.match(/node_modules\/(@[^/]+\/[^/]+|[^/]+)/);
        if (subMod) {
          const nestedName = subMod[1];
          const nestedCandidate = path.join(pkgDir, 'node_modules', nestedName);
          const rootCandidate = path.join(ROOT, 'node_modules', nestedName);
          recordPackage(
            nestedName,
            fs.existsSync(path.join(nestedCandidate, 'package.json'))
              ? nestedCandidate
              : rootCandidate,
            `(pre-bundled in ${pkgName})`
          );
        }
        if (srcEntry.includes('3rd-party/')) {
          const content = String(sourcesContent[i] ?? '').slice(0, 600);
          if (/Google LLC/i.test(content) && /Apache License, Version 2\.0/i.test(content)) {
            seenEmbeddedGoogleWebgpu.add(path.basename(srcEntry));
          }
        }
      }
    }
  }

  if (seenEmbeddedGoogleWebgpu.size > 0) {
    embeddedNotices.push({
      title: 'TensorFlow.js WebGPU Operator Utilities (bundled inside onnxruntime-web)',
      copyright: 'Copyright 2019-2021 Google LLC. All Rights Reserved.',
      license: 'Apache License, Version 2.0 (see Section 1 above)',
      files: [...seenEmbeddedGoogleWebgpu].sort(),
    });
  }

  // Ensure packages providing copied ort/*.wasm and ort/*.mjs files are always represented
  for (const ortPkg of ['onnxruntime-web', 'onnxruntime-common']) {
    const dir = path.join(ROOT, 'node_modules', ortPkg);
    if (fs.existsSync(path.join(dir, 'package.json'))) {
      recordPackage(ortPkg, dir, 'ort-wasm runtime');
    }
  }

  const preferredOrder = [
    '@huggingface/transformers',
    '@huggingface/jinja',
    'onnxruntime-web',
    'onnxruntime-common',
    'react',
    'react-dom',
    'scheduler',
  ];

  const sortedNames = [...discoveredPkgDirs.keys()].sort((a, b) => {
    const ia = preferredOrder.indexOf(a);
    const ib = preferredOrder.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b);
  });

  const packages = sortedNames.map((name) => {
    const pkgDir = discoveredPkgDirs.get(name);
    const pj = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
    const notes = [];
    if (name === 'onnxruntime-web') {
      const nestedCommonPkg = path.join(pkgDir, 'node_modules/onnxruntime-common/package.json');
      const nestedCommonRaw = readRegularFileUtf8(nestedCommonPkg);
      if (nestedCommonRaw !== null) {
        const nestedPj = JSON.parse(nestedCommonRaw);
        notes.push(
          `Pre-bundles onnxruntime-common v${nestedPj.version} (MIT) and ships compiled ONNX Runtime WebAssembly binaries (ort/*.wasm, ort/*.mjs).`
        );
      }
      notes.push(
        'Upstream native third-party notices for ONNX Runtime WebAssembly binaries: https://github.com/microsoft/onnxruntime/blob/main/ThirdPartyNotices.txt'
      );
    }
    return {
      name,
      version: String(pj.version ?? 'unknown'),
      license: String(pj.license ?? 'UNKNOWN'),
      repository: normalizeRepoUrl(pj.repository),
      licenseText: readPackageLicenseText(pkgDir, name, pj.license),
      notes,
    };
  });

  return { packages, embeddedNotices };
}

function formatLicenseDocument({ packages, embeddedNotices }) {
  const sections = [];
  sections.push(
    [
      'OneVision — Third-Party Software & AI Model Licenses',
      '',
      'This file is generated from the actual built extension package',
      '(via `npm run licenses:generate`) and lists the third-party open-source',
      'runtime libraries and AI models bundled in or used by OneVision.',
    ].join('\n')
  );

  let idx = 1;
  for (const pkg of packages) {
    const headerLines = [
      '===============================================================================',
      `${idx}. ${pkg.name} (v${pkg.version})`,
    ];
    if (pkg.repository) {
      headerLines.push(`   Repository: ${pkg.repository}`);
    }
    headerLines.push(`   License: ${pkg.license}`);
    for (const note of pkg.notes) {
      headerLines.push(`   Note: ${note}`);
    }
    headerLines.push(
      '==============================================================================='
    );
    sections.push(`${headerLines.join('\n')}\n\n${pkg.licenseText}`);
    idx++;
  }

  for (const notice of embeddedNotices) {
    sections.push(
      [
        '===============================================================================',
        `${idx}. ${notice.title}`,
        `   ${notice.copyright}`,
        `   License: ${notice.license}`,
        `   Included files: ${notice.files.join(', ')}`,
        '===============================================================================',
      ].join('\n')
    );
    idx++;
  }

  sections.push(
    [
      '===============================================================================',
      `${idx}. Google SigLIP 2 Base (google/siglip2-base-patch16-224 /`,
      '   onnx-community/siglip2-base-patch16-224-ONNX)',
      '   License: Apache License, Version 2.0 (see Section 1 above)',
      '===============================================================================',
    ].join('\n')
  );
  idx++;

  sections.push(
    [
      '===============================================================================',
      `${idx}. Google EmbeddingGemma-300M (google/embeddinggemma-300m /`,
      '   onnx-community/embeddinggemma-300m-ONNX)',
      '   License: Gemma Terms of Use',
      '===============================================================================',
      '',
      'Gemma is provided under and subject to the Gemma Terms of Use found at',
      'ai.google.dev/gemma/terms',
      '',
      'Notice under Section 3.2 of the Gemma Terms of Use:',
      'All use of EmbeddingGemma-300M is subject to the use restrictions set forth in',
      'Section 3.2 of the Gemma Terms of Use (https://ai.google.dev/gemma/terms) and',
      'the Gemma Prohibited Use Policy (https://ai.google.dev/gemma/prohibited_use_policy).',
      '',
      'Bundled builds of OneVision that distribute EmbeddingGemma-300M model weights',
      'include a full copy of the Gemma Terms of Use in GEMMA_TERMS_OF_USE.txt.',
    ].join('\n')
  );

  return `${sections.join('\n\n')}\n`;
}

async function main() {
  const discovered = await discoverBundledRuntimePackages();
  const content = formatLicenseDocument(discovered);

  if (CHECK_ONLY) {
    const existing = readRegularFileUtf8(OUT_FILE) ?? '';
    if (existing !== content) {
      console.error(
        '[licenses] THIRD_PARTY_LICENSES.txt is out of date with the built package. Run `npm run licenses:generate`.'
      );
      process.exit(1);
    }
    console.log(
      `[licenses] THIRD_PARTY_LICENSES.txt is up to date (${discovered.packages.length} bundled npm packages verified).`
    );
    return;
  }

  fs.writeFileSync(OUT_FILE, content, 'utf8');
  console.log(
    `[licenses] Generated THIRD_PARTY_LICENSES.txt from built package (${discovered.packages
      .map((p) => `${p.name}@${p.version}`)
      .join(', ')}).`
  );
}

main().catch((err) => {
  console.error('[licenses] Failed:', err);
  process.exit(1);
});
