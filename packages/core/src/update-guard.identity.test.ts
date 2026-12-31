import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
// @ts-expect-error: a plain .mjs helper without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { compareVersions } from "./updates.js";
import { initUiLang, setUiLang } from "./ui-lang.js";
import { healthFailure, HEALTH_EVERY_MS, HEALTH_WINDOW_MS, isBadVersion, releaseHoldReason, silentInstallFailure, startDecision, UpdateGuard, type GuardState, type HealthResults } from "./update-guard.js";

/** Made-up data only. The Rust side (tests/update_guard.rs) must give the same `out` for every `in`. */
type Case = { fn: string; in: unknown; out: unknown };
const cases: Case[] = [];

const ok: HealthResults = { server: true, health: true, web: true, models: true };

cases.push({ fn: "consts", in: {}, out: [HEALTH_WINDOW_MS, HEALTH_EVERY_MS] });

for (const [a, b] of [["0.6.2", "0.6.10"], ["0.6.10", "0.6.2"], ["v1.0.0", "1.0.0"], ["1.0", "1.0.0"], ["", ""], ["", "0.0.1"], ["גרסה", "0.1"], ["1.2.3-4", "1.2.3-5"], ["x.y", "0"], ["  7", "7"]]) {
  cases.push({ fn: "compareVersions", in: { a, b }, out: Math.sign(compareVersions(a, b)) });
}

for (const [to, running] of [["0.6.2", "0.6.1"], ["0.6.2", "0.6.2"], ["0.6.2", "0.6.3"], ["", "0.6.1"], ["0.6.1", ""], ["גרסה", "0.1"], ["v0.6.2", "0.6.1"]]) {
  cases.push({ fn: "silentInstallFailure", in: { to, running }, out: silentInstallFailure({ to }, running) });
}

const results: [HealthResults, boolean][] = [
  [ok, false],
  [{ ...ok, web: false }, false],
  [{ ...ok, server: false, health: false }, false],
  [{ ...ok, health: false }, true],
  [{ ...ok, models: false }, false],
  [ok, true],
  [{ ...ok, hub: true }, true],
  [{ ...ok, hub: false }, true],
  [{ ...ok, hub: false }, false],
  [{ server: false, health: false, web: false, models: false }, true],
  [{ ...ok, hub: "yes" as unknown as boolean }, true],
];
for (const [r, hubWasUp] of results) cases.push({ fn: "healthFailure", in: { r, hubWasUp }, out: healthFailure(r, hubWasUp) ?? null });

const pend = (from: string, to: string) => ({ from, to, at: 0, hubUp: false });
const states: [GuardState, string][] = [
  [{ bad: [] }, "0.6.2"],
  [{ bad: [], pending: pend("0.6.1", "0.6.2") }, "0.6.2"],
  [{ bad: [], pending: pend("0.6.1", "0.6.2") }, "0.6.1"],
  [{ bad: ["0.6.2"], rollingBack: { from: "0.6.2", to: "0.6.1" } }, "0.6.1"],
  [{ bad: [], rollingBack: { from: "a", to: "b" }, pending: pend("0.6.1", "0.6.2") }, "0.6.2"],
  [{ bad: [], pending: pend("", "") }, ""],
  [{ bad: [], pending: pend("א", "ב") }, "ב"],
  [{ bad: [], pending: "wrong" as unknown as GuardState["pending"] }, "0.6.2"],
  [{ bad: [], pending: null as unknown as GuardState["pending"] }, "0.6.2"],
  [{ bad: [], rollingBack: "" as unknown as GuardState["rollingBack"] }, "0.6.2"],
];
for (const [st, running] of states) cases.push({ fn: "startDecision", in: { st, running }, out: startDecision(st, running) });

for (const [bad, version] of [[["0.6.2"], "0.6.2"], [["0.6.2"], "0.6.3"], [[], undefined], [["0.6.2"], undefined], [[""], ""], [["גרסה"], "גרסה"], [[], "0.1"]] as [string[], string | undefined][]) {
  cases.push({ fn: "isBadVersion", in: { bad, ...(version === undefined ? {} : { version }) }, out: isBadVersion({ bad }, version) });
}

for (const [bad, running] of [[["0.6.10"], "0.6.9"], [["0.6.10"], "0.6.10"], [["0.6.10"], "0.6.11"], [[], "0.6.1"], [["0.6.3", "0.6.10", "0.6.4"], "0.6.1"], [["0.6.3", "0.6.10", "0.6.4"], "0.6.5"], [["גרסה"], ""], [["1.0", "1.0.0"], "0.9"]] as [string[], string][]) {
  cases.push({ fn: "releaseHoldReason", in: { bad, running }, out: releaseHoldReason({ bad }, running) ?? null });
}

/** One scripted run of the guard on a real temp folder, with fakes for the probe, the installer and the phone. */
interface Script {
  lang?: "he" | "en";
  version: string;
  now: number;
  windowMs?: number;
  everyMs?: number;
  hubUp?: boolean;
  /** Files under the data folder before the run, by name. */
  files?: Record<string, string>;
  /** The probe's answers in turn (the last one repeats); null: it throws. */
  probes?: (HealthResults | null)[];
  previous?: { version: string; file: string } | null;
  reinstallError?: string;
  steps: unknown[][];
}

async function runScript(s: Script): Promise<unknown> {
  const dir = await mkdtemp(join(tmpdir(), "kesher-guard-id-"));
  try {
    const data = join(dir, "data");
    await mkdir(data, { recursive: true });
    for (const [name, text] of Object.entries(s.files ?? {})) await writeFile(join(data, name), text);
    initUiLang(undefined);
    if (s.lang) setUiLang(s.lang);
    let t = s.now;
    let version = s.version;
    let probeAt = 0;
    const notes: unknown[] = [];
    const ran: string[] = [];
    const rollbacks: unknown[] = [];
    const sleeps: number[] = [];
    const probeCalls: boolean[] = [];
    const g = new UpdateGuard({
      file: join(data, "guard.json"),
      version: async () => version,
      hubUp: () => s.hubUp ?? false,
      probe: async (needHub) => {
        probeCalls.push(needHub);
        const list = s.probes ?? [ok];
        const r = list[Math.min(probeAt++, list.length - 1)];
        if (r === null) throw new Error("probe failed");
        return r;
      },
      previous: async () => (s.previous ? { version: s.previous.version, file: join(data, s.previous.file) } : undefined),
      reinstall: async (f) => {
        ran.push(f.slice(data.length + 1));
        if (s.reinstallError !== undefined) throw new Error(s.reinstallError);
      },
      notify: (n) => void notes.push(n),
      onRollback: (r) => void rollbacks.push(JSON.parse(JSON.stringify(r))),
      now: () => t,
      windowMs: s.windowMs,
      everyMs: s.everyMs,
      sleep: async (ms) => void ((t += ms), sleeps.push(ms)),
    });
    const log: unknown[] = [];
    for (const [op, arg] of s.steps) {
      if (op === "onStart") log.push(await g.onStart());
      else if (op === "beforeInstall") await g.beforeInstall(arg as string | undefined);
      else if (op === "installFailedNow") await g.installFailedNow();
      else if (op === "setVersion") version = arg as string;
      else if (op === "isBad") log.push(g.isBad(arg as string | undefined));
      else if (op === "releaseHold") log.push(g.releaseHold(arg as string) ?? null);
      else if (op === "releaseHoldNow") log.push(g.releaseHoldNow() ?? null);
      else if (op === "view") log.push(g.view());
      else throw new Error(`unknown step ${String(op)}`);
    }
    const read = (name: string) => readFile(join(data, name), "utf8").then((x) => x, () => null);
    return { log, notes, ran, rollbacks, sleeps, probeCalls, guard: await read("guard.json"), mark: await read("install-started.json"), markGone: !existsSync(join(data, "install-started.json")) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const mark = (m: unknown) => JSON.stringify(m);
const scripts: Script[] = [
  { version: "0.6.1", now: 1000, steps: [["onStart"], ["view"]] },
  { version: "0.6.1", now: 1000, hubUp: true, steps: [["beforeInstall", "0.6.2"], ["setVersion", "0.6.2"], ["onStart"], ["view"], ["releaseHoldNow"]] },
  { version: "0.6.1", now: 1000, steps: [["beforeInstall", undefined], ["beforeInstall", ""], ["beforeInstall", "0.6.1"], ["beforeInstall", "0.6.0"], ["view"]] },
  {
    version: "0.6.1",
    now: 5000,
    windowMs: 1000,
    everyMs: 400,
    probes: [{ ...ok, models: false }],
    previous: { version: "0.6.1", file: "KesherAI-Setup-0.6.1.exe" },
    files: { "KesherAI-Setup-0.6.1.exe": "x" },
    steps: [["beforeInstall", "0.6.2"], ["setVersion", "0.6.2"], ["onStart"], ["view"], ["isBad", "0.6.2"], ["isBad", "0.6.3"], ["releaseHoldNow"], ["setVersion", "0.6.1"], ["onStart"], ["view"], ["releaseHold", "0.6.1"]],
  },
  {
    lang: "en",
    version: "0.6.1",
    now: 5000,
    windowMs: 1000,
    everyMs: 400,
    probes: [{ ...ok, web: false }],
    previous: null,
    steps: [["beforeInstall", "0.6.2"], ["setVersion", "0.6.2"], ["onStart"], ["view"]],
  },
  {
    lang: "he",
    version: "0.6.1",
    now: 5000,
    windowMs: 1000,
    everyMs: 400,
    probes: [null],
    previous: { version: "0.6.0", file: "old.exe" },
    files: { "old.exe": "x" },
    steps: [["beforeInstall", "0.6.2"], ["setVersion", "0.6.2"], ["onStart"], ["view"]],
  },
  {
    lang: "en",
    version: "0.6.1",
    now: 5000,
    windowMs: 1000,
    everyMs: 400,
    probes: [{ ...ok, hub: false }],
    hubUp: true,
    previous: { version: "0.6.1", file: "setup.exe" },
    files: { "setup.exe": "x" },
    reinstallError: "דוח ".repeat(60) + "e".repeat(50),
    steps: [["beforeInstall", "0.6.2"], ["setVersion", "0.6.2"], ["onStart"], ["view"]],
  },
  {
    version: "0.6.1",
    now: 5000,
    windowMs: 1000,
    everyMs: 400,
    probes: [{ ...ok, web: false }, { ...ok, web: false }, ok],
    steps: [["beforeInstall", "0.6.2"], ["setVersion", "0.6.2"], ["onStart"], ["view"]],
  },
  {
    version: "0.6.1",
    now: 5000,
    windowMs: 1000,
    everyMs: 400,
    probes: [{ ...ok, hub: false }, { ...ok, hub: true }],
    hubUp: true,
    steps: [["beforeInstall", "0.6.2"], ["setVersion", "0.6.2"], ["onStart"], ["view"]],
  },
  {
    // The new version never ran: the old one starts again, and the failure is told once.
    version: "0.6.1",
    now: 9000,
    lang: "he",
    steps: [["beforeInstall", "0.6.2"], ["onStart"], ["view"], ["onStart"], ["view"]],
  },
  {
    version: "0.6.5",
    now: 9000,
    steps: [["beforeInstall", "0.6.9"], ["setVersion", "0.6.7"], ["onStart"], ["view"], ["setVersion", "0.6.9"], ["onStart"], ["view"]],
  },
  {
    version: "0.6.3",
    now: 9000,
    files: { "guard.json": JSON.stringify({ bad: [], pending: { from: "0.6.1", to: "0.6.2", at: 1, hubUp: false } }) },
    steps: [["onStart"], ["view"]],
  },
  {
    version: "0.6.1",
    now: 9000,
    files: { "install-started.json": mark({ from: "0.6.1", to: "0.6.2", at: 77 }) },
    steps: [["onStart"], ["view"]],
  },
  {
    version: "0.6.1",
    now: 9000,
    files: { "install-started.json": mark({ from: 5, to: "0.6.2", at: "88" }) },
    steps: [["onStart"], ["view"]],
  },
  {
    version: "0.6.1",
    now: 9000,
    files: { "install-started.json": mark({ to: "0.6.2" }) },
    steps: [["onStart"], ["view"]],
  },
  {
    version: "0.6.2",
    now: 9000,
    files: { "install-started.json": mark({ from: "0.6.1", to: "0.6.2", at: 77 }) },
    steps: [["onStart"], ["view"]],
  },
  {
    version: "0.6.1",
    now: 9000,
    files: { "install-started.json": mark({ from: "0.6.1", to: 7 }) },
    steps: [["onStart"], ["view"]],
  },
  {
    version: "0.6.1",
    now: 9000,
    files: { "install-started.json": mark({ from: "0.6.1", to: "0.6.2", at: 77 }), "guard.json": JSON.stringify({ bad: [], rollingBack: { from: "0.6.2", to: "0.6.1" } }) },
    steps: [["onStart"], ["view"]],
  },
  {
    version: "0.6.1",
    now: 9000,
    files: { "install-started.json": mark({ from: "0.6.1", to: "0.6.2", at: 77 }) },
    steps: [["onStart"], ["beforeInstall", "0.6.3"], ["installFailedNow"], ["view"]],
  },
  {
    version: "0.6.1",
    now: 9000,
    files: { "install-started.json": mark({ from: "0.6.1", to: "0.6.2", at: 77 }) },
    steps: [["installFailedNow"], ["view"]],
  },
  {
    version: "0.6.1",
    now: 9000,
    steps: [["beforeInstall", "0.6.2"], ["installFailedNow"], ["view"], ["installFailedNow"]],
  },
  // The saved file: broken, wrong types, too long a list, extra and ordered keys, Hebrew.
  { version: "0.6.1", now: 1, files: { "guard.json": "{not json" }, steps: [["onStart"], ["view"], ["beforeInstall", "0.6.2"]] },
  { version: "0.6.1", now: 1, files: { "guard.json": "" }, steps: [["onStart"], ["view"]] },
  { version: "0.6.1", now: 1, files: { "guard.json": JSON.stringify({ bad: "nope", other: 1 }) }, steps: [["onStart"], ["beforeInstall", "0.6.2"]] },
  { version: "0.6.1", now: 1, files: { "guard.json": JSON.stringify({ zzz: [1], bad: ["a", 5, "גרסה", null], lastOk: { version: "0.5.0", at: 3 } }) }, steps: [["onStart"], ["view"], ["beforeInstall", "0.6.2"], ["isBad", "גרסה"]] },
  { version: "0.6.1", now: 1, files: { "guard.json": JSON.stringify({ bad: Array.from({ length: 25 }, (_, i) => `0.1.${i}`) }) }, steps: [["onStart"], ["beforeInstall", "0.6.2"], ["isBad", "0.1.4"], ["isBad", "0.1.5"]] },
  { version: "0.6.1", now: 1, files: { "guard.json": JSON.stringify({ bad: [], lastRollback: { from: "a", to: "b", at: 1, reason: "r", reinstalled: false }, lastNotInstalled: { from: "0.6.1", to: "0.6.5", startedAt: 1, at: 2 } }) }, steps: [["onStart"], ["view"]] },
  { version: "0.6.1", now: 1, files: { "guard.json": JSON.stringify({ bad: ["0.6.4"] }) }, steps: [["releaseHoldNow"], ["onStart"], ["releaseHoldNow"], ["releaseHold", "0.6.4"], ["releaseHold", "0.6.5"]] },
  {
    // A failed check that is passed later: the old "did not install" note ends.
    version: "0.6.2",
    now: 100,
    files: { "guard.json": JSON.stringify({ bad: [], pending: { from: "0.6.1", to: "0.6.2", at: 1, hubUp: false }, lastNotInstalled: { from: "0.6.0", to: "0.6.1", startedAt: 1, at: 2 } }) },
    steps: [["onStart"], ["view"]],
  },
  {
    version: "0.6.2",
    now: 100,
    files: { "guard.json": JSON.stringify({ bad: [], pending: { from: "0.6.1", to: "0.6.2", at: 1, hubUp: false }, lastNotInstalled: { from: "0.6.0", to: "0.6.9", startedAt: 1, at: 2 } }) },
    steps: [["onStart"], ["view"]],
  },
];
for (const s of scripts) cases.push({ fn: "guard", in: s, out: await runScript(s) });

test("update_guard: the cases match the golden fixture (the Rust port reads the same file)", () => {
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("update_guard", cases);
  const golden = readGolden("update_guard") as Case[];
  assert.equal(golden.length, cases.length);
  cases.forEach((c, i) => assert.equal(JSON.stringify(golden[i]), JSON.stringify(c), `case ${i} (${c.fn})`));
});
