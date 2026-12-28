import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDesignSubmission, type DesignSubmission } from "@kesher/shared";
import { allPaths, cleanLedger, ledgerView, newLedger, pendingPaths, pruneLedgers } from "./design-drive-ledger.js";
import { uploadBatchToDrive, type DriveTarget } from "./design-publish.js";
import { DesignProposals } from "./design-proposals.js";
import { designProposalRoutes } from "./routes/design-proposals.js";
import Fastify from "fastify";

const NOW = () => Date.parse("2026-12-10T10:00:00Z");
const tmp = () => mkdtemp(join(tmpdir(), "kesher-dledger-"));
const PLAN = [{ folder: "A-t1", files: ["board.html", "meta.json"] }, { folder: "B-t2", files: ["board.html"] }];

/** A fake Drive with real-looking ids; `fail` names files (by suffix) that are refused until `fail.clear()`. */
function fakeDrive(fail = new Set<string>()): DriveTarget & { fail: Set<string>; uploads: string[]; made: string[] } {
  const uploads: string[] = [];
  const made: string[] = [];
  let n = 0;
  return {
    fail, uploads, made,
    connected: true,
    async ensureFolder(name) { made.push(name); return `fold${++n}`; },
    async uploadFile(path, folderId, _p, name) {
      if ([...fail].some((f) => path.endsWith(f))) throw new Error("Google answered 500");
      uploads.push(`${folderId}/${name}`);
      return { id: `file${++n}`, link: `https://drive.google.com/file/d/file${n}/view`, size: 3 };
    },
  };
}

test("ledger: paths, pending files and the view follow what is in Drive", () => {
  const l = newLedger("b-1", "2026-12-10T10:00:00Z", PLAN);
  assert.deepEqual(allPaths(l), ["index.json", "A-t1/board.html", "A-t1/meta.json", "B-t2/board.html"]);
  assert.equal(pendingPaths(l).length, 4);
  l.batchFolder = "top1";
  l.folders["A-t1"] = "fa";
  l.files["index.json"] = { id: "i", link: "https://drive.google.com/file/d/i/view", size: 1 };
  l.files["A-t1/board.html"] = { id: "b", link: "https://drive.google.com/file/d/b/view", size: 1 };
  l.errors["A-t1/meta.json"] = "Google answered 403";
  const v = ledgerView(l);
  assert.deepEqual([v.uploaded, v.total, v.link], [2, 4, "https://drive.google.com/drive/folders/top1"]);
  assert.deepEqual(v.pending, [{ file: "A-t1/meta.json", error: "Google answered 403" }, { file: "B-t2/board.html" }]);
  assert.deepEqual(v.designs, [{ folder: "A-t1", link: "https://drive.google.com/drive/folders/fa", board: "https://drive.google.com/file/d/b/view" }], "only a design with a Drive folder is listed");
});

test("ledger: a damaged or hand-edited record is cleaned, never thrown on, and only Drive links stay", () => {
  assert.equal(cleanLedger(null), undefined);
  assert.equal(cleanLedger({ batchId: "../x y", at: "t", plan: [] }), undefined);
  assert.equal(cleanLedger({ batchId: "b", at: "t", plan: "no" }), undefined);
  const c = cleanLedger({
    batchId: "b-1", at: "2026-12-10T10:00:00Z", plan: [{ folder: "A", files: ["board.html", 7] }],
    batchFolder: "top", folders: { A: "fa", Z: "unknown", Y: "bad id!" },
    files: { "A/board.html": { id: "f1", link: "https://drive.google.com/file/d/f1/view", size: 5 }, "A/other.txt": { id: "f2", link: "https://drive.google.com/x", size: 1 }, "index.json": { id: "f3", link: "https://evil.example/x", size: 1 } },
    errors: { "A/board.html": "ignored: it is uploaded", "index.json": "x".repeat(500), "nope": "y" },
  })!;
  assert.deepEqual(c.plan, [{ folder: "A", files: ["board.html"] }]);
  assert.deepEqual(c.folders, { A: "fa" });
  assert.deepEqual(Object.keys(c.files), ["A/board.html"], "an unknown path and a non-Drive link are dropped");
  assert.equal(c.errors["index.json"]!.length, 200);
  assert.deepEqual(Object.keys(c.errors), ["index.json"]);
});

test("ledger: only the newest ten batches are kept", () => {
  const all = Object.fromEntries(Array.from({ length: 13 }, (_, i) => { const l = newLedger(`b-${i}`, `2026-12-${String(i + 1).padStart(2, "0")}T00:00:00Z`, []); return [l.batchId, l]; }));
  const kept = Object.keys(pruneLedgers(all));
  assert.equal(kept.length, 10);
  assert.ok(kept.includes("b-12") && !kept.includes("b-0") && !kept.includes("b-2"));
});

test("resume: a second run uploads only what is missing, into the same folders", async () => {
  const d = fakeDrive(new Set(["meta.json"]));
  const ledger = newLedger("b-1", "t", PLAN);
  const first = await uploadBatchToDrive(d, { id: "b-1", dir: "~/x", folders: PLAN }, ledger);
  assert.deepEqual([first.uploaded, first.failed.map((f) => f.file)], [3, ["A-t1/meta.json"]]);
  assert.equal(first.designs?.length, 2, "each design has a folder link and a board link");
  assert.equal(ledger.errors["A-t1/meta.json"], "Google answered 500");
  const foldersBefore = d.made.length;
  d.fail.clear();
  const second = await uploadBatchToDrive(d, { id: "b-1", dir: "~/x", folders: PLAN }, ledger);
  assert.deepEqual([second.uploaded, second.failed, second.already], [1, [], 3]);
  assert.equal(d.made.length, foldersBefore, "no second batch folder and no second design folder");
  assert.equal(d.uploads.filter((u) => u.endsWith("/board.html")).length, 2, "no file went up twice");
  assert.deepEqual(pendingPaths(ledger), []);
  assert.deepEqual(ledger.errors, {}, "the error is gone once the file is up");
});

test("resume: a design folder that could not be made is made on the retry", async () => {
  let refuse = true;
  const base = fakeDrive();
  const d: DriveTarget = { ...base, ensureFolder: async (name, fresh, parent) => { if (refuse && name === "B-t2") throw new Error("Google answered 503"); return base.ensureFolder(name, fresh, parent); } };
  const ledger = newLedger("b-2", "t", PLAN);
  const a = await uploadBatchToDrive(d, { id: "b-2", dir: "~/x", folders: PLAN }, ledger);
  assert.deepEqual(a.failed, [{ file: "B-t2", error: "Google answered 503" }]);
  refuse = false;
  const b = await uploadBatchToDrive(d, { id: "b-2", dir: "~/x", folders: PLAN }, ledger);
  assert.deepEqual([b.uploaded, b.failed, pendingPaths(ledger)], [1, [], []]);
});

function sub(title: string): DesignSubmission {
  const r = parseDesignSubmission({ title, screen: "Designs", kind: "new", html: `<main>${title}</main>`, notes: "n" });
  assert.ok(r.ok);
  return r.value;
}

test("store: the Drive copy is kept after a batch, shown in the status, and a retry finishes it", async () => {
  const dir = await tmp();
  const pub = await tmp();
  try {
    const d = fakeDrive(new Set(["meta.json"]));
    const store = new DesignProposals({ dir, now: NOW, defaultPublishDir: join(pub, "o"), incomingDirs: async () => [], drive: d });
    await assert.rejects(store.retryDrive(), { statusCode: 409 }, "no batch yet");
    const [a] = await store.add(sub("D1"));
    await store.idle();
    await store.decide(a!, "accepted");
    await store.setDriveUpload(true);
    const r = await store.publishBatch();
    assert.equal(r.drive?.failed.length, 1);
    const st = await store.publishStatus();
    assert.equal(st.lastDrive?.pending.length, 1);
    assert.match(st.lastDrive!.designs[0]!.link, /^https:\/\/drive\.google\.com\/drive\/folders\/fold/);
    const saved = await readFile(join(dir, "design-drive-ledger.json"), "utf8");
    assert.ok(!saved.includes(pub) && !saved.includes("token"), "the record has no local path");
    d.fail.clear();
    const retry = await store.retryDrive();
    assert.deepEqual([retry.run.uploaded, retry.run.failed, retry.view.pending], [1, [], []]);
    assert.equal((await store.publishStatus()).lastDrive?.pending.length, 0);
    await assert.rejects(store.retryDrive(), { statusCode: 409 }, "nothing left to send");
    await writeFile(join(dir, "design-drive-ledger.json"), "{ not json");
    assert.equal((await store.publishStatus()).lastDrive, undefined, "a damaged record is ignored");
  } finally {
    await Promise.all([dir, pub].map((x) => rm(x, { recursive: true, force: true })));
  }
});

test("route: POST .../drive/retry answers 409 with no Drive copy and 200 with the new state; the status carries lastDrive", async () => {
  const dir = await tmp();
  const pub = await tmp();
  const app = Fastify();
  try {
    const d = fakeDrive(new Set(["meta.json"]));
    const store = new DesignProposals({ dir, now: NOW, defaultPublishDir: join(pub, "o"), incomingDirs: async () => [], drive: d });
    await designProposalRoutes(app, store);
    assert.equal((await app.inject({ method: "POST", url: "/api/design-proposals/publish-folder/drive/retry" })).statusCode, 409);
    const [id] = await store.add(sub("R1"));
    await store.idle();
    await store.decide(id!, "accepted");
    await store.setDriveUpload(true);
    assert.equal((await app.inject({ method: "POST", url: "/api/design-proposals/publish-folder/all" })).statusCode, 200);
    assert.equal((await app.inject({ method: "GET", url: "/api/design-proposals/publish-folder" })).json().lastDrive.pending.length, 1);
    d.fail.clear();
    const r = await app.inject({ method: "POST", url: "/api/design-proposals/publish-folder/drive/retry" });
    assert.deepEqual([r.statusCode, r.json().view.pending, r.json().run.uploaded], [200, [], 1]);
  } finally {
    await app.close();
    await Promise.all([dir, pub].map((x) => rm(x, { recursive: true, force: true })));
  }
});

test("a null plan entry is skipped like any other bad entry", () => {
  const l = cleanLedger({ batchId: "b", at: "a", plan: [null, { folder: "ok", files: ["f"] }] });
  assert.deepEqual(l?.plan, [{ folder: "ok", files: ["f"] }]);
});
