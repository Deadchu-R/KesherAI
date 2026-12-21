/**
 * The Gemini research reader's routes (gemini-reader.ts): its state for the settings card and the chat page, its
 * settings, and "Read now". Nothing here takes a path or an address from the caller except the target folder, which is
 * checked in `cleanSettings`.
 */
import type { FastifyInstance } from "fastify";
import type { GeminiReader } from "../gemini-reader.js";
import type { HubClient } from "../hub-client.js";
import { isLocalRequest } from "../auth.js";
import { adbDriver, PhoneRunner } from "../gemini-phone.js";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { LIBRARY_ID, libraryEntry, linkedTasks, reportParts, reportTasks, tasksInInbox, type InboxLite, type LibraryEntry } from "../research-status.js";

/** Files in the research folder that are not reports. */
const NOT_REPORTS = /^(?:RESEARCH_LOG|WORK_LIST|PLAN_SUGGESTIONS|GEMINI_RESEARCH_PROMPTS|BACKLOG|README)\.md$/i;
/** The library's entries, by file name and its change time (the summary is made once per version of a report). */
const libraryCache = new Map<string, { mtime: number; entry: LibraryEntry }>();

/**
 * @param app - Fastify instance.
 * @param reader - The reader.
 * @param hub - The Kesher Cloud client, for the Gemini connector (docs/GEMINI_MCP.md); undefined when it is off.
 * @param inbox - The task inbox's items, to show where each report task stands; undefined when the inbox is off.
 */
export async function geminiReaderRoutes(app: FastifyInstance, reader: GeminiReader, hub: () => HubClient | undefined = () => undefined, inbox?: () => Promise<readonly InboxLite[]>): Promise<void> {
  // The Gemini connector (Settings › Kesher Cloud): the hub's status plus what this PC saved from it. "create" answers
  // with the address to paste into Gemini, once; "revoke" stops it at once.
  app.get("/api/gemini-connector", async () => {
    const v = await reader.view();
    const h = hub();
    const status = h ? await h.geminiConnector("status").catch((e: Error) => ({ error: e.message })) : { error: "Kesher Cloud is off." };
    return { hub: status, saved: v.connector ?? null };
  });
  // Gemini's last connection attempts on the hub (shapes only, no secrets), for debugging from this computer.
  app.get("/api/gemini-connector/trace", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Read the Gemini trace from the computer that runs KesherAI." });
    const h = hub();
    if (!h) return reply.code(409).send({ error: "Kesher Cloud is off." });
    const r = await h.geminiConnector("status").catch((e: Error) => ({ error: e.message }));
    if ("error" in r) return reply.code(502).send(r);
    reply.header("cache-control", "no-store");
    return { trace: r.trace ?? [] };
  });
  app.post<{ Body: { action?: unknown } }>("/api/gemini-connector", async (req, reply) => {
    const action = req.body?.action;
    if (action !== "create" && action !== "revoke") return reply.code(400).send({ error: "action must be create or revoke." });
    const h = hub();
    if (!h) return reply.code(409).send({ error: "Turn on Kesher Cloud first (Settings › Kesher Cloud)." });
    const r = await h.geminiConnector(action);
    if ("error" in r) return reply.code(502).send(r);
    // The research agents' pull addresses are made from it (a new address replaces the old; revoke forgets it).
    if (action === "revoke" || r.url) await reader.connectorAddress(action === "revoke" ? undefined : r.url).catch(() => undefined);
    reply.header("cache-control", "no-store");
    return r;
  });
  // Sends one simple research to the Gemini app on the phone (gemini-phone.ts): one at a time, steps visible in GET.
  // The phone app, the PC and the hub all call this; it answers at once and the run goes on.
  const phone = new PhoneRunner({
    driver: adbDriver(),
    pick: async (id) => {
      const { prompts } = await reader.promptList();
      return prompts.find((p) => p.status === "not-sent" && p.kind === "research" && !p.deep && (id === undefined || p.id === id));
    },
    save: (id, text) => reader.savePhoneAnswer(id, text),
  });
  app.get("/api/gemini-reader/phone-run", async () => ({ run: phone.status() ?? null }));
  app.post<{ Body: { id?: unknown } }>("/api/gemini-reader/phone-run", async (req, reply) => {
    const raw = req.body?.id;
    const id = raw === undefined ? undefined : Number(raw);
    if (id !== undefined && (!Number.isInteger(id) || id <= 0)) return reply.code(400).send({ error: "Bad prompt id." });
    try {
      void phone.start(id).catch(() => undefined);
    } catch (e) {
      return reply.code(409).send({ error: (e as Error).message });
    }
    return reply.code(202).send({ ok: true });
  });
  app.get("/api/gemini-reader", async () => reader.view());
  app.put<{ Body: unknown }>("/api/gemini-reader", async (req) => reader.configure(req.body));
  // A prompt and a title with the next id for a new Gemini chat ("Research prompt" on a work-list item, and the card).
  app.post<{ Body: { topic?: unknown; kind?: unknown; ref?: unknown } }>("/api/gemini-reader/prompt", async (req, reply) => {
    try {
      return await reader.makePrompt(req.body ?? {});
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });
  // Opens Gemini in KesherAI's browser on the PC (the phone then shows it in its remote browser page).
  app.post("/api/gemini-reader/open", async (_req, reply) => {
    try {
      await reader.openGemini();
      return { ok: true };
    } catch (e) {
      return reply.code(409).send({ error: (e as Error).message });
    }
  });
  // A read-only look at one chat as the reader sees it ({location, loaded, firstUserLines, answers}): nothing is saved.
  // From this computer only (it opens a tab of the signed-in Gemini profile).
  app.post<{ Body: { id?: unknown } }>("/api/gemini-reader/probe", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Probe a Gemini chat from the computer that runs KesherAI." });
    try {
      reply.header("cache-control", "no-store");
      return await reader.probe(req.body?.id);
    } catch (e) {
      // 409: a run is going on (the probe never waits behind it).
      return reply.code((e as { statusCode?: number }).statusCode === 409 ? 409 : 400).send({ error: (e as Error).message });
    }
  });
  // The research tab (Tasks › Research): prompts with their full text and status, a new one, the recognised chats with
  // delete suggestions (KesherAI never deletes in Gemini; the owner deletes by hand and marks it here).
  // Each done prompt also carries the inbox tasks its report made (with their status) and its tasks for the owner.
  app.get("/api/gemini-reader/prompts", async () => {
    const list = await reader.promptList();
    const links = await reader.allReportLinks();
    const items = inbox ? await inbox().catch(() => [] as InboxLite[]) : [];
    return {
      ...list,
      prompts: list.prompts.map((p) => {
        const l = p.file ? links[p.file.replace(/^.*\//, "").replace(/\.md$/, "")] : undefined;
        return l ? { ...p, tasks: linkedTasks(l, items), needsRoee: l.needsRoee } : p;
      }),
    };
  });
  app.post<{ Body: { topic?: unknown; ref?: unknown; deep?: unknown } }>("/api/gemini-reader/prompts", async (req, reply) => {
        try {
          return await reader.makePrompt({ topic: req.body?.topic, ...(req.body?.ref !== undefined ? { ref: req.body.ref } : {}), ...(req.body?.deep !== undefined ? { deep: req.body.deep } : {}) });
        } catch (e) {
          return reply.code(400).send({ error: (e as Error).message });
        }
      });
      // "Mark as sent": the owner pasted the prompt into Gemini by hand, so it stops showing as waiting.
      app.post<{ Params: { id: string } }>("/api/gemini-reader/prompts/:id/sent", async (req, reply) => {
        try {
          await reader.markSent(req.params.id);
          return { ok: true };
        } catch (e) {
          return reply.code(400).send({ error: (e as Error).message });
        }
      });
      // "Make regular" / "Make deep": the owner's explicit mode for a waiting research prompt (wins over the guess).
      app.post<{ Params: { id: string }; Body: { deep?: unknown } }>("/api/gemini-reader/prompts/:id/deep", async (req, reply) => {
        try {
          return await reader.setDeep(req.params.id, req.body?.deep);
        } catch (e) {
          return reply.code(400).send({ error: (e as Error).message });
        }
      });
      // Cancel a prompt that was not sent yet: marks it removed so it never appears again and is never sent to Gemini.
      app.delete<{ Params: { id: string } }>("/api/gemini-reader/prompts/:id", async (req, reply) => {
        try {
          await reader.cancelPrompt(req.params.id);
          return { ok: true };
        } catch (e) {
          return reply.code(400).send({ error: (e as Error).message });
        }
      });
  // The Research entry's badge (sidebar, Tools): prompts not sent to Gemini yet. Cheap: no prompt texts are built.
  app.get("/api/gemini-reader/waiting", async () => ({ waiting: await reader.waitingCount() }));
  // "Copy as one batch" (research-batch.ts): several waiting prompts as one prompt for a standing chat.
  app.post<{ Body: { ids?: unknown; time?: unknown } }>("/api/gemini-reader/batch", async (req, reply) => {
    try {
      return await reader.batch({ ids: req.body?.ids, ...(req.body?.time !== undefined ? { time: req.body.time } : {}) });
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });
  // The research queue and its agents (docs/GEMINI_MCP.md, "Research agents"): the "Agents" card and "תור למחקר".
  app.get("/api/gemini-reader/agents", async () => reader.agentQueue());
  app.put<{ Body: unknown }>("/api/gemini-reader/agents", async (req, reply) => {
    try {
      return await reader.configureAgents(req.body);
    } catch (e) {
      // A pasted address that is not the connector's.
      return reply.code(400).send({ error: (e as Error).message });
    }
  });
  // A research topic's category by hand (task-category.ts): the queue serves in category order; "" = the automatic guess.
  app.put<{ Body: { id?: unknown; category?: unknown } }>("/api/gemini-reader/queue/category", async (req, reply) => {
    try {
      return await reader.setPromptCategory(req.body?.id, req.body?.category);
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });
  app.post<{ Body: { id?: unknown; action?: unknown } }>("/api/gemini-reader/queue", async (req, reply) => {
    try {
      return await reader.queueAction(req.body?.id, req.body?.action);
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });
  // "Read from here" for one standing chat: the next read only marks its page read.
  app.post<{ Params: { id: string } }>("/api/gemini-reader/standing/:id/from-here", async (req, reply) => {
    try {
      await reader.megaReadFromHere(req.params.id);
      return { ok: true };
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });
  app.get("/api/gemini-reader/chats", async () => ({ chats: await reader.chatList() }));
  app.post<{ Params: { id: string }; Body: { mark?: unknown } }>("/api/gemini-reader/chats/:id/mark", async (req, reply) => {
    try {
      await reader.markChat(req.params.id, req.body?.mark);
      return { ok: true };
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });
  // The research library (#/research): every saved report (read from Gemini or sent through the connector).
  app.get("/api/research", async () => {
    const dir = await reader.researchDir();
    const names = (await readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith(".md") && !NOT_REPORTS.test(n) && LIBRARY_ID.test(n.slice(0, -3)));
    const items: LibraryEntry[] = [];
    for (const n of names.slice(-500)) {
      const mtime = await stat(join(dir, n)).then((x) => x.mtimeMs, () => 0);
      const hit = libraryCache.get(n);
      if (hit && hit.mtime === mtime) { items.push(hit.entry); continue; }
      const text = await readFile(join(dir, n), "utf8").catch(() => "");
      const entry = libraryEntry(n.slice(0, -3), text);
      libraryCache.set(n, { mtime, entry });
      items.push(entry);
    }
    // How many inbox tasks each report made, how many are still open, and its tasks for the owner.
    const links = await reader.allReportLinks();
    const inboxItems = inbox ? await inbox().catch(() => [] as InboxLite[]) : [];
    const withLinks = items.map((e) => {
      const l = links[e.id];
      if (!l) return e;
      const made = linkedTasks(l, inboxItems);
      return { ...e, queued: made.length, open: made.filter((t) => !["done", "gone", "skipped", "declined"].includes(t.status)).length, needsRoee: l.needsRoee.length };
    });
    return { items: withLinks.sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id)) };
  });
  app.get<{ Params: { id: string } }>("/api/research/:id", async (req, reply) => {
    const id = req.params.id;
    if (!LIBRARY_ID.test(id) || id.includes("..")) return reply.code(400).send({ error: "Bad report id." });
    const dir = await reader.researchDir();
    const text = await readFile(join(dir, `${id}.md`), "utf8").catch(() => undefined);
    if (text === undefined) return reply.code(404).send({ error: "No such report." });
    const prompts = (await reader.promptList()).prompts.filter((p) => p.file && p.file.replace(/^.*\//, "").replace(/\.md$/, "") === id).map((p) => p.id);
    // The report and the prompt apart (the page shows the prompt only on request), and each task with its inbox state.
    const parts = reportParts(text.slice(0, 200_000));
    const tasks = reportTasks(parts.report);
    const items = inbox ? await inbox().catch(() => [] as InboxLite[]) : [];
    const states = tasksInInbox(tasks, items, id);
    const links = await reader.reportLinks(id);
    const created = linkedTasks(links, items);
    return { ...libraryEntry(id, text), text: text.slice(0, 200_000), header: parts.header, prompt: parts.prompt, report: parts.report, taskList: tasks.map((t, i) => ({ ...t, ...states[i] })), prompts, created, needsRoee: links?.needsRoee ?? [] };
  });
  // Starts the read and answers at once; the card polls the state (a read takes a minute).
  app.post("/api/gemini-reader/run", async () => {
    void reader.runNow().catch(() => undefined);
    return { ok: true };
  });
}
