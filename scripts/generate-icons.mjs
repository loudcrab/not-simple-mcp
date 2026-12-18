import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const iconsDir = path.resolve(__dirname, '../extension-src/icons');
fs.mkdirSync(iconsDir, { recursive: true });

// 1. Write modern Not Simple MCP SVG icon
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0f172a"/>
      <stop offset="55%" stop-color="#1e1b4b"/>
      <stop offset="100%" stop-color="#090d16"/>
    </linearGradient>
    <linearGradient id="accent" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#22d3ee"/>
      <stop offset="50%" stop-color="#6366f1"/>
      <stop offset="100%" stop-color="#c084fc"/>
    </linearGradient>
  </defs>
  <rect x="4" y="4" width="120" height="120" rx="28" fill="url(#bg)" stroke="url(#accent)" stroke-width="4.5"/>
  <!-- Stylized Prism + Lightning / N-glyph -->
  <path d="M32 94 L32 34 L48 34 L72 72 L72 34 L86 34 L86 94 L70 94 L46 56 L46 94 Z" fill="url(#accent)" opacity="0.92"/>
  <path d="M96 24 L79 56 L92 56 L82 94 L106 50 L92 50 Z" fill="#38bdf8" stroke="#0f172a" stroke-width="2" stroke-linejoin="round"/>
</svg>`;
fs.writeFileSync(path.join(iconsDir, 'nsm_icon.svg'), svg);

// 2. Pure-Node RGBA PNG generator (16, 32, 48, 128)
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function roundedRectDist(px, py, cx, cy, halfW, halfH, r) {
  const dx = Math.max(Math.abs(px - cx) - (halfW - r), 0);
  const dy = Math.max(Math.abs(py - cy) - (halfH - r), 0);
  return Math.hypot(dx, dy) - r;
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function createPng(size) {
  const raw = Buffer.alloc(size * (size * 4 + 1));

  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0;
    for (let x = 0; x < size; x++) {
      const idx = rowStart + 1 + x * 4;
      const nx = ((x + 0.5) / size) * 128;
      const ny = ((y + 0.5) / size) * 128;

      const boxDist = roundedRectDist(nx, ny, 64, 64, 60, 60, 26);

      if (boxDist <= 0.5) {
        const isBorder = boxDist >= -4.8;

        // Stylized 'N' prism strokes
        const leftBar = distToSegment(nx, ny, 38, 92, 38, 36) <= 7.5;
        const diagBar = distToSegment(nx, ny, 38, 36, 76, 92) <= 7.2;
        const rightBar = distToSegment(nx, ny, 76, 36, 76, 92) <= 7.5;

        // Stylized lightning spark on top-right
        const boltTop = distToSegment(nx, ny, 96, 26, 84, 54) <= 5.2;
        const boltMid = distToSegment(nx, ny, 84, 54, 96, 54) <= 4.5;
        const boltBot = distToSegment(nx, ny, 96, 54, 84, 92) <= 5.2;

        if (isBorder || leftBar || diagBar || rightBar || boltTop || boltMid || boltBot) {
          const t = (x + y) / (2 * size);
          // Cyan (#22d3ee) -> Indigo (#6366f1) -> Violet (#c084fc)
          let r, g, b;
          if (boltTop || boltMid || boltBot) {
            r = 56;
            g = 189;
            b = 248;
          } else {
            r = Math.round(34 + t * (192 - 34));
            g = Math.round(211 + t * (132 - 211));
            b = Math.round(238 + t * (252 - 238));
          }
          raw[idx] = r;
          raw[idx + 1] = g;
          raw[idx + 2] = b;
          raw[idx + 3] = 255;
        } else {
          // Deep slate-indigo background
          const bgT = (nx + ny) / 256;
          raw[idx] = Math.round(15 + bgT * 10);
          raw[idx + 1] = Math.round(23 - bgT * 5);
          raw[idx + 2] = Math.round(42 + bgT * 24);
          raw[idx + 3] = 255;
        }
      } else {
        raw[idx] = 0;
        raw[idx + 1] = 0;
        raw[idx + 2] = 0;
        raw[idx + 3] = 0;
      }
    }
  }

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

for (const size of [16, 32, 48, 128]) {
  fs.writeFileSync(path.join(iconsDir, `icon-${size}.png`), createPng(size));
}
console.log('Generated Not Simple MCP SVG & PNG icons (16, 32, 48, 128).');
