import { test } from "node:test";
import assert from "node:assert/strict";
import { isSecurityFile, matchRelayModel, RELAY_PROVIDERS, relayHourBand, relayReport, safeForRelay, safeForTrainingProvider } from "./task-inbox.js";
import { summarizeHourBand } from "./dispatch-score.js";

/** A time in a day for the byHour tests: 2024-01-01 UTC at `hour` o'clock. */
const at = (hour: number) => Date.UTC(2024, 0, 1, hour, 30);

test("the relay report splits the day into 8 three-hour bands in the viewer's timezone", async () => {
  const { relayHourBand, relayReport } = await import("./task-inbox.js");
  // Israel is UTC+2 in winter (getTimezoneOffset() = -120), so 10:30 UTC is 12:30 local -> band 4 (12-15).
  assert.equal(relayHourBand(at(10), -120), 4);
  assert.equal(relayHourBand(at(10), 0), 3);
  assert.equal(relayHourBand(at(0), -120), 0); // 02:30 local
  assert.equal(relayHourBand(at(2), -120), 1); // 04:30 local
  assert.equal(relayHourBand(at(22), -120), 0); // 00:30 local: past midnight
  assert.equal(relayHourBand(at(20), -120), 7); // 22:30 local
  assert.equal(relayHourBand(at(1), -60), 0);

  const r = relayReport([
    { at: at(18), id: "a", model: "ghostcli/x", status: "done", ms: 60_000 },        // 20:30 local -> band 6
    { at: at(19), id: "b", model: "ghostcli/x", status: "failed", ms: 60_000 },      // 21:30 local -> band 7
    { at: at(17), id: "probe", model: "ghostcli/x", status: "probe-ok", ms: 1_000 }, // 19:30 local -> band 6
    { at: at(17), id: "probe", model: "ghostcli/x", status: "probe-failed", ms: 1_000 },
  ], -120);
  assert.equal(r.byHour.length, 8);
  assert.deepEqual(r.byHour[6], { band: 6, probes: 2, probesOk: 1, runs: 1, ok: 1 });
  assert.deepEqual(r.byHour[7], { band: 7, probes: 0, probesOk: 0, runs: 1, ok: 0 });
  assert.deepEqual(r.byHour[0], { band: 0, probes: 0, probesOk: 0, runs: 0, ok: 0 });
});

test("the relay report counts results and rate limits", async () => {
  const { relayReport } = await import("./task-inbox.js");
  const r = relayReport([
    { at: 1, id: "a", model: "ghostcli/claude-opus-5-5", status: "done", ms: 600_000 },
    { at: 2, id: "b", model: "ghostcli/claude-opus-5-5", status: "rate-limited", ms: 1_000 },
    { at: 3, id: "b", model: "ghostcli/claude-opus-5-5", status: "partial", ms: 1_200_000 },
  ]);
  assert.deepEqual({ runs: r.runs, done: r.done, partial: r.partial, failed: r.failed, rateLimited: r.rateLimited, last: r.lastRateLimitAt, avg: r.avgMinutes, since: r.since, first: r.recent[0]!.id }, { runs: 3, done: 1, partial: 1, failed: 0, rateLimited: 1, last: 2, avg: 15, since: 1, first: "b" });
});

test("heavy tasks without sensitive content may go to the relay", async () => {
  const { safeForRelay, relayProviderOf, inboxModelAllowed, RELAY_PROVIDERS } = await import("./task-inbox.js");
  assert.equal(safeForRelay({ risk: "medium", allowedPaths: ["apps/web/**"], title: "Scene list previews" }).ok, true);
  assert.equal(safeForRelay({ risk: "high", allowedPaths: ["apps/web/**"], title: "x" }).ok, false);
  assert.equal(safeForRelay({ risk: "low", allowedPaths: ["packages/core/src/auth/**"], title: "x" }).ok, false);
  assert.equal(safeForRelay({ risk: "low", allowedPaths: ["apps/**"], title: "Rotate the API token" }).ok, false);
  assert.equal(safeForRelay({ risk: "low", allowedPaths: [], title: "x" }).ok, false);
  assert.equal(relayProviderOf("ghostcli/claude-opus-5-5")?.id, "ghostcli");
  assert.equal(inboxModelAllowed("ghostcli/claude-opus-5-5"), false);
  assert.equal(inboxModelAllowed("ghostcli/claude-opus-5-5", false, true), true);
  assert.deepEqual(RELAY_PROVIDERS[0]!.pick(["ghostcli/claude-haiku-5-5", "ghostcli/claude-sonnet-5", "ghostcli/claude-opus-5-5", "nvidia-nim/x"]), ["ghostcli/claude-opus-5-5", "ghostcli/claude-sonnet-5"]);
});

test("r-20261220-64: ordinary feature words do not stop the relay; security words, private data and paths still do", () => {
  const ok = (title: string, extra: Record<string, unknown> = {}) => safeForRelay({ risk: "medium", allowedPaths: ["apps/web/**"], title, ...extra }).ok;
  // Ordinary app features that only sound like security.
  assert.equal(ok("Develop permission card system with one-time/always options"), true);
  assert.equal(ok("Login screen layout on the phone"), true);
  assert.equal(ok("Phone pairing page: bigger QR code"), true);
  assert.equal(ok("מסך הרשאות בטלפון"), true);
  // Genuinely sensitive: never to GhostCLI.
  assert.equal(ok("Store the user's password"), false);
  assert.equal(ok("Rotate the API token"), false);
  assert.equal(ok("Fix the XSS in the login screen"), false);
  assert.equal(ok("OAuth sign-in for the phone"), false);
  assert.equal(ok("Encrypt the backup"), false);
  assert.equal(ok("מסך הרשאות עם סיסמה"), false);
  assert.equal(ok("Permission card", { sensitivity: { level: "sensitive", reasons: ["word: permission", "private data"] } }), false);
  assert.equal(safeForRelay({ risk: "low", allowedPaths: ["apps/web/src/login/permission-gate.tsx"], title: "Permission card" }).ok, false);
  assert.equal(safeForRelay({ risk: "high", allowedPaths: ["apps/web/**"], title: "Login screen" }).ok, false);
  // A full reason list may have cut a security word off: it blocks.
  const full = ["word: login", "word: permission", "word: pairing", "word: installer", "word: sandbox", "word: permissions"];
  assert.equal(ok("x", { sensitivity: { level: "sensitive", reasons: full } }), false);
});

test("check messages are counted apart from tasks", async () => {
  const { relayReport } = await import("./task-inbox.js");
  const r = relayReport([
    { at: 1, id: "probe", model: "ghostcli/claude-opus-5-5", status: "probe-failed", ms: 90_000 },
    { at: 2, id: "probe", model: "ghostcli/claude-opus-5-5", status: "probe-ok", ms: 2_000 },
    { at: 3, id: "a", model: "ghostcli/claude-opus-5-5", status: "done", ms: 60_000 },
  ]);
  assert.deepEqual({ probes: r.probes, ok: r.probesOk, runs: r.runs, since: r.since, recent: r.recent.length }, { probes: 2, ok: 1, runs: 1, since: 3, recent: 1 });
});

test("a wildcard at the top of a path limit is no limit: the relay and training services refuse it", () => {
  for (const g of ["**", "**/*", "*/**", "./**", "/**", "**/*.ts", ""]) {
    assert.equal(safeForRelay({ risk: "low", allowedPaths: [g], title: "Tidy the list" }).ok, false, g);
    assert.equal(safeForTrainingProvider({ kind: "code", risk: "low", size: "S", allowedPaths: [g], title: "Tidy the list" }).ok, false, g);
  }
  assert.equal(safeForRelay({ risk: "low", allowedPaths: ["apps/ui/src/**"], title: "Tidy the list" }).ok, true);
});

test("security files are found on the real changed paths", () => {
  assert.equal(isSecurityFile("packages/core/src/pairing.ts"), true);
  assert.equal(isSecurityFile(".github/workflows/release.yml"), true);
  assert.equal(isSecurityFile("tools/design/scenarios/cpu-gate.json"), false, "a design board is never a security file");
  assert.equal(isSecurityFile("packages/core/src/heavy-gate.ts"), true);
  assert.equal(isSecurityFile("apps/web/src/pages/TaskInboxPage.tsx"), false);
});

test("the relay check runs only when not known to answer or after 3 failed runs in a row", async () => {
  const { relayNeedsProbe } = await import("./task-inbox.js");
  const run = (at: number, status: string) => ({ at, id: "t", model: "ghostcli/x", status, ms: 1 }) as never;
  assert.equal(relayNeedsProbe([], undefined), true);
  assert.equal(relayNeedsProbe([], { ok: false, at: 1 }), true);
  assert.equal(relayNeedsProbe([run(5, "done")], { ok: true, at: 1 }), false);
  assert.equal(relayNeedsProbe([run(5, "failed"), run(6, "failed")], { ok: true, at: 1 }), false);
  assert.equal(relayNeedsProbe([run(5, "failed"), run(6, "rate-limited"), run(7, "failed")], { ok: true, at: 1 }), true);
  assert.equal(relayNeedsProbe([run(5, "failed"), run(6, "failed"), run(7, "done")], { ok: true, at: 1 }), false);
  // Runs before the last good reading do not count.
  assert.equal(relayNeedsProbe([run(2, "failed"), run(3, "failed"), run(4, "failed")], { ok: true, at: 10 }), false);
});

test("touchesSecurity reads the text even without a path limit (a research task), English and Hebrew", async () => {
  const { touchesSecurity } = await import("./task-inbox.js");
  assert.equal(touchesSecurity({ title: "Research: how competitors handle login tokens", goal: "..." }), true);
  assert.equal(touchesSecurity({ title: "מחקר על אבטחת סיסמאות" }), true);
  assert.equal(touchesSecurity({ risk: "high", title: "x" }), true);
  assert.equal(touchesSecurity({ allowedPaths: ["packages/core/src/auth/**"], title: "x" }), true);
  assert.equal(touchesSecurity({ title: "Research: how competitors design a timeline editor", goal: "layout and gestures" }), false);
});

test("hour bands: Israel's offset (getTimezoneOffset() = -120) puts 23:30 UTC in the 00–03 band, and the reports agree", () => {
  const at = Date.UTC(2026, 10, 28, 23, 30); // 01:30 in Israel
  assert.equal(relayHourBand(at, -120), 0);
  const r = relayReport([{ at, id: "x", model: "ghostcli/m", status: "done", ms: 60_000 }], -120);
  assert.equal(r.byHour[0]!.ok, 1);
  assert.equal(summarizeHourBand([{ at, executor: "ghostcli", ok: true, status: "done", cls: "code", minutes: 1 } as never], -120, 0)[0]?.ok, 1);
});

test("GhostCLI's automatic order puts Fable before Opus and Sonnet", async () => {
  const { RELAY_PROVIDERS } = await import("./task-inbox.js");
  const r = RELAY_PROVIDERS.find((p) => p.id === "ghostcli")!;
  const got = r.pick(["ghostcli/claude-sonnet-5", "ghostcli/claude-opus-5-5", "ghostcli/claude-sonnet-5-5", "ghostcli/claude-fable-5-2", "ghostcli/z-ai/glm-5.3"]);
  assert.equal(got[0], "ghostcli/claude-fable-5-2");
  assert.equal(got[1], "ghostcli/claude-opus-5-5");
});

test("the relay goes by the task's stored intake mark, not a new scan of its text (Roee 11.12)", () => {
  const base = { risk: "low", allowedPaths: ["apps/web/**"], title: "Tidy the list" };
  assert.equal(safeForRelay({ ...base, sensitivity: { level: "sensitive", reasons: ["word: secret"] } }).ok, false);
  assert.match(safeForRelay({ ...base, sensitivity: { level: "sensitive", reasons: ["word: secret"] } }).why ?? "", /marked sensitive/);
  assert.equal(safeForRelay({ ...base, sensitivity: { level: "clean", reasons: [] } }).ok, true);
  // No stored mark yet (a spec): classified now.
  assert.equal(safeForRelay({ ...base, title: "Rotate the API token" }).ok, false);
  // A design task's boilerplate ("use tokens only") no longer blocks it.
  assert.equal(safeForRelay({ kind: "design", risk: "low", allowedPaths: ["tools/design/scenarios/**"], title: "עיצוב: PartsPage", goal: "Style: like Gemini's boards (use tokens only)." }).ok, true);
});

test("relayReport counts each task once: done if any model finished it, KesherAI's own stops apart (11.12)", async () => {
  const { relayReport, relayTaskOutcomes } = await import("./task-inbox.js");
  const at = Date.UTC(2026, 11, 11, 10);
  const log = [
    // a: the first model failed, the second finished → one done task.
    { at, id: "a", model: "ghostcli/x", status: "failed" as const, ms: 1 },
    { at, id: "a", model: "ghostcli/y", status: "done" as const, ms: 1 },
    // b: two models failed → one failed task.
    { at, id: "b", model: "ghostcli/x", status: "failed" as const, ms: 1 },
    { at, id: "b", model: "ghostcli/y", status: "failed" as const, ms: 1 },
    // c: stopped by you; d: KesherAI's watch stopped it → neither is a model failure.
    { at, id: "c", model: "ghostcli/x", status: "failed" as const, ms: 1, why: "stop" },
    { at, id: "d", model: "ghostcli/x", status: "failed" as const, ms: 1, why: "stall" },
    // e: only "too many requests"; f: the server did not complete it, twice.
    { at, id: "e", model: "ghostcli/x", status: "rate-limited" as const, ms: 1 },
    { at, id: "f", model: "ghostcli/x", status: "failed" as const, ms: 1, why: "server" },
    { at, id: "f", model: "ghostcli/x", status: "failed" as const, ms: 1, why: "server" },
    { at, id: "probe", model: "ghostcli/x", status: "probe-ok" as const, ms: 1 },
  ];
  assert.deepEqual(relayTaskOutcomes(log), { tasks: 6, done: 1, failed: 1, stopped: 2, server: 1, limited: 1, handedOff: 0 });
  const r = relayReport(log, -120);
  assert.equal(r.taskSuccessPct, 50);
  assert.equal(r.taskSuccessPctAll, 25);
  assert.equal(r.failed, 3);
  assert.equal(r.stopped, 2);
  assert.equal(r.server, 2);
  assert.equal(r.runs, 9);
});

test("GhostCLI's success counts only failures on its side, by task, and today holds the whole day (14.12)", async () => {
  const { relayReport } = await import("./task-inbox.js");
  const { quotasText } = await import("./connector-text.js");
  const { buildProviderQuotas, cleanProviderQuotas } = await import("./provider-quotas.js");
  const m = "ghostcli/claude-fable-5-2";
  const day = 1_000_000;
  const log = [
    { at: day - 5, id: "old", model: m, status: "failed" as const, ms: 1, why: "server" },
    // a: cut 15 times, then done: one task, done (the retries do not count).
    ...Array.from({ length: 15 }, (_, i) => ({ at: day + i, id: "a", model: m, status: "failed" as const, ms: 1, why: "server" })),
    { at: day + 20, id: "a", model: m, status: "done" as const, ms: 600_000 },
    // b: only server cuts: failed on GhostCLI's side.
    { at: day + 21, id: "b", model: m, status: "failed" as const, ms: 1, why: "server" },
    // c: KesherAI's privacy guard and d: its path guard: not counted.
    { at: day + 22, id: "c", model: m, status: "failed" as const, ms: 1, why: "privacy" },
    { at: day + 23, id: "d", model: m, status: "failed" as const, ms: 1, why: "guard" },
    // e: the model failed on its own: counted.
    { at: day + 24, id: "e", model: m, status: "failed" as const, ms: 1 },
    ...Array.from({ length: 10 }, (_, i) => ({ at: day + 30 + i, id: `ok${i}`, model: m, status: "done" as const, ms: 600_000 })),
  ];
  const r = relayReport(log, 0, day);
  assert.equal(r.today?.runs, log.length - 1, "the whole day, not the last 20");
  assert.deepEqual([r.today?.byTask.tasks, r.today?.byTask.done, r.today?.byTask.server, r.today?.byTask.failed, r.today?.byTask.stopped], [15, 11, 1, 1, 2]);
  assert.equal(r.today?.successPct, Math.round((11 / 13) * 100), "done ÷ (done + its own failures); KesherAI's stops left out");
  assert.equal(r.today?.failed, 17, "attempts failed on its side: 16 server + 1 model");
  assert.equal(r.today?.stopped, 2);
  assert.equal(relayReport(log, 0).today, undefined, "no day asked, no day given");
  const row = cleanProviderQuotas(buildProviderQuotas({ inbox: { relay: r }, now: day + 100 } as never)).find((q) => q.id === "ghostcli");
  assert.equal(row?.today?.runs, log.length - 1);
  assert.equal(row?.todayByTask?.successPct, 85);
  assert.match(quotasText(row ? [row] : []), /today: 11 of 15 tasks done \(73% of all\), 85% on its side \(2 failed on its side: 1 server, 1 model, 0 limits; 2 stopped by KesherAI, not counted; 30 attempts\)/);
});

test("a relay model is found by its bare name or its parts, and Astra stays listed", () => {
  const listed = ["ghostcli/claude-fable-5-2", "ghostcli/claude-opus-5-6", "ghostcli/claude-opus-5-5", "ghostcli/claude-sonnet-5", "ghostcli/openai/gpt-6.3-astra"];
  assert.equal(matchRelayModel("claude-opus-5-6", listed), "ghostcli/claude-opus-5-6");
  assert.equal(matchRelayModel("gpt-6.3-astra", listed), "ghostcli/openai/gpt-6.3-astra");
  assert.equal(matchRelayModel("astra-6.3", listed), "ghostcli/openai/gpt-6.3-astra");
  assert.equal(matchRelayModel("opus", listed), undefined);
  assert.ok(RELAY_PROVIDERS[0]!.pick(listed).includes("ghostcli/openai/gpt-6.3-astra"));
});
