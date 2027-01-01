import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { autonomyDesk, type AutonomyDesk } from "./kesherd-autonomy.js";
import { morningDesk } from "./kesherd-morning.js";
import { routinesDesk } from "./kesherd-routines.js";
import { ASK_TRIES, workSwitch, type WorkSwitchOptions } from "./kesherd-work.js";
import { NightSelfCheck, type NightSelfCheckDeps } from "./night-self-check.js";

const chosen = { enabled: true, sessions: false, url: "http://127.0.0.1:9", owners: { agents: "kesherd" } };
const inKesherd = { engine: "kesherd" as const };

/** A fake kesherd: the answer by path, `undefined` for a lost one. */
function fake(answers: Record<string, unknown>) {
  const asked: string[] = [];
  const get = (async (url: unknown, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    asked.push(path);
    // As kesherd: the hand-over's two paths are the app's on this computer only.
    if (path.startsWith("/api/work/") && new Headers(init?.headers).get("x-kesher-by") !== "pc") return new Response("{}", { status: 403 });
    if (!(path in answers)) return new Response("", { status: 503 });
    return new Response(JSON.stringify(answers[path]), { status: 200 });
  }) as typeof fetch;
  return { asked, get };
}

function run(kesherd: object, answers: Record<string, unknown>, extra: Partial<WorkSwitchOptions> = {}, taskInbox: object = inKesherd) {
  process.env.KESHERD_TOKEN = "made-up-token";
  const k = fake(answers);
  const s = workSwitch({ config: { kesherd, taskInbox } as WorkSwitchOptions["config"], dataDir: "data", fetch: k.get, askWaitMs: 1, ...extra });
  let started = 0;
  return { ...k, s, started: () => started, go: () => s.start("night-self-check", () => void started++) };
}

test("with the settings as they are the app starts its loop at once and asks nothing", () => {
  for (const kesherd of [{ enabled: false, owners: { agents: "kesherd" } }, { enabled: true }, { ...chosen, owners: { agents: "app" } }]) {
    const r = run(kesherd, {});
    void r.go();
    assert.equal(r.started(), 1);
    assert.deepEqual(r.asked, []);
  }
  // The task inbox runs in the app: so do its loops.
  const tasksHere = run(chosen, {}, {}, { engine: "app" });
  void tasksHere.go();
  assert.deepEqual([tasksHere.started(), tasksHere.asked], [1, []]);
  const worker = run(chosen, {}, { worker: true });
  void worker.go();
  assert.equal(worker.started(), 1);
});

test("a kesherd that does not offer the loop leaves it with the app, with no hand-over", async (t) => {
  // The switch's wait between two tries keeps no process alive, and here nothing else does.
  const alive = setInterval(() => undefined, 1000);
  t.after(() => clearInterval(alive));
  for (const answers of [{}, { "/api/work/owner": { loops: ["self-work-watchdog"] } }]) {
    const r = run(chosen, answers);
    await r.go();
    assert.equal(r.started(), 1);
    assert.equal(r.s.handed("night-self-check"), false);
    // A kesherd that does not answer is asked a few times; one that answers, once. Nothing is handed over.
    assert.deepEqual(r.asked, Array(Object.keys(answers).length ? 1 : ASK_TRIES).fill("/api/work/owner"));
  }
});

test("an offer of nothing yet is asked again, so a loop is handed over once kesherd has heard from the app", async (t) => {
  const alive = setInterval(() => undefined, 1000);
  t.after(() => clearInterval(alive));
  const answers: Record<string, unknown> = { "/api/work/owner": { loops: [] }, "/api/work/release": { taken: ["night-self-check"] } };
  const r = run(chosen, answers, { askWaitMs: 5 });
  setTimeout(() => (answers["/api/work/owner"] = { loops: ["night-self-check"] }), 12);
  await r.go();
  r.s.stop();
  assert.deepEqual([r.started(), r.s.handed("night-self-check")], [0, true]);
});

test("a loop kesherd takes is not started by the app, and the hand-over is renewed until stop", async () => {
  const offer = { loops: ["night-self-check"] };
  const r = run(chosen, { "/api/work/owner": offer, "/api/work/release": { taken: ["night-self-check"] } }, { renewMs: 5 });
  await r.go();
  await new Promise((done) => setTimeout(done, 60));
  r.s.stop();
  assert.equal(r.started(), 0);
  assert.equal(r.s.handed("night-self-check"), true);
  assert.ok(r.asked.filter((p) => p === "/api/work/release").length > 1);
});

test("a refused hand-over stays with the app; a lost answer starts nothing", async () => {
  const offer = { loops: ["night-self-check"] };
  const refused = run(chosen, { "/api/work/owner": offer, "/api/work/release": { taken: [] } });
  await refused.go();
  assert.equal(refused.started(), 1);
  const lost = run(chosen, { "/api/work/owner": offer });
  await lost.go();
  lost.s.stop();
  assert.equal(lost.started(), 0);
});

test("the night report reads the file again while kesherd runs the check, and only then", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-night-"));
  const file = join(dir, "night-self-check.json");
  let elsewhere = false;
  const night = new NightSelfCheck({ file, elsewhere: () => elsewhere, tasks: async () => [] } as unknown as NightSelfCheckDeps);
  const put = (text: string) => writeFile(file, JSON.stringify({ actions: [{ at: Date.now(), kind: "moved", text }], reran: [] }));
  await put("first");
  assert.match(await night.report(), /first/);
  await put("second");
  assert.doesNotMatch(await night.report(), /second/);
  elsewhere = true;
  assert.match(await night.report(), /second/);
  await rm(dir, { recursive: true, force: true });
});

/** A loop that only counts what it was asked. */
function loop(calls: string[]): AutonomyDesk {
  const note = <T>(name: string, v: T) => async () => (calls.push(name), v);
  return { view: note("view", { prs: [] } as never), act: note("act", {} as never), closeStale: note("stale", { closed: 0, failed: 0 }), planNow: note("plan", {} as never), stop: () => void calls.push("stop") };
}

test("the autonomy routes keep the app's own loop while nothing is handed to kesherd", () => {
  const calls: string[] = [];
  const own = loop(calls);
  const r = run({ enabled: true }, {});
  assert.equal(autonomyDesk(own, r.s, () => calls.push("start"), () => undefined), own);
  assert.deepEqual(calls, ["start"]);
});

test("a handed-over autonomy loop is asked in kesherd, and never here even when kesherd is lost", async () => {
  const offer = { loops: ["autonomy"] };
  const answers: Record<string, unknown> = { "/api/work/owner": offer, "/api/work/release": { taken: ["autonomy"] }, "/api/autonomy": { prs: [1], settings: { release: "off", prs: true } } };
  const r = run(chosen, answers);
  const calls: string[] = [];
  const desk = autonomyDesk(loop(calls), r.s, () => calls.push("start"), () => ({ release: "dry-run" }) as never);
  assert.deepEqual(await desk.view(), { prs: [1], settings: { release: "dry-run" } });
  await assert.rejects(desk.act(7, "merge"), { code: 503 });
  assert.ok(r.asked.includes("/api/autonomy/prs/7/merge"));
  r.s.stop();
  assert.deepEqual(calls, []);
});

test("handed-over routines are asked in kesherd: the app's keeper is not started or written", async () => {
  const calls: string[] = [];
  const note = (name: string) => async () => (calls.push(name), [] as never);
  const own = { start: note("start"), list: note("list"), save: note("save"), remove: note("remove"), runNow: note("run"), onDownload: () => void calls.push("download"), close: () => undefined };
  const off = run({ enabled: true }, {});
  assert.equal(routinesDesk(own, off.s), own);
  assert.deepEqual(calls.splice(0), ["start"]);

  const r = run(chosen, { "/api/work/owner": { loops: ["routines"] }, "/api/work/release": { taken: ["routines"] }, "/api/routines": [{ id: "a" }], "/api/routines/download": { ok: true } });
  const desk = routinesDesk(own, r.s);
  assert.deepEqual(await desk.list(), [{ id: "a" }]);
  desk.onDownload("made-up file");
  await assert.rejects(desk.remove("a"), { code: 503 });
  // "Run now" is not waited for, so its failure reaches nobody.
  await desk.runNow("a");
  await new Promise((done) => setTimeout(done, 30));
  r.s.stop();
  assert.ok(r.asked.includes("/api/routines/download"));
  assert.deepEqual(calls, []);
});

test("a handed-over morning pass is asked in kesherd: the app's own is not started, read or answered", async () => {
  const calls: string[] = [];
  const own = { list: () => (calls.push("list"), []), memorySize: () => 0, decide: async () => (calls.push("decide"), true), run: async () => (calls.push("run"), []), watch: () => () => undefined, start: () => void calls.push("start"), stop: () => undefined };
  const off = morningDesk(own, run({ enabled: true }, {}).s);
  assert.deepEqual(await off.view(), { proposals: [], remembered: 0 });
  assert.deepEqual(calls.splice(0), ["start", "list"]);

  const r = run(chosen, { "/api/work/owner": { loops: ["lead-morning"] }, "/api/work/release": { taken: ["lead-morning"] }, "/api/lead-chat/morning": { proposals: [], remembered: 2 }, "/api/lead-chat/morning/decide": { ok: true } });
  const desk = morningDesk(own, r.s);
  assert.deepEqual(await desk.view(), { proposals: [], remembered: 2 });
  assert.equal(await desk.decide("p1", "later"), true);
  await assert.rejects(desk.run(), { code: 503 });
  r.s.stop();
  assert.deepEqual(calls, []);
});
