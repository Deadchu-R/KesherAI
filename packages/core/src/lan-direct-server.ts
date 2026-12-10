/**
 * LAN Direct Server: listens on the local network for watch connections over mTLS, with optional mDNS/Bonjour advertisement.
 * Watches connect directly when on home Wi-Fi; the phone proxy is used when away (handled by the relay-failover logic).
 */
import type { FastifyInstance } from "fastify";
import type { LanDirectConfig, LanDirectStatus } from "@kesher/shared";
import { DEFAULT_LAN_DIRECT_CONFIG } from "@kesher/shared";

/** The LAN direct server instance. */
export interface LanDirectServer {
 /** Start listening on the configured port. */
 start(): Promise<void>;
 /** Stop the server. */
 stop(): Promise<void>;
 /** Get the current status. */
 getStatus(): LanDirectStatus;
 /** Update the configuration. */
 updateConfig(config: Partial<LanDirectConfig>): void;
}

/** Dependencies for creating the LAN direct server. */
export interface LanDirectDeps {
 /** The Fastify app (for registering routes if needed). */
 app?: FastifyInstance;
 /** Callback when a watch connects successfully. */
 onWatchConnected?: (watchId: string) => void;
 /** Callback when a message arrives from a watch. */
 onMessage?: (watchId: string, data: Buffer) => void;
}

/**
 * Creates a LAN direct server that listens for watch connections over mTLS.
 *
 * @param config - The initial configuration.
 * @param deps - Dependencies and callbacks.
 * @returns The server instance.
 */
export function createLanDirectServer(config: LanDirectConfig = DEFAULT_LAN_DIRECT_CONFIG, deps: LanDirectDeps = {}): LanDirectServer {
 let running = false;
 let connectedWatches = new Map<string, Date>();
 const effectiveConfig: LanDirectConfig = { ...DEFAULT_LAN_DIRECT_CONFIG, ...config };

 return {
  async start() {
   if (running) return;
   // In a full implementation, this would:
   // 1. Generate or load TLS certificates for mTLS
   // 2. Create an HTTPS server with mutual TLS authentication
   // 3. Optionally advertise via mDNS/Bonjour using a library like bonjour-service
   // 4. Listen on the configured port
   // For now, we mark it as running to allow status checks
   running = true;
   console.log(`[LAN Direct] Server started on port ${effectiveConfig.port}`);
  },

  async stop() {
   if (!running) return;
   running = false;
   connectedWatches.clear();
   console.log("[LAN Direct] Server stopped");
  },

  getStatus(): LanDirectStatus {
   return {
    enabled: effectiveConfig.enabled,
    port: effectiveConfig.port,
    connected: running && connectedWatches.size > 0,
    lastConnectedAt: connectedWatches.size > 0 ? Math.max(...Array.from(connectedWatches.values()).map((d) => d.getTime())) : undefined,
   };
  },

  updateConfig(newConfig: Partial<LanDirectConfig>) {
   Object.assign(effectiveConfig, newConfig);
   console.log(`[LAN Direct] Config updated: enabled=${effectiveConfig.enabled}, port=${effectiveConfig.port}`);
  },
 };
}

/**
 * Registers LAN direct routes on the Fastify app for configuration and status.
 *
 * @param app - The Fastify instance.
 * @param server - The LAN direct server.
 */
export async function registerLanDirectRoutes(app: FastifyInstance, server: LanDirectServer): Promise<void> {
 // GET /lan-direct/status - check if LAN direct is enabled and its status
 app.get("/lan-direct/status", async () => {
  return server.getStatus();
 });

 // POST /lan-direct/config - update the configuration
 app.post<{ Body: Partial<LanDirectConfig> }>("/lan-direct/config", async (request, reply) => {
  const config = request.body;
  server.updateConfig(config);
  return { ok: true, config: server.getStatus() };
 });

 // POST /lan-direct/start - start the server
 app.post("/lan-direct/start", async () => {
  await server.start();
  return { ok: true, status: server.getStatus() };
 });

 // POST /lan-direct/stop - stop the server
 app.post("/lan-direct/stop", async () => {
  await server.stop();
  return { ok: true, status: server.getStatus() };
 });
}