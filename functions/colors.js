// Read a print's main colors from its photo, for the outfit picker.
//
// The photo is shrunk to 64 px, the plain studio background (whatever color fills the border)
// is dropped, and the rest is grouped into a few color clusters. Each cluster is named with one
// of the same color families the outfit page uses. "Busy print" vs "solid" comes from how often
// neighboring pixels change color sharply. It's a best guess: the owner can correct any of it.
// The image library loads only when colors are read, so a problem with it can never take down the rest.
let sharpLib = null;
const sharp = (...a) => (sharpLib ||= require("sharp"))(...a);
const { checkUrl, httpError } = require("./importer");

const FAMILIES = ["pink", "red", "orange", "yellow", "green", "blue", "navy", "purple", "brown", "cream", "white", "gray", "black"];
const MAX_IMAGE_BYTES = 6_000_000;
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

function hsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d) h = max === r ? 60 * (((g - b) / d) % 6) : max === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
  if (h < 0) h += 360;
  return { h, s, l, d };
}
// Same mapping as hexFamily in outfits/rules.js (keep the two in step).
function family(r, g, b) {
  const { h, s, l, d } = hsl(r, g, b);
  if (s < 0.12 || d < 0.06) return l > 0.9 ? "white" : l < 0.16 ? "black" : l > 0.8 ? "cream" : "gray";
  if (h >= 20 && h < 55 && l > 0.78) return "cream";
  if (h >= 20 && h < 60 && d < 0.2) return l > 0.5 ? "cream" : "brown"; // oatmeal, sand, taupe, even in shadow
  if (h >= 10 && h < 45 && l < 0.45) return "brown";
  if (h >= 200 && h < 250 && l < 0.32) return "navy";
  if (l > 0.82 && s < 0.45) return h >= 65 && h < 170 ? "green" : h >= 170 && h < 250 ? "blue" : h >= 250 && h < 330 ? "purple" : h >= 330 || h < 20 ? "pink" : "cream";
  if (h < 12 || h >= 330) return l > 0.7 || s < 0.35 ? "pink" : "red";
  if (h < 42) return l > 0.78 ? "pink" : "orange";
  if (h < 65) return "yellow";
  if (h < 170) return "green";
  if (h < 250) return "blue";
  if (h < 290) return "purple";
  return "pink";
}
const dist2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

// pixels: Uint8 RGB, w×h. Returns { colors: [...families], pattern: true|false }.
function analyze(pixels, w, h) {
  const at = (x, y) => { const i = (y * w + x) * 3; return [pixels[i], pixels[i + 1], pixels[i + 2]]; };
  // 1. Background: the border's typical color, if the border is mostly one color.
  const border = [];
  for (let x = 0; x < w; x++) border.push(at(x, 0), at(x, h - 1));
  for (let y = 0; y < h; y++) border.push(at(0, y), at(w - 1, y));
  const med = [0, 1, 2].map((c) => border.map((p) => p[c]).sort((a, b) => a - b)[border.length >> 1]);
  const bgShare = border.filter((p) => dist2(p, med) < 30 ** 2).length / border.length;
  // Background = pixels of that color connected to the edge of the photo (flood fill), so white
  // stripes or dots inside the garment stay part of it.
  const bg = new Uint8Array(w * h);
  if (bgShare > 0.6) {
    const near = (x, y) => dist2(at(x, y), med) < 34 ** 2;
    const stack = [];
    for (let x = 0; x < w; x++) stack.push([x, 0], [x, h - 1]);
    for (let y = 0; y < h; y++) stack.push([0, y], [w - 1, y]);
    while (stack.length) {
      const [x, y] = stack.pop();
      if (x < 0 || y < 0 || x >= w || y >= h || bg[y * w + x] || !near(x, y)) continue;
      bg[y * w + x] = 1;
      stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
    }
    // Mostly "background"? Then it's a close-up of the fabric itself, not a product shot: keep it all.
    if (bg.reduce((t, v) => t + v, 0) > w * h * 0.75) bg.fill(0);
  }
  // 2. The garment's pixels (and which ones are garment, for the print check).
  const fg = [], mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!bg[y * w + x]) { fg.push(at(x, y)); mask[y * w + x] = 1; }
  }
  // 3. Up to 5 clusters (k-means, a few rounds is plenty at this size).
  const k = 5;
  let centers = Array.from({ length: k }, (_, i) => fg[Math.floor(((i + 0.5) / k) * fg.length)].slice());
  const assign = new Uint8Array(fg.length);
  for (let round = 0; round < 8; round++) {
    const sum = centers.map(() => [0, 0, 0, 0]);
    fg.forEach((p, i) => {
      let best = 0, bd = Infinity;
      centers.forEach((c, j) => { const dd = dist2(p, c); if (dd < bd) { bd = dd; best = j; } });
      assign[i] = best; const s = sum[best]; s[0] += p[0]; s[1] += p[1]; s[2] += p[2]; s[3]++;
    });
    centers = sum.map((s, j) => (s[3] ? [s[0] / s[3], s[1] / s[3], s[2] / s[3]] : centers[j]));
  }
  const counts = centers.map(() => 0); assign.forEach((j) => counts[j]++);
  // 4. Fold shadows and highlights into the color they belong to: a smaller cluster with about the same
  //    hue (or both nearly gray) joins the bigger one. Then name what's left.
  const order = centers.map((c, j) => ({ c, n: counts[j], x: hsl(...c) })).filter((o) => o.n).sort((a, b) => b.n - a.n);
  const hueGap = (a, b) => { const d = Math.abs(a - b) % 360; return Math.min(d, 360 - d); };
  // a) Soft edges: a small cluster lying between two bigger ones is just their edges blended together
  //    (dots on a background). It counts toward the nearer of the two, without changing either.
  let groups = order.map((o) => ({ ...o }));
  const between = (o, a, b) => { for (let t = 0.15; t <= 0.86; t += 0.07) if (dist2(o.c, a.c.map((v, i) => v * (1 - t) + b.c[i] * t)) < 20 ** 2) return true; return false; };
  for (const o of [...groups].sort((x, y) => x.n - y.n)) {
    if (o.n / fg.length > 0.25) continue;
    const big = groups.filter((g) => g !== o && g.n > o.n);
    let home = null;
    for (const a of big) for (const b of big) if (!home && a !== b && between(o, a, b)) home = dist2(o.c, a.c) < dist2(o.c, b.c) ? a : b;
    if (home) { home.n += o.n; groups = groups.filter((g) => g !== o); }
  }
  // b) Shadows and highlights: about the same hue and saturation, a bit lighter or darker. Averaged in.
  const kept = [];
  for (const o of groups.sort((x, y) => y.n - x.n)) {
    const same = kept.find((k) => Math.abs(k.x.l - o.x.l) < 0.3 && ((k.x.s < 0.15 && o.x.s < 0.15) || (k.x.s >= 0.15 && o.x.s >= 0.15 && hueGap(k.x.h, o.x.h) < 20 && Math.abs(k.x.s - o.x.s) < 0.3)));
    if (same) { same.c = same.c.map((v, i) => (v * same.n + o.c[i] * o.n) / (same.n + o.n)); same.n += o.n; same.x = hsl(...same.c); }
    else kept.push({ ...o });
  }
  if (process.env.COLORS_DEBUG) console.log(kept.map((o) => [o.c.map(Math.round), +(o.n / fg.length).toFixed(2), family(...o.c)]));
  const share = {};
  for (const o of kept) {
    if (o.x.l < 0.1 && o.n / fg.length < 0.35) continue; // deep shadows, unless the item is black
    const f = family(...o.c);
    share[f] = (share[f] || 0) + o.n / fg.length;
  }
  const ranked = Object.entries(share).sort((a, b) => b[1] - a[1]);
  const colors = ranked.filter(([, s], i) => i === 0 || s >= 0.07).slice(0, 3).map(([f]) => f); // small motifs (navy dots) count too
  // 5. Busy print: lots of sharp color changes between neighboring garment pixels.
  let pairs = 0, jumps = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w - 1; x++) {
    if (!mask[y * w + x] || !mask[y * w + x + 1]) continue;
    pairs++; if (dist2(at(x, y), at(x + 1, y)) > 55 ** 2) jumps++;
  }
  for (let y = 0; y < h - 1; y++) for (let x = 0; x < w; x++) {
    if (!mask[y * w + x] || !mask[(y + 1) * w + x]) continue;
    pairs++; if (dist2(at(x, y), at(x, y + 1)) > 55 ** 2) jumps++;
  }
  const edgy = pairs ? jumps / pairs : 0;
  const second = ranked[1]?.[1] || 0;
  const pattern = edgy > 0.09 || (edgy > 0.04 && second >= 0.15);
  return { colors, pattern };
}

async function fetchImage(rawUrl, { timeoutMs = 9000 } = {}) {
  const u = checkUrl(rawUrl);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    // Ask for JPEG/PNG/WebP; Shopify and most stores serve one of these.
    const res = await fetch(u.href, { headers: { "User-Agent": UA, Accept: "image/webp,image/png,image/jpeg,image/*;q=0.8" }, redirect: "follow", signal: ctrl.signal });
    checkUrl(res.url || u.href); // never follow a redirect into a private address
    if (!res.ok) throw httpError(502, `Photo returned ${res.status}`);
    const type = res.headers.get("content-type") || "";
    if (type && !/^image\//i.test(type)) throw httpError(415, "That link isn't a photo");
    if (Number(res.headers.get("content-length") || 0) > MAX_IMAGE_BYTES) throw httpError(413, "Photo too large");
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_IMAGE_BYTES) throw httpError(413, "Photo too large");
    return buf;
  } finally { clearTimeout(timer); }
}

async function lookFromImage(buf) {
  const { data, info } = await sharp(buf, { limitInputPixels: 40_000_000 }).rotate().flatten({ background: "#ffffff" })
    .resize(128, 128, { fit: "inside" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return analyze(data, info.width, info.height);
}

async function lookFromUrl(url) { return lookFromImage(await fetchImage(url)); }

module.exports = { lookFromUrl, lookFromImage, analyze, family, FAMILIES };
