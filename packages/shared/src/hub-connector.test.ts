import { test } from "node:test";
import assert from "node:assert/strict";
import { askArgsFault, CONNECTOR_LIMITS, CONNECTOR_RETRY_OPS, CONNECTOR_UPDATE_LIMITS, CONNECTOR_WRITE_OPS, codeArgsFault, connectorQueryStale, fitConnectorAnswer, GEMINI_CONNECTOR_OPS, mapConnectorText, parseConnectorAnswer, parseConnectorQuery, quickLargeQuery, sentUnconfirmed } from "./hub-connector.js";
import { DEFAULT_OPT_IN, cleanOptIn, parseSealedBody } from "./hub-protocol.js";
import { packConnectorAnswer, packPlain } from "./hub-crypto.js";
import { BUILT_NOTE_MAX, cleanBuiltNote } from "./built-note.js";

test("connector queries: only the listed ops and the hub page's actions; ids and fields checked", () => {
  assert.deepEqual(parseConnectorQuery({ queryId: "q1", op: "tasks", filter: "weird" }), { queryId: "q1", op: "tasks", filter: "all" });
  assert.equal(parseConnectorQuery({ queryId: "q1", op: "approve" }), null);
  assert.equal(parseConnectorQuery({ queryId: "q1", op: "settings" }), null);
  assert.equal(parseConnectorQuery({ queryId: "q 1", op: "tasks" }), null);
  assert.equal(parseConnectorQuery({ queryId: "q1", op: "task", taskId: "../x" }), null);
  assert.equal(parseConnectorQuery({ queryId: "q1", op: "action", taskId: "r-1", action: "inbox-asknext" }), null);
  assert.equal(parseConnectorQuery({ queryId: "q1", op: "action", taskId: "r-1", action: "assign" }), null, "assign needs who");
  assert.deepEqual(parseConnectorQuery({ queryId: "q1", op: "action", taskId: "r-1", action: "assign", to: "local", confirm: true }), { queryId: "q1", op: "action", taskId: "r-1", action: "assign", to: "local", confirm: true });
  assert.deepEqual(parseConnectorQuery({ queryId: "q1", op: "add", title: " T ", goal: "line 1\nline 2\u0007", executor: "shell" }), { queryId: "q1", op: "add", title: "T", goal: "line 1\nline 2", executor: "auto" });
  assert.equal(parseConnectorQuery({ queryId: "q1", op: "add", title: "" }), null);
});

test("connector kinds: sealed bodies are checked by kind; the opt-in is off by default", () => {
  assert.equal(DEFAULT_OPT_IN.connector, false);
  assert.equal(cleanOptIn({}).connector, false);
  assert.equal(cleanOptIn({ connector: true }).connector, true);
  assert.equal(parseSealedBody({ type: "connector_query", queryId: "q1", op: "approve" }, "connector_query"), null);
  assert.equal(parseSealedBody({ type: "connector_answer", queryId: "q1", ok: true }, "connector_query"), null, "a kind cannot be swapped");
  assert.deepEqual(parseSealedBody({ type: "connector_answer", queryId: "q1", ok: true, at: 5, extra: "dropped" }, "connector_answer"), { type: "connector_answer", queryId: "q1", ok: true, at: 5 });
});

test("connector answers: rows capped, fitted under the envelope cap, text mapped", () => {
  const rows = Array.from({ length: 80 }, (_, i) => ({ taskId: `r-${i}`, title: "t".repeat(300), state: "done", executor: "local" }));
  const a = parseConnectorAnswer({ queryId: "q", ok: true, at: 1, tasks: rows })!;
  assert.equal(a.tasks!.length, CONNECTOR_LIMITS.tasks);
  assert.equal(a.tasks![0]!.title.length, CONNECTOR_LIMITS.titleChars);
  const fit = fitConnectorAnswer({ ...a, tasks: Array.from({ length: 800 }, (_, i) => ({ taskId: `r-${i}`, title: "x".repeat(120), state: "done", executor: "local" })) });
  assert.ok(Buffer.byteLength(JSON.stringify(fit)) <= CONNECTOR_LIMITS.answerBytes);
  assert.equal(fit.tasks!.at(-1)!.taskId, "r-799", "the newest stay");
  assert.match(fit.text!, /left out/);
  const m = mapConnectorText({ queryId: "q", ok: true, at: 1, text: "a", task: { taskId: "r", title: "b", state: "done", executor: "x", result: "c", stepLog: [{ tool: "d", target: "e", at: 1 }] } }, (s) => s.toUpperCase());
  assert.deepEqual([m.text, m.task!.title, m.task!.result, m.task!.stepLog[0]!.target, m.task!.taskId], ["A", "B", "C", "E", "r"]);
});

test("connectorQueryStale: a query needs the hub's time, within 5 minutes of the PC's clock", () => {
  const now = Date.UTC(2026, 10, 27, 12);
  assert.equal(parseConnectorQuery({ queryId: "q1", op: "quotas", at: now })?.at, now);
  assert.equal(connectorQueryStale({ at: now - 60_000 }, now), undefined);
  assert.equal(connectorQueryStale({ at: now + 60_000 }, now), undefined);
  assert.match(connectorQueryStale({ at: now - CONNECTOR_LIMITS.maxSkewMs - 1 }, now)!, /too old/);
  assert.match(connectorQueryStale({}, now)!, /no time/);
});

test("connector approvals: approve needs ids and a decision; the allowance is only for allow and capped", () => {
  const ids = { queryId: "q1", conversationId: "c-1", requestId: "req_2" };
  assert.deepEqual(parseConnectorQuery({ queryId: "q1", op: "approvals" }), { queryId: "q1", op: "approvals" });
  assert.equal(parseConnectorQuery({ queryId: "q1", op: "approve", conversationId: "c-1", requestId: "r" }), null, "no decision");
  assert.equal(parseConnectorQuery({ ...ids, op: "approve", decision: "always" }), null, "only allow or deny");
  assert.equal(parseConnectorQuery({ ...ids, op: "approve", decision: "allow", conversationId: "../x" }), null);
  assert.deepEqual(parseConnectorQuery({ ...ids, op: "approve", decision: "allow", forMinutes: 10 }), { ...ids, op: "approve", decision: "allow", forMinutes: 10 });
  assert.equal(parseConnectorQuery({ ...ids, op: "approve", decision: "allow", forMinutes: 99999 })!.forMinutes, CONNECTOR_LIMITS.maxAllowMinutes);
  assert.equal(parseConnectorQuery({ ...ids, op: "approve", decision: "deny", forMinutes: 10 })!.forMinutes, undefined, "deny never carries an allowance");
  assert.deepEqual(parseConnectorQuery({ ...ids, op: "approve", decision: "edit", edited: "https://a.example/", forMinutes: 10 }), { ...ids, op: "approve", decision: "edit", edited: "https://a.example/" }, "an edit is once");
  for (const edited of [undefined, "  ", "x".repeat(4001)]) assert.equal(parseConnectorQuery({ ...ids, op: "approve", decision: "edit", edited }), null);
  assert.equal(parseConnectorQuery({ ...ids, op: "approve", decision: "allow", edited: "x" })!.edited, undefined, "only an edit carries text");
});

test("connector approvals: answers are cleaned, capped, scrubbed and fitted", () => {
  const card = (i: number) => ({ conversationId: `c-${i}`, requestId: `r-${i}`, title: "Chat", tool: "run_command", preview: `line 1\nline 2\u0007 ${"x".repeat(2000)}`, reason: "Asks to run a command.", forWhile: true, locked: i === 0, extra: "dropped" });
  const a = parseConnectorAnswer({ queryId: "q", ok: true, at: 1, canAnswer: true, approvals: [...Array.from({ length: 14 }, (_, i) => card(i)), { conversationId: "../x", requestId: "r" }] })!;
  assert.equal(a.approvals!.length, CONNECTOR_LIMITS.approvals);
  assert.equal(a.canAnswer, true);
  assert.equal(a.approvals![0]!.locked, true);
  assert.ok(a.approvals![1]!.preview.length <= CONNECTOR_LIMITS.previewChars && a.approvals![1]!.preview.startsWith("line 1\nline 2 "), "lines kept, control characters not");
  assert.ok(!("extra" in a.approvals![0]!));
  const m = mapConnectorText(a, (s) => s.replace(/line/g, "L"));
  assert.ok(m.approvals![0]!.preview.startsWith("L 1"), "preview scrubbed");
  const fat = fitConnectorAnswer({ ...a, approvals: Array.from({ length: 10 }, (_, i) => ({ ...a.approvals![0]!, requestId: `r-${i}`, preview: "p".repeat(700), reason: "r".repeat(240), title: "t".repeat(120) })) });
  assert.ok(JSON.stringify(fitConnectorAnswer(fat, 6000)).length <= 6000);
});

test("parseConnectorQuery: research keeps the topic and the deep flag; design is an add with kind design", () => {
  const base = { queryId: "q-1", at: 1 };
  assert.deepEqual(parseConnectorQuery({ ...base, op: "research", title: "  gaps vs competitors ", goal: "ctx", deep: true }), { queryId: "q-1", op: "research", at: 1, title: "gaps vs competitors", goal: "ctx", deep: true });
  assert.equal(parseConnectorQuery({ ...base, op: "research", title: "   " }), null);
  assert.equal((parseConnectorQuery({ ...base, op: "research", title: "t" }) as { deep?: boolean }).deep, undefined);
  assert.equal((parseConnectorQuery({ ...base, op: "add", title: "עיצוב: X", goal: "g", kind: "design" }) as { kind?: string }).kind, "design");
  assert.equal((parseConnectorQuery({ ...base, op: "add", title: "t", kind: "evil" }) as { kind?: string }).kind, undefined);
});

test("parseConnectorQuery: a code add keeps check, paths, max files and risk, and refuses bad paths, checks and numbers", () => {
  const base = { queryId: "q-1", at: 1, op: "add", kind: "code", title: "Fix\nlabel", goal: "g" };
  const ok = parseConnectorQuery({ ...base, check: " pnpm -s lint ", paths: ["apps/web/src/a.ts", "apps/web/src/a.ts", "packages/*/src/**"], maxFiles: 3, risk: "low", executor: "claude" });
  assert.deepEqual(ok, { queryId: "q-1", op: "add", at: 1, title: "Fix label", goal: "g", executor: "claude", kind: "code", check: "pnpm -s lint", paths: ["apps/web/src/a.ts", "packages/*/src/**"], maxFiles: 3, risk: "low" });
  // A code add takes the code executors only; an unknown one is auto.
  assert.equal((parseConnectorQuery({ ...base, executor: "opus" }) as { executor?: string }).executor, "auto");
  for (const paths of [["../x"], ["/etc/passwd"], ["a/../b"], ["C:/x"], ["~/x"], [".git/config"], ["a b"], ["a;rm"], ["a\\b"], [1], "apps/**", Array(21).fill("a")]) assert.equal(parseConnectorQuery({ ...base, paths }), null, JSON.stringify(paths));
  for (const check of ["a\nb: c", "echo `id`", "x $(id)", "a > b", 5]) assert.equal(parseConnectorQuery({ ...base, check }), null, String(check));
  for (const maxFiles of [0, 61, 1.5, "3"]) assert.equal(parseConnectorQuery({ ...base, maxFiles }), null, String(maxFiles));
  assert.equal(parseConnectorQuery({ ...base, risk: "critical" }), null);
});

test("parseConnectorQuery: tasks keeps a known kind filter; research-move needs an explicit deep; cancel keeps confirm only when true", () => {
  const base = { queryId: "q-1", at: 1 };
  assert.deepEqual(parseConnectorQuery({ ...base, op: "tasks", kind: "deep-research" }), { queryId: "q-1", op: "tasks", at: 1, filter: "all", taskKind: "deep-research" });
  assert.equal((parseConnectorQuery({ ...base, op: "tasks", kind: "evil" }) as { taskKind?: string }).taskKind, undefined);
  assert.deepEqual(parseConnectorQuery({ ...base, op: "research-move", taskId: "15", deep: false }), { queryId: "q-1", op: "research-move", at: 1, taskId: "15", deep: false });
  assert.equal(parseConnectorQuery({ ...base, op: "research-move", taskId: "15" }), null, "deep is never guessed");
  assert.equal(parseConnectorQuery({ ...base, op: "research-move", taskId: "../x", deep: true }), null);
  assert.deepEqual(parseConnectorQuery({ ...base, op: "cancel", taskId: "r-1", confirm: true }), { queryId: "q-1", op: "cancel", at: 1, taskId: "r-1", confirm: true });
  assert.equal((parseConnectorQuery({ ...base, op: "cancel", taskId: "r-1", confirm: "yes" }) as { confirm?: boolean }).confirm, undefined);
  assert.equal(parseConnectorQuery({ ...base, op: "cancel" }), null);
  const a = parseConnectorAnswer({ queryId: "q-1", ok: true, tasks: [{ taskId: "r-1", title: "t", state: "waiting", executor: "gemini", kind: "deep-research" }, { taskId: "r-2", title: "t", state: "waiting", executor: "gemini", kind: "evil" }] });
  assert.deepEqual(a!.tasks!.map((t) => t.kind), ["deep-research", undefined]);
});

test("codeArgsFault: names the first fault in words", () => {
  assert.equal(codeArgsFault({ paths: ["apps/web/src/**"], check: "pnpm -s test", max_files: 4, risk: "high" }), undefined);
  assert.match(codeArgsFault({ paths: ["../secret"] })!, /not allowed/);
  assert.match(codeArgsFault({ check: "a\nb" })!, /one line/);
  assert.match(codeArgsFault({ max_files: 99 })!, /1 to 60/);
  assert.match(codeArgsFault({ risk: "medium" })!, /low, normal or high/);
});

test("parseConnectorQuery: batch-items and batch-plan keep a checked selection (kinds, scope, keys)", () => {
  const base = { queryId: "q-1", at: 1 };
  assert.deepEqual(parseConnectorQuery({ ...base, op: "batch-items" }), { queryId: "q-1", op: "batch-items", at: 1 });
  assert.deepEqual(parseConnectorQuery({ ...base, op: "batch-plan", scope: "category", category: "0a", kinds: ["code", "code", "deep"] }), { queryId: "q-1", op: "batch-plan", at: 1, scope: "category", category: "0a", kinds: ["code", "deep"] });
  assert.deepEqual(parseConnectorQuery({ ...base, op: "batch-plan", ids: ["design:a", "design:a", "research:7"] }), { queryId: "q-1", op: "batch-plan", at: 1, ids: ["design:a", "research:7"] });
  assert.equal(parseConnectorQuery({ ...base, op: "batch-plan", scope: "everything" }), null);
  assert.equal(parseConnectorQuery({ ...base, op: "batch-items", ids: ["a"] }), null);
  assert.equal(parseConnectorQuery({ ...base, op: "batch-items", kinds: ["video"] }), null);
});

test("batch-get: a checked copy or link and part; the answer keeps the part's lines, capped, with a sane place", () => {
  const base = { queryId: "q1" };
  assert.deepEqual(parseConnectorQuery({ ...base, op: "batch-get", copy: "a-1", part: 2 }), { ...base, op: "batch-get", copy: "a-1", part: 2 });
  assert.deepEqual(parseConnectorQuery({ ...base, op: "batch-get", link: "B".repeat(22) }), { ...base, op: "batch-get", link: "B".repeat(22), part: 1 });
  assert.equal(parseConnectorQuery({ ...base, op: "batch-get", copy: "bad" }), null);
  assert.ok(GEMINI_CONNECTOR_OPS.includes("batch-get"), "Gemini's own op: no Claude opt-in needed");
  const a = parseConnectorAnswer({ queryId: "q1", ok: true, at: 1, doc: `line 1\nline 2\u0007\n${"x".repeat(20_000)}`, part: 1, parts: 3 })!;
  assert.ok(a.doc!.startsWith("line 1\nline 2 \n"));
  assert.ok(a.doc!.length <= 8000);
  assert.deepEqual([a.part, a.parts], [1, 3]);
  const odd = parseConnectorAnswer({ queryId: "q1", ok: true, at: 1, doc: "x", part: 4, parts: 3 })!;
  assert.equal(odd.part, undefined);
});

test("jobs and job-action: a checked job id and action; the answer keeps clean rows with a plain file name", () => {
  assert.deepEqual(parseConnectorQuery({ queryId: "q1", op: "jobs" }), { queryId: "q1", op: "jobs" });
  assert.deepEqual(parseConnectorQuery({ queryId: "q1", op: "job-action", jobId: "p-1", jobAction: "retry" }), { queryId: "q1", op: "job-action", jobId: "p-1", jobAction: "retry" });
  for (const bad of [{ jobId: "../x", jobAction: "cancel" }, { jobId: "p-1", jobAction: "delete" }, { jobAction: "cancel" }]) assert.equal(parseConnectorQuery({ queryId: "q1", op: "job-action", ...bad }), null);
  const a = parseConnectorAnswer({
    queryId: "q1",
    ok: true,
    jobs: [
      { jobId: "p-1", kind: "video", state: "done", title: "a\nfox", outputs: 2, firstFile: "C:\\Users\\x\\out\\a.mp4", canRetry: true },
      { jobId: "bad id", kind: "image", state: "done" },
      { jobId: "p-2", kind: "weird", state: "nope" },
      { jobId: "p-3", kind: "weird", state: "failed", error: "x".repeat(400) },
    ],
  })!;
  assert.deepEqual(a.jobs!.map((j) => [j.jobId, j.kind, j.state]), [["p-1", "video", "done"], ["p-3", "other", "failed"]]);
  assert.equal(a.jobs![0]!.title, "a fox");
  assert.equal(a.jobs![0]!.firstFile, "a.mp4");
  assert.equal(a.jobs![1]!.error!.length, 160);
});

test("sentUnconfirmed: a timed-out write is 'sent, not yet confirmed'; a read is not", () => {
  assert.equal(sentUnconfirmed("tasks"), null);
  const add = sentUnconfirmed("add", "busy: \"Desk\" is online but did not answer add within 8 s.")!;
  assert.equal(add.state, "sent_unconfirmed");
  assert.equal(add.repeatSafe, false);
  assert.match(add.text, /^Sent to the PC, not yet confirmed as received \("Desk" is online/);
  assert.match(add.text, /look in the list/);
  const research = sentUnconfirmed("research")!;
  assert.equal(research.repeatSafe, true);
  assert.match(research.text, /same topic/);
  assert.doesNotMatch(research.text, /\(\)/, "no empty parentheses without a reason");
  assert.ok(sentUnconfirmed("add", "x".repeat(900))!.text.length < 500);
});

test("connector action done (already built): an optional note, cleaned to one short line; the hub command keeps it too", () => {
  assert.deepEqual(parseConnectorQuery({ queryId: "q1", op: "action", taskId: "r-1", action: "done" }), { queryId: "q1", op: "action", taskId: "r-1", action: "done" });
  assert.deepEqual(parseConnectorQuery({ queryId: "q1", op: "action", taskId: "r-1", action: "done", note: "  commit 35a18b84\nin x.ts " }), { queryId: "q1", op: "action", taskId: "r-1", action: "done", note: "commit 35a18b84 in x.ts" });
  assert.equal(cleanBuiltNote("x".repeat(500))!.length, BUILT_NOTE_MAX);
  assert.equal(cleanBuiltNote("   "), undefined);
  assert.equal(cleanBuiltNote(42), undefined);
  assert.deepEqual(parseSealedBody({ type: "command", commandId: "c1", action: "inbox-built", taskId: "r-1", note: "apps/a.ts\u0007" }, "command"), { type: "command", commandId: "c1", action: "inbox-built", taskId: "r-1", note: "apps/a.ts" });
});

test("connector updates: update reads, update-act takes only the two actions; the answer's facts are checked and scrubbed", () => {
  assert.deepEqual(parseConnectorQuery({ queryId: "q1", op: "update", at: 5 }), { queryId: "q1", op: "update", at: 5 });
  assert.deepEqual(parseConnectorQuery({ queryId: "q2", op: "update-act", updateAction: "now", confirm: true }), { queryId: "q2", op: "update-act", updateAction: "now", confirm: true });
  assert.equal(parseConnectorQuery({ queryId: "q3", op: "update-act", updateAction: "reinstall" }), null);
  assert.equal(parseConnectorQuery({ queryId: "q4", op: "update-act" }), null);
  assert.ok(CONNECTOR_WRITE_OPS.includes("update-act") && !CONNECTOR_RETRY_OPS.includes("update-act"), "an update is never sent twice");
  assert.match(sentUnconfirmed("update-act")!.text, /kesher_updates with action check/);
  const a = parseConnectorAnswer({ queryId: "q1", ok: true, at: 1, update: { installed: "0.6.626", latest: "not a version", newer: true, notes: ["a\nb", 5, "x".repeat(400)], installing: false, whenFree: true, holding: 2, canForce: false, waits: [{ what: "Chat working: C:\\Users\\someone\\x", why: "w" }, { why: "no what" }] } });
  assert.equal(a?.update?.installed, "0.6.626");
  assert.equal(a?.update?.latest, undefined, "a malformed version is dropped");
  assert.deepEqual(a?.update?.notes.map((n) => n.length), [3, CONNECTOR_UPDATE_LIMITS.noteChars]);
  assert.equal(a?.update?.waits.length, 1);
  assert.equal(parseConnectorAnswer({ queryId: "q1", ok: true, update: { installed: "../x" } })?.update, undefined);
  const scrubbed = mapConnectorText(a!, (s) => s.replace(/C:\\Users\\[^\\]+/g, "~"));
  assert.equal(scrubbed.update?.waits[0]!.what, "Chat working: ~\\x");
});

test("ask: the query keeps the prompt's lines and refuses one too long; the answer is capped and checked", () => {
  const q = parseConnectorQuery({ queryId: "q1", op: "ask", prompt: "Line 1\nLine 2\u0007", system: "Be short", maxTokens: 9999, prefer: "cloud" });
  assert.deepEqual(q && { prompt: q.prompt, system: q.system, maxTokens: q.maxTokens, prefer: q.prefer }, { prompt: "Line 1\nLine 2", system: "Be short", maxTokens: 2000, prefer: "cloud" });
  assert.equal(parseConnectorQuery({ queryId: "q1", op: "ask", prompt: "x".repeat(8001) }), null);
  assert.equal(parseConnectorQuery({ queryId: "q1", op: "ask", prompt: "  " }), null);
  assert.equal(parseConnectorQuery({ queryId: "q1", op: "ask", prompt: "x", prefer: "GPU!" })?.prefer, "auto");
  assert.equal(parseConnectorQuery({ queryId: "q1", op: "ask", prompt: "x" })?.prefer, "phone", "no choice: the phone router");
  assert.equal(parseConnectorQuery({ queryId: "q1", op: "ask", prompt: "x", prefer: "local" })?.prefer, "local", "an explicit choice wins");
  assert.equal(parseConnectorQuery({ queryId: "q1", op: "ask", prompt: "x", prefer: "codex" })?.prefer, "codex", "a provider by name reaches the PC");
  assert.equal(parseConnectorQuery({ queryId: "q1", op: "ask", prompt: "x", prefer: "codex", model: "gpt-6.2-sol" })?.model, "gpt-6.2-sol");
  assert.equal(parseConnectorQuery({ queryId: "q1", op: "action", taskId: "r-20261214-48", action: "model", model: "gpt-6.3-astra@high" })?.model, "gpt-6.3-astra@high");
  assert.equal(parseConnectorQuery({ queryId: "q1", op: "action", taskId: "r-20261214-48", action: "model", model: "a b" }), null);
  const a = parseConnectorAnswer({ queryId: "q1", ok: true, at: 1, ask: { text: "y".repeat(5000), model: "m", ms: 12 } });
  assert.equal(a?.ask && "text" in a.ask ? a.ask.text.length : 0, 3000);
  assert.deepEqual(parseConnectorAnswer({ queryId: "q1", ok: true, at: 1, ask: { error: "timeout", ms: 90000 } })?.ask, { error: "timeout", ms: 90000 });
  assert.equal(askArgsFault({ prompt: "x", maxTokens: 0 }) !== undefined, true);
  assert.equal(askArgsFault({ prompt: "x" }), undefined);
});

test("kesher_quick_large: on needs its end (a clock time or hours, not both, 12 hours at most); the PC parses it again", () => {
  assert.deepEqual(quickLargeQuery({}), { op: "quick-large", largeAction: "status" });
  assert.deepEqual(quickLargeQuery({ action: "off" }), { op: "quick-large", largeAction: "off" });
  assert.deepEqual(quickLargeQuery({ action: "on", until: "18:00" }), { op: "quick-large", largeAction: "on", largeUntil: "18:00" });
  assert.deepEqual(quickLargeQuery({ action: "on", hours: 3 }), { op: "quick-large", largeAction: "on", largeHours: 3 });
  assert.match((quickLargeQuery({ action: "on" }) as { fault: string }).fault, /needs when it ends/);
  assert.match((quickLargeQuery({ action: "on", until: "18:00", hours: 2 }) as { fault: string }).fault, /not both/);
  assert.match((quickLargeQuery({ action: "on", hours: 13 }) as { fault: string }).fault, /at most 12/);
  assert.match((quickLargeQuery({ action: "on", until: "6pm" }) as { fault: string }).fault, /HH:MM/);
  const base = { queryId: "q1" };
  assert.deepEqual(parseConnectorQuery({ ...base, op: "quick-large", largeAction: "on", largeHours: 2 }), { ...base, op: "quick-large", largeAction: "on", largeHours: 2 });
  assert.equal(parseConnectorQuery({ ...base, op: "quick-large", largeAction: "on" }), null);
  assert.equal(parseConnectorQuery({ ...base, op: "quick-large", largeAction: "on", largeHours: 2, largeUntil: "18:00" }), null);
});

test("r-20261218-40: tasks takes a page (2-100), add takes urgent only as true", () => {
  assert.equal(parseConnectorQuery({ queryId: "q", op: "tasks", page: 3 })?.page, 3);
  for (const page of [1, 0, 101, 2.5, "2"]) assert.equal(parseConnectorQuery({ queryId: "q", op: "tasks", page })?.page, undefined, String(page));
  assert.equal(parseConnectorQuery({ queryId: "q", op: "add", title: "T", urgent: true })?.urgent, true);
  assert.equal(parseConnectorQuery({ queryId: "q", op: "add", title: "T", urgent: "yes" })?.urgent, undefined);
  assert.equal(parseConnectorQuery({ queryId: "q", op: "add", kind: "code", title: "T", urgent: true })?.urgent, true);
});

test("a long answer text is not cut to 300 characters and keeps its lines", () => {
  const text = `${"a".repeat(900)}\nBy tomorrow 09:00: 3 agents.`;
  assert.equal(parseConnectorAnswer({ queryId: "q1", ok: true, text, at: 1 })?.text, text);
});

test("a full Hebrew task list with categories and a plan is sealed whole (gzipped), and the text is never replaced", async () => {
  const tasks = Array.from({ length: 30 }, (_, i) => ({ taskId: `r-20261223-${i}`, title: "תיקון המסך של המשימות בטלפון ".repeat(4), state: "waiting", executor: "antigravity", estMinutes: 40, etaAt: 1_700_000_000_000 + i, updatedAt: 1_700_000_000_000 }));
  const categoryEta = Array.from({ length: 21 }, (_, i) => ({ category: `c${i}`, open: 3, estMinutes: 100, etaAt: 1_700_000_000_000, tasks: 1, taskMinutes: 30, itemMinutes: 70, highMinutes: 200, variance: 400, p90Sum: 180 }));
  const a = { queryId: "q", ok: true, at: 1, tasks, categoryEta, text: "30 task(s) match; page 1 of 2." };
  const { body, compress } = await packConnectorAnswer(a);
  assert.equal(compress, true);
  assert.equal(body.tasks!.length, 30);
  assert.equal(body.categoryEta!.length, 21);
  assert.ok((await packPlain(body, true)).length <= CONNECTOR_LIMITS.sealedBytes);
  const small = fitConnectorAnswer(a, 8000);
  assert.ok(Buffer.byteLength(JSON.stringify(small)) <= 8000);
  assert.ok(small.tasks!.length > 0, "rows stay");
  assert.match(small.text!, /^30 task\(s\) match.*\n.*left out: .*older task/);
  assert.equal((await packConnectorAnswer({ queryId: "q", ok: true, at: 1, text: "short" })).compress, false);
});
