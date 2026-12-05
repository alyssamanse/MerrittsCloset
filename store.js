// Data layer. Two interchangeable back ends with the same API:
//   createFirebaseStore() — real: one Firestore document read + the `api` function for every change
//   createDemoStore()     — in-memory sample data for ?demo previews (nothing saved)
//
// Cost rules this file follows:
//   • A page load reads ONE document (or zero, if a fresh cached copy exists).
//   • No real-time listeners and no polling. Refresh happens on load, when the tab
//     comes back after 10+ minutes, or on a manual refresh (at most every 30 s).
//   • Every change returns the updated wishlist, so no re-read after writes.
//   • Retries are capped (2) with backoff, only for transient errors, and every
//     change is idempotent on the server, so a retry can't double a write.
//   • Identical in-flight requests are merged (double taps send one request).
import { CONFIG } from "./config.js?v=1205-1308";

const SDK = "https://www.gstatic.com/firebasejs/11.0.2";
const CACHE_KEY = `closet:${CONFIG.wishlistId}`;
const CACHE_FRESH_MS = 2 * 60_000;
const REFRESH_ON_RETURN_MS = 10 * 60_000;
const MANUAL_REFRESH_MS = 30_000;
const MAX_RETRIES = 2;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const backoff = (n) => 800 * 2 ** n + Math.random() * 400;

const storage = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode: no cache */ } },
};

// A random key that lives in this browser. Claims store only a hash of it,
// so only this browser can undo its own claim.
function claimKey() {
  let k = storage.get("closet:claimKey");
  if (typeof k !== "string" || !/^[0-9a-f]{64}$/.test(k)) {
    k = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
    storage.set("closet:claimKey", k);
  }
  return k;
}
async function sha256hex(s) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function mineFrom(data) {
  const key = claimKey();
  const mine = new Set();
  for (const [itemId, c] of Object.entries(data?.claims || {})) {
    if (c?.h && c.h === (await sha256hex(`${key}:${itemId}`))) mine.add(itemId);
  }
  for (const [gid, g] of Object.entries(data?.gifted || {})) {   // "Already Under the Tree" entries this browser added
    if (g?.h && g.h === (await sha256hex(`${key}:${gid}`))) mine.add(gid);
  }
  return mine;
}

class FriendlyError extends Error {}

export async function createFirebaseStore() {
  const [{ initializeApp }, fa, fs, ac] = await Promise.all([
    import(`${SDK}/firebase-app.js`),
    import(`${SDK}/firebase-auth.js`),
    import(`${SDK}/firebase-firestore-lite.js`), // REST reads only; no listeners
    CONFIG.appCheckSiteKey ? import(`${SDK}/firebase-app-check.js`) : Promise.resolve(null),
  ]);
  const app = initializeApp(CONFIG.firebase, "closet");
  const appCheck = ac
    ? ac.initializeAppCheck(app, { provider: new ac.ReCaptchaEnterpriseProvider(CONFIG.appCheckSiteKey), isTokenAutoRefreshEnabled: true })
    : null;
  const auth = fa.getAuth(app);
  const db = fs.getFirestore(app);
  const ref = fs.doc(db, "wishlists", CONFIG.wishlistId);

  let notify = () => {};
  let state = { data: null, user: null, mine: new Set(), status: "loading" };
  let lastFetch = 0;
  let loading = null;
  const inflight = new Map();

  const emit = (patch) => { state = { ...state, ...patch }; notify(state); };
  // ownerEmail can be one address or a list (a list run by two people). Display only: the API does the real check.
  const owners = [].concat(CONFIG.ownerEmail || []).map((e) => e.toLowerCase());
  const isOwnerUser = (u) => !!u && owners.includes((u.email || "").toLowerCase());

  async function setData(data, fromCache = false) {
    if (!fromCache && data) storage.set(CACHE_KEY, { at: Date.now(), data });
    emit({ data, mine: await mineFrom(data), status: data ? "ok" : "empty", setupError: null });
    if (!data) ownerSetup();
  }

  // When the owner is signed in but the list can't be read (it doesn't exist yet,
  // or the rules aren't published), ask the API: "init" creates the list if needed
  // and returns it either way. Runs at most once per page load.
  let setupTried = false;
  function ownerSetup() {
    if (setupTried || !state.user?.isOwner || state.data) return;
    setupTried = true;
    emit({ status: "loading" });
    mutate("init", {}).catch((e) => emit({ status: "setup-error", setupError: e.message }));
  }

  // Owner only: gifter names and the thank-you list live in a private document
  // that only the API can read (never cached on the device).
  function loadPrivate() {
    call("getPrivate", {}).then((b) => emit({ private: b.private })).catch((e) => console.warn(e.message));
  }

  // One document read, with at most MAX_RETRIES retries for transient errors.
  function load({ force = false } = {}) {
    if (loading) return loading;
    const cached = storage.get(CACHE_KEY);
    if (!force && cached && Date.now() - cached.at < CACHE_FRESH_MS) {
      lastFetch = cached.at;
      return setData(cached.data, true);
    }
    if (cached && !state.data) setData(cached.data, true); // show something while loading
    loading = (async () => {
      for (let n = 0; ; n++) {
        try {
          const snap = await fs.getDoc(ref);
          lastFetch = Date.now();
          await setData(snap.exists() ? snap.data() : null);
          return;
        } catch (e) {
          const code = String(e?.code || "");
          if (code.includes("permission-denied")) { lastFetch = Date.now(); emit({ status: "unavailable" }); ownerSetup(); return; }
          const transient = /unavailable|deadline|internal|resource-exhausted/.test(code) || !code;
          if (!transient || n >= MAX_RETRIES) { emit({ status: state.data ? "ok" : "error" }); throw new FriendlyError("Couldn't load the list. Check your connection and try again."); }
          await sleep(backoff(n));
        }
      }
    })().finally(() => { loading = null; });
    return loading;
  }

  async function headers() {
    const h = { "Content-Type": "application/json" };
    if (auth.currentUser) h.Authorization = `Bearer ${await auth.currentUser.getIdToken()}`;
    if (appCheck) {
      try { h["X-Firebase-AppCheck"] = (await ac.getToken(appCheck, false)).token; } catch { /* server decides */ }
    }
    return h;
  }

  // Calls the API. Same action + payload while one is in flight → same promise.
  function call(action, payload) {
    if (!CONFIG.apiUrl) return Promise.reject(new FriendlyError("Changes aren't switched on yet (the site's API address isn't set)."));
    const dedupeKey = `${action}:${JSON.stringify(payload)}`;
    if (inflight.has(dedupeKey)) return inflight.get(dedupeKey);
    const p = (async () => {
      for (let n = 0; ; n++) {
        let res, body;
        try {
          res = await fetch(CONFIG.apiUrl, { method: "POST", headers: await headers(), body: JSON.stringify({ action, payload }) });
          body = await res.json().catch(() => ({}));
        } catch {
          if (n >= MAX_RETRIES) throw new FriendlyError("Couldn't reach the server. Check your connection and try again.");
          await sleep(backoff(n));
          continue;
        }
        if (res.ok) return body;
        const wait = Number(res.headers.get("Retry-After")) * 1000;
        const retryable = res.status === 429 || res.status >= 502;
        if (retryable && n < MAX_RETRIES && (!wait || wait <= 8000)) { await sleep(wait || backoff(n)); continue; }
        const err = new FriendlyError(body.error || "That didn't work. Try again in a minute.");
        err.status = res.status;
        if (wait) err.retryAfter = wait / 1000;
        throw err;
      }
    })().finally(() => inflight.delete(dedupeKey));
    inflight.set(dedupeKey, p);
    return p;
  }

  async function mutate(action, payload) {
    try {
      const body = await call(action, payload);
      if (body.private) emit({ private: body.private }); // owner only: gifter names + thank-yous
      if (body.data !== undefined) await setData(body.data);
      return body;
    } catch (e) {
      // Our copy was out of date (someone else claimed it, or it was removed): re-read once.
      if (e.status === 409 || e.status === 404) await load({ force: true }).catch(() => {});
      throw e;
    }
  }

  return {
    mode: "firebase",
    start(onChange) {
      notify = onChange;
      fa.getRedirectResult(auth).catch(() => {});
      fa.onAuthStateChanged(auth, (u) => {
        emit({ user: u ? { isOwner: isOwnerUser(u), email: u.email } : null, ...(!isOwnerUser(u) && { private: null }) });
        if (isOwnerUser(u) && !state.data && state.status !== "loading") ownerSetup();
        if (isOwnerUser(u)) loadPrivate();
      });
      load().catch((e) => console.warn(e.message));
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible" && Date.now() - lastFetch > REFRESH_ON_RETURN_MS) load({ force: true }).catch(() => {});
      });
    },
    refresh() {
      if (Date.now() - lastFetch < MANUAL_REFRESH_MS) return Promise.resolve(false);
      return load({ force: true }).then(() => true);
    },
    async signInOwner() {
      const provider = new fa.GoogleAuthProvider();
      provider.setCustomParameters({ ...(owners.length === 1 && { login_hint: owners[0] }), prompt: "select_account" });
      try { await fa.signInWithPopup(auth, provider); }
      catch (e) { if (String(e.code).includes("popup")) await fa.signInWithRedirect(auth, provider); else throw e; }
    },
    signOut: () => fa.signOut(auth),

    claim: (itemId, from = "") => mutate("claim", { itemId, key: claimKey(), ...(from && { from }) }),
    unclaim: (itemId) => mutate("unclaim", { itemId, key: claimKey() }),
    addGifted: (item, from = "", link = "") => mutate("addGifted", { item, key: claimKey(), ...(from && { from }), ...(link && { link }) }),
    editGifted: (item, link) => mutate("editGifted", { item, key: claimKey(), ...(link !== undefined && { link }) }),
    removeGifted: (id) => mutate("removeGifted", { id, key: claimKey() }),
    deleteGifted: (id) => mutate("deleteGifted", { id }),
    clearGifted: () => mutate("clearGifted", {}),
    resetClaim: (itemId) => mutate("resetClaim", { itemId }),
    upsertItem: (item) => mutate("upsertItem", { item }),
    deleteItem: (id) => mutate("deleteItem", { id }),
    receive: (id) => mutate("receive", { id }),
    upsertPrint: (print) => mutate("upsertPrint", { print }),
    deletePrint: (id) => mutate("deletePrint", { id }),
    upsertToy: (toy) => mutate("upsertToy", { toy }),
    deleteToy: (id) => mutate("deleteToy", { id }),
    setFavoriteStyles: (styles) => mutate("setFavoriteStyles", { styles }),
    addType: (category, name) => mutate("addType", { category, name }),
    renameType: (category, from, to) => mutate("renameType", { category, from, to }),
    deleteType: (category, name) => mutate("deleteType", { category, name }),
    importBatch: (prints, toys) => mutate("importBatch", { prints, toys }),
    setColors: (colors) => mutate("setColors", { colors }),
    setObsessions: (items) => mutate("setObsessions", { items }),
    setPins: (items) => mutate("setPins", { items }),
    setWarmth: (printId, type, warmth) => mutate("setWarmth", { printId, type, warmth }),
    setLook: (printId, colors, pattern) => mutate("setLook", { printId, colors, pattern }),
    subscribe: (itemId, email) => mutate("subscribe", { itemId, email }),
    searchPhotos: (kind, id) => call("searchPhotos", { kind, id }),
    setPhoto: (kind, id, image, url) => mutate("setPhoto", { kind, id, image, url }),
    setPlan: (plan) => mutate("setPlan", { plan }),
    upsertFamilyItem: (item) => mutate("upsertFamilyItem", { item }),
    upsertStyleFav: (style) => mutate("upsertStyleFav", { style }),
    deleteStyleFav: (id) => mutate("deleteStyleFav", { id }),
    bulkCloset: (kind, ids, op) => mutate("bulkCloset", { kind, ids, op }),
    deleteFamilyItem: (id) => mutate("deleteFamilyItem", { id }),
    undoBulkDelete: () => mutate("undoBulkDelete", {}),
    confirmSizes: () => mutate("confirmSizes", {}),
    setThank: (id, done) => mutate("setThank", { id, done }),
    upsertDraft: (item) => mutate("upsertDraft", { item }),
    deleteDraft: (id) => mutate("deleteDraft", { id }),
    hideItem: (id) => mutate("hideItem", { id }),
    showItem: (id) => mutate("showItem", { id }),
    deleteThank: (id) => mutate("deleteThank", { id }),
    addThank: (title, from) => mutate("addThank", { title, from }),
    deletePlan: (id) => mutate("deletePlan", { id }),
    findPhotos: (ids) => mutate("findPhotos", { ids }),
    readColors: (ids) => mutate("readColors", { ids }),
    setFit: (printId, type, fit) => mutate("setFit", { printId, type, fit }),
    setRank: (ids) => mutate("setRank", { ids }),
    checkStock: (ids) => mutate("checkStock", { ids }),
    upsertBrand: (brand) => mutate("upsertBrand", { brand }),
    deleteBrand: (id) => mutate("deleteBrand", { id }),
    async importLink(url) { return (await call("import", { url })).product; },
  };
}

// ── Demo store: same behavior, in memory ─────────────────────────────
export function createDemoStore() {
  const img = (bg, fg) =>
    "data:image/svg+xml;utf8," +
    encodeURIComponent(
      `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 120 120'><rect width='120' height='120' fill='${bg}'/>` +
        Array.from({ length: 9 }, (_, i) => `<circle cx='${20 + (i % 3) * 40}' cy='${20 + Math.floor(i / 3) * 40}' r='9' fill='${fg}'/>`).join("") +
        `</svg>`
    );
  const now = Date.now();
  const data = {
    v: 1, visibility: "public",
    brands: {
      b1: { id: "b1", name: "Kyte Baby", currentSize: "6–12M", notes: "Zippers only, please" },
      b2: { id: "b2", name: "Little Sleepies", currentSize: "", notes: "", styleSizes: [{ style: "Zippy", size: "3–6M" }, { style: "Shorty & daywear", size: "6–12M" }] },
      b3: { id: "b3", name: "Posh Peanut", currentSize: "9–12M", notes: "Runs small, size up" },
    },
    items: {
      i1: { id: "i1", url: "https://example.com/products/strawberry-footie", title: "Zippered Footie", printName: "Strawberry Patch", type: "Footie", brand: "Kyte Baby", size: "12–18M", price: "$38", priority: "most", image: img("#F3D3CF", "#C9787A"), sizeFlexible: true, createdAt: now },
      i2: { id: "i2", url: "https://example.com/products/woodland-set", title: "Bamboo Two-Piece Set", printName: "Woodland Friends", type: "Two-piece PJs", brand: "Little Sleepies", size: "12–18M", price: "$36", priority: "nice", image: img("#E5E6D2", "#8E9A6F"), printFlexible: true, createdAt: now },
      i9: { id: "i9", title: "Two-Piece Bamboo PJ Set", printName: "Bunny Meadow", type: "Two-piece PJs", brand: "Little Sleepies", size: "12–18M", price: "$42", priority: "nice", image: img("#E3E6D3", "#FFFFFF"), url: "", createdAt: now },
      i10: { id: "i10", url: "https://example.com/products/ribbed-zip-jammies-toadstool-grove", title: "Ribbed Zip Jammies", printName: "Toadstool Grove", type: "Zippy", brand: "The Sleepy Sloth", size: "12–18M", sizeFlexible: true, price: "$36", priority: "nice", stock: "out", stockAt: now, image: img("#EADFD3", "#B08F73"), createdAt: now },
      i4: { id: "i4", category: "toy", title: "Silicone Stacking Cups", brand: "Mushie", type: "Stacker", ageRange: "6m+", price: "$16", priority: "most", image: img("#E8EBDA", "#A7B8A0"), url: "", createdAt: now },
      i5: { id: "i5", category: "toy", title: "Board Book Set", brand: "Usborne", type: "Book", ageRange: "0–2y", price: "$24", priority: "nice", image: img("#F6DCD8", "#C48E93"), url: "", createdAt: now },
      i6: { id: "i6", category: "other", title: "Knit Stroller Blanket", brand: "Quincy Mae", type: "Blanket", price: "$58", priority: "nice", image: img("#EBD6D3", "#D4AEAA"), url: "", createdAt: now },
      i3: { id: "i3", title: "Twirl Dress", printName: "Honey Bears", type: "Dress", brand: "Posh Peanut", size: "12M", price: "$42", priority: "nice", image: img("#EBDCCD", "#C9A3A0"), url: "", createdAt: now },
    },
    prints: {
      p1: { id: "p1", brand: "Kyte Baby", printName: "Cloud", types: ["Zippy", "Swaddle"], image: img("#F1ECE6", "#B9A99B") },
      p6: { id: "p6", brand: "Kyte Baby", printName: "Strawberry Patch", types: ["Zippy"], image: img("#F3D3CF", "#C9787A") },
      p2: { id: "p2", brand: "Kyte Baby", printName: "Blush", types: ["Footie"], outgrown: true, image: img("#F4D6D3", "#E8B7B3") },
      p3: { id: "p3", brand: "Little Sleepies", printName: "Bunny Meadow", types: ["Zippy"], favorite: true, image: img("#E3E6D3", "#FFFFFF") },
      p4: { id: "p4", brand: "Posh Peanut", printName: "Honey Bears", types: ["Romper", "Bow"], image: img("#EADFD3", "#B9A58C") },
      p7: { id: "p7", brand: "Janie and Jack", printName: "Sailboat Stripe", types: ["Romper"], outgrown: false },
      p8: { id: "p8", brand: "Carter's", printName: "Nothing Found Floral", types: ["Bodysuit"] },
      p5: { id: "p5", brand: "Posh Peanut", printName: "Pink Stripe", types: ["Dress"], image: img("#F8E3E1", "#D99A97") },
    },
    toys: {
      t1: { id: "t1", name: "Wooden Rattle", brand: "Lovevery", type: "Rattle", image: img("#EADFD3", "#A7B8A0") },
      t2: { id: "t2", name: "Sensory Ball Set", brand: "Infantino", type: "Activity", image: img("#E3E6D3", "#8E9A6F") },
      o1: { id: "o1", category: "other", name: "Muslin Swaddle Set", brand: "Aden + Anais", type: "Swaddle", image: img("#E3D5C2", "#FFFFFF") },
      t3: { id: "t3", name: "Bunny Lovey", brand: "Jellycat", type: "Plush", image: img("#F8E3E1", "#FFFFFF") },
    },
    favoriteStyles: ["Zippy", "Two-piece PJs"],
    obsessions: { updatedAt: now - 86400000 * 4, items: [
      { id: "ob_teethers01", emoji: "🦷", label: "Teethers", note: "anything crinkly" },
      { id: "ob_giraffes01", emoji: "🦒", label: "Giraffes", note: "" },
      { id: "ob_stuffies01", emoji: "🧸", label: "Stuffies", note: "the softer the better" },
      { id: "ob_books0001", emoji: "", label: "Touch-and-feel books", note: "" },
    ] },
    styleFavs: {
      s1: { id: "s1", brand: "Kyte Baby", name: "Bamboo Zip Romper", url: "https://example.com/products/zip-romper", image: img("#F3DCD9", "#C98F95") },
      s2: { id: "s2", brand: "Little Sleepies", name: "Two-Piece Bamboo PJ Set", url: "https://example.com/products/pj-set", image: img("#E3E6D3", "#8E9A6F") },
    },
    family: {
      f1: { id: "f1", person: "Lys", category: "clothes", title: "Linen Button-Down Shirt", brand: "Madewell", sizes: ["S"], price: "$88", priority: "most", url: "https://example.com/products/linen-shirt", image: img("#EADFD3", "#FFFFFF") },
      f2: { id: "f2", person: "Michael", category: "clothes", title: "Performance Quarter-Zip", brand: "Vuori", sizes: ["L", "Tall"], price: "$98", priority: "nice", image: img("#DDE3E8", "#FFFFFF") },
      f3: { id: "f3", person: "Penny", category: "other", title: "Plush Squeaky Duck", brand: "BARK", price: "$14", priority: "nice", image: img("#F3E2B8", "#FFFFFF") },
    },
    plans: [{ id: "plan_demo_xmas", name: "Christmas", date: "2026-12-25", note: "She'll be crawling everywhere by then!", rows: [
      { brand: "Little Sleepies", style: "Two-piece PJs", size: "12–18M", skip: false },
      { brand: "Little Sleepies", style: "Dress", size: "18–24M", skip: false },
      { brand: "Little Sleepies", style: "Zippy", size: "", skip: true },
      { brand: "Kyte Baby", style: "", size: "12–18M", skip: false },
    ] }],
    claims: { i2: { h: "someone-else", at: now } },
  };
  // Other sites (e.g. Luca's wishlist) preview as a brand-new, empty list.
  if (CONFIG.site && CONFIG.site !== "merritt") Object.assign(data, { items: {}, claims: {}, family: {}, prints: {}, toys: {}, brands: {}, plans: [], styleFavs: {}, obsessions: null,
    gifted: { g1: { id: "g1", what: "Wooden train set", cat: "toy", size: "", h: "x", at: now - 86400000 * 2 },
      g2: { id: "g2", what: "Dinosaur pajamas", cat: "clothes", size: "2T", h: "x", at: now - 86400000 } } });
  const mine = new Set(CONFIG.site && CONFIG.site !== "merritt" ? [] : ["i3"]);
  data.typeLists = {};
  const DEMO_DEFAULTS = {
    clothes: ["Zippy", "Shorty", "Footie", "Romper", "Bodysuit", "Two-piece PJs", "Two-piece daywear", "Pajamas", "Dress", "Bubble", "Swim", "Outerwear", "Separates", "Swaddle", "Sleep bag", "Blanket", "Bib", "Hat", "Bow", "Shoes", "Accessory"],
    toy: ["Rattle", "Teether", "Stacker", "Blocks", "Book", "Plush", "Bath", "Music", "Activity", "Push & ride", "Puzzle", "Pretend play", "Outdoor"],
    other: ["Blanket", "Swaddle", "Lovey", "Bedding", "Bath", "Feeding", "Books", "Room decor", "Gear", "Keepsake"],
  };
  const demoList = (cat) => [...(data.typeLists[cat] || DEMO_DEFAULTS[cat])];
  data.claims.i3 = { h: "mine", at: now };
  let user = null;
  let notify = () => {};
  // Owner-only private data (gifter names, thank-yous), like the server's private document.
  const priv = { alerts: { i10: [{ e: "grandma@example.com", at: now }] }, drafts: { d1: { id: "d1", category: "toy", title: "Wooden Play Kitchen", brand: "Hape", price: "$129", priority: "nice", image: img("#EADFD3", "#A7B8A0"), createdAt: now } }, givers: { i3: { from: "Aunt Jen", at: now } }, thanks: { th1: { id: "th1", itemId: "", title: "Wooden Rattle", from: "Grandma Sue", at: now - 86400000 * 3, done: false } } };
  priv.giftLinks = {}; priv.giftFrom = {};
  if (CONFIG.site && CONFIG.site !== "merritt") Object.assign(priv, { drafts: {}, givers: {}, thanks: {}, alerts: {}, giftLinks: { g2: "https://example.com/products/dinosaur-pajamas" }, giftFrom: { g1: { from: "Grandpa Joe", at: now } } });
  const addThank = (title, from) => { const tid = `th${Math.random().toString(36).slice(2, 8)}`; priv.thanks[tid] = { id: tid, itemId: "", title, from, at: Date.now(), done: false }; };
  for (const b of Object.values(data.brands)) b.sizeAt = now;
  const firstBrand = Object.values(data.brands)[0]; if (firstBrand) firstBrand.sizeAt = now - 86400000 * 75; // shows the reminder
  const emit = () => notify({ data: structuredClone(data), user, mine: new Set(mine), status: "ok", private: user?.isOwner ? structuredClone(priv) : null });
  const delay = () => new Promise((r) => setTimeout(r, 250));
  const m = (fn) => async (...a) => { await delay(); fn(...a); emit(); };
  return {
    mode: "demo",
    start(cb) { notify = cb; emit(); },
    refresh: async () => true,
    signInOwner: m(() => { user = { isOwner: true, email: [].concat(CONFIG.ownerEmail)[0] }; }),
    signOut: m(() => { user = null; }),
    claim: m((id, from = "") => { if (data.claims[id]?.h) throw new FriendlyError("Someone already claimed this one."); data.claims[id] = { h: "mine", at: Date.now() }; mine.add(id); if (from) priv.givers[id] = { from, at: Date.now() }; }),
    addGifted: m((item, from = "", link = "") => { data.gifted = data.gifted || {}; data.gifted[item.id] = { ...item, h: "mine", at: Date.now() }; mine.add(item.id); if (from) { addThank(item.what, from); priv.giftFrom[item.id] = { from, at: Date.now() }; } if (link) priv.giftLinks[item.id] = link; }),
    editGifted: m((item, link) => { const g = data.gifted?.[item.id]; if (!g || !(mine.has(item.id) || user?.isOwner)) throw new FriendlyError("Only the person who added it can change it."); Object.assign(g, { what: item.what, cat: item.cat, size: item.size }); if (link) priv.giftLinks[item.id] = link; else if (user?.isOwner && link === "") delete priv.giftLinks[item.id]; }),
    removeGifted: m((id) => { delete data.gifted?.[id]; mine.delete(id); delete priv.giftLinks[id]; delete priv.giftFrom[id]; }),
    deleteGifted: m((id) => { delete data.gifted?.[id]; delete priv.giftLinks[id]; delete priv.giftFrom[id]; }),
    clearGifted: m(() => { data.gifted = {}; priv.giftLinks = {}; priv.giftFrom = {}; }),
    unclaim: m((id) => { data.claims[id] = { h: null, at: Date.now() }; mine.delete(id); delete priv.givers[id]; }),
    resetClaim: m((id) => { data.claims[id] = { h: null, at: Date.now() }; mine.delete(id); delete priv.givers[id]; }),
    upsertItem: m((it) => { data.items[it.id] = { ...it, createdAt: data.items[it.id]?.createdAt ?? Date.now() }; }),
    deleteItem: m((id) => { delete data.items[id]; delete data.claims[id]; delete priv.givers[id]; }),
    receive: m((id) => {
      const it = data.items[id]; if (!it) return;
      if (priv.givers[id]) { addThank(it.title, priv.givers[id].from); delete priv.givers[id]; }
      if (it.category === "toy" || it.category === "other") {
        if (!Object.values(data.toys).some((t) => (t.category || "toy") === it.category && t.name.toLowerCase() === it.title.toLowerCase() && (t.brand || "").toLowerCase() === (it.brand || "").toLowerCase()))
          data.toys[`r_${id}`] = { id: `r_${id}`, category: it.category, name: it.title, brand: it.brand, type: it.type, image: it.image, url: it.url };
        delete data.items[id]; delete data.claims[id]; mine.delete(id); return;
      }
      const pn = it.printName || it.title;
      const match = Object.values(data.prints).find((x) => (x.brand || "").toLowerCase() === (it.brand || "").toLowerCase() && (x.printName || "").toLowerCase() === pn.toLowerCase());
      if (match) { if (it.type && !(match.types || []).includes(it.type)) match.types = [...(match.types || []), it.type]; match.outgrown = false; }
      else data.prints[`r_${id}`] = { id: `r_${id}`, brand: it.brand, printName: pn, types: it.type ? [it.type] : [], image: it.image, url: it.url };
      delete data.items[id]; delete data.claims[id]; mine.delete(id);
    }),
    upsertPrint: m((p) => { data.prints[p.id] = p; }),
    deletePrint: m((id) => { delete data.prints[id]; }),
    upsertToy: m((t) => { data.toys[t.id] = t; }),
    deleteToy: m((id) => { delete data.toys[id]; }),
    setFavoriteStyles: m((styles) => { data.favoriteStyles = styles; }),
    // Demo copies of the server's style-list actions (defaults come from app.js via the first edit).
    addType: m((cat, name) => { data.typeLists[cat] = [...demoList(cat), name]; }),
    renameType: m((cat, from, to) => {
      const eq = (v) => (v || "").toLowerCase() === from.toLowerCase();
      if (demoList(cat).some((t, i) => t.toLowerCase() === to.toLowerCase() && !eq(t))) throw new FriendlyError(`"${to}" is already in the list`);
      data.typeLists[cat] = demoList(cat).map((t) => (eq(t) ? to : t));
      for (const it of Object.values(data.items)) if ((it.category || "clothes") === cat && eq(it.type)) it.type = to;
      if (cat === "clothes") {
        for (const p of Object.values(data.prints)) if (p.types) p.types = p.types.map((t) => (eq(t) ? to : t));
        data.favoriteStyles = (data.favoriteStyles || []).map((t) => (eq(t) ? to : t));
      } else for (const t of Object.values(data.toys)) if ((t.category || "toy") === cat && eq(t.type)) t.type = to;
    }),
    deleteType: m((cat, name) => { data.typeLists[cat] = demoList(cat).filter((t) => t.toLowerCase() !== name.toLowerCase()); }),
    importBatch: m((prints, toys) => {
      const k = (...a) => a.map((x) => (x || "").toLowerCase()).join("|");
      for (const p of prints) {
        const match = Object.values(data.prints).find((x) => k(x.brand, x.printName) === k(p.brand, p.printName));
        if (match) match.types = [...new Set([...(match.types || []), ...(p.types || [])])];
        else { const id = "p_" + Math.random().toString(36).slice(2, 12); data.prints[id] = { id, ...p }; }
      }
      for (const t of toys) {
        if (Object.values(data.toys).some((x) => k(x.category || "toy", x.name, x.brand) === k(t.category, t.name, t.brand))) continue;
        const id = "t_" + Math.random().toString(36).slice(2, 12); data.toys[id] = { id, ...t };
      }
    }),
    setColors: m((colors) => { data.colors = colors; }),
    searchPhotos: async (kind, id) => {
      await delay();
      const rec = data[kind]?.[id];
      if (!rec) throw new FriendlyError("That isn't in the list anymore.");
      const name = rec.printName || rec.name || rec.title || rec.what || "";
      if (/nothing/i.test(name)) return { choices: [], searched: ["store", "web"], webConfigured: true };
      const shades = [["#F3DCD9", "#C98F95"], ["#E3E6D3", "#8E9A6F"], ["#EADFD3", "#B08F73"]];
      return { choices: shades.map(([bg, fg], k) => ({ image: img(bg, fg), url: `https://example.com/products/${encodeURIComponent(name.toLowerCase().replace(/\s+/g, "-"))}-${k + 1}`, title: `${name} ${["Zippy", "Romper", "Two-Piece"][k]}`, source: k ? "web" : "store" })), searched: ["store"], webConfigured: true };
    },
    setPhoto: m((kind, id, image, url) => { const r = data[kind]?.[id]; if (!r) throw new FriendlyError("That isn't in the list anymore."); r.image = image; if (url && !r.url && kind !== "gifted") r.url = url; }),
    subscribe: m((itemId, email) => {
      const it = data.items[itemId];
      if (!it) throw new FriendlyError("That item isn't on the list anymore.");
      if (it.stock !== "out") throw new FriendlyError("Good news: it looks available right now!");
      priv.alerts = priv.alerts || {};
      const l = priv.alerts[itemId] || [];
      if (!l.some((x) => x.e === email.toLowerCase())) priv.alerts[itemId] = [...l, { e: email.toLowerCase(), at: Date.now() }];
    }),
    setPins: m((items) => { data.pins = items; }),
    setLook: m((printId, colors, pattern) => { data.looks = data.looks || {}; if (colors.length || pattern !== null) data.looks[printId] = { colors, pattern }; else delete data.looks[printId]; }),
    setWarmth: m((printId, type, warmth) => { data.warmth = data.warmth || {}; const k = `${printId}|${type}`; if (warmth) data.warmth[k] = warmth; else delete data.warmth[k]; }),
    setObsessions: m((items) => { if (JSON.stringify(data.obsessions?.items || []) !== JSON.stringify(items)) data.obsessions = { items, updatedAt: Date.now() }; }),
    bulkCloset: m((kind, ids, op) => {
      const removed = {};
      for (const x of ids) {
        const r = data[kind][x]; if (!r) continue;
        if (op === "delete") { removed[x] = r; delete data[kind][x]; data.trash = { kind, at: Date.now(), records: removed }; }
        else if (op === "favorite") r.favorite = true; else if (op === "unfavorite") r.favorite = false;
        else if (op === "outgrown") r.outgrown = true; else if (op === "fits") r.outgrown = false;
      }
    }),
    upsertStyleFav: m((f) => { data.styleFavs = data.styleFavs || {}; data.styleFavs[f.id] = { ...f, createdAt: data.styleFavs[f.id]?.createdAt ?? Date.now() }; }),
    deleteStyleFav: m((id) => { delete data.styleFavs?.[id]; }),
    upsertFamilyItem: m((it) => { data.family = data.family || {}; data.family[it.id] = { ...it, createdAt: data.family[it.id]?.createdAt ?? Date.now() }; }),
    deleteFamilyItem: m((id) => { if (priv.givers[id]) { addThank(data.family[id]?.title || "A gift", priv.givers[id].from); delete priv.givers[id]; } delete data.family[id]; delete data.claims[id]; mine.delete(id); }),
    undoBulkDelete: m(() => { const t = data.trash; if (!t) return; for (const [k, r] of Object.entries(t.records)) if (!data[t.kind][k]) data[t.kind][k] = r; delete data.trash; }),
    confirmSizes: m(() => { for (const b of Object.values(data.brands)) b.sizeAt = Date.now(); }),
    upsertDraft: m((it) => { priv.drafts[it.id] = { ...it, createdAt: priv.drafts[it.id]?.createdAt ?? Date.now() }; }),
    deleteDraft: m((id) => { delete priv.drafts[id]; }),
    hideItem: m((id) => { if (data.claims[id]?.h) throw new FriendlyError("Someone already claimed this. Reset the claim first, then hide it."); const it = data.items[id]; if (!it) return; priv.drafts[id] = it; delete data.items[id]; delete data.claims[id]; }),
    showItem: m((id) => { const d = priv.drafts[id]; if (!d) return; data.items[id] = d; delete priv.drafts[id]; }),
    setThank: m((id, done) => { if (priv.thanks[id]) priv.thanks[id].done = done; }),
    deleteThank: m((id) => { delete priv.thanks[id]; }),
    addThank: m((title, from) => addThank(title, from)),
    setPlan: m((plan) => { data.plans = [...(data.plans || []).filter((p) => p.id !== plan.id), plan]; }),
    deletePlan: m((id) => { data.plans = (data.plans || []).filter((p) => p.id !== id); }),
    async findPhotos(ids) {
      await delay(); let found = 0;
      for (const id of ids) { const p = data.prints[id]; if (p && !p.image) { p.image = img("#EBD6D3", "#FFFFFF"); found++; } }
      emit(); return { found };
    },
    setRank: m((ids) => { data.rank = data.rank || {}; ids.forEach((x, i) => { data.rank[x] = i; }); }),
    setFit: m((printId, type, fit) => { data.fits = data.fits || {}; const k = `${printId}|${type}`; if (fit) data.fits[k] = { fit, at: Date.now() }; else delete data.fits[k]; }),
    async readColors(ids) {
      await delay(); const fams = [["pink", "cream"], ["green"], ["yellow", "brown"], ["blue", "white"], ["red", "pink"]];
      data.autoLooks = data.autoLooks || {};
      ids.forEach((id, i) => { data.autoLooks[id] = { colors: fams[i % fams.length], pattern: i % 2 === 0, at: Date.now() }; });
      emit(); return { checked: ids.length, read: ids.length };
    },
    async checkStock(ids) {
      await delay(); let found = 0;
      for (const id of ids) { const it = data.items[id]; if (it) { it.stock = it.id === "i1" ? "out" : "in"; it.stockAt = Date.now(); if (it.stock === "out") found++; } }
      emit(); return { found };
    },
    upsertBrand: m((b) => { const cur = data.brands[b.id]; const same = cur && cur.currentSize === b.currentSize && JSON.stringify(cur.styleSizes || []) === JSON.stringify(b.styleSizes || []); data.brands[b.id] = { ...b, sizeAt: same ? cur.sizeAt : Date.now() }; }),
    deleteBrand: m((id) => { delete data.brands[id]; }),
    async importLink(url) {
      await new Promise((r) => setTimeout(r, 500));
      return { url, title: "Ruffle Bubble Romper", printName: "Bunny Meadow", brand: "Little Sleepies", price: "$34", image: img("#F4D6D3", "#FFFFFF"), sizes: ["0–3M", "3–6M", "6–12M", "12–18M", "18–24M"] };
    },
  };
}
