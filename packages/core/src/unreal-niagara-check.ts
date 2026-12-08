/**
 * `unreal_niagara_check`: checks a planned Niagara system (user parameters and scalability) before anything is built,
 * and compares it with the weakest chosen target phone. It reuses the pure checks in `@kesher/shared`
 * (niagara-params.ts) and the tier idea of unreal-profile.ts, needs no engine and no Bridge command, and so works with
 * Unreal closed, on desktop, phone and remote (the chat shows its text). It is a guideline, never a measurement: the real
 * cost comes from a build run on the phone. Wiring the checked values into a live system waits for the C++ Niagara
 * Bridge module (WORK_LIST, needs a real Unreal).
 */
import type { AgentTool } from "@kesher/agent";
import { checkNiagaraParams, checkNiagaraScalability, type NiagaraScalability } from "@kesher/shared";
import type { Phone } from "./phones.js";
import { summarize } from "./phones.js";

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
