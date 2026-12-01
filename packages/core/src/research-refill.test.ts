import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { categoryRank } from "@kesher/shared";
import { GeminiReader } from "./gemini-reader.js";
import { categoryOrder, cleanRefill, cleanTopic, dayOf, nextTopicsPrompt, openCategoryIds, orderCandidates, REFILL, REFILL_DEFAULTS, refillDue, refillPlan, skippedForResearch, workListResearch, type RefillCandidate } from "./research-refill.js";

const H = 3_600_000;
const NOW = Date.parse("2026-11-30T12:00:00");
const c = (topic: string, source: RefillCandidate["source"] = "work-list"): RefillCandidate => ({ topic, ref: "x", source });
const WORDS = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliet", "kilo", "lima"];
const many = (n: number) => Array.from({ length: n }, (_, i) => c(`${WORDS[i]} ${WORDS[(i + 3) % 12]} ${WORDS[(i + 7) % 12]} research question`));
const st = (over = {}) => ({ ...cleanRefill(REFILL_DEFAULTS), ...over });

const LIST = `# Work list

1. ⬜ Gemini prompt-generator kinds "code" and "design" (no new research needed: internal).
Skipped until their Gemini research arrives: GitHub sign-in from the browser (OAuth device flow), shared travel key
service (Travelpayouts terms), phone's own model.

## Order of work by whole categories (Roee 28.11 11:42)
1. **Check what shipped today** (0.6.511): chat checks re-run.
   - ✅ done sub item
5. **Task dispatcher on the CPU + its chat** (research r-20261128-06), with the phone model as the organizer.
8. **Every Claude connector and plugin** (research r-20261128-07): remote MCP with OAuth, .mcpb, Claude Code plugins.
   Research r-20261129-05 (Gemini, 29.11) came back thin (no tasks, weak sources): redo on Antigravity with Roee's Run tap,
   or split it into 3 small asks (remote MCP OAuth for a desktop client; .mcpb; Claude Code plugin layout).

## Backlog: Editors and media
- ⬜ Picture editor to Photoshop and Affinity level: layers, masks, AI tools (research first) not built
- ✅ 3D editor to Blender level (research first) built
- 🔨 Research first: inbox r-20261128-07 (what Claude supports exactly).
- ⬜ Live co-editing of one scene; research first (Unreal Multi-User, Figma) — inbox r-20261128-09 already asked.
- ⬜ Plain item with no research note.
`;

test("work-list parser: (research first) and thin/redo items, split asks, done and in-progress left out, no owner name", () => {
  const got = workListResearch(LIST);
  assert.deepEqual(got.map((x) => x.topic), [
    "Every Claude connector and plugin: remote MCP OAuth for a desktop client",
    "Every Claude connector and plugin: .mcpb",
    "Every Claude connector and plugin: Claude Code plugin layout",
    "Picture editor to Photoshop and Affinity level: layers, masks, AI tools",
  ]);
  assert.equal(got[0]!.ref, "Order of work by whole categories");
  assert.equal(got[3]!.ref, "Backlog: Editors and media");
  assert.ok(got.every((x) => !/Roee/.test(x.topic)));
});

test("waiting-for-research line: one topic each, over two lines, commas in brackets kept", () => {
  assert.deepEqual(skippedForResearch(LIST).map((x) => x.topic), ["GitHub sign-in from the browser (OAuth device flow)", "shared travel key service (Travelpayouts terms)", "phone's own model"]);
});

test("category order: open bold categories in order; the next-topics prompt names them", () => {
  assert.deepEqual(categoryOrder(LIST), ["Check what shipped today", "Task dispatcher on the CPU + its chat", "Every Claude connector and plugin"]);
  const p = nextTopicsPrompt(categoryOrder(LIST));
  assert.match(p, /^What to research next — pick the next research topics/);
  assert.match(p, /Check what shipped today; Task dispatcher/);
  assert.ok(p.length <= 300);
});

test("cleanTopic: private text (paths, emails, the owner's name) gives nothing", () => {
  assert.equal(cleanTopic("Read C:\\Users\\someone\\notes for the plan"), "");
  assert.equal(cleanTopic("mail a@b.com about the release"), "");
  assert.equal(cleanTopic("Look at /home/someone/project setup"), "");
  assert.equal(cleanTopic("**Phone & hub** (Roee 22.11) sync"), "Phone & hub sync");
});

test("refill thresholds: nothing at 4+ waiting, fills to 6 below, nothing when off or the agents are off", () => {
  const cands = many(10);
  assert.equal(refillPlan({ waiting: 4, state: st(), now: NOW, candidates: cands, taken: [], queueOn: true }).add.length, 0);
  assert.equal(refillPlan({ waiting: 3, state: st(), now: NOW, candidates: cands, taken: [], queueOn: true }).add.length, 3);
  const r = refillPlan({ waiting: 0, state: st(), now: NOW, candidates: cands, taken: [], queueOn: true });
  assert.equal(r.add.length, REFILL.fill);
  assert.equal(r.state.addedToday, REFILL.fill);
  assert.equal(r.state.lastCheckAt, NOW);
  assert.equal(refillPlan({ waiting: 0, state: st({ on: false }), now: NOW, candidates: cands, taken: [], queueOn: true }).add.length, 0);
  assert.equal(refillPlan({ waiting: 0, state: st(), now: NOW, candidates: cands, taken: [], queueOn: false }).add.length, 0);
});

test("daily cap: at most 8 a day, a new day starts again; hourly due", () => {
  const cands = many(10);
  const day = dayOf(NOW);
  assert.equal(refillPlan({ waiting: 0, state: st({ day, addedToday: 6 }), now: NOW, candidates: cands, taken: [], queueOn: true }).add.length, 2);
  assert.equal(refillPlan({ waiting: 0, state: st({ day, addedToday: 8 }), now: NOW, candidates: cands, taken: [], queueOn: true }).add.length, 0);
  const next = refillPlan({ waiting: 0, state: st({ day: "2026-11-29", addedToday: 8 }), now: NOW, candidates: cands, taken: [], queueOn: true });
  assert.deepEqual([next.add.length, next.state.day, next.state.addedToday], [6, day, 6]);
  assert.equal(refillDue(st(), NOW), true);
  assert.equal(refillDue(st({ lastCheckAt: NOW - H + 1 }), NOW), false);
  assert.equal(refillDue(st({ lastCheckAt: NOW - H }), NOW), true);
});

test("dedupe: waiting and library topics, done in the last 30 days, and each other; older done comes back", () => {
  const cands = [c("Picture editor to Photoshop and Affinity level"), c("Photoshop and Affinity level picture editor"), c("Remote MCP OAuth for a desktop client"), c("Claude Code plugin layout and its manifest"), c("Sound editor at DAW level with instruments")];
  const taken = [
    { topic: "remote mcp oauth desktop client" },
    { topic: "Claude Code plugin layout and its manifest", doneAt: NOW - 10 * 86_400_000 },
    { topic: "Sound editor at DAW level with instruments", doneAt: NOW - 40 * 86_400_000 },
  ];
  const r = refillPlan({ waiting: 0, state: st(), now: NOW, candidates: cands, taken, queueOn: true });
  assert.deepEqual(r.add.map((x) => x.topic), ["Picture editor to Photoshop and Affinity level", "Sound editor at DAW level with instruments"]);
});

test("the what-to-research-next prompt only when nothing else is left", () => {
  const plan = c(nextTopicsPrompt(["A category"]), "plan");
  assert.deepEqual(refillPlan({ waiting: 0, state: st(), now: NOW, candidates: [c("Picture editor to Photoshop level"), plan], taken: [], queueOn: true }).add.map((x) => x.source), ["work-list"]);
  assert.deepEqual(refillPlan({ waiting: 0, state: st(), now: NOW, candidates: [plan], taken: [], queueOn: true }).add.map((x) => x.source), ["plan"]);
});

test("cleanRefill: defaults on, bad values dropped", () => {
  assert.deepEqual(cleanRefill(undefined), { on: true, day: "", addedToday: 0, next: [] });
  assert.deepEqual(cleanRefill({ on: false, day: "bad", addedToday: -3, lastCheckAt: "x", next: ["a", 3, ""] }), { on: false, day: "", addedToday: 0, next: ["a"] });
});

test("the reader refills the queue from the work list when the agents are on, within the cap, and shows it", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-refill-"));
  let now = NOW;
  const reader = new GeminiReader({ file: join(root, "gemini-reader.json"), dataDir: root, pane: () => false, read: async () => undefined, cpuAsk: () => undefined, gpuAsk: () => undefined, notify: () => undefined, record: async () => undefined, now: () => now });
  try {
    await mkdir(join(root, "gemini-research"), { recursive: true });
    await writeFile(join(root, "gemini-research", "WORK_LIST.md"), LIST);
    await reader.makePrompt({ topic: "Picture editor to Photoshop and Affinity level: layers, masks, AI tools" });
    assert.equal(await reader.refill(), 0, "agents off: nothing is made");
    let v = await reader.configureAgents({ on: true });
    // 1 waiting → 5 new: the 3 connector asks (the picture editor already waits), then the 2 waiting-for-research ones.
    assert.equal(v.queue.length, REFILL.fill);
    assert.ok(v.queue.some((q) => /^KesherAI#\d+ Every Claude connector/.test(q.title)));
    // Served by category (0a → … → future), not in the order they were made.
    const ranks = v.queue.map((q) => categoryRank(q.category));
    assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b));
    assert.deepEqual([v.refill.on, v.refill.addedToday, v.refill.dailyCap], [true, 5, 8]);
    assert.ok(v.queue.every((q) => !/Roee/.test(q.topic)));
    v = await reader.configureAgents({ refill: false });
    assert.equal(v.refill.on, false);
    now += H;
    assert.equal(await reader.refill(), 0, "off: nothing more");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("openCategoryIds: the open categories in order; a category with ✅ and no ⬜ is closed", () => {
  const list = [
    "## Order of work by whole categories (Roee)",
    "0a. **Autonomy**: loop",
    "0b. **Remote control**",
    "   - ✅ done part",
    "   - ⬜ real device check",
    "0c. **Watch**",
    "   - ✅ light path",
    "1. **Check what shipped**",
    "2. **Like Claude**, finished",
    "   - ✅ everything",
    "4. **Live scene view**",
    "## Other section",
    "5. not a category here",
  ].join("\n");
  assert.deepEqual(openCategoryIds(list), ["0a", "0b", "1", "4"]);
});

test("orderCandidates: blocked-on-research first, then the open window by category, the plan prompt last", () => {
  const c = (topic: string, source: RefillCandidate["source"], category?: RefillCandidate["category"]): RefillCandidate => ({ topic, ref: "x", source, ...(category ? { category } : {}) });
  const cands = [
    c("Image editor selection tools research", "work-list"),
    c("Travel price calendar research", "work-list"),
    c("What to research next", "plan"),
    c("Autonomy loop research", "work-list", "0a"),
    c("Dispatcher chat research", "waiting", "5"),
    c("Remote control trackpad research", "work-list", "0b"),
  ];
  const out = orderCandidates(cands, ["0a", "0b", "1", "4", "5", "7"]);
  assert.deepEqual(out.map((x) => x.topic), [
    "Dispatcher chat research", // blocked work waiting for it: top
    "Autonomy loop research", // the window: 0a, 0b, 1 (then the others)
    "Remote control trackpad research",
    "Travel price calendar research", // category 7: after the window
    "Image editor selection tools research", // editors: last of the rest
    "What to research next",
  ]);
  assert.equal(out.find((x) => x.topic.startsWith("Image"))!.category, "editors", "a candidate without a category is classified");
});

test("refillPlan: with open categories the topics made are the current category's and the next ones first", () => {
  const cands: RefillCandidate[] = [
    { topic: "Image editor selection tools research", ref: "x", source: "work-list" },
    { topic: "Remote control multi-monitor trackpad research", ref: "x", source: "work-list" },
    { topic: "Autonomy self-release research", ref: "x", source: "work-list" },
  ];
  const r = refillPlan({ waiting: 3, state: { ...REFILL_DEFAULTS }, now: Date.parse("2026-12-01T10:00:00Z"), candidates: cands, taken: [], queueOn: true, openCategories: ["0a", "0b"] });
  assert.deepEqual(r.add.map((a) => a.category), ["0a", "0b", "editors"]);
});
