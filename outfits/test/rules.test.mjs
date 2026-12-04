import test from "node:test";
import assert from "node:assert";
import { piecesFrom, guessWarmth, roleOf, suggest, summarize, band } from "../rules.js";

const data = {
  brands: { b1: { name: "Little Sleepies", currentSize: "6–12M", styleSizes: [{ style: "Zippy", size: "3–6M" }] }, b2: { name: "Posh Peanut", currentSize: "6–12M" } },
  prints: {
    a: { id: "a", brand: "Little Sleepies", printName: "Mermaids", types: ["Zippy", "Shorty"], favorite: true },
    b: { id: "b", brand: "Posh Peanut", printName: "Honey Bears", types: ["Romper", "Bow"] },
    c: { id: "c", brand: "Posh Peanut", printName: "Pink Stripe", types: ["Dress"] },
    d: { id: "d", brand: "Kyte Baby", printName: "Oat Sherpa", types: ["Outerwear"] },
    e: { id: "e", brand: "Kyte Baby", printName: "Fleece Cloud", types: ["Two-piece daywear"] },
    f: { id: "f", brand: "Old", printName: "Too Small", types: ["Romper"], outgrown: true },
    g: { id: "g", brand: "Jamie Kay", printName: "Knit Bonnet", types: ["Hat"] },
  },
  warmth: { "b|Romper": "light" },
};
const P = piecesFrom(data);
const hourly = (temp, opts = {}) => {
  const start = Date.parse("2026-12-04T09:00");
  const n = 6, time = [], timeMs = [];
  for (let i = 0; i < n; i++) { timeMs.push(start + i * 3600000); time.push(""); }
  const fill = (v) => Array.from({ length: n }, (_, i) => (typeof v === "function" ? v(i) : v));
  return { time, timeMs, temperature_2m: fill(temp), apparent_temperature: fill(opts.feels ?? temp), precipitation_probability: fill(opts.rain ?? 0), wind_speed_10m: fill(opts.wind ?? 5), uv_index: fill(opts.uv ?? 1), weather_code: fill(opts.code ?? 0) };
};
const start = Date.parse("2026-12-04T09:00");

test("pieces: one per print and style, outgrown skipped, sizes and owner fixes applied", () => {
  assert.equal(P.length, 8);
  assert.ok(!P.some((p) => p.printId === "f"));
  assert.equal(P.find((p) => p.key === "a|Zippy").size, "3–6M");
  assert.equal(P.find((p) => p.key === "a|Shorty").size, "6–12M");
  const r = P.find((p) => p.key === "b|Romper");
  assert.equal(r.warmth, "light"); assert.equal(r.guessed, false);
});

test("warmth guesses from style and name", () => {
  assert.equal(guessWarmth("Shorty", "Mermaids"), "light");
  assert.equal(guessWarmth("Two-piece daywear", "Fleece Cloud"), "warm");
  assert.equal(guessWarmth("Zippy", "Mermaids"), "mid");
  assert.equal(guessWarmth("Outerwear", "Oat"), "warm");
  assert.equal(roleOf("Snowsuit"), "layer");
  assert.equal(roleOf("Socks"), "socks");
});

test("cold park walk: warm main piece, coat, hat, car seat tip only with the car", () => {
  const w = summarize(hourly(35), start, 2);
  const r = suggest(P, w, { activity: "park", car: false }, { seed: 3 });
  assert.equal(r.outfits[0].main.warmth, "warm");
  assert.ok(r.outfits[0].extras.some((x) => x.key === "d|Outerwear"));
  assert.ok(r.outfits[0].extras.some((x) => x.key === "g|Hat"));
  assert.ok(!r.tips.some((t) => /Car seat/.test(t)));
  const r2 = suggest(P, w, { activity: "errands", car: true }, { seed: 3 });
  assert.ok(r2.tips.some((t) => /Car seat/.test(t)));
});

test("hot day: light pieces first, no coat, sun hat suggested", () => {
  const w = summarize(hourly(88, { uv: 7 }), start, 2);
  const r = suggest(P, w, { activity: "park" }, { seed: 1 });
  assert.equal(r.outfits[0].main.warmth, "light");
  assert.ok(!r.outfits.some((o) => o.extras.some((x) => x.role === "layer")));
  assert.ok(r.tips.some((t) => /UV index 7/.test(t)));
  assert.ok(r.outfits[0].extras.some((x) => x.generic && /sun hat/i.test(x.label)));
});

test("dressed up prefers the dress or romper and adds the bow; no zippies", () => {
  const w = summarize(hourly(72), start, 2);
  const r = suggest(P, w, { activity: "dressy", car: true }, { seed: 5 });
  assert.match(r.outfits[0].main.type, /Dress|Romper/);
  assert.ok(!r.outfits.some((o) => o.main.role === "sleep"));
  assert.ok(r.outfits[0].extras.some((x) => x.type === "Bow"));
});

test("bedtime: sleepwear only, safe-sleep note, weather ignored", () => {
  const r = suggest(P, null, { activity: "bedtime" }, { seed: 1 });
  assert.ok(r.outfits.length >= 1 && r.outfits.every((o) => o.main.role === "sleep"));
  assert.ok(r.tips.some((t) => /no hats or loose blankets/.test(t)));
});

test("rain, wind and a big temperature swing all get tips", () => {
  const w = summarize(hourly((i) => 45 + i * 5, { rain: 70, wind: 20 }), start, 6);
  const r = suggest(P, w, { activity: "park" }, { seed: 1 });
  assert.ok(r.tips.some((t) => /70% chance of rain/.test(t)));
  assert.ok(r.tips.some((t) => /Windy/.test(t)));
  assert.ok(r.tips.some((t) => /dress in layers/.test(t)));
});

test("shuffle changes the picks; same seed gives the same picks; no repeats in one set", () => {
  const w = summarize(hourly(70), start, 2);
  const keys = (s) => suggest(P, w, { activity: "home" }, { seed: s }).outfits.map((o) => o.main.key).join(",");
  assert.equal(keys(7), keys(7));
  const seen = new Set(); for (let s = 1; s < 30; s++) seen.add(keys(s));
  assert.ok(seen.size > 1);
  const r = suggest(P, w, { activity: "home" }, { seed: 2 });
  assert.equal(new Set(r.outfits.map((o) => o.main.key)).size, r.outfits.length);
});

test("an empty closet says so", () => {
  assert.match(suggest([], null, { activity: "home" }).warning, /empty/);
  assert.equal(band(30).name, "cold");
});
