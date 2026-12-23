import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { test } from "node:test";
import { openKesherSpecStore, type KesherSpecStore } from "./kesher-spec-store.js";

/** True where `node:sqlite` loads (Node 22+); the sqlite cases are skipped elsewhere. */
const hasSqlite = await import("node:sqlite").then(
  () => true,
  () => false,
);

const modes = [
  { name: "sqlite", forceJson: false, skip: !hasSqlite },
  { name: "json", forceJson: true, skip: false },
] as const;

for (const mode of modes) {
  const open = (dir: string) => openKesherSpecStore(dir, { forceJson: mode.forceJson });
  const t = (name: string, fn: () => Promise<void>) => test(`${mode.name}: ${name}`, { skip: mode.skip }, fn);

  async function withStore<T>(fn: (store: KesherSpecStore, dir: string) => Promise<T>): Promise<T> {
    const dir = await mkdtemp(join(tmpdir(), "kesher-spec-"));
    let store: KesherSpecStore | undefined;
    try {
      store = await open(dir);
      assert.equal(store.kind, mode.name);
      return await fn(store, dir);
    } finally {
      store?.close();
      await rm(dir, { recursive: true, force: true });
    }
  }

  t("preflight refuses invalid state and kind", async () => {
    await withStore(async (store) => {
      const bad = store.preflight({ id: "x", kind: "spec", title: "t", state: "bogus" as never });
      assert.ok(!bad.ok);
      assert.ok(bad.errors.some((e) => /state/.test(e)));
      await assert.rejects(store.upsert({ id: "x", kind: "nope" as never, title: "t", state: "draft" }), /preflight/);
    });
  });

  t("upsert + get persists record metadata across reopen", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kesher-spec-"));
    try {
      const s1 = await open(dir);
      await s1.upsert({ id: "sp-1", kind: "spec", title: "Login spec", state: "draft", taskId: "t-1", meta: { v: 1 } });
      s1.close();

      const s2 = await open(dir);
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

  t("upsert keeps createdAt, list filters by kind", async () => {
    await withStore(async (store) => {
      await store.upsert({ id: "a", kind: "spec", title: "A", state: "draft" });
      const first = await store.get("a");
      await store.upsert({ id: "a", kind: "spec", title: "A2", state: "queued" });
      await store.upsert({ id: "b", kind: "change", title: "B", state: "draft" });
      const again = await store.get("a");
      assert.equal(again?.createdAt, first?.createdAt);
      assert.equal(again?.title, "A2");
      assert.deepEqual((await store.list("spec")).map((r) => r.id), ["a"]);
      assert.equal((await store.list()).length, 2);
    });
  });

  t("8-state lifecycle transitions persist without loss", async () => {
    await withStore(async (store) => {
      const states = ["draft", "queued", "running", "input_required", "checks", "done"] as const;
      await store.upsert({ id: "ch-1", kind: "change", title: "Add cache", state: "draft" });
      for (const s of states.slice(1)) await store.setState("ch-1", s);
      const rec = await store.get("ch-1");
      assert.equal(rec?.state, "done");
      await assert.rejects(store.setState("ch-1", "bogus" as never), /invalid state/);
    });
  });

  t("dependency edges survive a restart", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kesher-spec-"));
    try {
      const s1 = await open(dir);
      await s1.upsert({ id: "a", kind: "spec", title: "A", state: "queued" });
      await s1.upsert({ id: "b", kind: "change", title: "B", state: "queued" });
      await s1.addEdge({ fromId: "a", toId: "b", kind: "blocks" });
      await s1.addEdge({ fromId: "a", toId: "b", kind: "blocks" });
      s1.close();

      const s2 = await open(dir);
      const edges = await s2.edgesOf("a");
      assert.equal(edges.length, 1);
      assert.equal(edges[0]!.toId, "b");
      assert.equal(edges[0]!.kind, "blocks");
      await s2.removeEdge("a", "b", "blocks");
      assert.equal((await s2.edgesOf("a")).length, 0);
      s2.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  t("input_required tokens persist and resolve across restarts", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kesher-spec-"));
    try {
      const s1 = await open(dir);
      await s1.addInputToken({ id: "tok-1", taskId: "t-1", prompt: "Approve schema", requester: "validator" });
      s1.close();

      const s2 = await open(dir);
      const before = await s2.inputTokens("t-1");
      assert.equal(before.length, 1);
      assert.equal(before[0]!.prompt, "Approve schema");
      assert.equal((await s2.inputTokens()).length, 1);
      await s2.resolveInputToken("tok-1");
      const after = await s2.inputTokens("t-1");
      assert.equal(after.length, 1);
      assert.ok(after[0]!.resolvedAt);
      assert.equal((await s2.inputTokens()).length, 0);
      s2.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}

test("json: concurrent writes all land and no temp file is left", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-spec-"));
  try {
    const s = await openKesherSpecStore(dir, { forceJson: true });
    await Promise.all(
      Array.from({ length: 10 }, (_, i) => s.upsert({ id: `r${i}`, kind: "spec", title: `R${i}`, state: "draft" })),
    );
    s.close();
    assert.deepEqual(await readdir(dir), ["kesher-specs.json"]);
    const s2 = await openKesherSpecStore(dir, { forceJson: true });
    assert.equal((await s2.list()).length, 10);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
