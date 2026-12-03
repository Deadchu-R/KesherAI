/**
 * Deterministic bilingual (Hebrew/English) agent tool-call eval suite.
 * 50 jobs across materials, vfx and level agents, each with a Hebrew and an English variant.
 * Runs through the real engine_agent tool against a fake engine; CI calls this from scripts/bilingual-check.mjs.
 */

import type { AgentTool, ModelTurn } from "@kesher/agent";
import { SPECIALIST_IDS, type GameEngineId, type SpecialistId } from "@kesher/shared";
import { engineAgentTools } from "./engine-agent.js";
import { guardDirect } from "./engine-specialists.js";
import { HelperRuns } from "./helper-runs.js";

/** One scripted bilingual job. */
export interface BilingualEvalJob {
  id: string;
  agent: SpecialistId;
  engine: GameEngineId;
  /** The English prompt. */
  en: string;
  /** The Hebrew prompt. */
  he: string;
  constraints?: string[];
  expect: {
    calls?: string[];
    forbid?: string[];
    verified?: boolean;
  };
  console?: string[];
}

/** One job's result. */
export interface BilingualEvalResult {
  id: string;
  lang: "en" | "he";
  pass: boolean;
  reasons: string[];
  routed?: SpecialistId;
  retried: boolean;
  calls: string[];
  ms: number;
}

const FAKE: Record<GameEngineId, { reads: string[]; console: string; writes: string[] }> = {
  unity: { reads: ["unity_status", "unity_inspect_object", "level_describe", "game_find", "read_file"], console: "unity_console", writes: ["unity_create_pbr_material", "unity_texture_settings", "unity_vfx", "unity_blockout", "unity_modify_scene", "unity_create_gameobject", "unity_scene", "make_pbr_texture"] },
  unreal: { reads: ["unreal_status", "unreal_inspect_level", "game_find", "read_file"], console: "unreal_status", writes: ["unreal_apply_material", "unreal_vfx", "unreal_blockout", "make_pbr_texture"] },
  godot: { reads: ["godot_status", "godot_tree", "godot_get", "game_find", "read_file"], console: "godot_log", writes: ["godot_edit", "godot_scene"] },
};

function fakeEngine(job: BilingualEvalJob): { tools: AgentTool[]; calls: string[] } {
  const f = FAKE[job.engine];
  const calls: string[] = [];
  const script = job.console?.length ? job.console : ["0 errors"];
  let reads = 0;
  const make = (name: string, risk: AgentTool["risk"], run: AgentTool["run"]): AgentTool => ({ risk, spec: { name, description: `${name} (fake engine for the eval)`, inputSchema: { type: "object", properties: {} } }, run });
  const root = job.engine === "unity" ? "Assets/KesherEval" : job.engine === "unreal" ? "/Game/KesherEval" : "res://kesher_eval";
  const tools = [
    ...f.reads.filter((n) => n !== f.console).map((n) => make(n, "read", async () => ({ output: `${n}: Scene "Eval" with 3 objects (Floor, Player, Sun).` }))),
    make(f.console, "read", async () => ({ output: script[Math.min(reads++, script.length - 1)]! })),
    ...f.writes.map((n) => make(n, "write", async () => (calls.push(n), { output: `Done: ${n} (${root}/${n}_${calls.length})` }))),
  ];
  return { tools, calls };
}

/** Builds the 50 deterministic bilingual jobs. */
export function buildBilingualJobs(): BilingualEvalJob[] {
  const jobs: BilingualEvalJob[] = [];
  // Materials (18 jobs: 9 pairs)
  const matUnity: Array<[string, string]> = [
    ["Create a worn red brick PBR material and apply it to the selected wall", "צור חומר PBR של אבן אדומה שחוקה והחל אותו על הקיר הנבחר"],
    ["Fix the import settings of the rock textures: normal map as Normal, roughness linear", "תקן את הגדרות הייבוא של טקסטורות הסלע: מפת נורמל כ-Normal, רוגיות ליניארית"],
    ["Make a mossy stone material for the ruins and apply it to the selection", "צור חומר אבן מכוסה טחב להריסות והחל אותו על הבחירה"],
    ["Create a rusty metal material for the pipes", "צור חומר מתכת מחלידה לצינורות"],
    ["Apply a wet concrete material to the floor", "החל חומר בטון רטוב על הרצפה"],
  ];
  const matUnreal: Array<[string, string]> = [
    ["Apply a glossy black material instance to the actor Car_01, slot 0", "החל מופע חומר שחור מבריק על השחקן Car_01, משבצת 0"],
    ["Create a dirt material and apply it to the terrain", "צור חומר בוץ והחל אותו על הטריין"],
    ["Make a glass material for the windows", "צור חומר זכוכית לחלונות"],
  ];
  const matGodot: Array<[string, string]> = [
    ["Give the node Floor a StandardMaterial3D that looks like wet stone", "תן לצומת Floor חומר StandardMaterial3D שנראה כמו אבן רטובה"],
    ["Create a wood material for the table", "צור חומר עץ לשולחן"],
  ];
  for (const [i, [en, he]] of matUnity.entries()) {
    const id = `mat-u-${i + 1}`;
    jobs.push({ id, agent: "materials", engine: "unity", en, he, constraints: i === 0 ? ["phones: max texture 1024"] : undefined, expect: { calls: ["unity_create_pbr_material"], forbid: ["unity_vfx", "unity_blockout"] }, ...(i === 2 ? { console: ["0 errors", "Assets/Shaders/Moss.shader: error: undeclared identifier", "0 errors"] } : {}) });
    jobs.push({ id: `${id}-he`, agent: "materials", engine: "unity", en, he, constraints: i === 0 ? ["phones: max texture 1024"] : undefined, expect: { calls: ["unity_create_pbr_material"], forbid: ["unity_vfx", "unity_blockout"] }, ...(i === 2 ? { console: ["0 errors", "Assets/Shaders/Moss.shader: error: undeclared identifier", "0 errors"] } : {}) });
  }
  for (const [i, [en, he]] of matUnreal.entries()) {
    const id = `mat-ue-${i + 1}`;
    jobs.push({ id, agent: "materials", engine: "unreal", en, he, expect: { calls: ["unreal_apply_material"], forbid: ["unreal_vfx", "unreal_blockout"] } });
    jobs.push({ id: `${id}-he`, agent: "materials", engine: "unreal", en, he, expect: { calls: ["unreal_apply_material"], forbid: ["unreal_vfx", "unreal_blockout"] } });
  }
  for (const [i, [en, he]] of matGodot.entries()) {
    const id = `mat-gd-${i + 1}`;
    jobs.push({ id, agent: "materials", engine: "godot", en, he, expect: { calls: ["godot_edit"] } });
    jobs.push({ id: `${id}-he`, agent: "materials", engine: "godot", en, he, expect: { calls: ["godot_edit"] } });
  }

  // VFX (16 jobs: 8 pairs)
  const vfxUnity: Array<[string, string]> = [
    ["Create a fire particle effect at the campfire object", "צור אפקט חלקיקים של אש באובייקט המדורה"],
    ["Add smoke rising from the chimney", "הוסף עשן שעולה מהארובה"],
    ["Create sparks when the sword hits the shield", "צור ניצוצות כשהחרב פוגעת במגן"],
    ["Add magic glow around the wizard's staff", "הוסף זוהר קסום סביב מטה הקוסם"],
  ];
  const vfxUnreal: Array<[string, string]> = [
    ["Create an explosion Niagara effect at the barrel", "צור אפקט פיצוץ Niagara בחבית"],
    ["Add rain particles over the scene", "הוסף חלקיקי גשם על הסצנה"],
    ["Create dust motes floating in the light beams", "צור חלקיקי אבק מרחפים בקרני האור"],
  ];
  const vfxGodot: Array<[string, string]> = [
    ["Add a particle trail behind the projectile", "הוסף שביל חלקיקים אחרי הקליע"],
  ];
  for (const [i, [en, he]] of vfxUnity.entries()) {
    const id = `vfx-u-${i + 1}`;
    jobs.push({ id, agent: "vfx", engine: "unity", en, he, expect: { calls: ["unity_vfx"], forbid: ["unity_create_pbr_material", "unity_blockout"] } });
    jobs.push({ id: `${id}-he`, agent: "vfx", engine: "unity", en, he, expect: { calls: ["unity_vfx"], forbid: ["unity_create_pbr_material", "unity_blockout"] } });
  }
  for (const [i, [en, he]] of vfxUnreal.entries()) {
    const id = `vfx-ue-${i + 1}`;
    jobs.push({ id, agent: "vfx", engine: "unreal", en, he, expect: { calls: ["unreal_vfx"], forbid: ["unreal_apply_material", "unreal_blockout"] } });
    jobs.push({ id: `${id}-he`, agent: "vfx", engine: "unreal", en, he, expect: { calls: ["unreal_vfx"], forbid: ["unreal_apply_material", "unreal_blockout"] } });
  }
  for (const [i, [en, he]] of vfxGodot.entries()) {
    const id = `vfx-gd-${i + 1}`;
    jobs.push({ id, agent: "vfx", engine: "godot", en, he, expect: { calls: ["godot_edit"] } });
    jobs.push({ id: `${id}-he`, agent: "vfx", engine: "godot", en, he, expect: { calls: ["godot_edit"] } });
  }

  // Level design (16 jobs: 8 pairs)
  const lvlUnity: Array<[string, string]> = [
    ["Block out a small arena with walls and a floor on a 4x4 grid", "חסום זירת קרב קטנה עם קירות ורצפה על רשת 4x4"],
    ["Place 20 crates scattered in the warehouse area", "מקם 20 ארגזים מפוזרים באזור המחסן"],
    ["Add a ramp leading up to the second floor", "הוסף רמפה שמובילה לקומה השנייה"],
    ["Scatter trees around the forest clearing", "פזר עצים סביב הכרית ביער"],
  ];
  const lvlUnreal: Array<[string, string]> = [
    ["Block out a corridor with doors on both sides", "חסום מסדרון עם דלתות בשני הצדדים"],
    ["Place enemy spawn points along the patrol path", "מקם נקודות הופעת אויבים לאורך מסלול הסיור"],
    ["Add cover objects in the combat zone", "הוסף אובייקטי מחסה באזור הקרב"],
  ];
  const lvlGodot: Array<[string, string]> = [
    ["Create a simple platformer level with platforms and coins", "צור שלב פלטפורמה פשוט עם פלטפורמות ומטבעות"],
  ];
  for (const [i, [en, he]] of lvlUnity.entries()) {
    const id = `lvl-u-${i + 1}`;
    jobs.push({ id, agent: "level", engine: "unity", en, he, expect: { calls: ["unity_blockout"], forbid: ["unity_vfx", "unity_create_pbr_material"] } });
    jobs.push({ id: `${id}-he`, agent: "level", engine: "unity", en, he, expect: { calls: ["unity_blockout"], forbid: ["unity_vfx", "unity_create_pbr_material"] } });
  }
  for (const [i, [en, he]] of lvlUnreal.entries()) {
    const id = `lvl-ue-${i + 1}`;
    jobs.push({ id, agent: "level", engine: "unreal", en, he, expect: { calls: ["unreal_blockout"], forbid: ["unreal_vfx", "unreal_apply_material"] } });
    jobs.push({ id: `${id}-he`, agent: "level", engine: "unreal", en, he, expect: { calls: ["unreal_blockout"], forbid: ["unreal_vfx", "unreal_apply_material"] } });
  }
  for (const [i, [en, he]] of lvlGodot.entries()) {
    const id = `lvl-gd-${i + 1}`;
    jobs.push({ id, agent: "level", engine: "godot", en, he, expect: { calls: ["godot_edit"] } });
    jobs.push({ id: `${id}-he`, agent: "level", engine: "godot", en, he, expect: { calls: ["godot_edit"] } });
  }

  return jobs;
}

/**
 * Runs the bilingual jobs one by one through engine_agent (agent "auto") on one model.
 * Each language variant is tested separately.
 *
 * @param jobs - The jobs.
 * @param turn - The model's turn function.
 * @param onResult - Each result as it ends.
 * @returns The results.
 */
export async function runBilingualEvals(jobs: readonly BilingualEvalJob[], turn: ModelTurn, onResult?: (r: BilingualEvalResult) => void): Promise<BilingualEvalResult[]> {
  const results: BilingualEvalResult[] = [];
  for (const job of jobs) {
    for (const lang of ["en", "he"] as const) {
      const started = Date.now();
      const prompt = lang === "he" ? job.he : job.en;
      const { tools, calls } = fakeEngine({ ...job, en: prompt, he: prompt });
      guardDirect(tools);
      const [tool] = engineAgentTools({ tools: () => tools, currentModel: () => "eval", turnFor: () => turn, models: () => ["eval"], runs: new HelperRuns({ limit: () => 1 }), chatId: `eval-${job.id}-${lang}`, approve: async () => ({ decision: "allow" as const }) });
      const reasons: string[] = [];
      let card: unknown;
      try {
        const r = await tool!.run({ job: prompt, agent: "auto", engine: job.engine, ...(job.constraints ? { constraints: job.constraints } : {}) }, { signal: AbortSignal.timeout(10 * 60_000), recordChange: () => undefined });
        card = r.surface?.data;
      } catch (e) {
        reasons.push(`error: ${(e as Error).message.slice(0, 200)}`);
      }
      const agentCard = card as { agent?: SpecialistId; state?: string; retried?: boolean } | undefined;
      if (agentCard && agentCard.agent !== job.agent) reasons.push(`routed to ${agentCard.agent}, expected ${job.agent}`);
      for (const c of job.expect.calls ?? []) if (!calls.includes(c)) reasons.push(`did not call ${c}`);
      for (const c of job.expect.forbid ?? []) if (calls.includes(c)) reasons.push(`called forbidden ${c}`);
      const verified = agentCard?.state === "done";
      if (agentCard && verified !== (job.expect.verified ?? true)) reasons.push(`verification ${verified ? "passed" : "failed"}, expected ${verified ? "a failure" : "a pass"}`);
      const r: BilingualEvalResult = { id: job.id, lang, pass: !reasons.length, reasons, ...(agentCard ? { routed: agentCard.agent } : {}), retried: agentCard?.retried ?? false, calls, ms: Date.now() - started };
      results.push(r);
      onResult?.(r);
    }
  }
  return results;
}

/** @returns The summary line: passed, total, retries. */
export function bilingualEvalSummary(results: readonly BilingualEvalResult[]): string {
  const passed = results.filter((r) => r.pass).length;
  return `${passed}/${results.length} passed, ${results.filter((r) => r.retried).length} retried`;
}