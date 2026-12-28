/** Golden cases for explore_budget.rs (CP7.4): explore-budget.ts. Made-up data only. */
import { EXPLORE_NOTE, EXPLORE_STEPS, EXPLORE_TOOLS, ExploreBudget, isRunNote, ITEM_PLAN_HEADING, planFrom, withItemPlan, type GateCall } from "../../../packages/core/src/explore-budget.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });
add("const", null, [EXPLORE_STEPS, [...EXPLORE_TOOLS], EXPLORE_NOTE, ITEM_PLAN_HEADING]);
for (const path of ["", ".kesher-self", ".kesher-self/plan.md", "a/.kesher-self/x", "a\\.kesher-self\\x", "a/.kesher-selfx", "x.kesher-self/a", "a/.kesher-self", "a/.KESHER-SELF/x", "src/a.ts"]) add("note", path, isRunNote(path));

const calls: Array<GateCall | "reset"> = [];
for (const name of [...EXPLORE_TOOLS, "run_command", "board"]) calls.push({ name, risk: "read" });
calls.push({ name: "read_file", risk: "read", path: ".kesher-self/plan.md" }, { name: "write_file", risk: "write", path: ".kesher-self/plan.md" }, { name: "search", risk: "safe" }, "reset");
for (let i = 0; i < 14; i++) calls.push({ name: "read_file", risk: "read", path: `src/${i}.ts` });
calls.push({ name: "run_command", risk: "exec" }, { name: "edit_file", risk: "write" }, { name: "read_file", risk: "read" }, "reset", { name: "read_file", risk: "read" });
for (const limit of [undefined, 0, 2]) {
  const b = new ExploreBudget(limit);
  add("gate", { limit: limit ?? null, calls }, calls.map((c) => (c === "reset" ? (b.reset(), null) : [b.gate(c) ?? null, b.used])));
}

const texts = [
  "", "no plan", "PLAN:\n- src/a.ts: change\n- b.py\n\nITEM DONE: x", "## Plan\n1. edit a.ts\n2) test\n", "**PLAN**: edit src/x.ts", "plan edit a.md", "PLANS:\na.ts", "PLAN_:\na.ts", "> PLAN\n\n\n+ a/b\n\n- c.ts", "PLAN:\n- nothing here\n- still nothing", "PLAN:\n- a.ts\n**ITEM DONE** b.ts", "PLAN:\n- a.ts\nblocked: why", "PLAN:\n- a.ts\nBLOCKEDX c.ts",
  "PLAN:\r\n- a.ts\r\n- b.ts\r\n", "  #*_> PLAN *: \u00a0 a.ts\u00a0", "PLAN:\n" + Array.from({ length: 9 }, (_, i) => `- f${i}.ts`).join("\n"), "PLAN:\n-a.ts\n- \n-  x.toolongext\n- y.abcdef\n- z.abcdefg", "PLAN: אבג.ts", "PLAN:\nקובץ.ts", "intro\nPLAN:\nfirst a.ts\nPLAN:\nsecond b.ts", "PLAN.\n a/b", "(PLAN)\na.ts", "PLANא\na.ts",
];
for (const text of texts) add("plan", text, planFrom(text));
const plans = ["", "  \n", "# Notes\n\ntext\n\n\n", "# Notes\n## Current item plan\n- old\n## Later\nkept\n", "## Current item plan\n- old\n", "a\n## Current item plan\nItem: x\n- old\n### sub\n## B\n## C", "## Current item plan## D\n"];
for (const plan of plans) for (const [item, lines] of [["", ["a.ts"]], ["t26:  " + "😀".repeat(120), ["b", "c"]], ["x", []]] as const) add("with", { plan, item, lines }, withItemPlan(plan, item, lines));
writeGolden("explore-budget", cases);
