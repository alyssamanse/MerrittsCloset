// Outfit picker rules. Pure functions (no page, no network), so they can be tested on their own.
//
// A "piece" is one print in one style from her closet: Little Sleepies "Mermaids" Zippy, say.
// Outgrown prints are skipped. Warmth is guessed from the style and the name, and the owner's
// corrections (data.warmth, keyed "printId|Style") win over the guess.

export const WARMTHS = ["light", "mid", "warm"];
const W = { light: 0, mid: 1, warm: 2 };

// ── what each style is for ──────────────────────────────────────────
const ROLE_BY_TYPE = {
  "romper": "day", "bodysuit": "day", "two-piece daywear": "day", "dress": "day", "bubble": "day", "separates": "day", "shorty": "day",
  "zippy": "sleep", "footie": "sleep", "two-piece pjs": "sleep", "pajamas": "sleep",
  "swim": "swim",
  "outerwear": "layer",
  "sleep bag": "sleepLayer", "swaddle": "sleepLayer",
  "hat": "hat", "bow": "bow", "shoes": "shoes", "bib": "bib", "blanket": "blanket", "accessory": "extra",
};
export function roleOf(type) {
  const t = String(type || "").toLowerCase().trim();
  if (ROLE_BY_TYPE[t]) return ROLE_BY_TYPE[t];
  if (/snowsuit|bunting|jacket|coat|cardigan|sweater|hoodie|vest|pullover|fleece|sweatshirt|poncho/.test(t)) return "layer";
  if (/sleep ?sack|sleep ?bag|wearable blanket/.test(t)) return "sleepLayer";
  if (/pj|pajama|sleeper|gown/.test(t)) return "sleep";
  if (/sock|tight/.test(t)) return "socks";
  if (/bonnet|beanie|cap|hat/.test(t)) return "hat";
  if (/shoe|boot|sandal|moccasin|bootie/.test(t)) return "shoes";
  if (/bow|headband/.test(t)) return "bow";
  if (/bib|burp/.test(t)) return "bib";
  if (/blanket|swaddle|lovey/.test(t)) return "blanket";
  return "day"; // something to wear
}

// ── warmth guess ────────────────────────────────────────────────────
const WARM_WORDS = /fleece|sherpa|quilt|puffer|knit|sweater|flannel|velour|wool|thermal|fur|corduroy|cord\b|snow|winter|cozy|teddy|plush|down\b/;
const LIGHT_WORDS = /\bshorts?\b|shorty|tank|sleeveless|linen|gauze|muslin|summer|seersucker|eyelet|swim|terry|\bss\b|short[- ]sleeve/;
export function guessWarmth(type, name) {
  const t = String(type || "").toLowerCase(), n = ` ${String(name || "").toLowerCase()} `;
  if (WARM_WORDS.test(n) || WARM_WORDS.test(t)) return "warm";
  if (LIGHT_WORDS.test(n) || LIGHT_WORDS.test(t)) return "light";
  if (["shorty", "bubble", "swim"].includes(t)) return "light";
  if (roleOf(t) === "layer") return /cardigan|vest|light/.test(t + n) ? "mid" : "warm";
  return "mid";
}

// ── colors ──────────────────────────────────────────────────────────
// Each print gets up to 3 color families and whether it's a busy print or a solid.
// Guessed from the name ("Strawberry Patch" → red, print), and the owner can correct it (data.looks).
export const COLORS = {
  pink: { label: "Pink", hex: "#F2A7B8" }, red: { label: "Red", hex: "#C8373B" }, orange: { label: "Orange", hex: "#EE8A3C" },
  yellow: { label: "Yellow", hex: "#F2CE4B" }, green: { label: "Green", hex: "#8FAE7E" }, blue: { label: "Blue", hex: "#8DB4DA" },
  navy: { label: "Navy", hex: "#22345A" }, purple: { label: "Purple", hex: "#B39DD3" }, brown: { label: "Brown", hex: "#9A6B4B" },
  cream: { label: "Cream", hex: "#EFE4D2" }, white: { label: "White", hex: "#FFFFFF" }, gray: { label: "Gray", hex: "#A7A9AC" }, black: { label: "Black", hex: "#222222" },
};
export const NEUTRALS = new Set(["cream", "white", "gray", "black", "brown", "navy"]);
const COLOR_WORDS = [
  ["pink", /\b(pink|blush|rose|rosy|peony|ballet|bubblegum|petal|flamingo|cotton candy|mauve|dusty rose|tutu)\b/],
  ["red", /\b(red|cherry|cherries|strawberr(y|ies)|ladybugs?|apples?|poppy|poppies|crimson|cranberry|berry|berries|scarlet|candy cane|santa|valentine)\b/],
  ["orange", /\b(orange|peach|apricot|coral|pumpkins?|clementine|tangerine|rust|terracotta|persimmon|fox|foxes|marigold)\b/],
  ["yellow", /\b(yellow|lemons?|honey|mustard|butter|buttercup|sunshine|sunflowers?|daffodil|bananas?|ducks?|duckies|bees?|goldenrod|marigold)\b/],
  ["green", /\b(green|sage|olive|mint|moss|fern|pine|pickles?|clover|shamrock|frogs?|dinos?|dinosaurs?|cactus|leaf|leaves|forest|jade|pistachio|matcha|avocado|eucalyptus|meadow)\b/],
  ["blue", /\b(blue|sky|ocean|sea|seas|denim|chambray|blueberr(y|ies)|whales?|periwinkle|cornflower|aqua|teal|robin|bluebell|waves?)\b/],
  ["navy", /\b(navy|midnight|sailor|nautical|indigo)\b/],
  ["purple", /\b(purple|lavender|lilac|plum|grape|violet|wisteria|amethyst|iris)\b/],
  ["brown", /\b(brown|cocoa|mocha|chocolate|tan|camel|caramel|toffee|coffee|bears?|teddy|acorns?|hazelnut|walnut|cinnamon|gingerbread|leopard)\b/],
  ["cream", /\b(cream|oat|oatmeal|ivory|sand|natural|vanilla|bone|ecru|wheat|beige|almond|biscuit|latte|pebble|stone|mushrooms?|toadstools?)\b/],
  ["white", /\b(white|snow|snowflakes?|pearl|clouds?|cloud|coconut|milk|daisy|daisies)\b/],
  ["gray", /\b(gr[ae]y|charcoal|slate|fog|silver|ash|elephants?|koala)\b/],
  ["black", /\b(black|onyx|ink|noir|panda)\b/],
];
const MOTIF = /\b(floral|flowers?|stripes?|striped|dots?|polka|check|checks|gingham|plaid|tartan|print|friends|patch|garden|meadow|party|animals?|fruit|confetti|hearts?|stars?|moons?|rainbows?|safari|zoo|farm|woodland|forest|bunn(y|ies)|bears?|dinos?|dinosaurs?|whales?|ducks?|bees?|foxes|toadstools?|mushrooms?|strawberr(y|ies)|cherries|lemons?|apples?|pumpkins?|leopard|snowflakes?|trucks?|cars?|boats?|sailboats?|ditsy|calico|paisley|toile|fair isle|argyle|holiday|christmas|halloween|bows?)\b/;
// (fabric words don't make something a print)
export function guessLook(name) {
  const n = ` ${String(name || "").toLowerCase().replace(/[^a-z ]+/g, " ")} `;
  const colors = [];
  for (const [fam, re] of COLOR_WORDS) if (re.test(n) && colors.length < 3) colors.push(fam);
  // A motif word ("stripe", "bunnies", "floral") means a busy print; just color words ("Oat", "Blush Rib") a solid.
  // Anything else (like "Mermaids") is unknown until the owner says.
  const pattern = MOTIF.test(n) ? true : colors.length ? false : null;
  return { colors, pattern };
}
// Map one of "Her Colors" (a hex) to a family, so pieces in her colors can be favored.
export function hexFamily(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || ""); if (!m) return "";
  const [r, g, b] = m.slice(1).map((x) => parseInt(x, 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d) h = max === r ? 60 * (((g - b) / d) % 6) : max === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
  if (h < 0) h += 360;
  if (s < 0.12 || d < 0.06) return l > 0.9 ? "white" : l < 0.16 ? "black" : l > 0.8 ? "cream" : "gray";
  if (h >= 20 && h < 55 && l > 0.78) return "cream";
  if (h >= 20 && h < 60 && d < 0.2) return l > 0.5 ? "cream" : "brown"; // oatmeal, sand, taupe, even in shadow
  if (h >= 10 && h < 45 && l < 0.45) return "brown";
  if (h >= 200 && h < 250 && l < 0.32) return "navy";
  if (l > 0.82 && s < 0.45) return h >= 65 && h < 170 ? "green" : h >= 170 && h < 250 ? "blue" : h >= 250 && h < 330 ? "purple" : h >= 330 || h < 20 ? "pink" : "cream"; // pastels
  if (h < 12 || h >= 330) return l > 0.7 || s < 0.35 ? "pink" : "red";
  if (h < 42) return l > 0.78 ? "pink" : "orange";
  if (h < 65) return "yellow";
  if (h < 170) return "green";
  if (h < 250) return "blue";
  if (h < 290) return "purple";
  return "pink";
}
const pair = (a, b) => [a, b].sort().join("+");
const HARMONY = new Set(["green+pink", "pink+purple", "pink+yellow", "blue+yellow", "blue+green", "green+yellow", "purple+yellow", "green+purple", "blue+orange", "blue+pink", "orange+yellow", "blue+purple", "brown+green", "brown+orange", "brown+pink", "cream+green"].map((x) => pair(...x.split("+"))));
const CLASH = new Set(["orange+pink", "orange+red", "purple+red", "orange+purple", "green+red"].map((x) => pair(...x.split("+"))));
const hues = (p) => (p.colors || []).filter((c) => !NEUTRALS.has(c));
// How well two pieces go together, with a short reason.
export function colorMatch(a, b) {
  const ac = a.colors || [], bc = b.colors || [];
  if (!ac.length || !bc.length) return { score: 0, why: "" };
  if (a.pattern && b.pattern) return { score: -4, why: "two busy prints" };
  const ah = hues(a), bh = hues(b);
  const shared = ah.find((c) => bh.includes(c));
  if (shared) return { score: 3, why: `picks up the ${shared}` };
  if (!bh.length) return { score: 2, why: a.pattern ? `a ${bc[0]} ${b.role === "layer" ? "layer" : "piece"} lets the print shine` : `${bc[0]} goes with everything` };
  if (!ah.length) return { score: 2, why: `${bh[0]} pops against ${ac[0]}` };
  for (const x of ah) for (const y of bh) if (CLASH.has(pair(x, y))) return { score: -3, why: `${x} and ${y} can clash` };
  for (const x of ah) for (const y of bh) if (HARMONY.has(pair(x, y))) return { score: 2, why: `${x} and ${y} go together` };
  return { score: 0, why: "" };
}

// ── sizes (mirrors sizeForStyle in app.js) ──────────────────────────
const BRAND_TAIL = new Set(["co", "company", "inc", "llc", "shop", "store", "boutique", "clothing", "baby", "kids"]);
export const brandKey = (name) => {
  const w = String(name || "").toLowerCase().replace(/&/g, " and ").replace(/[’'.]/g, "").replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
  if (w[0] === "the" && w.length > 1) w.shift();
  while (w.length > 1 && BRAND_TAIL.has(w[w.length - 1])) w.pop();
  return w.join(" ");
};
function sizeFor(brand, type) {
  if (!brand) return "";
  const rows = brand.styleSizes || [];
  const t = String(type || "").toLowerCase().trim();
  const parts = (r) => r.style.toLowerCase().split(/\s*(?:,|&|\/|\+|\band\b)\s*/).map((x) => x.trim()).filter(Boolean);
  const hit = rows.find((r) => r.style.toLowerCase().trim() === t) || rows.find((r) => t.includes(r.style.toLowerCase().trim())) || rows.find((r) => parts(r).some((w) => t.includes(w)));
  return hit ? hit.size : brand.currentSize || "";
}

// Pieces marked "too big" come back after this long (she grows); "too small" stay out.
export const BIG_DAYS = 30;
export function fitOf(data, key, now = Date.now()) {
  const f = data?.fits?.[key];
  if (!f) return "";
  if (f.fit === "small") return "small";
  return now - (f.at || 0) < BIG_DAYS * 86400000 ? "big" : "";
}
// Every wearable piece in her closet (skipping outgrown prints and pieces that don't fit right now).
export function piecesFrom(data, { now = Date.now(), all = false } = {}) {
  const brands = Object.values(data?.brands || {});
  const fixes = data?.warmth || {}, looks = data?.looks || {}, autos = data?.autoLooks || {};
  const out = [];
  for (const p of Object.values(data?.prints || {})) {
    if (p.outgrown) continue;
    const brand = brands.find((b) => brandKey(b.name) === brandKey(p.brand));
    // Yours first, then what was read from the photo, then a guess from the name.
    const set = looks[p.id], auto = autos[p.id]?.colors?.length ? autos[p.id] : null, guess = guessLook(p.printName);
    const base = auto ? { colors: auto.colors, pattern: auto.pattern ?? guess.pattern } : guess;
    const look = set ? { colors: set.colors?.length ? set.colors : base.colors, pattern: set.pattern ?? base.pattern, lookGuessed: false, lookSource: "you" }
      : { ...base, lookGuessed: true, lookSource: auto ? "photo" : "name" };
    for (const type of p.types || []) {
      const key = `${p.id}|${type}`;
      if (!all && fitOf(data, key, now)) continue;
      const role = roleOf(type);
      const guess = guessWarmth(type, `${p.printName || ""} ${p.brand || ""}`);
      out.push({
        key, printId: p.id, type, role, brand: p.brand || "", printName: p.printName || "", image: p.image || "", url: p.url || "",
        favorite: !!p.favorite, size: sizeFor(brand, type),
        warmth: WARMTHS.includes(fixes[key]) ? fixes[key] : guess, guessed: !WARMTHS.includes(fixes[key]),
        colors: look.colors, pattern: look.pattern, lookGuessed: look.lookGuessed, lookSource: look.lookSource,
      });
    }
  }
  return out;
}

// ── the outing ──────────────────────────────────────────────────────
export const ACTIVITIES = {
  home:     { label: "Home day",        emoji: "🏠", place: "inside",  car: false, messy: false, sleepOk: true },
  errands:  { label: "Errands",         emoji: "🛒", place: "mix",     car: true,  messy: false },
  park:     { label: "Park or walk",    emoji: "🌳", place: "outside", car: false, messy: false, practical: true },
  playdate: { label: "Playdate",        emoji: "🧸", place: "mix",     car: true,  messy: false, practical: true },
  daycare:  { label: "Daycare",         emoji: "🎒", place: "mix",     car: true,  messy: true,  practical: true, spare: true },
  family:   { label: "Seeing family",   emoji: "💕", place: "mix",     car: true,  messy: false, showOff: true },
  dressy:   { label: "Dressed up",      emoji: "🎀", place: "mix",     car: true,  messy: false, dressy: true, showOff: true },
  bedtime:  { label: "Bedtime",         emoji: "🌙", place: "inside",  car: false, messy: false, bedtime: true },
};
export const INDOOR_F = 70;

// Weather over the outing, from Open-Meteo's hourly forecast (°F, mph).
export function summarize(hourly, startMs, hours) {
  const end = startMs + Math.max(1, hours) * 3600000;
  const rows = [];
  for (let i = 0; i < (hourly?.time || []).length; i++) {
    const t = hourly.timeMs ? hourly.timeMs[i] : Date.parse(hourly.time[i]);
    if (t + 3600000 > startMs && t < end) rows.push(i);
  }
  if (!rows.length) return null;
  const pick = (k) => rows.map((i) => hourly[k]?.[i]).filter((v) => typeof v === "number");
  const min = (a) => (a.length ? Math.min(...a) : null), max = (a) => (a.length ? Math.max(...a) : null);
  const codes = pick("weather_code");
  return {
    temp: Math.round(pick("temperature_2m").reduce((a, b) => a + b, 0) / Math.max(1, pick("temperature_2m").length)),
    feelsLo: Math.round(min(pick("apparent_temperature"))), feelsHi: Math.round(max(pick("apparent_temperature"))),
    rain: max(pick("precipitation_probability")) ?? 0, wind: Math.round(max(pick("wind_speed_10m")) ?? 0), uv: Math.round(max(pick("uv_index")) ?? 0),
    code: codes.length ? Math.max(...codes) : 0, snow: codes.some((c) => (c >= 71 && c <= 77) || c === 85 || c === 86),
  };
}

// What a feels-like temperature calls for (babies: about one layer more than you).
export function band(f) {
  if (f >= 78) return { name: "hot", want: "light", ok: ["light", "mid"], layer: false, hat: "sun" };
  if (f >= 68) return { name: "warm", want: "mid", ok: ["light", "mid"], layer: false, hat: "" };
  if (f >= 58) return { name: "mild", want: "mid", ok: ["mid", "warm"], layer: true, hat: "" };
  if (f >= 40) return { name: "cool", want: "warm", ok: ["mid", "warm"], layer: true, hat: "warm" };
  return { name: "cold", want: "warm", ok: ["warm", "mid"], layer: true, hat: "warm", extra: true };
}

// Steady per-piece "randomness": the same seed and piece always get the same nudge, so removing one
// piece (too big, too small) doesn't reshuffle the other outfits.
function noise(seed, key) {
  let h = 2166136261 ^ seed;
  for (let i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 16777619); }
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}
// A tiny seeded random, so Shuffle gives a new set but the same seed gives the same set.
function rng(seed) {
  let s = (seed >>> 0) || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}

// ── putting outfits together ────────────────────────────────────────
// outing: { activity, place, car, messy, favorites }  weather: summarize() result or null
export function suggest(pieces, weather, outing, { seed = 1, count = 3, herColors = [] } = {}) {
  const herFams = new Set(herColors.map((c) => hexFamily(c.hex)).filter(Boolean));
  const act = ACTIVITIES[outing.activity] || ACTIVITIES.home;
  const place = act.bedtime ? "inside" : outing.place || act.place;
  const out = weather && place !== "inside" ? weather.feelsLo : INDOOR_F;
  const hi = weather && place !== "inside" ? weather.feelsHi : INDOOR_F;
  // The main piece is chosen for where she spends most of the time.
  const baseTemp = act.bedtime ? INDOOR_F : place === "outside" ? out : place === "mix" ? (out < 45 ? 62 : INDOOR_F) : INDOOR_F;
  const b = band(baseTemp), outside = band(out);
  const rand = rng(seed);
  const by = (role) => pieces.filter((p) => p.role === role);

  // Score each possible main piece. Higher is better; a little randomness breaks ties so Shuffle varies.
  const bases = pieces.filter((p) => {
    if (act.bedtime) return p.role === "sleep";
    if (p.role === "sleep") return act.sleepOk || outing.activity === "errands"; // zippies are fine for a quick errand or a day at home
    return p.role === "day" || (p.role === "swim" && baseTemp >= 78 && outing.activity === "park");
  });
  const score = (p) => {
    let s = 0;
    if (p.warmth === b.want) s += 6; else if (b.ok.includes(p.warmth)) s += 3; else s -= 8;
    if (p.role === "sleep" && !act.bedtime) s -= act.sleepOk ? 0 : 3;
    if (act.dressy) s += /dress|bubble|romper/i.test(p.type) ? 5 : /separates|daywear/i.test(p.type) ? 1 : -4;
    if (act.practical) s += /two-piece daywear|separates|romper|shorty/i.test(p.type) ? 2 : /dress|bubble/i.test(p.type) ? -2 : 0;
    if ((outing.favorites || act.showOff) && p.favorite) s += 3;
    if (p.role === "swim") s -= 2;
    if (herFams.size && (p.colors || []).some((c) => herFams.has(c))) s += 1.5; // one of "Her Colors"
    return s + noise(seed, p.key) * 2.5;
  };
  const ranked = bases.map((p) => ({ p, s: score(p) })).sort((a, c) => c.s - a.s);

  // Layers, hats and the rest, for the outdoor part.
  const needLayer = !act.bedtime && place !== "inside" && outside.layer;
  const layers = by("layer").sort((a, c) => (W[c.warmth] - W[a.warmth]) * (outside.name === "cold" || outside.name === "cool" ? 1 : -1) || noise(seed, a.key) - noise(seed, c.key));
  const hats = by("hat"), shoes = by("shoes"), bows = by("bow"), bibs = by("bib"), sleepLayers = by("sleepLayer"), blankets = by("blanket");

  const tips = [];
  if (act.bedtime) {
    tips.push("For a room around 68–72°F. If it runs cooler, add the sleep bag or a warmer pajama; warmer, go lighter.");
    tips.push("Safe sleep: no hats or loose blankets in the crib.");
  } else if (weather && place !== "inside") {
    if (needLayer) tips.push(outing.car
      ? "Car seat: take the coat off to buckle her in, then put it on backwards or tuck a blanket over the straps."
      : "Babies are comfiest in about one more layer than you.");
    if (weather.feelsHi - weather.feelsLo >= 15) tips.push(`It goes from ${weather.feelsLo}° to ${weather.feelsHi}° while you're out, so dress in layers you can peel off.`);
    if (weather.rain >= 40) tips.push(`${weather.rain}% chance of rain: bring the stroller rain cover.`);
    if (weather.snow) tips.push("Snow is possible: warm socks and a blanket for the stroller.");
    if (weather.wind >= 15) tips.push(`Windy (up to ${weather.wind} mph): a hat and a stroller cover help.`);
    if (weather.uv >= 3 && hi >= 60) tips.push(`UV index ${weather.uv}: sun hat and shade.`);
    if (outside.extra) tips.push("Very cold: mittens and a blanket or footmuff over her legs.");
  }
  if (outing.messy || act.messy) tips.push(act.spare ? "Pack a spare outfit." : "Messy day: a bib, and maybe a spare outfit.");

  // Of the choices, the one that goes best with what she's already wearing (ties broken at random).
  const matchWith = (chosen) => (arr) => {
    let best = null, bestScore = -Infinity;
    for (const x of arr) {
      const sc = chosen.reduce((t, c) => t + colorMatch(c, x).score, 0) + noise(seed, `${chosen[0].key}>${x.key}`) * 1.2;
      if (sc > bestScore) { best = x; bestScore = sc; }
    }
    return best;
  };
  const extras = (pickAny, main) => {
    const chosen = [main];
    const pick = (arr) => { const x = matchWith(chosen)(arr) || pickAny(arr); chosen.push(x); return x; };
    const parts = [];
    if (act.bedtime) {
      if (sleepLayers.length) parts.push({ ...pick(sleepLayers), why: "If the room is cool" });
      return parts;
    }
    if (needLayer) {
      // Warmest layers first when it's cold, lightest when it's mild; colors decide among those.
      const tier = layers.length ? layers.filter((x) => x.warmth === layers[0].warmth) : [];
      const l = tier.length ? pick(tier) : null;
      parts.push(l ? { ...l, why: outing.car ? "For outside (off in the car seat)" : "For outside" } : { generic: true, label: outside.name === "cold" ? "A warm coat or snowsuit" : "A jacket or cardigan", why: "Not in her closet yet" });
    }
    if (place !== "inside" && outside.hat) {
      const ok = hats.filter((x) => (outside.hat === "sun" ? x.warmth !== "warm" : x.warmth !== "light"));
      const h = ok.length ? pick(ok) : null;
      parts.push(h ? { ...h, why: outside.hat === "sun" ? "Sun hat" : "Warm hat" } : { generic: true, label: outside.hat === "sun" ? "A sun hat" : "A warm hat", why: "Not in her closet yet" });
    }
    if (place !== "inside" && baseTemp < 68) parts.push({ generic: true, label: "Socks", why: "Warm feet" });
    if ((act.dressy || place !== "inside") && shoes.length && (act.dressy || outside.name !== "hot")) parts.push({ ...pick(shoes), why: "" });
    if ((act.dressy || act.showOff) && bows.length) parts.push({ ...pick(bows), why: "Finishing touch" });
    if ((outing.messy || act.messy) && bibs.length) parts.push({ ...pick(bibs), why: "For mealtime" });
    if (outing.car && needLayer && blankets.length && outside.name === "cold") parts.push({ ...pick(blankets), why: "Over the car seat straps" });
    return parts;
  };

  const outfits = [];
  const used = new Set();
  for (const { p } of ranked) {
    if (outfits.length >= count) break;
    if (used.has(p.key)) continue;
    used.add(p.key);
    let n = outfits.length;
    const pick = (arr) => arr[(n + Math.floor(rand() * arr.length)) % arr.length];
    const ex = extras(pick, p);
    outfits.push({ main: p, extras: ex, ...colorNotes(p, ex) });
  }

  // Nothing fits the weather well? Say so rather than pretend.
  const fit = outfits.filter((o) => b.ok.includes(o.main.warmth)).length;
  const warning = !pieces.length ? "Her closet is empty. Add clothes on Merritt's Closet first."
    : !outfits.length ? (act.bedtime ? "No pajamas, zippies or footies in her closet yet." : "Nothing in her closet fits this outing yet.")
    : !fit ? `Nothing in her closet is quite ${b.want === "light" ? "light" : b.want === "warm" ? "warm" : "right"} enough for ${baseTemp}°. These are the closest.` : "";

  return { outfits, tips, place, baseTemp, band: b.name, outsideBand: outside.name, warning };
}

// Why the pieces go together (or a heads-up when nothing better was in her closet).
function colorNotes(main, extras) {
  const notes = [], warns = [];
  for (const x of extras) {
    if (x.generic) continue;
    const m = colorMatch(main, x);
    const name = (x.type || "").toLowerCase();
    if (m.score > 0 && m.why) notes.push(`${cap(name)} ${m.why}`);
    if (m.score < 0) warns.push(m.why === "two busy prints" ? `The ${name} is a print too. A solid would look calmer.` : `Heads-up: ${m.why}.`);
  }
  return { why: notes.slice(0, 2), heads: warns.slice(0, 1) };
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// Open-Meteo weather codes in plain words.
export function describe(code) {
  if (code === 0) return ["Clear", "☀️"];
  if (code <= 2) return ["Partly cloudy", "⛅"];
  if (code === 3) return ["Cloudy", "☁️"];
  if (code === 45 || code === 48) return ["Foggy", "🌫️"];
  if (code >= 51 && code <= 57) return ["Drizzle", "🌦️"];
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return ["Rain", "🌧️"];
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return ["Snow", "🌨️"];
  if (code >= 95) return ["Storms", "⛈️"];
  return ["", "🌤️"];
}
