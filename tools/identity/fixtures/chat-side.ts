/** Golden fixtures of parseCoachJson, the coach's profile read and helper-store.ts for port/chat_side.rs (K46). Made up. */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { Coach, parseCoachJson } from "../../../packages/core/src/coach.js";
import { HelperStore } from "../../../packages/core/src/helper-store.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out });

const s = (title: string, extra = {}) => ({ kind: "tool", title, why: "w", ...extra });
const answers = [
  "", "no json", "}{", "{broken}", "{}", "[]", '```json\n{"suggestions":[{"title":"t","why":"w"}],"learned":["  a  "]}\n``` done',
  '<think>{"learned":["no"]}</think>{"learned":["yes", 5, "", "  "]}', JSON.stringify({ suggestions: [s("a", { kind: "odd", example: "  " }), s("b", { example: "e", extra: 1 }), { title: "x" }, null, 5, "y"], learned: ["n".repeat(300)] }),
  JSON.stringify({ suggestions: Array.from({ length: 9 }, (_, i) => s(String(i))) }), '{"suggestions":null,"learned":null}', '{"suggestions":{},"learned":["a"]}', '{"suggestions":[],"learned":"a"}',
];
for (const text of answers) add("coach", { text }, parseCoachJson(text));

const root = mkdtempSync(join(tmpdir(), "chatside-"));
try {
  for (const text of ["", "null", "nonsense", "{}", "[]", '{"notes":["a",5,null,"ב"],"analysed":3,"updatedAt":"2026-01-01T00:00:00.000Z"}', '{"notes":"a","updatedAt":""}']) {
    writeFileSync(join(root, "coach.json"), text);
    add("profile", { text }, await new Coach(root).profile());
  }

  const run = (chatId: string, id: string, extra: Record<string, unknown> = {}, info: Record<string, unknown> = {}) => ({ chatId, info: { id, state: "done", title: "ת", kind: "build", steps: [], ...info }, timeMs: 5, ...extra });
  type Step = { chat: string; runs: unknown[]; diffs: Array<[string, string]> };
  const big = "d".repeat(30_000);
  const scenarios: Step[][] = [
    [{ chat: "c1", runs: [run("c1", "r1", { transcript: [{ a: 1 }], notes: ["n"] }, { diff: big }), run("c1", "r2", {}, { diff: "short" })], diffs: [["r1", "whole diff"], ["r2", "other"], ["bad.id", "x"]] }],
    [{ chat: "c1", runs: [run("c1", "r1", {}, { diff: big })], diffs: [["r1", "first"], ["r2", "two"]] }, { chat: "c1", runs: [run("c1", "r1", {}, { diff: big })], diffs: [["r1", "second"]] }, { chat: "c2", runs: [run("c2", "r1")], diffs: [] }],
    [{ chat: "c1", runs: [run("c1", "r1")], diffs: [["r1", "x"]] }, { chat: "c1", runs: [], diffs: [] }, { chat: "../x", runs: [run("../x", "r1")], diffs: [] }],
    [{ chat: "c3", runs: [run("other", "a"), run("c3", "b", { notes: [1] }), run("c3", "c", { transcript: "x" }), run("c3", "d", {}, { steps: 0 }), run("c3", "e", { timeMs: "1" }), run("c3", "f"), { chatId: "c3" }, null], diffs: [] }],
  ];
  for (const [n, steps] of scenarios.entries()) {
    const dir = join(root, `h${n}`);
    for (const step of steps) {
      const runs = { saved: () => step.runs, fullDiffs: () => new Map(step.diffs) };
      await new HelperStore(dir, runs as never).write(step.chat);
    }
    const files: Array<[string, string]> = [];
    const walk = (d: string) => {
      for (const name of readdirSync(d)) {
        const path = join(d, name);
        if (statSync(path).isDirectory()) walk(path);
        else files.push([relative(dir, path).replaceAll("\\", "/"), readFileSync(path, "utf8")]);
      }
    };
    walk(dir);
    files.sort(([a], [b]) => (a < b ? -1 : 1));
    const loaded = await new HelperStore(dir, {} as never).load();
    add("helpers", { steps }, [Object.fromEntries(files), loaded]);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
writeGolden("chat-side", cases);
