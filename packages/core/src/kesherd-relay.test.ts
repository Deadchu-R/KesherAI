/** GhostCLI's relay for the engine in kesherd: the check, the hour bands and the page's views. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { InboxState } from "@kesher/shared";
import { noteRelayHour, probeRelay, withRelayViews } from "./kesherd-relay.js";

const NOW = Date.UTC(2026, 11, 26, 10);
const coder = (answer: string) => ({ free: { ghostcli: { ready: () => true, models: async () => ["ghostcli/claude-opus-made-up"], probe: async () => answer } } }) as unknown as Parameters<typeof probeRelay>[2];

test("a check runs while the relay is not known to answer, and its reading, log line and hour are sent back", async () => {
  const out = await probeRelay({}, {}, coder("yes"), () => NOW);
  assert.equal(out.health?.ok, true);
  assert.equal(out.run?.status, "probe-ok");
  assert.equal(out.relayHours?.bands.reduce((n, b) => n + b.probesOk, 0), 1);
  assert.deepEqual(await probeRelay({ relayHealth: out.health! }, {}, coder("yes"), () => NOW), {});
});

test("an empty answer is no answer", async () => {
  const out = await probeRelay({}, {}, coder(""), () => NOW);
  assert.equal(out.health?.ok, false);
  assert.equal(out.run?.status, "probe-failed");
});

test("a run is counted in its hour", () => {
  const { relayHours } = noteRelayHour({ run: { at: NOW, id: "t-1", model: "ghostcli/x", status: "done", ms: 5 } }, NOW);
  assert.equal(relayHours?.bands.reduce((n, b) => n + b.ok, 0), 1);
});

test("the page gets the reports and hours, never the raw logs", () => {
  const log = [{ at: NOW, id: "t-1", model: "ghostcli/x", status: "done" as const, ms: 5 }];
  const state = withRelayViews({ settings: {}, relayLog: log, codexLog: log, codex: { installed: true, used: 1 }, ghostcli: { ready: true, used: 1 } } as unknown as InboxState, 0, NOW) as unknown as Record<string, unknown> & InboxState;
  assert.equal(state.relay?.byHour.length, 8);
  assert.ok(state.codex?.report);
  assert.equal(state.ghostcli?.hours?.allowed.length, 8);
  assert.ok(!("relayLog" in state) && !("codexLog" in state));
});
