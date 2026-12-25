import { figmaComments, figmaFrame, figmaPostComment, figmaTokens, parseFigmaLink } from "../figma.js";
import { LOOK_ICON_PAGES, styleLook } from "../look-pictures.js";
import type { FastifyInstance } from "fastify";
import { PARTS, partOn, cleanAppearance, type Appearance } from "@kesher/shared";
import type { KesherServices } from "../services.js";
import { ensureVideoModel } from "../sdcpp.js";
import { isLocalRequest, pairedDeviceOf } from "../auth.js";
import { askKesherdFor, kesherdOr, sendFromKesherd } from "../kesherd-port.js";
import { changeFromKesherd } from "../kesherd-settings.js";

/**
 * Settings → Parts: turning parts of KesherAI on and off. Off: its pages
 * leave the menu, its tools leave the chats, and what it runs in the
 * background stops. On: it downloads what it needs (follow it in the
 * downloads circle).
 *
 * @param app - Fastify instance.
 * @param s - Services.
 */
export async function partsRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  const view = () => ({ parts: PARTS.map((p) => ({ ...p, on: partOn(s.config.parts, p.id) })), simple: s.config.onboarding.simple === true });

  app.get("/api/parts", async () => view());

  /**
   * The first-run welcome. It shows once, on this computer, to someone who
   * has not chatted yet (an update never shows it to an existing user).
   */
  app.get("/api/onboarding", async (req) => ({
    ...s.config.onboarding,
    show: !s.config.onboarding.done && isLocalRequest(req) && s.library.items().length === 0,
    google: { configured: s.google.configured, connected: s.google.connected },
    remote: { enabled: s.config.remote.enabled },
  }));

  /**
   * Body: `{ done?, role?, simple? }`. From the phone too ("Show the welcome again" there): the remote sign-in has
   * already checked the device, and these are the user's own choices, like the parts and the simple mode.
   * The role is kept to known-looking ids (letters, digits, dashes, commas).
   */
  app.put<{ Body: { done?: boolean; role?: string; simple?: boolean } }>("/api/onboarding", async (req, reply) => {
    if (typeof req.body?.role === "string" && !/^[a-z0-9,-]*$/.test(req.body.role)) return reply.code(400).send({ error: "role: role ids joined with commas." });
    if (!(await changeFromKesherd("/api/onboarding", req.body, { onboarding: { done: true, simple: true, role: true } }, s))) {
      if (typeof req.body?.done === "boolean") s.config.onboarding.done = req.body.done;
      if (typeof req.body?.simple === "boolean") s.config.onboarding.simple = req.body.simple;
      if (typeof req.body?.role === "string") s.config.onboarding.role = req.body.role.slice(0, 200);
    }
    await s.saveConfig();
    return s.config.onboarding;
  });

  /** About the user (name, how to address her). Her own settings: the phone may change them too. */
  app.get("/api/user", async (_req, reply) => kesherdOr(sendFromKesherd((u) => askKesherdFor(u, s), "/api/user", reply), reply, () => s.config.user));
  app.put<{ Body: { name?: string; address?: string } }>("/api/user", async (req, reply) => {
    const b = req.body ?? {};
    if (!(await changeFromKesherd("/api/user", req.body, { user: { name: true, address: true } }, s))) {
      if (typeof b.name === "string") {
        const n = [...b.name].filter((ch) => ch >= " " && ch !== "<" && ch !== ">").join("").trim().slice(0, 60);
        if (n) s.config.user.name = n;
        else delete s.config.user.name;
      }
      if (typeof b.address === "string") {
        if (b.address === "f" || b.address === "m" || b.address === "p") s.config.user.address = b.address;
        else if (b.address === "") delete s.config.user.address;
        else return reply.code(400).send({ error: "address is f, m or p." });
      }
    }
    await s.saveConfig();
    return s.config.user;
  });

  /** How the app looks. Only looks (no access, no files), so the phone may change it too. */
  app.get("/api/appearance", async () => ({ appearance: cleanAppearance(s.config.appearance), canUndo: s.config.appearanceHistory.length > 0 }));

  /** Body: `{ appearance }` (the whole look; `{}` is the default look), or `{ undo: true }`. */
  app.put<{ Body: { appearance?: unknown; undo?: boolean } }>("/api/appearance", async (req) => {
    if (req.body?.undo) {
      const prev = s.config.appearanceHistory.pop();
      s.config.appearance = prev ? cleanAppearance(prev) as Record<string, unknown> : {};
    } else setAppearance(s, cleanAppearance(req.body?.appearance));
    await s.saveConfig();
    return { appearance: cleanAppearance(s.config.appearance), canUndo: s.config.appearanceHistory.length > 0 };
  });

  /** Looks the user saved by name. Only looks, so the phone may use them too. */
  const looksView = () => ({ looks: s.config.savedLooks.map((l) => ({ name: l.name, appearance: cleanAppearance(l.appearance) })) });
  app.get("/api/appearance/saved", async () => looksView());

  /** Body: `{ name }`: saves the look in use under that name (the same name is replaced). */
  app.post<{ Body: { name?: unknown } }>("/api/appearance/saved", async (req, reply) => {
    const name = typeof req.body?.name === "string" ? [...req.body.name].filter((c) => c >= " ").join("").trim().slice(0, 60) : "";
    if (!name) return reply.code(400).send({ error: "Give the look a name." });
    const rest = s.config.savedLooks.filter((l) => l.name !== name);
    if (rest.length >= 40) return reply.code(400).send({ error: "You can keep up to 40 looks; delete one first." });
    s.config.savedLooks = [...rest, { name, appearance: cleanAppearance(s.config.appearance) as Record<string, unknown> }];
    await s.saveConfig();
    return looksView();
  });

  /** Deletes a saved look by name (`?name=`). */
  app.delete<{ Querystring: { name?: string } }>("/api/appearance/saved", async (req) => {
    s.config.savedLooks = s.config.savedLooks.filter((l) => l.name !== req.query.name);
    await s.saveConfig();
    return looksView();
  });

  const pictureSearch = { busy: false, times: [] as number[] };
  /**
   * "Find pictures on the web" (Settings → Appearance): a background and tool icons for a named style,
   * pictures from the web (DuckDuckGo images, then Wikimedia Commons), put in the look at once. Body: `{ style, background?, icons? }`.
   */
  app.post<{ Body: { style?: unknown; background?: boolean; icons?: boolean } }>("/api/appearance/pictures", async (req, reply) => {
    const style = typeof req.body?.style === "string" ? [...req.body.style].filter((c) => c >= " ").join("").trim().slice(0, 80) : "";
    if (!style) return reply.code(400).send({ error: "Say what to look for, e.g. One Piece." });
    // One search at a time, a few a minute (each keeps up to seven pictures in the library).
    if (pictureSearch.busy || pictureSearch.times.filter((t) => Date.now() - t < 60_000).length >= 4) return reply.code(429).send({ error: "Searching already; try again in a minute." });
    pictureSearch.busy = true;
    pictureSearch.times = [...pictureSearch.times.filter((t) => Date.now() - t < 60_000), Date.now()];
    const r = await styleLook(style, {
      background: req.body?.background !== false,
      iconPages: req.body?.icons === false ? [] : LOOK_ICON_PAGES,
      save: async (p, use) => (await s.assets.save(p.data, p.mimeType, { meta: { use, style, source: p.page, license: p.license, artist: p.artist } })).id,
    }).catch((err: Error) => reply.code(502).send({ error: `Could not search for pictures: ${err.message}` })).finally(() => {
      pictureSearch.busy = false;
    });
    if (reply.sent) return reply;
    const got = r as Awaited<ReturnType<typeof styleLook>>;
    if (!got.background && !got.icons) return reply.code(404).send({ error: `Found no pictures of "${style}". Try other words (in English works best).` });
    const cur = cleanAppearance(s.config.appearance);
    setAppearance(s, { ...cur, ...(got.background ? { background: got.background } : {}), ...(got.icons ? { icons: { ...cur.icons, ...got.icons } } : {}) });
    await s.saveConfig();
    return { appearance: cleanAppearance(s.config.appearance), canUndo: s.config.appearanceHistory.length > 0, credits: got.credits };
  });

  // ---------- Figma → the look (Settings → Appearance) ----------
  /** Whether a Figma token is saved (never the token itself). */
  app.get("/api/figma", async (_req, reply) => kesherdOr(sendFromKesherd((u) => askKesherdFor(u, s), "/api/figma", reply), reply, () => ({ connected: !!s.config.figma.token })));
  /** Saves (or with an empty token removes) the user's Figma personal access token. Only on this computer. */
  app.put<{ Body: { token?: unknown } }>("/api/figma", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Connect Figma on the computer that runs KesherAI." });
    const token = typeof req.body?.token === "string" ? req.body.token.trim() : "";
    if (token && !/^[\w-]{20,200}$/.test(token)) return reply.code(400).send({ error: "That does not look like a Figma token (Figma → Settings → Security → Personal access tokens)." });
    if (token) s.config.figma.token = token;
    else delete s.config.figma.token;
    await s.saveConfig();
    return { connected: !!s.config.figma.token };
  });
  /** A Figma file's Variables (or colour and text styles) as design tokens. Body: `{ link }`. */
  app.post<{ Body: { link?: unknown } }>("/api/figma/tokens", async (req, reply) => {
    const token = s.config.figma.token;
    if (!token) return reply.code(400).send({ error: "Connect Figma first (paste a personal access token)." });
    const f = parseFigmaLink(String(req.body?.link ?? ""));
    if (!f) return reply.code(400).send({ error: "Paste the link of a Figma file (figma.com/design/…)." });
    try {
      return await figmaTokens(token, f.key);
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message });
    }
  });
  /** A Figma file's comments (collaboration, stage 2). Body: `{ link }`. */
  app.post<{ Body: { link?: unknown } }>("/api/figma/comments", async (req, reply) => {
    const token = s.config.figma.token;
    if (!token) return reply.code(400).send({ error: "Connect Figma first (paste a personal access token)." });
    const f = parseFigmaLink(String(req.body?.link ?? ""));
    if (!f) return reply.code(400).send({ error: "Paste the link of a Figma file (figma.com/design/…)." });
    try {
      return { comments: await figmaComments(token, f.key) };
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message });
    }
  });
  /** Writes a comment or a reply on a Figma file: on this computer or from a paired device (never a guest). Body: `{ link, message, replyTo? }`. */
  app.post<{ Body: { link?: unknown; message?: unknown; replyTo?: unknown } }>("/api/figma/comment", async (req, reply) => {
    if (!isLocalRequest(req) && !pairedDeviceOf(req)) return reply.code(403).send({ error: "Comment on Figma from this computer or a paired phone." });
    const token = s.config.figma.token;
    if (!token) return reply.code(400).send({ error: "Connect Figma first (paste a personal access token)." });
    const f = parseFigmaLink(String(req.body?.link ?? ""));
    if (!f) return reply.code(400).send({ error: "Paste the link of a Figma file (figma.com/design/…)." });
    const replyTo = typeof req.body?.replyTo === "string" && /^\d{1,20}$/.test(req.body.replyTo) ? req.body.replyTo : undefined;
    try {
      return { id: await figmaPostComment(token, f.key, String(req.body?.message ?? ""), replyTo) };
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message });
    }
  });
  /** A Figma frame as the background picture. Body: `{ link }` (a link to a frame, with node-id). */
  app.post<{ Body: { link?: unknown } }>("/api/figma/frame", async (req, reply) => {
    const token = s.config.figma.token;
    if (!token) return reply.code(400).send({ error: "Connect Figma first (paste a personal access token)." });
    const f = parseFigmaLink(String(req.body?.link ?? ""));
    if (!f?.node) return reply.code(400).send({ error: "Paste the link of a frame: right-click it in Figma → Copy link to selection." });
    try {
      const data = await figmaFrame(token, f.key, f.node);
      const asset = await s.assets.save(data, "image/png", { meta: { use: "background", source: "figma" } });
      return { assetId: asset.id };
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message });
    }
  });

  /** A picture for the background (Settings → Appearance): saved to the library; returns its id. Body: `{ data: base64, mimeType }`. */
  app.post<{ Body: { data?: string; mimeType?: string } }>("/api/appearance/background", { bodyLimit: 12 * 1024 * 1024 }, async (req, reply) => {
    const mime = req.body?.mimeType ?? "";
    if (!/^image\/(png|jpeg|webp)$/.test(mime) || typeof req.body?.data !== "string") return reply.code(400).send({ error: "Send a PNG, JPEG or WebP picture." });
    const data = Buffer.from(req.body.data, "base64");
    if (!data.length) return reply.code(400).send({ error: "The picture is empty." });
    const asset = await s.assets.save(data, mime, { meta: { use: "background" } });
    return { assetId: asset.id };
  });

  /** Simple mode on or off (only what the menu shows; from the phone too). Body: `{ simple: boolean }`. */
  app.put<{ Body: { simple?: unknown } }>("/api/parts/simple", async (req, reply) => {
    if (typeof req.body?.simple !== "boolean") return reply.code(400).send({ error: "simple: true or false." });
    if (!(await changeFromKesherd("/api/parts/simple", req.body, { onboarding: { simple: true } }, s))) s.config.onboarding.simple = req.body.simple;
    await s.saveConfig();
    return view();
  });

  /** Body: `{ parts: { <id>: true | false } }`, or `{ preset: "chat" | "all" }`. */
  app.put<{ Body: { parts?: Record<string, boolean>; preset?: "chat" | "all" } }>("/api/parts", async (req, reply) => {
    const next: Record<string, boolean> = { ...s.config.parts };
    if (req.body?.preset) for (const p of PARTS) next[p.id] = req.body.preset === "all";
    for (const [id, on] of Object.entries(req.body?.parts ?? {})) if (PARTS.some((p) => p.id === id)) next[id] = !!on;
    const turnedOn = PARTS.filter((p) => next[p.id] !== false && !partOn(s.config.parts, p.id)).map((p) => p.id);
    const turnedOff = PARTS.filter((p) => next[p.id] === false && partOn(s.config.parts, p.id)).map((p) => p.id);
    // Only what is off is stored (everything is on by default).
    s.config.parts = Object.fromEntries(Object.entries(next).filter(([, v]) => v === false));
    await s.saveConfig();
    try {
      await apply(s, turnedOn, turnedOff);
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message, ...view() });
    }
    return view();
  });
}

/**
 * Stops what turned-off parts run, and starts the downloads turned-on parts need.
 *
 * @param s - Services.
 * @param on - Part ids turned on (their official plugin is enabled).
 * @param off - Part ids turned off.
 */
export async function apply(s: KesherServices, on: string[], off: string[]): Promise<void> {
  const plugin = async (id: string, enabled: boolean) => {
    const prev = s.config.plugins[id];
    if ((prev?.enabled ?? true) === enabled) return;
    s.config.plugins[id] = { enabled, settings: prev?.settings ?? {} };
    await s.saveConfig();
    await s.plugins.reload();
  };
  for (const id of off) {
    const part = PARTS.find((p) => p.id === id);
    if (part?.plugin) await plugin(part.plugin, false);
    if (id === "nodes") await s.comfy.stop().catch(() => undefined);
    if (id === "day") await s.journal.update({ enabled: false }).catch(() => undefined);
    if (id === "knowledge") await s.semantic.stop().catch(() => undefined);
  }
  for (const id of on) {
    const part = PARTS.find((p) => p.id === id);
    if (part?.plugin) await plugin(part.plugin, true);
    // Downloads run in the background; their progress shows in the downloads circle.
    if (id === "images") void s.sd.installEngine().catch(() => undefined);
    if (id === "voice") {
      void s.whisper.prepare().catch(() => undefined);
      void s.kokoro.prepare().catch(() => undefined);
    }
    if (id === "knowledge") void s.semantic.setup().catch(() => undefined);
    if (id === "video") void ensureVideoModel({ sd: s.sd, downloads: s.downloads, config: s.config, modelsDir: () => s.paths.models, save: () => s.saveConfig() }).catch(() => undefined);
    if (id === "nodes" && !s.comfy.status().installed) void s.comfy.install().catch(() => undefined);
  }
}

/**
 * Sets the look and keeps the one before it for Undo (the last 10).
 *
 * @param s - The server state.
 * @param next - The new, checked look.
 */
export function setAppearance(s: { config: { appearance: Record<string, unknown>; appearanceHistory: Array<Record<string, unknown>> } }, next: Appearance): void {
  s.config.appearanceHistory = [...s.config.appearanceHistory, s.config.appearance].slice(-10);
  s.config.appearance = next as Record<string, unknown>;
}
