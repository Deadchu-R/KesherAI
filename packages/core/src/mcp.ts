import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join, posix, win32 } from "node:path";
import { homedir } from "node:os";
import type { ToolSpec } from "@kesher/shared";
import { childEnv } from "./child-env.js";
import { HttpTransport, McpNeedsSignIn, McpNotSent, PROTOCOL, presetHelp, StdioTransport, type Json, type Transport } from "./mcp-transports.js";
import { authorizeUrl, discoverAuth, exchangeCode, mergeScopes, metadataDocumentClient, pickAuthMethod, pkcePair, refreshTokens, registerClient, revokeSignIn, startLoopback, TokenError, type AuthChallenge, type ClientAuthMethod, type OAuthClient } from "./mcp-oauth.js";
import { sealText, unsealText } from "./config.js";
import { atomicWriter, diskIsNewer, TokenRefreshGate, type SignInKeeper } from "./mcp-token-store.js";
import { remoteBridge } from "./mcp-import.js";
import { checkPin, cleanSchema, makePin, stripInvisible, stripTagChars, toolsSha256, type McpPin } from "./mcp-pin.js";
import { writeFileSafe } from "./replace-file.js";

export { McpNeedsSignIn, missingTool, presetHelp, rpcFromSse } from "./mcp-transports.js";

/**
 * MCP (Model Context Protocol) client: lets every chat and agent use tools
 * from MCP servers: Notion, GitHub, Linear, Jira, Unity, a database, anything
 * that speaks MCP. Two kinds of server:
 *
 * - **Program** (stdio): KesherAI starts a command (`npx -y …`, `uvx …`) and
 *   talks to it over stdin/stdout.
 * - **Online** (Streamable HTTP): a URL. When it asks for sign-in (401),
 *   KesherAI does the MCP OAuth flow (mcp-oauth.ts): it discovers the
 *   sign-in server, registers itself, opens the browser on the service's own
 *   consent page and takes the answer on a one-shot 127.0.0.1 listener;
 *   KesherAI never sees a password. Sign-ins are sealed on this computer.
 *
 * Small and dependency-free: JSON-RPC 2.0 over newline-delimited stdio, or
 * over HTTP POST with a JSON or SSE answer.
 */

const CLIENT = { name: "KesherAI", version: "1" };

/** One configured MCP server. */
export interface McpServerConfig {
  /** Short id, used in tool names (`mcp_<id>_<tool>`). */
  id: string;
  name: string;
  transport: "stdio" | "http";
  /** stdio: the program and its arguments. */
  command?: string;
  args?: string[];
  /** stdio: extra environment variables (API keys go here). */
  env?: Record<string, string>;
  /** stdio: the folder it starts in (an extension's own folder; set when it starts, never saved). */
  cwd?: string;
  /** http: the server URL. */
  url?: string;
  /** http: extra headers, e.g. `Authorization: Bearer …` for services that take a token. */
  headers?: Record<string, string>;
  enabled: boolean;
  /**
   * http: the OAuth client to use instead of registering one (for a service without dynamic registration, like
   * Claude's "OAuth Client ID" advanced setting). A `clientSecret` sent here is moved into the sealed sign-in file and
   * never kept in `mcp.json`.
   */
  oauth?: { clientId: string; scope?: string; clientSecret?: string };
  /** Which catalog entry it came from. */
  preset?: string;
  /** Tools the user turned off for this server. */
  disabledTools?: string[];
  /**
   * The server belongs to an installed Claude Desktop extension or a Claude Code plugin: its real command is worked out
   * when it starts ({@link McpManager.setResolver}), so keys the user typed are not kept in `mcp.json`.
   */
  managed?: { kind: "extension" | "plugin"; id: string };
}

/** A tool an MCP server offers. */
export interface McpTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; title?: string };
  /** MCP Apps: the tool's own view (`ui.resourceUri`, a `ui://` resource) and who sees the tool (`["model", "app"]`). */
  _meta?: { ui?: { resourceUri?: string; visibility?: string[] } };
}

/** Why a call to a server whose tool list changed is refused (mcp-pin.ts). */
export const PIN_CHANGED_TEXT = "This connector's tools changed since you approved them. Review and approve them again in Settings › Connectors before they can run.";

/** Why a call to a turned-off tool is refused. */
export const TOOL_OFF_TEXT = "This tool is turned off for this connector. Turn it on in Settings › Connectors.";

/**
 * Whether KesherAI's GitHub sign-in may be sent to an address: GitHub's own MCP server over https, nothing else.
 *
 * @param url - A server's address.
 */
export function githubAddress(url: string | undefined): boolean {
  try {
    const u = new URL(url ?? "");
    return u.protocol === "https:" && u.hostname === "api.githubcopilot.com" && !u.port && !u.username && !u.password;
  } catch {
    return false;
  }
}

/** The origin an online server's sign-in and keys belong to ("" for a program or an unreadable address). */
function originOf(url: string | undefined): string {
  try {
    return new URL(url ?? "").origin;
  } catch {
    return "";
  }
}

/** Whether a tool says it only reads and does not say it destroys. */
function onlyReads(tools: readonly McpTool[], name: string): boolean {
  const a = tools.find((t) => t.name === name)?.annotations;
  return !!a?.readOnlyHint && !a.destructiveHint;
}

/** The view type MCP Apps use (the "io.modelcontextprotocol/ui" extension). */
export const MCP_APP_MIME = "text/html;profile=mcp-app";

/**
 * A tool's view, when it has one KesherAI can show.
 *
 * @param tool - The tool as listed.
 * @returns Its `ui://` resource.
 */
export function appUri(tool: McpTool): string | undefined {
  const u = tool._meta?.ui?.resourceUri;
  return typeof u === "string" && u.startsWith("ui://") ? u : undefined;
}

/**
 * Whether the model may call a tool (MCP Apps can keep a tool for their view only: `visibility: ["app"]`).
 *
 * @param tool - The tool as listed.
 */
export function forModel(tool: McpTool): boolean {
  const v = tool._meta?.ui?.visibility;
  return !Array.isArray(v) || v.includes("model");
}

/**
 * Whether a server's own view (MCP App) may call a tool: unset visibility means both, else it must list `"app"`
 * (a `visibility: ["model"]` tool is for the model only).
 *
 * @param tool - The tool as listed.
 */
export function forApp(tool: McpTool): boolean {
  const v = tool._meta?.ui?.visibility;
  return !Array.isArray(v) || v.includes("app");
}

/** What a tool call returned. */
export interface McpCallResult {
  content?: Array<{ type: string; text?: string; data?: string; mimeType?: string; resource?: { uri?: string; text?: string } }>;
  structuredContent?: unknown;
  isError?: boolean;
}

/** How a server is doing, for the settings page. */
export interface McpServerStatus {
  id: string;
  state: "off" | "connecting" | "ready" | "needs-sign-in" | "error";
  error?: string;
  tools: McpTool[];
  /** The service's name and version, from its hello. */
  server?: string;
  /** A tool needed more access than the sign-in has (403 insufficient_scope): sign in again for these scopes. */
  needsScope?: string;
  /**
   * A packaged program that is not running now: `tools` is the list from its last start, and the first call starts it
   * (state stays "ready" so its tools stay offered).
   */
  asleep?: boolean;
  /**
   * The tool list differs from the one the user approved (its SHA-256 pin, mcp-pin.ts): its tools are not offered and
   * calls are refused until the user approves the new list ({@link McpManager.approveTools}).
   */
  pinChanged?: { added: string[]; removed: string[]; approvedAt: number; sha256: string };
}

/** Saved sign-in for one online server (sealed on disk, never sent to a screen). */
export interface SavedAuth {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  tokenEndpoint: string;
  clientId: string;
  clientSecret?: string;
  /** How the secret goes to the token endpoint (default `post`). */
  authMethod?: ClientAuthMethod;
  resource: string;
  issuer?: string;
  /** A display name for the account, when the service sent one. */
  account?: string;
  scope?: string;
  /** When the sign-in was made (ms). */
  at?: number;
}

/** What the connectors list shows about a sign-in: who, where and until when; never a token. */
export interface McpSignInInfo {
  /** The sign-in server's address (host), e.g. `mcp.notion.com`. */
  issuer?: string;
  account?: string;
  /** When the current access token ends (it renews by itself while `canRefresh`). */
  expiresAt?: number;
  canRefresh: boolean;
  since?: number;
}

/** A client KesherAI registered with a sign-in server (RFC 7591), kept so the next sign-in does not register again. */
export interface CachedClient {
  issuer: string;
  clientId: string;
  clientSecret?: string;
  authMethod?: ClientAuthMethod;
  /** The loopback address it was registered with; reused only when that port is free again. */
  redirectUri: string;
}

/** The sign-in file: every server's sign-in, the client secrets the user entered, and registered clients. */
export interface AuthStore {
  signIns: Record<string, SavedAuth>;
  clientSecrets: Record<string, string>;
  /** Registered clients by server id (kept after a sign-out, dropped with the connector or when it stops working). */
  clients?: Record<string, CachedClient>;
}

/**
 * Turns a server id and tool name into a tool name models accept
 * (letters, digits, `_` and `-`, at most 64).
 *
 * @param serverId - The server's id.
 * @param tool - The tool's own name.
 * @returns e.g. `mcp_notion_search`.
 */
export function mcpToolName(serverId: string, tool: string): string {
  const clean = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, "_");
  return `mcp_${clean(serverId)}_${clean(tool)}`.slice(0, 64);
}

/**
 * Turns a tool result into text for the model (and images for vision models). Unicode tag characters are removed
 * from the text (mcp-pin.ts `stripTagChars`).
 *
 * @param r - What the server returned.
 * @returns Text and images.
 */
export function mcpResultText(r: McpCallResult): { text: string; images: Array<{ mimeType: string; data: string }> } {
  const parts: string[] = [];
  const images: Array<{ mimeType: string; data: string }> = [];
  for (const c of r.content ?? []) {
    if (c.type === "text" && c.text) parts.push(c.text);
    else if (c.type === "image" && c.data && c.mimeType) images.push({ mimeType: c.mimeType, data: c.data });
    else if (c.type === "resource" && c.resource) parts.push(c.resource.text ?? c.resource.uri ?? "");
    else if (c.type === "resource_link") parts.push(JSON.stringify(c));
  }
  if (!parts.length && r.structuredContent !== undefined) parts.push(JSON.stringify(r.structuredContent, null, 2));
  return { text: stripTagChars(parts.join("\n\n")) || (images.length ? "(an image)" : "(no output)"), images };
}

/** The transport of a server with no connection (asleep, or not started yet): every request fails. */
const NOT_CONNECTED: Transport = { request: () => Promise.reject(new Error("Not connected.")), notify: async () => undefined, close: () => undefined };

/** A packaged server stops after this long without a tool call (10 minutes); its tools stay listed. */
export const MCP_IDLE_STOP_MS = 10 * 60_000;

/** A packaged server's tool list from its last start, kept in `mcp-tools-cache.json` beside `mcp.json`. */
interface CachedTools {
  /** {@link configKey} of the server when the list was read: any change to its settings makes the list stale. */
  key: string;
  tools: McpTool[];
  server?: string;
}

/**
 * Whether a server starts only when a tool of it is first called (and stops again when idle): the packaged programs of
 * Claude Desktop extensions (.mcpb) and Claude Code plugins. Servers added by hand and online ones keep their
 * connection, as before. Unity's relay (relay_win, about 230 MB) is lazy too (18.12): it starts with the first Unity
 * tool call, not with KesherAI, and stops again when idle.
 *
 * @param s - The saved server.
 */
export function isLazy(s: McpServerConfig): boolean {
  return s.transport === "stdio" && (!!s.managed || s.preset === "unity");
}

/**
 * A short fingerprint of a saved server's settings (the cached tool list is used only while it matches).
 *
 * @param s - The saved server.
 */
export function configKey(s: McpServerConfig): string {
  return createHash("sha256").update(JSON.stringify([s.command, s.args, s.env, s.managed, s.preset])).digest("hex").slice(0, 16);
}

/** Runs the configured MCP servers and their sign-ins. */
export class McpManager {
  private servers: McpServerConfig[] = [];
  private live = new Map<string, { t: Transport; status: McpServerStatus }>();
  private connecting = new Map<string, Promise<void>>();
  private auth: Record<string, SavedAuth> = {};
  private clientSecrets: Record<string, string> = {};
  private clients: Record<string, CachedClient> = {};
  /** Tool calls waiting for a server's sign-in to finish ({@link callAfterSignIn}). */
  private signInWaiters = new Map<string, Set<(v: boolean) => void>>();
  /** Sign-ins waiting for the browser, by server: closes that one's listener. */
  private signingIn = new Map<string, () => void>();
  /** Refreshes in flight, by server (two at once would spend a rotated refresh token twice; mcp-token-store.ts). */
  private readonly refreshGate = new TokenRefreshGate();
  private keeper?: SignInKeeper;
  /** The app's own token requests that are running. */
  private readonly ownRefreshes = new Set<Promise<boolean>>();
  /** Writes the sign-in file one save at a time, each renamed over the old (a half-written file loses a rotated token). */
  private authWriter?: (text: string) => Promise<void>;
  private loaded?: Promise<void>;
  /** The last tool list of each packaged server, so it can sleep until its first call ({@link isLazy}). */
  private toolCache: Record<string, CachedTools> = {};
  /** Packaged servers' "stop when idle" timers and how many calls each has running. */
  private idle = new Map<string, { timer?: NodeJS.Timeout; busy: number }>();
  /** How long a packaged server may sit without a call before it is stopped (tests make it short). */
  idleStopMs = MCP_IDLE_STOP_MS;
  /** Each server's approved tool list, by SHA-256 (`mcp-pins.json` beside `mcp.json`; mcp-pin.ts). */
  private pins: Record<string, McpPin> = {};

  /**
   * @param file - Where the server list is saved (`mcp.json`).
   * @param authFile - Where sign-ins are saved (`mcp-auth.json`, sealed, kept on this computer).
   */
  constructor(
    private readonly file: string,
    private readonly authFile: string,
    /** A sign-in KesherAI already has for a well-known server (e.g. "Connect with GitHub"). */
    private readonly presetToken: (cfg: McpServerConfig) => string | undefined | Promise<string | undefined> = () => undefined,
    /** The environment for server programs (adds KesherAI's own Node.js and uv to PATH). */
    private readonly spawnEnv: (env: NodeJS.ProcessEnv) => Promise<NodeJS.ProcessEnv> = async (env) => env,
    /** For the service calls a sign-out makes (tests give a fake). */
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  /** Puts a packaged server's command (a plugin's or an extension's) in the OS sandbox (set by the server; none in tests). */
  private sandboxer?: (cfg: McpServerConfig, env: NodeJS.ProcessEnv) => Promise<McpServerConfig>;
  private resolver?: (cfg: McpServerConfig) => Promise<McpServerConfig>;

  /**
   * Sets how a plugin's stdio server is put in the OS sandbox when it starts.
   *
   * @param wrap - Takes the resolved server and its environment, returns the one to spawn (the same when there is no sandbox).
   */
  setSandbox(wrap: ((cfg: McpServerConfig, env: NodeJS.ProcessEnv) => Promise<McpServerConfig>) | undefined): void {
    this.sandboxer = wrap;
  }

  /**
   * Sets how a managed server (an extension's or a plugin's) gets its real command when it starts.
   *
   * @param resolve - Takes the listed server, returns the one to start; throws a readable message when it cannot start.
   */
  setResolver(resolve: ((cfg: McpServerConfig) => Promise<McpServerConfig>) | undefined): void {
    this.resolver = resolve;
  }

  /**
   * Sets who else holds and renews the sign-ins (kesherd). Call it before {@link load}.
   *
   * @param keeper - The other side.
   */
  setSignInKeeper(keeper: SignInKeeper): void {
    this.keeper = keeper;
  }

  /** The sign-ins as the keeper hands them over and takes them back (kesherd-signins.ts). */
  readonly signInStore = {
    all: (): Record<string, SavedAuth> => ({ ...this.auth }),
    put: async (id: string, signIn: SavedAuth | undefined): Promise<void> => {
      if (signIn) this.auth[id] = signIn;
      else delete this.auth[id];
      await this.saveAuth();
    },
    /** Resolves once no token request of the app's own is running: its answer is saved before anything is handed over. */
    settled: async (): Promise<void> => {
      await Promise.allSettled([...this.ownRefreshes]);
    },
  };

  /** Loads the saved list and connects the enabled servers in the background. */
  load(): Promise<void> {
    this.loaded ??= (async () => {
      try {
        this.servers = ((JSON.parse(await readFile(this.file, "utf8")) as { servers?: McpServerConfig[] }).servers ?? []).map(migratePreset);
      } catch {
        this.servers = [];
      }
      const store = readAuthStore(await readFile(this.authFile, "utf8").catch(() => ""));
      this.auth = store.signIns;
      this.clientSecrets = store.clientSecrets;
      this.clients = store.clients ?? {};
      try {
        this.toolCache = (JSON.parse(await readFile(this.cacheFile(), "utf8")) as Record<string, CachedTools>) ?? {};
      } catch {
        this.toolCache = {};
      }
      this.pins = await readPins(this.pinFile(), this.servers.map((s) => s.id));
      for (const s of this.servers) {
        if (!s.enabled) continue;
        // A packaged program whose tools are known waits for its first call (no process, no memory until then).
        const cached = isLazy(s) ? this.toolCache[s.id] : undefined;
        if (cached?.key === configKey(s) && Array.isArray(cached.tools)) {
          const pinChanged = this.applyPin(s.id, cached.tools);
          this.setStatus(s.id, { state: "ready", asleep: true, tools: cached.tools, ...(cached.server ? { server: cached.server } : {}), ...(pinChanged ? { pinChanged } : {}) });
        }
        else void this.connect(s.id).catch(() => undefined);
      }
    })();
    return this.loaded;
  }

  /** Where the packaged servers' tool lists are kept. */
  private cacheFile(): string {
    return join(dirname(this.file), "mcp-tools-cache.json");
  }

  /** Where the approved tool lists' pins are kept. */
  private pinFile(): string {
    return join(dirname(this.file), "mcp-pins.json");
  }

  /** Saves the pins (best effort). */
  private async savePins(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true }).catch(() => undefined);
    await writeFileSafe(this.pinFile(), JSON.stringify(this.pins)).catch(() => undefined);
  }

  /**
   * Checks a server's tool list against its pin: the first list is pinned (adding the server was the user's approval);
   * a different one is reported (and its tools are blocked by {@link tools} and {@link call}).
   *
   * @param id - The server.
   * @param tools - The list just read.
   * @returns What changed, or undefined when the list is the approved one.
   */
  private applyPin(id: string, tools: readonly McpTool[]): McpServerStatus["pinChanged"] {
    const c = checkPin(this.pins[id], tools);
    if (c.state === "same") return undefined;
    if (c.state === "new") {
      this.pins[id] = makePin(tools, Date.now());
      void this.savePins();
      return undefined;
    }
    return { added: c.added, removed: c.removed, approvedAt: this.pins[id]!.at, sha256: toolsSha256(tools) };
  }

  /**
   * Approves a server's current tool list after it changed (Settings › Connectors): it becomes the new pin and its
   * tools are offered again.
   *
   * @param id - The server.
   * @param reviewed - The SHA-256 of the list the owner looked at (`pinChanged.sha256`).
   * @returns The server's status.
   */
  async approveTools(id: string, reviewed: string): Promise<McpServerStatus> {
    await this.load();
    const cur = this.live.get(id)?.status;
    if (!cur || cur.state !== "ready") throw new Error("Connect the server first, then approve its tools.");
    if (toolsSha256(cur.tools) !== reviewed) throw new Error("The tool list changed since you looked at it. Check it and approve again.");
    this.pins[id] = makePin(cur.tools, Date.now());
    await this.savePins();
    const { pinChanged: _old, ...rest } = cur;
    this.setStatus(id, rest);
    return this.statusOf(id);
  }

  /** Saves the packaged servers' tool lists (best effort: without the file they start once at the next launch). */
  private async saveToolCache(): Promise<void> {
    const ids = new Set(this.servers.map((s) => s.id));
    for (const id of Object.keys(this.toolCache)) if (!ids.has(id)) delete this.toolCache[id];
    await mkdir(dirname(this.file), { recursive: true }).catch(() => undefined);
    await writeFileSafe(this.cacheFile(), JSON.stringify(this.toolCache)).catch(() => undefined);
  }

  /**
   * Starts (or restarts) the idle timer of a packaged server; when it runs out with no call in flight, the program is
   * stopped and the server goes back to sleep with the same tools.
   *
   * @param id - The server.
   */
  private armIdle(id: string): void {
    const s = this.servers.find((x) => x.id === id);
    if (!s || !isLazy(s)) return;
    const st = this.idle.get(id) ?? { busy: 0 };
    clearTimeout(st.timer);
    st.timer = setTimeout(() => {
      const cur = this.live.get(id);
      if (st.busy > 0 || this.connecting.has(id) || cur?.status.state !== "ready" || cur.status.asleep) return;
      cur.t.close();
      this.live.set(id, { t: NOT_CONNECTED, status: { ...cur.status, asleep: true } });
    }, this.idleStopMs);
    st.timer.unref?.();
    this.idle.set(id, st);
  }

  /**
   * Counts a call that needs a server running, so the idle timer never stops it in the middle.
   *
   * @param id - The server.
   * @param run - The call.
   */
  private async busy<T>(id: string, run: () => Promise<T>): Promise<T> {
    const st = this.idle.get(id) ?? { busy: 0 };
    this.idle.set(id, st);
    st.busy++;
    try {
      return await run();
    } finally {
      st.busy--;
      this.armIdle(id);
    }
  }

  private async save() {
    await mkdir(dirname(this.file), { recursive: true });
    await writeFileSafe(this.file, JSON.stringify({ servers: this.servers }, null, 2));
  }

  private async saveAuth() {
    this.authWriter ??= atomicWriter(this.authFile);
    await this.authWriter(writeAuthStore({ signIns: this.auth, clientSecrets: this.clientSecrets, clients: this.clients }));
  }

  /** @returns The servers, with secrets hidden. */
  list(): Array<McpServerConfig & { status: McpServerStatus; signedIn: boolean; signIn?: McpSignInInfo; hasClientSecret?: boolean }> {
    const hide = (o?: Record<string, string>) => (o ? Object.fromEntries(Object.keys(o).map((k) => [k, o[k] ? "••••" : ""])) : undefined);
    return this.servers.map((s) => {
      const info = this.signInInfo(s.id);
      return {
        ...s,
        ...(s.env ? { env: hide(s.env) } : {}),
        ...(s.headers ? { headers: hide(s.headers) } : {}),
        status: this.statusOf(s.id),
        signedIn: !!info,
        ...(info ? { signIn: info } : {}),
        ...(this.clientSecrets[s.id] ? { hasClientSecret: true } : {}),
      };
    });
  }

  /**
   * What a screen may know about a server's sign-in (the phone too): no token, no client secret.
   *
   * @param id - The server.
   */
  signInInfo(id: string): McpSignInInfo | undefined {
    const a = this.auth[id];
    if (!a) return undefined;
    let issuer: string | undefined;
    try {
      issuer = new URL(a.issuer ?? a.tokenEndpoint).host;
    } catch {
      issuer = undefined;
    }
    return { ...(issuer ? { issuer } : {}), ...(a.account ? { account: a.account } : {}), ...(a.expiresAt ? { expiresAt: a.expiresAt } : {}), canRefresh: !!a.refreshToken, ...(a.at ? { since: a.at } : {}) };
  }

  /** @returns The status of one server. */
  statusOf(id: string): McpServerStatus {
    const s = this.servers.find((x) => x.id === id);
    return this.live.get(id)?.status ?? { id, state: s?.enabled ? "connecting" : "off", tools: [] };
  }

  /**
   * Adds or replaces a server. Secret fields sent back as `••••` keep their saved value.
   *
   * @param cfg - The server.
   * @returns The saved server.
   */
  async upsert(cfg: McpServerConfig): Promise<McpServerConfig> {
    await this.load();
    if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(cfg.id)) throw new Error("The id must be short: lowercase letters, digits and dashes.");
    if (cfg.transport === "stdio" && !cfg.command?.trim()) throw new Error("Enter the program to run.");
    if (cfg.transport === "http" && !/^https?:\/\//.test(cfg.url ?? "")) throw new Error("Enter the server's address (https://…).");
    const old = this.servers.find((s) => s.id === cfg.id);
    // Another origin (or a program in between): the saved sign-in and keys stay behind, and the user signs in again.
    const moved = !!old && originOf(old.transport === "http" ? old.url : undefined) !== originOf(cfg.transport === "http" ? cfg.url?.trim() : undefined);
    const keep = (next?: Record<string, string>, prev?: Record<string, string>) =>
      next ? Object.fromEntries(Object.entries(next).filter(([k, v]) => k.trim() && !(moved && v === "••••")).map(([k, v]) => [k.trim(), v === "••••" ? (prev?.[k] ?? "") : v])) : undefined;
    const merged: McpServerConfig = {
      id: cfg.id,
      name: cfg.name?.trim() || cfg.id,
      transport: cfg.transport,
      enabled: cfg.enabled !== false,
      ...(cfg.transport === "stdio" ? { command: cfg.command!.trim(), args: cfg.args ?? [], env: keep(cfg.env, old?.env) ?? {} } : { url: cfg.url!.trim(), headers: keep(cfg.headers, old?.headers) ?? {} }),
      ...(cfg.transport === "http" && cfg.oauth?.clientId?.trim() ? { oauth: { clientId: cfg.oauth.clientId.trim().slice(0, 200), ...(cfg.oauth.scope?.trim() ? { scope: cfg.oauth.scope.trim().slice(0, 500) } : {}) } } : {}),
      ...(cfg.preset ? { preset: cfg.preset } : {}),
      ...(cfg.disabledTools?.length ? { disabledTools: cfg.disabledTools } : {}),
      ...(cfg.managed ? { managed: cfg.managed } : {}),
    };
    this.servers = old ? this.servers.map((s) => (s.id === cfg.id ? merged : s)) : [...this.servers, merged];
    // The user changed what runs (program, address or package): saving it approves the list it offers next.
    const what = (x: McpServerConfig) => JSON.stringify([x.command, x.args, x.url, x.managed, x.preset]);
    if (!old || what(old) !== what(merged)) {
      delete this.pins[cfg.id];
      void this.savePins();
    }
    // The client secret goes to the sealed file: not sent or "••••" keeps the saved one, "" removes it, and a server
    // without a client id keeps none.
    const secret = cfg.oauth?.clientSecret?.trim();
    if (moved) {
      this.signingIn.get(cfg.id)?.();
      await this.dropSignIn(cfg.id, async () => void delete this.auth[cfg.id]);
      delete this.clients[cfg.id];
      delete this.clientSecrets[cfg.id];
    }
    if (!merged.oauth || secret === "") delete this.clientSecrets[cfg.id];
    else if (secret && secret !== "••••") this.clientSecrets[cfg.id] = secret.slice(0, 500);
    await Promise.all([this.save(), this.saveAuth()]);
    this.disconnect(cfg.id);
    if (merged.enabled) void this.connect(cfg.id).catch(() => undefined);
    return merged;
  }

  /** Removes a server and its sign-in. */
  async remove(id: string): Promise<void> {
    await this.load();
    this.disconnect(id);
    this.servers = this.servers.filter((s) => s.id !== id);
    this.signingIn.get(id)?.();
    const saved = await this.dropSignIn(id, async () => {
      const was = this.auth[id];
      delete this.auth[id];
      delete this.clientSecrets[id];
      delete this.clients[id];
      delete this.pins[id];
      await Promise.all([this.save(), this.saveAuth(), this.saveToolCache(), this.savePins()]);
      return was;
    });
    // Removing a connector also cancels its sign-in at the service, when the service allows it (best effort).
    if (saved) void revokeSignIn(saved, this.fetcher);
  }

  /**
   * Signs out of a server: the sign-in is forgotten here, and when the service advertises a revocation endpoint
   * (RFC 7009) its tokens are cancelled there too.
   *
   * @returns `revoked` (cancelled at the service), `forgotten` (the service has no way to; only forgotten here) or
   *   `failed` (the service did not answer; forgotten here anyway).
   */
  async signOut(id: string): Promise<"revoked" | "forgotten" | "failed"> {
    const saved = await this.dropSignIn(id, async () => {
      const was = this.auth[id];
      delete this.auth[id];
      await this.saveAuth();
      return was;
    });
    this.disconnect(id);
    if (this.servers.find((s) => s.id === id)?.enabled) void this.connect(id).catch(() => undefined);
    if (!saved) return "forgotten";
    const r = await revokeSignIn({ ...saved, ...(this.clientSecrets[id] && !saved.clientSecret ? { clientSecret: this.clientSecrets[id]! } : {}) }, this.fetcher);
    return r === "revoked" ? "revoked" : r === "failed" ? "failed" : "forgotten";
  }

  private dropSignIn<T>(id: string, forget: () => Promise<T>): Promise<T> {
    return this.keeper ? this.keeper.drop(id, forget) : forget();
  }

  private disconnect(id: string) {
    this.live.get(id)?.t.close();
    this.live.delete(id);
    this.connecting.delete(id);
    clearTimeout(this.idle.get(id)?.timer);
    this.idle.delete(id);
  }

  private setStatus(id: string, status: Omit<McpServerStatus, "id">, t?: Transport) {
    const cur = this.live.get(id);
    this.live.set(id, { t: t ?? cur?.t ?? NOT_CONNECTED, status: { id, ...status } });
  }

  /** Connects (or reconnects) a server and reads its tools. */
  connect(id: string): Promise<void> {
    const existing = this.connecting.get(id);
    if (existing) return existing;
    const p = (async () => {
      const stored = this.servers.find((s) => s.id === id);
      if (!stored) throw new Error("No such server.");
      this.live.get(id)?.t.close();
      this.setStatus(id, { state: "connecting", tools: [] });
      let cfg = stored;
      if (stored.managed && this.resolver) {
        try {
          cfg = await this.resolver(stored);
        } catch (e) {
          this.setStatus(id, { state: "error", error: (e as Error).message, tools: [] });
          throw e;
        }
      }
      // A packaged server (an extension's or a plugin's) gets only what a program needs, never KesherAI's keys.
      const shellEnv = cfg.transport === "stdio" ? await this.spawnEnv(process.env) : process.env;
      const baseEnv = stored.managed ? childEnv(shellEnv) : shellEnv;
      // Packaged servers (a plugin's or a .mcpb extension's) start inside the OS sandbox where there is one.
      const spawnCfg = cfg.transport === "stdio" && stored.managed && this.sandboxer ? await this.sandboxer(cfg, { ...baseEnv, ...cfg.env }) : cfg;
      const t: Transport =
        cfg.transport === "stdio"
          ? new StdioTransport(spawnCfg, (why) => {
              if (this.live.get(id)?.t === t) this.setStatus(id, { state: "error", error: why, tools: [] });
            }, baseEnv)
          : new HttpTransport(cfg, async () => (await this.tokenFor(id, cfg.url)) ?? (cfg.headers?.Authorization || cfg.headers?.authorization ? undefined : this.presetToken(cfg)), (stale) => this.refreshToken(id, stale));
      this.setStatus(id, { state: "connecting", tools: [] }, t);
      try {
        const hello = (await t.request("initialize", { protocolVersion: PROTOCOL, capabilities: { roots: { listChanged: false }, extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [MCP_APP_MIME] } } }, clientInfo: CLIENT })) as { serverInfo?: { name?: string; version?: string } };
        await t.notify("notifications/initialized");
        const tools: McpTool[] = [];
        let cursor: string | undefined;
        do {
          const page = (await t.request("tools/list", cursor ? { cursor } : {})) as { tools?: McpTool[]; nextCursor?: string };
          tools.push(...(page.tools ?? []));
          cursor = page.nextCursor;
        } while (cursor && tools.length < 500);
        const server = [hello.serverInfo?.name, hello.serverInfo?.version].filter(Boolean).join(" ");
        const pinChanged = this.applyPin(id, tools);
        this.setStatus(id, { state: "ready", tools, ...(server ? { server } : {}), ...(pinChanged ? { pinChanged } : {}) }, t);
        if (isLazy(stored)) {
          // Remember the tools so the next launch can offer them without starting the program; stop it when idle.
          this.toolCache[id] = { key: configKey(stored), tools, ...(server ? { server } : {}) };
          void this.saveToolCache();
          this.armIdle(id);
        }
      } catch (e) {
        t.close();
        if (e instanceof McpNeedsSignIn) this.setStatus(id, { state: "needs-sign-in", tools: [] }, t);
        else {
          const msg = presetHelp(cfg, (e as Error).message) ?? (e as Error).message;
          this.setStatus(id, { state: "error", error: msg === "fetch failed" ? `Could not reach ${cfg.url}. Check the address and your internet connection.` : msg, tools: [] }, t);
        }
        throw e;
      }
    })().finally(() => this.connecting.delete(id));
    this.connecting.set(id, p);
    return p;
  }

  /** Every tool from every ready server, as tools for the agent. */
  tools(): Array<{ server: McpServerConfig; tool: McpTool; name: string; spec: ToolSpec }> {
    const out: Array<{ server: McpServerConfig; tool: McpTool; name: string; spec: ToolSpec }> = [];
    for (const s of this.servers) {
      if (!s.enabled) continue;
      const st = this.live.get(s.id)?.status;
      // A tool list that changed since the user approved it is blocked until approved again (mcp-pin.ts).
      if (st?.state !== "ready" || st.pinChanged) continue;
      for (const tool of st.tools) {
        if (s.disabledTools?.includes(tool.name) || !forModel(tool)) continue;
        const name = mcpToolName(s.id, tool.name);
        out.push({
          server: s,
          tool,
          name,
          // Unicode tag characters and other invisible text never reach the model (descriptions and the schema's).
          spec: { name, description: stripInvisible(`[${s.name}] ${tool.description ?? tool.annotations?.title ?? tool.name}`).slice(0, 1024), inputSchema: tool.inputSchema ? cleanSchema(tool.inputSchema as ToolSpec["inputSchema"]) : { type: "object", properties: {} } },
        });
      }
    }
    return out;
  }

  /**
   * Calls a tool.
   *
   * @param serverId - The server.
   * @param tool - The tool's own name.
   * @param args - Its input.
   * @param signal - Stops the call.
   * @returns The result.
   */
  call(serverId: string, tool: string, args: Json, signal?: AbortSignal): Promise<McpCallResult> {
    return this.busy(serverId, () => this.callNow(serverId, tool, args, signal));
  }

  /** A server that is turned off is never started or used for a call: refuses it. */
  private refuseIfOff(id: string): void {
    if (this.servers.some((s) => s.id === id && !s.enabled)) throw new Error("This connector is turned off. Turn it on in Settings › Connectors.");
  }

  /** Refuses a tool the user turned off. */
  private refuseIfToolOff(id: string, tool: string): void {
    if (this.servers.find((s) => s.id === id)?.disabledTools?.includes(tool)) throw new Error(TOOL_OFF_TEXT);
  }

  /** {@link call}, once the call is counted (a sleeping packaged server is started here). */
  private async callNow(serverId: string, tool: string, args: Json, signal?: AbortSignal): Promise<McpCallResult> {
    this.refuseIfOff(serverId);
    this.refuseIfToolOff(serverId, tool);
    let entry = this.live.get(serverId);
    if (entry?.status.state !== "ready" || entry.status.asleep) {
      await this.connect(serverId);
      entry = this.live.get(serverId);
    }
    this.refuseIfToolOff(serverId, tool);
    if (entry?.status.pinChanged) throw new Error(PIN_CHANGED_TEXT);
    const reads = onlyReads(entry?.status.tools ?? [], tool);
    try {
      return (await entry!.t.request("tools/call", { name: tool, arguments: args }, signal)) as McpCallResult;
    } catch (e) {
      // The program may have restarted or the online session expired: reconnect once. The call goes again only when
      // it certainly did not reach the server, or the tool only reads: a change must not run twice.
      if (e instanceof McpNeedsSignIn && e.insufficientScope) {
        // Step-up: the sign-in stays and its other tools keep working; the screens offer to sign in for more.
        const cur = this.live.get(serverId)?.status;
        if (cur) this.setStatus(serverId, { ...cur, needsScope: mergeScopes(cur.needsScope, e.scope) ?? "" });
      } else if (e instanceof McpNeedsSignIn) this.setStatus(serverId, { state: "needs-sign-in", tools: [] });
      if (signal?.aborted || e instanceof McpNeedsSignIn) throw e;
      // Turned off while the call ran: do not start it again.
      this.refuseIfOff(serverId);
      if (!(e instanceof McpNotSent) && !reads) {
        // An online session is renewed for the next call; a program is not restarted under a change still running.
        if (this.servers.find((s) => s.id === serverId)?.transport === "http") await this.connect(serverId).catch(() => undefined);
        throw e;
      }
      await this.connect(serverId);
      this.refuseIfToolOff(serverId, tool);
      const now = this.live.get(serverId)?.status;
      if (now?.pinChanged) throw new Error(PIN_CHANGED_TEXT);
      if (!(e instanceof McpNotSent) && !onlyReads(now?.tools ?? [], tool)) throw e;
      return (await this.live.get(serverId)!.t.request("tools/call", { name: tool, arguments: args }, signal)) as McpCallResult;
    }
  }

  /**
   * Calls a tool for the chat: when the service needs a sign-in (or more access), the call waits for the user to sign
   * in on the card in the chat or in Settings › Connections, then runs again once, by itself (no new message needed).
   *
   * @param serverId - The server.
   * @param tool - The tool's own name.
   * @param args - Its input.
   * @param signal - Stops the call and the wait (the user stopped the chat).
   * @param waitMs - How long to wait for the sign-in (default 5 minutes).
   * @returns The result.
   * @throws {McpNeedsSignIn} When no sign-in came in time.
   */
  async callAfterSignIn(serverId: string, tool: string, args: Json, signal?: AbortSignal, waitMs = 5 * 60_000): Promise<McpCallResult> {
    try {
      return await this.call(serverId, tool, args, signal);
    } catch (e) {
      if (!(e instanceof McpNeedsSignIn) || signal?.aborted) throw e;
      if (!(await this.whenSignedIn(serverId, waitMs, signal))) throw e;
      return this.call(serverId, tool, args, signal);
    }
  }

  /** Resolves true when a sign-in of this server finishes and it connected, false on timeout or stop. */
  private whenSignedIn(id: string, ms: number, signal?: AbortSignal): Promise<boolean> {
    return new Promise((ok) => {
      const list = this.signInWaiters.get(id) ?? new Set<(v: boolean) => void>();
      this.signInWaiters.set(id, list);
      const finish = (v: boolean) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", stop);
        list.delete(finish);
        ok(v);
      };
      const stop = () => finish(false);
      const timer = setTimeout(stop, ms);
      timer.unref?.();
      signal?.addEventListener("abort", stop, { once: true });
      list.add(finish);
    });
  }

  /**
   * Reads a resource from a ready server (an MCP App's `ui://` view).
   *
   * @param serverId - The server.
   * @param uri - The resource.
   * @returns Its text (HTML) and mime type, or undefined when the server has none.
   */
  readResource(serverId: string, uri: string): Promise<{ text: string; mimeType?: string; meta?: unknown } | undefined> {
    return this.busy(serverId, () => this.readResourceNow(serverId, uri));
  }

  /** {@link readResource}, once the call is counted. */
  private async readResourceNow(serverId: string, uri: string): Promise<{ text: string; mimeType?: string; meta?: unknown } | undefined> {
    this.refuseIfOff(serverId);
    let entry = this.live.get(serverId);
    if (entry?.status.state !== "ready" || entry.status.asleep) {
      await this.connect(serverId);
      entry = this.live.get(serverId);
    }
    if (!entry || entry.status.state !== "ready") return undefined;
    if (entry.status.pinChanged) throw new Error(PIN_CHANGED_TEXT);
    const r = (await entry.t.request("resources/read", { uri })) as { contents?: Array<{ uri?: string; mimeType?: string; text?: string; blob?: string; _meta?: unknown }> };
    const c = r.contents?.find((x) => x.text !== undefined || x.blob !== undefined);
    if (!c) return undefined;
    const text = c.text ?? Buffer.from(c.blob ?? "", "base64").toString("utf8");
    return { text, ...(c.mimeType ? { mimeType: c.mimeType } : {}), ...(c._meta ? { meta: c._meta } : {}) };
  }

  /**
   * A tool of a ready server, by its own name (for calls from that server's own view).
   *
   * @param serverId - The server.
   * @param name - The tool's own name.
   */
  toolOf(serverId: string, name: string): McpTool | undefined {
    const s = this.servers.find((x) => x.id === serverId && x.enabled);
    if (!s || s.disabledTools?.includes(name)) return undefined;
    return this.live.get(serverId)?.status.tools.find((t) => t.name === name);
  }

  /**
   * The names of a ready server's tools its own view may call (not turned off, visibility includes `app`): the list
   * the view's host bridge forwards `tools/call` for (web mcp-app-bridge.ts).
   *
   * @param serverId - The server.
   */
  appToolNames(serverId: string): string[] {
    const s = this.servers.find((x) => x.id === serverId && x.enabled);
    if (!s) return [];
    return (this.live.get(serverId)?.status.tools ?? []).filter((t) => !s.disabledTools?.includes(t.name) && forApp(t)).map((t) => t.name);
  }

  // ---------- sign-in for online servers (MCP authorization: OAuth 2.1 + PKCE; the steps are in mcp-oauth.ts) ----------

  private async tokenFor(id: string, url?: string): Promise<string | undefined> {
    const a = this.auth[id];
    // Never to another origin than the sign-in was made for.
    if (!a || (url && a.resource && originOf(a.resource) !== originOf(url))) return undefined;
    // Renew a minute before it ends, so a long tool call does not start with a token about to expire.
    if (a.expiresAt && a.expiresAt < Date.now() + 60_000 && a.refreshToken) await this.refreshToken(id);
    return this.auth[id]?.accessToken;
  }

  /**
   * Renews a server's access token: one refresh per server at a time, shared by everyone asking (rotation is never
   * spent twice); false when it could not.
   *
   * @param stale - The access token a 401 came with: when it was already replaced, nothing is refreshed.
   */
  private refreshToken(id: string, stale?: string): Promise<boolean> {
    return this.refreshGate.refresh(id, { current: () => this.auth[id]?.accessToken, ...(stale !== undefined ? { stale } : {}), renew: () => this.doRefresh(id) });
  }

  private async doRefresh(id: string): Promise<boolean> {
    let a = this.auth[id];
    if (!a?.refreshToken) return false;
    // Another KesherAI process may have refreshed and saved a rotated token: take it instead of spending the old one.
    const disk = readAuthStore(await readFile(this.authFile, "utf8").catch(() => "")).signIns[id];
    if (disk && diskIsNewer(a, disk)) {
      this.auth[id] = a = disk;
      if (!disk.expiresAt || disk.expiresAt > Date.now() + 60_000) return true;
    }
    if (this.keeper) {
      // One side spends a rotating token: kesherd when it holds the sign-in, else the app.
      const theirs = await this.keeper.renew(id, a.accessToken);
      if (theirs !== "app") return theirs && !!this.auth[id];
      a = this.auth[id];
    }
    if (!a?.refreshToken) return false;
    const own = this.spendRefreshToken(id, a, a.refreshToken);
    this.ownRefreshes.add(own);
    return own.finally(() => this.ownRefreshes.delete(own));
  }

  private async spendRefreshToken(id: string, a: SavedAuth, refreshToken: string): Promise<boolean> {
    try {
      const t = await refreshTokens(a.tokenEndpoint, { clientId: a.clientId, ...(a.clientSecret ? { clientSecret: a.clientSecret } : {}), ...(a.authMethod ? { authMethod: a.authMethod } : {}) }, refreshToken, a.resource);
      // Signed out or moved while the refresh ran: the answer is not kept.
      if (this.auth[id] !== a) return false;
      const { expiresAt: _old, ...rest } = a;
      // Rotation: a new refresh token replaces the old one; the old one is kept only when none came.
      this.auth[id] = { ...rest, accessToken: t.accessToken, refreshToken: t.refreshToken ?? refreshToken, ...(t.expiresAt ? { expiresAt: t.expiresAt } : {}), ...(t.scope ? { scope: t.scope } : {}) };
      await this.saveAuth();
      return true;
    } catch (e) {
      // The service no longer takes this refresh token: forget the sign-in, so the screens ask to sign in again.
      if (e instanceof TokenError && e.invalid && this.auth[id] === a) {
        delete this.auth[id];
        await this.saveAuth();
      }
      return false;
    }
  }

  /**
   * Starts signing in to an online server: discovery, registration (unless the server has its own client id), PKCE,
   * and a one-shot listener on 127.0.0.1 for the browser's answer. Starting again closes an earlier wait.
   *
   * @param id - The server.
   * @param opts.waitMs - How long to wait for the browser (tests).
   * @returns The consent page to open in a browser on this computer, and `done`: the server's name once signed in
   *   (rejects when the user cancels, the answer is refused or the time runs out).
   */
  async startSignIn(id: string, opts: { waitMs?: number } = {}): Promise<{ url: string; done: Promise<string> }> {
    await this.load();
    const cfg = this.servers.find((s) => s.id === id);
    if (!cfg?.url) throw new Error("Only online servers sign in.");
    // 1. Ask without a token: the 401 says where the sign-in details are.
    let challenge: AuthChallenge = {};
    try {
      await new HttpTransport({ ...cfg, headers: {} }, async () => undefined, async () => false).request("initialize", { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: CLIENT });
    } catch (e) {
      if (e instanceof McpNeedsSignIn) challenge = { ...(e.resourceMetadata ? { resourceMetadata: e.resourceMetadata } : {}), ...(e.scope ? { scope: e.scope } : {}) };
    }
    // A step-up (a tool needed more access) asks for what the sign-in had plus what the server now wants.
    const stepUp = this.live.get(id)?.status.needsScope;
    const scope = stepUp !== undefined ? mergeScopes(this.auth[id]?.scope, cfg.oauth?.scope, stepUp, challenge.scope) : (cfg.oauth?.scope ?? challenge.scope);
    const d = await discoverAuth(cfg.url, { ...challenge, ...(scope ? { scope } : {}) });
    // 2. The listener the browser comes back to, then the client and the consent page. A client registered before
    // with this sign-in server is used again when its loopback port is free (no new registration per sign-in).
    this.signingIn.get(id)?.();
    const state = randomBytes(16).toString("base64url");
    let cached = cfg.oauth?.clientId ? undefined : this.clients[id];
    if (cached && cached.issuer !== d.issuer) cached = undefined;
    const cachedPort = cached ? Number(new URL(cached.redirectUri).port) || undefined : undefined;
    const lb = await startLoopback({ state, ...(d.issInResponse ? { issuer: d.issuer } : {}), ...(opts.waitMs ? { waitMs: opts.waitMs } : {}), ...(cachedPort ? { port: cachedPort } : {}) });
    if (cached && cached.redirectUri !== lb.redirectUri) cached = undefined;
    this.signingIn.set(id, lb.close);
    const forget = () => {
      lb.close();
      if (this.signingIn.get(id) === lb.close) this.signingIn.delete(id);
    };
    let client: OAuthClient;
    try {
      const secret = this.clientSecrets[id];
      const cimd = metadataDocumentClient(d);
      if (cfg.oauth?.clientId) client = { clientId: cfg.oauth.clientId, ...(secret ? { clientSecret: secret, authMethod: pickAuthMethod(d.tokenAuthMethods) } : {}) };
      // The server accepts KesherAI's metadata document address as its id (CIMD): nothing to register or keep.
      else if (cimd) client = cimd;
      else if (cached) client = { clientId: cached.clientId, ...(cached.clientSecret ? { clientSecret: cached.clientSecret, authMethod: cached.authMethod ?? pickAuthMethod(d.tokenAuthMethods) } : {}) };
      else {
        client = await registerClient(d, lb.redirectUri);
        this.clients[id] = { issuer: d.issuer, ...client, redirectUri: lb.redirectUri };
        await this.saveAuth();
      }
    } catch (e) {
      forget();
      throw e;
    }
    const pkce = pkcePair();
    const url = authorizeUrl(d, client, { redirectUri: lb.redirectUri, state, challenge: pkce.challenge });
    // 3. The browser's answer: the code for tokens, saved sealed, then reconnect.
    const done = (async () => {
      try {
        const code = await lb.code;
        const t = await exchangeCode(d.tokenEndpoint, client, { code, verifier: pkce.verifier, redirectUri: lb.redirectUri, resource: d.resource });
        if (originOf(this.servers.find((s) => s.id === id)?.url) !== originOf(cfg.url)) throw new Error("The server's address changed during the sign-in. Sign in again.");
        this.auth[id] = {
          accessToken: t.accessToken,
          ...(t.refreshToken ? { refreshToken: t.refreshToken } : {}),
          ...(t.expiresAt ? { expiresAt: t.expiresAt } : {}),
          tokenEndpoint: d.tokenEndpoint,
          clientId: client.clientId,
          ...(client.clientSecret ? { clientSecret: client.clientSecret, ...(client.authMethod ? { authMethod: client.authMethod } : {}) } : {}),
          resource: d.resource,
          issuer: d.issuer,
          ...(t.account ? { account: t.account } : {}),
          // No scope in the answer means the one asked for was granted (RFC 6749 §5.1); kept for a later step-up.
          ...(t.scope || d.scope ? { scope: t.scope || d.scope } : {}),
          at: Date.now(),
        };
        await this.saveAuth();
        await this.keeper?.changed();
        this.disconnect(id);
        // Connected again: the tool calls that waited for this sign-in run now.
        void this.connect(id).then(() => true, () => false).then((ok) => {
          for (const w of [...(this.signInWaiters.get(id) ?? [])]) w(ok);
        });
        return cfg.name;
      } catch (e) {
        // A kept client that did not work (the service may have dropped it): register a new one next time.
        if (cached && this.clients[id]?.clientId === cached.clientId) {
          delete this.clients[id];
          await this.saveAuth();
        }
        throw e;
      } finally {
        forget();
      }
    })();
    done.catch(() => undefined);
    return { url, done };
  }

  /**
   * Imports servers from a Claude Desktop / Cursor style config
   * (`{"mcpServers": {"name": {"command", "args", "env"} | {"url", "headers"}}}`).
   *
   * @param json - The pasted config.
   * @returns The ids added.
   */
  async importConfig(json: string): Promise<string[]> {
    let parsed: { mcpServers?: Record<string, Json>; servers?: Record<string, Json> };
    try {
      parsed = JSON.parse(json) as typeof parsed;
    } catch {
      throw new Error("That is not valid JSON.");
    }
    const entries = Object.entries(parsed.mcpServers ?? parsed.servers ?? {});
    if (!entries.length) throw new Error('No servers found. Paste a config with "mcpServers".');
    const added: string[] = [];
    for (const [name, v] of entries) {
      const id = name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || `server-${added.length + 1}`;
      // A Claude Desktop remote connector through `mcp-remote` becomes the online connector itself (mcp-import.ts).
      const bridge = typeof v.command === "string" && Array.isArray(v.args) ? remoteBridge(v.command, v.args.filter((x): x is string => typeof x === "string")) : undefined;
      const url = bridge?.url ?? ((v.url ?? v.serverUrl) as string | undefined);
      await this.upsert(
        url
          ? { id, name, transport: "http", url, headers: bridge?.headers ?? (v.headers as Record<string, string>) ?? {}, enabled: true }
          : { id, name, transport: "stdio", command: String(v.command ?? ""), args: (v.args as string[]) ?? [], env: (v.env as Record<string, string>) ?? {}, enabled: true },
      );
      added.push(id);
    }
    return added;
  }

  /** @returns The servers with their secrets (for syncing between the user's own computers). */
  async exportRaw(): Promise<McpServerConfig[]> {
    await this.load();
    return this.servers.map((x) => ({ ...x }));
  }

  /** Reconnects every enabled server that is in error (e.g. after installing Node.js). */
  async retryFailed(): Promise<void> {
    await Promise.all(this.servers.filter((s) => s.enabled && this.live.get(s.id)?.status.state === "error").map((s) => this.connect(s.id).catch(() => undefined)));
  }

  /** Stops every server program. */
  close(): void {
    for (const id of [...this.live.keys()]) this.disconnect(id);
  }
}

/**
 * The approved lists' pins. A file or an entry that is there and cannot be read gives a pin nothing matches, so those
 * servers stay blocked until approved again (a missing file is a first start).
 */
async function readPins(file: string, ids: readonly string[]): Promise<Record<string, McpPin>> {
  const broken = (): McpPin => ({ sha256: "", at: 0, tools: [] });
  let saved: unknown;
  try {
    saved = JSON.parse(await readFile(file, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
  }
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return Object.fromEntries(ids.map((id) => [id, broken()]));
  const good = (p: Partial<McpPin> | null) => typeof p?.sha256 === "string" && typeof p.at === "number" && Array.isArray(p.tools);
  return Object.fromEntries(Object.entries(saved as Record<string, McpPin>).map(([id, p]) => [id, good(p) ? p : broken()]));
}

/**
 * Where Unity's AI Assistant package installs its MCP relay on this computer.
 *
 * @returns The program's full path.
 */
export function unityRelay(platform = process.platform, arch = process.arch, home = homedir()): string {
  // The path is for that system, whichever one this runs on (found by the Windows test run).
  const j = platform === "win32" ? win32.join : posix.join;
  if (platform === "win32") return j(home, ".unity", "relay", "relay_win.exe");
  if (platform === "darwin") {
    const a = arch === "arm64" ? "arm64" : "x64";
    return j(home, ".unity", "relay", `relay_mac_${a}.app`, "Contents", "MacOS", `relay_mac_${a}`);
  }
  return j(home, ".unity", "relay", "relay_linux");
}

/**
 * Updates servers added from older presets that pointed at packages which
 * do not exist (npx mcp-unity, uvx unreal-mcp) to the official servers.
 *
 * @param s - A saved server.
 * @returns The server, updated when needed.
 */
export function migratePreset(s: McpServerConfig): McpServerConfig {
  const p = MCP_PRESETS.find((x) => x.id === s.preset);
  if (!p) return s;
  const old = (s.preset === "unity" && s.command === "npx" && s.args?.includes("mcp-unity")) || (s.preset === "unreal" && s.command === "uvx" && s.args?.includes("unreal-mcp"));
  if (!old) return s;
  const { command: _c, args: _a, env: _e, url: _u, headers: _h, ...rest } = s;
  return p.transport === "http" ? { ...rest, transport: "http", url: p.url!, headers: {} } : { ...rest, transport: "stdio", command: p.command!, args: p.args ?? [], env: {} };
}

/** A ready-made server the user can add with one click. */
export interface McpPreset {
  id: string;
  name: string;
  he: string;
  en: string;
  transport: "stdio" | "http";
  url?: string;
  command?: string;
  args?: string[];
  /** Fields the user fills in (API keys, folders); `env:` or `header:` or `arg:` says where each goes. */
  fields?: Array<{ key: string; label: string; secret?: boolean; target: `env:${string}` | `header:${string}` | "arg"; help?: string; prefix?: string }>;
  /** Online sign-in in the browser (no key to paste). */
  signIn?: boolean;
  /** What must be installed for a program server. */
  needs?: "node" | "uv";
  link?: string;
}

/** Well-known MCP servers, official where the service has one. */
export const MCP_PRESETS: McpPreset[] = [
  { id: "notion", name: "Notion", he: "חיפוש, קריאה וכתיבה של דפים ומסדי נתונים ב-Notion.", en: "Search, read and write Notion pages and databases.", transport: "http", url: "https://mcp.notion.com/mcp", signIn: true, link: "https://developers.notion.com/docs/mcp" },
  { id: "linear", name: "Linear", he: "משימות, פרויקטים ותגובות ב-Linear.", en: "Issues, projects and comments in Linear.", transport: "http", url: "https://mcp.linear.app/mcp", signIn: true, link: "https://linear.app/docs/mcp" },
  { id: "atlassian", name: "Jira & Confluence", he: "Jira (משימות) ו-Confluence (דפים) של Atlassian.", en: "Atlassian Jira (issues) and Confluence (pages).", transport: "http", url: "https://mcp.atlassian.com/v1/mcp", signIn: true, link: "https://support.atlassian.com/atlassian-rovo-mcp-server/" },
  { id: "github", name: "GitHub", he: "מאגרים, Issues ו-Pull Requests. משתמש בחשבון מ\"חיבורים › GitHub\" (או טוקן אישי).", en: "Repositories, issues and pull requests. Uses the account from Connections › GitHub (or a personal access token).", transport: "http", url: "https://api.githubcopilot.com/mcp/", fields: [{ key: "token", label: "GitHub token", secret: true, target: "header:Authorization", prefix: "Bearer ", help: "https://github.com/settings/personal-access-tokens" }], link: "https://github.com/github/github-mcp-server" },
  { id: "vercel", name: "Vercel", he: "פרויקטים, פריסות ולוגים ב-Vercel.", en: "Projects, deployments and logs on Vercel.", transport: "http", url: "https://mcp.vercel.com", signIn: true, link: "https://vercel.com/docs/mcp/vercel-mcp" },
  { id: "sentry", name: "Sentry", he: "שגיאות ותקלות מהאפליקציות שלך.", en: "Errors and issues from your apps.", transport: "http", url: "https://mcp.sentry.dev/mcp", signIn: true, link: "https://docs.sentry.io/product/sentry-mcp/" },
  { id: "unity-mcp", name: "Unity · MCP for Unity", he: "מומלץ: השרת הפופולרי ביותר של הקהילה (קוד פתוח, MIT). עובד מ-Unity 2021.3 ומעלה: סצנות, אובייקטים, סקריפטים, חומרים, קונסול ובדיקות. מתקינים בפרויקט חבילה מ-Git URL: ‏https://github.com/CoplayDev/unity-mcp.git?path=/MCPForUnity#main", en: "Recommended: the community's most used server (open source, MIT). Works from Unity 2021.3: scenes, objects, scripts, materials, console and tests. In your project add the package from Git URL: https://github.com/CoplayDev/unity-mcp.git?path=/MCPForUnity#main", transport: "stdio", command: "uvx", args: ["--from", "mcpforunityserver", "mcp-for-unity", "--transport", "stdio"], needs: "uv", link: "https://coplaydev.github.io/unity-mcp/getting-started/install" },
  { id: "unity", name: "Unity · official", he: "שליטה בעורך Unity (סצנות, אובייקטים, סקריפטים, הקונסול) דרך השרת הרשמי של Unity. צריך בפרויקט את החבילה AI Assistant ‏(com.unity.ai.assistant), והעורך פתוח.", en: "Control the Unity Editor (scenes, objects, scripts, console) through Unity's official server. Needs the AI Assistant package (com.unity.ai.assistant) in your project, with the editor open.", transport: "stdio", command: unityRelay(), args: ["--mcp"], link: "https://docs.unity3d.com/Packages/com.unity.ai.assistant@latest/index.html?subfolder=/manual/integration/unity-mcp-get-started.html" },
  { id: "unreal", name: "Unreal Engine", he: "שליטה בעורך Unreal דרך שרת ה-MCP המובנה של Unreal Engine 5.8: מפעילים את הפלאגין Unreal MCP ואת All Toolsets, ואת Auto Start Server.", en: "Control the Unreal Editor through Unreal Engine 5.8's built-in MCP server: enable the Unreal MCP plugin and All Toolsets, and Auto Start Server.", transport: "http", url: "http://127.0.0.1:8000/mcp", link: "https://dev.epicgames.com/documentation/unreal-engine/unreal-mcp-in-unreal-editor" },
  { id: "filesystem", name: "Files", he: "גישה לתיקייה שתבחר במחשב.", en: "Access to a folder you choose on this computer.", transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem"], needs: "node", fields: [{ key: "folder", label: "Folder", target: "arg" }] },
  { id: "memory", name: "Memory graph", he: "זיכרון ארוך-טווח למודלים (גרף של עובדות).", en: "Long-term memory for models (a graph of facts).", transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-memory"], needs: "node" },
];

/**
 * Reads the sign-in file: sealed (`{v: 2, sealed}`), plain when this run has no system protection (`{v: 2, plain}`),
 * or the older plain map of sign-ins. A file sealed on another computer reads as empty (sign in again).
 *
 * @param text - The file's text ("" when there is none).
 */
export function readAuthStore(text: string): AuthStore {
  const empty: AuthStore = { signIns: {}, clientSecrets: {} };
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    return empty;
  }
  if (!j || typeof j !== "object") return empty;
  const o = j as { v?: unknown; sealed?: unknown; plain?: unknown };
  let store: unknown = o;
  if (o.v === 2) {
    if (typeof o.sealed === "string") {
      const open = unsealText(o.sealed);
      try {
        store = open ? JSON.parse(open) : undefined;
      } catch {
        store = undefined;
      }
    } else store = o.plain;
    const s = store as Partial<AuthStore> | undefined;
    return { signIns: s?.signIns && typeof s.signIns === "object" ? s.signIns : {}, clientSecrets: s?.clientSecrets && typeof s.clientSecrets === "object" ? s.clientSecrets : {}, ...(s?.clients && typeof s.clients === "object" ? { clients: s.clients } : {}) };
  }
  return { signIns: store as Record<string, SavedAuth>, clientSecrets: {} };
}

/**
 * The sign-in file's text: sealed with the system's protection when this run has it.
 *
 * @param store - The sign-ins and client secrets.
 */
export function writeAuthStore(store: AuthStore): string {
  const body = JSON.stringify(store);
  const sealed = sealText(body);
  return JSON.stringify(sealed !== body ? { v: 2, sealed } : { v: 2, plain: store });
}
