/**
 * Watch pairing and the watch's own API (watch-tokens.ts; Settings → Phone → Watches):
 * - On this computer: open a pairing code (`POST /api/watch/pair`, shown as digits and a QR code), cancel it, list the
 *   paired watches, and "Revoke watch" (one or all; revoking also works from a paired phone).
 * - From the watch (no key yet): `POST /api/watch/redeem` {code, device} trades the code for its token, once. Only on
 *   the home network or Tailscale, never through the public internet link.
 * - With a watch token (auth.ts lets it reach only these): `GET /api/watch/approvals` (short titles and risk only, never
 *   the step's text) and `POST /api/watch/approvals/:conv/:request/approve|deny`. A high-risk approval can only be
 *   denied from here; its yes stays on the phone.
 */
import type { FastifyInstance } from "fastify";
import { hostname } from "node:os";
import { isLocalRequest } from "../auth.js";
import { watchRisk, type WatchTokens } from "../watch-tokens.js";

/** One waiting approval, as the routes read it (conversations.ts `pendingApprovals`). */
export interface WatchPendingApproval {
  conversationId: string;
  title: string;
  requestId: string;
  tool: string;
  reason: string;
  why?: string[];
  at: string;
}

/** What the watch routes need from the server. */
export interface WatchPairingDeps {
  /** The paired watches. */
  tokens: WatchTokens;
  /** Whether remote access is on (pairing needs it). */
  remoteEnabled: () => boolean;
  /** The server's port, for the QR code. */
  port: () => number;
  /** The approvals waiting in this computer's chats. */
  approvals: () => WatchPendingApproval[];
  /** The request ids of waiting browser/computer steps (always high-risk). */
  controlIds: () => Set<string>;
  /** Answers one approval; false when it is no longer waiting. */
  answer: (conversationId: string, requestId: string, decision: "allow" | "deny") => Promise<boolean>;
  /**
   * Whether the phone's gate (Settings > Phone > block high-risk approvals) refuses a yes to this waiting step from
   * another device. A watch is never looser than a phone, so it is asked too (a Deny always goes through).
   */
  phoneBlocked?: (conversationId: string, requestId: string) => boolean;
}

const ONLY_HERE = { error: "Only available on this computer" };

/**
 * Registers the watch pairing routes.
 *
 * @param app - Fastify instance (the remote auth hook is already registered).
 * @param d - The watch tokens and the approvals.
 */
export async function watchPairingRoutes(app: FastifyInstance, d: WatchPairingDeps): Promise<void> {
  await d.tokens.load();

  /** The waiting approvals with their risk for a watch, oldest first. */
  const pending = () => {
    const control = d.controlIds();
    return d.approvals().map((a) => ({ ...a, risk: watchRisk({ tool: a.tool, reason: a.reason, ...(a.why ? { why: a.why } : {}), control: control.has(a.requestId) }) }));
  };

  app.post("/api/watch/pair", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send(ONLY_HERE);
    if (!d.remoteEnabled()) return reply.code(409).send({ error: "Remote access is off on this computer." });
    const { code, expiresAt } = d.tokens.startPairing();
    // What the QR code carries: no key, only the one-time code and where to send it.
    const qr = JSON.stringify({ v: 1, k: "kesher-watch", code, port: d.port(), computer: hostname() });
    return { code, expiresAt, qr };
  });

  app.delete("/api/watch/pair", async (req, reply) => {
    if (!isLocalRequest(req)) return reply.code(403).send(ONLY_HERE);
    d.tokens.cancelPairing();
    return { ok: true };
  });

  app.post<{ Body: { code?: string; device?: string } }>("/api/watch/redeem", async (req, reply) => {
    if (!d.remoteEnabled()) return reply.code(409).send({ error: "Remote access is off on this computer." });
    if (req.headers["cf-connecting-ip"] !== undefined || req.headers["tailscale-funnel-request"] !== undefined) return reply.code(403).send({ error: "Pair the watch on the same network." });
    const r = await d.tokens.redeem(String(req.body?.code ?? ""), String(req.body?.device ?? "Watch"));
    if (!r) return reply.code(401).send({ error: "Wrong or expired pairing code." });
    return { id: r.id, token: r.token, computer: hostname() };
  });

  app.get("/api/watch/devices", async () => ({ watches: await d.tokens.watches() }));

  /** "Revoke watch": its token stops working at once. */
  app.delete<{ Params: { id: string } }>("/api/watch/devices/:id", async (req, reply) => {
    if (!(await d.tokens.revoke(req.params.id))) return reply.code(404).send({ error: "No such watch" });
    return { ok: true };
  });

  app.delete("/api/watch/devices", async () => {
    await d.tokens.revokeAll();
    return { ok: true };
  });

  app.get("/api/watch/approvals", async () => ({
    approvals: pending().map((a) => ({ conversationId: a.conversationId, requestId: a.requestId, title: a.title.slice(0, 60), tool: a.tool.slice(0, 40), risk: a.risk, at: a.at })),
  }));

  app.post<{ Params: { conv: string; request: string; action: string } }>("/api/watch/approvals/:conv/:request/:action", async (req, reply) => {
    const { conv, request, action } = req.params;
    if (action !== "approve" && action !== "deny") return reply.code(404).send({ error: "Not found" });
    const a = pending().find((p) => p.conversationId === conv && p.requestId === request);
    if (!a) return reply.code(410).send({ error: "Already answered", answered: true });
    if (action === "approve" && a.risk === "high") return reply.code(403).send({ error: "Approve this one on the phone." });
    if (action === "approve" && d.phoneBlocked?.(conv, request)) return reply.code(403).send({ error: "Approve this one on the phone." });
    if (!(await d.answer(conv, request, action === "approve" ? "allow" : "deny"))) return reply.code(410).send({ error: "Already answered", answered: true });
    return { ok: true };
  });
}
