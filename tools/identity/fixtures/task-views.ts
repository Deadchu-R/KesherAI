/** Golden fixtures of the review's diff reader, the failure summary and the handoff words for tests/task_views.rs (K105). Made up. */
import { parseUnifiedDiff } from "../../../packages/shared/src/task-review.js";
import { FAILURE_HINTS, summarizeFailures } from "../../../packages/shared/src/task-failure.js";
import { handoffChainText, handoffPromptHead } from "../../../packages/shared/src/task-handoff.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const diff = [
  "warning: x", "diff --git a/src/a.ts b/src/a.ts", "index 1..2 100644", "--- a/src/a.ts", "+++ b/src/a.ts", "@@ -1 +1,2 @@", "-old", "+new", "+שלום 😀", " same", "",
  "diff --git a/n b/n", "new file mode 100644", "--- /dev/null", "+++ b/n", "@@ -0,0 +1 @@", "+x", "diff --git a/d b/d", "deleted file mode 100644", "--- a/d", "+++ /dev/null", "@@ -1 +0,0 @@", "-x",
  'diff --git "a/q\\t" "b/q\\t"', "Binary files differ", "diff --git a/old name b/new name", "similarity index 100%", "rename from old name", "rename to new name", "diff --git broken", "@@", "+1", "", "",
].join("\n");
for (const text of [diff, diff.replace(/\n/g, "\r\n"), "", "nothing"]) {
  for (const limits of [undefined, { files: 2, patchChars: 12, totalChars: 30 }, { files: 80, patchChars: 17, totalChars: 17 }, { files: 80, patchChars: 25, totalChars: 40 }, { files: 80, patchChars: 500, totalChars: 1 }]) {
    add("diff", { text, limits: limits ?? null }, parseUnifiedDiff(text, limits));
  }
}
add("hints", {}, Object.entries(FAILURE_HINTS).map(([code, h]) => [code, h.side, h.he, h.en]));
const rows = [
  ["a", "codex", "model", "timeout", 5], ["b", "claude", "ours", "privacy-scan", 6], ["c", "codex", "provider", "quota", 7], ["d", "codex", "model", "timeout", 4], ["e", "claude", "provider", "quota", 9],
  ["f", "local", "unknown", "network", 9], ["g", "local", "model", "no-output", 9], ["old", "codex", "user", "stopped-by-user", -900],
].map(([id, runBy, side, code, day], i) => ({ id: id as string, title: i === 0 ? "t".repeat(130) : `task ${id as string}`, runBy: runBy as string, failure: { side, code, ...(i % 2 ? { detail: "d" } : {}), hint: { he: "", en: "" }, at: (day as number) * 86_400_000 } }));
for (const [days, list] of [[7, rows], [30, rows], [7, []]] as const) add("summary", { rows: list.map((r) => ({ id: r.id, title: r.title, runBy: r.runBy, ...r.failure })), days, now: 10 * 86_400_000 }, summarizeFailures(list as never, days, 10 * 86_400_000));
for (const branch of ["kesher/x-partial", "", undefined]) add("head", { note: "left: a\nb", branch: branch ?? null }, handoffPromptHead({ note: "left: a\nb", ...(branch !== undefined ? { branch } : {}) }));
const chain = [{ by: "ghostcli", status: "partial", files: 1 }, { by: "opencode", status: "failed", free: true, files: 3 }, { by: "claude", status: "done", files: 2 }, { by: "codex", status: "deferred-quota" }, { by: "local", status: "skipped" }];
for (const he of [true, false]) for (const list of [chain, chain.slice(0, 1), chain.slice(0, 2)]) add("chain", { chain: list, he }, handoffChainText(list as never, he));
writeGolden("task-views", cases);
