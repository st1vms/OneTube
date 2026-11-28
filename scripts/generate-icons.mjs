import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const SIZES = [16, 32, 48, 128];
const OUT_DIR = path.resolve('public/icons');

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter: none
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const radius = size * 0.22;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      // Rounded square SDF
      const qx = Math.abs(x - cx) - (size * 0.46 - radius);
      const qy = Math.abs(y - cy) - (size * 0.46 - radius);
      const sdf = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;

      if (sdf > 0.75) {
        rgba[idx + 3] = 0;
        continue;
      }

      const alpha = sdf < -0.75 ? 255 : Math.round((0.75 - sdf) / 1.5 * 255);

      // Normalized coordinates [-1, 1]
      const nx = (x - cx) / (size * 0.5);
      const ny = (y - cy) / (size * 0.5);

      // Deep slate-indigo gradient background
      const t = (nx + ny + 2) / 4;
      let r = Math.round(15 + t * 24);
      let g = Math.round(23 + t * 44);
      let b = Math.round(42 + t * 88);

      // Subtle cyan-violet outer ring
      if (sdf > -size * 0.08) {
        r = Math.round(56 + (1 - t) * 80);
        g = Math.round(189 - t * 40);
        b = 248;
      }

      // Play triangle (pointing right)
      const px = nx + 0.08;
      const py = ny;
      const inTriangle = px >= -0.32 && px <= 0.44 && Math.abs(py) <= (0.44 - px) * 0.68;
      if (inTriangle) {
        r = 248;
        g = 250;
        b = 252;
      }

      // AI sparkle dot at top-right
      const distSparkle = Math.hypot(nx - 0.48, ny + 0.48);
      if (distSparkle < 0.16) {
        r = 56;
        g = 232;
        b = 248;
      }

      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = alpha;
    }
  }
  return encodePng(size, size, rgba);
}

fs.mkdirSync(OUT_DIR, { recursive: true });
for (const size of SIZES) {
  const png = renderIcon(size);
  fs.writeFileSync(path.join(OUT_DIR, `icon${size}.png`), png);
}
console.log(`Generated ${SIZES.length} PNG icons in ${OUT_DIR}`);
