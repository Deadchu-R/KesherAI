/**
 * The MCP and tool-call authorization gateway (task r-20261205-143): a tool call runs only with a request-scoped
 * capability token, minted by this computer for exactly that call.
 *
 * - **Token:** `payload.signature` (both base64url). The payload is JSON {@link CapabilityClaims}: the tool, a SHA-256
 *   of its arguments (canonical JSON, keys sorted), the workspace root, an expiry and a single-use nonce. It is signed
 *   with Ed25519 (node:crypto; the raw-key handling is shared with parts-manifest.ts) under a domain prefix, so a token
 *   for another purpose never verifies here.
 * - **Gateway:** {@link CapabilityGateway.authorize} checks, in order: the shape, the signature, the fields, the expiry,
 *   that the call's tool and argument hash are the signed ones, that the token's workspace root is the one the gateway
 *   serves (when given), that every path argument resolves inside the workspace root (after `..`, absolute paths and
 *   symlinks, by the agent's `resolveInWorkspace`), and finally spends the nonce (one synchronous check-and-set,
 *   saved before "ok"). Anything else is refused with a reason; nothing is ever thrown at the caller.
 *
 * Which side runs: this TypeScript gateway. A Rust version was planned, but the repo has no Ed25519 or SHA-256 crate
 * locked (native/, packages/companion/native, tools/kesher-disk-scan) and builds are offline, so it waits for that
 * dependency to be approved. The rules here are the reference for it.
 */
import { createHash, createPublicKey, randomBytes, sign, verify, type KeyObject } from "node:crypto";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { resolveInWorkspace } from "@kesher/agent";
import { ed25519PrivateKey, ed25519PublicKey } from "./parts-manifest.js";

/** The signed fields of one capability token. */
export interface CapabilityClaims {
  v: 1;
  /** The tool's full name (for MCP tools the agent's name, e.g. `mcp__server__tool`). */
  tool: string;
  /** SHA-256 (hex) of the arguments' canonical JSON ({@link argsHash}). */
  args: string;
  /** The absolute workspace root every path argument must stay inside. */
  root: string;
  /** When the token stops working (ms since 1970). */
  exp: number;
  /** The single-use nonce (16 random bytes, base64url). */
  nonce: string;
}

/** Why a call was refused (or "ok"). */
export type GatewayResult =
  | { ok: true; claims: CapabilityClaims }
  | { ok: false; reason: "malformed" | "bad-signature" | "expired" | "tool-mismatch" | "args-mismatch" | "root-mismatch" | "path-outside" | "replayed" | "store-error"; detail?: string };

/** One tool call as the gateway sees it. */
export interface ToolCall {
  tool: string;
  args: unknown;
}

const DOMAIN = "kesher-capability-v1.";
/** Default token lifetime: one call, so short. */
export const CAPABILITY_TTL_MS = 60_000;
const MAX_TOKEN = 8192;

/**
 * The canonical JSON of a value: object keys sorted at every level, `undefined` members left out (as JSON does).
 *
 * @param value - Any JSON-like value.
 * @returns The canonical text.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? "null" : canonicalJson(v))).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

/**
 * The hash a token binds a call's arguments with.
 *
 * @param args - The tool's arguments.
 * @returns SHA-256 hex of {@link canonicalJson}.
 */
export function argsHash(args: unknown): string {
  return createHash("sha256").update(canonicalJson(args ?? {})).digest("hex");
}

/** Argument names that hold a path (compared case-insensitively). */
const PATH_KEYS = new Set(["path", "paths", "file", "files", "filepath", "filename", "dir", "directory", "folder", "cwd", "root", "workdir", "target", "source", "src", "dest", "destination", "uri"]);

/** Whether an argument name holds a path: a known name, or one ending in path/file/dir/folder. */
function isPathKey(key: string): boolean {
  const k = key.toLowerCase().replace(/[-_]/g, "");
  return PATH_KEYS.has(k) || /(path|paths|file|files|dir|directory|folder)$/.test(k);
}

/**
 * Collects the path arguments of a call: string values (or arrays of strings) under a path-like name, at any depth.
 * A `file://` URL counts as its path; other URLs (http:, https:, …) are not paths.
 *
 * @param args - The tool's arguments.
 * @param extraKeys - More argument names to treat as paths (exact names).
 * @returns The path strings found.
 */
export function pathArguments(args: unknown, extraKeys: readonly string[] = []): string[] {
  const out: string[] = [];
  const extra = new Set(extraKeys);
  const take = (v: unknown): void => {
    if (typeof v === "string") {
      if (/^file:/i.test(v)) {
        try {
          out.push(decodeURIComponent(new URL(v).pathname.replace(/^\/([A-Za-z]:)/, "$1")));
        } catch {
          out.push(v);
        }
      } else if (!/^[a-z][a-z0-9+.-]+:\/\//i.test(v)) out.push(v);
    } else if (Array.isArray(v)) for (const x of v) take(x);
  };
  const walk = (v: unknown, depth: number): void => {
    if (depth > 20 || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const x of v) walk(x, depth + 1);
      return;
    }
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (isPathKey(k) || extra.has(k)) take(x);
      walk(x, depth + 1);
    }
  };
  walk(args, 0);
  return out;
}

/**
 * Mints capability tokens with this computer's Ed25519 key.
 */
export class CapabilityMinter {
  private constructor(
    private readonly key: KeyObject,
    /** The raw 32-byte public key, base64url (give it to the gateway). */
    readonly publicKey: string,
    private readonly now: () => number,
  ) {}

  /**
   * A minter from a raw 32-byte seed.
   *
   * @param seed - The seed (keep it secret; it never leaves this computer).
   * @param now - The clock (tests move it).
   * @returns The minter.
   */
  static fromSeed(seed: Uint8Array, now: () => number = Date.now): CapabilityMinter {
    const key = ed25519PrivateKey(seed);
    const spki = createPublicKey(key).export({ format: "der", type: "spki" });
    return new CapabilityMinter(key, spki.subarray(spki.length - 32).toString("base64url"), now);
  }

  /**
   * Loads the seed from a file in the data folder, or makes one (mode 0600) when it is missing or broken.
   *
   * @param file - The key file.
   * @param now - The clock.
   * @returns The minter.
   */
  static async fromFile(file: string, now: () => number = Date.now): Promise<CapabilityMinter> {
    const raw = await readFile(file, "utf8").catch(() => "");
    let seed = Buffer.from(raw.trim(), "base64url");
    if (seed.length !== 32) {
      seed = randomBytes(32);
      const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
      await writeFile(tmp, seed.toString("base64url"), { encoding: "utf8", mode: 0o600 });
      await rename(tmp, file);
    }
    return CapabilityMinter.fromSeed(seed, now);
  }

  /**
   * Mints a token for exactly one call.
   *
   * @param call - The tool and its arguments.
   * @param workspaceRoot - The absolute folder its paths must stay inside.
   * @param ttlMs - How long it works (default {@link CAPABILITY_TTL_MS}).
   * @returns The token and its claims.
   * @throws Error when the root is not absolute.
   */
  mint(call: ToolCall, workspaceRoot: string, ttlMs = CAPABILITY_TTL_MS): { token: string; claims: CapabilityClaims } {
    if (!isAbsolute(workspaceRoot)) throw new Error("workspace_root must be an absolute path");
    const claims: CapabilityClaims = { v: 1, tool: call.tool, args: argsHash(call.args), root: workspaceRoot, exp: this.now() + ttlMs, nonce: randomBytes(16).toString("base64url") };
    const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
    const sig = sign(null, Buffer.from(DOMAIN + payload), this.key).toString("base64url");
    return { token: `${payload}.${sig}`, claims };
  }
}

/** Options of a {@link CapabilityGateway}. */
export interface GatewayOptions {
  /** The minter's raw public key, base64url. */
  publicKey: string;
  /** When set, a token must name exactly this workspace root. */
  workspaceRoot?: string;
  /** A JSON file that keeps spent nonces across restarts; absent: memory only. */
  nonceFile?: string;
  /** More argument names that hold paths. */
  pathKeys?: readonly string[];
  /** The clock (tests move it). */
  now?: () => number;
}

/**
 * Verifies capability tokens and decides whether a call may run (see the file's notes).
 */
export class CapabilityGateway {
  private readonly key: KeyObject;
  private readonly now: () => number;
  /** Spent nonce → its token's expiry (kept until then; a later use is expired anyway). */
  private readonly spent = new Map<string, number>();
  private ready?: Promise<void>;
  private writing: Promise<void> = Promise.resolve();

  /**
   * @param o - The public key, the expected root, the nonce file, extra path names and the clock.
   * @throws Error when the public key is not 32 bytes.
   */
  constructor(private readonly o: GatewayOptions) {
    this.key = ed25519PublicKey(Buffer.from(o.publicKey, "base64url"));
    this.now = o.now ?? Date.now;
  }

  private load(): Promise<void> {
    this.ready ??= (async () => {
      if (!this.o.nonceFile) return;
      const raw = await readFile(this.o.nonceFile, "utf8").catch(() => "");
      let data: Record<string, unknown> = {};
      try {
        data = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      } catch {
        data = {};
      }
      const now = this.now();
      for (const [n, e] of Object.entries(data)) if (typeof e === "number" && e >= now) this.spent.set(n, e);
    })();
    return this.ready;
  }

  private persist(): Promise<boolean> {
    const file = this.o.nonceFile;
    if (!file) return Promise.resolve(true);
    const run = this.writing.then(async () => {
      const now = this.now();
      for (const [n, e] of this.spent) if (e < now) this.spent.delete(n);
      const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
      try {
        await writeFile(tmp, JSON.stringify(Object.fromEntries(this.spent)), { encoding: "utf8", mode: 0o600 });
        await rename(tmp, file);
        return true;
      } catch {
        await unlink(tmp).catch(() => undefined);
        return false;
      }
    });
    this.writing = run.then(() => undefined);
    return run;
  }

  /** The claims of a well-signed, well-formed token, or why not. */
  private check(token: string): CapabilityClaims | "malformed" | "bad-signature" {
    if (typeof token !== "string" || token.length > MAX_TOKEN) return "malformed";
    const [payload, sig, extra] = token.split(".");
    if (!payload || !sig || extra !== undefined || !/^[\w-]+$/.test(payload) || !/^[\w-]+$/.test(sig)) return "malformed";
    let good = false;
    try {
      good = verify(null, Buffer.from(DOMAIN + payload), this.key, Buffer.from(sig, "base64url"));
    } catch {
      good = false;
    }
    if (!good) return "bad-signature";
    let c: Partial<CapabilityClaims>;
    try {
      c = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Partial<CapabilityClaims>;
    } catch {
      return "malformed";
    }
    const ok = c.v === 1 && typeof c.tool === "string" && typeof c.args === "string" && /^[0-9a-f]{64}$/.test(c.args) && typeof c.root === "string" && isAbsolute(c.root) && typeof c.exp === "number" && typeof c.nonce === "string" && c.nonce.length >= 16;
    return ok ? (c as CapabilityClaims) : "malformed";
  }

  /**
   * Decides whether a call may run with a token. Spends the token only when every check passes.
   *
   * @param token - The capability token.
   * @param call - The call about to run (its tool and arguments).
   * @returns `{ ok: true, claims }`, or `{ ok: false, reason, detail }`. Never throws.
   */
  async authorize(token: string, call: ToolCall): Promise<GatewayResult> {
    await this.load();
    const claims = this.check(token);
    if (claims === "malformed" || claims === "bad-signature") return { ok: false, reason: claims };
    if (this.now() > claims.exp) return { ok: false, reason: "expired" };
    if (this.spent.has(claims.nonce)) return { ok: false, reason: "replayed" };
    if (call.tool !== claims.tool) return { ok: false, reason: "tool-mismatch", detail: `token is for ${claims.tool}` };
    if (argsHash(call.args) !== claims.args) return { ok: false, reason: "args-mismatch" };
    if (this.o.workspaceRoot !== undefined && this.o.workspaceRoot !== claims.root) return { ok: false, reason: "root-mismatch" };
    for (const p of pathArguments(call.args, this.o.pathKeys)) {
      try {
        await resolveInWorkspace(claims.root, p);
      } catch (e) {
        return { ok: false, reason: "path-outside", detail: e instanceof Error ? e.message : String(e) };
      }
    }
    // The checks above awaited: check again, then set, in one synchronous block.
    if (this.now() > claims.exp) return { ok: false, reason: "expired" };
    if (this.spent.has(claims.nonce)) return { ok: false, reason: "replayed" };
    this.spent.set(claims.nonce, claims.exp);
    if (!(await this.persist())) return { ok: false, reason: "store-error" };
    return { ok: true, claims };
  }
}
