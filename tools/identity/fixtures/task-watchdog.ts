/**
 * Golden fixtures of the run guard's second models (the rescue hint and the watchdog): what `RunGuard` of
 * packages/core/src/agent-watch.ts asks and does for scripted steps, times and answers, for
 * apps/kesherd/crates/kesher-core/src/tasks/engine/watchdog.rs to replay. Made-up data only.
 */
import { parseWatchVerdict, rescuePrompt, RunGuard, RunWatch, watchdogPrompt, limitsFor, type GuardHooks } from "../../../packages/core/src/agent-watch.js";
import { writeGolden } from "../golden.mjs";

type Op = ["step", string, unknown] | ["advance", number] | ["tick"];
interface Script {
  name: string;
  /** A hint may be sent into the run (Claude Code). */
  hints: boolean;
  /** The run no longer takes a message. */
  closed?: boolean;
  settings?: { maxRequests?: number };
  /** The rescue's answers in order (null: no model answered). */
  rescue?: Array<string | null>;
  /** The watchdog's answers in order (null: none could look). */
  look?: Array<string | null>;
  ops: Op[];
}

const goal = "Add a clear button\nAdd a \"Clear all\" button.";
const allowed = ["apps/**", "docs/**"];
const files = ["apps/a.ts"];
const MIN = 60_000;
const same: Op = ["step", "Read", { file_path: "apps/a.ts" }];
const edit = (n: number): Op => ["step", "Edit", { file_path: `apps/f${n}.ts`, text: "a\n\n  b   c" }];
const verdict = (state: string, why: string) => `Here: \`\`\`json\n${JSON.stringify({ state, why })}\n\`\`\``;

const scripts: Script[] = [
  { name: "repeat-rescued", hints: true, rescue: ["  Open apps/b.ts.\nThen fix it.  "], ops: [same, same, same, same, same, same, same, same, ["step", "Bash", { command: "ls" }]] },
  { name: "stall-no-model", hints: true, rescue: [null], ops: [edit(1), ["tick"], ["advance", 11 * MIN], ["tick"], edit(2)] },
  { name: "repeat-run-closed", hints: true, closed: true, rescue: ["Look elsewhere."], ops: [same, same, same, same, edit(1)] },
  { name: "watchdog-off-task", hints: true, rescue: ["Go back to the button."], look: [verdict("off-task", "edits   the\nbuild scripts"), verdict("ok", "")], ops: [edit(1), edit(2), ["advance", 3 * MIN], ["tick"], edit(3), ["advance", 3 * MIN], ["tick"], ["advance", 3 * MIN], ["tick"]] },
  { name: "watchdog-stuck-no-hint", hints: true, rescue: [null, "Run the check."], look: [verdict("stuck", ""), "no idea", verdict("stuck", "loops")], ops: [edit(1), ["advance", 3 * MIN], ["tick"], edit(2), ["advance", 3 * MIN], ["tick"], edit(3), ["advance", 3 * MIN], ["tick"]] },
  { name: "codex-no-hint", hints: false, look: [verdict("off-task", "")], ops: [["step", "Write", { text: "x".repeat(20_001) }], ["advance", 3 * MIN], ["tick"], same, same, same, same, edit(1)] },
  { name: "budget-at-once", hints: true, settings: { maxRequests: 2 }, rescue: ["never asked"], ops: [edit(1), edit(2), edit(3)] },
  { name: "danger-at-once", hints: true, rescue: ["never asked"], ops: [["step", "Bash", { command: "git push --force origin main" }], edit(1)] },
];

const flush = () => new Promise((r) => setImmediate(r));
const cases: unknown[] = [];
for (const s of scripts) {
  let now = 0;
  const asks: unknown[] = [];
  const out: unknown[] = [];
  const rescue = [...(s.rescue ?? [])];
  const look = [...(s.look ?? [])];
  const hooks: GuardHooks = {
    log: (text) => out.push({ log: text }),
    stop: (r) => out.push({ stop: r }),
    look: async ({ steps, files: changed, flags }) => {
      if (!steps.length) return undefined;
      const p = watchdogPrompt({ goal, allowedPaths: allowed, steps, files: changed, flags });
      asks.push(p);
      const text = look.shift();
      return text ? parseWatchVerdict(text) : undefined;
    },
    ...(s.hints
      ? {
          rescue: async ({ reason, steps }) => {
            const p = rescuePrompt({ goal, reason, steps });
            asks.push(p);
            const hint = rescue.shift()?.trim();
            return hint ? { hint: hint.slice(0, 800), model: "helper" } : undefined;
          },
          inject: async (hint) => {
            if (s.closed) throw new Error("closed");
            out.push({ hint });
          },
        }
      : {}),
  };
  const limits = limitsFor(0, s.settings ?? {});
  const guard = new RunGuard(new RunWatch(limits, () => now, async () => ({ fp: "same", files })), hooks, () => now, 3 * MIN, undefined, "/w");
  for (const op of s.ops) {
    if (op[0] === "step") guard.step({ tool: op[1], args: op[2] });
    else if (op[0] === "advance") now += op[1];
    else await guard.tick();
    await flush();
  }
  cases.push({ ...s, out, asks, offTask: guard.offTask ?? null });
}
writeGolden("task-watchdog", cases);
