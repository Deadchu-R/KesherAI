/** Golden cases for agent/diff.rs and agent/undo.rs (K108). Made-up files in a temporary folder. */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentSession } from "../../../packages/agent/src/session.js";
import { makeDiff, undoHunk } from "../../../packages/agent/src/tools.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

// Deterministic made-up texts: lines from a small alphabet, edited at random.
let seed = 7;
const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
const word = () => ["a", "b", "c", "{", "}", "", "  return x;", "שלום"][next(8)]!;
const text = (lines: number) => Array.from({ length: lines }, word).join("\n") + (next(3) ? "\n" : "");
const edited = (s: string) => {
  const l = s.split("\n");
  for (let k = next(5) + 1; k > 0; k--) l.splice(next(l.length + 1), next(3), ...Array.from({ length: next(3) }, word));
  return l.join(next(9) ? "\n" : "\r\n");
};
const pairs: Array<[string | null, string]> = [["", ""], [null, "x\n"], ["x\n", ""], ["a", "a\n"], ["a\n", "a"], ["a\nb", "a\nc"]];
for (let i = 0; i < 150; i++) {
  const before = text(next(30));
  pairs.push([before, edited(before)]);
}
for (const [before, after] of pairs) {
  add("diff", ["src/f.ts", before, after], makeDiff("src/f.ts", before, after));
  if (before !== null) for (let h = 0; h < 3; h++) add("hunk", [before, after, h], undoHunk(before, after, h));
}
// Past the diff's limit (line-patch.ts) the changed stretch is one hunk: with and without context around it and a last line break.
const many = (word: string, n: number) => Array.from({ length: n }, (_, i) => `${word} ${i}\n`).join("");
for (const [before, after] of [
  [many("old", 1001), many("new", 1001)],
  [`head\n${many("old", 1001)}tail\nlast`, `head\n${many("new", 1001)}tail\nlast`],
  [`a\nb\nc\nd\n${many("old", 1001)}end`, `a\nb\nc\nd\n${many("new", 1001)}end\n`],
] as Array<[string, string]>) {
  add("diff", ["big.txt", before, after], makeDiff("big.txt", before, after));
  add("hunk", [before, after, 0], undoHunk(before, after, 0));
}
add("diff", ['קובץ "a".txt', "1\n", "2\n"], makeDiff('קובץ "a".txt', "1\n", "2\n"));

/* eslint-disable @typescript-eslint/no-explicit-any */
const dir = await mkdtemp(join(tmpdir(), "golden-undo-"));
const proto = AgentSession.prototype as any;
const events: unknown[] = [];
const messages: Array<{ content: string }> = [];
const fake = Object.assign(Object.create(proto), {
  workspace: dir, changes: [] as Array<{ path: string; before: string | null }>, runs: new Map(), undoStore: undefined, messages,
  push: (e: unknown) => events.push(e),
});
Object.defineProperty(fake, "busy", { value: false });
const at = (name: string) => join(dir, name);
const write = async (name: string, content: string | null) => (content === null ? rm(at(name), { force: true }) : writeFile(at(name), content));
const files = async () => Promise.all(["a.txt", "b.txt", "c.txt"].map((n) => readFile(at(n), "utf8").catch(() => null)));
const long = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n") + "\n";
const changed = long.replace("line 2\n", "two\n").replace("line 17\n", "seventeen\n");
const steps: Array<Record<string, any>> = [
  { do: "change", path: "a.txt", before: null, after: long },
  { do: "change", path: "b.txt", before: null, after: "keep\n" },
  { do: "receipt", from: 0 },
  { do: "change", path: "a.txt", before: long, after: changed },
  { do: "change", path: "c.txt", before: null, after: "new\n" },
  { do: "receipt", from: 2 },
  { do: "diff", run: 1 },
  { do: "hunk", run: 1, only: "a.txt", hunk: 1 },
  { do: "hunk", run: 1, only: "c.txt", hunk: 0 },
  { do: "hunk", run: 1, only: "a.txt", hunk: 5 },
  { do: "undoRun", run: 0, force: false },
  { do: "undoRun", run: 1, force: false, only: "c.txt" },
  { do: "hunk", run: 1, only: "a.txt", hunk: 0 },
  { do: "change", path: "b.txt", before: "keep\n", after: "other\n" },
  { do: "undo" },
  { do: "undoRun", run: 0, force: true },
  { do: "undo" },
  { do: "diff", run: 0 },
];
const runs: string[] = [];
for (const step of steps) {
  events.length = 0;
  messages.length = 0;
  let out: any = null;
  try {
    if (step.do === "change") {
      fake.changes.push({ path: at(step.path), before: step.before });
      await write(step.path, step.after);
    } else if (step.do === "receipt") {
      await fake.receipt(step.from);
      runs.push((events[0] as any).run);
    } else if (step.do === "diff") out = await fake.runDiff(runs[step.run]);
    else if (step.do === "hunk") out = (await fake.undoRunHunk(runs[step.run], step.only, step.hunk)).files;
    else if (step.do === "undoRun") out = await fake.undoRun(runs[step.run], step.force, step.only);
    else out = (await fake.undo()) ?? null;
  } catch (err) {
    out = { error: (err as Error).message };
  }
  // Run ids are random: written as r0, r1.
  let told = JSON.stringify({ out, event: events[0] ?? null, message: messages[0]?.content ?? null, files: await files() });
  runs.forEach((id, i) => (told = told.replaceAll(id, `r${i}`)));
  add("step", step, JSON.parse(told));
}
await rm(dir, { recursive: true, force: true });
writeGolden("agent-undo", cases);
