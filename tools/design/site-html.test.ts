import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectGroups, scrub, versionImports, waitingIds } from "./publish-site.js";
import { buildThumbs, thumbPath, type SharpSiteLike } from "./site-thumbs.js";
import { canvasIndex, canvasIndexJson, formatDate, renderIndexHtml } from "./site-html.js";
import { newestFirst, unitLayout } from "./site/canvas-math.js";

/** Two categories: one with three boards (two of them a redesign pair), one with two. */
function sample(): ReturnType<typeof collectGroups> {
  const dates: Record<string, string> = { A: "2026-12-01T10:00:00Z", Old: "2026-11-01T10:00:00Z", New: "2026-12-06T19:40:00Z", X: "2026-12-02T10:00:00Z", Y: "2026-11-20T10:00:00Z" };
  return collectGroups(
    [
      { file: "agents.json", json: { group: "סוכנים · Agents", boards: [{ id: "A", title: "לוח <א>", titleEn: "Board \"A\"", route: "#/a" }, { id: "Old", title: "ישן", route: "#/o" }, { id: "New", title: "חדש", titleEn: "New look", route: "#/o", replaces: "Old" }] } },
      { file: "chat.json", json: { group: "צ'אט · Chat", boards: [{ id: "X", title: "איקס", route: "#/x", viewports: ["phone"] }, { id: "Y", title: "וואי", route: "#/y" }] } },
    ],
    () => true,
    "https://x.test/design",
    (_f, id) => dates[id],
  );
}

test("index.html is only the frame: ONE empty world for every category, a jump chip per category, no board markup", () => {
  const html = renderIndexHtml(sample());
  assert.equal((html.match(/<section class="world"/g) ?? []).length, 1);
  assert.match(html, /<section class="world" id="world"/);
  assert.match(html, /<a class="tab" href="#c-agents" data-cat="agents">/);
  assert.equal((html.match(/<a class="tab"/g) ?? []).length, 2);
  assert.doesNotMatch(html, /<article|class="ab |img\//);
  assert.match(html, /<div class="flow"><\/div><\/section>/);
  assert.match(html, /data-index="boards-index\.json"/);
  // Tab counts leave out the old board.
  assert.match(html, /data-cat="agents"><span dir="auto">סוכנים · Agents<\/span> <span class="n">2<\/span>/);
  assert.match(html, /<a class="top-new" href="#b-New">/);
});

test("index.html stays small however many boards there are", () => {
  const boards = Array.from({ length: 600 }, (_, i) => ({ id: `B${i}`, title: `לוח ${i}`, titleEn: `Board ${i}`, route: `#/b${i}` }));
  const groups = collectGroups([{ file: "big.json", json: { group: "Big", boards } }], () => true, "https://x.test/design");
  assert.ok(renderIndexHtml(groups).length < 6000);
  assert.equal(canvasIndex(groups).cats[0]!.boards.length, 600);
});

test("the boards index: every shown board once, the old board only beside its new one, sizes from unitLayout", () => {
  const idx = canvasIndex(sample());
  assert.deepEqual(idx.cats.map((c) => [c.slug, c.boards.map((b) => b.id)]), [["agents", ["A", "New"]], ["chat", ["X", "Y"]]]);
  const nw = idx.cats[0]!.boards[1]!;
  assert.equal(nw.old?.id, "Old");
  assert.deepEqual(nw.old?.a.map((a) => a.src), ["img/Old.png", "img/OldPhone.png"]);
  assert.match(nw.s, /new look/);
  assert.match(nw.s, /ישן/, "the old board's title finds the pair");
  assert.deepEqual([nw.w, nw.h], [unitLayout(nw).w, unitLayout(nw).h]);
  assert.deepEqual(idx.cats[1]!.boards[0]!.a.map((a) => a.vp), ["phone"]); // phone-only board
  assert.equal(JSON.parse(canvasIndexJson(sample())).cats.length, 2);
});

test("the index carries the newest marks, the 24 h filter, dates and a content hash", () => {
  const idx = canvasIndex(sample());
  const all = idx.cats.flatMap((c) => c.boards);
  assert.deepEqual(all.filter((b) => b.n).map((b) => b.id), ["New", "X"]);
  assert.deepEqual(idx.newest, { slug: "agents", id: "New" });
  assert.equal(all.find((b) => b.id === "X")!.f, 1);
  assert.equal(all.find((b) => b.id === "Y")!.f, undefined); // 12 days older than X
  assert.deepEqual([all[1]!.iso, all[1]!.d], ["2026-12-06T19:40:00Z", "06.12.2026 21:40"]);
  const again = sample();
  again[0]!.boards[0]!.title = "שונה";
  assert.equal(canvasIndex(sample()).cats[0]!.boards[0]!.k, all[0]!.k, "same content, same hash");
  assert.notEqual(canvasIndex(again).cats[0]!.boards[0]!.k, all[0]!.k);
});

test("text is escaped, and the page loads nothing from outside", () => {
  const html = renderIndexHtml(sample());
  assert.match(html, /<a class="top-new" href="#b-New"><span class="badge">[^<]*<\/span> <span dir="auto">חדש<\/span>/);
  assert.doesNotMatch(renderIndexHtml(collectGroups([{ file: "e.json", json: { group: "<g>", boards: [{ id: "E", title: "<x>", route: "#/" }] } }], () => true, "https://x.test")), /<g>|<x>/);
  assert.doesNotMatch(html, /https?:\/\//);
  assert.doesNotMatch(html, /(?:src|href)="\/\//);
  assert.doesNotMatch(html, /@import|url\(/);
  assert.doesNotMatch(html, / style="/); // the CSP allows no inline styles
  assert.match(html, /Content-Security-Policy" content="default-src 'self'[^"]*connect-src 'self'/);
  assert.match(html, /<html lang="he" dir="rtl">/);
  assert.deepEqual(scrub(html, "index.html"), []);
});

test("the canvas files load nothing from outside", async () => {
  const { readFile } = await import("node:fs/promises");
  for (const f of ["canvas.css", "canvas.js", "canvas-math.js"]) {
    const text = await readFile(new URL(`./site/${f}`, import.meta.url), "utf8");
    assert.doesNotMatch(text, /https?:\/\/|@import|url\(|XMLHttpRequest|innerHTML|insertAdjacentHTML/, f);
    // The one fetch is the boards index, from the page's own data-index and only on the same site.
    assert.equal((text.match(/fetch\(/g) ?? []).length, f === "canvas.js" ? 1 : 0, f);
    assert.deepEqual(scrub(text, f), []);
  }
});

test("formatDate shows Israel time and ignores bad dates", () => {
  assert.equal(formatDate("2026-07-01T09:05:00Z"), "01.07.2026 12:05");
  assert.equal(formatDate(undefined), "");
  assert.equal(formatDate("nope"), "");
});

test("pictures: hash-versioned URLs, the small WebP, and versioned page files and index", async () => {
  const g = sample();
  const a = g[0]!.boards[0]!.images[0]!;
  Object.assign(a, { sha256: "0123456789abcdef0123", thumb: thumbPath(a.file), width: 2560, height: 1600 });
  const arts = canvasIndex(g).cats[0]!.boards[0]!.a;
  assert.deepEqual(arts[0], { vp: "desktop", src: "img/A.png?v=0123456789ab", th: "thumb/A.webp?v=0123456789ab", w: 2560, h: 1600 });
  assert.deepEqual(arts[1], { vp: "phone", src: "img/APhone.png" }, "no hash or thumbnail: as before");
  const html = renderIndexHtml(g, "v1", "i9");
  assert.match(html, /href="canvas\.css\?v=v1"/);
  assert.match(html, /src="canvas\.js\?v=v1"/);
  assert.match(html, /data-index="boards-index\.json\?v=i9"/);
  assert.match(html, /<link rel="preload" href="boards-index\.json\?v=i9" as="fetch" crossorigin="anonymous">/);
  assert.equal(versionImports('import { a } from "./canvas-math.js";', "v1"), 'import { a } from "./canvas-math.js?v=v1";');
});

test("thumbnails: made at 0.4 of the size, kept from the last site when the picture is the same", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-site-"));
  try {
    const site = join(dir, "site"), prev = join(dir, "prev");
    await mkdir(join(site, "img"), { recursive: true });
    await mkdir(join(prev, "thumb"), { recursive: true });
    const g = sample();
    const imgs = g.flatMap((x) => x.boards.flatMap((b) => b.images));
    for (const i of imgs) { i.width = i.viewport === "phone" ? 390 : 1280; i.sha256 = `sha-${i.file}`; await writeFile(join(site, i.file), "png"); }
    const widths: number[] = [];
    const sharp = ((_b: Uint8Array) => ({ resize: (o: { width: number }) => ({ webp: () => ({ toBuffer: async () => { widths.push(o.width); return Buffer.from("webp"); } }) }) })) as unknown as SharpSiteLike;
    await writeFile(join(prev, "thumb/A.webp"), "old-webp");
    const prevImages = new Map([["img/A.png", { sha256: "sha-img/A.png", thumb: "thumb/A.webp" }]]);
    const r = await buildThumbs(g, site, sharp, { dir: prev, images: prevImages });
    assert.deepEqual(r, { made: imgs.length - 1, kept: 1 });
    assert.equal(String(await readFile(join(site, "thumb/A.webp"))), "old-webp");
    assert.ok(widths.includes(512) && widths.includes(156));
    assert.ok(imgs.every((i) => i.thumb === thumbPath(i.file)));
    assert.deepEqual(await buildThumbs(g, site, undefined), { made: 0, kept: 0 }, "no sharp: nothing made");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("waiting for approval: only listed boards are marked, newest first, and the button counts them", () => {
  const groups = collectGroups([{ file: "w.json", json: { group: "W", boards: [{ id: "A", title: "a", route: "#/a" }, { id: "B", title: "b", route: "#/b" }] } }], () => true, "https://x.test", undefined, waitingIds('{ "boards": ["B"] }'));
  assert.deepEqual(canvasIndex(groups).cats[0]!.boards.map((b) => b.p), [undefined, 1]);
  assert.match(renderIndexHtml(groups), /id="only-waiting"[^>]*>[^<]*<span class="n">1<\/span>/);
  assert.match(renderIndexHtml(sample()), /id="only-waiting"[^>]*>[^<]*<span class="n">0<\/span>/);
  assert.deepEqual(newestFirst([{ id: 1, iso: "2026-12-01" }, { id: 2 }, { id: 3, iso: "2026-12-09" }, { id: 4, iso: "2026-12-01" }]).map((b) => b.id), [3, 4, 1, 2]);
  assert.throws(() => waitingIds('{ "board": [] }'), /waiting\.json/);
});

test("every id in waiting.json is a board of a scenario", async () => {
  const dir = join(import.meta.dirname, "scenarios");
  const ids = new Set<string>();
  for (const f of (await readdir(dir)).filter((f) => f.endsWith(".json"))) for (const b of (JSON.parse(await readFile(join(dir, f), "utf8")) as { boards: Array<{ id: string }> }).boards) ids.add(b.id);
  const listed = waitingIds(await readFile(join(import.meta.dirname, "waiting.json"), "utf8"));
  assert.deepEqual([...listed].filter((id) => !ids.has(id)), []);
});
