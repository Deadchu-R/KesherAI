import { test } from "node:test";
import assert from "node:assert/strict";
import type { DiskIndex } from "./disk-index.js";
import { diskEnv } from "./disk-rules.js";
import type { DupeResult } from "./disk-dupes.js";
import { diskTools, hideHome, mediaReview, showHome, sizeWords } from "./disk-tools.js";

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

const MB = 1024 ** 2;
const DAY = 86_400_000;
const now = Date.parse("2026-12-04T12:00:00Z");
const mediaIdx: DiskIndex = {
  ...idx,
  tree: {
    n: "/home/u", b: 9 * GB, c: 10,
    f: [{ n: "setup.iso", b: 5 * GB, m: now - 200 * DAY }, { n: "notes.txt", b: 300 * MB, m: now }, { n: "small.mp4", b: 20 * MB, m: now }],
    k: [{ n: "Videos", b: 3 * GB, c: 4, f: [{ n: "film.MKV", b: 2 * GB, m: now - 3 * DAY }, { n: "backup.zip", b: 400 * MB, m: now - 10 * DAY }] }],
  },
};

test("mediaReview: big media, images and archives only, biggest first, with their age", () => {
  const items = mediaReview(mediaIdx, now);
  assert.deepEqual(items.map((m) => [m.path, m.kind, m.ageDays]), [["/home/u/setup.iso", "image", 200], ["/home/u/Videos/film.MKV", "video", 3], ["/home/u/Videos/backup.zip", "archive", 10]]);
  assert.equal(mediaReview(mediaIdx, now, 1).length, 1);
  const win = mediaReview({ ...mediaIdx, root: "C:\\Users\\u", tree: { ...mediaIdx.tree, n: "C:\\Users\\u" } }, now);
  assert.equal(win[0]!.path, "C:\\Users\\u\\setup.iso");
});

test("disk_media_review: read only, hides the home folder, flags an old installer image", async () => {
  const t = diskTools({ index: async () => mediaIdx, env: e, now: () => now }).find((x) => x.spec.name === "disk_media_review")!;
  assert.equal(t.risk, "read");
  const out = ((await t.run({}, {} as never)) as { output: string }).output;
  assert.match(out, /~\/setup\.iso 5\.0 GB, image, untouched 200 days \(an old installer image/);
  assert.doesNotMatch(out, /\/home\/u/);
  assert.match(out, /Nothing was changed/);
  assert.match(((await t.run({}, {} as never)) as { output: string }).output, /The user sees it at #\/health$/);
});

test("disk_dupes: reads the last search only; none yet asks for one", async () => {
  const result: DupeResult = { at: "2026-12-03T10:00:00.000Z", ms: 5, folders: ["/home/u/x"], files: 9, wasted: 600 * MB, partial: false, groups: [{ bytes: 300 * MB, hash: "h", wasted: 300 * MB, files: [{ path: "/home/u/x/a.bin", modified: 1 }, { path: "/home/u/y/a.bin", modified: 2 }] }] };
  const tool = (r?: DupeResult) => diskTools({ index: async () => idx, env: e, dupes: async () => r }).find((x) => x.spec.name === "disk_dupes")!;
  assert.equal(tool().risk, "read");
  assert.match(((await tool().run({}, {} as never)) as { output: string }).output, /No duplicate search yet/);
  const out = ((await tool(result).run({}, {} as never)) as { output: string }).output;
  assert.match(out, /1 groups of identical files, 600 MB wasted/);
  assert.match(out, /2 copies of 300 MB .*~\/x\/a\.bin/);
  assert.doesNotMatch(out, /\/home\/u/);
  assert.match(((await tool({ ...result, groups: [], wasted: 0 }).run({}, {} as never)) as { output: string }).output, /no identical files/);
});

test("mediaReview: skips KesherAI's quarantine folder", () => {
  const withTrash: DiskIndex = {
    ...mediaIdx,
    tree: { ...mediaIdx.tree, k: [...(mediaIdx.tree.k ?? []), { n: ".kesher_trash", b: 8 * GB, c: 1, f: [{ n: "old.iso", b: 8 * GB, m: now - 2 * DAY }] }] },
  };
  assert.ok(!mediaReview(withTrash, now).some((m) => m.path.includes(".kesher_trash")));
});

test("disk_browse rescan: only starts a new scan", async () => {
  const asked: Array<string | undefined> = [];
  const t = diskTools({ index: async () => assert.fail("not read"), env: e, rescan: async (drive) => (asked.push(drive), true) }).find((x) => x.spec.name === "disk_browse")!;
  assert.match(((await t.run({ rescan: true, drive: "D:\\" }, {} as never)) as { output: string }).output, /A new scan started/);
  assert.deepEqual(asked, ["D:\\"]);
});
