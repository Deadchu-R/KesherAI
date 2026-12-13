import type { FastifyInstance } from "fastify";
import type { KesherServices } from "../services.js";
import { isLocalRequest } from "../auth.js";
import { cleanAwayNote, cleanRunChoice, downtimeHelpful, type AwayNote } from "@kesher/shared";
import { JOB_KINDS, type JobKind } from "../device-profile.js";
import { createReadStream } from "node:fs";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HEAVY_TOOLS, choiceNote, HeavyJobs, MAX_SEND_B64, MAX_SEND_BYTES, forwardInput, mayRunHere, parseSentFile, whyNotHere } from "../heavy-route.js";

/** What is running on this computer now: downloads, inbox tasks, self-work (counts only). */
async function awayNote(s: KesherServices): Promise<AwayNote> {
  const downloads = s.downloads.list().filter((j) => j.status === "downloading" || j.status === "queued" || j.status === "paused" || j.status === "verifying").length;
  const tasks = s.taskInbox ? (await s.taskInbox.list().catch(() => [])).filter((t) => t.status === "running").length : 0;
  return cleanAwayNote({ downloads, tasks, selfWork: s.selfWork?.current?.status === "running" });
}

/**
 * "My devices": the user's other computers (same Google account), sharing
 * this computer with them, and syncing API keys and MCP servers. Changing
 * these is allowed only from this computer.
 *
 * @param app - Fastify instance.
 * @param s - Services.
 */
export async function deviceRoutes(app: FastifyInstance, s: KesherServices): Promise<void> {
  app.get("/api/devices", async () => s.devices.status());

  app.put<{ Body: { share?: boolean; syncSettings?: boolean } }>("/api/devices", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Change this on the computer itself." });
    if (typeof req.body?.share === "boolean") await s.devices.setShare(req.body.share);
    if (typeof req.body?.syncSettings === "boolean") await s.devices.setSyncSettings(req.body.syncSettings);
    return s.devices.status();
  });

  /**
   * Where a job runs (CH-15 laptop guard): `?kind=image|video|music|3d|chat|code`, optional `modelB` (billions of
   * parameters) and `minVramMb`. Read only; answers for the computer that serves the request (the phone over remote
   * asks the PC it talks to), with that computer's profile for the chat header and the devices card.
   */
  app.get<{ Querystring: { kind?: string; modelB?: string; minVramMb?: string; conversation?: string; runOn?: string } }>("/api/devices/target", async (req) => {
    const q = req.query ?? {};
    const kind: JobKind = JOB_KINDS.includes(q.kind as JobKind) ? (q.kind as JobKind) : "image";
    const num = (v?: string) => {
      const n = Number(v);
      return Number.isFinite(n) && n > 0 && n < 1e7 ? n : undefined;
    };
    const modelB = num(q.modelB);
    const minVramMb = num(q.minVramMb);
    // The chat's computer choice (`conversation`), or one to try without saving it (`runOn`); none = auto. The answer
    // says the choice and, when it was refused, a plain `note` in the page's language (never a silent fallback).
    const runOn = cleanRunChoice(q.runOn ?? (q.conversation ? s.library.summary(q.conversation)?.runOn : undefined));
    const t = await s.devices.target({ kind, ...(modelB ? { modelB } : {}), ...(minVramMb ? { minVramMb } : {}) }, runOn);
    const note = choiceNote(t, String(req.headers["accept-language"] ?? "").startsWith("he") ? "he" : "en");
    return { ...t, ...(runOn ? { runOn } : {}), ...(note ? { note } : {}) };
  });

  /**
   * Heavy jobs another of the user's computers sends here (CH-15 laptop guard, heavy-route.ts), behind the same token
   * as every other route: `POST` with `{ tool, input, file? }` starts one of the heavy tools and answers `{ id }`; a tool
   * that starts from a picture (`animate_picture`, `make_3d`) must bring it as `file` (`{ name, data }` in base64, at
   * most 25 MB), and runs in its own temporary folder. `GET …/:id` answers `{ state, tick, progress?, job?, result?,
   * error? }` until it ends (the sender shows the progress in its chat); `GET …/:id/files/:n` sends the `n`th file the
   * job made in its folder (a 3D model); `DELETE …/:id` stops it. Refused (409) when this computer cannot carry it now
   * either, so a job never bounces between two computers. A download is never started from here (the input's
   * `download` is dropped): the answer says what is missing instead.
   */
  const heavyJobs = new HeavyJobs();
  app.post<{ Body: { tool?: unknown; input?: unknown; file?: unknown } }>("/api/devices/heavy-run", { bodyLimit: MAX_SEND_B64 + 1024 * 1024 }, async (req, reply) => {
    const name = String(req.body?.tool ?? "");
    const spec = Object.hasOwn(HEAVY_TOOLS, name) ? HEAVY_TOOLS[name] : undefined;
    if (!spec?.forward) return reply.code(400).send({ error: "This job cannot be sent to another computer." });
    const sent = spec.file ? parseSentFile(req.body?.file) : undefined;
    if (spec.file && !sent) return reply.code(400).send({ error: `This job needs the picture it starts from (a name and its data, at most ${MAX_SEND_BYTES / 1048576} MB).` });
    const t = await s.devices.target({ kind: spec.kind });
    if (t.target === "peer" || !mayRunHere(t)) return reply.code(409).send({ error: `${t.me} cannot take it now: ${whyNotHere(t, "en")}.`, code: "device-guard" });
    const tool = s.conversations.mediaTools().tools.find((x) => x.spec.name === name);
    if (!tool) return reply.code(404).send({ error: `${t.me} is not set up for this (its model or part is missing or off).` });
    if (heavyJobs.busy()) return reply.code(429).send({ error: `${t.me} is busy with other jobs; try again in a few minutes.` });
    const raw = req.body?.input;
    const input: Record<string, unknown> = forwardInput(raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {});
    let folder: string | undefined;
    if (spec.file && sent) {
      folder = await mkdtemp(join(tmpdir(), "kesher-heavy-"));
      await writeFile(join(folder, sent.name), sent.data);
      input[spec.file] = sent.name;
    }
    const id = heavyJobs.start(name, (signal, report) => tool.run(input, {
      signal,
      recordChange: () => undefined,
      ...(folder ? { workspace: folder } : {}),
      progress: report.progress,
      jobProgress: report.job,
    }), folder);
    if (!id && folder) await rm(folder, { recursive: true, force: true }).catch(() => undefined);
    return id ? { id } : reply.code(429).send({ error: `${t.me} is busy with other jobs; try again in a few minutes.` });
  });
  app.get<{ Params: { id: string } }>("/api/devices/heavy-run/:id", async (req, reply) => heavyJobs.get(req.params.id) ?? reply.code(404).send({ error: "No such job." }));
  app.get<{ Params: { id: string; n: string } }>("/api/devices/heavy-run/:id/files/:n", async (req, reply) => {
    const path = heavyJobs.file(req.params.id, Number(req.params.n));
    const st = path ? await stat(path).catch(() => undefined) : undefined;
    if (!path || !st?.isFile()) return reply.code(404).send({ error: "No such file." });
    return reply.header("content-length", st.size).type("application/octet-stream").send(createReadStream(path));
  });
  app.delete<{ Params: { id: string } }>("/api/devices/heavy-run/:id", async (req) => ({ ok: heavyJobs.cancel(req.params.id) }));

  /** For the phone app (it holds this computer's token): the user's other computers, to add them. */
  app.get("/api/devices/peers", async () => s.devices.peers());
  /** Starts the update on every other computer in My devices (this one is updated by the Updates page as usual). */
  app.post("/api/devices/update-all", async () => {
    await s.devices.sync().catch(() => undefined);
    return { computers: await s.devices.updateOthers() };
  });

  /** Another of my computers (it holds this one's token) says it is going to sleep, or is back. */
      app.post<{ Body: { id?: string; state?: string; note?: unknown } }>("/api/devices/presence", async (req, reply) => {
        const id = String(req.body?.id ?? "");
        const state = req.body?.state;
        if (!/^[\w-]{8,64}$/.test(id) || (state !== "asleep" && state !== "awake")) return reply.code(400).send({ error: "id and state (asleep or awake) are needed." });
        if (!s.devices.presence(id, state, cleanAwayNote(req.body?.note))) return reply.code(404).send({ error: "Not one of your computers." });
        return { ok: true };
      });

      /**
       * Wake another of the user's computers via Wake-on-LAN (CH-16): sends a magic
       * packet to its MAC over UDP port 9. Only works from a device on the same LAN
       * (the packet is a broadcast, not routable). The target must have published its
       * MAC in its DeviceEntry. Returns `{ ok: true }` when a packet was sent.
       */
      app.post<{ Body: { id?: string } }>("/api/devices/wake", async (req, reply) => {
        const id = String(req.body?.id ?? "");
        if (!/^[\w-]{8,64}$/.test(id)) return reply.code(400).send({ error: "id is needed." });
        if (!(await s.devices.wake(id))) return reply.code(409).send({ error: "Cannot wake: no MAC known or not on the same network." });
        return { ok: true };
      });

  /**
   * "Was this PC down?": the newest record (when it was down, why) and the last two days' records, for the Computer help
   * card, the phone and the chat. Read only; nothing here touches Windows or its settings.
   */
  app.get("/api/computer/downtime", async () => {
    const latest = s.pcAlive?.latest();
    return { latest: latest ?? null, recent: s.pcAlive?.recent(7) ?? [], helpful: downtimeHelpful(latest), platform: process.platform };
  });

  /** This computer is going to sleep or shutting down (from the desktop app), or woke up: tell the others. Local only. */
  app.post<{ Body: { state?: string; update?: string; off?: boolean } }>("/api/devices/announce", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Only this computer can say that." });
    const state = req.body?.state === "awake" ? "awake" : "asleep";
    // What is running here goes with "asleep" (counts only): "3 downloads paused" on the phone. Restarting for an
    // update adds the version, so the phone says "restarting for 0.6.N" instead of "asleep" (cleanAwayNote checks it).
    // Shutting down, restarting, signing out or closing KesherAI adds "off": "Off since 21:10" instead of "Sleeping".
    const note: AwayNote = state === "asleep" ? cleanAwayNote({ ...(await awayNote(s)), update: req.body?.update, off: req.body?.off === true }) : {};
    // The hub (a live link only, instant) and the user's other computers (Google devices), together.
    s.hub?.announceAway(state, note);
    // Back from sleep: the hub link may be a dead socket from before; reconnect now, so the phone sees it at once.
    if (state === "awake") s.hub?.woke();
    await s.devices.announce(state, true, note);
    return { ok: true };
  });

  app.post("/api/devices/sync", async () => {
    await s.devices.sync();
    return s.devices.status();
  });
}
