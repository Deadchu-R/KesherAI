import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { inboxFor } from "./inbox-test-kit.js";
import { restoredSaved } from "./inbox-saved.js";

/** The runner's private queue state. */
interface Priv {
  saved: Record<string, unknown>;
  load(): Promise<void>;
  save(): Promise<void>;
}

const NOW = Date.UTC(2026, 11, 24, 12);
const later = NOW + 3_600_000;
const day = { date: "2026-12-24", used: 2 };

/** A value for every field of the queue file (Saved in inbox-runner.ts) but the tasks. */
const everything = (): Record<string, unknown> => ({
  batch: { open: [], batchTokens: 5, batchSavedUsd: 1 },
  cleanup: { at: NOW, removed: 1, merged: 1, empty: 0, duplicate: 0, kept: 3 },
  geminiSent: { "a.md": "h1" },
  geminiSyncAt: NOW,
  relayLog: [],
  relayHealth: { at: NOW, ok: true },
  relayHours: { bands: Array.from({ length: 8 }, () => ({ ok: 1, failed: 0 })), decayedOn: "2026-12-24" },
  agQuota: { at: NOW, models: [{ name: "Claude Opus", left: 0.5, resetAt: later }] },
  agQuotaWhy: "no language server",
  today: day,
  quota: { until: later, estimated: false },
  geminiUntil: later,
  ghostcliBusy: { refusals: 2, at: NOW, until: later },
  stepRules: [{ key: "cmd:node script.js", tier: "always", at: NOW }],
  limits: { codex: { kind: "session", until: later, at: NOW, estimated: false } },
  searchUntil: later,
  lastFetch: NOW,
  lastError: "git fetch: offline",
  models: [{ id: "m1", name: "Claude Opus", available: true }],
  modelsAt: NOW,
  familyUntil: { opus: later },
  familySure: { opus: true },
  opencode: day,
  ghostcli: day,
  geminiCode: day,
  geminiChat: day,
  chatAgents: { A: { at: NOW, event: "leased", id: "c-1", until: later } },
  claude: day,
  codex: day,
  codexLog: [],
  free: { x: day },
  research: { seen: { "docs/research/r.md": "abc" }, backlog: [{ key: "r#T1", title: "t", body: "b", size: "S", who: "local", status: "new", source: "r.md" }], made: ["r#T2"], at: NOW },
  researchMade: ["r.md#t"],
  closedIds: ["c-20261224-01"],
  builtIds: ["c-20261224-02"],
  idSeq: { day: "20261224", n: 4 },
  loop: { standingDay: "2026-12-24", summaryDay: "2026-12-23", summaryAt: NOW, offer: ["c-20261224-03"] },
  autoDesign: { keys: { "2026-12-24|home": "d-1" }, fromTasks: ["c-1"], mainSha: "abc123", at: NOW },
});

async function folder(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "kesher-saved-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const open = async () => {
    const inbox = inboxFor(root, root, undefined, {}, () => NOW).inbox as unknown as Priv;
    await inbox.load();
    return inbox;
  };
  return { open, onDisk: async () => JSON.parse(await readFile(join(root, "inbox.json"), "utf8")) as Record<string, unknown> };
}

test("restart: every saved field is read back, and the next save keeps it", async (t) => {
  const { open, onDisk } = await folder(t);
  const first = await open();
  Object.assign(first.saved, everything());
  await first.save();
  const second = await open();
  assert.deepEqual(second.saved, { tasks: [], ...everything() });
  await second.save();
  assert.deepEqual(await onDisk(), { tasks: [], ...everything() });
});

test("restart: another writer's change is merged in without losing the fields read back", async (t) => {
  const { open, onDisk } = await folder(t);
  const first = await open();
  Object.assign(first.saved, everything());
  await first.save();
  const a = await open();
  const b = await open();
  b.saved.researchMade = ["r.md#t", "r.md#u"];
  await b.save();
  a.saved.lastFetch = NOW + 1;
  await a.save();
  assert.deepEqual(await onDisk(), { tasks: [], ...everything(), researchMade: ["r.md#t", "r.md#u"], lastFetch: NOW + 1 });
});

test("restart: damaged parts and ended limits are left out, without an error", () => {
  const bad = { cleanup: { at: "x" }, geminiSent: [1], agQuota: { at: NOW }, limits: { codex: { kind: "session", until: NOW - 1 } }, models: "no", familyUntil: { opus: "x", other: later }, chatAgents: { A: { at: NOW, event: "?" } }, research: 3, loop: null, autoDesign: [] };
  assert.deepEqual(restoredSaved(bad, NOW), {});
  assert.deepEqual(restoredSaved(null, NOW), {});
});
