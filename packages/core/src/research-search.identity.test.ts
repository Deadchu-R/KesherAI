import { test } from "node:test";
import assert from "node:assert/strict";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { GROUNDED_COOLDOWN_MS, GROUNDED_DAILY_CAP, NO_SEARCH_START, failuresOf, researchSearch } from "./research-search.js";
import { MAX_BATCH, REPORT_DIR, SYNC_GAP_MS, newReports, reportHash, reportPathAllowed, scrubReport, syncDue, syncReports } from "./research-sync.js";

const sig = new AbortController().signal;
const HIT = { title: "א", url: "https://a.example/x", snippet: "s" };
const BOTS = ["duckduckgo: Search answered 202.", "bing: Irrelevant results."];

/** One answer of a search: hits, or an error. */
type Answer = { hits?: unknown[]; message?: string; failures?: unknown };
interface Step { at: number; q: string; web: Answer; grounded?: Answer; repeat?: number }

const answer = async (a: Answer) => {
  if (a.hits) return a.hits as never;
  throw Object.assign(new Error(a.message), a.failures === undefined ? {} : { failures: structuredClone(a.failures) });
};

async function searches() {
  const day = Date.UTC(2026, 10, 27, 12);
  const web: Answer = { message: "all", failures: BOTS };
  const steps: Step[] = [
    { at: day, q: "my secret", web: { hits: [HIT] } },
    { at: day, q: "secret secret", web: { hits: [] } },
    { at: day, q: "q", web: { message: "plain" }, grounded: { hits: [] } },
    { at: day, q: "q", web: { message: "m", failures: [1] }, grounded: { message: "Gemini search:  the key was refused" } },
    { at: day, q: "q", web, grounded: { message: "" } },
    { at: day, q: "q", web, grounded: { message: "x4290 is not a limit" } },
    { at: day, q: "q", web, grounded: { message: "gemini SEARCH the free limit is used up (429)." } },
    { at: day + 1000, q: "q", web, grounded: { hits: [HIT] } },
    { at: day + GROUNDED_COOLDOWN_MS + 1, q: "q", web, grounded: { hits: [HIT] }, repeat: GROUNDED_DAILY_CAP },
    { at: day + 24 * 60 * 60_000, q: "שאלה", web, grounded: { message: "RESOURCE_EXHAUSTED" } },
  ];
  let step: Step;
  let toWeb = "";
  const search = researchSearch({
    web: (q) => ((toWeb = q), answer(step.web)),
    grounded: () => (step.grounded ? () => answer(step.grounded!) : undefined),
    redact: (q) => q.replaceAll("secret", "[hidden]"),
    now: () => step.at,
  });
  const out: unknown[] = [];
  for (step of steps) {
    let result: unknown;
    for (let i = 0; i < (step.repeat ?? 1); i++) {
      try {
        result = { hits: await search(step.q, sig) };
      } catch (e) {
        result = { error: (e as Error).message, failures: failuresOf(e) };
      }
    }
    out.push({ name: "search", step, toWeb, result });
  }
  return out;
}

async function syncs() {
  const reports = [{ name: "gemini-a.md", text: "one" }, { name: "gemini-b.md", text: "שתיים\n" }];
  type Reply = { code: number; out: string };
  const scripts: Array<{ why: string; reports: Array<{ name: string; text: string }>; replies: Record<string, Reply> }> = [
    { why: "pushed", reports, replies: { "rev-parse": { code: 0, out: "abc123\n" }, diff: { code: 0, out: `${REPORT_DIR}/gemini-a.md\r\n\n` } } },
    { why: "nothing to commit", reports, replies: { commit: { code: 1, out: "Nothing to commit, working tree clean" } } },
    { why: "commit failed", reports, replies: { commit: { code: 1, out: "x".repeat(400) } } },
    { why: "fetch failed", reports, replies: { fetch: { code: 128, out: "y".repeat(300) } } },
    { why: "stray path", reports, replies: { diff: { code: 0, out: "package.json\nREADME.md\n" } } },
    { why: "diff failed", reports, replies: { diff: { code: 1, out: "" } } },
    { why: "rejected three times", reports, replies: { push: { code: 1, out: "! [rejected] non-fast-forward" } } },
    { why: "push refused", reports, replies: { push: { code: 1, out: "denied" } } },
    { why: "no reports", reports: [], replies: {} },
    { why: "bad name", reports: [{ name: "../x.md", text: "x" }], replies: {} },
  ];
  const out: unknown[] = [];
  for (const s of scripts) {
    const calls: unknown[] = [];
    const git = async (_cwd: string, args: string[], timeout?: number) => {
      calls.push([args, timeout ?? null]);
      const key = args.includes("commit") ? "commit" : args[0]!;
      return s.replies[key] ?? { code: 0, out: "" };
    };
    const write = async (path: string, text: string) => void calls.push([path, text]);
    let result: unknown;
    try {
      result = { commit: (await syncReports(git, "/wt", s.reports, ["-c", "user.name=n"], write)) ?? null };
    } catch (e) {
      result = { error: (e as Error).message };
    }
    out.push({ name: "sync", why: s.why, reports: s.reports, replies: s.replies, calls, result });
  }
  return out;
}

async function cases(): Promise<unknown[]> {
  const out: unknown[] = [{ name: "constants", value: [NO_SEARCH_START, GROUNDED_DAILY_CAP, GROUNDED_COOLDOWN_MS, REPORT_DIR, SYNC_GAP_MS, MAX_BATCH] }];
  out.push(...(await searches()));
  for (const path of ["gemini-a.md", "a.md", "_a.md", "a..md", "sub/a.md", "../a.md", "a.sh", "a.MD", "א.md", "a.md\n", "", `${"a".repeat(121)}.md`, `${"a".repeat(122)}.md`].map((n) => `${REPORT_DIR}/${n}`).concat("packages/a.md", "")) {
    out.push({ name: "path", path, allowed: reportPathAllowed(path) });
  }
  for (const [now, last, gap] of [[1000, null, null], [1000 + SYNC_GAP_MS - 1, 1000, null], [1000 + SYNC_GAP_MS, 1000, null], [5, 1, 4], [4, 1, 4]] as const) {
    out.push({ name: "due", now, last, gap, due: syncDue(now, last ?? undefined, gap ?? undefined) });
  }
  for (const text of ["", "one", "שלום", "x".repeat(1000)]) out.push({ name: "hash", text, hash: reportHash(text) });
  const me = { username: "JohnDoe", home: "C:\\Users\\JohnDoe" };
  for (const [text, who] of [["Mail someone.name+x@example.co.il, a@b and a@@b.c.", me], ["C:\\Users\\JohnDoe\\proj and /home/jdoe/x, JohnDoe; /home/user/x", me], ["שלום x@y.z בלי", {}], ["", {}]] as const) {
    out.push({ name: "scrub", text, who, out: scrubReport(text, who) });
  }
  const names = ["gemini-b.md", "gemini-a.md", "gemini-A.md", "gemini-a_1.md", "gemini-a-1.md", "gemini-a.1.md", "gemini-a10.md", "gemini-a2.md", "gemini-e.md", "gemini bad.md", "RESEARCH_LOG.md"];
  const files = names.map((name) => ({ name, text: name === "gemini-e.md" ? "  \n" : `t ${name}` }));
  const sent = { "gemini-b.md": reportHash("t gemini-b.md"), "gemini-a.md": "old" };
  const many = Array.from({ length: MAX_BATCH + 2 }, (_, i) => ({ name: `gemini-r${String(i).padStart(3, "0")}.md`, text: `t${i}` }));
  for (const [list, done] of [[files, sent], [many, {}]] as const) out.push({ name: "new", files: list, sent: done, out: newReports(list, done) });
  out.push(...(await syncs()));
  return out;
}

test("research search and sync: the cases the Rust port replays", async () => {
  const now = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("research_search", now);
  assert.deepEqual(readGolden("research_search").map((c) => JSON.stringify(c)), now.map((c) => JSON.stringify(c)));
});
