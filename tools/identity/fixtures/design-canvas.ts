/** Golden fixtures of the design canvas, for tests/design_canvas.rs (SD5.2). All made up. */
import { applyBoardNotes, boardHtml, diffRenders, emptyCanvas, mergeCanvas, notePlace, readCanvas, type Canvas, type MergeBoard } from "../../../packages/core/src/design-canvas.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
let seed = 41;
const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
const one = <T>(a: readonly T[]): T => a[rand(a.length)]!;
const some = <T>(a: readonly T[], max: number): T[] => Array.from({ length: rand(max + 1) }, () => one(a));
const add = (fn: string, i: unknown, o: unknown) => cases.push({ fn, i, o });

const NAMES = ["A.dc.html", "B.dc.html", "CPhone.dc.html", "D.dc.html", "E.dc.html.bak", "לוח.dc.html"];
const TITLES = ["T", "לוח <\"&\">", "a & b", ""];

add("empty", null, emptyCanvas());
for (const text of ["", "  \n\u00a0", "{}", "[]", "null", "0", "\"x\"", "true", "{\"v\":2,\"boards\":null,\"extra\":[1]}", "{\"order\":[\"a\"],\"notes\":{},\"z\":1}", "{\"noteOrder\":null,\"boards\":{}}", "{\"z\":41.0,\"b\":1e3,\"10\":-0.0,\"2\":[1.50,{\"a\":1,\"a\":2}]}"]) {
  let ok: unknown = null, error: string | null = null;
  try {
    ok = readCanvas(text);
  } catch (e) {
    error = (e as Error).message;
  }
  add("read", text, { ok, error });
}
for (let n = 0; n < 20; n++) {
  const i = { title: one(TITLES), w: one([1200, 390]), h: one([800, 844, 6000]), png: one(["", "AAAA"]), locale: one(["he", "en"] as const) };
  add("html", i, boardHtml(i.title, i.w, i.h, i.png, i.locale));
}
for (let n = 0; n < 60; n++) {
  const boards = () => Object.fromEntries(some(NAMES, 4).map((name) => [name, { hash: one(["1", "2"]), title: one(["a", "b"]) }]));
  const before = boards(), now = boards();
  add("diff", { before, now }, diffRenders(before as never, now));
}
const canvas = (): Canvas => {
  const c = rand(4) ? emptyCanvas() : readCanvas(JSON.stringify({ custom: { a: [1, 2.5] }, v: 9 }));
  for (const name of some(NAMES, 4)) {
    c.boards[name] = { x: rand(4) * 700, y: rand(4) * 600, w: one([390, 1200, 100]), h: one([800, 844, 200]), title: one(TITLES), ...(rand(5) ? {} : { extra: 1 }) };
    if (!c.order.includes(name)) c.order.push(name);
  }
  for (const id of some(["mk-newest0", "mk-newest1", "dg-g1", "dn-A", "dn-CPhone", "free"], 3)) {
    c.notes[id] = { x: 1, y: 2, w: 3, text: "old" };
    if (rand(3) && !c.noteOrder.includes(id)) c.noteOrder.push(id);
  }
  return c;
};
const boardNotes = () => Object.fromEntries(some(NAMES, 3).map((n) => [n, one(["", "  ", "fix this ", "שנה"])]));
for (let n = 0; n < 250; n++) {
  const c = canvas();
  const boards: MergeBoard[] = [...new Set(some(NAMES, 5))].map((name) => ({ name, title: one(TITLES), group: one(["g1", "g2", "משחקים"]), w: one([390, 1200, 2000]), h: one([800, 844]) }));
  const names = [...boards.map((b) => b.name), "Gone.dc.html", "A.dc.html"];
  const added = some(names, 2), changed = some(names, 2), notes = boardNotes();
  const merged = mergeCanvas(c, boards, { added, changed }, notes);
  add("merge", { c, boards, added, changed, notes }, merged);
  if (n % 3 === 0) {
    const second = boardNotes();
    add("notes", { c: merged, notes: second }, applyBoardNotes(merged, second));
    const name = one(Object.keys(merged.boards));
    if (name) add("place", { c: merged, name, h: one([300, 10, 900]) }, null);
    if (name) (cases.at(-1) as { i: { h: number }; o: unknown }).o = notePlace(merged, name, (cases.at(-1) as { i: { h: number } }).i.h);
  }
}
writeGolden("design-canvas", cases);
