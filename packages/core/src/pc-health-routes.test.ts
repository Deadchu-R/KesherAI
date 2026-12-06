import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKesherServer } from "./server.js";
import { buildIndex, saveIndex } from "./disk-index.js";
import { diskEnv } from "./disk-rules.js";
import { openSnapshots, recordSnapshot } from "./disk-snapshots.js";

/**
 * Regression (0.6.570/571, Windows): the Health page showed "Internal Server Error" and did not work, because
 * `disk-free-history.json` / `disk-scan.json` were empty or cut off (the system drive had been full) and the route
 * parsed them without a guard. Every Health and disk-manager endpoint must answer (never 500) on a first run and
 * with damaged state files, and with the Windows tools (wsl, DISM, powershell) missing.
 */
async function withServer(damage: boolean, run: (get: (url: string) => Promise<{ code: number; body: unknown }>, post: (url: string, payload: object) => Promise<number>) => Promise<void>) {
  const dataDir = await mkdtemp(join(tmpdir(), "kesher-core-"));
  if (damage) {
    await writeFile(join(dataDir, "disk-free-history.json"), "");
    await writeFile(join(dataDir, "disk-scan.json"), '{"last":');
    await writeFile(join(dataDir, "disk-index.json"), "{");
    await writeFile(join(dataDir, "pc-health-told.json"), "null");
  }
  const server = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [] });
  try {
    await run(
      async (url) => {
        const r = await server.app.inject({ method: "GET", url });
        return { code: r.statusCode, body: r.body.startsWith("{") ? r.json() : r.body };
      },
      async (url, payload) => (await server.app.inject({ method: "POST", url, payload })).statusCode,
    );
  } finally {
    await server.close();
  }
}

for (const damage of [false, true]) {
  test(`Health page and disk manager endpoints never answer 500 (${damage ? "damaged state files" : "first run"})`, async () => {
    await withServer(damage, async (get, post) => {
      const urls = ["/api/pc-health", "/api/pc-health?fresh=1&lang=he", "/api/pc-health/disk", "/api/pc-health/fixes", "/api/faults", "/api/pc-health/disk/index", "/api/pc-health/disk/browse", "/api/pc-health/disk/growth?days=7", "/api/pc-health/disk/recs", "/api/pc-health/disk/auto", "/api/pc-health/disk/win-tasks", "/api/pc-health/disk/vhdx?path=x", "/api/pc-health/disk/dupes", "/api/pc-health/disk/log"];
      for (const u of urls) assert.ok((await get(u)).code < 500, u);
      const main = await get("/api/pc-health");
      assert.equal(main.code, 200);
      const disk = (main.body as { disk: { freeHistory: unknown[]; scanning: boolean } }).disk;
      assert.ok(disk.freeHistory.length <= 1, "first run: at most the sample taken at start");
      const posts: Array<[string, object]> = [["/api/pc-health/disk/win-task", { id: "dism-cleanup" }], ["/api/pc-health/disk/vhdx/compact", { path: "x" }], ["/api/pc-health/disk/trash/free", {}], ["/api/pc-health/disk/undo", {}], ["/api/pc-health/disk/fix", { ids: ["a"] }], ["/api/pc-health/disk/explain", { path: "/x" }]];
      for (const [u, b] of posts) assert.ok((await post(u, b)) < 500, u);
    });
  });
}

test("/api/pc-health answers with realistic filled state (two scans, big byte counts, odd folder names, a scan of an old shape)", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "kesher-core-"));
  const folder = (name: string, bytes: number) => ({ name, bytes, files: 12, partial: false, children: [{ name: "ילדים \\ 'x' \u202e\u{1F4C1}", bytes: bytes / 2, files: 3 }] });
  const scan = (at: string, n: number) => ({ at, ms: 4000, roots: [folder("Users", n * 1024 ** 3), folder("C:\\Program Files (x86)", 7e12), folder("weird\u0000name", 1)] });
  const now = Date.now();
  await writeFile(join(dataDir, "disk-scan.json"), JSON.stringify({ last: scan(new Date(now).toISOString(), 300), prev: { at: "garbage", ms: "x", roots: null }, system: { at: new Date(now).toISOString(), vhdx: null } }));
  await writeFile(join(dataDir, "disk-free-history.json"), JSON.stringify(Array.from({ length: 288 }, (_, i) => ({ at: now - (288 - i) * 600_000, free: 40e9 - i * 1e8 }))));
  const server = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [] });
  try {
    for (const u of ["/api/pc-health", "/api/pc-health/disk"]) {
      const r = await server.app.inject({ method: "GET", url: u });
      assert.equal(r.statusCode, 200, `${u}: ${r.body.slice(0, 200)}`);
    }
    const body = (await server.app.inject({ method: "GET", url: "/api/pc-health" })).json() as { disk?: unknown; unavailable?: string[]; items: unknown[] };
    // A part that cannot be built is named, never a 500 for the page.
    assert.ok(body.disk || body.unavailable?.includes("disk"));
    assert.ok(Array.isArray(body.items));
  } finally {
    await server.close();
  }
});

test("disk manager endpoints answer with a real index and several snapshots (browse, recs, growth, vhdx)", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "kesher-core-"));
  const tree = await mkdtemp(join(tmpdir(), "kesher-core-tree-"));
  await mkdir(join(tree, "דוגמה 'x'", "WSL"), { recursive: true });
  for (const f of [join(tree, "דוגמה 'x'", "WSL", "ext4.vhdx"), join(tree, "big.bin")]) {
    await writeFile(f, ""); // then sparse: big enough to be kept
    await truncate(f, 40 * 1024 ** 2);
  }
  const idx = await buildIndex(tree);
  await saveIndex(dataDir, idx);
  const snaps = await openSnapshots(dataDir);
  await recordSnapshot(snaps, idx, diskEnv());
  await recordSnapshot(snaps, { ...idx, at: new Date(Date.now() + 1000).toISOString() }, diskEnv());
  await snaps.close();
  const server = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [] });
  try {
    for (const u of ["/api/pc-health/disk/index", "/api/pc-health/disk/browse", `/api/pc-health/disk/browse?path=${encodeURIComponent(tree)}`, "/api/pc-health/disk/growth?days=7", "/api/pc-health/disk/recs", "/api/pc-health/disk/win-tasks", `/api/pc-health/disk/vhdx?path=${encodeURIComponent(join(tree, "x.vhdx"))}`, "/api/pc-health"]) {
      const r = await server.app.inject({ method: "GET", url: u });
      assert.ok(r.statusCode < 500, `${u}: ${r.statusCode} ${r.body.slice(0, 200)}`);
    }
  } finally {
    await server.close();
  }
});

test("disk manager: drives list, a drive that is not listed is refused, rules import and clear", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "kesher-core-"));
  const server = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [] });
  try {
    const drives = (await server.app.inject({ method: "GET", url: "/api/pc-health/disk/drives" })).json() as { drives: Array<{ system: boolean }> };
    assert.equal(drives.drives[0]?.system, true);
    for (const u of ["/api/pc-health/disk/index?drive=Q%3A%5CNope", "/api/pc-health/disk/recs?drive=%2Fetc", "/api/pc-health/disk/browse?drive=zzz"]) assert.equal((await server.app.inject({ method: "GET", url: u })).statusCode, 400, u);
    assert.equal((await server.app.inject({ method: "POST", url: "/api/pc-health/disk/fix", payload: { ids: ["a"], drive: "/etc" } })).statusCode, 400);
    assert.equal((await server.app.inject({ method: "GET", url: "/api/pc-health/disk/rules" })).json<{ imported: boolean }>().imported, false);
    assert.equal((await server.app.inject({ method: "POST", url: "/api/pc-health/disk/rules", payload: { text: "hello" } })).statusCode, 400);
    const ini = "[Foo *]\nFileKey1=%LocalAppData%\\Foo\\Cache|*.*\n[Bad *]\nFileKey1=%SystemRoot%\\System32|*.*\n";
    const up = await server.app.inject({ method: "POST", url: "/api/pc-health/disk/rules", payload: { text: ini, name: "winapp2.ini" } });
    // The env of a Windows list needs a Windows computer; elsewhere nothing in it fits (a clear 400), never a crash.
    assert.ok(up.statusCode === 200 || up.statusCode === 400, up.body);
    if (up.statusCode === 200) assert.equal(up.json<{ count: number }>().count, 1);
    const cleared = await server.app.inject({ method: "DELETE", url: "/api/pc-health/disk/rules" });
    assert.equal(cleared.json<{ imported: boolean }>().imported, false);
  } finally {
    await server.close();
  }
});
