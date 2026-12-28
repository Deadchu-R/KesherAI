/** Golden fixtures of the design queue and the designs' summary list, for tests/design_queue.rs (SD5.3). All made up. */
import { boardsOf, boardsReader, buildDesignQueue, chatDesignSubmission, type DesignQueueProposal, type DesignQueueTask } from "../../../packages/core/src/design-queue.js";
import { canvasIndexItem, listRev, summaryProposal } from "../../../packages/core/src/design-proposals-light.js";
import { boardImageFor, designRules, type BoardRef } from "../../../packages/shared/src/index.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
let seed = 43;
const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
const one = <T>(a: readonly T[]): T => a[rand(a.length)]!;
const some = <T>(a: readonly T[], max: number): T[] => Array.from({ length: rand(max + 1) }, () => one(a));
const add = (fn: string, i: unknown, o: unknown) => cases.push({ fn, i, o: o === undefined ? null : o });

add("rules", null, designRules());
const BASE = "https://deadchu-r.github.io/KesherAI/design/";
const SCREENS = ["Home", "Settings screen", "הגדרות", "X", "Study: cards", "home", ""];
const image = () => ({ viewport: one(["desktop", "phone"]), url: one([`${BASE}a.png`, `${BASE}b.png`, "https://elsewhere.invalid/c.png", ""]) });
const boards = (): BoardRef[] => Array.from({ length: rand(4) }, () => ({ title: one(SCREENS), ...(rand(2) ? { titleEn: one(SCREENS) } : {}), ...(rand(2) ? { route: one(["#/home", "#/settings-screen", ""]) } : {}), images: Array.from({ length: rand(3) }, image) }));
const TITLES = ["0a – autonomy screen", "cat 16: new look", "Design: Home", "עיצוב - הגדרות", "design", "DESIGN — x", "Watch approvals", "study flash cards", "plain thing", "phone app tweak", "Unity editor", "private screen", "עיצוב מחדש", "  two   spaces  "];
const goal = () => one(["", 'Design the screen "Home" now', 'Design the screen "x" then Design the screen "Settings screen"', 'Design the screen "' + "n".repeat(121) + '"', "speed and latency matter", "private words\r\nhere", "w".repeat(2600), "security tests", "remote control"]);
const task = (): DesignQueueTask & { categoryManual?: boolean } => ({
  id: one(["t1", "t2", "t3", "t4", "t5", "rev-p1"]), title: one(TITLES), status: one(["waiting", "queued", "deferred-quota", "done", "running"]),
  ...(rand(2) ? { goal: goal() } : {}), ...(rand(6) ? { kind: "design" } : { kind: "code" }), ...(rand(3) ? {} : { category: one(["0b", "8", "future", "nonsense", "editors"]) as never }), ...(rand(5) ? {} : { categoryManual: !!rand(2) }), ...(rand(3) ? {} : { source: one(["docs/research/x.md", "backlog: study", ""]) }),
});
const proposal = (): DesignQueueProposal => ({
  id: one(["p1", "p2", "p3"]), title: one(TITLES), screen: one(SCREENS), kind: one(["new", "change"] as const), state: one(["new", "accepted", "published", "folder", "changes", "changes", "rejected", "superseded", "closed"]),
  ...(rand(2) ? { note: one(["", "  ", "bigger buttons", "private note", "n".repeat(1300)]) } : {}), ...(rand(2) ? { notes: one(["", "it does a thing"]) } : {}), ...(rand(3) ? { taskId: one(["t1", "t2", "t3", "rev-p1", "rev-p2", "rev-nobody", ""]) } : {}),
});
for (let n = 0; n < 130; n++) {
  const i = { tasks: Array.from({ length: rand(rand(10) ? 6 : 16) }, task), proposals: Array.from({ length: rand(4) }, proposal), ...(rand(3) ? { boards: boards() } : {}), done: some(["t1", "rev-p1", "t4"], 2), ...(rand(3) ? {} : { limit: one([0, 1, 3, 50]) }) };
  add("queue", i, buildDesignQueue({ ...i, leaks: (t) => t.includes("private") }));
}
for (let n = 0; n < 80; n++) {
  const i = { boards: boards(), screen: one([...SCREENS, "settings", "the home page", "  ", "a-b", "#/home"]), viewport: one(["desktop", "phone"] as const) };
  add("image", i, boardImageFor(i.boards, i.screen, i.viewport) ?? null);
}
// Pages and words the sanitizer leaves as they are, so the checked submission shows what was handed to it.
for (let n = 0; n < 80; n++) {
  const id = one(["t1", "rev-p1", "A_b-9"]);
  const title = one([`KesherAI-D#${id} Home`, `** kesherai-d#${id}: Settings screen`, `KesherAI-D#${id} — `, `KesherAI-D#other Home`, `KesherAI-D#${id.toUpperCase()}- ${"s".repeat(130)}`, "Just a title"]);
  const d = { id, title, notes: one(["", "short notes"]), pages: Array.from({ length: rand(5) }, (_, k) => (k === 0 && !rand(6) ? "" : `<main>page ${k}</main>`)) };
  add("chat", d, chatDesignSubmission(d) ?? null);
}
const boardsJson = () => one([null, {}, { groups: 1 }, { groups: [null, {}, { boards: 2 }] }, { groups: [{ boards: [null] }] }, { groups: [{ boards: [1, "x", {}, { title: "a" }, { title: 2, images: [] }] }] }, { groups: [{ boards: boards() }, { boards: [{ title: "a", titleEn: 4, route: null, images: [null, 1, { viewport: "phone" }, image()] }] }] }]);
for (let n = 0; n < 60; n++) {
  const json = boardsJson();
  let out: unknown = null;
  try {
    out = boardsOf(json);
  } catch {
    // A `null` board throws.
  }
  add("boards", json, out);
}
for (let walk = 0; walk < 40; walk++) {
  let now = 1_000_000;
  let answer: { fail: boolean; json: unknown } = { fail: false, json: null };
  let fetched = 0;
  const read = boardsReader(async () => {
    fetched++;
    if (answer.fail) throw new Error("no network");
    return answer.json;
  }, () => now);
  const steps: unknown[] = [];
  for (let n = 0; n < 10; n++) {
    now += one([1000, 599_999, 600_000, 700_000, 3_599_999, 3_600_000, 4_000_000]);
    answer = { fail: rand(3) === 0, json: rand(3) ? { groups: [{ boards: [{ title: `b${n}`, images: [] }] }] } : {} };
    const before = fetched;
    const got = await read();
    steps.push({ now, answer, fetched: fetched - before, got: got ?? null });
  }
  add("reader", null, steps);
}
const long = () => one(["", "short", "x".repeat(299), "y".repeat(301), "z".repeat(700), "ש".repeat(601)]);
for (let n = 0; n < 90; n++) {
  const p: Record<string, unknown> = { id: "d1", title: "T", screen: "Home", state: "new", receivedAt: "2026-12-01T00:00:00Z", render: one(["waiting", "ready", "failed"]), html: "<p>" };
  if (rand(5)) p.notes = long();
  if (rand(2)) p.note = one([long(), null]);
  if (rand(2)) p.renderError = long();
  if (rand(2)) p.renderedAt = "2026-12-02T00:00:00Z";
  if (rand(3) === 0) p.updateOf = one(["d0", ""]);
  if (rand(3) === 0) p.supersededBy = one(["d2", ""]);
  const ahead = one([null, 0, 3]), game = !!rand(2);
  add("light", { p, ahead, game }, { summary: summaryProposal(p as never), index: canvasIndexItem(p as never, ahead ?? undefined, game), rev: listRev(JSON.stringify(p)), body: JSON.stringify(p) });
}
writeGolden("design-queue", cases.map((c) => JSON.parse(JSON.stringify(c), (_k, v) => (typeof v === "string" ? v.replace(/\p{Cs}/gu, "") : v))));
