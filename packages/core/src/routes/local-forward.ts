import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";

/** Request headers that stay here: this connection's own, and the ones that would tell the other server who asked. */
const NOT_SENT = ["connection", "keep-alive", "proxy-connection", "upgrade", "expect", "origin", "referer", "cookie", "authorization"];
/** Answer headers that belong to the connection to the other server. */
const NOT_RETURNED = ["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade"];
/** How long the other server may stay silent. */
const SILENCE_MS = 300_000;

/** The headers without the ones named in `drop` or in their own `connection` header. */
function without(headers: IncomingHttpHeaders, drop: string[]): IncomingHttpHeaders {
  const named = String(headers.connection ?? "").toLowerCase().split(",").map((h) => h.trim());
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !drop.includes(name) && !named.includes(name)));
}

/**
 * Serves a web server of this computer under `prefix` (every method but WebSocket, bodies streamed both ways).
 * It uses Node's own HTTP client, so nothing extra is loaded when KesherAI starts.
 *
 * @param app - Fastify instance.
 * @param prefix - Where it is served, e.g. "/comfy-ui".
 * @param upstream - The server's address, read at each request. The request never changes its host.
 * @param preHandler - Checks run before a request is passed on.
 */
export async function forwardToLocal(
  app: FastifyInstance,
  prefix: string,
  upstream: () => string,
  preHandler: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>,
): Promise<void> {
  await app.register(async (scope) => {
    // The body is passed on as it arrives, never read or parsed here.
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", (_req, payload, done) => done(null, payload));

    const handler = (req: FastifyRequest, reply: FastifyReply) => {
      const base = new URL(upstream());
      // Everything after the first path segment (the prefix), with "." and ".." resolved.
      const rest = req.url.replace(/^\/[^/?]*/, "");
      const target = new URL(`http://local${rest.startsWith("/") ? "" : "/"}${rest}`);
      const out = httpRequest({
        hostname: base.hostname.replace(/^\[|\]$/g, ""),
        port: base.port,
        method: req.method,
        path: target.pathname + target.search,
        headers: { ...without(req.headers, NOT_SENT), host: base.host },
        timeout: SILENCE_MS,
      });
      out.on("timeout", () => out.destroy(Object.assign(new Error("No answer in time."), { statusCode: 504 })));
      out.on("error", (err: Error & { statusCode?: number }) => {
        if (!reply.sent) void reply.code(err.statusCode ?? 502).send({ error: err.message });
      });
      out.on("response", (res) => {
        const headers = without(res.headers, NOT_RETURNED);
        // A redirect to a path of that server stays under the prefix.
        if (headers.location?.startsWith("/") && !headers.location.startsWith("//")) headers.location = prefix + headers.location;
        void reply.code(res.statusCode ?? 502).headers(headers).send(res);
      });
      // A browser that goes away ends the request to the other server too.
      reply.raw.on("close", () => {
        if (!reply.raw.writableFinished) out.destroy();
      });
      if (req.body && req.method !== "GET" && req.method !== "HEAD") (req.body as NodeJS.ReadableStream).pipe(out);
      else out.end();
      return reply;
    };

    for (const url of [prefix, `${prefix}/`, `${prefix}/*`]) {
      scope.route({ method: ["DELETE", "GET", "HEAD", "PATCH", "POST", "PUT", "OPTIONS"], url, preHandler, handler });
    }
  });
}
