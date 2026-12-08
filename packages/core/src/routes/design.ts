import type { FastifyInstance } from "fastify";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { paneTabs } from "../design-cdp.js";
import { BOARD_NAME, findDesignSources, readDesignOut, renderDesign, setBoardNote } from "../design-render.js";
import type { KesherServices } from "../services.js";

type Name = { Params: { name: string } };

/**
 * The Design page (#/design): the design-doc boards KesherAI renders itself (design-render.ts), "Render again", and
 * Roee's note per board. Works from the phone too: the pictures come through this server. One render at a time.
 */
export async function designRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  // A source folder with scenarios, else the scenarios shipped in the app (boards then live in the data folder).
  const sources = () => findDesignSources([s.config.taskInbox?.repo], { resourcesPath: (process as { resourcesPath?: string }).resourcesPath, dataDir: s.paths.root });
  const out = () => sources()?.out;
  let running: { since: string; step: string } | undefined;
  let lastError = "";
  // The app's own Chromium (the browser pane) when there is one; else Playwright from a source folder.
  const tabsOf = () => {
    const tabs = paneTabs(s.browser);
    return tabs ? { tabs } : {};
  };

  app.get("/api/design", async () => {
    const o = out();
    if (!o) return { available: false, boards: [], baseVersion: "", running: null, error: "" };
    return { available: true, ...(await readDesignOut(o)), running: running ?? null, error: lastError };
  });

  app.post<{ Body: { boards?: string[] } | null }>("/api/design/render", async (req, reply) => {
    const r = sources();
    if (!r) return reply.code(404).send({ error: "No design scenarios: no KesherAI source folder has tools/design/scenarios and this install has none built in (Settings > Task inbox > folder)." });
    if (running) return reply.code(409).send({ error: "A render is already running." });
    // Only when the user presses Render (never by itself), and never while a game runs (the render uses the GPU).
    if (s.gameSignal?.active()) return reply.code(409).send({ error: "A game is running: the render waits until it is closed." });
    const only = Array.isArray(req.body?.boards) ? req.body.boards.filter((b) => typeof b === "string" && /^[A-Za-z][A-Za-z0-9-]{0,70}(\.dc\.html)?$/.test(b)).slice(0, 100) : undefined;
    running = { since: new Date().toISOString(), step: "" };
    lastError = "";
    void renderDesign({ ...(r.repo ? { repo: r.repo } : {}), scenarios: r.scenarios, out: r.out, ...(only?.length ? { only } : {}), ...tabsOf(), log: (step) => { if (running) running.step = step; } })
      .catch((e: unknown) => { lastError = (e as Error).message; })
      .finally(() => { running = undefined; });
    return reply.code(202).send({ started: true });
  });

  app.get<Name>("/api/design/shot/:name", async (req, reply) => {
    const o = out();
    if (!o || !BOARD_NAME.test(req.params.name)) return reply.code(404).send({ error: "not found" });
    const base = join(o, "shots", req.params.name.replace(/\.dc\.html$/, ""));
    // WebP (smaller) when the render made one and the client takes it; the PNG is always there.
    const webp = /image\/webp/.test(String(req.headers.accept ?? "")) ? await readFile(`${base}.webp`).catch(() => undefined) : undefined;
    if (webp) return reply.type("image/webp").header("vary", "accept").header("cache-control", "private, max-age=86400").send(webp);
    const png = await readFile(`${base}.png`).catch(() => undefined);
    if (!png) return reply.code(404).send({ error: "not found" });
    // The page asks with ?v=<hash>, so a picture may be kept until it changes.
    return reply.type("image/png").header("cache-control", "private, max-age=86400").send(png);
  });

  app.put<Name & { Body: { note?: string } }>("/api/design/note/:name", async (req, reply) => {
    const o = out();
    if (!o || !BOARD_NAME.test(req.params.name)) return reply.code(404).send({ error: "not found" });
    await setBoardNote(o, req.params.name, String(req.body?.note ?? ""));
    return { ok: true };
  });
}
