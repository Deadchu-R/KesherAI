import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDesignSubmission, type DesignSubmission } from "@kesher/shared";
import Fastify from "fastify";
import { DesignProposals, type DesignProposal } from "./design-proposals.js";
import { designProposalRoutes } from "./routes/design-proposals.js";

/** A design for the Usage screen answering one task; each call gets a different page so `seen.json` lets it in. */
let n = 0;
function sub(over: Record<string, unknown> = {}): DesignSubmission {
  n++;
  const r = parseDesignSubmission({ title: `KesherAI-D#r-20261204-12 Usage`, screen: "Usage", kind: "change", html: `<main>usage ${n}</main>`, notes: "x", task_id: "r-20261204-12", ...over });
  assert.ok(r.ok);
  return r.value;
}

/** A store on a temp folder with a clock that moves one minute per call (arrival order is real). */
async function rig() {
  const dir = await mkdtemp(join(tmpdir(), "kesher-gdup-"));
  let t = Date.parse("2026-12-04T09:00:00Z");
  const store = new DesignProposals({ dir, now: () => (t += 60_000), defaultPublishDir: join(dir, "publish") });
  return { dir, store, done: () => rm(dir, { recursive: true, force: true }) };
}

const byId = async (s: DesignProposals) => new Map((await s.list()).map((p) => [p.id, p] as const));

test("a repeat of the same screen and task supersedes the older one; the newest is the one to decide on", async () => {
  const r = await rig();
  try {
    const [a] = await r.store.add(sub());
    const [b] = await r.store.add(sub({ screen: "usage" }));
    const [c] = await r.store.add(sub());
    const m = await byId(r.store);
    assert.equal(m.get(a!)!.state, "superseded");
    assert.equal(m.get(a!)!.was, "new");
    assert.equal(m.get(b!)!.state, "superseded");
    assert.equal(m.get(a!)!.supersededBy, b);
    assert.equal(m.get(b!)!.supersededBy, c);
    assert.equal(m.get(c!)!.state, "new");
    // A different task is a different design.
    const [d] = await r.store.add(sub({ task_id: "r-20261204-11", title: "KesherAI-D#r-20261204-11 Usage" }));
    assert.equal((await r.store.read(d!))!.state, "new");
    assert.equal((await r.store.read(c!))!.state, "new");
    // A superseded one cannot be decided.
    await assert.rejects(r.store.decide(a!, "accepted"), (e: { statusCode?: number }) => e.statusCode === 409);
  } finally {
    await r.done();
  }
});

test("variants of one arrival share the key but never supersede each other", async () => {
  const r = await rig();
  try {
    const ids = await r.store.add(sub({ variants: [{ label: "B", html: "<div>b</div>" }] }));
    await r.store.idle();
    const m = await byId(r.store);
    assert.ok(ids.every((id) => m.get(id)!.state === "new"));
  } finally {
    await r.done();
  }
});

test("a new arrival after an approved design keeps the approved one and is marked an update of it", async () => {
  const r = await rig();
  try {
    const [a] = await r.store.add(sub());
    await r.store.decide(a!, "accepted");
    const [b] = await r.store.add(sub());
    const m = await byId(r.store);
    assert.equal(m.get(a!)!.state, "accepted");
    assert.equal(m.get(b!)!.updateOf, a);
  } finally {
    await r.done();
  }
});

test("a render finishing after a decision or a supersede never writes the old state back", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-gdup-"));
  let t = Date.parse("2026-12-04T09:00:00Z");
  let release!: () => void;
  const gate = new Promise<void>((ok) => (release = ok));
  const png = Buffer.alloc(32);
  const store = new DesignProposals({ dir, now: () => (t += 60_000), defaultPublishDir: join(dir, "publish"), shoot: async () => (await gate, png) });
  try {
    const [a] = await store.add(sub());
    await store.decide(a!, "accepted");
    const [b] = await store.add(sub());
    release();
    await store.idle();
    const m = await byId(store);
    assert.equal(m.get(a!)!.state, "accepted");
    assert.equal(m.get(a!)!.render, "done");
    assert.equal(m.get(b!)!.updateOf, a);
    const [c] = await store.add(sub());
    await store.idle();
    const m2 = await byId(store);
    assert.equal(m2.get(b!)!.state, "superseded");
    assert.equal(m2.get(b!)!.supersededBy, c);
    assert.equal(m2.get(b!)!.render, "done");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("marking published and writing to the folder wait for a decision that is still running", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-gdup-"));
  let t = Date.parse("2026-12-04T09:00:00Z");
  let release!: () => void;
  const gate = new Promise<void>((ok) => (release = ok));
  const store = new DesignProposals({ dir, now: () => (t += 60_000), defaultPublishDir: join(dir, "publish"), addTask: async () => (await gate, { id: "t-1" }) });
  try {
    const [a] = await store.add(sub());
    const [b] = await store.add(sub({ screen: "Other", task_id: "r-20261204-99", title: "KesherAI-D#r-20261204-99 Other" }));
    // The decisions hold the lock inside the slow task; the publish steps start while the proposals are still "new".
    const d1 = store.decide(b!, "accepted", { task: true });
    const folder = store.publishToFolder(b!);
    const d2 = store.decide(a!, "accepted", { task: true });
    const pub = store.markPublished(a!, { doc: "doc", version: "v1" });
    release();
    await Promise.all([d1, d2]);
    assert.equal((await folder).state, "folder");
    const p = await pub;
    assert.equal(p.state, "published");
    assert.equal(p.task, "t-1");
    assert.equal((await store.read(b!))!.task, "t-1");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("accepting while an approved one exists needs the choice: replace supersedes it, keep both keeps it", async () => {
  const r = await rig();
  try {
    const [a] = await r.store.add(sub());
    await r.store.decide(a!, "accepted");
    const [b] = await r.store.add(sub());
    await assert.rejects(r.store.decide(b!, "accepted"), (e: { statusCode?: number; code?: string; approved?: string[] }) => e.statusCode === 409 && e.code === "approved-exists" && e.approved?.[0] === a);
    assert.equal((await r.store.read(b!))!.state, "new");
    const done = await r.store.decide(b!, "accepted", { approved: "replace" });
    assert.equal(done.state, "accepted");
    assert.equal(done.updateOf, undefined);
    const old = (await r.store.read(a!))!;
    assert.equal(old.state, "superseded");
    assert.equal(old.was, "accepted");
    assert.equal(old.supersededBy, b);

    const [c] = await r.store.add(sub());
    await r.store.decide(c!, "accepted", { approved: "keep" });
    const m = await byId(r.store);
    assert.equal(m.get(b!)!.state, "accepted");
    assert.equal(m.get(b!)!.keep, true);
    assert.equal(m.get(c!)!.state, "accepted");
    // Later passes leave the kept one alone.
    assert.deepEqual(await r.store.resolveDuplicates(), []);
    assert.equal((await r.store.read(b!))!.state, "accepted");
  } finally {
    await r.done();
  }
});

test("the route answers 409 approved-exists with the approved ids, and takes the choice", async () => {
  const r = await rig();
  const app = Fastify();
  try {
    await designProposalRoutes(app, r.store);
    const [a] = await r.store.add(sub());
    await r.store.idle();
    await r.store.decide(a!, "accepted");
    const [b] = await r.store.add(sub());
    await r.store.idle();
    const first = await app.inject({ method: "POST", url: `/api/design-proposals/${b}/decide`, payload: { state: "accepted" } });
    assert.equal(first.statusCode, 409);
    assert.deepEqual({ code: first.json().code, approved: first.json().approved }, { code: "approved-exists", approved: [a] });
    const second = await app.inject({ method: "POST", url: `/api/design-proposals/${b}/decide`, payload: { state: "accepted", approved: "replace" } });
    assert.equal(second.statusCode, 200);
    assert.equal((await r.store.read(a!))!.state, "superseded");
  } finally {
    await app.close();
    await r.done();
  }
});

test("the one-time pass on load groups old proposals by key, the newest accepted wins, and a second pass changes nothing", async () => {
  const r = await rig();
  try {
    const write = async (p: Partial<DesignProposal> & { id: string; group: string; receivedAt: string; state: DesignProposal["state"] }) => {
      await mkdir(join(r.dir, p.id), { recursive: true });
      await writeFile(join(r.dir, p.id, "proposal.json"), JSON.stringify({ title: "Health", screen: "HealthPage", kind: "change", notes: "", render: "no-browser", taskId: "r-20261204-10", ...p }));
    };
    await write({ id: "d-20261204-000001", group: "g1", receivedAt: "2026-12-04T01:00:00Z", state: "accepted" });
    await write({ id: "d-20261204-000002", group: "g2", receivedAt: "2026-12-04T02:00:00Z", state: "accepted" });
    await write({ id: "d-20261204-000003", group: "g3", receivedAt: "2026-12-04T03:00:00Z", state: "new" });
    await write({ id: "d-20261204-000004", group: "g4", receivedAt: "2026-12-04T04:00:00Z", state: "new", screen: "Health page" });
    // Another screen without a task id: its own key.
    await write({ id: "d-20261204-000005", group: "g5", receivedAt: "2026-12-04T01:30:00Z", state: "new", taskId: undefined, screen: "McpSection", title: "MCP" });
    const m = await byId(r.store);
    assert.equal(m.get("d-20261204-000001")!.state, "superseded");
    assert.equal(m.get("d-20261204-000002")!.state, "accepted");
    assert.equal(m.get("d-20261204-000003")!.state, "superseded");
    assert.equal(m.get("d-20261204-000004")!.state, "new");
    assert.equal(m.get("d-20261204-000004")!.updateOf, "d-20261204-000002");
    assert.equal(m.get("d-20261204-000005")!.state, "new");
    const before = await readFile(join(r.dir, "d-20261204-000001", "proposal.json"), "utf8");
    assert.deepEqual(await r.store.resolveDuplicates(), []);
    assert.equal(await readFile(join(r.dir, "d-20261204-000001", "proposal.json"), "utf8"), before);
    // The approved count is by key.
    assert.equal((await r.store.publishStatus()).approved, 1);
  } finally {
    await r.done();
  }
});
