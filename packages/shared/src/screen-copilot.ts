import { z } from "zod";

/**
 * Shared schema for the screen co-pilot (research r-20261215-33): the 17 action verbs the agent may
 * ask the desktop/phone side to run, the AG-UI event stream that carries a run to the interface, and
 * the MCP screen-context tools any provider can call. Everything here is plain JSON so it can cross
 * the local server, the phone bridge and an MCP transport unchanged.
 */

/** The 17 action verbs, in a stable order (the UI and the tests rely on it). */
export const SCREEN_ACTION_VERBS = [
  "click",
  "double_click",
  "right_click",
  "hover",
  "drag",
  "scroll",
  "type",
  "key",
  "hotkey",
  "focus",
  "select",
  "open_app",
  "open_url",
  "wait",
  "screenshot",
  "read_text",
  "done",
] as const;

/** One action verb. */
export type ScreenActionVerb = (typeof SCREEN_ACTION_VERBS)[number];

const Point = z.object({ x: z.number().finite(), y: z.number().finite() }).strict();

/** Where an action lands: a screen point, an accessibility-tree node id, or both. */
export const ScreenTargetSchema = z
  .object({
    point: Point.optional(),
    nodeId: z.string().min(1).optional(),
    label: z.string().optional(),
  })
  .strict()
  .refine((t) => t.point !== undefined || t.nodeId !== undefined, { message: "target needs a point or a nodeId" });

/** A screen target (point and/or accessibility node). */
export type ScreenTarget = z.infer<typeof ScreenTargetSchema>;

const base = {
  id: z.string().min(1),
  /** Why the agent wants this step; shown to the user before a confirm. */
  reason: z.string().optional(),
  /** True when the user must confirm before it runs (send, pay, delete…). */
  confirm: z.boolean().optional(),
};

const pointerButton = z.enum(["left", "right", "middle"]);

/** One action the co-pilot asks the device to run, keyed by `verb`. */
export const ScreenActionSchema = z.discriminatedUnion("verb", [
  z.object({ ...base, verb: z.literal("click"), target: ScreenTargetSchema, button: pointerButton.optional() }).strict(),
  z.object({ ...base, verb: z.literal("double_click"), target: ScreenTargetSchema }).strict(),
  z.object({ ...base, verb: z.literal("right_click"), target: ScreenTargetSchema }).strict(),
  z.object({ ...base, verb: z.literal("hover"), target: ScreenTargetSchema }).strict(),
  z.object({ ...base, verb: z.literal("drag"), from: ScreenTargetSchema, to: ScreenTargetSchema }).strict(),
  z
    .object({
      ...base,
      verb: z.literal("scroll"),
      target: ScreenTargetSchema.optional(),
      direction: z.enum(["up", "down", "left", "right"]),
      amount: z.number().int().positive().optional(),
    })
    .strict(),
  z.object({ ...base, verb: z.literal("type"), text: z.string(), target: ScreenTargetSchema.optional() }).strict(),
  z.object({ ...base, verb: z.literal("key"), key: z.string().min(1) }).strict(),
  z.object({ ...base, verb: z.literal("hotkey"), keys: z.array(z.string().min(1)).min(2) }).strict(),
  z.object({ ...base, verb: z.literal("focus"), target: ScreenTargetSchema }).strict(),
  z.object({ ...base, verb: z.literal("select"), target: ScreenTargetSchema, value: z.string() }).strict(),
  z.object({ ...base, verb: z.literal("open_app"), app: z.string().min(1) }).strict(),
  z.object({ ...base, verb: z.literal("open_url"), url: z.string().url() }).strict(),
  z.object({ ...base, verb: z.literal("wait"), ms: z.number().int().min(0).max(60_000) }).strict(),
  z.object({ ...base, verb: z.literal("screenshot"), region: z.object({ x: z.number(), y: z.number(), w: z.number().positive(), h: z.number().positive() }).strict().optional() }).strict(),
  z.object({ ...base, verb: z.literal("read_text"), target: ScreenTargetSchema.optional() }).strict(),
  z.object({ ...base, verb: z.literal("done"), summary: z.string() }).strict(),
]);

/** One screen action. */
export type ScreenAction = z.infer<typeof ScreenActionSchema>;

/** AG-UI event types the co-pilot uses (a subset of the AG-UI protocol). */
export const AG_UI_EVENT_TYPES = [
  "RUN_STARTED",
  "RUN_FINISHED",
  "RUN_ERROR",
  "TEXT_MESSAGE_START",
  "TEXT_MESSAGE_CONTENT",
  "TEXT_MESSAGE_END",
  "TOOL_CALL_START",
  "TOOL_CALL_ARGS",
  "TOOL_CALL_END",
  "STATE_SNAPSHOT",
  "STATE_DELTA",
  "CUSTOM",
] as const;

const ev = { timestamp: z.number().int().nonnegative().optional() };

/** One AG-UI event, keyed by `type`. `CUSTOM` events named `screen.action` / `screen.suggestion` carry co-pilot data. */
export const AgUiEventSchema = z.discriminatedUnion("type", [
  z.object({ ...ev, type: z.literal("RUN_STARTED"), threadId: z.string().min(1), runId: z.string().min(1) }).strict(),
  z.object({ ...ev, type: z.literal("RUN_FINISHED"), threadId: z.string().min(1), runId: z.string().min(1) }).strict(),
  z.object({ ...ev, type: z.literal("RUN_ERROR"), message: z.string(), code: z.string().optional() }).strict(),
  z.object({ ...ev, type: z.literal("TEXT_MESSAGE_START"), messageId: z.string().min(1), role: z.literal("assistant") }).strict(),
  z.object({ ...ev, type: z.literal("TEXT_MESSAGE_CONTENT"), messageId: z.string().min(1), delta: z.string().min(1) }).strict(),
  z.object({ ...ev, type: z.literal("TEXT_MESSAGE_END"), messageId: z.string().min(1) }).strict(),
  z.object({ ...ev, type: z.literal("TOOL_CALL_START"), toolCallId: z.string().min(1), toolCallName: z.string().min(1), parentMessageId: z.string().optional() }).strict(),
  z.object({ ...ev, type: z.literal("TOOL_CALL_ARGS"), toolCallId: z.string().min(1), delta: z.string() }).strict(),
  z.object({ ...ev, type: z.literal("TOOL_CALL_END"), toolCallId: z.string().min(1) }).strict(),
  z.object({ ...ev, type: z.literal("STATE_SNAPSHOT"), snapshot: z.record(z.string(), z.unknown()) }).strict(),
  z
    .object({
      ...ev,
      type: z.literal("STATE_DELTA"),
      delta: z.array(z.object({ op: z.enum(["add", "remove", "replace", "move", "copy", "test"]), path: z.string(), value: z.unknown().optional(), from: z.string().optional() }).strict()),
    })
    .strict(),
  z.object({ ...ev, type: z.literal("CUSTOM"), name: z.string().min(1), value: z.unknown() }).strict(),
]);

/** One AG-UI event. */
export type AgUiEvent = z.infer<typeof AgUiEventSchema>;

/** A proactive suggestion (the co-pilot offers; the user accepts before anything runs). */
export const ScreenSuggestionSchema = z
  .object({
    id: z.string().min(1),
    text: z.string().min(1),
    actions: z.array(ScreenActionSchema),
    confidence: z.number().min(0).max(1).optional(),
  })
  .strict();

/** A proactive suggestion. */
export type ScreenSuggestion = z.infer<typeof ScreenSuggestionSchema>;

/**
 * Checks that a list of AG-UI events is a well-formed stream: every event is valid, it starts with
 * RUN_STARTED, ends with RUN_FINISHED or RUN_ERROR, text messages and tool calls open before they get
 * content and are closed before the run ends, and `screen.action` / `screen.suggestion` CUSTOM values
 * match their schemas.
 * @param events the raw events, in order
 * @returns `{ ok: true, events }` with parsed events, or `{ ok: false, error, index }`
 */
export function validateAgUiStream(events: readonly unknown[]): { ok: true; events: AgUiEvent[] } | { ok: false; error: string; index: number } {
  const out: AgUiEvent[] = [];
  const openText = new Set<string>();
  const openTools = new Set<string>();
  let started = false;
  let ended = false;
  for (let i = 0; i < events.length; i++) {
    const parsed = AgUiEventSchema.safeParse(events[i]);
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "invalid event", index: i };
    const e = parsed.data;
    if (ended) return { ok: false, error: "event after the run ended", index: i };
    if (!started && e.type !== "RUN_STARTED") return { ok: false, error: "stream must start with RUN_STARTED", index: i };
    switch (e.type) {
      case "RUN_STARTED":
        if (started) return { ok: false, error: "RUN_STARTED twice", index: i };
        started = true;
        break;
      case "RUN_FINISHED":
      case "RUN_ERROR":
        if (e.type === "RUN_FINISHED" && (openText.size > 0 || openTools.size > 0)) return { ok: false, error: "run finished with open messages or tool calls", index: i };
        ended = true;
        break;
      case "TEXT_MESSAGE_START":
        if (openText.has(e.messageId)) return { ok: false, error: `message ${e.messageId} already open`, index: i };
        openText.add(e.messageId);
        break;
      case "TEXT_MESSAGE_CONTENT":
        if (!openText.has(e.messageId)) return { ok: false, error: `message ${e.messageId} not open`, index: i };
        break;
      case "TEXT_MESSAGE_END":
        if (!openText.delete(e.messageId)) return { ok: false, error: `message ${e.messageId} not open`, index: i };
        break;
      case "TOOL_CALL_START":
        if (openTools.has(e.toolCallId)) return { ok: false, error: `tool call ${e.toolCallId} already open`, index: i };
        openTools.add(e.toolCallId);
        break;
      case "TOOL_CALL_ARGS":
        if (!openTools.has(e.toolCallId)) return { ok: false, error: `tool call ${e.toolCallId} not open`, index: i };
        break;
      case "TOOL_CALL_END":
        if (!openTools.delete(e.toolCallId)) return { ok: false, error: `tool call ${e.toolCallId} not open`, index: i };
        break;
      case "CUSTOM": {
        const schema = e.name === "screen.action" ? ScreenActionSchema : e.name === "screen.suggestion" ? ScreenSuggestionSchema : undefined;
        if (schema && !schema.safeParse(e.value).success) return { ok: false, error: `bad ${e.name} value`, index: i };
        break;
      }
      default:
        break;
    }
    out.push(e);
  }
  if (!ended) return { ok: false, error: "stream did not end", index: events.length };
  return { ok: true, events: out };
}

/** Input schemas of the MCP screen-context tools, by tool name. */
export const SCREEN_MCP_INPUTS = {
  screen_capture: z.object({ display: z.number().int().nonnegative().optional(), maxWidth: z.number().int().positive().optional() }).strict(),
  screen_a11y_tree: z.object({ app: z.string().optional(), maxDepth: z.number().int().positive().max(50).optional() }).strict(),
  screen_changes: z.object({ sinceMs: z.number().int().nonnegative() }).strict(),
  screen_active_window: z.object({}).strict(),
  screen_act: z.object({ action: ScreenActionSchema }).strict(),
} as const;

/** Name of one MCP screen-context tool. */
export type ScreenMcpToolName = keyof typeof SCREEN_MCP_INPUTS;

/** MCP tool definitions (name, description, JSON Schema) for `tools/list`. */
export const SCREEN_MCP_TOOLS: { name: ScreenMcpToolName; description: string; inputSchema: Record<string, unknown> }[] = (
  [
    ["screen_capture", "Take a screenshot of a display (PNG, base64)."],
    ["screen_a11y_tree", "Read the accessibility tree of the focused or named app."],
    ["screen_changes", "List screen regions that changed since a time (perceptual diff)."],
    ["screen_active_window", "Name, app and bounds of the focused window."],
    ["screen_act", "Run one screen action (one of the 17 verbs); risky actions need the user's confirm."],
  ] as const
).map(([name, description]) => ({ name, description, inputSchema: z.toJSONSchema(SCREEN_MCP_INPUTS[name]) as Record<string, unknown> }));

/**
 * Validates the arguments of an MCP screen-context tool call.
 * @param name the tool name
 * @param args the raw arguments
 * @returns the parsed arguments, or an error message (also for unknown tools)
 */
export function parseScreenMcpCall(name: string, args: unknown): { ok: true; name: ScreenMcpToolName; args: unknown } | { ok: false; error: string } {
  if (!Object.hasOwn(SCREEN_MCP_INPUTS, name)) return { ok: false, error: `unknown tool ${name}` };
  const tool = name as ScreenMcpToolName;
  const parsed = SCREEN_MCP_INPUTS[tool].safeParse(args ?? {});
  return parsed.success ? { ok: true, name: tool, args: parsed.data } : { ok: false, error: parsed.error.issues[0]?.message ?? "invalid arguments" };
}

/**
 * Serializes a screen action to JSON after validating it.
 * @param action the action
 * @returns the JSON text
 */
export function encodeScreenAction(action: ScreenAction): string {
  return JSON.stringify(ScreenActionSchema.parse(action));
}

/**
 * Parses JSON text into a validated screen action.
 * @param text the JSON text
 * @returns the action, or undefined when the text is not JSON or not a valid action
 */
export function decodeScreenAction(text: string): ScreenAction | undefined {
  try {
    const parsed = ScreenActionSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Serializes AG-UI events as server-sent events (`data: <json>` blocks).
 * @param events the events
 * @returns the SSE text
 */
export function encodeAgUiSse(events: readonly AgUiEvent[]): string {
  return events.map((e) => `data: ${JSON.stringify(AgUiEventSchema.parse(e))}\n\n`).join("");
}

/**
 * Parses server-sent-event text back into a validated AG-UI stream.
 * @param text the SSE text
 * @returns the same result as {@link validateAgUiStream}; bad JSON is reported with its index
 */
export function decodeAgUiSse(text: string): ReturnType<typeof validateAgUiStream> {
  const raw: unknown[] = [];
  const blocks = text.split("\n\n").filter((b) => b.trim() !== "");
  for (let i = 0; i < blocks.length; i++) {
    const data = blocks[i]!.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
    try {
      raw.push(JSON.parse(data));
    } catch {
      return { ok: false, error: "bad JSON", index: i };
    }
  }
  return validateAgUiStream(raw);
}
