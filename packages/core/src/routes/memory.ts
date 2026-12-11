import type { FastifyInstance } from "fastify";
import type { KesherServices } from "../services.js";

/**
 * The Memory page: topics and their facts (general and per project), pause, filing by itself, a project's
 * isolation from the general memory, and reset. The phone can use it too.
 */
export async function memoryRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  const view = async () => {
    const d = await s.memory.data();
    const projects = Object.fromEntries(s.library.listProjects().map((p) => [p.id, p.name]));
    // The recap card's facts (opt-in): only here, on the Memory page; never sent as a notification.
    return { ...d, projects, recapItems: await s.memory.recap() };
  };
  app.get("/api/memory", view);

  app.put<{ Body: { paused?: boolean; auto?: boolean; recap?: boolean; isolate?: { project?: string; on?: boolean } } }>("/api/memory/settings", async (req) => {
    const b = req.body ?? {};
    await s.memory.settings({
      ...(typeof b.paused === "boolean" ? { paused: b.paused } : {}),
      ...(typeof b.auto === "boolean" ? { auto: b.auto } : {}),
      ...(typeof b.recap === "boolean" ? { recap: b.recap } : {}),
      ...(b.isolate && typeof b.isolate.project === "string" ? { isolate: { project: b.isolate.project, on: b.isolate.on === true } } : {}),
    });
    return view();
  });

  /** A fact typed on the Memory page. */
  app.post<{ Body: { topic?: string; text?: string; project?: string | null } }>("/api/memory/facts", async (req, reply) => {
    try {
      const project = req.body?.project && s.library.getProject(req.body.project) ? req.body.project : undefined;
      await s.memory.add({ topic: String(req.body?.topic ?? "About you"), text: String(req.body?.text ?? ""), source: "you", ...(project ? { project } : {}) });
      return view();
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  /** Edit one fact; an empty text deletes it. */
  app.put<{ Params: { topic: string; index: string }; Body: { text?: string } }>("/api/memory/topics/:topic/facts/:index", async (req, reply) => {
    try {
      await s.memory.editFact(req.params.topic, Number(req.params.index), String(req.body?.text ?? ""));
      return view();
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  /** Rename a topic (`title`), or delete it (no title). */
  app.put<{ Params: { topic: string }; Body: { title?: string } }>("/api/memory/topics/:topic", async (req) => {
    await s.memory.editTopic(req.params.topic, typeof req.body?.title === "string" ? req.body.title : undefined);
    return view();
  });
  app.delete<{ Params: { topic: string } }>("/api/memory/topics/:topic", async (req) => {
    await s.memory.editTopic(req.params.topic);
    return view();
  });

  /** Merge this topic into another (`into`: its id); both in the same scope. */
  app.post<{ Params: { topic: string }; Body: { into?: string } }>("/api/memory/topics/:topic/merge", async (req, reply) => {
    try {
      await s.memory.mergeTopic(req.params.topic, String(req.body?.into ?? ""));
      return view();
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  /** Move one fact to another topic: `to` (a topic's id) or `title` (a new or existing topic by name). */
  app.post<{ Params: { topic: string; index: string }; Body: { to?: string; title?: string } }>("/api/memory/topics/:topic/facts/:index/move", async (req, reply) => {
    try {
      const b = req.body ?? {};
      await s.memory.moveFact(req.params.topic, Number(req.params.index), typeof b.to === "string" && b.to ? { toId: b.to } : { title: String(b.title ?? "") });
      return view();
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  /** Hides this month's recap card. */
  app.post("/api/memory/recap/dismiss", async () => {
    await s.memory.dismissRecap();
    return view();
  });

  /**
   * Import from another assistant (Claude and ChatGPT can both list what they remember): pasted text, one fact per
   * line or bullet; "Topic: fact" lines keep their topic. Lines that look like secrets are skipped.
   */
  app.post<{ Body: { text?: string } }>("/api/memory/import", async (req) => {
    const lines = String(req.body?.text ?? "")
      .slice(0, 50_000)
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim())
      .filter((l) => l.length >= 3 && !/^#/.test(l));
    let added = 0;
    let skipped = 0;
    for (const l of lines.slice(0, 300)) {
      const m = /^([^:]{2,40}):\s+(.{3,})$/.exec(l);
      try {
        await s.memory.add({ topic: m ? m[1]! : "Imported", text: m ? m[2]! : l, source: "you" });
        added++;
      } catch {
        skipped++;
      }
    }
    return { added, skipped, ...(await view()) };
  });

  /** Deletes all memory (general and every project's). */
      app.post("/api/memory/reset", async () => {
        await s.memory.reset();
        return view();
      });

      // ── App memories (SQLite-backed, user-managed with categories, pinning, exclusion, token budget) ──

      /** Lists app memories with optional filters; includes stats for the token budget meter. */
      app.get<{ Querystring: { category?: string; pinned?: string; excluded?: string; search?: string } }>("/api/app-memories", async (req) => {
        const q = req.query ?? {};
        const filter: import("../app-memories-db.js").AppMemoryFilter = {
          ...(q.category ? { category: q.category } : {}),
          ...(q.pinned !== undefined ? { pinned: q.pinned === "true" } : {}),
          ...(q.excluded !== undefined ? { excluded: q.excluded === "true" } : {}),
          ...(q.search ? { search: q.search } : {}),
        };
        return { items: s.appMemories.list(filter), stats: s.appMemories.stats() };
      });

      /** Adds a new app memory. */
      app.post<{ Body: { category?: string; text?: string } }>("/api/app-memories", async (req, reply) => {
        const text = String(req.body?.text ?? "").trim();
        if (!text) return reply.code(400).send({ error: "Text is required" });
        const category = String(req.body?.category ?? "General").trim() || "General";
        const id = s.appMemories.add(category, text);
        return { id, stats: s.appMemories.stats() };
      });

      /** Updates an app memory's text and/or category. */
      app.put<{ Params: { id: string }; Body: { category?: string; text?: string } }>("/api/app-memories/:id", async (req, reply) => {
        const id = Number(req.params.id);
        const ok = s.appMemories.update(id, {
          ...(typeof req.body?.category === "string" ? { category: req.body.category } : {}),
          ...(typeof req.body?.text === "string" ? { text: req.body.text } : {}),
        });
        if (!ok) return reply.code(404).send({ error: "Not found" });
        return { stats: s.appMemories.stats() };
      });

      /** Toggles pinned state. */
      app.put<{ Params: { id: string }; Body: { pinned: boolean } }>("/api/app-memories/:id/pin", async (req, reply) => {
        const id = Number(req.params.id);
        if (!s.appMemories.setPinned(id, !!req.body?.pinned)) return reply.code(404).send({ error: "Not found" });
        return { stats: s.appMemories.stats() };
      });

      /** Toggles excluded state. */
      app.put<{ Params: { id: string }; Body: { excluded: boolean } }>("/api/app-memories/:id/exclude", async (req, reply) => {
        const id = Number(req.params.id);
        if (!s.appMemories.setExcluded(id, !!req.body?.excluded)) return reply.code(404).send({ error: "Not found" });
        return { stats: s.appMemories.stats() };
      });

      /** Sets or clears per-chat pause. */
      app.put<{ Params: { id: string }; Body: { chatId?: string | null } }>("/api/app-memories/:id/pause", async (req, reply) => {
        const id = Number(req.params.id);
        const chatId = req.body?.chatId ?? null;
        if (!s.appMemories.setPausedForChat(id, typeof chatId === "string" ? chatId : null)) return reply.code(404).send({ error: "Not found" });
        return { stats: s.appMemories.stats() };
      });

      /** Deletes an app memory. */
      app.delete<{ Params: { id: string } }>("/api/app-memories/:id", async (req, reply) => {
        const id = Number(req.params.id);
        if (!s.appMemories.remove(id)) return reply.code(404).send({ error: "Not found" });
        return { stats: s.appMemories.stats() };
      });
    }
