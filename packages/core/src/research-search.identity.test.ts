import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { failuresOf, GROUNDED_COOLDOWN_MS, GROUNDED_DAILY_CAP, NO_SEARCH_START, ResearchSearchError, researchSearch, type ResearchHit } from "./research-search.js";
import { MAX_BATCH, newReports, REPORT_DIR, reportHash, reportPathAllowed, scrubReport, SYNC_GAP_MS, syncDue, syncReports } from "./research-sync.js";

type Answer = { hits: ResearchHit[] } | { error: unknown };
type Step = { query?: string; now?: number; repeats?: number; aborted?: boolean; web: Answer; grounded?: Answer };
type Report = { name: string; text: string };
type Reply = { code: number; out: string };

const hit = { title: "מחקר", url: "https://example.invalid/report", snippet: "תקציר" };
const empty = { hits: [] };
const found = { hits: [hit] };
const now = Date.UTC(2026, 10, 27, 23, 30);

function answer(result: Answer): ResearchHit[] {
  if ("error" in result) throw result.error;
  return result.hits;
}

async function searchCase(steps: Step[]) {
  const calls: Array<[string, string, boolean]> = [];
  let step = steps[0]!;
  const search = researchSearch({
    web: async (query, signal) => { calls.push(["web", query, signal.aborted]); return answer(step.web); },
    grounded: () => step.grounded && (async (query, signal) => {
      calls.push(["grounded", query, signal.aborted]);
      return answer(step.grounded!);
    }),
    redact: (query) => query.replace("[omit]", "[hidden]"),
    now: () => step.now ?? now,
  });
  const results = [];
  for (step of steps) {
    const signal = step.aborted ? AbortSignal.abort() : new AbortController().signal;
    // Send every attempt to the fake, including quota transitions. Record the last result in a repeated step.
    let result: unknown;
    for (let i = 0; i < (step.repeats ?? 1); i++) {
      try { result = { hits: await search(step.query ?? "", signal) }; }
      catch (error) { result = { error: error instanceof ResearchSearchError ? searchError(error) : error }; }
    }
    results.push(result);
  }
  return { results, calls };
}

function searchError(error: ResearchSearchError) {
  return { name: error.name, message: error.message, failures: error.failures };
}

async function syncCase(reports: Report[], replies: Record<string, Reply[]>, author: string[]) {
  const calls: unknown[] = [];
  const used: Record<string, number> = {};
  const file = `${REPORT_DIR}/gemini-a.md`;
  try {
    const commit = await syncReports(async (cwd, args, timeout) => {
      calls.push(["git", cwd, args, timeout ?? null]);
      const command = args[author.every((arg, i) => args[i] === arg) ? author.length : 0]!;
      const index = used[command] ?? 0;
      used[command] = index + 1;
      return replies[command]?.[index] ?? { code: 0, out: command === "diff" ? `${file}\r\n` : command === "rev-parse" ? "abc123\n" : "" };
    }, "worktree", reports, author, async (path, text) => { calls.push(["write", path, text]); });
    return { commit: commit ?? null, calls };
  } catch (error) {
    return { error: (error as Error).message, calls };
  }
}

test("research search and report sync match the Rust fixture", async () => {
  const cases: unknown[] = [];
  const add = (op: string, input: unknown, output: unknown) => cases.push({ op, input, output });
  for (const [op, value] of Object.entries({ NO_SEARCH_START, GROUNDED_DAILY_CAP, GROUNDED_COOLDOWN_MS, REPORT_DIR, SYNC_GAP_MS, MAX_BATCH })) add(op, null, value);
  for (const lines of [[], ["web: לא נמצא", "gemini-search: אין תוצאות"], [""], [12, false, null]]) {
    add("ResearchSearchError", lines, searchError(new ResearchSearchError(lines as string[])));
  }
  for (const error of [null, "", 0, false, {}, [], [null, "עברית"], { message: "תקלה" }, { message: 0 }, { failures: [] }, { failures: ["web: תקלה", ""] }, { failures: [false], message: "fallback" }, { failures: "wrong type", message: null }, { failures: ["עברית", 12] }]) {
    add("failuresOf", error, failuresOf(error));
  }
  for (const steps of [
    [],
    [{ web: found, grounded: empty, query: "מחקר [omit]" }, { web: empty, grounded: found, query: "מחקר [omit]" }],
    [{ web: empty }, { web: { error: { failures: ["one: תקלה", "two: empty"] } }, grounded: empty }, { web: { error: false } }, { web: empty, grounded: { error: 12 } }],
    [{ web: { error: "עצור" }, grounded: found, aborted: true }, { web: empty, grounded: { error: { message: "עצור" } }, aborted: true }],
    [{ web: empty, grounded: { error: { message: "Gemini search: free limit (429)" } } }, { web: empty, grounded: found, now: now + 30 * 60_000 }, { web: empty, grounded: found, now: now + GROUNDED_COOLDOWN_MS }],
    [{ web: empty, grounded: found, repeats: GROUNDED_DAILY_CAP }, { web: empty, grounded: found }, { web: empty, grounded: found, now: now + 30 * 60_000 }, { web: empty, grounded: found, now: now + 24 * 60 * 60_000 }],
  ] satisfies Step[][]) {
    // Grounded failures can append to the web error's own failures array.
    add("researchSearch", structuredClone(steps), await searchCase(steps));
  }

  for (const path of ["", `${REPORT_DIR}/x.md`, `${REPORT_DIR}/.x.md`, `${REPORT_DIR}/a..b.md`, `${REPORT_DIR}/x.md\n`, `${REPORT_DIR}/מחקר.md`, `${REPORT_DIR}/sub/x.md`, `${REPORT_DIR}/x.sh`, `${REPORT_DIR}/a${"b".repeat(120)}.md`, `${REPORT_DIR}/a${"b".repeat(121)}.md`, 12, null]) {
    add("reportPathAllowed", path, reportPathAllowed(path as string));
  }
  for (const args of [[0], [0, 0], [SYNC_GAP_MS - 1, 0], [SYNC_GAP_MS, 0], [12, 13, -1], [0, null, 0], ["עברית", 0], ["12", 2, "10"]]) {
    add("syncDue", args, syncDue(...args as [number, number | undefined, number?]));
  }
  for (const value of ["", "מחקר\n", "🔬\r\n", [0, 255]]) {
    const text = Array.isArray(value) ? Buffer.from(value) : value;
    add("reportHash", value, reportHash(text as string));
  }
  for (const [text, profile] of [["", {}], ["מחקר", {}], ["מחקר", false], ["a [contact] b [contact].", {}], ["מחקר [home]/report.md and /scratch/[account]/report.md", true]] as const) {
    // Materialize fake personal details only in memory.
    const account = ["fixture", "account"].join("-");
    const home = ["", "virtual", "profiles", account].join("/");
    const sample = text.replaceAll("[contact]", () => ["sample", "example.invalid"].join(String.fromCharCode(64)))
      .replaceAll("[home]", home).replaceAll("[account]", account);
    const me = profile === true ? { username: account, home } : profile;
    const result = scrubReport(sample, me as Parameters<typeof scrubReport>[1]);
    add("scrubReport", [text, profile], result);
  }
  const a = { name: "gemini-a.md", text: "מחקר" };
  const b = { name: "gemini-b.md", text: "two" };
  const many = Array.from({ length: MAX_BATCH + 2 }, (_, i) => ({ name: `gemini-${i.toString().padStart(2, "0")}.md`, text: "תקציר" })).reverse();
  for (const [files, sent] of [
    [[], {}], [[a, b], { [a.name]: reportHash(a.text), [b.name]: false }], [[a], false],
    [[{ ...a, text: "\uFEFF " }, { name: "WORK_LIST.md", text: false }, { name: "gemini-מחקר.md", text: "x" }], {}],
    [[...many, b], {}],
    [["a", "A", "a-", "a_", "a.", "a0", "aa", "Aa"].map((name) => ({ ...a, name: `gemini-${name}.md` })), {}],
  ]) {
    add("newReports", [files, sent], newReports(files as Report[], sent as Record<string, string>));
  }
  const fail = (out: string) => ({ code: 1, out });
  for (const [reports, replies, author] of [
    [[], {}, []], [[{ name: "../x.md", text: "" }], {}, []], [[{ name: 12, text: "" }], {}, []],
    [[a, { ...b, text: "שורה\n" }], {}, ["-c", "color.ui=false"]],
    [[a], { fetch: [fail("תקלה".repeat(50))] }, []],
    [[a], { commit: [fail("nothing to commit")] }, []], [[a], { commit: [fail("תקלה")] }, []],
    [[a], { diff: [{ code: 0, out: "  docs/מחקר.md  \n\n" }] }, []], [[a], { diff: [fail("")] }, []],
    [[a], { push: [fail("REJECTED"), fail("fetch first")] }, []],
    [[a], { push: [fail("rejected"), fail("non-fast-forward"), fail("fetch first")] }, []],
    [[a], { push: [fail("תקלה")] }, []],
  ] satisfies Array<[unknown[], Record<string, Reply[]>, string[]]>) {
    add("syncReports", [reports, replies, author], await syncCase(reports as Report[], replies, author));
  }

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("research_search", cases);
  assert.equal(JSON.stringify(readGolden("research_search")), JSON.stringify(cases));
});
