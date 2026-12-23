/** Golden cases for agent/fit.rs (K111): the real session's fitContext on made-up conversations. */
import { AgentSession } from "../../../packages/agent/src/session.js";
import { writeGolden } from "../golden.mjs";

/* eslint-disable @typescript-eslint/no-explicit-any */
const user = (content: string) => ({ role: "user", content });
const step = (n: number, size: number, name = "read_file") => [
  { role: "assistant", content: "", toolCalls: [{ id: `c${n}`, name, arguments: { path: `f${n}` } }] },
  { role: "tool", content: `${n}  line one\n${"word שלום ".repeat(size)}\nend ${n}`, toolCallId: `c${n}`, toolName: name },
];
const NOW = "\n\n[KesherAI] Now: Thursday, 1 January 2026, 10:00.";
const short = [user(`hi${NOW}`)];
const long = [1, 2, 3, 4, 5, 6].flatMap((t) => [user(`task ${t}${NOW}`), ...step(t * 10, 120), ...step(t * 10 + 1, 40, "run_command"), { role: "assistant", content: `did ${t}` }]);
const huge = [user(`read it${NOW}`), ...step(1, 4000), ...step(2, 30), ...step(3, 30)];
const hebrew = [user(`תקן את הקובץ בבקשה${NOW}`), ...step(1, 30), user("[KesherAI] go on")];
const prompt = "You are KesherAI.";
const event = (type: string, more: object) => ({ type, seq: 1, at: "2026-01-01T00:00:00.000Z", ...more });

const scenarios: Array<{ name: string; messages: any[]; events?: any[]; contextTokens?: number; stable?: boolean; masking?: boolean; prompt?: string; summary?: string }> = [
  { name: "short", messages: short },
  { name: "long fits", messages: long },
  { name: "shortened", messages: long, contextTokens: 6000 },
  { name: "summarised", messages: long, contextTokens: 2600 },
  { name: "no summary", messages: long, contextTokens: 2600, summary: "" },
  { name: "kept summary", messages: long, contextTokens: 3000, events: [event("compacted", { upTo: 18, summary: "OLD" })] },
  { name: "manual", messages: long, events: [event("compacted", { upTo: 12, summary: "MANUAL", manual: true }), event("tool_pin", { callId: "c10", pinned: true })] },
  { name: "huge output", messages: huge, contextTokens: 8000 },
  { name: "hebrew", messages: hebrew, events: [event("user", { text: "תקן את הקובץ בבקשה" })] },
  { name: "stable", messages: long, stable: true, prompt: "Fixed part.\n\n<chat>\n\nThis chat's own part." },
  { name: "masked", messages: long, masking: true },
];

async function main(): Promise<void> {
  const { splitPrompt, CHAT_CONTEXT_MARK } = await import("../../../packages/agent/src/prompt.js");
  const cases: unknown[] = [];
  for (const s of scenarios) {
    const asked: any[] = [];
    const model = async (request: any) => {
      asked.push(request.messages);
      return { text: s.summary ?? " SUM ", toolCalls: [] };
    };
    const systemPrompt = (s.prompt ?? prompt).replace("\n\n<chat>\n\n", CHAT_CONTEXT_MARK);
    const session = new AgentSession({ id: "s", modelId: "m", model, mode: "ask", tools: [], systemPrompt, contextTokens: s.contextTokens ?? 100_000, ...(s.stable ? { stablePrefix: () => true } : {}), ...(s.masking ? { observationMasking: () => true } : {}) } as never) as any;
    session.messages = structuredClone(s.messages);
    session.events = structuredClone(s.events ?? []);
    const before = session.events.length;
    const out = await session.fitContext(new AbortController().signal);
    const made = session.events.slice(before).filter((e: any) => e.type === "compacted").map((e: any) => [e.upTo, e.summary]);
    const shape = session.promptParts().fixed !== splitPrompt(systemPrompt).fixed;
    cases.push({ fn: s.name, in: { ...s, prompt: systemPrompt, specs: session.specs(), shape }, out: { messages: out, asked, compacted: made[0] ?? null, pruned: session.lastPrunedChars, full: [...session.sentInFull] } });
  }
  writeGolden("agent-fit", cases);
}
void main();
