// Reading colors from photos ("Fill in colors" on the outfits page).
const test = require("node:test");
const assert = require("node:assert");
const sharp = require("sharp");
const { lookFromImage } = require("../colors");
const { store, MAIN, call, logic } = require("./harness");

const svg = (body, bg = "#FFFFFF") => Buffer.from(`<svg xmlns='http://www.w3.org/2000/svg' width='600' height='600'><rect width='600' height='600' fill='${bg}'/>${body}</svg>`);
const shape = (fill) => `<path d='M150 120 L250 90 Q300 130 350 90 L450 120 L520 220 L450 260 L440 520 L160 520 L150 260 L80 220 Z' fill='${fill}'/>`;
const shade = `<defs><linearGradient id='g' x1='0' x2='1'><stop offset='0' stop-color='#000' stop-opacity='.18'/><stop offset='.5' stop-color='#000' stop-opacity='0'/><stop offset='1' stop-color='#000' stop-opacity='.22'/></linearGradient></defs>`;
const png = (b) => sharp(b).png().toBuffer();

test("solid colors on a studio background, shadows and all", async () => {
  assert.deepEqual(await lookFromImage(await png(svg(shade + shape("#F2A7B8") + shape("url(#g)")))), { colors: ["pink"], pattern: false });
  assert.deepEqual(await lookFromImage(await png(svg(shade + shape("#E8DCC6") + shape("url(#g)"), "#ECECEC"))), { colors: ["cream"], pattern: false });
  assert.deepEqual(await lookFromImage(await png(svg(shape("#22345A")))), { colors: ["navy"], pattern: false });
});

test("prints: stripes keep their white, dots keep their color, close-ups of fabric work", async () => {
  const stripes = `<defs><pattern id='s' width='40' height='40' patternUnits='userSpaceOnUse'><rect width='40' height='40' fill='#FFFFFF'/><rect width='40' height='18' fill='#F2A7B8'/></pattern></defs>`;
  const dots = (a, b) => `<defs><pattern id='d' width='36' height='36' patternUnits='userSpaceOnUse'><rect width='36' height='36' fill='${a}'/><circle cx='18' cy='18' r='7' fill='${b}'/></pattern></defs>`;
  const s = await lookFromImage(await png(svg(stripes + shape("url(#s)"), "#F7F7F7")));
  assert.ok(s.pattern && s.colors.includes("pink"));
  const d = await lookFromImage(await png(svg(dots("#EFE4D2", "#22345A") + shape("url(#d)"))));
  assert.deepEqual(d, { colors: ["cream", "navy"], pattern: true });
  const full = await lookFromImage(await png(svg(dots("#C8373B", "#FFFFFF") + `<rect width='600' height='600' fill='url(#d)'/>`)));
  assert.equal(full.colors[0], "red"); assert.equal(full.pattern, true);
  assert.deepEqual(await lookFromImage(await png(svg("", "#B9A6DA"))), { colors: ["purple"], pattern: false });
});

test("saving read colors: owner only, valid values, deleted prints skipped", async () => {
  const ctx = { isOwner: true, now: 1 };
  let { state } = logic.reduce(null, "init", {}, ctx);
  ({ state } = logic.reduce(state, "upsertPrint", { print: { id: "print_col00001", brand: "K", printName: "Mermaids", types: ["Zippy"] } }, ctx));
  store.docs = { [MAIN]: state };
  const looks = [{ id: "print_col00001", colors: ["blue", "purple"], pattern: true }, { id: "print_gone0001", colors: ["red"], pattern: false }];
  assert.equal((await call("setAutoLooks", { looks })).status, 403);
  assert.equal((await call("setAutoLooks", { looks }, { token: "owner" })).status, 200);
  assert.deepEqual(logic.publicView(store.docs[MAIN]).autoLooks.print_col00001.colors, ["blue", "purple"]);
  assert.equal(store.docs[MAIN].autoLooks.print_gone0001, undefined);
  assert.equal((await call("setAutoLooks", { looks: [{ id: "print_col00001", colors: ["teal"], pattern: true }] }, { token: "owner" })).status, 400);
  assert.equal((await call("readColors", { ids: ["print_col00001"] })).status, 403);
});
