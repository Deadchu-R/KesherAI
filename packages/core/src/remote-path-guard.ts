/**
 * A request from another device may not name a path on a third computer (see network-path.ts in @kesher/agent): every
 * route is covered here, before its handler looks at the path. Requests made on this computer are not limited, so
 * network folders keep working there.
 */
import { isAbsolute } from "node:path";
import { isNetworkPath, leadsToNetwork } from "@kesher/agent";
import type { FastifyInstance } from "fastify";
import { isLocalRequest } from "./request-origin.js";

/** Names under which requests carry paths: `file`, `codeFolder`, `modelPath`, `folders`, `workspace_root`, … */
const PATH_KEY = /(path|file|folder|dir|root|cwd|target|repo|source|worktree|workspace|project|parent|dest)s?$/i;

/** The strings a request carries under a path's name, however deep. */
function paths(value: unknown, named: boolean, out: string[], depth = 0): string[] {
  if (typeof value === "string") {
    if (named) out.push(value);
  } else if (depth < 8 && Array.isArray(value)) {
    for (const v of value) paths(v, named, out, depth + 1);
  } else if (depth < 8 && value && typeof value === "object" && !ArrayBuffer.isView(value)) {
    for (const [k, v] of Object.entries(value)) paths(v, PATH_KEY.test(k), out, depth + 1);
  }
  return out;
}

/** Adds the check to every route of the app. */
export function registerRemotePathGuard(app: FastifyInstance): void {
  app.addHook("preValidation", async (request, reply) => {
    if (isLocalRequest(request)) return;
    const given = [request.query, request.params, request.body].flatMap((v) => paths(v, false, []));
    for (const p of given) {
      if (isNetworkPath(p) || (isAbsolute(p) && (await leadsToNetwork(p)))) {
        return reply.code(400).send({ error: "That path is on another computer, so it can only be used on this computer itself." });
      }
    }
  });
}
