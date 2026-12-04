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

// Every wearable piece in her closet.
export function piecesFrom(data) {
  const brands = Object.values(data?.brands || {});
  const fixes = data?.warmth || {};
  const out = [];
  for (const p of Object.values(data?.prints || {})) {
    if (p.outgrown) continue;
    const brand = brands.find((b) => brandKey(b.name) === brandKey(p.brand));
    for (const type of p.types || []) {
      const key = `${p.id}|${type}`;
      const role = roleOf(type);
      const guess = guessWarmth(type, `${p.printName || ""} ${p.brand || ""}`);
      out.push({
        key, printId: p.id, type, role, brand: p.brand || "", printName: p.printName || "", image: p.image || "", url: p.url || "",
        favorite: !!p.favorite, size: sizeFor(brand, type),
        warmth: WARMTHS.includes(fixes[key]) ? fixes[key] : guess, guessed: !WARMTHS.includes(fixes[key]),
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

// A tiny seeded random, so Shuffle gives a new set but the same seed gives the same set.
function rng(seed) {
  let s = (seed >>> 0) || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}

// ── putting outfits together ────────────────────────────────────────
// outing: { activity, place, car, messy, favorites }  weather: summarize() result or null
export function suggest(pieces, weather, outing, { seed = 1, count = 3 } = {}) {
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
    return s + rand() * 2.5;
  };
  const ranked = bases.map((p) => ({ p, s: score(p) })).sort((a, c) => c.s - a.s);

  // Layers, hats and the rest, for the outdoor part.
  const needLayer = !act.bedtime && place !== "inside" && outside.layer;
  const layers = by("layer").sort((a, c) => (W[c.warmth] - W[a.warmth]) * (outside.name === "cold" || outside.name === "cool" ? 1 : -1) || rand() - 0.5);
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

  const extras = (pick) => {
    const parts = [];
    if (act.bedtime) {
      if (sleepLayers.length) parts.push({ ...pick(sleepLayers), why: "If the room is cool" });
      return parts;
    }
    if (needLayer) {
      const l = layers.length ? pick(layers) : null;
      parts.push(l ? { ...l, why: outing.car ? "For outside (off in the car seat)" : "For outside" } : { generic: true, label: outside.name === "cold" ? "A warm coat or snowsuit" : "A jacket or cardigan", why: "Not in her closet yet" });
    }
    if (place !== "inside" && outside.hat) {
      const h = hats.find((x) => (outside.hat === "sun" ? x.warmth !== "warm" : x.warmth !== "light"));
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
    outfits.push({ main: p, extras: extras(pick) });
  }

  // Nothing fits the weather well? Say so rather than pretend.
  const fit = outfits.filter((o) => b.ok.includes(o.main.warmth)).length;
  const warning = !pieces.length ? "Her closet is empty. Add clothes on Merritt's Closet first."
    : !outfits.length ? (act.bedtime ? "No pajamas, zippies or footies in her closet yet." : "Nothing in her closet fits this outing yet.")
    : !fit ? `Nothing in her closet is quite ${b.want === "light" ? "light" : b.want === "warm" ? "warm" : "right"} enough for ${baseTemp}°. These are the closest.` : "";

  return { outfits, tips, place, baseTemp, band: b.name, outsideBand: outside.name, warning };
}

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
