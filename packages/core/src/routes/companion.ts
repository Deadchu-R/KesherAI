import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";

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
 * Passes the phone's (and the page's) calls on to Kesher Companion, so "open / update / repair KesherAI" and the
 * Companion's status work through the same relay as everything else while KesherAI is up. (When KesherAI is down the
 * Companion answers on its own port; reaching it from the phone then is task 0a-hub in the work list.) The call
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
  /** The Companion's status (KesherAI, version, free space, watchdog, update). */
  app.get("/api/companion/status", async (_req, reply) => {
    const r = await forward("/api/companion/status", { method: "GET" });
    return reply.code(r.code).send(r.body);
  });
  /** One command: `{ name, arg? }`; the Companion allows only its own list (open, start, stop, restart, repair, update...). */
      app.post<{ Body: { name?: unknown; arg?: unknown } | undefined }>("/api/companion/command", async (req, reply) => {
        const name = typeof req.body?.name === "string" ? req.body.name.slice(0, 20) : "";
        const r = await forward("/api/companion/command", { method: "POST", body: JSON.stringify({ name, ...(typeof req.body?.arg === "boolean" ? { arg: req.body.arg } : {}) }) });
        return reply.code(r.code).send(r.body);
      });
      /**
       * Streaming chat with the Companion (NDJSON). The phone and the desktop quick-chat overlay call this so they work
       * through KesherAI's relay while it is up; when KesherAI is closed they hit the Companion directly on its port.
       */
      app.post<{ Body: { message?: unknown; session?: unknown } | undefined }>("/api/companion/chat", async (req, reply) => {
        const info = await readCompanionInfo(root);
        if (!info) return reply.code(503).send({ error: "Kesher Companion is not running on this PC. / ה-Companion לא רץ במחשב.", companion: false });
        const message = typeof req.body?.message === "string" ? req.body.message.slice(0, 4000) : "";
        if (!message.trim()) return reply.code(400).send({ error: "Send { message }." });
        const session = typeof req.body?.session === "string" ? req.body.session.slice(0, 64) : undefined;
        try {
          const upstream = await call(`http://127.0.0.1:${info.port}/api/companion/chat`, {
            method: "POST",
            headers: { authorization: `Bearer ${info.token}`, "content-type": "application/json" },
            body: JSON.stringify({ message, ...(session ? { session } : {}) }),
            signal: AbortSignal.timeout(10 * 60_000),
          });
          if (!upstream.ok || !upstream.body) return reply.code(upstream.status || 503).send({ error: "Kesher Companion did not answer the chat stream.", companion: false });
              reply.raw.writeHead(upstream.status, {
                "content-type": upstream.headers.get("content-type") ?? "application/x-ndjson; charset=utf-8",
                "cache-control": "no-store",
                "x-content-type-options": "nosniff",
              });
              const reader = upstream.body.getReader();
              try {
                while (true) {
                  const { done, value } = await reader.read();
                  if (done) break;
                  reply.raw.write(value);
                }
              } finally {
                reader.releaseLock();
              }
              return reply.raw.end();
        } catch {
          return reply.code(503).send({ error: "Kesher Companion did not answer. / ה-Companion לא ענה.", companion: false });
        }
      });
    }
