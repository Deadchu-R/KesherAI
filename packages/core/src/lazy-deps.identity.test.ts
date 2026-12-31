/**
 * Identity test for the Rust port (apps/kesherd/crates/kesher-core/src/lazy_deps.rs): the cases are built by calling the
 * TypeScript, written with `KESHER_GOLDEN_WRITE=1`, and always compared with the fixture as `JSON.stringify` text.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import type { SyncUpdate } from "@kesher/shared";
import { lazyImport, lazyRequire, MissingDependencyError } from "./lazy-deps.js";
import { loadSync, loadSyncBinding, syncAdapter, SYNC_FFI_VERSION, type SyncBinding } from "./native-sync.js";
import { LEAN_EXCLUDES, OPTIONAL_LOCK } from "./optional-deps-lock.js";
import { OPTIONAL_DEPS, depIdOf } from "./optional-deps.js";
// @ts-expect-error plain JavaScript helper without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

type Case = { fn: string; in?: unknown; out: unknown };

interface ErrIn { pkg: string; feature: string; featureHe?: string }

/** The fields of the error the Rust side compares (`installId` is left out when undefined, as JSON.stringify does). */
function errFields(e: MissingDependencyError): unknown {
  return { name: e.name, code: e.code, statusCode: e.statusCode, pkg: e.pkg, feature: e.feature, featureHe: e.featureHe, message: e.message, messageHe: e.messageHe, installId: e.installId };
}

const ERRS: ErrIn[] = [
  { pkg: "docx", feature: "Word export", featureHe: "ייצוא Word" },
  { pkg: "docx", feature: "Word export" },
  { pkg: "express", feature: "Server" },
  { pkg: "", feature: "" },
  { pkg: "חבילה", feature: "תכונה", featureHe: "תכונה בעברית" },
  { pkg: "sharp", feature: "Pictures", featureHe: "" },
  { pkg: "@lydell/node-pty", feature: "Terminal", featureHe: "מסוף" },
];

/** A made-up loaded addon: which names are functions, which are other things, and what `syncApiVersion` does. */
interface LoadIn { kind: "throws" | "null" | "text" | "object"; functions?: string[]; others?: string[]; version?: number | "throws" | "text" }

const ALL = ["syncApiVersion", "subscribe", "unsubscribe", "applyDelta", "threadState", "subscriptionCount", "threadCount", "syncReset"];

function fakeLoaded(spec: LoadIn): unknown {
  if (spec.kind === "throws") throw new Error("bad file");
  if (spec.kind === "null") return null;
  if (spec.kind === "text") return "addon";
  const o: Record<string, unknown> = {};
  for (const n of spec.others ?? []) o[n] = 5;
  for (const n of spec.functions ?? []) o[n] = () => 0;
  if (spec.functions?.includes("syncApiVersion")) {
    o.syncApiVersion = () => {
      if (spec.version === "throws") throw new Error("boom");
      return spec.version;
    };
  }
  return o;
}

const LOADS: Array<{ file: string | null; load: LoadIn }> = [
  { file: "/x/addon.node", load: { kind: "object", functions: ALL, version: 1 } },
  { file: null, load: { kind: "object", functions: ALL, version: 1 } },
  { file: "", load: { kind: "object", functions: ALL, version: 1 } },
  { file: "/x/addon.node", load: { kind: "throws" } },
  { file: "/x/addon.node", load: { kind: "null" } },
  { file: "/x/addon.node", load: { kind: "text" } },
  { file: "/x/addon.node", load: { kind: "object", functions: ALL.filter((n) => n !== "threadState"), version: 1 } },
  { file: "/x/addon.node", load: { kind: "object", functions: ALL.filter((n) => n !== "threadState"), others: ["threadState"], version: 1 } },
  { file: "/x/addon.node", load: { kind: "object", functions: ALL, version: SYNC_FFI_VERSION + 1 } },
  { file: "/x/addon.node", load: { kind: "object", functions: ALL, version: "throws" } },
  { file: "/x/addon.node", load: { kind: "object", functions: ALL, version: "text" } },
  { file: "/x/תוסף.node", load: { kind: "object", functions: ALL, version: 1 } },
  { file: "/x/addon.node", load: { kind: "object", functions: [] } },
];

function loadOf(c: { file: string | null; load: LoadIn }): [string | undefined, (f: string) => unknown] {
  return [c.file === null ? undefined : c.file, () => fakeLoaded(c.load)];
}

/** A binding that behaves like the native one (the same as in native-sync.test.ts). */
function fakeBinding(): { binding: SyncBinding; callbacks: Map<number, (error: Error | null, update: SyncUpdate) => void>; deltas: Buffer[] } {
  const deltas: Buffer[] = [];
  const callbacks = new Map<number, (error: Error | null, update: SyncUpdate) => void>();
  let next = 1;
  const binding: SyncBinding = {
    syncApiVersion: () => SYNC_FFI_VERSION,
    subscribe: (_t, callback) => {
      const id = next;
      next += 1;
      callbacks.set(id, callback);
      return id;
    },
    unsubscribe: (id) => callbacks.delete(id),
    applyDelta: (threadId, hlc, delta) => {
      deltas.push(delta);
      return { threadId, seq: 1, hlc, messages: ["from-native"] };
    },
    threadState: () => null,
    subscriptionCount: () => callbacks.size,
    threadCount: () => 0,
    syncReset: () => {
      const released = callbacks.size;
      callbacks.clear();
      return released;
    },
  };
  return { binding, callbacks, deltas };
}

/** One step of an adapter scenario. */
type Op = ["subscribe", string] | ["callback", number, boolean, number, string] | ["applyDelta", string, string, string | number[]] | ["unsubscribe", number] | ["threadState", string] | ["subscriptionCount"] | ["threadCount"] | ["reset"];

const SCENARIOS: Op[][] = [
  [["subscribe", "t1"], ["callback", 1, false, 1, "t1"], ["callback", 1, true, 2, "t1"], ["callback", 1, false, 3, "t1"]],
  [["applyDelta", "t1", "H:3", "a:hello"], ["applyDelta", "t1", "H:4", [97]], ["applyDelta", "t1", "H:5", "a:שלום"], ["applyDelta", "", "", ""], ["applyDelta", "t1", "H:6", []]],
  [["subscribe", "t1"], ["subscribe", ""], ["subscriptionCount"], ["unsubscribe", 1], ["unsubscribe", 1], ["unsubscribe", 9], ["subscriptionCount"], ["reset"], ["threadState", "t1"], ["threadCount"]],
  [["subscribe", "שרשור"], ["callback", 1, false, 7, "שרשור"], ["reset"], ["subscriptionCount"]],
  [],
];

function runScenario(ops: Op[]): unknown[] {
  const { binding, callbacks, deltas } = fakeBinding();
  const adapter = syncAdapter(binding);
  const seen: Array<{ threadId: string; seq: number }> = [];
  const log: unknown[] = [adapter.mode];
  for (const op of ops) {
    switch (op[0]) {
      case "subscribe":
        log.push({ subscribe: adapter.subscribe(op[1], (u) => seen.push({ threadId: u.threadId, seq: u.seq })) });
        break;
      case "callback": {
        const before = seen.length;
        callbacks.get(op[1])?.(op[2] ? new Error("native failed") : null, { threadId: op[4], seq: op[3], hlc: `H:${op[3]}`, messages: ["a"] });
        log.push({ callback: seen.slice(before) });
        break;
      }
      case "applyDelta": {
        const update = adapter.applyDelta(op[1], op[2], typeof op[3] === "string" ? op[3] : new Uint8Array(op[3]));
        log.push({ applied: update, bytes: [...deltas[deltas.length - 1]!] });
        break;
      }
      case "unsubscribe":
        log.push({ unsubscribe: adapter.unsubscribe(op[1]) });
        break;
      case "threadState":
        log.push({ threadState: adapter.threadState(op[1]) });
        break;
      case "subscriptionCount":
        log.push({ subscriptionCount: adapter.subscriptionCount() });
        break;
      case "threadCount":
        log.push({ threadCount: adapter.threadCount() });
        break;
      case "reset":
        log.push({ reset: adapter.reset() });
        break;
    }
  }
  return log;
}

async function buildCases(): Promise<Case[]> {
  const cases: Case[] = [];
  for (const pkg of ["docx", "express", "", "sharp", "@lydell/node-pty", "DOCX", "ייצוא Word", "ts-fsrs", "tesseract.js", "@agentclientprotocol/sdk", "mammoth", "fflate"]) {
    cases.push({ fn: "depIdOf", in: pkg, out: { id: depIdOf(pkg) } });
  }
  cases.push({ fn: "depIdOf", in: 5, out: { id: depIdOf(5 as never) } });
  cases.push({ fn: "depIdOf", in: null, out: { id: depIdOf(null as never) } });
  cases.push({ fn: "OPTIONAL_DEPS", out: OPTIONAL_DEPS });
  cases.push({ fn: "OPTIONAL_LOCK", out: OPTIONAL_LOCK });
  cases.push({ fn: "LEAN_EXCLUDES", out: LEAN_EXCLUDES });
  cases.push({ fn: "SYNC_FFI_VERSION", out: SYNC_FFI_VERSION });
  for (const e of ERRS) cases.push({ fn: "MissingDependencyError", in: e, out: errFields(new MissingDependencyError(e.pkg, e.feature, e.featureHe)) });
  // A package that is not there: the calm error, with a wrong-package name in both languages.
  for (const e of [{ pkg: "kesher-no-such-package", feature: "Test feature", featureHe: "תכונת בדיקה" }, { pkg: "kesher-no-such-package", feature: "Test feature" }, { pkg: "חבילה-שלא-קיימת", feature: "מבחן" }]) {
    let thrown: unknown;
    try {
      lazyRequire(e.pkg, e.feature, e.featureHe)();
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown instanceof MissingDependencyError);
    cases.push({ fn: "lazyRequire", in: e, out: errFields(thrown) });
    let rejected: unknown;
    try {
      await lazyImport(e.pkg, e.feature, e.featureHe);
    } catch (err) {
      rejected = err;
    }
    assert.ok(rejected instanceof MissingDependencyError);
    cases.push({ fn: "lazyImport", in: e, out: errFields(rejected) });
  }
  for (const c of LOADS) {
    const [file, load] = loadOf(c);
    cases.push({ fn: "loadSyncBinding", in: c, out: { binding: loadSyncBinding(file, load) !== undefined } });
    cases.push({ fn: "loadSync", in: c, out: { mode: loadSync(file, load).mode } });
  }
  for (const ops of SCENARIOS) cases.push({ fn: "syncAdapter", in: ops, out: runScenario(ops) });
  return cases;
}

test("the lazy_deps cases equal the golden fixture", async () => {
  const cases = await buildCases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("lazy_deps", cases);
  const golden = readGolden("lazy_deps") as unknown[];
  assert.equal(golden.length, cases.length);
  for (let i = 0; i < cases.length; i++) assert.equal(JSON.stringify(golden[i]), JSON.stringify(cases[i]), `case ${i} (${cases[i]!.fn})`);
});
