/**
 * Golden lines for kesherd's agent interfaces (agent/api.rs). The events are recorded from a real AgentSession with a
 * scripted model; the rest are typed by the TypeScript. Made-up data only.
 */
import type { AgentEvent, AgentMessage, ToolSpec } from "@kesher/shared";
import { AgentSession, type ModelTurn, type RunFiles } from "../../../packages/agent/src/session.js";
import type { ToolOutput } from "../../../packages/agent/src/tools.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (type: string, ...values: unknown[]) => values.forEach((v) => cases.push({ type, v }));

const spec: ToolSpec = { name: "echo", description: "Says it back.", inputSchema: { type: "object", properties: { text: { type: "string" } } } };
const messages: AgentMessage[] = [
  { role: "system", content: "Be short.\u0001" },
  { role: "user", content: "שלום \"x\" </a>\u2028", images: [{ mimeType: "image/png", data: "AA==" }] },
  { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "echo", arguments: { text: "a", n: 0.5 } }] },
  { role: "tool", content: "a", toolCallId: "c1", toolName: "echo", original: "a long one" },
];
add("AgentMessage", ...messages);
add("ToolSpec", spec, { ...spec, defer_loading: true });
add("ModelRequest", { messages, tools: [spec], maxTokens: 100, jsonSchema: { name: "echo", schema: { type: "object" } }, thinkingBudget: 50, temperature: 0.2 });
add("ModelReply", { text: "ok", toolCalls: [], usage: { inputTokens: 5, outputTokens: 1, cachedTokens: 0, cacheWriteTokens: 2, cacheTtlMs: 300000 }, truncated: true }, { text: "", toolCalls: messages[2]!.toolCalls });
const output: ToolOutput = { output: "done", diff: "-a\n+b", files: ["a.txt"], images: [{ mimeType: "image/png", data: "AA==" }] };
add("ToolOutput", output);
const files: RunFiles = { files: [{ path: "a.txt", before: null, after: "none" }, { path: "b.txt", before: "x\n", after: "abc" }] };
add("RunFiles", files);

let step = 0;
const model: ModelTurn = async (_request, _signal, onText) => {
  if (step++ === 0) return { text: "", toolCalls: [{ id: "c1", name: "echo", arguments: { text: "hi" } }], usage: { inputTokens: 10, outputTokens: 2 } };
  onText("Done.");
  return { text: "Done.", toolCalls: [] };
};
const session = new AgentSession({ id: "golden", modelId: "m/x", systemPrompt: "Be short.", model, mode: "auto", tools: [{ spec, risk: "safe", run: async (i) => ({ output: String(i.text) }) }] });
const events: AgentEvent[] = [];
const idle = new Promise<void>((done) => session.on("event", (e: AgentEvent) => {
  events.push(e);
  if (e.type === "status" && e.status === "idle") done();
}));
session.send("say hi");
await idle;
if (!events.some((e) => e.type === "tool_result") || !events.some((e) => e.type === "assistant")) throw new Error("the session did not run the script");
add("AgentEvent", ...events);
writeGolden("agent", cases);
