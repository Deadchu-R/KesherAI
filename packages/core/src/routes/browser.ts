import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { mergeControlLog } from "../control-live.js";
import "@fastify/websocket";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { zipSync } from "../fflate-lazy.js";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { timingSafeEqual } from "node:crypto";
import type { KesherServices } from "../services.js";
import { isLocalRequest } from "../auth.js";
import { builtInSensitiveHosts } from "../control-policy.js";
import { addSite, listSites, removeSite, validateSiteHost } from "../site-permissions.js";
import { browserDebugRoutes } from "./browser-debug.js";
import { remoteBrowserOwner, remoteBrowserRoutes } from "./remote-browser.js";

/** Where the browser extension's files are: next to the installed app, or in the source tree. */
export function extensionFolder(): string | undefined {
  const resources = (process as { resourcesPath?: string }).resourcesPath;
  const here = dirname(fileURLToPath(import.meta.url));
  return [resources && join(resources, "browser-extension"), resolve(here, "../../../../apps/browser-extension")].find((p): p is string => !!p && existsSync(join(p, "manifest.json")));
}

/**
 * The extension as a zip, for a browser: Chrome, Edge, Brave and Opera take
 * it as it is (unzip and "Load unpacked", or upload it to the free Edge
 * Add-ons store); Firefox needs its own id and a background script instead
 * of a service worker (for addons.mozilla.org, also free).
 *
 * @param folder - The extension's folder.
 * @param target - `chrome` or `firefox`.
 * @returns The zip's bytes.
 */
export async function packExtension(folder: string, target: "chrome" | "firefox"): Promise<Uint8Array> {
  const files: Record<string, Uint8Array> = {};
  for (const name of await readdir(folder)) {
    if (!/\.(js|json|html|png|css)$/.test(name)) continue;
    files[name] = new Uint8Array(await readFile(join(folder, name)));
  }
  if (target === "firefox") {
    const manifest = JSON.parse(Buffer.from(files["manifest.json"]!).toString("utf8")) as Record<string, unknown>;
    manifest.background = { scripts: ["page.js", "image-fit.js", "background.js"] };
    // Firefox has no chrome.debugger (it keeps the page reader); tab groups are Chrome's.
    const drop = (list: unknown) => (Array.isArray(list) ? list.filter((p) => p !== "debugger" && p !== "tabGroups") : list);
    manifest.permissions = drop(manifest.permissions);
    manifest.optional_permissions = drop(manifest.optional_permissions);
    if (Array.isArray(manifest.optional_permissions) && !manifest.optional_permissions.length) delete manifest.optional_permissions;
    manifest.browser_specific_settings = { gecko: { id: "kesherai@deadchu-r.github.io", strict_min_version: "128.0", data_collection_permissions: { required: ["none"] } } };
    files["manifest.json"] = new TextEncoder().encode(JSON.stringify(manifest, null, 2));
  } else {
    // The Chrome Web Store warns about Firefox's own keys (and background.scripts): only Chrome's here.
    const manifest = JSON.parse(Buffer.from(files["manifest.json"]!).toString("utf8")) as Record<string, unknown>;
    delete manifest.sidebar_action;
    delete manifest.browser_specific_settings;
    manifest.background = { service_worker: "background.js" };
    files["manifest.json"] = new TextEncoder().encode(JSON.stringify(manifest, null, 2));
  }
  return zipSync(files, { level: 9 });
}

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Whether a change of the control settings must be refused because it turns approvals off from another device:
 * "Allow Skip", its second bucket (click, type, forms) and Skip mode are turned on only on this computer, like the other
 * security choices (number match, block high-risk approvals); turning them off works from anywhere.
 *
 * @param b - The request body.
 * @param local - Whether the request was made on this computer.
 * @returns The refusal message, or undefined when the change may go on.
 */
export function controlSkipRefusal(b: { skipAllowed?: unknown; skipActs?: unknown; mode?: unknown }, local: boolean): string | undefined {
  if (local) return undefined;
  return b.skipAllowed === true || b.skipActs === true || b.mode === "skip" ? "Skip (no approvals) can only be turned on at the computer. / אפשר להפעיל דילוג על אישורים רק במחשב עצמו." : undefined;
}

/**
 * The browser extension: its status and pairing key (on this computer only),
 * and the WebSocket it connects to. Only an extension on this computer can
 * connect (a browser extension's origin, the key), never a web page.
 *
 * @param app - Fastify instance (with @fastify/websocket registered).
 * @param s - Services.
 */
export async function browserRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  app.get("/api/browser", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Only available on this computer" });
    return { ...s.browser.status(), key: s.config.browserKey, folder: extensionFolder() ?? null };
  });

  /** The extension as a zip: `?for=chrome` (Chrome, Edge, Brave, Opera) or `?for=firefox`. */
  app.get<{ Querystring: { for?: string } }>("/api/browser/package", async (req, reply) => {
    const folder = extensionFolder();
    if (!folder) return reply.code(404).send({ error: "The extension's files are not in this copy of KesherAI." });
    const target = req.query.for === "firefox" ? "firefox" : "chrome";
    const zip = await packExtension(folder, target);
    reply.header("content-disposition", `attachment; filename="KesherAI-extension-${target}.zip"`);
    return reply.type("application/zip").send(Buffer.from(zip));
  });

  /**
   * Standing site permissions (Settings › Browser and computer › Sites): the sites the browser tools act on without
   * asking, with what each allows and since when, plus the sites that always ask (read-only). Adding by hand is for
   * this computer only; the phone views and removes.
   */
  const sitesView = (req: FastifyRequest) => ({
    sites: s.config.browserSites ?? [],
    entries: listSites(s.config),
    sensitive: { builtIn: builtInSensitiveHosts(), own: s.config.controlSensitive ?? [] },
    blocked: s.config.controlBlocked ?? [],
    canAdd: isLocalRequest(req),
    helperAlways: s.config.browserHelperAlways === true,
  });
  app.get("/api/browser/sites", async (req) => sitesView(req));
  app.post<{ Body: { site?: unknown; level?: unknown } }>("/api/browser/sites", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Adding a site is only available on this computer" });
    const v = validateSiteHost(req.body?.site, s.config.controlBlocked ?? [], s.config.controlSensitive ?? []);
    if ("error" in v) return reply.code(400).send({ error: v.error });
    const level = req.body?.level === "open" ? "open" : "act";
    if ((s.config.browserSites ?? []).includes(v.host)) return reply.code(409).send({ error: "This site is already in the list." });
    addSite(s.config, v.host, Date.now(), level);
    await s.saveConfig();
    return sitesView(req);
  });
  app.delete<{ Querystring: { site?: string } }>("/api/browser/sites", async (req) => {
    removeSite(s.config, String(req.query.site ?? ""));
    await s.saveConfig();
    return sitesView(req);
  });

  /** What the browser tools did lately (the pane's activity strip, here and on the phone), and the one Stop for them. */
  app.get("/api/browser/activity", async () => s.browser.activity());
  app.post("/api/browser/stop", async () => {
    s.browser.stop();
    return { ok: true };
  });

  /**
   * Safety v2 for browser and computer (Settings → Browser and computer): modes, JavaScript policy, sensitive and
   * blocked sites. Skip needs `skipAllowed` (the owner's yes after a warning); helpers are never on Skip.
   */
  const controlSettings = () => ({
    mode: s.config.controlMode,
    helperMode: s.config.controlHelperMode,
    skipAllowed: s.config.controlSkipAllowed === true,
    skipActs: s.config.controlSkipAllowed === true && s.config.controlSkipActs === true,
    js: s.config.controlJs,
    stepBudget: s.config.controlStepBudget,
    sensitive: s.config.controlSensitive ?? [],
    blocked: s.config.controlBlocked ?? [],
    helperAlways: s.config.browserHelperAlways === true,
    browserPreferred: s.config.browserPreferred,
  });
  app.get("/api/control/settings", async () => controlSettings());
  app.put<{ Body: { browserPreferred?: string; mode?: string; helperMode?: string; skipAllowed?: boolean; skipActs?: boolean; stepBudget?: number; js?: string; sensitive?: unknown; blocked?: unknown } }>("/api/control/settings", async (req, reply) => {
    const b = req.body ?? {};
    const refused = controlSkipRefusal(b, isLocalRequest(req));
    if (refused) return reply.code(403).send({ error: refused });
    const sites = (v: unknown) =>
      Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string").map((x) => x.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0]!).filter((x) => /^[a-z0-9.*:-]{1,253}$/.test(x)))].slice(0, 200) : undefined;
    if (b.mode !== undefined && !["manual", "auto", "skip"].includes(b.mode)) return reply.code(400).send({ error: "mode is manual, auto or skip" });
    if (b.helperMode !== undefined && !["manual", "auto"].includes(b.helperMode)) return reply.code(400).send({ error: "helperMode is manual or auto" });
    if (b.js !== undefined && !["ask", "local", "off"].includes(b.js)) return reply.code(400).send({ error: "js is ask, local or off" });
    if (b.stepBudget !== undefined && !(Number.isInteger(b.stepBudget) && b.stepBudget >= 5 && b.stepBudget <= 120)) return reply.code(400).send({ error: "stepBudget is a whole number from 5 to 120" });
    if (b.stepBudget !== undefined) s.config.controlStepBudget = b.stepBudget;
    if (b.browserPreferred !== undefined && !["pane", "chrome", "auto"].includes(b.browserPreferred)) return reply.code(400).send({ error: "browserPreferred is pane, chrome or auto" });
    if (b.browserPreferred) s.config.browserPreferred = b.browserPreferred as "pane" | "chrome" | "auto";
    if (typeof b.skipAllowed === "boolean") s.config.controlSkipAllowed = b.skipAllowed;
    // The second bucket (click, type, forms) is its own yes, and only on top of the first; taking the first back takes both.
    if (b.skipActs === true && !s.config.controlSkipAllowed) return reply.code(400).send({ error: "Turn on 'Allow Skip' first." });
    if (typeof b.skipActs === "boolean") s.config.controlSkipActs = b.skipActs;
    if (!s.config.controlSkipAllowed) s.config.controlSkipActs = false;
    // Skip only after the owner's yes: asking for it without that yes is refused, not silently kept.
    if (b.mode === "skip" && !s.config.controlSkipAllowed) return reply.code(400).send({ error: "Turn on 'Allow Skip' first (it shows the warning)." });
    if (b.mode) s.config.controlMode = b.mode as "manual" | "auto" | "skip";
    if (!s.config.controlSkipAllowed && s.config.controlMode === "skip") s.config.controlMode = "manual";
    if (b.helperMode) s.config.controlHelperMode = b.helperMode as "manual" | "auto";
    if (b.js) s.config.controlJs = b.js as "ask" | "local" | "off";
    const sens = sites(b.sensitive);
    if (sens) s.config.controlSensitive = sens;
    const blk = sites(b.blocked);
    if (blk) s.config.controlBlocked = blk;
    await s.saveConfig();
    return controlSettings();
  });
  /** The action log: every browser and computer decision (who, site or app, what, allowed or denied, by whom). */
  app.get<{ Querystring: { chat?: string; n?: string } }>("/api/control/decisions", async (req) => ({
    decisions: s.browser.decisions.last(Math.min(200, Math.max(1, Number(req.query.n) || 50)), req.query.chat || undefined),
  }));

  /**
   * The phone's live view (Phase 7) in one read every 2 seconds: what the browser and the computer are doing, the
   * merged action log, the waiting browser/computer approvals (whole, for card v2), the mode and Pause. `watch=1`
   * (only while the view is on screen) also says a screen shows every chat's approvals, so no notification is sent.
   */
  app.get<{ Querystring: { watch?: string; lite?: string } }>("/api/control/live", async (req) => {
    if (req.query.watch === "1") s.controlWatchers.mark(["*"]);
    // `lite=1` (the banner on every page): only what is going on and the last action, no log or approvals.
    const lite = req.query.lite === "1";
    const b = s.browser.activity(40);
    const c = s.computer.status();
    const st = s.browser.status();
    // The model's own tab in KesherAI's browser (address and title, no picture), for the live view's address line.
    const page = st.pane && !lite ? await s.browser.paneCall<{ id: number; url: string; title: string } | null>("pane-agent-page").catch(() => null) : null;
    // Chat titles only when a line names a chat.
    const titles = b.log.some((a) => a.chat) ? new Map(s.library.listConversations().map((x) => [x.id, x.title])) : undefined;
    return {
      paused: s.browser.paused(),
      takenOver: s.browser.takenOver(),
      mode: s.config.controlMode,
      skipAllowed: s.config.controlSkipAllowed === true,
      browser: { active: b.active, pane: st.pane, chrome: s.browser.chromeDriving(), ...(page ? { page: { url: page.url, title: page.title } } : {}) },
      computer: { enabled: c.enabled, active: c.active, app: c.app },
      log: mergeControlLog(b.log, c.log, lite ? 1 : 40, (id) => titles?.get(id)),
      approvals: lite ? [] : s.conversations.pendingControl(),
      // The computer task (control-task.ts), running or ended in the last 10 minutes; lite: without its pictures.
      task: (() => {
        const t = s.controlTasks?.current();
        if (!t) return null;
        if (!lite) return t;
        const { lastShot: _shot, ...rest } = t;
        return { ...rest, steps: rest.steps.slice(-1).map(({ shotThumb: _t, ...st }) => st) };
      })(),
    };
  });
  /** A screen shows control approvals or a computer-task bubble now, so their notifications wait. */
  app.post<{ Body: { chats?: unknown; bubbleId?: unknown } }>("/api/control/seen", async (req) => {
    const chats = Array.isArray(req.body?.chats) ? req.body.chats.filter((x): x is string => typeof x === "string") : [];
    s.controlWatchers.mark(chats);
    if (typeof req.body?.bubbleId === "string") s.controlTasks?.markBubbleSeen(req.body.bubbleId);
    return { ok: true };
  });
  /** Pause or resume browser and computer control (`{ on }`): new actions are refused until resumed; chats go on. */
  app.post<{ Body: { on?: boolean } }>("/api/control/pause", async (req, reply) => {
    if (typeof req.body?.on !== "boolean") return reply.code(400).send({ error: "Send { on: true | false }" });
    s.browser.setPaused(req.body.on);
    return { paused: s.browser.paused() };
  });
  /** Take over KesherAI's browser pane (`{ on: true }`): the model waits while the user works; `{ on: false }` gives it back. */
  app.post<{ Body: { on?: boolean } }>("/api/browser/takeover", async (req, reply) => {
    if (typeof req.body?.on !== "boolean") return reply.code(400).send({ error: "Send { on: true | false }" });
    s.browser.setTakeOver(req.body.on);
    return { takenOver: s.browser.takenOver() };
  });
  /** A picture of the user's Chrome tab KesherAI drives now (only an attached tab), for the live view. */
  app.get<{ Querystring: { w?: string } }>("/api/browser/chrome/shot", async (req, reply) => {
    const shot = await s.browser.chromePeek(Number(req.query.w) || 960);
    if (!shot) return reply.code(404).send({ error: "KesherAI is not driving a Chrome tab now." });
    return reply.header("cache-control", "no-store").type("image/jpeg").send(shot.jpg);
  });

  /** Whether helpers may also use "Always on this site" (off: they ask before every action; Settings → Browser). */
  app.post<{ Body: { on?: boolean } }>("/api/browser/helper-always", async (req) => {
    s.config.browserHelperAlways = req.body?.on === true;
    await s.saveConfig();
    return { on: s.config.browserHelperAlways };
  });

  // KesherAI's own browser pane, for the phone: its tabs, a picture of the tab in front, taps and the address bar.
  const pane = async (reply: FastifyReply, run: () => Promise<unknown>) => {
    try {
      return await run();
    } catch (err) {
      return reply.code(409).send({ error: (err as Error).message });
    }
  };
  app.get("/api/browser/pane", (_req, reply) => pane(reply, () => s.browser.paneCall("pane-state")));
  // `agent=1`: the model's own tab (even in the background), for "What the agent is doing".
  app.get<{ Querystring: { agent?: string } }>("/api/browser/pane/shot", async (req, reply) => {
    try {
      const jpg = await s.browser.paneCall<Buffer | null>(req.query.agent === "1" ? "pane-agent-shot" : "pane-shot");
      if (!jpg) return reply.code(404).send({ error: "No tab is open." });
      return reply.header("cache-control", "no-store").type("image/jpeg").send(jpg);
    } catch (err) {
      return reply.code(409).send({ error: (err as Error).message });
    }
  });
  /** The page in front in KesherAI's browser (its address, title, text and any selection), to save it to a course. */
  app.get("/api/browser/pane/page", (_req, reply) =>
    pane(reply, async () => {
      // The user's tab in front (pane-read), not the model's own tab.
      const r = await s.browser.paneCall<{ url?: string; title?: string; text?: string; selection?: string }>("pane-read");
      return { url: String(r?.url ?? ""), title: String(r?.title ?? ""), text: String(r?.text ?? ""), ...(r?.selection ? { selection: String(r.selection) } : {}) };
    }),
  );
  app.post<{ Body: { cmd?: string; x?: number; y?: number; url?: string; what?: string; id?: number | string; op?: string; name?: string; color?: string; kind?: string; on?: boolean } }>("/api/browser/pane", (req, reply) => {
    const b = req.body ?? {};
    const cmd = String(b.cmd ?? "");
    // Browser instances (own cookies and sign-ins each): only the owner (the computer or their paired phone) may
    // add, rename, delete (which wipes its sign-ins) or pick one; the checks of each field are the pane's.
    if (cmd === "instance") {
      if (!remoteBrowserOwner(req)) return reply.code(403).send({ error: "Only the owner can change KesherAI's browser instances." });
      const args = { op: String(b.op ?? ""), id: String(b.id ?? ""), name: String(b.name ?? "").slice(0, 40), color: String(b.color ?? ""), kind: String(b.kind ?? ""), on: b.on !== false };
      return pane(reply, async () => ({ ok: true, result: (await s.browser.paneCall("pane-instance", args)) ?? null }));
    }
    if (!["tap", "go", "nav", "select", "close", "new"].includes(cmd)) return reply.code(400).send({ error: "Unknown command." });
    const args = cmd === "tap" ? { x: Number(b.x), y: Number(b.y) } : cmd === "go" ? { url: String(b.url ?? "").slice(0, 4000) } : cmd === "nav" ? { what: String(b.what ?? "") } : cmd === "new" ? {} : { id: Number(b.id) };
    return pane(reply, async () => ({ ok: true, result: (await s.browser.paneCall(`pane-${cmd}`, args)) ?? null }));
  });

  // The pane's Debug drawer: console, network, elements, view, "Try my change", recordings.
  await browserDebugRoutes(app, s);

  // "Open the PC's browser": the owner's phone drives the pane live (remote-browser.ts).
  await remoteBrowserRoutes(app, s.browser, { gameMode: () => s.guard.gameMode });

  app.get<{ Querystring: { key?: string; browser?: string; version?: string; features?: string } }>("/api/browser/connect", { websocket: true }, (socket, req) => {
    const origin = String(req.headers.origin ?? "");
    const key = String(req.query.key ?? "");
    if (!isLocalRequest(req) || !/^(chrome|moz)-extension:\/\//.test(origin) || !s.config.browserKey || !same(key, s.config.browserKey)) {
      socket.send(JSON.stringify({ type: "error", error: "wrong-key" }));
      socket.close();
      return;
    }
    s.browser.attach(socket, { browser: String(req.query.browser ?? "").slice(0, 40), version: String(req.query.version ?? "").slice(0, 20), features: String(req.query.features ?? "").slice(0, 80) });
    socket.send(JSON.stringify({ type: "ready" }));
  });
}
