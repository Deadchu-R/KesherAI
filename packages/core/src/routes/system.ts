import type { FastifyInstance } from "fastify";
import { deviceInfo } from "../handheld.js";
import { BUILT_IN_CATEGORIES, askAnswerVia, branding, cleanShortcuts, features, watchStatusMessage } from "@kesher/shared";
import { detectHardware, detectHardwareCached } from "@kesher/downloads";
import { basename, join, resolve, sep } from "node:path";
import { writeFile } from "node:fs/promises";
import { hostname, networkInterfaces } from "node:os";
import type { KesherServices } from "../services.js";
import { Tailscale } from "../tailscale.js";
import { isLocalRequest, pairedDeviceOf } from "../auth.js";
import { currentBusy } from "../busy.js";
import { heavyGate } from "../heavy-gate.js";
import { ALREADY_ANSWERED } from "../ask-note.js";
import { ignoreQuickBody } from "./quick-body.js";
import { askKesherdFor, kesherdOr, sendFromKesherd } from "../kesherd-port.js";
import { changeFromKesherd } from "../kesherd-settings.js";

/** Left by Terminate in the data folder: the next start loads no model and starts no ComfyUI (once). */
export const TERMINATED_FILE = "terminated";

/** Version of the core server API. */
export const CORE_VERSION = "0.4.0";

/** HTTPS through Tailscale, for remote access. */
const tailscale = new Tailscale();

/**
 * Health, app info, categories, hardware, skills, plugins and plugin tools.
 *
 * @param app - Fastify instance.
 * @param s - Services.
 */
export async function systemRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  /** Keyboard shortcuts (Settings → Keyboard): the user's changes and the in-app master switch. */
  app.get("/api/settings/keyboard", async (_req, reply) => kesherdOr(sendFromKesherd((u) => askKesherdFor(u, s), "/api/settings/keyboard", reply), reply, () => ({ shortcuts: s.config.keyboardShortcuts ?? {}, off: s.config.keyboardOff ?? false })));
  app.put<{ Body: { shortcuts?: unknown; off?: unknown } }>("/api/settings/keyboard", async (req) => {
    if (req.body?.shortcuts !== undefined) s.config.keyboardShortcuts = cleanShortcuts(req.body.shortcuts);
    if (typeof req.body?.off === "boolean") s.config.keyboardOff = req.body.off;
    await s.saveConfig();
    return { shortcuts: s.config.keyboardShortcuts, off: s.config.keyboardOff };
  });

  app.get("/api/health", async () => ({
    ok: true,
    // A long job (reading an Unreal level) can make the server slow: the app says so instead of "not answering".
    ...(currentBusy() ? { busy: currentBusy()!.en, busyHe: currentBusy()!.he } : {}),
    // Heavy jobs: what runs and what waits ("waiting for <job>"), and whether new ones are refused for low memory.
    heavy: heavyGate.status(),
    version: CORE_VERSION,
    build: await s.updater.version(),
    productName: branding.productName,
    features,
    remote: { enabled: s.config.remote.enabled },
  }));

  /**
   * Restarts KesherAI on this computer (also from the phone), installing a
   * downloaded update first. The interface then waits for it and reconnects.
   */
  /**
   * The buttons of an ask notification on the phone or a watch (ask-note.ts; no token: the one-time code is the key):
   * Approve / Deny an approval card, Run / Not now an inbox ask (through the inbox's answerRun, as the hub's button),
   * and an ask_user option. Each code works once, only on its own route, for 15 minutes; a second tap, or a tap after
   * the ask was answered elsewhere, gets 410 "כבר נענה / Already answered".
   */
  await app.register(async (scope) => {
    // The phone posts these with no body but a form content type (quick-body.ts): accepted, the body ignored.
    ignoreQuickBody(scope);
    for (const route of ["quick-approve", "quick-run", "quick-cancel", "quick-answer", "quick-stop"] as const) {
      scope.post<{ Params: { code: string }; Querystring: { d?: string; via?: string } }>(`/api/${route}/:code`, async (req, reply) => {
        const d = req.query.d;
        if (route === "quick-approve" && d !== "allow" && d !== "deny") return reply.code(400).send({ error: "d must be allow or deny" });
        // For the answers log: the watch and ntfy name themselves (`?via=`); a paired key is the phone app.
        const device = pairedDeviceOf(req);
        const from = { via: askAnswerVia(req.query.via, !!device), ...(device ? { device } : {}) };
        const r = await s.notifier.quickAsk(route, req.params.code, d, from);
        if (r === "answered") return reply.code(410).send({ error: ALREADY_ANSWERED, answered: true });
        if (r === "gone") return reply.code(410).send({ error: "This button no longer works: the request was answered or is too old." });
        // The approval broker refused it (a HIGH step's Approve, or a challenge past its 120 s): the desktop card decides.
        if (r === "desktop") return reply.code(409).send({ error: "אפשר לענות על זה רק במחשב / Answer this at the computer", desktop: true });
        return { ok: true };
      });
    }
  });

  /**
   * The watch's status line: tasks running, approvals waiting and the next change of the autonomous or quiet hours
   * (shared/watch-status.ts). The same counts the phone passes to the watch's Tile and complication.
   */
  app.get("/api/watch/status", async () => (await s.watchStatus?.message()) ?? watchStatusMessage({ v: 1, tasks: 0, approvals: 0, quiet: false }, Date.now()));

  /**
   * How loaded the computer is, for watching it from the phone: processor %, memory, each graphics card (load,
   * its memory, temperature, power), the processor's temperature, and what KesherAI runs on it. Read fresh at
   * most every 2.5 s, however many devices ask.
   */
  let lastCheck = 0;
  app.get("/api/pc-status", async () => {
    if (Date.now() - lastCheck > 2500) {
      lastCheck = Date.now();
      // The check asks the card and the system, which is slow on a busy PC: once there are readings, the page gets
      // them at once and the check runs behind it.
      const checked = s.guard.check().catch(() => undefined);
      if (!s.guard.status().system.ramTotal) await checked;
    }
    const g = s.guard.status();
    const e = s.engine.status();
    const sw = s.selfWork?.current;
    return {
      system: g.system,
      cards: g.cards,
      cooling: g.cooling,
      running: g.running,
      model: e.running && e.modelPath ? basename(e.modelPath) : null,
      comfy: s.comfy.status().running,
      selfWork: sw ? sw.status : s.workerHost?.url() ? "worker" : null,
      at: Date.now(),
    };
  });

  /**
   * Terminate: frees the computer — stops self-work, every chat, every model engine, ComfyUI and outside agents
   * (Antigravity) — and restarts KesherAI. For when remote work gets the computer stuck. Body
   * `{ confirm: "terminate" }` (the page asks first).
   */
  app.post<{ Body: { confirm?: string } }>("/api/system/terminate", async (req, reply) => {
    if (req.body?.confirm !== "terminate") return reply.code(400).send({ error: 'Send { "confirm": "terminate" }.' });
    // Self-work first (in this process or in its worker), so it does not start the next step.
    await s.selfWork?.stop().catch(() => undefined);
    const worker = s.workerHost?.url();
    if (worker) await fetch(`${worker}/api/self-work/stop`, { method: "POST", signal: AbortSignal.timeout(5000) }).catch(() => undefined);
    // The next start skips loading the last model and starting ComfyUI, so the computer stays free.
    await writeFile(join(s.paths.root, TERMINATED_FILE), new Date().toISOString()).catch(() => undefined);
    await s.comfy.stop().catch(() => undefined);
    await s.engine.stop().catch(() => undefined);
    if (s.restartApp) {
      // The restart closes the rest (chats, Antigravity) and exits within 10 s.
      s.restarting = true;
      setTimeout(() => s.restartApp?.(), 300);
      return { ok: true, restarting: true };
    }
    // Run from the command line: free what can be freed; the user restarts it there.
    await s.conversations.closeAll().catch(() => undefined);
    return { ok: true, restarting: false };
  });

  app.post("/api/system/restart", async (_req, reply) => {
    if (!s.restartApp) return reply.code(409).send({ error: "This copy runs from the command line: restart it there." });
    s.restarting = true;
    setTimeout(() => s.restartApp?.(), 500);
    return { ok: true };
  });

  /**
   * Turns the screens off (the computer keeps working: chats, self-work, downloads), from here or the phone; any key
   * or mouse move turns them on again. Roee: "turn off the screens so it uses less power" during a night run.
   */
  app.post("/api/system/screens-off", async (_req, reply) => {
    const ok = await screensOff();
    return ok ? { ok: true } : reply.code(501).send({ error: "Turning the screens off is not supported here." });
  });

  app.get("/api/categories", async () => [...BUILT_IN_CATEGORIES, ...s.plugins.categories]);

  app.get<{ Querystring: { fresh?: string } }>("/api/hardware", async (req) =>
    req.query.fresh === "1" ? detectHardware() : detectHardwareCached());
  // Which computer this is (a handheld gaming PC gets the handheld look and controller hints).
  app.get("/api/system/device", async () => deviceInfo());

  app.get("/api/plugins", async () =>
    s.plugins.list().map((p) => ({ ...p.manifest, status: p.status, error: p.error, dir: p.dir, removable: resolve(p.dir).startsWith(resolve(s.paths.plugins) + sep), ...(p.isolation ? { isolation: p.isolation } : {}), ...(p.dev ? { dev: true } : {}) })),
  );

  app.get("/api/tools", async () =>
    [...s.plugins.tools.values()].map(({ name, description, inputSchema, pluginId }) => ({ name, description, inputSchema, pluginId })),
  );

  app.post<{ Params: { name: string }; Body: Record<string, unknown> }>("/api/tools/:name", async (req, reply) => {
    const tool = s.plugins.tools.get(req.params.name);
    if (!tool) return reply.code(404).send({ error: `No tool "${req.params.name}"` });
    try {
      return { result: await tool.run(req.body ?? {}, AbortSignal.timeout(120_000)) };
    } catch (err) {
      return reply.code(500).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  if (features.remote) {
    /** Only callable from this computer: shows the token to pair a phone. */
    app.get("/api/remote", async (req, reply) => {
      if (!isLocalRequest(req)) {
        return reply.code(403).send({ error: "Only available on this computer" });
      }
      // Addresses other devices can use: the home network, and Tailscale (100.64.0.0/10) if installed.
      // Each carries the card's MAC and broadcast address, so the phone can wake this computer (Wake-on-LAN).
      const addresses = Object.values(networkInterfaces())
        .flat()
        .filter((a): a is NonNullable<typeof a> => !!a && a.family === "IPv4" && !a.internal)
        .map((a) => ({
          address: a.address,
          tailscale: /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a.address),
          mac: a.mac,
          broadcast: broadcastOf(a.address, a.netmask),
        }));
      return {
        enabled: s.config.remote.enabled,
        keepAwake: s.config.remote.keepAwake,
        anywhere: s.config.remote.anywhere,
        tunnel: s.tunnel.status(),
        token: s.config.remote.token,
        port: s.config.port,
        // The game origin's port (web builds; 0 when it is not running): other devices need it open like the main one.
        gamePort: s.webBuilds?.port ?? 0,
        addresses,
        allowFunnel: s.config.remote.allowFunnel,
        // For the pairing QR: the phone keeps the tailnet-only HTTPS address as its backup path (direct-path.ts).
        tailscaleUrl: (await tailscale.direct(s.config.port).catch(() => undefined))?.url,
      };
    });

    /**
     * For the phone app (needs the token like every remote request): this
     * computer's name and every address it can be reached at right now, so a
     * saved computer keeps working when the network or the tunnel address
     * changes. The token itself is not included.
     */
    app.get("/api/remote/links", async () => {
      const lan = Object.values(networkInterfaces())
        .flat()
        .filter((a): a is NonNullable<typeof a> => !!a && a.family === "IPv4" && !a.internal)
        .map((a) => ({ url: `http://${a.address}:${s.config.port}`, kind: /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a.address) ? "tailscale" : "home", mac: a.mac, broadcast: broadcastOf(a.address, a.netmask) }));
      const tunnel = s.tunnel.status().url;
      const https = await tailscale.status(s.config.port).catch(() => undefined);
      // The phone's backup path when the hub is down (direct-path.ts): tailnet-only addresses, kept by the phone.
      const direct = await tailscale.direct(s.config.port).catch(() => undefined);
      return { name: hostname(), links: [...(https?.on && https.url ? [{ url: https.url, kind: "https" }] : []), ...lan, ...(tunnel ? [{ url: tunnel, kind: "anywhere" }] : [])], ...(direct ? { direct } : {}) };
    });

    /** HTTPS through Tailscale (a real certificate for this computer's tailnet name). */
    /** Where the app's log (main.log) is, for "Open the app log's folder" (this computer only; t129). */
    app.get("/api/logs/folder", async (req, reply) => {
      if (!isLocalRequest(req)) return reply.code(403).send({ error: "Only available on this computer" });
      return { folder: join(s.paths.root, "logs") };
    });

    app.get("/api/remote/https", async (req, reply) => {
      if (!isLocalRequest(req)) return reply.code(403).send({ error: "Only available on this computer" });
      return tailscale.status(s.config.port);
    });
    app.post<{ Body: { on?: boolean } }>("/api/remote/https", async (req, reply) => {
      if (!isLocalRequest(req)) return reply.code(403).send({ error: "Only available on this computer" });
      if (req.body?.on === false) return tailscale.disable(s.config.port);
      if (!s.config.remote.enabled) return reply.code(409).send({ error: "Turn on remote access first (above)." });
      const ts = Object.values(networkInterfaces())
        .flat()
        .find((a) => !!a && a.family === "IPv4" && /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a.address));
      if (!ts) return reply.code(409).send({ error: "This computer has no Tailscale address. Is Tailscale connected?" });
      return tailscale.enable(s.config.port, ts.address);
    });

    /**
     * "Access from anywhere": turns the Cloudflare tunnel on or off and
     * remembers the choice. Only from this computer. Body: `{ on: boolean }`.
     * Turning it on downloads cloudflared the first time (about 60 MB).
     */
    /**
     * Which internet link: quick (no account, a new address each start), the user's own Cloudflare (a fixed
     * address in their domain) or Tailscale (a fixed ts.net address; tailnet only unless Funnel is allowed). Only from this computer.
     */
    app.put<{ Body: { mode?: string } }>("/api/remote/anywhere-mode", async (req, reply) => {
      if (!isLocalRequest(req)) return reply.code(403).send({ error: "Only available on this computer" });
      const mode = req.body?.mode;
      if (mode !== "quick" && mode !== "cloudflare" && mode !== "tailscale") return reply.code(400).send({ error: "mode is quick, cloudflare or tailscale" });
      const was = s.config.remote.anywhereMode;
      if (!(await changeFromKesherd("/api/remote/anywhere-mode", req.body, { remote: { anywhereMode: true } }, s))) s.config.remote.anywhereMode = mode;
      await s.saveConfig();
      if (s.config.remote.anywhere && was !== mode) {
        s.tunnel.stop();
        try {
          await s.tunnel.start(s.config.port);
        } catch (err) {
          return reply.code(502).send({ ...s.tunnel.status(), error: (err as Error).message });
        }
      }
      return s.tunnel.status();
    });
    /**
     * Tailscale Funnel (KesherAI open to the whole internet, not only the user's tailnet): only by the user's explicit
     * choice here, off by default. Turning it off closes a running Funnel and serves the tailnet only. Only from this
     * computer. Body: `{ on: boolean }`.
     */
    app.put<{ Body: { on?: boolean } }>("/api/remote/allow-funnel", async (req, reply) => {
      if (!isLocalRequest(req)) return reply.code(403).send({ error: "Only available on this computer" });
      if (typeof req.body?.on !== "boolean") return reply.code(400).send({ error: "on must be true or false" });
      const was = s.config.remote.allowFunnel;
      if (!(await changeFromKesherd("/api/remote/allow-funnel", req.body, { remote: { allowFunnel: true } }, s))) s.config.remote.allowFunnel = req.body.on;
      await s.saveConfig();
      if (was && !req.body.on) {
        const ip = (await tailscale.self()).ip;
        await tailscale.closeFunnel(s.config.port, s.config.remote.enabled ? ip : undefined).catch(() => false);
      }
      if (was !== req.body.on && s.config.remote.anywhere && s.config.remote.anywhereMode === "tailscale") {
        s.tunnel.stop();
        try {
          await s.tunnel.start(s.config.port);
        } catch (err) {
          return reply.code(502).send({ ...s.tunnel.status(), allowFunnel: s.config.remote.allowFunnel, error: (err as Error).message });
        }
      }
      return { ...s.tunnel.status(), allowFunnel: s.config.remote.allowFunnel };
    });
    /** Your own Cloudflare, step 1: Cloudflare's sign-in page (open it on any device; pick the domain there). */
    app.post("/api/remote/cloudflare/login", async (req, reply) => {
      if (!isLocalRequest(req)) return reply.code(403).send({ error: "Only available on this computer" });
      try {
        return await s.tunnel.cloudflareLogin();
      } catch (err) {
        return reply.code(502).send({ error: (err as Error).message });
      }
    });
    /** Your own Cloudflare, step 2: a tunnel for KesherAI and the address pointed at it. Body: `{ hostname }`. */
    app.post<{ Body: { hostname?: string } }>("/api/remote/cloudflare/setup", async (req, reply) => {
      if (!isLocalRequest(req)) return reply.code(403).send({ error: "Only available on this computer" });
      try {
        await s.tunnel.cloudflareSetup(String(req.body?.hostname ?? "").trim());
        return s.tunnel.status();
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
    });
    app.post<{ Body: { on?: boolean } }>("/api/remote/anywhere", async (req, reply) => {
      if (!isLocalRequest(req)) return reply.code(403).send({ error: "Only available on this computer" });
      const on = req.body?.on === true;
      s.config.remote.anywhere = on;
      await s.saveConfig();
      if (!on) {
        s.tunnel.stop();
        return s.tunnel.status();
      }
      try {
        await s.tunnel.start(s.config.port);
      } catch (err) {
        return reply.code(502).send({ ...s.tunnel.status(), error: (err as Error).message });
      }
      return s.tunnel.status();
    });
  }
}

/**
 * The broadcast address of a network, where Wake-on-LAN packets are sent.
 *
 * @param address - IPv4 address, e.g. `192.168.1.20`.
 * @param netmask - e.g. `255.255.255.0`.
 * @returns e.g. `192.168.1.255`.
 */
export function broadcastOf(address: string, netmask: string): string {
  const a = address.split(".").map(Number);
  const m = netmask.split(".").map(Number);
  return a.map((octet, i) => (octet | (~(m[i] ?? 0) & 255)) & 255).join(".");
}

/** Turns the screens off (Windows: the monitor power message; macOS: display sleep; Linux X11: DPMS). */
async function screensOff(): Promise<boolean> {
  const { execFile } = await import("node:child_process");
  const run = (cmd: string, args: string[]) =>
    new Promise<boolean>((done) => {
      execFile(cmd, args, { windowsHide: true, timeout: 10_000 }, (err) => done(!err));
    });
  if (process.platform === "win32") {
    // SC_MONITORPOWER (2 = off) to every window, as Windows' own power button setting does.
    const script = `Add-Type -Namespace K -Name M -MemberDefinition '[DllImport("user32.dll")] public static extern int PostMessage(int h, int m, int w, int l);'; [K.M]::PostMessage(0xFFFF, 0x0112, 0xF170, 2) | Out-Null`;
    return run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]);
  }
  if (process.platform === "darwin") return run("pmset", ["displaysleepnow"]);
  return run("xset", ["dpms", "force", "off"]);
}
