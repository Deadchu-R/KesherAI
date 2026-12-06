/**
 * A phone budget check for an Unreal level (WORK_LIST "Unreal: profiling against the chosen target phones").
 *
 * How others do it (researched first): Unreal's own tools measure on the device (Unreal Insights, `stat unit`,
 * GPU Visualizer) and choose settings per phone through Device Profiles (Android_Low / Mid / High); Unity's Profiler
 * and Arm Performance Studio also need the phone or an editor session. All of them tell you *after* you built.
 * KesherAI adds the cheap step before that: it counts what the level asks of a phone (local lights, mesh actors and
 * material slots as a draw-call proxy, skeletal meshes, particle systems, post-process volumes, distinct materials)
 * and compares it with a guideline for the weakest chosen phone's tier. It needs no engine: with Unreal closed the
 * classes and materials come from the saved .umap header. It is an estimate to plan with, never a measurement, and the
 * report says so; the real numbers come from a build run on the phone.
 */
import type { Phone } from "./phones.js";
import { summarize, targetFps } from "./phones.js";
import type { LevelActor } from "./unreal-level-tools.js";

/** Phone performance classes, as in {@link Phone.tier}. */
export type PhoneTier = Phone["tier"];

/** What one tier of phone can carry in one level (guidelines for a mobile renderer, not hard limits). */
export interface PhoneBudget {
  /** Point, spot and rect lights (a sun and a sky light are free). */
  localLights: number;
  /** Actors that draw a mesh. */
  meshActors: number;
  /** Mesh slots across those actors: each is about one draw call. */
  drawCalls: number;
  /** Skeletal-mesh actors (each pays for animation on the CPU). */
  skeletal: number;
  /** Niagara systems and legacy particle emitters. */
  particles: number;
  /** Post-process volumes. */
  postProcess: number;
  /** Different materials (each is shader permutations to compile and keep in memory). */
  materials: number;
}

/** The guideline per tier (Android_High ≈ flagship, Android_Low ≈ budget). */
export const PHONE_BUDGETS: Record<PhoneTier, PhoneBudget> = {
  low: { localLights: 0, meshActors: 150, drawCalls: 200, skeletal: 8, particles: 3, postProcess: 0, materials: 40 },
  mid: { localLights: 2, meshActors: 400, drawCalls: 500, skeletal: 20, particles: 8, postProcess: 1, materials: 100 },
  high: { localLights: 6, meshActors: 1000, drawCalls: 1200, skeletal: 50, particles: 20, postProcess: 2, materials: 250 },
};

/** The Unreal device profile and the settings worth putting in it, per tier (a suggestion: nothing is written). */
const DEVICE_PROFILE: Record<PhoneTier, { name: string; screen: number; cvars: string[] }> = {
  low: { name: "Android_Low", screen: 70, cvars: ["r.MobileContentScaleFactor=0.7", "r.Shadow.MaxResolution=512", "r.Mobile.AntiAliasing=0"] },
  mid: { name: "Android_Mid", screen: 80, cvars: ["r.MobileContentScaleFactor=0.8", "r.Shadow.MaxResolution=1024", "r.Mobile.AntiAliasing=1"] },
  high: { name: "Android_High", screen: 100, cvars: ["r.MobileContentScaleFactor=1.0", "r.Shadow.MaxResolution=2048", "r.Mobile.AntiAliasing=3"] },
};

/** One counted thing: what the level has, the guideline, and whether it is over. */
export interface BudgetRow {
  key: keyof PhoneBudget;
  label: string;
  used: number;
  limit: number;
  over: boolean;
}

/** The result of {@link profileLevel}. */
export interface PhoneProfile {
  tier: PhoneTier;
  fps: number;
  phones: string[];
  rows: BudgetRow[];
  /** True when the numbers come from the .umap header alone (classes and materials, no slots or meshes). */
  coarse: boolean;
  deviceProfile: { name: string; screenPercentage: number; cvars: string[] };
}

const LOCAL_LIGHT = /^(Point|Spot|Rect)Light(Actor)?$/;
const PARTICLES = /^(Niagara(Actor|FluidSimulation)?|Emitter(Actor)?|ParticleEventManager)$/;
const SKELETAL = /^(SkeletalMeshActor|Character|\w*Pawn)$/;
const MESH_ACTOR = /^(StaticMeshActor|SkeletalMeshActor|InstancedStaticMeshActor|HierarchicalInstancedStaticMeshActor|InteractiveFoliageActor|FoliageActor|Landscape(Proxy)?)$/;
const POST = /^PostProcessVolume$/;

/**
 * Count what a level asks of a phone and compare it with the weakest chosen phone's budget.
 *
 * @param actors - The level's actors (from the bridge, or from the .umap header with only id, class and components).
 * @param phones - The target phones the user chose (at least one).
 * @param materials - Package paths of the materials the level uses, when known (the header lists them even if the
 *   bridge's slots are missing); the larger of this and the slots' distinct materials is used.
 * @returns The rows to show, the tier and frame rate planned for, and the device profile to suggest.
 */
export function profileLevel(actors: LevelActor[], phones: Phone[], materials: string[] = []): PhoneProfile {
  const s = summarize(phones);
  const budget = PHONE_BUDGETS[s.weakestTier];
  const distinct = new Set<string>(materials);
  let meshActors = 0;
  let drawCalls = 0;
  let localLights = 0;
  let skeletal = 0;
  let particles = 0;
  let postProcess = 0;
  let slotsKnown = false;
  for (const a of actors) {
    if (LOCAL_LIGHT.test(a.class)) localLights++;
    else if (PARTICLES.test(a.class)) particles++;
    else if (POST.test(a.class)) postProcess++;
    if (SKELETAL.test(a.class) || /^SkeletalMesh/.test(a.class)) skeletal++;
    if (MESH_ACTOR.test(a.class) || a.mesh) {
      meshActors++;
      const slots = (a.slots ?? []).flatMap((c) => c.materials);
      if (slots.length) slotsKnown = true;
      drawCalls += Math.max(1, slots.length);
      for (const m of slots) if (m.material) distinct.add(m.material);
    }
  }
  const used: Record<keyof PhoneBudget, number> = { localLights, meshActors, drawCalls, skeletal, particles, postProcess, materials: distinct.size };
  const labels: Record<keyof PhoneBudget, string> = {
    localLights: "Local lights (point, spot, rect)",
    meshActors: "Mesh actors",
    drawCalls: "Draw calls (mesh slots)",
    skeletal: "Skeletal meshes",
    particles: "Particle systems",
    postProcess: "Post-process volumes",
    materials: "Different materials",
  };
  const rows = (Object.keys(budget) as Array<keyof PhoneBudget>).map((key) => ({ key, label: labels[key], used: used[key], limit: budget[key], over: used[key] > budget[key] }));
  const dp = DEVICE_PROFILE[s.weakestTier];
  return {
    tier: s.weakestTier,
    fps: targetFps(phones),
    phones: phones.map((p) => p.name),
    rows,
    coarse: !slotsKnown,
    deviceProfile: { name: dp.name, screenPercentage: dp.screen, cvars: [`t.MaxFPS=${targetFps(phones)}`, ...dp.cvars] },
  };
}

/** What to do about each row that is over, one short line (the same advice an Unreal mobile guide gives). */
const FIX: Record<keyof PhoneBudget, string> = {
  localLights: "bake the lights (Static mobility) or keep one dynamic light with simple shadows",
  meshActors: "merge static meshes (Merge Actors) or use instanced meshes for repeats",
  drawCalls: "fewer material slots per mesh; share one material across meshes; instancing",
  skeletal: "swap far characters for static poses or lower the update rate (Animation Budget Allocator)",
  particles: "cap the spawn rate and lifetime, or play them only near the player",
  postProcess: "fold the volumes into one and drop bloom, depth of field and motion blur",
  materials: "use material instances of a few parent materials (fewer shader permutations)",
};

/**
 * The report for the model (and, through it, the chat): one line per row, then what to fix and the device profile.
 *
 * @param level - The level's package path (shown in the heading).
 * @param p - The profile from {@link profileLevel}.
 * @returns Plain text, lines kept short so it reads on a 390 px phone.
 */
export function profileText(level: string, p: PhoneProfile): string {
  const over = p.rows.filter((r) => r.over);
  const lines = [
    `${level} against ${p.phones.join(", ")} (weakest: ${p.tier}, aim ${p.fps} fps):`,
    ...p.rows.map((r) => `${r.over ? "OVER" : "ok  "} ${r.label}: ${r.used} / ${r.limit}`),
    over.length ? `Over budget (${over.length}):` : "Within the guideline for this tier.",
    ...over.map((r) => `- ${r.label}: ${FIX[r.key]}`),
    `Suggested device profile ${p.deviceProfile.name} (Config/DefaultDeviceProfiles.ini), screen ~${p.deviceProfile.screenPercentage}%: ${p.deviceProfile.cvars.join(", ")}.`,
    p.coarse ? "Counted from the saved file or without material slots (draw calls = one per mesh actor): open Unreal or use full: true for exact slots." : "",
    "This is a guideline count, not a measurement: confirm on a phone (Unreal Insights, stat unit) before trusting the fps.",
  ];
  return lines.filter(Boolean).join("\n");
}
