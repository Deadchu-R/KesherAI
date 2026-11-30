import { test } from "node:test";
import assert from "node:assert/strict";
import { agentChatLetter, agentOf, applyOutbox, closeLease, parseLeaseEvents, parseOutbox, pullNext, pullUrl, schedulePrompt, type AgentHubState } from "./research-agents.js";
import { parseResearchSubmission } from "./research-submit.js";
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
