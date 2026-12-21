import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { LogReader } from "../log-reader.js";
import type { KesherServices } from "../services.js";
import { logRoutes } from "./logs.js";

test("muting and unmuting a log source persists in local settings", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-log-mute-"));
  const app = Fastify();
  try {
    const engineLog = () => ["E: out of memory"];
    logRoutes(app, {
      paths: { root },
      engine: { status: () => ({ log: engineLog() }) },
      comfy: { status: () => ({ log: [] }) },
      sd: {},
      unreal: {},
    } as unknown as KesherServices);

    const id = "engine-llama";
    const url = `/api/logs/sources/${id}/mute`;
    const persistedMute = async () => (await new LogReader({ root, home: root, engineLog }).list()).find((s) => s.id === id)?.muted;
    assert.equal((await app.inject({ method: "PUT", url, payload: { muted: "true" } })).statusCode, 400);
    assert.equal((await app.inject({ method: "PUT", url: "/api/logs/sources/nope/mute", payload: { muted: true } })).statusCode, 404);
    assert.equal((await app.inject({ method: "PUT", url, payload: { muted: true } })).statusCode, 200);
    const { sources } = (await app.inject({ url: "/api/logs/sources" })).json<{ sources: Array<{ id: string; muted?: boolean }> }>();
    assert.deepEqual(sources.filter((s) => s.muted).map((s) => s.id), [id]);
    assert.equal(await persistedMute(), true);
    assert.equal((await app.inject({ method: "PUT", url, payload: { muted: false } })).statusCode, 200);
    assert.equal(await persistedMute(), undefined);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("/api/logs: sources, search, patterns, labels; Explain needs a local model; files only on the computer", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-logs-"));
  const app = Fastify();
  try {
    await mkdir(join(root, "logs"), { recursive: true });
    await writeFile(join(root, "logs", "main.log"), "2026-11-24T10:00:00Z [ERROR] Hub answered 502\n2026-11-24T10:01:00Z [ERROR] Hub answered 503\n");
    const s = {
      paths: { root },
      engine: { status: () => ({ running: false, log: ["E: out of memory"], parallel: 1 }) },
      comfy: { status: () => ({ log: [] }) },
      sd: { logFile: join(root, "none.log") },
      unreal: {},
      registry: { resolve: () => { throw new Error("unknown model"); } },
      config: { activeModels: {} },
    } as unknown as KesherServices;
    logRoutes(app, s);

    const src = (await app.inject({ url: "/api/logs/sources" })).json() as { sources: Array<{ id: string }> };
    assert.ok(src.sources.some((x) => x.id === "kesher-main") && src.sources.some((x) => x.id === "engine-llama"));

    const found = (await app.inject({ url: "/api/logs/search?source=kesher-main&q=hub&levels=error" })).json() as { matched: number };
    assert.equal(found.matched, 2);
    assert.equal((await app.inject({ url: "/api/logs/search?source=kesher-main&q=(a%2B)%2B&regex=1" })).statusCode, 400);
    assert.equal((await app.inject({ url: "/api/logs/search?source=nope" })).statusCode, 404);

    const pats = (await app.inject({ url: "/api/logs/patterns?source=kesher-main" })).json() as { patterns: Array<{ id: string; count: number; lines?: number[] }> };
    assert.equal(pats.patterns[0]!.count, 2);
    assert.equal(pats.patterns[0]!.lines, undefined);
    const id = pats.patterns[0]!.id;
    assert.equal((await app.inject({ method: "PUT", url: `/api/logs/patterns/${id}/label`, payload: { source: "kesher-main", label: "bug" } })).statusCode, 200);
    assert.equal((await app.inject({ method: "PUT", url: `/api/logs/patterns/${id}/label`, payload: { source: "kesher-main", label: "wrong" } })).statusCode, 400);
    const lines = (await app.inject({ url: `/api/logs/patterns/${id}/lines?source=kesher-main` })).json() as { pattern: { label: string }; entries: unknown[] };
    assert.equal(lines.pattern.label, "bug");
    assert.equal(lines.entries.length, 2);

    const ex = await app.inject({ method: "POST", url: "/api/logs/explain", payload: { kind: "pattern", source: "kesher-main", patternId: id } });
    assert.equal(ex.statusCode, 400);
    assert.equal((ex.json() as { code: string }).code, "no-local-model");

    // The small watchdog model on the processor answers first; it failing hands over to the next runner (none here: 502).
    const asked: string[] = [];
    let cpuFails = false;
    const pool = { status: () => ({ playing: false, stopped: false, throttle: "none", roles: [{ role: "watchdog", model: "router-2b.gguf" }] }) };
    (s as { cpuModels?: unknown }).cpuModels = {
      enabled: () => true,
      pool,
      complete: async (role: string) => {
        asked.push(role);
        if (cpuFails) throw new Error("No watchdog model on this computer.");
        return "<think>x</think>The hub was down.";
      },
    };
    const cpu = (await app.inject({ method: "POST", url: "/api/logs/explain", payload: { kind: "pattern", source: "kesher-main", patternId: id } })).json() as { text: string; model: string };
    assert.deepEqual(asked, ["watchdog"]);
    assert.equal(cpu.text, "The hub was down.");
    assert.equal(cpu.model, "router-2b (CPU)");
    cpuFails = true;
    assert.equal((await app.inject({ method: "POST", url: "/api/logs/explain", payload: { kind: "pattern", source: "kesher-main", patternId: id } })).statusCode, 502);
    // While a game runs nothing local answers (and the CPU model is not asked).
    asked.length = 0;
    (s as { gameSignal?: unknown }).gameSignal = { blocksLocal: () => true, active: () => true, apps: () => ["GTA5"] };
    const game = await app.inject({ method: "POST", url: "/api/logs/explain", payload: { kind: "pattern", source: "kesher-main", patternId: id, lang: "he" } });
    assert.equal(game.statusCode, 409);
    assert.equal((game.json() as { code: string }).code, "game");
    assert.deepEqual(asked, []);
    delete (s as { gameSignal?: unknown }).gameSignal;
    delete (s as { cpuModels?: unknown }).cpuModels;

    // From a phone (not this computer) a file cannot be added or removed.
    const remote = { remoteAddress: "192.168.1.20" };
    assert.equal((await app.inject({ method: "POST", url: "/api/logs/files", payload: { path: "/etc/passwd" }, ...remote })).statusCode, 403);
    assert.equal((await app.inject({ method: "DELETE", url: "/api/logs/files/file-x", ...remote })).statusCode, 403);
    // On the computer, a file outside the home folder is refused.
    // (On Windows the temp folder is inside the home folder, often under an 8.3 short name: compare real paths.)
    if (!realpathSync.native(root).toLowerCase().startsWith(realpathSync.native(homedir()).toLowerCase())) assert.equal((await app.inject({ method: "POST", url: "/api/logs/files", payload: { path: join(root, "logs", "main.log") } })).statusCode, 400);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("GET /api/logs/merged: merged by time, limited, refuses unknown sources", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-logs-merged-"));
  const app = Fastify();
  try {
    await mkdir(join(root, "logs"), { recursive: true });
    // Same string in both files and in both orders, so the merge's time order and its tie-break can both be checked.
    await writeFile(join(root, "logs", "main.log"), "2026-11-24T10:00:00Z [ERROR] Hub answered 502\n2026-11-24T10:02:00Z [ERROR] Hub answered 504\n");
    await writeFile(join(root, "logs", "faults.jsonl"), "{\"at\":\"2026-11-24T10:01:00.000Z\",\"level\":\"error\",\"kind\":\"server\",\"message\":\"Hub answered 503\"}\n");
    const s = {
      paths: { root },
      engine: { status: () => ({ running: false, log: [], parallel: 1 }) },
      comfy: { status: () => ({ log: [] }) },
      sd: { logFile: join(root, "none.log") },
      unreal: {},
      registry: { resolve: () => { throw new Error("unknown model"); } },
      config: { activeModels: {} },
    } as unknown as KesherServices;
    logRoutes(app, s);

    // Only this test's own two logs: the reader also lists logs of the real computer (Unity's player logs in the
    // home folder), and on a developer's PC those pushed the list past the five a merge takes (400).
    const listed = ((await app.inject({ url: "/api/logs/sources" })).json() as { sources: Array<{ id: string }> }).sources.map((y) => y.id);
    const src = listed.filter((id) => id === "kesher-main" || id === "kesher-faults");
    assert.equal(src.length, 2);
    const merged = await app.inject({ url: `/api/logs/merged?sources=${src.join(",")}&q=Hub` });
    assert.equal(merged.statusCode, 200);
    const body = merged.json() as { lines: Array<{ source: string; entry: { msg: string; t?: number } }>; matched: number; truncated: boolean };
    assert.deepEqual(body.lines.map((l) => l.entry.msg), ["Hub answered 502", "Hub answered 503", "Hub answered 504"]);
    assert.equal(body.matched, 3);
    assert.equal(body.truncated, false);
    // Each line says which log it came from.
    assert.ok(body.lines.every((l) => src.includes(l.source)));

    // A limit keeps the newest lines of all (and says more matched than shown).
    const limited = await app.inject({ url: `/api/logs/merged?sources=${src.join(",")}&q=Hub&limit=2` });
    const lb = limited.json() as { lines: Array<{ entry: { msg: string } }>; matched: number; truncated: boolean };
    assert.deepEqual(lb.lines.map((l) => l.entry.msg), ["Hub answered 503", "Hub answered 504"]);
    assert.equal(lb.matched, 3);
    assert.equal(lb.truncated, true);

    // Only real sources are read.
    assert.equal((await app.inject({ url: "/api/logs/merged?sources=nope&q=x" })).statusCode, 404);
    assert.equal((await app.inject({ url: "/api/logs/merged?q=x" })).statusCode, 400);
    assert.equal((await app.inject({ url: `/api/logs/merged?sources=${Array.from({ length: 6 }, (_, i) => `s${i}`).join(",")}` })).statusCode, 400);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
