import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import {
  addToWorkList, cleanSettings, DEFAULT_OUTPUT_RULE, logEntry, pickAsk, planFileText, READER_DEFAULTS, researchFileText,
  submissionTasks, submissionText, taskLine, WORK_LIST_HEADING,
} from "./gemini-reader.js";

test("gemini reader part 6: Rust identity fixture", () => {
  const h = WORK_LIST_HEADING;
  const lists = ["", "# Work\n\n- a  \n\n", `# W\n\n${h}\n\n- old\n`, `# W\n${h}\n- old\n\n## Next\n- n\n`, `${h}\n- at the top`, `x\n${h} more\n- old\n## B`];
  const sources = [{ title: "A [b] c", url: "https://a.example" }, { title: "שלום", url: "https://b.example" }];
  const tasks = [{ size: "S", task: "Do it for me@example.com", done_check: "it works" }, { size: "L", task: "x".repeat(450), done_check: "" }];
  const subs = [
    { report_markdown: "  Report at /home/dana/a  ", sources, tasks, language_and_weight: " Rust, small " },
    { report_markdown: "r", sources: [], tasks: [], language_and_weight: "" },
    { report_markdown: "", sources: [], tasks: Array.from({ length: 30 }, (_, i) => ({ size: "M", task: `t${i}` })) },
  ];
  const item = { title: "One", size: "M" as const, category: "ui", why: "because" };
  const raws: unknown[] = [
    null, 3, "x", [], {}, { on: true, planOn: false, notifyOn: false, intervalHours: 5.5, prefix: "  \u200fמחקר:  ", planPrefix: "p".repeat(80), megaTail: 7.5 },
    { on: "yes", intervalHours: "100", prefix: "   ", planPrefix: 4, megaTail: "1", targetDir: "  /data/research  " },
    { intervalHours: 0.4, megaTail: 999, targetDir: "relative/dir", megaChatIds: ["a_b-1", "a_b-1", "bad id", 5, "x".repeat(65), ...Array.from({ length: 60 }, (_, i) => `c${i}`)] },
    { intervalHours: null, megaTail: null, targetDir: "/a/../b", megaChatIds: "a" }, { intervalHours: true, megaTail: [8], targetDir: "/a\u0001b" }, { intervalHours: -2, targetDir: "" },
  ];
  const kept = { ...READER_DEFAULTS, intervalHours: 7, targetDir: "/kept", megaChatIds: ["k"], megaTail: 12 };
  const vias = [undefined, "connector", "reader-agent"] as const;
  const cases = [
    { kind: "texts", result: [WORK_LIST_HEADING, DEFAULT_OUTPUT_RULE] },
    ...lists.flatMap((list) => [[], ["- n1", "- n2"]].map((lines) => ({ kind: "workList", list, lines, result: addToWorkList(list, lines) }))),
    ...[undefined, "", "KesherAI#3"].map((id) => ({ kind: "taskLine", id: id ?? null, result: taskLine({ title: "T", size: "S", category: "ui" }, "2026-01-02", "f.md", id) })),
    ...vias.map((via) => ({
      kind: "files", via: via ?? null,
      result: [researchFileText("T", "2026-01-02", "\n body \n", via), logEntry("T", "2026-01-02", "f.md", [], 0, undefined, via),
        logEntry("T", "2026-01-02", "f.md", ["https://a.example", "https://b.example"], 2, { id: 4, ref: "t1" }, via), logEntry("T", "d", "f", [], 1, { id: 5, ref: "" }, via)],
    })),
    ...subs.map((sub) => ({ kind: "submission", sub, result: [submissionText(sub as never), submissionTasks(sub as never)] })),
    ...[[], [item, { ...item, why: "" }]].flatMap((items) => (["cpu", "gpu"] as const).map((model) => ({ kind: "plan", items, model, result: planFileText({ date: "2026-01-02", title: "T", model, items }) }))),
    ...[[true, true], [false, true], [true, false], [false, false]].map(([cpu, gpu]) => {
      const ask = async (): Promise<string> => "";
      return { kind: "pick", cpu, gpu, result: pickAsk(() => (cpu ? ask : undefined), () => (gpu ? ask : undefined))?.model ?? null };
    }),
    ...raws.flatMap((raw) => [false, true].map((keep) => ({ kind: "settings", raw, keep, result: cleanSettings(raw, keep ? kept : READER_DEFAULTS) }))),
  ];
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_reader_6", cases);
  assert.deepEqual(readGolden("gemini_reader_6").map((value: unknown) => JSON.stringify(value)), cases.map((value) => JSON.stringify(value)));
});
