import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile, mkdir, symlink } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { BACKGROUND_DIR, BackgroundKesherd, KEY_FILE, RECORD_FILE, engineInKesherd, kesherdProof, ownerOnlyFolder, parseRecord, type BackgroundDeps } from "./kesherd-background.js";

/** A stand-in for the detached kesherd: an HTTP server that reads the key file as kesherd does. */
async function setup(t: TestContext, extra: Partial<BackgroundDeps> = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "kbg-"));
  const program = join(dataDir, "install", "kesherd");
  await mkdir(join(dataDir, "install"));
  await writeFile(program, "build one");
  const dir = join(dataDir, BACKGROUND_DIR);
  const servers: Server[] = [];
  const spawns: Array<{ file: string; args: string[]; env: NodeJS.ProcessEnv }> = [];
  const stops: string[] = [];
  const auths: string[] = [];
  const honest = { value: true };
  const serve = async (build: string) => {
    const key = (await readFile(join(dir, KEY_FILE), "utf8")).trim();
    let port = 0;
    const server = createServer((req, res) => {
      const url = new URL(req.url!, "http://x");
      if (req.headers.authorization) auths.push(req.headers.authorization);
      if (url.pathname === "/v1/detach/proof") {
        res.end(JSON.stringify({ proof: kesherdProof(honest.value ? key : "x".repeat(43), port, build, url.searchParams.get("nonce")!) }));
        return;
      }
      stops.push(url.searchParams.get("mode")!);
      res.end("{}");
      server.close(() => undefined);
      res.on("finish", () => server.closeAllConnections());
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    servers.push(server);
    port = (server.address() as { port: number }).port;
    await writeFile(join(dir, RECORD_FILE), JSON.stringify({ port, pid: 1, rpc: "v1", version: "0.1.0", build }));
  };
  let started = Promise.resolve();
  const deps: BackgroundDeps = {
    dataDir,
    candidates: [program],
    alive: () => false,
    env: { PATH: "/bin", KESHERD_TOKEN: "old", KESHERD_URL: "http://elsewhere" },
    spawn: (file, args, env) => {
      spawns.push({ file, args, env });
      started = serve(args[args.indexOf("--build") + 1]!);
    },
    sleep: async () => started,
    ...extra,
  };
  t.after(async () => {
    for (const s of servers) s.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  return { dataDir, dir, program, deps, spawns, stops, auths, honest };
}

test("only the engine setting turns it on", () => {
  for (const no of [undefined, null, {}, { taskInbox: {} }, { taskInbox: { engine: "app" } }, { kesherd: { enabled: true } }]) assert.equal(engineInKesherd(no), false);
  assert.equal(engineInKesherd({ taskInbox: { engine: "kesherd" } }), true);
});

test("the proof matches kesher-core's (the same vector as its test)", () => {
  assert.equal(kesherdProof("test-key-0123456789abcdef", 4321, "abcd", "nonce-nonce-nonce"), "3f66d8e18c8ec67d041955e4a32464d4e690c23b315b2f64c38e0eec345a9ede");
});

test("starts a copy outside the install folder, with the key only in the file; a new app finds and reuses it", async (t) => {
  const s = await setup(t);
  const first = new BackgroundKesherd(s.deps);
  const target = await first.ensure();
  assert.ok(target && first.running);
  assert.equal(s.spawns.length, 1);
  const { file, args, env } = s.spawns[0]!;
  assert.ok(args.includes("--task-engine"), "the background kesherd is the one with the task engine");
  assert.ok(file.startsWith(join(s.dir, "bin")) && /kesherd-bg(\.exe)?$/.test(file), file);
  assert.equal(await readFile(file, "utf8"), "build one");
  assert.ok(!args.join(" ").includes(target.token) && !JSON.stringify(env).includes(target.token));
  assert.equal(env.KESHERD_TOKEN, undefined);
  assert.equal(env.KESHERD_URL, undefined);
  assert.equal(target.token, await readFile(join(s.dir, KEY_FILE), "utf8"));
  if (process.platform !== "win32") {
    assert.equal((await stat(s.dir)).mode & 0o777, 0o700);
    assert.equal((await stat(join(s.dir, KEY_FILE))).mode & 0o777, 0o600);
  }
  const second = new BackgroundKesherd(s.deps);
  assert.deepEqual(await second.ensure(), target);
  assert.equal(s.spawns.length, 1);
  assert.deepEqual(s.stops, []);
});

test("never sends the key to a program that cannot prove it has it", async (t) => {
  const s = await setup(t);
  await new BackgroundKesherd(s.deps).ensure();
  s.honest.value = false;
  const app = new BackgroundKesherd({ ...s.deps, spawn: () => undefined, sleep: async () => undefined });
  assert.equal(await app.stop("now"), false);
  assert.equal(await app.isRunning(), false);
  app.release();
  assert.equal(await app.ensure(), undefined);
  assert.deepEqual(s.auths, []);
});

test("after an update the old one is asked to finish and end, and the new program starts after it", async (t) => {
  const s = await setup(t);
  const before = await new BackgroundKesherd(s.deps).ensure();
  await writeFile(s.program, "build two");
  const app = new BackgroundKesherd(s.deps);
  assert.deepEqual(await app.ensure(), before);
  assert.deepEqual(s.stops, ["drain"]);
  const after = await app.ensure();
  assert.equal(s.spawns.length, 2);
  assert.equal(await readFile(s.spawns[1]!.file, "utf8"), "build two");
  assert.notEqual(after!.token, before!.token);
});

test("stop background tasks: told to stop now, and not started again until released", async (t) => {
  const s = await setup(t);
  const app = new BackgroundKesherd(s.deps);
  await app.ensure();
  assert.equal(await app.stop("now"), true);
  assert.deepEqual(s.stops, ["now"]);
  assert.equal(app.running, false);
  assert.equal(await app.ensure(), undefined);
  assert.equal(s.spawns.length, 1);
  app.release();
  assert.ok(await app.ensure());
  assert.equal(s.spawns.length, 2);
});

test("without a record, stopping and looking touch nothing; without a program, nothing starts", async (t) => {
  const s = await setup(t, { candidates: [] });
  const app = new BackgroundKesherd(s.deps);
  assert.equal(await app.stop("drain"), false);
  assert.equal(await app.isRunning(), false);
  assert.equal(await app.ensure(), undefined);
  await assert.rejects(stat(s.dir), { code: "ENOENT" });
  assert.equal(parseRecord("{\"port\":0}"), undefined);
});

test("the folder is the user's alone: a link is refused; Windows cuts inheritance and grants the user's id", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "kbg-acl-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  if (process.platform !== "win32") {
    await symlink(tmpdir(), join(base, "link"));
    await assert.rejects(ownerOnlyFolder(join(base, "link")));
  }
  const ran: string[][] = [];
  await ownerOnlyFolder(join(base, "w"), "win32", async (file, args) => (ran.push([file, ...args]), "\"PC\\\\me\",\"S-1-5-21-1-2-3-1001\"\r\n"));
  assert.deepEqual(ran[2]!.slice(1), [join(base, "w"), "/inheritance:r", "/grant:r", "*S-1-5-21-1-2-3-1001:(OI)(CI)F"]);
  await assert.rejects(ownerOnlyFolder(join(base, "w"), "win32", async () => "no id here"));
});
