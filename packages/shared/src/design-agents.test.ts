import assert from "node:assert/strict";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { applyOutbox, parseOutbox, type AgentHubState } from "./research-agents.js";
import { boardImageFor, closeDesignLease, designAgentPrompt, designIdOf, designRules, designTaskPrompt, designTextPrompt, designTitle, manualDesignPrompt, pullDesigns, scheduleDesignPullPrompt, designPullUrl } from "./design-agents.js";
import { DESIGN_STYLE_VARS } from "./design-style.generated.js";

const outbox = parseOutbox({ rev: "r1", at: 1, agents: 2, leaseHours: 3, ending: "", items: [], designs: [{ id: "t7", title: "KesherAI-D#t7 Chat", prompt: "Design task one" }, { id: "t8", title: "KesherAI-D#t8 Maps", prompt: "Design task two" }], designEnding: "RULES" })!;
const fresh = (): AgentHubState => applyOutbox({ leases: {}, done: [] }, outbox);

test("the generated style file is up to date with styles.css and DESIGN_PRINCIPLES.md", async () => {
  const gen = (await import(pathToFileURL(join(import.meta.dirname, "../../../tools/gen-design-style.mjs")).href)) as { expected(): string };
  const { readFileSync } = await import("node:fs");
  assert.equal(readFileSync(join(import.meta.dirname, "design-style.generated.ts"), "utf8"), gen.expected(), "run: node tools/gen-design-style.mjs");
});

test("the design rules hold the style tokens, fonts, sizes, RTL, the in-chat view and the principles", () => {
  const r = designRules();
  for (const [k, v] of DESIGN_STYLE_VARS) assert.ok(r.includes(`${k}: ${v};`), k);
  assert.ok(DESIGN_STYLE_VARS.some(([k]) => k === "--radius") && DESIGN_STYLE_VARS.every(([k]) => !k.startsWith("--brand-")));
  assert.match(r, /Heebo/);
  assert.match(r, /390px/);
  assert.match(r, /1280px/);
  assert.match(r, /dir="rtl"/);
  assert.match(r, /id="in-chat"/);
  assert.match(r, /Design principles/);
  assert.match(r, /Works at 390 px wide/, "docs/DESIGN_PRINCIPLES.md is inside");
});

test("a design task's prompt: screen, what, why, the owner's note, the board picture and the id", () => {
  const p = designTaskPrompt({ id: "t7", screen: "Chat", kind: "change", change: "Make the composer taller", why: "Research finding: thumb reach", note: "less purple", boardUrl: "https://deadchu-r.github.io/KesherAI/design/img/chat.png" });
  assert.match(p, /KesherAI-D#t7/);
  assert.match(p, /"Chat"/);
  assert.match(p, /composer taller/);
  assert.match(p, /thumb reach/);
  assert.match(p, /less purple/);
  assert.match(p, /design\/img\/chat\.png/);
  assert.match(designTaskPrompt({ id: "n1", screen: "Maps", kind: "new", change: "x" }), /No board exists/);
  assert.ok(p.length < 8000);
});

test("tool and text prompts carry the task, the rules and how to send it back with the id and title prefix", () => {
  const item = { id: "t7", title: designTitle("t7", "Chat"), prompt: "TASK" };
  assert.equal(item.title, "KesherAI-D#t7 Chat");
  const t = designAgentPrompt(item, "RULES", "B");
  assert.match(t, /TASK[\s\S]*RULES[\s\S]*kesher_submit_design[\s\S]*"KesherAI-D#t7 Chat", task_id "t7", agent "B"/);
  const x = designTextPrompt(item, "RULES", "B");
  assert.match(x, /^KESHER-DESIGN-ID: t7/);
  assert.match(x, /```html/);
  assert.equal(designIdOf("KesherAI-D#t7 Chat"), "t7");
  assert.equal(designIdOf("**KesherAI-D#rev-d-1 Maps**"), "rev-d-1");
  assert.equal(designIdOf("KESHER-DESIGN-ID: t8"), "t8");
  assert.equal(designIdOf("KesherAI#12 research"), undefined);
});

test("board picture: matched by name or route, https pages base only", () => {
  const boards = [{ title: "צ'אט", titleEn: "Chat", route: "#/chat", images: [{ viewport: "desktop", url: "https://deadchu-r.github.io/KesherAI/design/img/c.png" }, { viewport: "phone", url: "https://deadchu-r.github.io/KesherAI/design/img/cp.png" }] }, { title: "x", images: [{ viewport: "desktop", url: "https://evil.example/a.png" }] }];
  assert.match(boardImageFor(boards, "chat")!, /c\.png$/);
  assert.match(boardImageFor(boards, "Chat", "phone")!, /cp\.png$/);
  assert.equal(boardImageFor(boards, "Settings"), undefined);
  assert.equal(boardImageFor([{ title: "Evil", images: [{ viewport: "desktop", url: "https://evil.example/a.png" }] }], "Evil"), undefined);
});

test("the outbox keeps designs apart from research and cuts them to the limits", () => {
  assert.equal(outbox.designs?.length, 2);
  assert.equal(outbox.designEnding, "RULES");
  const big = parseOutbox({ rev: "r2", items: [], designs: [{ id: "a", title: "t", prompt: "p".repeat(20000) }, { id: "a", title: "dup", prompt: "x" }, { id: "bad id", title: "t", prompt: "x" }] })!;
  assert.equal(big.designs?.length, 1);
  assert.equal(big.designs![0]!.prompt.length, 8000);
});

test("pullDesigns: leases per agent, the same tasks again, own leases apart from research, events tagged", () => {
  const a = pullDesigns(fresh(), "A", 1000, 1);
  assert.equal(a.items[0]!.id, "t7");
  assert.match(a.items[0]!.prompt, /task_id "t7", agent "A"/);
  assert.deepEqual(a.events.map((e) => [e.event, e.queue]), [["leased", "design"]]);
  assert.deepEqual(Object.keys(a.state.designLeases ?? {}), ["t7"]);
  assert.deepEqual(a.state.leases, {}, "research leases are untouched");
  const again = pullDesigns(a.state, "A", 2000, 1);
  assert.equal(again.items[0]!.id, "t7");
  const b = pullDesigns(a.state, "B", 2000, 3);
  assert.deepEqual(b.items.map((i) => i.id), ["t8"]);
  assert.match(b.items[0]!.prompt, /Send this design with its own kesher_submit_design/, "a batch prompt");
  assert.equal(pullDesigns(b.state, "C", 2000, 1).items.length, 0);
  // Expired lease: back in the queue.
  const late = pullDesigns(b.state, "C", 1000 + 3 * 3_600_000 + 1, 1);
  assert.equal(late.items[0]!.id, "t7");
  assert.equal(late.events[0]!.event, "expired");
  // The text format starts with the id line.
  assert.match(pullDesigns(fresh(), "A", 1000, 1, "text").items[0]!.prompt, /^KESHER-DESIGN-ID: t7/);
});

test("closeDesignLease: the holder or no agent closes it, another agent cannot; done is not handed out again", () => {
  const a = pullDesigns(fresh(), "A", 1000, 1);
  const wrong = closeDesignLease(a.state, "t7", "B", 1500);
  assert.ok("error" in wrong && /leased to agent A, not B/.test(wrong.error));
  const ok = closeDesignLease(a.state, "t7", undefined, 1500);
  assert.ok(!("error" in ok));
  assert.deepEqual(ok.events.map((e) => [e.event, e.agent, e.id, e.queue]), [["done", "A", "t7", "design"]]);
  assert.deepEqual(pullDesigns(ok.state, "A", 2000, 1).items.map((i) => i.id), ["t8"]);
  // The PC's designDone (a design read from a chat) does the same through the next outbox.
  const viaPc = applyOutbox(a.state, { ...outbox, designDone: ["t7"] });
  assert.deepEqual(viaPc.designLeases, {});
  assert.deepEqual(pullDesigns(viaPc, "B", 2000, 3).items.map((i) => i.id), ["t8"]);
});

test("link and prompts to paste", () => {
  assert.equal(designPullUrl("https://hub.example/g/abc/A"), "https://hub.example/g/abc/A/design");
  assert.match(scheduleDesignPullPrompt("A", "https://hub.example/g/abc/A/design", 2), /Open this link: https:\/\/hub\.example\/g\/abc\/A\/design\?n=2/);
  const m = manualDesignPrompt("A", 1);
  assert.match(m, /Take a design task from KesherAI and design it/);
  assert.match(m, /kesher_next_design with agent "A"/);
  assert.match(manualDesignPrompt("B", 9), /Take 9 design tasks.*count 9/);
  assert.match(manualDesignPrompt("B", 99), /count 10/);
});
