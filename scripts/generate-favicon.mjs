import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const DEFAULT_OUT_PATH = path.resolve('website/public/favicon.ico');
const FAVICON_SIZES = [16, 32, 48];

/**
 * Finds the tight bounding box of the primary icon artwork (alpha > 128),
 * ignoring stray faint edge artifacts outside the main shape.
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
  // Keep 2px anti-aliased edge around the primary artwork
  const pad = Math.max(1, Math.round(Math.min(width, height) * 0.0015));
  const left = Math.max(0, minX - pad);
  const top = Math.max(0, minY - pad);
  const right = Math.min(width - 1, maxX + pad);
  const bottom = Math.min(height - 1, maxY + pad);
  return {
    left,
    top,
    width: right - left + 1,
    height: bottom - top + 1,
  };
}

/**
 * Encodes a square RGBA pixel buffer into a 32-bit BGRA DIB entry (BITMAPINFOHEADER +
 * bottom-up BGRA XOR bitmap + bottom-up 1-bit AND mask) for embedding inside an ICO file.
 */
function encodeBmpDibFrame(rgba, size) {
  const headerSize = 40;
  const xorSize = size * size * 4;
  const andRowStride = Math.ceil(size / 32) * 4;
  const andSize = andRowStride * size;
  const buf = Buffer.alloc(headerSize + xorSize + andSize);

  // BITMAPINFOHEADER (40 bytes)
  buf.writeUInt32LE(headerSize, 0); // biSize
  buf.writeInt32LE(size, 4); // biWidth
  buf.writeInt32LE(size * 2, 8); // biHeight (XOR + AND masks)
  buf.writeUInt16LE(1, 12); // biPlanes
  buf.writeUInt16LE(32, 14); // biBitCount
  buf.writeUInt32LE(0, 16); // biCompression = BI_RGB
  buf.writeUInt32LE(xorSize + andSize, 20); // biSizeImage
  buf.writeInt32LE(0, 24); // biXPelsPerMeter
  buf.writeInt32LE(0, 28); // biYPelsPerMeter
  buf.writeUInt32LE(0, 32); // biClrUsed
  buf.writeUInt32LE(0, 36); // biClrImportant

  // XOR bitmap: bottom-up BGRA pixels
  let xorOffset = headerSize;
  for (let y = size - 1; y >= 0; y--) {
    for (let x = 0; x < size; x++) {
      const srcIdx = (y * size + x) * 4;
      const a = rgba[srcIdx + 3];
      if (a === 0) {
        buf[xorOffset] = 0;
        buf[xorOffset + 1] = 0;
        buf[xorOffset + 2] = 0;
        buf[xorOffset + 3] = 0;
      } else {
        buf[xorOffset] = rgba[srcIdx + 2]; // B
        buf[xorOffset + 1] = rgba[srcIdx + 1]; // G
        buf[xorOffset + 2] = rgba[srcIdx]; // R
        buf[xorOffset + 3] = a; // A
      }
      xorOffset += 4;
    }
  }

  // AND mask: bottom-up 1-bit transparency mask (1 = fully transparent), DWORD-aligned rows
  const andStart = headerSize + xorSize;
  for (let y = size - 1; y >= 0; y--) {
    const destRow = size - 1 - y;
    const rowBase = andStart + destRow * andRowStride;
    for (let x = 0; x < size; x++) {
      const a = rgba[(y * size + x) * 4 + 3];
      if (a === 0) {
        buf[rowBase + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }

  return buf;
}

/**
 * Combines multiple DIB frames into a standard multi-resolution ICO binary buffer.
 */
function packIco(frames) {
  const headerSize = 6;
  const dirEntrySize = 16;
  const dirTotalSize = headerSize + dirEntrySize * frames.length;
  const totalSize = dirTotalSize + frames.reduce((sum, f) => sum + f.dib.length, 0);
  const out = Buffer.alloc(totalSize);

  // ICONDIR
  out.writeUInt16LE(0, 0); // idReserved
  out.writeUInt16LE(1, 2); // idType = ICO
  out.writeUInt16LE(frames.length, 4); // idCount

  let dataOffset = dirTotalSize;
  for (let i = 0; i < frames.length; i++) {
    const { size, dib } = frames[i];
    const entryOffset = headerSize + i * dirEntrySize;
    out.writeUInt8(size >= 256 ? 0 : size, entryOffset); // bWidth
    out.writeUInt8(size >= 256 ? 0 : size, entryOffset + 1); // bHeight
    out.writeUInt8(0, entryOffset + 2); // bColorCount
    out.writeUInt8(0, entryOffset + 3); // bReserved
    out.writeUInt16LE(1, entryOffset + 4); // wPlanes
    out.writeUInt16LE(32, entryOffset + 6); // wBitCount
    out.writeUInt32LE(dib.length, entryOffset + 8); // dwBytesInRes
    out.writeUInt32LE(dataOffset, entryOffset + 12); // dwImageOffset

    dib.copy(out, dataOffset);
    dataOffset += dib.length;
  }

  return out;
}

async function main() {
  const sourceArg = process.argv.find((a) => a.startsWith('--source='))?.slice('--source='.length);
  const outArg = process.argv.find((a) => a.startsWith('--out='))?.slice('--out='.length);

  if (!sourceArg) {
    throw new Error('Missing required --source=<path> argument.');
  }

  const inputPath = path.resolve(sourceArg);
  const outPath = outArg ? path.resolve(outArg) : DEFAULT_OUT_PATH;
  if (!fs.existsSync(inputPath)) {
    throw new Error(`Missing source image at ${inputPath}`);
  }

  const { data: srcRgba, info } = await sharp(inputPath)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const bounds = findPrimaryArtBounds(srcRgba, info.width, info.height);
  const croppedArtBuf = await sharp(srcRgba, {
    raw: { width: info.width, height: info.height, channels: 4 },
  })
    .extract(bounds)
    .png()
    .toBuffer();

  const frames = [];
  for (const size of FAVICON_SIZES) {
    const { data: frameRgba } = await sharp(croppedArtBuf)
      .resize(size, size, {
        fit: 'contain',
        kernel: sharp.kernel.lanczos3,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    frames.push({ size, dib: encodeBmpDibFrame(frameRgba, size) });
  }

  const icoBuffer = packIco(frames);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, icoBuffer);
  console.log(
    `Generated ${path.relative(process.cwd(), outPath)} (${icoBuffer.length} bytes, sizes: ${FAVICON_SIZES.join(', ')}px)`
  );
}

main().catch((err) => {
  console.error('[generate-favicon] Failed:', err);
  process.exit(1);
});
