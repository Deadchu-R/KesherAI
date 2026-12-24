/**
 * Which of KesherAI's tools other AI apps may use through MCP (Roee, 9.12, WORK_LIST item 00): the areas a tool belongs
 * to, the per-area switches, the limits of a call, and the shapes the PC, the hub and the Settings > Connector page share.
 *
 * Plain data and small pure functions only (no Node or browser API), so the PC, the hub's Worker and the web page use
 * one copy. The registry itself (which tools exist right now) lives on the PC (packages/core/src/tool-exposure.ts): a
 * tool joins an area by its NAME, so a new tool of the app shows up for MCP clients without writing it twice.
 */

/** An area of tools, as a client discovers it. */
export interface ExposureArea {
  id: string;
  /** Names for the Settings page. */
  he: string;
  en: string;
  /** One line for an MCP client: what the area is for (English; the client answers in the user's language). */
  about: string;
  /** The tool names in the area. */
  tools: RegExp;
  /** Whether the tools of the area write or change files, projects or the PC (these start OFF). */
  changesFiles: boolean;
}

/** The areas, in the page's order. A tool is in the first area whose `tools` matches it. */
export const EXPOSURE_AREAS: readonly ExposureArea[] = [
  { id: "design", he: "עיצוב", en: "Design", about: "design boards, level layout and material graphs: read what the design canvas holds, arrange and check a level", tools: /^(design_|level_|material_graph$)/, changesFiles: false },
  { id: "3d", he: "תלת־ממד", en: "3D modeling", about: "make a 3D model from a prompt or a picture, add bones, subdivide a mesh, move a mesh's origin (pivot), project its UVs (box, planar, cylindrical) or pack its UV islands, unwrap it along seams or relax its UVs, clean a mesh (merge corners, flip or recalculate normals, close holes, remove loose pieces), make LODs (lighter copies for a game), give surfaces a wall thickness (hollow a mesh, thicken a sheet), add collision shapes (box, sphere, capsule, convex hull; Unreal, Unity, Godot names)", tools: /^(make_3d|model_bones|model_subdivide|model_origin|model_uv|model_unwrap|model_clean|model_lod|model_collision|model_solidify)$/, changesFiles: true },
  { id: "sound", he: "שמע ומוזיקה", en: "Sound and music", about: "make music or a sound effect, speak a text, transcribe a recording, cut a range of a sound, write a piano roll or a drum pattern, convert it to and from a MIDI file, draw volume and pan curves over a WAV, automate a WAV's master volume, limiter ceiling, stereo width and chorus, put effects (limiter, chorus, compressor, reverb) on a WAV, move a recording a few milliseconds later or earlier to line it up", tools: /^(make_music|make_sound|speak_text|transcribe_audio|media_range|piano_roll|roll_midi|sound_automate|sound_master|sound_align|sound_effect)$/, changesFiles: true },
  { id: "pictures", he: "תמונות", en: "Pictures", about: "make, edit, upscale or animate a picture; tileable PBR textures (and cleaning noise from them) and 2D game sprites", tools: /^(generate_image|edit_image|upscale_image|animate_picture|make_pbr_texture|make_ui_sprite|texture_denoise|style_image|heal_image|effect_image|liquify_image|export_image|refine_edge)$/, changesFiles: true },
  { id: "video", he: "וידאו", en: "Video", about: "make a video clip from a prompt or a picture, change a video's speed with a ramp, remove a range and close the gap, lower the music under the voice, turn or flip a video, straighten and crop a video, put named chapters into a video, trim a video's start or end, move subtitle and title times along with a cut", tools: /^(generate_video|video_(speed_ramp|ripple_delete|duck_music|orient|crop|chapters|trim|retime))$/, changesFiles: true },
  { id: "engines", he: "מנועי משחק", en: "Game engines", about: "Unity, Unreal and Godot projects: create, inspect, build, blockout levels, import assets, check a project", tools: /^(unity_|unreal_|godot_|uefn_|game_(find|workspace|texture_audit)$|mod_(new|build)$)/, changesFiles: true },
  { id: "remote", he: "שליטה מהטלפון", en: "Remote control", about: "the phone's live view of this computer: switch 'Faster capture' (GPU H.264) on or off and measure it (frame time, fps, CPU, GPU encode, kbps); and when the phone's own model (Gemini Nano) answers", tools: /^(remote_capture_|phone_model_)/, changesFiles: false },
  { id: "computer", he: "שליטה במחשב", en: "Computer control", about: "look at this computer's screen and apps and act in them (click, type, keys, window controls): the owner says yes to every single call in KesherAI, and each app has its own safety tier (browsers view-only, terminals and code editors click-only)", tools: /^computer_/, changesFiles: true },
  { id: "connectors", he: "מחברים ותוספים", en: "Connectors and plugins", about: "read whether each online connector, Claude extension and Claude Code plugin installed here works, partly or not, and why", tools: /^connector_compat$/, changesFiles: false },
  { id: "study", he: "לימוד", en: "Study", about: "flashcards, quizzes and study decks (read what is due, add a card)", tools: /^(study_|flashcards?_|quiz_|deck_)/, changesFiles: false },
];

/**
 * Tools no MCP client gets, whatever an area's pattern says: they run any code the caller writes (script evaluation, a
 * Python console, a raw editor command). The owner still has them in KesherAI's own chat, where each call asks.
 */
export const NEVER_EXPOSED = /^(unity_script_eval|unity_command|unreal_python|godot_run_script)$/;

/**
 * Tools whose every call asks the owner, even when the tool itself is "read" (it asks inside, per app) and even when
 * the owner allowed the tool "for a while": the computer's screen and apps are never opened to a connected app for
 * longer than one call.
 */
export const ALWAYS_ASK_EXPOSED = /^computer_/;

/** One id of {@link EXPOSURE_AREAS}. */
export type ExposureAreaId = (typeof EXPOSURE_AREAS)[number]["id"];

/** Areas the "Game dev" preset turns on: what "make a small game" needs. */
export const GAME_DEV_PRESET: readonly string[] = ["design", "3d", "sound", "pictures", "engines"];

/**
 * Rigor level for game-dev team mode: controls how much context, checks and tooling each agent receives.
 * - minimal: prototype-friendly, smallest context footprint (no boundary warnings, no per-system extras).
 * - standard: balanced; includes boundary warnings and default system behaviour.
 * - full: production-grade; all checks, overrides and boundary enforcement enabled.
 */
export type GameDevRigor = "minimal" | "standard" | "full";

/** One system that can have its own rigor override inside a game-dev team session. */
export type GameDevSystemId = "design" | "3d" | "sound" | "pictures" | "engines" | "remote" | "computer";

/** Per-session game-dev team mode configuration. */
export interface GameDevTeamConfig {
  /** The base rigor level. */
  rigor: GameDevRigor;
  /** Optional per-system overrides; an undefined entry inherits the base rigor. */
  overrides?: Partial<Record<GameDevSystemId, GameDevRigor>>;
  /** Path prefixes (e.g. "Assets/", "Content/") where boundary warnings apply when rigor >= standard. */
  boundaryPaths?: readonly string[];
}

/** Normalised view of a team config with every field filled in. */
export interface ResolvedGameDevTeamConfig {
  rigor: GameDevRigor;
  overrides: Record<GameDevSystemId, GameDevRigor>;
  boundaryPaths: readonly string[];
}

const RIGOR_VALUES: readonly GameDevRigor[] = ["minimal", "standard", "full"];
const SYSTEM_IDS: readonly GameDevSystemId[] = ["design", "3d", "sound", "pictures", "engines", "remote", "computer"];

/** Whether a value is a valid rigor level. */
export function isGameDevRigor(v: unknown): v is GameDevRigor {
  return typeof v === "string" && (RIGOR_VALUES as readonly string[]).includes(v);
}

/** Whether a value is a known game-dev system id. */
export function isGameDevSystemId(v: unknown): v is GameDevSystemId {
  return typeof v === "string" && (SYSTEM_IDS as readonly string[]).includes(v);
}

/**
 * Cleans an untrusted team-mode config into a resolved one. Unknown rigors fall back to "standard";
 * unknown systems are dropped; non-string boundary paths are dropped.
 *
 * @param raw - Whatever came in from settings or a request body.
 */
export function cleanGameDevTeamConfig(raw: unknown): ResolvedGameDevTeamConfig {
  const base = isGameDevRigor((raw as { rigor?: unknown })?.rigor) ? ((raw as { rigor: GameDevRigor }).rigor) : "standard";
  const overridesIn = ((raw as { overrides?: unknown })?.overrides ?? {}) as Record<string, unknown>;
  const overrides = {} as Record<GameDevSystemId, GameDevRigor>;
  for (const s of SYSTEM_IDS) {
    const v = overridesIn[s];
    overrides[s] = isGameDevRigor(v) ? v : base;
  }
  const bpRaw = (raw as { boundaryPaths?: unknown })?.boundaryPaths;
  const boundaryPaths = Array.isArray(bpRaw) ? bpRaw.filter((p): p is string => typeof p === "string" && p.length > 0) : [];
  return { rigor: base, overrides, boundaryPaths };
}

/** The effective rigor for one system, after applying any override. */
export function effectiveRigor(cfg: ResolvedGameDevTeamConfig, system: GameDevSystemId): GameDevRigor {
  return cfg.overrides[system] ?? cfg.rigor;
}

/**
 * Whether a path triggers a boundary warning under the given config. Minimal mode never warns;
 * standard and full warn when the path starts with one of the configured prefixes.
 *
 * @param cfg - The resolved team config.
 * @param path - A workspace-relative path to check.
 */
export function shouldWarnBoundary(cfg: ResolvedGameDevTeamConfig, path: string): boolean {
  if (cfg.rigor === "minimal") return false;
  if (!path || cfg.boundaryPaths.length === 0) return false;
  return cfg.boundaryPaths.some((p) => path.startsWith(p));
}

/** The limits of the exposure (call sizes, memory of jobs, waits). */
export const EXPOSURE_LIMITS = {
  /** The longest arguments of one call, as JSON text. */
  argsChars: 20_000,
  /** The longest text one call returns (the rest is cut with a note). */
  outputChars: 6_000,
  /** Jobs kept in memory (the newest); a finished one is forgotten after `jobTtlMs`. */
  jobs: 50,
  jobTtlMs: 60 * 60_000,
  /** Calls waiting for the owner's yes at one time, and how long one waits. */
  pending: 20,
  pendingTtlMs: 10 * 60_000,
  /** How long a call waits for a quick tool to finish before it answers with a job id (ms); the hub's line allows less. */
  waitMs: 20_000,
  hubWaitMs: 3_000,
  /** The longest "allow this tool for a while" the owner may give, in minutes. */
  grantMaxMinutes: 60,
  /** Lines of the live action log. */
  log: 100,
  /** A client's `wait` argument, in seconds. */
  waitSecondsMax: 60,
} as const;

/**
 * The area of a tool, or undefined when it is in none (or never exposed).
 *
 * @param name - The tool's name.
 */
export function exposureAreaOf(name: string): string | undefined {
  if (NEVER_EXPOSED.test(name)) return undefined;
  return EXPOSURE_AREAS.find((a) => a.tools.test(name))?.id;
}

/**
 * Whether an area is on: the owner's saved switch, else on only for areas that do not change files.
 *
 * @param areaId - The area.
 * @param saved - The saved switches (`mcpServer.areas`).
 */
export function areaIsOn(areaId: string, saved: Readonly<Record<string, boolean>> | undefined): boolean {
  const a = EXPOSURE_AREAS.find((x) => x.id === areaId);
  if (!a) return false;
  const v = saved?.[areaId];
  return typeof v === "boolean" ? v : !a.changesFiles;
}

/**
 * Keeps only known areas with a true/false value (a saved file or a request body is untrusted).
 *
 * @param x - Whatever came in.
 */
export function cleanAreaSwitches(x: unknown): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  if (!x || typeof x !== "object") return out;
  for (const a of EXPOSURE_AREAS) {
    const v = (x as Record<string, unknown>)[a.id];
    if (typeof v === "boolean") out[a.id] = v;
  }
  return out;
}

/** What a client may do about a tool that is not read-only: `awaiting_approval` waits for the owner's yes in KesherAI. */
export type ExposureJobState = "awaiting_approval" | "running" | "done" | "failed" | "denied" | "cancelled" | "expired";

/** Whether a job state is final. */
export const jobEnded = (s: ExposureJobState): boolean => s === "done" || s === "failed" || s === "denied" || s === "cancelled" || s === "expired";

/** One exposed tool as `kesher_tools` lists it. */
export interface ExposedToolInfo {
  name: string;
  area: string;
  /** The tool's own description (cut), for the client's model. */
  description: string;
  /** Its JSON Schema (returned by `kesher_tools` with a name, so a client can build the call). */
  inputSchema?: Record<string, unknown>;
  /** The app's own risk word: safe, read, write or exec. */
  risk: string;
  /** Whether a call waits for the owner's yes (write and exec tools, and any tool that asks first). */
  needsApproval: boolean;
}

/** One job (a call that took longer than the wait, or waits for approval), as a client and the page see it. */
export interface ExposureJobView {
  jobId: string;
  tool: string;
  area: string;
  state: ExposureJobState;
  startedAt: number;
  endedAt?: number;
  /** The tool's text (cut, personal paths hidden), once done. */
  text?: string;
  /** Pictures, videos and sounds it made (ids in KesherAI's library; the files stay on the PC). */
  assetIds?: string[];
  /** Why it failed or was denied, in one line. */
  error?: string;
  /** The arguments in one short line (for the owner's yes card). */
  argsPreview?: string;
  /** For a call awaiting approval: what the owner sees (the tool's own preview, cut). */
  preview?: string;
}

/** One line of the live action log (what a client asked, and what came of it). */
export interface ExposureLogLine {
  at: number;
  tool: string;
  area: string;
  /** `ok`, `refused` (area off, never exposed, bad arguments), `approval`, `denied`, `failed`. */
  result: "ok" | "refused" | "approval" | "denied" | "failed";
  note?: string;
}

/** What Settings > Connector and its chat card show. */
export interface ExposureStatus {
  /** The master switch ("Claude connector may read and run"): while off, every call is refused. */
  connectorOn: boolean;
  areas: Array<{ id: string; on: boolean; defaultOn: boolean; changesFiles: boolean; tools: number; names?: Array<{ name: string; on: boolean }> }>;
  pending: ExposureJobView[];
  recent: ExposureJobView[];
  log: ExposureLogLine[];
}

/** The JSON Schema types a tool's arguments may have, and the JS check for each. */
const TYPE_CHECK: Record<string, (v: unknown) => boolean> = {
  string: (v) => typeof v === "string",
  number: (v) => typeof v === "number" && Number.isFinite(v),
  integer: (v) => typeof v === "number" && Number.isInteger(v),
  boolean: (v) => typeof v === "boolean",
  array: (v) => Array.isArray(v),
  object: (v) => !!v && typeof v === "object" && !Array.isArray(v),
};

/**
 * The first fault of a call's arguments against the tool's schema, in words (required keys, simple types, enum values,
 * string length, and unknown keys when the schema forbids them). Tools check their own input too; this gives the client
 * a clear reason first and keeps a bad call from reaching a model or an engine.
 *
 * @param schema - The tool's inputSchema.
 * @param args - The client's arguments.
 * @returns The fault, or undefined when the call may go on.
 */
export function checkToolArgs(schema: Record<string, unknown> | undefined, args: unknown): string | undefined {
  if (!args || typeof args !== "object" || Array.isArray(args)) return "arguments must be a JSON object.";
  let json = "";
  try {
    json = JSON.stringify(args);
  } catch {
    return "arguments must be plain JSON.";
  }
  if (json.length > EXPOSURE_LIMITS.argsChars) return `arguments are too long (over ${EXPOSURE_LIMITS.argsChars} characters).`;
  const a = args as Record<string, unknown>;
  const props = (schema?.properties ?? {}) as Record<string, { type?: unknown; enum?: unknown; maxLength?: unknown }>;
  const required = Array.isArray(schema?.required) ? (schema!.required as unknown[]).filter((k): k is string => typeof k === "string") : [];
  const missing = required.find((k) => a[k] === undefined);
  if (missing) return `"${missing}" is required.`;
  for (const [k, v] of Object.entries(a)) {
    const p = props[k];
    if (!p) {
      if (schema?.additionalProperties === false) return `"${k}" is not an argument of this tool.`;
      continue;
    }
    const types = (Array.isArray(p.type) ? p.type : p.type ? [p.type] : []).filter((t): t is string => typeof t === "string");
    if (types.length && !types.some((t) => TYPE_CHECK[t]?.(v) ?? true)) return `"${k}" must be ${types.join(" or ")}.`;
    if (Array.isArray(p.enum) && !p.enum.includes(v)) return `"${k}" must be one of: ${p.enum.map(String).join(", ").slice(0, 200)}.`;
    if (typeof v === "string" && typeof p.maxLength === "number" && v.length > p.maxLength) return `"${k}" is longer than ${p.maxLength} characters.`;
  }
  return undefined;
}

/** One call's answer: the job (done, running or awaiting approval) or the reason it was refused. */
export type ExposureCall = { ok: true; job: ExposureJobView } | { ok: false; error: string };

/**
 * A job as the text an MCP client reads: its fields as JSON plus one `next` line telling the model what to do now
 * (poll with kesher_job, wait for the owner, or read the result). Both MCP servers (the PC's and the hub's) use it.
 *
 * @param j - The job.
 */
export function exposureJobData(j: ExposureJobView): Record<string, unknown> {
  const next =
    j.state === "awaiting_approval" ? "Waiting for the owner's yes in KesherAI (Settings > Connector, or the chat card). Call kesher_job with this jobId in a few seconds; do not call the tool again."
    : j.state === "running" ? "Still working. Call kesher_job with this jobId to follow it (every few seconds); it may take minutes for a model."
    : j.state === "done" ? "Done. The files stay on the PC (assetIds name them in KesherAI's library); use text for the result."
    : j.state === "denied" || j.state === "expired" ? "The owner did not allow it. Do not repeat it unasked; tell the owner what you wanted to do."
    : j.state === "cancelled" ? "Stopped."
    : "It failed; read error, fix the arguments and try again.";
  return { ...j, next };
}

/** What `kesher_tools` answers: the areas (always), and the tools of the asked area, word or name. */
export interface ExposureDirectory {
  areas: Array<{ id: string; about: string; on: boolean; tools: number }>;
  tools: ExposedToolInfo[];
  note?: string;
}
