/**
 * The routes of Gemini's screen designs (design-proposals.ts; docs/GEMINI_MCP.md, "Designs"): the list for the research
 * library's "עיצובים מ-Gemini" view, each design's pictures and sanitized page, Accept / Reject / Needs changes, mark
 * published (one card, or every accepted one after a design-doc publish, with the doc and version id), render again, and
 * the design prompt for Research › Design prompt. Ids are checked by the store; nothing here takes a path.
 */
import type { FastifyInstance } from "fastify";
import { designPrompt } from "@kesher/shared";
import type { DesignProposals, ProposalState } from "../design-proposals.js";
import { canvasIndexItem, listRev, summaryProposal } from "../design-proposals-light.js";
import { etagMatches, pageOf } from "../inbox-light.js";

type Id = { Params: { id: string } };

/**
 * @param app - Fastify instance.
 * @param store - The design proposals.
 * @param ask - Asks kesherd for the saved texts of a folder (none: never).
 */
export async function designProposalRoutes(app: FastifyInstance, store: DesignProposals, ask?: (dir: string) => Promise<string | undefined>): Promise<void> {
  const fail = (reply: { code(n: number): { send(b: unknown): unknown } }, e: unknown) => {
    // "approved-exists" carries the approved ids, so the card can offer "replace" / "keep both".
    const x = e as { statusCode?: number; code?: unknown; approved?: unknown };
    return reply.code(x.statusCode ?? 500).send({ error: (e as Error).message, ...(x.code === "approved-exists" ? { code: x.code, approved: x.approved } : {}) });
  };

  /**
   * The list. `?fields=summary` cuts the long texts (design-proposals-light.ts) and `?limit=&offset=` takes one page
   * (with `total`); the answer carries a `rev` and an ETag, so an unchanged poll is a 304 and a client redraws only
   * when `rev` changed. `?fields=canvas` is the Designs canvas's small index (id, title, screen, state, the pictures'
   * version, how many renders are before a waiting one; design-proposals-light.ts `canvasIndexItem`). Without the query the answer is as before.
   */
  app.get<{ Querystring: { fields?: string; limit?: string; offset?: string } }>("/api/design-proposals", async (req, reply) => {
    const fields = req.query.fields === "canvas" ? "c" : req.query.fields === "summary" ? "s" : "f";
    const summary = fields !== "f";
    // A new BASE_VERSION (Claude published the design doc) turns the accepted designs published before the list is read.
    await Promise.resolve(store.syncPublished?.()).catch(() => []);
    // kesherd reads the files before the first list when it is on (docs/KESHERD.md, "The record lists").
    if (ask) await store.prime(ask);
    const all = await store.list();
    const page = pageOf(all, req.query.offset, req.query.limit);
    const items = fields === "c" ? page.items.map((p) => canvasIndexItem(p, store.queueAhead(p.id), store.heldByGame(p.id))) : summary ? page.items.map(summaryProposal) : page.items;
    const tail = page.paged ? { total: page.total, offset: Math.max(0, Math.floor(Number(req.query.offset)) || 0) } : {};
    if (!summary && !page.paged) return { items, candidates: store.candidatesDir };
    const rev = listRev(JSON.stringify(items));
    const etag = `W/"d${fields}${rev}"`;
    reply.header("etag", etag).header("cache-control", "no-cache");
    if (etagMatches(req.headers["if-none-match"], etag)) return reply.code(304).send();
    return { items, candidates: store.candidatesDir, rev, ...tail };
  });

  // The page as JSON (never served as a page on this origin): the interface shows it only in a sandboxed frame.
  app.get<Id>("/api/design-proposals/:id/page", async (req, reply) => {
    try {
      const html = await store.page(req.params.id);
      if (html === undefined) return reply.code(404).send({ error: "not found" });
      return reply.header("cache-control", "no-store").send({ html });
    } catch (e) {
      return fail(reply, e);
    }
  });

  // A picture. `?size=thumb` is the canvas's small WebP (the PNG when this PC has no `sharp`). With `?v=` (the
  // pictures' version from the canvas index) the URL changes on every render, so the browser keeps it for a year.
  app.get<{ Params: { id: string; vp: string }; Querystring: { size?: string; v?: string } }>("/api/design-proposals/:id/shot/:vp", async (req, reply) => {
    if (req.params.vp !== "desktop" && req.params.vp !== "phone") return reply.code(404).send({ error: "not found" });
    try {
      const cache = req.query.v ? "private, max-age=31536000, immutable" : "private, max-age=3600";
      if (req.query.size === "thumb") {
        const webp = await store.thumb(req.params.id, req.params.vp);
        if (webp) return reply.type("image/webp").header("cache-control", cache).send(webp);
      }
      const png = await store.shot(req.params.id, req.params.vp);
      if (!png) return reply.code(404).send({ error: "not found" });
      return reply.type("image/png").header("cache-control", cache).send(png);
    } catch (e) {
      return fail(reply, e);
    }
  });

  // Accepting a design whose screen and task already have an approved one answers 409 "approved-exists" until the
  // caller picks `approved: "replace"` (the old one is superseded) or `"keep"` (both stay approved).
  app.post<Id & { Body: { state?: unknown; note?: unknown; task?: unknown; approved?: unknown } | null }>("/api/design-proposals/:id/decide", async (req, reply) => {
    try {
      const b = req.body ?? {};
      const approved = b.approved === "replace" || b.approved === "keep" ? b.approved : undefined;
      return await store.decide(req.params.id, String(b.state ?? "") as ProposalState, { note: typeof b.note === "string" ? b.note : "", task: b.task === true, ...(approved ? { approved } : {}) });
    } catch (e) {
      return fail(reply, e);
    }
  });

  // Marks one accepted design published ("סמן כפורסם" on its card). Idempotent: a repeat returns it unchanged.
  app.post<Id & { Body: { doc?: unknown; version?: unknown } | null }>("/api/design-proposals/:id/published", async (req, reply) => {
    try {
      const b = req.body ?? {};
      return await store.markPublished(req.params.id, { doc: typeof b.doc === "string" ? b.doc : undefined, version: typeof b.version === "string" ? b.version : undefined });
    } catch (e) {
      return fail(reply, e);
    }
  });

  // The publish flow, after a design-doc publish is live: every accepted design (or only `ids`) is marked published with
  // the doc and the version id the publish made. Idempotent: ones already published are skipped.
  app.post<{ Body: { doc?: unknown; version?: unknown; ids?: unknown } | null }>("/api/design-proposals/published", async (req, reply) => {
    const b = req.body ?? {};
    const version = typeof b.version === "string" ? b.version.trim() : "";
    if (!version) return reply.code(400).send({ error: "version is the design doc's version id the publish made." });
    const ids = Array.isArray(b.ids) ? b.ids.filter((x): x is string => typeof x === "string").slice(0, 500) : undefined;
    try {
      return { marked: await store.publishAccepted({ doc: typeof b.doc === "string" ? b.doc : undefined, version }, ids) };
    } catch (e) {
      return fail(reply, e);
    }
  });

  // "סמן הכול כפורסם / Mark all published" in the Designs tab (PC, phone through remote, and the chat surface): every
  // accepted design now, no version needed. Idempotent.
  app.post<{ Body: { doc?: unknown; version?: unknown } | null }>("/api/design-proposals/published/all", async (req, reply) => {
    const b = req.body ?? {};
    try {
      return { marked: await store.markAllPublished({ doc: typeof b.doc === "string" ? b.doc : undefined, version: typeof b.version === "string" ? b.version : undefined }) };
    } catch (e) {
      return fail(reply, e);
    }
  });

  // Publish to folder (design-publish.ts): the folder setting, one approved design, every approved one, and the boards the
  // Gemini intake saved. The phone and the chat card call these same routes.
  app.get("/api/design-proposals/publish-folder", async () => ({ ...(await store.publishStatus()), incoming: await store.incoming() }));

  app.put<{ Body: { dir?: unknown } | null }>("/api/design-proposals/publish-folder", async (req, reply) => {
    try {
      return await store.setPublishDir(req.body?.dir);
    } catch (e) {
      return fail(reply, e);
    }
  });

  // "Also upload each batch to my Google Drive" (the app's own Google sign-in, drive.file).
  app.put<{ Body: { on?: unknown } | null }>("/api/design-proposals/publish-folder/drive", async (req, reply) => {
    try {
      return await store.setDriveUpload(req.body?.on);
    } catch (e) {
      return fail(reply, e);
    }
  });

  // Finish the last batch's Drive copy: only the files not in Drive yet go up (never twice); the same sign-in and scope.
  app.post("/api/design-proposals/publish-folder/drive/retry", async (_req, reply) => {
    try {
      return await store.retryDrive();
    } catch (e) {
      return fail(reply, e);
    }
  });

  // "Publish all to folder": one batch (folder per design, index.json, batch id); also the older "all" path.
  app.post("/api/design-proposals/publish-folder/all", async (_req, reply) => {
    try {
      return await store.publishBatch();
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.post<Id>("/api/design-proposals/:id/publish-folder", async (req, reply) => {
    try {
      return await store.publishToFolder(req.params.id);
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.post<{ Body: { file?: unknown } | null }>("/api/design-proposals/publish-folder/incoming", async (req, reply) => {
    try {
      return await store.publishIncoming(typeof req.body?.file === "string" ? req.body.file : "");
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.post<Id>("/api/design-proposals/:id/render", async (req, reply) => {
    try {
      if (!(await store.read(req.params.id))) return reply.code(404).send({ error: "not found" });
      // "Render again" also brings back the others that waited for a browser (after this one; one at a time).
      void store.render(req.params.id).then(() => store.resumeRenders());
      return reply.code(202).send({ started: true, ahead: store.queueAhead(req.params.id) ?? 0 });
    } catch (e) {
      return fail(reply, e);
    }
  });

  // Research › Design prompt: the prompt to paste into Gemini (KesherAI's design rules, two variants, kesher_submit_design).
  app.post<{ Body: { screen?: unknown; kind?: unknown; goal?: unknown; current?: unknown } | null }>("/api/design-proposals/prompt", async (req, reply) => {
    const b = req.body ?? {};
    const screen = typeof b.screen === "string" ? b.screen.trim() : "";
    if (!screen) return reply.code(400).send({ error: "Name the screen or feature." });
    const kind = b.kind === "change" ? "change" : "new";
    return { prompt: designPrompt({ screen, kind, ...(typeof b.goal === "string" && b.goal.trim() ? { goal: b.goal } : {}), ...(kind === "change" && typeof b.current === "string" && b.current.trim() ? { current: b.current } : {}) }) };
  });
}
