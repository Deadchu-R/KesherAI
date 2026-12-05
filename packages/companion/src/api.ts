/**
 * The Companion's local HTTP API, on 127.0.0.1 only:
 *  - `GET /health`            no key: `{ ok, companion, version }` (the second copy of the Companion uses it to see
 *                             that one already runs, so there is a single instance).
 *  - `GET /` (the status page) and `GET /quick` (the quick-chat window, opened by the tray's hotkey) no key: the pages
 *    hold no data. The tray opens them with a one-time ticket after `#k=` ({@link Tickets}), never the key itself, so
 *    browser history (and its sync) and the browser's command line only ever hold a used, expired ticket.
 *  - `POST /api/ticket` `{ ticket }` no key: trades a fresh, unused ticket for the key once (`{ key }`); a wrong or
 *    used ticket counts as a wrong key.
 *  - `GET /api/companion/remote` (the hub link: paired, pairing code, last poll) and `POST /api/companion/remote`
 *    `{ action: "pair", url? }` or `{ action: "unlink" }`.
 *  - `GET /api/companion/status`, `POST /api/companion/command` `{ name, arg? }`, `POST /mcp` (JSON-RPC): need
 *    `Authorization: Bearer <key>` (the key is in `companion.json` in KesherAI's data folder; the KesherAI app reads
 *    it to pass the phone's calls on through its own relay).
 * Other websites cannot use it: a request must carry this server's own Host, and an Origin header (a browser page)
 * must be this server too. Wrong keys are limited to 10 a minute.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { CompanionRemote } from "./remote.js";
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
  /** The quick-chat window's HTML, or undefined when it is not installed. */
  quickPage?: () => Promise<string | undefined>;
  /** The phone's sealed command channel through the hub (remote.ts). */
  remote?: CompanionRemote;
  /** One-time tickets for the pages the tray opens (`POST /api/ticket`). */
  tickets?: Tickets;
  now?: () => number;
}

/** How long a page ticket can be traded for the key. */
export const TICKET_MS = 60_000;

/**
 * One-time tickets for the local pages: the tray puts a ticket in the address instead of the key; the page trades it
 * once, within a minute, for the key (kept in that window's sessionStorage only).
 */
export class Tickets {
  private readonly open = new Map<string, number>();
  /** @param now - The clock (tests replace it). */
  constructor(private readonly now: () => number = Date.now) {}

  /** A new ticket (128 random bits, hex), valid for {@link TICKET_MS}. */
  issue(): string {
    this.prune();
    const t = randomBytes(16).toString("hex");
    this.open.set(t, this.now() + TICKET_MS);
    return t;
  }

  /** Whether `t` is a fresh ticket; it is used up either way. */
  redeem(t: string): boolean {
    this.prune();
    const until = this.open.get(t);
    this.open.delete(t);
    return until !== undefined && until >= this.now();
  }

  private prune(): void {
    for (const [t, until] of this.open) if (until < this.now()) this.open.delete(t);
  }
}

/** Big enough for a chat message of 4000 characters (Hebrew letters take 6 bytes each in JSON escapes at worst). */
const MAX_BODY = 32 * 1024;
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
      if (req.method === "GET" && url.pathname === "/quick") {
        const html = await d.quickPage?.();
        return html ? send(res, 200, html, "text/html") : send(res, 404, { error: "The quick chat is not installed." });
      }
      if (req.method === "POST" && url.pathname === "/api/ticket" && d.tickets) {
        wrong = wrong.filter((t) => now() - t < 60_000);
        if (wrong.length >= MAX_WRONG_PER_MINUTE) return send(res, 429, { error: "Too many wrong keys." });
        let b: { ticket?: unknown } = {};
        try {
          b = JSON.parse((await readBody(req)) || "{}") as typeof b;
        } catch {
          // an unreadable body is a wrong ticket
        }
        if (typeof b.ticket !== "string" || !d.tickets.redeem(b.ticket)) {
          wrong.push(now());
          return send(res, 401, { error: "Missing, used or expired ticket." });
        }
        return send(res, 200, { key: d.token });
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
      if (d.remote && url.pathname === "/api/companion/remote") {
        if (req.method === "GET") return send(res, 200, d.remote.status());
        if (req.method === "POST") {
          let b: { action?: unknown; url?: unknown } = {};
          try {
            b = JSON.parse((await readBody(req)) || "{}") as typeof b;
          } catch {
            return send(res, 400, { error: "Send a small JSON body." });
          }
          try {
            if (b.action === "pair") return send(res, 200, { ...d.remote.status(), pairing: await d.remote.pair(typeof b.url === "string" ? b.url : undefined) });
            if (b.action === "unlink") return await d.remote.unlink(), send(res, 200, d.remote.status());
          } catch (e) {
            return send(res, 400, { error: (e as Error).message.slice(0, 160) });
          }
          return send(res, 400, { error: "Which action?" });
        }
      }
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
      return send(res, 404, { error: "Not found." });
    })().catch(() => {
      if (!res.headersSent) send(res, 500, { error: "Something went wrong." });
    });
  });
}
