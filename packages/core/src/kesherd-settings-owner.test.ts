import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { dataPaths, KesherConfigSchema, loadConfig, saveConfig, useSecretBox, useSettingsFileWriter, type DataPaths } from "./config.js";
import { keepLastGood, lastGoodConfig, readRecovery, readStoredConfig } from "./config-recovery.js";
import { claimGroup, hasOwnerRecord, type GroupLock, type LockProbe } from "./group-lock.js";
import { closeSettingsFile, kesherdOwnsSettings, seatSettingsFile, settingsFileProblem, SettingsSeat } from "./kesherd-settings-owner.js";
import { applyPendingReset, fullResetPending, requestFullReset, requestSettingsReset } from "./reset.js";
import { fileSecretBox } from "./secret-file.js";
import { SettingsHeld, useSettingsRelease } from "./settings-lock.js";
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

test("the card's line: kesherd did not answer and the app saved, or nothing was saved", async (t) => {
  const file = await settingsFile(t);
  let chosen = true;
  const s = seated(file, () => chosen);
  await s.write("{}");
  assert.equal(s.seat.problem, undefined);
  s.state.failWrite = true;
  await s.write("{}");
  assert.equal(s.seat.problem, "app");
  s.state.failWrite = false;
  await s.write("{}");
  assert.equal(s.seat.problem, undefined);
  s.state.answers = false;
  await assert.rejects(s.write("{}"), SettingsHeld);
  assert.equal(s.seat.problem, "blocked");
  // Not chosen any more: a save that works says nothing.
  s.state.alive = false;
  chosen = false;
  await s.write("{}");
  assert.equal(s.seat.problem, undefined);
});

test("chosen again while it runs: kesherd refuses until the file says so, and that save is not reported", async (t) => {
  const file = await settingsFile(t);
  const kesherd = scripted(file);
  // kesherd reads the choice from the file itself.
  const ask: typeof kesherd.ask = async (step, body) => (step === "claim" && !(await readFile(file, "utf8")).includes("yes") ? undefined : kesherd.ask(step, body));
  const seat = new SettingsSeat({ file, chosen: () => true, ask, probe: kesherd.app, waitMs: 1 });
  await seat.write("yes", () => writeFile(file, "yes"));
  assert.equal(await readFile(file, "utf8"), "yes");
  assert.equal(seat.problem, undefined);
  await seat.write("yes 2", () => assert.fail("kesherd's to write"));
  assert.equal(await readFile(file, "utf8"), "yes 2");
});

/** A settings file that a kesherd holds, as after an app that ended without closing it. */
async function held(t: TestContext) {
  const paths = await folder(t);
  await loadConfig(paths);
  const k = scripted(paths.config);
  await k.ask("claim", {});
  // The record's process is this test's parent: alive, and not this process.
  k.state.lock!.release();
  const claim = claimGroup(paths.config, "kesherd", { pid: process.ppid, now: () => Date.now(), alive: () => true, booted: () => 0 });
  assert.ok("lock" in claim);
  let asked = 0;
  const release = (answers: boolean) => {
    useSettingsRelease(paths.config, {
      letGo: async () => {
        asked++;
        if (answers) claim.lock.release();
      },
      probe: { pid: process.pid, now: () => Date.now(), alive: () => true, booted: () => 0 },
      tries: 3,
      waitMs: 1,
    });
  };
  t.after(() => useSettingsRelease(paths.config, undefined));
  return { paths, release, asked: () => asked };
}

for (const kind of ["settings", "everything"] as const) {
  test(`start over (${kind}) waits for the holder of the settings file, and moves nothing while it keeps it`, async (t) => {
    const h = await held(t);
    const before = await readFile(h.paths.config, "utf8");
    await (kind === "settings" ? requestSettingsReset(h.paths.root) : requestFullReset(h.paths.root, true));
    h.release(false);
    await assert.rejects(applyPendingReset(h.paths.root), SettingsHeld);
    assert.equal(await readFile(h.paths.config, "utf8"), before);
    assert.equal(existsSync(lastGoodConfig(h.paths.config)), true);
    assert.equal(fullResetPending(h.paths.root), true, "it runs at a later start");
    h.release(true);
    const backup = await applyPendingReset(h.paths.root);
    t.after(() => rm(backup!, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }));
    assert.equal(await readFile(kind === "settings" ? backup! : join(backup!, "config.json"), "utf8"), before);
    assert.equal(existsSync(h.paths.config), false);
  });
}

test("a damaged settings file is repaired only once its holder lets go", async (t) => {
  const h = await held(t);
  const good = await readFile(h.paths.config, "utf8");
  await keepLastGood(h.paths.config, good);
  h.release(false);
  // A whole file is read without asking anyone.
  assert.ok(await readStoredConfig(h.paths.config));
  assert.equal(h.asked(), 0);
  await writeFile(h.paths.config, "{ half");
  await assert.rejects(readStoredConfig(h.paths.config), SettingsHeld);
  assert.equal(await readFile(h.paths.config, "utf8"), "{ half");
  assert.equal(await readRecovery(h.paths.root), null);
  h.release(true);
  assert.deepEqual(await readStoredConfig(h.paths.config), JSON.parse(good));
  assert.equal(await readFile(h.paths.config, "utf8"), good);
  assert.equal((await readRecovery(h.paths.root))?.outcome, "restored");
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
  // Where kesherd is before the settings are read, as the desktop app gives it.
  const url = process.env.KESHERD_URL;
  process.env.KESHERD_URL = `http://127.0.0.1:${port}`;
  useSecretBox(fileSecretBox(`${paths.root}.key`));
  t.after(async () => {
    if (token === undefined) delete process.env.KESHERD_TOKEN;
    else process.env.KESHERD_TOKEN = token;
    if (url === undefined) delete process.env.KESHERD_URL;
    else process.env.KESHERD_URL = url;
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
  assert.equal(settingsFileProblem(paths), undefined);
  // Nobody but the owner reads the file or its copy, whoever wrote them (Windows has no such bits).
  const ownerOnly = async () => {
    if (process.platform === "win32") return;
    for (const file of [paths.config, lastGoodConfig(paths.config)]) assert.equal((await stat(file)).mode & 0o077, 0, file);
  };
  await ownerOnly();
  assert.equal(await readFile(lastGoodConfig(paths.config), "utf8"), written);

  // A damaged file while this kesherd holds it: it is asked to let go, and the copy goes back.
  await writeFile(paths.config, "{ half");
  const repaired = seatSettingsFile(paths, undefined);
  const mended = await loadConfig(paths);
  repaired.loaded(mended);
  assert.equal(mended.port, 7431);
  assert.equal((await readRecovery(paths.root))?.outcome, "restored");
  await saveConfig(paths, mended);
  assert.equal((await record(paths)).owner, "kesherd");
  await ownerOnly();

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

  // Start over while this kesherd holds the file: it lets go first, and the old settings are kept in backups/.
  config.kesherd.owners = { settings: "kesherd" };
  const last = seatSettingsFile(paths, undefined);
  await saveConfig(paths, config);
  last.loaded(config);
  await saveConfig(paths, config);
  assert.equal((await record(paths)).owner, "kesherd");
  const old = await readFile(paths.config, "utf8");
  await requestSettingsReset(paths.root);
  seatSettingsFile(paths, undefined);
  // The app of this test still runs, so kesherd would keep the file: it lets go because it is asked.
  assert.equal(await readFile((await applyPendingReset(paths.root))!, "utf8"), old);
  assert.equal(existsSync(paths.config), false);
  assert.equal(existsSync(lastGoodConfig(paths.config)), false);
});
