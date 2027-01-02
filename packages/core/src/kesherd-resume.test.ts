import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { answerArea, resumeDesk } from "./kesherd-resume.js";
import type { WorkSwitch } from "./kesherd-work.js";
import { LeadSession } from "./lead-session.js";
import { ResumeBoard, type ResumeItem } from "./resume-board.js";
import { rmRetry } from "./test-util.js";

const item: ResumeItem = { id: "self-work:run", source: "self-work", kind: "self-work", title: "made-up goal", at: "2027-01-01T00:00:00.000Z", auto: false, ref: "run" };

async function board(t: { after: (fn: () => Promise<void>) => void }) {
  const dir = await mkdtemp(join(tmpdir(), "kesher-resume-"));
  t.after(() => rmRetry(dir));
  const own = new ResumeBoard(join(dir, "resume.json"));
  const did: string[] = [];
  own.add("self-work", { snapshot: () => [item], alive: () => false, continue: async (_, c) => void did.push(`continue ${c.local}`), drop: async () => void did.push("drop") });
  return { own, did, file: join(dir, "resume.json") };
}

/** A switch that did, or did not, hand the card over. */
function work(handed: boolean, answer: (path: string, body?: Record<string, unknown>) => unknown) {
  const asked: Array<Record<string, unknown> | string> = [];
  return {
    asked,
    s: {
      chosen: true,
      start: async (_: string, own: () => void) => void (handed || own()),
      handed: () => handed,
      request: async (path: string, send?: { body?: unknown }) => {
        asked.push((send?.body as Record<string, unknown>) ?? path);
        return answer(path, send?.body as Record<string, unknown>);
      },
      stop: () => undefined,
    } as unknown as WorkSwitch,
  };
}

test("kesherd's card is answered from the app's areas, and only for their own items", async (t) => {
  const { own, did } = await board(t);
  assert.deepEqual(await answerArea(own, { op: "snapshot", name: "self-work", reason: "update" }), [item]);
  assert.deepEqual(await answerArea(own, { op: "found", name: "self-work", saved: [item, { id: "broken" }] }), []);
  assert.equal(await answerArea(own, { op: "alive", name: "self-work", item }), false);
  await answerArea(own, { op: "continue", name: "self-work", item, local: "yes" });
  await answerArea(own, { op: "drop", name: "self-work", item });
  assert.deepEqual(did, ["continue false", "drop"]);
  await assert.rejects(answerArea(own, { op: "continue", name: "self-work", item: { ...item, source: "inbox" } }), /No such item/);
  await assert.rejects(answerArea(own, { op: "continue", name: "download", item }), /No such area/);
  assert.equal(await answerArea(own, { op: "alive", name: "download", item }), false);
});

test("a handed-over card is asked in kesherd and the app writes no record; else it is the app's own", async (t) => {
  const { own, file } = await board(t);
  const r = work(true, (path, body) => (body?.op === "save" ? { saved: 3 } : body?.op === "act" ? { found: false } : path === "/api/work/resume" ? { items: [] } : {}));
  const desk = resumeDesk(own, r.s);
  assert.equal(await desk.save("update"), 3);
  assert.equal(await desk.act("x", "drop", { local: false }), false);
  assert.deepEqual(await desk.list(), { items: [] });
  assert.deepEqual(r.asked[1], { op: "act", id: "x", action: "drop", local: false });
  await assert.rejects(readFile(file));
  // A close goes on when kesherd does not answer.
  const lost = resumeDesk(own, work(true, () => Promise.reject(new Error("made up"))).s);
  assert.equal(await lost.save("shutdown"), 0);
  const mine = work(false, () => assert.fail("not asked"));
  assert.equal(await resumeDesk(own, mine.s).save("restart"), 1);
  assert.match(await readFile(file, "utf8"), /made-up goal/);
});

test("the lead's note is kesherd's to write while it runs the lead session", async () => {
  const asked: unknown[] = [];
  let there = true;
  const lead = new LeadSession({ elsewhere: (reason, lastSeen) => (there ? Promise.resolve(asked.push([reason, lastSeen])) : undefined), now: () => 1000 });
  lead.seen();
  assert.equal(await lead.beforeRestart("update"), undefined);
  assert.equal(lead.pendingNote(), undefined);
  there = false;
  assert.equal((await lead.beforeRestart("update"))?.reason, "update");
  assert.deepEqual(asked, [["update", 1000]]);
});
