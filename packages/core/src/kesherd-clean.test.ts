/** The cleaner's delete in kesherd: the same made-up tree cleaned by both, and what kesherd refuses. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { createServer as createHttpServer, type ServerResponse } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { cleanInKesherd } from "./kesherd-clean.js";
import { cleanSpots, cleanSpotsNow, type CleanSpot } from "./pc-clean.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). */
const skip = !process.env.KESHERD_BIN;

/** The environment of a made-up computer under `home`. */
const computer = (home: string): NodeJS.ProcessEnv => ({ HOME: home, USERPROFILE: home, LOCALAPPDATA: join(home, "Local"), TEMP: join(home, "Temp") });

/** The cleaner's folders under a made-up home, with old, new and linked files. */
async function fill(home: string): Promise<void> {
  const old = new Date(Date.now() - 48 * 3_600_000);
  const put = async (path: string, size: number, aged = true) => {
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, "x".repeat(size));
    if (aged) await utimes(path, old, old);
  };
  await put(join(home, "outside", "mine"), 5000);
  for (const spot of cleanSpots(computer(home)).filter((s) => !s.closeFirst)) {
    for (const dir of spot.dirs) {
      await put(join(dir, "a.tmp"), 10);
      await put(join(dir, "תיקייה", "deeper", "c"), 3000);
      await put(join(dir, "kept", "new"), 7, false);
      // A junction needs no rights on Windows.
      await symlink(join(home, "outside"), join(dir, "link"), "junction");
    }
  }
}

const left = async (home: string) => (await readdir(home, { recursive: true })).sort();

/** A running kesherd whose environment is the computer under `home`. */
async function setup(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "kesherd-clean "));
  const app = await mkdtemp(join(tmpdir(), "kesherd-clean-app "));
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, ...computer(home), KESHERD_TOKEN: TOKEN, ...(await kesherdData(app)) }, stdio: "ignore" });
  t.after(async () => {
    await stopChild(child);
    for (const d of [home, app]) await rm(d, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const s = { config: { kesherd: { enabled: true } }, paths: { root: app }, kesherd: { target: () => ({ url, token: TOKEN }) } } as never;
  return { home, s };
}

test("the cleaner's delete: kesherd deletes what the app deletes", { skip }, async (t) => {
  const { home, s } = await setup(t);
  const twin = await mkdtemp(join(tmpdir(), "kesherd-clean-twin "));
  t.after(() => rm(twin, { recursive: true, force: true }));
  await fill(home);
  await fill(twin);
  const spots = cleanSpots(computer(home));
  const ids = spots.filter((x) => !x.closeFirst).map((x) => x.id);
  const there = await cleanInKesherd(s, ids, spots);
  assert.deepEqual(there, await cleanSpotsNow(ids, cleanSpots(computer(twin))));
  assert.deepEqual(await left(home), await left(twin));
  assert.equal((await left(join(home, "outside"))).length, 1);
});

test("the cleaner's delete: other folders, and places that need a program closed, are left to the app", { skip }, async (t) => {
  const { home, s } = await setup(t);
  await fill(home);
  const before = await left(home);
  const spots = cleanSpots(computer(home));
  const ids = spots.filter((x) => !x.closeFirst).map((x) => x.id);
  const elsewhere = spots.map((x) => ({ ...x, dirs: [join(home, "outside")] }));
  assert.equal(await cleanInKesherd(s, ids, elsewhere), undefined);
  assert.equal(await cleanInKesherd(s, ids, spots.map((x) => ({ ...x, olderThanHours: 0 }))), undefined);
  assert.equal(await cleanInKesherd(s, ["cache"], [{ ...spots[0]!, id: "cache", closeFirst: ["x.exe"] }]), undefined);
  assert.equal(await cleanInKesherd(s, ["chrome"], cleanSpots(computer(home), "win32")), undefined);
  assert.deepEqual(await left(home), before);
});

/** An app whose kesherd is a stand-in that reads the request and then does `reply`. */
async function standIn(t: TestContext, reply: (res: ServerResponse) => void) {
  let starts = 0;
  const server = createHttpServer((req, res) => {
    req.resume().on("end", () => {
      starts++;
      reply(res);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  t.after(() => void server.close());
  const s = { config: { kesherd: { enabled: true } }, paths: { root: tmpdir() }, kesherd: { target: () => ({ url: `http://127.0.0.1:${port}`, token: TOKEN }) } } as never;
  return { s, server, starts: () => starts };
}

const spot: CleanSpot = { id: "cache", he: "א", en: "a", noteHe: "ב", noteEn: "b", dirs: [join(tmpdir(), "nothing")] };
const start = (s: never) => cleanInKesherd(s, ["cache"], [spot]);

test("a start whose reply is lost is unknown, so the app does not delete too", async (t) => {
  for (const [what, reply] of [
    ["the connection drops", (res) => void res.socket?.destroy()],
    ["the body is cut off", (res) => void res.writeHead(200, { "content-length": "20" }).write("{", () => res.socket?.destroy())],
    ["no run number", (res) => void res.end("{}")],
    ["not JSON", (res) => void res.end("?")],
  ] as Array<[string, (res: ServerResponse) => void]>) {
    const kesherd = await standIn(t, reply);
    assert.equal(await start(kesherd.s), "unknown", what);
    assert.equal(kesherd.starts(), 1, what);
  }
});

test("a real refusal, and nobody listening, leave the cleaning to the app", async (t) => {
  const refusing = await standIn(t, (res) => void res.writeHead(400).end('{"error":"no"}'));
  assert.equal(await start(refusing.s), undefined);
  await new Promise((done) => refusing.server.close(done));
  assert.equal(await start(refusing.s), undefined);
});

test("the cleaner's delete: a place whose folder is itself a link is left to the app", { skip }, async (t) => {
  const { home, s } = await setup(t);
  await fill(home);
  const spots = cleanSpots(computer(home)).filter((x) => !x.closeFirst);
  const root = spots[0]!.dirs[0]!;
  await rm(root, { recursive: true, force: true });
  await symlink(join(home, "outside"), root, "junction");
  const before = await left(home);
  assert.equal(await cleanInKesherd(s, [spots[0]!.id], spots), undefined);
  assert.deepEqual(await left(home), before);
});

test("the cleaner's delete without kesherd is the app's", async () => {
  const off = { config: { kesherd: { enabled: false } }, paths: { root: tmpdir() } } as never;
  assert.equal(await cleanInKesherd(off, ["cache", "temp"]), undefined);
});
