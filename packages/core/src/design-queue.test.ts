import assert from "node:assert/strict";
import { test } from "node:test";
import { agentDesigns } from "./gemini-agent-chats.js";
import { boardsOf, boardsReader, buildDesignQueue, chatDesignSubmission, type DesignQueueProposal, type DesignQueueTask } from "./design-queue.js";

const task = (id: string, over: Partial<DesignQueueTask> = {}): DesignQueueTask => ({ id, title: `עיצוב: מסך ${id}`, goal: `Design the screen "Screen ${id}" as a board`, kind: "design", status: "queued", ...over });
const proposal = (over: Partial<DesignQueueProposal> = {}): DesignQueueProposal => ({ id: "d-20261201-aaaaaa", title: "Chat A", screen: "Chat", kind: "change", state: "new", ...over });

test("queue: sent-back proposals first, then design tasks in category order; only offerable tasks", () => {
  const q = buildDesignQueue({
    tasks: [task("t1", { category: "3" }), task("t2", { category: "0a" }), task("t3", { status: "running" }), task("t4", { status: "done" }), task("t5", { kind: "code" })],
    proposals: [proposal({ state: "changes", note: "less purple", notes: "cards" })],
  });
  assert.deepEqual(q.designs.map((d) => d.id), ["rev-d-20261201-aaaaaa", "t2", "t1"]);
  assert.match(q.designs[0]!.prompt, /less purple/);
  assert.match(q.designs[0]!.title, /^KesherAI-D#rev-d-20261201-aaaaaa Chat/);
  assert.match(q.ending, /KesherAI design rules/);
  assert.equal(buildDesignQueue({ tasks: [], proposals: [] }).ending, "", "no rules without tasks");
});

test("queue: a task with a waiting or approved proposal is not offered again; a rejected one is", () => {
  const t = [task("t1"), task("t2"), task("t3")];
  const q = buildDesignQueue({ tasks: t, proposals: [proposal({ taskId: "t1", state: "new" }), proposal({ id: "d-20261201-bbbbbb", taskId: "t2", state: "accepted" }), proposal({ id: "d-20261201-cccccc", taskId: "t3", state: "rejected" })] });
  assert.deepEqual(q.designs.map((d) => d.id), ["t3"]);
});

test("queue: a published design or a redo blocks its task; superseded proposals neither block nor get redone", () => {
  const t = [task("t1"), task("t2"), task("t3"), task("t4")];
  const q = buildDesignQueue({ tasks: t, proposals: [
    proposal({ id: "d-20261201-000001", taskId: "t1", state: "published" }),
    proposal({ id: "d-20261201-000002", taskId: "t2", state: "superseded" }),
    proposal({ id: "d-20261201-000003", taskId: "t3", state: "superseded", note: "old note" }),
    // t4's first design was sent back and closed; its redo (rev-…) waits: t4 stays blocked.
    proposal({ id: "d-20261201-000004", taskId: "t4", state: "superseded" }),
    proposal({ id: "d-20261201-000005", taskId: "rev-d-20261201-000004", state: "new" }),
  ] });
  assert.deepEqual(q.designs.map((d) => d.id), ["t2", "t3"]);
});

test("queue: the board picture, done ids and the privacy scan", () => {
  const boards = [{ title: "Screen t1", images: [{ viewport: "desktop", url: "https://deadchu-r.github.io/KesherAI/design/img/t1.png" }, { viewport: "phone", url: "https://deadchu-r.github.io/KesherAI/design/img/t1p.png" }] }];
  const q = buildDesignQueue({ tasks: [task("t1"), task("t2"), task("t3")], proposals: [], boards, done: ["t3"], leaks: (text) => text.includes("Screen t2") });
  assert.deepEqual(q.designs.map((d) => d.id), ["t1"]);
  assert.match(q.designs[0]!.prompt, /img\/t1\.png/);
  assert.match(q.designs[0]!.prompt, /Phone: .*t1p\.png/);
});

test("boards.json: flattened, cached for an hour, a failed read keeps the last good one", async () => {
  const json = { base: "x", groups: [{ boards: [{ title: "Chat", route: "#/chat", images: [{ viewport: "desktop", url: "https://deadchu-r.github.io/KesherAI/design/img/c.png" }] }, { nope: 1 }] }] };
  assert.equal(boardsOf(json).length, 1);
  assert.deepEqual(boardsOf(null), []);
  let now = 0;
  let calls = 0;
  let fail = false;
  const read = boardsReader(async () => {
    calls++;
    if (fail) throw new Error("offline");
    return json;
  }, () => now);
  assert.equal((await read())?.length, 1);
  assert.equal((await read())?.length, 1);
  assert.equal(calls, 1);
  now = 3_700_000;
  fail = true;
  assert.equal((await read())?.length, 1, "kept after a failed read");
  assert.equal(calls, 2);
});

test("boards: an unreachable site is not asked again for ten minutes; now() never waits; callers share one read", async () => {
  const json = { groups: [{ boards: [{ title: "Chat", images: [{ viewport: "desktop", url: "https://deadchu-r.github.io/KesherAI/design/img/c.png" }] }] }] };
  let now = 0;
  let calls = 0;
  let fail = true;
  let release: () => void = () => undefined;
  const read = boardsReader(async () => {
    calls++;
    await new Promise<void>((r) => (release = r));
    if (fail) throw new Error("offline");
    return json;
  }, () => now);
  assert.equal(read.now(), undefined, "nothing yet, and no wait");
  const shared = Promise.all([read(), read()]);
  release();
  assert.deepEqual(await shared, [undefined, undefined]);
  assert.equal(calls, 1, "the background read and both callers shared one fetch");
  now = 300_000;
  assert.equal(await read(), undefined, "no new fetch within ten minutes");
  assert.equal(calls, 1);
  now = 700_000;
  fail = false;
  const p = read();
  release();
  assert.equal((await p)?.length, 1);
  assert.equal(read.now()?.length, 1);
  assert.equal(calls, 2);
});

const page = "<!doctype html><html dir=\"rtl\"><head><style>body{margin:0}</style></head><body><main>שלום</main></body></html>";

test("chat: a design written in an agent's chat is found by its title and id line, with its pages", () => {
  const text = [
    "Schedule this task: run it every day.",
    "Open this link: https://hub.example/g/x/A/design",
    "KesherAI-D#t7 Chat",
    "KESHER-DESIGN-ID: t7",
    "Cards on a calm background.",
    "```html",
    page,
    "```",
    "Variant B",
    "```html",
    page.replace("שלום", "היי"),
    "```",
    "KesherAI-D#t8 Maps",
    "no page here",
  ].join("\n");
  const found = agentDesigns(text);
  assert.equal(found.length, 1, "a design with no page is not one");
  assert.equal(found[0]!.id, "t7");
  assert.equal(found[0]!.pages.length, 2);
  assert.match(found[0]!.notes, /Cards on a calm background/);
  // A page shown as plain lines (no fence) is found too.
  const bare = agentDesigns(["KesherAI-D#t9 Maps", "KESHER-DESIGN-ID: t9", "<!doctype html>", "<html><body><main>x</main></body></html>"].join("\n"));
  assert.equal(bare[0]?.pages.length, 1);
  // A sidebar title equal to the line is not a start.
  assert.equal(agentDesigns("KesherAI-D#t7 Chat\n```html\n" + page + "\n```", new Set(["kesherai-d#t7 chat"])).length, 0);
});

test("chat: the design becomes a checked, sanitized submission linked to its task", () => {
  const sub = chatDesignSubmission({ id: "t7", title: "KesherAI-D#t7 Chat", notes: "n", pages: [page + "<script>x()</script>", page] });
  assert.ok(sub);
  assert.equal(sub.taskId, "t7");
  assert.equal(sub.screen, "Chat");
  assert.equal(sub.variants?.length, 1);
  assert.ok(!sub.html.includes("<script"));
  assert.equal(chatDesignSubmission({ id: "t7", title: "x", notes: "", pages: [] }), undefined);
});
