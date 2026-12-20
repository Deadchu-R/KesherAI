import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { LlamaEngine, type LoadKind } from "./llamacpp.js";
import { DAY_FROM_HOUR, DAY_TO_HOUR, LOAD_KIND_CLASS, LoadRefusedError, isUserLoad, loadAllowed } from "./load-rules.js";
import { WatchdogModel } from "./watchdog-model.js";

/** Every LoadKind, listed here as a typed record so a new kind fails to compile until it is added (and classified). */
const ALL_KINDS: Record<LoadKind, true> = { chosen: true, chat: true, request: true, startup: true, settings: true, update: true, calibration: true, setup: true, benchmark: true, helper: true };
const at = (h: number, m = 0) => new Date(2026, 11, 15, h, m);
const ctx = (o: { noDayLoads?: boolean; gameRunning?: boolean } = {}) => ({ noDayLoads: true, gameRunning: false, ...o });

afterEach(() => {
  LlamaEngine.loadContext = undefined;
  LlamaEngine.clock = () => new Date();
  LlamaEngine.lastRefusal = undefined;
});

test("load rules: every kind is classified", () => {
  assert.deepEqual(Object.keys(LOAD_KIND_CLASS).sort(), Object.keys(ALL_KINDS).sort());
  for (const c of Object.values(LOAD_KIND_CLASS)) assert.ok(c === "user" || c === "automatic");
});

test("load rules: by day an automatic load is refused, a user one is not", () => {
  for (const kind of Object.keys(ALL_KINDS) as LoadKind[]) {
    const v = loadAllowed({ kind }, at(12), ctx());
    assert.equal(v.ok, LOAD_KIND_CLASS[kind] === "user", kind);
    if (!v.ok) assert.equal(v.why, "day");
  }
  assert.equal(loadAllowed({ kind: "request", by: "a button", byUser: true }, at(12), ctx()).ok, true);
  assert.equal(isUserLoad({ kind: "startup" }), false);
});

test("load rules: the day window is 08:00 to 23:00", () => {
  assert.equal(loadAllowed({ kind: "request" }, at(DAY_FROM_HOUR - 1, 59), ctx()).ok, true);
  assert.equal(loadAllowed({ kind: "request" }, at(DAY_FROM_HOUR), ctx()).ok, false);
  assert.equal(loadAllowed({ kind: "request" }, at(DAY_TO_HOUR - 1, 59), ctx()).ok, false);
  assert.equal(loadAllowed({ kind: "request" }, at(DAY_TO_HOUR), ctx()).ok, true);
  assert.equal(loadAllowed({ kind: "startup" }, at(3), ctx()).ok, true);
});

test("load rules: the setting turns the day rule off", () => {
  assert.equal(loadAllowed({ kind: "request" }, at(12), ctx({ noDayLoads: false })).ok, true);
});

test("load rules: a game refuses every automatic load, day or night, and no user one", () => {
  assert.deepEqual(loadAllowed({ kind: "request" }, at(2), ctx({ gameRunning: true })), { ok: false, why: "game" });
  assert.deepEqual(loadAllowed({ kind: "request" }, at(12), ctx({ gameRunning: true, noDayLoads: false })), { ok: false, why: "game" });
  assert.equal(loadAllowed({ kind: "chosen" }, at(2), ctx({ gameRunning: true })).ok, true);
});

const engine = () => new LlamaEngine({ dir: join(tmpdir(), "kesher-load-rules"), port: 1, args: [], label: "test" });

test("LlamaEngine.load refuses an automatic load by day with a fake clock and remembers it", async () => {
  LlamaEngine.loadContext = () => ctx();
  LlamaEngine.clock = () => at(10);
  const e = engine();
  await assert.rejects(() => e.load(join("models", "m.gguf"), { kind: "request", by: "search by meaning" }), (err: unknown) => err instanceof LoadRefusedError && err.why === "day" && /model load refused: m\.gguf, reason request: by day/.test(err.message));
  assert.match(e.status().lastRefusal?.text ?? "", /by day/);
});

test("LlamaEngine.load: a user load passes the rule (and fails later, for lack of an engine, not by the rule)", async () => {
  LlamaEngine.loadContext = () => ctx();
  LlamaEngine.clock = () => at(10);
  await assert.rejects(() => engine().load(join("models", "m.gguf"), { kind: "chosen" }), (err: unknown) => !(err instanceof LoadRefusedError));
});

test("callers degrade: the watchdog model skips a refused load instead of failing", async () => {
  LlamaEngine.loadContext = () => ctx();
  LlamaEngine.clock = () => at(10);
  const lines: string[] = [];
  const m = new WatchdogModel({
    modelPath: async () => "w.gguf",
    make: () => {
      const e = engine();
      return { load: (f: string) => e.load(f, { kind: "request", by: "the run watchdog" }), stop: async () => undefined, ask: async () => "x" };
    },
    log: (l) => lines.push(l),
  });
  assert.equal(await m.ask("s", "p", new AbortController().signal), undefined);
  assert.ok(lines.some((l) => /model load refused/.test(l)));
});
