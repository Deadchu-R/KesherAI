/**
 * `unity_probuilder` (Level design): grey-box shapes and face extrusions with Unity's ProBuilder package, from one
 * call, as one Undo step. Research: docs/research/gemini/gemini-2026-12-01-kesherai-engines-automating-un.md
 * ("Semantic Topology Queries for ProBuilder", "Transactional Undo"): the model never guesses face indices; it names
 * a direction (`up`, `front`, …) and the C# picks the faces whose normal points that way.
 *
 * Runs as C# in the open Editor (like unity_blockout), so there is no new package code: the ProBuilder types are
 * only named inside the script, and a first probe (reflection) says "install ProBuilder" instead of a compile error
 * when the package is missing. Every call: one Undo group, created objects registered, `RecordObject` before a
 * change, then `ToMesh` + `Refresh` + the editor's refresh so the scene view stays in step with Ctrl+Z.
 *
 * Actions: `create` (cube, stair, cylinder, prism at a position under one parent), `extrude` (the faces of one
 * object facing a direction), `describe` (the ProBuilder objects of the open scenes, read only).
 */
import type { AgentTool } from "@kesher/agent";
import { scenePreview, type SceneDiff, type SceneObjectChange } from "@kesher/shared";
import { SCENE_PRELUDE, type UnityEditDeps } from "./unity-edit-tools.js";
import { csString } from "./unity-tools.js";

/** Shapes `create` can make. */
export const PB_SHAPES = ["cube", "stair", "cylinder", "prism"] as const;
/** One of {@link PB_SHAPES}. */
export type PbShape = (typeof PB_SHAPES)[number];
/** Directions `extrude` can pick faces by: the object's own axes (up = +Y, front = +Z, right = +X). */
export const PB_FACINGS = ["up", "down", "left", "right", "front", "back"] as const;
/** One of {@link PB_FACINGS}. */
export type PbFacing = (typeof PB_FACINGS)[number];

const MAX_SHAPES = 50;
const MAX_STEPS = 40;
const FACING_VECTOR: Record<PbFacing, [number, number, number]> = { up: [0, 1, 0], down: [0, -1, 0], left: [-1, 0, 0], right: [1, 0, 0], front: [0, 0, 1], back: [0, 0, -1] };

/** One shape to make, in Unity meters (x right, y up, z forward); `position` is the middle of its bottom. */
export interface PbShapeSpec {
  shape: PbShape;
  name: string;
  position: [number, number, number];
  size: [number, number, number];
  steps: number;
  yaw: number;
}

/** A checked `unity_probuilder` call. */
export type PbPlan =
  | { action: "create"; parent: string; shapes: PbShapeSpec[] }
  | { action: "extrude"; target: string; facing: PbFacing; distance: number }
  | { action: "describe" };

const num = (v: unknown, dflt: number, min: number, max: number): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt;
};
const r3 = (n: number) => Math.round(n * 1000) / 1000 || 0;
const f = (n: number) => `${r3(n)}f`;
const triple = (v: unknown, dflt: [number, number, number], min: number, max: number): [number, number, number] =>
  Array.isArray(v) && v.length === 3 ? [num(v[0], dflt[0], min, max), num(v[1], dflt[1], min, max), num(v[2], dflt[2], min, max)] : dflt;
const NAME = (v: unknown, dflt: string) => (typeof v === "string" && v.trim() ? v.trim().replace(/[^\p{L}\p{N} _().-]/gu, "_").slice(0, 80) : dflt);
const fmt = (v: number[]) => `[${v.join(", ")}]`;

/**
 * Checks a `unity_probuilder` call.
 *
 * @param input - The tool's input.
 * @returns The plan, or what is wrong in words.
 */
export function parseProBuilder(input: Record<string, unknown>): PbPlan | string {
  if (input.action === "describe") return { action: "describe" };
  if (input.action === "extrude") {
    const target = typeof input.target === "string" ? input.target.trim() : "";
    if (!target) return "extrude: target is the object's path or #id (unity_scene lists them).";
    const facing = PB_FACINGS.find((x) => x === input.facing);
    if (!facing) return `extrude: facing is one of ${PB_FACINGS.join(", ")} (the object's own axes).`;
    const distance = r3(num(input.distance, 1, -50, 50));
    if (distance === 0) return "extrude: distance is not 0 (meters; negative cuts inward).";
    return { action: "extrude", target, facing, distance };
  }
  if (input.action !== "create") return "action is create, extrude or describe.";
  const list = Array.isArray(input.shapes) ? input.shapes : [];
  if (!list.length) return "create: give shapes to make.";
  if (list.length > MAX_SHAPES) return `At most ${MAX_SHAPES} shapes in one call.`;
  const shapes: PbShapeSpec[] = [];
  for (const [i, raw] of list.entries()) {
    const o = (raw ?? {}) as Record<string, unknown>;
    const shape = PB_SHAPES.find((s) => s === o.shape);
    if (!shape) return `Shape ${i + 1}: shape is one of ${PB_SHAPES.join(", ")}.`;
    shapes.push({
      shape,
      name: NAME(o.name, `${shape}_${i + 1}`),
      position: triple(o.position, [0, 0, 0], -1000, 1000),
      size: triple(o.size, [1, 1, 1], 0.05, 200),
      steps: Math.round(num(o.steps, 5, 2, MAX_STEPS)),
      yaw: num(o.yaw, 0, -360, 360),
    });
  }
  return { action: "create", parent: NAME(input.parent, "ProBuilder"), shapes };
}

/**
 * What a call changes, for the approval card.
 *
 * @param plan - The checked plan (not `describe`).
 * @returns The scene diff.
 */
export function probuilderDiff(plan: Exclude<PbPlan, { action: "describe" }>): SceneDiff {
  const objects: SceneObjectChange[] =
    plan.action === "create"
      ? plan.shapes.map((s): SceneObjectChange => ({ kind: "added", name: `${plan.parent}/${s.name}`, type: `ProBuilder ${s.shape}`, props: [{ name: "position (m)", to: fmt(s.position) }, { name: "size (m)", to: fmt(s.size) }, ...(s.shape === "stair" ? [{ name: "steps", to: String(s.steps) }] : []), ...(s.yaw ? [{ name: "yaw", to: `${s.yaw}°` }] : [])] }))
      : [{ kind: "changed", name: plan.target, type: "ProBuilderMesh", props: [{ name: `faces facing ${plan.facing}`, to: `extruded ${plan.distance} m` }] }];
  return { engine: "unity", objects, undo: "undo", readBefore: false };
}

/** C# that answers "installed" or "missing" without naming a ProBuilder type (so it compiles without the package). */
export const PROBUILDER_PROBE_CS = `return System.Type.GetType("UnityEngine.ProBuilder.ProBuilderMesh, Unity.ProBuilder") != null ? "installed" : "missing";`;

/**
 * C# that registers an Undo.undoRedoPerformed listener (once) to restore ProBuilder mesh data and wireframes on
 * Ctrl+Z / Ctrl+Y. Research: docs/research/gemini/gemini-2026-12-01-kesherai-engines-automating-un.md line 107.
 * The listener calls ToMesh(), Refresh() and ProBuilderEditor.Refresh() on every ProBuilderMesh in the open scenes
 * so the serialized mesh and the Scene view wireframe stay in sync after undo/redo.
 *
 * Uses a static flag so repeated evals do not add duplicate listeners. Safe to prepend to any ProBuilder C# call.
 */
export const PROBUILDER_UNDO_LISTENER_CS = `
if (!KesherProBuilderUndoListener.Registered) { KesherProBuilderUndoListener.Register(); }
`;

/** The C# class definition for the undo listener (included once via the prelude below). */
const PROBUILDER_UNDO_CLASS_CS = `
static class KesherProBuilderUndoListener {
    internal static bool Registered;
    internal static void Register() {
        UnityEditor.Undo.undoRedoPerformed += OnUndoRedo;
        Registered = true;
    }
    static void OnUndoRedo() {
        var t = System.Type.GetType("UnityEngine.ProBuilder.ProBuilderMesh, Unity.ProBuilder");
        if (t == null) return;
        foreach (var sc in UnityEditor.SceneManagement.EditorSceneManager.GetLoadedScenes()) {
            if (!sc.isLoaded) continue;
            foreach (var r in sc.GetRootGameObjects()) {
                foreach (var c in r.GetComponentsInChildren(t, true)) {
                    var m = c as UnityEngine.Component;
                    if (m == null) continue;
                    var tm = t.GetMethod("ToMesh", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Public);
                    var rf = t.GetMethod("Refresh", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Public);
                    tm?.Invoke(m, null);
                    rf?.Invoke(m, null);
                }
            }
        }
        var ed = System.Type.GetType("UnityEditor.ProBuilder.ProBuilderEditor, Unity.ProBuilder.Editor");
        ed?.GetMethod("Refresh", System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public)?.Invoke(null, null);
    }
}
`;

/** What the tool says when ProBuilder is not in the project. */
export const PROBUILDER_MISSING = "ProBuilder is not installed in this Unity project: add the package com.unity.probuilder (Window > Package Manager), then run again. Until then unity_blockout makes plain boxes.";

const PB = "UnityEngine.ProBuilder";

/** The C# that builds one shape's ProBuilderMesh `pb` (centered pivot; the shape's size in meters). */
function makeShapeCs(s: PbShapeSpec): string {
  const size = `new UnityEngine.Vector3(${s.size.map(f).join(", ")})`;
  const pivot = `${PB}.PivotLocation.Center`;
  switch (s.shape) {
    case "stair": return `pb = ${PB}.ShapeGenerator.GenerateStair(${pivot}, ${size}, ${s.steps}, true);`;
    case "cylinder": return `pb = ${PB}.ShapeGenerator.GenerateCylinder(${pivot}, 16, ${f(Math.min(s.size[0], s.size[2]) / 2)}, ${f(s.size[1])}, 0, -1);`;
    case "prism": return `pb = ${PB}.ShapeGenerator.GeneratePrism(${pivot}, ${size});`;
    default: return `pb = ${PB}.ShapeGenerator.GenerateCube(${pivot}, ${size});`;
  }
}

/**
 * C# for `create`: one Undo group, a parent (found by path or made), each shape made, registered for Undo, given
 * ProBuilder's default material and a mesh collider, and placed with its bottom middle at `position`.
 *
 * @param plan - The checked create plan.
 * @returns C# for the Editor (returns a summary line).
 */
export function probuilderCreateCs(plan: Extract<PbPlan, { action: "create" }>): string {
    const shapes = plan.shapes.map((s) => `{ ${PB}.ProBuilderMesh pb = null;
    ${makeShapeCs(s)}
    var go = pb.gameObject; go.name = ${csString(s.name)}; UnityEditor.Undo.RegisterCreatedObjectUndo(go, "KesherAI: ProBuilder");
    go.transform.SetParent(root.transform, false);
    go.transform.localPosition = new UnityEngine.Vector3(${f(s.position[0])}, ${f(s.position[1] + s.size[1] / 2)}, ${f(s.position[2])});
    go.transform.localRotation = UnityEngine.Quaternion.Euler(0f, ${f(s.yaw)}, 0f);
    var mr = go.GetComponent<UnityEngine.MeshRenderer>(); if (mr != null) mr.sharedMaterial = ${PB}.BuiltinMaterials.defaultMaterial;
    if (go.GetComponent<UnityEngine.MeshCollider>() == null) UnityEditor.Undo.AddComponent<UnityEngine.MeshCollider>(go);
    go.isStatic = true; pb.ToMesh(); pb.Refresh(); made++; }`);
    return `${PROBUILDER_UNDO_CLASS_CS}
UnityEditor.Undo.IncrementCurrentGroup(); var group = UnityEditor.Undo.GetCurrentGroup(); UnityEditor.Undo.SetCurrentGroupName("KesherAI: ProBuilder");
${PROBUILDER_UNDO_LISTENER_CS}
  ${SCENE_PRELUDE}
var root = Resolve(${csString(plan.parent)});
if (root == null) { root = new UnityEngine.GameObject(${csString(plan.parent)}); UnityEditor.Undo.RegisterCreatedObjectUndo(root, "KesherAI: ProBuilder"); }
var made = 0;
${shapes.join("\n")}
UnityEditor.SceneManagement.EditorSceneManager.MarkSceneDirty(root.scene);
UnityEditor.Undo.CollapseUndoOperations(group);
UnityEditor.ProBuilder.ProBuilderEditor.Refresh();
UnityEditor.Selection.activeGameObject = root;
return "Made " + made + " ProBuilder shape(s) under " + root.name + " (one Undo step in Unity; not saved yet: unity_scene save).";`;
}

/**
 * C# for `extrude`: the faces of one ProBuilder object whose normal points within about 25° of `facing` (the
 * object's own axes) are extruded along their normals; one Undo step; says how many faces moved.
 *
 * @param plan - The checked extrude plan.
 * @returns C# for the Editor (returns a summary line).
 */
export function probuilderExtrudeCs(plan: Extract<PbPlan, { action: "extrude" }>): string {
 const [x, y, z] = FACING_VECTOR[plan.facing];
 return `${PROBUILDER_UNDO_CLASS_CS}
${SCENE_PRELUDE}
${PROBUILDER_UNDO_LISTENER_CS}
var go = Resolve(${csString(plan.target)});
if (go == null) return "No object at " + ${csString(plan.target)} + ": unity_scene lists the objects with their paths and ids.";
var pb = go.GetComponent<${PB}.ProBuilderMesh>();
if (pb == null) return go.name + " is not a ProBuilder object (make shapes with unity_probuilder create).";
var want = new UnityEngine.Vector3(${f(x)}, ${f(y)}, ${f(z)});
var hit = new System.Collections.Generic.List<${PB}.Face>();
foreach (var face in pb.faces) { if (UnityEngine.Vector3.Dot(${PB}.Math.Normal(pb, face), want) > 0.9f) hit.Add(face); }
if (hit.Count == 0) return "No face of " + go.name + " faces ${plan.facing}: unity_probuilder describe lists what it has.";
UnityEditor.Undo.IncrementCurrentGroup(); var group = UnityEditor.Undo.GetCurrentGroup(); UnityEditor.Undo.SetCurrentGroupName("KesherAI: ProBuilder extrude");
UnityEditor.Undo.RecordObject(pb, "KesherAI: ProBuilder extrude");
${PB}.MeshOperations.ExtrudeElements.Extrude(pb, hit, ${PB}.ExtrudeMethod.FaceNormal, ${f(plan.distance)});
pb.ToMesh(); pb.Refresh();
UnityEditor.ProBuilder.ProBuilderEditor.Refresh();
UnityEditor.EditorUtility.SetDirty(pb);
UnityEditor.SceneManagement.EditorSceneManager.MarkSceneDirty(go.scene);
UnityEditor.Undo.CollapseUndoOperations(group);
return "Extruded " + hit.Count + " face(s) of " + go.name + " facing ${plan.facing} by ${plan.distance} m (one Undo step in Unity; not saved yet: unity_scene save).";`;
}

/** C# for `describe`: one line per ProBuilder object (path, faces, vertices, size), at most 60. */
export function probuilderDescribeCs(): string {
  return `${SCENE_PRELUDE}
var sb = new System.Text.StringBuilder(); var n = 0; var more = 0;
foreach (var sc in kScenes) foreach (var r in sc.GetRootGameObjects()) foreach (var pb in r.GetComponentsInChildren<${PB}.ProBuilderMesh>(true)) {
  if (n >= 60) { more++; continue; }
  var b = pb.GetComponent<UnityEngine.MeshRenderer>() != null ? pb.GetComponent<UnityEngine.MeshRenderer>().bounds.size : UnityEngine.Vector3.zero;
  sb.AppendLine(PathOf(pb.transform) + " #" + pb.gameObject.GetInstanceID() + ": " + pb.faceCount + " faces, " + pb.vertexCount + " vertices, size " + b.x.ToString("0.##", System.Globalization.CultureInfo.InvariantCulture) + " x " + b.y.ToString("0.##", System.Globalization.CultureInfo.InvariantCulture) + " x " + b.z.ToString("0.##", System.Globalization.CultureInfo.InvariantCulture) + " m");
  n++;
}
if (more > 0) sb.AppendLine("… and " + more + " more.");
return n == 0 ? "No ProBuilder objects in the open scenes." : sb.ToString();`;
}

/**
 * The `unity_probuilder` tool.
 *
 * @param d - The project, the "no project" check and C# in the open Editor.
 */
export function unityProBuilderTools(d: UnityEditDeps): AgentTool[] {
  return [
    {
      risk: "write",
      spec: {
        name: "unity_probuilder",
        description: `Grey-box with Unity's ProBuilder package, one Undo step per call. create: up to ${MAX_SHAPES} shapes (cube, stair, cylinder, prism) with position (the middle of the bottom, meters), size [x, y, z], steps (stairs), yaw, under one parent. extrude: push the faces of one ProBuilder object that face a direction (up, down, left, right, front, back: its own axes) out by a distance in meters (negative cuts in), so no face numbers are needed. describe: lists the ProBuilder objects in the open scenes (read only). Needs the com.unity.probuilder package.`,
        inputSchema: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["create", "extrude", "describe"] },
            parent: { type: "string", description: "create: the parent GameObject (default ProBuilder)." },
            shapes: {
              type: "array",
              description: "create: the shapes.",
              items: { type: "object", properties: { shape: { type: "string", enum: [...PB_SHAPES] }, name: { type: "string" }, position: { type: "array", items: { type: "number" }, description: "[x, y, z] meters, the middle of the bottom." }, size: { type: "array", items: { type: "number" }, description: "[x, y, z] meters." }, steps: { type: "number" }, yaw: { type: "number", description: "Degrees." } }, required: ["shape"] },
            },
            target: { type: "string", description: "extrude: the object's path or #id." },
            facing: { type: "string", enum: [...PB_FACINGS] },
            distance: { type: "number", description: "extrude: meters (negative cuts inward)." },
          },
          required: ["action"],
        },
      },
      askFirst: (input) => (input.action === "describe" ? undefined : "Changes ProBuilder meshes in the open Unity scene."),
      preview: async (input) => {
        const plan = parseProBuilder(input);
        if (typeof plan === "string") return plan;
        return plan.action === "describe" ? "Lists the ProBuilder objects in the open Unity scenes." : scenePreview(probuilderDiff(plan));
      },
      run: async (input) => {
        d.need();
        const plan = parseProBuilder(input);
        if (typeof plan === "string") return { output: plan };
        const probe = await d.evalCs(PROBUILDER_PROBE_CS);
        if (probe.trim() === "missing") return { output: PROBUILDER_MISSING };
        // Anything but "installed" is the editor's own answer ("Unity did not run it…"): say it as it is.
        if (probe.trim() !== "installed") return { output: probe };
        const cs = plan.action === "create" ? probuilderCreateCs(plan) : plan.action === "extrude" ? probuilderExtrudeCs(plan) : probuilderDescribeCs();
        return { output: await d.evalCs(cs) };
      },
    },
  ];
}
