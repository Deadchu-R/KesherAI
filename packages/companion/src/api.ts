/**
 * The Companion's local HTTP API, on 127.0.0.1 only:
 *  - `GET /health`            no key: `{ ok, companion, version }` (the second copy of the Companion uses it to see
 *                             that one already runs, so there is a single instance).
 *  - `GET /` (the status page) no key: the page holds no data; it reads the key from the address after `#t=`.
 *  - `GET /api/companion/status`, `POST /api/companion/command` `{ name, arg? }`, `POST /mcp` (JSON-RPC): need
 *    `Authorization: Bearer <key>` (the key is in `companion.json` in KesherAI's data folder; the KesherAI app reads
 *    it to pass the phone's calls on through its own relay).
 * Other websites cannot use it: a request must carry this server's own Host, and an Origin header (a browser page)
 * must be this server too. Wrong keys are limited to 10 a minute.
 */
import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mcpHandle, type RunCommand } from "./mcp.js";
import type { CommandResult, CompanionStatus } from "./types.js";

/** What the API needs. */
export interface ApiDeps {
  token: string;
  version: string;
  status: () => Promise<CompanionStatus>;
  command: RunCommand;
  /** The status page's HTML, or undefined when it is not installed. */
  page: () => Promise<string | undefined>;
  now?: () => number;
  /** Starts KesherAI headless when chat arrives while it is closed. */
  startApp?: (headless: boolean) => Promise<void>;
  /** The port KesherAI listens on (so the Companion can proxy to it). */
  appPort?: () => Promise<number>;
}

const MAX_BODY = 4096;
const MAX_WRONG_PER_MINUTE = 10;

/** Compares two secrets in constant time. */
function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function send(res: ServerResponse, code: number, body: unknown, type = "application/json"): void {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(code, { "content-type": `${type}; charset=utf-8`, "cache-control": "no-store", "x-content-type-options": "nosniff", ...(type === "text/html" ? { "content-security-policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'" } : {}) });
  res.end(text);
}

async function readBody(req: IncomingMessage): Promise<string | undefined> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) return undefined;
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Makes the server (not listening yet).
 *
 * @param d - What it needs.
 * @param port - The port it will listen on (the Host header is checked against it).
 */
export function createApi(d: ApiDeps, port: number): Server {
  const now = d.now ?? Date.now;
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  let wrong: number[] = [];
  return createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://x");
      // DNS rebinding: a page on another name that points at 127.0.0.1 would carry its own Host.
      if (!hosts.has(req.headers.host ?? "")) return send(res, 403, { error: "Wrong host." });
      const origin = req.headers.origin;
      if (typeof origin === "string" && !hosts.has(origin.replace(/^http:\/\//, ""))) return send(res, 403, { error: "Not from this page." });
      if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true, companion: true, version: d.version });
      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/companion.html")) {
        const html = await d.page();
        return html ? send(res, 200, html, "text/html") : send(res, 404, { error: "The status page is not installed." });
      }
      const guarded = url.pathname === "/mcp" || url.pathname.startsWith("/api/companion/");
      if (!guarded) return send(res, 404, { error: "Not found." });
      wrong = wrong.filter((t) => now() - t < 60_000);
      if (wrong.length >= MAX_WRONG_PER_MINUTE) return send(res, 429, { error: "Too many wrong keys." });
      const given = req.headers.authorization?.replace(/^Bearer\s+/i, "") ?? "";
      if (!given || !same(given, d.token)) {
        wrong.push(now());
        return send(res, 401, { error: "Missing or wrong key." });
      }
      if (req.method === "GET" && url.pathname === "/api/companion/status") return send(res, 200, await d.status());
      if (req.method === "POST" && (url.pathname === "/api/companion/command" || url.pathname === "/mcp")) {
                const text = await readBody(req);
                let body: unknown;
                try {
                  body = text === undefined ? undefined : JSON.parse(text || "{}");
                } catch {
                  body = undefined;
                }
                if (body === undefined) return send(res, 400, { error: "Send a small JSON body." });
                if (url.pathname === "/mcp") {
                  const answer = await mcpHandle(body, d.command, d.version);
                  return answer ? send(res, 200, answer) : (res.writeHead(202).end(), undefined);
                }
                const b = body as { name?: unknown; arg?: unknown };
                const r: CommandResult = await d.command(b.name as string, b.arg);
                return send(res, r.ok ? 200 : 409, r);
              }
              if (req.method === "POST" && url.pathname === "/api/companion/chat") {
                const text = await readBody(req);
                let body: unknown;
                try {
                  body = text === undefined ? undefined : JSON.parse(text || "{}");
                } catch {
                  body = undefined;
                }
                if (body === undefined || typeof body !== "object") return send(res, 400, { error: "Send a small JSON body." });
                if (!d.startApp || !d.appPort) return send(res, 503, { error: "Chat relay is not configured." });
                // Start KesherAI headless when it is down; wait until its API answers (or give up after ~30 s).
                const port = await d.appPort();
                let up = false;
                for (let i = 0; i < 60; i++) {
                  try {
                    const h = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) });
                    if (h.ok) {
                      up = true;
                      break;
                    }
                  } catch {
                    /* not yet */
                  }
                  if (i === 0) await d.startApp(true).catch(() => undefined);
                  await new Promise((r) => setTimeout(r, 500));
                }
                if (!up) return send(res, 503, { error: "KesherAI did not start in time." });
                res.writeHead(200, {
                  "content-type": "text/event-stream; charset=utf-8",
                  "cache-control": "no-cache, no-transform",
                  connection: "keep-alive",
                  "x-accel-buffering": "no",
                });
                const ac = new AbortController();
                req.on("close", () => ac.abort());
                try {
                  const upstream = await fetch(`http://127.0.0.1:${port}/api/chat`, {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify(body),
                    signal: ac.signal,
                  });
                  if (!upstream.body) {
                    res.write(`data: ${JSON.stringify({ type: "error", message: "KesherAI did not stream." })}\n\n`);
                    return res.end();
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
                          for (const l of lines) res.write(`${l}\n\n`);
                        }
                      }
                } catch (err) {
                  if (!ac.signal.aborted) res.write(`data: ${JSON.stringify({ type: "error", message: err instanceof Error ? err.message : String(err) })}\n\n`);
                } finally {
                  res.end();
                }
                return undefined;
              }
              return send(res, 404, { error: "Not found." });
    })().catch(() => {
      if (!res.headersSent) send(res, 500, { error: "Something went wrong." });
    });
  });
}
