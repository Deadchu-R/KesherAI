/** Golden cases for the gates of agent/execute.rs (K114): write guard, call gate, read memo, scoped "always", tool gates. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AgentSession } from "../../../packages/agent/src/session.js";
import { writeGolden } from "../golden.mjs";

/* eslint-disable @typescript-eslint/no-explicit-any */
const call = (id: string, name: string, args: Record<string, unknown> = {}) => ({ id, name, arguments: args });
const turn = (text: string, toolCalls: unknown[] = []) => ({ text, toolCalls });
const files: Record<string, string> = {
  "big.ts": Array.from({ length: 450 }, (_, i) => (i % 50 === 0 ? `export function part${i}() {}` : "// x")).join("\n"),
  "docs/WORK_LIST.md": "list",
  "docs/rules/web.md": "---\npaths: [src/**]\n---\nSpeak Hebrew too.",
  "src/a.txt": "a",
};
const scenarios = [
  { name: "call gate", mode: "auto", replies: [turn("", [call("1", "poke", { path: "src/a.txt" }), call("2", "peek", { path: "x" })]), turn("done")] },
  { name: "write guard", mode: "auto", replies: [turn("", [call("1", "poke", { path: "src/b" }), call("2", "poke", { path: "other/../docs/c" }), call("3", "poke", { path: "../out" }), call("4", "peek", { path: "docs/c" })]), turn("done")] },
  { name: "policy file", mode: "auto", replies: [turn("", [call("1", "poke", { path: "AGENTS.md" })]), turn("done")], decisions: ["always"] },
  { name: "scoped always", mode: "ask", replies: [turn("", [call("1", "visit", { site: "a" }), call("2", "visit", { site: "a", n: 2 }), call("3", "visit", { site: "b" })]), turn("done")], decisions: ["always", "deny"] },
  { name: "tool gates", mode: "auto", replies: [turn("", [call("1", "gated", { action: "ask" }), call("2", "gated", { action: "deny" }), call("3", "gated", { action: "allow" })]), turn("done")], decisions: ["always"] },
  { name: "read again", mode: "ask", replies: [turn("", [call("1", "read_file", { path: "big.ts" })]), turn("", [call("2", "read_file", { path: "big.ts" })]), turn("", [call("3", "read_file", { path: "big.ts", offset: 10, limit: 5 })]), turn("", [call("4", "read_file", { path: "docs/WORK_LIST.md" })]), turn("done")] },
  { name: "path rules", mode: "ask", replies: [turn("", [call("1", "peek", { path: "src/a.txt" })]), turn("", [call("2", "peek", { path: "src/a.txt" })]), turn("done")] },
];

async function main(): Promise<void> {
  const cases: unknown[] = [{ fn: "files", in: files, out: null }];
  for (const s of scenarios) {
    const workspace = mkdtempSync(join(tmpdir(), "kesher-gates-"));
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(workspace, path)), { recursive: true });
      writeFileSync(join(workspace, path), text);
    }
    const tool = (name: string, risk: string, more: object = {}) => ({ spec: { name, description: name, inputSchema: { type: "object" } }, risk, run: async (input: any) => ({ output: `${name} ran on ${input.path ?? "?"}` }), ...more });
    const tools = [
      tool("peek", "read"), tool("poke", "write"), tool("read_file", "read"),
      tool("visit", "exec", { scopeOf: (input: any) => `site:${input.site}` }),
      tool("gated", "exec", { gate: async (input: any) => ({ action: input.action, reason: "the gate says so", note: `gate: ${input.action}`, noAlways: true }) }),
    ];
    const replies = [...s.replies];
    const model = async () => structuredClone(replies.shift() ?? turn("(end)"));
    const session = new AgentSession({ id: "s", modelId: "m", model, mode: s.mode as never, tools: tools as never, systemPrompt: "sys", workspace } as never);
    if (s.name === "call gate") session.setCallGate((c) => (c.name === "poke" ? `not in this chat: ${c.risk} ${c.path}` : undefined));
    if (s.name === "write guard") session.setWriteGuard((path) => (path.startsWith("src/") ? undefined : `only src/ (not "${path}")`));
    const events: any[] = [];
    const ids = new Map<string, string>();
    const decisions = [...(s.decisions ?? [])];
    const done = new Promise<void>((resolve) => {
      session.on("event", (e: any) => {
        events.push(e);
        if (e.type === "approval_request") setImmediate(() => session.approve(e.requestId, decisions.shift() as never));
        if (e.type === "status" && (e.status === "idle" || e.status === "error")) setImmediate(resolve);
      });
    });
    session.send("go");
    await done;
    const told = events.filter((e) => e.type !== "usage").map((e) => {
      const { seq: _seq, at: _at, ...rest } = e;
      if (rest.requestId) rest.requestId = ids.get(rest.requestId) ?? ids.set(rest.requestId, `id${ids.size + 1}`).get(rest.requestId)!;
      if (rest.folder) rest.folder = "ws";
      return rest;
    });
    const results = (session as any).messages.filter((m: any) => m.role === "tool").map((m: any) => m.content.replace(/\n\n\[KesherAI\] Now: [^\n]*/g, ""));
    cases.push({ fn: "gates", in: s, out: { events: told, results } });
    rmSync(workspace, { recursive: true, force: true });
  }
  writeGolden("agent-gates", cases);
}
void main();
