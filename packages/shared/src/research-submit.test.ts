import { test } from "node:test";
import assert from "node:assert/strict";
import { packResearch, parseResearchSubmission, RESEARCH_LIMITS, researchKey, tasksFromReport, unpackResearch } from "./research-submit.js";

const good = () => ({
  title: "  Voice   modes in chat apps ",
  report_markdown: "# Voice\n\nWhat each app does.\u0007",
  sources: [{ title: "Docs", url: "https://example.com/a" }, { title: "", url: "http://example.org/b" }],
  tasks: [{ size: "S", task: "Add a push-to-talk key", done_check: "Holding Space records" }],
  language_and_weight: "Rust for the audio loop.",
});

test("a valid submission is cleaned: one-line title, no control characters, a source without a title takes its address", () => {
  const r = parseResearchSubmission(good());
  assert.ok(r.ok);
  assert.equal(r.value.title, "Voice modes in chat apps");
  assert.ok(!r.value.report_markdown.includes("\u0007"));
  assert.equal(r.value.sources[1]!.title, "http://example.org/b");
  assert.equal(r.value.tasks[0]!.size, "S");
  assert.equal(r.value.language_and_weight, "Rust for the audio loop.");
});

test("every field is checked; nothing is cut silently", () => {
  const bad = (over: Record<string, unknown>) => parseResearchSubmission({ ...good(), ...over });
  assert.match((bad({ title: "" }) as { error: string }).error, /title/);
  assert.match((bad({ title: "x".repeat(RESEARCH_LIMITS.titleChars + 1) }) as { error: string }).error, /longer/);
  assert.match((bad({ report_markdown: "x".repeat(RESEARCH_LIMITS.reportChars + 1) }) as { error: string }).error, /shorten/);
  assert.match((bad({ sources: [{ title: "x", url: "javascript:alert(1)" }] }) as { error: string }).error, /http/);
  assert.match((bad({ sources: [{ title: "x", url: "https://u:p@example.com" }] }) as { error: string }).error, /http/);
  assert.match((bad({ tasks: [{ size: "XL", task: "t", done_check: "" }] }) as { error: string }).error, /S, M or L/);
  assert.match((bad({ tasks: Array.from({ length: RESEARCH_LIMITS.tasks + 1 }, () => ({ size: "S", task: "t", done_check: "" })) }) as { error: string }).error, /At most/);
  assert.match((bad({ run_command: "rm -rf /" }) as { error: string }).error, /Unknown field/);
  assert.equal(parseResearchSubmission(null).ok, false);
  assert.equal(parseResearchSubmission({ ...good(), sources: undefined }).ok, false);
});

test("pack and unpack: a big report goes in several parts and comes back the same; broken parts give nothing", async () => {
  const r = parseResearchSubmission({ ...good(), report_markdown: Array.from({ length: 4000 }, (_, i) => `Line ${i} ${Math.sin(i).toString(36)}`).join("\n") });
  assert.ok(r.ok);
  const parts = await packResearch(r.value);
  assert.ok(parts && parts.length > 1, "more than one part");
  assert.ok(parts.every((p) => p.length <= RESEARCH_LIMITS.partChars));
  assert.deepEqual(await unpackResearch(parts), r.value);
  assert.equal(await unpackResearch(parts.slice(1)), undefined);
  assert.equal(await unpackResearch(["not base64!"]), undefined);
});

test("the dedupe key ignores the title's case, not the report", async () => {
  const a = await researchKey({ title: "Voice", report_markdown: "r" });
  assert.equal(a, await researchKey({ title: "VOICE", report_markdown: "r" }));
  assert.notEqual(a, await researchKey({ title: "Voice", report_markdown: "r2" }));
  assert.match(a, /^[0-9a-f]{64}$/);
});

test("tasksFromReport: the submission's own tasks first, else the report's task lines with their checks", () => {
  const withTasks = parseResearchSubmission({ ...good(), tasks: [{ size: "M", task: "Build the panel", done_check: "it opens" }] });
  assert.ok(withTasks.ok);
  assert.deepEqual(tasksFromReport(withTasks.value), [{ size: "M", task: "Build the panel", done_check: "it opens" }]);

  const report = [
    "# Report",
    "",
    "Findings go here.",
    "",
    "## Tasks",
    "",
    "- S: Add the button (done when: it works)",
    "- M — Wire the panel — How to check: it opens",
    "- **L** — Rework the flow — Done when: it passes",
    "- S: Add the button (done when: it works)",
  ].join("\n");
  const parsed = parseResearchSubmission({ ...good(), report_markdown: report, tasks: [] });
  assert.ok(parsed.ok);
  assert.deepEqual(tasksFromReport(parsed.value), [
    { size: "S", task: "Add the button", done_check: "it works" },
    { size: "M", task: "Wire the panel", done_check: "it opens" },
    { size: "L", task: "Rework the flow", done_check: "it passes" },
  ]);
});
