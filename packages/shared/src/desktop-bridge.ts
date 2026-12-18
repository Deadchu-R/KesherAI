/**
 * Mode B (LAN hybrid) desktop bridge protocol: the phone agent pairs with the desktop daemon by QR code, the daemon
 * streams pruned UI trees as AG-UI events over an mTLS WebSocket or SSE link, and every risky action stops at a
 * server-side approval interrupt before it runs.
 *
 * This file holds the pure, transport-free parts (no Node or DOM imports) so the phone, the web app and the tests share
 * them. The Rust daemon in apps/desktop-daemon mirrors the same wire format.
 *
 * @packageDocumentation
 */

/** Wire version of the pairing QR and the AG-UI events. */
export const DESKTOP_BRIDGE_VERSION = 1;

/** QR URI scheme the daemon shows and the phone scans. */
export const PAIRING_SCHEME = "kesher-daemon:";

/** What the daemon puts in the pairing QR. */
export interface PairingOffer {
  /** LAN host (IPv4, IPv6 without brackets, or a .local name). */
  host: string;
  port: number;
  /** SHA-256 of the daemon's self-signed TLS certificate, 64 lowercase hex chars. The phone pins it. */
  certSha256: string;
  /** One-time code; the phone sends it once with its own client certificate so the daemon can pin that in turn. */
  code: string;
  /** Unix ms after which the code is refused. */
  expiresAt: number;
}

const HEX64 = /^[0-9a-f]{64}$/;
const CODE = /^[A-Za-z0-9]{6,32}$/;
const HOST = /^[A-Za-z0-9.:-]{1,253}$/;

/** Normalizes a fingerprint written as `AB:CD:..` or plain hex to 64 lowercase hex chars ("" if it is not one). */
export function normalizeFingerprint(fp: string): string {
  const hex = fp.replace(/[:\s]/g, "").toLowerCase();
  return HEX64.test(hex) ? hex : "";
}

/** Compares two certificate fingerprints in constant time (for equal lengths). An invalid one never matches. */
export function fingerprintMatches(pinned: string, presented: string): boolean {
  const a = normalizeFingerprint(pinned);
  const b = normalizeFingerprint(presented);
  if (!a || !b) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Builds the pairing URI that goes into the QR code. Throws on an offer the phone would refuse. */
export function pairingUri(offer: PairingOffer): string {
  const fp = normalizeFingerprint(offer.certSha256);
  if (!fp) throw new Error("certSha256 must be a SHA-256 hex fingerprint");
  if (!HOST.test(offer.host)) throw new Error("bad host");
  if (!Number.isInteger(offer.port) || offer.port < 1 || offer.port > 65535) throw new Error("bad port");
  if (!CODE.test(offer.code)) throw new Error("code must be 6-32 letters or digits");
  const q = new URLSearchParams({
    v: String(DESKTOP_BRIDGE_VERSION),
    h: offer.host,
    p: String(offer.port),
    fp,
    c: offer.code,
    e: String(Math.floor(offer.expiresAt)),
  });
  return `${PAIRING_SCHEME}//pair?${q.toString()}`;
}

/** Why a scanned QR was refused. */
export type PairingRefusal = "not-pairing" | "version" | "bad-field" | "expired";

/** Parses a scanned pairing URI. Returns the offer, or why it was refused. */
export function parsePairingUri(uri: string, now: number): { ok: true; offer: PairingOffer } | { ok: false; why: PairingRefusal } {
  const prefix = `${PAIRING_SCHEME}//pair?`;
  if (!uri.startsWith(prefix)) return { ok: false, why: "not-pairing" };
  const q = new URLSearchParams(uri.slice(prefix.length));
  if (q.get("v") !== String(DESKTOP_BRIDGE_VERSION)) return { ok: false, why: "version" };
  const host = q.get("h") ?? "";
  const port = Number(q.get("p"));
  const certSha256 = normalizeFingerprint(q.get("fp") ?? "");
  const code = q.get("c") ?? "";
  const expiresAt = Number(q.get("e"));
  if (!HOST.test(host) || !Number.isInteger(port) || port < 1 || port > 65535 || !certSha256 || !CODE.test(code) || !Number.isFinite(expiresAt)) {
    return { ok: false, why: "bad-field" };
  }
  if (now >= expiresAt) return { ok: false, why: "expired" };
  return { ok: true, offer: { host, port, certSha256, code, expiresAt } };
}

/** One node of a desktop accessibility (UI Automation) tree. */
export interface UiNode {
  id: string;
  role: string;
  name?: string;
  text?: string;
  /** [x, y, width, height] in screen pixels. */
  bounds?: [number, number, number, number];
  enabled?: boolean;
  focusable?: boolean;
  clickable?: boolean;
  offscreen?: boolean;
  children?: UiNode[];
}

/** Limits for {@link pruneUiTree}. */
export interface PruneOptions {
  maxDepth: number;
  maxNodes: number;
  /** Longest name or text kept (longer ones are cut and end with "…"). */
  maxText: number;
}

export const DEFAULT_PRUNE: PruneOptions = { maxDepth: 24, maxNodes: 400, maxText: 120 };

const INTERACTIVE_ROLES = new Set(["button", "link", "edit", "textbox", "checkbox", "radio", "combobox", "menuitem", "tab", "listitem", "slider", "treeitem"]);

function clip(s: string | undefined, max: number): string | undefined {
  if (!s) return undefined;
  const t = s.replace(/\s+/g, " ").trim();
  if (!t) return undefined;
  return t.length > max ? `${t.slice(0, Math.max(0, max - 1))}…` : t;
}

function interesting(n: UiNode): boolean {
  return Boolean(n.clickable || n.focusable || INTERACTIVE_ROLES.has(n.role.toLowerCase()) || n.name?.trim() || n.text?.trim());
}

function hidden(n: UiNode): boolean {
  return Boolean(n.offscreen) || (n.bounds !== undefined && (n.bounds[2] <= 0 || n.bounds[3] <= 0));
}

/**
 * Prunes a UI tree before it goes over the wire: drops hidden and offscreen nodes, lifts the children of empty wrapper
 * nodes into their parent, cuts long text, and stops at maxDepth / maxNodes (the model sees what it can act on, not
 * every pane and group).
 */
export function pruneUiTree(root: UiNode, opts: PruneOptions = DEFAULT_PRUNE): { tree: UiNode | null; kept: number; dropped: number } {
  let kept = 0;
  const walk = (n: UiNode, depth: number): UiNode[] => {
    if (hidden(n) || depth > opts.maxDepth) return [];
    const kids: UiNode[] = [];
    for (const c of n.children ?? []) kids.push(...walk(c, depth + 1));
    // Children are walked first, so at the cap a parent is dropped and its kept children lift up (the count stays true).
    if (!interesting(n) || kept >= opts.maxNodes) return kids;
    kept++;
    const out: UiNode = { id: n.id, role: n.role };
    const name = clip(n.name, opts.maxText);
    const text = clip(n.text, opts.maxText);
    if (name) out.name = name;
    if (text && text !== name) out.text = text;
    if (n.bounds) out.bounds = n.bounds;
    if (n.enabled === false) out.enabled = false;
    if (n.clickable) out.clickable = true;
    if (n.focusable) out.focusable = true;
    if (kids.length) out.children = kids;
    return [out];
  };
  const top = walk(root, 0);
  let tree: UiNode | null = null;
  if (top.length === 1) tree = top[0] ?? null;
  else if (top.length > 1) {
    tree = { id: root.id, role: root.role, children: top };
    kept++;
  }
  return { tree, kept, dropped: Math.max(0, countNodes(root) - kept) };
}

function countNodes(n: UiNode): number {
  return 1 + (n.children ?? []).reduce((s, c) => s + countNodes(c), 0);
}

/** An action the phone agent asks the desktop to do. */
export type DesktopAction =
  | { kind: "click"; nodeId: string }
  | { kind: "scroll"; nodeId: string; dy: number }
  | { kind: "type"; nodeId: string; text: string }
  | { kind: "key"; key: string }
  | { kind: "launch"; app: string };

/** Actions that read or move around run at once; ones that write, send keys or start apps wait for approval. */
export function needsApproval(a: DesktopAction): boolean {
  return a.kind === "type" || a.kind === "key" || a.kind === "launch";
}

/** The AG-UI events this bridge uses (a subset of the AG-UI protocol's event types). */
export type AgUiEvent =
  | { type: "RUN_STARTED"; threadId: string; runId: string }
  | { type: "STATE_SNAPSHOT"; snapshot: { ui: UiNode | null } }
  | { type: "TOOL_CALL_START"; toolCallId: string; toolCallName: "desktop_action" }
  | { type: "TOOL_CALL_ARGS"; toolCallId: string; delta: string }
  | { type: "TOOL_CALL_END"; toolCallId: string }
  | { type: "RUN_FINISHED"; threadId: string; runId: string; outcome?: "success" | "interrupt"; interrupt?: ApprovalInterrupt }
  | { type: "RUN_ERROR"; message: string; code?: string };

const EVENT_TYPES = new Set(["RUN_STARTED", "STATE_SNAPSHOT", "TOOL_CALL_START", "TOOL_CALL_ARGS", "TOOL_CALL_END", "RUN_FINISHED", "RUN_ERROR"]);

/** One SSE frame for an event (the same JSON goes in a WebSocket text message). */
export function encodeSse(e: AgUiEvent): string {
  return `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`;
}

/** Parses one WebSocket message or SSE `data:` line. Returns null for anything that is not a known event. */
export function parseAgUiEvent(json: string): AgUiEvent | null {
  try {
    const v: unknown = JSON.parse(json);
    if (v && typeof v === "object" && EVENT_TYPES.has((v as { type?: string }).type ?? "")) return v as AgUiEvent;
  } catch {
    // not JSON
  }
  return null;
}

/** What the run stops with when an action waits for the user. */
export interface ApprovalInterrupt {
  id: string;
  reason: "approval";
  action: DesktopAction;
  expiresAt: number;
}

type Pending = { action: DesktopAction; expiresAt: number; state: "waiting" | "approved" | "denied" | "used" };

/**
 * Server-side approval gate. The daemon (not the phone) asks it before running an action; an action that needs approval
 * runs only after {@link ApprovalGate.resolve} approved it, only once, and only before it expires. A phone that skips
 * the dialog still cannot make the daemon run it.
 */
export class ApprovalGate {
  private pending = new Map<string, Pending>();
  private next = 0;

  /** @param ttlMs how long an interrupt waits for an answer. @param newId makes interrupt ids (tests pass their own). */
  constructor(private ttlMs = 120_000, private newId: () => string = () => `apr-${++this.next}`) {}

  /** Proposes an action: `run` now, or `interrupt` (end the run with this interrupt and wait). */
  propose(action: DesktopAction, now: number): { status: "run" } | { status: "interrupt"; interrupt: ApprovalInterrupt } {
    if (!needsApproval(action)) return { status: "run" };
    this.sweep(now);
    const id = this.newId();
    const expiresAt = now + this.ttlMs;
    this.pending.set(id, { action, expiresAt, state: "waiting" });
    return { status: "interrupt", interrupt: { id, reason: "approval", action, expiresAt } };
  }

  /** Records the user's answer. False if the id is unknown, expired or already answered. */
  resolve(id: string, approve: boolean, now: number): boolean {
    const p = this.pending.get(id);
    if (!p || p.state !== "waiting" || now >= p.expiresAt) return false;
    p.state = approve ? "approved" : "denied";
    return true;
  }

  /** Takes an approved action to run it (once). Null if it was not approved, expired or already taken. */
  take(id: string, now: number): DesktopAction | null {
    const p = this.pending.get(id);
    if (!p || p.state !== "approved" || now >= p.expiresAt) return null;
    p.state = "used";
    this.pending.delete(id);
    return p.action;
  }

  /** Number of actions still waiting for an answer. */
  waiting(now: number): number {
    this.sweep(now);
    let n = 0;
    for (const p of this.pending.values()) if (p.state === "waiting") n++;
    return n;
  }

  private sweep(now: number): void {
    for (const [id, p] of this.pending) if (now >= p.expiresAt || p.state === "denied") this.pending.delete(id);
  }
}
