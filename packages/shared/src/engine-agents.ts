/**
 * Specialised engine agents: the registry every client shares, the router and the step card's reducer
 * (docs/research/r-20261129-01.md "Recommended design for KesherAI"; WORK_LIST "Specialised engine agents").
 *
 * One contract for three agents: `{job, engine, constraints}` in, `{artifacts, verification, diffs}` out. The chat
 * model hands an engine job to one agent with the `engine_agent` tool (packages/core/src/engine-agent.ts); the agent is
 * an engine specialist sub-agent (engine-specialists.ts) with its own prompt and tool allowlist, and a verifier checks
 * what it changed. This file is pure (no Node, no React), so the PC app, the phone and the eval runner use it alike.
 */
import { SPECIALIST_IDS, SPECIALISTS, type SpecialistId } from "./engine-specialists.js";

/** The engines an agent can work in. */
export type GameEngineId = "unity" | "unreal" | "godot" | "web3d";

/** One engine preset: default path rules and model tier routing for a project type. */
export interface EnginePreset {
  id: GameEngineId;
  en: string;
  he: string;
  /** Glob patterns that mark this engine's source files (for path rules). */
  pathRules: readonly string[];
  /** Model tier routing: which roles use fast local vs heavy coding models. */
  tiers: {
    /** Fast local model roles (lookup, small edits, readback). */
    fast: readonly string[];
    /** Heavy coding model roles (build, complex generation, graph editing). */
    heavy: readonly string[];
  };
}

/** Engine specialist presets: selecting one populates default path rules and model tier routing. */
export const ENGINE_PRESETS: Readonly<Record<GameEngineId, EnginePreset>> = {
  unreal: {
    id: "unreal",
    en: "Unreal Engine 5",
    he: "Unreal Engine 5",
    pathRules: ["Source/**/*.cpp", "Source/**/*.h", "Content/**/*.uasset", "Config/**/*.ini", "*.uproject"],
    tiers: {
      fast: ["lookup", "readback", "inspect", "list_source"],
      heavy: ["build", "materials", "vfx", "level", "graph", "compile"],
    },
  },
  unity: {
    id: "unity",
    en: "Unity",
    he: "Unity",
    pathRules: ["Assets/**/*.cs", "Assets/**/*.shader", "Assets/**/*.unity", "Packages/**/*.json", "ProjectSettings/**/*"],
    tiers: {
      fast: ["lookup", "readback", "inspect", "console"],
      heavy: ["build", "materials", "vfx", "level", "script_eval", "recompile"],
    },
  },
  godot: {
    id: "godot",
    en: "Godot 4",
    he: "Godot 4",
    pathRules: ["**/*.gd", "**/*.tscn", "**/*.tres", "**/*.shader", "project.godot"],
    tiers: {
      fast: ["lookup", "readback", "tree", "get"],
      heavy: ["build", "materials", "vfx", "level", "edit", "run_script"],
    },
  },
  web3d: {
    id: "web3d",
    en: "Web/3D",
    he: "Web/3D",
    pathRules: ["src/**/*.ts", "src/**/*.tsx", "src/**/*.js", "src/**/*.jsx", "**/*.glsl", "**/*.wgsl", "package.json"],
    tiers: {
      fast: ["lookup", "readback", "lint", "typecheck"],
      heavy: ["build", "materials", "vfx", "level", "test", "bundle"],
    },
  },
};

/** The preset ids, in display order. */
export const ENGINE_PRESET_IDS = Object.keys(ENGINE_PRESETS) as readonly GameEngineId[];

/** Whether a value is an engine preset id. */
export function isEnginePreset(x: unknown): x is GameEngineId {
  return typeof x === "string" && ENGINE_PRESET_IDS.includes(x as GameEngineId);
}

/** The verifier's checks, in the order they run. */
export type VerifyStep = "readback" | "compile" | "screenshot";

/** Something an agent cannot do yet, because no engine tool for it exists (shown and told to the model; never faked). */
export interface UnsupportedPart {
  engine: GameEngineId;
  /** What is missing, in English (the model reads it). */
  what: string;
  he: string;
}

/** One specialised engine agent, as every client knows it. */
export interface EngineAgentDef {
  id: SpecialistId;
  he: string;
  en: string;
  /** The engines it has tools for (at least partly). */
  engines: readonly GameEngineId[];
  /** Its verifier's checks. `screenshot` runs only with the experimental setting on. */
  verify: readonly VerifyStep[];
  /** Read tools the verifier may call for a read-back, first present one wins (each must take no required input). */
  readback: readonly string[];
  /** Read tools that report compile or validation errors (the engine's console or log). */
  compile: readonly string[];
  /** Tools that take a picture of the editor view (experimental check). */
  screenshot: readonly string[];
  /** Words that send a job to it when the chat does not name an agent. */
  keywords: RegExp;
  /** What it cannot do yet (no tool exists). */
  unsupported: readonly UnsupportedPart[];
}

const READBACK = ["level_describe", "unreal_inspect_level", "godot_tree"] as const;
const COMPILE = ["unity_console", "godot_log", "unreal_status"] as const;
const SHOTS = ["unity_screenshot", "godot_screenshot"] as const;

/** The three agents (their names and icons come from {@link SPECIALISTS}). */
export const ENGINE_AGENT_DEFS: Readonly<Record<SpecialistId, EngineAgentDef>> = {
  materials: {
    id: "materials",
    he: SPECIALISTS.materials.he,
    en: SPECIALISTS.materials.en,
    engines: ["unity", "unreal", "godot"],
    verify: ["readback", "compile", "screenshot"],
    readback: READBACK,
    compile: COMPILE,
    screenshot: SHOTS,
    keywords: /\b(material|materials|shader|texture|textures|pbr|albedo|normal ?map|roughness|metallic)\b|חומר|חומרים|טקסטור|שיידר/i,
    unsupported: [
      { engine: "unreal", what: "compiling a new master material graph (only instances of existing materials and applying them)", he: "בניית חומר-אב חדש עם גרף (רק מופעים של חומרים קיימים והחלה)" },
      { engine: "godot", what: "a ShaderMaterial graph (StandardMaterial3D through godot_edit only)", he: "גרף ShaderMaterial (רק StandardMaterial3D דרך godot_edit)" },
    ],
  },
  vfx: {
    id: "vfx",
    he: SPECIALISTS.vfx.he,
    en: SPECIALISTS.vfx.en,
    engines: ["unity", "unreal", "godot"],
    verify: ["readback", "compile", "screenshot"],
    readback: READBACK,
    compile: COMPILE,
    screenshot: SHOTS,
    keywords: /\b(vfx|niagara|particle|particles|effect|effects|smoke|fire|sparks|explosion|trail)\b|אפקט|חלקיק|עשן|אש|ניצוצ|פיצוץ/i,
    unsupported: [
      { engine: "unity", what: "building a VFX Graph asset (Particle System only; for VFX Graph the spec is written and the user starts the graph)", he: "בניית נכס VFX Graph (רק Particle System)" },
      { engine: "unreal", what: "editing Niagara modules and emitters directly (a template copy, placement and user parameters only)", he: "עריכת מודולים ואמיטרים של Niagara (רק העתק תבנית, מיקום ופרמטרים)" },
    ],
  },
  level: {
    id: "level",
    he: SPECIALISTS.level.he,
    en: SPECIALISTS.level.en,
    engines: ["unity", "unreal", "godot"],
    verify: ["readback", "compile", "screenshot"],
    readback: READBACK,
    compile: COMPILE,
    screenshot: SHOTS,
    keywords: /\b(level|levels|blockout|block-out|layout|room|rooms|corridor|navmesh|lighting|map)\b|שלב|שלבים|בלוק|חדר|מסדרון|תאורה|מפה/i,
    unsupported: [
      { engine: "unity", what: "ProBuilder meshes (primitives and prefabs only)", he: "רשתות ProBuilder (רק צורות בסיס ופריפאבים)" },
    ],
  },
};

/**
 * Picks the agent for a job from its words, when the chat names none: the agent with the most keyword hits; a tie
 * or no hit gives none (the chat then names one or does the job itself).
 *
 * @param job - The job as the chat wrote it.
 * @returns The agent's id, or undefined.
 */
export function routeJob(job: string): SpecialistId | undefined {
  let best: SpecialistId | undefined;
  let top = 0;
  let tie = false;
  for (const id of SPECIALIST_IDS) {
    const re = new RegExp(ENGINE_AGENT_DEFS[id].keywords.source, "gi");
    const hits = job.match(re)?.length ?? 0;
    if (hits > top) [best, top, tie] = [id, hits, false];
    else if (hits && hits === top) tie = true;
  }
  return tie ? undefined : best;
}

/** One check's result on the step card. */
export interface VerifyCheck {
  step: VerifyStep;
  ok: boolean;
  /** What was found (short, English: the model reads it too). */
  detail: string;
  /** The check could not run (no such tool here, or the experimental setting is off): shown as "–", never a failure. */
  skipped?: boolean;
}

/** The surface data kind of the `engine_agent` tool's result (apps/web/src/engine-agent-surface.ts). */
export const ENGINE_AGENT_KIND = "engine-agent";

/** The step card's state: the agent's whole job as the chat shows it (also the tool's `surface` data). */
export interface EngineAgentCard {
  agent: SpecialistId;
  engine?: GameEngineId;
  job: string;
  /** The tools it ran, one line each ("unity_vfx: create fire"). */
  steps: string[];
  /** What it made or changed (asset paths, object names), as its tools reported. */
  artifacts: string[];
  /** The scene diffs or previews of its changes. */
  diffs: string[];
  verification: VerifyCheck[];
  /** The checks failed once and the job went back to the same agent. */
  retried: boolean;
  state: "running" | "verifying" | "done" | "failed";
  /** The agent's last report, short. */
  report?: string;
}

/** What changes the step card while the job runs. */
export type EngineAgentEvent =
  | { type: "start"; agent: SpecialistId; engine?: GameEngineId; job: string }
  | { type: "step"; line: string }
  | { type: "change"; artifact?: string; diff?: string }
  | { type: "verify"; checks: VerifyCheck[] }
  | { type: "retry" }
  | { type: "end"; report: string };

const MAX_LINES = 40;
const keep = (list: string[], v: string) => (v && !list.includes(v) ? [...list, v].slice(-MAX_LINES) : list);

/**
 * The step card's reducer: the PC builds the card with it while the job runs, and the card shows its last state.
 * A verification replaces the one before (a retry is checked again); the job ends "done" only when the last
 * verification passed (skipped checks do not count against it).
 *
 * @param s - The card so far (undefined before "start").
 * @param e - What happened.
 * @returns The new card (the old one is not changed).
 */
export function reduceEngineAgent(s: EngineAgentCard | undefined, e: EngineAgentEvent): EngineAgentCard | undefined {
  if (e.type === "start") return { agent: e.agent, ...(e.engine ? { engine: e.engine } : {}), job: e.job.slice(0, 300), steps: [], artifacts: [], diffs: [], verification: [], retried: false, state: "running" };
  if (!s) return s;
  switch (e.type) {
    case "step":
      return { ...s, steps: [...s.steps, e.line.slice(0, 160)].slice(-MAX_LINES) };
    case "change":
      return { ...s, artifacts: keep(s.artifacts, (e.artifact ?? "").slice(0, 200)), diffs: keep(s.diffs, (e.diff ?? "").slice(0, 2000)) };
    case "verify":
      return { ...s, verification: e.checks, state: "verifying" };
    case "retry":
      return { ...s, retried: true, state: "running" };
    case "end":
      return { ...s, report: e.report.slice(0, 1500), state: verifyPassed(s.verification) ? "done" : "failed" };
  }
}

/** @returns Whether every check that ran passed (at least one must have run). */
export function verifyPassed(checks: readonly VerifyCheck[]): boolean {
  const ran = checks.filter((c) => !c.skipped);
  return ran.length > 0 && ran.every((c) => c.ok);
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/**
 * Reads a step card from a tool result's surface data (it crosses the network to the phone, so it is checked).
 *
 * @param v - The data.
 * @returns The card, or undefined when it is not one.
 */
export function parseEngineAgentCard(v: unknown): EngineAgentCard | undefined {
  if (!isObj(v) || !SPECIALIST_IDS.includes(v.agent as SpecialistId) || typeof v.job !== "string") return undefined;
  const states = ["running", "verifying", "done", "failed"];
  const engines = ["unity", "unreal", "godot", "web3d"];
  const steps: VerifyStep[] = ["readback", "compile", "screenshot"];
  return {
    agent: v.agent as SpecialistId,
    ...(engines.includes(v.engine as string) ? { engine: v.engine as GameEngineId } : {}),
    job: v.job,
    steps: strings(v.steps),
    artifacts: strings(v.artifacts),
    diffs: strings(v.diffs),
    verification: (Array.isArray(v.verification) ? v.verification : [])
      .filter((c): c is Record<string, unknown> => isObj(c) && steps.includes(c.step as VerifyStep))
      .map((c) => ({ step: c.step as VerifyStep, ok: c.ok === true, detail: typeof c.detail === "string" ? c.detail : "", ...(c.skipped === true ? { skipped: true } : {}) })),
    retried: v.retried === true,
    state: states.includes(v.state as string) ? (v.state as EngineAgentCard["state"]) : "failed",
    ...(typeof v.report === "string" ? { report: v.report } : {}),
  };
}
