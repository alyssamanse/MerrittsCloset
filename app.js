import { CONFIG } from "./config.js?v=1205-1308";
import { createFirebaseStore, createDemoStore } from "./store.js?v=1205-1308";
const BUILD = "1205-1308"; // stamped on each publish, matches the ?v= on the script URLs

const SIZES = ["Preemie", "Newborn", "0–3M", "3–6M", "6–9M", "6–12M", "9–12M", "12M", "12–18M", "18M", "18–24M", "2T", "3T", "4T", "5T"];
const MAIN_TABS = CONFIG.tabs || ["wishlist", "closet", "sizes"];
const HAS_CLOSET = MAIN_TABS.includes("closet");
const PR = { her: "her", she: "she", ...(CONFIG.pronoun || {}) }; // "his"/"he" on a boy's list
const TABS = [...MAIN_TABS, ...((CONFIG.family || []).length ? ["family"] : [])]; // "family" is reached from the footer link, not the tab bar
// "Already Under the Tree" from October through December, "Already Got It" from January 1.
const giftedName = (d = new Date()) => (d.getMonth() >= 9 ? { tab: "Under the Tree", title: "Already Under the Tree" } : { tab: "Already Got", title: "Already Got It" });
const TAB_LABEL = { wishlist: "Wishlist", closet: "Closet", sizes: "Sizes", get gifted() { return giftedName().tab; } };
const OTHER_TYPES = ["Blanket", "Swaddle", "Lovey", "Bedding", "Bath", "Feeding", "Books", "Room decor", "Gear", "Keepsake"];
const TOY_TYPES = ["Rattle", "Teether", "Stacker", "Blocks", "Book", "Plush", "Bath", "Music", "Activity", "Push & ride", "Puzzle", "Pretend play", "Outdoor"];
const TYPES = ["Zippy", "Shorty", "Footie", "Romper", "Bodysuit", "Two-piece PJs", "Two-piece daywear", "Pajamas", "Dress", "Bubble", "Swim", "Outerwear", "Separates", "Swaddle", "Sleep bag", "Blanket", "Bib", "Hat", "Bow", "Shoes", "Accessory"];
// Default choices; once the owner edits a list it's stored with the wishlist (typeLists).
const DEFAULT_TYPES = { clothes: TYPES, toy: TOY_TYPES, other: OTHER_TYPES };
const LIST_LABEL = { clothes: "Clothing Styles", toy: "Kinds of Toy", other: "Kinds of Other Things" };
const isDemo = new URLSearchParams(location.search).has("demo") || window.CLOSET_DEMO === true;
const $app = document.getElementById("app");
// Owner sign-in lives only at the hidden address …/?admin (or …/#admin). Guests never see a
// sign-in button. This hides the button, nothing more: the API and Firestore rules are what
// actually stop anyone else from editing.
const adminEntry = new URLSearchParams(location.search).has("admin") || location.hash === "#admin";

let store;
let S = { data: null, user: null, mine: new Set(), status: "loading" };
// Opens on the Wishlist. Only the shared family link (#family) opens another page; a reload in the same
// visit (e.g. a version update) stays where you were. The tab isn't kept in the address, so a home-screen
// bookmark saved while on Sizes still opens on the Wishlist.
const TAB_KEY = "closet:tab";
let tab = (() => {
  const h = location.hash.slice(1);
  if (h === "family" && TABS.includes(h)) return h;
  let t = ""; try { t = sessionStorage.getItem(TAB_KEY) || ""; } catch {}
  return TABS.includes(t) ? t : "wishlist";
})();
if (TABS.includes(location.hash.slice(1))) history.replaceState(null, "", location.pathname + location.search);
function rememberTab() {
  try { sessionStorage.setItem(TAB_KEY, tab); } catch {}
  if (location.hash) history.replaceState(null, "", location.pathname + location.search);
}
if (location.hash === "#admin") history.replaceState(null, "", location.pathname + location.search);
const busy = new Set();            // keys of actions in flight; their buttons are disabled
const armed = new Map();           // two-tap confirmations: key → timeout

// ── helpers ──────────────────────────────────────────────────────────
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const safeUrl = (u) => (/^(https?:|data:image\/)/i.test(u || "") ? u : "");
const owner = () => !!S.user?.isOwner;
const newId = () => crypto.randomUUID().replace(/-/g, "").slice(0, 20);
const list = (m) => Object.values(m || {});
const brands = () => list(S.data?.brands).sort((a, b) => a.name.localeCompare(b.name));
// Brand names written different ways ("The Sleepy Sloth" / "Sleepy Sloth", "Little One Shop" /
// "Little One Co") share one key, so they group together and match each other.
const BRAND_TAIL = new Set(["co", "company", "inc", "llc", "shop", "store", "boutique", "clothing", "baby", "kids"]);
const brandKey = (name) => {
  const w = String(name || "").toLowerCase().replace(/&/g, " and ").replace(/[’'.]/g, "").replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
  if (w[0] === "the" && w.length > 1) w.shift();
  while (w.length > 1 && BRAND_TAIL.has(w[w.length - 1])) w.pop();
  return w.join(" ");
};
const brandByName = (name) => { const k = brandKey(name); return k ? list(S.data?.brands).find((b) => brandKey(b.name) === k) : undefined; };
const catOf = (i) => (i.category === "toy" || i.category === "other" ? i.category : "clothes"); // wishlist items
const hasCat = (t) => (t.category === "other" ? "other" : "toy");                             // "what she has" non-clothes
const isToy = (i) => catOf(i) !== "clothes"; // toys and other things share the no-size layout
const CAT_FILTER = { clothes: "clothes", toy: "toys", other: "other" };
const filter = { wishlist: "all", closet: "clothes", fit: "all", plan: "", person: "all" };
let familyQuery = ""; // view-only, no requests
let closetQuery = ""; // closet search; filters what's already loaded, never makes a request
let giftedQuery = ""; // "Already Under the Tree" search
const fold = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[’']/g, "");
const matches = (q, ...fields) => {
  const hay = fold(fields.flat().join(" "));
  return fold(q).split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
};
const isClaimed = (id) => !!S.data?.claims?.[id]?.h;
const PLACEHOLDER =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 40 40'><rect width='40' height='40' fill='#F6DCD8'/><g fill='#fff'><circle cx='10' cy='10' r='2'/><circle cx='30' cy='10' r='2'/><circle cx='20' cy='20' r='2'/><circle cx='10' cy='30' r='2'/><circle cx='30' cy='30' r='2'/></g></svg>`);
const img = (src, cls = "", alt = "") =>
  `<img class="${cls}" src="${esc(safeUrl(src) || PLACEHOLDER)}" alt="${esc(alt)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.onerror=null;this.src='${PLACEHOLDER}'">`;

// ── light / dark ─────────────────────────────────────────────────────
// Light by default; each device remembers its own choice. index.html applies it before the page paints.
const THEME_KEY = "closet:theme";
const LIGHT_BAR = document.querySelector('meta[name="theme-color"]')?.content || "";
const isDark = () => document.documentElement.dataset.theme === "dark";
function setTheme(dark) {
  if (dark) document.documentElement.dataset.theme = "dark"; else delete document.documentElement.dataset.theme;
  try { localStorage.setItem(THEME_KEY, dark ? "dark" : "light"); } catch {}
  const cs = document.querySelector('meta[name="color-scheme"]'); if (cs) cs.content = dark ? "dark" : "light";
  const bar = document.querySelector('meta[name="theme-color"]');
  if (bar) bar.content = dark ? getComputedStyle(document.documentElement).getPropertyValue("--paper").trim() : LIGHT_BAR;
  document.querySelectorAll(".theme-toggle").forEach((b) => b.setAttribute("aria-checked", String(dark)));
}
if (isDark()) setTheme(true); // match the browser bar to a saved dark choice
function themeToggle() {
  const sun = `<svg class="tt-sun" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.2" fill="currentColor"/><g stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6"/></g></svg>`;
  const moon = `<svg class="tt-moon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 14.6A8.5 8.5 0 0 1 9.4 3.5a8.5 8.5 0 1 0 11.1 11.1z" fill="currentColor"/></svg>`;
  return `<button type="button" class="theme-toggle" role="switch" aria-checked="${isDark()}" aria-label="Dark mode" data-act="theme">${sun}<span class="tt-track"><span class="tt-knob"></span></span>${moon}</button>`;
}
const CREST = `<svg viewBox="0 0 96 104" width="88" height="96">
  <circle cx="48" cy="56" r="40" fill="none" stroke="currentColor" stroke-width="1"/>
  <circle cx="48" cy="56" r="35.5" fill="none" stroke="currentColor" stroke-width=".5" opacity=".55"/>
${CONFIG.crestIcon === "boat" ? `  <g transform="translate(36 2)" aria-hidden="true">
    <path d="M12 2 L12 17 L3 17 Z" fill="#F4F1EA" stroke="#9FB4C2" stroke-width=".8"/>
    <path d="M13.5 5 L13.5 17 L21 17 Z" fill="#CFDDE6" stroke="#9FB4C2" stroke-width=".8"/>
    <path d="M1.5 19 H22.5 L19.5 23.5 H4.5 Z" fill="#C9A27E"/>
    <path d="M0 25.5 q3 -2 6 0 t6 0 t6 0 t6 0" fill="none" stroke="#7FA6BE" stroke-width="1.2"/>
  </g>` : `  <g transform="translate(37 4)">
    <circle cx="4" cy="5" r="3.6" fill="#C9AE97"/><circle cx="18" cy="5" r="3.6" fill="#C9AE97"/>
    <circle cx="4" cy="5" r="1.7" fill="#F3E6D8"/><circle cx="18" cy="5" r="1.7" fill="#F3E6D8"/>
    <ellipse cx="11" cy="11" rx="8.6" ry="8" fill="#C9AE97"/>
    <ellipse cx="11" cy="14" rx="4.2" ry="3.2" fill="#F3E6D8"/>
    <circle cx="7.6" cy="9.6" r="1" fill="#3A2E30"/><circle cx="14.4" cy="9.6" r="1" fill="#3A2E30"/>
    <ellipse cx="11" cy="12.8" rx="1.5" ry="1.1" fill="#3A2E30"/>
  </g>`}
  <text x="48" y="73" text-anchor="middle" font-family="'Cormorant Garamond', Georgia, serif" font-style="italic" font-weight="500" font-size="50" fill="currentColor">${esc(CONFIG.monogram || CONFIG.babyName[0])}</text>
</svg>`;
const BEAR = `<svg width="46" height="40" viewBox="0 0 46 40" aria-hidden="true">
  <circle cx="9" cy="9" r="7.5" fill="#CBAE93"/><circle cx="37" cy="9" r="7.5" fill="#CBAE93"/>
  <circle cx="9" cy="9" r="3.8" fill="#F1E4D3"/><circle cx="37" cy="9" r="3.8" fill="#F1E4D3"/>
  <ellipse cx="23" cy="22" rx="17" ry="16" fill="#CBAE93"/>
  <ellipse cx="23" cy="28" rx="8.5" ry="6.5" fill="#F1E4D3"/>
  <circle cx="16" cy="19" r="2" fill="#4A3F3F"/><circle cx="30" cy="19" r="2" fill="#4A3F3F"/>
  <ellipse cx="23" cy="25.5" rx="3" ry="2.2" fill="#4A3F3F"/>
  <path d="M20.5 30.2q2.5 2 5 0" stroke="#4A3F3F" stroke-width="1.4" fill="none" stroke-linecap="round"/>
  <circle cx="13" cy="25" r="2.2" fill="#D89A9F" opacity=".7"/><circle cx="33" cy="25" r="2.2" fill="#D89A9F" opacity=".7"/>
</svg>`;

// A short message at the bottom of the screen. With `action`, it carries one button
// (like Undo) and stays a little longer, right where the thumb already is.
function toast(msg, { action = null, ms = action ? 8000 : 2800 } = {}) {
  document.querySelector(".toast")?.remove();
  const t = document.createElement("div");
  t.className = "toast" + (action ? " has-action" : "");
  t.setAttribute("role", "status");
  t.textContent = msg;
  if (action) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "toast-btn"; b.textContent = action.label;
    b.addEventListener("click", () => { t.remove(); action.run(); });
    t.appendChild(b);
  }
  document.body.appendChild(t);
  setTimeout(() => t.remove(), ms);
}

// Runs a change once: the button is locked until it finishes, so double taps do nothing.
async function act(key, fn, okMsg) {
  if (busy.has(key)) return false;
  busy.add(key); render();
  try {
    await fn();
    if (okMsg) toast(okMsg);
    return true;
  } catch (e) {
    console.warn(e);
    toast(e?.message || "That didn't work. Try again in a minute.");
    return false;
  } finally {
    busy.delete(key); render();
  }
}
const dis = (key) => (busy.has(key) ? "disabled" : "");

// First tap arms the button for 3 s; second tap confirms. Works without pop-ups.
function confirmTap(key) {
  if (armed.has(key)) { clearTimeout(armed.get(key)); armed.delete(key); return true; }
  armed.set(key, setTimeout(() => { armed.delete(key); render(); }, 3000));
  render();
  return false;
}
const armedLabel = (key, normal, confirm) => (armed.has(key) ? confirm : normal);

// ── render ───────────────────────────────────────────────────────────
// If a page fails to draw, say so on screen (with the reason) instead of silently doing nothing.
function safeBody() {
  try { return body(); }
  catch (e) {
    console.error(e);
    return `<div class="empty">This page didn't load. Tap <b>Get Latest Version</b> at the bottom, then try again.<br><span class="muted" style="font-size:12px">${esc(String(e?.message || e))}</span></div>`;
  }
}
function render() {
  if (document.querySelector(".sheet-bg")) return; // don't wipe a form being filled in
  const searchId = ["closet-search", "family-search", "gifted-search"].find((x) => document.activeElement?.id === x);
  const searching = !!searchId;
  const caret = searching ? document.activeElement.selectionStart : null;
  queueMicrotask(() => {
    const box = searching && document.getElementById(searchId);
    if (box) { box.focus(); try { box.setSelectionRange(caret, caret); } catch {} }
  });
  const name = esc(CONFIG.babyName);
  $app.innerHTML = `
    ${isDemo ? `<div class="demo-bar">Preview with sample data. Nothing here is saved.</div>` : ""}
    <header class="hero">
      ${themeToggle()}
      <div class="crest" aria-hidden="true">${CREST}</div>
      <h1 class="logo" aria-label="${name}'s ${esc(CONFIG.logoSub || "Closet")}"><span class="logo-name">${name}'s</span><span class="logo-sub">${esc(CONFIG.logoSub || "Closet")}</span></h1>
      <p>${esc(CONFIG.tagline || "Her wishes, her favorites, and what she already has")}</p>
    </header>
    ${MAIN_TABS.length > 1 ? `<nav class="tabs" role="tablist">
      <button class="nav-mark" data-act="to-top" aria-label="${name}'s ${esc(CONFIG.logoSub || "Closet")}, back to top" tabindex="-1"><i>${esc(CONFIG.monogram || CONFIG.babyName[0])}</i></button>
      ${MAIN_TABS.map((t) => `<button class="tab" role="tab" aria-selected="${tab === t}" data-tab="${t}">${TAB_LABEL[t]}</button>`).join("")}
    </nav>` : `<div class="tabs-spacer"></div>`}
    <main>${adminPanel()}${safeBody()}</main>
    ${owner() && S.status === "ok" && !(selectMode && tab === "closet") ? `<button class="btn fab" data-act="add">+ Add</button>` : ""}
    ${owner() && selectMode && tab === "closet" ? bulkBar() : ""}
    <footer>
      <button class="to-top" data-act="to-top" aria-label="Back to top"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"/></svg><span>Back to Top</span></button>
      ${tab !== "family" && (CONFIG.family || []).length ? `<div class="family-link"><button class="link" data-act="go-tab" data-to="family">Shopping for the rest of the family?</button></div>` : ""}
      ${CONFIG.guide && !S.user ? `<div class="family-link"><button class="link" data-act="signin" ${dis("signin")}>${busy.has("signin") ? "Opening Google…" : `Managing ${esc(CONFIG.babyName)}'s list? Sign in to edit`}</button></div>` : ""}
      <button class="link quiet" data-act="share">Share</button><span class="muted"> · </span>
      <button class="link quiet" data-act="refresh" ${dis("refresh")}>Refresh</button>
      ${S.user ? `<span class="muted"> · ${owner() ? "Editing on" : "Signed in"} · </span><button class="link" data-act="signout">Sign out</button>` : ""}
      ${owner() || adminEntry ? `<div class="build muted">Version ${esc(BUILD)} · <button class="link" data-act="force-update" ${dis("update")}>${busy.has("update") ? "Updating…" : "Get Latest Version"}</button></div>` : ""}
    </footer>`;
}

function adminPanel() {
  if (!adminEntry || owner()) return "";
  if (S.user) {
    return `<div class="admin-card"><b>That Google account can't edit this list.</b>
      <p class="muted">Sign out, then sign in with the account that manages ${esc(CONFIG.babyName)}'s list.</p>
      <button class="btn ghost" data-act="signout" ${dis("signout")}>Sign out</button></div>`;
  }
  return `<div class="admin-card"><b>Owner Sign-In</b>
    <p class="muted">Sign in with the Google account that manages this list to add items, mark gifts received and edit sizes. You'll stay signed in on this device.</p>
    <button class="btn" data-act="signin" ${dis("signin")}>${busy.has("signin") ? "Opening Google…" : "Sign in with Google"}</button></div>`;
}

function body() {
  if (S.status === "loading" && !S.data) return `<div class="empty">Loading…</div>`;
  if (S.status === "error" && !S.data)
    return `<div class="empty">Couldn't load the list. Check your connection.<br><button class="btn small ghost" style="margin-top:12px" data-act="refresh">Try again</button></div>`;
  if (S.status === "setup-error") return owner()
    ? `<div class="empty">Couldn't set up your list: ${esc(S.setupError || "unknown error")}<br><span class="muted">Send this message to Claude for help.</span></div>`
    : `<div class="empty">This list isn't available right now.</div>`;
  if (S.status === "unavailable") return `<div class="empty">This list isn't available right now.</div>`;
  if (S.status === "empty") return `<div class="empty">${owner() ? "Setting up your list…" : "This list isn't available right now."}</div>`;
  return tab === "family" ? familyView() : tab === "wishlist" ? wishlistView() : tab === "gifted" ? giftedView() : tab === "closet" ? closetView() : sizesView();
}

const filterChips = (which, options) => `
  <div class="filters" role="group" aria-label="Show">
    ${options.map(([v, label, n]) => `<button class="filter" data-filter="${which}:${v}" aria-pressed="${filter[which] === v}">${label}${n != null ? ` <span>${n}</span>` : ""}</button>`).join("")}
  </div>`;

// Wishlist: Most Wanted on top, then Clothes (by brand), Toys and Other, with claimed
// items tucked into a closed section at the bottom. The sort applies inside each section.
const WL_SORTS = [["most", "Most Wanted"], ["price", "Price: Low to High"], ["brand", "Brand A–Z"], ["newest", "Newest"]];
let wlSort = "most";
try { const v = localStorage.getItem("closet:wlSort"); if (WL_SORTS.some(([k]) => k === v)) wlSort = v; } catch {}
const wlOpen = {}; // section open/closed, kept across redraws
const BUDGETS = [["any", "Any Price"], ["u25", "Under $25"], ["25-50", "$25–$50"], ["50+", "$50+"]];
let wlBudget = "any";
let wlGrid = false;
try { wlGrid = localStorage.getItem("closet:wlView") === "grid"; } catch {}
const inBudget = (i) => {
  if (wlBudget === "any") return true;
  const n = priceNum(i.price);
  if (!Number.isFinite(n)) return false;
  return wlBudget === "u25" ? n < 25 : wlBudget === "25-50" ? n >= 25 && n <= 50 : n > 50;
};
const priceNum = (p) => { const n = parseFloat(String(p || "").replace(/[^0-9.]/g, "")); return Number.isFinite(n) ? n : Infinity; };
const mostFirst = (a, b) => (a.priority === "most" ? 0 : 1) - (b.priority === "most" ? 0 : 1);
const brandName = (i) => brandByName(i.brand)?.name || (i.brand || "").trim();
function wlCompare(a, b) {
  const out = (a.stock === "out") - (b.stock === "out"); // sold out sinks in every sort
  if (out) return out;
  const t = (x) => (x.title || "").toLowerCase();
  if (wlSort === "price") return priceNum(a.price) - priceNum(b.price) || mostFirst(a, b) || t(a).localeCompare(t(b));
  if (wlSort === "brand") return brandKey(a.brand).localeCompare(brandKey(b.brand)) || t(a).localeCompare(t(b));
  if (wlSort === "newest") return (b.createdAt || 0) - (a.createdAt || 0);
  return mostFirst(a, b) || rankCmp(a, b) || (a.createdAt || 0) - (b.createdAt || 0);
}
// Owner's own order inside a section (the ▲▼ arrows). Items she hasn't placed stay after the ones she has.
function rankCmp(a, b) {
  const r = S.data?.rank || {}, ra = r[a.id], rb = r[b.id];
  if (ra !== undefined && rb !== undefined) return ra - rb;
  return ra !== undefined ? -1 : rb !== undefined ? 1 : 0;
}
// Which run of items an item can move within: Most Wanted, one brand of Clothes, Toys or Other.
// Only in the Most Wanted sort, and not for claimed or sold-out items (those sections have their own order).
function moveGroup(i) {
  if (wlSort !== "most" || isClaimed(i.id) || i.stock === "out") return "";
  if (i.priority === "most") return "most";
  const c = catOf(i);
  return c === "clothes" ? `clothes:${brandKey(i.brand) || "~"}` : c;
}
const wlVisible = (i) => (filter.wishlist === "all" || CAT_FILTER[catOf(i)] === filter.wishlist) && inBudget(i);
function moveTarget(i, dir) {
  const g = moveGroup(i); if (!g) return null;
  const full = list(S.data.items).filter((x) => moveGroup(x) === g).sort(wlCompare);
  const at = full.findIndex((x) => x.id === i.id);
  for (let j = at + dir; j >= 0 && j < full.length; j += dir) if (wlVisible(full[j])) return { full, at, j };
  return null;
}
function moveBtns(i) {
  if (!owner() || !moveGroup(i)) return "";
  const up = moveTarget(i, -1), down = moveTarget(i, 1);
  if (!up && !down) return "";
  return `<span class="move" role="group" aria-label="Move">
    <button class="mv" data-act="move" data-v="-1" data-id="${i.id}" aria-label="Move up" ${up ? "" : "disabled"} ${dis(`mv:${i.id}`)}>▲</button>
    <button class="mv" data-act="move" data-v="1" data-id="${i.id}" aria-label="Move down" ${down ? "" : "disabled"} ${dis(`mv:${i.id}`)}>▼</button></span>`;
}
function wlSection(key, title, items, inner, { open = true } = {}) {
  if (!items.length) return "";
  const isOpen = wlOpen[key] ?? open;
  return `<details class="brand-fold wl-fold" data-wl="${key}" ${isOpen ? "open" : ""}>
    <summary class="brand-head"><h2>${title}</h2><span class="brand-meta">${items.length} ${items.length === 1 ? "Item" : "Items"}</span><span class="chev" aria-hidden="true"></span></summary>
    <div class="wl-list${wlGrid ? " wl-grid" : ""}">${inner}</div>
  </details>`;
}
// Clothes are grouped by brand (Most Wanted / Brand sorts); a price or date sort reads best as one list.
function clothesInner(items) {
  if (wlSort === "price" || wlSort === "newest") return items.map((i) => itemCard(i)).join("");
  const groups = new Map();
  for (const i of items) {
    const k = brandKey(i.brand) || "~";
    if (!groups.has(k)) groups.set(k, { name: brandName(i) || "Other Brands", items: [] });
    groups.get(k).items.push(i);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([, g]) => `<h3 class="wl-brand">${esc(g.name)} <span class="muted">${g.items.length}</span></h3>${g.items.map((i) => itemCard(i)).join("")}`).join("");
}
// ── pinned links (top of the wishlist) ───────────────────────────────
// For things that aren't a gift to claim, like a 529 gifting page. Owners set up to 3.
const MAX_PINS = 3;
function pinsHtml() {
  const isMail = (u) => /^mailto:[^\s?&,]+@[^\s?&,]+$/i.test(u || "");
  const pins = (S.data.pins || []).filter((p) => isMail(p.url) || (safeUrl(p.url) && !p.url.startsWith("data:")));
  if (!pins.length) return owner() ? `<div class="pin-add"><button class="link" data-act="edit-pins">📌 Pin a link to the top</button></div>` : "";
  return `<div class="pins">${pins.map((p) => `
    <a class="pin" href="${esc(p.url)}"${isMail(p.url) ? "" : ` target="_blank" rel="noopener noreferrer"`}>
      <span class="pin-icon" aria-hidden="true">${isMail(p.url) ? "💌" : "📌"}</span>
      <span class="pin-text"><b>${esc(p.title)}</b>${p.note ? `<span class="pin-note">${esc(p.note)}</span>` : ""}</span>
      <span class="pin-go" aria-hidden="true">↗</span>
    </a>`).join("")}
    ${owner() ? `<div class="pin-edit"><button class="link" data-act="edit-pins">Edit pinned</button></div>` : ""}</div>`;
}
function pinsSheet() {
  let rows = (S.data.pins || []).map((p) => ({ ...p }));
  if (!rows.length) rows.push({ id: newId(), title: "", note: "", url: "" });
  const rowHtml = (p, i) => `
    <div class="pin-row" data-i="${i}">
      <div class="pin-row-head"><b>Link ${i + 1}</b>
        <span class="pin-row-btns">${i ? `<button type="button" class="link" data-m="up" aria-label="Move up">↑</button>` : ""}<button type="button" class="link danger" data-m="remove">Remove</button></span></div>
      <label class="f">Title</label><input class="in" data-f="title" maxlength="60" value="${esc(p.title)}" placeholder="Contribute to ${esc(CONFIG.nickname || CONFIG.babyName)}'s 529" />
      <label class="f">Link or email address</label><input class="in" data-f="url" type="text" inputmode="url" autocapitalize="off" autocorrect="off" maxlength="600" value="${esc((p.url || "").replace(/^mailto:/i, ""))}" placeholder="https://… or name@gmail.com" />
      <label class="f">Note <span class="muted">(optional)</span></label><input class="in" data-f="note" maxlength="160" value="${esc(p.note)}" placeholder="A gift for ${PR.her} future instead of a toy" />
    </div>`;
  openSheet(
    `<h2>Pinned Links</h2>
     <p class="muted">These sit at the very top of the wishlist for everyone, above Most Wanted. Good for a 529, a fund, or an email address so people can write ${PR.her} a note. Up to ${MAX_PINS}.</p>
     <div class="pin-rows"></div>
     <button class="btn ghost small" data-m="add">+ Add another</button>
     <div class="err sheet-err" hidden></div>
     <div class="sheet-actions"><span class="spacer"></span>
       <button class="btn ghost" data-act="cancel">Cancel</button>
       <button class="btn" data-act="save">Save</button></div>`,
    (el) => {
      const listEl = el.querySelector(".pin-rows"), addBtn = el.querySelector('[data-m="add"]');
      const draw = () => { listEl.innerHTML = rows.length ? rows.map(rowHtml).join("") : `<p class="muted">No pinned links. Save to clear them.</p>`; addBtn.hidden = rows.length >= MAX_PINS; };
      draw();
      listEl.addEventListener("input", (ev) => { const i = Number(ev.target.closest(".pin-row")?.dataset.i); if (!Number.isNaN(i) && ev.target.dataset.f) rows[i][ev.target.dataset.f] = ev.target.value; });
      listEl.addEventListener("click", (ev) => {
        const b = ev.target.closest("[data-m]"); if (!b) return;
        const i = Number(b.closest(".pin-row").dataset.i);
        if (b.dataset.m === "remove") rows.splice(i, 1);
        if (b.dataset.m === "up" && i > 0) [rows[i - 1], rows[i]] = [rows[i], rows[i - 1]];
        draw();
      });
      addBtn.addEventListener("click", () => { rows.push({ id: newId(), title: "", note: "", url: "" }); draw(); listEl.querySelector(".pin-row:last-child [data-f=title]")?.focus(); });
      el.querySelector('[data-act="cancel"]').addEventListener("click", () => closeSheet());
      wireSave(el, async () => {
      const clean = rows.map((p) => ({ id: p.id, title: p.title.trim(), note: p.note.trim(), url: p.url.trim() })).filter((p) => p.title || p.url);
      for (const p of clean) {
        if (!p.title) throw new Error("Give each pinned link a title.");
        const addr = p.url.replace(/^mailto:/i, "");
        if (/^[^\s@<>"',;()?&]+@[^\s@<>"',;()?&]+\.[a-z]{2,}$/i.test(addr)) { p.url = `mailto:${addr.toLowerCase()}`; continue; } // an email address
        if (!/^https?:\/\/\S+\.\S+/i.test(p.url)) throw new Error(`"${p.title}" needs a full web address starting with https://, or an email address.`);
      }
      await store.setPins(clean);
      return clean.length ? "Pinned" : "Pins removed";
      });
    });
}
function wishlistView() {
  const all = list(S.data.items);
  const count = (c) => all.filter((i) => catOf(i) === c).length;
  const shown = all.filter((i) => (filter.wishlist === "all" || CAT_FILTER[catOf(i)] === filter.wishlist) && inBudget(i)).sort(wlCompare);
  const openItems = shown.filter((i) => !isClaimed(i.id));
  const claimed = shown.filter((i) => isClaimed(i.id));
  const top = wlSort === "most" ? openItems.filter((i) => i.priority === "most" && i.stock !== "out") : [];
  const soldOutNow = openItems.filter((i) => i.stock === "out");
  const rest = openItems.filter((i) => !top.includes(i) && !soldOutNow.includes(i));
  const of = (c) => rest.filter((i) => catOf(i) === c);
  const soldOut = all.filter((i) => i.stock === "out" && !isClaimed(i.id)).length;
  // Owner only: items hidden from guests while she's still deciding (kept in the private record).
  const drafts = owner() ? list(S.private?.drafts).filter((i) => filter.wishlist === "all" || CAT_FILTER[catOf(i)] === filter.wishlist).sort(wlCompare) : [];
  const sections = [
    wlSection("hidden", "Hidden From Guests", drafts, `<p class="muted hidden-note">Only you can see these. Tap Show to Guests when you're ready.</p>` + drafts.map((i) => itemCard(i, { draft: true })).join("")),
    wlSection("most", "Most Wanted", top, top.map((i) => itemCard(i, { inMost: true })).join("")),
    wlSection("clothes", "Clothes", of("clothes"), clothesInner(of("clothes"))),
    wlSection("toy", "Toys", of("toy"), of("toy").map((i) => itemCard(i)).join("")),
    wlSection("other", "Other", of("other"), of("other").map((i) => itemCard(i)).join("")),
    wlSection("soldout", "Sold Out Right Now", soldOutNow, `<p class="muted hidden-note">${owner() ? `Guests can ask to be emailed once when one of these is back in ${PR.her} size.` : `Tap Notify me and we'll email you once when it's back in ${PR.her} size.`}</p>` + soldOutNow.map((i) => itemCard(i)).join("")),
    wlSection("claimed", "Already Claimed", claimed, claimed.map((i) => itemCard(i)).join(""), { open: false }),
  ].join("");
  return `
    ${owner() && CONFIG.guide ? `<div class="owner-bar">
        <button class="btn" data-act="add">+ Add a Gift</button>
        <button class="btn ghost" data-act="share">Share ${esc(CONFIG.babyName)}'s List</button>
        <button class="link" data-act="guide">How This Works</button>
      </div>` : ""}
    ${owner() ? stockBanner(all, soldOut) : `<div class="note">Tap <b>I'll get this</b> so nobody doubles up. It's anonymous, and you can undo it from this same phone or computer.</div>`}
    ${pinsHtml()}
    <div class="section-title"><h2>Wishlist</h2><span class="muted">${openItems.length} still open</span></div>
    ${filterChips("wishlist", [["all", "All", all.length], ["clothes", "Clothes", count("clothes")], ["toys", "Toys", count("toy")], ["other", "Other", count("other")]])}
    <div class="wl-controls">
      <select class="in" id="wl-budget" aria-label="Budget">${BUDGETS.map(([k, l]) => `<option value="${k}" ${k === wlBudget ? "selected" : ""}>${l}</option>`).join("")}</select>
      <select class="in" id="wl-sort" aria-label="Sort the wishlist">${WL_SORTS.map(([k, l]) => `<option value="${k}" ${k === wlSort ? "selected" : ""}>${l}</option>`).join("")}</select>
      <div class="view-toggle" role="group" aria-label="Layout">
        <button data-act="wl-view" data-v="list" aria-pressed="${!wlGrid}" aria-label="List"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 5h14M3 10h14M3 15h14"/></svg></button>
        <button data-act="wl-view" data-v="grid" aria-pressed="${wlGrid}" aria-label="Tiles"><svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="3" width="6" height="6" rx="1"/><rect x="11" y="3" width="6" height="6" rx="1"/><rect x="3" y="11" width="6" height="6" rx="1"/><rect x="11" y="11" width="6" height="6" rx="1"/></svg></button>
      </div>
    </div>
    ${owner() && wlSort !== "most" && all.length > 1 ? `<p class="muted move-hint">To reorder with the ▲▼ arrows, switch the sort to Most Wanted.</p>` : ""}
    ${owner() && (busy.has("starters") || (!all.length && !list(S.private?.drafts).length)) && (CONFIG.starterItems || []).length ? starterCard() : ""}
    ${owner() && HAS_THANKS ? thanksView() : ""}
    ${sections || `<div class="empty">${wlBudget !== "any" ? "Nothing in that price range right now." : "Nothing here right now."}</div>`}`;
}

const HAS_THANKS = CONFIG.thanks !== false; // Luca's page has no Thank-You Notes
// Owner only: who to thank. Names come from the private document via the API.
let thanksOpen = false;
function thanksView() {
  const list_ = Object.values(S.private?.thanks || {}).sort((a, b) => a.done - b.done || b.at - a.at);
  const todo = list_.filter((t) => !t.done).length;
  return `<details class="thanks" data-thanks ${thanksOpen ? "open" : ""}>
    <summary class="favs-head"><h2>Thank-You Notes</h2><span class="brand-meta">${todo ? `${todo} to write` : list_.length ? "All done" : "None yet"}</span><span class="chev" aria-hidden="true"></span></summary>
    <p class="muted">When someone adds their name while claiming a gift, it shows up here once you mark the gift received. Only you can see this.</p>
    ${list_.map((t) => `<div class="thank-row${t.done ? " done" : ""}">
      <label class="check"><input type="checkbox" data-thank="${t.id}" ${t.done ? "checked" : ""}> <span><b>${esc(t.from)}</b> · ${esc(t.title)}</span></label>
      <button class="icon-btn" data-act="del-thank" data-id="${t.id}" aria-label="Remove">×</button>
    </div>`).join("")}
    <div class="favs-sub-row"><span></span><button class="link" data-act="add-thank">+ Add a Gift</button></div>
  </details>`;
}
function addThankSheet() {
  openSheet(
    `<h2>Add a Thank-You</h2>
     <p class="muted">For a gift that didn't come through the wishlist.</p>
     <label class="f" for="th-from">From</label><input class="in" id="th-from" maxlength="40" placeholder="Grandma Sue" />
     <label class="f" for="th-title">Gift</label><input class="in" id="th-title" maxlength="120" placeholder="Wooden rattle" />
     <div class="err sheet-err" hidden></div>
     <div class="sheet-actions"><span class="spacer"></span><button class="btn ghost" data-act="cancel">Cancel</button><button class="btn" data-act="save">Save</button></div>`,
    (el) => {
      el.querySelector('[data-act="cancel"]').addEventListener("click", () => closeSheet());
      wireSave(el, async () => {
        const from = el.querySelector("#th-from").value.trim(), title = el.querySelector("#th-title").value.trim();
        if (!from || !title) throw new Error("Add who it's from and what it was.");
        await store.addThank(title, from);
        thanksOpen = true;
        return "Added";
      });
    }
  );
}
// Claiming: an optional name, seen only by the owner (stored privately on the server).
function claimSheet(id) {
  const it = S.data.items?.[id] || S.data.family?.[id];
  if (!it) return;
  let saved = "";
  try { saved = localStorage.getItem("closet:giverName") || ""; } catch {}
  const who = esc(CONFIG.ownerName || "the family");
  openSheet(
    `<h2>Getting This?</h2>
     <p class="muted">${esc(it.title || "This gift")}</p>
     <label class="f" for="cl-from">Your name <span class="muted">(optional)</span></label>
     <input class="in" id="cl-from" maxlength="40" value="${esc(saved)}" placeholder="${HAS_THANKS ? `So ${who} can say thank you` : `So ${who} knows who's getting it`}" autocomplete="name" />
     <p class="muted small-note">Only ${who} sees your name. Everyone else just sees that it's taken.</p>
     <div class="err sheet-err" hidden></div>
     <div class="sheet-actions"><span class="spacer"></span><button class="btn ghost" data-act="cancel">Cancel</button><button class="btn" data-act="save">I'll Get This</button></div>`,
    (el) => {
      el.querySelector('[data-act="cancel"]').addEventListener("click", () => closeSheet());
      const btn = el.querySelector('[data-act="save"]');
      wireSave(el, async () => {
        const from = el.querySelector("#cl-from").value.trim();
        try { if (from) localStorage.setItem("closet:giverName", from); } catch {}
        await store.claim(id, from);
        return "Thank you! It's marked as yours.";
      });
      btn.addEventListener("click", () => { if (btn.disabled) btn.textContent = "Saving…"; });
    }
  );
}

// Empty list, owner signed in: offer a ready-made set of example gifts to keep or delete.
let starterProgress = "";
function starterCard() {
  const n = CONFIG.starterItems.length;
  return `<div class="admin-card starter-card">
    <b>Want a head start?</b>
    <span class="muted">Add ${n} popular gift ideas for ${esc(CONFIG.babyName)}'s age, with photos and prices from each store. Keep the ones you like and delete the rest.</span>
    <button class="btn" data-act="add-starters" ${dis("starters")}>${busy.has("starters") ? starterProgress || "Adding…" : `Add ${n} Example Gifts`}</button>
  </div>`;
}
async function addStarters() {
  if (busy.has("starters")) return;
  busy.add("starters"); render();
  let added = 0;
  try {
    for (const [k, x] of CONFIG.starterItems.entries()) {
      starterProgress = `Adding ${k + 1} of ${CONFIG.starterItems.length}…`; render();
      let image = "", price = x.price || "";
      try { const r = await store.importLink(x.url); image = r?.image || ""; price = price || r?.price || ""; } catch { /* no photo: fine, it can be added later */ }
      await store.upsertItem({ id: newId(), category: "toy", title: x.title, brand: x.brand, type: x.type, price, priority: "nice",
        notes: "Example: keep or delete", url: x.url, image });
      added++;
    }
    toast(`Added ${added} example gifts. Edit or delete any of them.`);
  } catch (e) {
    toast(added ? `Added ${added}. ${e?.message || "The rest didn't save."}` : e?.message || "Couldn't add them right now.");
  } finally { busy.delete("starters"); starterProgress = ""; render(); }
}

// ── "Already Under the Tree" (guests note gifts they already bought) ───────────────
const GIFT_CATS = [["toy", "Toy"], ["clothes", "Clothes"], ["book", "Book"], ["other", "Other"]];
const fmtShort = (t) => new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });
function giftedView() {
  const all = list(S.data.gifted);
  const total = all.length + claimedAsGifts().length;
  const n = giftedName();
  return `
    <div class="note">Bought ${esc(CONFIG.babyName)} something that isn't on the wishlist? Add it here so nobody doubles up. Thinking of buying something? Search first.</div>
    ${owner() && CONFIG.guide ? `<div class="owner-bar"><button class="link" data-act="guide">How This Works</button></div>` : ""}
    <div class="section-title"><h2>${esc(n.title)}</h2><span class="muted">${total} ${total === 1 ? "gift" : "gifts"}</span></div>
    <button class="btn gifted-add" data-act="add-gifted">I Already Got Something</button>
    <div class="search">
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>
      <input type="search" id="gifted-search" class="in" value="${esc(giftedQuery)}" placeholder="Already have a dinosaur? Search" aria-label="Search gifts already bought" autocomplete="off" enterkeyhint="search" />
    </div>
    <div id="gifted-results">${giftedResults()}</div>
    ${owner() && all.length ? `<div class="gifted-owner">After the holidays? <button class="link quiet${armed.has("clear-gifted") ? " danger" : ""}" data-act="clear-gifted" ${dis("clear-gifted")}>${armedLabel("clear-gifted", "Clear this page", "Confirm: delete every entry")}</button></div>` : ""}`;
}
// Wishlist items someone claimed also show here, so this page is the one place to check before buying.
function claimedAsGifts() {
  return list(S.data.items).filter((i) => isClaimed(i.id)).map((i) => ({
    id: i.id, what: [i.brand, i.title].filter(Boolean).join(" "), cat: catOf(i) === "clothes" ? "clothes" : catOf(i) === "toy" ? "toy" : "other",
    size: catOf(i) === "clothes" ? i.size || "" : "", at: S.data.claims[i.id]?.at || i.addedAt || 0, image: i.image || "", fromList: true,
  }));
}
function giftedResults() {
  const q = giftedQuery.trim();
  const all = [...list(S.data.gifted), ...claimedAsGifts()].sort((a, b) => (b.at || 0) - (a.at || 0));
  const shown = q ? all.filter((g) => matches(q, g.what, g.cat, g.size)) : all;
  if (!all.length) return `<div class="empty">Nothing yet. Be the first to add something you bought!</div>`;
  if (!shown.length) return `<div class="empty">Nobody's added “${esc(q)}” yet, so it looks safe to buy.</div>`;
  return `<ul class="gifted-list">${shown.map(giftedRow).join("")}</ul>`;
}
function giftedRow(g) {
  const mine = S.mine.has(g.id);
  const cat = (GIFT_CATS.find(([k]) => k === g.cat) || [, "Other"])[1];
  const actions = g.fromList ? ""
    : owner() ? `<span class="gifted-mine"><button class="link" data-act="edit-gifted" data-id="${g.id}">Edit</button>${S.private?.giftLinks?.[g.id] ? `<button class="link" data-act="gifted-photo" data-id="${g.id}">${g.image ? "Change Photo" : "Add Photo"}</button>` : ""}<button class="link danger" data-act="delete-gifted" data-id="${g.id}" ${dis(`dg:${g.id}`)}>${armedLabel(`dg:${g.id}`, "Delete", "Confirm Delete")}</button></span>`
    : mine ? `<span class="gifted-mine"><button class="link" data-act="edit-gifted" data-id="${g.id}">Edit</button><button class="link" data-act="remove-gifted" data-id="${g.id}" ${dis(`rg:${g.id}`)}>Remove</button></span>` : "";
  return `<li class="gifted-row${g.fromList ? " from-list" : ""}">
    ${g.image ? `<img class="gifted-img" src="${esc(g.image)}" alt="" referrerpolicy="no-referrer" loading="lazy" onerror="this.remove()">` : ""}
    <div class="gifted-main"><b>${esc(g.what)}</b>
      <div class="chips"><span class="chip ink">${esc(cat)}</span>${g.size ? `<span class="chip">Size ${esc(g.size)}</span>` : ""}${g.fromList ? `<span class="chip">From the wishlist</span>` : ""}</div>
      ${owner() && giftedFrom(g) ? `<div class="gifted-from">From ${esc(giftedFrom(g))}</div>` : ""}
    </div>
    ${actions}
  </li>`;
}
// Owners only: who added it (or claimed it from the wishlist). Older entries kept the name on the thank-you list.
function giftedFrom(g) {
  if (g.fromList) return giverOf(g.id) || "";
  return S.private?.giftFrom?.[g.id]?.from || list(S.private?.thanks).find((t) => t.itemId === g.id)?.from || "";
}
// A product name from the words in a store link, worked out on this device. The link is never sent or saved.
function nameFromLink(raw) {
  let u; try { u = new URL(String(raw).trim()); } catch { return ""; }
  if (!/^https?:$/.test(u.protocol)) return "";
  const segs = u.pathname.split("/").map((x) => { try { return decodeURIComponent(x); } catch { return x; } }).filter(Boolean);
  const after = (k) => { const n = segs.indexOf(k); return n >= 0 ? segs[n + 1] : ""; };
  const before = (k) => { const n = segs.indexOf(k); return n > 0 ? segs[n - 1] : ""; };
  const wordy = (x) => x && /[a-z].*[-_+ ].*[a-z]/i.test(x) && !/^[A-Z0-9]{8,}$/.test(x);
  let pick = [before("dp"), before("gp"), after("ip"), after("p"), after("products"), after("product")].find(wordy)
    || [...segs].reverse().find((x) => wordy(x.replace(/\.[a-z]{2,5}$/i, "")));
  if (!pick) return "";
  const words = pick.replace(/\.[a-z]{2,5}$/i, "").split(/[-_+ ]+/).filter((w) => w && !/^\d{5,}$/.test(w) && !/^[a-z]?\d+[a-z]?\d*$/i.test(w) || /^\d{1,3}$/.test(w));
  const small = new Set(["and", "or", "of", "the", "a", "an", "for", "with", "in", "on", "to", "by"]);
  const out = words.map((w, k) => /[A-Z]/.test(w.slice(1)) ? w : k && small.has(w.toLowerCase()) ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1).toLowerCase()).join(" ");
  return out.slice(0, 80).trim();
}
function catFromName(t) {
  const s = fold(t);
  if (/\b(book|books|board book)\b/.test(s)) return "book";
  if (/\b(shirt|tee|pajamas?|pjs?|jammies|romper|onesie|bodysuit|pants|joggers|shorts|dress|hoodie|sweater|sweatshirt|jacket|coat|shoes?|boots?|sneakers?|socks|hat|beanie|leggings|overalls|sleeper|zippy)\b/.test(s) && !/\b(play ?set|block set|train set|tool set|kitchen set)\b/.test(s)) return "clothes";
  return "";
}
// Words worth comparing ("wooden train set" vs "train set by Brio").
const keyWords = (t) => fold(String(t || "")).split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !["the", "and", "set", "for", "with", "toy", "kids", "baby"].includes(w));
const looksSame = (a, b) => { const A = new Set(keyWords(a)), B = keyWords(b); if (!A.size || !B.length) return false; const hit = B.filter((w) => A.has(w)).length; return hit >= Math.min(2, A.size, B.length); };
function giftedSheet(existing = null) {
  const e = existing || {};
  let cat = e.cat || "toy";
  const gid = e.id || newId();
  openSheet(
    `<h2>${existing ? "Edit Your Gift" : "I Already Got Something"}</h2>
     <p class="muted">${existing ? "Change what you added. Everyone visiting the list sees the update." : "So nobody else buys the same thing. Everyone visiting the list will see what you add (but not your name)."}</p>
     <label class="f" for="gf-link">Paste a link <span class="muted">(optional, fills in the name)</span></label>
     <input class="in" id="gf-link" type="url" inputmode="url" maxlength="600" placeholder="${existing && !owner() ? "Paste a new link to replace it" : "https://…"}" autocomplete="off" value="${esc(owner() ? S.private?.giftLinks?.[e.id] || "" : "")}" />
     <p class="muted nt-note" id="gf-link-msg" hidden></p>
     <label class="f" for="gf-what">What is it?</label>
     <input class="in" id="gf-what" maxlength="80" placeholder="Wooden train set" autocomplete="off" value="${esc(e.what || "")}" />
     <div id="gf-similar" class="gf-similar" hidden></div>
     <div class="seg" data-g="cat">${GIFT_CATS.map(([k, l]) => `<button type="button" data-v="${k}" aria-pressed="${k === cat}">${l}</button>`).join("")}</div>
     <div id="gf-size-row" ${cat === "clothes" ? "" : "hidden"}><label class="f" for="gf-size">Size</label>${sizeSelect('id="gf-size"', e.size || "", { kind: "both", blank: "Size (optional)" })}</div>
     ${existing ? "" : `<label class="f" for="gf-from">Your name <span class="muted">(optional)</span></label>
     <input class="in" id="gf-from" maxlength="40" placeholder="${HAS_THANKS ? `So ${esc(CONFIG.babyName)}'s family can say thank you` : `So ${esc(CONFIG.babyName)}'s family knows who it's from`}" autocomplete="name" />
     <p class="muted nt-note">Only ${esc(CONFIG.ownerName || "the family")} sees your name. You can edit or remove your entry later from this phone or computer.</p>`}
     <div class="err sheet-err" hidden></div>
     <div class="sheet-actions"><span class="spacer"></span>
       <button class="btn ghost" data-act="cancel">Cancel</button>
       <button class="btn" data-act="save">${existing ? "Save" : "Add It"}</button></div>`,
    (el) => {
      const $ = (q) => el.querySelector(q);
      setTimeout(() => $(existing ? "#gf-what" : "#gf-link").focus(), 50);
      const setCat = (v) => { cat = v; el.querySelectorAll('.seg[data-g="cat"] [data-v]').forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.v === v))); $("#gf-size-row").hidden = cat !== "clothes"; };
      const fromLink = () => {
        const v = $("#gf-link").value.trim(), msg = $("#gf-link-msg");
        if (!v) { msg.hidden = true; return; }
        const name = nameFromLink(v);
        msg.hidden = false;
        if (!name) { msg.textContent = "Couldn't read a name from that link. Just type it below."; return; }
        $("#gf-what").value = name;
        const c = catFromName(name); if (c) setCat(c);
        msg.textContent = `Filled in from the link. Fix it up if you like. Only ${CONFIG.ownerName || "the family"} sees the link.`;
        $("#gf-what").dispatchEvent(new Event("input"));
      };
      $("#gf-link").addEventListener("input", fromLink);
      el.querySelector('.seg[data-g="cat"]').addEventListener("click", (ev) => {
        const b = ev.target.closest("[data-v]"); if (!b) return;
        cat = b.dataset.v;
        el.querySelectorAll('.seg[data-g="cat"] [data-v]').forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
        $("#gf-size-row").hidden = cat !== "clothes";
      });
      // While typing: show anything that looks like the same gift, already added or on the wishlist.
      $("#gf-what").addEventListener("input", () => {
        const v = $("#gf-what").value;
        const dupes = list(S.data.gifted).filter((g) => g.id !== gid && looksSame(v, g.what)).slice(0, 3);
        const wish = list(S.data.items).filter((i) => !isClaimed(i.id) && looksSame(v, i.title)).slice(0, 2);
        const box = $("#gf-similar");
        box.innerHTML = [
          dupes.length ? `<b>Someone already added:</b> ${dupes.map((g) => esc(g.what)).join(", ")}` : "",
          wish.length ? `<b>That's on the wishlist:</b> ${wish.map((i) => `<a href="#item-${i.id}" data-close-sheet>${esc(i.title)}</a>`).join(", ")}. If it's the same thing, tap it and choose “I'll get this” there instead.` : "",
        ].filter(Boolean).join("<br>");
        box.hidden = !box.innerHTML;
      });
      $("#gf-similar").addEventListener("click", (ev) => { if (ev.target.closest("[data-close-sheet]")) { closeSheet(false); setTimeout(() => { tab = "wishlist"; render(); openDeepLink(); }, 0); } });
      el.querySelector('[data-act="cancel"]').addEventListener("click", () => closeSheet());
      wireSave(el, async () => {
        const what = $("#gf-what").value.trim();
        if (!what) throw new Error("Tell us what it is.");
        const item = { id: gid, what, cat, size: cat === "clothes" ? $("#gf-size").value : "" };
        const link = $("#gf-link").value.trim();
        if (link && !/^https?:\/\/\S+\.\S+/i.test(link)) throw new Error("That link doesn't look right. Copy it from the store page, or leave it blank.");
        if (existing) { await store.editGifted(item, owner() ? link : link || undefined); return "Saved"; }
        await store.addGifted(item, $("#gf-from")?.value.trim() || "", link);
        return "Added. Thank you!";
      });
    }
  );
}

// ── first-time guide (sites with CONFIG.guide) ───────────────────────
// A few short screens for the list's owner, shown once after the first sign-in on a device,
// and any time from "How This Works".
// Remembered per owner (and per device), so each owner sees it on their own first sign-in.
const GUIDE_KEY = () => `closet:guideSeen:${CONFIG.site || "merritt"}:${(S.user?.email || "").toLowerCase()}`;
function guideSteps() {
  const n = esc(CONFIG.babyName);
  const tree = MAIN_TABS.includes("gifted"), t = giftedName();
  return [
    { icon: "👋", title: `Welcome to ${n}'s Wishlist`, text: `This is your page. Family and friends open your link, see the list, and tap <b>I'll get this</b> so nobody buys the same thing twice. Only you can change the list.${tree ? ` There are two pages: <b>Wishlist</b> and <b>${esc(t.tab)}</b>. Switch between them with the buttons at the bottom of the screen.` : ""}` },
    { icon: "🎁", title: "Add a gift", text: `Tap <b>+ Add a Gift</b>. Paste a link from any store's website and tap <b>Fill in</b>: the photo, name and price fill in for you. Then tap <b>Save</b>. No link? Just type a name.` },
    { icon: "💌", title: "Share the list", text: `Tap <b>Share ${n}'s List</b> to copy the link (paste it into a text or email) or to show a QR code people can scan with their phone camera.` },
    { icon: "✅", title: "When someone's getting it", text: `A gift someone picked shows <b>Claimed</b>, with their name if they left one. When it arrives, tap <b>Received</b>: it leaves the list${HAS_THANKS ? ` and their name goes on your <b>Thank-You Notes</b>, at the bottom of the Wishlist page` : ""}.` },
    ...(tree ? [
      { icon: "🎄", title: t.title, text: `The <b>${esc(t.tab)}</b> page is for gifts that <i>aren't</i> on your wishlist. Guests tap <b>I Already Got Something</b>, type what it is (or paste a link), and everyone can see it, so nobody doubles up. Gifts claimed from your wishlist show up here too.` },
      { icon: "🧹", title: `Tidying up ${esc(t.tab)}`, text: `Tap <b>Edit</b> to fix any entry, or <b>Delete</b> to remove it. If a guest pasted a link, tap <b>Add Photo</b> to pull a picture from the store.${HAS_THANKS ? " Names guests leave go on your <b>Thank-You Notes</b>." : ""} After the holidays, tap <b>Clear this page</b> at the very bottom to empty it.` },
    ] : []),
    { icon: "🙂", title: "You can't break anything", text: `Tap <b>Edit</b> on any gift to change or delete it. Still deciding about something? Open <b>More details</b> and tick <b>Hide from guests</b>. You can reopen this guide anytime from <b>How This Works</b>.` },
  ];
}
function guideSheet() {
  const steps = guideSteps();
  let i = 0;
  try { localStorage.setItem(GUIDE_KEY(), "1"); } catch {}
  openSheet(`<div class="guide"><div class="guide-body"></div>
      <div class="guide-dots" aria-hidden="true">${steps.map(() => "<i></i>").join("")}</div>
      <div class="sheet-actions"><button class="link" data-m="skip">Skip</button><span class="spacer"></span>
        <button class="btn ghost" data-m="back">Back</button><button class="btn" data-m="next">Next</button></div></div>`,
    (el) => {
      const body = el.querySelector(".guide-body");
      const draw = (dir = 0) => {
        const st = steps[i];
        body.classList.remove("in-left", "in-right"); void body.offsetWidth;   // restart the slide-in
        if (dir) body.classList.add(dir > 0 ? "in-right" : "in-left");
        body.innerHTML = `<div class="guide-icon" aria-hidden="true">${st.icon}</div><h2>${st.title}</h2><p>${st.text}</p><p class="muted guide-count">${i + 1} of ${steps.length}</p>`;
        el.querySelectorAll(".guide-dots i").forEach((d, k) => d.classList.toggle("on", k === i));
        el.querySelector('[data-m="back"]').hidden = i === 0;
        el.querySelector('[data-m="next"]').textContent = i === steps.length - 1 ? "Got It" : "Next";
        el.querySelector('[data-m="skip"]').hidden = i === steps.length - 1;
      };
      draw();
      const next = () => { if (i < steps.length - 1) { i++; draw(1); return true; } return false; };
      const back = () => { if (i > 0) { i--; draw(-1); return true; } return false; };
      el.querySelector('[data-m="next"]').addEventListener("click", () => { if (!next()) closeSheet(); });
      el.querySelector('[data-m="back"]').addEventListener("click", back);
      // Swipe left/right anywhere on the card. Mostly-sideways swipes only, so scrolling still works.
      let sx = null, sy = 0;
      const g = el.querySelector(".guide");
      g.addEventListener("touchstart", (ev) => { const t = ev.touches[0]; sx = t.clientX; sy = t.clientY; }, { passive: true });
      g.addEventListener("touchend", (ev) => {
        if (sx === null) return;
        const t = ev.changedTouches[0], dx = t.clientX - sx, dy = t.clientY - sy;
        sx = null;
        if (Math.abs(dx) < 45 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
        if (dx < 0) next(); else back();
      }, { passive: true });
      el.querySelector('[data-m="skip"]').addEventListener("click", () => closeSheet());
    });
}
function maybeGuide() {
  if (!CONFIG.guide || !owner() || document.querySelector(".sheet-bg")) return;
  let seen = false;
  try { seen = localStorage.getItem(GUIDE_KEY()) === "1"; } catch {}
  if (!seen) guideSheet();
}

function stockBanner(all, soldOut) {
  const linked = all.filter((i) => i.url && !isClaimed(i.id));
  if (!linked.length) return "";
  const last = Math.min(...linked.map((i) => i.stockAt || 0));
  const when = last ? `Checked ${ago(last)}` : "Not checked yet";
  return `<div class="stock-bar${soldOut ? " alert" : ""}">
    <span>${soldOut ? `<b>${soldOut} ${soldOut === 1 ? "item looks" : "items look"} sold out.</b> Swap the link or remove ${soldOut === 1 ? "it" : "them"}.` : "Wishlist links are in stock."} <span class="muted">${when}</span></span>
    <button class="link" data-act="check-stock" ${dis("stock")}>${busy.has("stock") ? stockProgress || "Checking…" : "Check Now"}</button>
  </div>`;
}
const ago = (t) => {
  const d = Math.round((Date.now() - t) / 86400000);
  return d <= 0 ? "today" : d === 1 ? "yesterday" : `${d} days ago`;
};

// Does her closet already have this print (same brand + print name)?
function closetMatch(i) {
  if (!HAS_CLOSET) return null; // wishlist-only sites have no closet to compare with
  if (isToy(i) || !(i.printName || "").trim()) return null;
  const bk = brandKey(i.brand), pn = i.printName.trim().toLowerCase();
  return list(S.data.prints).find((p) => brandKey(p.brand) === bk && (p.printName || "").trim().toLowerCase() === pn) || null;
}
// "Top Print" / "Top Style": the wish is one of her favorites.
// Brands must agree when both have one (matched by brandKey, so "Kyte Baby Co" = "Kyte Baby").
const sameBrandOrUnset = (a, b) => !brandKey(a) || !brandKey(b) || brandKey(a) === brandKey(b);
const words = (t) => String(t || "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
function topPrint(i) {
  if (!HAS_CLOSET) return null;
  if (isToy(i) || !(i.printName || "").trim()) return null;
  const pn = words(i.printName).join(" ");
  return list(S.data.prints).find((p) => p.favorite && words(p.printName).join(" ") === pn && sameBrandOrUnset(p.brand, i.brand)) || null;
}
// A favorite style matches when every word of its name appears somewhere in the wish's
// name, type, print or note, in any order ("Short-Long Romper" = "short long romper").
function topStyle(i) {
  if (!HAS_CLOSET) return null;
  const hay = new Set(words(`${i.title} ${i.type} ${i.printName} ${i.notes}`));
  return list(S.data.styleFavs).find((f) => {
    const w = words(f.name);
    return w.length && w.every((x) => hay.has(x)) && sameBrandOrUnset(f.brand, i.brand);
  }) || null;
}
// "Notify me when it's back": remembered on this device so the button turns into a confirmation.
const notifiedOf = (id) => { try { return localStorage.getItem(`closet:notify:${id}`) === "1"; } catch { return false; } };
function notifySheet(id) {
  const it = S.data.items?.[id];
  if (!it) return;
  const size = it.size ? (it.sizeFlexible ? `${it.size} or bigger` : it.size) : "";
  openSheet(
    `<h2>Notify Me When It's Back</h2>
     <p class="muted"><b>${esc(it.title || "This item")}</b>${size ? ` in ${esc(size)}` : ""}</p>
     <label class="f" for="nt-email">Your email</label>
     <input class="in" id="nt-email" type="email" inputmode="email" autocomplete="email" maxlength="254" placeholder="you@example.com" />
     <p class="muted nt-note">We'll email you once, the first time it's back${size ? ` in ${PR.her} size` : ""}, then delete your address. Only ${esc(CONFIG.ownerName || "the family")} can see who's waiting.</p>
     <div class="err sheet-err" hidden></div>
     <div class="sheet-actions"><span class="spacer"></span>
       <button class="btn ghost" data-act="cancel">Cancel</button>
       <button class="btn" data-act="save">Notify Me</button></div>`,
    (el) => {
      const input = el.querySelector("#nt-email");
      setTimeout(() => input.focus(), 50);
      input.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); el.querySelector('[data-act="save"]').click(); } });
      el.querySelector('[data-act="cancel"]').addEventListener("click", () => closeSheet());
      wireSave(el, async () => {
        const email = input.value.trim();
        if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email)) throw new Error("That email address doesn't look right.");
        await store.subscribe(id, email);
        try { localStorage.setItem(`closet:notify:${id}`, "1"); } catch {}
        return "You're on the list. We'll email you once.";
      });
    }
  );
}
const giverOf = (id) => S.private?.givers?.[id]?.from || "";
function itemCard(i, { inMost = false, draft = false } = {}) {
  const claimed = isClaimed(i.id);
  const mine = S.mine.has(i.id);
  const toy = isToy(i);
  const brand = brandByName(i.brand);
  const sub = [i.brand, !toy && i.printName && i.printName !== i.title ? i.printName : ""].filter(Boolean).map(esc).join(" · ");
  const chips = toy
    ? [
        i.type && `<span class="chip ink">${esc(i.type)}</span>`,
        i.ageRange && `<span class="chip">Ages ${esc(i.ageRange)}</span>`,
        i.price && `<span class="chip tan">${esc(i.price)}</span>`,
      ]
    : [
        i.type && `<span class="chip ink">${esc(i.type)}</span>`,
        i.size && `<span class="chip">Size ${esc(i.size)}</span>`,
        !i.size && sizeForStyle(brand, i.type, i.title) && `<span class="chip">${esc(sizeForStyle(brand, i.type, i.title))} or bigger</span>`,
        i.sizeFlexible && `<span class="chip moss">Bigger size OK</span>`,
        i.printFlexible && `<span class="chip moss">Any print OK</span>`,
        i.price && `<span class="chip tan">${esc(i.price)}</span>`,
      ];
  const favStyle = topStyle(i);
  if (favStyle) chips.unshift(`<span class="chip top" title="${esc(favStyle.name)} is one of her favorite styles">★ Top Style</span>`);
  if (topPrint(i)) chips.unshift(`<span class="chip top" title="One of her favorite prints">★ Top Print</span>`);
  if (i.stock === "out") chips.unshift(`<span class="chip warn">Sold out online</span>`);
  const waiting = owner() ? (S.private?.alerts?.[i.id] || []).length : 0;
  if (waiting) chips.push(`<span class="chip moss">${waiting} waiting for it</span>`);
  const k = (a) => `${a}:${i.id}`;

  let actions;
  if (draft) {
    actions = `<span class="status taken">Only you can see this</span><span class="spacer"></span>
      <button class="link" data-act="edit-draft" data-id="${i.id}">Edit</button>
      <button class="btn small soft" data-act="show-item" data-id="${i.id}" ${dis(k("show"))}>${busy.has(k("show")) ? "Showing…" : "Show to Guests"}</button>`;
  } else if (owner()) {
    actions = `
      ${claimed
        ? `<span class="status taken">${giverOf(i.id) ? `Claimed by ${esc(giverOf(i.id))}` : "Claimed"}</span><button class="link" data-act="reset" data-id="${i.id}" ${dis(k("reset"))}>${armedLabel(k("reset"), "Reset", "Tap again to reset")}</button>`
        : `<span class="status taken">Open</span>`}
      <span class="spacer"></span>
      ${moveBtns(i)}
      <button class="link" data-act="edit-item" data-id="${i.id}">Edit</button>
      <button class="btn small soft" data-act="receive" data-id="${i.id}" ${dis(k("receive"))}>${busy.has(k("receive")) ? "Moving…" : !HAS_CLOSET ? "Received" : ({ toy: "Received → Toys", other: "Received → Has", clothes: "Received → Closet" })[catOf(i)]}</button>`;
  } else if (i.stock === "out" && !claimed && !mine) {
    actions = notifiedOf(i.id)
      ? `<span class="status">✓ We'll email you when it's back</span><span class="spacer"></span><button class="link" data-act="claim" data-id="${i.id}" ${dis(k("claim"))}>I'll get it anyway</button>`
      : `<button class="link" data-act="claim" data-id="${i.id}" ${dis(k("claim"))}>I'll get it anyway</button><span class="spacer"></span><button class="btn small" data-act="notify" data-id="${i.id}">Notify me when it's back</button>`;
  } else if (mine) {
    actions = `<span class="status">✓ You're getting this</span><span class="spacer"></span><button class="btn small ghost" data-act="unclaim" data-id="${i.id}" ${dis(k("claim"))}>${busy.has(k("claim")) ? "Undoing…" : "Undo"}</button>`;
  } else if (claimed) {
    actions = `<span class="status taken">Someone's got this one</span>`;
  } else {
    actions = `<span class="spacer"></span><button class="btn small" data-act="claim" data-id="${i.id}" ${dis(k("claim"))}>${busy.has(k("claim")) ? "Saving…" : "I'll get this"}</button>`;
  }
  const link = safeUrl(i.url) && !i.url.startsWith("data:") ? i.url : "";
  const has = closetMatch(i);
  const hasLine = has
    ? `<div class="has-print">${has.outgrown
        ? `She had this print and outgrew it, so a bigger size is perfect.`
        : `${PR.she[0].toUpperCase() + PR.she.slice(1)} has this print${(has.types || []).length ? ` as a ${esc(has.types.join(", "))}` : ""}.${i.type && (has.types || []).some((t) => t.toLowerCase() === i.type.toLowerCase()) ? " Same style, so only if it's a bigger size." : ""}`}</div>`
    : "";

  return `
    <article class="card ${claimed ? "claimed" : ""}${draft ? " draft" : ""}${i.stock === "out" && !claimed && !draft ? " soldout" : ""}" id="item-${i.id}">
      ${draft ? `<span class="ribbon hidden-ribbon">Hidden</span>` : i.priority === "most" && !claimed && !inMost ? `<span class="ribbon">Most Wanted</span>` : ""}
      ${link ? `<a href="${esc(link)}" target="_blank" rel="noopener noreferrer">${img(i.image, "thumb", i.title)}</a>` : img(i.image, "thumb", i.title)}
      <div class="card-body">
        <h3>${link ? `<a class="title-link" href="${esc(link)}" target="_blank" rel="noopener noreferrer">${esc(i.title || "Untitled")}</a>` : esc(i.title || "Untitled")}</h3>
        ${sub ? `<div class="meta">${sub}</div>` : ""}
        <div class="chips">${chips.filter(Boolean).join("")}</div>
        ${hasLine}
        ${i.notes ? `<div class="meta" style="margin-top:6px">${esc(i.notes)}</div>` : ""}
        <div class="card-links">
          ${link ? `<a class="link" href="${esc(link)}" target="_blank" rel="noopener noreferrer">View item ↗</a>` : ""}
          ${draft ? "" : `<button class="link quiet" data-act="share-item" data-id="${i.id}">Share</button>`}
        </div>
      </div>
      <div class="actions">${actions}</div>
    </article>`;
}

function closetView() {
  return `
    ${owner() && CONFIG.site === "merritt" && !selectMode ? `<a class="outfits-link" href="outfits/">👗 Outfit ideas for today <span aria-hidden="true">›</span></a>` : ""}
    <div class="section-title"><h2>What She Has</h2>${owner() ? `<span class="title-links">${selectMode ? "" : photoButton()}${selectMode ? "" : `<button class="link" data-act="import-list">Import List</button>`}${selectMode ? "" : `<button class="link" data-act="backup">Backup</button>`}<button class="link" data-act="select-mode">${selectMode ? "Done" : "Select"}</button></span>` : ""}</div>
    <div class="search">
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>
      <input type="search" id="closet-search" class="in" value="${esc(closetQuery)}" placeholder="Search her closet, like “mermaids”" aria-label="Search her closet by print, brand or style" autocomplete="off" enterkeyhint="search" />
    </div>
    ${owner() ? undoBar() : ""}
    <div id="closet-results">${closetResults()}</div>`;
}
// After a bulk delete the owner can bring those back for a week.
function undoBar() {
  const t = S.data.trash;
  if (!t || Date.now() - (t.at || 0) > 7 * 86400000) return "";
  const n = t.count ?? Object.keys(t.records || {}).length;
  if (!n) return "";
  const what = t.kind === "toys" ? (n === 1 ? "item" : "items") : (n === 1 ? "print" : "prints");
  return `<div class="stock-bar undo-bar"><span>Deleted ${n} ${what} ${ago(t.at)}.</span><button class="link" data-act="undo-delete" ${dis("undo")}>${busy.has("undo") ? "Restoring…" : "Undo"}</button></div>`;
}
// Owner backup: everything in her closet as a spreadsheet (CSV opens in Excel, Numbers and Google Sheets).
function downloadBackup() {
  const cell = (v) => { const x = String(v ?? ""); return /[",\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; };
  const rows = [["Kind", "Brand", "Name / Print", "Styles or Type", "Favorite", "Outgrown", "Link", "Photo"]];
  for (const p of list(S.data.prints).sort((a, b) => brandKey(a.brand).localeCompare(brandKey(b.brand)) || (a.printName || "").localeCompare(b.printName || "")))
    rows.push(["Clothes", p.brand, p.printName, (p.types || []).join("; "), p.favorite ? "Yes" : "", p.outgrown ? "Yes" : "", p.url, p.image]);
  for (const t of list(S.data.toys)) rows.push([hasCat(t) === "other" ? "Other" : "Toy", t.brand, t.name, t.type, "", "", t.url, t.image]);
  for (const f of list(S.data.styleFavs)) rows.push(["Favorite style", f.brand, f.name, "", "Yes", "", f.url, f.image]);
  const csv = "\ufeff" + rows.map((r) => r.map(cell).join(",")).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = `${CONFIG.babyName.toLowerCase()}-closet-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast(`Saved ${rows.length - 1} rows`);
}

// Anyone can hide outgrown prints from brands that aren't her favorites. Outgrown prints in
// her favorite brands always show. The choice is remembered on this device.
const otherOutgrown = (p) => !!p.outgrown && !brandByName(p.brand);
let showOtherOutgrown = true;
try { showOtherOutgrown = localStorage.getItem("closet:hideOtherOutgrown") !== "1"; } catch {}
function closetResults() {
  const allPrints = list(S.data.prints);
  const otherOg = allPrints.filter(otherOutgrown).length;
  const prints = allPrints.filter((p) => showOtherOutgrown || !otherOutgrown(p));
  const things = list(S.data.toys);
  const toys = things.filter((t) => hasCat(t) === "toy");
  const others = things.filter((t) => hasCat(t) === "other");
  const q = closetQuery.trim();
  const ogToggle = otherOg ? `<label class="og-toggle"><input type="checkbox" id="og-toggle" ${showOtherOutgrown ? "checked" : ""}> Show outgrown prints from other brands <span class="muted">(${otherOg})</span></label>` : "";
  if (!q) {
    return `
    ${filterChips("closet", [["clothes", "Clothes", prints.length], ["toys", "Toys", toys.length], ["other", "Other", others.length]])}
    ${filter.closet === "clothes" ? ogToggle : ""}
    ${filter.closet === "toys" ? thingsView(toys, "toy") : filter.closet === "other" ? thingsView(others, "other") : clothesView(prints)}`;
  }
  // Searching looks across clothes, toys and other things at once.
  const mp = prints.filter((p) => matches(q, p.printName, p.brand, p.types || []));
  const mt = toys.filter((t) => matches(q, t.name, t.brand, t.type));
  const mo = others.filter((t) => matches(q, t.name, t.brand, t.type));
  const n = mp.length + mt.length + mo.length;
  if (!n) return `<div class="empty">Nothing in her closet matches “${esc(q)}”.<br><span class="muted">If it's a print, she doesn't have it yet.</span></div>`;
  const thingGrid = (arr) => `<div class="grid toys">${arr.sort((a, b) => a.name.localeCompare(b.name)).map((t) => tile(t, "edit-toy", t.name, [t.type].filter(Boolean), t.brand)).join("")}</div>`;
  return `
    <p class="muted result-count">${n} ${n === 1 ? "match" : "matches"} for “${esc(q)}”</p>
    ${ogToggle}
    ${mp.length ? printGroups(mp, { forceOpen: true }) : ""}
    ${mt.length ? `<div class="brand-head"><h2>Toys</h2></div>${thingGrid(mt)}` : ""}
    ${mo.length ? `<div class="brand-head"><h2>Other Things</h2></div>${thingGrid(mo)}` : ""}`;
}

// Brands open/closed in the closet. Collapsed by default so a long closet is easy to scan;
// searching or filtering opens everything that matches.
const openBrands = new Set();
let selectMode = false;            // owner's multi-select in the closet
const picked = new Set();          // selected print / toy ids
let favsOpen = true; // "Her Favorites" starts open; remembered while the page is open
function printGroups(prints, { forceOpen = false } = {}) {
  // Group by brand key so spelling variants share one section. The section is named after
  // her Favorite Brands entry if there is one, else the most common spelling.
  const groups = new Map(), spellings = new Map();
  for (const p of prints) {
    const k = brandKey(p.brand) || "other";
    if (!groups.has(k)) { groups.set(k, []); spellings.set(k, new Map()); }
    groups.get(k).push(p);
    const sp = (p.brand || "Other").trim(); spellings.get(k).set(sp, (spellings.get(k).get(sp) || 0) + 1);
  }
  const nameOf = (k) => brandByName(k)?.name || [...spellings.get(k)].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0][0];
  const isFav = (k) => !!brandByName(k);
  // Her favorite brands (Sizes tab) first, most prints first; then everything else A–Z.
  const keys = [...groups.keys()].sort((a, b) => isFav(b) - isFav(a)
    || (isFav(a) ? groups.get(b).length - groups.get(a).length : 0)
    || a.localeCompare(b)); // (keys skip a leading "The", so The Sleepy Sloth sorts under S)
  const names = keys.map(nameOf);
  const allOpen = forceOpen || names.length === 1;
  return `${allOpen ? "" : `<div class="fold-all"><button class="link" data-act="fold-all" data-open="1">Expand All</button><button class="link" data-act="fold-all" data-open="0">Collapse All</button></div>`}
  ${keys.map((gk, gi) => {
    const n = names[gi];
    const b = brandByName(gk);
    const ps = groups.get(gk).sort((a, b) => !!a.outgrown - !!b.outgrown || (a.printName || "").localeCompare(b.printName || ""));
    return `
      <details class="brand-fold" data-brand="${esc(n)}" ${allOpen || openBrands.has(n) ? "open" : ""}>
        <summary class="brand-head"><h2>${b ? `<span class="fav-mark" aria-label="Favorite brand">★</span> ` : ""}${esc(n)}</h2><span class="brand-meta">${ps.length} ${ps.length === 1 ? "Print" : "Prints"}${hasSize(b) ? ` · Wears ${esc(wearsText(b))}` : ""}</span><span class="chev" aria-hidden="true"></span></summary>
        ${selectMode ? `<div class="pick-all"><button class="link" data-act="pick-all" data-ids="${ps.map((p) => p.id).join(",")}">${ps.every((p) => picked.has(p.id)) ? "Clear" : "Select All"} ${esc(n)}</button></div>` : ""}
        <div class="grid">
          ${ps.map((p) => tile(p, "edit-print", (p.favorite ? "★ " : "") + (p.printName || "Untitled print"), p.types || [])).join("")}
        </div>
      </details>`;
  }).join("")}`;
}

function clothesView(prints) {
  const og = prints.filter((p) => p.outgrown);
  const shown = filter.fit === "fits" ? prints.filter((p) => !p.outgrown) : filter.fit === "outgrown" ? og : prints;
  return `
    <div class="note">Prints ${esc(CONFIG.babyName)} already has, and the styles she has them in. A print she has as a zippy can still be a lovely dress!${og.length ? ` Faded prints are ones she's <b>outgrown</b>. She'd love those again in a bigger size.` : ""}</div>
    ${favoritesView(prints)}
    ${og.length ? filterChips("fit", [["all", "All", prints.length], ["fits", "Fits Now", prints.length - og.length], ["outgrown", "Outgrown", og.length]]) : ""}
    ${shown.length ? printGroups(shown, { forceOpen: filter.fit !== "all" }) : `<div class="empty">${prints.length ? "Nothing here." : "No clothes listed yet."}</div>`}`;
}

// Her Favorites: tiles of her favorite prints, then the specific styles she loves
// (added by hand: brand, style name, photo, link to the product).
function favoritesView(prints) {
  const favPrints = prints.filter((p) => p.favorite).sort((a, b) => !!a.outgrown - !!b.outgrown || (a.printName || "").localeCompare(b.printName || ""));
  const styles = list(S.data.styleFavs).sort((a, b) => brandKey(a.brand).localeCompare(brandKey(b.brand)) || (a.name || "").localeCompare(b.name || ""));
  if (!favPrints.length && !styles.length) {
    return owner()
      ? `<div class="favs empty-favs"><b>Her Favorites</b><span class="muted">Tap a print and turn on ★ Favorite print, or </span><button class="link" data-act="add-stylefav">add a favorite style</button></div>`
      : "";
  }
  const meta = [favPrints.length && `${favPrints.length} ${favPrints.length === 1 ? "Print" : "Prints"}`, styles.length && `${styles.length} ${styles.length === 1 ? "Style" : "Styles"}`].filter(Boolean).join(" · ");
  return `
    <details class="favs" data-favs ${favsOpen ? "open" : ""}>
      <summary class="favs-head"><h2>★ Her Favorites</h2><span class="brand-meta">${meta}</span><span class="chev" aria-hidden="true"></span></summary>
      <p class="muted">Great gift ideas: a new style in a print she loves, or a style she loves in a print she doesn't have yet.</p>
      ${favPrints.length ? `<h3 class="favs-sub">Favorite Prints</h3>
      <div class="grid">${favPrints.map((p) => tile(p, "edit-print", p.printName || "Untitled print", p.types || [], p.brand)).join("")}</div>` : ""}
      ${styles.length || owner() ? `<div class="favs-sub-row"><h3 class="favs-sub">Favorite Styles</h3>${owner() ? `<button class="link" data-act="add-stylefav">+ Add Style</button>` : ""}</div>` : ""}
      ${styles.length ? `<div class="grid">${styles.map(styleTile).join("")}</div>` : owner() ? `<p class="muted">Add a style she loves, like a brand's zip romper, with a photo and a link to it.</p>` : ""}
    </details>`;
}
function styleTile(f) {
  const link = safeUrl(f.url) && !f.url.startsWith("data:") ? f.url : "";
  const pic = img(f.image, "", f.name);
  const cap = `<span>${esc(f.name)}${f.brand ? `<small>${esc(f.brand)}</small>` : ""}${link ? `<small class="ext">View ↗</small>` : ""}</span>`;
  const open = (cls, label, inner) => link
    ? `<a class="${cls}" href="${esc(link)}" target="_blank" rel="noopener noreferrer"${label}>${inner}</a>`
    : `<div class="${cls}">${inner}</div>`;
  return `<div class="print style-fav">
    ${open("tile-img", ` aria-label="Open ${esc(f.name)} in a new tab"`, pic)}
    ${open("tile-cap", "", cap)}
    ${owner() ? `<button class="link style-edit" data-act="edit-stylefav" data-id="${f.id}">Edit</button>` : ""}
  </div>`;
}
function styleFavSheet(existing = null) {
  const e = existing || {};
  const id = e.id || newId();
  openSheet(
    `<h2>${existing ? "Edit Favorite Style" : "Add a Favorite Style"}</h2>
     <label class="f" for="sf-url">Product link</label>
     <div class="import"><input class="in" id="sf-url" maxlength="600" value="${esc(e.url || "")}" placeholder="Paste a link to the product" inputmode="url" /><button class="btn small" data-m="fill">Fill in</button></div>
     <div class="err" id="sf-import-err" hidden></div>
     <div class="preview"><img id="sf-pv" src="${esc(safeUrl(e.image) || PLACEHOLDER)}" alt="" referrerpolicy="no-referrer" onerror="this.src='${PLACEHOLDER}'"><span class="muted">The photo comes from the link, or paste an image address below.</span></div>
     <label class="f" for="sf-name">Style name</label><input class="in" id="sf-name" maxlength="80" value="${esc(e.name || "")}" placeholder="Bamboo Zip Romper" />
     <label class="f" for="sf-brand">Brand</label><input class="in" id="sf-brand" maxlength="60" list="dl-brands" value="${esc(e.brand || "")}" placeholder="Kyte Baby" />
     <datalist id="dl-brands">${brandOptions()}</datalist>
     <label class="f" for="sf-image">Image address</label><input class="in" id="sf-image" maxlength="600" value="${esc(e.image || "")}" placeholder="https://…" />
     <div class="err sheet-err" hidden></div>
     <div class="sheet-actions">
       ${existing ? `<button class="link danger" data-act="delete">Delete</button>` : ""}
       <span class="spacer"></span>
       <button class="btn ghost" data-act="cancel">Cancel</button>
       <button class="btn" data-act="save">Save</button>
     </div>`,
    (el) => {
      const $ = (sel) => el.querySelector(sel);
      const showPic = () => ($("#sf-pv").src = safeUrl($("#sf-image").value.trim()) || PLACEHOLDER);
      $("#sf-image").addEventListener("change", showPic);
      const fill = $('[data-m="fill"]');
      fill.addEventListener("click", async () => {
        if (fill.disabled) return;
        const errEl = $("#sf-import-err"); errEl.hidden = true;
        const url = $("#sf-url").value.trim();
        if (!/^https?:\/\//i.test(url)) { errEl.textContent = "Paste a full link starting with https://"; errEl.hidden = false; return; }
        fill.disabled = true; fill.textContent = "Reading…";
        try {
          const r = await store.importLink(url);
          const put = (sel, v) => { if (v && !$(sel).value) $(sel).value = v; };
          put("#sf-name", r.title); put("#sf-brand", r.brand ? brandByName(r.brand)?.name || r.brand : "");
          if (r.image) { $("#sf-image").value = r.image; showPic(); }
          if (!r.title && !r.image) throw new Error("That store didn't share any details. Fill them in below.");
          if (r.fromArchive) toast("That page is gone, so this came from a saved copy");
        } catch (err) { errEl.textContent = err.message; errEl.hidden = false; }
        finally { fill.disabled = false; fill.textContent = "Fill in"; }
      });
      $('[data-act="cancel"]').addEventListener("click", () => closeSheet());
      wireDelete(el, () => store.deleteStyleFav(id));
      wireSave(el, async () => {
        const name = $("#sf-name").value.trim();
        if (!name) throw new Error("Give the style a name.");
        await store.upsertStyleFav({ id, name, brand: $("#sf-brand").value.trim(), url: $("#sf-url").value.trim(), image: $("#sf-image").value.trim() });
        favsOpen = true;
        return "Saved";
      });
    }
  );
}

function favStylesSheet() {
  const current = S.data.favoriteStyles || [];
  openSheet(
    `<h2>Favorite Styles</h2>
     <div class="label-row"><p class="muted" style="margin:0">Styles she loves. Gifters will see which prints she already has in each one.</p>${manageLink("clothes")}</div>
     <div class="type-picker" data-cat="clothes" role="group" aria-label="Favorite styles">${typePills("clothes", current)}</div>
     <div class="err sheet-err" hidden></div>
     <div class="sheet-actions"><span class="spacer"></span><button class="btn ghost" data-act="cancel">Cancel</button><button class="btn" data-act="save">Save</button></div>`,
    (el) => {
      wireTypeControls(el, "Up to 8 favorite styles");
      el.querySelector('[data-act="cancel"]').addEventListener("click", () => closeSheet());
      wireSave(el, async () => {
        await store.setFavoriteStyles([...el.querySelectorAll('.type-opt[aria-pressed="true"]')].map((b) => b.dataset.type));
        return "Favorites saved";
      });
    }
  );
}

function thingsView(things, cat) {
  const sorted = things.sort((a, b) => (a.type || "~").localeCompare(b.type || "~") || a.name.localeCompare(b.name));
  const note = cat === "toy"
    ? `Toys ${esc(CONFIG.babyName)} already has, so nobody gives her a second one.`
    : `Blankets, books and other things ${esc(CONFIG.babyName)} already has.`;
  return `
    <div class="note">${note}</div>
    ${sorted.length
      ? `<div class="grid toys">${sorted.map((t) => tile(t, "edit-toy", t.name, [t.type].filter(Boolean), t.brand)).join("")}</div>`
      : `<div class="empty">Nothing listed here yet.</div>`}`;
}

function tile(rec, editAct, title, pills, sub = "") {
  const og = !!rec.outgrown;
  const allPills = [...(og ? [`<i class="pill og">Outgrown</i>`] : []), ...pills.map((t) => `<i class="pill">${esc(t)}</i>`)];
  const caption = `<span>${esc(title)}${sub ? `<small>${esc(sub)}</small>` : ""}${allPills.length ? `<b class="pills">${allPills.join("")}</b>` : ""}</span>`;
  const cls = `print${og ? " outgrown" : ""}`;
  const label = og ? ` aria-label="${esc(title)}, outgrown"` : "";
  // Tapping a photo enlarges it (for everyone). For the owner, tapping the name opens Edit;
  // a tile with no photo yet opens Edit from anywhere so a photo can be added.
  const hasPhoto = !!safeUrl(rec.image);
  const zoom = `<button class="tile-img" data-act="zoom" data-kind="${editAct}" data-id="${rec.id}" aria-label="Enlarge photo of ${esc(title)}">${img(rec.image, "", title)}</button>`;
  if (owner() && selectMode) {
    const on = picked.has(rec.id);
    return `<button class="${cls} selectable${on ? " picked" : ""}" data-act="pick" data-id="${rec.id}" aria-pressed="${on}"${label}>${img(rec.image, "", title)}${caption}<i class="tick" aria-hidden="true"></i></button>`;
  }
  if (owner()) {
    return hasPhoto
      ? `<div class="${cls} editable"${label}>${zoom}<button class="tile-cap" data-act="${editAct}" data-id="${rec.id}" aria-label="Edit ${esc(title)}">${caption}</button></div>`
      : `<button class="${cls} editable" data-act="${editAct}" data-id="${rec.id}"${label}>${img(rec.image, "", title)}${caption}</button>`;
  }
  return `<div class="${cls}"${label}>${hasPhoto ? zoom : img(rec.image, "", title)}${caption}</div>`;
}

// Which size she wears for an item: a matching "size by style" row, else the brand's main size.
// Mirrors sizeForStyle in functions/logic.js. "Shorty & daywear" matches a Shorty or a Two-piece daywear.
function sizeForStyle(brand, type, title) {
  const rows = brand?.styleSizes || [];
  const t = String(type || "").toLowerCase().trim();
  const hay = `${t} ${String(title || "").toLowerCase()}`;
  const parts = (r) => r.style.toLowerCase().split(/\s*(?:,|&|\/|\+|\band\b)\s*/).map((x) => x.trim()).filter(Boolean);
  const hit = rows.find((r) => r.style.toLowerCase().trim() === t) ||
    rows.find((r) => hay.includes(r.style.toLowerCase().trim())) ||
    rows.find((r) => parts(r).some((w) => hay.includes(w)));
  return hit ? hit.size : brand?.currentSize || "";
}
// Every size she wears in a brand, smallest first ("3–6M & 6–12M").
const wearsText = (b) => {
  const all = [...new Set([b?.currentSize, ...(b?.styleSizes || []).map((r) => r.size)].filter(Boolean))];
  const rank = (z) => { const i = [...CLOTHING_SIZES, ...SHOE_SIZES].indexOf(z); return i < 0 ? 99 : i; };
  const sorted = all.sort((a, c) => rank(a) - rank(c));
  return sorted.length > 2 ? `${sorted[0]} to ${sorted[sorted.length - 1]}` : sorted.join(" & ");
};
const hasSize = (b) => !!(b?.currentSize || (b?.styleSizes || []).length);

function sizesView() {
  const bs = brands();
  return `
    <div class="note">Her current size in each brand. When shopping, get <b>this size or bigger</b>. She grows fast!</div>
    ${plansSection()}
    <div class="section-title"><h2>Favorite Brands</h2>${owner() ? `<button class="link" data-act="add-brand">+ Brand</button>` : ""}</div>
    ${owner() ? sizeNudge(bs) : ""}
    ${bs.length
      ? bs.map((b) => `
      <div class="size-row${owner() && sizeStale(b) ? " stale" : ""}">
        <div class="name"><strong>${esc(b.name)}</strong>${b.notes ? `<span class="muted">${esc(b.notes)}</span>` : ""}
          ${(b.styleSizes || []).length ? `<div class="style-sizes">${b.styleSizes.map((r) => `<span class="chip"><b>${esc(r.style)}</b> ${esc(r.size)}</span>`).join("")}${b.currentSize ? "" : `<span class="muted or-bigger">or bigger</span>`}</div>` : ""}
          ${owner() && b.sizeAt && hasSize(b) ? `<span class="muted size-age">Size set ${ago(b.sizeAt)}</span>` : ""}</div>
        ${b.currentSize || !(b.styleSizes || []).length
          ? `<div class="size-badge">${esc(b.currentSize || "—")}<small>${b.currentSize ? ((b.styleSizes || []).length ? "everything else" : "or bigger") : "size not set"}</small></div>`
          : `<div class="size-badge by-style" aria-hidden="true"></div>`}
        ${owner() ? `<button class="link" data-act="edit-brand" data-id="${b.id}">Edit</button>` : ""}
      </div>`).join("")
      : `<div class="empty">No brands yet.</div>`}
    <div class="section-title"><h2>Her Colors</h2>${owner() ? `<button class="link" data-act="edit-colors">Edit</button>` : ""}</div>
    ${herColors().length
      ? `<div class="swatches">${herColors().map((c) => `<div class="swatch"><i style="background:${esc(c.hex)}"></i>${esc(c.name)}</div>`).join("")}</div>`
      : `<div class="empty">${owner() ? "No colors yet. Tap Edit to add some." : "No colors listed yet."}</div>`}
    ${obsessionsSection()}`;
}

// ── Current Obsessions (Sizes page, under Her Colors) ───────────────
// Simple chips: optional emoji, a short label, an optional note. Guests read; the owner edits.
const obsessions = () => S.data.obsessions?.items || [];
const fmtDay = (t) => new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
function obsessionsSection() {
  const list_ = obsessions();
  if (!list_.length && !owner()) return "";
  const at = S.data.obsessions?.updatedAt;
  return `
    <section class="obsessions-wrap" aria-labelledby="obs-h">
      <div class="section-title"><h2 id="obs-h">Current Obsessions</h2>${owner() ? `<button class="link" data-act="edit-obsessions">Edit</button>` : ""}</div>
      <p class="muted obs-sub">What ${esc(CONFIG.nickname || CONFIG.babyName)} is loving these days.</p>
      ${list_.length
        ? `<ul class="obsessions">${list_.map((o) => `<li class="obs-chip">${o.emoji ? `<span class="obs-emoji" aria-hidden="true">${esc(o.emoji)}</span>` : ""}<span class="obs-text"><b>${esc(o.label)}</b>${o.note ? `<span class="obs-note">${esc(o.note)}</span>` : ""}</span></li>`).join("")}</ul>
           ${at ? `<p class="muted obs-updated">Updated ${fmtDay(at)}</p>` : ""}`
        : `<div class="empty">Nothing yet. Tap Edit to add what she's into.</div>`}
    </section>`;
}
const MAX_OBSESSIONS = 30;
function obsessionsSheet() {
  let rows = obsessions().map((o) => ({ ...o }));
  const rowHtml = (o, i) => `
    <div class="obs-row" data-i="${i}">
      <button type="button" class="drag-handle" data-m="drag" aria-label="Drag to reorder ${esc(o.label || "entry")} (or use arrow keys)">
        <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="7" cy="5" r="1.4"/><circle cx="13" cy="5" r="1.4"/><circle cx="7" cy="10" r="1.4"/><circle cx="13" cy="10" r="1.4"/><circle cx="7" cy="15" r="1.4"/><circle cx="13" cy="15" r="1.4"/></svg>
      </button>
      <input class="in obs-emoji-in" data-f="emoji" maxlength="16" value="${esc(o.emoji || "")}" placeholder="🙂" aria-label="Emoji (optional)" />
      <div class="obs-fields">
        <input class="in" data-f="label" maxlength="40" value="${esc(o.label || "")}" placeholder="Teethers" aria-label="Label" />
        <input class="in obs-note-in" data-f="note" maxlength="80" value="${esc(o.note || "")}" placeholder="Note (optional), like anything crinkly" aria-label="Note (optional)" />
      </div>
      <button type="button" class="icon-btn danger" data-m="remove" aria-label="Remove ${esc(o.label || "entry")}">×</button>
    </div>`;
  openSheet(
    `<h2>Current Obsessions</h2>
     <p class="muted">What ${esc(CONFIG.nickname || CONFIG.babyName)} is loving these days. Drag the dots to reorder.</p>
     <div class="obs-list"></div>
     <button class="btn ghost small" data-m="add">+ Add</button>
     <div class="err sheet-err" hidden></div>
     <div class="sheet-actions"><span class="spacer"></span>
       <button class="btn ghost" data-act="cancel">Cancel</button>
       <button class="btn" data-act="save">Save</button></div>`,
    (el) => {
      const listEl = el.querySelector(".obs-list"), addBtn = el.querySelector('[data-m="add"]');
      const draw = () => {
        listEl.innerHTML = rows.length ? rows.map(rowHtml).join("") : `<p class="muted">Nothing yet. Tap Add.</p>`;
        addBtn.disabled = rows.length >= MAX_OBSESSIONS;
      };
      draw();
      listEl.addEventListener("input", (ev) => {
        const i = Number(ev.target.closest(".obs-row")?.dataset.i);
        if (!Number.isNaN(i) && ev.target.dataset.f) rows[i][ev.target.dataset.f] = ev.target.value;
      });
      listEl.addEventListener("click", (ev) => {
        const b = ev.target.closest('[data-m="remove"]'); if (!b) return;
        rows.splice(Number(b.closest(".obs-row").dataset.i), 1); draw();
      });
      // Keyboard reorder on the handle (arrow keys).
      listEl.addEventListener("keydown", (ev) => {
        const h = ev.target.closest('[data-m="drag"]'); if (!h || !["ArrowUp", "ArrowDown"].includes(ev.key)) return;
        ev.preventDefault();
        const i = Number(h.closest(".obs-row").dataset.i), j = ev.key === "ArrowUp" ? i - 1 : i + 1;
        if (j < 0 || j >= rows.length) return;
        [rows[i], rows[j]] = [rows[j], rows[i]]; draw();
        listEl.querySelector(`.obs-row[data-i="${j}"] [data-m="drag"]`)?.focus();
      });
      // Touch/mouse drag on the handle: the row follows the finger and the list reorders live.
      listEl.addEventListener("pointerdown", (ev) => {
        const h = ev.target.closest('[data-m="drag"]'); if (!h) return;
        ev.preventDefault();
        const row = h.closest(".obs-row");
        h.setPointerCapture(ev.pointerId);
        row.classList.add("dragging");
        const startY = ev.clientY;
        let from = Number(row.dataset.i), to = from;
        const rects = [...listEl.querySelectorAll(".obs-row")].map((r) => r.getBoundingClientRect());
        const move = (e) => {
          const dy = e.clientY - startY;
          row.style.transform = `translateY(${dy}px)`;
          const mid = rects[from].top + rects[from].height / 2 + dy;
          to = rects.findIndex((r) => mid < r.top + r.height / 2);
          if (to < 0) to = rects.length - 1;
          listEl.querySelectorAll(".obs-row").forEach((r, k) => {
            if (k === from) return;
            const shift = from < to && k > from && k <= to ? -rects[from].height - 8 : from > to && k >= to && k < from ? rects[from].height + 8 : 0;
            r.style.transform = shift ? `translateY(${shift}px)` : "";
          });
        };
        const end = () => {
          h.removeEventListener("pointermove", move);
          h.removeEventListener("pointerup", end);
          h.removeEventListener("pointercancel", end);
          if (to !== from) { const [r] = rows.splice(from, 1); rows.splice(to, 0, r); }
          draw();
        };
        h.addEventListener("pointermove", move);
        h.addEventListener("pointerup", end);
        h.addEventListener("pointercancel", end);
      });
      addBtn.addEventListener("click", () => {
        rows.push({ id: newId(), emoji: "", label: "", note: "" }); draw();
        listEl.querySelector('.obs-row:last-child [data-f="label"]')?.focus();
      });
      el.querySelector('[data-act="cancel"]').addEventListener("click", () => closeSheet());
      wireSave(el, async () => {
        const clean = rows.map((o) => ({ id: o.id, emoji: (o.emoji || "").trim(), label: (o.label || "").trim(), note: (o.note || "").trim() }))
          .filter((o) => o.label || o.emoji || o.note);
        if (clean.some((o) => !o.label)) throw new Error("Give every entry a label, or remove it.");
        await store.setObsessions(clean);
        return "Saved";
      });
    }
  );
}

// Owner reminder: babies outgrow sizes fast, and "Fits Now" + sold-out checks rely on these.
const SIZE_STALE_MS = 60 * 86400000;
const sizeStale = (b) => hasSize(b) && !!b.sizeAt && Date.now() - b.sizeAt > SIZE_STALE_MS;
function sizeNudge(bs) {
  const stale = bs.filter(sizeStale);
  if (!stale.length) return "";
  const names = stale.map((b) => esc(b.name));
  const list_ = names.length > 2 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names.join(" and ");
  return `<div class="stock-bar alert size-nudge"><span><b>Still the right size?</b> ${list_} ${stale.length === 1 ? "hasn't" : "haven't"} changed in over two months. Tap Edit to update, or</span><button class="link" data-act="confirm-sizes" ${dis("sizes")}>${busy.has("sizes") ? "Saving…" : "All Still Right"}</button></div>`;
}

// Saved colors win; until the first save, the starter palette from config.js shows.
const herColors = () => (Array.isArray(S.data?.colors) ? S.data.colors : CONFIG.palette);
const MAX_COLORS = 24;

function colorsSheet() {
  let rows = herColors().map((c) => ({ name: c.name, hex: c.hex }));
  const rowHtml = (c, i) => `
    <div class="color-row" data-i="${i}">
      <input type="color" class="color-pick" value="${esc(c.hex)}" aria-label="Color for ${esc(c.name || "new color")}" />
      <input class="in" maxlength="30" value="${esc(c.name)}" placeholder="Color name" aria-label="Color name" />
      <button class="icon-btn" data-m="up" aria-label="Move up" ${i === 0 ? "disabled" : ""}>↑</button>
      <button class="icon-btn" data-m="down" aria-label="Move down" ${i === rows.length - 1 ? "disabled" : ""}>↓</button>
      <button class="icon-btn danger" data-m="remove" aria-label="Remove ${esc(c.name)}">×</button>
    </div>`;
  openSheet(
    `<h2>Her Colors</h2>
     <p class="muted">Shown on the Sizes page so gifters know what she wears. Tap a circle to pick the shade.</p>
     <div class="color-list"></div>
     <button class="btn ghost small" data-m="add">+ Add color</button>
     <div class="err sheet-err" hidden></div>
     <div class="sheet-actions"><span class="spacer"></span>
       <button class="btn ghost" data-act="cancel">Cancel</button>
       <button class="btn" data-act="save">Save</button></div>`,
    (el) => {
      const listEl = el.querySelector(".color-list"), addBtn = el.querySelector('[data-m="add"]');
      const draw = () => {
        listEl.innerHTML = rows.length ? rows.map(rowHtml).join("") : `<p class="muted">No colors. Tap Add color.</p>`;
        addBtn.disabled = rows.length >= MAX_COLORS;
      };
      draw();
      listEl.addEventListener("input", (ev) => {
        const i = Number(ev.target.closest(".color-row")?.dataset.i);
        if (Number.isNaN(i)) return;
        if (ev.target.type === "color") rows[i].hex = ev.target.value;
        else rows[i].name = ev.target.value;
      });
      listEl.addEventListener("click", (ev) => {
        const b = ev.target.closest("[data-m]"); if (!b) return;
        const i = Number(b.closest(".color-row").dataset.i);
        if (b.dataset.m === "remove") rows.splice(i, 1);
        if (b.dataset.m === "up" && i > 0) [rows[i - 1], rows[i]] = [rows[i], rows[i - 1]];
        if (b.dataset.m === "down" && i < rows.length - 1) [rows[i + 1], rows[i]] = [rows[i], rows[i + 1]];
        draw();
      });
      addBtn.addEventListener("click", () => {
        rows.push({ name: "", hex: "#D4AEAA" }); draw();
        listEl.querySelector(".color-row:last-child .in")?.focus();
      });
      el.querySelector('[data-act="cancel"]').addEventListener("click", () => closeSheet());
      wireSave(el, async () => {
        const clean = rows.map((c) => ({ name: c.name.trim(), hex: c.hex.toUpperCase() })).filter((c) => c.name || c.hex !== "#D4AEAA");
        if (clean.some((c) => !c.name)) throw new Error("Give every color a name, or remove it.");
        const seen = new Set();
        for (const c of clean) { const k = c.name.toLowerCase(); if (seen.has(k)) throw new Error(`"${c.name}" is in the list twice.`); seen.add(k); }
        await store.setColors(clean);
        return "Colors saved";
      });
    }
  );
}

// ── sold-out checks (owner) ──────────────────────────────────────────
// The server reads each wishlist link (10 per call, 8 calls a minute at most) and saves
// "in" / "out" on the item. Runs by itself when the owner visits and the last check is
// over 3 days old, or from "Check now".
const STOCK_EVERY = 3 * 86400000, LOOKUP_CHUNK = 10;
let stockProgress = "", autoStockDone = false;
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
async function inChunks(ids, fn, label) {
  let found = 0;
  for (let i = 0; i < ids.length; i += LOOKUP_CHUNK) {
    label(`${Math.min(i + LOOKUP_CHUNK, ids.length)} of ${ids.length}…`);
    const part = ids.slice(i, i + LOOKUP_CHUNK);
    for (let tries = 0; ; tries++) {
      try { found += (await fn(part)).found || 0; break; }
      catch (e) { if (e.status === 429 && tries < 3) { await sleepMs(10000); continue; } throw e; }
    }
  }
  return found;
}
function maybeAutoStock() {
  if (autoStockDone || !owner() || S.status !== "ok" || !S.data || isDemo) return;
  autoStockDone = true;
  const due = list(S.data.items).some((i) => i.url && (!i.stockAt || Date.now() - i.stockAt > STOCK_EVERY));
  if (due) runStockCheck({ quiet: true });
}
async function runStockCheck({ quiet }) {
  if (busy.has("stock")) return;
  const ids = list(S.data.items).filter((i) => i.url && !isClaimed(i.id)).map((i) => i.id);
  if (!ids.length) { if (!quiet) toast("No wishlist links to check"); return; }
  busy.add("stock"); render();
  try {
    const out = await inChunks(ids, (part) => store.checkStock(part), (p) => { stockProgress = `Checking ${p}`; render(); });
    if (!quiet || out) toast(out ? `${out} wishlist ${out === 1 ? "item looks" : "items look"} sold out` : "Everything's still in stock");
  } catch (e) { if (!quiet) toast(e?.message || "Couldn't check right now."); }
  finally { busy.delete("stock"); stockProgress = ""; render(); }
}

// ── find photos (owner) ─────────────────────────────────────────────
// Searches each brand's own store, then the web (on the server), shows up to 3 photos,
// and saves only the one she taps, with its product link. Manual photo entry still works.
const photoTargets = () => [
  ...list(S.data?.prints).filter((p) => !safeUrl(p.image)).map((p) => ({ kind: "prints", rec: p, name: p.printName || "Untitled print" })),
  ...list(S.data?.toys).filter((t) => !safeUrl(t.image)).map((t) => ({ kind: "toys", rec: t, name: t.name || "Untitled" })),
];
function photoButton() {
  const n = photoTargets().length;
  return n ? `<button class="link" data-act="find-photos">Find Photos (${n})</button>` : "";
}
// One search's result → HTML for the choices (shared by the picker and the edit form).
function photoChoicesHtml(r) {
  if (r.state === "searching") return `<p class="muted pf-msg">Searching…</p>`;
  if (r.state === "error") return `<p class="pf-msg err-text">${esc(r.msg)} <button class="link" data-m="search">Try again</button></p>`;
  if (r.state !== "done") return "";
  if (!r.choices.length) {
    const why = r.webConfigured === false ? "No match in the brand's store, and web search isn't set up yet." : "No photos found.";
    return `<p class="muted pf-msg">${why}${r.noManual ? "" : ` <button class="link" data-m="manual">Add one yourself</button>`}</p>`;
  }
  return `<div class="pf-choices" role="group" aria-label="Pick a photo">${r.choices.map((c, k) => `
    <button type="button" class="pf-choice" data-m="pick" data-k="${k}" aria-label="Use this photo${c.title ? `: ${esc(c.title)}` : ""}">
      <img src="${esc(c.image)}" alt="" referrerpolicy="no-referrer" loading="lazy" onerror="this.closest('.pf-choice').hidden=true">
      <span>${esc(c.title || hostOf(c.url))}</span><small>${c.source === "store" ? "Brand's store" : hostOf(c.url)}</small>
    </button>`).join("")}</div>`;
}
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };
async function searchInto(r, kind, id, redraw) {
  r.state = "searching"; redraw();
  try {
    const out = await store.searchPhotos(kind, id);
    Object.assign(r, { state: "done", choices: out.choices || [], webConfigured: out.webConfigured });
  } catch (e) {
    Object.assign(r, { state: "error", msg: e?.retryAfter ? `Busy, try again in ${Math.ceil(e.retryAfter)} seconds.` : e?.message || "Couldn't search right now." });
  }
  redraw();
}
function photoPickerSheet(only = null) {
  const targets = only || photoTargets();
  const res = {}; // id → { state, choices, msg }
  const rowHtml = (t) => {
    const r = res[t.rec.id] || {};
    return `<div class="pf-row" data-id="${t.rec.id}" data-kind="${t.kind}">
      <div class="pf-head"><div><b>${esc(t.name)}</b>${t.rec.brand ? `<span class="muted"> · ${esc(t.rec.brand)}</span>` : ""}</div>
        ${r.state === "searching" ? "" : `<button class="link" data-m="search">${r.state === "done" ? "Search again" : "Search"}</button>`}</div>
      ${photoChoicesHtml(r)}
    </div>`;
  };
  openSheet(
    `<h2>Find Photos</h2>
     <p class="muted">Searches each brand's own store first, then the web. Nothing is saved until you tap a photo.</p>
     ${only ? "" : `<button class="btn ghost small" data-m="next5">Search the next 5</button>`}
     <div class="pf-list"></div>
     <div class="sheet-actions"><span class="spacer"></span><button class="btn ghost" data-act="cancel">Done</button></div>`,
    (el) => {
      const listEl = el.querySelector(".pf-list");
      let left = [...targets];
      const next5 = el.querySelector('[data-m="next5"]');
      const draw = () => { listEl.innerHTML = left.length ? left.map(rowHtml).join("") : `<p class="muted">Every print and toy has a photo now.</p>`; if (next5) next5.hidden = !left.some((t) => !res[t.rec.id]); };
      const drawRow = (t) => { const n = listEl.querySelector(`.pf-row[data-id="${t.rec.id}"]`); if (n) n.outerHTML = rowHtml(t); };
      const find = (id) => left.find((t) => t.rec.id === id);
      draw();
      if (only) for (const t of only) { res[t.rec.id] = { noManual: t.kind === "gifted" }; searchInto(res[t.rec.id], t.kind, t.rec.id, () => drawRow(t)); }
      next5?.addEventListener("click", async (ev) => {
        const btn = ev.currentTarget; btn.disabled = true;
        // One at a time: the server allows a few searches a minute.
        for (const t of left.filter((x) => !res[x.rec.id]).slice(0, 5)) { res[t.rec.id] = {}; await searchInto(res[t.rec.id], t.kind, t.rec.id, () => drawRow(t)); }
        btn.disabled = false; draw();
      });
      listEl.addEventListener("click", async (ev) => {
        const b = ev.target.closest("[data-m]"); if (!b) return;
        const row = b.closest(".pf-row"), t = find(row?.dataset.id); if (!t) return;
        if (b.dataset.m === "search") { res[t.rec.id] = { noManual: t.kind === "gifted" }; return searchInto(res[t.rec.id], t.kind, t.rec.id, () => drawRow(t)); }
        if (b.dataset.m === "manual") {
          if (t.kind === "gifted") return;
          closeSheet(false);
          return itemSheet(t.kind === "prints" ? { dest: "closet", cat: "clothes", existing: t.rec } : { dest: "closet", cat: hasCat(t.rec), existing: t.rec });
        }
        if (b.dataset.m === "pick") {
          const c = res[t.rec.id].choices[Number(b.dataset.k)];
          row.querySelectorAll(".pf-choice").forEach((x) => (x.disabled = true));
          try {
            await store.setPhoto(t.kind, t.rec.id, c.image, c.url);
            if (only) { closeSheet(); toast("Photo saved ✓"); return; } // one entry: back to the page, where the new photo shows
            left = left.filter((x) => x !== t); draw(); toast("Photo saved ✓");
          } catch (e) { res[t.rec.id] = { state: "error", msg: e?.message || "Couldn't save that photo." }; drawRow(t); }
        }
      });
      el.querySelector('[data-act="cancel"]').addEventListener("click", () => closeSheet());
    }
  );
}

// ── shopping ahead (occasion sizing) ─────────────────────────────────
const PRESETS = { christmas: "Christmas", birthday: "Birthday", summer: "Next summer", fall: "Next fall" };
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
function nextDate(month, day) {
  const now = new Date(), d = new Date(now.getFullYear(), month - 1, day);
  if (d < new Date(now.getFullYear(), now.getMonth(), now.getDate())) d.setFullYear(d.getFullYear() + 1);
  return iso(d);
}
function presetPlan(key) {
  const date = key === "christmas" ? nextDate(12, 25) : key === "summer" ? nextDate(6, 1) : key === "fall" ? nextDate(9, 1) : "";
  return { id: newId(), name: PRESETS[key], date, note: "", rows: [], isNew: true };
}
const planDate = (p) => (p.date ? new Date(p.date + "T12:00:00") : null);
function whenText(p) {
  const d = planDate(p);
  if (!d) return "";
  const days = Math.round((d - new Date()) / 86400000);
  const label = d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(d.getFullYear() !== new Date().getFullYear() && { year: "numeric" }) });
  const rel = days < 0 ? "passed" : days === 0 ? "today" : days < 14 ? `in ${days} days` : days < 70 ? `in ${Math.round(days / 7)} weeks` : `in ${Math.round(days / 30)} months`;
  return `${label} · ${rel}`;
}
// Upcoming first (by date), then undated, then past.
function sortedPlans() {
  const t = Date.now() - 86400000;
  const rank = (p) => { const d = planDate(p); return !d ? 1 : d.getTime() >= t ? 0 : 2; };
  return [...(S.data?.plans || [])].sort((a, b) => rank(a) - rank(b) || (planDate(a)?.getTime() || 0) - (planDate(b)?.getTime() || 0));
}
function planPills(plan) {
  // Older occasions may list the same style per brand; show each style + size once.
  const seen = new Set();
  const rows = (plan.rows || []).filter((r) => { const k = `${r.skip}|${(r.style || "").toLowerCase()}|${r.size}`; if (seen.has(k)) return false; seen.add(k); return true; });
  if (!rows.length) return `<p class="muted">${owner() ? "No sizes yet. Tap Edit to add some." : "Sizes coming soon."}</p>`;
  const want = rows.filter((r) => !r.skip), skip = rows.filter((r) => r.skip);
  return `<div class="plan-pills">${want.map((r) => `<span class="ppill">${r.style ? `<b>${esc(r.style)}</b>` : "Anything"}${r.size ? ` · ${esc(r.size)}` : ""}</span>`).join("")}${skip.map((r) => `<span class="ppill skip">No more ${esc(r.style)}</span>`).join("")}</div>`;
}
function planCard(plan, { compact = false } = {}) {
  return `<div class="plan-card">
    <div class="plan-head"><div><h3>${esc(plan.name)}</h3>${plan.date ? `<span class="muted">${esc(whenText(plan))}</span>` : ""}</div>
      ${owner() && !compact ? `<button class="link" data-act="edit-plan" data-id="${plan.id}">Edit</button>` : ""}</div>
    ${plan.note ? `<p class="plan-note">${esc(plan.note)}</p>` : ""}
    ${planPills(plan)}
  </div>`;
}
function plansSection() {
  const plans = sortedPlans();
  if (!plans.length) {
    return owner()
      ? `<section class="plans"><div class="section-title"><h2>Shopping Ahead</h2></div>
         <p class="muted">Gifts for later need bigger sizes. Add an occasion and list the size to buy for each style.</p>
         <div class="filters">${Object.entries(PRESETS).map(([k, v]) => `<button class="filter" data-act="add-plan" data-preset="${k}">+ ${v}</button>`).join("")}</div></section>`
      : "";
  }
  const sel = plans.find((p) => p.id === filter.plan) || plans[0];
  return `<section class="plans">
    <div class="section-title"><h2>Shopping Ahead</h2>${owner() ? `<button class="link" data-act="add-plan">+ Occasion</button>` : ""}</div>
    ${plans.length > 1 ? `<div class="filters" role="group" aria-label="Occasion">${plans.map((p) => `<button class="filter" data-act="pick-plan" data-id="${p.id}" aria-pressed="${p.id === sel.id}">${esc(p.name)}</button>`).join("")}</div>` : ""}
    ${planCard(sel)}
  </section>`;
}
function planSheet(existing) {
  const plan = existing ? structuredClone(existing) : presetPlan("christmas");
  if (!existing) { plan.name = ""; plan.date = ""; }
  const isNew = !existing || existing.isNew;
  let rows = (plan.rows || []).map((r) => ({ ...r }));
  const styles = typesFor("clothes");
  const rowHtml = (r, i) => `
    <div class="plan-row${r.skip ? " is-skip" : ""}" data-i="${i}">
      <select class="in" data-f="style" aria-label="Style"><option value="">Any style</option>${[...new Set([...(r.style ? [r.style] : []), ...styles])].map((s) => `<option ${s === r.style ? "selected" : ""}>${esc(s)}</option>`).join("")}</select>
      ${sizeSelect(`data-f="size" aria-label="Size" data-kind="${isShoeType(r.style) ? "shoes" : "clothes"}" ${r.skip ? "disabled" : ""}`, r.size, { blank: "Size", kind: isShoeType(r.style) ? "shoes" : "clothes" })}
      <label class="skip-toggle"><input type="checkbox" data-f="skip" ${r.skip ? "checked" : ""}> Won't need</label>
      <button class="icon-btn danger" data-m="remove" aria-label="Remove line">×</button>
    </div>`;
  openSheet(
    `<h2>${isNew ? "Add Occasion" : "Edit Occasion"}</h2>
     <label class="f" for="pl-name">Occasion</label>
     <input class="in" id="pl-name" maxlength="30" list="dl-plan-names" value="${esc(plan.name)}" placeholder="Christmas" />
     <datalist id="dl-plan-names">${Object.values(PRESETS).map((v) => `<option value="${v}">`).join("")}</datalist>
     <label class="f" for="pl-date">Date (optional)</label>
     <input class="in" id="pl-date" type="date" value="${esc(plan.date)}" />
     <label class="f" for="pl-note">Note for gifters (optional)</label>
     <input class="in" id="pl-note" maxlength="160" value="${esc(plan.note)}" placeholder="She'll be walking by then, soft shoes welcome!" />
     <div class="label-row"><label class="f">Size for each style</label></div>
     <p class="muted small">Tick <b>Won't need</b> for styles she'll have outgrown, like zippys.</p>
     <div class="plan-rows"></div>
     <button class="btn ghost small" data-m="add">+ Add line</button>
     <div class="err sheet-err" hidden></div>
     <div class="sheet-actions">
       ${isNew ? "" : `<button class="link danger" data-m="delete-plan">Delete</button>`}
       <span class="spacer"></span>
       <button class="btn ghost" data-act="cancel">Cancel</button>
       <button class="btn" data-act="save">Save</button></div>`,
    (el) => {
      const wrap = el.querySelector(".plan-rows");
      const draw = () => { wrap.innerHTML = rows.map(rowHtml).join("") || `<p class="muted">No lines yet.</p>`; };
      draw();
      wrap.addEventListener("input", (ev) => {
        const rowEl = ev.target.closest(".plan-row"); if (!rowEl) return;
        const r = rows[Number(rowEl.dataset.i)], f = ev.target.dataset.f;
        if (f === "skip") { r.skip = ev.target.checked; if (r.skip) r.size = ""; draw(); }
        else if (f) r[f] = ev.target.value;
      });
      wrap.addEventListener("change", (ev) => {
        const f = ev.target.dataset.f;
        if (f !== "style" && f !== "size") return;
        const rowEl = ev.target.closest(".plan-row"), r = rows[Number(rowEl.dataset.i)];
        r[f] = ev.target.value;
        if (f === "style") { const sel = rowEl.querySelector('[data-f="size"]'); setSizeKind(sel, isShoeType(r.style) ? "shoes" : "clothes", "Size"); r.size = sel.value; }
      });
      wrap.addEventListener("click", (ev) => {
        if (ev.target.closest('[data-m="remove"]')) { rows.splice(Number(ev.target.closest(".plan-row").dataset.i), 1); draw(); }
      });
      el.querySelector('[data-m="add"]').addEventListener("click", () => {
        rows.push({ style: "", size: "", skip: false }); draw();
        wrap.querySelector(".plan-row:last-child select")?.focus();
      });
      el.querySelector('[data-act="cancel"]').addEventListener("click", () => closeSheet());
      el.querySelector('[data-m="delete-plan"]')?.addEventListener("click", async () => {
        const ok = await confirmModal({ title: `Delete ${plan.name || "this occasion"}?`, message: "Its sizes will be removed for everyone.", confirmLabel: "Delete" });
        if (!ok) return;
        try { await store.deletePlan(plan.id); closeSheet(); toast("Deleted"); }
        catch (e) { const er = el.querySelector(".sheet-err"); er.textContent = e.message; er.hidden = false; }
      });
      wireSave(el, async () => {
        const name = el.querySelector("#pl-name").value.trim();
        if (!name) throw new Error("Give the occasion a name.");
        const clean = rows.map((r) => ({ style: r.style || "", size: r.skip ? "" : (r.size || "").trim(), skip: !!r.skip }))
          .filter((r) => r.style || r.size);
        for (const r of clean) if (r.skip && !r.style) throw new Error("Pick which style she won't need.");
        await store.setPlan({ id: plan.id, name, date: el.querySelector("#pl-date").value || "", note: el.querySelector("#pl-note").value.trim(), rows: clean });
        filter.plan = plan.id;
        return "Saved";
      });
    }
  );
}

// ── bulk edit (owner) ───────────────────────────────────────────────
const bulkKind = () => (filter.closet === "clothes" ? "prints" : "toys");
function bulkBar() {
  const kind = bulkKind();
  const pool = kind === "prints" ? S.data.prints || {} : S.data.toys || {};
  const n = [...picked].filter((x) => pool[x]).length;
  const d = (op) => (!n || busy.has("bulk") ? "disabled" : "") + ` data-op="${op}"`;
  return `<div class="bulk-bar" role="toolbar" aria-label="Selected items">
    <span class="bulk-count">${n} selected</span>
    ${kind === "prints" ? `<button class="btn small soft" data-act="bulk" ${d("favorite")}>★ Favorite</button>
    <button class="btn small ghost" data-act="bulk" ${d("unfavorite")}>Unfavorite</button>
    <button class="btn small ghost" data-act="bulk" ${d("outgrown")}>Outgrown</button>` : ""}
    <button class="btn small danger-btn" data-act="bulk" ${d("delete")}>Delete</button>
  </div>`;
}
async function runBulk(op) {
  const kind = bulkKind();
  const pool = kind === "prints" ? S.data.prints || {} : S.data.toys || {};
  const ids = [...picked].filter((x) => pool[x]);
  if (!ids.length) return;
  if (op === "delete") {
    const what = kind === "prints" ? (ids.length === 1 ? "print" : "prints") : (ids.length === 1 ? "item" : "items");
    const ok = await confirmModal({ title: `Delete ${ids.length} ${what}?`, message: "They'll be removed from her closet for everyone. You can undo this for a week.", confirmLabel: "Delete" });
    if (!ok) return;
  }
  const done = { delete: "Deleted", favorite: "Marked as favorites", unfavorite: "Removed from favorites", outgrown: "Marked outgrown" }[op];
  const okRun = await act("bulk", async () => {
    for (let i = 0; i < ids.length; i += 200) await store.bulkCloset(kind, ids.slice(i, i + 200), op);
  }, `${done}: ${ids.length}`);
  if (okRun) {
    picked.clear(); if (op === "delete") selectMode = false; render();
    if (op === "delete") toast(`Deleted ${ids.length}`, { action: { label: "Undo", run: () => act("undo", () => store.undoBulkDelete(), "Restored") } });
  }
}

// ── enlarge a closet photo ───────────────────────────────────────────
function openLightbox(kind, id) {
  const rec = kind === "edit-toy" ? S.data.toys?.[id] : S.data.prints?.[id];
  if (!rec?.image) return;
  const title = rec.printName || rec.name || "Photo";
  const sub = [rec.brand, ...(rec.types || []), rec.type].filter(Boolean).join(" · ");
  document.querySelector(".lightbox")?.remove();
  const box = document.createElement("div");
  box.className = "lightbox";
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-label", title);
  box.innerHTML = `
    <button class="lb-close" aria-label="Close">×</button>
    <figure>${img(rec.image, "lb-img", title)}
      <figcaption><b>${esc(title)}</b>${sub ? `<span>${esc(sub)}</span>` : ""}${rec.outgrown ? `<span>Outgrown, welcome again in a bigger size</span>` : ""}
        ${owner() ? `<button class="link" data-lb="edit">Edit</button>` : ""}</figcaption>
    </figure>`;
  const close = () => { box.remove(); document.body.style.overflow = ""; document.removeEventListener("keydown", onKey); opener?.focus?.(); };
  const onKey = (ev) => { if (ev.key === "Escape") close(); };
  const opener = document.activeElement;
  box.addEventListener("click", (ev) => {
    if (ev.target.closest('[data-lb="edit"]')) { close(); return itemSheet({ dest: "closet", cat: kind === "edit-toy" ? hasCat(rec) : "clothes", existing: rec }); }
    if (ev.target === box || ev.target.closest(".lb-close")) close();
  });
  document.addEventListener("keydown", onKey);
  document.body.appendChild(box);
  document.body.style.overflow = "hidden";
  box.querySelector(".lb-close").focus();
}

// ── family wishlist (Lys, Michael, Penny…) ──────────────────────────
const people = () => {
  const named = CONFIG.family || [];
  const extra = [...new Set(list(S.data?.family).map((i) => i.person))].filter((p) => !named.includes(p));
  return [...named, ...extra];
};
const openPeople = new Set();
function familyView() {
  const all = list(S.data.family);
  return `
    <div class="back-row"><button class="link" data-act="go-tab" data-to="wishlist">← ${esc(CONFIG.babyName)}'s Wishlist</button></div>
    <div class="section-title"><h2>The Family Wishlist</h2><span class="muted">${all.filter((i) => !isClaimed(i.id)).length} still open</span></div>
    <div class="note">Gifts for ${esc(people().join(", ").replace(/, ([^,]*)$/, " and $1"))}. Tap <b>I'll get this</b> so nobody doubles up. It's anonymous.</div>
    <div class="search">
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>
      <input type="search" id="family-search" class="in" value="${esc(familyQuery)}" placeholder="Search the family wishlist" aria-label="Search the family wishlist" autocomplete="off" enterkeyhint="search" />
    </div>
    ${filterChips("person", [["all", "Everyone", all.length], ...people().map((p) => [p, p, all.filter((i) => i.person === p).length])])}
    <div id="family-results">${familyResults()}</div>`;
}
function familyResults() {
  const q = familyQuery.trim();
  const all = list(S.data.family)
    .filter((i) => filter.person === "all" || i.person === filter.person)
    .filter((i) => !q || matches(q, i.title, i.brand, i.person, i.sizes || [], i.notes, i.category === "clothes" ? "clothes" : ""));
  const who = people().filter((p) => filter.person === "all" || p === filter.person);
  const sections = who.map((p) => {
    const mine = all.filter((i) => i.person === p)
      .sort((a, b) => isClaimed(a.id) - isClaimed(b.id) || (a.priority === "most" ? 0 : 1) - (b.priority === "most" ? 0 : 1) || (a.createdAt || 0) - (b.createdAt || 0));
    if (q && !mine.length) return "";
    const open = q || who.length === 1 || openPeople.has(p) || !openPeople.size;
    return `<details class="brand-fold person-fold" data-person="${esc(p)}" ${open ? "open" : ""}>
      <summary class="brand-head"><h2>${esc(p)}</h2><span class="brand-meta">${mine.length} ${mine.length === 1 ? "Item" : "Items"}</span><span class="chev" aria-hidden="true"></span></summary>
      <div class="fam-list">${mine.length ? mine.map(familyCard).join("") : `<p class="muted">Nothing on ${esc(p)}'s list yet.</p>`}</div>
    </details>`;
  }).join("");
  return sections || `<div class="empty">Nothing matches “${esc(q)}”.</div>`;
}
function familyCard(i) {
  const claimed = isClaimed(i.id), mine = S.mine.has(i.id);
  const link = safeUrl(i.url) && !i.url.startsWith("data:") ? i.url : "";
  const k = (a) => `${a}:${i.id}`;
  const chips = [
    ...(i.category === "clothes" ? (i.sizes || []).map((z) => `<span class="chip">Size ${esc(z)}</span>`) : []),
    i.price && `<span class="chip tan">${esc(i.price)}</span>`,
  ].filter(Boolean);
  let actions;
  if (owner()) {
    actions = `${claimed ? `<span class="status taken">${giverOf(i.id) ? `Claimed by ${esc(giverOf(i.id))}` : "Claimed"}</span><button class="link" data-act="reset" data-id="${i.id}" ${dis(k("reset"))}>${armedLabel(k("reset"), "Reset", "Tap again to reset")}</button>` : `<span class="status taken">Open</span>`}
      <span class="spacer"></span><button class="link" data-act="edit-family" data-id="${i.id}">Edit</button>
      <button class="btn small soft" data-act="family-got" data-id="${i.id}" ${dis(k("fam-got"))}>${armedLabel(k("fam-got"), "Got it", "Tap again to remove")}</button>`;
  } else if (mine) {
    actions = `<span class="status">✓ You're getting this</span><span class="spacer"></span><button class="btn small ghost" data-act="unclaim" data-id="${i.id}" ${dis(k("claim"))}>${busy.has(k("claim")) ? "Undoing…" : "Undo"}</button>`;
  } else if (claimed) {
    actions = `<span class="status taken">Someone's got this one</span>`;
  } else {
    actions = `<span class="spacer"></span><button class="btn small" data-act="claim" data-id="${i.id}" ${dis(k("claim"))}>${busy.has(k("claim")) ? "Saving…" : "I'll get this"}</button>`;
  }
  const pic = img(i.image, "thumb", i.title);
  return `
    <article class="card ${claimed ? "claimed" : ""}" id="item-${i.id}">
      ${i.priority === "most" && !claimed ? `<span class="ribbon">Most Wanted</span>` : ""}
      ${link ? `<a href="${esc(link)}" target="_blank" rel="noopener noreferrer">${pic}</a>` : pic}
      <div class="card-body">
        <h3>${link ? `<a class="title-link" href="${esc(link)}" target="_blank" rel="noopener noreferrer">${esc(i.title)}</a>` : esc(i.title)}</h3>
        ${i.brand ? `<div class="meta">${esc(i.brand)}</div>` : ""}
        ${chips.length ? `<div class="chips">${chips.join("")}</div>` : ""}
        ${i.notes ? `<div class="meta" style="margin-top:6px">${esc(i.notes)}</div>` : ""}
        <div class="card-links">
          ${link ? `<a class="link" href="${esc(link)}" target="_blank" rel="noopener noreferrer">View item ↗</a>` : ""}
          <button class="link quiet" data-act="share-item" data-id="${i.id}">Share</button>
        </div>
      </div>
      <div class="actions">${actions}</div>
    </article>`;
}
function familySheet(existing = null) {
  const e = existing || {};
  let person = e.person || (filter.person !== "all" ? filter.person : people()[0] || "");
  let category = e.category || "clothes";
  let sizes = [...(e.sizes || [])];
  let offered = [];
  const id = e.id || newId();
  openSheet(
    `<h2>${existing ? "Edit Family Wish" : "Add a Family Wish"}</h2>
     <label class="f">For</label>
     <div class="seg" data-g="person">${people().map((p) => `<button type="button" data-v="${esc(p)}" aria-pressed="${p === person}">${esc(p)}</button>`).join("")}</div>
     <div class="seg" data-g="category"><button type="button" data-v="clothes" aria-pressed="${category === "clothes"}">Clothes</button><button type="button" data-v="other" aria-pressed="${category === "other"}">Other</button></div>
     <label class="f" for="fm-url">Product link</label>
     <div class="import"><input class="in" id="fm-url" maxlength="600" value="${esc(e.url || "")}" placeholder="Paste a link to the product" inputmode="url" /><button class="btn small" data-m="fill">Fill in</button></div>
     <div class="err" id="fm-import-err" hidden></div>
     <label class="f" for="fm-title">Name</label><input class="in" id="fm-title" maxlength="120" value="${esc(e.title || "")}" placeholder="Linen button-down" />
     <label class="f" for="fm-brand">Brand</label><input class="in" id="fm-brand" maxlength="60" value="${esc(e.brand || "")}" />
     <div data-sizes>
       <div class="label-row"><label class="f">Sizes</label></div>
       <div class="type-picker" id="fm-sizes"></div>
       <div class="add-row" style="margin-top:8px"><input class="in" id="fm-size-new" maxlength="20" placeholder="Add a size, like M or 32x30" /><button class="btn small ghost" data-m="add-size">Add</button></div>
     </div>
     <label class="f" for="fm-price">Price</label><input class="in" id="fm-price" maxlength="20" value="${esc(e.price || "")}" placeholder="$48" />
     <label class="f" for="fm-priority">Priority</label>
     <select class="in" id="fm-priority"><option value="nice" ${e.priority !== "most" ? "selected" : ""}>Nice to have</option><option value="most" ${e.priority === "most" ? "selected" : ""}>Most wanted</option></select>
     <label class="f" for="fm-notes">Note for gifters (optional)</label><input class="in" id="fm-notes" maxlength="200" value="${esc(e.notes || "")}" />
     <label class="f" for="fm-image">Image address</label><input class="in" id="fm-image" maxlength="600" value="${esc(e.image || "")}" placeholder="https://…" />
     <div class="err sheet-err" hidden></div>
     <div class="sheet-actions">
       ${existing ? `<button class="link danger" data-act="delete">Delete</button>` : ""}
       <span class="spacer"></span>
       <button class="btn ghost" data-act="cancel">Cancel</button>
       <button class="btn" data-act="save">Save</button>
     </div>`,
    (el) => {
      const $ = (sel) => el.querySelector(sel);
      const drawSizes = () => {
        const all = [...new Set([...sizes, ...offered])];
        $("#fm-sizes").innerHTML = all.length
          ? all.map((z) => `<button type="button" class="type-opt" data-size="${esc(z)}" aria-pressed="${sizes.includes(z)}">${esc(z)}</button>`).join("")
          : `<span class="muted">Fill in from a link to pick from the store's sizes, or add one below.</span>`;
        $("[data-sizes]").hidden = category !== "clothes";
      };
      drawSizes();
      el.querySelectorAll(".seg[data-g]").forEach((g) => g.addEventListener("click", (ev) => {
        const b = ev.target.closest("[data-v]"); if (!b) return;
        g.querySelectorAll("[data-v]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
        if (g.dataset.g === "person") person = b.dataset.v; else { category = b.dataset.v; drawSizes(); }
      }));
      $("#fm-sizes").addEventListener("click", (ev) => {
        const b = ev.target.closest("[data-size]"); if (!b) return;
        const z = b.dataset.size;
        sizes = sizes.includes(z) ? sizes.filter((x) => x !== z) : [...sizes, z].slice(0, 8);
        drawSizes();
      });
      const addSize = () => { const v = $("#fm-size-new").value.trim(); if (v && !sizes.includes(v)) sizes = [...sizes, v].slice(0, 8); $("#fm-size-new").value = ""; drawSizes(); };
      $('[data-m="add-size"]').addEventListener("click", addSize);
      $("#fm-size-new").addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); addSize(); } });
      const fill = $('[data-m="fill"]');
      fill.addEventListener("click", async () => {
        if (fill.disabled) return;
        const errEl = $("#fm-import-err"); errEl.hidden = true;
        const url = $("#fm-url").value.trim();
        if (!/^https?:\/\//i.test(url)) { errEl.textContent = "Paste a full link starting with https://"; errEl.hidden = false; return; }
        fill.disabled = true; fill.textContent = "Reading…";
        try {
          const r = await store.importLink(url);
          const put = (sel, v) => { if (v && !$(sel).value) $(sel).value = v; };
          put("#fm-title", r.title); put("#fm-brand", r.brand); put("#fm-price", r.price);
          if (r.image) $("#fm-image").value = r.image;
          offered = (r.sizes || []).slice(0, 30);
          if (offered.length && category !== "clothes") { category = "clothes"; el.querySelectorAll('.seg[data-g="category"] [data-v]').forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.v === "clothes"))); }
          drawSizes();
          if (!r.title && !r.image) throw new Error("That store didn't share any details. Fill them in below.");
          if (r.fromArchive) toast("That page is gone, so this came from a saved copy");
        } catch (err) { errEl.textContent = err.message; errEl.hidden = false; }
        finally { fill.disabled = false; fill.textContent = "Fill in"; }
      });
      $('[data-act="cancel"]').addEventListener("click", () => closeSheet());
      wireDelete(el, () => store.deleteFamilyItem(id));
      wireSave(el, async () => {
        const title = $("#fm-title").value.trim();
        if (!person) throw new Error("Choose who it's for.");
        if (!title) throw new Error("Give it a name.");
        await store.upsertFamilyItem({
          id, person, category, title, brand: $("#fm-brand").value.trim(),
          sizes: category === "clothes" ? sizes : [], price: $("#fm-price").value.trim(),
          priority: $("#fm-priority").value, notes: $("#fm-notes").value.trim(),
          url: $("#fm-url").value.trim(), image: $("#fm-image").value.trim(),
        });
        filter.person = filter.person === "all" ? "all" : person;
        return "Saved";
      });
    }
  );
}

// ── get the latest version (for a stale home-screen app) ─────────────
// Clears this phone's saved copy of the list, refreshes the browser's cached site files,
// then reloads. Nothing on the server changes.
async function forceUpdate() {
  if (busy.has("update")) return;
  busy.add("update"); render();
  try { localStorage.removeItem(`closet:${CONFIG.wishlistId}`); } catch {}
  try { for (const r of (await navigator.serviceWorker?.getRegistrations?.()) || []) await r.unregister(); } catch {}
  try { if (window.caches) for (const k of await caches.keys()) await caches.delete(k); } catch {}
  const base = location.href.split(/[?#]/)[0];
  await Promise.all(["", "index.html", "app.js", "store.js", "config.js"].map((f) =>
    fetch(new URL(f, base), { cache: "reload" }).catch(() => {})));
  const q = new URLSearchParams(location.search);
  q.set("fresh", Date.now().toString(36));
  location.replace(`${base}?${q.toString().replace(/=(&|$)/g, "$1")}${location.hash}`);
}

// ── share ────────────────────────────────────────────────────────────
const SITE_URL = CONFIG.siteUrl || "https://alyssamanse.github.io/MerrittsCloset/";
const FAMILY_URL = `${SITE_URL}#family`;
async function copyOrShare({ title, text, url }) {
  if (navigator.share) {
    try { await navigator.share({ title, text, url }); return; } catch (e) { if (e?.name === "AbortError") return; }
  }
  try { await navigator.clipboard.writeText(url); toast("Link copied"); } catch { toast(url); }
}
function shareItem(id) {
  const it = S.data.items?.[id] || S.data.family?.[id];
  const title = it?.title || "A gift idea";
  return copyOrShare({ title, text: `${title}, from ${CONFIG.babyName}'s wishlist`, url: `${SITE_URL}#item-${id}` });
}
// A link like …/#item-abc123 opens the right page, unfolds its section and highlights the card.
function openDeepLink() {
  const m = /^#item-([A-Za-z0-9_-]{1,40})$/.exec(location.hash);
  if (!m || !S.data) return false;
  const id = m[1], it = S.data.items?.[id], fam = S.data.family?.[id];
  if (!it && !fam) { toast("That item isn't on the list anymore"); return false; }
  if (it) {
    tab = "wishlist"; filter.wishlist = "all"; wlBudget = "any";
    wlOpen[isClaimed(id) ? "claimed" : it.stock === "out" ? "soldout" : wlSort === "most" && it.priority === "most" ? "most" : catOf(it)] = true;
  } else {
    tab = "family"; filter.person = "all"; familyQuery = ""; openPeople.add(fam.person);
  }
  render();
  requestAnimationFrame(() => {
    const el = document.getElementById(`item-${id}`);
    if (!el) return;
    el.scrollIntoView({ block: "center" });
    el.classList.add("flash");
    setTimeout(() => el.classList.remove("flash"), 2600);
  });
  return true;
}
function shareSheet() {
  openSheet(
    `<h2>Share ${esc(CONFIG.babyName)}'s Closet</h2>
     <p class="muted">Anyone with the link can see the list and claim gifts. They can't change anything else.</p>
     <div class="share-link"><input class="in" id="share-url" readonly value="${SITE_URL}" aria-label="Link" /><button class="btn small" data-m="copy">Copy</button></div>
     ${navigator.share ? `<button class="btn ghost" data-m="native">Share…</button>` : ""}
     ${owner() ? `<h3 class="favs-sub">Family Wishlist Link</h3>
     <p class="muted">For anyone who asks what you, Michael or Penny would like. It isn't shown on the main page.</p>
     <div class="share-link"><input class="in" id="share-fam" readonly value="${FAMILY_URL}" aria-label="Family wishlist link" /><button class="btn small" data-m="copy-fam">Copy</button></div>` : ""}
     <div class="qr"><img src="qr.png" alt="QR code for ${esc(CONFIG.babyName)}'s Closet" width="220" height="220" /><a class="link" href="qr.png" download="merritts-closet-qr.png">Save QR code</a></div>
     <div class="sheet-actions"><span class="spacer"></span><button class="btn ghost" data-act="cancel">Done</button></div>`,
    (el) => {
      el.querySelector('[data-act="cancel"]').addEventListener("click", () => closeSheet());
      el.querySelector('[data-m="copy"]').addEventListener("click", async (ev) => {
        try { await navigator.clipboard.writeText(SITE_URL); ev.target.textContent = "Copied"; }
        catch { const i = el.querySelector("#share-url"); i.focus(); i.select(); }
      });
      el.querySelector('[data-m="copy-fam"]')?.addEventListener("click", async (ev) => {
        try { await navigator.clipboard.writeText(FAMILY_URL); ev.target.textContent = "Copied"; }
        catch { const i = el.querySelector("#share-fam"); i.focus(); i.select(); }
      });
      el.querySelector('[data-m="native"]')?.addEventListener("click", () => navigator.share({ title: CONFIG.title || `${CONFIG.babyName}'s Closet`, text: HAS_CLOSET ? `${CONFIG.babyName}'s wishlist and closet` : `${CONFIG.babyName}'s wishlist`, url: SITE_URL }).catch(() => {}));
    }
  );
}

// ── sheets (add / edit) ──────────────────────────────────────────────
// ── style-type choices: shared controls + the Manage window ─────────
const typesFor = (cat) => S.data?.typeLists?.[cat] || DEFAULT_TYPES[cat];
const manageLink = (cat) => `<button type="button" class="link manage" data-manage="${cat}">Manage</button>`;
const typeOptions = (cat, current) => `<option value="">Choose…</option>` +
  [...new Set([...(current ? [current] : []), ...typesFor(cat)])].map((t) => `<option ${current === t ? "selected" : ""}>${esc(t)}</option>`).join("");
const typePills = (cat, selected) =>
  [...new Set([...selected, ...typesFor(cat)])].map((t) => `<button type="button" class="type-opt" aria-pressed="${selected.includes(t)}" data-type="${esc(t)}">${esc(t)}</button>`).join("");

// Pill toggling + "Manage" links inside a sheet (delegated, so redrawn pills keep working).
function wireTypeControls(el, limitMsg) {
  el.addEventListener("click", (ev) => {
    const pill = ev.target.closest(".type-opt");
    if (pill) {
      const on = pill.getAttribute("aria-pressed") !== "true";
      if (on && pill.parentElement.querySelectorAll('[aria-pressed="true"]').length >= 8) return toast(limitMsg);
      pill.setAttribute("aria-pressed", on);
      return;
    }
    const m = ev.target.closest("[data-manage]");
    if (m) manageTypesModal(m.dataset.manage, (renames) => refreshTypeControls(el, renames));
  });
}

// Redraw the form's choices after the lists change, keeping what was picked (following renames).
function refreshTypeControls(el, renames) {
  const follow = (v) => renames.get((v || "").toLowerCase()) ?? v;
  for (const [sel, cat] of [["#f-type", "clothes"], ["#f-toytype", "toy"], ["#f-othertype", "other"]]) {
    const s = el.querySelector(sel);
    if (!s) continue;
    const cur = follow(s.value);
    s.innerHTML = typeOptions(cat, cur);
    s.value = cur;
  }
  el.querySelectorAll(".type-picker[data-cat]").forEach((p) => {
    const picked = [...p.querySelectorAll('[aria-pressed="true"]')].map((b) => follow(b.dataset.type));
    p.innerHTML = typePills(p.dataset.cat, picked);
  });
}

function typeUsage(cat, name) {
  const n = name.toLowerCase();
  const eq = (v) => (v || "").toLowerCase() === n;
  let count = list(S.data?.items).filter((i) => catOf(i) === cat && eq(i.type)).length;
  if (cat === "clothes") count += list(S.data?.prints).filter((p) => (p.types || []).some(eq)).length;
  else count += list(S.data?.toys).filter((t) => hasCat(t) === cat && eq(t.type)).length;
  return count;
}

// Small windows that sit on top of an open form without disturbing it.
function openModal(html) {
  const bg = document.createElement("div");
  bg.className = "modal-bg";
  bg.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${html}</div>`;
  document.body.appendChild(bg);
  return bg;
}
function confirmModal({ title, message, confirmLabel }) {
  return new Promise((resolve) => {
    const bg = openModal(`<h3>${esc(title)}</h3><p class="muted">${message}</p>
      <div class="sheet-actions"><span class="spacer"></span><button class="btn ghost" data-r="no">Cancel</button><button class="btn danger-btn" data-r="yes">${esc(confirmLabel)}</button></div>`);
    bg.addEventListener("click", (ev) => {
      const b = ev.target.closest("[data-r]");
      if (!b && ev.target !== bg) return;
      bg.remove();
      resolve(b?.dataset.r === "yes");
    });
    bg.querySelector('[data-r="no"]').focus();
  });
}

function manageTypesModal(cat, onDone) {
  const renames = new Map();            // old name (lowercase) → new name, for the open form
  let editing = null;                   // name being renamed
  let working = false;
  const bg = openModal(`<h3>Manage ${LIST_LABEL[cat]}</h3>
    <p class="muted">These are the choices in the form. Renaming also updates everything already tagged with it.</p>
    <div class="type-list"></div>
    <div class="add-row"><input class="in" id="new-type" maxlength="24" placeholder="Add a new one" aria-label="New choice" /><button class="btn small" data-m="add">Add</button></div>
    <div class="err" hidden></div>
    <div class="sheet-actions"><span class="spacer"></span><button class="btn" data-m="done">Done</button></div>`);
  const $list = bg.querySelector(".type-list");
  const $err = bg.querySelector(".err");
  const draw = () => {
    $list.innerHTML = typesFor(cat).map((t) => editing === t
      ? `<div class="type-row editing"><input class="in" id="rename-input" maxlength="24" value="${esc(t)}" aria-label="New name for ${esc(t)}" />
           <button class="btn small" data-m="save-rename" ${working ? "disabled" : ""}>Save</button><button class="link" data-m="cancel-rename">Cancel</button></div>`
      : `<div class="type-row" data-name="${esc(t)}"><span>${esc(t)}</span>
           <button class="link" data-m="rename" ${working ? "disabled" : ""}>Rename</button>
           <button class="link danger" data-m="delete" ${working ? "disabled" : ""}>Delete</button></div>`).join("")
      || `<p class="muted">No choices yet. Add one below.</p>`;
    bg.querySelector('[data-m="add"]').disabled = working;
    bg.querySelector("#rename-input")?.focus();
  };
  const run = async (fn) => {
    working = true; $err.hidden = true; draw();
    try { await fn(); } catch (e) { $err.textContent = e?.message || "That didn't save. Try again."; $err.hidden = false; }
    finally { working = false; draw(); }
  };
  const close = () => { bg.remove(); onDone?.(renames); };
  draw();

  bg.addEventListener("click", async (ev) => {
    if (ev.target === bg) return close();
    const b = ev.target.closest("[data-m]");
    if (!b || b.disabled) return;
    const name = b.closest(".type-row")?.dataset.name;
    switch (b.dataset.m) {
      case "done": return close();
      case "add": {
        const input = bg.querySelector("#new-type");
        const v = input.value.trim();
        if (!v) return;
        if (typesFor(cat).some((t) => t.toLowerCase() === v.toLowerCase())) { $err.textContent = `"${v}" is already in the list.`; $err.hidden = false; return; }
        return run(async () => { await store.addType(cat, v); input.value = ""; });
      }
      case "rename": editing = name; return draw();
      case "cancel-rename": editing = null; return draw();
      case "save-rename": {
        const from = editing;
        const to = bg.querySelector("#rename-input").value.trim();
        if (!to || to === from) { editing = null; return draw(); }
        return run(async () => {
          await store.renameType(cat, from, to);
          for (const [k, v] of renames) if (v.toLowerCase() === from.toLowerCase()) renames.set(k, to);
          renames.set(from.toLowerCase(), to);
          editing = null;
        });
      }
      case "delete": {
        const used = typeUsage(cat, name);
        const ok = await confirmModal({
          title: `Delete "${name}"?`,
          message: `It will no longer be a choice in the form.${used ? ` ${used} thing${used === 1 ? "" : "s"} already tagged "${esc(name)}" will keep that label.` : ""}`,
          confirmLabel: "Delete",
        });
        if (ok) return run(() => store.deleteType(cat, name));
      }
    }
  });
  bg.querySelector("#new-type").addEventListener("keydown", (ev) => { if (ev.key === "Enter") bg.querySelector('[data-m="add"]').click(); });
  bg.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && ev.target.id === "rename-input") bg.querySelector('[data-m="save-rename"]').click(); });
}

function openSheet(html, onMount) {
  closeSheet(false);
  const bg = document.createElement("div");
  bg.className = "sheet-bg";
  bg.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${html}</div>`;
  bg.addEventListener("click", (e) => { if (e.target === bg) closeSheet(); });
  document.body.appendChild(bg);
  document.body.style.overflow = "hidden";
  onMount?.(bg.querySelector(".sheet"));
}
function closeSheet(rerender = true) {
  document.querySelector(".sheet-bg")?.remove();
  document.body.style.overflow = "";
  if (rerender) render();
}
// Clothing sizes offered in dropdowns (occasions, brand sizes, wishlist clothes).
const CLOTHING_SIZES = ["3–6M", "6–9M", "6–12M", "12–18M", "18–24M", "2T", "3T", "4T"];
const dash = (v) => String(v || "").trim().replace(/(\d)\s*-\s*(\d)/g, "$1–$2");
// Kids' shoe sizes (US "C" sizing), shown instead when the type is shoes.
const SHOE_SIZES = ["1C", "2C", "3C", "3.5C", "4C", "4.5C", "5C", "5.5C", "6C", "6.5C", "7C", "7.5C", "8C", "8.5C", "9C", "9.5C", "10C"];
const isShoeType = (t) => /shoe|boot|sandal|sneaker|moccasin|slipper|moc\b/i.test(t || "");
const isShoeSize = (v) => SHOE_SIZES.includes(String(v || "").trim().toUpperCase());
// kind: "clothes" | "shoes" | "both" (both = grouped, for a brand's current size)
function sizeOptionsHtml(kind, current, blank) {
  const cur = dash(current);
  const opt = (x) => `<option ${x === cur ? "selected" : ""}>${esc(x)}</option>`;
  const known = [...CLOTHING_SIZES, ...SHOE_SIZES].includes(cur);
  const extra = cur && !known ? opt(cur) : "";
  const body = kind === "both"
    ? `<optgroup label="Clothing">${CLOTHING_SIZES.map(opt).join("")}</optgroup><optgroup label="Shoes">${SHOE_SIZES.map(opt).join("")}</optgroup>`
    : (kind === "shoes" ? SHOE_SIZES : CLOTHING_SIZES).map(opt).join("") + (cur && known && !(kind === "shoes" ? SHOE_SIZES : CLOTHING_SIZES).includes(cur) ? opt(cur) : "");
  return `<option value="">${esc(blank)}</option>${extra}${body}`;
}
function sizeSelect(attrs, current = "", { blank = "Choose a size", kind = "clothes" } = {}) {
  return `<select class="in" ${attrs}>${sizeOptionsHtml(kind, current, blank)}</select>`;
}
// Swap a size dropdown between clothing and shoe sizes, keeping the choice if it still fits.
function setSizeKind(sel, kind, blank = "Choose a size") {
  if (!sel || sel.dataset.kind === kind) return;
  const keep = (kind === "shoes" ? SHOE_SIZES : CLOTHING_SIZES).includes(sel.value) ? sel.value : "";
  sel.innerHTML = sizeOptionsHtml(kind, keep, blank);
  sel.dataset.kind = kind;
}
// Set a size dropdown's value, adding the option first if it isn't in the list.
function setSize(sel, v) {
  const val = dash(v);
  if (!sel || !val) return;
  if (![...sel.options].some((o) => o.value === val)) sel.add(new Option(val, val), 1);
  sel.value = val;
}
const sizeOptions = (extra = []) => [...new Set([...extra, ...SIZES])].map((s) => `<option value="${esc(s)}">`).join("");
const brandOptions = () => brands().map((b) => `<option value="${esc(b.name)}">`).join("");

// Save button: locked while saving; the sheet stays open (with the message) on failure.
function wireSave(el, save) {
  const btn = el.querySelector('[data-act="save"]');
  const errEl = el.querySelector(".sheet-err");
  btn.addEventListener("click", async () => {
    if (btn.disabled) return;
    errEl.hidden = true;
    btn.disabled = true; btn.textContent = "Saving…";
    try {
      const msg = await save();
      closeSheet();
      if (msg) toast(msg);
    } catch (e) {
      errEl.textContent = e?.message || "That didn't save. Try again.";
      errEl.hidden = false;
      btn.disabled = false; btn.textContent = "Save";
    }
  });
}
function wireDelete(el, fn) {
  const btn = el.querySelector('[data-act="delete"]');
  if (!btn) return;
  btn.addEventListener("click", async () => {
    if (btn.disabled) return;
    const ok = await confirmModal({ title: "Delete this?", message: "It will be removed for good.", confirmLabel: "Delete" });
    if (!ok) return;
    btn.disabled = true; btn.textContent = "Deleting…";
    try { await fn(); closeSheet(); toast("Deleted"); }
    catch (e) {
      btn.disabled = false; btn.textContent = "Delete";
      const err = el.querySelector(".sheet-err"); err.textContent = e.message; err.hidden = false;
    }
  });
}

// One form for all four kinds of record. dest: wishlist | closet, cat: clothes | toy.
// Fields carry data-show="wc wt cc ct" listing the combinations they appear in.
function itemSheet({ dest = tab === "closet" ? "closet" : "wishlist", cat, existing = null, hidden = false } = {}) {
  const fromFilter = { toys: "toy", other: "other" }[filter[dest]] || "clothes";
  cat = cat || (existing ? catOf(existing) : fromFilter);
  const e = existing || {};
  const isEdit = !!existing;
  const opts = (values, current) => [...new Set([...(current ? [current] : []), ...values])]
    .map((t) => `<option ${current === t ? "selected" : ""}>${esc(t)}</option>`).join("");
  const title = { wc: "Edit Wish", wt: "Edit Wish", wo: "Edit Wish", cc: "Edit Print", ct: "Edit Toy", co: "Edit Item" };
  const html = `
    <h2>${isEdit ? (CONFIG.guide ? "Edit Gift" : title[dest[0] + cat[0]]) : CONFIG.guide ? "Add a Gift" : "Add Something"}</h2>
    ${isEdit ? "" : `
      <div class="seg"${HAS_CLOSET ? "" : " hidden"}><button type="button" data-dest="wishlist" aria-pressed="${dest === "wishlist"}">Wishlist</button><button type="button" data-dest="closet" aria-pressed="${dest === "closet"}">She has it</button></div>
      <div class="seg"><button type="button" data-cat="clothes" aria-pressed="${cat === "clothes"}">Clothes</button><button type="button" data-cat="toy" aria-pressed="${cat === "toy"}">Toy</button><button type="button" data-cat="other" aria-pressed="${cat === "other"}">Other</button></div>`}
    <label class="f" for="f-url">Product link</label>
    <div class="import">
      <input class="in" id="f-url" name="url" type="url" inputmode="url" maxlength="600" placeholder="Paste a link…" value="${esc(e.url || "")}" />
      <button class="btn small" type="button" data-act="import">Fill in</button>
    </div>
    <div class="err" id="import-err" hidden></div>
    <div class="preview"><img id="pv" src="${esc(safeUrl(e.image) || PLACEHOLDER)}" alt="" referrerpolicy="no-referrer" onerror="this.src='${PLACEHOLDER}'"><span class="muted">The photo comes from the link, or paste an image address below.</span></div>
    ${isEdit && !hidden ? `<div class="pf-inline"><button type="button" class="link" data-m="search">Search for a photo</button><div id="f-photo-results"></div></div>` : ""}

    <div data-show="wc wt wo ct co">
      <label class="f" for="f-title">Name</label>
      <input class="in" id="f-title" name="title" maxlength="120" value="${esc(e.title || e.name || "")}" placeholder="Zippered footie" />
    </div>
    <div class="row">
      <div><label class="f" for="f-brand">Brand</label><input class="in" id="f-brand" name="brand" maxlength="60" list="dl-brands" value="${esc(e.brand || "")}" placeholder="Kyte Baby" /></div>
      <div data-show="wc cc"><label class="f" for="f-print">Print</label><input class="in" id="f-print" name="printName" maxlength="80" value="${esc(e.printName || "")}" placeholder="Strawberry" /></div>
    </div>
    <div data-show="wc">
      <div class="label-row"><label class="f" for="f-type">Type</label>${manageLink("clothes")}</div>
      <select class="in" id="f-type" name="type">${typeOptions("clothes", cat === "clothes" ? e.type : "")}</select>
    </div>
    <div data-show="wt ct">
      <div class="label-row"><label class="f" for="f-toytype">Kind of toy</label>${manageLink("toy")}</div>
      <select class="in" id="f-toytype" name="toyType">${typeOptions("toy", cat === "toy" ? e.type : "")}</select>
    </div>
    <div data-show="wo co">
      <div class="label-row"><label class="f" for="f-othertype">What kind</label>${manageLink("other")}</div>
      <select class="in" id="f-othertype" name="otherType">${typeOptions("other", cat === "other" ? e.type : "")}</select>
    </div>
    <div data-show="cc">
      <label class="check"><input type="checkbox" id="f-fav" name="favorite" ${e.favorite ? "checked" : ""}> ★ Favorite print</label>
      <label class="check"><input type="checkbox" id="f-og" name="outgrown" ${e.outgrown ? "checked" : ""}> Outgrown <span class="muted">(welcome again in a bigger size)</span></label>
      <div class="label-row"><label class="f">Styles she has in this print</label>${manageLink("clothes")}</div>
      <div class="type-picker" data-cat="clothes" role="group" aria-label="Styles she has">${typePills("clothes", e.types || [])}</div>
    </div>
    <div class="row" data-show="wc wt wo">
      <div data-show="wc"><label class="f" for="f-size">Size</label>${sizeSelect(`id="f-size" name="size" data-kind="${isShoeType(e.type) ? "shoes" : "clothes"}"`, e.size || "", { kind: isShoeType(e.type) ? "shoes" : "clothes" })}</div>
      <div data-show="wt"><label class="f" for="f-age">Age range</label><input class="in" id="f-age" name="ageRange" maxlength="20" value="${esc(e.ageRange || "")}" placeholder="6m+" /></div>
      <div><label class="f" for="f-price">Price</label><input class="in" id="f-price" name="price" maxlength="20" value="${esc(e.price || "")}" placeholder="$38" /></div>
    </div>
    <div data-show="wc wt wo">
      <label class="f" for="f-priority">Priority</label>
      <select class="in" id="f-priority" name="priority">
        <option value="nice" ${e.priority !== "most" ? "selected" : ""}>Nice to have</option>
        <option value="most" ${e.priority === "most" ? "selected" : ""}>Most wanted</option>
      </select>
    </div>
    <div data-show="wc">
      <label class="check"><input type="checkbox" id="f-sizeflex" name="sizeFlexible" ${e.sizeFlexible ? "checked" : ""}> A bigger size is fine too</label>
      <label class="check"><input type="checkbox" id="f-printflex" name="printFlexible" ${e.printFlexible ? "checked" : ""}> Any print in this style is fine</label>
    </div>
    <div data-show="wc wt wo">
      <label class="check"><input type="checkbox" id="f-hidden" name="hidden" ${hidden ? "checked" : ""}> Hide from guests for now <span class="muted">(still deciding)</span></label>
    </div>
    <div data-show="wc wt wo">
      <label class="f" for="f-notes">Note for gifters (optional)</label>
      <input class="in" id="f-notes" name="notes" maxlength="200" value="${esc(e.notes || "")}" placeholder="Sells out fast, check back" />
    </div>
    <div class="img-field">
      <label class="f" for="f-image">Image address</label>
      <input class="in" id="f-image" name="image" maxlength="600" value="${esc(e.image && !e.image.startsWith("data:") ? e.image : "")}" placeholder="https://…" />
    </div>

    <datalist id="dl-brands">${brandOptions()}</datalist>
    <datalist id="dl-sizes">${sizeOptions()}</datalist>
    <div class="err sheet-err" hidden></div>
    <div class="sheet-actions">
      ${isEdit ? `<button class="link danger" data-act="delete">Delete</button>` : ""}
      <span class="spacer"></span>
      <button class="btn ghost" data-act="cancel">Cancel</button>
      <button class="btn" data-act="save">Save</button>
    </div>`;

  openSheet(html, (el) => {
    const f = (n) => el.querySelector(`[name="${n}"]`);
    const mode = () => dest[0] + cat[0]; // wc wt wo | cc ct co
    const apply = () => {
      el.querySelectorAll("[data-show]").forEach((n) => (n.hidden = !n.dataset.show.split(" ").includes(mode())));
      f("title").placeholder = { toy: "Stacking cups", other: "Muslin blanket", clothes: "Zippered footie" }[cat];
    };
    apply();
    for (const [attr, set] of [["dest", (v) => (dest = v)], ["cat", (v) => (cat = v)]]) {
      el.querySelectorAll(`[data-${attr}]`).forEach((b) => b.addEventListener("click", () => {
        set(b.dataset[attr]);
        el.querySelectorAll(`[data-${attr}]`).forEach((x) => x.setAttribute("aria-pressed", x === b));
        apply();
      }));
    }
    // Simple mode (guide sites): the essentials up front, everything else under "More details".
    if (CONFIG.guide && dest === "wishlist") {
      const adv = [
        f("type")?.closest("[data-show]"), f("toyType")?.closest("[data-show]"), f("otherType")?.closest("[data-show]"), f("printName")?.closest("[data-show]"),
        f("ageRange")?.closest("div"), f("sizeFlexible")?.closest("[data-show]"), f("hidden")?.closest("[data-show]"),
        el.querySelector(".img-field"), el.querySelector(".pf-inline"),
      ].filter(Boolean);
      adv.forEach((n) => n.classList.add("adv"));
      el.classList.add("simple-form");
      const more = document.createElement("button");
      more.type = "button"; more.className = "link more-details"; more.textContent = "More details (optional)";
      more.addEventListener("click", () => { const open = el.classList.toggle("show-adv"); more.textContent = open ? "Fewer details" : "More details (optional)"; });
      el.querySelector(".sheet-err").before(more);
      if (hidden) more.click(); // editing a hidden gift: show the "hide" box it's using
    }
    wireTypeControls(el, "Up to 8 styles per print");
    f("image").addEventListener("change", () => (el.querySelector("#pv").src = safeUrl(f("image").value) || PLACEHOLDER));
    // "Search for a photo": choices fill in the photo (and the link, if it has none); Save keeps them.
    const pfBox = el.querySelector(".pf-inline");
    if (pfBox) {
      const r = {};
      const kind = () => (dest === "closet" ? (cat === "clothes" ? "prints" : "toys") : "items");
      const draw = () => { el.querySelector("#f-photo-results").innerHTML = photoChoicesHtml(r); };
      pfBox.addEventListener("click", (ev) => {
        const b = ev.target.closest("[data-m]"); if (!b) return;
        if (b.dataset.m === "search") return searchInto(r, kind(), e.id, draw);
        if (b.dataset.m === "manual") return f("image").focus();
        if (b.dataset.m === "pick") {
          const c = r.choices[Number(b.dataset.k)];
          f("image").value = c.image; el.querySelector("#pv").src = c.image;
          if (!f("url").value.trim()) f("url").value = c.url;
          pfBox.querySelectorAll(".pf-choice").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
          toast("Photo chosen. Tap Save to keep it");
        }
      });
    }
    // Brand's saved size fills in only when it's the right kind (shoe size for shoes, clothing size otherwise).
    const fillBrandSize = () => {
      const b = brandByName(f("brand").value);
      const z = sizeForStyle(b, f("type").value, f("title").value);
      if (cat !== "clothes" || !z || f("size").value) return;
      if (isShoeSize(z) === isShoeType(f("type").value)) setSize(f("size"), z);
    };
    f("type").addEventListener("change", () => { setSizeKind(f("size"), isShoeType(f("type").value) ? "shoes" : "clothes"); fillBrandSize(); });
    f("brand").addEventListener("change", fillBrandSize);

    // Link import runs only on tap (never per keystroke) and is locked while running.
    const importBtn = el.querySelector('[data-act="import"]');
    importBtn.addEventListener("click", async () => {
      if (importBtn.disabled) return;
      const errEl = el.querySelector("#import-err");
      errEl.hidden = true;
      const url = f("url").value.trim();
      if (!/^https?:\/\//i.test(url)) { errEl.textContent = "Paste a full link starting with https://"; errEl.hidden = false; return; }
      importBtn.disabled = true; importBtn.textContent = "Reading…";
      try {
        const r = await store.importLink(url);
        const fill = (n, v) => { if (v && !f(n).value) f(n).value = v; };
        fill("title", r.title);
        fill("brand", r.brand ? brandByName(r.brand)?.name || r.brand : "");
        if (cat === "clothes") fill("printName", r.printName);
        fill("price", r.price);
        if (r.image) { f("image").value = r.image; el.querySelector("#pv").src = r.image; }
        if (cat === "clothes") {
          // (store sizes vary by brand; the dropdown keeps to her standard sizes)
          fillBrandSize();
        }
        if (!r.title && !r.image) throw new Error("That store didn't share any details. Fill them in below.");
        if (r.fromArchive) toast("That page is gone, so this came from a saved copy");
      } catch (err) {
        errEl.textContent = err.message; errEl.hidden = false;
      } finally {
        importBtn.disabled = false; importBtn.textContent = "Fill in";
      }
    });

    el.querySelector('[data-act="cancel"]').addEventListener("click", () => closeSheet());
    wireDelete(el, () => ({ cc: store.deletePrint, ct: store.deleteToy, co: store.deleteToy }[mode()] || (hidden ? store.deleteDraft : store.deleteItem))(e.id));
    // The id is fixed when the sheet opens, so pressing Save again after a
    // failure updates the same record instead of creating a duplicate.
    const recordId = e.id || newId();
    wireSave(el, async () => {
      const v = (n) => f(n).value.trim();
      const common = { id: recordId, url: v("url"), brand: v("brand"), image: v("image") };
      const m = mode();
      if (m === "cc") {
        if (!v("printName") && !common.brand) throw new Error("Add at least a brand or a print name.");
        const types = [...el.querySelectorAll('.type-opt[aria-pressed="true"]')].map((b) => b.dataset.type);
        await store.upsertPrint({ ...common, printName: v("printName"), types, favorite: f("favorite").checked, ...(f("outgrown").checked && { outgrown: true }) }); // omitted = not outgrown
      } else if (m === "ct" || m === "co") {
        if (!v("title")) throw new Error("Give it a name.");
        await store.upsertToy({ ...common, category: cat, name: v("title"), type: f(cat === "toy" ? "toyType" : "otherType").value });
      } else {
        const item = m === "wc"
          ? { ...common, category: "clothes", title: v("title") || v("printName"), printName: v("printName"), type: f("type").value,
              size: v("size"), sizeFlexible: f("sizeFlexible").checked, printFlexible: f("printFlexible").checked }
          : m === "wt"
            ? { ...common, category: "toy", title: v("title"), type: f("toyType").value, ageRange: v("ageRange") }
            : { ...common, category: "other", title: v("title"), type: f("otherType").value };
        Object.assign(item, { price: v("price"), priority: f("priority").value, notes: v("notes") });
        if (!item.title) throw new Error("Give it a name first.");
        const hide = f("hidden").checked;
        if (hide) {
          if (isEdit && !hidden) await store.hideItem(item.id); // move it off the public list first
          await store.upsertDraft(item);
        } else if (hidden) {
          await store.upsertDraft(item);
          await store.showItem(item.id);
        } else await store.upsertItem(item);
        if (hide) { if (!isEdit || !hidden) { tab = "wishlist"; rememberTab(); } return isEdit && hidden ? "Saved" : "Saved, hidden from guests"; }
        if (hidden) return "Now showing to guests";
      }
      if (!isEdit) {
        tab = dest;
        // Land on a view that shows what was just added.
        if (dest === "closet") filter.closet = CAT_FILTER[cat];
        else if (filter.wishlist !== "all") filter.wishlist = CAT_FILTER[cat];
        rememberTab();
      }
      if (isEdit) return "Saved";
      return dest === "wishlist" ? "Added to the wishlist" : cat === "clothes" ? "Added to the closet" : "Added to what she has";
    });
  });
}

function brandSheet(existing = null) {
  const b = existing || {};
  openSheet(
    `<h2>${existing ? "Edit Brand" : "Add Brand"}</h2>
     <label class="f" for="b-name">Brand</label><input class="in" id="b-name" name="name" maxlength="60" value="${esc(b.name || "")}" placeholder="Little Sleepies" />
     <label class="f" for="b-size">Current size <span class="muted">(most styles)</span></label>${sizeSelect('id="b-size" name="currentSize"', b.currentSize || "", { kind: "both", blank: "Choose a size (optional)" })}
     <div class="label-row"><label class="f">Sizes by style <span class="muted">(when a style fits differently)</span></label></div>
     <div id="b-styles"></div>
     <button type="button" class="btn ghost small" data-m="add-style">+ Add a style size</button>
     <datalist id="dl-styles">${typesFor("clothes").map((t) => `<option value="${esc(t)}">`).join("")}</datalist>
     <label class="f" for="b-site">Store website <span class="muted">(optional, helps Find Photos)</span></label><input class="in" id="b-site" name="site" maxlength="100" inputmode="url" value="${esc(b.site || "")}" placeholder="littlesleepies.com" />
     <label class="f" for="b-notes">Sizing note (optional)</label><input class="in" id="b-notes" name="notes" maxlength="140" value="${esc(b.notes || "")}" placeholder="Runs small, size up" />
     <datalist id="dl-sizes">${sizeOptions()}</datalist>
     <div class="err sheet-err" hidden></div>
     <div class="sheet-actions">
       ${existing ? `<button class="link danger" data-act="delete">Delete</button>` : ""}
       <span class="spacer"></span>
       <button class="btn ghost" data-act="cancel">Cancel</button>
       <button class="btn" data-act="save">Save</button>
     </div>`,
    (el) => {
      const v = (n) => el.querySelector(`[name="${n}"]`).value.trim();
      const recordId = b.id || newId();
      // Sizes by style: free-text style (her exact name for it, like the brand's own) + a size from the dropdown.
      const box = el.querySelector("#b-styles");
      const addBtn = el.querySelector('[data-m="add-style"]');
      const rowHtml = (r = {}) => `<div class="style-size-row">
          <input class="in" data-f="style" maxlength="40" list="dl-styles" value="${esc(r.style || "")}" placeholder="Zippy, or Shorty & daywear" aria-label="Style" />
          ${sizeSelect('data-f="size" aria-label="Size"', r.size || "", { kind: "both", blank: "Size" })}
          <button type="button" class="icon-btn danger" data-m="remove" aria-label="Remove">×</button>
        </div>`;
      const sync = () => { addBtn.hidden = box.children.length >= 8; };
      box.innerHTML = (b.styleSizes || []).map(rowHtml).join("");
      sync();
      addBtn.addEventListener("click", () => { box.insertAdjacentHTML("beforeend", rowHtml()); box.lastElementChild.querySelector("input").focus(); sync(); });
      box.addEventListener("click", (ev) => { if (ev.target.closest('[data-m="remove"]')) { ev.target.closest(".style-size-row").remove(); sync(); } });
      el.querySelector('[data-act="cancel"]').addEventListener("click", () => closeSheet());
      wireDelete(el, () => store.deleteBrand(b.id));
      wireSave(el, async () => {
        const styleSizes = [];
        for (const row of box.querySelectorAll(".style-size-row")) {
          const style = row.querySelector('[data-f="style"]').value.trim(), size = row.querySelector('[data-f="size"]').value;
          if (!style && !size) continue;
          if (!style || !size) throw new Error("Each style size needs both a style and a size.");
          styleSizes.push({ style, size });
        }
        const d = { id: recordId, name: v("name"), currentSize: v("currentSize"), notes: v("notes"), ...(styleSizes.length && { styleSizes }), ...(v("site") && { site: v("site") }) };
        if (!d.name) throw new Error("The brand needs a name.");
        await store.upsertBrand(d);
        return "Saved";
      });
    }
  );
}

// Bulk import of a reviewed list (from Claude's order-email review page).
// Sends small batches one after another; the server merges by brand + print, so re-importing is safe.
const IMPORT_CHUNK = 30;
function parseImport(text) {
  let d;
  try { d = JSON.parse(text); } catch { throw new Error("That doesn't look like an import list. Copy it again from the review page."); }
  if (!d || d.kind !== "merritts-closet-import" || !Array.isArray(d.prints) || !Array.isArray(d.toys)) throw new Error("That doesn't look like an import list. Copy it again from the review page.");
  if (d.prints.length + d.toys.length > 600) throw new Error("That list is too long to import at once.");
  return { prints: d.prints, toys: d.toys };
}
function importSheet() {
  openSheet(
    `<h2>Import List</h2>
     <p class="muted">On the review page Claude made, tap <b>Copy for Closet</b>, then paste here. Prints she already has get the new styles added. Nothing is duplicated.</p>
     <textarea class="in" id="imp-text" rows="6" placeholder="Paste here" aria-label="Import list"></textarea>
     <p class="muted" id="imp-sum" aria-live="polite"></p>
     <div class="err sheet-err" hidden></div>
     <div class="sheet-actions"><span class="spacer"></span>
       <button class="btn ghost" data-act="cancel">Cancel</button>
       <button class="btn" data-act="go" disabled>Import</button></div>`,
    (el) => {
      const ta = el.querySelector("#imp-text"), sum = el.querySelector("#imp-sum"), go = el.querySelector('[data-act="go"]'), err = el.querySelector(".sheet-err");
      let parsed = null;
      const check = () => {
        err.hidden = true; parsed = null; go.disabled = true; sum.textContent = "";
        if (!ta.value.trim()) return;
        try {
          parsed = parseImport(ta.value.trim());
          sum.textContent = `${parsed.prints.length} prints and ${parsed.toys.length} toys or other things.`;
          go.disabled = !(parsed.prints.length + parsed.toys.length);
        } catch (e) { err.textContent = e.message; err.hidden = false; }
      };
      ta.addEventListener("input", check);
      el.querySelector('[data-act="cancel"]').addEventListener("click", () => closeSheet());
      go.addEventListener("click", async () => {
        if (!parsed || go.disabled) return;
        go.disabled = true; ta.disabled = true;
        const recs = [...parsed.prints.map((p) => ["p", p]), ...parsed.toys.map((t) => ["t", t])];
        try {
          for (let i = 0; i < recs.length; i += IMPORT_CHUNK) {
            const part = recs.slice(i, i + IMPORT_CHUNK);
            sum.textContent = `Importing ${Math.min(i + IMPORT_CHUNK, recs.length)} of ${recs.length}…`;
            await store.importBatch(part.filter(([k]) => k === "p").map(([, v]) => v), part.filter(([k]) => k === "t").map(([, v]) => v));
          }
          closeSheet();
          toast(`Imported ${recs.length}`);
        } catch (e) {
          err.textContent = `${e.message || "Import stopped."} Anything before this point was saved. You can paste and import again safely.`;
          err.hidden = false; ta.disabled = false; go.disabled = false;
        }
      });
    }
  );
}

// ── events (one delegated listener, attached once) ───────────────────
$app.addEventListener("input", (ev) => {
  if (ev.target.id === "family-search") {
    familyQuery = ev.target.value.slice(0, 60);
    const out = document.getElementById("family-results");
    if (out) out.innerHTML = familyResults();
    return;
  }
  if (ev.target.id === "gifted-search") {
    giftedQuery = ev.target.value.slice(0, 60);
    const out = document.getElementById("gifted-results");
    if (out) out.innerHTML = giftedResults();
    return;
  }
  if (ev.target.id !== "closet-search") return;
  closetQuery = ev.target.value.slice(0, 60);
  const out = document.getElementById("closet-results");
  if (out) out.innerHTML = closetResults();
});
$app.addEventListener("change", (ev) => {
  if (ev.target.id === "wl-budget") { wlBudget = ev.target.value; return render(); }
  if (ev.target.dataset?.thank) { const tid = ev.target.dataset.thank; return act(`thank:${tid}`, () => store.setThank(tid, ev.target.checked)); }
  if (ev.target.id === "wl-sort") {
    wlSort = ev.target.value;
    try { localStorage.setItem("closet:wlSort", wlSort); } catch {}
    return render();
  }
  if (ev.target.id !== "og-toggle") return;
  showOtherOutgrown = ev.target.checked;
  try { localStorage.setItem("closet:hideOtherOutgrown", showOtherOutgrown ? "0" : "1"); } catch {}
  const out = document.getElementById("closet-results");
  if (out) out.innerHTML = closetResults();
});
$app.addEventListener("toggle", (ev) => { // remember which brands are open across re-renders
  const d = ev.target;
  if (d.dataset?.favs !== undefined) { favsOpen = d.open; return; }
  if (d.classList?.contains("wl-fold")) { wlOpen[d.dataset.wl] = d.open; return; }
  if (d.dataset?.thanks !== undefined) { thanksOpen = d.open; return; }
  if (d.classList?.contains("person-fold")) { if (d.open) openPeople.add(d.dataset.person); else openPeople.delete(d.dataset.person); return; }
  if (d.classList?.contains("brand-fold")) { if (d.open) openBrands.add(d.dataset.brand); else openBrands.delete(d.dataset.brand); }
}, true);
$app.addEventListener("keydown", (ev) => {
  if (["closet-search", "family-search", "gifted-search"].includes(ev.target.id) && ev.key === "Enter") ev.target.blur(); // closes the phone keyboard
});
$app.addEventListener("click", (ev) => {
  const t = ev.target.closest("[data-tab],[data-act],[data-filter]");
  if (!t || t.disabled) return;
  if (t.dataset.filter) {
    const [which, value] = t.dataset.filter.split(":");
    filter[which] = value;
    render();
    return;
  }
  if (t.dataset.tab) {
    tab = t.dataset.tab;
    rememberTab();
    render();
    scrollToContent();
    return;
  }
  if (t.dataset.act === "go-tab") {
    tab = t.dataset.to; rememberTab(); render(); scrollToContent();
    if (t.dataset.focus) document.getElementById(t.dataset.focus)?.focus();
    return;
  }
  if (t.dataset.act === "force-update") return forceUpdate(); // works even if the list failed to load
  if (!store) return;
  const id = t.dataset.id;
  switch (t.dataset.act) {
    case "claim": return claimSheet(id);
    case "notify": return notifySheet(id);
    case "guide": return guideSheet();
    case "add-gifted": return giftedSheet();
    case "gifted-photo": { const g = S.data.gifted?.[id]; return owner() && g ? photoPickerSheet([{ kind: "gifted", rec: g, name: g.what }]) : undefined; }
    case "edit-gifted": return (S.mine.has(id) || owner()) && S.data.gifted?.[id] ? giftedSheet(S.data.gifted[id]) : undefined;
    case "remove-gifted": return act(`rg:${id}`, () => store.removeGifted(id), "Removed");
    case "delete-gifted": if (confirmTap(`dg:${id}`)) act(`dg:${id}`, () => store.deleteGifted(id), "Deleted"); return;
    case "clear-gifted": if (confirmTap("clear-gifted")) act("clear-gifted", () => store.clearGifted(), "Cleared. Ready for next time"); return;
    case "add-starters": return addStarters();
    case "share-item": return shareItem(id);
    case "undo-delete": return act("undo", () => store.undoBulkDelete(), "Restored");
    case "backup": return downloadBackup();
    case "confirm-sizes": return act("sizes", () => store.confirmSizes(), "Thanks! We'll check again in two months.");
    case "wl-view": wlGrid = t.dataset.v === "grid"; try { localStorage.setItem("closet:wlView", wlGrid ? "grid" : "list"); } catch {} return render();
    case "add-thank": return addThankSheet();
    case "del-thank": return act(`thank:${id}`, () => store.deleteThank(id));
    case "unclaim": return act(`claim:${id}`, () => store.unclaim(id), "Undone. It's open again.");
    case "reset": if (confirmTap(`reset:${id}`)) act(`reset:${id}`, () => store.resetClaim(id), "Claim cleared"); return;
    case "receive": return act(`receive:${id}`, () => store.receive(id), isToy(S.data.items[id] || {}) ? "Moved to what she has" : "Moved to the closet");
    case "edit-item": return itemSheet({ dest: "wishlist", existing: S.data.items[id] });
    case "move": {
      const it = S.data.items[id], mt = it && moveTarget(it, Number(t.dataset.v));
      if (!mt) return;
      const ids = mt.full.map((x) => x.id);
      ids.splice(mt.at, 1); ids.splice(mt.j, 0, id); // land just past the next item you can see
      return act(`mv:${id}`, () => store.setRank(ids));
    }
    case "edit-draft": return itemSheet({ dest: "wishlist", existing: S.private?.drafts?.[id], hidden: true });
    case "show-item": return act(`show:${id}`, () => store.showItem(id), "Now showing to guests");
    case "edit-print": return itemSheet({ dest: "closet", cat: "clothes", existing: S.data.prints[id] });
    case "edit-toy": return itemSheet({ dest: "closet", cat: hasCat(S.data.toys[id] || {}), existing: S.data.toys[id] });
    case "add": return tab === "family" ? familySheet() : tab === "sizes" ? brandSheet() : tab === "gifted" ? giftedSheet() : itemSheet();
    case "edit-family": return familySheet(S.data.family?.[id]);
    case "family-got": if (confirmTap(`fam-got:${id}`)) act(`fam-got:${id}`, () => store.deleteFamilyItem(id), "Removed from the list"); return;
    case "add-brand": return brandSheet();
    case "import-list": return importSheet();
    case "edit-colors": return colorsSheet();
    case "edit-obsessions": return obsessionsSheet();
    case "edit-pins": return owner() ? pinsSheet() : undefined;
    case "check-stock": return runStockCheck({ quiet: false });
    case "find-photos": return photoPickerSheet();
    case "add-plan": return planSheet(t.dataset.preset ? presetPlan(t.dataset.preset) : null);
    case "edit-plan": return planSheet((S.data.plans || []).find((p) => p.id === id));
    case "pick-plan": filter.plan = id; return render();
    case "share": return shareSheet();
    case "zoom": return openLightbox(t.dataset.kind, id);
    case "select-mode": selectMode = !selectMode; picked.clear(); return render();
    case "pick": if (picked.has(id)) picked.delete(id); else picked.add(id); return render();
    case "pick-all": {
      const ids = t.dataset.ids.split(",").filter(Boolean);
      const all = ids.every((x) => picked.has(x));
      for (const x of ids) { if (all) picked.delete(x); else picked.add(x); }
      return render();
    }
    case "bulk": return runBulk(t.dataset.op);
    case "to-top": window.scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); return;
    case "fold-all":
      for (const d of document.querySelectorAll(".brand-fold")) { d.open = t.dataset.open === "1"; if (d.open) openBrands.add(d.dataset.brand); else openBrands.delete(d.dataset.brand); }
      return;
    case "edit-favstyles": return favStylesSheet();
    case "add-stylefav": return styleFavSheet();
    case "edit-stylefav": return styleFavSheet(S.data.styleFavs?.[id]);
    case "edit-brand": return brandSheet(S.data.brands[id]);
    case "refresh": return act("refresh", async () => { if (!(await store.refresh())) toast("Already up to date"); });
    case "signin": return act("signin", () => store.signInOwner());
    case "signout": return act("signout", () => store.signOut());
    case "theme": return setTheme(!isDark());
  }
});
window.addEventListener("hashchange", () => {
  if (openDeepLink()) return;
  const h = location.hash.slice(1);
  if (TABS.includes(h) && h !== tab) { tab = h; render(); }
});

// ── stay current ─────────────────────────────────────────────────────
// Home-screen apps can keep an old copy of the page. On open (and when brought back
// to the front) compare with the live version number; if newer, reload once.
// One small request to GitHub Pages; nothing touches Firebase.
async function checkForNewVersion() {
  if (isDemo || !/^\d{4}-\d{4}$/.test(BUILD)) return;
  try {
    const html = await (await fetch(location.pathname + "?check=" + Date.now(), { cache: "no-store" })).text();
    const live = (html.match(/app\.js\?v=([\w-]+)/) || [])[1];
    if (!live || live === BUILD) return;
    if (document.querySelector(".sheet-bg")) return; // never reload over a form being filled in; next check will
    const key = "closet:reloadedFor";
    if (sessionStorage.getItem(key) === live) return; // tried already this session; don't loop
    sessionStorage.setItem(key, live);
    const q = new URLSearchParams(location.search);
    q.set("fresh", live);
    location.replace(`${location.pathname}?${q.toString().replace(/=(&|$)/g, "$1")}${location.hash}`);
  } catch {}
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") checkForNewVersion(); });
setInterval(() => { if (document.visibilityState === "visible") checkForNewVersion(); }, 15 * 60 * 1000);

// ── compact header ───────────────────────────────────────────────────
// The big logo shows on first open; once it's scrolled away a small M appears in the
// tab bar, and switching tabs lands on the content instead of scrolling back up to the logo.
function heroBottom() {
  const h = document.querySelector(".hero");
  return h ? h.offsetTop + h.offsetHeight : 0;
}
function scrollToContent() {
  const top = heroBottom();
  window.scrollTo({ top: window.scrollY > top - 4 ? top : 0 });
}
let compactTick = false;
window.addEventListener("scroll", () => {
  if (compactTick) return;
  compactTick = true;
  requestAnimationFrame(() => { compactTick = false; document.body.classList.toggle("compact", window.scrollY > heroBottom() - 8); });
}, { passive: true });

// ── boot ─────────────────────────────────────────────────────────────
document.title = CONFIG.title || `${CONFIG.babyName}'s Closet`;
render();
checkForNewVersion();
(async () => {
  try {
    store = isDemo ? createDemoStore() : await createFirebaseStore();
  } catch (e) {
    console.error(e);
    S = { ...S, status: "error" };
    render();
    return;
  }
  let linked = false;
  store.start((next) => {
    S = next; render(); maybeAutoStock(); maybeGuide();
    if (!linked && S.data) { linked = true; openDeepLink(); }
  });
})();
