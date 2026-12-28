/**
 * Golden fixtures of the Antigravity run (TR13): what packages/core and packages/shared answer about the model chain
 * and the prompts, for apps/kesherd/crates/kesher-core/tests/task_agy.rs to replay. The recorded scenarios
 * (tools/identity/fixtures/inbox/) cover a plain code task; these cover the rest. Made-up data only.
 */
import { agentPrompt } from "../../../packages/core/src/task-inbox.js";
import { defaultFamilyFor, familyOf, isModelUnavailable, matchModel, modelChain, type ModelFamily } from "../../../packages/shared/src/inbox-models.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const names = ["Claude Opus 5.5 (Thinking)", "Claude Sonnet 5 (Thinking)", "Gemini 4 Flash", "Gemini 4 Flash Lite", "GPT-OSS 120B", "Gemini 4 Pro", "Opus (paid credits)", "Flashy", "OPUS", ""];
for (const name of names) add("familyOf", { name }, familyOf(name));

const model = (name: string, i: number, available = true) => ({ id: `m${i}`, name, available });
const lists = [names.slice(0, 6).map((n, i) => model(n, i)), [model("Gemini 4 Flash Lite", 0), model("Gemini 4 Flash", 1)], [model("Claude Opus 5.5", 0, false), model("Claude Sonnet 5", 1)], [model("Opus (paid credits)", 0), model("GPT-OSS", 1)], []];
for (const list of lists) {
  for (const want of ["", "opus", "Sonnet", "flash", "m2", "gpt", "pro", "claude opus 4.1", "nothing", " GEMINI 4 FLASH "]) {
    add("matchModel", { list, want }, matchModel(list, want)?.id);
    for (const family of ["opus", "sonnet", "flash"] as ModelFamily[]) add("modelChain", { list, want, family }, modelChain(list, want, family).map((m) => m.id));
  }
}

for (const msg of ["429", "RESOURCE_EXHAUSTED", "Individual quota reached", "rate limit", "rate-limited", "Usage limit", "limit exceeded", "exhausted", "unavailable", "model is not available", "The model x was not found", "model not allowed", "not found", "x4290", "quotas", "boom"]) add("isModelUnavailable", { msg }, isModelUnavailable(msg));

const tasks = [{ title: "Add a button", goal: "Add it." }, { title: "Port the plugin", goal: "x" }, { title: "x", goal: "להמיר את זה" }, { title: "x", goal: `${"a ".repeat(220)}migrate` }, { title: "Reports", goal: "x" }];
for (const t of tasks) {
  for (const extra of [{ maxFiles: 5 }, { maxFiles: 2 }, { maxFiles: 2, check: "git status" }, { maxFiles: 9, allowedPaths: ["docs/**", "README.md"] }, { maxFiles: 9, allowedPaths: ["docs/**", "apps/x.ts"] }, { maxFiles: 2, kind: "research" }]) {
    add("defaultFamilyFor", { ...t, ...extra }, defaultFamilyFor({ ...t, ...extra } as Parameters<typeof defaultFamilyFor>[0]));
  }
}

const base = { id: "c-20261226-01", title: "Add a clear button", goal: 'Add a "Clear all" button.', allowedPaths: ["apps/**", "docs/**"], forbiddenPaths: [".env", ".github/**"], check: "pnpm test", maxFiles: 3, risk: "low", from: "claude", kind: "code" };
const specs = [
  base,
  { ...base, readFirst: "apps/a.ts", acceptance: "It empties.", outOfScope: "Styling.", report: "One line.", check: "" },
  { ...base, from: "self-work" },
  { ...base, from: "self-work", size: "L" },
  { ...base, from: "self-work", risk: "medium" },
  { ...base, from: "self-work", maxFiles: 31 },
  { ...base, from: "self-work", kind: "design" },
  { ...base, handoff: { note: "Done: a. Left: b.", branch: "gcli/x-partial" } },
  { ...base, handoff: { note: "Nothing pushed." } },
  { ...base, kind: "research", readFirst: "docs/a.md", acceptance: "Sources.", outOfScope: "Code." },
  { ...base, kind: "research", handoff: { note: "Half.", branch: "" } },
];
const projects = [[], ["AGENTS.md"], ["CLAUDE.md", "docs/WORK_LIST.md", "docs/REPO_MAP.md"], ["AGENTS.md", "CLAUDE.md", "docs/WORK_LIST.md", "docs/HANDOFF.md", "docs/RESEARCH_LOG.md", "docs/research/INDEX.md"], ["docs/HANDOFF.md", "docs/RESEARCH_LOG.md"]];
const prompt = (task: object, files: string[], baseCheck: string) => add("agentPrompt", { task, branch: "agy/c-20261226-01-add", baseCheck, files }, agentPrompt(task as Parameters<typeof agentPrompt>[0], "agy/c-20261226-01-add", baseCheck, (f) => files.includes(f)));
// Every project with the plain task and the fullest research one; every other task with one project.
for (const files of projects) for (const task of [base, specs[9]!]) prompt(task, files, "");
specs.forEach((task, i) => prompt(task, projects[i % projects.length]!, "pnpm -s typecheck && pnpm -s lint"));

writeGolden("task-agy", cases);
