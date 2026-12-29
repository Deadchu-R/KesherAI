import assert from "node:assert/strict";
import test from "node:test";
import { workSwitch, type WorkSwitchOptions } from "./kesherd-work.js";

const chosen = { enabled: true, sessions: false, url: "http://127.0.0.1:9", owners: { agents: "kesherd" } };

/** A fake kesherd: the answer by path, `undefined` for a lost one. */
function fake(answers: Record<string, unknown>) {
  const asked: string[] = [];
  const get = (async (url: unknown) => {
    const path = new URL(String(url)).pathname;
    asked.push(path);
    if (!(path in answers)) return new Response("", { status: 503 });
    return new Response(JSON.stringify(answers[path]), { status: 200 });
  }) as typeof fetch;
  return { asked, get };
}

function run(kesherd: object, answers: Record<string, unknown>, extra: Partial<WorkSwitchOptions> = {}) {
  process.env.KESHERD_TOKEN = "made-up-token";
  const k = fake(answers);
  const s = workSwitch({ config: { kesherd } as WorkSwitchOptions["config"], dataDir: "data", fetch: k.get, ...extra });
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
  const worker = run(chosen, {}, { worker: true });
  void worker.go();
  assert.equal(worker.started(), 1);
});

test("a kesherd that does not offer the loop leaves it with the app, with no hand-over", async () => {
  for (const answers of [{}, { "/api/work/owner": { loops: ["self-work-watchdog"] } }]) {
    const r = run(chosen, answers);
    await r.go();
    assert.equal(r.started(), 1);
    assert.deepEqual(r.asked, ["/api/work/owner"]);
  }
});

test("a loop kesherd takes is not started by the app, and the hand-over is renewed until stop", async () => {
  const offer = { loops: ["night-self-check"] };
  const r = run(chosen, { "/api/work/owner": offer, "/api/work/release": { taken: ["night-self-check"] } }, { renewMs: 5 });
  await r.go();
  await new Promise((done) => setTimeout(done, 60));
  r.s.stop();
  assert.equal(r.started(), 0);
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
