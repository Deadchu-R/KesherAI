import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDesignSubmission, type DesignSubmission } from "@kesher/shared";
import Fastify from "fastify";
import { batchFolderName, uploadBatchToDrive, type DriveTarget, checkPublishDir, cleanPublishDir, listIncoming, newBatchId, writeBoardFolder } from "./design-publish.js";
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
    const all = await store.publishBatch();
    assert.deepEqual(all.done.map((d) => d.id), [b]);
    assert.deepEqual(all.failed, []);
    await assert.rejects(store.publishBatch(), { statusCode: 409 }, "nothing waits any more");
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
    const g = get.json();
    assert.deepEqual([g.dir, g.isDefault, g.incoming, g.approved, g.check.writable, g.check.looksLikeDrive], [join(pub, "d"), true, [], 1, true, false]);
    assert.equal((await app.inject({ method: "PUT", url: "/api/design-proposals/publish-folder", payload: { dir: "nope" } })).statusCode, 400);
    const one = await app.inject({ method: "POST", url: `/api/design-proposals/${id}/publish-folder` });
    assert.equal(one.json().state, "folder");
    assert.equal((await app.inject({ method: "POST", url: "/api/design-proposals/publish-folder/all" })).statusCode, 409, "nothing waits after the single publish");
    assert.equal((await app.inject({ method: "POST", url: "/api/design-proposals/publish-folder/incoming", payload: { file: "x.html" } })).statusCode, 404);
  } finally {
    await app.close();
    await Promise.all([dir, pub].map((d) => rm(d, { recursive: true, force: true })));
  }
});

test("batchFolderName: screen, task and variant; non-ASCII screens and odd characters stay path-safe", () => {
  assert.equal(batchFolderName({ screen: "Designs tab", task: "r-20261204-71" }), "Designs-tab-r-20261204-71");
  assert.equal(batchFolderName({ screen: "Designs", task: "t1", variant: "B" }), "Designs-t1-variant-B");
  assert.equal(batchFolderName({ screen: "מסך עיצובים", task: "../x" }), "design-x");
  assert.match(batchFolderName({ screen: "a".repeat(200), task: "b".repeat(200), variant: "c".repeat(50) }), /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/);
  assert.match(newBatchId(Date.parse("2026-12-04T10:00:00Z")), /^b-20261204T100000Z-[0-9a-f]{4}$/);
});

test("checkPublishDir: a missing folder under a writable one is fine, a file is not, a Drive-like path is hinted", async () => {
  const root = await tmp();
  try {
    assert.deepEqual(await checkPublishDir(join(root, "new", "sub")), { exists: false, writable: true, reason: "", looksLikeDrive: false });
    await writeFile(join(root, "afile"), "x");
    const f = await checkPublishDir(join(root, "afile"), true);
    assert.equal(f.writable, false);
    assert.match(f.reason, /file, not a folder/);
    assert.equal((await checkPublishDir(join(root, "G", "My Drive", "kesher"), true)).looksLikeDrive, true);
    assert.deepEqual(await readdir(join(root, "G", "My Drive", "kesher")), [], "the probe file is removed");
    assert.equal((await checkPublishDir(join(root, "afile", "inside"), true)).writable, false, "cannot make a folder under a file");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("store: a batch writes a folder per design (variants both), meta.json, the top-level index.json and keeps the last batch", async () => {
  const dir = await tmp();
  const pub = await tmp();
  try {
    const store = new DesignProposals({ dir, now: NOW, defaultPublishDir: join(pub, "out"), incomingDirs: async () => [] });
    const r = parseDesignSubmission({ title: "Two ways", screen: "Designs", kind: "change", html: "<main>A</main>", notes: "n", taskId: "t-9", variants: [{ label: "B", html: "<main>B</main>" }] });
    assert.ok(r.ok);
    const ids = await store.add(r.value);
    const [solo] = await store.add(sub("Solo"));
    await store.idle();
    for (const id of [...ids, solo!]) await store.decide(id, "accepted", { approved: "keep" });
    const res = await store.publishBatch();
    assert.equal(res.written, 3);
    assert.deepEqual(res.failed, []);
    assert.equal(res.dir, join(pub, "out"));
    assert.deepEqual(res.done.map((d) => d.folder).filter((n) => n.startsWith("Designs-t-9")).sort(), ["Designs-t-9-variant-A", "Designs-t-9-variant-B"]);
    const b = res.done.find((d) => d.folder === "Designs-t-9-variant-B")!;
    assert.equal(await readFile(join(b.path, "board.html"), "utf8"), "<main>B</main>");
    const meta = JSON.parse(await readFile(join(b.path, "meta.json"), "utf8"));
    assert.deepEqual([meta.screen, meta.kind, meta.task, meta.variant, meta.batch, meta.approvedAt], ["Designs", "change", "t-9", "B", res.batchId, "2026-12-04T10:00:00.000Z"]);
    const index = JSON.parse(await readFile(join(pub, "out", "index.json"), "utf8"));
    assert.equal(index.batchId, res.batchId);
    assert.equal(index.items.length, 3);
    assert.deepEqual(index.items.map((i: { folder: string }) => i.folder).sort(), res.done.map((d) => d.folder).sort());
    // Both proposals moved to "published to folder"; the status keeps the batch, nothing waits.
    const st = await store.publishStatus();
    assert.deepEqual([st.approved, st.lastBatch?.batchId, st.lastBatch?.written], [0, res.batchId, 3]);
    assert.equal((await store.read(ids[1]!))?.state, "folder");
  } finally {
    await Promise.all([dir, pub].map((d) => rm(d, { recursive: true, force: true })));
  }
});

test("store: one design failing is reported with its reason and does not stop the batch; an unwritable folder fails it whole", async () => {
  const dir = await tmp();
  const pub = await tmp();
  try {
    const store = new DesignProposals({ dir, now: NOW, defaultPublishDir: join(pub, "out"), incomingDirs: async () => [] });
    const [a, b] = [await store.add(sub("One")), await store.add(sub("Two"))].map((x) => x[0]!);
    await store.idle();
    await store.decide(a!, "accepted");
    await store.decide(b!, "accepted");
    await rm(join(dir, a!, "page.html"));
    const res = await store.publishBatch();
    assert.deepEqual(res.done.map((d) => d.id), [b]);
    assert.deepEqual(res.failed, [{ id: a, error: "This design has no page to write." }]);
    assert.equal(JSON.parse(await readFile(join(pub, "out", "index.json"), "utf8")).failed.length, 1);
    // A folder that is a file: nothing is written, the reason comes back.
    await store.decide(b!, "changes", { note: "x" });
    await store.decide(b!, "accepted");
    await writeFile(join(pub, "blocked"), "x");
    await assert.rejects(store.setPublishDir(join(pub, "blocked")), { statusCode: 400, message: /not a folder/ });
    assert.equal((await store.publishDir()).dir, join(pub, "out"), "the setting did not change");
  } finally {
    await Promise.all([dir, pub].map((d) => rm(d, { recursive: true, force: true })));
  }
});

/** A fake Drive: records the folders and files it was given. */
function fakeDrive(opts: { connected?: boolean; failFile?: string } = {}): DriveTarget & { folders: string[]; files: string[] } {
  const folders: string[] = [];
  const files: string[] = [];
  return {
    folders, files,
    connected: opts.connected ?? true,
    async ensureFolder(name, fresh, parent) { folders.push(`${parent ?? "root"}/${name}${fresh ? "!" : ""}`); return `id:${name}`; },
    async uploadFile(path, folderId, _p, name) {
      if (opts.failFile && path.endsWith(opts.failFile)) throw new Error("Google answered 403");
      files.push(`${folderId}/${name}`);
      return { id: "f", link: "l", size: 1 };
    },
  };
}

test("drive: a batch goes to KesherAI designs/<batch>/<design folder>/<file> with the existing upload; a failed file is reported, never thrown", async () => {
  const d = fakeDrive({ failFile: "phone.png" });
  const r = await uploadBatchToDrive(d, { id: "b-1", dir: "~/x", folders: [{ folder: "A-t1", files: ["board.html", "phone.png", "meta.json"] }] });
  assert.deepEqual(d.folders, ["root/KesherAI designs", "id:KesherAI designs/b-1!", "id:b-1/A-t1!"]);
  assert.deepEqual(d.files, ["id:b-1/index.json", "id:A-t1/board.html", "id:A-t1/meta.json"]);
  assert.deepEqual([r.uploaded, r.failed, r.link], [3, [{ file: "A-t1/phone.png", error: "Google answered 403" }], "https://drive.google.com/drive/folders/id:b-1"]);
  const broken: DriveTarget = { ...fakeDrive(), ensureFolder: async () => { throw new Error("Not connected to Google Drive."); } };
  assert.deepEqual(await uploadBatchToDrive(broken, { id: "b", dir: "~/x", folders: [] }), { uploaded: 0, failed: [{ file: "KesherAI designs", error: "Not connected to Google Drive." }] });
});

test("store: Drive upload is off by default, needs the Google sign-in, and rides on the batch when on", async () => {
  const dir = await tmp();
  const pub = await tmp();
  try {
    const off = new DesignProposals({ dir, now: NOW, defaultPublishDir: join(pub, "o"), incomingDirs: async () => [], drive: fakeDrive({ connected: false }) });
    assert.deepEqual((await off.publishStatus()).drive, { available: false, on: false });
    await assert.rejects(off.setDriveUpload(true), { statusCode: 409 });
    await assert.rejects(off.setDriveUpload("yes"), { statusCode: 400 });
    const d = fakeDrive();
    const store = new DesignProposals({ dir, now: NOW, defaultPublishDir: join(pub, "o"), incomingDirs: async () => [], drive: d });
    const [a] = await store.add(sub("D1"));
    await store.idle();
    await store.decide(a!, "accepted");
    assert.equal((await store.publishBatch()).drive, undefined, "off: no Drive call");
    assert.deepEqual(d.folders, []);
    await store.decide(a!, "changes", { note: "x" });
    await store.decide(a!, "accepted");
    assert.deepEqual(await store.setDriveUpload(true), { available: true, on: true });
    const r = await store.publishBatch();
    assert.equal(r.drive?.uploaded, 1 + r.done[0]!.files.length);
    assert.equal((await store.publishStatus()).drive.on, true);
    assert.deepEqual(await store.setDriveUpload(false), { available: true, on: false });
  } finally {
    await Promise.all([dir, pub].map((x) => rm(x, { recursive: true, force: true })));
  }
});

test("a Windows device name or a trailing dot is not a design folder", async () => {
  const dir = await tmp();
  for (const id of ["CON", "nul.txt", "COM1", "lpt9", "board."]) await assert.rejects(writeBoardFolder(dir, { id, title: "t", state: "accepted", html: "<p>x</p>" }, NOW), /valid design id/);
  await writeBoardFolder(dir, { id: "console-1", title: "t", state: "accepted", html: "<p>x</p>" }, NOW);
});

test("a link in the publish folder is not written through", { skip: process.platform === "win32" }, async () => {
  const dir = await tmp();
  const elsewhere = await tmp();
  await writeFile(join(elsewhere, "meta.json"), JSON.stringify({ id: "d-1" }));
  const { symlink } = await import("node:fs/promises");
  await symlink(elsewhere, join(dir, "d-1"), "dir");
  const r = await writeBoardFolder(dir, { id: "d-1", title: "t", state: "accepted", html: "<p>x</p>" }, NOW);
  assert.equal(r.name, "d-1-2");
  assert.equal(await exists(join(elsewhere, "board.html")), false);
});
