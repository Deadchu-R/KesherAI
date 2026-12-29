import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { HEALTH_EVERY_MS, HEALTH_WINDOW_MS, healthFailure, isBadVersion, releaseHoldReason, silentInstallFailure, startDecision, UpdateGuard, type HealthResults } from "./update-guard.js";

/** One made-up run of the guard: the files it starts from, the answers it gets, and the steps taken. */
interface Scenario {
  name: string;
  state?: string;
  mark?: string;
  installer?: boolean;
  previous?: string;
  /** The version at the start; `setVersion` steps change it. */
  version: string;
  hubUp?: boolean;
  /** Each answer in turn (null: the check threw); the last one repeats. */
  probes: (HealthResults | null)[];
  reinstallError?: string;
  t0?: number;
  windowMs?: number;
  everyMs?: number;
  steps: { do: string; to?: string; v?: string }[];
}

const ok: HealthResults = { server: true, health: true, web: true, models: true };
const bad = (patch: Partial<HealthResults>): HealthResults => ({ ...ok, ...patch });
const pend = (from: string, to: string, hubUp = false) => ({ from, to, at: 5, hubUp });
const stateText = (o: unknown) => JSON.stringify(o, null, 1);
const base = { hubUp: false, probes: [ok], t0: 1000, windowMs: 30_000, everyMs: 10_000 };

const scenarios: Scenario[] = [
  { name: "nothing saved", version: "0.6.1", ...base, steps: [{ do: "onStart" }] },
  { name: "install, restart, passes", version: "0.6.1", ...base, steps: [{ do: "beforeInstall", to: "0.6.2" }, { do: "setVersion", v: "0.6.2" }, { do: "onStart" }] },
  { name: "install, restart, hub down", version: "0.6.1", ...base, hubUp: true, probes: [bad({ hub: false })], steps: [{ do: "beforeInstall", to: "0.6.2" }, { do: "setVersion", v: "0.6.2" }, { do: "onStart" }] },
  { name: "install, hub comes back late", version: "0.6.1", ...base, hubUp: true, probes: [bad({ hub: false }), bad({ web: false, hub: true }), bad({ hub: true })], steps: [{ do: "beforeInstall", to: "0.6.2" }, { do: "setVersion", v: "0.6.2" }, { do: "onStart" }] },
  { name: "failed check, installer kept", version: "0.6.1", ...base, installer: true, previous: "0.6.1", probes: [bad({ models: false })], steps: [{ do: "beforeInstall", to: "0.6.2" }, { do: "setVersion", v: "0.6.2" }, { do: "onStart" }, { do: "setVersion", v: "0.6.1" }, { do: "onStart" }] },
  { name: "failed check, installer missing", version: "0.6.1", ...base, installer: false, previous: "0.6.1", probes: [bad({ server: false })], steps: [{ do: "beforeInstall", to: "0.6.2" }, { do: "setVersion", v: "0.6.2" }, { do: "onStart" }] },
  { name: "failed check, installer of another version", version: "0.6.1", ...base, installer: true, previous: "0.5.9", probes: [bad({ health: false })], steps: [{ do: "beforeInstall", to: "0.6.2" }, { do: "setVersion", v: "0.6.2" }, { do: "onStart" }] },
  { name: "failed check, nothing kept", version: "0.6.1", ...base, probes: [bad({ web: false })], steps: [{ do: "beforeInstall", to: "0.6.2" }, { do: "setVersion", v: "0.6.2" }, { do: "onStart" }] },
  { name: "probe throws", version: "0.6.1", ...base, probes: [null], steps: [{ do: "beforeInstall", to: "0.6.2" }, { do: "setVersion", v: "0.6.2" }, { do: "onStart" }] },
  { name: "reinstall fails", version: "0.6.1", ...base, installer: true, previous: "0.6.1", probes: [bad({ web: false })], reinstallError: "no space left; " + "x".repeat(200), steps: [{ do: "beforeInstall", to: "0.6.2" }, { do: "setVersion", v: "0.6.2" }, { do: "onStart" }] },
  { name: "reinstall fails, Hebrew message", version: "0.6.1", ...base, installer: true, previous: "0.6.1", probes: [bad({ web: false })], reinstallError: "ההתקנה נכשלה", steps: [{ do: "beforeInstall", to: "0.6.2" }, { do: "setVersion", v: "0.6.2" }, { do: "onStart" }] },
  { name: "install never happened", version: "0.6.1", ...base, steps: [{ do: "beforeInstall", to: "0.6.2" }, { do: "onStart" }, { do: "onStart" }] },
  { name: "a newer version was installed by hand", version: "0.6.1", ...base, steps: [{ do: "beforeInstall", to: "0.6.2" }, { do: "setVersion", v: "0.6.3" }, { do: "onStart" }] },
  { name: "beforeInstall ignores old, same and empty", version: "0.6.5", ...base, steps: [{ do: "beforeInstall", to: "0.6.5" }, { do: "beforeInstall", to: "0.6.4" }, { do: "beforeInstall", to: "" }, { do: "beforeInstall" }, { do: "onStart" }] },
  { name: "the desktop note, install failed", version: "0.6.1", ...base, mark: JSON.stringify({ from: "0.6.1", to: "0.6.2", at: 42 }), steps: [{ do: "onStart" }] },
  { name: "the desktop note, the new version runs", version: "0.6.2", ...base, mark: JSON.stringify({ from: "0.6.1", to: "0.6.2", at: 42 }), steps: [{ do: "onStart" }] },
  { name: "the desktop note without at and from", version: "0.6.1", ...base, mark: JSON.stringify({ to: "0.6.2" }), steps: [{ do: "onStart" }] },
  { name: "the desktop note with wrong types", version: "0.6.1", ...base, mark: JSON.stringify({ from: 5, to: "0.6.2", at: "77" }), steps: [{ do: "onStart" }] },
  { name: "the desktop note is not text", version: "0.6.1", ...base, mark: JSON.stringify({ to: 7 }), steps: [{ do: "onStart" }] },
  { name: "the desktop note loses to a pending install", version: "0.6.1", ...base, state: stateText({ bad: [], pending: pend("0.6.0", "0.6.4") }), mark: JSON.stringify({ to: "0.6.2" }), steps: [{ do: "onStart" }] },
  { name: "installFailedNow", version: "0.6.1", ...base, mark: JSON.stringify({ to: "0.6.2" }), steps: [{ do: "beforeInstall", to: "0.6.2" }, { do: "installFailedNow" }, { do: "onStart" }] },
  { name: "installFailedNow with nothing pending", version: "0.6.1", ...base, steps: [{ do: "installFailedNow" }] },
  { name: "a later good install ends the not-installed note", version: "0.6.3", ...base, state: stateText({ bad: [], lastNotInstalled: { from: "0.6.1", to: "0.6.2", startedAt: 1, at: 2 }, pending: pend("0.6.1", "0.6.3") }), steps: [{ do: "onStart" }] },
  { name: "a good run keeps the not-installed note of a newer version", version: "0.6.3", ...base, state: stateText({ bad: [], lastNotInstalled: { from: "0.6.1", to: "0.6.9", startedAt: 1, at: 2 }, pending: pend("0.6.1", "0.6.3") }), steps: [{ do: "onStart" }] },
  { name: "state with a rollback in progress", version: "0.6.1", ...base, state: stateText({ pending: pend("0.6.1", "0.6.2"), rollingBack: { from: "0.6.2", to: "0.6.1" }, bad: ["0.6.2"] }), steps: [{ do: "onStart" }] },
  { name: "state with bad versions, a newer one holds the release", version: "0.6.1", ...base, state: stateText({ lastOk: { version: "0.6.0", at: 1 }, bad: ["0.6.9", "0.6.10", "0.5.0"] }), steps: [{ do: "onStart" }] },
  { name: "state keeps the last 20 bad versions", version: "0.6.1", ...base, state: stateText({ bad: Array.from({ length: 25 }, (_, i) => `0.1.${i}`) }), steps: [{ do: "onStart" }] },
  { name: "state with bad of wrong types", version: "0.6.1", ...base, state: stateText({ bad: ["0.6.2", 5, null, "גרסה"], extra: 1 }), steps: [{ do: "onStart" }] },
  { name: "state where bad is a string", version: "0.6.1", ...base, state: stateText({ bad: "0.6.2" }), steps: [{ do: "onStart" }] },
  { name: "state without bad keeps key order", version: "0.6.1", ...base, state: stateText({ lastOk: { version: "0.6.0", at: 1 } }), steps: [{ do: "onStart" }] },
  { name: "state is null", version: "0.6.1", ...base, state: "null", steps: [{ do: "onStart" }] },
  { name: "state is a number", version: "0.6.1", ...base, state: "42", steps: [{ do: "onStart" }] },
  { name: "state is broken", version: "0.6.1", ...base, state: "{broken", steps: [{ do: "onStart" }] },
  { name: "state is empty", version: "0.6.1", ...base, state: "", steps: [{ do: "onStart" }] },
  { name: "bad version already listed is not added twice", version: "0.6.2", ...base, state: stateText({ bad: ["0.6.2"], pending: pend("0.6.1", "0.6.2") }), probes: [bad({ web: false })], steps: [{ do: "onStart" }] },
  { name: "Hebrew version names", version: "גרסה-1", ...base, probes: [bad({ web: false })], steps: [{ do: "beforeInstall", to: "גרסה-2" }, { do: "setVersion", v: "גרסה-2" }, { do: "onStart" }] },
];

/** Runs one scenario with the real guard on a made-up folder and records everything it did. */
async function run(sc: Scenario): Promise<unknown> {
  const dir = await mkdtemp(join(tmpdir(), "kesher-guard-identity-"));
  try {
    const file = join(dir, "guard.json");
    const markFile = join(dir, "install-started.json");
    const installer = join(dir, "installer.exe");
    if (sc.state !== undefined) await writeFile(file, sc.state);
    if (sc.mark !== undefined) await writeFile(markFile, sc.mark);
    if (sc.installer) await writeFile(installer, "x");
    let version = sc.version;
    let t = sc.t0 ?? 1000;
    let probeAt = 0;
    const notes: string[][] = [];
    const rollbacks: unknown[] = [];
    const reinstalled: string[] = [];
    const probes: boolean[] = [];
    const sleeps: number[] = [];
    const g = new UpdateGuard({
      file,
      version: async () => version,
      hubUp: () => sc.hubUp ?? false,
      probe: async (needHub) => {
        probes.push(needHub);
        const a = sc.probes[Math.min(probeAt++, sc.probes.length - 1)];
        if (!a) throw new Error("probe failed");
        return a;
      },
      previous: async () => (sc.previous ? { version: sc.previous, file: installer } : undefined),
      reinstall: async (f) => {
        reinstalled.push(f === installer ? "installer.exe" : f);
        if (sc.reinstallError) throw new Error(sc.reinstallError);
      },
      notify: (n) => void notes.push([n.title, n.body, n.path]),
      onRollback: (r) => void rollbacks.push(JSON.parse(JSON.stringify(r))),
      now: () => t,
      windowMs: sc.windowMs,
      everyMs: sc.everyMs,
      sleep: async (ms) => {
        sleeps.push(ms);
        t += ms;
      },
    });
    const steps: unknown[] = [];
    for (const s of sc.steps) {
      if (s.do === "setVersion") version = s.v ?? "";
      else if (s.do === "beforeInstall") await g.beforeInstall(s.to);
      else if (s.do === "installFailedNow") await g.installFailedNow();
      else if (s.do === "onStart") steps.push(await g.onStart());
    }
    const stateFile = await readFile(file, "utf8").catch(() => null);
    const markExists = await readFile(markFile, "utf8").then(() => true, () => false);
    return { steps, state: stateFile, markExists, notes, rollbacks, reinstalled, probes, sleeps, view: g.view(), hold: g.releaseHoldNow() ?? null, isBad: ["0.6.2", "0.6.9", "", "גרסה-2"].map((v) => g.isBad(v)) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The cases: every exported function, the guard's scenarios, and edge cases (empty, wrong type, Hebrew). */
async function buildCases(): Promise<unknown[]> {
  const cases: unknown[] = [{ fn: "constants", in: null, out: { HEALTH_WINDOW_MS, HEALTH_EVERY_MS } }];
  for (const [r, hubWasUp] of [
    [ok, false], [ok, true], [{ ...ok, hub: true }, true], [{ ...ok, hub: false }, true], [{ ...ok, hub: false }, false],
    [{ ...ok, web: false }, false], [{ ...ok, server: false, health: false }, false], [{ ...ok, health: false }, false],
    [{ ...ok, models: false }, true], [{ server: false, health: false, web: false, models: false }, true],
  ] as [HealthResults, boolean][]) cases.push({ fn: "healthFailure", in: { r, hubWasUp }, out: healthFailure(r, hubWasUp) ?? null });
  for (const [pendingTo, running] of [["0.6.2", "0.6.1"], ["0.6.2", "0.6.2"], ["0.6.2", "0.6.3"], ["0.6.10", "0.6.9"], ["v0.6.2", "0.6.1"], ["", "0.6.1"], ["0.6.2", ""], ["1.0.0-beta", "1.0"], ["גרסה", "0.1"], ["0.6.2", "גרסה"], ["1.2.3.4", "1.2.3"]]) {
    cases.push({ fn: "silentInstallFailure", in: { to: pendingTo, running }, out: silentInstallFailure({ to: pendingTo }, running) });
  }
  const p = (to: string) => ({ from: "0.6.1", to, at: 0, hubUp: false });
  for (const [st, running] of [
    [{ bad: [] }, "0.6.2"], [{ bad: [], pending: p("0.6.2") }, "0.6.2"], [{ bad: [], pending: p("0.6.2") }, "0.6.1"],
    [{ bad: ["0.6.2"], rollingBack: { from: "0.6.2", to: "0.6.1" } }, "0.6.1"], [{ bad: [], rollingBack: { from: "0.6.2", to: "0.6.1" }, pending: p("0.6.2") }, "0.6.2"],
    [{ bad: [], pending: p("") }, ""], [{ bad: [], pending: p("גרסה") }, "גרסה"], [{ bad: [], pending: null }, "0.6.2"], [{ bad: [], rollingBack: null }, "0.6.2"], [{ bad: [], pending: {} }, "0.6.2"],
  ] as [Parameters<typeof startDecision>[0], string][]) cases.push({ fn: "startDecision", in: { st, running }, out: startDecision(st, running) });
  for (const [list, version] of [[["0.6.2"], "0.6.2"], [["0.6.2"], "0.6.3"], [[], null], [["0.6.2"], null], [[""], ""], [["גרסה"], "גרסה"], [["0.6.2"], "0.6.2 "], [[], "0.6.2"]] as [string[], string | null][]) {
    cases.push({ fn: "isBadVersion", in: { bad: list, version }, out: isBadVersion({ bad: list }, version ?? undefined) });
  }
  for (const [list, running] of [
    [["0.6.10"], "0.6.9"], [["0.6.10"], "0.6.10"], [["0.6.10"], "0.6.11"], [[], "0.6.1"], [["0.6.2", "0.6.10", "0.6.9"], "0.6.1"], [["0.6.9", "0.6.10"], "0.6.9"],
    [["0.6.2", "0.6.2"], "0.6.2"], [["גרסה", "0.6.3"], "0.6.1"], [["0.6.3"], ""], [["v0.6.3", "0.6.3"], "0.6.1"], [["1.0.0-beta"], "1.0.0"],
  ] as [string[], string][]) cases.push({ fn: "releaseHoldReason", in: { bad: list, running }, out: releaseHoldReason({ bad: list }, running) ?? null });
  for (const sc of scenarios) cases.push({ fn: "guard", in: sc, out: await run(sc) });
  return cases;
}

test("update guard: the cases match the fixture the Rust port reads", async () => {
  const cases = await buildCases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("update_guard", cases);
  const golden = readGolden("update_guard");
  assert.equal(golden.length, cases.length);
  cases.forEach((c, i) => assert.equal(JSON.stringify(golden[i]), JSON.stringify(c)));
});
