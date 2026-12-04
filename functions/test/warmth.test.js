// Outfit picker: the owner can correct how warm a piece is.
const test = require("node:test");
const assert = require("node:assert");
const { store, MAIN, call, logic } = require("./harness");

function setup() {
  const ctx = { isOwner: true, now: 1 };
  let { state } = logic.reduce(null, "init", {}, ctx);
  ({ state } = logic.reduce(state, "upsertPrint", { print: { id: "print_warm0001", brand: "Little Sleepies", printName: "Mermaids", types: ["Zippy", "Shorty"] } }, ctx));
  store.docs = { [MAIN]: state };
}

test("owner sets and clears a piece's warmth; everyone can read it", async () => {
  setup();
  assert.equal((await call("setWarmth", { printId: "print_warm0001", type: "Zippy", warmth: "warm" }, { token: "owner" })).status, 200);
  assert.equal(logic.publicView(store.docs[MAIN]).warmth["print_warm0001|Zippy"], "warm");
  assert.equal((await call("setWarmth", { printId: "print_warm0001", type: "Zippy", warmth: null }, { token: "owner" })).status, 200);
  assert.equal(logic.publicView(store.docs[MAIN]).warmth, undefined);
});

test("guests can't, and bad values are refused", async () => {
  setup();
  assert.equal((await call("setWarmth", { printId: "print_warm0001", type: "Zippy", warmth: "warm" })).status, 403);
  assert.equal((await call("setWarmth", { printId: "print_warm0001", type: "Zippy", warmth: "toasty" }, { token: "owner" })).status, 400);
  assert.equal((await call("setWarmth", { printId: "print_nope0001", type: "Zippy", warmth: "warm" }, { token: "owner" })).status, 404);
  assert.equal((await call("setWarmth", { printId: "print_warm0001", type: "", warmth: "warm" }, { token: "owner" })).status, 400);
  assert.equal((await call("setWarmth", { printId: "print_warm0001", type: "Zippy", warmth: "warm", x: 1 }, { token: "owner" })).status, 400);
  assert.equal(store.docs[MAIN].warmth, undefined);
});

test("owner sets a print's colors and print/solid; guests can't; bad values refused", async () => {
  setup();
  assert.equal((await call("setLook", { printId: "print_warm0001", colors: ["pink", "green"], pattern: true }, { token: "owner" })).status, 200);
  assert.deepEqual(logic.publicView(store.docs[MAIN]).looks.print_warm0001, { colors: ["pink", "green"], pattern: true });
  assert.equal((await call("setLook", { printId: "print_warm0001", colors: ["pink"], pattern: false })).status, 403);
  assert.equal((await call("setLook", { printId: "print_warm0001", colors: ["chartreuse"], pattern: false }, { token: "owner" })).status, 400);
  assert.equal((await call("setLook", { printId: "print_warm0001", colors: ["pink", "red", "blue", "navy"], pattern: false }, { token: "owner" })).status, 400);
  assert.equal((await call("setLook", { printId: "print_warm0001", colors: [], pattern: "yes" }, { token: "owner" })).status, 400);
  assert.equal((await call("setLook", { printId: "print_nope0001", colors: [], pattern: null }, { token: "owner" })).status, 404);
  assert.equal((await call("setLook", { printId: "print_warm0001", colors: [], pattern: null }, { token: "owner" })).status, 200);
  assert.equal(logic.publicView(store.docs[MAIN]).looks, undefined);
});

test("owner marks a piece too small or too big, and can undo", async () => {
  setup();
  assert.equal((await call("setFit", { printId: "print_warm0001", type: "Zippy", fit: "small" })).status, 403);
  assert.equal((await call("setFit", { printId: "print_warm0001", type: "Zippy", fit: "small" }, { token: "owner" })).status, 200);
  assert.equal(logic.publicView(store.docs[MAIN]).fits["print_warm0001|Zippy"].fit, "small");
  assert.equal((await call("setFit", { printId: "print_warm0001", type: "Zippy", fit: "huge" }, { token: "owner" })).status, 400);
  assert.equal((await call("setFit", { printId: "print_warm0001", type: "Zippy", fit: null }, { token: "owner" })).status, 200);
  assert.equal(logic.publicView(store.docs[MAIN]).fits, undefined);
});
