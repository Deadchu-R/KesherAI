import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { dataPaths, KesherConfigSchema, loadConfig, saveConfig, useSecretBox, useSettingsFileWriter, type DataPaths } from "./config.js";
import { claimGroup, hasOwnerRecord, type GroupLock, type LockProbe } from "./group-lock.js";
import { closeSettingsFile, kesherdOwnsSettings, seatSettingsFile, SettingsSeat } from "./kesherd-settings-owner.js";
import { fileSecretBox } from "./secret-file.js";
import { kesherdData, stopChild } from "./test-utils.js";

const FAKE_PID = 424_242;
const TOKEN = "test-token-0123456789";

async function folder(t: TestContext): Promise<DataPaths> {
  const dir = await mkdtemp(join(tmpdir(), "settings-owner "));
  t.after(async () => {
    // Retries: a child kesherd stopped by a later `after` may still hold its database open (Windows).
    await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
    await rm(`${dir}.key`, { force: true });
  });
  return dataPaths(dir);
}

/** A new install's config.json. */
async function settingsFile(t: TestContext): Promise<string> {
  const paths = await folder(t);
  await loadConfig(paths);
  return paths.config;
}

/** A scripted kesherd: the same lock files, as another process. */
function scripted(file: string) {
  const state = { alive: true, answers: true, failWrite: false, steps: [] as string[], lock: undefined as GroupLock | undefined, epoch: 0 };
  const probe: LockProbe = { pid: FAKE_PID, now: () => Date.now(), alive: () => true, booted: () => 0 };
  const ask = async (step: "claim" | "write" | "release", body: object): Promise<string | undefined> => {
    state.steps.push(step);
    if (!state.answers || !state.alive) return undefined;
    if (step === "claim") {
      if (!state.lock?.held()) {
        const claim = claimGroup(file, "kesherd", probe);
        if (!("lock" in claim)) return undefined;
        state.lock = claim.lock;
      }
      return JSON.stringify({ epoch: String(++state.epoch) });
    }
    if (step === "release") {
      state.lock?.release();
      state.lock = undefined;
      return "{}";
    }
    const { epoch, text } = body as { epoch: string; text: string };
    if (state.failWrite || epoch !== String(state.epoch) || !state.lock?.held()) return undefined;
    await writeFile(file, text);
    return "{}";
  };
  /** How the app sees this computer: the scripted process lives while `alive`. */
  const app: LockProbe = { pid: process.pid, now: () => Date.now(), alive: () => state.alive, booted: () => 0 };
  return { state, ask, app };
}

function seated(file: string, chosen: () => boolean = () => true) {
  const kesherd = scripted(file);
  const seat = new SettingsSeat({ file, chosen, ask: kesherd.ask, probe: kesherd.app, waitMs: 1 });
  let direct = 0;
  const write = (text: string) =>
    seat.write(text, async () => {
      // The app never writes while kesherd holds the file.
      if (hasOwnerRecord(file)) assert.ok(!kesherd.state.lock?.held() || !kesherd.state.alive);
      direct++;
      await writeFile(file, text);
    });
  return { ...kesherd, seat, write, direct: () => direct };
}

test("off: the app writes as before, with no owner record", async (t) => {
  const paths = await folder(t);
  const config = await loadConfig(paths);
  assert.equal(kesherdOwnsSettings(config), false);
  const before = await readFile(paths.config, "utf8");
  seatSettingsFile(paths, undefined).loaded(config);
  await saveConfig(paths, config);
  assert.equal(await readFile(paths.config, "utf8"), before);
  assert.equal(hasOwnerRecord(paths.config), false);
  assert.deepEqual((await readdir(paths.root)).filter((n) => n.includes(".engine.")), []);
  // A seat that is not chosen asks kesherd for nothing.
  const s = seated(paths.config, () => false);
  await s.write("{}");
  assert.deepEqual([s.state.steps, s.direct()], [[], 1]);
});

test("chosen: kesherd writes, and the app does not", async (t) => {
  const file = await settingsFile(t);
  const s = seated(file);
  await s.write('{"a":1}');
  await s.write('{"a":2}');
  assert.equal(await readFile(file, "utf8"), '{"a":2}');
  assert.deepEqual([s.state.steps, s.direct()], [["claim", "write", "write"], 0]);
});

test("kesherd answers no write: it lets go first, then the app writes under the lock", async (t) => {
  const file = await settingsFile(t);
  const s = seated(file);
  s.state.failWrite = true;
  await s.write('{"a":3}');
  assert.equal(await readFile(file, "utf8"), '{"a":3}');
  assert.deepEqual([s.state.steps, s.direct()], [["claim", "write", "release"], 1]);
  s.state.failWrite = false;
  await s.write('{"a":4}');
  assert.equal(s.direct(), 1, "the next write is kesherd's again");
});

test("a kesherd that lives and does not answer: nothing is written; one that is gone is taken over", async (t) => {
  const file = await settingsFile(t);
  const s = seated(file);
  await s.write('{"a":1}');
  s.state.answers = false;
  await assert.rejects(s.write('{"a":2}'), /not saved/);
  assert.equal(await readFile(file, "utf8"), '{"a":1}');
  s.state.alive = false;
  await s.write('{"a":2}');
  assert.equal(await readFile(file, "utf8"), '{"a":2}');
  assert.equal(s.direct(), 1);
});

test("closing gives the file up, and the way back takes it from a kesherd that still holds it", async (t) => {
  const file = await settingsFile(t);
  const s = seated(file);
  await s.write("{}");
  await s.seat.close();
  assert.equal(s.state.lock, undefined);
  await s.write('{"after":true}');
  assert.equal(s.direct(), 1);
  // The settings say the app again, and a kesherd from before still holds the file.
  let chosen = true;
  const back = seated(file, () => chosen);
  await back.write("{}");
  chosen = false;
  await back.write('{"back":true}');
  assert.equal(await readFile(file, "utf8"), '{"back":true}');
  assert.deepEqual(back.state.steps, ["claim", "write", "release"]);
});

test("a sealed value the app cannot open reaches the disk unchanged by either writer", async (t) => {
  const paths = await folder(t);
  const sealed = "enc:v1:c2VhbGVkLWVsc2V3aGVyZQ==";
  await loadConfig(paths);
  await writeFile(paths.config, JSON.stringify({ ...JSON.parse(await readFile(paths.config, "utf8")), huggingFaceToken: sealed }));
  useSecretBox({ seal: (v) => `mine:${v}`, unseal: () => assert.fail("another computer's value") });
  t.after(() => useSecretBox(undefined));
  const read = await loadConfig(paths);
  assert.equal(read.huggingFaceToken, undefined);
  const s = seated(paths.config);
  let own = 0;
  useSettingsFileWriter(paths.config, (text, direct) =>
    s.seat.write(text, () => {
      own++;
      return direct();
    }),
  );
  t.after(() => useSettingsFileWriter(paths.config, undefined));
  const stored = async () => (JSON.parse(await readFile(paths.config, "utf8")) as { huggingFaceToken?: string }).huggingFaceToken;
  await saveConfig(paths, read);
  assert.deepEqual([await stored(), own], [sealed, 0]);
  s.state.failWrite = true;
  await saveConfig(paths, read);
  assert.deepEqual([await stored(), own], [sealed, 1]);
});

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

const record = async (paths: DataPaths): Promise<{ owner: string; free?: boolean }> => {
  const names = (await readdir(paths.root)).filter((n) => /^config\.json\.engine\.\d+$/.test(n));
  const newest = names.sort((a, b) => Number(a.split(".").at(-1)) - Number(b.split(".").at(-1))).at(-1)!;
  return JSON.parse(await readFile(join(paths.root, newest), "utf8")) as { owner: string; free?: boolean };
};

// Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it).
test("with a real kesherd: it writes the file, and back on the app the file reads as any other", { skip: !process.env.KESHERD_BIN }, async (t) => {
  let stop = async () => {};
  t.after(() => stop());
  const paths = await folder(t);
  const port = await freePort();
  const env = { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(paths.root)) };
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env, stdio: "ignore" });
  const token = process.env.KESHERD_TOKEN;
  process.env.KESHERD_TOKEN = TOKEN;
  useSecretBox(fileSecretBox(`${paths.root}.key`));
  t.after(async () => {
    if (token === undefined) delete process.env.KESHERD_TOKEN;
    else process.env.KESHERD_TOKEN = token;
    useSecretBox(undefined);
  });
  stop = () => stopChild(child);
  const first = await loadConfig(paths);
  first.kesherd.enabled = true;
  first.kesherd.url = `http://127.0.0.1:${port}`;
  first.kesherd.owners = { settings: "kesherd" };
  first.huggingFaceToken = "made-up-token";
  await saveConfig(paths, first);
  for (let i = 0; i < 100 && !(await fetch(`${first.kesherd.url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).catch(() => undefined))?.ok; i++) await new Promise((done) => setTimeout(done, 100));

  const seat = seatSettingsFile(paths, undefined);
  const config = await loadConfig(paths);
  seat.loaded(config);
  config.port = 7431;
  await saveConfig(paths, config);
  assert.deepEqual([(await record(paths)).owner, (await record(paths)).free], ["kesherd", undefined]);
  const written = await readFile(paths.config, "utf8");
  assert.equal((JSON.parse(written) as { port: number }).port, 7431);
  assert.ok(!written.includes("made-up-token"));

  // The way back: the setting says the app, and the next start writes it itself.
  config.kesherd.owners = { settings: "app" };
  await saveConfig(paths, config);
  await closeSettingsFile(paths);
  assert.equal((await record(paths)).free, true);
  const again = seatSettingsFile(paths, undefined);
  const back = await loadConfig(paths);
  again.loaded(back);
  await saveConfig(paths, back);
  assert.equal((await record(paths)).owner, "app");
  assert.equal(back.huggingFaceToken, "made-up-token");
  // What an older release reads: the same file, nothing but the settings in it.
  useSettingsFileWriter(paths.config, undefined);
  const older = KesherConfigSchema.safeParse(JSON.parse(await readFile(paths.config, "utf8")));
  assert.equal(older.success && older.data.port, 7431);
});
