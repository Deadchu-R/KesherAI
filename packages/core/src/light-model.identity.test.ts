import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import {
  INPUT_CHARS, LIGHT_PER_HOUR, REWRITE_MIN_WORDS, LightCeiling, LightJobs,
  cleanQuery, cleanTags, cleanTitle, lightJob, lightSwitchOn, worthRewriting,
  type LightKind, type LightSettings,
} from "./light-model.js";

const cleaners = { title: cleanTitle, tags: cleanTags, query: cleanQuery, rewrite: worthRewriting };
const examples = {
  title: [
    'Title: "Planning a trip to Rome."\nmore', "**תכנון טיול לרומא**", "x".repeat(100), "  \n ", "",
    12, null, "\uFEFF\r\nTiTle： > ‘שלום\tעולם。’\r\nignored", "😀", "#a.",
    "tagſ: Keep this", "title: ⁠\u0085text", "**Title: nested**",
  ],
  tags: [
    "#Travel, rome, Travel, a, food, wine, history, art", "x".repeat(40), "", [],
    "Tags: #שלום،עברית;שלום, #רומא\r\nignored", "Tags: Aß, İSTANBUL, ΟΣ, ος, AA", "😀".repeat(12) + "," + "😀".repeat(13),
  ],
  query: [
    'Query: "rome museums opening hours"', "q".repeat(300), "", { query: "text" },
    "Query: \"איך מגיעים לירושלים?\"\nignored", "Q\rR", "a",
  ],
  rewrite: [
    "rome museums", "what did the lecture say about the french revolution causes", "מה אמרו בהרצאה על הסיבות למהפכה הצרפתית",
    "", false, "a b c d e", " a\uFEFFb\tc\nd\u00A0e\u2028f ", "a\u0085b c d e f",
  ],
};

interface JobStep {
  kind: LightKind;
  text: string;
  now?: number;
  settings?: LightSettings;
  model?: boolean;
  game?: boolean | "error";
  answer?: string;
  reject?: boolean;
  defaultSignal?: boolean;
}

const signal = new AbortController().signal;

async function runSteps(steps: JobStep[], limit?: number) {
  let step = steps[0]!;
  const calls: { system: string; user: string; signal: boolean }[] = [];
  const ask = async (request: { system: string; user: string; signal: AbortSignal }) => {
    calls.push({ system: request.system, user: request.user, signal: step.defaultSignal ? request.signal instanceof AbortSignal && request.signal !== signal : request.signal === signal });
    if (step.reject) throw new Error("down");
    return step.answer;
  };
  const now = () => step.now ?? 0;
  const ceiling = new LightCeiling(limit, now);
  const jobs = new LightJobs({
    ask: () => step.model === false ? undefined : ask,
    settings: () => step.settings,
    gameRunning: async () => {
      if (step.game === "error") throw new Error("unreadable");
      return step.game ?? false;
    },
    now,
  });
  const results = [];
  for (step of steps) {
    const { kind, text } = step;
    const stop = step.defaultSignal ? undefined : signal;
    const call = { ask, ceiling, text, signal };
    const output = limit === undefined
      ? await (kind === "tags" ? jobs.run(kind, text, stop) : jobs.run(kind, text, stop))
      : await (kind === "tags" ? lightJob({ ...call, kind }) : lightJob({ ...call, kind }));
    results.push({
      output: output ?? null,
      ...(limit === undefined ? { skip: jobs.lastSkip ?? null, used: jobs.usedThisHour() } : {}),
      calls: calls.splice(0),
    });
  }
  return results;
}

test("light_model matches the TypeScript golden cases", async () => {
  const cases: unknown[] = [{ op: "constants", expected: [INPUT_CHARS, LIGHT_PER_HOUR, REWRITE_MIN_WORDS] }];
  for (const op of ["title", "tags", "query", "rewrite"] as const) {
    for (const input of examples[op]) {
      try {
        cases.push({ op, input, expected: cleaners[op](input as string) ?? null });
      } catch (error) {
        assert.ok(error instanceof TypeError);
        cases.push({ op, input, expected: { error: error.name } });
      }
    }
  }
  const switches: [unknown, LightKind][] = [
    [null, "title"], [{ on: true }, "tags"], [{ tags: true }, "tags"], [{ tags: true }, "query"],
    [{ query: true }, "query"], [{ on: true }, "title"], [{ on: "true", tags: 1 }, "tags"],
    [{ on: "true" }, "title"], ["שלום", "query"], [{}, "query"],
  ];
  for (const [settings, kind] of switches) {
    cases.push({ op: "switch", settings, kind, expected: lightSwitchOn((settings ?? undefined) as LightSettings | undefined, kind) });
  }
  for (const [limit, times] of [
    [2, [0, 0, 0, 3_599_999, 3_600_000, 3_600_000]], [0, [0]], [1.5, [0, 100, 101, 3_600_000, 3_600_001]],
    [null, Array.from({ length: 31 }, () => 0)],
  ] as const) {
    let now = 0;
    const ceiling = new LightCeiling(limit ?? undefined, () => now);
    cases.push({ op: "ceiling", limit, times, expected: times.map((time) => { now = time; return ceiling.take(); }) });
  }

  const direct: [number, JobStep[]][] = [
    [5, [
      { kind: "title", text: "hello" }, { kind: "query", text: "hello", reject: true },
      { kind: "tags", text: "z".repeat(1501), answer: "aa, bb" }, { kind: "tags", text: "שלום", answer: "x" },
      { kind: "title", text: "hello", answer: "" },
    ]],
    [1, [
      { kind: "title", text: "\uFEFF\r\n", answer: "unused" },
      { kind: "title", text: " hello ", answer: "A title" },
      { kind: "title", text: "hello", answer: "unused" },
      { kind: "query", text: "א".repeat(1500) + "x", answer: "Query: חיפוש בעברית", now: 3_600_000 },
    ]],
  ];
  for (const [limit, steps] of direct) {
    cases.push({ op: "job", limit, steps, expected: await runSteps(steps, limit) });
  }

  const settings = { tags: true, query: true, perHour: 2 };
  const tags: JobStep = { kind: "tags", text: "a trip to rome", settings, answer: "Rome, Food, Wine" };
  const title: JobStep = { kind: "title", text: "שלום עולם", settings: { on: true, perHour: 1 }, answer: "A title" };
  const sequences: JobStep[][] = [
    [
      { ...tags, settings: {} }, { ...tags, model: false }, { ...tags, game: true }, tags,
      { ...tags, kind: "query", text: "where to eat in rome near the colosseum tonight" }, { ...tags, text: "again" },
    ],
    [{ ...title, game: "error" }, { ...title, settings: { on: true }, defaultSignal: true }],
    [title, title, { ...title, settings: { on: true, perHour: 2 }, now: 10 },
      { ...title, settings: { on: true, perHour: 2 }, now: 10 },
      { ...title, settings: { on: true, perHour: 2 }, now: 3_600_000 },
      { ...title, settings: { on: true, perHour: 2 }, now: 3_600_010 },
    ],
    [{ ...title, text: "" }, title, { ...title, reject: true, now: 3_600_000 },
      { ...title, settings: { on: true, perHour: 0 }, now: 3_600_001 },
    ],
  ];
  for (const steps of sequences) {
    cases.push({ op: "jobs", steps, expected: await runSteps(steps) });
  }

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("light_model", cases);
  assert.deepEqual(readGolden("light_model").map((row) => JSON.stringify(row)), cases.map((row) => JSON.stringify(row)));
});

// The crate-wide golden test needs every fixture to fit a Rust string, so cuts through an emoji are pinned here
// and in tests/light_model.rs. TypeScript keeps half a surrogate pair; as UTF-8 it is U+FFFD, which Rust holds.
test("a cut through an emoji matches the Rust text once written as UTF-8", async () => {
  const utf8 = (text: string | undefined) => Buffer.from(text ?? "").toString();
  const title = cleanTitle("x".repeat(56) + "😀abcdef");
  assert.equal(title, `${"x".repeat(56)}\ud83d…`);
  assert.equal(utf8(title), `${"x".repeat(56)}\ufffd…`);
  assert.equal(utf8(cleanQuery("q".repeat(159) + "😀x")), `${"q".repeat(159)}\ufffd`);
  let user = "";
  await lightJob({ ask: async (request) => { user = request.user; return ""; }, ceiling: new LightCeiling(), kind: "query", text: "א".repeat(1499) + "😀", signal });
  assert.equal(utf8(user), `${"א".repeat(1499)}\ufffd`);
});
