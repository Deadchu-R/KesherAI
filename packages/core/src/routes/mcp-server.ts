import { randomInt } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { isLocalRequest, pairedDeviceOf } from "../auth.js";
import { findBridgeFile, mcpbFromDisk } from "../claude-extension.js";
import { connectorTools } from "../mcp-connector-tools.js";
import { travelMcpTools } from "../mcp-travel-tools.js";
import { userOnlyApproval } from "../hub-approvals.js";
import type { FastifyInstance } from "fastify";
import { branding, getMcpBus } from "@kesher/shared";
import type { McpTool } from "@kesher/shared";
import type { KesherServices } from "../services.js";
import { modelTurnFor } from "../conversations.js";
import { speechTools } from "../speech-tools.js";
import { browserTools } from "../browser-bridge.js";

/**
 * KesherAI as an MCP server, so other AI apps (Claude Code, Claude Desktop,
 * Cursor, VS Code, …) can use what KesherAI has on this computer: its local
 * models, knowledge bases, image models and speech to text.
 *
 * Streamable HTTP at `/mcp` (JSON answers, no streaming needed). Requests
 * from this computer need nothing; from other devices they need the remote
 * access token, like the rest of the API.
 */

interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
  run(args: Record<string, unknown>, signal: AbortSignal): Promise<Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>>;
}

const text = (t: string) => [{ type: "text" as const, text: t }];

type Ev = { type: string; seq: number } & Record<string, unknown>;

/**
 * What happened in a conversation after one point, for another app: the
 * answer, each step (tool, ok, a short output) and the cards waiting for the
 * user. Long outputs are cut so a chat stays cheap to follow.
 */
export function summarizeEvents(events: Ev[], since: number, pending: Set<string>): string {
  const lines: string[] = [];
  const results = new Map<string, Ev>();
  for (const e of events) if (e.seq > since && e.type === "tool_result") results.set(String(e.callId), e);
  for (const e of events) {
    if (e.seq <= since) continue;
    if (e.type === "tool_call") {
      const r = results.get(String(e.callId));
      const out = r ? String(r.output ?? "").replace(/\s+/g, " ").slice(0, 300) : "(running or waiting)";
      lines.push(`• ${String(e.name)} ${r ? (r.ok ? "✓" : "✗") : "…"} ${out}`);
    } else if (e.type === "assistant") lines.push(`\nKesherAI: ${String(e.text).replace(/<think>[\s\S]*?<\/think>\s*/g, "")}`);
    else if (e.type === "approval_request" && pending.has(String(e.requestId))) lines.push(`\n⏸ WAITING FOR APPROVAL (request_id ${String(e.requestId)}): ${String(e.name)} — ${String(e.reason)}\n${String(e.preview).slice(0, 1500)}`);
    else if (e.type === "question" && !events.some((x) => x.type === "answer" && x.questionId === e.questionId)) lines.push(`\n❓ KesherAI asks the user: ${String(e.question)}`);
    else if (e.type === "note") lines.push(`(${String(e.text)})`);
    else if (e.type === "status" && e.status === "error") lines.push(`Error: ${String(e.message ?? "")}`);
  }
  return lines.join("\n").trim();
}

/**
 * Adapts an internal AgentTool to the MCP Tool shape used by this server.
 * Approval, gating and preview stay the agent loop's job; the MCP surface
 * here is read/call only, so we run the tool directly with a minimal context.
 */
function agentToolAsMcp(t: import("@kesher/agent").AgentTool, s: KesherServices): Tool {
  return {
    name: t.spec.name,
    description: t.spec.description,
    inputSchema: t.spec.inputSchema as Record<string, unknown>,
    async run(args, signal) {
      const ctx = {
        signal,
        workspace: undefined,
        extraRoots: [],
        config: s.config,
        paths: s.paths,
      } as never;
      const out = await t.run(args, ctx);
      const content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [];
      if (typeof out.output === "string" && out.output) content.push({ type: "text", text: out.output });
      if (Array.isArray(out.images)) {
        for (const img of out.images) {
          if (img && typeof img.data === "string" && typeof img.mimeType === "string") {
            content.push({ type: "image", data: img.data, mimeType: img.mimeType });
          }
        }
      }
      if (!content.length) content.push({ type: "text", text: "(no output)" });
      return content;
    },
  };
}

/** Browser tools exposed via MCP (read-only snapshot + click/type subset). */
function browserMcpTools(s: KesherServices): Tool[] {
  const bridge = s.browser;
  if (!bridge) return [];
  const all = browserTools(bridge);
  const allowed = new Set([
    "browser_read",
    "browser_snapshot",
    "browser_screenshot",
    "browser_tabs",
    "browser_open",
    "browser_click",
    "browser_type",
    "browser_navigate",
    "browser_wait",
    "browser_console",
    "browser_network",
  ]);
  return all.filter((t) => allowed.has(t.spec.name)).map((t) => agentToolAsMcp(t, s));
}

/** PC Health disk-manager tools exposed via MCP (index status, browse, recs). Calls the disk-index module directly instead of going through HTTP. */
function pcHealthMcpTools(s: KesherServices): Tool[] {
  const text = (t: string) => [{ type: "text" as const, text: t }];
  let indexPromise: Promise<import("../disk-index.js").DiskIndex | undefined> | undefined;
  const getIndex = () =>
    (indexPromise ??= import("../disk-index.js")
      .then(async (m) => m.loadIndex(s.paths.root))
      .catch(() => undefined));
  return [
    {
      name: "pc_health_disk_index",
      description: "PC Health disk index status: when it last finished, how many entries and bytes it covers.",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
      async run() {
        const idx = await getIndex();
        if (!idx) return text("The drive has not been indexed yet.");
        return text(JSON.stringify({ at: idx.at, ms: idx.ms, root: idx.root, entries: idx.entries, bytes: idx.tree.b }, null, 2));
      },
    },
    {
      name: "pc_health_disk_browse",
      description: "Browse a folder from the PC Health disk index. Give path (default: drive root). Returns entries with size and kind.",
      inputSchema: { type: "object", properties: { path: { type: "string", description: "Folder path to browse." } } },
      annotations: { readOnlyHint: true },
      async run(args: Record<string, unknown>) {
        const idx = await getIndex();
        if (!idx) throw new Error("The drive has not been indexed yet.");
        const { browse } = await import("../disk-index.js");
        const { diskEnv } = await import("../disk-rules.js");
        const e = diskEnv();
        const path = typeof args.path === "string" ? args.path : undefined;
        const b = browse(idx, path, e);
        if (!b) throw new Error("That folder is not in the index (too small, or not scanned).");
        return text(JSON.stringify(b, null, 2));
      },
    },
    {
      name: "pc_health_disk_recs",
      description: "PC Health disk cleanup recommendations: safe, check and admin buckets with byte totals.",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
      async run() {
        const idx = await getIndex();
        if (!idx) return text("The drive has not been indexed yet.");
        const { recommend, diskEnv } = await import("../disk-rules.js");
        const e = diskEnv();
        const list = recommend(idx, e);
        const sum = (r: string, admin?: boolean) =>
          list.filter((x) => x.risk === r && x.action !== "advice" && (admin === undefined || x.admin === admin)).reduce((t, x) => t + x.bytes, 0);
        return text(JSON.stringify({ recs: list, totals: { safe: sum("safe"), safeNeedsAdmin: sum("safe", true), check: sum("check") } }, null, 2));
      },
    },
  ];
}

/** Research Library (knowledge bases) tools exposed via MCP. */
function researchLibraryMcpTools(s: KesherServices): Tool[] {
  const text = (t: string) => [{ type: "text" as const, text: t }];
  return [
    {
      name: "research_library_list",
      description: "List the user's KesherAI knowledge bases (Research Library): name, folders, URLs and creation date.",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
      async run() {
        const list = await s.knowledge.list();
        if (!list.length) return text("No knowledge bases yet (KesherAI → Knowledge).");
        return text(list.map((b) => `${b.name} — ${b.folders.length} folders, ${b.urls.length} URLs, created ${b.createdAt.slice(0, 10)}`).join("\n"));
      },
    },
    {
      name: "research_library_search",
      description: "Search the user's KesherAI knowledge bases (Research Library). Returns passages with source and page; cite them.",
      inputSchema: { type: "object", properties: { query: { type: "string" }, base: { type: "string", description: "A knowledge base name; leave out for all." } }, required: ["query"] },
      annotations: { readOnlyHint: true },
      async run(args: Record<string, unknown>) {
        const q = String(args.query ?? "").trim();
        if (!q) throw new Error("Give a query.");
        const hits = await s.knowledge.search(q, typeof args.base === "string" ? args.base : undefined);
        if (!hits.length) return text("Nothing found.");
        return text(hits.map((h, i) => `[${i + 1}] ${h.source}${/^https?:/.test(h.source) ? "" : `, p. ${h.page}`} (${h.base})\n${h.text}`).join("\n\n"));
      },
    },
  ];
}

/** All the server's tools: its own, Browser, PC Health, Research Library, travel, then the Claude connector's task tools. Also registers them on the in-process MCP bus. */
function toolsOf(s: KesherServices): Tool[] {
  const all = [
    ...ownTools(s),
    ...browserMcpTools(s),
    ...pcHealthMcpTools(s),
    ...researchLibraryMcpTools(s),
    ...travelMcpTools(s.conversations.travelSearchTools()),
    ...connectorTools(s.hub ? (q) => s.hub!.askConnector(q) : undefined, s.leadInbox && s.hub ? { inbox: s.leadInbox, allowed: () => s.hub!.connectorOn() } : undefined),
  ];
  const bus = getMcpBus();
  const asMcp: McpTool[] = all.map((t) => ({ spec: { name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: t.annotations }, run: (args, signal) => t.run(args, signal) }));
  bus.register({ id: "kesher-mcp-server", tools: () => asMcp });
  return all;
}

function ownTools(s: KesherServices): Tool[] {
  const chatModel = (id?: unknown) => (typeof id === "string" && id.trim() ? id.trim() : s.config.activeModels.chat);
  const speech = speechTools({ whisper: s.whisper, speech: () => s.config.speech, providers: () => s.config.providers }).find((t) => t.spec.name === "transcribe_audio")!;
  /** Waits until the conversation stops running (idle, error, or waiting for the user), or time runs out. */
  const settle = async (id: string, seconds: number, signal: AbortSignal) => {
    const opened = await s.conversations.open(id);
    if (!opened) throw new Error(`No KesherAI conversation ${id}.`);
    const { session } = opened;
    const until = Date.now() + Math.min(Math.max(seconds, 1), 600) * 1000;
    while (Date.now() < until && !signal.aborted && (session.info().status === "running" || session.busy)) await new Promise((r) => setTimeout(r, 500));
    return session;
  };
  const report = (id: string, session: Awaited<ReturnType<typeof settle>>, since: number) => {
    const info = session.info();
    const body = summarizeEvents(session.events as unknown as Ev[], since, new Set(info.pendingApprovals));
    const state = info.status === "running" ? "STILL WORKING — call kesher_read again to follow it." : info.pendingApprovals.length ? `WAITING: ${info.pendingApprovals.length} approval card(s) in KesherAI.` : info.status === "waiting" ? "WAITING for an answer from the user." : info.status === "error" ? "STOPPED WITH AN ERROR." : "DONE.";
    return text(`conversation_id: ${id}\nstatus: ${state}\n\n${body || "(nothing yet)"}`);
  };
  const lastUserSeq = (events: Ev[]) => [...events].reverse().find((e) => e.type === "user")?.seq ?? 0;
  return [
    {
      name: "kesher_chat",
      description:
        "Give KesherAI a task in words, as the user would in its chat: it works with its own tools on this computer (files, commands, Unity, Unreal, builds, Google Drive…) and its own models. Starts a new KesherAI chat, or continues one with conversation_id. Waits up to wait_seconds, then returns KesherAI's answer, each step it took, and any approval card waiting (changes and commands still ask the user in KesherAI unless they allowed it). For long work, call kesher_read later.",
      inputSchema: {
        type: "object",
        properties: {
          text: { type: "string", description: "The task or message, with everything KesherAI needs to know." },
          conversation_id: { type: "string", description: "Continue this KesherAI chat (leave out for a new one)." },
          model: { type: "string", description: "A model id from list_models for a new chat (default: KesherAI's active chat model)." },
          wait_seconds: { type: "number", description: "How long to wait for the answer (default 120, at most 600)." },
        },
        required: ["text"],
      },
      async run(args, signal) {
        const msg = String(args.text ?? "").trim();
        if (!msg) throw new Error("Give the text.");
        let id = typeof args.conversation_id === "string" && args.conversation_id.trim() ? args.conversation_id.trim() : "";
        if (!id) {
          const c = await s.conversations.create({ kind: "chat", ...(typeof args.model === "string" && args.model.trim() ? { modelId: args.model.trim() } : {}), title: `From Claude: ${msg.slice(0, 50)}` });
          id = c.id;
        }
        const opened = await s.conversations.open(id);
        if (!opened) throw new Error(`No KesherAI conversation ${id}.`);
        const since = opened.session.events.at(-1)?.seq ?? 0;
        await s.conversations.send(id, msg);
        await new Promise((r) => setTimeout(r, 300));
        const session = await settle(id, Number(args.wait_seconds) || 120, signal);
        return report(id, session, since);
      },
    },
    {
      name: "kesher_read",
      description: "Follow a KesherAI chat: what it did and said since the last message sent to it (or since a seq), its status, and approval cards waiting. Can wait a while for it to finish.",
      inputSchema: { type: "object", properties: { conversation_id: { type: "string" }, wait_seconds: { type: "number", description: "Wait up to this long while it is still working (default 0)." } }, required: ["conversation_id"] },
      annotations: { readOnlyHint: true },
      async run(args, signal) {
        const id = String(args.conversation_id ?? "");
        const session = await settle(id, Number(args.wait_seconds) || 0, signal);
        return report(id, session, lastUserSeq(session.events as unknown as Ev[]) - 1);
      },
    },
    {
      name: "kesher_list_chats",
      description: "KesherAI's recent chats (id, title, when, and whether each is working or waiting for the user).",
      inputSchema: { type: "object", properties: { limit: { type: "number" } } },
      annotations: { readOnlyHint: true },
      async run(args) {
        const act = s.conversations.activity();
        const list = s.library
          .listConversations()
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
          .slice(0, Math.min(Math.max(Number(args.limit) || 15, 1), 50));
        return text(list.map((c) => `${c.id} — ${c.title} (${c.updatedAt.slice(0, 16).replace("T", " ")}${act[c.id] ? `, ${act[c.id]}` : ""})`).join("\n") || "No chats yet.");
      },
    },
    {
      name: "kesher_approve",
      description: "Answer an approval card in a KesherAI chat (allow or deny a change or command it asked to make). Works only when the user turned it on in KesherAI (Settings → Use KesherAI from other apps); dangerous commands always stay the user's to approve.",
      inputSchema: { type: "object", properties: { conversation_id: { type: "string" }, request_id: { type: "string" }, decision: { type: "string", enum: ["allow", "deny"] }, feedback: { type: "string" } }, required: ["conversation_id", "request_id", "decision"] },
      async run(args, signal) {
        if (!s.config.mcpServer.allowApprovals) throw new Error("The user has not let other apps approve KesherAI's cards (KesherAI → Settings → Use KesherAI from other apps). Ask the user to approve it in KesherAI.");
        const id = String(args.conversation_id ?? "");
        const opened = await s.conversations.open(id);
        if (!opened) throw new Error(`No KesherAI conversation ${id}.`);
        const req = (opened.session.events as unknown as Ev[]).find((e) => e.type === "approval_request" && e.requestId === args.request_id);
        if (!req) throw new Error("No such approval card.");
        // A command KesherAI marks dangerous (deleting, installing programs…) "always needs your approval": the user's only.
        if (args.decision === "allow" && /always needs your approval/i.test(String(req.reason))) throw new Error("This command always needs the user's own approval in KesherAI.");
        // Letting the model see and control the screen, and a browser/computer step asked every time (a sensitive site,
        // an upload, JavaScript), stay the user's own decision, whoever asks.
        const why = (req.control as { why?: unknown } | undefined)?.why;
        if (args.decision === "allow" && userOnlyApproval({ tool: String(req.name), reason: String(req.reason), ...(Array.isArray(why) ? { why: why.map(String) } : {}) })) throw new Error("This one is approved only by the user, in KesherAI (screen control or a sensitive step).");
        const since = opened.session.events.at(-1)?.seq ?? 0;
        if (!opened.session.approve(String(args.request_id), args.decision === "allow" ? "allow" : "deny", typeof args.feedback === "string" ? args.feedback : undefined)) throw new Error("That card is no longer waiting.");
        await new Promise((r) => setTimeout(r, 300));
        const session = await settle(id, 120, signal);
        return report(id, session, since);
      },
    },
    {
      name: "list_models",
      description: "List the AI models KesherAI can use on this computer (local engines like llama.cpp, Ollama, LM Studio, and connected cloud services), with their ids.",
      inputSchema: { type: "object", properties: { category: { type: "string", description: "chat, image, video… (default: all)" } } },
      annotations: { readOnlyHint: true },
      async run(args) {
        const { models } = await s.registry.listAllModels(4000);
        const cat = typeof args.category === "string" ? args.category : "";
        const list = models.filter((m) => !cat || m.category === cat);
        const active = s.config.activeModels;
        return text(list.length ? list.map((m) => `${m.id} — ${m.name} (${m.category}, ${m.location})${Object.values(active).includes(m.id) ? " [active]" : ""}`).join("\n") : "No models found. Open KesherAI → Models to add one.");
      },
    },
    {
      name: "ask_model",
      description: "Ask one of KesherAI's models (by default the active local chat model) and get its answer. Use it to hand a task to a private local model, or to get a second opinion.",
      inputSchema: {
        type: "object",
        properties: {
          prompt: { type: "string" },
          system: { type: "string", description: "Optional instructions." },
          model: { type: "string", description: "A model id from list_models; leave out for the active chat model." },
        },
        required: ["prompt"],
      },
      async run(args, signal) {
        const id = chatModel(args.model);
        if (!id) throw new Error("No chat model is active in KesherAI. Pick one on its Models page.");
        const turn = modelTurnFor(s.registry, id);
        const messages = [
          ...(typeof args.system === "string" && args.system.trim() ? [{ role: "system" as const, content: args.system }] : []),
          { role: "user" as const, content: String(args.prompt ?? "") },
        ];
        const r = await turn({ messages, tools: [] }, signal, () => undefined);
        return text(r.text.replace(/<think>[\s\S]*?<\/think>\s*/g, "").trim() || "(empty answer)");
      },
    },
    {
      name: "search_knowledge",
      description: "Search the user's KesherAI knowledge bases (their documents and saved web pages). Returns passages with their source and page; cite them.",
      inputSchema: { type: "object", properties: { query: { type: "string" }, base: { type: "string", description: "A knowledge base's name; leave out for all." } }, required: ["query"] },
      annotations: { readOnlyHint: true },
      async run(args) {
        const hits = await s.knowledge.search(String(args.query ?? ""), typeof args.base === "string" ? args.base : undefined);
        const bases = (await s.knowledge.list()).map((b) => b.name);
        if (!bases.length) return text("The user has no knowledge bases yet (KesherAI → Knowledge).");
        if (!hits.length) return text(`Nothing found. Knowledge bases: ${bases.join(", ")}.`);
        return text(hits.map((h, i) => `[${i + 1}] ${h.source}${/^https?:/.test(h.source) ? "" : `, p. ${h.page}`} (${h.base})\n${h.text}`).join("\n\n"));
      },
    },
    {
      name: "generate_image",
      description: "Make an image with KesherAI's active image model (on this computer when it has one). Returns the picture and where it was saved.",
      inputSchema: { type: "object", properties: { prompt: { type: "string" }, width: { type: "number" }, height: { type: "number" } }, required: ["prompt"] },
      async run(args, signal) {
        const id = s.config.activeModels.image;
        if (!id) throw new Error("No image model is active in KesherAI. Pick one on its Models page.");
        const { provider, providerModelId } = s.registry.resolve(id);
        if (!provider.generateImage) throw new Error(`${id} does not make images.`);
        const size = (v: unknown) => Math.min(2048, Math.max(256, Math.round((Number(v) || 1024) / 64) * 64));
        const files = await provider.generateImage({ providerModelId, prompt: String(args.prompt ?? ""), width: size(args.width), height: size(args.height), steps: 20, seed: randomInt(2 ** 31) }, signal);
        const dir = join(s.paths.root, "outputs", "mcp");
        await mkdir(dir, { recursive: true });
        const out: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> = [];
        for (const f of files) {
          const asset = await s.assets.save(f.data, f.mimeType, { sourceModelId: id });
          const file = join(dir, `${asset.id}.${f.mimeType.split("/")[1] ?? "png"}`);
          await writeFile(file, f.data);
          out.push({ type: "image", data: Buffer.from(f.data).toString("base64"), mimeType: f.mimeType }, { type: "text", text: `Saved to ${file}` });
        }
        return out;
      },
    },
    {
      name: "transcribe_audio",
      description: "Turn an audio or video file on this computer into text with KesherAI's speech engine (whisper, on this computer). Give the file's full path.",
      inputSchema: { type: "object", properties: { path: { type: "string", description: "Full path of the file." }, language: { type: "string" }, timestamps: { type: "boolean" } }, required: ["path"] },
      annotations: { readOnlyHint: true },
      async run(args) {
        const path = String(args.path ?? "");
        if (!isAbsolute(path)) throw new Error("Give the file's full path.");
        const r = await speech.run(args, { extraRoots: [path] } as never);
        return text(r.output);
      },
    },
  ];
}

const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

/**
 * The `/mcp` endpoint.
 *
 * @param app - Fastify instance.
 * @param s - Services.
 */
export async function mcpServerRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  /** How to add KesherAI to other apps: the address and ready-made settings for each. */
  // Seen from a paired device too (the phone app's Settings), to read only: it holds no secrets. Changes stay on this computer.
  app.get("/api/mcp-server", async (req, reply) => {
    if (!isLocalRequest(req) && !pairedDeviceOf(req)) return reply.code(403).send({ error: "Only on this computer or a paired device." });
    const url = `http://127.0.0.1:${s.config.port}/mcp`;
    const bridge = findBridgeFile();
    const electron = !!process.versions.electron;
    const stdio = bridge ? { command: electron ? process.execPath : "node", args: [bridge, url], ...(electron ? { env: { ELECTRON_RUN_AS_NODE: "1" } } : {}) } : undefined;
    return {
      enabled: s.config.mcpServer.enabled,
      allowApprovals: s.config.mcpServer.allowApprovals,
      url,
      /** Whether the Claude Desktop extension (.mcpb) can be made here (the bridge file is there). */
      extension: !!bridge,
      tools: toolsOf(s).map((t) => t.name),
      snippets: {
        claudeCode: `claude mcp add --transport http kesherai ${url}`,
        cursor: JSON.stringify({ mcpServers: { kesherai: { url } } }, null, 2),
        vscode: JSON.stringify({ servers: { kesherai: { type: "http", url } } }, null, 2),
        ...(stdio ? { claudeDesktop: JSON.stringify({ mcpServers: { kesherai: stdio } }, null, 2) } : {}),
      },
    };
  });
  // The Claude Desktop extension (.mcpb), made on request: this computer only (it is for Claude Desktop on this PC).
  app.get("/api/mcp-server/claude-desktop.mcpb", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Only on this computer." });
    const bytes = await mcpbFromDisk({ version: (await s.updater.version()).version, url: `http://127.0.0.1:${s.config.port}/mcp`, tools: toolsOf(s).map((t) => ({ name: t.name, description: t.description })) });
    if (!bytes) return reply.code(404).send({ error: "The bridge file is missing from this install." });
    return reply.header("content-type", "application/octet-stream").header("content-disposition", 'attachment; filename="KesherAI.mcpb"').header("cache-control", "no-store").send(Buffer.from(bytes));
  });
  app.put<{ Body: { enabled?: boolean; allowApprovals?: boolean } }>("/api/mcp-server", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Only on this computer." });
    if (typeof req.body?.enabled === "boolean") s.config.mcpServer.enabled = req.body.enabled;
    if (typeof req.body?.allowApprovals === "boolean") s.config.mcpServer.allowApprovals = req.body.allowApprovals;
    await s.saveConfig();
    return { enabled: s.config.mcpServer.enabled, allowApprovals: s.config.mcpServer.allowApprovals };
  });

  app.get("/mcp", async (_req, reply) => reply.code(405).header("allow", "POST").send({ error: "KesherAI's MCP server answers POST requests (Streamable HTTP)." }));
  app.delete("/mcp", async (_req, reply) => reply.code(405).send());
  app.post<{ Body: { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> } | unknown[] }>("/mcp", async (req, reply) => {
    if (!s.config.mcpServer.enabled) return reply.code(403).send({ error: "KesherAI's MCP server is turned off (Settings → Use KesherAI from other apps)." });
    const msg = req.body;
    if (Array.isArray(msg) || !msg || typeof msg !== "object") return reply.code(400).send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Send one JSON-RPC message." } });
    const { id, method, params } = msg as { id?: string | number | null; method?: string; params?: Record<string, unknown> };
    const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result });
    const fail = (code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
    if (id === undefined) return reply.code(202).send(); // a notification
    switch (method) {
      case "initialize": {
        const asked = typeof params?.protocolVersion === "string" ? params.protocolVersion : "";
        return ok({
          protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: branding.productName, title: branding.productName, version: (await s.updater.version()).version },
          instructions: `${branding.productName} runs AI models and an agent on the user's own computer. Use kesher_chat to give it a task as the user would (it uses its own tools: files, commands, Unity, Unreal, builds, Google Drive) and kesher_read to follow it; ask_model to hand a question to a private local model; search_knowledge for the user's documents; generate_image and transcribe_audio for media. flight_prices, travel_search_flights, travel_search_stays, stay_search and tour_search search travel (read-only; no booking); kesher_tasks, kesher_task, kesher_add_task, kesher_task_action, kesher_quotas and kesher_agents show and run its task inbox (they need its "Claude connector may read and run" setting). Its approval cards stay the user's unless they let you answer them.`,
        });
      }
      case "ping":
        return ok({});
      case "tools/list":
        return ok({ tools: toolsOf(s).map(({ run: _r, ...t }) => t) });
      case "tools/call": {
        const tool = toolsOf(s).find((t) => t.name === params?.name);
        if (!tool) return fail(-32602, `Unknown tool: ${String(params?.name)}`);
        const abort = new AbortController();
        reply.raw.on("close", () => !reply.raw.writableFinished && abort.abort());
        try {
          return ok({ content: await tool.run((params?.arguments as Record<string, unknown>) ?? {}, abort.signal), isError: false });
        } catch (e) {
          return ok({ content: text((e as Error).message), isError: true });
        }
      }
      default:
        return fail(-32601, `Method not found: ${String(method)}`);
    }
  });
}
