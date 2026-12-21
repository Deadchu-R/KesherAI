import { useState, type ReactNode } from "react";
import { sceneCounts, type SceneDiff, type SceneObjectChange, type ScenePlan } from "@kesher/shared";
import { getLocale, he$ } from "./i18n";
import { api } from "./api";
import { diffBranches } from "./scene-surface";
import "./scene-diff.css";

/*
 * What a Unity, Unreal or Godot tool will change in a scene, on its approval card (shared/scene-diff.ts): the objects
 * added, removed and changed, each value as old → new, and how it can be undone. Shown inside ApprovalCard, so the
 * Allow / Deny buttons stay the card's own; the same on the phone (390 px: values wrap, nothing is cut).
 */

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** Objects shown before "Show all". */
const FIRST = 8;

const ENGINE = { unity: ["סצנת Unity", "Unity scene"], unreal: ["שלב Unreal", "Unreal level"], godot: ["סצנת Godot", "Godot scene"] } as const;

function kindText(k: SceneObjectChange["kind"]): string {
  return k === "added" ? L("נוסף", "Added") : k === "removed" ? L("נמחק", "Removed") : L("משתנה", "Changed");
}

function undoText(d: SceneDiff): string {
  switch (d.undo) {
    case "undo": return L("צעד ביטול אחד בעורך (Ctrl+Z). נקודת שמירה נשמרת כשהסצנה נשמרת.", "One undo step in the editor (Ctrl+Z). A checkpoint is kept when the scene is saved.");
    case "checkpoint": return L("הקובץ נשמר בנקודת שמירה של הצ'אט לפני השינוי (↺ להחזרה).", "The file is kept in this chat's checkpoint before the change (↺ to go back).");
    case "queued": return L("העורך סגור: השינוי ממתין ויוחל בסנכרון הבא, עם נקודת שמירה של הקובץ לפניו.", "The editor is closed: the change waits for the next sync, with a checkpoint of the file before it.");
  }
}

/** One side of the before/after picture: the rest as grey dots, the objects that change as bigger ones. */
function PlanSide({ plan, side }: { plan: ScenePlan; side: "before" | "after" }) {
  const W = Math.max(1e-6, plan.max[0] - plan.min[0]);
  const D = Math.max(1e-6, plan.max[1] - plan.min[1]);
  // 100 units wide; z grows upward (forward), so the picture is flipped to read like a map.
  const H = Math.min(200, Math.max(40, (100 * D) / W));
  const k = 100 / W;
  const at = (p: [number, number]) => ({ cx: (p[0] - plan.min[0]) * k, cy: H - (p[1] - plan.min[1]) * (H / D) });
  const r = Math.max(0.8, Math.min(2.2, 100 / (plan.rest.length + plan.after.length + 8)));
  const list = side === "before" ? plan.before : plan.after;
  return (
    <figure className="sd-plan-side">
      <svg viewBox={`0 0 100 ${H}`} role="img" aria-label={side === "before" ? L("לפני", "Before") : L("אחרי", "After")} preserveAspectRatio="xMidYMid meet">
        <rect x="0" y="0" width="100" height={H} className="sd-plan-bg" />
        {plan.rest.map((p, i) => <circle key={`r${i}`} {...at(p)} r={r} className="sd-dot-rest" />)}
        {list.map((p, i) => <circle key={`m${i}`} {...at(p)} r={r * 1.3} className={side === "after" && i >= plan.moved ? "sd-dot-added" : "sd-dot-moved"} />)}
      </svg>
      <figcaption className="muted small">{side === "before" ? L("לפני", "Before") : L("אחרי", "After")}</figcaption>
    </figure>
  );
}

/** The top-down plan: before and after side by side (stacked on a phone). */
function PlanPicture({ plan }: { plan: ScenePlan }) {
  return (
    <div className="sd-plan" role="group" aria-label={L("תוכנית מלמעלה", "Top-down plan")}>
      {plan.moved > 0 && <PlanSide plan={plan} side="before" />}
      <PlanSide plan={plan} side="after" />
    </div>
  );
}

/**
 * The scene diff on an approval card.
 *
 * @param props.diff - The diff from the approval preview.
 */
export function SceneDiffCard({ diff }: { diff: SceneDiff }) {
  const [all, setAll] = useState(false);
  const [selection, setSelection] = useState<{ object: SceneObjectChange; status: "pending" | "selected" | "missing" | "offline" }>();
  const c = sceneCounts(diff);
  const shown = all ? diff.objects : diff.objects.slice(0, FIRST);
  const [he, en] = ENGINE[diff.engine];
  const select = async (object: SceneObjectChange) => {
    setSelection({ object, status: "pending" });
    const result = await api<{ selected: boolean }>("/api/unity/scene-selection", {
      method: "POST", body: { name: object.name, scene: diff.scene },
    }).then((r) => r.selected ? "selected" as const : "missing" as const, () => "offline" as const);
    setSelection({ object, status: result });
  };
  const tree = (branches: ReturnType<typeof diffBranches<SceneObjectChange>>, depth = 0): ReactNode => (
    <ul className="sd-objects" data-deep={depth > 8 || undefined}>
      {[...branches.values()].map(({ label, children, objects }) => (
        <li key={label} className="sd-branch">
          {objects.length === 0 && <code className="sd-name" dir="ltr">{label}</code>}
          {objects.map((o, i) => (
            <div key={i} className={`sd-obj sd-${o.kind}`}>
              <div className="sd-obj-head">
                <span className="sd-kind">{kindText(o.kind)}</span>
                <code className="sd-name" dir="ltr">{o.name.split("/").filter(Boolean).at(-1) ?? label}</code>
                {o.type && <span className="muted small" dir="ltr">{o.type}</span>}
                {diff.engine === "unity" && o.kind !== "added" && (
                  <button type="button" className="link sd-select" disabled={selection?.status === "pending"}
                    aria-label={`${L("בחירה ב-Unity", "Select in Unity")} · ${o.name}`} onClick={() => void select(o)}>
                    {L("בחירה ב-Unity", "Select in Unity")}
                  </button>
                )}
              </div>
              {selection?.object === o && <p className="muted small" role="status" data-selection={selection.status}>{{
                pending: L("בוחר אובייקט…", "Selecting object…"),
                selected: L("האובייקט נבחר ב-Unity", "Object selected in Unity"),
                missing: L("לא נמצאה התאמה יחידה בסצנה הפתוחה", "No unique match in the open scene"),
                offline: L("לא ניתן היה לבחור. יש לפתוח את הפרויקט ב-Unity.", "Selection failed. Open the project in Unity."),
              }[selection.status]}</p>}
              {!!(o.components?.added?.length || o.components?.removed?.length) && (
                <p className="sd-comps">
                  {o.components?.added?.map((x) => <span key={`+${x}`} className="sd-chip sd-added" dir="ltr">+ {x}</span>)}
                  {o.components?.removed?.map((x) => <span key={`-${x}`} className="sd-chip sd-removed" dir="ltr">− {x}</span>)}
                </p>
              )}
              {o.props && o.props.length > 0 && (
                <table className="sd-props">
                  <tbody>
                    {o.props.map((p) => (
                      <tr key={p.name}>
                        <th scope="row" dir="ltr">{p.name}</th>
                        <td dir="ltr">
                          {p.from !== undefined && <><del className="sd-old">{p.from}</del> <span aria-hidden="true">→</span> </>}
                          <ins className="sd-new">{p.to}</ins>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          ))}
          {children.size > 0 && tree(children, depth + 1)}
        </li>
      ))}
    </ul>
  );
  return (
    <div className="sd-card" role="group" aria-label={L("מה ישתנה בסצנה", "What changes in the scene")}>
      <p className="sd-head">
        <b>{L(he, en)}</b>
        {diff.scene && <> · <code dir="ltr">{diff.scene}</code></>}
      </p>
      {diff.plan && <PlanPicture plan={diff.plan} />}
      <ul className="sd-counts" aria-label={L("סיכום", "Summary")}>
        {c.added > 0 && <li className="sd-added">+{c.added} {L("נוספים", "added")}</li>}
        {c.removed > 0 && <li className="sd-removed">−{c.removed} {L("נמחקים", "removed")}</li>}
        {c.changed > 0 && <li className="sd-changed">~{c.changed} {L("משתנים", "changed")}</li>}
      </ul>
      {tree(diffBranches(shown))}
      {diff.objects.length > FIRST && (
        <button type="button" className="link sd-more" onClick={() => setAll(!all)}>
          {all ? L("פחות", "Show less") : L(`הצג את כל ה-${diff.objects.length}`, `Show all ${diff.objects.length}`)}
        </button>
      )}
      {!diff.readBefore && <p className="muted small">{L("העורך לא ענה, אז מוצגים רק הערכים החדשים.", "The editor did not answer, so only the new values are shown.")}</p>}
      <p className="sd-undo muted small">↺ {undoText(diff)}</p>
    </div>
  );
}
