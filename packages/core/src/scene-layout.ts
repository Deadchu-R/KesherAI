import { readUnityScene, type UnityObject } from "./unity-scene.js";

type Transform = Pick<UnityObject, "position" | "rotation" | "scale">;
type Actor = Transform & { id: string; name: string; class: string; parent?: string };

/** Converts Unity's local transforms to the actor records used by the Unreal stand-in.
 * @param yaml - The contents of a text-serialized Unity scene.
 */
export function unityToUnrealLayout(yaml: string): { actors: Actor[] } {
  const text = yaml.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  if (!/^%YAML 1\.1/m.test(text) || !/^--- !u!\d+ &-?\d+/m.test(text)) throw new Error("Expected a text-serialized Unity scene. / נדרשת סצנת Unity בפורמט טקסט.");
  const objects = readUnityScene(text);
  const ids = new Set(objects.map((o) => o.id));
  const actors = objects.map<Actor>(({ id, name, parent, position: [x, y, z], rotation: [qx, qy, qz, qw], scale: [sx, sy, sz] }) => ({
    id, name, class: "Actor",
    ...(ids.has(parent) ? { parent } : {}),
    position: [x * 100, -z * 100, y * 100], rotation: [qx, -qz, qy, qw], scale: [sx, sz, sy],
  }));
  if (!actors.every(actorRecord)) throw new Error("Invalid Unity transform. / ערכי מיקום, סיבוב או קנה מידה לא תקינים.");
  return { actors };
}

function actorRecord(value: unknown): value is Omit<Actor, "class"> {
  if (!value || typeof value !== "object") return false;
  const a = value as Partial<Actor>;
  const vector = (v: unknown, n: number) => Array.isArray(v) && v.length === n && v.every(Number.isFinite);
  return typeof a.id === "string" && a.id.length > 0 && typeof a.name === "string"
    && (a.parent === undefined || typeof a.parent === "string")
    && vector(a.position, 3) && vector(a.rotation, 4) && vector(a.scale, 3);
}

/** Generates a new transform-only Unity YAML scene from Unreal stand-in actors.
 * @param layout - The stand-in level response containing actors and their local transforms.
 */
export function unrealToUnityLayout(layout: unknown): string {
  const actors = (layout as { actors?: unknown } | null)?.actors;
  if (!Array.isArray(actors) || !actors.every(actorRecord)) throw new Error("Expected Unreal stand-in actors. / נדרשת רשימת אובייקטים מתחליף Unreal.");
  const byId = new Map(actors.map((actor, i) => [actor.id, { actor, id: i * 2 + 2, children: [] as number[] }]));
  if (byId.size !== actors.length) throw new Error("Duplicate actor IDs. / מזהי אובייקטים כפולים.");
  const roots: number[] = [];
  for (const node of byId.values()) {
    const parent = node.actor.parent ? byId.get(node.actor.parent) : undefined;
    if (node.actor.parent && !parent) throw new Error("Missing parent actor. / אובייקט האב חסר.");
    if (parent) parent.children.push(node.id);
    else roots.push(node.id);
  }
  const childrenById = new Map([...byId.values()].map(({ id, children }) => [id, children]));
  const visit = [...roots];
  for (let i = 0; i < visit.length; i++) {
    for (const child of childrenById.get(visit[i]!) ?? []) visit.push(child);
  }
  if (visit.length !== actors.length) throw new Error("Cyclic actor hierarchy. / היררכיית אובייקטים מעגלית.");

  const ref = (id: number) => `{fileID: ${id}}`;
  const refs = (ids: number[]) => ids.length ? `\n${ids.map((id) => `  - ${ref(id)}`).join("\n")}` : " []";
  const vector = (values: number[]) => `{${values.map((v, i) => `${"xyzw"[i]}: ${v}`).join(", ")}}`;
  const docs = [...byId.values()].map(({ actor, id, children }) => {
    const { name, parent, position: [x, y, z], rotation: [qx, qy, qz, qw], scale: [sx, sy, sz] } = actor;
    return `--- !u!1 &${id - 1}
GameObject:
  serializedVersion: 6
  m_Component:
  - component: ${ref(id)}
  m_Name: ${JSON.stringify(name)}
  m_TagString: Untagged
  m_IsActive: 1
--- !u!4 &${id}
Transform:
  serializedVersion: 2
  m_GameObject: ${ref(id - 1)}
  m_LocalRotation: ${vector([qx, qz, -qy, qw])}
  m_LocalPosition: ${vector([x / 100, z / 100, -y / 100])}
  m_LocalScale: ${vector([sx, sz, sy])}
  m_Children:${refs(children)}
  m_Father: ${ref(parent ? byId.get(parent)!.id : 0)}\n`;
  });
  return `%YAML 1.1\n%TAG !u! tag:unity3d.com,2011:\n${docs.join("")}--- !u!1660057539 &9223372036854775807\nSceneRoots:\n  m_Roots:${refs(roots)}\n`;
}
