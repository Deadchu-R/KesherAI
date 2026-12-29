/** The identity check of the update screens' reads moved to kesherd (K42, design D6). */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { JobStore } from "./jobs.js";
import { askKesherdRoute, type KesherdPortOptions } from "./kesherd-port.js";
import { kesherdData, stopChild } from "./test-utils.js";
import { Updater } from "./updates.js";

const TOKEN = "test-token-0123456789";
/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). */
const skip = !process.env.KESHERD_BIN;

test("kesherd answers the running jobs and the update's progress as the app does (K42)", { skip }, async (t) => {
  const free = createServer();
  await new Promise<void>((done) => free.listen(0, "127.0.0.1", done));
  const port = (free.address() as { port: number }).port;
  free.close();
  const dir = await mkdtemp(join(tmpdir(), "kesherd-updates "));
  const data = join(dir, "data");
  const repo = join(dir, "repo");
  const outside = join(dir, "outside");
  await mkdir(join(repo, ".git"), { recursive: true });
  await mkdir(join(outside, ".git"), { recursive: true });
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(data, [repo])) }, stdio: "ignore" });
  t.after(async () => {
    await stopChild(child);
    await rm(dir, { recursive: true, force: true });
  });
  const options: KesherdPortOptions = { enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN } };
  const askJobs = () => askKesherdRoute("/api/jobs", data, options);
  for (let i = 0; i < 100 && (await askJobs()) === undefined; i++) await new Promise((r) => setTimeout(r, 50));

  const jobs = join(data, "jobs");
  const own = async () => JSON.stringify({ running: (await new JobStore(jobs).running()).map((j) => ({ id: j.id, key: j.key, startedAt: j.startedAt })) });
  assert.equal(await askJobs(), await own(), "no jobs folder");
  await mkdir(jobs, { recursive: true });
  const dead = spawnSync(process.execPath, ["-e", ""]).pid;
  const add = async (id: string, pid: number | undefined, startedAt: string, log: string) => {
    await writeFile(join(jobs, `${id}.log`), log);
    await writeFile(join(jobs, `${id}.json`), JSON.stringify({ id, key: `unreal-package:C:\\proj "א":${id}`, file: "x", args: [], log: join(jobs, `${id}.log`), pid, startedAt }, null, 2));
  };
  await add("a", process.pid, "2026-01-02T00:00:00.000Z", "> build\n");
  await add("b", process.pid, "2026-01-03T10:00:00.000Z", "x".repeat(10_000));
  await add("c", process.pid, "2026-01-02T00:00:00.000Z", "> build\n__KESHER_EXIT__ !ERRORLEVEL!\n");
  await add("done", process.pid, "2026-01-04T00:00:00.000Z", "out\r\n__KESHER_EXIT__ 1 \r\n");
  await add("gone", dead, "2026-01-05T00:00:00.000Z", "> build\n");
  await add("nopid", undefined, "2026-01-06T00:00:00.000Z", "> build\n");
  const listed = await askJobs();
  assert.equal(listed, await own());
  assert.deepEqual((JSON.parse(listed!) as { running: Array<{ id: string }> }).running.map((j) => j.id), ["b", "a", "c"]);
  await writeFile(join(jobs, "half.json"), '{"id":');
  assert.equal(await askJobs(), undefined, "a broken record is the app's to skip");

  const updater = new Updater(repo);
  const askProgress = (u: Updater) => askKesherdRoute("/api/updates/progress", data, options, u.statusAsk());
  assert.equal(await askProgress(updater), undefined, "no status file: the app's answer");
  const file = join(repo, ".kesher-update.json");
  const at = "2026-01-02T00:00:00.000Z";
  for (const state of [
    { running: true, step: "Building", log: Array.from({ length: 250 }, (_, i) => `line ${i} "א" \u0007`), startedAt: at },
    { running: false, step: "Done", log: ["$ git pull --ff-only"], startedAt: at, finishedAt: at },
    { running: false, step: "Building", log: [], startedAt: at, error: "Building failed (exit code 1)", finishedAt: at },
  ]) {
    await writeFile(file, JSON.stringify(state));
    assert.equal(await askProgress(updater), JSON.stringify(updater.status()), state.step);
  }
  await writeFile(join(outside, ".kesher-update.json"), JSON.stringify({ running: false, step: "Done", log: [] }));
  assert.equal(await askProgress(new Updater(outside)), undefined, "outside the allowed folders");
});
