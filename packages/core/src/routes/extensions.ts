import type { FastifyInstance, FastifyRequest } from "fastify";
import type { KesherServices } from "../services.js";
import { isLocalRequest } from "../auth.js";
import { McpbError } from "../mcpb.js";
import { PluginError } from "../claude-plugin-store.js";
import { importFromClaude, scanClaude } from "../claude-import.js";
import { importSettingsHooks, scanSettingsHooks } from "../claude-settings-hooks.js";
import { compatInputFrom, compatReport } from "../connector-compat-tool.js";
import { join } from "node:path";
import { buildExtensionSnapshot } from "@kesher/shared";

/**
 * Claude Desktop extensions (`.mcpb`), Claude Code plugins with their marketplaces, and "Import from Claude". Everyone
 * with access (the owner's phone too) may look; installing, changing and importing start or enable programs on this
 * computer, so only this computer may do them (as the MCP server list does).
 *
 * @param app - Fastify instance.
 * @param s - Services.
 */
export async function extensionRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  const localOnly = "Install and change extensions and plugins from the computer that runs KesherAI.";
  const refuse = (req: FastifyRequest) => !isLocalRequest(req);
  /** Runs an action, turning the stores' own errors into a 400 with their message. */
  const guarded = async <T>(reply: { code(n: number): { send(b: unknown): unknown } }, run: () => Promise<T>): Promise<T | unknown> => {
    try {
      return await run();
    } catch (e) {
      if (e instanceof McpbError || e instanceof PluginError) return reply.code(400).send({ error: e.message });
      throw e;
    }
  };

  // --- Claude Desktop extensions (.mcpb / .dxt) ---
  app.get("/api/extensions", async () => ({ extensions: await s.extensions.list() }));
  /**
   * Extension sync (r-20261130-97, shared extension-sync.ts): the installed extensions' and plugins' manifests and the
   * slash commands (saved prompts and enabled plugins' commands), without folders, start commands, setting values or
   * credentials, for the phone to keep. Readable like the lists above.
   */
  app.get("/api/extensions/sync", async () => {
    await s.claudePlugins.load();
    const commands = [...(await s.prompts.list()), ...s.claudePlugins.commands().map((c) => ({ command: c.command, title: c.title, text: c.text, plugin: c.command.split(":")[0]!, ...(c.hint ? { hint: c.hint } : {}) }))];
    return buildExtensionSnapshot({ extensions: await s.extensions.list(), plugins: await s.claudePlugins.list(), commands }, Date.now());
  });

  // The file itself is the body (the page sends the picked or dropped file as it is).
  app.addContentTypeParser("application/x-mcpb", { parseAs: "buffer", bodyLimit: 200 * 1024 * 1024 }, (_req, body, done) => done(null, body));
  app.post<{ Body: Buffer }>("/api/extensions/install", async (req, reply) => {
    if (refuse(req)) return reply.code(403).send({ error: localOnly });
    if (!Buffer.isBuffer(req.body)) return reply.code(400).send({ error: "Send the .mcpb file." });
    // A detached Minisign signature: the `.minisig` file in base64 (it has line breaks) and the publisher's `RW…` key.
    const sig = req.headers["x-mcpb-minisig"];
    const key = req.headers["x-mcpb-minisign-key"];
    if ((typeof sig === "string") !== (typeof key === "string")) return reply.code(400).send({ error: "Send both the Minisign signature and its public key." });
    const minisign = typeof sig === "string" && typeof key === "string" ? { signature: Buffer.from(sig, "base64").toString("utf8"), publicKey: key } : undefined;
    return guarded(reply, async () => ({ extension: await s.extensions.install(new Uint8Array(req.body), minisign) }));
  });

  app.put<{ Params: { id: string }; Body: { values?: Record<string, unknown> } }>("/api/extensions/:id/config", async (req, reply) => {
    if (refuse(req)) return reply.code(403).send({ error: localOnly });
    return guarded(reply, async () => {
      const r = await s.extensions.configure(req.params.id, req.body?.values ?? {});
      if (r.info.ready && r.info.approved) void s.mcp.connect(req.params.id).catch(() => undefined);
      return { extension: r.info, errors: r.errors };
    });
  });

  // Approval before the first run: the card shows what starts on this computer and sends back the hash it showed.
  app.post<{ Params: { id: string }; Body: { approve?: boolean; hash?: string } }>("/api/extensions/:id/approve", async (req, reply) => {
    if (refuse(req)) return reply.code(403).send({ error: localOnly });
    const hash = req.body?.approve === false ? undefined : req.body?.hash;
    if (req.body?.approve !== false && (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash))) return reply.code(400).send({ error: "Send the hash the card showed." });
    return guarded(reply, async () => {
      const info = await s.extensions.approve(req.params.id, hash);
      if (info.ready && info.approved) void s.mcp.connect(req.params.id).catch(() => undefined);
      return { extension: info };
    });
  });

  // Whether one extension's sandboxed server may use the network (new installs start closed). Applies at the next start.
  app.post<{ Params: { id: string }; Body: { network?: boolean } }>("/api/extensions/:id/network", async (req, reply) => {
    if (refuse(req)) return reply.code(403).send({ error: localOnly });
    if (typeof req.body?.network !== "boolean") return reply.code(400).send({ error: "network: true or false." });
    return guarded(reply, async () => ({ extension: await s.extensions.setNetwork(req.params.id, req.body.network!) }));
  });

  app.delete<{ Params: { id: string } }>("/api/extensions/:id", async (req, reply) => {
    if (refuse(req)) return reply.code(403).send({ error: localOnly });
    return guarded(reply, async () => {
      await s.extensions.uninstall(req.params.id);
      return { ok: true };
    });
  });

  // --- Claude Code plugins ---
  // Does each connector, extension and plugin work here, partly or not, and why (read-only; the phone may look).
  app.get("/api/connector-compat", async () => compatReport({ input: compatInputFrom({ plugins: s.claudePlugins, extensions: s.extensions, mcp: s.mcp }) }));
  app.get("/api/claude-plugins", async () => ({ plugins: await s.claudePlugins.list(), marketplaces: await s.claudePlugins.marketplaces() }));

  app.post<{ Body: { folder?: string; git?: string; ref?: string } }>("/api/claude-plugins/install", async (req, reply) => {
    if (refuse(req)) return reply.code(403).send({ error: localOnly });
    const b = req.body ?? {};
    return guarded(reply, async () => {
      if (typeof b.git === "string" && b.git.trim()) return { plugin: await s.claudePlugins.installGit(b.git, b.ref ? { ref: String(b.ref).slice(0, 100) } : {}) };
      if (typeof b.folder === "string" && b.folder.trim()) return { plugin: await s.claudePlugins.installFolder(b.folder.trim()) };
      throw new PluginError("Give a folder on this computer, or a git address.");
    });
  });

  // The OS sandbox for plugin programs: the setting and what this computer can do. Any device may look; only this computer changes it.
  app.get("/api/claude-plugins/sandbox", async () => ({ on: s.config.claudePlugins.sandbox !== false, status: await s.pluginSandbox?.status() }));
  app.put<{ Body: { on?: boolean } }>("/api/claude-plugins/sandbox", async (req, reply) => {
    if (refuse(req)) return reply.code(403).send({ error: localOnly });
    if (typeof req.body?.on !== "boolean") return reply.code(400).send({ error: "on: true or false." });
    s.config.claudePlugins.sandbox = req.body.on;
    await s.saveConfig();
    return { on: req.body.on, status: await s.pluginSandbox?.status() };
  });

  // Automatic updates of marketplace plugins: the setting and the last pass. Any device may look; only this computer changes it or runs a pass.
  const autoState = () => ({ on: s.config.claudePlugins.autoUpdate, hours: s.config.claudePlugins.autoUpdateHours, last: s.pluginUpdater?.lastResult() ?? null });
  app.get("/api/claude-plugins/auto-update", async () => autoState());
  app.put<{ Body: { on?: boolean; hours?: number } }>("/api/claude-plugins/auto-update", async (req, reply) => {
    if (refuse(req)) return reply.code(403).send({ error: localOnly });
    const { on, hours } = req.body ?? {};
    if (on !== undefined && typeof on !== "boolean") return reply.code(400).send({ error: "on: true or false." });
    if (hours !== undefined && (typeof hours !== "number" || !Number.isInteger(hours) || hours < 1 || hours > 720)) return reply.code(400).send({ error: "hours: a whole number from 1 to 720." });
    if (on !== undefined) s.config.claudePlugins.autoUpdate = on;
    if (hours !== undefined) s.config.claudePlugins.autoUpdateHours = hours;
    await s.saveConfig();
    return autoState();
  });
  app.post("/api/claude-plugins/auto-update/run", async (req, reply) => {
    if (refuse(req)) return reply.code(403).send({ error: localOnly });
    const r = await s.pluginUpdater?.runNow();
    return { ...autoState(), ran: !!r };
  });

  // Whether one plugin's programs may use the network (off until the user allows it).
  app.post<{ Params: { name: string }; Body: { network?: boolean } }>("/api/claude-plugins/:name/network", async (req, reply) => {
    if (refuse(req)) return reply.code(403).send({ error: localOnly });
    if (typeof req.body?.network !== "boolean") return reply.code(400).send({ error: "network: true or false." });
    return guarded(reply, async () => {
      await s.claudePlugins.setNetwork(req.params.name, req.body.network!);
      return { ok: true };
    });
  });

  app.post<{ Params: { name: string }; Body: { enabled?: boolean } }>("/api/claude-plugins/:name/enable", async (req, reply) => {
    if (refuse(req)) return reply.code(403).send({ error: localOnly });
    return guarded(reply, async () => {
      await s.claudePlugins.setEnabled(req.params.name, req.body?.enabled !== false);
      return { ok: true };
    });
  });

  // Hooks run only after this: the page shows the exact commands, and sends back the hash of what was shown.
  // One approval card for what a plugin runs on this computer: its hooks (`hash`) and its MCP servers (`mcpHash`).
  app.post<{ Params: { name: string }; Body: { approve?: boolean; hash?: string; mcpHash?: string } }>("/api/claude-plugins/:name/hooks", async (req, reply) => {
    if (refuse(req)) return reply.code(403).send({ error: localOnly });
    return guarded(reply, async () => {
      if (req.body?.approve === false) {
        await s.claudePlugins.revokeHooks(req.params.name);
        await s.claudePlugins.revokeMcp(req.params.name);
        return { ok: true };
      }
      if (typeof req.body?.hash === "string") await s.claudePlugins.approveHooks(req.params.name, req.body.hash);
      if (typeof req.body?.mcpHash === "string") await s.claudePlugins.approveMcp(req.params.name, req.body.mcpHash);
      return { ok: true };
    });
  });

  app.put<{ Params: { name: string }; Body: { values?: Record<string, unknown> } }>("/api/claude-plugins/:name/config", async (req, reply) => {
    if (refuse(req)) return reply.code(403).send({ error: localOnly });
    return guarded(reply, async () => s.claudePlugins.configure(req.params.name, req.body?.values ?? {}));
  });

  app.post<{ Params: { name: string }; Body: { pinned?: boolean } }>("/api/claude-plugins/:name/pin", async (req, reply) => {
    if (refuse(req)) return reply.code(403).send({ error: localOnly });
    return guarded(reply, async () => {
      await s.claudePlugins.setPinned(req.params.name, req.body?.pinned !== false);
      return { ok: true };
    });
  });

  // Which version the person skipped. Not local-only (unlike pin/update): it installs nothing, so the phone may set it too.
  app.post<{ Params: { name: string }; Body: { version?: string | null } }>("/api/claude-plugins/:name/skip", async (req, reply) => {
    const v = req.body?.version;
    if (v !== null && (typeof v !== "string" || v.length === 0 || v.length > 100)) return reply.code(400).send({ error: "version must be a text or null." });
    return guarded(reply, async () => {
      await s.claudePlugins.setSkipped(req.params.name, v);
      return { ok: true };
    });
  });

  app.post<{ Params: { name: string } }>("/api/claude-plugins/:name/update", async (req, reply) => {
    if (refuse(req)) return reply.code(403).send({ error: localOnly });
    return guarded(reply, async () => ({ plugin: (await s.claudePlugins.update(req.params.name)) ?? null }));
  });

  app.delete<{ Params: { name: string } }>("/api/claude-plugins/:name", async (req, reply) => {
    if (refuse(req)) return reply.code(403).send({ error: localOnly });
    return guarded(reply, async () => {
      await s.claudePlugins.uninstall(req.params.name);
      return { ok: true };
    });
  });

  // --- Marketplaces ---
  app.post<{ Body: { source?: string } }>("/api/claude-plugins/marketplaces", async (req, reply) => {
    if (refuse(req)) return reply.code(403).send({ error: localOnly });
    return guarded(reply, async () => ({ marketplace: await s.claudePlugins.addMarketplace(String(req.body?.source ?? "")) }));
  });
  app.post<{ Params: { name: string } }>("/api/claude-plugins/marketplaces/:name/refresh", async (req, reply) => {
    if (refuse(req)) return reply.code(403).send({ error: localOnly });
    return guarded(reply, async () => ({ marketplace: await s.claudePlugins.refreshMarketplace(req.params.name) }));
  });
  app.delete<{ Params: { name: string } }>("/api/claude-plugins/marketplaces/:name", async (req, reply) => {
    if (refuse(req)) return reply.code(403).send({ error: localOnly });
    await s.claudePlugins.removeMarketplace(req.params.name);
    return { ok: true };
  });
  app.post<{ Params: { name: string }; Body: { plugin?: string } }>("/api/claude-plugins/marketplaces/:name/install", async (req, reply) => {
    if (refuse(req)) return reply.code(403).send({ error: localOnly });
    return guarded(reply, async () => ({ plugin: await s.claudePlugins.installFromMarketplace(req.params.name, String(req.body?.plugin ?? "")) }));
  });

  // --- Import from Claude ---
  const importDeps = () => ({ extensions: s.extensions, plugins: s.claudePlugins, mcp: s.mcp, prompts: s.prompts, personas: s.personas, skillsDir: s.paths.skills });
  app.get("/api/claude-import", async () => ({ items: await scanClaude(importDeps()) }));
  app.post<{ Body: { ids?: string[] } }>("/api/claude-import", async (req, reply) => {
    if (refuse(req)) return reply.code(403).send({ error: localOnly });
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter((x): x is string => typeof x === "string") : [];
    return { results: await importFromClaude(importDeps(), ids) };
  });

  // The hooks in Claude Code's settings file: read only when the user presses the button on the import page (this computer only), saved only after they confirm the list.
  const hooksDeps = () => ({ plugins: s.claudePlugins, workDir: join(s.paths.root, "tmp-import") });
  app.get("/api/claude-import/hooks", async (req, reply) => {
    if (refuse(req)) return reply.code(403).send({ error: localOnly });
    return { hooks: await scanSettingsHooks(hooksDeps()) };
  });
  app.post<{ Body: { ids?: string[] } }>("/api/claude-import/hooks", async (req, reply) => {
    if (refuse(req)) return reply.code(403).send({ error: localOnly });
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter((x): x is string => typeof x === "string") : [];
    return { results: await importSettingsHooks(hooksDeps(), ids) };
  });
}
