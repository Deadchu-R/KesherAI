import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { healthFailure, isBadVersion, releaseHoldReason, silentInstallFailure, startDecision, UpdateGuard, type GuardState, type HealthResults } from "./update-guard.js";

/**
 * The cases the Rust port (apps/kesherd/crates/kesher-core/src/update_guard.rs) must answer the same: tests/fixtures/
 * update_guard.jsonl, one JSON line each. `KESHER_GOLDEN_WRITE=1` writes the file; without it the test compares.
 */
const FIXTURE = new URL("../../../apps/kesherd/crates/kesher-core/tests/fixtures/update_guard.jsonl", import.meta.url);

const ok: HealthResults = { server: true, health: true, web: true, models: true };
const pend = (from: string, to: string, hubUp = false) => ({ from, to, at: 5, hubUp });

/** One scenario step. */
type Op = { op: "beforeInstall"; to?: string } | { op: "version"; v: string } | { op: "start" } | { op: "installFailedNow" } | { op: "hubUp"; up: boolean };

interface Scenario {
  version: string;
  state?: unknown;
  /** The text of the state file, when it is not JSON of `state`. */
  stateText?: string;
  mark?: unknown;
  markText?: string;
  hubUp?: boolean;
  previous?: { version: string; file: string; exists: boolean };
  reinstallError?: string;
  /** Answers in order; the last one repeats. "throw" makes the probe fail. */
  probes?: Array<HealthResults | "throw">;
  windowMs?: number;
  everyMs?: number;
  ops: Op[];
}

const pick = (o: Record<string, unknown> | undefined, keys: string[]) => (o ? Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]])) : undefined);

/** A state (or view) in a fixed key order, so the two languages compare the same. */
function norm(s: object | undefined) {
  if (!s) return undefined;
  const part = (key: string, keys: string[]) => {
    const v = (s as Record<string, Record<string, unknown> | undefined>)[key];
    return v ? { [key]: pick(v, keys) } : {};
  };
  const raw = s as Record<string, unknown>;
  return {
    ...part("pending", ["from", "to", "at", "hubUp"]),
    ...part("rollingBack", ["from", "to"]),
    ...(raw.bad ? { bad: raw.bad } : {}),
    ...part("lastRollback", ["from", "to", "at", "reason", "reinstalled"]),
    ...part("lastOk", ["version", "at"]),
    ...part("lastNotInstalled", ["from", "to", "startedAt", "at"]),
    ...(raw.checking ? { checking: raw.checking } : {}),
  };
}

async function run(sc: Scenario) {
  const dir = await mkdtemp(join(tmpdir(), "kesher-guard-id-"));
  try {
    const file = join(dir, "guard.json");
    const markFile = join(dir, "install-started.json");
    if (sc.stateText !== undefined) await writeFile(file, sc.stateText);
    else if (sc.state !== undefined) await writeFile(file, JSON.stringify(sc.state));
    if (sc.markText !== undefined) await writeFile(markFile, sc.markText);
    else if (sc.mark !== undefined) await writeFile(markFile, JSON.stringify(sc.mark));
    let version = sc.version;
    let hub = sc.hubUp ?? false;
    let t = 1000;
    let probeAt = 0;
    const notes: unknown[] = [];
    const ran: string[] = [];
    const rollbacks: unknown[] = [];
    const prevFile = sc.previous ? join(dir, sc.previous.file) : "";
    if (sc.previous?.exists) await writeFile(prevFile, "x");
    const probes = sc.probes ?? [ok];
    const g = new UpdateGuard({
      file,
      version: async () => version,
      hubUp: () => hub,
      probe: async () => {
        const p = probes[Math.min(probeAt++, probes.length - 1)]!;
        if (p === "throw") throw new Error("probe failed");
        return p;
      },
      previous: async () => (sc.previous ? { version: sc.previous.version, file: prevFile } : undefined),
      reinstall: async (f) => {
        ran.push(basename(f));
        if (sc.reinstallError !== undefined) throw new Error(sc.reinstallError);
      },
      notify: (n) => void notes.push(n),
      onRollback: (r) => void rollbacks.push(JSON.parse(JSON.stringify(r))),
      now: () => t,
      sleep: async (ms) => void (t += ms),
      ...(sc.windowMs !== undefined ? { windowMs: sc.windowMs } : {}),
      ...(sc.everyMs !== undefined ? { everyMs: sc.everyMs } : {}),
    });
    const steps: unknown[] = [];
    for (const o of sc.ops) {
      if (o.op === "version") version = o.v;
      else if (o.op === "hubUp") hub = o.up;
      else if (o.op === "beforeInstall") await g.beforeInstall(o.to);
      else if (o.op === "installFailedNow") await g.installFailedNow();
      else steps.push(await g.onStart());
    }
    const saved = await readFile(file, "utf8").then((x) => JSON.parse(x) as Record<string, unknown>, () => undefined);
    return {
      steps,
      saved: norm(saved),
      view: norm(g.view()),
      hold: g.releaseHoldNow() ?? null,
      notes,
      ran,
      rollbacks,
      markLeft: existsSync(markFile),
      probes: probeAt,
      clock: t,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const noPrev = { version: "0.6.1", file: "old.exe", exists: false };
const prev = { version: "0.6.1", file: "KesherAI-Setup-0.6.1.exe", exists: true };
const bad = { ...ok, models: false };
const start = { op: "start" } as const;

const scenarios: Array<[string, Scenario]> = [
  ["clean start", { version: "0.6.1", ops: [start] }],
  ["broken state file", { version: "0.6.1", stateText: "{nope", ops: [start] }],
  ["state with odd bad list", { version: "0.6.1", state: { bad: ["a", 3, null, "b"] }, ops: [start, { op: "beforeInstall", to: "0.6.2" }] }],
  ["bad list cut to 20", { version: "0.6.1", state: { bad: Array.from({ length: 25 }, (_, i) => `0.5.${i}`) }, ops: [start, { op: "beforeInstall", to: "0.6.2" }] }],
  ["pass at once", { version: "0.6.1", ops: [{ op: "beforeInstall", to: "0.6.2" }, { op: "version", v: "0.6.2" }, start] }],
  ["pass after two tries", { version: "0.6.1", probes: [bad, bad, ok], ops: [{ op: "beforeInstall", to: "0.6.2" }, { op: "version", v: "0.6.2" }, start] }],
  ["install of an older version is not noted", { version: "0.6.5", ops: [{ op: "beforeInstall", to: "0.6.4" }, { op: "beforeInstall", to: "0.6.5" }, { op: "beforeInstall" }, { op: "version", v: "0.6.4" }, start] }],
  ["failed check, kept installer, then the old one starts", { version: "0.6.1", previous: prev, probes: [bad], windowMs: 30000, everyMs: 10000, ops: [{ op: "beforeInstall", to: "0.6.2" }, { op: "version", v: "0.6.2" }, start, { op: "version", v: "0.6.1" }, start] }],
  ["failed check, no installer", { version: "0.6.1", previous: noPrev, probes: [{ ...ok, web: false }], windowMs: 20000, everyMs: 10000, ops: [{ op: "beforeInstall", to: "0.6.2" }, { op: "version", v: "0.6.2" }, start] }],
  ["failed check, installer of another version", { version: "0.6.1", previous: { ...prev, version: "0.6.0" }, probes: [{ ...ok, server: false }], windowMs: 0, ops: [{ op: "beforeInstall", to: "0.6.2" }, { op: "version", v: "0.6.2" }, start] }],
  ["failed check, no previous at all", { version: "0.6.1", probes: [{ ...ok, health: false }], windowMs: 0, ops: [{ op: "beforeInstall", to: "0.6.2" }, { op: "version", v: "0.6.2" }, start] }],
  ["probe throws", { version: "0.6.1", previous: prev, probes: ["throw"], windowMs: 15000, everyMs: 15000, ops: [{ op: "beforeInstall", to: "0.6.2" }, { op: "version", v: "0.6.2" }, start] }],
  ["hub was up and stays down", { version: "0.6.1", hubUp: true, previous: prev, probes: [ok], windowMs: 1000, everyMs: 500, ops: [{ op: "beforeInstall", to: "0.6.2" }, { op: "version", v: "0.6.2" }, start] }],
  ["hub was up and comes back", { version: "0.6.1", hubUp: true, probes: [ok, { ...ok, hub: true }], ops: [{ op: "beforeInstall", to: "0.6.2" }, { op: "version", v: "0.6.2" }, start] }],
  ["installer did not start", { version: "0.6.1", previous: prev, reinstallError: "spawn EACCES " + "x".repeat(200), probes: [bad], windowMs: 0, ops: [{ op: "beforeInstall", to: "0.6.2" }, { op: "version", v: "0.6.2" }, start] }],
  ["installer error with Hebrew and emoji", { version: "0.6.1", previous: prev, reinstallError: "שגיאה ".repeat(15) + "😀".repeat(40), probes: [bad], windowMs: 0, ops: [{ op: "beforeInstall", to: "0.6.2" }, { op: "version", v: "0.6.2" }, start] }],
  ["bad version listed twice is kept once", { version: "0.6.1", state: { bad: ["0.6.2"] }, previous: noPrev, probes: [bad], windowMs: 0, ops: [{ op: "beforeInstall", to: "0.6.2" }, { op: "version", v: "0.6.2" }, start] }],
  ["install never happened (old version runs)", { version: "0.6.1", ops: [{ op: "beforeInstall", to: "0.6.2" }, start] }],
  ["install never happened, a newer one is there", { version: "0.6.3", state: { bad: [], pending: pend("0.6.1", "0.6.2") }, ops: [start] }],
  ["not-installed note cleared by a later good install", { version: "0.6.4", state: { bad: [], pending: pend("0.6.3", "0.6.4"), lastNotInstalled: { from: "0.6.1", to: "0.6.2", startedAt: 1, at: 2 } }, ops: [start] }],
  ["not-installed note kept when still failing", { version: "0.6.4", state: { bad: [], pending: pend("0.6.3", "0.6.4"), lastNotInstalled: { from: "0.6.3", to: "0.6.5", startedAt: 1, at: 2 } }, ops: [start] }],
  ["desktop note: old version still runs", { version: "0.6.1", mark: { from: "0.6.1", to: "0.6.2", at: 77 }, ops: [start] }],
  ["desktop note without a time", { version: "0.6.1", mark: { to: "0.6.2" }, ops: [start] }],
  ["desktop note with a time as text", { version: "0.6.1", mark: { from: "0.6.1", to: "0.6.2", at: "88" }, ops: [start] }],
  ["desktop note: the new version runs (nothing to tell)", { version: "0.6.2", mark: { from: "0.6.1", to: "0.6.2", at: 77 }, ops: [start] }],
  ["desktop note ignored when a pending exists", { version: "0.6.1", state: { bad: [], pending: pend("0.6.1", "0.6.3") }, mark: { from: "0.6.1", to: "0.6.2" }, ops: [start] }],
  ["desktop note ignored while rolling back", { version: "0.6.1", state: { bad: ["0.6.2"], rollingBack: { from: "0.6.2", to: "0.6.1" } }, mark: { from: "0.6.1", to: "0.6.9" }, ops: [start] }],
  ["desktop note broken", { version: "0.6.1", markText: "{{", ops: [start] }],
  ["desktop note without a target", { version: "0.6.1", mark: { from: "0.6.1" }, ops: [start] }],
  ["installFailedNow drops the pending and the note", { version: "0.6.1", mark: { from: "0.6.1", to: "0.6.2" }, ops: [{ op: "beforeInstall", to: "0.6.2" }, { op: "installFailedNow" }, start] }],
  ["installFailedNow with nothing pending", { version: "0.6.1", mark: { from: "0.6.1", to: "0.6.2" }, ops: [{ op: "installFailedNow" }] }],
  ["hold after a rollback until a newer version runs", { version: "0.6.10", state: { bad: ["0.6.9", "0.6.11"] }, ops: [start] }],
  ["no hold when newer than every bad one", { version: "0.6.12", state: { bad: ["0.6.9", "0.6.11"] }, ops: [start] }],
];

const readings: Array<[string, unknown, unknown]> = [];
const all: HealthResults[] = [ok, { ...ok, hub: true }, { ...ok, hub: false }, { ...ok, server: false }, { ...ok, health: false }, { ...ok, web: false }, { ...ok, models: false }, { server: false, health: false, web: false, models: false }];
for (const r of all) for (const hubWasUp of [false, true]) readings.push(["healthFailure", { r, hubWasUp }, healthFailure(r, hubWasUp) ?? null]);

const states: Array<[string, GuardState, string]> = [
  ["nothing", { bad: [] }, "0.6.2"],
  ["pending, runs it", { bad: [], pending: pend("0.6.1", "0.6.2") }, "0.6.2"],
  ["pending, runs the old one", { bad: [], pending: pend("0.6.1", "0.6.2") }, "0.6.1"],
  ["rolling back", { bad: ["0.6.2"], rollingBack: { from: "0.6.2", to: "0.6.1" } }, "0.6.1"],
  ["rolling back and pending", { bad: [], rollingBack: { from: "0.6.2", to: "0.6.1" }, pending: pend("0.6.1", "0.6.3") }, "0.6.3"],
];
for (const [, st, running] of states) readings.push(["startDecision", { state: st, running }, startDecision(st, running)]);

for (const [bads, version] of [[["0.6.2"], "0.6.2"], [["0.6.2"], "0.6.3"], [[], undefined], [["0.6.2"], ""], [["0.6.2"], "v0.6.2"]] as Array<[string[], string | undefined]>) {
  readings.push(["isBad", { bad: bads, ...(version !== undefined ? { version } : {}) }, isBadVersion({ bad: bads }, version)]);
}

const holds: Array<[string[], string]> = [[["0.6.10"], "0.6.9"], [["0.6.10"], "0.6.10"], [["0.6.10"], "0.6.11"], [[], "0.6.1"], [["0.6.9", "0.6.11", "0.6.10"], "0.6.5"], [["v0.7.0"], "0.6.99"], [["0.6.2-beta"], "0.6.2"], [["0.6.2rc1"], "0.6.2"], [["1.0"], "0.9.9.9"], [["0.6.3", "0.6.3"], "0.6.3"]];
for (const [bads, running] of holds) readings.push(["releaseHold", { bad: bads, running }, releaseHoldReason({ bad: bads }, running) ?? null]);

for (const [to, running] of [["0.6.2", "0.6.1"], ["0.6.2", "0.6.2"], ["0.6.2", "0.6.3"], ["v0.6.2", "0.6.1"], ["0.7", "0.6.9"], ["0.6.10", "0.6.9"]]) {
  readings.push(["silentInstallFailure", { to, running }, silentInstallFailure({ to: to! }, running!)]);
}

async function build(): Promise<string[]> {
  const lines = readings.map(([fn, input, out]) => JSON.stringify({ fn, in: input, out }));
  for (const [name, sc] of scenarios) lines.push(JSON.stringify({ fn: "scenario", name, in: sc, out: await run(sc) }));
  return lines;
}

test("update guard: the cases the Rust port is compared with", async () => {
  const text = (await build()).join("\n") + "\n";
  if (process.env.KESHER_GOLDEN_WRITE === "1") {
    await writeFile(FIXTURE, text);
    return;
  }
  assert.equal(await readFile(FIXTURE, "utf8"), text);
});

test("update guard: the scenarios end the way their names say", async () => {
  const a = await run(scenarios.find(([n]) => n.startsWith("failed check, kept installer"))![1]);
  assert.deepEqual(a.steps, ["check", "rolled-back"]);
  assert.deepEqual(a.ran, ["KesherAI-Setup-0.6.1.exe"]);
  const b = await run(scenarios.find(([n]) => n === "pass at once")![1]);
  assert.equal(b.view?.checking, "passed");
});
