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
 *   node scripts/fetch-models.mjs --pack=text
 */

const PACKS = {
  lite: [
    {
      repoId: 'onnx-community/embeddinggemma-300m-ONNX',
      exactOnnxFiles: ['onnx/model_q4.onnx', 'onnx/model_q4.onnx_data'],
    },
    {
      repoId: 'onnx-community/siglip2-base-patch16-224-ONNX',
      exactOnnxFiles: ['onnx/text_model_quantized.onnx', 'onnx/vision_model_q4.onnx'],
    },
  ],
  full: [
    {
      repoId: 'onnx-community/embeddinggemma-300m-ONNX',
      exactOnnxFiles: [
        'onnx/model_q4.onnx',
        'onnx/model_q4.onnx_data',
        'onnx/model_quantized.onnx',
        'onnx/model_quantized.onnx_data',
      ],
    },
    {
      repoId: 'onnx-community/siglip2-base-patch16-224-ONNX',
      exactOnnxFiles: [
        'onnx/text_model_quantized.onnx',
        'onnx/vision_model_fp16.onnx',
        'onnx/vision_model_q4.onnx',
      ],
    },
  ],
  text: [
    {
      repoId: 'onnx-community/embeddinggemma-300m-ONNX',
      exactOnnxFiles: ['onnx/model_q4.onnx', 'onnx/model_q4.onnx_data'],
    },
  ],
};

const packArg = process.argv.find((a) => a.startsWith('--pack='))?.split('=')[1] ?? 'lite';
const repos = PACKS[packArg];
if (!repos) {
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

function selectFiles(files, exactOnnxFiles) {
  const configs = files.filter(
    (f) => !f.path.startsWith('onnx/') && !f.path.endsWith('.md') && !f.path.startsWith('.')
  );
  const wanted = new Set(exactOnnxFiles);
  const chosenOnnx = files.filter((f) => wanted.has(f.path));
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
  let totalBytes = 0;
  let totalFiles = 0;

  for (const spec of repos) {
    console.log(`[fetch-models] Inspecting ${spec.repoId} (pack=${packArg})...`);
    const allFiles = await listRepoFiles(spec.repoId);
    const selected = selectFiles(allFiles, spec.exactOnnxFiles);
    const outBase = path.resolve('models', spec.repoId);

    for (const file of selected) {
      const dest = path.join(outBase, file.path);
      const mb = (file.size / (1024 * 1024)).toFixed(2);
      console.log(`[fetch-models] Downloading ${spec.repoId}/${file.path} (${mb} MB)...`);
      totalBytes += await downloadFile(spec.repoId, file.path, dest);
      totalFiles++;
    }
  }

  console.log(
    `[fetch-models] Done! Saved ${totalFiles} files (${(totalBytes / (1024 * 1024)).toFixed(2)} MB) to ./models/`
  );
}

main().catch((err) => {
  console.error('[fetch-models] Failed:', err);
  process.exit(1);
});
