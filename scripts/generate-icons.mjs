import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const OUT_DIR = path.resolve('public/icons');
const MASTER_ICON_PATH = path.join(OUT_DIR, 'icon128.png');

// Toolbar/extension sizes with crisp padding so small icons stay legible next to native Chrome icons
const DERIVED_SPECS = [
  { size: 48, artSize: 42 },
  { size: 32, artSize: 28 },
  { size: 16, artSize: 14 },
];

const sourceArg = process.argv.find((a) => a.startsWith('--source='))?.slice('--source='.length);
const prefixArg = process.argv.find((a) => a.startsWith('--prefix='))?.slice('--prefix='.length)?.trim();
const ICON_PREFIX = prefixArg || 'icon';

/**
 * Finds the tight bounding box of the primary icon artwork (alpha > 128),
 * ignoring isolated single-pixel edge artifacts.
 */
function findPrimaryArtBounds(rgba, width, height) {
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = rgba[(y * width + x) * 4 + 3];
      if (a > 128) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) {
    return { left: 0, top: 0, width, height };
  }
  // Keep 1px anti-aliased edge around the primary artwork
  const left = Math.max(0, minX - 1);
  const top = Math.max(0, minY - 1);
  const right = Math.min(width - 1, maxX + 1);
  const bottom = Math.min(height - 1, maxY + 1);
  return {
    left,
    top,
    width: right - left + 1,
    height: bottom - top + 1,
  };
}

/**
 * Clears any stray semi-transparent pixels strictly outside the primary icon bounds.
 */
function cleanStrayBorderPixels(rgba, width, height, bounds) {
  const out = Buffer.from(rgba);
  const maxX = bounds.left + bounds.width - 1;
  const maxY = bounds.top + bounds.height - 1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (x < bounds.left || x > maxX || y < bounds.top || y > maxY) {
        const idx = (y * width + x) * 4;
        out[idx] = 0;
        out[idx + 1] = 0;
        out[idx + 2] = 0;
        out[idx + 3] = 0;
      }
    }
  }
  return out;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const inputPath = sourceArg ? path.resolve(sourceArg) : MASTER_ICON_PATH;
  if (!fs.existsSync(inputPath)) {
    throw new Error(`Missing source icon at ${inputPath}`);
  }

  const { data: rawRgba, info } = await sharp(inputPath)
    .ensureAlpha()
    .resize(128, 128, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const bounds = findPrimaryArtBounds(rawRgba, info.width, info.height);
  const cleaned128 = cleanStrayBorderPixels(rawRgba, info.width, info.height, bounds);

  const masterOutPath = path.join(OUT_DIR, `${ICON_PREFIX}128.png`);
  // Save canonical 128x128 master icon (cleaned of stray border artifacts)
  await sharp(cleaned128, { raw: { width: 128, height: 128, channels: 4 } })
    .png({ compressionLevel: 9 })
    .toFile(masterOutPath);

  // Extract tight artwork region for sharp downscaling to 48, 32, and 16px icons
  const croppedArtBuf = await sharp(cleaned128, { raw: { width: 128, height: 128, channels: 4 } })
    .extract(bounds)
    .png()
    .toBuffer();

  for (const { size, artSize } of DERIVED_SPECS) {
    const resizedArt = await sharp(croppedArtBuf)
      .resize(artSize, artSize, {
        fit: 'contain',
        kernel: sharp.kernel.lanczos3,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .toBuffer();

    const offset = Math.floor((size - artSize) / 2);
    await sharp({
      create: {
        width: size,
        height: size,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .composite([{ input: resizedArt, left: offset, top: offset }])
      .png({ compressionLevel: 9 })
      .toFile(path.join(OUT_DIR, `${ICON_PREFIX}${size}.png`));
  }

  console.log(`Generated 4 "${ICON_PREFIX}" PNG icons (16, 32, 48, 128) in ${OUT_DIR}`);
}

main().catch((err) => {
  console.error('[generate-icons] Failed:', err);
  process.exit(1);
});
