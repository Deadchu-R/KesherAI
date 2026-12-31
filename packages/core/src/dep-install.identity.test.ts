/**
 * Identity cases for the Rust port of dep-install.ts and install-lock.ts (apps/kesherd/crates/kesher-core/tests/dep_install.rs).
 * Made-up data. `KESHER_GOLDEN_WRITE=1` writes the fixture first; the test always compares it with these cases.
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { DepInstaller, fitsHost, lockOf, matchesIntegrity, planOf, tarballUrl, currentHost, type Host } from "./dep-install.js";
import { acquireInstallLock, installLockHeld, installLockStale, pidAlive, readInstallLock, releaseInstallLock, type LockNow } from "./install-lock.js";
import { DEP_MARKER, setDepsDir } from "./dep-store.js";
import type { LockRoot } from "./optional-deps-lock.js";

const PID = process.pid;
/** Replaces the made-up "self" with this process's id, so the cases do not hold a number that changes. */
const selfIn = <T>(v: T): T => v === undefined ? v : JSON.parse(JSON.stringify(v).replaceAll('"self"', String(PID))) as T;
const selfOut = (v: unknown): unknown => (v === undefined ? null : JSON.parse(JSON.stringify(v).replaceAll(`"pid":${PID}`, '"pid":"self"')));
const selfText = (s: string | null): string | null => (s === null ? null : s.replaceAll(`"pid":${PID}`, '"pid":"self"'));

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const sha = (s: string) => `sha512-${createHash("sha512").update(s).digest("base64")}`;
const file = (path: string, name: string, version: string, extra: Record<string, unknown> = {}, bytes = 100, integrity = sha("x")) => ({ path, name, version, integrity, ...extra, bytes });
const LOCK: LockRoot[] = [
  { pkg: "alpha", version: "1.0.0", files: [file("node_modules/alpha", "alpha", "1.0.0", {}, 300), file("node_modules/alpha-win", "alpha-win", "2.0.0", { os: ["win32"], cpu: ["x64", "arm64"] }, 50), file("node_modules/alpha-musl", "alpha-musl", "2.0.0", { os: ["linux"], libc: ["musl"] }, 70), file("node_modules/alpha-glibc", "alpha-glibc", "2.0.0", { os: ["linux"], libc: ["glibc"] }, 90)] },
  { pkg: "@scope/beta", version: "3.1.4", files: [file("node_modules/@scope/beta", "@scope/beta", "3.1.4", {}, 0), file("node_modules/@other/gamma", "@other/gamma", "0.0.1", { cpu: [] }, 10)] },
  { pkg: "חבילה", version: "1.0.0", files: [file("node_modules/חבילה", "חבילה", "1.0.0", {}, 5)] },
  { pkg: "empty", version: "0.0.0", files: [] },
];
const hosts: Host[] = [
  { os: "win32", cpu: "x64", libc: "" },
  { os: "win32", cpu: "ia32", libc: "" },
  { os: "linux", cpu: "x64", libc: "glibc" },
  { os: "linux", cpu: "arm64", libc: "musl" },
  { os: "darwin", cpu: "arm64", libc: "" },
  { os: "", cpu: "", libc: "" },
];

// currentHost with the system faked.
const realReport = process.report?.getReport;
for (const [platform, arch, glibc] of [["win32", "x64", false], ["linux", "x64", true], ["linux", "arm64", false], ["darwin", "arm64", false], ["freebsd", "", false]] as const) {
  const platformKey = Object.getOwnPropertyDescriptor(process, "platform")!;
  const archKey = Object.getOwnPropertyDescriptor(process, "arch")!;
  Object.defineProperty(process, "platform", { value: platform });
  Object.defineProperty(process, "arch", { value: arch });
  if (process.report) process.report.getReport = (() => ({ header: glibc ? { glibcVersionRuntime: "2.35" } : {} })) as never;
  try {
    add("currentHost", { platform, arch, glibc }, currentHost());
  } finally {
    Object.defineProperty(process, "platform", platformKey);
    Object.defineProperty(process, "arch", archKey);
    if (process.report && realReport) process.report.getReport = realReport;
  }
}

for (const root of LOCK) for (const f of root.files) for (const host of hosts) add("fitsHost", { file: f, host }, fitsHost(f, host));
add("fitsHost", { file: { os: [], cpu: ["x64"], libc: [] }, host: hosts[2] }, fitsHost({ os: [], cpu: ["x64"], libc: [] }, hosts[2]!));
for (const pkg of ["alpha", "@scope/beta", "חבילה", "empty", "", "ALPHA", "nope"]) add("lockOf", { pkg, lock: LOCK }, lockOf(pkg, LOCK) ?? null);
add("lockOf", { pkg: "alpha", lock: [] }, lockOf("alpha", []) ?? null);
for (const pkg of ["alpha", "@scope/beta", "חבילה", "empty", "nope"]) for (const host of hosts) add("planOf", { pkg, host, lock: LOCK }, planOf(pkg, host, LOCK));
for (const [name, version] of [["alpha", "1.0.0"], ["@scope/beta", "3.1.4"], ["חבילה", "1.0.0"], ["", ""], ["a/b/c", "1"], ["@a/b-c.d", "0.1.0-rc.1"]] as const) add("tarballUrl", { name, version }, tarballUrl({ name, version }));

// matchesIntegrity on real files.
const tmp = mkdtempSync(join(tmpdir(), "kesher-depid-"));
try {
  const body = "made-up bytes: שלום";
  writeFileSync(join(tmp, "a.tgz"), body);
  writeFileSync(join(tmp, "empty.tgz"), "");
  const good = sha(body);
  for (const [name, content, integrity] of [["a.tgz", body, good], ["a.tgz", body, sha("other")], ["a.tgz", body, ""], ["a.tgz", body, "sha512-"], ["a.tgz", body, "sha256-abc"], ["a.tgz", body, good.replace("sha512-", "SHA512-")], ["a.tgz", body, `${good}\n`], ["a.tgz", body, `sha512-${"x\ny"}`], ["empty.tgz", "", sha("")], ["empty.tgz", "", good]] as const) {
    add("matchesIntegrity", { content, integrity }, await matchesIntegrity(join(tmp, name), integrity));
  }
  add("matchesIntegrity", { content: null, integrity: "sha512-" }, await matchesIntegrity(join(tmp, "missing.tgz"), "sha512-"));
  add("matchesIntegrity", { content: null, integrity: "sha256-abc" }, await matchesIntegrity(join(tmp, "missing.tgz"), "sha256-abc"));
  const missing = await matchesIntegrity(join(tmp, "missing.tgz"), good).then(() => "resolved", () => "rejected");
  add("matchesIntegrityMissing", { integrity: good }, missing);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

// installLockStale and pidAlive.
const lockNow = (over: Record<string, unknown> = {}): { n: LockNow; spec: Record<string, unknown> } => {
  const spec = { now: 100000, running: "1.0.0", alive: [] as unknown[], lockMs: 60000, graceMs: 5000, ...over };
  const alive = selfIn(spec.alive as unknown[]);
  return { n: { now: spec.now as number, running: spec.running as string, alive: (pid) => alive.includes(pid), lockMs: spec.lockMs as number, graceMs: spec.graceMs as number }, spec };
};
const staleRecords: unknown[] = [
  undefined, null, {}, [], { pid: 1 }, { startedAt: 1 }, { pid: "1", startedAt: 99000 }, { pid: 1, startedAt: "99000" },
  { pid: 1, startedAt: 99000, from: "1.0.0", to: "" }, { pid: 1, startedAt: 99000, from: "1.0.0", to: "2.0.0" }, { pid: 1, startedAt: 99000, from: "1.0.0", to: "1.0.0" },
  { pid: 1, startedAt: 90000, from: "1.0.0", to: "2.0.0" }, { pid: 1, startedAt: 94999, from: "1.0.0", to: "2.0.0" }, { pid: 1, startedAt: 95000, from: "1.0.0", to: "2.0.0" },
  { pid: 1, startedAt: 40000, from: "1.0.0", to: "2.0.0" }, { pid: 1, startedAt: 39999, from: "1.0.0", to: "2.0.0" },
  { pid: 1, startedAt: 100001, from: "1.0.0", to: "2.0.0" }, { pid: 1, startedAt: 100000, from: "1.0.0", to: "2.0.0" },
  { pid: "self", startedAt: 90000, from: "1.0.0", to: "2.0.0" }, { pid: 1, startedAt: 90000, from: "גרסה", to: "גרסה" }, { pid: 1, startedAt: 90000, from: "x", to: 5 },
];
for (const r of staleRecords) for (const over of [{}, { alive: [1, "self"] }, { running: "גרסה" }, { running: "" }, { graceMs: 0 }]) {
  const { n, spec } = lockNow(over);
  const rec = selfIn(r);
  add("installLockStale", { r: r ?? null, n: spec }, installLockStale(rec as never, n));
}
for (const pid of ["self", 2147483646] as const) add("pidAlive", { pid }, pidAlive(selfIn(pid) as number));

// Lock scenarios on a real folder: [file text or null, steps] -> each step's result and the file after it.
type Step = Record<string, unknown>;
const scenarios: Array<{ file: string | null; steps: Step[] }> = [
  { file: null, steps: [{ op: "read" }, { op: "held", n: {} }, { op: "release", startedAt: 5 }, { op: "acquire", rec: { pid: "self", startedAt: 99000, from: "1.0.0", to: "2.0.0" }, n: {} }, { op: "read" }, { op: "acquire", rec: { pid: 7, startedAt: 99500, from: "1.0.0", to: "3.0.0" }, n: {} }, { op: "held", n: {} }, { op: "release", startedAt: 1 }, { op: "release", startedAt: 99000 }, { op: "read" }] },
  { file: "not json", steps: [{ op: "read" }, { op: "held", n: {} }, { op: "acquire", rec: { pid: 7, startedAt: 99500, from: "a", to: "b" }, n: {} }, { op: "read" }] },
  { file: "null", steps: [{ op: "read" }, { op: "acquire", rec: { pid: 8, startedAt: 99500, from: "a", to: "" }, n: {} }] },
  { file: "[]", steps: [{ op: "read" }, { op: "held", n: {} }, { op: "read" }] },
  { file: "[1,2]", steps: [{ op: "release", startedAt: 1 }, { op: "read" }] },
  { file: "{}", steps: [{ op: "release", startedAt: 1 }, { op: "read" }] },
  { file: "5", steps: [{ op: "read" }, { op: "release", startedAt: 1 }] },
  { file: "", steps: [{ op: "read" }, { op: "acquire", rec: { pid: 9, startedAt: 99900, from: "x", to: "y" }, n: {} }] },
  { file: JSON.stringify({ pid: 4242, startedAt: 99000, from: "1.0.0", to: "2.0.0" }), steps: [{ op: "held", n: {} }, { op: "held", n: { alive: [4242] } }, { op: "held", n: { now: 110000 } }, { op: "read" }] },
  { file: JSON.stringify({ pid: 4242, startedAt: 99000, from: "1.0.0", to: "2.0.0" }), steps: [{ op: "acquire", rec: { pid: 10, startedAt: 99900, from: "1.0.0", to: "2.0.0" }, n: { alive: [4242] } }, { op: "read" }] },
  { file: JSON.stringify({ pid: 4242, startedAt: 90000, from: "1.0.0", to: "2.0.0" }), steps: [{ op: "acquire", rec: { pid: 10, startedAt: 99900, from: "1.0.0", to: "2.0.0" }, n: {} }, { op: "read" }] },
  { file: JSON.stringify({ pid: 4242, startedAt: 90000, from: "1.0.0", to: "1.0.0" }), steps: [{ op: "acquire", rec: { pid: 10, startedAt: 99900, from: "1.0.0", to: "2.0.0" }, n: { alive: [4242] } }, { op: "read" }] },
  { file: JSON.stringify({ pid: "self", startedAt: 99000, from: "גרסה", to: "גרסה-חדשה" }), steps: [{ op: "release", startedAt: 98000 }, { op: "read" }, { op: "release", startedAt: 99000 }, { op: "read" }] },
  { file: JSON.stringify({ pid: "self", startedAt: 99000, from: "a", to: "b" }), steps: [{ op: "acquire", rec: { pid: 11, startedAt: 99999, from: "a", to: "c" }, n: { alive: ["self"] } }, { op: "release", startedAt: 99000 }, { op: "acquire", rec: { pid: 11, startedAt: 99999, from: "a", to: "c" }, n: {} }, { op: "read" }] },
];
for (const sc of scenarios) {
  const dir = mkdtempSync(join(tmpdir(), "kesher-lock-"));
  const path = join(dir, "install.lock");
  try {
    if (sc.file !== null) writeFileSync(path, sc.file.replaceAll('"self"', String(PID)));
    const out: unknown[] = [];
    for (const s of sc.steps) {
      let result: unknown;
      const { n } = lockNow(s.n as Record<string, unknown> | undefined);
      if (s.op === "read") result = await readInstallLock(path);
      else if (s.op === "held") result = await installLockHeld(path, n);
      else if (s.op === "acquire") result = await acquireInstallLock(path, selfIn(s.rec) as never, n);
      else {
        await releaseInstallLock(path, s.startedAt as number);
        result = "done";
      }
      let text: string | null = null;
      try {
        text = readFileSync(path, "utf8");
      } catch {
        text = null;
      }
      out.push({ result: selfOut(result), file: selfText(text) });
    }
    add("lock", { file: sc.file, steps: sc.steps.map((s) => ({ ...s, n: s.n ? lockNow(s.n as Record<string, unknown>).spec : undefined })) }, out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// DepInstaller on a real folder with a fake download manager: only the ways that end before an archive is unpacked.
const listing = (root: string, dir = root): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    const rel = relative(root, p).replaceAll("\\", "/");
    return e.isDirectory() ? [`${rel}/`, ...listing(root, p)] : [rel];
  }).sort();
interface Scenario {
  deps: boolean;
  pkg: string;
  host: Host;
  lock: LockRoot[];
  content: string;
  markers: Array<{ pkg: string; text: string }>;
  after?: "remove" | "again";
}
const INSTALL_LOCK: LockRoot[] = [
  { pkg: "alpha", version: "1.0.0", files: [file("node_modules/alpha", "alpha", "1.0.0", {}, 300, sha("right"))] },
  { pkg: "@scope/beta", version: "3.1.4", files: [file("node_modules/@scope/beta", "@scope/beta", "3.1.4", {}, 0, sha("right"))] },
  { pkg: "חבילה", version: "1.0.0", files: [file("node_modules/חבילה", "חבילה", "1.0.0", {}, 5, sha("right"))] },
  { pkg: "emoji", version: "1.0.0", files: [file("node_modules/emoji", "e😀/x", "1.0.0", {}, 5, sha("right"))] },
  { pkg: "noint", version: "1.0.0", files: [file("node_modules/noint", "noint", "1.0.0", {}, 5, "")] },
  { pkg: "nofit", version: "1.0.0", files: [file("node_modules/nofit", "nofit", "1.0.0", { os: ["plan9"] }, 5, sha("right"))] },
  { pkg: "empty", version: "1.0.0", files: [] },
];
const winHost: Host = { os: "win32", cpu: "x64", libc: "" };
const dep: Scenario[] = [
  { deps: false, pkg: "alpha", host: winHost, lock: INSTALL_LOCK, content: "wrong", markers: [] },
  { deps: true, pkg: "unknown", host: winHost, lock: INSTALL_LOCK, content: "wrong", markers: [] },
  { deps: true, pkg: "", host: winHost, lock: INSTALL_LOCK, content: "wrong", markers: [] },
  { deps: true, pkg: "noint", host: winHost, lock: INSTALL_LOCK, content: "wrong", markers: [] },
  { deps: true, pkg: "nofit", host: winHost, lock: INSTALL_LOCK, content: "wrong", markers: [] },
  { deps: true, pkg: "empty", host: winHost, lock: INSTALL_LOCK, content: "wrong", markers: [] },
  { deps: true, pkg: "alpha", host: winHost, lock: INSTALL_LOCK, content: "wrong", markers: [] },
  { deps: true, pkg: "@scope/beta", host: winHost, lock: INSTALL_LOCK, content: "wrong", markers: [] },
  { deps: true, pkg: "חבילה", host: winHost, lock: INSTALL_LOCK, content: "שגוי", markers: [] },
  { deps: true, pkg: "emoji", host: winHost, lock: INSTALL_LOCK, content: "wrong", markers: [] },
  { deps: true, pkg: "alpha", host: winHost, lock: INSTALL_LOCK, content: "wrong", markers: [{ pkg: "alpha", text: '{"pkg":"alpha","version":"0.9.0","at":"2026-01-01T00:00:00.000Z"}' }] },
  { deps: true, pkg: "alpha", host: winHost, lock: INSTALL_LOCK, content: "wrong", markers: [{ pkg: "alpha", text: '{"pkg":"alpha","version":"0.9.0"}' }], after: "remove" },
  { deps: true, pkg: "@scope/beta", host: winHost, lock: INSTALL_LOCK, content: "wrong", markers: [{ pkg: "@scope/beta", text: '{"version":"גרסה"}' }], after: "remove" },
  { deps: true, pkg: "unknown", host: winHost, lock: INSTALL_LOCK, content: "wrong", markers: [{ pkg: "unknown", text: '{"version":"1"}' }], after: "remove" },
  { deps: true, pkg: "alpha", host: winHost, lock: INSTALL_LOCK, content: "wrong", markers: [{ pkg: "alpha", text: "not json" }] },
  { deps: true, pkg: "alpha", host: winHost, lock: INSTALL_LOCK, content: "wrong", markers: [{ pkg: "alpha", text: "[]" }] },
  { deps: true, pkg: "alpha", host: winHost, lock: INSTALL_LOCK, content: "wrong", markers: [{ pkg: "alpha", text: '{"version":5}' }] },
  { deps: true, pkg: "alpha", host: winHost, lock: INSTALL_LOCK, content: "wrong", markers: [], after: "again" },
  { deps: false, pkg: "alpha", host: winHost, lock: INSTALL_LOCK, content: "wrong", markers: [], after: "remove" },
];
for (const sc of dep) {
  const root = mkdtempSync(join(tmpdir(), "kesher-dep-"));
  const depsDir = join(root, "deps");
  mkdirSync(depsDir);
  setDepsDir(sc.deps ? depsDir : undefined);
  try {
    for (const m of sc.markers) {
      const folder = join(depsDir, ...m.pkg.split("/"));
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, DEP_MARKER), m.text);
    }
    const norm = (s: string) => s.replaceAll(depsDir, "<deps>").replaceAll("\\", "/").replace(/\.installing-[0-9a-f]{8}/g, ".installing-X").replace(/\.unpack-[0-9a-f]{8}/g, ".unpack-X");
    const calls: unknown[] = [];
    const dm = new EventEmitter() as EventEmitter & { enqueue: (r: Record<string, unknown>) => { id: string }; get: (id: string) => { received: number } };
    let n = 0;
    let during: unknown = null;
    const installer = new DepInstaller(dm as never, sc.host, sc.lock);
    dm.enqueue = (r) => {
      const id = `job${++n}`;
      calls.push({ url: r.url, dest: norm(String(r.dest)), size: r.size ?? null, label: r.label });
      during = installer.state(sc.pkg) ?? null;
      mkdirSync(join(String(r.dest), ".."), { recursive: true });
      writeFileSync(String(r.dest), sc.content);
      setImmediate(() => dm.emit("update", { id, status: "done" }));
      return { id };
    };
    dm.get = () => ({ received: 0 });
    const steps: unknown[] = [];
    const run = async () => {
      let result = "ok";
      try {
        await installer.install(sc.pkg);
      } catch (e) {
        result = (e as Error).message;
      }
      steps.push({ result, state: installer.state(sc.pkg) ?? null, version: (await installer.installedVersion(sc.pkg)) ?? null, files: listing(depsDir) });
    };
    await run();
    if (sc.after === "again") await run();
    if (sc.after === "remove") {
      await installer.remove(sc.pkg);
      steps.push({ result: "removed", state: installer.state(sc.pkg) ?? null, version: (await installer.installedVersion(sc.pkg)) ?? null, files: listing(depsDir) });
    }
    add("install", { deps: sc.deps, pkg: sc.pkg, host: sc.host, lock: sc.lock, content: sc.content, markers: sc.markers, after: sc.after ?? null }, { steps, calls, during });
  } finally {
    setDepsDir(undefined);
    rmSync(root, { recursive: true, force: true });
  }
}

test("dep-install and install-lock match the Rust fixture", () => {
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("dep_install", cases);
  const golden = readGolden("dep_install") as unknown[];
  assert.equal(golden.length, cases.length);
  for (const [i, c] of cases.entries()) assert.equal(JSON.stringify(golden[i]), JSON.stringify(c), `case ${i}`);
});
