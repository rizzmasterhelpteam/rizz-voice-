import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';

const SHEET_PATH = 'public/assets/aistudio/33fd0801-f4e6-4b1a-bd9d-6d05faba1e0f_e4635f06.png';
const OUT_DIR = 'public/assets/coach';

fs.mkdirSync(OUT_DIR, { recursive: true });

const sheet = PNG.sync.read(fs.readFileSync(SHEET_PATH));

function isBackgroundPixel(r, g, b) {
  // Character sheet background is pure white (~253,253,253) and emote cards are light neutral gray (~236-248)
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const sat = max - min;
  return min > 218 && sat < 20;
}

function extractRegion(x0, y0, x1, y1, { removeCardBg = true, bottomFadeRows = 0 } = {}) {
  const w = x1 - x0;
  const h = y1 - y0;
  const out = new PNG({ width: w, height: h });

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const si = ((y0 + y) * sheet.width + (x0 + x)) * 4;
      const di = (y * w + x) * 4;
      out.data[di] = sheet.data[si];
      out.data[di + 1] = sheet.data[si + 1];
      out.data[di + 2] = sheet.data[si + 2];
      out.data[di + 3] = sheet.data[si + 3];
    }
  }

  // Flood-fill from all 4 borders to remove exterior white + light-gray card background
  // while preserving interior white eyes, teeth, hoodie drawstrings, and crown emblem!
  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0;
  let tail = 0;

  const tryPush = (x, y) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const idx = y * w + x;
    if (visited[idx]) return;
    const di = idx * 4;
    const r = out.data[di];
    const g = out.data[di + 1];
    const b = out.data[di + 2];
    if (removeCardBg ? isBackgroundPixel(r, g, b) : (r > 240 && g > 240 && b > 240)) {
      visited[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < w; x++) {
    tryPush(x, 0);
    tryPush(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    tryPush(0, y);
    tryPush(w - 1, y);
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % w;
    const y = (idx - x) / w;
    out.data[idx * 4 + 3] = 0;
    tryPush(x + 1, y);
    tryPush(x - 1, y);
    tryPush(x, y + 1);
    tryPush(x, y - 1);
  }

  // Soft 1px edge de-fringing for anti-aliased light halo pixels bordering transparent pixels
  const alphaCopy = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) alphaCopy[i] = out.data[i * 4 + 3];

  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x;
      if (alphaCopy[idx] === 0) continue;
      const neighborsZero =
        alphaCopy[idx - 1] === 0 ||
        alphaCopy[idx + 1] === 0 ||
        alphaCopy[idx - w] === 0 ||
        alphaCopy[idx + w] === 0;
      if (!neighborsZero) continue;
      const di = idx * 4;
      const r = out.data[di];
      const g = out.data[di + 1];
      const b = out.data[di + 2];
      const lum = (r + g + b) / 3;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      if (lum > 180 && sat < 24) {
        out.data[di + 3] = Math.max(0, Math.round((255 - lum) * 2.2));
      }
    }
  }

  // Optional bottom fade for waist crop
  if (bottomFadeRows > 0) {
    for (let y = h - bottomFadeRows; y < h; y++) {
      const factor = Math.max(0, (h - 1 - y) / bottomFadeRows);
      for (let x = 0; x < w; x++) {
        const di = (y * w + x) * 4;
        out.data[di + 3] = Math.round(out.data[di + 3] * factor);
      }
    }
  }

  return out;
}

function normalizeToCanvas(src, targetW, targetH, anchorBottomPadding = 0) {
  // Find non-transparent bounding box
  let minX = src.width, minY = src.height, maxX = -1, maxY = -1;
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      const a = src.data[(y * src.width + x) * 4 + 3];
      if (a > 24) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  const out = new PNG({ width: targetW, height: targetH });
  if (maxX < minX || maxY < minY) return out;

  const cropW = maxX - minX + 1;
  const cropH = maxY - minY + 1;
  const offsetX = Math.floor((targetW - cropW) / 2);
  const offsetY = Math.max(0, targetH - anchorBottomPadding - cropH);

  for (let y = 0; y < cropH; y++) {
    for (let x = 0; x < cropW; x++) {
      const dx = offsetX + x;
      const dy = offsetY + y;
      if (dx < 0 || dy < 0 || dx >= targetW || dy >= targetH) continue;
      const si = ((minY + y) * src.width + (minX + x)) * 4;
      const di = (dy * targetW + dx) * 4;
      out.data[di] = src.data[si];
      out.data[di + 1] = src.data[si + 1];
      out.data[di + 2] = src.data[si + 2];
      out.data[di + 3] = src.data[si + 3];
    }
  }
  return out;
}

function removeTinyBorderArtifacts(png, margin = 12) {
  const { width: w, height: h, data } = png;
  const visited = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      if (visited[idx] || data[idx * 4 + 3] < 20) continue;
      // BFS connected component of opaque pixels
      const comp = [];
      let head = 0;
      visited[idx] = 1;
      comp.push(idx);
      let minX = x, maxX = x, minY = y, maxY = y;
      while (head < comp.length) {
        const cur = comp[head++];
        const cx = cur % w;
        const cy = (cur - cx) / w;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        const dirs = [cur - 1, cur + 1, cur - w, cur + w];
        for (const n of dirs) {
          if (n < 0 || n >= w * h || visited[n]) continue;
          const nx = n % w;
          if (Math.abs(nx - cx) > 1) continue;
          if (data[n * 4 + 3] >= 20) {
            visited[n] = 1;
            comp.push(n);
          }
        }
      }
      // Remove small stray fragments clinging strictly to left/right edge
      const isTinyEdgeFragment =
        comp.length < 1800 && (maxX < margin || minX > w - margin);
      if (isTinyEdgeFragment) {
        for (const c of comp) data[c * 4 + 3] = 0;
      }
    }
  }
  return png;
}

// 1. Extract large Hero Coach (arms crossed red jacket, cleanly cropped inside x=0..462, y=0..760)
const heroRaw = removeTinyBorderArtifacts(
  extractRegion(0, 0, 462, 760, { removeCardBg: false, bottomFadeRows: 28 }),
  20
);
const heroNorm = normalizeToCanvas(heroRaw, 480, 768, 0);
fs.writeFileSync(path.join(OUT_DIR, 'hero.png'), PNG.sync.write(heroNorm));

// 2. Extract all 10 expression emotes onto identical 232x204 anchored canvases
const EMOTES = [
  { name: 'sarcastic', x0: 466, y0: 56, x1: 672, y1: 238 },
  { name: 'brutal', x0: 682, y0: 56, x1: 884, y1: 238 },
  { name: 'truthful', x0: 892, y0: 56, x1: 1098, y1: 238 },
  { name: 'analytical', x0: 1106, y0: 56, x1: 1312, y1: 238 },
  { name: 'disappointed', x0: 1320, y0: 56, x1: 1530, y1: 238 },
  { name: 'confident', x0: 466, y0: 276, x1: 672, y1: 458 },
  { name: 'playful', x0: 682, y0: 276, x1: 888, y1: 458 },
  { name: 'realtalk', x0: 900, y0: 276, x1: 1100, y1: 458 },
  { name: 'coachmode', x0: 1106, y0: 276, x1: 1312, y1: 458 },
  { name: 'facepalm', x0: 1320, y0: 276, x1: 1530, y1: 458 },
];

for (const e of EMOTES) {
  const raw = removeTinyBorderArtifacts(
    extractRegion(e.x0, e.y0, e.x1, e.y1, { removeCardBg: true }),
    16
  );
  const norm = normalizeToCanvas(raw, 232, 204, 0);
  fs.writeFileSync(path.join(OUT_DIR, `${e.name}.png`), PNG.sync.write(norm));
}

console.log('Extracted 11 spotless transparent coach assets to', OUT_DIR);
