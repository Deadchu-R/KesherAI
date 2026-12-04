import { test } from "node:test";
import assert from "node:assert/strict";
import type { DiskIndex } from "./disk-index.js";
import { diskEnv } from "./disk-rules.js";
import { diskTools, hideHome, showHome, sizeWords } from "./disk-tools.js";

const GB = 1024 ** 3;
const e = diskEnv("linux", {}, "/home/u", "/tmp");
const idx: DiskIndex = {
  at: "2026-12-04T10:00:00.000Z",
  ms: 1000,
  root: "/home/u",
  engine: "walker",
  entries: 100,
  partial: false,
  tree: { n: "/home/u", b: 10 * GB, c: 100, k: [{ n: ".cache", b: 4 * GB, c: 50, k: [{ n: "pip", b: 3 * GB, c: 40 }] }, { n: "work", b: 6 * GB, c: 50 }] },
};
const run = async (name: string, input: Record<string, unknown> = {}, i: DiskIndex | null = idx) => {
  const t = diskTools({ index: async () => i ?? undefined, env: e, now: () => Date.parse("2026-12-04T12:00:00Z") }).find((x) => x.spec.name === name)!;
  assert.equal(t.risk, "read");
  return ((await t.run(input, {} as never)) as { output: string }).output;
};

test("disk_browse: lists the folder largest first, hides the home folder, opens the Health page", async () => {
  const out = await run("disk_browse");
  assert.match(out, /^~: 10\.0 GB/);
  assert.ok(out.indexOf("~/work") < out.indexOf("~/.cache"));
  assert.doesNotMatch(out, /\/home\/u/);
  assert.match(out, /The user sees it at #\/health$/);
  assert.match(await run("disk_browse", { path: "~/.cache" }), /~\/\.cache\/pip 3\.0 GB/);
  assert.match(await run("disk_browse", { path: "/etc" }), /not in the index/);
});

test("disk_recommend: read only, lists what can be freed and asks the person to confirm", async () => {
  const out = await run("disk_recommend");
  assert.match(out, /Nothing was changed/);
  assert.match(out, /#\/health/);
  assert.doesNotMatch(out, /\/home\/u/);
});

test("disk_recommend: adds the fastest growing folders when there are two scans", async () => {
  const growth = async () => ({ from: { id: 1, at: Date.parse("2026-11-27T00:00:00Z"), bytes: 0 }, to: { id: 2, at: 0, bytes: 0 }, items: [{ path: "/home/u/.cache/pip", depth: 2, grew: 2 * GB, bytes: 3 * GB, isNew: false }] });
  const t = diskTools({ index: async () => idx, env: e, growth }).find((x) => x.spec.name === "disk_recommend")!;
  const out = ((await t.run({}, {} as never)) as { output: string }).output;
  assert.match(out, /Growing fastest since 2026-11-27:\n- ~\/\.cache\/pip \+2\.0 GB \(now 3\.0 GB\)/);
});

test("no index yet: both tools ask for a scan", async () => {
  assert.match(await run("disk_browse", {}, null), /not been indexed/);
  assert.match(await run("disk_recommend", {}, null), /not been indexed/);
});

test("home folder helpers and sizes", () => {
  assert.equal(hideHome("/home/u/a", e), "~/a");
  assert.equal(hideHome("/home/user2/a", e), "/home/user2/a");
  assert.equal(showHome("~/a", e), "/home/u/a");
  const w = diskEnv("win32", { LOCALAPPDATA: "C:\\Users\\X\\AppData\\Local" }, "C:\\Users\\X", "C:\\T");
  assert.equal(hideHome("c:\\users\\x\\Downloads", w), "~\\Downloads");
  assert.equal(sizeWords(1536 * 1024 ** 2), "1.5 GB");
  assert.equal(sizeWords(5 * 1024 ** 2), "5 MB");
});
