import type { FastifyInstance } from "fastify";
import type { KesherServices } from "../services.js";
import { isLocalRequest, pairedDeviceOf } from "../auth.js";
import { MCP_PRESETS, type McpServerConfig } from "../mcp.js";
import { findMcpServers, importMcpServer, type FoundMcpServer } from "../mcp-import.js";
import { remoteBrowserOwner } from "./remote-browser.js";

/**
 * MCP servers: list, add (by hand, from the catalog, or by pasting a Claude
 * Desktop config), sign in, reconnect, remove. Adding or changing a server
 * starts programs on this computer, so only this computer may do it.
 *
 * @param app - Fastify instance.
 * @param s - Services.
 */
export async function mcpRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  const localOnly = "Change MCP servers from the computer that runs KesherAI.";

  app.get("/api/mcp", async () => {
    await s.mcp.load();
    return { servers: s.mcp.list(), presets: MCP_PRESETS };
  });

  // An online connector (an address; no program starts on this computer) may also be added by the owner's paired phone:
  // the request goes to this PC, which signs in later in its own browser. A program server stays this computer's own.
  app.put<{ Body: McpServerConfig }>("/api/mcp/servers", async (req, reply) => {
    const onlineFromPhone = !!pairedDeviceOf(req) && req.body?.transport === "http" && !req.body?.command && !req.body?.managed;
    if (!isLocalRequest(req) && !onlineFromPhone) return reply.code(403).send({ error: localOnly });
    if (!isLocalRequest(req) && req.body?.id && s.mcp.list().some((m) => m.id === req.body.id)) return reply.code(403).send({ error: localOnly });
    try {
      return await s.mcp.upsert(req.body);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.post<{ Body: { json: string } }>("/api/mcp/import", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: localOnly });
    try {
      return { added: await s.mcp.importConfig(req.body?.json ?? "") };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  // MCP servers other apps already set up (Claude Desktop, Cursor, VS Code, Windsurf, Gemini CLI, Jan): listed with their
  // command (never the values of their keys), and added turned off. Their config files are only read.
  app.get("/api/mcp/found", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: localOnly });
    await s.mcp.load();
    const mine = s.mcp.list();
    const same = (f: FoundMcpServer) => mine.some((m) => (f.url ? m.url === f.url : m.command === f.command && JSON.stringify(m.args ?? []) === JSON.stringify(f.args ?? [])));
    return { found: (await findMcpServers()).map((f) => ({ ...f, file: undefined, have: same(f) })) };
  });

  app.post<{ Body: { items?: Array<{ app?: string; name?: string; withSecrets?: boolean }> } }>("/api/mcp/found/import", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: localOnly });
    await s.mcp.load();
    const items = Array.isArray(req.body?.items) ? req.body.items.slice(0, 50) : [];
    const added: string[] = [];
    for (const it of items) {
      const taken = new Set(s.mcp.list().map((m) => m.id));
      const config = await importMcpServer(String(it.app ?? ""), String(it.name ?? ""), it.withSecrets === true, taken);
      if (!config) continue;
      await s.mcp.upsert(config);
      added.push(config.name);
    }
    return { added };
  });

  app.delete<{ Params: { id: string } }>("/api/mcp/servers/:id", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: localOnly });
    await s.mcp.remove(req.params.id);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>("/api/mcp/servers/:id/reconnect", async (req, reply) => {
    try {
      await s.mcp.connect(req.params.id);
    } catch {
      /* the status says why */
    }
    return reply.send(s.mcp.statusOf(req.params.id));
  });

  // MCP Apps: a tool's own view (a `ui://` resource on that server), shown in the chat in a sandboxed frame.
  app.get<{ Params: { id: string }; Querystring: { uri?: string } }>("/api/mcp/servers/:id/ui", async (req, reply) => {
    const uri = String(req.query.uri ?? "");
    if (!/^ui:\/\/[^\s]{1,500}$/.test(uri)) return reply.code(400).send({ error: "Not a ui:// view." });
    try {
      const r = await s.mcp.readResource(req.params.id, uri);
      if (!r) return reply.code(404).send({ error: "The server has no such view." });
      if (r.text.length > 8 * 1024 * 1024) return reply.code(413).send({ error: "The view is larger than 8 MB." });
      const ui = (r.meta as { ui?: { csp?: Record<string, unknown>; prefersBorder?: boolean } } | undefined)?.ui;
      const list = (k: string) => (Array.isArray(ui?.csp?.[k]) ? (ui!.csp![k] as unknown[]).filter((d): d is string => typeof d === "string" && /^https:\/\/[\w.*:-]+$/.test(d)).slice(0, 20) : []);
      return { html: r.text, csp: { connect: list("connectDomains"), resource: list("resourceDomains") }, prefersBorder: ui?.prefersBorder !== false };
    } catch (e) {
      return reply.code(502).send({ error: (e as Error).message });
    }
  });
  // A call from a tool's own view: only that server's tools; one that changes things needs the person's yes in the
  // chat (the page asks and sends `confirmed`).
  app.post<{ Params: { id: string }; Body: { name?: string; arguments?: Record<string, unknown>; confirmed?: boolean } }>("/api/mcp/servers/:id/app-call", async (req, reply) => {
        const name = String(req.body?.name ?? "");
        const tool = s.mcp.toolOf(req.params.id, name);
        if (!tool) return reply.code(404).send({ error: "This app's server has no such tool." });
        const readOnly = !!tool.annotations?.readOnlyHint && !tool.annotations.destructiveHint;
        if (!readOnly && req.body?.confirmed !== true) return reply.code(409).send({ error: "needs-confirm", title: tool.annotations?.title ?? tool.name });
        try {
          return await s.mcp.call(req.params.id, name, (req.body?.arguments ?? {}) as Record<string, unknown>);
        } catch (e) {
          return reply.code(502).send({ error: (e as Error).message });
        }
      });

      /**
       * Streams an MCP tool call as Server-Sent Events so the phone companion can show live execution output.
       * Events: `start` (tool name), `delta` (text chunks), `result` (final content), `error` (failure), `end` (stream closed).
       * The phone opens this with `EventSource` or a fetch stream reader; the PC executes the tool and forwards progress.
       */
      app.get<{ Params: { id: string }; Querystring: { tool?: string; args?: string } }>("/api/mcp/servers/:id/call-stream", async (req, reply) => {
        const toolName = String(req.query.tool ?? "");
        const tool = s.mcp.toolOf(req.params.id, toolName);
        if (!tool) return reply.code(404).send({ error: "Unknown tool." });
        let args: Record<string, unknown> = {};
        try {
          args = req.query.args ? (JSON.parse(req.query.args) as Record<string, unknown>) : {};
        } catch {
          return reply.code(400).send({ error: "args must be JSON." });
        }
        reply.raw.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
          "access-control-allow-origin": "*",
        });
        const send = (event: string, data: unknown) => {
          reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        };
        send("start", { tool: toolName });
        const ac = new AbortController();
        req.raw.on("close", () => ac.abort());
        try {
          const result = await s.mcp.call(req.params.id, toolName, args, ac.signal);
          const text = Array.isArray(result?.content)
            ? result.content.map((c: { type?: string; text?: string }) => (c.type === "text" ? c.text ?? "" : "")).join("")
            : "";
          if (text) send("delta", { text });
          send("result", result ?? {});
        } catch (e) {
          send("error", { message: (e as Error).message });
        } finally {
          send("end", {});
          reply.raw.end();
        }
      });

  /**
   * Starts a connector's sign-in. The browser's answer comes to a one-shot listener on this computer (mcp-oauth.ts),
   * so the consent page must open in a browser on this computer:
   * - this computer asks: the consent page's address comes back, and the page opens it in the system browser;
   * - the owner's phone asks with `where: "pc-browser"`: the page opens in KesherAI's own browser on the PC, which the
   *   phone then drives (#/browser). The address never goes to the phone, and tokens never leave the PC.
   */
  app.post<{ Params: { id: string }; Body: { where?: string } }>("/api/mcp/servers/:id/sign-in", async (req, reply) => {
    const onPc = req.body?.where === "pc-browser";
    if (!isLocalRequest(req) && !(onPc && remoteBrowserOwner(req))) return reply.code(403).send({ error: "Sign in from the computer that runs KesherAI, or open the PC's browser from the phone." });
    try {
      const { url, done } = await s.mcp.startSignIn(req.params.id);
      void done.catch(() => undefined); // the connectors list shows the result
      if (!onPc) return { url };
      await openInPane(s, url);
      return { opened: "pc-browser" };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  app.post<{ Params: { id: string } }>("/api/mcp/servers/:id/sign-out", async (req) => {
    // `revoked`: the service cancelled the tokens; `forgotten`: it has no way to, so they were only forgotten here.
    return { ok: true, tokens: await s.mcp.signOut(req.params.id) };
  });

  /** Node.js and uv for program servers: installed by KesherAI into its own folder. */
  app.get("/api/runtimes", async () => s.runtimes.status());
  app.post<{ Params: { tool: string } }>("/api/runtimes/:tool/install", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: localOnly });
    const tool = req.params.tool;
    if (tool !== "node" && tool !== "uv") return reply.code(400).send({ error: "node or uv" });
    // Runs in the background (see the downloads circle); servers that failed reconnect when it is done.
    void s.runtimes.install(tool).then(() => s.mcp.retryFailed(), () => undefined);
    return reply.code(202).send({ ok: true });
  });
}

/**
 * Opens an address in a new tab of KesherAI's own browser pane on the PC (the one the phone can drive).
 *
 * @param s - Services.
 * @param url - The address.
 */
async function openInPane(s: KesherServices, url: string): Promise<void> {
  await s.browser.paneCall("pane-new");
  const { tabs } = await s.browser.paneCall<{ tabs: Array<{ id: number; active: boolean }> }>("pane-state");
  const tab = tabs.find((t) => t.active) ?? tabs[tabs.length - 1];
  if (!tab) throw new Error("KesherAI's browser is not open on the PC.");
  await s.browser.paneCall("pane-select", { id: tab.id });
  await s.browser.paneCall("pane-go", { url });
}
