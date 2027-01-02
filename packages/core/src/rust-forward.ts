/**
 * The forwarding hook of the move to Rust (RUST_SPLIT.md, "Release in stages"): the routes of a group whose owner is
 * kesherd are answered by kesherd. It runs as the route's last preHandler, so every check of the server (the auth hook,
 * the app's and the route's own hooks) has already passed; a refused request never reaches it. Checks a route does
 * inside its handler do not run when kesherd answers, so each forwarded route states them (`allow`).
 *
 * Kesherd knows nothing of the caller: it sees the app's token and trusts the request as the app's own. So a request is
 * written anew (method, path, query without the token, JSON body and what the route adds); none of the caller's headers
 * go with it.
 *
 * Off by default: no group lists a route yet, and a group's owner is the app unless the settings say otherwise.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from "fastify";
import { isLoopbackUrl, pickKesherd, type KesherdLink, type KesherdTarget } from "./kesherd-probe.js";

/** A route kesherd answers for its group. */
export interface RustForwardRoute {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** The route's pattern as the app registers it (`/api/x/:id`), without `*`. */
  url: string;
  /**
   * The checks the route's handler makes itself. `hooks`: it makes none, the hooks before it are all. A function: false
   * leaves the request to the handler, which refuses (or serves) it as it does today.
   */
  allow: "hooks" | ((request: FastifyRequest) => boolean | Promise<boolean>);
  /** Headers kesherd's route needs (`x-kesher-…`), values as they are; they are percent-encoded here. */
  headers?: (request: FastifyRequest) => Record<string, string>;
  /** How long to wait for kesherd (default 5 s). */
  timeoutMs?: number;
}

/** A group's forwarded routes. */
export interface RustForwardGroup {
  /** The group's id in `kesherd.owners`. */
  id: string;
  routes: readonly RustForwardRoute[];
}

/** Every group's forwarded routes. A group adds its entry in its own switch task, with its kesherd routes. */
export const RUST_FORWARDS: readonly RustForwardGroup[] = [];

/** What the hook needs of the app. */
export interface RustForwardOptions {
  /** `kesherd.enabled` and `kesherd.owners`, as they are now. */
  settings: () => { enabled: boolean; owners?: Record<string, string> };
  /** Where kesherd is. */
  where: () => { target: KesherdTarget; link?: KesherdLink };
  /** The app's data folder. */
  dataDir: string;
  /** The groups (tests). */
  groups?: readonly RustForwardGroup[];
}

/**
 * The engines kesherd runs are the app's own to ask (kesherd-models-engine.ts): the key, loads and stops never pass a
 * caller's request on. And addresses that open without the remote token, have their own keys or serve guests (auth.ts): their checks are partly
 * the handler's own, so they are never forwarded.
 */
const OWN_KEYS = /^\/api\/(hello|pair|join|guest|watch|engines\/app|quick-[a-z]+|plugin-files|remote-desktop\/decide|(google|copilot|onedrive|mcp)\/callback)(\/|$)/;

/** Whether the address has the pattern's literal parts as written and plain values for its parameters. */
function plainPath(path: string, pattern: string): boolean {
  const got = path.split("/");
  const want = pattern.split("/");
  return (
    got.length === want.length &&
    want.every((part, i) => {
      const value = got[i]!;
      // A value kesherd could read as another path (an encoded slash or dot, an empty part) stays with the app.
      return part.startsWith(":") ? value !== "" && !/^\.{1,2}$|%2e|%2f|%5c|%00|\\|#/i.test(value) : value === part;
    })
  );
}

/** The query without the remote token, which is the app's key and none of kesherd's business. */
function withoutToken(query: string): string {
  const kept = query.split("&").filter((pair) => {
    if (!pair) return false;
    const name = pair.split("=")[0]!.replace(/\+/g, " ");
    try {
      return decodeURIComponent(name) !== "token";
    } catch {
      return false;
    }
  });
  return kept.length ? `?${kept.join("&")}` : "";
}

/** What kesherd said: its answer; `app` when nothing was done there; `unknown` when a change may have been made. */
type Forwarded = { status: number; body: string } | "app" | "unknown";

async function send(request: FastifyRequest, route: RustForwardRoute, o: RustForwardOptions): Promise<Forwarded> {
  const [path = "", ...rest] = request.url.split("?");
  if (!plainPath(path, route.url)) return "app";
  const json = /^application\/json\b/i.test(String(request.headers["content-type"] ?? ""));
  // A body that is not JSON (a file, a form) is not rewritten here.
  if (request.body !== undefined && request.body !== null && !json) return "app";
  const reads = route.method === "GET";
  let url: URL;
  let token: string;
  let headers: Record<string, string>;
  try {
    const { target: byHand, link } = o.where();
    const { target } = await pickKesherd(byHand, link);
    if (!target.token || !isLoopbackUrl(target.url)) return "app";
    token = target.token;
    url = new URL(`${target.url}${path}${withoutToken(rest.join("?"))}`);
    if (url.pathname !== new URL(target.url).pathname.replace(/\/$/, "") + path) return "app";
    const added = Object.entries(route.headers?.(request) ?? {}).filter(([k]) => /^x-kesher-(?!data$)[a-z-]+$/.test(k));
    headers = Object.fromEntries(added.map(([k, v]) => [k, encodeURIComponent(v)]));
  } catch {
    return "app";
  }
  const body = !reads && request.body !== undefined ? JSON.stringify(request.body) : undefined;
  try {
    const r = await fetch(url, {
      method: route.method,
      headers: { ...headers, authorization: `Bearer ${token}`, "x-kesher-data": encodeURIComponent(o.dataDir), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body }),
      // The token goes to the address checked above and no further.
      redirect: "error",
      signal: AbortSignal.timeout(route.timeoutMs ?? 5000),
    });
    // 409: kesherd refused the change (another owner, a newer version); the app must not make it in its place.
    if ((r.status === 200 || r.status === 409) && /^application\/json\b/i.test(r.headers.get("content-type") ?? "")) {
      return { status: r.status, body: await r.text() };
    }
    await r.body?.cancel();
    // Declined (any 4xx, or 501 not ported): nothing was done there.
    return reads || (r.status >= 400 && r.status < 500) || r.status === 501 ? "app" : "unknown";
  } catch (e) {
    // Nobody listened: the request never left.
    return reads || (e as { cause?: { code?: string } }).cause?.code === "ECONNREFUSED" ? "app" : "unknown";
  }
}

/** The hook of one route. */
function forwarder(group: string, route: RustForwardRoute, owned: ReadonlySet<string>, o: RustForwardOptions): preHandlerAsyncHookHandler {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    // Turning the main toggle off gives the group back at once; a new owner counts from the next start.
    if (request.method !== route.method || !owned.has(group) || !o.settings().enabled) return;
    if (route.allow !== "hooks" && !(await route.allow(request))) return;
    const answer = await send(request, route, o);
    if (answer === "app") return;
    if (answer === "unknown") return reply.code(502).send({ error: "The new engine did not answer, so it is not known whether the change was saved. Check and try again." });
    return reply.code(answer.status).type("application/json; charset=utf-8").send(answer.body);
  };
}

/**
 * Adds the forwarding to the routes the groups list. Call it before the routes are registered. Who owns a group is read
 * once, here; a route of a group that is the app's gets no hook at all.
 *
 * @param app - The server.
 * @param o - Settings, where kesherd is and the data folder.
 * @throws Error when a group lists a route that may not be forwarded, or two list the same one.
 */
export function installRustForward(app: FastifyInstance, o: RustForwardOptions): void {
  const start = o.settings();
  const owned = new Set(Object.entries(start.enabled ? (start.owners ?? {}) : {}).flatMap(([id, owner]) => (owner === "kesherd" ? [id] : [])));
  const listed = new Map<string, { group: string; route: RustForwardRoute }>();
  for (const group of o.groups ?? RUST_FORWARDS) {
    for (const route of group.routes) {
      const key = `${route.method} ${route.url}`;
      // Checked for every group, owned or not, so a wrong entry fails on every start and in the tests.
      if (!/^\/api\/[\w.:/-]+$/.test(route.url) || OWN_KEYS.test(route.url)) throw new Error(`rust-forward: ${key} may not be forwarded.`);
      if (listed.has(key)) throw new Error(`rust-forward: ${key} is listed twice.`);
      listed.set(key, { group: group.id, route });
    }
  }
  if (![...listed.values()].some((l) => owned.has(l.group))) return;
  app.addHook("onRoute", (options) => {
    for (const method of [options.method].flat()) {
      const entry = listed.get(`${method} ${options.url}`);
      if (!entry || !owned.has(entry.group)) continue;
      // Last of the route's own preHandlers, after the app's: nothing that refuses runs later.
      options.preHandler = [...[options.preHandler ?? []].flat(), forwarder(entry.group, entry.route, owned, o)];
    }
  });
}
