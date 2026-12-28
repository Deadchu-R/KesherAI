import { STRENGTH_LABELS, STRENGTHS, type Strength } from "../model-router.js";
import type { FastifyInstance } from "fastify";
import { takeGameShot } from "./game.js";
import { cloudFolders } from "../cloud-folders.js";
import { HELPER_RULE } from "../delegate.js";
import { activeGrants, GRANT_CHOICES, grantFor, withGrant, type GrantChoice } from "../approval-grants.js";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { createReadStream, existsSync } from "node:fs";
import { basename, dirname, join, resolve as resolvePath, sep as pathSep } from "node:path";
import { randomUUID } from "node:crypto";
import type { AgentEvent, Conversation, ConversationKind, PermissionMode, Project, RunChoice, Teammate, ThinkingLevel } from "@kesher/shared";
import { applyControlEdit, cleanRunChoice, NumberMatchStore, phoneView, STOP_AND_UPDATE_LABEL, THINKING_LEVELS, updateWaitsLine, updateWaitsOf, updatesAllowedNow, VOICE_CUT_MAX } from "@kesher/shared";
import type { KesherServices } from "../services.js";
import { startSSE } from "../sse.js";
import { assertFolder, NoModelError } from "../conversations.js";
import { EXPORT_SOURCES, geminiHtmlToActivity, readExport, readJanThreads, type GeminiSplit } from "../chat-import.js";
import { ImportSessions } from "../import-session.js";
import { chatSlug, parseInstagram, parseWhatsApp, writePeopleChat } from "../people-chats.js";
import { readClaudeSession } from "../claude-code-import.js";
import { findClaudeSessionsFast } from "../kesherd-claude-sessions.js";
import { askRunDiff } from "../kesherd-run-changes.js";
import { kesherdTarget } from "../kesherd-probe.js";
import { askClosedChat } from "../kesherd-closed-chat.js";
import { askKesherdFor, kesherdOr, sendFromKesherd } from "../kesherd-port.js";
import { askKesherdApproval, askKesherdPatch, changeFromKesherd } from "../kesherd-settings.js";
import type { KesherConfig } from "../config.js";
import { homedir } from "node:os";
import { join as joinPath } from "node:path";
import { conversationHtml, conversationMarkdown, exportFileName } from "../chat-export.js";
import { assertWritableFolder } from "../library.js";
import { isLocalRequest } from "../auth.js";
import { ASK_CODE_MS } from "../ask-note.js";
import { askRisk } from "../notify.js";
import { PHONE_HIGH_RISK_REFUSED, phoneApproveBlocked } from "../approval-broker.js";
import { DEFAULT_TOOL_CAP } from "@kesher/agent";
import { applyLightChange, lightJobsView } from "../light-jobs-tools.js";
import { blockingChats, InstallWhenFree, type FreeState } from "../install-when-free.js";
import { applyPartsOrInstaller } from "./parts-update.js";
import { feedName, newestFeed, parseRange, safeFeedFile } from "../update-feed.js";
import { compareVersions } from "../updates.js";
import { GAME_RULE, allowThroughFirewall, type FirewallResult } from "../firewall.js";
import { readProject } from "../unreal-install.js";
import { findGameProjects, findScripts } from "../game-projects.js";
import { SideChats, type SideQuestion } from "../side-chat.js";
import { kesherdSingle } from "../kesherd-single.js";
import { modelTurnFor } from "../model-turn.js";
import { freeStateOf, readUpdateFacts, readUpdateWaits } from "../update-waits.js";
import { ignoreQuickBody } from "./quick-body.js";
import { cleanupHours, testChatsToClean } from "../test-chats.js";
import { QUICK_LARGE_MAX_MS } from "../quick-ask.js";
import { chosenLang, fromEn, fromHe } from "../ui-lang.js";

const MODES: PermissionMode[] = ["plan", "ask", "auto-edit", "auto"];

/**
 * What the phone keeps to continue a chat when the computer drops (kesherd gives the same, port/closed_chat.rs: change both).
 *
 * @param events - The chat's step log.
 * @returns Its last messages, at most 12 of them, 4000 characters each and about 12000 in all.
 */
export function handoffMessages(events: readonly AgentEvent[]): Array<{ role: "user" | "assistant"; content: string }> {
  const turns = events.filter((e): e is Extract<AgentEvent, { type: "user" | "assistant" }> => (e.type === "user" || e.type === "assistant") && !!e.text.trim()).slice(-12);
  const out: Array<{ role: "user" | "assistant"; content: string }> = [];
  let room = 12_000;
  for (const e of [...turns].reverse()) {
    if (room <= 200) break;
    const text = e.text.trim().slice(0, Math.min(4000, room));
    out.unshift({ role: e.type, content: text });
    room -= text.length;
  }
  return out;
}

/**
 * The sidebar's preview of a chat (kesherd gives the same, port/closed_chat.rs: change both).
 *
 * @param events - The chat's step log.
 * @returns Its last three messages, each as one line of at most 240 characters.
 */
export function peekMessages(events: readonly AgentEvent[]): Array<{ who: "user" | "assistant"; text: string }> {
  const last = events.filter((e): e is Extract<typeof e, { type: "user" | "assistant" }> => (e.type === "user" || e.type === "assistant") && !!e.text.trim()).slice(-3);
  return last.map((e) => ({ who: e.type, text: e.text.replace(/```[\s\S]*?```/g, " [code] ").replace(/\s+/g, " ").trim().slice(0, 240) }));
}

/**
 * Projects, conversations (each one a live agent session), approvals,
 * questions, and app settings (active models, sync folder).
 *
 * @param app - Fastify instance.
 * @param s - Services.
 */
export async function libraryRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  // ---------- Projects ----------
  app.get("/api/projects", async () => s.library.listProjects());

  app.post<{ Body: { name?: string; workspace?: string; instructions?: string } }>("/api/projects", async (req, reply) => {
    const name = req.body?.name?.trim();
    if (!name) return reply.code(400).send({ error: "A project needs a name" });
    if (req.body.workspace) {
      try {
        await assertFolder(req.body.workspace);
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
    }
    const now = new Date().toISOString();
    const project: Project = {
      id: randomUUID(),
      name,
      ...(req.body.workspace ? { workspace: req.body.workspace } : {}),
      ...(req.body.instructions ? { instructions: req.body.instructions } : {}),
      createdAt: now,
      updatedAt: now,
    };
    return s.library.saveProject(project);
  });

  app.patch<{ Params: { id: string }; Body: Partial<Pick<Project, "name" | "workspace" | "instructions" | "environment">> }>("/api/projects/:id", async (req, reply) => {
    const project = s.library.getProject(req.params.id);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    // Only these are taken: an id or createdAt from a request could write over another project.
    const body = (req.body ?? {}) as Record<string, unknown>;
    const changes: Partial<Pick<Project, "name" | "workspace" | "instructions">> = {};
    for (const key of ["name", "workspace", "instructions"] as const) {
      const value = body[key];
      if (typeof value === "string") changes[key] = value;
    }
    if (changes.workspace) {
      try {
        await assertFolder(changes.workspace);
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
    }
    return s.library.saveProject({ ...project, ...changes, ...(body.environment !== undefined ? { environment: cleanEnvironment(body.environment) } : {}) });
  });

  app.delete<{ Params: { id: string } }>("/api/projects/:id", async (req) => {
    await s.library.deleteProject(req.params.id);
    return { ok: true };
  });

  // ---------- Conversations ----------
  // `runs=1` includes runs with chats; `runs=only` lists active runs in the library's newest-first order.
  // `test=1` lists only test chats (test-chats.ts); without it they are in the list, and the sidebar folds them away.
  app.get<{ Querystring: { projectId?: string; runs?: string; test?: string; limit?: string } }>("/api/conversations", async (req, reply) => {
    const q = req.query.projectId;
    const onlyRuns = req.query.runs === "only";
    const rawLimit = onlyRuns ? req.query.limit : undefined;
    const limit = rawLimit === undefined ? undefined : Number(rawLimit);
    if (limit !== undefined && (typeof rawLimit !== "string" || !/^\d+$/.test(rawLimit) || limit < 1 || limit > 500)) {
      return reply.code(400).send({ error: "limit must be a whole number from 1 to 500." });
    }
    const all = await s.library.shownChats(q === undefined ? undefined : q === "none" ? null : q);
    const listed = onlyRuns ? all.filter((c) => c.run && !c.archived) : req.query.runs === "1" ? all : all.filter((c) => !c.run);
    const matching = req.query.test === "1" ? listed.filter((c) => c.test === true) : listed;
    return limit === undefined ? matching : matching.slice(0, limit);
  });

  /**
   * Removes test chats (test-chats.ts). Body: `{ olderThanHours? }`, default 12; 0 removes every one. Only chats
   * marked as tests are removed, never a pinned one. @returns How many were removed.
   */
  app.post<{ Body: { olderThanHours?: unknown } }>("/api/conversations/cleanup-tests", async (req, reply) => {
    const hours = cleanupHours(req.body?.olderThanHours);
    if (hours === undefined) return reply.code(400).send({ error: "olderThanHours is a number of hours (0 or more)." });
    const ids = await s.library.chatsToRemove((chats) => testChatsToClean(chats, hours));
    let removed = 0;
    for (const id of ids) await s.conversations.delete(id).then(() => removed++, () => undefined);
    return { removed };
  });

  /** One search across chats, knowledge bases and (on this computer) "My day" and meetings. */
  /**
   * Imports chats exported from ChatGPT, Claude or Gemini. Body: `{ data }`,
   * the parsed `conversations.json` or `MyActivity.json` (the page takes it
   * out of the export's zip), and optionally `projectId`.
   */
  app.post<{ Body: { data?: unknown; html?: string; projectId?: string | null; geminiSplit?: string } }>("/api/import/chats", { bodyLimit: 400 * 1024 * 1024 }, async (req, reply) => {
    try {
      // Google Takeout's default format is HTML (MyActivity.html): read it into the same list the JSON holds.
      const html = typeof req.body?.html === "string" ? geminiHtmlToActivity(req.body.html) : undefined;
      if (html && !html.length) return reply.code(400).send({ error: "This HTML file has no Gemini activity in it. Use MyActivity.html from Google Takeout (My Activity → Gemini Apps)." });
      const split = req.body?.geminiSplit === "gap" || req.body?.geminiSplit === "one" ? req.body.geminiSplit : "day";
      const { source, chats } = readExport(html ?? req.body?.data, split);
      if (!chats.length) return reply.code(400).send({ error: "The export has no chats with text in them." });
      const projectId = req.body?.projectId ?? null;
      if (projectId && !s.library.getProject(projectId)) return reply.code(400).send({ error: "That project does not exist." });
      return { source, found: chats.length, ...(await s.conversations.importChats(chats, projectId)) };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  /** Removes every chat that was imported from one assistant (to import it again another way). The user confirms in the app. */
  app.delete<{ Querystring: { source?: string } }>("/api/import/chats", async (req, reply) => {
    const source = String(req.query.source ?? "");
    if (!(EXPORT_SOURCES as readonly string[]).includes(source)) return reply.code(400).send({ error: "Which import?" });
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Only on the computer that runs KesherAI." });
    const ids = await s.library.chatsToRemove((chats) => chats.filter((c) => c.importedFrom === source).map((c) => c.id));
    for (const id of ids) await s.conversations.delete(id).catch(() => undefined);
    return { removed: ids.length };
  });
  app.get("/api/import/chats/counts", async () => {
    const counts: Record<string, number> = {};
    for (const c of await s.library.conversationList()) if (c.importedFrom) counts[c.importedFrom] = (counts[c.importedFrom] ?? 0) + 1;
    return { counts };
  });

  /*
   * Import in two steps (import-session.ts), from the computer or the phone: the export file streams to this
   * computer (a zip, JSON or HTML of any size; it is never held in memory whole), a preview lists its chats, then
   * the chats picked are saved and the file is deleted. Nothing leaves this computer.
   */
  const knownPersonas = new Set<string>();
  const refreshPersonas = async () => {
    knownPersonas.clear();
    for (const p of await s.personas.list().catch(() => [])) knownPersonas.add(p.instructions.trim());
  };
  const imports = new ImportSessions(join(s.paths.root, "imports"), (id) => !!s.library.summary(id), (text) => knownPersonas.has(text.trim()));
  const splitOf = (v: unknown): GeminiSplit => (v === "gap" || v === "one" ? v : "day");
  app.addContentTypeParser("application/x-kesher-import", (_req, payload, done) => done(null, payload));
  /** The file's bytes (`application/x-kesher-import`, name in `x-file-name`) → the preview. */
  app.post<{ Querystring: { geminiSplit?: string } }>("/api/import/upload", { bodyLimit: Number.MAX_SAFE_INTEGER }, async (req, reply) => {
    try {
      const name = decodeURIComponent(String(req.headers["x-file-name"] ?? "export"));
      const token = await imports.receive(req.body as AsyncIterable<Buffer>, name);
      await refreshPersonas();
      try {
        return await imports.preview(token, splitOf(req.query.geminiSplit));
      } catch (err) {
        await imports.discard(token);
        throw err;
      }
    } catch (err) {
      return reply.code((err as { statusCode?: number }).statusCode ?? 400).send({ error: (err as Error).message });
    }
  });
  /** The preview again (Gemini grouped another way), or the one left open (`token` omitted). */
  app.post<{ Body: { token?: string; geminiSplit?: string } }>("/api/import/preview", async (req, reply) => {
    try {
      await refreshPersonas();
      if (!req.body?.token) return { preview: imports.pending() ?? null };
      return { preview: await imports.preview(String(req.body.token), splitOf(req.body.geminiSplit)) };
    } catch (err) {
      return reply.code((err as { statusCode?: number }).statusCode ?? 400).send({ error: (err as Error).message });
    }
  });
  /** Saves the chats picked (`keys`, all when omitted) and the personas picked (indexes in the preview). */
  app.post<{ Body: { token?: string; keys?: unknown; personas?: unknown; projectId?: string | null } }>("/api/import/commit", { bodyLimit: 20 * 1024 * 1024 }, async (req, reply) => {
    const projectId = req.body?.projectId ?? null;
    if (projectId && !s.library.getProject(projectId)) return reply.code(400).send({ error: "That project does not exist." });
    const keys = Array.isArray(req.body?.keys) ? req.body.keys.filter((k): k is string => typeof k === "string") : undefined;
    const personas = Array.isArray(req.body?.personas) ? req.body.personas.filter((i): i is number => Number.isInteger(i)) : [];
    try {
      await refreshPersonas();
      return await imports.commit(String(req.body?.token ?? ""), { ...(keys ? { keys } : {}), personas }, {
        saveChats: (chats, media) => s.conversations.importChats(chats, projectId, media),
        savePersona: async (p) => {
          if (knownPersonas.has(p.instructions.trim())) return false;
          const names = new Set((await s.personas.list()).map((x) => x.name.toLowerCase()));
          let name = p.name;
          for (let i = 2; names.has(name.toLowerCase()); i++) name = `${p.name.slice(0, 54)} (${i})`;
          await s.personas.save({ name, instructions: p.instructions, ...(p.params ? { params: p.params } : {}) });
          knownPersonas.add(p.instructions.trim());
          return true;
        },
      });
    } catch (err) {
      return reply.code((err as { statusCode?: number }).statusCode ?? 400).send({ error: (err as Error).message });
    }
  });
  /** Drops an upload without importing it. */
  app.delete<{ Querystring: { token?: string } }>("/api/import/upload", async (req) => {
    await imports.discard(String(req.query.token ?? ""));
    return { ok: true };
  });

  /**
   * A chat with people (WhatsApp's "Export chat" text, or Instagram's message_N.json files of one thread):
   * written as text in KesherAI's data folder and added as a knowledge base the models search. It stays on this
   * computer. Importing the same chat again replaces it.
   */
  app.post<{ Body: { source?: string; title?: string; text?: string; parts?: unknown[] } }>("/api/import/people-chat", { bodyLimit: 300 * 1024 * 1024 }, async (req, reply) => {
    try {
      const b = req.body ?? {};
      const title = String(b.title ?? "").trim().slice(0, 60);
      const chat = b.source === "instagram" ? parseInstagram(Array.isArray(b.parts) ? b.parts.slice(0, 200) : []) : parseWhatsApp(String(b.text ?? ""), title || "WhatsApp");
      if (title) chat.title = title;
      if (chat.messages.length < 2) return reply.code(400).send({ error: "No messages were found in this file. For WhatsApp use the .txt from \"Export chat\"; for Instagram use message_1.json from messages/inbox/<the chat> (JSON format)." });
      const dir = joinPath(s.paths.root, "people-chats", chatSlug(chat.source, chat.title));
      const stats = await writePeopleChat(dir, chat);
      const app = chat.source === "whatsapp" ? "WhatsApp" : "Instagram";
      const old = (await s.knowledge.list()).find((k) => k.folders.length === 1 && k.folders[0] === dir);
      const base = await s.knowledge.save({
        ...(old ? { id: old.id } : {}),
        name: `${app}: ${chat.title}`,
        description: `A chat between people from ${app}: ${stats.messages} messages, ${stats.from} to ${stats.to}. ${stats.people.slice(0, 6).map((x) => x.name).join(", ")}. Start with summary.md; the messages are in one file per month.`,
        folders: [dir],
        urls: [],
      });
      return { baseId: base.id, name: base.name, source: chat.source, ...stats, replaced: !!old };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  // Jan's chats, read from its data folder on this computer (only read; this computer only).
  const janThreads = async () => {
    const appData = process.env.APPDATA ?? joinPath(homedir(), "AppData", "Roaming");
    for (const dir of [joinPath(appData, "Jan", "data", "threads"), joinPath(appData, "jan", "data", "threads"), joinPath(homedir(), "Library", "Application Support", "Jan", "data", "threads"), joinPath(homedir(), "jan", "threads")]) {
      const chats = await readJanThreads(dir);
      if (chats.length) return chats;
    }
    return [];
  };
  app.get("/api/import/jan", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Only on the computer that runs KesherAI." });
    return { found: (await janThreads()).length };
  });
  app.post<{ Body: { projectId?: string | null } }>("/api/import/jan", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Only on the computer that runs KesherAI." });
    const chats = await janThreads();
    if (!chats.length) return reply.code(400).send({ error: "No Jan chats were found on this computer." });
    const projectId = req.body?.projectId ?? null;
    if (projectId && !s.library.getProject(projectId)) return reply.code(400).send({ error: "That project does not exist." });
    return { source: "jan", found: chats.length, ...(await s.conversations.importChats(chats, projectId)) };
  });

  // "Continue on the computer" from the phone app: a phone chat becomes a chat here (the computer's default model).
  app.post<{ Body: { id?: string; title?: string; messages?: Array<{ role?: string; content?: unknown }> } }>("/api/import/phone-chat", { bodyLimit: 8 * 1024 * 1024 }, async (req, reply) => {
    const b = req.body ?? {};
    const messages = (Array.isArray(b.messages) ? b.messages : [])
      .filter((m) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
      .slice(-200)
      .map((m) => ({ role: m.role as "user" | "assistant", text: String(m.content).slice(0, 20_000) }));
    if (!messages.length) return reply.code(400).send({ error: "The chat has no messages." });
    // A new copy each time it grows (the same chat sent twice unchanged opens the same copy).
    const r = await s.conversations.importChats([{ source: "phone", originalId: `${String(b.id ?? "").slice(0, 80)}:${messages.length}`, title: String(b.title ?? "").trim().slice(0, 120) || "From the phone", createdAt: new Date().toISOString(), messages }]);
    return { ...r, id: r.ids[0] };
  });

  // Claude Code's sessions on this computer: continue one in a code chat on the local model (the CoolDown handoff).
  // Session files can hold secrets from commands, so they are read only here, never from another device.
  app.get("/api/import/claude-code", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Only on the computer that runs KesherAI." });
    const kesherd = { enabled: s.config.kesherd.enabled === true, target: kesherdTarget(s.config.kesherd, process.env), ...(s.kesherd ? { link: s.kesherd } : {}) };
    return { sessions: await findClaudeSessionsFast(kesherd) };
  });
  app.post<{ Body: { file?: string } }>("/api/import/claude-code", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Only on the computer that runs KesherAI." });
    try {
      const chat = await readClaudeSession(String(req.body?.file ?? ""));
      if (!chat) return reply.code(400).send({ error: "That session has no messages." });
      const r = await s.conversations.importChats([chat]);
      return { ...r, id: r.ids[0] };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  // An outside agent's own choices (Antigravity: model, thinking level), for the chip in its code chat.
  app.get<{ Params: { id: string } }>("/api/conversations/:id/agent-options", async (req, reply) => {
    try {
      return { options: await s.conversations.agentOptions(req.params.id) };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });
  app.put<{ Params: { id: string }; Body: { configId?: string; value?: string } }>("/api/conversations/:id/agent-options", async (req, reply) => {
    const { configId, value } = req.body ?? {};
    if (typeof configId !== "string" || typeof value !== "string" || configId.length > 200 || value.length > 200) return reply.code(400).send({ error: "Which choice, and which value?" });
    try {
      return { options: await s.conversations.setAgentOption(req.params.id, configId, value) };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.get<{ Querystring: { q?: string } }>("/api/search", async (req) => {
    const q = String(req.query.q ?? "").trim();
    if (!q) return { chats: [], knowledge: [], day: [] };
    const [chats, knowledge, day] = await Promise.all([
      s.conversationSearch.search(q, 8),
      s.knowledge.search(q, undefined, 5).catch(() => []),
      isLocalRequest(req) ? s.journal.search(q, 8).catch(() => []) : Promise.resolve([]),
    ]);
    return { chats, knowledge: knowledge.map((h) => ({ ...h, text: h.text.replace(/\s+/g, " ").slice(0, 220) })), day: day.map(({ frame: _f, ...d }) => d) };
  });

  /** Search every conversation: `?q=words` → the best matches with a passage. */
  app.get<{ Querystring: { q?: string; limit?: string } }>("/api/conversations/search", async (req) => s.conversationSearch.search(String(req.query.q ?? ""), Math.min(50, Math.max(1, Number(req.query.limit) || 20))));

  /** Which conversations are working right now (`running`) or waiting for an answer (`waiting`). */
  // `?since=1`: each chat's status with when it began (the Home screen shows how long it has been answering).
  app.get<{ Querystring: { since?: string } }>("/api/conversations/activity", async (req) => (req.query.since === "1" ? s.conversations.activitySince() : s.conversations.activity()));

  /** Named code environments (any folder), picked when a code session starts. */
  // kesherd answers this read and the folder's when it is on and no environment holds variables.
  app.get("/api/code-environments", async (_req, reply) => kesherdOr(sendFromKesherd((u) => askKesherdFor(u, s), "/api/code-environments", reply), reply, () => s.config.namedEnvironments ?? []));
  /** Saves one (id "new" makes one); a name is needed. */
  app.put<{ Params: { id: string }; Body: Record<string, unknown> }>("/api/code-environments/:id", async (req, reply) => {
    // A setup command runs by itself when a session starts: only set on this computer (scan 53).
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Environments are edited on the computer that runs KesherAI." });
    const name = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 40) : "";
    if (!name) return reply.code(400).send({ error: "Give the environment a name." });
    const env = cleanEnvironment(req.body) ?? {};
    const list = [...((s.config.namedEnvironments as Array<{ id: string }> | undefined) ?? [])];
    const id = req.params.id === "new" ? `env-${Date.now().toString(36)}` : req.params.id;
    if (req.params.id !== "new" && !list.some((e) => e.id === id)) return reply.code(404).send({ error: "No such environment." });
    if (req.params.id === "new" && list.length >= 20) return reply.code(400).send({ error: "Up to 20 environments." });
    const item = { id, name, ...env };
    s.config.namedEnvironments = req.params.id === "new" ? [...list, item] : list.map((e) => (e.id === id ? item : e));
    await s.saveConfig();
    return item;
  });
  app.delete<{ Params: { id: string } }>("/api/code-environments/:id", async (req) => {
    s.config.namedEnvironments = ((s.config.namedEnvironments as Array<{ id: string }> | undefined) ?? []).filter((e) => e.id !== req.params.id);
    await s.saveConfig();
    return { ok: true };
  });

  /** A folder's code environment (setup command, actions, variables), for the Code page. */
  app.get<{ Querystring: { folder?: string } }>("/api/code-environment", async (req, reply) =>
    kesherdOr(sendFromKesherd((u) => askKesherdFor(u, s), req.url, reply), reply, () => (s.config.codeEnvironments?.[String(req.query.folder ?? "")] as Project["environment"]) ?? {}),
  );
  app.put<{ Querystring: { folder?: string }; Body: unknown }>("/api/code-environment", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Environments are edited on the computer that runs KesherAI." });
    const folder = String(req.query.folder ?? "");
    if (!folder) return reply.code(400).send({ error: "Which folder?" });
    const env = cleanEnvironment(req.body);
    const all = { ...(s.config.codeEnvironments ?? {}) };
    if (env) all[folder] = env;
    else delete all[folder];
    s.config.codeEnvironments = all;
    await s.saveConfig();
    return env ?? {};
  });

  /** A code session's environment as its page needs it: action names, its worktree branch, its setup command's state. */
  app.get<{ Params: { id: string } }>("/api/conversations/:id/environment", async (req, reply) => {
    const c = s.library.summary(req.params.id);
    if (!c) return reply.code(404).send({ error: "Conversation not found" });
    const env = s.conversations.environmentOf(c);
    return {
      folder: c.envFolder ?? c.workspace ?? null,
      name: c.envId ? (s.conversations.namedEnvironment(c.envId)?.name ?? null) : null,
      actions: (env?.actions ?? []).map((a) => a.name),
      worktree: c.worktree ? { branch: c.worktree.branch, path: c.worktree.path } : null,
      setup: s.conversations.setupCommandOf(req.params.id) ?? null,
    };
  });

  /** A session's setup command (a new worktree's `npm install`): running, done or failed, with its output. */
  app.get<{ Params: { id: string } }>("/api/conversations/:id/setup", async (req) => s.conversations.setupCommandOf(req.params.id) ?? { status: "none", log: "" });
  /** A session's worktree: its branch and what deleting the session would lose there. */
  app.get<{ Params: { id: string } }>("/api/conversations/:id/worktree", async (req, reply) => {
    const wt = s.library.summary(req.params.id)?.worktree;
    // kesherd runs git there when it is on.
    if (wt && (await sendFromKesherd((u) => askKesherdFor(u, s, { "x-kesher-folder": wt.path, "x-kesher-branch": wt.branch, "x-kesher-base": wt.base }, undefined, 25_000), req.url, reply))) return reply;
    return (await s.conversations.worktreeWorkOf(req.params.id)) ?? null;
  });

  app.post<{ Body: { projectId?: string | null; kind?: ConversationKind; modelId?: string; mode?: PermissionMode; workspace?: string; personaId?: string; worktree?: boolean; incognito?: boolean; environment?: string; auto?: boolean; gate?: boolean; test?: boolean; title?: string } }>(
    "/api/conversations",
    async (req, reply) => {
      const b = req.body ?? {};
      if (b.mode && !MODES.includes(b.mode)) return reply.code(400).send({ error: "Unknown mode" });
      try {
        const c = await s.conversations.create({
          kind: b.kind === "code" ? "code" : "chat",
          ...(b.projectId !== undefined ? { projectId: b.projectId } : {}),
          ...(b.modelId ? { modelId: b.modelId } : {}),
          ...(b.mode ? { mode: b.mode } : {}),
          ...(b.workspace ? { workspace: b.workspace } : {}),
          ...(b.personaId ? { personaId: b.personaId } : {}),
          ...(b.worktree === true && b.kind === "code" ? { worktree: true } : {}),
          ...(b.incognito === true ? { incognito: true } : {}),
          ...(typeof b.auto === "boolean" ? { auto: b.auto } : {}),
          ...(typeof b.gate === "boolean" ? { gate: b.gate } : {}),
          ...(b.test === true ? { test: true } : {}),
          ...(typeof b.title === "string" && b.title.trim() ? { title: b.title.trim().slice(0, 200) } : {}),
          ...(typeof b.environment === "string" && b.kind === "code" ? { environment: b.environment.slice(0, 40) } : {}),
        });
        const { messages: _m, events: _e, ...summary } = c;
        return summary;
      } catch (err) {
        if (err instanceof NoModelError) return reply.code(400).send({ error: err.message, code: "no-model", category: err.category });
        return reply.code(400).send({ error: (err as Error).message });
      }
    },
  );

  app.get<{ Params: { id: string } }>("/api/conversations/:id", async (req, reply) => {
    // An open chat answers from memory (its session and saved summary), with no file read and parse.
    const opened = await s.conversations.openSummary(req.params.id);
    if (!opened) return reply.code(404).send({ error: "Conversation not found" });
    const { summary } = opened;
    const interrupted = (await s.conversations.interrupted()).find((x) => x.id === req.params.id);
    return { ...summary, session: opened.session.info(), events: opened.session.events, ...(interrupted ? { interruptedAt: interrupted.at, ...(interrupted.why === "stuck" ? { interruptedWhy: "stuck" as const } : {}) } : {}) };
  });

  // "Continue on the phone" when the computer drops: the chat's title and last messages, kept by the page ahead of
  // time (the computer is gone when she taps the button). Text only, at most 12 messages and 12000 characters.
  /**
   * A chat's step log: from memory while it is open (no read of its possibly MBs file), else from its file.
   *
   * @param id - The chat.
   * @returns The events, or undefined when there is no such chat.
   */
  const eventsOf = async (id: string): Promise<readonly AgentEvent[] | undefined> => {
    if (!s.library.summary(id)) return undefined;
    return s.conversations.liveEvents(id) ?? (await s.library.getConversation(id))?.events;
  };

  const handoffTitle = (id: string) => String(s.library.summary(id)?.title ?? "").slice(0, 120);

  app.get<{ Params: { id: string } }>("/api/conversations/:id/handoff", async (req, reply) => {
    const { id } = req.params;
    // An open chat answers from memory; a big closed one is read by kesherd when it is on, as the preview below.
    if (s.library.summary(id) && !s.conversations.liveEvents(id)) {
      const fast = await askClosedChat(`/api/conversations/${id}/handoff`, id, s);
      // kesherd sends `{"messages":[…]}`; the title is the app's.
      if (fast !== undefined) return reply.type("application/json; charset=utf-8").send(`{"title":${JSON.stringify(handoffTitle(id))},${fast.slice(1)}`);
    }
    const events = await eventsOf(id);
    if (!events) return reply.code(404).send({ error: "Conversation not found" });
    return { title: handoffTitle(req.params.id), messages: handoffMessages(events) };
  });

  // The sidebar's preview on hover: the last three messages as plain text, read from disk (no session is opened).
  app.get<{ Params: { id: string } }>("/api/conversations/:id/peek", async (req, reply) => {
    const { id } = req.params;
    // A big closed chat is read by kesherd when it is on, off this event loop (kesherd-closed-chat.ts).
    if (s.library.summary(id) && !s.conversations.liveEvents(id)) {
      const fast = await askClosedChat(`/api/conversations/${id}/peek`, id, s);
      if (fast !== undefined) return reply.type("application/json; charset=utf-8").send(fast);
    }
    const events = await eventsOf(id);
    if (!events) return reply.code(404).send({ error: "Conversation not found" });
    return { messages: peekMessages(events) };
  });

  // A chat KesherAI stopped by closing (an update, a restart): continue it from where it stopped, or just dismiss.
  app.post<{ Params: { id: string }; Body: { dismiss?: boolean } }>("/api/conversations/:id/resume", async (req, reply) => {
    try {
      const ok = await s.conversations.resumeInterrupted(req.params.id, req.body?.dismiss === true);
      if (!ok) return reply.code(404).send({ error: "Nothing to continue in this chat." });
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.patch<{ Params: { id: string }; Body: { title?: string; modelId?: string; mode?: PermissionMode; projectId?: string | null; team?: Teammate[]; group?: string[]; personaId?: string | null; web?: unknown; bar?: unknown; toolsOff?: unknown; thinking?: unknown; debate?: unknown; runOn?: unknown; archived?: unknown; auto?: unknown; gate?: unknown; test?: unknown; pinned?: unknown } }>(
    "/api/conversations/:id",
    async (req, reply) => {
      const b = req.body ?? {};
      if (b.mode && !MODES.includes(b.mode)) return reply.code(400).send({ error: "Unknown mode" });
      if (b.team && (!Array.isArray(b.team) || b.team.some((m) => !m || typeof m.modelId !== "string" || (m.role !== "planner" && m.role !== "reviewer")))) {
        return reply.code(400).send({ error: "A teammate needs a modelId and the role planner or reviewer." });
      }
      if (b.group && (!Array.isArray(b.group) || b.group.some((x) => typeof x !== "string") || b.group.length > 8)) return reply.code(400).send({ error: "A group is a list of up to 8 persona ids." });
      // The chat's web settings (sites, depth) are checked; empty ones are taken off.
      // Only these fields (scan 54: any other key in the body went into the saved chat, e.g. its worktree path).
      const { web, bar } = b;
      // The + menu's tool switches: group ids and `mcp:<server>` keys, short text only.
      if (b.toolsOff !== undefined && (!Array.isArray(b.toolsOff) || b.toolsOff.length > 64 || b.toolsOff.some((x) => typeof x !== "string" || !/^(mcp:)?[\w.-]{1,64}$/.test(x)))) return reply.code(400).send({ error: "toolsOff is a list of tool group ids and mcp:<server> keys." });
      const toolsOff = b.toolsOff as string[] | undefined;
      // The thinking level (thinking.ts; null = the model's default) and archive (true/false) are checked here.
      if (b.thinking !== undefined && b.thinking !== null && !THINKING_LEVELS.includes(b.thinking as ThinkingLevel)) return reply.code(400).send({ error: "thinking is off, low, high or null." });
      if (b.debate !== undefined && b.debate !== null && b.debate !== "on" && b.debate !== "off") return reply.code(400).send({ error: "debate is on, off or null." });
      // Which computer carries this chat's heavy work: "here", a device-… id, or null (auto, by hardware).
      if (b.runOn !== undefined && b.runOn !== null && !cleanRunChoice(b.runOn)) return reply.code(400).send({ error: "runOn is here, a device-… id or null." });
      if (b.archived !== undefined && typeof b.archived !== "boolean") return reply.code(400).send({ error: "archived is true or false." });
      if (b.test !== undefined && typeof b.test !== "boolean") return reply.code(400).send({ error: "test is true or false." });
      if (b.pinned !== undefined && typeof b.pinned !== "boolean") return reply.code(400).send({ error: "pinned is true or false." });
      if (b.auto !== undefined && typeof b.auto !== "boolean") return reply.code(400).send({ error: "auto is true or false." });
      if (b.gate !== undefined && typeof b.gate !== "boolean") return reply.code(400).send({ error: "gate is true or false." });
      const rest = Object.fromEntries((["title", "modelId", "mode", "projectId", "team", "group", "personaId"] as const).filter((k) => b[k] !== undefined).map((k) => [k, b[k]])) as Partial<Pick<typeof b, "title" | "modelId" | "mode" | "projectId" | "team" | "group" | "personaId">>;
      if (rest.title !== undefined && typeof rest.title !== "string") return reply.code(400).send({ error: "title must be text" });
      const changes = { ...rest, ...(web !== undefined ? { web: cleanWebPrefs(web) } : {}), ...(bar !== undefined ? { bar: cleanBar(bar) } : {}), ...(toolsOff ? { toolsOff: [...new Set(toolsOff)] } : {}), ...(b.debate !== undefined ? { debate: b.debate as "on" | "off" | null } : {}), ...(b.runOn !== undefined ? { runOn: b.runOn as RunChoice | null } : {}), ...(b.thinking !== undefined ? { thinking: b.thinking as ThinkingLevel | null } : {}), ...(typeof b.archived === "boolean" ? { archived: b.archived } : {}), ...(typeof b.test === "boolean" ? { test: b.test } : {}), ...(typeof b.pinned === "boolean" ? { pinned: b.pinned } : {}), ...(typeof b.auto === "boolean" ? { auto: b.auto } : {}), ...(typeof b.gate === "boolean" ? { gate: b.gate } : {}) };
      // A chat with no session: its file is changed where it is (docs/KESHERD.md, step 3, slice 3.5).
      const c = (await s.conversations.patchClosed(req.params.id, changes)) ?? (await s.conversations.update(req.params.id, changes));
      if (!c) return reply.code(404).send({ error: "Conversation not found" });
      const { messages: _m, events: _e, ...summary } = c as Conversation;
      return summary;
    },
  );

  /** The + menu's Tools sheet: the chat's tool groups and connectors, each on or off (switched with PATCH toolsOff). */
  app.get<{ Params: { id: string } }>("/api/conversations/:id/tool-switches", async (req, reply) => {
    const r = await s.conversations.toolSwitches(req.params.id, s.mcp.list().map((m) => ({ id: m.id, name: m.name })));
    return r ?? reply.code(404).send({ error: "Conversation not found" });
  });

  app.delete<{ Params: { id: string }; Querystring: { worktree?: string } }>("/api/conversations/:id", async (req) => {
    const w = req.query.worktree;
    await s.conversations.delete(req.params.id, w === "remove" || w === "keep" ? w : "auto");
    return { ok: true };
  });

  /**
   * Live events as Server-Sent Events. Replays saved events after `?after=<seq>`
   * (default: all), then streams new ones, including text deltas (seq 0) and
   * the session info after every change, as `{ "type": "info", ... }`.
   */
  app.get<{ Params: { id: string }; Querystring: { after?: string } }>("/api/conversations/:id/events", async (req, reply) => {
    const opened = await s.conversations.open(req.params.id);
    if (!opened) return reply.code(404).send({ error: "Conversation not found" });
    const { session } = opened;
    const sse = startSSE(req, reply);
    const after = Number(req.query.after ?? 0);
    for (const e of session.events) if (e.seq > after) sse.send(e);
    sse.send({ type: "info", ...session.info() });
    const onEvent = (e: AgentEvent) => {
      sse.send(e);
      if (e.type !== "assistant_delta") sse.send({ type: "info", ...session.info() });
    };
    session.on("event", onEvent);
    // Every 10 s: the page reopens a stream that stayed quiet for 25 s (a phone network or the tunnel can stall it silently).
    const ping = setInterval(() => sse.send({ type: "ping" }), 10_000);
    sse.closed.addEventListener("abort", () => {
      clearInterval(ping);
      session.off("event", onEvent);
    });
  });

  /** Coding sessions: puts the project folder back as it was before a message (the current state is saved first). */
  app.post<{ Params: { id: string; cp: string } }>("/api/conversations/:id/checkpoints/:cp/restore", async (req, reply) => {
    // A folder checkpoint (a git id), or a game checkpoint taken before a turn's engine writes ("g:" and its uuid).
    if (!/^[0-9a-f]{40}$/.test(req.params.cp) && !/^g:[0-9a-f-]{36}$/.test(req.params.cp)) return reply.code(400).send({ error: "Bad checkpoint" });
    try {
      await s.conversations.restoreCheckpoint(req.params.id, req.params.cp);
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  /** Lets the queue go on after Stop. */
  app.post<{ Params: { id: string } }>("/api/conversations/:id/queue/resume", async (req) => {
    await s.conversations.resumeQueue(req.params.id);
    return { ok: true };
  });

  /** Empties the queue (the answer goes on). */
  app.delete<{ Params: { id: string } }>("/api/conversations/:id/queue", async (req) => ({ removed: s.conversations.clearQueue(req.params.id) }));

  /** Changes a queued message's text. */
  app.patch<{ Params: { id: string; qid: string }; Body: { text?: unknown } }>("/api/conversations/:id/queue/:qid", async (req, reply) => {
    const text = typeof req.body?.text === "string" ? req.body.text : "";
    if (!text.trim()) return reply.code(400).send({ error: "Empty message" });
    return s.conversations.editQueued(req.params.id, req.params.qid, text) ? { ok: true } : reply.code(404).send({ error: "Not in the queue" });
  });

  /** Moves a queued message to index `to` (its chip's up and down buttons, or dragging it). */
  app.post<{ Params: { id: string; qid: string }; Body: { to?: unknown } }>("/api/conversations/:id/queue/:qid/move", async (req, reply) => {
    const to = typeof req.body?.to === "number" && Number.isInteger(req.body.to) ? req.body.to : undefined;
    if (to === undefined) return reply.code(400).send({ error: "Bad position" });
    return s.conversations.moveQueued(req.params.id, req.params.qid, to) ? { ok: true } : reply.code(404).send({ error: "Not in the queue" });
  });

  /** "Send now": joins the running turn at its next step (or goes at once when the chat is free). */
  app.post<{ Params: { id: string; qid: string } }>("/api/conversations/:id/queue/:qid/now", async (req, reply) =>
    (await s.conversations.sendQueuedNow(req.params.id, req.params.qid)) ? { ok: true } : reply.code(404).send({ error: "Not in the queue" }),
  );

  /** Removes a message from the queue (it was sent while the agent was busy). */
  app.delete<{ Params: { id: string; qid: string } }>("/api/conversations/:id/queue/:qid", async (req, reply) =>
    s.conversations.unqueue(req.params.id, req.params.qid) ? { ok: true } : reply.code(404).send({ error: "Not in the queue" }),
  );

  app.post<{ Params: { id: string }; Body: { text?: string; web?: boolean; steer?: boolean; voice?: boolean; voiceCut?: string } }>("/api/conversations/:id/messages", async (req, reply) => {
    const typed = req.body?.text?.trim();
    if (!typed) return reply.code(400).send({ error: "Empty message" });
    // A Game Helper chat: the picture taken when its key was pressed goes with the question.
    const text = `${takeGameShot(req.params.id)}${typed}`;
    // The person is using this chat: "stop what is stuck" never counts it as stuck (chat-run-guard.ts).
    s.conversations.touch(req.params.id);
    // A new message from the person: computer control's count of actions in a row starts again.
    s.computer.userSpoke(req.params.id);
    try {
      const r = await s.conversations.send(req.params.id, text, { web: req.body?.web === true, ...(req.body?.steer === true ? { steer: true } : {}), ...(req.body?.voice === true ? { voice: true, ...(typeof req.body.voiceCut === "string" && req.body.voiceCut.trim() ? { voiceCut: req.body.voiceCut.slice(0, VOICE_CUT_MAX) } : {}) } : {}) });
      // Written on the phone: its answer notifies the phone even when it is short.
      if (!isLocalRequest(req)) s.notifier.messageFromPhone(req.params.id);
      return { ok: true, ...r };
    } catch (err) {
      const msg = (err as Error).message;
      return reply.code(/not found/i.test(msg) ? 404 : 409).send({ error: msg });
    }
  });

  // Side chat (audit F3): a question beside the chat that never enters it; the thread is kept in memory only.
  const side = new SideChats();
  app.get<{ Params: { id: string } }>("/api/conversations/:id/side", async (req) => ({ thread: side.thread(req.params.id) }));
  app.post<{ Params: { id: string }; Body: { text?: string } }>("/api/conversations/:id/side", async (req, reply) => {
    const text = req.body?.text?.trim().slice(0, 4000);
    if (!text) return reply.code(400).send({ error: "Empty question" });
    const c = await s.library.getConversation(req.params.id);
    if (!c) return reply.code(404).send({ error: "Conversation not found" });
    const modelId = c.modelId || s.config.activeModels.chat;
    if (!modelId || modelId.startsWith("agent/")) return reply.code(400).send({ error: "This chat has no model that can answer a side question." });
    try {
      const signal = AbortSignal.timeout(180_000);
      // With kesherd on it makes the call (kesherd-single.ts); the thread stays here.
      const first = async (input: SideQuestion) => {
        const r = await kesherdSingle({ services: s, modelId, kind: "side", input: { ...input }, signal });
        return typeof r?.answer === "string" ? r.answer : undefined;
      };
      const answer = await side.ask(c.id, c.events, text, modelTurnFor(s.registry, modelId), signal, first);
      return { answer, thread: side.thread(c.id) };
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message });
    }
  });
  app.delete<{ Params: { id: string } }>("/api/conversations/:id/side", async (req) => {
    side.clear(req.params.id);
    return { ok: true };
  });

  // Number match for high-risk asks (shared number-match.ts): the PC shows a code, the phone picks it before Approve works.
  const numberMatch = new NumberMatchStore();
  /** The conversation's waiting ask that needs a number match, or undefined (setting off, not high risk, or not waiting). */
  const matchAsk = (events: readonly AgentEvent[], requestId: string) => {
    if (!s.config.numberMatchAsk) return undefined;
    const ev = events.find((e) => e.type === "approval_request" && e.requestId === requestId);
    if (!ev || ev.type !== "approval_request" || !askRisk(ev)) return undefined;
    return events.some((e) => e.type === "approval_result" && e.requestId === requestId) ? undefined : ev;
  };
  /** Whether the "block high-risk approvals from the phone" setting refuses a yes to this waiting ask from this request. */
  const phoneBlockedAsk = (events: readonly AgentEvent[], requestId: string, local: boolean, decision = "allow") => {
    const ev = events.find((e) => e.type === "approval_request" && e.requestId === requestId);
    if (!ev || ev.type !== "approval_request") return false;
    return phoneApproveBlocked(ev, { setting: s.config.blockHighRiskPhone, local, decision, forceHigh: !!askRisk(ev) });
  };
  app.get<{ Params: { id: string; requestId: string } }>("/api/conversations/:id/approvals/:requestId/match", async (req, reply) => {
    const opened = await s.conversations.open(req.params.id);
    if (!opened) return reply.code(404).send({ error: "Conversation not found" });
    // Settings › Phone › block high-risk approvals: a HIGH-risk ask on another device shows Deny only.
    if (phoneBlockedAsk(opened.session.events, req.params.requestId, isLocalRequest(req))) return { required: false, phoneBlocked: true };
    if (!matchAsk(opened.session.events, req.params.requestId)) return { required: false };
    const v = numberMatch.issue(req.params.requestId, ASK_CODE_MS);
    if (!v) return { required: true, spent: true };
    // The code goes only to a request from this computer; the phone gets the numbers to choose from.
    return isLocalRequest(req) ? { required: true, ...v } : { required: true, ...phoneView(v) };
  });

  app.post<{ Params: { id: string; requestId: string }; Body: { decision?: "allow" | "always" | "deny"; match?: string; feedback?: string; scope?: "conversation" | "model" | "everywhere"; minutes?: number; command?: string; grant?: GrantChoice; edit?: string } }>(
    "/api/conversations/:id/approvals/:requestId",
    async (req, reply) => {
      const opened = await s.conversations.open(req.params.id);
      let d = req.body?.decision;
      if (!opened) return reply.code(404).send({ error: "Conversation not found" });
      if (d !== "allow" && d !== "always" && d !== "deny") return reply.code(400).send({ error: "decision must be allow, always or deny" });
      s.conversations.touch(req.params.id);
      // Settings › Phone › block high-risk approvals: a yes to a HIGH-risk step from another device is refused here,
      // whatever the client sent (the phone's card shows Deny only).
      if (phoneBlockedAsk(opened.session.events, req.params.requestId, isLocalRequest(req), d)) return reply.code(403).send({ error: PHONE_HIGH_RISK_REFUSED, desktopOnly: true });
      // Already answered (a second tap from the phone or the desktop) or expired: a no-op that returns the first
      // decision, before any grant or rule is kept, so a late answer never changes what was decided.
      const settled = opened.session.approvalOutcome(req.params.requestId);
      if (settled) return { ok: true, duplicate: true, decision: settled };
      // A high-risk ask from another device (the phone) needs the matching number first: a wrong one is a Deny, logged.
      if (d !== "deny" && !isLocalRequest(req) && matchAsk(opened.session.events, req.params.requestId)) {
        const picked = req.body.match;
        if (typeof picked !== "string" || !picked) return reply.code(428).send({ error: "Pick the number shown on the computer first.", needsMatch: true });
        const r = numberMatch.check(req.params.requestId, picked);
        if (r === "wrong") {
          app.log.warn({ conversationId: req.params.id, requestId: req.params.requestId }, "number match: wrong pick, ask denied");
          opened.session.approve(req.params.requestId, "deny", "Wrong number picked on the phone");
          return reply.code(403).send({ error: "Wrong number: the ask was denied.", denied: true });
        }
        if (r !== "ok") return reply.code(409).send({ error: "That code is no longer valid.", match: r });
      }
      // Approval card v2's "Edit": the owner's version of the action, checked by the same policy, allowed once. A
      // blocked edit is refused (409) and the card keeps waiting; no grant or "Always" comes with an edit.
      if (req.body.edit !== undefined) {
        if (d === "deny") return reply.code(400).send({ error: "An edit is an Allow answer." });
        const edit = req.body.edit;
        const r = await opened.session.approveEdited(req.params.requestId, (name, input) => applyControlEdit(name, input, edit), req.body.feedback);
        if (!r.ok) return reply.code(r.why === "gone" ? 404 : r.why === "invalid" ? 400 : 409).send({ error: r.reason, ...(r.why === "blocked" ? { blocked: true } : {}) });
        return { ok: true };
      }
      // The card's "This time / For this chat / For 1 hour / Until I revoke" (approval-grants.ts): one grant for the
      // tool and where it acts, a helper's kept apart and stricter, never for an always-ask step. The session itself
      // is answered "allow", so the grant ends when its rule ends or is revoked (the session keeps no copy).
      const grant = req.body?.grant;
      if (d !== "deny" && grant !== undefined) {
        if (!GRANT_CHOICES.includes(grant)) return reply.code(400).send({ error: "grant must be once, chat, hour, day or revoke" });
        const ev = opened.session.events.find((e) => e.type === "approval_request" && e.requestId === req.params.requestId);
        if (ev && ev.type === "approval_request") {
          const rule = grantFor(
            { name: ev.name, input: ev.input, reason: ev.reason, ...(ev.scope ? { scope: ev.scope } : {}), ...(ev.helper ? { helper: ev.helper } : {}), ...(ev.noAlways ? { noAlways: true } : {}) },
            { choice: grant, conversationId: req.params.id, now: Date.now(), ...(typeof req.body.command === "string" ? { command: req.body.command } : {}) },
          );
          if (rule) {
            s.config.permissions = withGrant(s.config.permissions, rule, Date.now());
            await s.saveConfig();
          }
        }
        d = "allow";
      }
      if (d === "always") {
        // Remember it, so it also holds after a restart (and, by scope, in other conversations).
        const ev = opened.session.events.find((e) => e.type === "approval_request" && e.requestId === req.params.requestId);
        // A site-scoped request (the browser): "Always" is for that site only, kept by the session in browserSites,
        // never a rule for the whole tool.
        // A sub-agent's step: its rule is `helper:<tool>` (delegate.ts HELPER_RULE), so allowing a helper's command in
        // its copy never lets the chat run commands in the user's folder; "for this model" means this chat (its own model).
        const helper = ev && ev.type === "approval_request" ? ev.helper : undefined;
        const tool = ev && ev.type === "approval_request" && !ev.scope ? `${helper ? HELPER_RULE : ""}${ev.name}` : undefined;
        const scope = helper && req.body.scope === "model" ? "conversation" : (req.body.scope ?? "conversation");
        if (tool) {
          const rule = {
            tool,
            scope,
            ...(scope === "conversation" ? { conversationId: req.params.id } : {}),
            ...(scope === "model" ? { modelId: opened.session.modelId } : {}),
            createdAt: new Date().toISOString(),
            // For a while (1 hour, today, a week…) or for good.
            ...(Number(req.body.minutes) > 0 ? { until: new Date(Date.now() + Math.min(Number(req.body.minutes), 366 * 24 * 60) * 60_000).toISOString() } : {}),
            // Only this command (its start, e.g. "pnpm test"), not every command.
            ...(typeof req.body.command === "string" && req.body.command.trim() ? { command: req.body.command.trim().slice(0, 200) } : {}),
          };
          const same = (r: { tool: string; scope: string; conversationId?: string; modelId?: string; command?: string }) => r.tool === rule.tool && r.scope === rule.scope && r.conversationId === rule.conversationId && r.modelId === rule.modelId && r.command === (rule as { command?: string }).command;
          // A newer answer replaces the old rule (e.g. "for an hour" after "for good"); rules that ended are dropped.
          s.config.permissions = [...s.config.permissions.filter((r) => !same(r) && !(r.until && Date.parse(r.until) <= Date.now())), rule];
          await s.saveConfig();
          // A rule that ends by itself: the session must not keep its own copy for good.
          if ("until" in rule) d = "allow";
        }
      }
      const answered = opened.session.answerApproval(req.params.requestId, d, req.body.feedback);
      if (answered.status === "gone") return reply.code(404).send({ error: "That request is no longer waiting" });
      return answered.status === "duplicate" ? { ok: true, duplicate: true, decision: answered.decision } : { ok: true };
    },
  );

  app.post<{ Params: { id: string; questionId: string }; Body: { text?: string } }>("/api/conversations/:id/answers/:questionId", async (req, reply) => {
    const opened = await s.conversations.open(req.params.id);
    if (!opened) return reply.code(404).send({ error: "Conversation not found" });
    if (!opened.session.answer(req.params.questionId, req.body?.text ?? "")) return reply.code(404).send({ error: "That question is no longer waiting" });
    return { ok: true };
  });

  /**
   * A file sent from another device (shared from the phone): saved in the
   * conversation's own folder under `shared/`. Raw bytes, `?name=`; with `?folder=`, `name` may be a path inside it.
   */
  app.post<{ Params: { id: string }; Querystring: { name?: string; folder?: string } }>("/api/conversations/:id/files", { bodyLimit: 300 * 1024 * 1024 }, async (req, reply) => {
    const conv = await s.library.getConversation(req.params.id);
    if (!conv) return reply.code(404).send({ error: "Conversation not found" });
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || !body.length) return reply.code(400).send({ error: "Send the file's bytes as application/octet-stream." });
    const folder = s.conversations.workspaceOf(conv);
    if (!folder) return reply.code(409).send({ error: "This conversation has no folder." });
    const clean = (part: string) => (/^\.+$/.test(part) ? "" : part.replace(/[^\p{L}\p{N} ._()-]/gu, "_").slice(0, 120));
    // A folder sent from the phone (the + menu's "Folder"): each file keeps its place under shared/<folder>/, and
    // sending the same folder again refreshes it. Every part is cleaned, so nothing can lead outside shared/.
    if (req.query.folder) {
      const top = clean(String(req.query.folder)) || "folder";
      const parts = String(req.query.name ?? "").split(/[\\/]/).map(clean).filter(Boolean).slice(-12);
      if (!parts.length) return reply.code(400).send({ error: "Name the file." });
      const base = join(folder, "shared", top);
      const path = join(base, ...parts);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, body);
      return { path, name: basename(path), folder: base };
    }
    const name = clean(String(req.query.name ?? "file").split(/[\\/]/).pop() ?? "file") || "file";
    const dir = join(folder, "shared");
    await mkdir(dir, { recursive: true });
    let path = join(dir, name);
    for (let i = 2; existsSync(path); i++) path = join(dir, name.replace(/(\.[^.]*)?$/, ` (${i})$1`));
    await writeFile(path, body);
    return { path, name: basename(path) };
  });

  /**
   * The chat as a file: `?format=md` (Markdown) or `html` (a print-ready page;
   * `&print=1` opens the print dialog, to save it as a PDF). `&download=1`
   * asks the browser to save it.
   */
  app.get<{ Params: { id: string }; Querystring: { format?: string; print?: string; download?: string } }>("/api/conversations/:id/export", async (req, reply) => {
    const { id } = req.params;
    const html = req.query.format === "html";
    // A big chat is read and written out by kesherd when it is on; the date is this computer's locale's, so it goes along.
    const summary = s.library.summary(id);
    let fast: string | undefined;
    if (summary) {
      const date = (locale: string) => new Date(summary.createdAt).toLocaleString(locale);
      const query = `${html ? "?format=html" : "?format=md"}${req.query.print ? "&print=1" : ""}`;
      fast = await askClosedChat(`/api/conversations/${id}/export${query}`, id, s, undefined, { "x-kesher-date-en": date("en-GB"), "x-kesher-date-he": date("he-IL") });
    }
    const conv = fast === undefined ? await s.library.getConversation(id) : undefined;
    const named = conv ?? (fast === undefined ? undefined : summary);
    if (!named) return reply.code(404).send({ error: "Conversation not found" });
    const name = exportFileName(named, html ? "html" : "md");
    if (req.query.download) reply.header("content-disposition", `attachment; filename="chat.${html ? "html" : "md"}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    reply.type(html ? "text/html; charset=utf-8" : "text/markdown; charset=utf-8");
    // The printable page: its own styles and pictures only; a script only for the print dialog.
    if (html) reply.header("content-security-policy", `default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; script-src ${req.query.print ? "'unsafe-inline'" : "'none'"}; base-uri 'none'; form-action 'none'`);
    return fast ?? (html ? conversationHtml(conv!, !!req.query.print) : conversationMarkdown(conv!));
  });

  /** "Keep going until done": `{ goal }` sets it and sends it; an empty goal stops it. */
  app.get<{ Params: { id: string } }>("/api/conversations/:id/goal", async (req) => s.conversations.goalOf(req.params.id) ?? {});
  app.post<{ Params: { id: string }; Body: { goal?: string } }>("/api/conversations/:id/goal", async (req, reply) => {
    try {
      await s.conversations.setGoal(req.params.id, String(req.body?.goal ?? ""));
      return s.conversations.goalOf(req.params.id) ?? {};
    } catch (err) {
      return reply.code(404).send({ error: (err as Error).message });
    }
  });

  /** Gives the conversation access to a folder or file outside its own (the paper clip, or drag and drop). */
  app.post<{ Params: { id: string }; Body: { path?: string } }>("/api/conversations/:id/access", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Files can only be attached on this computer." });
    const opened = await s.conversations.open(req.params.id);
    if (!opened) return reply.code(404).send({ error: "Conversation not found" });
    try {
      return { path: await opened.session.grant(req.body?.path ?? "") };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  /**
   * Adds a game project to a chat (the + menu → Project): a Unity project becomes the chat's Unity
   * project (its tools work on it through the CLI), an Unreal project is opened to the chat's file tools
   * and the Blueprint tools; any other folder is opened to the file tools. Only on this computer.
   */
  const gameProjects = async () => {
    const godotFile = s.godot.status().editor?.projectFile;
    return findGameProjects({ unity: (await s.unity.status().catch(() => ({ projects: [] as string[] }))).projects, ...(s.unreal.projectFile ? { unrealFile: s.unreal.projectFile } : {}), ...(godotFile ? { godot: [dirname(godotFile)] } : {}) });
  };
  /** The Unity and Unreal projects found on this computer, to add to a chat (also from the phone). */
  app.get("/api/game-projects", async () => ({ projects: await gameProjects() }));

  /**
   * The task board's project for this chat (+ → Tasks from the board in a plain chat): the folder of the latest
   * code chat that is a git project inside the home folder, granted to this chat so its model reaches the code
   * here, without a new chat. The server picks the folder; the request never names one (also from the phone).
   */
  app.post<{ Params: { id: string } }>("/api/conversations/:id/board-project", async (req, reply) => {
    const home = homedir();
    const inHome = (f: string) => f.toLowerCase().startsWith(join(home, "").toLowerCase()) && f.length > home.length + 1;
    const folder = s.library
      .listConversations()
      .filter((c) => c.kind === "code" && typeof c.workspace === "string")
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
      .map((c) => c.workspace as string)
      .find((f) => inHome(f) && existsSync(join(f, ".git")));
    if (!folder) return reply.code(404).send({ error: "No project yet: open a code chat in the project's folder once." });
    const opened = await s.conversations.open(req.params.id);
    if (!opened) return reply.code(404).send({ error: "Conversation not found" });
    try {
      const path = await opened.session.grant(folder);
      return { path, line: `[${basename(path)}: ${path}]` };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.post<{ Params: { id: string }; Body: { path?: string } }>("/api/conversations/:id/project", async (req, reply) => {
    const folder = String(req.body?.path ?? "");
    // From the phone (remote): only a project found on the computer (never any folder by path).
    if (!isLocalRequest(req) && !(await gameProjects()).some((p) => p.path === folder)) return reply.code(403).send({ error: "From the phone, choose one of the projects found on the computer." });
    const opened = await s.conversations.open(req.params.id);
    if (!opened) return reply.code(404).send({ error: "Conversation not found" });
    try {
      const path = await opened.session.grant(folder);
      const name = basename(path);
      if (existsSync(join(path, "Assets")) && existsSync(join(path, "ProjectSettings"))) {
        await s.unity.addProject(path);
        const pk = s.unity.packagesOf(path);
        return { kind: "unity", name, path, line: `[Unity project: ${name} — ${path}${pk.pipeline ? "" : " (needs Unity's Pipeline package: 🕹 → Install now)"}]` };
      }
      const up = await readProject(path).catch(() => undefined);
      if (up) {
        const live = s.unreal.connected ? "the editor is connected" : "open it in Unreal with the KesherAI Bridge plugin, or Unreal 5.8's MCP (Create → Unreal Blueprints)";
        return { kind: "unreal", name, path, engine: up.engine, connected: s.unreal.connected, line: `[Unreal project: ${name}, UE ${up.engine || "?"} — ${path}; ${live}]` };
      }
      // Any other folder is an attachment: the model gets its tree and README with the message (attachments.ts).
      return { kind: "folder", name, path, line: `[Attached: ${path}]` };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  /** Scripts in the chat's folders (its workspace and the projects/files given to it), by part of the name: + → Script. */
  app.get<{ Params: { id: string }; Querystring: { q?: string } }>("/api/conversations/:id/scripts", async (req, reply) => {
    const opened = await s.conversations.open(req.params.id);
    if (!opened) return reply.code(404).send({ error: "Conversation not found" });
    const ws = opened.session.info().workspace;
    const roots = [...opened.session.grants, ...(ws ? [ws] : [])];
    return { roots, scripts: roots.length ? await findScripts(roots, String(req.query.q ?? "").slice(0, 100)) : [] };
  });

  /** "Another answer": the last answer is written again; the earlier one stays as a version. */
  app.post<{ Params: { id: string } }>("/api/conversations/:id/regenerate", async (req, reply) => {
    try {
      await s.conversations.regenerate(req.params.id);
      return { ok: true };
    } catch (err) {
      return reply.code(409).send({ error: (err as Error).message });
    }
  });

  /** "Try again" on a stuck or failed answer: stop, then answer the last message again. */
  app.post<{ Params: { id: string } }>("/api/conversations/:id/retry", async (req, reply) => {
    try {
      await s.conversations.retry(req.params.id);
      return { ok: true };
    } catch (err) {
      return reply.code(409).send({ error: (err as Error).message });
    }
  });

  /** The one tap of a `reroute_offer`: stop the slow turn and answer the last message again through the free cloud (this turn only). */
  app.post<{ Params: { id: string } }>("/api/conversations/:id/reroute-free", async (req, reply) => {
    try {
      await s.conversations.rerouteFree(req.params.id);
      return { ok: true };
    } catch (err) {
      return reply.code(409).send({ error: (err as Error).message });
    }
  });

  /** Stop; with `after` ("next" or "clear") it also says what happens to the messages waiting in the queue. */
  app.post<{ Params: { id: string }; Body: { after?: unknown } | undefined }>("/api/conversations/:id/stop", async (req, reply) => {
    const opened = await s.conversations.open(req.params.id);
    if (!opened) return reply.code(404).send({ error: "Conversation not found" });
    const after = req.body?.after === "next" || req.body?.after === "clear" ? req.body.after : undefined;
    s.conversations.stop(req.params.id, after);
    return { ok: true };
  });

  /** "/compact": the earlier part of the chat as a summary for the model, now. */
  app.post<{ Params: { id: string } }>("/api/conversations/:id/compact", async (req, reply) => {
    const opened = await s.conversations.open(req.params.id);
    if (!opened) return reply.code(404).send({ error: "Conversation not found" });
    try {
      const r = await opened.session.compactNow();
      await s.conversations.saveNow(req.params.id);
      return r;
    } catch (err) {
      return reply.code(409).send({ error: (err as Error).message });
    }
  });

  /** Pins a tool result so the model always gets it in full (the token budget never prunes it), or unpins it. */
  app.post<{ Params: { id: string }; Body: { callId?: string; pinned?: boolean } }>("/api/conversations/:id/pin-output", async (req, reply) => {
    const callId = typeof req.body?.callId === "string" ? req.body.callId.slice(0, 200) : "";
    if (!callId) return reply.code(400).send({ error: "Which result?" });
    const opened = await s.conversations.open(req.params.id);
    if (!opened) return reply.code(404).send({ error: "Conversation not found" });
    try {
      opened.session.pinOutput(callId, req.body?.pinned !== false);
    } catch (err) {
      return reply.code(404).send({ error: (err as Error).message });
    }
    await s.conversations.saveNow(req.params.id);
    return { ok: true };
  });

  /** What the model reads on its next turn: system prompt, tools, messages, with sizes. */
  app.get<{ Params: { id: string } }>("/api/conversations/:id/context", async (req, reply) => {
    const opened = await s.conversations.open(req.params.id);
    if (!opened) return reply.code(404).send({ error: "Conversation not found" });
    return opened.session.contextView();
  });

  /** Branch at an event (`seq`); with `text`, edit that message of the user's and resend it in the branch. */
  app.post<{ Params: { id: string }; Body: { seq?: number; text?: string } }>("/api/conversations/:id/branch", async (req, reply) => {
    const seq = Number(req.body?.seq);
    if (!Number.isInteger(seq) || seq < 1) return reply.code(400).send({ error: "Say which message to branch at." });
    if (req.body?.text !== undefined && !String(req.body.text).trim()) return reply.code(400).send({ error: "The edited message is empty." });
    try {
      const c = await s.conversations.branch(req.params.id, seq, req.body?.text);
      const { messages: _m, events: _e, ...summary } = c;
      return summary;
    } catch (err) {
      return reply.code(/not found/i.test((err as Error).message) ? 404 : 400).send({ error: (err as Error).message });
    }
  });

  // Inline action buttons under a result (chat-quick-actions.ts): which ones work in this chat, and running one
  // directly (no model turn). It answers once the run started; the steps and their results come as the chat's events.
  app.get<{ Params: { id: string } }>("/api/conversations/:id/quick-actions", async (req, reply) => {
    const names = await s.conversations.quickActions(req.params.id);
    return names ? { names } : reply.code(404).send({ error: "Conversation not found" });
  });
  app.post<{ Params: { id: string }; Body: { name?: string; input?: Record<string, unknown>; times?: number } }>("/api/conversations/:id/quick-actions", async (req, reply) => {
    try {
      await s.conversations.runQuickAction(req.params.id, String(req.body?.name ?? ""), req.body?.input ?? {}, Number(req.body?.times ?? 1) || 1);
      return reply.code(202).send({ ok: true });
    } catch (err) {
      return reply.code((err as { statusCode?: number }).statusCode ?? 409).send({ error: (err as Error).message });
    }
  });

  app.post<{ Params: { id: string } }>("/api/conversations/:id/undo", async (req, reply) => {
    const opened = await s.conversations.open(req.params.id);
    if (!opened) return reply.code(404).send({ error: "Conversation not found" });
    try {
      const path = await opened.session.undo();
      return path ? { ok: true, path } : reply.code(409).send({ error: "Nothing to undo" });
    } catch (err) {
      return reply.code(409).send({ error: (err as Error).message });
    }
  });

  // A run's "Review": each file's diff.
  app.get<{ Params: { id: string; run: string } }>("/api/conversations/:id/runs/:run/diff", async (req, reply) => {
    const { id, run } = req.params;
    const chat = s.library.summary(id);
    // From the run's record on disk (kesherd-run-changes.ts), so the chat is not opened for it.
    const fromKesherd = chat && (await askRunDiff(id, run, s.conversations.liveSession(id)?.info().workspace ?? s.conversations.workspaceOf(chat), s));
    if (fromKesherd !== undefined) return reply.type("application/json; charset=utf-8").send(fromKesherd);
    const opened = await s.conversations.open(req.params.id);
    if (!opened) return reply.code(404).send({ error: "Conversation not found" });
    try {
      return { files: await opened.session.runDiff(req.params.run) };
    } catch (err) {
      return reply.code(409).send({ error: (err as Error).message });
    }
  });
  // "Undo all" on a run's receipt: every file the run changed, as before it. A file changed since is named first
  // (conflicts) and changed only when the user says so (force).
  app.post<{ Params: { id: string; run: string }; Body: { force?: boolean; path?: string; hunk?: number } }>("/api/conversations/:id/runs/:run/undo", async (req, reply) => {
    const opened = await s.conversations.open(req.params.id);
    if (!opened) return reply.code(404).send({ error: "Conversation not found" });
    try {
      // One change (hunk) of one file, or one file, or every file.
      if (typeof req.body?.path === "string" && typeof req.body?.hunk === "number") return await opened.session.undoRunHunk(req.params.run, req.body.path, req.body.hunk);
      return await opened.session.undoRun(req.params.run, req.body?.force === true, typeof req.body?.path === "string" ? req.body.path : undefined);
    } catch (err) {
      return reply.code(409).send({ error: (err as Error).message });
    }
  });

  // ---------- Permanent approvals ----------
  app.get("/api/permissions", async (_req, reply) => kesherdOr(sendFromKesherd((u) => askKesherdFor(u, s), "/api/permissions", reply), reply, () => s.config.permissions));
  // Smart auto approvals: turned on only from this computer (it lets commands run without asking); off from anywhere.
  app.get("/api/permissions/auto-review", async (_req, reply) => kesherdOr(sendFromKesherd((u) => askKesherdFor(u, s), "/api/permissions/auto-review", reply), reply, () => ({ on: s.config.autoReview === true })));
  app.put<{ Body: { on?: boolean } }>("/api/permissions/auto-review", async (req, reply) => {
    const on = req.body?.on === true;
    if (on && !isLocalRequest(req)) return reply.code(403).send({ error: "Turn this on from the computer itself." });
    const patch = await askKesherdPatch("/api/permissions/auto-review", req.body, ["autoReview"], s);
    s.config.autoReview = patch ? patch.autoReview : on;
    await s.saveConfig();
    return { on: s.config.autoReview };
  });
  // Debate / critic mode (agent/debate.ts): planner, answer, critic with a token budget; off by default, any device may change it.
  app.get("/api/chat/debate", async (_req, reply) => kesherdOr(sendFromKesherd((u) => askKesherdFor(u, s), "/api/chat/debate", reply), reply, () => s.config.debate));
  app.put<{ Body: { on?: boolean; model?: string; tokenBudget?: number; maxRevisions?: number } }>("/api/chat/debate", async (req, reply) => {
    const b = req.body ?? {};
    const model = typeof b.model === "string" ? b.model.slice(0, 200) || "main" : s.config.debate.model;
    if (model !== "main" && !(await s.registry.listAllModels()).models.some((m) => m.id === model)) return reply.code(400).send({ error: "Unknown model" });
    if (!(await changeFromKesherd("/api/chat/debate", req.body, { debate: { on: true, model: true, tokenBudget: true, maxRevisions: true } }, s))) s.config.debate = { ...s.config.debate, ...(typeof b.on === "boolean" ? { on: b.on } : {}), ...(typeof b.model === "string" ? { model: b.model.slice(0, 200) || "main" } : {}), ...(Number.isFinite(b.tokenBudget) ? { tokenBudget: Math.min(8000, Math.max(300, Math.round(b.tokenBudget!))) } : {}), ...(Number.isFinite(b.maxRevisions) ? { maxRevisions: Math.min(2, Math.max(0, Math.round(b.maxRevisions!))) } : {}) };
    await s.saveConfig();
    return s.config.debate;
  });
  // Effort calibration (agent/effort.ts): low effort first, a local check, high effort only when it fails; off by default, any device may change it.
  app.get("/api/chat/effort", async (_req, reply) => kesherdOr(sendFromKesherd((u) => askKesherdFor(u, s), "/api/chat/effort", reply), reply, () => s.config.effortCalibration));
  app.put<{ Body: { on?: boolean } }>("/api/chat/effort", async (req) => {
    const patch = await askKesherdPatch("/api/chat/effort", req.body, ["effortCalibration"], s);
    s.config.effortCalibration = patch ? patch.effortCalibration : { on: req.body?.on === true };
    await s.saveConfig();
    return s.config.effortCalibration;
  });
  // The model team (design ModelTeam): which model translates an answer written in another language than the user's.
  // Also the token budget's per-turn tool cap (budget.ts in the agent package) and model size per turn.
  const team = () => teamView(s.config);
  app.get("/api/model-team", async (_req, reply) => kesherdOr(sendFromKesherd((u) => askKesherdFor(u, s), "/api/model-team", reply), reply, () => team()));
  // The small model's light jobs (light-model.ts): chat titles, chat tags and the knowledge query rewrite, each off
  // unless turned on, with one hourly limit. Settings › Model team and the chat card (light_jobs_status) use these.
  const lightView = () => lightJobsView(s.config.light, s.conversations.light.usedThisHour(), s.conversations.light.lastSkip);
  app.get("/api/light-jobs", async () => lightView());
  app.put<{ Body: Record<string, unknown> }>("/api/light-jobs", async (req, reply) => {
    if (await changeFromKesherd("/api/light-jobs", req.body, { light: { on: true, tags: true, query: true, perHour: true } }, s)) {
      await s.saveConfig();
      return lightView();
    }
    const r = applyLightChange(s.config.light, req.body);
    if ("error" in r) return reply.code(400).send({ error: r.error });
    s.config.light = r.settings;
    await s.saveConfig();
    return lightView();
  });
  app.put<{ Body: { translator?: string; toolCap?: number; smallTurns?: boolean; shortAnswers?: boolean; shortAnswerLines?: number; stopOnLowMemory?: boolean; runGuardAdvise?: boolean; outputFilter?: string; distill?: boolean; distillModel?: string } }>("/api/model-team", async (req, reply) => {
    const teamFields = { translator: true, toolCap: true, smallTurns: true, shortAnswers: true, shortAnswerLines: true, stopOnLowMemory: true, distill: { on: true }, chat: { runGuardAdvise: true, outputFilter: true } } as const;
    if (await changeFromKesherd("/api/model-team", req.body, teamFields, s)) {
      await s.saveConfig();
      return team();
    }
    if (req.body?.translator !== undefined) {
      const t = String(req.body.translator).trim();
      if (!t || t.length > 300) return reply.code(400).send({ error: "Choose a translator." });
      s.config.translator = t;
    }
    if (req.body?.toolCap !== undefined) {
      const n = Number(req.body.toolCap);
      if (!Number.isInteger(n) || n < 8 || n > 80) return reply.code(400).send({ error: "The tool cap is a whole number from 8 to 80." });
      s.config.toolCap = n;
    }
    if (typeof req.body?.smallTurns === "boolean") s.config.smallTurns = req.body.smallTurns;
    if (typeof req.body?.shortAnswers === "boolean") s.config.shortAnswers = req.body.shortAnswers;
    if (typeof req.body?.stopOnLowMemory === "boolean") s.config.stopOnLowMemory = req.body.stopOnLowMemory;
    if (typeof req.body?.distill === "boolean") s.config.distill = { ...s.config.distill, on: req.body.distill };
    if (req.body?.distillModel !== undefined) {
      // "" = the model beside the main one; otherwise a GGUF file on this computer (loaded only for the call).
      const m = String(req.body.distillModel).trim();
      // Only a model in KesherAI's models folder or a folder the user added for models (never any path sent in).
      const inModels = (f: string) => [s.paths.models, ...s.config.modelFolders.map((x) => x.folder)].some((d) => resolvePath(f).startsWith(resolvePath(d) + pathSep));
      if (m && (m.length > 1000 || !/\.gguf$/i.test(m) || !inModels(m) || !existsSync(m))) return reply.code(400).send({ error: "Choose a downloaded GGUF model." });
      const { model: _old, ...rest } = s.config.distill ?? {};
      void _old;
      s.config.distill = m ? { ...rest, model: m } : rest;
    }
    if (typeof req.body?.runGuardAdvise === "boolean") s.config.chat = { ...s.config.chat, runGuardAdvise: req.body.runGuardAdvise };
    // The default noise filter of run_command's output in chats (agent output-filter.ts); a call can still ask for its own.
    if (req.body?.outputFilter !== undefined) {
      const f = req.body.outputFilter;
      if (f !== "off" && f !== "light" && f !== "normal" && f !== "strict") return reply.code(400).send({ error: "The output filter is off, light, normal or strict." });
      s.config.chat = { ...s.config.chat, outputFilter: f };
    }
    if (req.body?.shortAnswerLines !== undefined) {
      const n = Number(req.body.shortAnswerLines);
      if (!Number.isInteger(n) || n < 10 || n > 100) return reply.code(400).send({ error: "The length is a whole number of lines from 10 to 100." });
      s.config.shortAnswerLines = n;
    }
    await s.saveConfig();
    return team();
  });
  // Settings › Models › Auto (model-router.ts): new chats on Auto, each model's strengths, the kinds allowed to the cloud.
  const autoState = async () => ({ ...s.config.autoRoute, models: await s.conversations.autoModels(), labels: STRENGTH_LABELS });
  app.get("/api/model-router", async () => autoState());
  app.put<{ Body: { defaultAuto?: unknown; cloudKinds?: unknown; strengths?: { modelId?: unknown; list?: unknown } } }>("/api/model-router", async (req, reply) => {
    const b = req.body ?? {};
    if (await changeFromKesherd("/api/model-router", req.body, { autoRoute: { defaultAuto: true, cloudKinds: true, strengths: { "*": true } } }, s)) {
      await s.saveConfig();
      return autoState();
    }
    const known = (x: unknown): x is Strength[] => Array.isArray(x) && x.length <= STRENGTHS.length && x.every((k) => (STRENGTHS as readonly unknown[]).includes(k));
    if (b.defaultAuto !== undefined) {
      if (typeof b.defaultAuto !== "boolean") return reply.code(400).send({ error: "defaultAuto is true or false." });
      s.config.autoRoute.defaultAuto = b.defaultAuto;
    }
    if (b.cloudKinds !== undefined) {
      if (!known(b.cloudKinds)) return reply.code(400).send({ error: "cloudKinds is a list of strengths." });
      s.config.autoRoute.cloudKinds = [...new Set(b.cloudKinds)];
    }
    // One model's strengths; list null puts its family's defaults back.
    if (b.strengths !== undefined) {
      const id = b.strengths.modelId;
      if (typeof id !== "string" || !id || id.length > 300) return reply.code(400).send({ error: "Name the model." });
      if (b.strengths.list === null) delete s.config.autoRoute.strengths[id];
      else if (known(b.strengths.list)) s.config.autoRoute.strengths[id] = STRENGTHS.filter((k) => (b.strengths!.list as Strength[]).includes(k));
      else return reply.code(400).send({ error: "list is a list of strengths, or null." });
    }
    await s.saveConfig();
    return autoState();
  });
  // Settings › Approvals: the grants still in force, with the agent kind and the time left (desktop and phone).
  app.get("/api/permissions/active", async () => activeGrants(s.config.permissions, Date.now()));
  // Revoke: from the phone too, since taking an approval away only narrows what runs without asking.
  app.delete<{ Params: { index: string } }>("/api/permissions/:index", async (req, reply) => {
    const i = Number(req.params.index);
    if (!Number.isInteger(i) || i < 0 || i >= s.config.permissions.length) return reply.code(404).send({ error: "No such approval" });
    // The approval is picked before kesherd is asked: the list may change meanwhile, and another must not go.
    const rule = s.config.permissions[i]!;
    await askKesherdApproval("DELETE", i, undefined, s);
    const at = s.config.permissions.indexOf(rule);
    if (at >= 0) s.config.permissions.splice(at, 1);
    await s.saveConfig();
    return s.config.permissions;
  });

  // How long an approval holds (a chat's approvals list, Settings): minutes from now, or 0 for good. From the phone
  // an approval can only get shorter (it never widens what runs without asking).
  app.put<{ Params: { index: string }; Body: { minutes?: number } }>("/api/permissions/:index", async (req, reply) => {
    const i = Number(req.params.index);
    const r = s.config.permissions[i];
    if (!Number.isInteger(i) || !r) return reply.code(404).send({ error: "No such approval" });
    let m = Number(req.body?.minutes);
    if (!Number.isFinite(m) || m < 0) return reply.code(400).send({ error: "minutes must be 0 (for good) or more" });
    m = (await askKesherdApproval("PUT", i, req.body, s))?.forMinutes ?? m;
    // Revoked or replaced while kesherd was asked: it must not come back.
    if (!s.config.permissions.includes(r)) return reply.code(404).send({ error: "No such approval" });
    const until = m > 0 ? new Date(Date.now() + Math.min(m, 366 * 24 * 60) * 60_000).toISOString() : undefined;
    const shorter = !!until && (!r.until || Date.parse(until) <= Date.parse(r.until));
    if (!isLocalRequest(req) && !shorter) return reply.code(403).send({ error: "From the phone an approval can only be shortened." });
    if (until) r.until = until;
    else delete r.until;
    await s.saveConfig();
    return s.config.permissions;
  });

  // Settings → Web: the user's filter for every chat (safe search, .onion through Tor, blocked sites). Changed only
  // on this computer, since it can loosen what the model may read.
  app.get("/api/web-filter", async (_req, reply) => kesherdOr(sendFromKesherd((u) => askKesherdFor(u, s), "/api/web-filter", reply), reply, () => s.config.webFilter));
  app.put<{ Body: { safeSearch?: string; onion?: boolean; blocked?: unknown } }>("/api/web-filter", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Web filtering is changed on the computer that runs KesherAI." });
    const patch = await askKesherdPatch("/api/web-filter", req.body, ["webFilter"], s);
    s.config.webFilter = patch ? patch.webFilter : cleanWebFilter(req.body);
    await s.saveConfig();
    return s.config.webFilter;
  });

  // Settings → Chats: which buttons every chat's bar shows by default (a chat can change its own). Any device.
  app.get("/api/chat-bar", async (_req, reply) => kesherdOr(sendFromKesherd((u) => askKesherdFor(u, s), "/api/chat-bar", reply), reply, () => s.config.chatBar ?? {}));
  app.put<{ Body: unknown }>("/api/chat-bar", async (req) => {
    const patch = await askKesherdPatch("/api/chat-bar", req.body, ["chatBar"], s);
    s.config.chatBar = patch ? patch.chatBar! : (cleanBar(req.body) ?? {});
    await s.saveConfig();
    return s.config.chatBar;
  });

  // ---------- Settings ----------
  app.get("/api/settings", async (_req, reply) => kesherdOr(sendFromKesherd((u) => askKesherdFor(u, s), "/api/settings", reply), reply, () => settingsView(s.config)));

  /** Cloud folders found on this computer (OneDrive, Google Drive, Dropbox, iCloud), to back up to with one click. */
  app.get("/api/sync/suggestions", async () => cloudFolders());

  app.put<{ Body: { activeModels?: Record<string, string>; syncFolder?: string | null; remote?: { enabled?: boolean; keepAwake?: boolean }; numberMatch?: boolean; blockHighRiskPhone?: boolean; quickAsk?: { localModel?: string | null; largeUntil?: number | null; device?: "gpu" | "cpu"; daytime?: boolean; idleMinutes?: number; parallel?: number; providerCap?: number } } }>("/api/settings", async (req, reply) => {
    const b = req.body ?? {};
    // Everything is checked before anything is changed: a rejected request leaves no half of it behind.
    // The quick-answer model (quick-ask.ts): a GGUF file, whether a small one may run in the daytime, its idle minutes.
    if (b.quickAsk !== undefined) {
      // Also from the phone (Roee 14.12): only a model file KesherAI itself lists can be chosen.
      const q = b.quickAsk;
      if (!q || typeof q !== "object") return reply.code(400).send({ error: "quickAsk must be an object" });
      if (q.localModel !== undefined && q.localModel !== null && (typeof q.localModel !== "string" || !/\.gguf$/i.test(q.localModel) || q.localModel.length > 500)) return reply.code(400).send({ error: "quickAsk.localModel must be a .gguf file (or null)" });
      if (typeof q.localModel === "string") {
        const want = q.localModel.toLowerCase();
        const listed = s.localModels ? (await s.localModels()).some((m) => m.path.toLowerCase() === want) : false;
        if (!listed) return reply.code(400).send({ error: "quickAsk.localModel must be one of the local models KesherAI lists" });
      }
      if (q.device !== undefined && q.device !== "gpu" && q.device !== "cpu") return reply.code(400).send({ error: "quickAsk.device must be gpu or cpu" });
      // The one-off "large models in the daytime" (Roee 14.12): a time up to 12 hours ahead, or null to end it now.
      if (q.largeUntil !== undefined && q.largeUntil !== null && (!Number.isInteger(q.largeUntil) || q.largeUntil <= Date.now() || q.largeUntil > Date.now() + QUICK_LARGE_MAX_MS + 60_000)) return reply.code(400).send({ error: "quickAsk.largeUntil must be a time up to 12 hours ahead (or null)" });
      if (q.daytime !== undefined && typeof q.daytime !== "boolean") return reply.code(400).send({ error: "quickAsk.daytime must be true or false" });
      if (q.idleMinutes !== undefined && (!Number.isInteger(q.idleMinutes) || q.idleMinutes < 1 || q.idleMinutes > 1440)) return reply.code(400).send({ error: "quickAsk.idleMinutes must be 1–1440" });
      if (q.parallel !== undefined && (!Number.isInteger(q.parallel) || q.parallel < 1 || q.parallel > 4)) return reply.code(400).send({ error: "quickAsk.parallel must be 1–4" });
      // Quick answers a day from each provider asked by name (quick-named.ts reads it at every call; 0 = none).
      if (q.providerCap !== undefined && (!Number.isInteger(q.providerCap) || q.providerCap < 0 || q.providerCap > 5000)) return reply.code(400).send({ error: "quickAsk.providerCap must be 0–5000" });
    }
    // Like the number match: a security choice, changed only on this computer, and only to true or false.
    if (b.blockHighRiskPhone !== undefined && !isLocalRequest(req)) return reply.code(403).send({ error: "This setting can only be changed on this computer." });
    if (b.blockHighRiskPhone !== undefined && typeof b.blockHighRiskPhone !== "boolean") return reply.code(400).send({ error: "blockHighRiskPhone must be true or false" });
    // Turning the check off is a security choice: only on this computer (a stolen phone must not be able to).
    if (b.numberMatch !== undefined && !isLocalRequest(req)) return reply.code(403).send({ error: "The number match can only be changed on this computer." });
    if (b.remote && !isLocalRequest(req)) return reply.code(403).send({ error: "Remote access can only be changed on this computer." });
    if (b.syncFolder) {
      try {
        // A cloud folder's KesherAI sub-folder is made the first time.
        const cloud = cloudFolders().some((c) => c.folder === b.syncFolder);
        if (cloud) await mkdir(b.syncFolder, { recursive: true });
        await assertWritableFolder(b.syncFolder);
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
    }
    const settingsFields = { quickAsk: { device: true, largeUntil: true, localModel: true, daytime: true, idleMinutes: true, parallel: true, providerCap: true }, blockHighRiskPhone: true, numberMatchAsk: true, remote: { enabled: true, keepAwake: true }, activeModels: true } as const;
    // kesherd's patch holds only what was sent; without it (or with a sync folder, which it declines) the app changes each.
    const patched = await changeFromKesherd("/api/settings", req.body, settingsFields, s);
    if (!patched && b.quickAsk !== undefined) {
      const q = b.quickAsk;
      if (q.device) s.config.quickAsk.device = q.device;
      if (q.largeUntil === null) delete s.config.quickAsk.largeUntil;
      else if (typeof q.largeUntil === "number") s.config.quickAsk.largeUntil = q.largeUntil;
      if (typeof q.parallel === "number") s.config.quickAsk.parallel = q.parallel;
      if (typeof q.providerCap === "number") s.config.quickAsk.providerCap = q.providerCap;
      if (q.localModel === null) delete s.config.quickAsk.localModel;
      else if (typeof q.localModel === "string") s.config.quickAsk.localModel = q.localModel;
      if (typeof q.daytime === "boolean") s.config.quickAsk.daytime = q.daytime;
      if (typeof q.idleMinutes === "number") s.config.quickAsk.idleMinutes = q.idleMinutes;
    }
    if (!patched && typeof b.blockHighRiskPhone === "boolean") s.config.blockHighRiskPhone = b.blockHighRiskPhone;
    if (!patched && typeof b.numberMatch === "boolean") s.config.numberMatchAsk = b.numberMatch;
    let firewall: FirewallResult | undefined;
    if (typeof b.remote?.enabled === "boolean") {
      if (!patched) s.config.remote.enabled = b.remote.enabled;
      // Let the phone through Windows Firewall (Windows asks the user once).
      if (b.remote.enabled) firewall = await allowThroughFirewall(s.config.port).catch(() => undefined);
      // The game origin's port too (web builds play on their own port), with its own rule and the same scope.
      if (b.remote.enabled && firewall !== "declined" && s.webBuilds?.port) await allowThroughFirewall(s.webBuilds.port, GAME_RULE).catch(() => undefined);
    }
    if (!patched && typeof b.remote?.keepAwake === "boolean") s.config.remote.keepAwake = b.remote.keepAwake;
    if (!patched && b.activeModels) {
      s.config.activeModels = Object.fromEntries(Object.entries(b.activeModels).filter(([, v]) => typeof v === "string" && v));
    }
    let synced: number | undefined;
    if (b.syncFolder !== undefined) {
      if (b.syncFolder) {
        s.config.syncFolder = b.syncFolder;
        await s.conversations.releaseHostedIdle();
        await s.library.importFromSync();
        await s.library.load();
        synced = await s.library.exportToSync();
      } else {
        delete s.config.syncFolder;
      }
    }
    await s.saveConfig();
    return {
      activeModels: s.config.activeModels,
      syncFolder: s.config.syncFolder ?? null,
      remote: { enabled: s.config.remote.enabled, keepAwake: s.config.remote.keepAwake },
      ...(synced !== undefined ? { synced } : {}),
      ...(firewall ? { firewall } : {}),
    };
  });

  // ---------- Updates ----------
  app.get("/api/version", async () => s.updater.version());
  app.get("/api/updates", async (_req, reply) => {
    try {
      return { ...(await s.updater.check()), lastAttempts: s.updater.lastAttempts() };
    } catch (err) {
      return reply.code(503).send({ error: (err as Error).message });
    }
  });
  // kesherd reads the update script's status file when it is on and may read it (port/library_updates.rs).
  app.get("/api/updates/progress", async (_req, reply) => {
    const ask = s.updater.statusAsk();
    return kesherdOr(sendFromKesherd(ask && ((u) => askKesherdFor(u, s, ask)), "/api/updates/progress", reply), reply, () => s.updater.status());
  });
  /** What's new: the last releases and their notes (the updates screen's list). */
  app.get("/api/updates/history", async () => ({ releases: await s.updater.history() }));
  /** Long builds running now (they keep going through an update; the chat joins them again after the restart). */
  // kesherd reads the job records when it is on (port/library_updates.rs: change both).
  app.get("/api/jobs", async (_req, reply) =>
    kesherdOr(sendFromKesherd((u) => askKesherdFor(u, s), "/api/jobs", reply), reply, async () => ({
      running: (await s.conversations.jobs().running()).map((j) => ({ id: j.id, key: j.key, startedAt: j.startedAt })),
    })),
  );
  // Updates without GitHub: this computer passes on the newest installer it has (one it built, or the one it last
  // downloaded and checked) to my other computers, in electron-builder's feed shape. Read-only, fixed names only.
  const feedFolders = () => [join(s.paths.root, "update-feed"), ...(s.config.updateBuildFolder ? [s.config.updateBuildFolder] : [])];
  app.get("/api/updates/feed-status", async () => {
    const f = newestFeed(feedFolders(), compareVersions);
    return { serving: f ? { version: f.feed.version, built: f.folder === s.config.updateBuildFolder } : null, buildFolder: s.config.updateBuildFolder ?? null };
  });
  app.post<{ Body: { folder?: string | null } | undefined }>("/api/updates/build-folder", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Only this computer can choose the folder." });
    const folder = typeof req.body?.folder === "string" ? req.body.folder.trim() : "";
    if (!folder) {
      delete s.config.updateBuildFolder;
    } else {
      if (!newestFeed([folder], compareVersions)) return reply.code(400).send({ error: `No complete build in that folder (it needs ${feedName()} and the installer it names).` });
      s.config.updateBuildFolder = folder;
    }
    await s.saveConfig();
    return { buildFolder: s.config.updateBuildFolder ?? null };
  });
  app.get<{ Params: { file: string } }>("/api/updates/feed/:file", async (req, reply) => {
    const f = newestFeed(feedFolders(), compareVersions);
    const name = req.params.file;
    if (!f || !safeFeedFile(name) || (name !== feedName() && !f.feed.files.some((x) => x.name === name))) return reply.code(404).send({ error: "Not here." });
    const full = join(f.folder, name);
    const size = (await stat(full)).size;
    reply.header("accept-ranges", "bytes").header("cache-control", "no-store");
    const range = parseRange(req.headers.range, size);
    if (range) {
      reply.code(206).header("content-range", `bytes ${range.start}-${range.end}/${size}`).header("content-length", String(range.end - range.start + 1));
      return reply.type("application/octet-stream").send(createReadStream(full, { start: range.start, end: range.end }));
    }
    reply.header("content-length", String(size));
    return reply.type(name.endsWith(".yml") ? "text/yaml" : "application/octet-stream").send(createReadStream(full));
  });

  // "Install when the computer is free": waits for no chat, no self-work, no download, then installs. One reading
  // (update-waits.ts) feeds the waiter's counts and the named list every screen shows.
  // The waiter's own wait start (read only after it exists): the lead session holds at most two hours from it (lead-session.ts).
  const waitStart = (): number | undefined => whenFree.status().waitingSince;
  const freeState = async (): Promise<FreeState> => freeStateOf(await readUpdateFacts(s, waitStart()));
  const drain = s.updateDrain;
  /** The version the automatic update would install (noted for the self-check after the restart). */
  let offered: string | undefined;
  const whenFree = new InstallWhenFree({
    state: freeState,
    // A version that failed its self-check here before is skipped (update-guard.ts); "Update now" still installs it.
    available: async () => {
      const c = await s.updater.check();
      offered = c.latestVersion;
      return c.newCommits.length > 0 && !s.updateGuard?.isBad(c.latestVersion);
    },
    beforeApply: async () => {
      await s.updateGuard?.beforeInstall(offered).catch(() => undefined);
      return s.resume?.save("update");
    },
    // A free moment with no app update: the engine plugins in the user's projects update (component-updates.ts).
    ...(s.components ? { onFree: () => s.components!.runIdle() } : {}),
    // Only the changed parts when the release allows it (routes/parts-update.ts), else the full installer.
    apply: () => applyPartsOrInstaller(s),
    // Update hours (Settings > Updates): the automatic install waits for them; missing = always, as before.
    allowed: () => updatesAllowedNow(s.config.taskInbox?.updateHours, new Date()),
    ...(drain
      ? {
          drain,
          // A long wait: the phone is told once, with a one-tap "Install now" (the one-time code is the key, like quick-run).
          onLongDrain: async () => {
            const w = await readUpdateWaits(s, waitStart());
            return s.notifier.send({
              title: fromEn(`עדכון ממתין ל: ${updateWaitsLine(w, true) || "עבודה שרצה"}`, "Update waiting for: " + (updateWaitsLine(w, false) || "running work")),
              body: `${chosenLang() ? "" : `עדכון ממתין ל: ${updateWaitsLine(w, true) || "עבודה שרצה"}. `}${fromEn("העדכון יותקן כשהם יסתיימו; הקשה תעצור אותם ותעדכן עכשיו (\"המשך את מה שרץ\" מחזיר אותם).", "The update installs when they end; tap to stop them and update now (Continue what was running brings them back).")}`,
              path: "#/settings",
              actions: [{ label: chosenLang() ? fromHe(STOP_AND_UPDATE_LABEL.he, STOP_AND_UPDATE_LABEL.en) : `${STOP_AND_UPDATE_LABEL.en} / ${STOP_AND_UPDATE_LABEL.he}`, path: `api/quick-install/${drain.makeCode()}` }],
            });
          },
        }
      : {}),
  });
  let closed = false;
  app.addHook("onClose", async () => {
    closed = true;
    whenFree.stop();
  });
  // An install that could not start (the download, the fingerprint, the window refused the installer): new work starts
  // again and the wait comes back in an hour, instead of the drain holding every task until a manual restart. The guard
  // drops its "installing" note, so the next start does not take the old version for a failed install.
  s.updater.onApplyFailed = (error) => {
    whenFree.applyFailed(error);
    void s.updateGuard?.installFailedNow().catch(() => undefined);
  };
  // On by default (Roee 2026-11-22): every start waits for a free moment again, so updates keep coming by themselves.
  // An installed copy waits even with the task inbox off (it did not: with the inbox off, a new version never drained nor
  // installed by itself). A source checkout (git) keeps the old rule, so a developer's clone and the tests never pull
  // by themselves unless the inbox is on or the switch was turned on.
  const auto = s.config.taskInbox?.installWhenFree;
  if (auto === true || (auto !== false && s.config.taskInbox?.enabled)) whenFree.set(true);
  else if (auto !== false)
    void s.updater
      .version()
      .then((v) => {
        if (!closed && v.install !== "git") whenFree.set(true);
      })
      .catch(() => undefined);
  app.get("/api/updates/ready", async () => {
    const now = Date.now();
    const facts = await readUpdateFacts(s, waitStart());
    return { ...freeStateOf(facts), whenFree: whenFree.on, wait: whenFree.status(), waits: updateWaitsOf(facts, now), guard: s.updateGuard?.view() ?? null };
  });
  /**
   * What an update waits for now, by name and why (update-waits.ts): the Updates page, the chat's Updates surface, the
   * phone, "Update in parts" and the desktop tray's "Restart and update" all show this one list.
   */
  app.get("/api/updates/waiting", async () => readUpdateWaits(s, waitStart()));
  /** Per-component versions (the app and the engine plugins in the user's projects) and the plugins' last idle run. */
  app.get("/api/updates/components", async () => ({
    app: (await s.updater.version()).version,
    plugins: (await s.components?.view().catch(() => [])) ?? [],
    last: s.components?.last ?? null,
  }));
  app.post<{ Body: { on?: boolean } | undefined }>("/api/updates/when-free", async (req) => {
    whenFree.set(req.body?.on === true);
    // Remembered across restarts (the install itself restarts KesherAI).
    if (s.config.taskInbox) {
      s.config.taskInbox.installWhenFree = req.body?.on === true;
      await s.saveConfig().catch(() => undefined);
    }
    return { whenFree: whenFree.on };
  });
  /**
   * The long-wait notification's "Install now" button (no token: the one-time code is the key, as for quick-run):
   * installs through the same forced path as "Update now" while chats are working.
   */
  await app.register(async (scope) => {
    // The phone posts it with no body but a form content type (quick-body.ts): accepted, the body ignored.
    ignoreQuickBody(scope);
    scope.post<{ Params: { code: string } }>("/api/quick-install/:code", async (req, reply) => {
      if (!s.updateDrain?.useCode(req.params.code)) return reply.code(410).send({ error: "This button no longer works: the update was installed or the code is too old." });
      try {
        await s.resume?.save("update").catch(() => undefined);
        return await s.updater.apply();
      } catch (err) {
        return reply.code(409).send({ error: (err as Error).message });
      }
    });
  });
  app.post<{ Body: { force?: boolean } | undefined }>("/api/updates/apply", async (req, reply) => {
    // Installing restarts KesherAI: a chat that is working would stop in the middle. Ask first.
    // A chat that only waits for the user for hours is resumed after the restart: it does not stop the install.
    const working = blockingChats(s.conversations.activitySince());
    if (working.length && req.body?.force !== true) {
      const titles = working.map((id) => s.library.summary(id)?.title ?? id).slice(0, 5);
      return reply.code(409).send({ error: `${working.length} chat(s) are working now: ${titles.join(", ")}. The update restarts KesherAI and stops them (after it, "Continue what was running" brings them back).`, code: "chats-working", chats: titles, waits: await readUpdateWaits(s).catch(() => undefined) });
    }
    const agent = s.taskInbox?.runningTask();
    if (agent && req.body?.force !== true) {
      return reply.code(409).send({ error: `An agent task is running: ${agent.title}. The update restarts KesherAI and would stop it; it installs when the task ends ("Install when free"), or force it.`, code: "agent-working", task: agent.id, waits: await readUpdateWaits(s).catch(() => undefined) });
    }
    try {
      // The record of what runs now, so nothing the update cuts off is lost (the card after the start lists it).
      await s.resume?.save("update").catch(() => undefined);
      // The self-check after the restart covers a manual update too (update-guard.ts).
      await s.updateGuard?.beforeInstall((await s.updater.check().catch(() => undefined))?.latestVersion).catch(() => undefined);
      return await s.updater.apply();
    } catch (err) {
      return reply.code(409).send({ error: (err as Error).message });
    }
  });
}

/** A project's environment as the user wrote it, checked: short texts, up to 10 actions, plain variable names. */
export function cleanEnvironment(x: unknown): Project["environment"] | undefined {
  if (!x || typeof x !== "object") return undefined;
  const e = x as Record<string, unknown>;
  const text = (v: unknown, max = 2000) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
  const actions = (Array.isArray(e.actions) ? e.actions : [])
    .map((a) => ({ name: text((a as { name?: unknown })?.name, 40), command: text((a as { command?: unknown })?.command) }))
    .filter((a): a is { name: string; command: string } => !!a.name && !!a.command)
    .slice(0, 10);
  const env = Object.fromEntries(
    Object.entries(e.env && typeof e.env === "object" ? (e.env as Record<string, unknown>) : {})
      .filter(([k, v]) => /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k) && typeof v === "string" && v.length <= 4000)
      .slice(0, 50) as Array<[string, string]>,
  );
  const out = {
    ...(text(e.setup) ? { setup: text(e.setup)! } : {}),
    ...(text(e.setupWindows) ? { setupWindows: text(e.setupWindows)! } : {}),
    ...(actions.length ? { actions } : {}),
    ...(Object.keys(env).length ? { env } : {}),
  };
  return Object.keys(out).length ? out : undefined;
}

/**
 * Which buttons a chat's bar shows (its own choice over Settings' default): button keys to true/false.
 *
 * @param x - What the request sent.
 */
export function cleanBar(x: unknown): Record<string, boolean> | undefined {
  if (!x || typeof x !== "object" || Array.isArray(x)) return undefined;
  const out = Object.fromEntries(Object.entries(x as Record<string, unknown>).filter(([k, v]) => /^[\w/-]{1,60}$/.test(k) && typeof v === "boolean").slice(0, 40)) as Record<string, boolean>;
  return Object.keys(out).length ? out : undefined;
}

/**
 * The model team's settings as Settings shows them (`GET /api/model-team`; kesherd's `port/settings.rs` answers the same).
 *
 * @param c - The settings.
 * @returns Each setting or its default.
 */
export function teamView(c: KesherConfig) {
  return { translator: c.translator ?? "main", toolCap: c.toolCap ?? DEFAULT_TOOL_CAP, smallTurns: c.smallTurns !== false, shortAnswers: c.shortAnswers !== false, shortAnswerLines: c.shortAnswerLines ?? 25, stopOnLowMemory: c.stopOnLowMemory !== false, runGuardAdvise: c.chat?.runGuardAdvise !== false, outputFilter: c.chat?.outputFilter ?? "light", distill: c.distill?.on === true, distillModel: c.distill?.model ?? "" };
}

/**
 * The general settings (`GET /api/settings`; kesherd answers the same). Never the access token.
 *
 * @param c - The settings.
 * @returns What Settings shows.
 */
export function settingsView(c: KesherConfig) {
  return { activeModels: c.activeModels, syncFolder: c.syncFolder ?? null, remote: { enabled: c.remote.enabled, keepAwake: c.remote.keepAwake }, numberMatch: c.numberMatchAsk, blockHighRiskPhone: c.blockHighRiskPhone, quickAsk: c.quickAsk };
}

/**
 * Settings → Web, as its `PUT` keeps it (kesherd answers the same as a patch).
 *
 * @param body - The request's body.
 * @returns The filter.
 */
export function cleanWebFilter(body: { safeSearch?: string; onion?: boolean; blocked?: unknown } | undefined): KesherConfig["webFilter"] {
  const b = body ?? {};
  const safeSearch = b.safeSearch === "strict" || b.safeSearch === "off" ? b.safeSearch : "moderate";
  return { safeSearch, onion: b.onion === true, blocked: cleanWebPrefs({ never: b.blocked })?.never ?? [] };
}

/** A chat's web settings as sent, checked: site names only, short lists, a known depth. */
export function cleanWebPrefs(x: unknown): import("@kesher/shared").WebPrefs | undefined {
  if (!x || typeof x !== "object") return undefined;
  const w = x as Record<string, unknown>;
  const sites = (v: unknown) => [
    ...new Set(
      (Array.isArray(v) ? v : typeof v === "string" ? v.split(/[\s,]+/) : [])
        .map((d) => String(d).trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, ""))
        .filter((d) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)),
    ),
  ].slice(0, 30);
  const only = sites(w.only);
  const never = sites(w.never);
  const depth: "quick" | "deep" | undefined = w.depth === "quick" || w.depth === "deep" ? w.depth : undefined;
  const out = { ...(only.length ? { only } : {}), ...(never.length ? { never } : {}), ...(depth ? { depth } : {}), ...(w.tor === false ? { tor: false as const } : {}) };
  return Object.keys(out).length ? out : undefined;
}
