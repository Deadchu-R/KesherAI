import { randomInt } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { isLocalRequest, pairedDeviceOf } from "../auth.js";
import { findBridgeFile, mcpbFromDisk } from "../claude-extension.js";
import { connectorTools } from "../mcp-connector-tools.js";
import { travelMcpTools } from "../mcp-travel-tools.js";
import { exposureMcpTools } from "../mcp-exposure-tools.js";
import { editFromApp, userOnlyApproval } from "../hub-approvals.js";
import type { FastifyInstance } from "fastify";
import { branding } from "@kesher/shared";
import type { KesherServices } from "../services.js";
import { modelTurnFor } from "../conversations.js";
import { speechTools } from "../speech-tools.js";
import { BOARD_NAME, findDesignRepo, OUT_DIR, readDesignOut, setBoardNote } from "../design-render.js";
import { readCanvas, mergeCanvas, applyBoardNotes, type Canvas } from "../design-canvas.js";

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

/** All the server's tools: its own, the travel searches (read-only), then the Claude connector's task tools (the same desk and opt-in as the hub's). */
function toolsOf(s: KesherServices): Tool[] {
  return [...ownTools(s), ...travelMcpTools(s.conversations.travelSearchTools()), ...exposureMcpTools(s.toolExposure), ...connectorTools(s.hub ? (q) => s.hub!.askConnector(q) : undefined, s.leadInbox && s.hub ? { inbox: s.leadInbox, allowed: () => s.hub!.connectorOn() } : undefined)];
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
      description: "Answer an approval card in a KesherAI chat (allow or deny a change or command it asked to make). Works only when the user turned it on in KesherAI (Settings → Use KesherAI from other apps); dangerous commands always stay the user's to approve. decision edit (browser and computer steps with an address, text or keys) allows it once with `edited` in place of that field; KesherAI checks the edited step again.",
      inputSchema: { type: "object", properties: { conversation_id: { type: "string" }, request_id: { type: "string" }, decision: { type: "string", enum: ["allow", "deny", "edit"] }, edited: { type: "string", maxLength: 4000, description: "edit only: the field's new value." }, feedback: { type: "string" } }, required: ["conversation_id", "request_id", "decision"] },
      async run(args, signal) {
        if (!s.config.mcpServer.allowApprovals) throw new Error("The user has not let other apps approve KesherAI's cards (KesherAI → Settings → Use KesherAI from other apps). Ask the user to approve it in KesherAI.");
        const id = String(args.conversation_id ?? "");
        const opened = await s.conversations.open(id);
        if (!opened) throw new Error(`No KesherAI conversation ${id}.`);
        const req = (opened.session.events as unknown as Ev[]).find((e) => e.type === "approval_request" && e.requestId === args.request_id);
        if (!req) throw new Error("No such approval card.");
        // A command KesherAI marks dangerous (deleting, installing programs…) "always needs your approval": the user's only.
        if (args.decision !== "deny" && /always needs your approval/i.test(String(req.reason))) throw new Error("This command always needs the user's own approval in KesherAI.");
        // Letting the model see and control the screen, and a browser/computer step asked every time (a sensitive site,
        // an upload, JavaScript), stay the user's own decision, whoever asks.
        const why = (req.control as { why?: unknown } | undefined)?.why;
        if (args.decision !== "deny" && userOnlyApproval({ tool: String(req.name), reason: String(req.reason), ...(Array.isArray(why) ? { why: why.map(String) } : {}) })) throw new Error("This one is approved only by the user, in KesherAI (screen control or a sensitive step).");
        const since = opened.session.events.at(-1)?.seq ?? 0;
        if (args.decision === "edit") {
          const r = await editFromApp(opened.session, String(args.request_id), String(args.edited ?? ""), typeof args.feedback === "string" ? args.feedback : undefined);
          if (!r.ok) throw new Error(r.text);
        } else if (!opened.session.approve(String(args.request_id), args.decision === "allow" ? "allow" : "deny", typeof args.feedback === "string" ? args.feedback : undefined)) throw new Error("That card is no longer waiting.");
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
          {
            name: "list_design_boards",
            description: "List the design-doc boards KesherAI renders itself (the Design page): name, title, group, viewport, size, whether it is newest since Claude last published, Roee's note and when it last changed.",
            inputSchema: { type: "object", properties: {}, additionalProperties: false },
            annotations: { readOnlyHint: true },
            async run() {
              const repo = findDesignRepo([s.config.taskInbox?.repo]);
              if (!repo) return text("No KesherAI source folder with tools/design/scenarios (Settings → Task inbox → folder).");
              const out = join(repo, OUT_DIR);
              const { boards, baseVersion } = await readDesignOut(out);
              if (!boards.length) return text(`No boards yet (base ${baseVersion || "(none)"}).`);
              return text(boards.map((b) => `${b.name} — ${b.title} (${b.group}, ${b.viewport} ${b.w}×${b.h})${b.newest ? " [newest]" : ""}${b.note ? ` note: ${b.note}` : ""} changed ${b.changedAt}`).join("\n"));
            },
          },
          {
            name: "get_design_board",
            description: "One design-doc board by name: its title, group, viewport, size, hash, newest flag, note and canvas position.",
            inputSchema: { type: "object", properties: { name: { type: "string", description: "The board's file name (e.g. Chat.dc.html)." } }, required: ["name"], additionalProperties: false },
            annotations: { readOnlyHint: true },
            async run(args) {
              const name = String(args.name ?? "");
              if (!BOARD_NAME.test(name)) throw new Error("Bad board name.");
              const repo = findDesignRepo([s.config.taskInbox?.repo]);
              if (!repo) throw new Error("No KesherAI source folder with tools/design/scenarios.");
              const out = join(repo, OUT_DIR);
              const { boards } = await readDesignOut(out);
              const b = boards.find((x) => x.name === name);
              if (!b) throw new Error(`No board ${name}.`);
              const canvas = readCanvas(await readFile(join(out, "project/canvas.json"), "utf8").catch(() => ""));
              const pos = canvas.boards[name];
              const lines = [`name: ${b.name}`, `title: ${b.title}`, `group: ${b.group}`, `viewport: ${b.viewport}`, `size: ${b.w}×${b.h}`, `hash: ${b.hash}`, `changed: ${b.changedAt}`, `newest: ${b.newest}`, `note: ${b.note || "(none)"}`];
              if (pos) lines.push(`canvas: x=${pos.x} y=${pos.y} w=${pos.w} h=${pos.h}`);
              return text(lines.join("\n"));
            },
          },
          {
            name: "add_design_board",
            description: "Add a board to the design doc's canvas (a .dc.html file already rendered under project/). Places it below existing boards in its group and marks it newest so it goes in publish.json.",
            inputSchema: { type: "object", properties: { name: { type: "string", description: "The board's file name (e.g. Chat.dc.html)." }, title: { type: "string", description: "Override the board's title (optional; defaults to the one in state.json)." } }, required: ["name"], additionalProperties: false },
            async run(args) {
              const name = String(args.name ?? "");
              if (!BOARD_NAME.test(name)) throw new Error("Bad board name.");
              const repo = findDesignRepo([s.config.taskInbox?.repo]);
              if (!repo) throw new Error("No KesherAI source folder with tools/design/scenarios.");
              const out = join(repo, OUT_DIR);
              const state = JSON.parse(await readFile(join(out, "state.json"), "utf8").catch(() => "{}")) as { boards?: Record<string, { title: string; group: string; viewport: string; w: number; h: number }>; pending?: string[] };
              const b = state.boards?.[name];
              if (!b) throw new Error(`Board ${name} is not rendered yet (run a render first).`);
              const title = typeof args.title === "string" && args.title.trim() ? args.title.trim() : b.title;
              const canvasFile = join(out, "project/canvas.json");
              const canvas = readCanvas(await readFile(canvasFile, "utf8").catch(() => ""));
              const merged = mergeCanvas(canvas, [{ name, title, group: b.group, w: b.w, h: b.h }], { added: [name], changed: [] }, {});
              await writeFile(canvasFile, JSON.stringify(merged, null, 1));
              if (!state.pending?.includes(name)) {
                state.pending = [...(state.pending ?? []), name];
                await writeFile(join(out, "state.json"), JSON.stringify(state, null, 1));
              }
              return text(`Added ${name} to the canvas (${b.group}, ${b.viewport} ${b.w}×${b.h}).`);
            },
          },
          {
            name: "replace_design_board",
            description: "Replace a board's picture and HTML with a new render: updates state.json, writes the shot and .dc.html, marks it newest and puts it in publish.json.",
            inputSchema: { type: "object", properties: { name: { type: "string", description: "The board's file name." }, pngBase64: { type: "string", description: "The new picture, base64-encoded PNG." }, title: { type: "string", description: "New title (optional)." } }, required: ["name", "pngBase64"], additionalProperties: false },
            async run(args) {
              const name = String(args.name ?? "");
              if (!BOARD_NAME.test(name)) throw new Error("Bad board name.");
              const pngB64 = String(args.pngBase64 ?? "");
              if (!pngB64) throw new Error("Give pngBase64.");
              const png = Buffer.from(pngB64, "base64");
              if (png.length < 24 || png.readUInt32BE(0) !== 0x89504e47) throw new Error("pngBase64 is not a valid PNG.");
              const repo = findDesignRepo([s.config.taskInbox?.repo]);
              if (!repo) throw new Error("No KesherAI source folder with tools/design/scenarios.");
              const out = join(repo, OUT_DIR);
              const state = JSON.parse(await readFile(join(out, "state.json"), "utf8").catch(() => "{}")) as { boards?: Record<string, { title: string; group: string; viewport: string; w: number; h: number; hash: string; changedAt: string }>; pending?: string[]; base?: string };
              const prev = state.boards?.[name];
              if (!prev) throw new Error(`Board ${name} is not in state.json (add it first or render).`);
              const title = typeof args.title === "string" && args.title.trim() ? args.title.trim() : prev.title;
              const w = prev.w;
              const h = Math.round((png.readUInt32BE(20) * w) / png.readUInt32BE(16));
              const hash = (await import("node:crypto")).createHash("sha256").update(png).digest("hex");
              const at = new Date().toISOString();
              state.boards = { ...(state.boards ?? {}), [name]: { ...prev, title, w, h, hash, changedAt: at } };
              if (!state.pending?.includes(name)) state.pending = [...(state.pending ?? []), name];
              await mkdir(join(out, "shots"), { recursive: true });
              await mkdir(join(out, "project"), { recursive: true });
              await writeFile(join(out, "shots", name.replace(/\.dc\.html$/, ".png")), png);
              await writeFile(join(out, "project", name), (await import("../design-canvas.js")).boardHtml(title, w, h, png.toString("base64")));
              await writeFile(join(out, "state.json"), JSON.stringify(state, null, 1));
              const canvasFile = join(out, "project/canvas.json");
              const canvas = readCanvas(await readFile(canvasFile, "utf8").catch(() => ""));
              const merged = mergeCanvas(canvas, [{ name, title, group: prev.group, w, h }], { added: [], changed: [name] }, {});
              await writeFile(canvasFile, JSON.stringify(merged, null, 1));
              return text(`Replaced ${name} (${w}×${h}, hash ${hash.slice(0, 12)}…).`);
            },
          },
          {
            name: "move_design_board",
            description: "Move a board on the design-doc canvas (changes its x,y in canvas.json).",
            inputSchema: { type: "object", properties: { name: { type: "string", description: "The board's file name." }, x: { type: "number", description: "New x on the canvas." }, y: { type: "number", description: "New y on the canvas." } }, required: ["name", "x", "y"], additionalProperties: false },
            async run(args) {
              const name = String(args.name ?? "");
              if (!BOARD_NAME.test(name)) throw new Error("Bad board name.");
              const x = Number(args.x);
              const y = Number(args.y);
              if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error("x and y must be numbers.");
              const repo = findDesignRepo([s.config.taskInbox?.repo]);
              if (!repo) throw new Error("No KesherAI source folder with tools/design/scenarios.");
              const out = join(repo, OUT_DIR);
              const canvasFile = join(out, "project/canvas.json");
              const canvas = readCanvas(await readFile(canvasFile, "utf8").catch(() => ""));
              const b = canvas.boards[name];
              if (!b) throw new Error(`Board ${name} is not on the canvas.`);
              canvas.boards[name] = { ...b, x, y };
              await writeFile(canvasFile, JSON.stringify(canvas, null, 1));
              return text(`Moved ${name} to (${x}, ${y}).`);
            },
          },
          {
            name: "mark_design_board_newest",
            description: "Mark a board newest (or clear the mark): it will carry the 'newest' note on the canvas and go in publish.json until Claude publishes.",
            inputSchema: { type: "object", properties: { name: { type: "string", description: "The board's file name." }, newest: { type: "boolean", description: "True to mark newest, false to clear." } }, required: ["name", "newest"], additionalProperties: false },
            async run(args) {
              const name = String(args.name ?? "");
              if (!BOARD_NAME.test(name)) throw new Error("Bad board name.");
              const newest = args.newest !== false;
              const repo = findDesignRepo([s.config.taskInbox?.repo]);
              if (!repo) throw new Error("No KesherAI source folder with tools/design/scenarios.");
              const out = join(repo, OUT_DIR);
              const state = JSON.parse(await readFile(join(out, "state.json"), "utf8").catch(() => "{}")) as { boards?: Record<string, unknown>; pending?: string[] };
              if (!state.boards?.[name]) throw new Error(`Board ${name} is not in state.json.`);
              const pending = new Set(state.pending ?? []);
              if (newest) pending.add(name);
              else pending.delete(name);
              state.pending = [...pending];
              await writeFile(join(out, "state.json"), JSON.stringify(state, null, 1));
              // Refresh the canvas notes so the newest sticker moves.
              const canvasFile = join(out, "project/canvas.json");
              const canvas = readCanvas(await readFile(canvasFile, "utf8").catch(() => ""));
              const notes = JSON.parse(await readFile(join(out, "notes.json"), "utf8").catch(() => "{}")) as Record<string, string>;
              const merged = applyBoardNotes(canvas, notes);
              await writeFile(canvasFile, JSON.stringify(merged, null, 1));
              return text(`${newest ? "Marked" : "Cleared"} ${name} as newest.`);
            },
          },
          {
            name: "comment_design_board",
            description: "Set or clear Roee's note on a design-doc board (also updates the canvas note and publish.json).",
            inputSchema: { type: "object", properties: { name: { type: "string", description: "The board's file name." }, note: { type: "string", description: "The note text; empty clears it." } }, required: ["name"], additionalProperties: false },
            async run(args) {
              const name = String(args.name ?? "");
              if (!BOARD_NAME.test(name)) throw new Error("Bad board name.");
              const repo = findDesignRepo([s.config.taskInbox?.repo]);
              if (!repo) throw new Error("No KesherAI source folder with tools/design/scenarios.");
              const out = join(repo, OUT_DIR);
              await setBoardNote(out, name, String(args.note ?? ""));
              return text(args.note ? `Saved note on ${name}.` : `Cleared note on ${name}.`);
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
        // The lead session works through these tools: a life sign that holds an update and resumes it (lead-session.ts).
        // Quick answers come from outside programs (a game's players), not from a lead.
        if (tool.name !== "kesher_ask") s.leadSession?.seen();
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
