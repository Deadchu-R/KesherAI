import { createReadStream } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { isIP } from "node:net";
import { WebBuilds, buildHeaders, parseRange, playerPage, resolveBuildFile, typeOf } from "./web-builds.js";

/**
 * The game origin: web builds are served by a second, small HTTP server on its own port, never by KesherAI's own origin
 * (scan 29.11, Roee's choice). On KesherAI's origin a game's JavaScript (a downloaded sample, an Asset Store plugin)
 * could call `/api/*` as "this computer" on the PC and read the phone's saved token (`kesher-token` in localStorage).
 * A different port is a different origin: the browser keeps the app's storage, cookies and token away from the game,
 * KesherAI's CORS and Origin checks refuse its requests (auth.ts `allowedOrigin` matches the exact host and port), and
 * the game keeps its own saves (IndexedDB) on its own origin.
 *
 * This server has no `/api`, no cookies and no tokens: only `GET`/`HEAD` of `/<build id>/…` (the random 128-bit id
 * from the signed-in API), with the headers web builds need (wasm and pre-compressed types, COOP/COEP/CORP for threads,
 * Range). Anything else is a 404.
 *
 * Remote (the phone not on this computer): the game origin is reached the way the app is, but never through the app's
 * own address. See {@link gameRoute}.
 */

/** The Tailscale HTTPS port the game origin uses (tailnet-only `serve`; also one of Funnel's three allowed ports). */
export const GAME_TAILSCALE_PORT = 8443;

/** How many ports after the preferred one are tried before the system picks a free one. */
const PORT_TRIES = 10;

/**
 * How a phone reaches the game origin, from the address it reached the app at (the request's Host header):
 * - `direct`: an IP address, `localhost`, or any host with an explicit port (this computer, the home network, a
 *   Tailscale 100.x address): the same host name with the game port.
 * - `tailscale`: a `*.ts.net` name without a port (Tailscale `serve` HTTPS): the same name on {@link GAME_TAILSCALE_PORT},
 *   which `tailscale serve` passes to the game port only.
 * - `tunnel`: any other name without a port (a Cloudflare quick tunnel or the user's own Cloudflare hostname): one
 *   Cloudflare address is one origin, so the game gets its own quick tunnel to the game port only. The app's tunnel and
 *   its token are never used for it.
 *
 * @param host - The Host header.
 * @returns The route, or undefined for a host that cannot be read.
 */
export function gameRoute(host: string | undefined): { kind: "direct" | "tailscale"; hostname: string } | { kind: "tunnel" } | undefined {
  const m = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::(\d{1,5}))?$/i.exec((host ?? "").trim());
  if (!m) return undefined;
  const hostname = m[1]!.toLowerCase();
  const bare = hostname.replace(/^\[|\]$/g, "");
  if (m[2] || isIP(bare) || hostname === "localhost") return { kind: "direct", hostname };
  if (hostname.endsWith(".ts.net")) return { kind: "tailscale", hostname };
  return { kind: "tunnel" };
}

/** What the game origin needs to reach a phone that is not on the home network (the tunnel code gives them). */
export interface GameReach {
  /** Turns on `tailscale serve` (or Funnel when the user allowed it) for {@link GAME_TAILSCALE_PORT} → the game port. */
  tailscale?(port: number): Promise<void>;
  /** Starts (once) a Cloudflare quick tunnel to the game port only; resolves with its https origin. */
  tunnel?(port: number): Promise<string>;
}

/** The second HTTP server that serves the registered web builds on their own origin. */
export class WebBuildServer {
  /** The registered builds (the signed-in API registers; this server only reads). */
  readonly builds: WebBuilds;
  private server?: Server;
  private bound = 0;

  /**
   * @param builds - The registry (tests share one).
   * @param reach - How remote phones reach the game port (tests give fakes).
   */
  constructor(builds = new WebBuilds(), private readonly reach: GameReach = {}) {
    this.builds = builds;
  }

  /** @returns The port it listens on, or 0 when it is not running. */
  get port(): number {
    return this.bound;
  }

  /**
   * Starts listening on the same address as KesherAI's own server: the preferred port (default KesherAI's port + 1),
   * the next free one of the few after it, or one the system picks.
   *
   * @param host - "127.0.0.1", or "0.0.0.0" when other devices may connect (like the main server).
   * @param preferred - The port to try first.
   * @returns The port it got.
   */
  async listen(host: string, preferred: number): Promise<number> {
    if (this.server) return this.bound;
    const server = createServer((req, res) => void this.handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain" });
      res.end();
    }));
    // A slow or stalled phone cannot keep sockets open for ever.
    server.requestTimeout = 120_000;
    server.headersTimeout = 30_000;
    const tryPort = (port: number) => new Promise<number>((ok, fail) => {
      const onError = (e: Error) => fail(e);
      server.once("error", onError);
      server.listen({ host, port, exclusive: true }, () => {
        server.off("error", onError);
        ok((server.address() as { port: number }).port);
      });
    });
    let got: number | undefined;
    for (let i = 0; i < PORT_TRIES && got === undefined; i++) {
      const port = preferred + i;
      if (port > 65535) break;
      got = await tryPort(port).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== "EADDRINUSE" && e.code !== "EACCES") throw e;
        return undefined;
      });
    }
    got ??= await tryPort(0);
    this.server = server;
    this.bound = got;
    return got;
  }

  /** Stops the server (open game pages lose their files; the phone registers again on its next tap). */
  async close(): Promise<void> {
    const s = this.server;
    this.server = undefined;
    this.bound = 0;
    if (!s) return;
    s.closeAllConnections?.();
    await new Promise<void>((ok) => s.close(() => ok()));
  }

  /**
   * The game origin for a phone that reached KesherAI at `host` ({@link gameRoute}). Starts the Tailscale or Cloudflare
   * route on the first use.
   *
   * @param host - The request's Host header.
   * @returns The origin, e.g. `http://192.168.1.5:5174` or `https://abc-def.trycloudflare.com`.
   * @throws With `code` 503 when the server is not running or the route cannot be made.
   */
  async origin(host: string | undefined): Promise<string> {
    const fail = (m: string) => Object.assign(new Error(m), { code: 503 });
    if (!this.bound) throw fail("The game server is not running. Restart KesherAI and try again.");
    const r = gameRoute(host);
    if (!r) throw fail("This address cannot open games.");
    if (r.kind === "direct") return `http://${r.hostname}:${this.bound}`;
    if (r.kind === "tailscale") {
      if (!this.reach.tailscale) throw fail("Games through Tailscale are not available here.");
      await this.reach.tailscale(this.bound);
      return `https://${r.hostname}:${GAME_TAILSCALE_PORT}`;
    }
    if (!this.reach.tunnel) throw fail("Games through the internet link are not available here.");
    return (await this.reach.tunnel(this.bound)).replace(/\/+$/, "");
  }

  /**
   * Answers one request: only `GET`/`HEAD` of a registered build's files, its player page, or the redirect to its folder.
   *
   * @param req - The request.
   * @param res - The response.
   */
  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const base: Record<string, string> = { "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-cache" };
    const end = (code: number, extra: Record<string, string> = {}, body = "") => {
      res.writeHead(code, { ...base, "content-type": "text/plain; charset=utf-8", ...extra });
      res.end(req.method === "HEAD" ? undefined : body);
    };
    if (req.method !== "GET" && req.method !== "HEAD") return end(405, { allow: "GET, HEAD" }, "Method not allowed");
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://game.invalid");
    } catch {
      return end(404, {}, "Not found");
    }
    const m = /^\/([0-9a-f]{32})(\/.*)?$/.exec(url.pathname);
    const b = m ? this.builds.get(m[1]!) : undefined;
    if (!m || !b) return end(404, {}, "Not found");
    if (m[2] === undefined) return end(302, { location: `/${b.id}/` });
    let rest: string;
    try {
      rest = decodeURIComponent(m[2].slice(1));
    } catch {
      return end(404, {}, "Not found");
    }
    const headers = { ...base, ...buildHeaders(b.threads) };
    if (rest === "__player") {
      const html = playerPage(b.id, url.searchParams.get("lang") === "en" ? "en" : "he", b.threads);
      res.writeHead(200, { ...headers, "content-type": "text/html; charset=utf-8", "content-security-policy": "frame-ancestors 'self'" });
      res.end(req.method === "HEAD" ? undefined : html);
      return;
    }
    const f = await resolveBuildFile(b.root, rest);
    if (!f) return end(404, {}, "Not found");
    const { type, encoding } = typeOf(f.file);
    const out: Record<string, string> = { ...headers, "content-type": type };
    if (encoding) out["content-encoding"] = encoding;
    else out["accept-ranges"] = "bytes";
    // Ranges are for plain files (a .pck, a video); a pre-compressed file is always sent whole.
    const range = encoding ? undefined : parseRange(req.headers.range, f.size);
    if (range === "invalid") return end(416, { ...out, "content-range": `bytes */${f.size}`, "content-type": "text/plain" });
    const send = (code: number, extra: Record<string, string>, opts?: { start: number; end: number }) => {
      res.writeHead(code, { ...out, ...extra });
      if (req.method === "HEAD") return void res.end();
      const stream = createReadStream(f.file, opts);
      stream.on("error", () => res.destroy());
      res.on("close", () => stream.destroy());
      stream.pipe(res);
    };
    if (range) return send(206, { "content-range": `bytes ${range.start}-${range.end}/${f.size}`, "content-length": String(range.end - range.start + 1) }, range);
    send(200, { "content-length": String(f.size) });
  }
}
