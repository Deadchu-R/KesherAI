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
       * Streams a chat completion through the Companion when KesherAI is closed. The phone and the desktop quick-chat
       * overlay call this path; the Companion starts KesherAI headless if needed and pipes SSE events back. When KesherAI
       * is already up, callers should use `/api/chat` directly (this relay is for the closed-app case only).
       */
      app.post("/api/companion/chat", async (req, reply) => {
        const info = await readCompanionInfo(root);
        if (!info) return reply.code(503).send({ error: "Kesher Companion is not running on this PC. / ה-Companion לא רץ במחשב.", companion: false });
        reply.hijack();
        reply.raw.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
          "x-accel-buffering": "no",
        });
        const ac = new AbortController();
        reply.raw.on("close", () => {
          if (!reply.raw.writableFinished) ac.abort();
        });
        try {
          const upstream = await call(`http://127.0.0.1:${info.port}/api/companion/chat`, {
            method: "POST",
            headers: { authorization: `Bearer ${info.token}`, "content-type": "application/json" },
            body: JSON.stringify(req.body ?? {}),
            signal: ac.signal,
          });
          if (!upstream.body) {
            reply.raw.write(`data: ${JSON.stringify({ type: "error", message: "Kesher Companion did not stream." })}\n\n`);
            return reply.raw.end();
          }
          const reader = upstream.body.getReader();
           const decoder = new TextDecoder();
           let buf = "";
           for (;;) {
           const chunk = await reader.read().catch(() => ({ done: true, value: undefined as Uint8Array | undefined }));
           if (chunk.done || !chunk.value) break;
           buf += decoder.decode(chunk.value, { stream: true });
           let idx: number;
           while ((idx = buf.indexOf("\n\n")) !== -1) {
           const block = buf.slice(0, idx);
           buf = buf.slice(idx + 2);
           const lines = block.split("\n").filter((l) => l.startsWith("data:"));
           for (const l of lines) reply.raw.write(`${l}\n\n`);
           }
           }
        } catch (err) {
          if (!ac.signal.aborted) reply.raw.write(`data: ${JSON.stringify({ type: "error", message: err instanceof Error ? err.message : String(err) })}\n\n`);
        } finally {
          reply.raw.end();
        }
        return undefined;
      });
    }
