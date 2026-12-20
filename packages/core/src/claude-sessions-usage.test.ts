import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readSessionsUsage, sourceKind, sumSession } from "./claude-sessions-usage.js";

const rec = (id: string, at: string, u: Record<string, number>, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ type: "assistant", timestamp: at, message: { id, usage: u }, ...extra });

test("sumSession counts a repeated message once, keeps cache reads apart and skips old records", () => {
  const now = Date.parse("2026-12-20T12:00:00Z");
  const text = [
    rec("a", "2026-12-19T00:00:00Z", { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000 }, { entrypoint: "sdk-cli", cwd: "C:\\work\\Proj" }),
    rec("a", "2026-12-19T00:00:01Z", { input_tokens: 10, output_tokens: 9, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000 }),
    rec("old", "2026-12-01T00:00:00Z", { input_tokens: 999 }),
    "not json",
  ].join("\n");
  const r = sumSession(text, now - 7 * 86_400_000);
  assert.deepEqual([r.tokens, r.cacheRead, r.entrypoint], [119, 1000, "sdk-cli"]);
});

test("sumSession counts per content-block records once and skips synthetic messages", () => {
  const u = { input_tokens: 3, output_tokens: 4 };
  const text = [
    JSON.stringify({ type: "assistant", requestId: "r1", message: { id: "m1", model: "m", usage: u } }),
    JSON.stringify({ type: "assistant", requestId: "r1", message: { id: "m1", model: "m", usage: u } }),
    JSON.stringify({ type: "assistant", requestId: "r2", message: { id: "m2", model: "<synthetic>", usage: u } }),
  ].join("\n");
  assert.equal(sumSession(text, 0).tokens, 7);
});

test("sourceKind tells tasks, remote control, bootkeh sims and chats apart", () => {
  assert.equal(sourceKind("sdk-cli", "/x/repo"), "tasks");
  assert.equal(sourceKind("remote-control", "/x/repo"), "remote");
  assert.equal(sourceKind("cli", "/x/Bootkeh-sim"), "bootkeh");
  assert.equal(sourceKind("cli", "/x/repo"), "chat");
});

test("readSessionsUsage groups by source, gives shares and never returns a path", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-sess-"));
  try {
    const now = Date.now();
    const at = new Date(now - 3600_000).toISOString();
    await mkdir(join(dir, "projects", "p1"), { recursive: true });
    await mkdir(join(dir, "projects", "p2"), { recursive: true });
    await writeFile(join(dir, "projects", "p1", "s.jsonl"), rec("m1", at, { input_tokens: 100, output_tokens: 100, cache_read_input_tokens: 800 }, { entrypoint: "sdk-cli", cwd: "/home/u/KesherAI" }) + "\n");
    await writeFile(join(dir, "projects", "p2", "s.jsonl"), rec("m2", at, { input_tokens: 50, output_tokens: 50 }, { entrypoint: "cli", cwd: "/home/u/Other" }) + "\n");
    const r = await readSessionsUsage(dir, now);
    assert.deepEqual(r.week, { tokens: 300, cacheRead: 800 });
    assert.deepEqual(r.sources.map((s) => [s.kind, s.label, s.share]), [["tasks", "KesherAI", 0.909], ["chat", "Other", 0.091]]);
    assert.equal(JSON.stringify(r).includes("/home/u"), false);
    assert.deepEqual((await readSessionsUsage(join(dir, "none"), now)).sources, []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
