import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { LEAD_SESSION } from "@kesher/shared";
import { LEAD_DRAIN_TEXT, LeadSession } from "./lead-session.js";

const MIN = 60_000;

test("lead session: holds while active, not when stale, capped after two hours of waiting", () => {
  let now = 10_000 * MIN;
  const lead = new LeadSession({ now: () => now });
  assert.equal(lead.hold(), "none");
  lead.seen();
  now += 5 * MIN;
  assert.equal(lead.hold(now - 10 * MIN), "active");
  assert.equal(lead.hold(now - LEAD_SESSION.capMs), "capped");
  now += LEAD_SESSION.activeMs;
  assert.equal(lead.hold(), "none");
});

test("lead session: the note written before an update survives the restart and the lead is started again", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lead-session-"));
  try {
    const file = join(dir, "lead-session.json");
    let now = 10_000 * MIN;
    const before = new LeadSession({ file, now: () => now });
    before.seen();
    // A quiet PC writes nothing; an active lead is written down ("Stop everything and update now" passes here too).
    assert.ok(await before.beforeRestart("update", "0.6.640"));
    assert.equal(JSON.parse(await readFile(file, "utf8")).reason, "update");

    now += 2 * MIN;
    const posts: string[] = [];
    const wakes: string[] = [];
    const after = await new LeadSession({ file, now: () => now, post: (t) => posts.push(t), wake: async (p) => void wakes.push(p) }).load();
    assert.equal(await after.tick(), "wait");
    now += LEAD_SESSION.graceMs;
    assert.equal(await after.tick(), "resume");
    assert.equal(wakes.length, 1);
    assert.match(wakes[0]!, /update \(0\.6\.640\) installed/);
    assert.match(posts[0]!, /started a new lead session/);
    assert.equal(after.pendingNote(), undefined);
    await assert.rejects(readFile(file, "utf8"));
    // Done once: the next look does nothing.
    assert.equal(await after.tick(), "none");
    assert.equal(wakes.length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("lead session: a lead that comes back by itself is told, not started twice", async () => {
  let now = 10_000 * MIN;
  const before = new LeadSession({ now: () => now });
  before.seen();
  const note = await before.beforeRestart("update");
  assert.ok(note);
  // A memory-only session: hand the note over the way the file would.
  const posts: string[] = [];
  let woke = 0;
  const after = new LeadSession({ now: () => now, post: (t) => posts.push(t), wake: async () => void woke++ });
  (after as unknown as { note: typeof note }).note = note;
  now += 3 * MIN;
  after.seen();
  assert.equal(await after.tick(), "alive");
  assert.equal(woke, 0);
  assert.match(posts[0]!, /carry on with your plan/);
});

test("lead session: no note when the lead was quiet, and the drain notice goes once per wait", async () => {
  let now = 10_000 * MIN;
  let draining = false;
  const posts: string[] = [];
  const lead = new LeadSession({ now: () => now, post: (t) => posts.push(t), draining: () => draining });
  assert.equal(await lead.beforeRestart("update"), undefined);
  lead.seen();
  draining = true;
  await lead.tick();
  await lead.tick();
  assert.deepEqual(posts, [LEAD_DRAIN_TEXT]);
  draining = false;
  await lead.tick();
  draining = true;
  now += MIN;
  await lead.tick();
  assert.equal(posts.length, 2);
});

test("lead session: the repeating look starts once and stops on close", () => {
  const lead = new LeadSession({ now: () => 0 });
  assert.equal(lead.looking(), false);
  lead.start(60_000);
  lead.start(60_000);
  assert.equal(lead.looking(), true);
  lead.stop();
  assert.equal(lead.looking(), false);
  lead.stop();
});
