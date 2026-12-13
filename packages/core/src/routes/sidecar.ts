/**
 * The Go tsnet sidecar's two routes (docs/guides/sidecar-tsnet.md): whether the program is on this computer, and a
 * one-time code for a QR. The code stands for a device key issued here — never the shared token — works for ten
 * minutes, and only for the first phone that scans it. Only this computer may call these routes.
 */
import type { FastifyInstance } from "fastify";
import { isLocalRequest } from "../auth.js";
import type { DeviceKeys } from "../device-keys.js";
import { Sidecar, sidecarBinary, type SidecarPair, type SidecarState } from "../sidecar.js";

/** What the routes need from the server. */
export interface SidecarRouteDeps {
  /** Mints the device key a code stands for. */
  deviceKeys: DeviceKeys;
  /** Where the sidecar keeps its tsnet profile, its codes and admin.json. */
  dir: string;
  /** This server's own address, so the sidecar's tunnel leads back here. */
  core: () => string;
}

/** The sidecar this process holds: started the first time a code is asked for, stopped with the server. */
let handle: Sidecar | null = null;
let starting: Promise<Sidecar | null> | null = null;

/**
 * The running sidecar, started on the first code and reused after that (one tsnet node, not one per QR).
 *
 * @param deps - Where it runs and what its tunnel leads to.
 * @returns The sidecar, or `null` when this computer has no sidecar built.
 */
async function runningSidecar(deps: SidecarRouteDeps): Promise<Sidecar | null> {
  if (handle) return handle;
  if (starting) return starting;
  const bin = sidecarBinary();
  if (!bin) return null;
  starting = Sidecar.start({ bin, dir: deps.dir, core: deps.core() })
    .then((s) => {
      handle = s;
      starting = null;
      return s;
    })
    .catch(() => null);
  return starting;
}

/**
 * Registers the sidecar's routes: `GET /api/sidecar` says whether it is here, `POST /api/sidecar/pair` mints the
 * one-time code the QR shows.
 *
 * @param app - The server.
 * @param deps - The device keys, the sidecar's folder and this server's address.
 */
export async function sidecarRoutes(app: FastifyInstance, deps: SidecarRouteDeps): Promise<void> {
  app.addHook("onClose", async () => {
    handle?.stop();
    handle = null;
    starting = null;
  });

  app.get("/api/sidecar", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Only available on this computer" });
    const state: SidecarState = sidecarBinary() ? { available: true } : { available: false };
    return state;
  });

  app.post("/api/sidecar/pair", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send({ error: "Only available on this computer" });
    const sidecar = await runningSidecar(deps);
    if (!sidecar) return reply.code(503).send({ error: "The sidecar is not built on this computer" });
    const key = await deps.deviceKeys.issue("Phone (QR sidecar)");
    const pair: SidecarPair | null = await sidecar.pair(key);
    if (!pair) return reply.code(502).send({ error: "The sidecar did not answer" });
    return pair;
  });
}
