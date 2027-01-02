import assert from "node:assert/strict";
import test from "node:test";
import { wakeLeadForKesherd } from "./kesherd-lead.js";
import { LeadSession } from "./lead-session.js";

const handed = (yes: boolean) => ({ handed: () => yes });

test("a lead starts for kesherd only while the session is kesherd's, with a plain prompt, and once while one works", async () => {
  const ran: string[] = [];
  let now = 1_000_000;
  const lead = new LeadSession({ now: () => now, wake: async (p) => void ran.push(p) });
  const prompt = "You are KesherAI's lead (Claude Code). Made-up prompt, cut off at 2027-01-01T00:00:00.000Z.";
  await assert.rejects(wakeLeadForKesherd(lead, handed(false), prompt), /No lead session/);
  await assert.rejects(wakeLeadForKesherd(undefined, handed(true), prompt), /No lead session/);
  for (const bad of ["", "  ", "--made-up-flag", "x".repeat(8001)]) await assert.rejects(wakeLeadForKesherd(lead, handed(true), bad), /Not a lead's prompt/);
  await assert.rejects(wakeLeadForKesherd(lead, handed(true), `use ghp_${"a1B2c3D4".repeat(5)}`), /key or a token/);
  assert.deepEqual(ran, []);
  await wakeLeadForKesherd(lead, handed(true), prompt);
  await assert.rejects(wakeLeadForKesherd(lead, handed(true), prompt), /at work/);
  now += 21 * 60_000;
  await wakeLeadForKesherd(lead, handed(true), prompt);
  assert.deepEqual(ran, [prompt, prompt]);
});
