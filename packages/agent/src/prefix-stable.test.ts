import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentSession, type ModelTurn } from "./session.js";
import { CODE_TOOLS, askUserSpec, requestAccessSpec, type AgentTool } from "./tools.js";
import { buildSystemPrompt } from "./prompt.js";
import { CHARS_PER_TOKEN } from "./context.js";

/** The tools every chat of these tests treats as its core (tool search), in no particular order. */
const CORE = ["read_file", "write_file", "edit_file", "list_files", "search", "run_command"];

/** What a chat's first request looked like: the system turn, the tools, and the first user message. */
async function firstRequest(opts: { text: string; persona: string; folder: string; notes: string[]; route?: string[]; stable?: boolean }) {
  const workspace = await mkdtemp(join(tmpdir(), "kesher-prefix-"));
  const seen: Array<Parameters<ModelTurn>[0]> = [];
  const model: ModelTurn = async (req, _signal, onText) => {
    seen.push(structuredClone(req));
    onText("ok");
    return { text: "ok", toolCalls: [] };
  };
  const systemPrompt = await buildSystemPrompt({ productName: "KesherAI", outputsFolder: opts.folder, toolNotes: opts.notes, persona: opts.persona });
  const session = new AgentSession({
    id: "p", modelId: "m", model, mode: "auto", workspace, tools: [...CODE_TOOLS], systemPrompt,
    toolSearch: () => CORE,
    ...(opts.stable === false ? {} : { stablePrefix: () => true }),
    ...(opts.route ? { route: async () => ({ tools: opts.route! }) } : {}),
  });
  session.send(opts.text);
  await new Promise<void>((resolve) => {
    const on = (e: { type: string }) => {
      if (e.type === "assistant") {
        session.off("event", on);
        resolve();
      }
    };
    session.on("event", on);
  });
  return seen[0]!;
}

/** The leading part of a request that must be the same in every chat: the system turn and the always-sent tools. */
function stablePart(req: Parameters<ModelTurn>[0]): string {
  const system = req.messages[0]!.content;
  const names = new Set(CORE);
  const stable = req.tools.filter((t) => t.name === askUserSpec.name || t.name === requestAccessSpec.name || names.has(t.name));
  return `${system}\n${JSON.stringify(stable)}`;
}

const a = { text: "What is the weather in Haifa tomorrow?", persona: "Be brief.", folder: "/data/chats/a/outputs", notes: ["memory: likes tea", "date: 2026-11-28"] };
const b = { text: "כתוב לי סיפור קצר", persona: "Answer like a pirate.", folder: "/data/chats/b/outputs", notes: ["web: only example.org"], route: ["web_search", "write_file"] };

test("two different chats send the same start of the request (system turn, then the always-sent tools)", async () => {
  const [ra, rb] = [await firstRequest(a), await firstRequest({ ...b, route: ["list_files"] })];
  assert.equal(ra.messages[0]!.role, "system");
  assert.equal(stablePart(ra), stablePart(rb));
  // The chat's own part did not vanish: it rides in front of its first user message.
  assert.match(ra.messages[1]!.content, /\/data\/chats\/a\/outputs[\s\S]*likes tea[\s\S]*Be brief\.[\s\S]*What is the weather/);
  assert.match(rb.messages[1]!.content, /\/data\/chats\/b\/outputs[\s\S]*pirate[\s\S]*כתוב לי סיפור קצר/);
  // The block ends by saying the message after it decides the reply language (english-reply chat check).
  assert.match(ra.messages[1]!.content, /language of the user's message that comes after this block[\s\S]*\[End of the instructions and context\]\n\n(\[KesherAI\] Now: [^\n]*\n\n)?What is the weather/);
  assert.match(ra.messages[1]!.content, /The user's message below is in English: reply in English\.\n\[End of the instructions/);
  assert.match(rb.messages[1]!.content, /is in Hebrew: reply in Hebrew\./);
  assert.ok(!ra.messages[0]!.content.includes("/data/chats/a"));
  assert.ok(!ra.messages[0]!.content.includes("likes tea"));
});

test("the always-sent tools come before what a message loads, so loading a tool only changes the end", async () => {
  const plain = await firstRequest(a);
  const loaded = await firstRequest({ ...b, route: ["read_document"] });
  const nameList = (r: typeof plain) => r.tools.map((t) => t.name);
  const lead = nameList(plain).filter((n) => n === "ask_user" || n === "request_access" || CORE.includes(n));
  assert.deepEqual(nameList(loaded).slice(0, lead.length), lead);
});

test("without stablePrefix the system turn keeps the chat's part (cloud models)", async () => {
  const r = await firstRequest({ ...a, stable: false });
  assert.match(r.messages[0]!.content, /likes tea/);
});

/**
 * Budget for the prefix every chat pays (system prompt plus the always-sent tool specs), in tokens at the app's own
 * estimate. If this fails, something grew the fixed prompt or a core tool's description: shorten it, or move it to a
 * tool loaded on demand. Raise the limit only on purpose (it is the first thing a new chat reads before its cache is warm).
 */
const PREFIX_BUDGET_TOKENS = 3_300;

test("the stable prefix (fixed system prompt plus the always-sent tools) stays under its token budget", async () => {
  const fixed = await buildSystemPrompt({ productName: "KesherAI" });
  const specs = [askUserSpec, requestAccessSpec, ...CODE_TOOLS.filter((t) => CORE.includes(t.spec.name)).map((t) => t.spec)];
  const tokens = Math.ceil((fixed.length + JSON.stringify(specs).length) / CHARS_PER_TOKEN);
  console.log(`stable prefix: ${tokens} tokens (fixed prompt ${Math.ceil(fixed.length / CHARS_PER_TOKEN)}, ${specs.length} tool specs ${Math.ceil(JSON.stringify(specs).length / CHARS_PER_TOKEN)})`);
  assert.ok(tokens <= PREFIX_BUDGET_TOKENS, `the stable prefix is ${tokens} tokens, over the budget of ${PREFIX_BUDGET_TOKENS}`);
});

test("turn 2 of a chat repeats turn 1's request byte for byte before the new message (the engine's cache reuses it)", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "kesher-prefix-"));
  const seen: Array<Parameters<ModelTurn>[0]> = [];
  const model: ModelTurn = async (req, _signal, onText) => {
    seen.push(structuredClone(req));
    onText("391");
    return { text: "391", toolCalls: [] };
  };
  const systemPrompt = await buildSystemPrompt({ productName: "KesherAI", outputsFolder: "/data/chats/c/outputs", toolNotes: ["date: 2026-11-29"] });
  // The router picks other tools for the second message (as for "what is the capital of France?" after a sum).
  const routes = [["list_files"], ["web_search", "read_file"]];
  const session = new AgentSession({
    id: "c", modelId: "m", model, mode: "auto", workspace, tools: [...CODE_TOOLS], systemPrompt,
    toolSearch: () => CORE, stablePrefix: () => true,
    route: async () => ({ tools: routes.shift() ?? [], note: "Router note." }),
  });
  const answered = () => new Promise<void>((resolve) => {
    const on = (e: { type: string }) => {
      if (e.type === "assistant") {
        session.off("event", on);
        resolve();
      }
    };
    session.on("event", on);
  });
  for (const text of ["כמה זה 17 כפול 23?", "מה בירת צרפת?"]) {
    const done = answered();
    session.send(text);
    await done;
    await new Promise((r) => setImmediate(r));
  }
  const [one, two] = [seen[0]!, seen[1]!];
  // Everything turn 1 sent stays the start of turn 2: the system turn, the always-sent tools and the first message.
  assert.equal(two.messages[0]!.content, one.messages[0]!.content);
  assert.equal(JSON.stringify(two.messages[1]), JSON.stringify(one.messages[1]));
  assert.deepEqual(two.tools.slice(0, one.tools.length).map((t) => t.name), one.tools.map((t) => t.name));
  assert.equal(JSON.stringify(two.tools.slice(0, one.tools.length)), JSON.stringify(one.tools));
  assert.equal(two.messages.at(-1)!.role, "user");
});

/** A fake tool, to build a core set as big as the real one (24 always-sent tools). */
const fake = (name: string): AgentTool => ({ risk: "safe", spec: { name, description: `The ${name} tool.`, inputSchema: { type: "object" } }, run: async () => ({ output: "" }) });

/** Runs messages through one local chat (core of 24 tools, cap 24) and returns the tool names each request carried. */
async function toolsPerTurn(texts: string[], routes: Array<{ tools: string[]; gate?: { modelId: string; model: ModelTurn; tools: string[] } }>): Promise<string[][]> {
  const workspace = await mkdtemp(join(tmpdir(), "kesher-prefix-"));
  const core = Array.from({ length: 24 }, (_, i) => `core_${String(i).padStart(2, "0")}`);
  const extras = Array.from({ length: 10 }, (_, i) => `extra_${i}`);
  const seen: string[][] = [];
  const model: ModelTurn = async (req, _signal, onText) => {
    seen.push(req.tools.map((t) => t.name));
    onText("ok");
    return { text: "ok", toolCalls: [] };
  };
  const session = new AgentSession({
    id: "t", modelId: "m", model, mode: "auto", workspace, tools: [...core, ...extras].map(fake), systemPrompt: "sys",
    toolSearch: () => core, stablePrefix: () => true, toolCap: () => 24,
    route: async () => routes.shift() ?? { tools: [] },
  });
  for (const text of texts) {
    const done = new Promise<void>((resolve) => {
      const on = (e: { type: string; status?: string }) => {
        if (e.type === "status" && e.status === "idle") {
          session.off("event", on);
          resolve();
        }
      };
      session.on("event", on);
    });
    session.send(text);
    await done;
  }
  return seen;
}

test("24 always-sent tools with a cap of 24: two turns with different messages send the same tool-list prefix", async () => {
  const [one, two] = await toolsPerTurn(["hello", "something else entirely"], [{ tools: ["extra_1", "extra_2", "extra_3"] }, { tools: ["extra_9", "extra_8", "extra_7", "extra_6", "extra_5", "extra_4", "extra_0"] }]);
  const core = one!.filter((n) => n.startsWith("core_"));
  assert.equal(core.length, 24, "no core tool was dropped for a loaded one");
  // The fixed start (always-sent tools and the catalogue) is the same; only the tools a message loads follow it.
  const fixed = one!.indexOf("more_tools") + 1;
  assert.ok(fixed > 26);
  assert.deepEqual(two!.slice(0, fixed), one!.slice(0, fixed), "turn 2 starts with turn 1's fixed part");
  assert.deepEqual(two!.filter((n) => n.startsWith("core_")), core, "the core tools keep their order");
});

test("the gate saying big (or failing) leaves the big model's tool list as it is without a gate", async () => {
  const gateTools = ["extra_5"];
  const empty: ModelTurn = async () => ({ text: "", toolCalls: [] });
  const [plain] = await toolsPerTurn(["what is a cat?"], [{ tools: [] }]);
  const [fellBack] = await toolsPerTurn(["what is a cat?"], [{ tools: [], gate: { modelId: "cpu/gate", model: empty, tools: gateTools } }]);
  assert.deepEqual(fellBack, plain);
});

test("the gate's quick answer is offered only its light tools", async () => {
  let offered: string[] = [];
  const gate: ModelTurn = async (req, _s, onText) => ((offered = req.tools.map((t) => t.name)), onText("fast"), { text: "fast", toolCalls: [] });
  const seen = await toolsPerTurn(["hi"], [{ tools: [], gate: { modelId: "cpu/gate", model: gate, tools: ["extra_5", "core_03"] } }]);
  assert.deepEqual(offered, ["core_03", "extra_5"]);
  assert.equal(seen.length, 0, "the big model was not asked");
});

test("a browser request loads the browser tools at the end of the list: browser_open is in the first call, the core part is unchanged", async () => {
  const stub = (name: string): AgentTool => ({ spec: { name, description: `${name}.`, inputSchema: { type: "object", properties: {} } }, risk: "read", run: async () => ({ output: "ok" }) } as AgentTool);
  // Twenty browser tools, in the order the router gives them (browser_open first).
  const browser = ["browser_open", "browser_navigate", "browser_read", ...Array.from({ length: 20 }, (_, i) => `browser_x${String(i).padStart(2, "0")}`)];
  const workspace = await mkdtemp(join(tmpdir(), "kesher-prefix-"));
  const seen: Array<Parameters<ModelTurn>[0]> = [];
  const model: ModelTurn = async (req, _signal, onText) => {
    seen.push(structuredClone(req));
    onText("ok");
    return { text: "ok", toolCalls: [] };
  };
  const session = new AgentSession({
    id: "br", modelId: "m", model, mode: "auto", workspace, tools: [...CODE_TOOLS, ...browser.map(stub)],
    systemPrompt: "sys", toolSearch: () => CORE, stablePrefix: () => true,
    route: async () => ({ tools: browser }),
  });
  session.send("Open http://127.0.0.1:1/article and tell me who wrote it");
  await new Promise<void>((resolve) => session.on("event", (e: { type: string }) => e.type === "assistant" && resolve()));
  const names = seen[0]!.tools.map((t) => t.name);
  const firstBrowser = names.findIndex((n) => n.startsWith("browser_"));
  assert.ok(names.includes("browser_open") && names.includes("browser_navigate"), "browser_open and browser_navigate are in the first call");
  assert.ok(names.slice(0, firstBrowser).every((n) => n === "ask_user" || n === "request_access" || CORE.includes(n) || n === "more_tools" || n === "todo" || n === "update_todo" || !n.startsWith("browser_")), "only core tools come before the browser tools");
  assert.ok(names.slice(firstBrowser).filter((n) => CORE.includes(n)).length === 0, "no core tool comes after the browser tools");
});
