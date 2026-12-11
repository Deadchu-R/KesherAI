/**
 * What a game-engine tool will change in a scene, for the approval card (WORK_LIST "Approval card shows the diff or
 * object list for Unity scene changes"): the objects added, removed and changed, each change as old → new values, and
 * how it can be undone. Unity, Unreal and Godot tools build it from their arguments and a read of the scene as it is.
 *
 * It travels inside the approval request's `preview` text (no new event field): a readable text first, so every client
 * that only shows text still shows the list, then one marker line with the same diff as JSON for the card.
 *
 * Pure (no engine access).
 */

/** The engine a scene belongs to. */
export type SceneEngine = "unity" | "unreal" | "godot";

/** One value that changes: `from` is missing when the old value could not be read (or the object is new). */
export interface SceneProp {
  /** The property, e.g. "position", "Rigidbody.m_Mass", "Mesh slot 0". */
  name: string;
  from?: string;
  to: string;
}

/** One object of the scene the change touches. */
export interface SceneObjectChange {
  kind: "added" | "removed" | "changed";
  /** Its path or label as the engine shows it ("Level/Door", "BP_Door_2"). */
  name: string;
  /** Its class or type ("Cube", "StaticMeshActor", "Node2D"), when known. */
  type?: string;
  /** Components (Unity), nodes (Godot) or actor components (Unreal) added to it or removed from it. */
  components?: { added?: string[]; removed?: string[] };
  props?: SceneProp[];
}

/**
 * How the change can be taken back:
 * - `undo`: one undo step in the open editor (Ctrl+Z there), and a checkpoint when the scene is saved;
 * - `checkpoint`: the scene's file is kept in this chat's checkpoint before it runs (↺ in the chat);
 * - `queued`: the editor is closed, so it waits and is applied at the next sync, with a checkpoint first.
 */
export type SceneUndo = "undo" | "checkpoint" | "queued";

/**
 * A top-down plan of a level change (x right, z forward, meters), drawn on the card as a before/after picture: the
 * other objects as small dots, and the ones that change with their old and new places. Plain numbers: the card draws
 * the SVG itself, nothing from a tool is ever put in the page as markup.
 */
export interface ScenePlan {
  /** The drawn area. */
  min: [number, number];
  max: [number, number];
  /** Objects that stay (up to 300). */
  rest: Array<[number, number]>;
  /** Old places of the first `moved` objects of `after`. */
  before: Array<[number, number]>;
  /** New places: the moved objects (their old places in `before`, same order), then the added ones. */
  after: Array<[number, number]>;
  /** How many of `after` are moved (the others are added). */
  moved: number;
}

/** Everything the approval card shows about a scene change. */
export interface SceneDiff {
  engine: SceneEngine;
  /** The scene or level ("Assets/Main.unity", "/Game/Maps/Arena", "res://main.tscn"), when known. */
  scene?: string;
  objects: SceneObjectChange[];
  undo: SceneUndo;
  /** The old values were read from the scene (false: the editor did not answer, so only the new values are known). */
  readBefore: boolean;
  /** A top-down before/after picture, for level changes. */
  plan?: ScenePlan;
}

/** The marker line that carries the diff inside a preview. */
const MARK = "<!--kesher-scene ";
const END = "-->";
const MAX_OBJECTS = 60;
const MAX_PROPS = 30;
const MAX_TEXT = 300;

const ENGINE_NAME: Record<SceneEngine, string> = { unity: "Unity scene", unreal: "Unreal level", godot: "Godot scene" };
const SIGN: Record<SceneObjectChange["kind"], string> = { added: "+", removed: "-", changed: "~" };

/**
 * How many objects of each kind a diff has.
 *
 * @param d - The diff.
 * @returns Counts of added, removed and changed objects.
 */
export function sceneCounts(d: SceneDiff): { added: number; removed: number; changed: number } {
  const n = (k: SceneObjectChange["kind"]) => d.objects.filter((o) => o.kind === k).length;
  return { added: n("added"), removed: n("removed"), changed: n("changed") };
}

/**
 * The diff as plain English lines (the text part of the preview, also what the inbox and notifications show).
 *
 * @param d - The diff.
 * @returns e.g. "Unity scene Assets/Main.unity: 1 added, 1 changed\n+ Enemy (Cube) +Rigidbody\n~ Player: position (0, 0, 0) → (1, 2, 3)".
 */
export function sceneDiffText(d: SceneDiff): string {
  const c = sceneCounts(d);
  const counts = [c.added && `${c.added} added`, c.removed && `${c.removed} removed`, c.changed && `${c.changed} changed`].filter(Boolean).join(", ");
  const lines = [`${ENGINE_NAME[d.engine]}${d.scene ? ` ${d.scene}` : ""}: ${counts || "no objects"}`];
  for (const o of d.objects) {
    const comps = [...(o.components?.added ?? []).map((x) => `+${x}`), ...(o.components?.removed ?? []).map((x) => `-${x}`)].join(" ");
    lines.push(`${SIGN[o.kind]} ${o.name}${o.type ? ` (${o.type})` : ""}${comps ? ` ${comps}` : ""}`);
    for (const p of o.props ?? []) lines.push(`    ${p.name}: ${p.from !== undefined ? `${p.from} → ` : ""}${p.to}`);
  }
  return lines.join("\n");
}

/**
 * The approval preview for a scene change: the readable text, then the marker line with the diff for the card.
 *
 * @param d - The diff.
 * @returns The preview text.
 */
export function scenePreview(d: SceneDiff): string {
  // ">" is written as > (only inside JSON strings, where it means the same), so a name can never end the marker.
  return `${sceneDiffText(d)}\n${MARK}${JSON.stringify(d).replace(/>/g, "\\u003e")}${END}`;
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v.slice(0, MAX_TEXT) : undefined);
const strs = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.slice(0, MAX_PROPS).map(str).filter((x): x is string => x !== undefined) : undefined);

/** A checked copy of one object (the preview text comes from a tool, so its shape is not trusted blindly). */
function cleanObject(v: unknown): SceneObjectChange | undefined {
  const o = (v ?? {}) as Record<string, unknown>;
  const kind = o.kind === "added" || o.kind === "removed" || o.kind === "changed" ? o.kind : undefined;
  const name = str(o.name);
  if (!kind || !name) return undefined;
  const out: SceneObjectChange = { kind, name };
  const type = str(o.type);
  if (type) out.type = type;
  const comps = (o.components ?? {}) as Record<string, unknown>;
  const added = strs(comps.added);
  const removed = strs(comps.removed);
  if (added?.length || removed?.length) out.components = { ...(added?.length ? { added } : {}), ...(removed?.length ? { removed } : {}) };
  if (Array.isArray(o.props)) {
    const props: SceneProp[] = [];
    for (const raw of o.props.slice(0, MAX_PROPS)) {
      const p = (raw ?? {}) as Record<string, unknown>;
      const pn = str(p.name);
      const to = str(p.to);
      if (!pn || to === undefined) continue;
      const from = str(p.from);
      props.push({ name: pn, ...(from !== undefined ? { from } : {}), to });
    }
    if (props.length) out.props = props;
  }
  return out;
}

const MAX_PLAN = 300;

/** A checked plan (the preview text comes from a tool): finite numbers, capped lists, `moved` within `after`. */
function cleanPlan(v: unknown): ScenePlan | undefined {
  const p = (v ?? {}) as Record<string, unknown>;
  const pair = (x: unknown): x is [number, number] => Array.isArray(x) && x.length === 2 && x.every((n) => typeof n === "number" && Number.isFinite(n));
  const pairs = (x: unknown): Array<[number, number]> => (Array.isArray(x) ? x.slice(0, MAX_PLAN).filter(pair).map((q) => [q[0], q[1]] as [number, number]) : []);
  if (!pair(p.min) || !pair(p.max)) return undefined;
  const after = pairs(p.after);
  const moved = Math.min(after.length, Math.max(0, Math.floor(Number(p.moved) || 0)));
  const before = pairs(p.before).slice(0, moved);
  if (before.length < moved) return undefined;
  return { min: [p.min[0], p.min[1]], max: [p.max[0], p.max[1]], rest: pairs(p.rest), before, after, moved };
}

/**
 * Finds the scene diff in an approval preview.
 *
 * @param preview - The approval request's preview.
 * @returns The diff and the text before the marker, or undefined when the preview has none (or it is broken).
 */
export function parseScenePreview(preview: string): { diff: SceneDiff; text: string } | undefined {
  const at = preview.lastIndexOf(`\n${MARK}`);
  if (at < 0 || !preview.endsWith(END)) return undefined;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(preview.slice(at + 1 + MARK.length, -END.length)) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const engine = raw.engine === "unity" || raw.engine === "unreal" || raw.engine === "godot" ? raw.engine : undefined;
  const undo = raw.undo === "undo" || raw.undo === "checkpoint" || raw.undo === "queued" ? raw.undo : undefined;
  if (!engine || !undo || !Array.isArray(raw.objects)) return undefined;
  const objects = raw.objects.slice(0, MAX_OBJECTS).map(cleanObject).filter((o): o is SceneObjectChange => !!o);
  const scene = str(raw.scene);
  const plan = cleanPlan(raw.plan);
  return { diff: { engine, ...(scene ? { scene } : {}), objects, undo, readBefore: raw.readBefore === true, ...(plan ? { plan } : {}) }, text: preview.slice(0, at) };
}

/**
 * A preview without its scene marker line (for places that show the preview as text: the inbox, notifications).
 *
 * @param preview - The approval request's preview.
 * @returns The text part.
 */
export function previewText(preview: string): string {
  return parseScenePreview(preview)?.text ?? preview;
}

/**
 * Maps a property name between Unity YAML and Unreal stand-in layouts for the cross-engine translate (GE-28).
 * Returns undefined when there is no known equivalent, so the caller keeps the original name.
 */
const PROP_MAP: Record<string, Record<string, string>> = {
  "unity:unreal": {
    position: "RelativeLocation",
    rotation: "RelativeRotation",
    scale: "RelativeScale3D",
    "Transform.position": "RelativeLocation",
    "Transform.rotation": "RelativeRotation",
    "Transform.localScale": "RelativeScale3D",
    "m_LocalPosition": "RelativeLocation",
    "m_LocalRotation": "RelativeRotation",
    "m_LocalScale": "RelativeScale3D",
  },
  "unreal:unity": {
    RelativeLocation: "position",
    RelativeRotation: "rotation",
    RelativeScale3D: "scale",
  },
};

const TYPE_MAP: Record<string, Record<string, string>> = {
  "unity:unreal": {
    GameObject: "Actor",
    Transform: "SceneComponent",
    MeshRenderer: "StaticMeshComponent",
    BoxCollider: "BoxCollisionComponent",
    Rigidbody: "PrimitiveComponent",
    Light: "PointLightComponent",
    Camera: "CameraComponent",
  },
  "unreal:unity": {
    Actor: "GameObject",
    StaticMeshActor: "GameObject",
    StaticMeshComponent: "MeshRenderer",
    BoxCollisionComponent: "BoxCollider",
    PointLightComponent: "Light",
    CameraComponent: "Camera",
    SceneComponent: "Transform",
  },
};

/**
 * Translates a scene diff's layout between Unity YAML and Unreal stand-in names so the same change can be read on
 * either side of a cross-engine workflow (GE-28). Godot passes through unchanged. Pure: no engine access.
 *
 * When source and target are the same engine, the diff is returned as-is (no copy). Unknown props and types are
 * kept, so nothing is lost on a partial map.
 *
 * @param diff - The source diff.
 * @param target - The engine to translate into.
 * @returns A new diff with mapped names/types/props, or the original when no translation applies.
 */
export function translateLayout(diff: SceneDiff, target: SceneEngine): SceneDiff {
  if (diff.engine === target) return diff;
  const key = `${diff.engine}:${target}` as const;
  const propMap = PROP_MAP[key];
  const typeMap = TYPE_MAP[key];
  if (!propMap && !typeMap) return diff;
  const objects = diff.objects.map((o): SceneObjectChange => {
    const next: SceneObjectChange = { ...o };
    if (typeMap && o.type && typeMap[o.type]) next.type = typeMap[o.type];
    if (propMap && o.props?.length) {
      next.props = o.props.map((p) => ({ ...p, ...(propMap[p.name] ? { name: propMap[p.name]! } : {}) }));
    }
    return next;
  });
  return { ...diff, engine: target, objects };
}
