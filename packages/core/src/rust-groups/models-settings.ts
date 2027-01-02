/**
 * The settings kesherd's engine routes change, applied by the app (MD-54): kesherd keeps them in its outbox
 * (`engines/model_settings.rs`, the same list of keys: change both together) and never writes `config.json` itself.
 * `engines.draftModel` (a model's path) and `engines.modelSettings` (engine arguments) wait for the security review.
 *
 * `kesherd-models-engine.ts` reads the outbox; kesherd mounts no route for it yet.
 */

const flag = (v: unknown) => typeof v === "boolean";
const count = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const text = (v: unknown) => typeof v === "string";
const list = (v: unknown) => Array.isArray(v) && v.every(count);
/** What a value of each key must be. The chat model is a local one: kesherd never moves chats to another provider. */
const SHAPES: Record<string, (v: unknown) => boolean> = {
  "activeModels.chat": (v) => typeof v === "string" && v.startsWith("llamacpp/"),
  "comfyui.gpu": count,
  "computer.visionGpu": count,
  "engines.autoInstall": flag,
  "engines.autoModelGb": count,
  "engines.calibrations.*": (v) => typeof v === "object" && v !== null && !Array.isArray(v),
  "engines.fitTargetMiB": count,
  "engines.gpus.main": count,
  "engines.gpus.mode": text,
  "engines.gpus.split": list,
  "engines.gpus.use": list,
  "engines.kindSlots": flag,
  "engines.kvAuto": flag,
  "engines.kvType": text,
  "engines.lastModel": text,
  "engines.lastUnloaded": flag,
  "engines.lookup": flag,
  "engines.mtpDraft": count,
  "engines.noDayLoads": flag,
  "engines.parallel": count,
  "engines.ramCache": flag,
};

/** The keys taken; `*` stands for one name (a model's). */
export const MODEL_SETTING_KEYS: readonly string[] = [
  "activeModels.chat",
  "comfyui.gpu",
  "computer.visionGpu",
  "engines.autoInstall",
  "engines.autoModelGb",
  "engines.calibrations.*",
  "engines.fitTargetMiB",
  "engines.gpus.main",
  "engines.gpus.mode",
  "engines.gpus.split",
  "engines.gpus.use",
  "engines.kindSlots",
  "engines.kvAuto",
  "engines.kvType",
  "engines.lastModel",
  "engines.lastUnloaded",
  "engines.lookup",
  "engines.mtpDraft",
  "engines.noDayLoads",
  "engines.parallel",
  "engines.ramCache",
];

const NEVER = new Set(["__proto__", "constructor", "prototype"]);

/** The key of {@link MODEL_SETTING_KEYS} a change's path is one of. */
function keyOf(path: readonly unknown[]): string | undefined {
  if (!path.every((p) => typeof p === "string" && !NEVER.has(p))) return undefined;
  return MODEL_SETTING_KEYS.find((key) => {
    const want = key.split(".");
    // A model's name may hold dots, so the parts are compared one by one.
    return want.length === path.length && want.every((w, i) => w === "*" || w === path[i]);
  });
}

/**
 * Makes kesherd's waiting changes in the settings. Applying the same ones again changes nothing more.
 *
 * @param config - The app's settings, changed in place.
 * @param outbox - kesherd's outbox: `{seq, changes: [{seq, path, value?}]}`; a change without a value removes the setting.
 * @returns The number to tell kesherd is applied (0 when nothing was taken). The caller saves the settings first.
 */
export function applyModelSettings(config: object, outbox: unknown): number {
  const changes = (outbox as { changes?: unknown } | null)?.changes;
  if (!Array.isArray(changes)) return 0;
  let applied = 0;
  for (const change of changes as { seq?: unknown; path?: unknown; value?: unknown }[]) {
    if (typeof change?.seq !== "number" || !Array.isArray(change.path)) continue;
    const key = keyOf(change.path);
    const remove = !("value" in change);
    if (!key || (!remove && !SHAPES[key]?.(change.value))) continue;
    const path = change.path as string[];
    const last = path[path.length - 1]!;
    let at: Record<string, unknown> | undefined = config as Record<string, unknown>;
    for (const key of path.slice(0, -1)) {
      let next: unknown = Object.hasOwn(at, key) ? at[key] : undefined;
      if (typeof next !== "object" || next === null || Array.isArray(next)) {
        if (remove) {
          at = undefined;
          break;
        }
        next = at[key] = {};
      }
      at = next as Record<string, unknown>;
    }
    if (at) {
      if (remove) delete at[last];
      else at[last] = change.value;
    }
    applied = Math.max(applied, change.seq);
  }
  return applied;
}
