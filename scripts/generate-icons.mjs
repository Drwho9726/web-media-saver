/**
 * Generate the extension icons without any third-party dependency.
 * Run: node scripts/generate-icons.mjs
 *
 * The icon is a blue rounded square with a white download arrow and tray.
 * Samples are supersampled 4× for smooth edges, then encoded as PNG (RGBA).
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(HERE, '..', 'icons');
const SIZES = [16, 32, 48, 128];
const SS = 4;

const BLUE = [37, 99, 235];
const WHITE = [255, 255, 255];

mkdirSync(OUT_DIR, { recursive: true });

function main() {
  for (const size of SIZES) {
    const pixels = render(size);
    const png = encodePng(size, size, pixels);
    writeFileSync(join(OUT_DIR, `icon${size}.png`), png);
    console.log(`wrote icons/icon${size}.png (${png.length} bytes)`);
  }
}

function render(size) {
  const width = size;
  const height = size;
  const out = new Uint8Array(width * height * 4);
  const radius = size * 0.22;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;

      for (let sy = 0; sy < SS; sy += 1) {
        for (let sx = 0; sx < SS; sx += 1) {
          const px = x + (sx + 0.5) / SS;
          const py = y + (sy + 0.5) / SS;
          let color = null;

          if (insideRoundedRect(px, py, size, radius)) {
            color = isWhiteShape(px, py, size) ? WHITE : BLUE;
          }

          if (color) {
            r += color[0];
            g += color[1];
            b += color[2];
            a += 255;
          }
        }
      }

      const samples = SS * SS;
      const alpha = a / samples;
      const offset = (y * width + x) * 4;
      if (alpha > 0) {
        const coverage = a / 255;
        out[offset] = Math.round(r / coverage);
        out[offset + 1] = Math.round(g / coverage);
        out[offset + 2] = Math.round(b / coverage);
        out[offset + 3] = Math.round(alpha);
      }
    }
  }
  return out;
}

function insideRoundedRect(x, y, size, radius) {
  const left = size * 0.02;
  const top = size * 0.02;
  const right = size * 0.98;
  const bottom = size * 0.98;
  if (x < left || x > right || y < top || y > bottom) return false;

  const cx = Math.min(Math.max(x, left + radius), right - radius);
  const cy = Math.min(Math.max(y, top + radius), bottom - radius);
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= radius * radius;
}

function isWhiteShape(x, y, size) {
  const nx = x / size;
  const ny = y / size;

  // Arrow stem.
  if (nx >= 0.445 && nx <= 0.555 && ny >= 0.24 && ny <= 0.56) return true;

  // Arrow head (triangle).
  if (ny >= 0.50 && ny <= 0.685) {
    const progress = (ny - 0.50) / (0.685 - 0.50);
    const halfWidth = 0.205 * (1 - progress);
    if (Math.abs(nx - 0.5) <= halfWidth) return true;
  }

  // Tray / baseline bar with softly rounded ends.
  if (ny >= 0.735 && ny <= 0.815) {
    const barLeft = 0.265;
    const barRight = 0.735;
    const barRadius = 0.035;
    if (nx >= barLeft + barRadius && nx <= barRight - barRadius) return true;
    if (nx >= barLeft && nx <= barRight) {
      const centerY = (0.735 + 0.815) / 2;
      const halfHeight = (0.815 - 0.735) / 2;
      const dx = nx < barLeft + barRadius ? nx - (barLeft + barRadius) : nx - (barRight - barRadius);
      const dy = ny - centerY;
      return dx * dx + dy * dy <= Math.max(barRadius, halfHeight) ** 2;
    }
  }

  return false;
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: none
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(
      raw,
      y * (stride + 1) + 1,
    );
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function chunk(type, data) {
  const typeBuffer = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

main();
