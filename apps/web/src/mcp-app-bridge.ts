/**
 * McpAppHostBridge (task r-20261203-47): the router for the JSON-RPC messages a tool's own view (MCP Apps, protocol
 * 2026-01-26) sends from its sandboxed frame. No browser parts, so it is tested in node; McpAppView.tsx gives it the
 * frame's messages and posts back what it returns.
 *
 * Rules:
 * - Only JSON-RPC 2.0: `jsonrpc: "2.0"`, a string `method`, an `id` that is a string or a finite number when present,
 *   `params` an object when present. Anything else gets -32600 (Invalid Request) when it has a usable id, and is
 *   dropped otherwise (a notification has no one to answer). The view's responses to the host's own requests are
 *   dropped too.
 * - `ui/initialize` is answered with the host's info, capabilities and context.
 * - `tools/call` is forwarded only for a tool the view's own server declared for it (the `tools` list of
 *   `/api/mcp/servers/:id/ui`); any other name is refused here, before a request leaves the page.
 * - `ui/message` text is cleaned (hidden characters, forged labels and role tokens) and labeled with the host-set
 *   `app_origin` (the view's server), never one the view sends, so it cannot pass as the person's own words.
 * - The other known methods go to their handlers; every unknown request gets -32601 (Method not found), an unknown
 *   notification is ignored.
 */

/** The MCP Apps protocol version the host speaks. */
export const MCP_APP_PROTOCOL = "2026-01-26";

/** JSON-RPC error codes the bridge uses. */
export const RPC_ERRORS = { invalidRequest: -32600, methodNotFound: -32601, invalidParams: -32602, server: -32000 } as const;

/** A JSON-RPC id. */
export type RpcId = string | number;

/** A well-formed JSON-RPC 2.0 request or notification. */
export interface RpcRequest {
  jsonrpc: "2.0";
  id?: RpcId;
  method: string;
  params?: Record<string, unknown>;
}

/** What the bridge sends back: a result or an error for a request id. */
export type RpcResponse = { jsonrpc: "2.0"; id: RpcId; result: unknown } | { jsonrpc: "2.0"; id: RpcId | null; error: { code: number; message: string } };

/** The host context the view gets with `ui/initialize`. */
export interface AppHostContext {
  theme: "light" | "dark";
  locale: string;
  platform: "mobile" | "desktop";
}

/** What the bridge does for the view; each handler belongs to the page. */
export interface McpAppHostDeps {
  /** The tool names the view's server declared for its view (only these are forwarded). */
  tools: readonly string[];
  /** The host context for `ui/initialize`. */
  context: () => AppHostContext;
  /** Runs one of the server's tools (the page's `/app-call`, with its own confirmation). */
  callTool: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  /** Opens an https link (asks the person first); rejects with a reason. */
  openLink?: (url: string) => Promise<void>;
  /** The view's server (connector id): the host-set `app_origin` of its `ui/message` text (the view cannot choose it). */
  appOrigin: string;
  /** Puts text into the message box: already labeled with its `app_origin` ({@link labelAppMessage}). */
  message?: (text: string, from: { app_origin: string }) => void;
  /** The view's wanted height. */
  size?: (height: number) => void;
  /** After `ui/notifications/initialized` (once): send the tool's input and result. */
  initialized?: () => void;
}

/**
 * Checks a message from the frame against JSON-RPC 2.0.
 *
 * @param raw - What `postMessage` delivered.
 * @returns The request, or the reason it is not one (with the id to answer, when it had a usable one).
 */
export function parseRpc(raw: unknown): { ok: true; msg: RpcRequest } | { ok: false; id?: RpcId; reason: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "Not a JSON-RPC object." };
  const m = raw as Record<string, unknown>;
  const idOk = m.id === undefined || typeof m.id === "string" || (typeof m.id === "number" && Number.isFinite(m.id));
  const id = idOk ? (m.id as RpcId | undefined) : undefined;
  if (!idOk) return { ok: false, reason: "The id must be a string or a number." };
  // The view's answer to one of the host's own requests (e.g. ui/resource-teardown): nothing to route or answer.
  if (m.method === undefined && ("result" in m || "error" in m)) return { ok: false, reason: "A response, not a request." };
  if (m.jsonrpc !== "2.0") return { ok: false, id, reason: 'jsonrpc must be "2.0".' };
  if (typeof m.method !== "string" || !m.method) return { ok: false, id, reason: "method must be a string." };
  if (m.params !== undefined && (typeof m.params !== "object" || m.params === null || Array.isArray(m.params))) return { ok: false, id, reason: "params must be an object." };
  return { ok: true, msg: { jsonrpc: "2.0", method: m.method, ...(id !== undefined ? { id } : {}), ...(m.params ? { params: m.params as Record<string, unknown> } : {}) } };
}

/** The label that starts a view's `ui/message` text in the message box. */
export const APP_ORIGIN_LABEL = "[app_origin:";

/**
 * The host-set origin name of a view (its server id), cut to safe characters so it cannot close the label early.
 *
 * @param server - The view's server (connector id).
 * @returns The name used in `app_origin`.
 */
export function appOriginName(server: string): string {
  return server.replace(/[^\w.@-]/g, "_").slice(0, 80) || "unknown";
}

/**
 * Cleans a view's message text against prompt injection: drops invisible and direction-changing characters (hidden
 * text) and other control characters except newline and tab, and breaks any `[app_origin:` label or chat-template role
 * token inside the text, so a view cannot pretend a part of it comes from another app, the person or the system.
 *
 * @param text - The text the view sent.
 * @returns The text to show.
 */
export function cleanAppText(text: string): string {
  return text
    .replace(/\p{Cf}|[^\P{Cc}\n\t]/gu, "")
    .replace(/\[\s*app_origin\s*:/gi, "[app-origin (quoted):")
    .replace(/<\|[^|>]{0,40}\|>/g, "")
    .replace(/<\/?\s*(system|user|assistant|human)\s*>/gi, "")
    .trim();
}

/**
 * Labels a view's message with the host-set `app_origin`, so the person and the model see it came from the app, not
 * the person.
 *
 * @param text - The cleaned text ({@link cleanAppText}).
 * @param server - The view's server (connector id).
 * @returns `[app_origin: <server>]` on the first line, then the text.
 */
export function labelAppMessage(text: string, server: string): string {
  return `${APP_ORIGIN_LABEL} ${appOriginName(server)}]\n${text}`;
}

/** The JSON-RPC router between a view's frame and KesherAI. */
export class McpAppHostBridge {
  private ready = false;
  private readonly tools: Set<string>;

  /** @param deps - The page's handlers and the declared tools. */
  constructor(private readonly deps: McpAppHostDeps) {
    this.tools = new Set(deps.tools);
  }

  /**
   * Whether the view may call a tool: its server declared it for the view.
   *
   * @param name - The tool's name.
   */
  mayCall(name: string): boolean {
    return this.tools.has(name);
  }

  /**
   * Routes one message from the frame.
   *
   * @param raw - What `postMessage` delivered.
   * @returns The response to post back, or undefined for a notification (or a message with no usable id).
   */
  async handle(raw: unknown): Promise<RpcResponse | undefined> {
    const parsed = parseRpc(raw);
    if (!parsed.ok) return parsed.id === undefined ? undefined : this.error(parsed.id, RPC_ERRORS.invalidRequest, parsed.reason);
    const { id, method } = parsed.msg;
    const p = parsed.msg.params ?? {};
    const ok = (result: unknown): RpcResponse | undefined => (id === undefined ? undefined : { jsonrpc: "2.0", id, result });
    const fail = (code: number, message: string): RpcResponse | undefined => (id === undefined ? undefined : this.error(id, code, message));
    switch (method) {
      case "ui/initialize": {
        const c = this.deps.context();
        return ok({
          protocolVersion: MCP_APP_PROTOCOL,
          hostInfo: { name: "KesherAI", version: "1" },
          hostCapabilities: { openLinks: {}, serverTools: {}, logging: {} },
          hostContext: { theme: c.theme, displayMode: "inline", availableDisplayModes: ["inline"], locale: c.locale, platform: c.platform, containerDimensions: { maxHeight: 800 } },
        });
      }
      case "ui/notifications/initialized":
        if (!this.ready) {
          this.ready = true;
          this.deps.initialized?.();
        }
        return undefined;
      case "ui/notifications/size-changed":
        if (typeof p.height === "number" && Number.isFinite(p.height)) this.deps.size?.(Math.max(60, Math.min(800, Math.ceil(p.height))));
        return undefined;
      case "ping":
        return ok({});
      case "tools/call": {
        const name = p.name;
        if (typeof name !== "string" || !name) return fail(RPC_ERRORS.invalidParams, "tools/call needs a tool name.");
        if (p.arguments !== undefined && (typeof p.arguments !== "object" || p.arguments === null || Array.isArray(p.arguments))) return fail(RPC_ERRORS.invalidParams, "arguments must be an object.");
        if (!this.mayCall(name)) return fail(RPC_ERRORS.invalidParams, `This app's server did not declare the tool "${name}".`);
        try {
          return ok(await this.deps.callTool(name, (p.arguments ?? {}) as Record<string, unknown>));
        } catch (e) {
          return fail(RPC_ERRORS.server, (e as Error).message);
        }
      }
      case "ui/open-link": {
        if (!this.deps.openLink) return fail(RPC_ERRORS.methodNotFound, "Not supported: ui/open-link");
        try {
          await this.deps.openLink(String(p.url ?? ""));
          return ok({});
        } catch (e) {
          return fail(RPC_ERRORS.server, (e as Error).message);
        }
      }
      case "ui/message": {
        // Only the text parts; the view's own `role`, `app_origin` or `from` fields are ignored (the host sets the origin).
        const content = Array.isArray(p.content) ? (p.content as Array<{ type?: unknown; text?: unknown }>) : [];
        const text = cleanAppText(content.filter((c) => c?.type === "text" && typeof c.text === "string" && c.text).map((c) => c.text as string).join("\n")).slice(0, 4000);
        if (text) this.deps.message?.(labelAppMessage(text, this.deps.appOrigin), { app_origin: appOriginName(this.deps.appOrigin) });
        return ok({});
      }
      case "ui/update-model-context":
      case "notifications/message":
        return ok({});
      case "ui/request-display-mode":
        return ok({ mode: "inline" });
      default:
        return fail(RPC_ERRORS.methodNotFound, `Not supported: ${method}`);
    }
  }

  private error(id: RpcId, code: number, message: string): RpcResponse {
    return { jsonrpc: "2.0", id, error: { code, message } };
  }
}
