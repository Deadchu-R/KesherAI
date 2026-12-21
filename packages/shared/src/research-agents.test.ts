import { test } from "node:test";
import assert from "node:assert/strict";
import { agentChatLetter, agentOf, applyOutbox, batchCount, batchTextPrompt, closeLease, manualBatchPrompt, parseLeaseEvents, parseOutbox, pullBatch, pullNext, pullUrl, scheduleBatchPullPrompt, schedulePrompt, type AgentHubState } from "./research-agents.js";
import { parseResearchCall, parseResearchSubmission, RESEARCH_LIMITS } from "./research-submit.js";
import { parseSealedBody } from "./hub-protocol.js";

const H = 3_600_000;
const state = (): AgentHubState => ({ leases: {}, done: [], outbox: parseOutbox({ rev: "r", agents: 4, leaseHours: 3, ending: "END", items: [{ id: "1", title: "T1", prompt: "P1" }, { id: "2", title: "T2", prompt: "P2" }] })! });

test("parseOutbox: cuts to limits, drops broken and repeated items, clamps agents and hours", () => {
  const ob = parseOutbox({ rev: "x", agents: 99, leaseHours: 0, items: [{ id: "1", title: "a", prompt: "b" }, { id: "1", title: "c", prompt: "d" }, { id: "../x", title: "a", prompt: "b" }, { id: "3", title: "", prompt: "b" }, ...Array.from({ length: 20 }, (_, i) => ({ id: `n${i}`, title: "t", prompt: "p" }))] });
  assert.equal(ob?.agents, 8);
  assert.equal(ob?.leaseHours, 1);
  assert.deepEqual(ob?.items.slice(0, 2).map((i) => i.id), ["1", "n0"]);
  assert.ok(ob!.items.length <= 10);
  assert.equal(parseOutbox({ rev: "bad rev", items: [] }), undefined);
});

test("pullNext: one lease per agent, the same prompt again, expiry returns it, idle when nothing waits", () => {
  let s = state();
  const a = pullNext(s, "A", 0);
  assert.ok("id" in a.answer && a.answer.id === "1" && a.answer.until === 3 * H);
  assert.match("prompt" in a.answer ? a.answer.prompt : "", /^P1\n\nEND\n\n.*title exactly "T1".*research_id "1" and agent "A"/s);
  s = a.state;
  assert.ok("id" in pullNext(s, "A", 1).answer && (pullNext(s, "A", 1).answer as { id: string }).id === "1");
  const b = pullNext(s, "B", 1);
  s = b.state;
  assert.equal((b.answer as { id: string }).id, "2");
  const c = pullNext(s, "C", 2);
  assert.deepEqual(c.answer, { idle: true });
  assert.deepEqual(c.events.map((e) => e.event), ["idle"]);
  const later = pullNext(s, "C", 3 * H + 5);
  assert.equal((later.answer as { id: string }).id, "1");
  assert.deepEqual(later.events.map((e) => [e.event, e.agent]), [["expired", "A"], ["expired", "B"], ["leased", "C"]]);
});

test("closeLease: no stealing across agents; done ids are never handed out again", () => {
  const s = pullNext(state(), "A", 0).state;
  assert.match((closeLease(s, "1", "B", 1) as { error: string }).error, /leased to agent A/);
  assert.match((closeLease(s, "1", undefined, 1) as { error: string }).error, /pass agent "A"/);
  const ok = closeLease(s, "1", "A", 1);
  assert.ok("state" in ok);
  assert.deepEqual(ok.events.map((e) => [e.event, e.id, e.title]), [["done", "1", "T1"]]);
  assert.equal((pullNext(ok.state, "A", 2).answer as { id: string }).id, "2");
  // An expired lease may be closed by whoever sends it.
  assert.ok("state" in closeLease(s, "1", "B", 4 * H));
});

test("agentOf, lease events and the scheduled-action prompt", () => {
  assert.equal(agentOf("b", 4), "B");
  assert.equal(agentOf("E", 4), undefined);
  assert.equal(agentOf("AB", 8), undefined);
  assert.deepEqual(parseLeaseEvents([{ event: "leased", agent: "A", at: 1, id: "1", until: 2 }, { event: "hack", agent: "A", at: 1 }, { event: "done", agent: "A", at: 1 }, { event: "idle", agent: "Z", at: 1 }]).map((e) => e.event), ["leased"]);
  const p = schedulePrompt("C");
  assert.match(schedulePrompt("A"), /every day at 02:00 /);
  assert.match(schedulePrompt("B"), /every day at 08:00 /);
  assert.match(schedulePrompt("D"), /every day at 20:00 /);
  assert.match(p, /every day at 14:00 \(Israel time\)\. Title each chat exactly: KesherAI agent C\..*up to 3 times.*kesher_next_research with agent "C".*kesher_submit_research.*reply only "idle"/);
});

test("submissions take research_id and agent; sealed bodies for the outbox and leases are checked", () => {
  const base = { title: "t", report_markdown: "r", sources: [], tasks: [] };
  const ok = parseResearchSubmission({ ...base, research_id: "12", agent: "b" });
  assert.ok(ok.ok && ok.value.research_id === "12" && ok.value.agent === "B");
  assert.equal(parseResearchSubmission({ ...base, research_id: "../1" }).ok, false);
  assert.equal(parseResearchSubmission({ ...base, agent: "Z" }).ok, false);
  assert.ok(parseSealedBody({ type: "research_outbox", rev: "r1", part: 0, parts: 1, data: "abc" }, "research_outbox"));
  assert.equal(parseSealedBody({ type: "research_outbox", rev: "r1", part: 0, parts: 99, data: "abc" }, "research_outbox"), null);
  const delta = { type: "history_delta", since: 3, next: 5, last: 9, more: true, data: "[]" };
  assert.deepEqual(parseSealedBody(delta, "history_delta"), delta);
  assert.equal(parseSealedBody({ ...delta, next: 2 }, "history_delta"), null);
  assert.equal(parseSealedBody({ ...delta, data: "" }, "history_delta"), null);
  const lease = parseSealedBody({ type: "research_lease", events: [{ event: "idle", agent: "A", at: 1 }] }, "research_lease");
  assert.ok(lease && lease.type === "research_lease" && lease.events.length === 1);
});

test("no-tools pull: the pull address, the agent chats' titles, the text prompt and the PC's done list", () => {
  const secret = "a".repeat(43);
  assert.equal(pullUrl(`https://hub.example/mcp/gemini/${secret}`, "C"), `https://hub.example/g/${secret}/C`);
  assert.equal(pullUrl("https://hub.example/mcp/other", "A"), undefined);
  assert.equal(pullUrl(`https://hub.example/mcp/gemini/${secret}`, "Z"), undefined);
  assert.equal(agentChatLetter(" KesherAI  agent b "), "B");
  assert.equal(agentChatLetter("KesherAI agent I"), undefined);
  const ob = parseOutbox({ rev: "r", agents: 2, leaseHours: 3, ending: "E", items: [{ id: "5", title: "KesherAI#5 X", prompt: "P" }], done: ["4", "bad id!", "4"] })!;
  assert.deepEqual(ob.done, ["4"]);
  const s: AgentHubState = { leases: {}, done: [] };
  const r = pullNext({ ...s, outbox: ob }, "A", 0, "text");
  assert.ok(!("idle" in r.answer));
  assert.match((r.answer as { prompt: string }).prompt, /^KESHER-RESEARCH-ID: 5\n\n.*Start the report with this line exactly:\nKesherAI#5 X\n/);
  const closed = applyOutbox(r.state, { ...ob, done: ["5"] });
  assert.deepEqual([Object.keys(closed.leases), closed.done], [[], ["5"]]);
  assert.ok("idle" in pullNext(closed, "A", 1).answer);
});

test("pullBatch: up to N leases for one agent, held ones first (idempotent), orphan leases let go, idle when nothing waits", () => {
  const ob = parseOutbox({ rev: "r", agents: 4, leaseHours: 3, ending: "END", items: ["1", "2", "3", "4"].map((id) => ({ id, title: `T${id}`, prompt: `P${id}` })) })!;
  let s: AgentHubState = { leases: {}, done: [], outbox: ob };
  const a = pullBatch(s, "A", 0, 2);
  assert.deepEqual(a.items.map((i) => i.id), ["1", "2"]);
  assert.match(a.items[0]!.prompt, /^P1\n\nEND\n\n.*title exactly "T1" and research_id "1"/s);
  s = a.state;
  assert.deepEqual(pullBatch(s, "A", 1, 2).items.map((i) => i.id), ["1", "2"], "the same call gives the same prompts");
  assert.deepEqual(pullBatch(s, "A", 1, 2).events, []);
  assert.equal(pullNext(s, "A", 1).answer && (pullNext(s, "A", 1).answer as { id: string }).id, "1");
  const b = pullBatch(s, "B", 1, 5);
  assert.deepEqual(b.items.map((i) => i.id), ["3", "4"]);
  s = b.state;
  assert.deepEqual(pullBatch(s, "C", 2, 3).items, []);
  // The owner removed 1 and 2 from the queue: A's held leases on them go when it takes new ones.
  s = { ...s, outbox: { ...ob, items: [...ob.items, { id: "5", title: "T5", prompt: "P5" }].filter((i) => i.id !== "1" && i.id !== "2") } };
  const a2 = pullBatch(s, "A", 3, 2);
  assert.deepEqual(a2.items.map((i) => i.id), ["5"]);
  assert.deepEqual(Object.entries(a2.state.leases).map(([id, l]) => [id, l.agent]).sort(), [["3", "B"], ["4", "B"], ["5", "A"]]);
  // Text format: each prompt starts with its id line; several get the batch header.
  const t = pullBatch({ leases: {}, done: [], outbox: ob }, "D", 0, 3, "text");
  const text = batchTextPrompt(t.items, "D");
  assert.match(text, /^KesherAI research batch for agent D: 3 researches\..*separate, complete report: no merging, no shortening/s);
  assert.deepEqual(text.split("\n").filter((l) => l.startsWith("KESHER-RESEARCH-ID:")), ["KESHER-RESEARCH-ID: 1", "KESHER-RESEARCH-ID: 2", "KESHER-RESEARCH-ID: 3"]);
  assert.equal(batchTextPrompt(t.items.slice(0, 1), "D"), t.items[0]!.prompt);
  assert.deepEqual([batchCount(undefined), batchCount("3"), batchCount(5), batchCount(0), batchCount(6), batchCount(2.5), batchCount("x")], [1, 3, 5, undefined, undefined, undefined, undefined]);
});

test("batch prompts: the scheduled one opens the link with ?n=3, the manual one pulls with count 3 and submits once with reports", () => {
  const url = `https://hub.example/g/${"a".repeat(43)}/B`;
  assert.match(scheduleBatchPullPrompt("B", url), new RegExp(`every day at 08:00 .*KesherAI agent B\\..*Open this link: ${url}\\?n=3 \\..*separate, WHOLE report.*No merging, no shortening.*reply only "idle"`));
  assert.match(manualBatchPrompt("A"), /kesher_next_research with agent "A" and count 3\..*no merging, no shortening\..*kesher_submit_research once with agent "A" and reports:.*research_id, the title exactly as given.*reply only "idle"/);
});

test("parseResearchCall: one report as before, or reports (up to 5) each checked on its own with the top-level agent", () => {
  const base = { title: "t", report_markdown: "r", sources: [], tasks: [] };
  const one = parseResearchCall(base);
  assert.ok(one.ok && "single" in one && one.single.title === "t");
  assert.equal(parseResearchCall({ title: "t" }).ok, false);
  const b = parseResearchCall({ agent: "c", reports: [{ ...base, research_id: "1" }, { ...base, research_id: "2", agent: "D" }, { ...base, title: "", research_id: "3" }, "x"] });
  assert.ok(b.ok && "batch" in b);
  assert.deepEqual(b.batch.map((e) => (e.ok ? [e.value.research_id, e.value.agent] : [e.research_id ?? null, e.error.slice(0, 11)])), [["1", "C"], ["2", "D"], ["3", "reports[2]:"], [null, "reports[3]:"]]);
  assert.match((parseResearchCall({ ...base, reports: [base] }) as { error: string }).error, /either one report's fields or reports/);
  assert.match((parseResearchCall({ reports: Array.from({ length: 6 }, () => base) }) as { error: string }).error, /At most 5 reports/);
  assert.equal(parseResearchCall({ reports: [] }).ok, false);
  assert.equal(parseResearchCall({ agent: "Z", reports: [base] }).ok, false);
  // Per-report limits stay: a report over the cap is that entry's error only.
  const long = parseResearchCall({ reports: [{ ...base, report_markdown: "x".repeat(RESEARCH_LIMITS.reportChars + 1) }, base] });
  assert.ok(long.ok && "batch" in long && !long.batch[0]!.ok && long.batch[1]!.ok);
  assert.ok(RESEARCH_LIMITS.batchBodyChars > RESEARCH_LIMITS.bodyChars);
});
