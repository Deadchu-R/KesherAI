/** The cases lead_chat.rs replays. Made-up data only. `KESHER_GOLDEN_WRITE=1` writes the fixture. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildLeadContext, classifyLead, companionCommandOf, findExisting, existingText, leadDesignTitle, leadEstimate, pickCodeExecutor, sliceFor, type LeadContextInput, type LeadRoute, type TaskChatAsk } from "@kesher/shared";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { LeadDesk } from "./lead-chat.js";

const NOW = 2_000_000_000;
const TEXTS = [
  "", "   ", "open kesher", "Update the KesherAI!", "תפתח את קשר אי", "תעדכן את הקומפניון", "restart companion now", "stop kesher?", "fix kesher", "close the companion.", "openkesher",
  "research fast tokenizers", "Research: how do engines cache", "תחקור על מודלים קטנים", "researcher notes", "תעשה מחקר על קול", "find out how sync works",
  "design a settings screen", "עצב מסך כניסה", "make a mockup of the board", "we need a mock-up", "design a task list", "redesign the sidebar", "designer joined",
  "what is the status of the categories", "איפה עומדות הקטגוריות", "what's next", "מה הבא בתור", "what's next task", "status", "מה המצב?", "where are we", "statuses",
  "undo", "בטל", "history", "what waits for me", "מה מחכה לי", "show quotas", "add a task: fix the clock", "תוסיף משימה חדשה: שעון", "stuck for 3 days", "close finished ones", "duplicates", "move the watch tasks to the top", "prioritize sync", "change category of clock to 0b", "give clock to codex", "give the dog a bone", "send report to Dana", "split this", "skip it", "move X to the top.",
  "fix the clock bug", "תתקן את השעון", "add a dark theme", "there is a bug in sync", "improve startup", "update the docs", "writeup", "the login component is slow", "add board filter",
  "why is the sky blue", "how far are we?", "is it ready", "האם זה עובד", "tell me a story", "hello", "ask claude: why does sync fail", "for claude ab", "שאל את קלוד - מה קרה\nאתמול", "design the   onboarding",
  "rewrite the whole engine", "migrate the database", "rename the label color", "fix the typo in the tooltip", "refactor across the whole repo", "add token refresh to the login", "fix the password check", "use opencode to add a chart", "gemini code: add export", "add a local cache מקומי", "claude should add a toggle", `add ${"very long words ".repeat(30)}`, "add sync retries", "add the export button for reports",
];
const handoff = [
  "# Handoff", "", "## TOP PRIORITY", "Ship `sync` first.", "", "## 14.12 state", "**Sync** works; the phone app waits.", "Second _line_.", "", "## Standing rule (tests)", "Always run `tests` before a commit. Every time.", "## Standing rule 2 (releases)", "", "Only the owner releases.", "Released 0.9.1 (sync) and 0.9.2 (`fixes`) to everyone.",
].join("\n");
const workList = ["## Speed", "- ✅ Cache the board.", "- ⬜ Add sync retries to the phone.", "- 🔨 Faster startup.", "## Phone", "- ⬜ Export button for reports.", "- ✅ Dark theme for the phone.", "## Old", "- ✅ Gone."].join("\n");
const tasks = [
  { taskId: "a", title: "Fix the clock widget", state: "waiting" }, { taskId: "b", title: "Dark theme phone", state: "done" }, { taskId: "c", title: "Startup crash report", state: "failed" }, { taskId: "d", title: "Run the sync nightly", state: "running" }, { taskId: "e", title: "Approve the key change", state: "needs-approval" },
];
const research = ["Faster local tokenizers for Hebrew", "Voice models", "a", "b", "c", "d", "e"];
const researchIndex = [{ id: "r-20261201-01", title: "Research: offline translation engines", file: "r-20261201-01.md" }, { id: "c-2", title: "Watch battery drain" }];
const quotas = [{ name: "Gemini", state: "low", left: 0.104 }, { name: "Codex", state: "ok" }, { name: "A provider with a very long name indeed", state: "out", left: 0 }];
const full = { handoff, workList, tasks, research, researchIndex, quotas } as unknown as LeadContextInput;
const bare = { tasks: [] } as unknown as LeadContextInput;
const INPUTS: LeadContextInput[] = [full, bare, { handoff: handoff.replace(/\n/g, "\r\n"), tasks: [] }, { handoff: "## State\n" + "word ".repeat(400), workList: Array.from({ length: 12 }, (_, i) => `## Category ${i} with a long name here\n- ⬜ ${"item ".repeat(20)}`).join("\n"), tasks: [] }, { handoff: "no headings, Released soon", workList: "text only", tasks: [] }];
const ROUTES: LeadRoute[] = ["status", "next", "research", "design", "code", "tasks", "companion", "ask"];
const DUPES = ["fix the clock widget please", "dark theme for phone", "add sync retries phone", "export button reports", "dark theme phone", "research Hebrew local tokenizers", "research offline translation engines", "research watch battery drain", "research quantum knitting", "add a blue dog", "startup crash"];

type Say = { text?: string; op?: string; at?: number; quota?: unknown; input?: number; model?: string | null; forClaude?: boolean; failed?: number; noProposal?: boolean };

async function desk(steps: Say[]): Promise<unknown> {
  let now = NOW;
  let calls: unknown[] = [];
  let step: Say = {};
  const d = new LeadDesk({
    tasks: {
      handle: async (ask) => { calls.push(["handle", ask]); return ask.op === "apply" ? { chatId: ask.chatId, kind: "applied", text: "Done 1.", proposalId: ask.proposalId!, done: 1, failed: step.failed ?? 0 } : { chatId: ask.chatId, kind: "reply", text: "board says" }; },
      proposeActions: (ask, text, actions) => { calls.push(["propose", ask, text, actions]); return { chatId: ask.chatId, kind: "reply", text, ...(step.noProposal ? {} : { proposal: { id: "p1", actions } }) } as never; },
    },
    gather: async () => { calls.push(["gather"]); if (step.input === -1) throw new Error("no"); return INPUTS[step.input ?? 0]!; },
    claudeQuota: async () => (step.quota ?? undefined) as never,
    hasModel: () => step.model !== undefined,
    complete: async (messages, o) => { calls.push(["complete", messages]); o.onText?.("**so** `far` #"); if (step.model === null) throw new Error("slow"); return step.model!; },
    forClaude: (kind, text) => calls.push(["claude", kind, text]),
    log: (line) => calls.push(["log", line]),
  }, () => now);
  const out = [];
  for (const s of steps) {
    step = s;
    calls = [];
    now = NOW + (s.at ?? 0);
    const ask = { chatId: "c1", op: (s.op ?? "say") as "say", ...(s.text !== undefined ? { text: s.text } : {}), at: now } satisfies TaskChatAsk;
    const partial: string[] = [];
    const value = await d.handle(ask, (t) => partial.push(t));
    out.push({ ...s, ask, calls: JSON.parse(JSON.stringify(calls)) as unknown, partial, value: JSON.parse(JSON.stringify(value)) as unknown });
  }
  return { fn: "desk", now: NOW, inputs: INPUTS, steps: out };
}

async function cases(): Promise<unknown[]> {
  const out: unknown[] = [];
  for (const text of TEXTS) {
    const pick = pickCodeExecutor(text);
    out.push({ fn: "read", text, route: classifyLead(text), command: companionCommandOf(text) ?? null, pick, design: leadDesignTitle(text), estimates: (["code", "research", "design"] as const).map((k) => leadEstimate(text, k, { tasks, workList })) });
  }
  for (const input of INPUTS) {
    const value = buildLeadContext(input);
    out.push({ fn: "context", input, value, slices: ROUTES.map((r) => [r, sliceFor(value, r)]) });
  }
  for (const text of DUPES) {
    const dup = findExisting(text, { tasks, workList, research, researchIndex });
    out.push({ fn: "existing", text, have: full, value: dup ? [existingText(dup, true), existingText(dup, false)] : null });
  }
  const week = (used: number, resetsAt = NOW + 1000) => ({ sevenDay: { usedPercentage: used, resetsAt } });
  out.push(await desk([
    { op: "apply" }, { op: "undo", text: "x" }, { text: "hello" }, { text: "תבדוק את הלוח" }, { text: "open kesher" }, { text: "תסגור את קשר" }, { text: "status" }, { text: "מה המצב", at: 1000 }, { text: "what's next", at: 30_000 }, { text: "מה הסטטוס של הקטגוריות", at: 31_000 },
    { text: "research offline translation engines" }, { text: "research solar kites" }, { text: "תחקור על עפיפונים" }, { text: "research" }, { text: "design a kite screen" }, { text: "עצב מסך עפיפון" }, { text: "add a kite counter" }, { text: "תוסיף ספירת עפיפונים" }, { text: "add a local kite label" }, { text: "fix the clock widget" },
    { text: "rewrite the kite engine", quota: week(95) }, { text: "שכתב: rewrite מנוע העפיפונים", quota: week(99.5) }, { text: "rewrite the kite engine", quota: week(99, NOW - 1) }, { text: "rewrite the kite engine", quota: { fiveHour: { usedPercentage: 100, resetsAt: NOW + 5 } } }, { text: "rewrite the kite engine", failed: 2 }, { text: "design a kite", noProposal: true },
    { text: "research the key api_key=" + "KiteMadeUp1".repeat(3) }, { text: "status of api_key=" + "KiteMadeUp1".repeat(3) },
    { text: "ask claude: why are kites red" }, { text: "why is the kite red", model: " **Because**\n\n it `is`. " }, { text: "why is the kite red", model: null }, { text: "why is the kite red", model: "#*`" }, { text: "why are categories so many", model: null }, { text: "why is the kite red" },
  ]));
  out.push(await desk([{ text: "status", input: -1 }, { text: "what's next", input: 1, at: 25_000 }, { text: "why", input: 1, at: 50_000 }, { text: "add a kite", input: 4, at: 75_000 }]));
  return out;
}

test("lead chat Rust identity", async () => {
  const c = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("lead_chat", c);
  assert.deepEqual(readGolden("lead_chat").map((x) => JSON.stringify(x)), c.map((x) => JSON.stringify(x)));
});
