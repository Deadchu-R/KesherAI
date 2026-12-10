import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { isLocalRequest } from "../request-origin.js";

/** What the Companion wrote to `companion.json` in the data folder: where it listens and its key. */
export interface CompanionInfo {
  port: number;
  token: string;
}

/**
 * Reads where the Companion listens (the file it keeps in the data folder).
 *
 * @param root - KesherAI's data folder.
 * @returns The port and key, or undefined when the Companion never ran or the file is not valid.
 */
export async function readCompanionInfo(root: string): Promise<CompanionInfo | undefined> {
  try {
    const j = JSON.parse(await readFile(join(root, "companion.json"), "utf8")) as { port?: unknown; token?: unknown };
    if (typeof j.port === "number" && Number.isInteger(j.port) && j.port > 0 && j.port < 65536 && typeof j.token === "string" && /^[0-9a-f]{64}$/.test(j.token)) return { port: j.port, token: j.token };
  } catch {
    /* no Companion yet */
  }
  return undefined;
}

/**
 * Sends one command to Kesher Companion from inside KesherAI (the lead chat's "open / update / repair KesherAI").
 *
 * @param root - KesherAI's data folder.
 * @param name - One of the Companion's own commands (it refuses any other).
 * @param call - Sends a request (tests give their own).
 * @returns Whether it worked, and the Companion's own words (English).
 */
export async function runCompanionCommand(root: string, name: string, call: typeof fetch = fetch): Promise<{ ok: boolean; text: string }> {
  const info = await readCompanionInfo(root);
  if (!info) return { ok: false, text: "Kesher Companion is not running on this PC." };
  try {
    const res = await call(`http://127.0.0.1:${info.port}/api/companion/command`, { method: "POST", headers: { authorization: `Bearer ${info.token}`, "content-type": "application/json" }, body: JSON.stringify({ name }), signal: AbortSignal.timeout(10 * 60_000) });
    const j = (await res.json()) as { ok?: boolean; say?: { en?: string } };
    return { ok: res.ok && j.ok === true, text: String(j.say?.en ?? (res.ok ? "done" : "failed")).slice(0, 200) };
  } catch {
    return { ok: false, text: "Kesher Companion did not answer." };
  }
}

/**
 * Reads the Companion's status from inside KesherAI (the `companion_status` chat tool).
 *
 * @param root - KesherAI's data folder.
 * @param call - Sends a request (tests give their own).
 * @returns The Companion's status object, or undefined when it is not running or did not answer.
 */
export async function readCompanionStatus(root: string, call: typeof fetch = fetch): Promise<Record<string, unknown> | undefined> {
  const info = await readCompanionInfo(root);
  if (!info) return undefined;
  try {
    const res = await call(`http://127.0.0.1:${info.port}/api/companion/status`, { headers: { authorization: `Bearer ${info.token}` }, signal: AbortSignal.timeout(5000) });
    return res.ok ? ((await res.json()) as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** The largest argument passed on (the chat's message is up to 4000 characters; the Companion reads 8 KB at most). */
const MAX_ARG_JSON = 7000;

/**
 * The part of a command's argument that is passed on: a true/false (autostart) or a small plain object (the chat's
 * message, folders and approvals). Anything else is dropped; the Companion checks the fields itself.
 *
 * @param arg - What the page sent.
 * @returns `{ arg }` to spread into the body, or nothing.
 */
export function commandArg(arg: unknown): { arg?: boolean | Record<string, unknown> } {
  if (typeof arg === "boolean") return { arg };
  if (typeof arg !== "object" || arg === null || Array.isArray(arg)) return {};
  return JSON.stringify(arg).length <= MAX_ARG_JSON ? { arg: arg as Record<string, unknown> } : {};
}

/**
 * Passes the phone's (and the page's) calls on to Kesher Companion, so "open / update / repair KesherAI" and the
 * Companion's status work through the same relay as everything else while KesherAI is up. (When KesherAI is down the
 * phone reaches the Companion through the hub with sealed commands: packages/companion/src/remote.ts.) The call
 * passed KesherAI's own key check first; the Companion's key never leaves this PC.
 *
 * @param app - Fastify instance.
 * @param root - KesherAI's data folder.
 * @param call - Sends a request to the Companion (tests give their own).
 */
export async function companionRoutes(app: FastifyInstance, root: string, call: typeof fetch = fetch): Promise<void> {
  const forward = async (path: string, init: RequestInit) => {
    const info = await readCompanionInfo(root);
    if (!info) return { code: 503, body: { error: "Kesher Companion is not running on this PC. / ה-Companion לא רץ במחשב.", companion: false } };
    try {
      const res = await call(`http://127.0.0.1:${info.port}${path}`, { ...init, headers: { authorization: `Bearer ${info.token}`, "content-type": "application/json" }, signal: AbortSignal.timeout(10 * 60_000) });
      return { code: res.status, body: await res.json() };
    } catch {
      return { code: 503, body: { error: "Kesher Companion did not answer. / ה-Companion לא ענה.", companion: false } };
    }
  };
  /**
   * Where the Companion listens on this computer, for the page that shows it. Never carries the key (only whether
   * the key may be shown from this device), so it is safe to answer to the phone as well.
   */
  app.get("/api/companion/connection", async (req, reply) => {
    const info = await readCompanionInfo(root);
    reply.header("cache-control", "no-store");
    return info ? { available: true, address: `http://127.0.0.1:${info.port}`, canReveal: isLocalRequest(req) } : { available: false, canReveal: isLocalRequest(req) };
  });
  /** The key itself, to copy: only to a request made on this computer (never over remote), never cached. */
  app.post("/api/companion/connection/key", async (req, reply) => {
    reply.header("cache-control", "no-store");
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "The key is shown only on the computer itself. / המפתח מוצג רק במחשב עצמו." });
    const info = await readCompanionInfo(root);
    if (!info) return reply.code(503).send({ error: "Kesher Companion is not running on this PC. / ה-Companion לא רץ במחשב." });
    return { key: info.token };
  });
  /** The Companion's status (KesherAI, version, free space, watchdog, update). */
  app.get("/api/companion/status", async (_req, reply) => {
    const r = await forward("/api/companion/status", { method: "GET" });
    return reply.code(r.code).send(r.body);
  });
  /** The hub link for the phone's sealed commands while KesherAI is down: its state, and `{ action: "pair" | "unlink", url? }`. */
  app.get("/api/companion/remote", async (_req, reply) => {
    const r = await forward("/api/companion/remote", { method: "GET" });
    return reply.code(r.code).send(r.body);
  });
  app.post<{ Body: { action?: unknown; url?: unknown } | undefined }>("/api/companion/remote", async (req, reply) => {
    const action = req.body?.action === "unlink" ? "unlink" : "pair";
    const url = typeof req.body?.url === "string" ? req.body.url.slice(0, 200) : undefined;
    const r = await forward("/api/companion/remote", { method: "POST", body: JSON.stringify({ action, ...(url ? { url } : {}) }) });
    return reply.code(r.code).send(r.body);
  });
  /** One command: `{ name, arg? }`; the Companion allows only its own list (open, start, stop, restart, repair, update...). */
  app.post<{ Body: { name?: unknown; arg?: unknown } | undefined }>("/api/companion/command", async (req, reply) => {
    const name = typeof req.body?.name === "string" ? req.body.name.slice(0, 20) : "";
    const r = await forward("/api/companion/command", { method: "POST", body: JSON.stringify({ name, ...commandArg(req.body?.arg) }) });
    return reply.code(r.code).send(r.body);
  });
}
