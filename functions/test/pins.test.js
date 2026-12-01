// Links pinned to the top of the wishlist.
const test = require("node:test");
const assert = require("node:assert");
const { store, MAIN, call, logic } = require("./harness");

function setup() {
  const { state } = logic.reduce(null, "init", {}, { isOwner: true, now: 1 });
  store.docs = { [MAIN]: state };
}
const pin = (id, o = {}) => ({ id, title: "Merritt's 529", note: "A gift for her future", url: "https://www.ugift529.com/gift/ABC123", ...o });

test("owners can pin up to 3 links; everyone sees them", async () => {
  setup();
  const r = await call("setPins", { items: [pin("pin_aaaa0001")] }, { token: "owner" });
  assert.equal(r.status, 200);
  assert.equal(store.docs[MAIN].pins[0].url, "https://www.ugift529.com/gift/ABC123");
  assert.equal(logic.publicView(store.docs[MAIN]).pins.length, 1);
  assert.equal((await call("setPins", { items: [1, 2, 3, 4].map((n) => pin(`pin_aaaa000${n}`)) }, { token: "owner" })).status, 400);
  assert.equal((await call("setPins", { items: [] }, { token: "owner" })).status, 200);
  assert.equal(logic.publicView(store.docs[MAIN]).pins, undefined);
});

test("guests can't pin, and links must be real web addresses", async () => {
  setup();
  assert.equal((await call("setPins", { items: [pin("pin_bbbb0001")] })).status, 403);
  assert.equal((await call("setPins", { items: [pin("pin_bbbb0001", { url: "javascript:alert(1)" })] }, { token: "owner" })).status, 400);
  assert.equal((await call("setPins", { items: [pin("pin_bbbb0001", { url: "" })] }, { token: "owner" })).status, 400);
  assert.equal((await call("setPins", { items: [pin("pin_bbbb0001", { title: "" })] }, { token: "owner" })).status, 400);
  assert.equal((await call("setPins", { items: [pin("pin_bbbb0001", { extra: 1 })] }, { token: "owner" })).status, 400);
  assert.equal(store.docs[MAIN].pins, undefined);
});

test("a pin can be an email link to one address", async () => {
  setup();
  assert.equal((await call("setPins", { items: [pin("pin_cccc0001", { title: "Write Merritt a note", url: "mailto:Merritt@Example.com" })] }, { token: "owner" })).status, 200);
  assert.equal(store.docs[MAIN].pins[0].url, "mailto:merritt@example.com");
  for (const bad of ["mailto:a@example.com?bcc=x@evil.com", "mailto:a@example.com,b@example.com", "mailto:", "mailto:not-an-email"])
    assert.equal((await call("setPins", { items: [pin("pin_cccc0001", { url: bad })] }, { token: "owner" })).status, 400, bad);
});
