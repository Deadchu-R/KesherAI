/**
 * `unreal_niagara_check`: checks a planned Niagara system (user parameters and scalability) before anything is built,
 * and compares it with the weakest chosen target phone. It reuses the pure checks in `@kesher/shared`
 * (niagara-params.ts) and the tier idea of unreal-profile.ts, needs no engine and no Bridge command, and so works with
 * Unreal closed, on desktop, phone and remote (the chat shows its text). It is a guideline, never a measurement: the real
 * cost comes from a build run on the phone. Wiring the checked values into a live system waits for the C++ Niagara
 * Bridge module (WORK_LIST, needs a real Unreal).
 */
import type { AgentTool } from "@kesher/agent";
import { checkNiagaraParams, checkNiagaraScalability, type NiagaraParam, type NiagaraScalability } from "@kesher/shared";
import type { Phone } from "./phones.js";
import { summarize } from "./phones.js";
import type { UnrealBridge } from "./unreal-bridge.js";

const SYSTEM_PATH = /^\/(Game|Niagara|Engine)\/(?!(.*\/)?\.\.(\/|$))[\w/ .-]{1,300}$/;

/** What one phone tier can carry for one Niagara system (guidelines for a mobile renderer). */
export interface NiagaraTierLimits {
  /** The most particles alive at once in one system. */
  maxParticles: number;
  /** The farthest cull distance in cm; beyond it the system should stop. */
  cullDistance: number;
  /** Whether GPU simulation is worth it (it needs compute shaders, so budget phones stay on the CPU). */
  gpu: boolean;
}

/** The guideline per tier, matching PHONE_BUDGETS in unreal-profile.ts. */
export const NIAGARA_TIER_LIMITS: Record<Phone["tier"], NiagaraTierLimits> = {
  low: { maxParticles: 500, cullDistance: 3000, gpu: false },
  mid: { maxParticles: 2000, cullDistance: 6000, gpu: true },
  high: { maxParticles: 8000, cullDistance: 12000, gpu: true },
};

/**
 * Advice lines for scalability settings against one tier; an empty list means within the guideline.
 *
 * @param s - Checked scalability settings.
 * @param tier - The weakest chosen phone's tier.
 */
export function niagaraAdvice(s: NiagaraScalability, tier: Phone["tier"]): string[] {
  const lim = NIAGARA_TIER_LIMITS[tier];
  const out: string[] = [];
  if (s.maxParticles === undefined) out.push(`No maxParticles: set a cap (up to ${lim.maxParticles} for a ${tier}-tier phone).`);
  else if (s.maxParticles > lim.maxParticles) out.push(`OVER maxParticles ${s.maxParticles}: a ${tier}-tier phone should stay at ${lim.maxParticles} or less.`);
  if (s.cullDistance === undefined) out.push(`No cullDistance: set one (up to ${lim.cullDistance} cm) so far-away effects stop.`);
  else if (s.cullDistance > lim.cullDistance) out.push(`OVER cullDistance ${s.cullDistance} cm: a ${tier}-tier phone should cull by ${lim.cullDistance} cm.`);
  if (s.gpu && !lim.gpu) out.push("gpu: a budget phone is better on CPU simulation (GPU simulation needs compute shaders and Vulkan).");
  if (tier === "low" && s.significance === "high") out.push("significance high: on a low-tier phone let the system be dropped first (low or medium).");
  return out;
}

/**
 * The `unreal_niagara_check` tool.
 *
 * @param phones - The user's chosen target phones (Settings > For developers > Target phones).
 */
export function unrealNiagaraCheckTools(phones: () => Phone[]): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "unreal_niagara_check",
        description: "Check a planned Niagara system before it is built: the typed user parameters (names, types, values; an all-zero color or an empty mesh path would spawn nothing) and the scalability settings (cullDistance in cm, maxParticles, significance, gpu), against the weakest chosen target phone. Pure check, works with Unreal closed; a guideline, not a measurement. Read only.",
        inputSchema: {
          type: "object",
          properties: {
            params: { type: "array", description: "User parameters: [{name, type: float|int|bool|vector|color|static_mesh|texture|object, value}].", items: { type: "object" } },
            scalability: { type: "object", description: "{cullDistance (cm), maxParticles, significance: low|medium|high, gpu: boolean}." },
          },
        },
      },
      run: async (input) => {
        const lines: string[] = [];
        let bad = false;
        if (input.params !== undefined) {
          const p = checkNiagaraParams(input.params);
          if (p.ok) lines.push(`${p.value.length} parameter(s) valid: ${p.value.map((x) => `User.${x.name} (${x.type})`).join(", ")}.`);
          else { bad = true; lines.push(`Parameters: ${p.error}`); }
        }
        if (input.scalability !== undefined) {
          const s = checkNiagaraScalability(input.scalability);
          if (!s.ok) { bad = true; lines.push(`Scalability: ${s.error}`); }
          else {
            const chosen = phones();
            const tier = summarize(chosen).weakestTier;
            const advice = niagaraAdvice(s.value, tier);
            const who = chosen.length ? `the weakest chosen phone (${tier} tier)` : "a mid-tier phone (no target phones are chosen in Settings > For developers > Target phones)";
            lines.push(advice.length ? `Against ${who}:` : `Scalability is within the guideline for ${who}.`, ...advice);
          }
        }
        if (!lines.length) return { output: "Give params and/or scalability to check." };
                  lines.push(bad ? "Fix what is flagged, then check again." : "A guideline, not a measurement: the real cost comes from a build run on the phone.");
                  return { output: lines.join("\n") };
                },
              },
            ];
          }

          /** Dependencies for the Niagara write tools (Bridge + target phones for advice). */
          export interface UnrealNiagaraWriteDeps {
            bridge?: UnrealBridge;
            phones?: () => Phone[];
          }

          /**
           * `unreal_niagara_set_params` and `unreal_niagara_set_scalability`: typed writers that validate with the shared
           * schema before anything reaches Unreal. With the editor open they go through the Bridge live; with it closed they
           * are queued for a headless Unreal. Both refuse invalid input early so the model can correct it without an engine
           * round-trip.
           *
           * @param d - The Bridge and the user's chosen target phones (for optional advice alongside the write).
           */
          export function unrealNiagaraWriteTools(d: UnrealNiagaraWriteDeps): AgentTool[] {
            const live = () => !!d.bridge?.connected;
            const noBridge = "The KesherAI Bridge plugin is not set up for this project: open the project in Unreal once with it (the Unreal page installs it).";
            return [
              {
                risk: "write",
                spec: {
                  name: "unreal_niagara_set_params",
                  description: "Set typed User Parameters on a Niagara system (/Game/… or /Niagara/…). Each parameter is validated against the shared schema (name, type float|int|bool|vector|color|static_mesh|texture|object, value; no all-zero color, no '..' in asset paths, no duplicate names) before anything reaches Unreal. Live with the editor open, queued when it is closed.",
                  inputSchema: {
                    type: "object",
                    properties: {
                      system: { type: "string", description: "The Niagara system asset path (e.g. /Game/KesherVFX/NS_Fire)." },
                      params: { type: "array", description: "User parameters: [{name, type, value}]. Names may include a leading 'User.'; it is stripped.", items: { type: "object" } },
                    },
                    required: ["system", "params"],
                  },
                },
                askFirst: () => "Sets User Parameters on a Niagara system.",
                run: async (input) => {
                  if (typeof input.system !== "string" || !SYSTEM_PATH.test(input.system.trim())) return { output: "system: a Niagara asset path like /Game/Folder/NS_Name (no '..')." };
                  const system = input.system.trim();
                  const p = checkNiagaraParams(input.params);
                  if (!p.ok) return { output: `Parameters: ${p.error}` };
                  const b = d.bridge;
                  if (!b?.available) return { output: noBridge };
                  const payload = { system, params: p.value.map((x: NiagaraParam) => ({ name: x.name, type: x.type, value: x.value })) };
                  if (live()) {
                    const r = await b.request<{ updated: number }>("niagara_set_params", payload, 120_000);
                    return { output: `${system}: set ${r.updated} User Parameter(s) (${p.value.map((x: NiagaraParam) => `User.${x.name}`).join(", ")}). Not saved yet: save the asset in Unreal.` };
                  }
                  const project = await b.project();
                  if (!project) return { output: "KesherAI does not know the project yet: open it once in Unreal with the KesherAI Bridge plugin." };
                  await b.enqueue({ project, path: system, graph: "", kind: "niagara_params", ops: [{ op: "set_params", ...payload }], request: `Niagara params: ${p.value.length} on ${system.split("/").pop()}`, baseAt: new Date().toISOString() });
                  b.scheduleSync();
                  return { output: `Queued ${p.value.length} User Parameter(s) for ${system}: Unreal is closed, so a headless Unreal applies them in a few seconds and saves the asset.` };
                },
              },
              {
                risk: "write",
                spec: {
                  name: "unreal_niagara_set_scalability",
                  description: "Update scalability settings on a Niagara system (cullDistance cm, maxParticles, significance low|medium|high, gpu boolean). Validated against the shared schema before anything reaches Unreal; when target phones are chosen in Settings, the response includes budget advice for the weakest tier. Live with the editor open, queued when it is closed.",
                  inputSchema: {
                    type: "object",
                    properties: {
                      system: { type: "string", description: "The Niagara system asset path (e.g. /Game/KesherVFX/NS_Fire)." },
                      scalability: { type: "object", description: "{cullDistance (cm), maxParticles, significance: low|medium|high, gpu: boolean}. Only listed keys are accepted." },
                    },
                    required: ["system", "scalability"],
                  },
                },
                askFirst: () => "Updates scalability settings on a Niagara system.",
                run: async (input) => {
                  if (typeof input.system !== "string" || !SYSTEM_PATH.test(input.system.trim())) return { output: "system: a Niagara asset path like /Game/Folder/NS_Name (no '..')." };
                  const system = input.system.trim();
                  const s = checkNiagaraScalability(input.scalability);
                  if (!s.ok) return { output: `Scalability: ${s.error}` };
                  const b = d.bridge;
                  if (!b?.available) return { output: noBridge };
                  const payload = { system, scalability: s.value };
                  const chosen = d.phones?.() ?? [];
                  const tier = chosen.length ? summarize(chosen).weakestTier : undefined;
                  const advice = tier ? niagaraAdvice(s.value, tier) : [];
                  if (live()) {
                    const _r = await b.request<{ updated: boolean }>("niagara_set_scalability", payload, 120_000);
                    const tail = advice.length ? `\nBudget note (${tier} tier): ${advice.join("; ")}.` : "";
                    return { output: `${system}: scalability updated.${tail} Not saved yet: save the asset in Unreal.` };
                  }
                  const project = await b.project();
                  if (!project) return { output: "KesherAI does not know the project yet: open it once in Unreal with the KesherAI Bridge plugin." };
                  await b.enqueue({ project, path: system, graph: "", kind: "niagara_scalability", ops: [{ op: "set_scalability", ...payload }], request: `Niagara scalability: ${system.split("/").pop()}`, baseAt: new Date().toISOString() });
                  b.scheduleSync();
                  const tail = advice.length ? `\nBudget note (${tier} tier): ${advice.join("; ")}.` : "";
                  return { output: `Queued scalability update for ${system}: Unreal is closed, so a headless Unreal applies it in a few seconds and saves the asset.${tail}` };
                },
              },
            ];
          }
