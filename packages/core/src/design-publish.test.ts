import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDesignSubmission, type DesignSubmission } from "@kesher/shared";
import Fastify from "fastify";
import { cleanPublishDir, listIncoming, writeBoardFolder } from "./design-publish.js";
import { DesignProposals } from "./design-proposals.js";
import { designProposalRoutes } from "./routes/design-proposals.js";

const NOW = () => Date.parse("2026-12-04T10:00:00Z");
const tmp = () => mkdtemp(join(tmpdir(), "kesher-dpub-"));
const exists = (p: string) => stat(p).then(() => true, () => false);

function sub(title: string): DesignSubmission {
  const r = parseDesignSubmission({ title, screen: "Designs", kind: "new", html: `<main>${title}</main>`, notes: "n" });
  assert.ok(r.ok);
  return r.value;
}

test("writer: two designs get their own folders with board, shots and meta.json", async () => {
  const root = await tmp();
  try {
    const a = await writeBoardFolder(root, { id: "d-1", title: "A", state: "accepted", html: "<a/>", shots: { "desktop.png": Buffer.from("D"), "phone.png": Buffer.from("P") } }, NOW);
    const b = await writeBoardFolder(root, { id: "d-2", title: "B", state: "accepted", html: "<b/>", shots: { "desktop.png": Buffer.from("D2") } }, NOW);
    assert.deepEqual((await readdir(root)).sort(), ["d-1", "d-2"]);
    assert.deepEqual(a.files, ["board.html", "desktop.png", "phone.png", "meta.json"]);
    assert.equal(await readFile(join(a.path, "board.html"), "utf8"), "<a/>");
    assert.deepEqual(JSON.parse(await readFile(join(b.path, "meta.json"), "utf8")), { id: "d-2", title: "B", state: "accepted", time: "2026-12-04T10:00:00.000Z" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("writer: a name clash never writes into another design's folder; the same id refreshes its own", async () => {
  const root = await tmp();
  try {
    // A folder of someone else (no meta.json) and one that names another id.
    await mkdir(join(root, "same"));
    await writeFile(join(root, "same", "board.html"), "FOREIGN");
    const first = await writeBoardFolder(root, { id: "same", title: "1", state: "x", html: "<one/>" }, NOW);
    assert.equal(first.name, "same-2");
    assert.equal(await readFile(join(root, "same", "board.html"), "utf8"), "FOREIGN");
    const other = await writeBoardFolder(root, { id: "same", title: "1b", state: "x", html: "<again/>" }, NOW);
    assert.equal(other.name, "same-2", "the same id reuses its own folder");
    assert.equal(await readFile(join(root, "same-2", "board.html"), "utf8"), "<again/>");
    // A different id whose natural name is taken by "same" gets a free suffix of its own.
    await mkdir(join(root, "x"));
    await writeFile(join(root, "x", "meta.json"), JSON.stringify({ id: "someone-else" }));
    const clash = await writeBoardFolder(root, { id: "x", title: "X", state: "x", html: "<x/>" }, NOW);
    assert.equal(clash.name, "x-2");
    assert.equal(JSON.parse(await readFile(join(root, "x", "meta.json"), "utf8")).id, "someone-else");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("writer: a missing screenshot is skipped, and an old one does not stay beside a new board; unsafe ids are refused", async () => {
  const root = await tmp();
  try {
    await writeBoardFolder(root, { id: "d-3", title: "T", state: "accepted", html: "<1/>", shots: { "phone.png": Buffer.from("old") } }, NOW);
    const r = await writeBoardFolder(root, { id: "d-3", title: "T", state: "accepted", html: "<2/>", shots: { "desktop.png": undefined } }, NOW);
    assert.deepEqual(r.files, ["board.html", "meta.json"]);
    assert.equal(await exists(join(r.path, "phone.png")), false);
    for (const id of ["../x", "a/b", "", ".hidden", "a..b"]) await assert.rejects(writeBoardFolder(root, { id, title: "t", state: "s", html: "" }, NOW), { statusCode: 400 });
    assert.deepEqual((await readdir(root)).sort(), ["d-3"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("cleanPublishDir: absolute or ~/ only, never a root", () => {
  assert.throws(() => cleanPublishDir("relative/dir"), { statusCode: 400 });
  assert.throws(() => cleanPublishDir("/"), { statusCode: 400 });
  assert.throws(() => cleanPublishDir(""), { statusCode: 400 });
  assert.throws(() => cleanPublishDir(5), { statusCode: 400 });
  assert.ok(cleanPublishDir("~/out").endsWith("out"));
  assert.equal(cleanPublishDir(join(tmpdir(), "a", "..", "b")), join(tmpdir(), "b"));
});

test("store: publish one, publish all approved, the folder state and the setting; Gemini intake boards", async () => {
  const dir = await tmp();
  const pub = await tmp();
  const inc = await tmp();
  try {
    const store = new DesignProposals({ dir, now: NOW, defaultPublishDir: join(pub, "default"), incomingDirs: async () => [inc] });
    const [a, b, c] = [await store.add(sub("A")), await store.add(sub("B")), await store.add(sub("C"))].map((x) => x[0]!);
    await store.idle();
    await assert.rejects(store.publishToFolder(a!), { statusCode: 409 }, "only approved designs");
    await store.decide(a!, "accepted");
    await store.decide(b!, "accepted");
    await store.decide(c!, "rejected");
    assert.equal((await store.publishDir()).isDefault, true);
    const one = await store.publishToFolder(a!);
    assert.equal(one.state, "folder");
    assert.equal(one.folder?.path, join(pub, "default", a!));
    assert.ok(await exists(join(pub, "default", a!, "board.html")));
    assert.equal(await exists(join(pub, "default", a!, "desktop.png")), false, "no screenshot without a render browser");
    const all = await store.publishAllToFolder();
    assert.deepEqual(all.done.map((d) => d.id), [b]);
    assert.deepEqual(all.failed, []);
    assert.equal(await exists(join(pub, "default", c!)), false);
    // A custom folder.
    const custom = join(pub, "custom");
    assert.deepEqual(await store.setPublishDir(custom), { dir: custom, isDefault: false });
    assert.equal((await store.publishToFolder(a!)).folder?.path, join(custom, a!), "a repeat can go to the new folder");
    assert.deepEqual(await store.setPublishDir(""), { dir: join(pub, "default"), isDefault: true });
    // A new decision ends the folder record.
    assert.equal((await store.decide(a!, "changes", { note: "redo" })).folder, undefined);
    // Gemini intake.
    await writeFile(join(inc, "my-board.html"), "<board/>");
    await writeFile(join(inc, "cut.PARTIAL.html"), "<cut");
    await writeFile(join(inc, "readme.txt"), "x");
    assert.deepEqual((await listIncoming([inc])).map((x) => x.file).sort(), ["cut.PARTIAL.html", "my-board.html"]);
    const r = await store.publishIncoming("my-board.html");
    assert.equal(r.name, "gemini-my-board");
    assert.equal((await store.incoming()).find((x) => x.file === "my-board.html")?.folder?.path, r.path);
    await assert.rejects(store.publishIncoming("../x.html"), { statusCode: 404 });
  } finally {
    await Promise.all([dir, pub, inc].map((d) => rm(d, { recursive: true, force: true })));
  }
});

test("routes: the folder setting, one, all and the intake list work through the API", async () => {
  const dir = await tmp();
  const pub = await tmp();
  const app = Fastify();
  try {
    const store = new DesignProposals({ dir, now: NOW, defaultPublishDir: join(pub, "d"), incomingDirs: async () => [] });
    await designProposalRoutes(app, store);
    const [id] = await store.add(sub("R"));
    await store.idle();
    await store.decide(id!, "accepted");
    const get = await app.inject({ method: "GET", url: "/api/design-proposals/publish-folder" });
    assert.deepEqual(get.json(), { dir: join(pub, "d"), isDefault: true, incoming: [] });
    assert.equal((await app.inject({ method: "PUT", url: "/api/design-proposals/publish-folder", payload: { dir: "nope" } })).statusCode, 400);
    const one = await app.inject({ method: "POST", url: `/api/design-proposals/${id}/publish-folder` });
    assert.equal(one.json().state, "folder");
    const all = await app.inject({ method: "POST", url: "/api/design-proposals/publish-folder/all" });
    assert.deepEqual(all.json(), { done: [], failed: [] });
    assert.equal((await app.inject({ method: "POST", url: "/api/design-proposals/publish-folder/incoming", payload: { file: "x.html" } })).statusCode, 404);
  } finally {
    await app.close();
    await Promise.all([dir, pub].map((d) => rm(d, { recursive: true, force: true })));
  }
});
