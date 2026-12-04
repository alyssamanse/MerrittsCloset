// Merritt's Closet API — the ONLY way anything gets written.
// Firestore rules deny every client write; this function uses the Admin SDK.
//
// Deploy settings (Cloud Run functions console):
//   entry point: api · Node.js 22 · max instances: 1 · concurrency: 20
//   memory: 256 MiB · timeout: 30 s · allow unauthenticated invocations
//
// Every request passes, in order:
//   1. origin + method + size checks       (cheap rejects, no Firestore)
//   2. per-IP rate limit                   (no Firestore)
//   3. App Check token                      (no Firestore)
//   4. owner ID token for owner actions     (no Firestore)
//   5. action rate limit                    (no Firestore)
//   6. validation + change: reads the list (and the owner-only private doc) and
//      writes only what changed, in one transaction

const functions = require("@google-cloud/functions-framework");
const admin = require("firebase-admin");
const { reduce, sizeForStyle, brandKey, MAX_STOCK_RESULTS, reducePrivate, PRIVATE_ACTIONS, publicView, Limiter, RATES, ApiError, GUEST_ACTIONS, OWNER_ACTIONS } = require("./logic");
const crypto = require("crypto");
const { importLink, checkStock } = require("./importer");
const { findPhotoChoices } = require("./photos");
const { lookFromUrl } = require("./colors");
const { sendDueAlerts, buildClaimEmail, resendSend } = require("./alerts");
const { OAuth2Client } = require("google-auth-library");

const ENV = {
  wishlistId: process.env.WISHLIST_ID || "",
  // One or more owner Google accounts, comma-separated (e.g. a list run by two people).
  ownerEmails: (process.env.OWNER_EMAIL || "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean),
  ownerUid: process.env.OWNER_UID || "",                 // optional: pin to one account once known
  requireAppCheck: process.env.REQUIRE_APP_CHECK === "true",
  origins: (process.env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean),
  // Daily check: only Cloud Scheduler, signing in as this service account, may start it.
  cronEmail: process.env.CRON_SA || "closet-scheduler@merrittscloset-4d74f.iam.gserviceaccount.com",
  cronAudience: process.env.CRON_AUDIENCE || "https://closet-api-767635696368.us-central1.run.app/cron/daily",
  resendKey: process.env.RESEND_API_KEY || "",
  babyName: process.env.BABY_NAME || "Merritt",
  // Email the list owner when a gift is claimed. Unset = off (Luca's list leaves it unset).
  claimEmailTo: (process.env.CLAIM_EMAIL_TO || "").trim(),
};
// Claim emails are capped per day so a prank can't flood the inbox (or the Resend quota).
const CLAIM_EMAILS_PER_DAY = 20;
const claimMail = { day: "", sent: 0 };
async function emailClaim(state, payload, now) {
  if (!ENV.claimEmailTo || !ENV.resendKey) return;
  const day = new Date(now).toISOString().slice(0, 10);
  if (claimMail.day !== day) Object.assign(claimMail, { day, sent: 0 });
  if (claimMail.sent >= CLAIM_EMAILS_PER_DAY) return;
  const id = payload.itemId;
  const item = state.items?.[id] || state.family?.[id];
  if (!item) return;
  const fam = state.family?.[id];
  const msg = buildClaimEmail({ ...item, id, forName: fam ? fam.person || fam.for || "" : "" }, String(payload.from || "").trim().slice(0, 40), ENV.babyName);
  claimMail.sent++;
  // Waits at most 4s so a slow email service never holds up the guest.
  await Promise.race([
    resendSend({ key: ENV.resendKey, to: ENV.claimEmailTo, ...msg, idem: `claim-${id}-${state.claims[id]?.at || now}` }),
    new Promise((r) => setTimeout(r, 4000)),
  ]).catch(() => {});
}
const CRON_ITEMS = 150, CRON_PARALLEL = 6, CRON_BUDGET_MS = 240000;
const oidc = new OAuth2Client();
const MAX_BODY = 16 * 1024;
const LOOKUP_MAX = 10;
const COLOR_MAX = 24; // photos per "Fill in colors" call

if (!admin.apps.length) admin.initializeApp();
const db = admin.firestore();
const limiter = new Limiter();

function clientIp(req) {
  // Cloud Run appends the connecting address as the LAST X-Forwarded-For entry;
  // earlier entries can be forged, so they're ignored. Best effort only —
  // the global guest-write cap is the real ceiling.
  const xff = (req.get("x-forwarded-for") || "").split(",").map((s) => s.trim()).filter(Boolean);
  return xff[xff.length - 1] || req.ip || "unknown";
}

function limit(key, perMinute) {
  const wait = limiter.take(key, perMinute);
  if (wait) { const e = new ApiError(429, "Too many requests — please wait a moment."); e.retryAfter = wait; throw e; }
}

async function checkAppCheck(req) {
  const token = req.get("X-Firebase-AppCheck");
  if (!token) {
    if (ENV.requireAppCheck) throw new ApiError(401, "Please refresh the page and try again.");
    console.warn("app-check: missing token (not enforced)");
    return;
  }
  try {
    await admin.appCheck().verifyToken(token);
  } catch {
    if (ENV.requireAppCheck) throw new ApiError(401, "Please refresh the page and try again.");
    console.warn("app-check: invalid token (not enforced)");
  }
}

async function isOwner(req) {
  const raw = (req.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!raw) return false;
  let t;
  try { t = await admin.auth().verifyIdToken(raw, true); } catch { throw new ApiError(401, "Please sign in again."); }
  const ok =
    ENV.ownerEmails.includes((t.email || "").toLowerCase()) &&
    t.email_verified === true &&
    t.firebase?.sign_in_provider === "google.com" &&
    (!ENV.ownerUid || t.uid === ENV.ownerUid);
  return ok;
}

const trim = (s, n) => (typeof s === "string" ? s.slice(0, n) : "");

// Stock for a set of wishlist items: sold out unless a size she can wear is available
// (the item's own size, or bigger if "bigger size OK"; else her brand size or bigger).
async function stockResults(doc, recs) {
  const brandOf = (name) => Object.values(doc.brands || {}).find((b) => brandKey(b.name) === brandKey(name));
  return Promise.all(recs.map(async (r) => ({
    id: r.id,
    stock: await checkStock(r.url, r.size || sizeForStyle(brandOf(r.brand), r.type, r.title), { orBigger: !r.size || !!r.sizeFlexible }).catch(() => "unknown"),
  })));
}
async function saveStock(ref, results, at) {
  for (let i = 0; i < results.length; i += MAX_STOCK_RESULTS) {
    const part = results.slice(i, i + MAX_STOCK_RESULTS);
    await db.runTransaction(async (tx) => {
      const s2 = await tx.get(ref);
      const { state, changed } = reduce(s2.exists ? s2.data() : null, "setStock", { results: part, at }, { isOwner: true, now: at });
      if (changed) tx.set(ref, { ...state, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
    }, { maxAttempts: 3 });
  }
}
const alertRefs = () => { const ref = db.collection("wishlists").doc(ENV.wishlistId); return { ref, privRef: ref.collection("private").doc("owner") }; };
const runAlerts = () => sendDueAlerts({ db, ...alertRefs(), key: ENV.resendKey, babyName: ENV.babyName })
  .catch((e) => { console.error("alerts failed", e); return { sent: 0, error: true }; });

// POST /cron/daily — Cloud Scheduler, once a day: check every unclaimed wishlist link, then email
// anyone waiting for something that's back. Authenticated by a Google-signed ID token for one
// specific service account; there is no other way in.
async function cronDaily(req, res) {
  try {
    if (req.method !== "POST") throw new ApiError(405, "POST only");
    const raw = (req.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    if (!raw) throw new ApiError(401, "Not allowed");
    let p;
    try { p = (await oidc.verifyIdToken({ idToken: raw, audience: ENV.cronAudience })).getPayload(); } catch { throw new ApiError(401, "Not allowed"); }
    if (!p || p.email !== ENV.cronEmail || p.email_verified !== true) throw new ApiError(403, "Not allowed");
    if (!ENV.wishlistId) throw new ApiError(503, "Not configured");
    const { ref } = alertRefs();
    const snap = await ref.get();
    if (!snap.exists) return res.json({ ok: true, checked: 0 });
    const doc = snap.data();
    // Oldest checks first, so a list too long for one run still gets fully covered over a few days.
    const recs = Object.values(doc.items || {}).filter((r) => r.url && !doc.claims?.[r.id]?.h)
      .sort((a, b) => (a.stockAt || 0) - (b.stockAt || 0)).slice(0, CRON_ITEMS);
    const started = Date.now(), results = [];
    for (let i = 0; i < recs.length && Date.now() - started < CRON_BUDGET_MS; i += CRON_PARALLEL) {
      results.push(...await stockResults(doc, recs.slice(i, i + CRON_PARALLEL)));
    }
    await saveStock(ref, results, Date.now());
    const alerts = await runAlerts();
    console.log(`daily check: ${results.length} checked, ${alerts.sent || 0} alerts sent`);
    return res.json({ ok: true, checked: results.length, out: results.filter((r) => r.stock === "out").length, alerts });
  } catch (e) {
    const status = e.status || 500;
    if (status >= 500) console.error(e); else console.warn(`cron rejected ${status}: ${e.message}`);
    return res.status(status).json({ ok: false, error: e.status ? e.message : "Something went wrong" });
  }
}

functions.http("api", async (req, res) => {
  if (req.path === "/cron/daily") return cronDaily(req, res);
  const origin = req.get("Origin") || "";
  const allowed = ENV.origins.includes(origin);
  if (allowed) {
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Vary", "Origin");
    res.set("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Firebase-AppCheck");
    res.set("Access-Control-Allow-Methods", "POST");
    res.set("Access-Control-Max-Age", "3600");
  }
  if (req.method === "OPTIONS") return res.status(allowed ? 204 : 403).send("");

  try {
    if (!ENV.wishlistId || !ENV.ownerEmails.length) throw new ApiError(503, "The wishlist isn't configured yet.");
    if (!allowed) throw new ApiError(403, "Not allowed from this site.");
    if (req.method !== "POST") throw new ApiError(405, "POST only");
    if (Number(req.get("content-length") || 0) > MAX_BODY || Buffer.byteLength(JSON.stringify(req.body || {})) > MAX_BODY) {
      throw new ApiError(413, "That's too much data.");
    }

    limit(`ip:${clientIp(req)}`, RATES.perIp);
    await checkAppCheck(req);

    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError(400, "Bad request");
    for (const k of Object.keys(body)) if (k !== "action" && k !== "payload") throw new ApiError(400, `Unexpected field "${k}"`);
    const { action, payload } = body;
    if (typeof action !== "string") throw new ApiError(400, "Missing action");
    const owner = await isOwner(req);

    if (action === "import") {
      if (!owner) throw new ApiError(403, "Only the owner can import links.");
      limit("imports", RATES.imports);
      const r = await importLink(payload?.url);
      return res.json({
        ok: true,
        product: {
          url: trim(r.url, 600), title: trim(r.title, 120), brand: trim(r.brand, 60), printName: trim(r.printName, 80),
          price: trim(r.price, 20), image: trim(r.image, 600),
          sizes: (r.sizes || []).slice(0, 30).map((s) => trim(s, 20)),
          fromArchive: !!r.fromArchive,
        },
      });
    }

    // Find Photos search: up to 3 photo choices for one record. Reads only; saving is "setPhoto".
    if (action === "searchPhotos") {
      if (!owner) throw new ApiError(403, "Only the owner can do that.");
      limit("lookups", RATES.lookups);
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new ApiError(400, "Bad request");
      for (const k of Object.keys(payload)) if (k !== "kind" && k !== "id") throw new ApiError(400, `Unexpected field "${k}"`);
      const kind = { prints: "prints", items: "items", toys: "toys", gifted: "gifted" }[payload.kind];
      if (!kind || typeof payload.id !== "string" || !/^[A-Za-z0-9_-]{2,40}$/.test(payload.id)) throw new ApiError(400, "Bad request");
      const snap = await db.collection("wishlists").doc(ENV.wishlistId).get();
      if (!snap.exists) throw new ApiError(404, "This wishlist isn't set up yet.");
      const doc = snap.data();
      const rec = doc[kind]?.[payload.id];
      if (!rec) throw new ApiError(404, "That isn't in the list anymore.");
      const name = kind === "prints" ? rec.printName : kind === "toys" ? rec.name : kind === "gifted" ? rec.what : rec.printName || rec.title;
      const brandRec = Object.values(doc.brands || {}).find((b) => brandKey(b.name) === brandKey(rec.brand));
      let link = rec.url || "";
      if (kind === "gifted") {
        // A guest's link lives only in the owner-only private doc. No link, no lookup.
        const ps = await db.collection("wishlists").doc(ENV.wishlistId).collection("private").doc("owner").get();
        link = (ps.exists && ps.data().giftLinks?.[payload.id]) || "";
        if (!link) throw new ApiError(400, "This one has no link to pull a photo from.");
      }
      const r = await findPhotoChoices({ brand: rec.brand || "", name: name || "", url: link, site: brandRec?.site || "" }, { key: process.env.BRAVE_API_KEY || "" });
      return res.json({
        ok: true,
        choices: r.choices.map((c) => ({ image: trim(c.image, 600), url: trim(c.url, 600), title: trim(c.title, 120), source: c.source })),
        searched: r.searched, webConfigured: r.webConfigured,
      });
    }

    // Owner-only: read the main colors from each print's photo ("Fill in colors" on the outfits page).
    // Up to COLOR_MAX photos per call, 6 at a time, 9 s each; the results are saved in one write.
    if (action === "readColors") {
      if (!owner) throw new ApiError(403, "Only the owner can do that.");
      limit("colors", RATES.colors);
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new ApiError(400, "Bad request");
      for (const k of Object.keys(payload)) if (k !== "ids") throw new ApiError(400, `Unexpected field "${k}"`);
      const ids = payload.ids;
      if (!Array.isArray(ids) || !ids.length || ids.length > COLOR_MAX || !ids.every((x) => typeof x === "string" && /^[A-Za-z0-9_-]{2,40}$/.test(x))) throw new ApiError(400, `Send 1 to ${COLOR_MAX} ids`);
      const ref = db.collection("wishlists").doc(ENV.wishlistId);
      const snap = await ref.get();
      if (!snap.exists) throw new ApiError(404, "This wishlist isn't set up yet.");
      const prints = ids.map((x) => snap.data().prints?.[x]).filter((r) => r && /^https:/i.test(r.image || ""));
      const looks = [];
      for (let i = 0; i < prints.length; i += 6) {
        looks.push(...(await Promise.all(prints.slice(i, i + 6).map(async (r) => {
          try { const l = await lookFromUrl(r.image); return { id: r.id, colors: l.colors, pattern: l.pattern }; }
          catch { return { id: r.id, colors: [], pattern: null, failed: true }; }
        }))));
      }
      const result = await db.runTransaction(async (tx) => {
        const s2 = await tx.get(ref);
        const { state, changed } = reduce(s2.exists ? s2.data() : null, "setAutoLooks", { looks }, { isOwner: true, now: Date.now() });
        if (changed) tx.set(ref, { ...state, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
        return state;
      }, { maxAttempts: 3 });
      return res.json({ ok: true, checked: prints.length, read: looks.filter((l) => !l.failed).length, data: publicView(result) });
    }

    // Owner-only lookups that read store pages, then save what they found in one write.
    // At most LOOKUP_MAX pages per call (fetched in parallel, 9 s timeout each) and 8 calls a minute.
    if (action === "findPhotos" || action === "checkStock") {
      if (!owner) throw new ApiError(403, "Only the owner can do that.");
      limit("lookups", RATES.lookups);
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new ApiError(400, "Bad request");
      for (const k of Object.keys(payload)) if (k !== "ids") throw new ApiError(400, `Unexpected field "${k}"`);
      const ids = payload.ids;
      if (!Array.isArray(ids) || !ids.length || ids.length > LOOKUP_MAX || !ids.every((x) => typeof x === "string" && /^[A-Za-z0-9_-]{8,40}$/.test(x))) {
        throw new ApiError(400, `Send 1 to ${LOOKUP_MAX} ids`);
      }
      const ref = db.collection("wishlists").doc(ENV.wishlistId);
      const snap = await ref.get();
      if (!snap.exists) throw new ApiError(404, "This wishlist isn't set up yet.");
      const doc = snap.data();
      const recs = ids.map((x) => (action === "findPhotos" ? doc.prints : doc.items)?.[x]).filter((r) => r && r.url);
      let reduceAction, reducePayload, found = 0;
      if (action === "findPhotos") {
        const images = (await Promise.all(recs.map(async (r) => {
          // Each lookup gets 24 s (live page, then the Wayback Machine) so the call ends inside Cloud Run's 30 s limit.
          const deadline = new Promise((res) => setTimeout(() => res(null), 24000));
          try { const p = await Promise.race([importLink(r.url), deadline]); return p?.image ? { id: r.id, image: trim(p.image, 600) } : null; } catch { return null; }
        }))).filter(Boolean);
        found = images.length;
        reduceAction = "setImages"; reducePayload = { images };
      } else {
        // Sold out unless a size she can wear is available: the item's own size (or bigger, if
        // "bigger size OK"), else her current size for that brand or bigger.
        const results = await stockResults(doc, recs);
        found = results.filter((r) => r.stock === "out").length;
        reduceAction = "setStock"; reducePayload = { results, at: Date.now() };
      }
      const result = await db.runTransaction(async (tx) => {
        const s2 = await tx.get(ref);
        const prev = s2.exists ? s2.data() : null;
        const { state, changed } = reduce(prev, reduceAction, reducePayload, { isOwner: true, now: Date.now() });
        if (changed) tx.set(ref, { ...state, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
        return state;
      }, { maxAttempts: 3 });
      if (action === "checkStock") await runAlerts(); // anything back in stock emails its waiting list
      return res.json({ ok: true, checked: recs.length, found, data: publicView(result) });
    }

    const ref = db.collection("wishlists").doc(ENV.wishlistId);
    // Owner-only private doc (gifter names, thank-you list). Firestore rules deny
    // every client read/write of subcollections, so only this API can reach it.
    const privRef = ref.collection("private").doc("owner");
    const newId = () => crypto.randomBytes(10).toString("hex");

    if (PRIVATE_ACTIONS.has(action)) {
      if (!owner) throw new ApiError(403, "Only the owner can do that.");
      limit("owner-writes", RATES.ownerWrites);
      const priv = await db.runTransaction(async (tx) => {
        const ps = await tx.get(privRef);
        const prevPriv = ps.exists ? ps.data() : null;
        if (action === "getPrivate") return prevPriv;
        const { priv: next, changed } = reducePrivate(prevPriv, action, payload, { isOwner: true, now: Date.now(), newId });
        if (changed) tx.set(privRef, next);
        return next;
      }, { maxAttempts: 3 });
      return res.json({ ok: true, private: priv || { givers: {}, thanks: {}, drafts: {}, giftLinks: {} } });
    }

    if (action === "subscribe") limit(`subscribe:${clientIp(req)}`, RATES.subscribePerIp);
    if (action === "addGifted") limit(`gifted:${clientIp(req)}`, RATES.giftedPerIp); // edits can't add entries; the overall guest-writes limit covers them
    if (GUEST_ACTIONS.has(action)) limit("guest-writes", RATES.guestWrites);
    else if (OWNER_ACTIONS.has(action)) {
      if (!owner) throw new ApiError(403, "Only the owner can do that.");
      limit("owner-writes", RATES.ownerWrites);
    } else throw new ApiError(400, "Unknown action");

    // The wishlist id comes from server config, never from the request,
    // so a caller cannot point this at any other document.
    // Only actions that can touch gifter names read the private doc.
    const touchesPrivate = ["claim", "unclaim", "resetClaim", "deleteItem", "receive", "deleteFamilyItem", "hideItem", "showItem", "subscribe", "addGifted", "editGifted", "removeGifted", "deleteGifted", "clearGifted"].includes(action);
    const out = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const ps = touchesPrivate ? await tx.get(privRef) : null;
      const prev = snap.exists ? snap.data() : null;
      if (prev && prev.visibility !== "public" && !owner) throw new ApiError(404, "This wishlist isn't available.");
      const now = Date.now();
      // "from" (a gifter's name) is validated by reduce but stored only in the private doc.
      const prevPriv = ps?.exists ? ps.data() : null;
      const { state, changed } = reduce(prev, action, payload, { isOwner: owner, now, priv: prevPriv });
      let priv = null;
      if (touchesPrivate) {
        const r = reducePrivate(prevPriv, action, payload, { prevPublic: prev, nextPublic: state, publicChanged: changed, isOwner: owner, now, newId });
        priv = r.priv;
        if (r.changed) tx.set(privRef, r.priv);
      }
      if (changed) tx.set(ref, { ...state, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
      return { state, priv, changed };
    }, { maxAttempts: 3 });
    if (action === "claim" && out.changed) await emailClaim(out.state, payload, Date.now());

    // Gifter names go back only to the owner; guests get the public view only.
    res.json({ ok: true, data: publicView(out.state), ...(owner && out.priv && { private: out.priv }) });
  } catch (e) {
    const status = e.status || 500;
    if (e.retryAfter) res.set("Retry-After", String(e.retryAfter));
    if (status >= 500) console.error(e);
    else console.warn(`rejected ${status}: ${e.message}`);
    res.status(status).json({ ok: false, error: e.status ? e.message : "Something went wrong — try again later." });
  }
});
