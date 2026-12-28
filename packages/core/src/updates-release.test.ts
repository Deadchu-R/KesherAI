import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { InstallWhenFree } from "./install-when-free.js";
import { applyPartsOrInstaller, partsUpdateRoutes } from "./routes/parts-update.js";
import type { KesherServices } from "./services.js";
import { INSTALL_GRACE_MS, INSTALL_LOCK_MS, Updater, compareVersions, installLocked, installerFor, noteRunVersion } from "./updates.js";

test("versions and installers", () => {
  assert.ok(compareVersions("0.10.0", "0.4.1") > 0);
  assert.equal(compareVersions("v0.4.1", "0.4.1"), 0);
  const names = ["KesherAI-Setup-0.4.2.exe", "KesherAI-Setup-0.4.2.exe.blockmap", "KesherAI-0.4.2-arm64.dmg", "KesherAI-0.4.2.AppImage"];
  assert.equal(installerFor(names, "win32", "x64"), "KesherAI-Setup-0.4.2.exe");
  assert.equal(installerFor(names, "darwin", "arm64"), "KesherAI-0.4.2-arm64.dmg");
  assert.equal(installerFor(names, "linux", "x64", true), "KesherAI-0.4.2.AppImage");
});

const NAMES = ["KesherAI-Setup-0.4.2.exe", "KesherAI-0.4.2-arm64.dmg", "KesherAI-0.4.2-x64.dmg", "KesherAI-0.4.2.AppImage", "KesherAI-0.4.2.deb"];
const HELLO_SHA512 = createHash("sha512").update("hello").digest("base64");

test("an installed copy finds a newer release, downloads the installer and runs it", async () => {
  const srv = createServer((req, res) => {
    const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
    if (req.url === "/repos/o/r/releases?per_page=10") {
      res.writeHead(200, { "content-type": "application/json" });
      // 0.4.3 is still being built: no installers yet.
      return res.end(JSON.stringify([
        { tag_name: "v0.4.3", name: "KesherAI 0.4.3", body: "", assets: [] },
        { tag_name: "v0.4.2", name: "KesherAI 0.4.2", body: "### New\n- **Google:** Drive files\n- Fixes", assets: [...NAMES.slice(0, 4), "latest.yml", "latest-mac.yml", "latest-linux.yml"].map((name) => ({ name, size: 5, browser_download_url: `${base}/dl/${name}` })) },
      ]));
    }
    // The release's update feed: every installer with its sha512 (an installer with no fingerprint is never run).
    if (req.url?.startsWith("/dl/latest")) return res.end(NAMES.map((n) => `  - url: ${n}\n    sha512: ${HELLO_SHA512}`).join("\n"));
    if (req.url?.startsWith("/dl/")) return res.end("hello");
    res.writeHead(404).end();
  });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  const api = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  let installed = "";
  // A started installer (a handle) is one that runs; one that is only kept holds no lock (tested below).
  const u = new Updater(await mkdtemp(join(tmpdir(), "kesher-upd-")), { version: "0.4.1", repo: "o/r", api, install: async (f) => ((installed = f), { exited: new Promise<number | null>(() => undefined) }) });
  assert.equal((await u.version()).version, "0.4.1");
  const c = await u.check();
  assert.equal(c.latestVersion, "0.4.2");
  assert.equal(c.building, "0.4.3");
  assert.deepEqual(c.newCommits.map((x) => x.subject), ["Google: Drive files", "Fixes"]);
  await u.apply();
  for (let i = 0; i < 500 && u.status().running; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(u.status().step, "Done");
  assert.equal(await readFile(installed, "utf8"), "hello");
  await assert.rejects(u.apply(), /being installed/, "no second installer while the first one runs");
  // Up to date: nothing to install.
  const same = new Updater(await mkdtemp(join(tmpdir(), "kesher-upd-")), { version: "0.4.2", repo: "o/r", api, install: async () => undefined });
  const sameCheck = await same.check();
  assert.equal(sameCheck.newCommits.length, 0);
  assert.equal(sameCheck.building, "0.4.3");
  srv.closeAllConnections();
  srv.close();
});

test("Linux: an AppImage copy gets the AppImage, a .deb install gets the .deb", () => {
  const names = ["KesherAI-0.6.127.AppImage", "KesherAI-0.6.127.deb", "latest-linux.yml"];
  assert.equal(installerFor(names, "linux", "x64", true), "KesherAI-0.6.127.AppImage");
  assert.equal(installerFor(names, "linux", "x64", false), "KesherAI-0.6.127.deb");
  assert.equal(installerFor(["KesherAI-0.6.127.AppImage"], "linux", "x64", false), "KesherAI-0.6.127.AppImage");
});

test("an installer with no fingerprint in the release's feed is deleted, not run", async () => {
  const srv = createServer((req, res) => {
    const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
    if (req.url === "/repos/o/r/releases?per_page=10") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify([{ tag_name: "v0.4.2", name: "KesherAI 0.4.2", body: "", assets: [...NAMES.slice(0, 4), "latest.yml", "latest-mac.yml", "latest-linux.yml"].map((name) => ({ name, size: 5, browser_download_url: `${base}/dl/${name}` })) }]));
    }
    // A feed that does not list the installer (or did not load).
    if (req.url?.startsWith("/dl/latest")) return res.end("version: 0.4.2\n");
    if (req.url?.startsWith("/dl/")) return res.end("hello");
    res.writeHead(404).end();
  });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  const api = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  let ran = false;
  const u = new Updater(await mkdtemp(join(tmpdir(), "kesher-upd-")), { version: "0.4.1", repo: "o/r", api, install: async () => { ran = true; } });
  await u.check();
  await u.apply();
  for (let i = 0; i < 500 && u.status().running; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(ran, false);
  assert.match(JSON.stringify(u.status()), /fingerprint/);
  srv.closeAllConnections();
  srv.close();
});

test("what's new: releases newest first with their bullet points; drafts and pre-releases left out", async () => {
  const srv = createServer((req, res) => {
    if (req.url === "/repos/o/r/releases?per_page=30") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify([
        { tag_name: "v0.4.1", body: "- Old fix", published_at: "2026-01-01T00:00:00Z" },
        { tag_name: "v0.4.10", body: "### New\n- **Big:** thing\n- Small\nnot a bullet", published_at: "2026-02-01T00:00:00Z" },
        { tag_name: "v0.5.0-beta", body: "- beta" },
        { tag_name: "v0.4.9", draft: true, body: "- draft" },
      ]));
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  const api = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  const u = new Updater(await mkdtemp(join(tmpdir(), "kesher-upd-")), { version: "0.4.1", repo: "o/r", api, install: async () => undefined });
  const h = await u.history();
  assert.deepEqual(h.map((r) => r.version), ["0.4.10", "0.4.1"]);
  assert.deepEqual(h[0]?.notes, ["Big: thing", "Small"]);
  srv.closeAllConnections();
  srv.close();
});

test("install lock: 10 minutes from the start, lifted 2 minutes after the installer ended", () => {
  const t0 = 1_000_000;
  assert.equal(installLocked({ startedAt: 0 }, t0), false, "no installer started");
  assert.equal(installLocked({ startedAt: t0 }, t0 + 5 * 60_000), true);
  assert.equal(installLocked({ startedAt: t0 }, t0 + INSTALL_LOCK_MS), false, "the 10 minutes are over");
  const ended = t0 + 60_000;
  assert.equal(installLocked({ startedAt: t0, endedAt: ended }, ended + INSTALL_GRACE_MS - 1), true, "still within the grace");
  assert.equal(installLocked({ startedAt: t0, endedAt: ended }, ended + INSTALL_GRACE_MS), false, "the app did not restart: try again");
});

test("an installer that ends while the app stays: the lock is lifted and the screen says it did not finish, with Retry", async () => {
  const srv = createServer((req, res) => {
    const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
    if (req.url === "/repos/o/r/releases?per_page=10") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify([{ tag_name: "v0.4.2", name: "KesherAI 0.4.2", body: "", assets: [...NAMES.slice(0, 4), "latest.yml", "latest-mac.yml", "latest-linux.yml"].map((name) => ({ name, size: 5, browser_download_url: `${base}/dl/${name}` })) }]));
    }
    if (req.url?.startsWith("/dl/latest")) return res.end(NAMES.map((n) => `  - url: ${n}\n    sha512: ${HELLO_SHA512}`).join("\n"));
    if (req.url?.startsWith("/dl/")) return res.end("hello");
    res.writeHead(404).end();
  });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  const api = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  let runs = 0;
  let end!: (code: number | null) => void;
  const exited = new Promise<number | null>((r) => (end = r));
  const u = new Updater(await mkdtemp(join(tmpdir(), "kesher-upd-")), { version: "0.4.1", repo: "o/r", api, install: async () => { runs++; return { exited }; } });
  u.setInstallGrace(60);
  const told: string[] = [];
  u.onInstallFailed = (e) => told.push(e);
  try {
    await u.check();
    await u.apply();
    for (let i = 0; i < 100 && (u.status().running || runs === 0); i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(runs, 1);
    await assert.rejects(u.apply(), /being installed/, "locked while the installer runs");
    end(1);
    for (let i = 0; i < 100 && !u.status().installFailed; i++) await new Promise((r) => setTimeout(r, 20));
    const st = u.status();
    assert.equal(st.installFailed, true);
    assert.equal(st.error, "ההתקנה הסתיימה עם קוד שגיאה 1 — נסה שוב");
    assert.ok(st.log.some((l) => /exit code 1/.test(l)), "the log says how the installer ended");
    assert.deepEqual(told, ["ההתקנה הסתיימה עם קוד שגיאה 1 — נסה שוב"], "the phone is told once");
    const [a] = u.lastAttempts();
    assert.equal(a?.ok, false);
    assert.equal(a?.exitCode, 1);
    assert.equal(a?.from, "0.4.1");
    assert.equal(a?.to, "0.4.2");
    assert.match(a?.reason ?? "", /exit code 1/);
    // Retry is possible again.
    await u.apply();
    for (let i = 0; i < 100 && runs < 2; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(runs, 2);
  } finally {
    srv.closeAllConnections();
    srv.close();
  }
});

test("exit 0 and the same version: recorded as ok first, then as failed after the grace, and the lock is lifted", async () => {
  const srv = createServer((req, res) => {
    const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
    if (req.url === "/repos/o/r/releases?per_page=10") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify([{ tag_name: "v0.4.2", name: "KesherAI 0.4.2", body: "", assets: [...NAMES.slice(0, 4), "latest.yml", "latest-mac.yml", "latest-linux.yml"].map((name) => ({ name, size: 5, browser_download_url: `${base}/dl/${name}` })) }]));
    }
    if (req.url?.startsWith("/dl/latest")) return res.end(NAMES.map((n) => `  - url: ${n}\n    sha512: ${HELLO_SHA512}`).join("\n"));
    if (req.url?.startsWith("/dl/")) return res.end("hello");
    res.writeHead(404).end();
  });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  const api = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  let runs = 0;
  let end!: (code: number | null) => void;
  const exited = new Promise<number | null>((r) => (end = r));
  const u = new Updater(await mkdtemp(join(tmpdir(), "kesher-upd-")), { version: "0.4.1", repo: "o/r", api, install: async () => { runs++; return { exited }; } });
  u.setInstallGrace(60);
  const told: string[] = [];
  u.onInstallFailed = (e) => told.push(e);
  try {
    await u.check();
    await u.apply();
    for (let i = 0; i < 100 && (u.status().running || runs === 0); i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(runs, 1);
    await assert.rejects(u.apply(), /being installed/, "locked while the installer runs");
    end(0);
    for (let i = 0; i < 100 && u.lastAttempts().length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(u.lastAttempts()[0]?.ok, true, "exit 0 counts as ok until the grace is over");
    for (let i = 0; i < 100 && !u.status().installFailed; i++) await new Promise((r) => setTimeout(r, 20));
    const [a] = u.lastAttempts();
    assert.equal(u.lastAttempts().length, 1);
    assert.equal(a?.ok, false);
    assert.equal(a?.exitCode, 0);
    assert.match(a?.reason ?? "", /still the old version/);
    assert.equal(told.length, 1);
    // Retry is possible again.
    await u.apply();
    for (let i = 0; i < 100 && runs < 2; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(runs, 2);
  } finally {
    srv.closeAllConnections();
    srv.close();
  }
});

test("process mutex: a second KesherAI process cannot start an installer beside a running one; a failing installer frees it", async () => {
  const srv = createServer((req, res) => {
    const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
    if (req.url === "/repos/o/r/releases?per_page=10") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify([{ tag_name: "v0.4.2", name: "KesherAI 0.4.2", body: "", assets: [...NAMES.slice(0, 4), "latest.yml", "latest-mac.yml", "latest-linux.yml"].map((name) => ({ name, size: 5, browser_download_url: `${base}/dl/${name}` })) }]));
    }
    if (req.url?.startsWith("/dl/latest")) return res.end(NAMES.map((n) => `  - url: ${n}\n    sha512: ${HELLO_SHA512}`).join("\n"));
    if (req.url?.startsWith("/dl/")) return res.end("hello");
    res.writeHead(404).end();
  });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  const api = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  const lockFile = join(await mkdtemp(join(tmpdir(), "kesher-lock-")), "install.lock");
  let runs = 0;
  let end!: (code: number | null) => void;
  const exited = new Promise<number | null>((r) => (end = r));
  // The simulated installer: it never closes the app and ends with exit code 2 (like "The ZIP file is damaged").
  const first = new Updater(await mkdtemp(join(tmpdir(), "kesher-upd-")), { version: "0.4.1", repo: "o/r", api, lockFile, install: async () => { runs++; return { exited }; } });
  // A second process (a restarted server): its own updater, the same data folder.
  const second = new Updater(await mkdtemp(join(tmpdir(), "kesher-upd-")), { version: "0.4.1", repo: "o/r", api, lockFile, install: async () => { runs++; return { exited: new Promise<number | null>(() => undefined) }; } });
  try {
    await first.check();
    await first.apply();
    for (let i = 0; i < 100 && (first.status().running || runs === 0); i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(runs, 1);
    await second.check();
    await assert.rejects(second.apply(), /another KesherAI process/, "the lock file blocks the second process");
    assert.equal(runs, 1, "no second installer");
    end(2);
    for (let i = 0; i < 100 && !first.status().installFailed; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(first.status().error, "ההתקנה הסתיימה עם קוד שגיאה 2 — נסה שוב", "the error is shown, not silent");
    assert.equal(first.lastAttempts()[0]?.exitCode, 2);
    for (let i = 0; i < 100 && existsSync(lockFile); i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(existsSync(lockFile), false, "the failed install frees the lock");
    // Now the other process may try.
    await second.apply();
    for (let i = 0; i < 100 && runs < 2; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(runs, 2);
  } finally {
    srv.closeAllConnections();
    srv.close();
  }
});

test("a failed update in parts is noted in the last tries and the log", () => {
  const u = new Updater("/nonexistent", { version: "0.4.1", repo: "o/r", install: async () => undefined });
  u.notePartsFallback("The ZIP file is damaged", "0.4.2");
  const [a] = u.lastAttempts();
  assert.equal(a?.ok, false);
  assert.equal(a?.to, "0.4.2");
  assert.match(a?.reason ?? "", /ZIP file is damaged.*full installer/);
  assert.ok(u.status().log.some((l) => /ZIP file is damaged/.test(l)));
});

test("lastAttempts keeps the newest 5, newest first", () => {
  const u = new Updater("/nonexistent", { version: "0.4.1", repo: "o/r", install: async () => undefined });
  const note = (u as unknown as { noteAttempt(to: string, c: number | null, ok: boolean, r: string): void }).noteAttempt.bind(u);
  for (let i = 1; i <= 7; i++) note(`0.4.${i}`, 1, false, "x");
  assert.deepEqual(u.lastAttempts().map((x) => x.to), ["0.4.7", "0.4.6", "0.4.5", "0.4.4", "0.4.3"]);
});

test("noteRunVersion: says 'updated from' once after an update; first start and a downgrade say nothing", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "kesher-ver-")), "last-version.txt");
  assert.equal(await noteRunVersion(file, "0.6.463"), undefined, "first start");
  assert.equal(await noteRunVersion(file, "0.6.463"), undefined, "same version");
  assert.equal(await noteRunVersion(file, "0.6.470"), "0.6.463");
  assert.equal(await noteRunVersion(file, "0.6.470"), undefined, "only once");
  assert.equal(await noteRunVersion(file, "0.6.460"), undefined, "a downgrade");
  assert.equal((await readFile(file, "utf8")).trim(), "0.6.460");
});

test("an installer that cannot start is recorded and told, and so is a fallback that never got that far", async () => {
  const srv = createServer((req, res) => {
    const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
    if (req.url === "/repos/o/r/releases?per_page=10") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify([{ tag_name: "v0.4.2", name: "KesherAI 0.4.2", body: "", assets: [...NAMES.slice(0, 4), "latest.yml", "latest-mac.yml", "latest-linux.yml"].map((name) => ({ name, size: 5, browser_download_url: `${base}/dl/${name}` })) }]));
    }
    if (req.url?.startsWith("/dl/latest")) return res.end(NAMES.map((n) => `  - url: ${n}\n    sha512: ${HELLO_SHA512}`).join("\n"));
    if (req.url?.startsWith("/dl/")) return res.end("hello");
    res.writeHead(404).end();
  });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  const api = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  const logs = await mkdtemp(join(tmpdir(), "kesher-upd-log-"));
  const u = new Updater(await mkdtemp(join(tmpdir(), "kesher-upd-")), { version: "0.4.1", repo: "o/r", api, install: () => Promise.reject(new Error("spawn EACCES")) }, logs);
  const told: string[] = [];
  u.onInstallFailed = (e) => told.push(e);
  await u.apply();
  for (let i = 0; i < 500 && u.status().running; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(u.status().error, "spawn EACCES");
  assert.deepEqual(told, ["spawn EACCES"]);
  await u.reportStartFailed("No newer installer was found.");
  assert.equal(u.status().error, "No newer installer was found.");
  assert.equal(told.length, 2);
  assert.equal(u.lastAttempts()[0]!.ok, false);
  assert.ok((await readdir(logs)).length >= 1);
  srv.closeAllConnections();
  srv.close();
});

for (const how of ["stop-and-update", "install when free"] as const) {
  test(`an installer already downloaded and kept for the next close is started by ${how}, not fetched again`, async () => {
    let downloads = 0;
    const srv = createServer((req, res) => {
      const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
      if (req.url === "/repos/o/r/releases?per_page=10") {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify([{ tag_name: "v0.4.2", name: "KesherAI 0.4.2", body: "", assets: [...NAMES.slice(0, 4), "latest.yml", "latest-mac.yml", "latest-linux.yml"].map((name) => ({ name, size: 5, browser_download_url: `${base}/dl/${name}` })) }]));
      }
      if (req.url?.startsWith("/dl/latest")) return res.end(NAMES.map((n) => `  - url: ${n}\n    sha512: ${HELLO_SHA512}`).join("\n"));
      if (req.url?.startsWith("/dl/")) {
        downloads++;
        return res.end("hello");
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
    const api = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
    // As the app does: the automatic check's download is only kept (no handle), a later one is started.
    let auto = true;
    const installs: string[] = [];
    const u = new Updater(await mkdtemp(join(tmpdir(), "kesher-upd-")), {
      version: "0.4.1",
      repo: "o/r",
      api,
      install: async (f) => {
        installs.push(f);
        return auto ? undefined : { exited: new Promise<number | null>(() => undefined) };
      },
    });
    const settle = async () => {
      for (let i = 0; i < 500 && u.status().running; i++) await new Promise((r) => setTimeout(r, 20));
    };
    await u.check();
    await u.apply();
    await settle();
    assert.equal(u.keptVersion(), "0.4.2");
    auto = false;
    const s = { updater: u } as unknown as KesherServices;
    if (how === "stop-and-update") {
      const app = Fastify();
      await partsUpdateRoutes(app, s);
      assert.equal((await app.inject({ method: "POST", url: "/api/updates/stop-and-update" })).statusCode, 200);
    } else {
      const free = { chats: 0, selfWork: false, downloads: 0, updating: false, study: false };
      const waiter = new InstallWhenFree({ state: async () => free, available: async () => (await u.check()).newCommits.length > 0, apply: () => applyPartsOrInstaller(s), everyMs: 3_600_000 });
      waiter.set(true);
      for (let i = 0; i < 500 && installs.length < 2; i++) await new Promise((r) => setTimeout(r, 20));
      waiter.stop();
    }
    await settle();
    assert.equal(downloads, 1);
    assert.equal(installs.length, 2);
    assert.equal(installs[1], installs[0]);
    assert.equal(u.keptVersion(), undefined);
    assert.ok(u.status().log.some((l) => l.includes("Already downloaded")));
    srv.closeAllConnections();
    srv.close();
  });
}
