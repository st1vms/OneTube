import fs from 'node:fs';
import path from 'node:path';

/**
 * Downloads quantized multilingual ONNX model assets from Hugging Face Hub
 * into ./models/<repoId>/ for `npm run build:bundled` offline packaging.
 *
 * Usage:
 *   npm run fetch-models
 *   node scripts/fetch-models.mjs --pack=lite
 *   node scripts/fetch-models.mjs --pack=full
 */

const PACKS = {
  lite: {
    repoId: 'onnx-community/siglip2-base-patch16-224-ONNX',
    preferredQuantSuffixes: ['_q4.onnx', '_q4f16.onnx', '_quantized.onnx', '_uint8.onnx', '_int8.onnx', '_fp16.onnx'],
  },
  full: {
    repoId: 'onnx-community/siglip2-base-patch16-224-ONNX',
    preferredQuantSuffixes: ['_fp16.onnx', '_int8.onnx', '_q4.onnx'],
  },
  text: {
    repoId: 'Xenova/paraphrase-multilingual-MiniLM-L12-v2',
    preferredQuantSuffixes: ['_quantized.onnx', '_int8.onnx', '_q4.onnx'],
  },
};

const packArg = process.argv.find((a) => a.startsWith('--pack='))?.split('=')[1] ?? 'lite';
const pack = PACKS[packArg];
if (!pack) {
  console.error(`Unknown --pack=${packArg}. Choose from: ${Object.keys(PACKS).join(', ')}`);
  process.exit(1);
}

async function listRepoFiles(repoId, subdir = '') {
  const suffix = subdir ? `/${subdir}` : '';
  const url = `https://huggingface.co/api/models/${repoId}/tree/main${suffix}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed listing ${url}: HTTP ${res.status}`);
  const entries = await res.json();
  const files = [];
  for (const entry of entries) {
    if (entry.type === 'file') {
      files.push({ path: entry.path, size: entry.size ?? 0 });
    } else if (entry.type === 'directory' && entry.path === 'onnx') {
      files.push(...(await listRepoFiles(repoId, entry.path)));
    }
  }
  return files;
}

function selectFiles(files, preferredSuffixes) {
  const configs = files.filter((f) => !f.path.startsWith('onnx/') && !f.path.endsWith('.md') && !f.path.startsWith('.'));
  const onnxFiles = files.filter((f) => f.path.startsWith('onnx/') && f.path.endsWith('.onnx'));

  // Group onnx files by base component (e.g., vision_model, text_model, model)
  const groups = new Map();
  for (const file of onnxFiles) {
    const base = path
      .basename(file.path, '.onnx')
      .replace(/_(q4f16|q4|int8|uint8|bnb4|fp16|quantized|merged)$/i, '');
    if (!groups.has(base)) groups.set(base, []);
    groups.get(base).push(file);
  }

  const chosenOnnx = [];
  for (const [, variants] of groups) {
    let pick = null;
    for (const suffix of preferredSuffixes) {
      pick = variants.find((v) => v.path.endsWith(suffix));
      if (pick) break;
    }
    if (!pick) {
      // Fallback to smallest available onnx file in group
      pick = [...variants].sort((a, b) => a.size - b.size)[0];
    }
    if (pick) chosenOnnx.push(pick);
  }

  return [...configs, ...chosenOnnx];
}

async function downloadFile(repoId, filePath, destPath) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const url = `https://huggingface.co/${repoId}/resolve/main/${filePath}`;
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`Failed downloading ${url}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(destPath, buf);
  return buf.byteLength;
}

async function main() {
  console.log(`[fetch-models] Inspecting ${pack.repoId} (pack=${packArg})...`);
  const allFiles = await listRepoFiles(pack.repoId);
  const selected = selectFiles(allFiles, pack.preferredQuantSuffixes);

  const outBase = path.resolve('models', pack.repoId);
  let totalBytes = 0;

  for (const file of selected) {
    const dest = path.join(outBase, file.path);
    const mb = (file.size / (1024 * 1024)).toFixed(2);
    console.log(`[fetch-models] Downloading ${file.path} (${mb} MB)...`);
    totalBytes += await downloadFile(pack.repoId, file.path, dest);
  }

  console.log(
    `[fetch-models] Done! Saved ${selected.length} files (${(totalBytes / (1024 * 1024)).toFixed(2)} MB) to ${outBase}`
  );
}

main().catch((err) => {
  console.error('[fetch-models] Failed:', err);
  process.exit(1);
});
