/** Golden cases for pages_decks.rs (SD4.2): pages.ts, decks.ts (with deck.ts's cleaning and versions.ts). Made-up data only. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { DeckStore, deckTools } from "../../../packages/core/src/decks.js";
import { PAGE_ACTIONS, pagePrompt, Pages } from "../../../packages/core/src/pages.js";
import { cleanSlide, describeDeck } from "../../../packages/shared/src/deck.js";
import { writeGolden } from "../golden.mjs";

/* eslint-disable @typescript-eslint/no-explicit-any */
const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });
const NOW = 1_800_000_000_000;
mock.timers.enable({ apis: ["Date"], now: NOW });
const root = mkdtempSync(join(tmpdir(), "pages-"));
const result = <T>(p: Promise<T>) => p.then((ok) => ({ ok: ok ?? null }), (e: Error & { statusCode?: number }) => ({ status: e.statusCode ?? 500, message: e instanceof SyntaxError ? "The file is damaged." : e.message }));
const fill = (dir: string, files: Record<string, string>) => {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
};
const read = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : null);

// Pages.
const pagesDir = join(root, "pages");
const pages = new Pages(pagesDir);
const page = (id: string, updatedAt: string, content: string, extra: object = {}) => JSON.stringify({ id, title: `Made up ${id}`, content, createdAt: "2026-01-01T00:00:00.000Z", updatedAt, ...extra });
const files = {
  "b.json": page("b", "2026-03-01T00:00:00.000Z", "one two\nthree\u00a0four\ufefffive\u0085six"),
  "a.json": page("a", "2026-03-01T00:00:00.000Z", "", { extra: 1 }),
  "c.json": page("c", "2026-04-01T00:00:00.000Z", "  שלום   עולם  "),
  "damaged.json": "{",
  "empty.json": "",
  "bad name!.json": page("x", "2027-01-01T00:00:00.000Z", "x"),
  "note.txt": "x",
  "bare.json": JSON.stringify({ id: "bare", title: "No content" }),
  "null.json": "null",
  "undated.json": JSON.stringify({ id: "undated", title: "u", content: "x" }),
};
fill(pagesDir, files);
add("listPages", files, await pages.list());
for (const id of ["a", "none", "empty", "damaged", "../x", "", "x".repeat(65)]) add("page", { files, id }, await result(pages.get(id)));
for (const [old, save] of [
  [null, {}],
  [null, { title: "t".repeat(250), content: "body" }],
  [null, { title: "" }],
  [files["a.json"], { content: "new" }],
  [files["a.json"], { title: "Renamed" }],
  [JSON.stringify({ title: null, content: null }), {}],
  ["{", { title: "x" }],
  ["", { title: "x" }],
] as Array<[string | null, { title?: string; content?: string }]>) {
  fill(pagesDir, old === null ? {} : { "p1.json": old });
  const out = await result(pages.save({ id: "p1", ...save }));
  add("savePage", { old, save, now: NOW }, "ok" in out ? { ...out, text: read(join(pagesDir, "p1.json")) } : out);
}
const long = `${"a".repeat(12_000)}MIDDLE${"ב".repeat(12_000)}`;
for (const content of ["", "Some text.", long, "x".repeat(24_000)]) {
  for (const o of [{}, { action: "fix" }, { action: "nothing", instruction: "  do this  " }, { action: "constructor", instruction: "do this" }, { instruction: " " }, { selection: "part" }, { action: "translate", selection: "part" }, { selection: "" }]) {
    if (content.length > 100 && !("action" in o && o.action === "fix")) continue;
    add("prompt", { title: "Plan", content, ...o }, pagePrompt({ title: "Plan", content }, o));
  }
}
add("actions", null, Object.entries(PAGE_ACTIONS));

// Slides.
const slideCases: unknown[] = [
  null, "text", [], {},
  { id: "summary-1", layout: "two", title: "  Summary  ", bullets: [" First ", " ", 12, "Second\r\nline"], more: [" Next "], image: " https://example.test/slide.png ", notes: " Say this aloud " },
  { id: "bad/id", layout: "unknown", title: 123, bullets: "one", more: [" ", null], image: "data:image/svg+xml;base64,AAAA", notes: "\r\n " },
  { id: "a".repeat(40), title: "t".repeat(201), bullets: Array.from({ length: 14 }, (_, i) => `${i}`.padEnd(401, "x")), notes: "😀".repeat(2000), image: "data:image/webp;base64,AAAA" },
  { id: "a".repeat(41), image: "http://example.test/x.png" },
];
for (const raw of slideCases) add("clean", { raw }, cleanSlide(raw, "fallback"));
const decksDir = join(root, "decks");
const store = new DeckStore(decksDir);
const deckText = (id: string) => read(join(decksDir, `${id}.json`));
const deck = (id: string, updatedAt: string, extra: object = {}) => JSON.stringify({ id, title: `Deck ${id}`, theme: "paper", slides: [{ id: "one", layout: "title", title: "One", bullets: [] }, { id: "two", layout: "two", title: "Two", bullets: ["x", "y"], more: ["z"], notes: "n".repeat(300) }], rev: 0, updatedAt, ...extra });
const deckFiles = { "b.json": deck("b", "2026-02-01T00:00:00.000Z", { convId: "7" }), "a.json": deck("a", "2026-05-01T00:00:00.000Z"), "bad.json": "{", "bare.json": JSON.stringify({ id: "bare", title: "No slides" }), "null.json": "null" };
fill(decksDir, deckFiles);
add("listDecks", deckFiles, await store.list());
add("describe", JSON.parse(deckFiles["a.json"]), describeDeck(JSON.parse(deckFiles["a.json"])));
for (const id of ["a", "none", "bad", "no/no", "x".repeat(81)]) add("deck", { files: deckFiles, id }, await result(store.get(id)));
for (const p of [
  { title: "  New deck  " },
  { title: " ", theme: "ocean", slides: [{ title: "s" }, null] },
  { title: "t".repeat(130), theme: "nope", convId: "c1", slides: Array.from({ length: 82 }, () => ({})) },
  { title: "x", theme: "toString", convId: "" },
]) {
  fill(decksDir, {});
  const out = await store.create(p);
  add("create", { old: null, id: out.id, new: p, now: NOW }, { text: deckText(out.id), deck: out });
}
fill(decksDir, { "chat-7.json": deckFiles["b.json"] });
add("create", { old: deckFiles["b.json"], id: "chat-7", new: { title: "other", convId: "7" }, now: NOW }, { text: null, deck: await store.create({ title: "other", convId: "7" }) });

const versions = Array.from({ length: 20 }, (_, i) => ({ rev: i, at: "2026-01-01T00:00:00.000Z", slides: [], theme: "night", title: `v${i}`, ver: i + 1 }));
const olds = [deckFiles["a.json"], deck("a", "2026-05-01T00:00:00.000Z", { rev: 20, ver: 21, versions }), deck("a", "2026-05-01T00:00:00.000Z", { rev: 2, versions: versions.slice(0, 2), sealed: true })];
const change = async (fn: string, old: string | null, input: unknown, run: () => Promise<unknown>) => {
  fill(decksDir, old === null ? {} : { "a.json": old });
  const out = await result(run());
  add(fn, { old, input, now: NOW }, "ok" in out ? { text: deckText("a") } : out);
};
for (const old of [...olds, null]) {
  const rev = old === null ? 0 : (JSON.parse(old) as { rev: number }).rev;
  for (const save of [
    { rev, slides: [{ title: "new" }, { id: "keep", title: "k" }], title: " T ", theme: "forest" },
    { rev, slides: [], title: "  ", theme: "bad" },
    { rev: rev + 1, slides: [] },
    { rev, slides: "no" },
    { rev, slides: Array.from({ length: 90 }, () => ({})) },
  ]) await change("save", old, save, () => Promise.resolve().then(() => store.save("a", save)));
  for (const r of [0, 1, 99]) await change("restore", old, r, () => store.restore("a", r));
}
const huge = deck("a", "2026-05-01T00:00:00.000Z", { pad: "p".repeat(100) });
add("tooBig", null, await (async () => {
  fill(decksDir, { "a.json": huge });
  return result(store.update("a", (d) => void (d.title = "x".repeat(20 * 1024 * 1024))));
})());

// The chat's tool: a run of calls on one chat's deck.
const inputs: Array<Record<string, unknown>> = [
  {},
  { action: "write", title: " Trip ", theme: "sunset", slides: [{ id: "a", layout: "title", title: "A" }, { id: "b", title: "B", bullets: ["1"] }] },
  { action: "change", slide: { id: "b", title: "B2", notes: "say" } },
  { action: "change", slide: { id: "zz" } },
  { action: "change" },
  { action: "add", after: "a", slides: [{ title: "mid" }, {}] },
  { action: "add", slides: [{ id: "end" }] },
  { action: "add", slides: [] },
  { action: "add", slides: Array.from({ length: 80 }, () => ({})) },
  { action: "delete", ids: ["a", 5, null] },
  { action: "delete" },
  { action: "write", slides: [] },
  { action: "dance" },
  { action: 7 },
  { action: null },
  { action: "read", id: "other" },
  { action: "read", id: "missing" },
  { action: "read", id: "no/no" },
  { action: "add", id: "other", slides: [{ id: "n" }] },
  { action: "read", id: "chat-9" },
];
for (const [chatTitle, first] of [["My chat", undefined], ["", { action: "read", title: "Named" }]] as const) {
  fill(decksDir, { "other.json": deck("other", "2026-05-01T00:00:00.000Z") });
  const tool = deckTools(store, "9", () => chatTitle)[0]!;
  const out: unknown[] = [];
  const all = first ? [first, ...inputs.slice(0, 4)] : inputs;
  for (const input of all) out.push(await result(tool.run(input, {} as any).then((r) => (r as { output: string }).output)));
  add("tool", { conv: "9", chatTitle, other: deck("other", "2026-05-01T00:00:00.000Z"), inputs: all, now: NOW }, { out, text: deckText("chat-9") });
}
add("spec", null, deckTools(store, "9", () => "")[0]!.spec);

mock.timers.reset();
rmSync(root, { recursive: true, force: true });
writeGolden("pages-decks", cases);
