#!/usr/bin/env node
// Run manually after adding a cover. Builds use the saved colours and never run this.
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';

const booksDir = join(process.cwd(), 'src', 'content', 'books');
const outFile = join(process.cwd(), 'src', 'data', 'series-colors.json');

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

// Non-interlaced 8-bit PNG. Decode locally to avoid an image-library dependency.
function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  const idat = [];
  let header, palette;
  for (let pos = 8; pos < buf.length;) {
    const len = buf.readUInt32BE(pos), type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') header = data;
    if (type === 'PLTE') palette = data;
    if (type === 'IDAT') idat.push(data);
    if (type === 'IEND') break;
    pos += 12 + len;
  }
  const bitDepth = header?.[8] ?? 0, interlace = header?.[12] ?? 0;
  if (bitDepth !== 8 || interlace !== 0) throw new Error(`unsupported PNG (bit depth ${bitDepth}, interlace ${interlace})`);
  const width = header.readUInt32BE(0), height = header.readUInt32BE(4), colorType = header[9];
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`unsupported colour type ${colorType}`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels, out = Buffer.alloc(height * stride);
  let inPos = 0;
  for (let row = 0; row < out.length; row += stride) {
    const filter = raw[inPos++];
    if (filter === undefined || filter > 4) throw new Error(`bad filter ${filter}`);
    for (let i = row; i < row + stride; i++) {
      const left = i >= row + channels ? out[i - channels] : 0, up = out[i - stride] ?? 0;
      const value = raw[inPos++];
      if (filter === 4) out[i] = value + paeth(left, up, row && i >= row + channels ? out[i - stride - channels] : 0);
      else if (filter === 3) out[i] = value + ((left + up) >> 1);
      else out[i] = value + (filter === 1 ? left : filter === 2 ? up : 0);
    }
  }
  function rgbAt(x, y) {
    const i = (y * width + x) * channels;
    if (colorType === 3) return palette.subarray(out[i] * 3, out[i] * 3 + 3);
    if (channels < 3) return [out[i], out[i], out[i]];
    return out.subarray(i, i + 3);
  }
  return { width, height, rgbAt };
}

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2, d = max - min;
  if (d === 0) return [0, 0, l];
  const s = d / (l > 0.5 ? 2 - max - min : max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0)
    : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

function hslToHex(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const sectors = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]];
  const to = (v) => Math.round((v + m) * 255).toString(16).padStart(2, '0');
  return '#' + sectors[Math.floor(h / 60)].map(to).join('');
}

// Pick the dominant saturated hue and normalise lightness across themes.
function seriesColor(img) {
  const bins = new Map();
  const step = Math.max(1, Math.floor(Math.min(img.width, img.height) / 96));
  for (let y = 0; y < img.height; y += step) {
    for (let x = 0; x < img.width; x += step) {
      const [h, s, l] = rgbToHsl(...img.rgbAt(x, y));
      if (s < 0.28 || l < 0.12 || l > 0.9) continue;
      const key = Math.round(h / 12) * 12;
      const entry = bins.get(key) || { weight: 0, h: 0, s: 0 };
      const w = s * (1 - Math.abs(l - 0.5));
      entry.weight += w; entry.h += h * w; entry.s += s * w;
      bins.set(key, entry);
    }
  }
  if (!bins.size) return null;
  const [{ h, s, weight }] = [...bins.values()].sort((a, b) => b.weight - a.weight);
  return hslToHex(h / weight, Math.min(0.72, Math.max(0.42, s / weight)), 0.38);
}

const result = {};
for (const slug of readdirSync(booksDir).sort()) {
  const cover = join(booksDir, slug, 'cover.png');
  if (!existsSync(cover)) continue;
  try {
    const hex = seriesColor(decodePng(readFileSync(cover)));
    if (hex) result[slug] = hex;
    console.log(`${slug.padEnd(44)} ${hex ?? 'no saturated colour'}`);
  } catch (error) { console.error(`${slug}: ${error.message}`); }
}
writeFileSync(outFile, JSON.stringify(result, null, 2) + '\n');
console.log(`wrote ${outFile}`);
