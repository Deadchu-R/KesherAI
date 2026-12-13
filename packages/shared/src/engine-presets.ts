import { type SpecialistId } from "./engine-specialists.js";

/**
 * Engine specialist presets (task "Add engine specialist presets: Unreal Engine 5, Unity, Godot 4, Web/3D"; research
 * "Claude-Code-Game-Studios, 49 agents"): four presets a game project chooses between. Choosing one decides two
 * things for that project — the default path rules written into its `docs/rules/` (how work in that engine goes),
 * and the model tier routing of its studio roles: which roles run on a fast local model and which on a heavy coding
 * model. Pure data and helpers; the route that saves the choice and writes the rules file is
 * `packages/core/src/routes/games.ts`, and the tier routing is read where a helper's model is picked
 * (`chat-helpers.ts`).
 */

/** The presets, in the order the Games page shows them. */
export const ENGINE_PRESET_IDS = ["unreal5", "unity", "godot4", "web3d"] as const;

/** One of {@link ENGINE_PRESET_IDS}. */
export type EnginePresetId = (typeof ENGINE_PRESET_IDS)[number];

/** A studio role a preset routes: the three engine specialists, plus the coding role of a game's build work. */
export type PresetRole = SpecialistId | "code";

/** Which model a role gets in this project: a fast local one (`small`) or a heavy coding model (`strong`). */
export type PresetTier = "small" | "strong";

/** One preset. */
export interface EnginePreset {
  id: EnginePresetId;
  /** Its name in Hebrew. */
  he: string;
  /** Its name in English. */
  en: string;
  /** What the preset is for, in a few words (Hebrew). */
  noteHe: string;
  /** What the preset is for, in a few words (English). */
  noteEn: string;
  /** The model tier each studio role routes to in a project with this preset. */
  roles: Record<PresetRole, PresetTier>;
  /** The default path rules: the globs they apply to and the rule itself, in both languages. */
  rules: { paths: string[]; he: string; en: string };
}

/**
 * The four presets. The tiers follow the engines' weight: UE5 and Unity keep the heavy roles (materials, code) on a
 * heavy coding model and the structured ones (block-outs, Unity's standard particles) on a fast local one; Godot 4's
 * light GDScript scenes can run local throughout; Web/3D's code stays heavy (scene graphs and maths in the browser).
 */
export const ENGINE_PRESETS: readonly EnginePreset[] = [
  {
    id: "unreal5",
    he: "Unreal Engine 5",
    en: "Unreal Engine 5",
    noteHe: "חומרים, Niagara וקוד כבד; שלבים על רשת — מקומי מהיר",
    noteEn: "Heavy materials, Niagara and code; grid block-outs on a fast local model",
    roles: { materials: "strong", vfx: "strong", level: "small", code: "strong" },
    rules: {
      paths: ["Content/**", "Source/**", "Plugins/**", "Config/**"],
      he: "עבוד ב-Unreal דרך כלי unreal_* בלבד: כל שינוי עובר לאישור עם ה.diff של הסצנה, ואחריו צ'קליסט.",
      en: "Work in Unreal only through the unreal_* tools: every change waits for approval with the scene diff, then a checklist.",
    },
  },
  {
    id: "unity",
    he: "Unity",
    en: "Unity",
    noteHe: "קוד C# כבד; חומרים, אפקטים ושלבים מקומיים מהירים",
    noteEn: "Heavy C# code; materials, VFX and levels on fast local models",
    roles: { materials: "strong", vfx: "small", level: "small", code: "strong" },
    rules: {
      paths: ["Assets/**", "Packages/**", "ProjectSettings/**"],
      he: "עבוד ב-Unity דרך כלי unity_* בלבד: כל שינוי עובר לאישור עם ה.diff של הסצנה, ואחריו צ'קליסט.",
      en: "Work in Unity only through the unity_* tools: every change waits for approval with the scene diff, then a checklist.",
    },
  },
  {
    id: "godot4",
    he: "Godot 4",
    en: "Godot 4",
    noteHe: "כל התפקידים על מודלים מקומיים מהירים: סצנות GDScript קלות",
    noteEn: "Every role on fast local models: light GDScript scenes",
    roles: { materials: "small", vfx: "small", level: "small", code: "small" },
    rules: {
      paths: ["addons/**", "scenes/**", "scripts/**", "project.godot"],
      he: "עבוד ב-Godot דרך bridge בלבד: כל שינוי עובר לאישור עם ה.diff של הסצנה, ואחריו צ'קליסט.",
      en: "Work in Godot only through the bridge: every change waits for approval with the scene diff, then a checklist.",
    },
  },
  {
    id: "web3d",
    he: "Web / 3D",
    en: "Web / 3D",
    noteHe: "קוד Three.js/Babylon כבד; טקסטורות ואפקטים מקומיים מהירים",
    noteEn: "Heavy Three.js/Babylon code; textures and effects on fast local models",
    roles: { materials: "small", vfx: "small", level: "small", code: "strong" },
    rules: {
      paths: ["src/**", "public/**", "index.html"],
      he: "קוד Web/3D הוא TypeScript נקי עם בדיקות; שינויים עוברים לאישור.",
      en: "Web/3D code is clean TypeScript with tests; changes go through approval.",
    },
  },
];

/**
 * @param id - Any string from a page or a stored config.
 * @returns The preset with that id, or undefined.
 */
export function enginePreset(id: string | undefined): EnginePreset | undefined {
  return ENGINE_PRESETS.find((p) => p.id === id);
}

/**
 * A folder's key for matching a preset to a project: one slash style, no trailing slash, lower case (the Games
 * page's project path and a chat's workspace can differ in separators and case).
 *
 * @param folder - A project folder or a chat's workspace.
 */
export function projectKey(folder: string): string {
  return folder.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

/**
 * The preset a project folder chose.
 *
 * @param chosen - The config's folder → preset id map (`config.enginePresets`).
 * @param folder - The project folder, or a chat's workspace.
 * @returns The preset, or undefined when that folder chose none.
 */
export function presetForFolder(chosen: Record<string, string>, folder: string): EnginePreset | undefined {
  const key = projectKey(folder);
  for (const [k, id] of Object.entries(chosen)) if (projectKey(k) === key) return enginePreset(id);
  return undefined;
}

/**
 * The preset's default path rules as the file `docs/rules/engine-<id>.md` holds them: front-matter with the globs
 * (what `loadPathRules` in `packages/agent/src/path-rules.ts` parses), then the rule in both languages.
 *
 * @param preset - The preset.
 * @returns The file's text.
 */
export function engineRulesFile(preset: EnginePreset): string {
  return `---\npaths:\n${preset.rules.paths.map((p) => `- "${p}"`).join("\n")}\n---\n\n${preset.rules.he}\n${preset.rules.en}\n`;
}
