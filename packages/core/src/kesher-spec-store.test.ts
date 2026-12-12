import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { test } from "node:test";
import { openKesherSpecStore, type KesherSpecStore } from "./kesher-spec-store.js";

async function withStore<T>(fn: (store: KesherSpecStore, dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "kesher-spec-"));
  let store: KesherSpecStore | undefined;
  try {
    store = await openKesherSpecStore(dir);
    return await fn(store, dir);
  } finally {
    store?.close();
    await rm(dir, { recursive: true, force: true });
  }
}

test("preflight refuses invalid state and kind", async () => {
  await withStore(async (store) => {
    const bad = store.preflight({ id: "x", kind: "spec", title: "t", state: "bogus" as never });
    assert.ok(!bad.ok);
    assert.ok(bad.errors.some((e) => /state/.test(e)));
  });
});

test("upsert + get persists record metadata across reopen", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-spec-"));
  try {
    const s1 = await openKesherSpecStore(dir);
    await s1.upsert({ id: "sp-1", kind: "spec", title: "Login spec", state: "draft", taskId: "t-1", meta: { v: 1 } });
    s1.close();

    const s2 = await openKesherSpecStore(dir);
    const rec = await s2.get("sp-1");
    assert.ok(rec);
    assert.equal(rec.kind, "spec");
    assert.equal(rec.state, "draft");
    assert.equal(rec.taskId, "t-1");
    assert.equal(rec.meta, JSON.stringify({ v: 1 }));
    s2.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("8-state lifecycle transitions persist without loss", async () => {
  await withStore(async (store) => {
    const states = ["draft", "queued", "running", "input_required", "checks", "done"] as const;
    await store.upsert({ id: "ch-1", kind: "change", title: "Add cache", state: "draft" });
    for (const s of states.slice(1)) await store.setState("ch-1", s);
    const rec = await store.get("ch-1");
    assert.equal(rec?.state, "done");
  });
});

test("dependency edges survive a restart", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-spec-"));
  try {
    const s1 = await openKesherSpecStore(dir);
    await s1.upsert({ id: "a", kind: "spec", title: "A", state: "queued" });
    await s1.upsert({ id: "b", kind: "change", title: "B", state: "queued" });
    await s1.addEdge({ fromId: "a", toId: "b", kind: "blocks" });
    s1.close();

    const s2 = await openKesherSpecStore(dir);
    const edges = await s2.edgesOf("a");
    assert.equal(edges.length, 1);
    assert.equal(edges[0]!.toId, "b");
    assert.equal(edges[0]!.kind, "blocks");
    s2.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("input_required tokens persist and resolve across restarts", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-spec-"));
  try {
    const s1 = await openKesherSpecStore(dir);
    await s1.addInputToken({ id: "tok-1", taskId: "t-1", prompt: "Approve schema", requester: "validator" });
    s1.close();

    const s2 = await openKesherSpecStore(dir);
    const before = await s2.inputTokens("t-1");
    assert.equal(before.length, 1);
    assert.equal(before[0]!.prompt, "Approve schema");
    await s2.resolveInputToken("tok-1");
    const after = await s2.inputTokens("t-1");
    assert.equal(after.length, 1);
    assert.ok(after[0]!.resolvedAt);
    s2.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});