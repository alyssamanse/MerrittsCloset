// Merritt's Outfits: today's weather + the plan → outfit ideas from her closet.
// Reads the same wishlist document as Merritt's Closet (one read per visit) and never writes,
// except an owner's warmth correction, which goes through the same server as everything else.
// Weather comes straight from Open-Meteo in the browser (free, no key). Location stays on this device.
import { CONFIG } from "../config.js?v=1204-1335";
import { createFirebaseStore, createDemoStore } from "../store.js?v=1204-1335";
import { piecesFrom, suggest, summarize, describe, fitOf, BIG_DAYS, ACTIVITIES, WARMTHS, COLORS } from "./rules.js?v=1204-1335";

const isDemo = new URLSearchParams(location.search).has("demo");
const NAME = CONFIG.babyName || "Merritt";
const KEY = { place: "closet:outfits:place", plan: "closet:outfits:plan", theme: "closet:theme" };
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const safeImg = (u) => (/^(https:|data:image\/)/i.test(u || "") ? u : "");
const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k) || "null"); return v ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

let store = null;
let S = { data: null, user: null, status: "loading" };
let place = load(KEY.place, null);           // { name, lat, lon }
let wx = { status: place ? "loading" : "none", data: null, at: 0, error: "" };
let plan = { activity: "errands", day: "today", slot: "now", hours: 2, place: "", car: true, messy: false, favorites: false, ...load(KEY.plan, {}) };
let seed = Math.floor(Math.random() * 1e9);
let ui = { search: "", results: null, searching: false, editingPlace: !place, warmFor: "", lookFor: "", lookDraft: null, reading: null, fitFor: "" };

// ── light / dark (same switch and setting as Merritt's Closet) ───────
const isDark = () => document.documentElement.dataset.theme === "dark";
function setTheme(dark) {
  if (dark) document.documentElement.dataset.theme = "dark"; else delete document.documentElement.dataset.theme;
  try { localStorage.setItem(KEY.theme, dark ? "dark" : "light"); } catch {}
  const cs = document.querySelector('meta[name="color-scheme"]'); if (cs) cs.content = dark ? "dark" : "light";
  const bar = document.querySelector('meta[name="theme-color"]'); if (bar) bar.content = dark ? "#1C1819" : "#FBF7F2";
}
const themeToggle = () => `<button type="button" class="theme-toggle" role="switch" aria-checked="${isDark()}" aria-label="Dark mode" data-act="theme">
  <svg class="tt-sun" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.2" fill="currentColor"/><g stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6"/></g></svg>
  <span class="tt-track"><span class="tt-knob"></span></span>
  <svg class="tt-moon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 14.6A8.5 8.5 0 0 1 9.4 3.5a8.5 8.5 0 1 0 11.1 11.1z" fill="currentColor"/></svg></button>`;

let toastTimer;
function toast(msg, action) {
  document.querySelector(".toast")?.remove();
  const t = document.createElement("div"); t.className = "toast"; t.setAttribute("role", "status");
  const span = document.createElement("span"); span.textContent = msg; t.appendChild(span);
  if (action) {
    const b = document.createElement("button"); b.className = "toast-btn"; b.type = "button"; b.textContent = action.label;
    b.addEventListener("click", () => { t.remove(); action.run(); }); t.appendChild(b);
  }
  document.body.appendChild(t); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.remove(), action ? 6000 : 2600);
}

// ── weather (Open-Meteo) ─────────────────────────────────────────────
const VARS = "temperature_2m,apparent_temperature,precipitation_probability,weather_code,wind_speed_10m,uv_index";
function demoWeather() {
  const off = -6 * 3600, now = Date.now(), start = Math.floor((now + off * 1000) / 86400000) * 86400000 - off * 1000;
  const h = { time: [], timeMs: [] };
  for (const k of VARS.split(",")) h[k] = [];
  for (let i = 0; i < 48; i++) {
    const hour = i % 24, t = 34 + 14 * Math.max(0, Math.sin(((hour - 7) / 12) * Math.PI));
    h.timeMs.push(start + i * 3600000); h.time.push("");
    h.temperature_2m.push(t); h.apparent_temperature.push(t - 4); h.precipitation_probability.push(hour > 15 ? 45 : 10);
    h.weather_code.push(hour > 15 ? 61 : 3); h.wind_speed_10m.push(9); h.uv_index.push(hour > 9 && hour < 15 ? 2 : 0);
  }
  return { off, hourly: h, current: { temperature_2m: 41, apparent_temperature: 37, weather_code: 3 }, daily: { temperature_2m_max: [48, 47], temperature_2m_min: [33, 35] } };
}
async function loadWeather({ force = false } = {}) {
  if (!place) return;
  if (!force && wx.data && Date.now() - wx.at < 30 * 60000) return;
  wx = { ...wx, status: wx.data ? "ok" : "loading", error: "" }; render();
  try {
    let d;
    if (isDemo) d = demoWeather();
    else {
      const u = `https://api.open-meteo.com/v1/forecast?latitude=${place.lat}&longitude=${place.lon}&current=temperature_2m,apparent_temperature,weather_code&hourly=${VARS}&daily=temperature_2m_max,temperature_2m_min&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto&forecast_days=2`;
      const r = await fetch(u);
      if (!r.ok) throw new Error(`Weather service said ${r.status}`);
      const j = await r.json();
      const off = j.utc_offset_seconds || 0;
      j.hourly.timeMs = j.hourly.time.map((t) => Date.parse(`${t}:00Z`) - off * 1000); // local wall time → real moment
      d = { off, hourly: j.hourly, current: j.current, daily: j.daily };
    }
    wx = { status: "ok", data: d, at: Date.now(), error: "" };
  } catch (e) {
    console.warn(e);
    wx = { ...wx, status: wx.data ? "ok" : "error", error: "Couldn't get the weather. Check your connection and try again." };
  }
  render();
}
async function searchPlaces(q) {
  q = q.trim(); if (!q) return;
  ui = { ...ui, searching: true, results: null }; render();
  try {
    if (isDemo) ui.results = [{ name: "Chicago", admin1: "Illinois", country_code: "US", latitude: 41.88, longitude: -87.63 }];
    else {
      const zip = /^\d{5}$/.test(q);
      const r = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=5&language=en&format=json${zip ? "&countryCode=US" : ""}`);
      ui.results = r.ok ? ((await r.json()).results || []) : [];
    }
  } catch { ui.results = []; }
  ui.searching = false; render();
}
function setPlace(p) {
  place = { name: p.name, lat: Math.round(p.lat * 100) / 100, lon: Math.round(p.lon * 100) / 100 }; // ~1 km is plenty for weather
  save(KEY.place, place);
  ui = { ...ui, editingPlace: false, results: null, search: "" };
  wx = { status: "loading", data: null, at: 0, error: "" };
  loadWeather({ force: true });
}
function useMyLocation() {
  if (!navigator.geolocation) return toast("This browser can't share your location. Search instead.");
  ui.searching = true; render();
  navigator.geolocation.getCurrentPosition(
    (pos) => { ui.searching = false; setPlace({ name: "Your location", lat: pos.coords.latitude, lon: pos.coords.longitude }); },
    () => { ui.searching = false; render(); toast("Location is off. Search for your city or ZIP instead."); },
    { maximumAge: 30 * 60000, timeout: 10000 }
  );
}

// ── when is the outing ───────────────────────────────────────────────
const SLOTS = [["now", "Now", null], ["morning", "Morning", 9], ["midday", "Midday", 12], ["afternoon", "Afternoon", 15], ["evening", "Evening", 18]];
const DURATIONS = [[1, "1 hour"], [3, "2–3 hours"], [5, "Half day"], [9, "All day"]];
function wallHour() { const off = wx.data?.off ?? -new Date().getTimezoneOffset() * 60; return new Date(Date.now() + off * 1000).getUTCHours(); }
function startMs() {
  const off = wx.data?.off ?? -new Date().getTimezoneOffset() * 60;
  if (plan.day === "today" && plan.slot === "now") return Date.now();
  const hour = (SLOTS.find((s) => s[0] === plan.slot) || SLOTS[1])[2] ?? 9;
  const wall = new Date(Date.now() + off * 1000);
  const day = Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate()) + (plan.day === "tomorrow" ? 86400000 : 0);
  return day + hour * 3600000 - off * 1000;
}
const slotPast = (s) => plan.day === "today" && s[2] !== null && wallHour() >= s[2] + 2;
function whenText(ms, hours) {
  const off = wx.data?.off ?? -new Date().getTimezoneOffset() * 60;
  const fmt = (t) => { const d = new Date(t + off * 1000); let h = d.getUTCHours(); const ap = h >= 12 ? "pm" : "am"; h = h % 12 || 12; return `${h}${d.getUTCMinutes() ? `:${String(d.getUTCMinutes()).padStart(2, "0")}` : ""}${ap}`; };
  const end = ms + hours * 3600000;
  if (plan.day === "today" && plan.slot === "now") return `Now until ${fmt(Math.round(end / 3600000) * 3600000)}`;
  return `${plan.day === "tomorrow" ? "Tomorrow " : ""}${fmt(ms)}–${fmt(end)}`;
}

// ── page ─────────────────────────────────────────────────────────────
const owner = () => !!S.user?.isOwner;
function render() {
  const app = document.getElementById("app");
  const scroll = window.scrollY, focused = document.activeElement?.id;
  app.innerHTML = `${isDemo ? `<div class="demo-bar">Preview with sample data. Nothing here is saved.</div>` : ""}
  <div class="wrap">
    <header class="top">
      <a class="back" href="../">‹ Closet</a>
      ${themeToggle()}
      <div class="mono" aria-hidden="true">${esc(CONFIG.monogram || NAME[0])}</div>
      <h1>${esc(NAME)}'s Outfits</h1>
      <div class="sub">What to wear today, from ${esc(NAME)}'s closet</div>
    </header>
    ${body()}
    <p class="foot">Weather by <a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">Open-Meteo</a>. Your location stays on this device.</p>
  </div>`;
  if (focused) { const el = document.getElementById(focused); if (el) { el.focus(); if (el.setSelectionRange && el.value) el.setSelectionRange(el.value.length, el.value.length); } }
  window.scrollTo(0, scroll);
}
function body() {
  if (S.status === "error") return `<div class="card gate"><h2>Couldn't load ${esc(NAME)}'s closet</h2><p class="muted">Check your connection and try again.</p><button class="btn" data-act="reload">Try Again</button></div>`;
  if (S.status === "loading" && !S.data) return `<div class="card"><div class="skel"></div><div class="skel" style="margin-top:10px;width:60%"></div></div>`;
  if (!S.user) return `<div class="card gate"><h2>For ${esc(NAME)}'s parents</h2><p class="muted">Sign in to get outfit ideas from ${esc(NAME)}'s closet.</p><button class="btn" data-act="signin">Sign in with Google</button></div>`;
  if (!owner()) return `<div class="card gate"><h2>Just for ${esc(NAME)}'s parents</h2><p class="muted">You're signed in as ${esc(S.user.email || "someone else")}, which isn't on ${esc(NAME)}'s list.</p><button class="btn ghost" data-act="signout">Sign Out</button></div>`;
  return weatherCard() + planCard() + results() + fitCard() + colorsCard();
}

function weatherCard() {
  if (ui.editingPlace || !place) {
    return `<section class="card" aria-labelledby="wx-h"><h2 id="wx-h">Where are you?</h2>
      <p class="muted small" style="margin:0 0 10px">For the weather. Saved on this phone only.</p>
      <button class="btn wide" data-act="locate" ${ui.searching ? "disabled" : ""}>📍 Use My Location</button>
      <div class="label">Or search</div>
      <form class="row" data-form="search"><input class="in" id="place-q" type="search" placeholder="City or ZIP code" value="${esc(ui.search)}" autocomplete="off" enterkeyhint="search" aria-label="City or ZIP code" />
      <button class="btn ghost" type="submit" ${ui.searching ? "disabled" : ""}>Search</button></form>
      ${ui.results ? (ui.results.length ? `<div class="places">${ui.results.map((r, i) => `<button class="place" data-act="pick-place" data-i="${i}"><b>${esc(r.name)}</b> <span class="muted">${esc([r.admin1, r.country_code].filter(Boolean).join(", "))}</span></button>`).join("")}</div>` : `<p class="muted small">No places found. Try a ZIP code.</p>`) : ""}
      ${place ? `<p style="margin:12px 0 0"><button class="link" data-act="keep-place">Keep ${esc(place.name)}</button></p>` : ""}
    </section>`;
  }
  if (wx.status === "loading" && !wx.data) return `<section class="card"><div class="skel"></div><div class="skel" style="margin-top:10px;width:50%"></div></section>`;
  if (wx.status === "error") return `<section class="card"><p class="warn" style="margin:0">${esc(wx.error)}</p><p style="margin:10px 0 0"><button class="btn ghost" data-act="retry-wx">Try Again</button> <button class="link" data-act="change-place">Change place</button></p></section>`;
  const c = wx.data.current, d = wx.data.daily, [words, icon] = describe(c.weather_code);
  return `<section class="card" aria-label="Weather now"><div class="wx">
      <div class="wx-icon" aria-hidden="true">${icon}</div>
      <div class="wx-temp">${Math.round(c.temperature_2m)}°</div>
      <div class="wx-meta"><b>${esc(words || "Now")}, feels ${Math.round(c.apparent_temperature)}°</b>
        High ${Math.round(d.temperature_2m_max[0])}° · Low ${Math.round(d.temperature_2m_min[0])}°<br>
        ${esc(place.name)} · <button class="link" data-act="change-place">Change</button></div>
    </div></section>`;
}

function planCard() {
  const act = ACTIVITIES[plan.activity] || ACTIVITIES.errands;
  const where = plan.place || act.place;
  const chip = (attrs, on, label, dis = false) => `<button type="button" class="chip" ${attrs} aria-pressed="${on}" ${dis ? "disabled" : ""}>${label}</button>`;
  return `<section class="card" aria-labelledby="plan-h"><h2 id="plan-h">What's the plan?</h2>
    <div class="chips" role="group" aria-label="Activity">${Object.entries(ACTIVITIES).map(([k, a]) => chip(`data-act="activity" data-v="${k}"`, plan.activity === k, `${a.emoji} ${esc(a.label)}`)).join("")}</div>
    ${act.bedtime ? "" : `
    <div class="label">When</div>
    <div class="chips" role="group" aria-label="Day">${chip('data-act="day" data-v="today"', plan.day === "today", "Today")}${chip('data-act="day" data-v="tomorrow"', plan.day === "tomorrow", "Tomorrow")}</div>
    <div class="chips" role="group" aria-label="Time" style="margin-top:8px">${SLOTS.filter((s) => !(plan.day === "tomorrow" && s[0] === "now")).map((s) => chip(`data-act="slot" data-v="${s[0]}"`, plan.slot === s[0], s[1], slotPast(s))).join("")}</div>
    <div class="label">How long</div>
    <div class="chips" role="group" aria-label="How long">${DURATIONS.map(([h, l]) => chip(`data-act="hours" data-v="${h}"`, plan.hours === h, l)).join("")}</div>
    <div class="label">Where</div>
    <div class="chips" role="group" aria-label="Where">${[["inside", "Mostly inside"], ["mix", "In and out"], ["outside", "Mostly outside"]].map(([v, l]) => chip(`data-act="where" data-v="${v}"`, where === v, l)).join("")}</div>
    <div class="toggles">
      <label class="tog"><input type="checkbox" data-act="opt" data-v="car" ${plan.car ? "checked" : ""}> In the car seat</label>
      <label class="tog"><input type="checkbox" data-act="opt" data-v="messy" ${plan.messy ? "checked" : ""}> Messy (meals, art, mud)</label>
      <label class="tog"><input type="checkbox" data-act="opt" data-v="favorites" ${plan.favorites ? "checked" : ""}> Favorite prints first</label>
    </div>`}
  </section>`;
}

let lastResult = null;
function results() {
  const act = ACTIVITIES[plan.activity] || ACTIVITIES.errands;
  if (!act.bedtime && (!place || ui.editingPlace)) return `<p class="muted" style="text-align:center;margin-top:22px">Pick a place to see outfits for the weather.</p>`;
  if (!act.bedtime && !wx.data) return "";
  const pieces = piecesFrom(S.data);
  const hours = plan.hours, start = startMs();
  const weather = act.bedtime ? null : summarize(wx.data.hourly, start, hours);
  const r = suggest(pieces, weather, { ...plan, place: plan.place || act.place }, { seed, herColors: S.data.colors || [] });
  lastResult = r;
  const [words, icon] = weather ? describe(weather.code) : ["", ""];
  const line = act.bedtime ? "Tonight"
    : weather ? `${whenText(start, hours)} · ${icon} ${weather.feelsLo === weather.feelsHi ? `feels ${weather.feelsLo}°` : `feels ${weather.feelsLo}–${weather.feelsHi}°`}${words ? `, ${words.toLowerCase()}` : ""}${weather.rain >= 20 ? ` · ${weather.rain}% rain` : ""}`
    : "No forecast for that time yet.";
  return `<section aria-labelledby="res-h">
    <div class="results-head"><h2 id="res-h">${act.emoji} ${esc(act.label)} outfits</h2></div>
    <div class="when-line">${esc(line)}</div>
    ${r.warning ? `<div class="warn">${esc(r.warning)}</div>` : ""}
    ${r.tips.length ? `<ul class="tips">${r.tips.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : ""}
    ${r.outfits.map((o, i) => outfitCard(o, i)).join("")}
    ${r.outfits.length > 1 || pieces.length > 3 ? `<div class="shuffle"><button class="btn ghost" data-act="shuffle">🔀 Shuffle</button></div>` : ""}
  </section>`;
}
const WARM_LABEL = { light: "Light", mid: "Mid-weight", warm: "Warm" };
function photo(p, cls = "") {
  const src = safeImg(p.image);
  return src ? `<img class="ph ${cls}" src="${esc(src)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<div class="ph ${cls}" aria-hidden="true">${p.generic ? "＋" : "👕"}</div>`;
}
function warmthBtn(p) {
  return `<button type="button" class="warmth${p.guessed ? "" : " set"}" data-act="warmth" data-k="${esc(p.key)}" aria-expanded="${ui.warmFor === p.key}" title="${p.guessed ? "Guessed. Tap to correct." : "You set this. Tap to change."}">${WARM_LABEL[p.warmth]}${p.guessed ? " (guess)" : ""}</button>`;
}
function warmPicker(p) {
  if (ui.warmFor !== p.key) return "";
  return `<div class="warm-pick" role="group" aria-label="How warm is it?"><span class="small muted">How warm is it?</span>
    ${WARMTHS.map((w) => `<button type="button" class="chip small" data-act="set-warmth" data-k="${esc(p.key)}" data-v="${w}" aria-pressed="${!p.guessed && p.warmth === w}">${WARM_LABEL[w]}</button>`).join("")}
    ${p.guessed ? "" : `<button type="button" class="link small" data-act="set-warmth" data-k="${esc(p.key)}" data-v="">Use the guess</button>`}</div>`;
}
// Colors: dots for what we think the print is; tap to correct.
function lookBtn(p) {
  const dots = (p.colors || []).map((c) => `<i class="dot" style="background:${COLORS[c].hex}" title="${COLORS[c].label}"></i>`).join("");
  const kind = p.pattern === true ? "Print" : p.pattern === false ? "Solid" : "";
  const label = dots || kind ? `${dots}${kind ? `<span>${kind}</span>` : ""}` : `<span>Colors?</span>`;
  return `<button type="button" class="look${p.lookGuessed ? "" : " set"}" data-act="look" data-k="${esc(p.key)}" aria-expanded="${ui.lookFor === p.key}" aria-label="Colors: ${esc((p.colors || []).join(", ") || "not set")}${kind ? `, ${kind.toLowerCase()}` : ""}${p.lookGuessed ? " (guess). Tap to correct." : ". Tap to change."}">${label}${p.lookGuessed && (dots || kind) ? `<span class="g">${p.lookSource === "photo" ? "(from photo)" : "(guess)"}</span>` : ""}</button>`;
}
function lookPicker(p) {
  if (ui.lookFor !== p.key || !ui.lookDraft) return "";
  const d = ui.lookDraft;
  return `<div class="look-pick" role="group" aria-label="Colors of ${esc(p.printName || p.type)}">
    <div class="small muted">Main colors (up to 3)</div>
    <div class="swatches">${Object.entries(COLORS).map(([k, c]) => `<button type="button" class="sw" data-act="look-color" data-v="${k}" aria-pressed="${d.colors.includes(k)}" aria-label="${c.label}" title="${c.label}" style="background:${c.hex}"></button>`).join("")}</div>
    <div class="chips" style="margin-top:8px">${[[true, "Busy print"], [false, "Solid"], [null, "Not sure"]].map(([v, l]) => `<button type="button" class="chip small" data-act="look-pattern" data-v="${v}" aria-pressed="${d.pattern === v}">${l}</button>`).join("")}</div>
    <div class="row" style="margin-top:10px"><button type="button" class="btn" data-act="look-save" data-k="${esc(p.key)}">Save</button>
      ${p.lookGuessed ? "" : `<button type="button" class="link" data-act="look-reset" data-k="${esc(p.key)}">Use the guess</button>`}
      <button type="button" class="link" data-act="look-cancel">Cancel</button></div>
  </div>`;
}
// Too big / too small: that piece leaves the suggestions and the next best takes its place.
const fitBtn = (p) => `<button type="button" class="fitb" data-act="fit" data-k="${esc(p.key)}" aria-expanded="${ui.fitFor === p.key}">Doesn't fit</button>`;
function fitPicker(p) {
  if (ui.fitFor !== p.key) return "";
  return `<div class="warm-pick" role="group" aria-label="How doesn't it fit?">
    <button type="button" class="chip small" data-act="set-fit" data-k="${esc(p.key)}" data-v="small">Too small</button>
    <button type="button" class="chip small" data-act="set-fit" data-k="${esc(p.key)}" data-v="big">Too big</button>
    <button type="button" class="link small" data-act="fit-cancel">Cancel</button>
    <div class="small muted" style="flex-basis:100%">Too small hides it for good. Too big hides it for ${BIG_DAYS} days, then tries it again.</div></div>`;
}
async function saveFit(key, fit, { quiet = false } = {}) {
  const [printId, ...rest] = key.split("|"), type = rest.join("|");
  try {
    await store.setFit(printId, type, fit);
    ui.fitFor = ""; render();
    if (!quiet) toast(fit === "small" ? "Hidden: too small" : fit === "big" ? `Hidden for ${BIG_DAYS} days: too big` : "Back in her outfits",
      fit ? { label: "Undo", run: () => saveFit(key, null, { quiet: true }) } : null);
  } catch (e) { toast(e.message || "Couldn't save that."); }
}
// Pieces marked as not fitting, and brands with no size saved on the Sizes page.
function fitCard() {
  if (!owner() || !S.data) return "";
  const now = Date.now();
  const hidden = piecesFrom(S.data, { all: true }).map((p) => ({ p, f: fitOf(S.data, p.key, now), at: S.data.fits?.[p.key]?.at || 0 })).filter((x) => x.f);
  const noSize = [...new Set(piecesFrom(S.data).filter((p) => !p.size && ["day", "sleep", "layer", "swim", "shoes"].includes(p.role)).map((p) => p.brand || "No brand"))].sort();
  if (!hidden.length && !noSize.length) return "";
  const back = (at) => new Date(at + BIG_DAYS * 86400000).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return `<section class="card" aria-labelledby="fit-h"><h2 id="fit-h">Fit</h2>
    ${hidden.length ? `<div class="label">Doesn't fit right now</div>${hidden.map(({ p, f, at }) => `
      <div class="extra">${photo(p)}<div><b>${esc([p.printName || p.brand, p.type].filter(Boolean).join(" "))}</b><span>${f === "small" ? "Too small" : `Too big · tries again ${back(at)}`}</span></div>
        <span class="extra-tags"><button type="button" class="link small" data-act="unfit" data-k="${esc(p.key)}">Fits now</button></span></div>`).join("")}` : ""}
    ${noSize.length ? `<div class="label">No size saved</div><p class="small" style="margin:0">${noSize.map(esc).join(", ")}. Add ${noSize.length === 1 ? "its size" : "their sizes"} on the <b>Sizes</b> page of ${esc(NAME)}'s Closet and every piece from ${noSize.length === 1 ? "that brand" : "those brands"} will show it.</p>` : ""}
  </section>`;
}
function outfitCard(o, i) {
  const p = o.main;
  return `<article class="outfit" aria-label="Outfit ${i + 1}">
    <div class="outfit-main">${photo(p)}
      <div class="info"><div class="num">Outfit ${i + 1}</div>
        <h3>${esc(p.printName || p.brand)}</h3>
        <div class="what">${esc([p.brand && p.printName ? p.brand : "", p.type].filter(Boolean).join(" · "))}</div>
        <div class="tags">${p.size ? `<span class="tag">${esc(p.size)}</span>` : `<span class="tag nosize">Size not saved</span>`}${p.favorite ? `<span class="tag fav">♥ Favorite</span>` : ""}${warmthBtn(p)}${lookBtn(p)}${fitBtn(p)}</div>
        ${warmPicker(p)}${lookPicker(p)}${fitPicker(p)}
      </div></div>
    ${o.extras.length ? `<div class="extras">${o.extras.map((x) => `
      <div class="extra">${photo(x, x.generic ? "generic" : "")}
        <div><b>${esc(x.generic ? x.label : [x.printName || x.brand, x.type].filter(Boolean).join(" "))}</b><span>${esc([x.why, x.generic ? "" : x.size].filter(Boolean).join(" · "))}</span></div>
        ${x.generic ? "" : `<span class="extra-tags">${x.role === "layer" ? warmthBtn(x) : ""}${lookBtn(x)}${fitBtn(x)}</span>`}
      </div>${!x.generic && x.role === "layer" ? warmPicker(x) : ""}${x.generic ? "" : lookPicker(x) + fitPicker(x)}`).join("")}</div>` : ""}
    ${o.why?.length || o.heads?.length ? `<div class="why">${(o.why || []).map((w) => `<div>✓ ${esc(w)}</div>`).join("")}${(o.heads || []).map((w) => `<div class="heads">${esc(w)}</div>`).join("")}</div>` : ""}
  </article>`;
}

// ── "Fill in colors": read each print's photo on the server ───────────
function colorStats() {
  const prints = Object.values(S.data?.prints || {}).filter((p) => !p.outgrown);
  const looks = S.data?.looks || {}, autos = S.data?.autoLooks || {};
  const yours = prints.filter((p) => looks[p.id]);
  const hasPhoto = (p) => (isDemo ? /^(https:|data:image)/i : /^https:/i).test(p.image || "");
  const withPhoto = prints.filter((p) => !looks[p.id] && hasPhoto(p));
  return {
    total: prints.length, yours: yours.length,
    read: withPhoto.filter((p) => autos[p.id]?.colors?.length).length,
    failed: withPhoto.filter((p) => autos[p.id]?.failed).length,
    todo: withPhoto.filter((p) => !autos[p.id]),
    all: withPhoto,
    noPhoto: prints.filter((p) => !looks[p.id] && !hasPhoto(p)).length,
  };
}
function colorsCard() {
  if (!owner() || !S.data) return "";
  const st = colorStats(), r = ui.reading;
  const lines = [`${st.total} prints she can wear`, st.yours && `${st.yours} with colors you set`, st.read && `${st.read} read from photos`, st.failed && `${st.failed} photos couldn't be read`, st.noPhoto && `${st.noPhoto} without a photo (guessed from the name)`].filter(Boolean);
  return `<section class="card" aria-labelledby="col-h"><h2 id="col-h">Closet colors</h2>
    <p class="muted small" style="margin:0 0 10px">${lines.join(" · ")}</p>
    ${r ? `<div class="progress" role="status">Reading photos… ${r.done} of ${r.total}</div>`
      : st.todo.length ? `<button class="btn wide" data-act="read-colors">🎨 Fill in colors from ${st.todo.length} photo${st.todo.length === 1 ? "" : "s"}</button>
        <p class="muted small" style="margin:8px 0 0">Reads the main colors and whether it's a print or a solid. Colors you've set are never changed.</p>`
      : `<p class="small" style="margin:0">✓ Every photo has been read.${st.all.length ? ` <button class="link" data-act="read-colors" data-v="all">Read them again</button>` : ""}</p>`}
  </section>`;
}
async function readColors(all) {
  const st = colorStats(), list = (all ? st.all : st.todo).map((p) => p.id);
  if (!list.length) return;
  ui.reading = { done: 0, total: list.length }; render();
  let read = 0;
  try {
    for (let i = 0; i < list.length; i += 24) {
      let tries = 0;
      for (;;) {
        try { const r = await store.readColors(list.slice(i, i + 24)); read += r.read || 0; break; }
        catch (e) { if (e.status === 429 && tries++ < 3) { await new Promise((res) => setTimeout(res, (e.retryAfter || 20) * 1000)); continue; } throw e; }
      }
      ui.reading = { done: Math.min(list.length, i + 24), total: list.length }; render();
    }
    toast(`Colors read from ${read} photo${read === 1 ? "" : "s"}`);
  } catch (e) { toast(e.message || "Couldn't read the photos. Try again."); }
  ui.reading = null; render();
}

// ── taps ─────────────────────────────────────────────────────────────
document.addEventListener("click", async (ev) => {
  const b = ev.target.closest("[data-act]"); if (!b || b.disabled) return;
  const a = b.dataset.act, v = b.dataset.v;
  if (b.type === "checkbox") return; // handled on change
  switch (a) {
    case "theme": setTheme(!isDark()); b.setAttribute("aria-checked", String(isDark())); return;
    case "signin": try { await store.signInOwner(); } catch (e) { toast(e.message || "Sign-in didn't work."); } return;
    case "signout": await store.signOut(); return;
    case "reload": location.reload(); return;
    case "locate": return useMyLocation();
    case "pick-place": { const r = ui.results?.[Number(b.dataset.i)]; if (r) setPlace({ name: [r.name, r.admin1 && r.country_code === "US" ? r.admin1 : r.country_code].filter(Boolean).join(", "), lat: r.latitude, lon: r.longitude }); return; }
    case "change-place": ui.editingPlace = true; render(); document.getElementById("place-q")?.focus(); return;
    case "keep-place": ui.editingPlace = false; ui.results = null; render(); return;
    case "retry-wx": return loadWeather({ force: true });
    case "activity": {
      const act = ACTIVITIES[v];
      plan = { ...plan, activity: v, place: "", car: act.car, messy: act.messy };
      break;
    }
    case "day": plan = { ...plan, day: v, slot: v === "tomorrow" && plan.slot === "now" ? "morning" : plan.slot }; break;
    case "slot": plan = { ...plan, slot: v }; break;
    case "hours": plan = { ...plan, hours: Number(v) }; break;
    case "where": plan = { ...plan, place: v }; break;
    case "shuffle": seed = (seed * 1103515245 + 12345) >>> 0; ui.warmFor = ""; render(); document.getElementById("res-h")?.scrollIntoView({ block: "start", behavior: "smooth" }); return;
    case "warmth": ui.warmFor = ui.warmFor === b.dataset.k ? "" : b.dataset.k; ui.lookFor = ""; ui.fitFor = ""; render(); return;
    case "fit": ui.fitFor = ui.fitFor === b.dataset.k ? "" : b.dataset.k; ui.warmFor = ""; ui.lookFor = ""; render(); return;
    case "fit-cancel": ui.fitFor = ""; render(); return;
    case "set-fit": b.disabled = true; return saveFit(b.dataset.k, v);
    case "unfit": b.disabled = true; return saveFit(b.dataset.k, null);
    case "look": {
      const k = b.dataset.k;
      if (ui.lookFor === k) { ui.lookFor = ""; render(); return; }
      const p = piecesFrom(S.data).find((x) => x.key === k);
      ui = { ...ui, lookFor: k, warmFor: "", lookDraft: { colors: [...(p?.colors || [])], pattern: p?.pattern ?? null } };
      render(); return;
    }
    case "look-color": {
      const c = ui.lookDraft.colors, i = c.indexOf(v);
      if (i >= 0) c.splice(i, 1); else if (c.length < 3) c.push(v); else toast("Up to 3 colors");
      render(); return;
    }
    case "look-pattern": ui.lookDraft.pattern = v === "true" ? true : v === "false" ? false : null; render(); return;
    case "look-cancel": ui.lookFor = ""; render(); return;
    case "read-colors": return readColors(v === "all");
    case "look-save": case "look-reset": {
      const printId = b.dataset.k.split("|")[0];
      const colors = a === "look-reset" ? [] : ui.lookDraft.colors, pattern = a === "look-reset" ? null : ui.lookDraft.pattern;
      b.disabled = true;
      try { await store.setLook(printId, colors, pattern); ui.lookFor = ""; toast(a === "look-reset" ? "Back to the guess" : "Colors saved"); }
      catch (e) { toast(e.message || "Couldn't save that."); }
      render(); return;
    }
    case "set-warmth": {
      const [printId, ...rest] = b.dataset.k.split("|");
      b.disabled = true;
      try { await store.setWarmth(printId, rest.join("|"), v || null); ui.warmFor = ""; toast(v ? `Saved as ${WARM_LABEL[v].toLowerCase()}` : "Back to the guess"); }
      catch (e) { toast(e.message || "Couldn't save that."); }
      render(); return;
    }
    default: return;
  }
  save(KEY.plan, { ...plan });
  ui.warmFor = "";
  render();
});
document.addEventListener("change", (ev) => {
  const t = ev.target; if (t.dataset?.act !== "opt") return;
  plan = { ...plan, [t.dataset.v]: t.checked }; save(KEY.plan, { ...plan }); render();
});
document.addEventListener("input", (ev) => { if (ev.target.id === "place-q") ui.search = ev.target.value; });
document.addEventListener("submit", (ev) => {
  if (ev.target.dataset?.form !== "search") return;
  ev.preventDefault(); searchPlaces(ui.search);
});
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") loadWeather(); });

// ── start ────────────────────────────────────────────────────────────
if (plan.day === "today" && SLOTS.some((s) => s[0] === plan.slot && slotPast(s))) plan.slot = "now"; // yesterday's choice
if (plan.day === "tomorrow") { plan.day = "today"; plan.slot = "now"; }
render();
(async () => {
  try { store = isDemo ? createDemoStore() : await createFirebaseStore(); }
  catch (e) { console.error(e); S = { ...S, status: "error" }; render(); return; }
  store.start((next) => {
    S = isDemo && next.data ? { ...next, data: withDemoExtras(next.data) } : next;
    render();
  });
  loadWeather();
})();

// Demo only: a few extra pieces so the preview shows coats, hats and shoes.
function withDemoExtras(d) {
  const sw = (bg, fg) => "data:image/svg+xml;utf8," + encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 120 120'><rect width='120' height='120' fill='${bg}'/><circle cx='60' cy='60' r='26' fill='${fg}'/></svg>`);
  return { ...d, prints: { ...d.prints,
    x1: { id: "x1", brand: "Jamie Kay", printName: "Oat Sherpa", types: ["Outerwear"], image: sw("#EFE6DA", "#CDB9A0") },
    x2: { id: "x2", brand: "Jamie Kay", printName: "Knit Bonnet", types: ["Hat"], image: sw("#F1E4E1", "#D7A9A4") },
    x3: { id: "x3", brand: "Freshly Picked", printName: "Blush Moccasins", types: ["Shoes"], image: sw("#F3E1DC", "#C98E88") },
    x4: { id: "x4", brand: "Kyte Baby", printName: "Fleece Cloud", types: ["Two-piece daywear"], favorite: true, image: sw("#E9EDF1", "#A9B7C6") },
  } };
}
