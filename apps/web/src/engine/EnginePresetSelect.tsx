import { useEffect, useState } from "react";
import { SPECIALIST_IDS, SPECIALISTS, type PresetRole, type PresetTier } from "@kesher/shared";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** One preset as /api/games/engine-preset returns it (packages/core/src/routes/games.ts). */
interface PresetInfo {
  id: string;
  he: string;
  en: string;
  noteHe: string;
  noteEn: string;
  roles: Record<PresetRole, PresetTier>;
}

/** A studio role's name in both languages (the three specialists from shared/engine-specialists.ts, plus code). */
const roleName = (role: PresetRole): [string, string] =>
  role === "code"
    ? ["קוד", "code"]
    : [SPECIALISTS[role as (typeof SPECIALIST_IDS)[number]].he, SPECIALISTS[role as (typeof SPECIALIST_IDS)[number]].en];

/** A tier's name in both languages: fast local or heavy coding. */
const tierName = (tier: PresetTier): [string, string] =>
  tier === "small" ? ["מקומי מהיר", "fast local"] : ["קוד כבד", "heavy coding"];

const ROLES: PresetRole[] = [...SPECIALIST_IDS, "code"];

/** The preset's studio-role routing as one short line ("חומרים: קוד כבד · שלבים: מקומי מהיר · …"). */
function routingLine(p: PresetInfo): string {
  const he = getLocale() === "he";
  return ROLES.map((role) => {
    const [rh, re] = roleName(role);
    const [th, te] = tierName(p.roles[role]);
    return `${he ? rh : re}: ${he ? th : te}`;
  }).join(" · ");
}

/**
 * Engine specialist preset for one project (Unreal Engine 5, Unity, Godot 4, Web/3D). Picking one saves it for the
 * project (`PUT /api/games/engine-preset`): the server writes the preset's default path rules into the project's
 * `docs/rules/engine-<id>.md` and stores its studio-role model tier routing (fast local vs heavy coding).
 *
 * @param project - The project folder.
 * @param preset - The preset the project chose, if any (from `/api/games`).
 * @param onSaved - Called with the preset id after it is saved.
 */
export function EnginePresetSelect({ project, preset, onSaved }: { project: string; preset?: string; onSaved: (id: string) => void }) {
  const [presets, setPresets] = useState<PresetInfo[]>();
  useEffect(() => {
    api<{ presets: PresetInfo[] }>(`/api/games/engine-preset?project=${encodeURIComponent(project)}`).then((r) => setPresets(r.presets), () => undefined);
  }, [project]);
  const current = presets?.find((p) => p.id === preset);
  const save = async (id: string) => {
    try {
      const r = await api<{ preset: string }>("/api/games/engine-preset", { method: "PUT", body: { project, preset: id } });
      onSaved(r.preset);
    } catch (e) {
      toast((e as Error).message);
    }
  };
  return (
    <label className="row wrap small games-preset-row" title={current ? routingLine(current) : undefined}>
      <span>{L("מנוע", "Engine")}</span>
      <select value={preset ?? ""} onChange={(e) => { if (e.target.value) void save(e.target.value); }}>
        <option value="">{L("ללא מנוע", "No preset")}</option>
        {presets?.map((p) => (
          <option key={p.id} value={p.id}>{L(p.he, p.en)}</option>
        ))}
      </select>
      {current && <span className="muted" dir="auto">{L(current.noteHe, current.noteEn)}</span>}
    </label>
  );
}
