/**
 * Model-based test for "install when free" waiting on the lead session (cat 15, tear trial): random runs of looks
 * while chats, self-work, downloads and the lead session (Claude Code through KesherAI's MCP server) come and go, the
 * version becomes ready and installs fail now and then. Each look is checked against a plain model of the wait:
 * install only when nothing (the lead included) is busy, drain while waiting, give up for the day after 6 hours, wait
 * an hour after a failed install. Replay one run: `MODEL_SEED=7`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { GIVE_UP_MS, InstallWhenFree, RETRY_AFTER_FAIL_MS, nextDay, type FreeState } from "./install-when-free.js";
import { UpdateDrain } from "./update-drain.js";
import { int, rng, seeds, type Rand } from "./model-check.js";

/** Lets the look that `set(true)` starts by itself finish. */
const settle = () => new Promise((r) => setImmediate(r));

/** What is busy: often nothing, the lead session on and off in streaks. */
function randomState(r: Rand, lead: boolean): FreeState {
  const quiet = r() < 0.5;
  return {
    chats: quiet ? 0 : int(r, 0, 1),
    selfWork: !quiet && r() < 0.2,
    downloads: quiet ? 0 : int(r, 0, 1),
    updating: false,
    lead,
  };
}

const keys = (s: FreeState) => [...(s.chats ? ["chat"] : []), ...(s.selfWork ? ["self-work"] : []), ...(s.downloads ? ["download"] : []), ...(s.lead ? ["lead"] : [])];

test("model: install when free waits for the lead session, drains, gives up and retries like the model", async () => {
  /** Which of the model's answers the runs reached (so a run that never waits cannot pass by itself). */
  const seen = new Set<string>();
  const all = seeds(40);
  for (const seed of all) {
    const r = rng(seed);
    let now = Date.UTC(2026, 11, 15, 20, 0);
    let state: FreeState = { chats: 0, selfWork: false, downloads: 0, updating: false };
    let available = false;
    let fail = false;
    let applied = 0;
    const drain = new UpdateDrain(() => now);
    const w = new InstallWhenFree({ state: async () => state, available: async () => available, apply: async () => (fail ? Promise.reject(new Error("no room")) : void applied++), drain, everyMs: 3_600_000 * 24, now: () => now });
    // The model.
    let installed = 0;
    let since: number | undefined;
    let gaveUpUntil: number | undefined;
    let lead = false;
    w.set(true);
    await settle();
    for (let step = 0; step < 200 && w.on; step++) {
      const at = `seed ${seed} step ${step}`;
      now += int(r, 1, 60) * 60_000;
      if (!available && r() < 0.15) available = true;
      if (r() < 0.25) lead = !lead;
      state = randomState(r, lead);
      fail = r() < 0.15;
      const busy = keys(state);
      const started = await w.tick();
      const paused = gaveUpUntil !== undefined && now < gaveUpUntil;
      let want: "paused" | "idle" | "install" | "fail" | "wait" | "give-up";
      if (paused) want = "paused";
      else if (!available) want = "idle";
      else if (busy.length === 0) want = fail ? "fail" : "install";
      else if (now - (since ?? now) < GIVE_UP_MS) want = "wait";
      else want = "give-up";
      if (want !== "paused") gaveUpUntil = undefined;
      if (want === "wait") since ??= now;
      else since = undefined;
      if (want === "give-up") gaveUpUntil = nextDay(now);
      if (want === "fail") gaveUpUntil = now + RETRY_AFTER_FAIL_MS;
      if (want === "install") installed++;
      seen.add(want);
      assert.equal(started, want === "install", `${at}: started (want ${want}, busy ${busy.join(",")})`);
      assert.equal(applied, installed, `${at}: installs`);
      if (state.lead) assert.notEqual(want === "install" && started, true, `${at}: installed while the lead session works`);
      const s = w.status();
      assert.equal(s.waitingSince, since, `${at}: waiting since (want ${want})`);
      assert.equal(s.gaveUpUntil, gaveUpUntil !== undefined && now < gaveUpUntil ? gaveUpUntil : undefined, `${at}: gave up until (want ${want})`);
      assert.deepEqual(s.blockedBy, available && !paused ? busy : [], `${at}: blocked by`);
      assert.equal(drain.pending, want === "wait" || want === "install", `${at}: drain (want ${want})`);
      assert.equal(w.on, want !== "install", `${at}: still waiting (want ${want})`);
      if (want === "fail") await settle();
    }
    w.stop();
  }
  if (all.length > 1) assert.deepEqual([...seen].sort(), ["fail", "give-up", "idle", "install", "paused", "wait"]);
});

test("finding: a version taken back is still waited for (and installed at a free moment) for 5 real minutes", { todo: "install-when-free.ts tick() times the re-check with Date.now(), not deps.now" }, async () => {
  let now = 0;
  let available = true;
  let applied = 0;
  const w = new InstallWhenFree({ state: async () => ({ chats: 1, selfWork: false, downloads: 0, updating: false }), available: async () => available, apply: async () => void applied++, everyMs: 3_600_000 * 24, checkEveryMs: 60_000, now: () => now });
  w.set(true);
  await settle();
  // A chat is busy, so it waits. The version is withdrawn; an hour passes on the waiter's clock (its check is every
  // minute), so the next look should ask again and stop waiting. It does not: the re-check runs on the real clock.
  available = false;
  now += 3_600_000;
  await w.tick();
  w.stop();
  assert.equal(applied, 0);
  assert.equal(w.status().waitingSince, undefined, "no version is ready, so nothing waits");
});
