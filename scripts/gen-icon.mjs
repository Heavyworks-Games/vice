import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

// Pure-Node multi-resolution PNG + Windows ICO generator for the Vice geometric V emblem.
// Zero external dependencies; generates assets/icon.png (256x256) and assets/icon.ico (16,32,48,64,128,256).

const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function pointInTri(px, py, ax, ay, bx, by, cx, cy) {
  const v0x = cx - ax, v0y = cy - ay;
  const v1x = bx - ax, v1y = by - ay;
  const v2x = px - ax, v2y = py - ay;
  const dot00 = v0x * v0x + v0y * v0y;
  const dot01 = v0x * v1x + v0y * v1y;
  const dot02 = v0x * v2x + v0y * v2y;
  const dot11 = v1x * v1x + v1y * v1y;
  const dot12 = v1x * v2x + v1y * v2y;
  const inv = 1 / (dot00 * dot11 - dot01 * dot01);
  const u = (dot11 * dot02 - dot01 * dot12) * inv;
  const v = (dot00 * dot12 - dot01 * dot02) * inv;
  return u >= 0 && v >= 0 && u + v <= 1;
}

function pointInQuad(px, py, a, b, c, d) {
  return (
    pointInTri(px, py, a[0], a[1], b[0], b[1], c[0], c[1]) ||
    pointInTri(px, py, a[0], a[1], c[0], c[1], d[0], d[1])
  );
}

function roundedRectSdf(px, py, rx, ry, rw, rh, rad) {
  const cx = rx + rw / 2;
  const cy = ry + rh / 2;
  const dx = Math.abs(px - cx) - (rw / 2 - rad);
  const dy = Math.abs(py - cy) - (rh / 2 - rad);
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - rad;
}

function lerp(a, b, t) {
  return a + (b - a) * Math.max(0, Math.min(1, t));
}

function renderVicePng(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const scale = size / 64;

  const leftArm = [
    [14.5 * scale, 16 * scale],
    [24.2 * scale, 16 * scale],
    [32.8 * scale, 40.5 * scale],
    [28 * scale, 49.5 * scale],
  ];
  const rightArm = [
    [49.5 * scale, 16 * scale],
    [39.8 * scale, 16 * scale],
    [31.4 * scale, 39.8 * scale],
    [35.4 * scale, 49.5 * scale],
  ];

  const samples = size <= 48 ? 4 : 2;
  const invSamples2 = 1 / (samples * samples);

  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0;
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const px = x + (sx + 0.5) / samples;
          const py = y + (sy + 0.5) / samples;
          const d = roundedRectSdf(px, py, 2 * scale, 2 * scale, 60 * scale, 60 * scale, 13.5 * scale);
          if (d > 0) continue;

          const t = (px + py) / (size * 2);
          let cr = lerp(38, 19, t);
          let cg = lerp(41, 20, t);
          let cb = lerp(48, 24, t);
          const ca = 255;

          if (d > -1.8 * scale) {
            cr = lerp(cr, 82, 0.5);
            cg = lerp(cg, 88, 0.5);
            cb = lerp(cb, 102, 0.5);
          }

          if (pointInQuad(px, py, leftArm[0], leftArm[1], leftArm[2], leftArm[3])) {
            const lt = (py - 16 * scale) / (34 * scale);
            cr = lerp(122, 61, lt);
            cg = lerp(168, 116, lt);
            cb = lerp(255, 232, lt);
          }

          if (pointInQuad(px, py, rightArm[0], rightArm[1], rightArm[2], rightArm[3])) {
            const rt = (py - 16 * scale) / (34 * scale);
            cr = lerp(226, 184, rt);
            cg = lerp(168, 120, rt);
            cb = lerp(116, 70, rt);
          }

          if (roundedRectSdf(px, py, 26 * scale, 52.5 * scale, 12 * scale, 2.8 * scale, 1.4 * scale) <= 0) {
            cr = 178;
            cg = 186;
            cb = 198;
          }

          r += cr;
          g += cg;
          b += cb;
          a += ca;
        }
      }

      const idx = rowStart + 1 + x * 4;
      if (a > 0) {
        raw[idx] = Math.round(r * invSamples2);
        raw[idx + 1] = Math.round(g * invSamples2);
        raw[idx + 2] = Math.round(b * invSamples2);
        raw[idx + 3] = Math.round(a * invSamples2);
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildIco(sizes) {
  const images = sizes.map((s) => ({ size: s, png: renderVicePng(s) }));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // icon type
  header.writeUInt16LE(images.length, 4);

  const dirEntries = [];
  let offset = 6 + images.length * 16;

  for (const img of images) {
    const entry = Buffer.alloc(16);
    entry[0] = img.size >= 256 ? 0 : img.size;
    entry[1] = img.size >= 256 ? 0 : img.size;
    entry[2] = 0; // palette
    entry[3] = 0;
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(img.png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += img.png.length;
    dirEntries.push(entry);
  }

  return {
    ico: Buffer.concat([header, ...dirEntries, ...images.map((i) => i.png)]),
    png256: images.find((i) => i.size === 256).png,
  };
}

fs.mkdirSync(path.resolve('assets'), { recursive: true });
const { ico, png256 } = buildIco([16, 24, 32, 48, 64, 128, 256]);
fs.writeFileSync(path.resolve('assets', 'icon.png'), png256);
fs.writeFileSync(path.resolve('assets', 'icon.ico'), ico);
console.log(`Generated assets/icon.png (${png256.length}B) and assets/icon.ico (${ico.length}B)`);
