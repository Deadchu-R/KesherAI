/**
 * Identity cases for the Rust port of research-refill.ts (apps/kesherd/crates/kesher-core/src/research_refill.rs): the
 * cases are built by calling the TypeScript and written to tests/fixtures/research_refill.jsonl with
 * `KESHER_GOLDEN_WRITE=1`; the test always compares each case as `JSON.stringify` text. Made-up data only.
 */
process.env.TZ = "UTC";
import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error the golden helper is plain JavaScript
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import {
  LOOK_AHEAD,
  NEXT_REF,
  REFILL,
  REFILL_DEFAULTS,
  categoryOrder,
  cleanRefill,
  cleanTopic,
  dayOf,
  nextTopicsPrompt,
  openCategoryIds,
  orderCandidates,
  refillDue,
  refillPlan,
  skippedForResearch,
  workListResearch,
  type RefillCandidate,
  type RefillState,
  type TakenTopic,
} from "./research-refill.js";
import type { TaskCategory } from "@kesher/shared";

const NOW = Date.UTC(2026, 11, 29, 12, 0, 0);
const DAY = 86_400_000;

const LIST = [
  "# Work list",
  "## Order of work by whole categories (plan)",
  "0a. **Autonomy loop** ⬜ the self-release",
  "   continues here",
  "1. **Check what shipped** ✅ done",
  "2. **Prompt budget** ⬜ open",
  "3. ✅ **Chat tools** done",
  "10. **Speed work** open",
  "## Research gaps (notes)",
  "- **Voice input** — research came back thin (research first)",
  "- **Split item** First: x. research is missing; split it into 3 small asks (alpha topic; beta (nested; keep) topic; gamma topic)",
  "- ✅ **Done thing** research missing",
  "- 🔨 **Building** research is missing",
  "- (old) note research missing",
  "- **Inbox one** research first, see inbox r-20261229-01",
  "- **עורך תמונות חדש** — research first",
  "- Plain item to redo the research now",
  "- Short (research first)",
  "- Path C:\\Users\\x research first here",
  "  Second line of a plain thing research is missing",
  "* star bullet topic — research missing",
  "",
  "Skipped until their Gemini research arrives: Alpha feature one, Beta feature (a, b) two,",
  "gamma feature three.",
  "",
  "- after a blank",
].join("\n");

const LIST_CRLF = LIST.replace(/\n/g, "\r\n");
const HEBREW_LIST = ["## סדר עבודה", "- **מחקר קול** — research first", "Skipped until its research arrives: נושא ראשון ארוך, נושא שני ארוך."].join("\n");
const DONE_LIST = ["## Order of work by whole categories", "0a. done thing ✅", "1. **One** ⬜", "   ✅ part", "2. second ✅"].join("\n");

const cand = (topic: string, ref: string, source: RefillCandidate["source"], category?: TaskCategory): RefillCandidate => ({ topic, ref, source, ...(category ? { category } : {}) });
const state = (o: Partial<RefillState> = {}): RefillState => ({ ...REFILL_DEFAULTS, next: [], ...o });

const cases: Array<{ fn: string; a: unknown[]; out: unknown }> = [];
const add = (fn: string, a: unknown[], out: unknown) => cases.push({ fn, a, out });

add("consts", [], { REFILL, NEXT_REF, REFILL_DEFAULTS, LOOK_AHEAD });

for (const x of [undefined, null, 5, "x", [], {}, { on: false }, { on: 0 }, { day: "2026-12-29", addedToday: 3, lastCheckAt: 5, next: ["a", " ", "", 4, "b"] }, { day: "2026-12-29\n", addedToday: "4" }, { addedToday: 1.5 }, { addedToday: -2 }, { addedToday: 5000 }, { addedToday: [7] }, { addedToday: true }, { addedToday: null }, { addedToday: "0x10" }, { addedToday: " 6 " }, { addedToday: {} }, { lastCheckAt: "5" }, { lastCheckAt: Number.POSITIVE_INFINITY }, { next: "no" }, { next: Array.from({ length: 25 }, (_, i) => `topic ${i}`) }, { next: ["x".repeat(400), "נושא מחקר"] }]) {
  add("cleanRefill", [x === undefined ? null : x], cleanRefill(x));
}

for (const ms of [0, NOW, NOW + 0.9, Date.UTC(2026, 11, 31, 23, 59, 59), Date.UTC(2028, 1, 29), 1e12]) add("dayOf", [ms], dayOf(ms));
for (const [s, now] of [[state(), NOW], [state({ lastCheckAt: NOW - 3_600_000 }), NOW], [state({ lastCheckAt: NOW - 3_599_999 }), NOW], [state({ lastCheckAt: NOW + 5 }), NOW]] as const) add("refillDue", [s, now], refillDue(s, now));

for (const t of ["", "short", "**Bold** ✅ topic (research first) not built", "תחקור את הנושא החדש הזה", "see C:\\x\\y path", "mail me@example.com now", "a topic for Roee asked", "a ,  b : c ; d . long enough", " — leading dash topic here —", "x".repeat(400), "(r-20261229-01) hello hello world", "topic (note 3.5) remains for use", "see http://localhost:3000 later", "visit /home/x for more", "  spaced   out\ttopic   text ,", "⬜ 🔨 many marks in the topic ✅"]) add("cleanTopic", [t], cleanTopic(t));

for (const l of ["", LIST, LIST_CRLF, HEBREW_LIST, DONE_LIST, "no bullets here"]) {
  add("workListResearch", [l], workListResearch(l));
  add("skippedForResearch", [l], skippedForResearch(l));
  add("categoryOrder", [l], categoryOrder(l));
  add("openCategoryIds", [l], openCategoryIds(l));
}

for (const c of [[], ["Autonomy loop"], ["a", "b", "c", "d", "e"], ["עורך תמונות", "מחקר"], ["x".repeat(400)]]) add("nextTopicsPrompt", [c], nextTopicsPrompt(c));

const open = ["0b", "1", "2", "3", "4"] as TaskCategory[];
const CANDS = [
  cand("Redesign of the home screen layout", "Research gaps", "work-list"),
  cand("Smart watch complications design", "Research gaps", "work-list"),
  cand("Unity scene import checks", "waiting for research", "waiting"),
  cand("Autonomous release gating rules", "Research gaps", "next"),
  cand("עורך תמונות חדש", "Research gaps", "work-list"),
  cand("Plain future thing to look at", "work list", "work-list", "future"),
  cand(nextTopicsPrompt(["Autonomy loop"]), NEXT_REF, "plan"),
  cand("Phone app hub screens research", "inbox", "next", "9"),
];
add("orderCandidates", [[], []], orderCandidates([], []));
add("orderCandidates", [CANDS, []], orderCandidates(CANDS, []));
add("orderCandidates", [CANDS, open], orderCandidates(CANDS, open));
add("orderCandidates", [CANDS, ["0c"]], orderCandidates(CANDS, ["0c"] as TaskCategory[]));

const plan = (p: Parameters<typeof refillPlan>[0]) => add("refillPlan", [p], refillPlan(p));
const base = { waiting: 1, state: state({ day: "2026-12-29", addedToday: 2, lastCheckAt: NOW - 4_000_000 }), now: NOW, candidates: CANDS, taken: [] as TakenTopic[], queueOn: true };
plan(base);
plan({ ...base, openCategories: open });
plan({ ...base, state: state() });
plan({ ...base, state: state({ day: "2026-12-28", addedToday: 7 }) });
plan({ ...base, state: state({ day: "2026-12-29", addedToday: 7 }) });
plan({ ...base, state: state({ day: "2026-12-29", addedToday: 8 }) });
plan({ ...base, waiting: 4 });
plan({ ...base, waiting: 0 });
plan({ ...base, queueOn: false });
plan({ ...base, state: state({ on: false }) });
plan({ ...base, candidates: [] });
plan({ ...base, candidates: [CANDS[6]!] });
plan({ ...base, candidates: [CANDS[6]!, CANDS[0]!] });
plan({ ...base, taken: [{ topic: "Smart watch complications design" }, { topic: "Redesign of the home screen layout", doneAt: NOW - 40 * DAY }, { topic: "Unity scene import checks", doneAt: NOW - 10 * DAY }] });
plan({ ...base, candidates: [cand("Same words topic about the cache budget", "a", "work-list"), cand("topic about the cache budget same words", "b", "work-list"), cand("אותו נושא מחקר חשוב מאוד", "c", "work-list"), cand("אותו נושא מחקר חשוב מאוד!", "d", "work-list")] });
plan({ ...base, candidates: [cand("One two three four five six seven", "a", "work-list")], taken: [{ topic: "one two three four five six seven eight" }] });

test("research-refill identity cases", () => {
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("research_refill", cases);
  const golden = readGolden("research_refill") as unknown[];
  assert.equal(golden.length, cases.length);
  cases.forEach((c, i) => assert.equal(JSON.stringify(golden[i]), JSON.stringify(c), `case ${i} (${c.fn})`));
});
