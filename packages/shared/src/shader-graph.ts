/**
 * Readers that turn a shader-graph FILE into the graph model the Blueprint surface draws (nodes, pins, links, the same
 * as `BpDoc`), so a chat can show, compare and ask about it without an engine:
 *
 * - {@link parseShaderGraph}: a Unity `.shadergraph` (the multi-JSON object stream of Unity 2021+, an object with inline
 *   `m_Nodes`, or the older `m_SerializableNodes` with `JSONnodeData` strings).
 * - {@link parseGodotVisualShader}: a Godot 4 `VisualShader` text resource (`.tres`).
 * - {@link parseGraphFile}: picks the reader by the file's name; {@link isGraphFile} says whether a name is one.
 *
 * Read only: nothing is written back. Pure functions, no I/O; a file that is not what its name says gives `undefined`.
 */
import { parseBpDoc, type BpDoc } from "./unreal-bp.js";
import type { VsNode, VsPin } from "./unity-vs.js";

/** Files these readers open (the chat's "Open in chat" chip). */
export const GRAPH_FILES = /\.(shadergraph|tres|blueprint)$/i;

/** @returns Whether the file name is one the readers open (a `.tres` may still turn out not to be a visual shader). */
export const isGraphFile = (path: string): boolean => GRAPH_FILES.test(path);

const MAX_NODES = 2000;
const key = (node: string, pin: string) => `${node}:${pin}`;
const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop()?.replace(/\.[^.]+$/, "") ?? path;
const num = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const short = (cls: string) => cls.replace(/^.*\./, "").replace(/(Node|MaterialSlot|Slot)$/, "");
const words = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/_/g, " ").trim();

/** Joins both ends of a link into the pins' `links` (unique). */
function link(from: VsPin | undefined, fromKey: string, to: VsPin | undefined, toKey: string): void {
  if (!from || !to) return;
  from.links = [...new Set([...(from.links ?? []), toKey])];
  to.links = [...new Set([...(to.links ?? []), fromKey])];
}

/** The pin of a node by name; made (with the type "any") when the file named a link to a port it never listed. */
function pinOf(n: VsNode, name: string, dir: "in" | "out"): VsPin {
  let p = n.pins.find((x) => x.name === name && x.dir === dir);
  if (!p) n.pins.push((p = { name, dir, type: "any" }));
  return p;
}

// ---------------------------------------------------------------- Unity

/** The top-level `{...}` objects of a text (string- and escape-aware), parsed; a piece that is not JSON is skipped. */
export function jsonObjects(text: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  let depth = 0;
  let from = -1;
  let str = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (str) {
      if (c === "\\") i++;
      else if (c === '"') str = false;
    } else if (c === '"') str = depth > 0;
    else if (c === "{") {
      if (depth++ === 0) from = i;
    } else if (c === "}" && depth > 0 && --depth === 0) {
      try {
        const v: unknown = JSON.parse(text.slice(from, i + 1));
        if (v && typeof v === "object") out.push(v as Record<string, unknown>);
      } catch {
        /* not JSON: skip */
      }
    }
  }
  return out;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const refId = (v: unknown): string | undefined => (isObj(v) && typeof v.m_Id === "string" ? v.m_Id : undefined);
/** The class name of an old file's `typeInfo` ({ fullName }). */
const typeName = (v: unknown): string | undefined => (isObj(v) ? strOf(v.fullName) : strOf(v));
const strOf = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

/** A slot's default value as short text: a number, or the numbers of a vector joined by commas. */
function slotDefault(v: unknown): string | undefined {
  if (typeof v === "number") return String(v);
  if (isObj(v)) {
    const parts = ["x", "y", "z", "w"].map((k) => v[k]).filter((x) => typeof x === "number");
    return parts.length ? parts.join(",") : undefined;
  }
  return undefined;
}

/**
 * Reads a Unity Shader Graph file.
 *
 * @param text - The `.shadergraph` file's text.
 * @param path - Its path (the document's path and name).
 * @returns One graph ("Shader Graph") with a node per node (blocks of the master stack included), pins from the slots and links from `m_Edges`; undefined when the text is not a shader graph or has no nodes.
 */
export function parseShaderGraph(text: string, path = "graph.shadergraph"): BpDoc | undefined {
  const objs = jsonObjects(text);
  if (!objs.length) return undefined;
  const byId = new Map<string, Obj>();
  for (const o of objs) {
    const id = strOf(o.m_ObjectId);
    if (id) byId.set(id, o);
  }
  const head = objs.find((o) => Array.isArray(o.m_Nodes) || Array.isArray(o.m_SerializableNodes));
  if (!head) return undefined;
  const nodes: VsNode[] = [];
  const index = new Map<string, VsNode>();
  const props = new Map<string, string>();
  for (const p of (head.m_Properties as unknown[] | undefined) ?? []) {
    const o = byId.get(refId(p) ?? "");
    const id = strOf(o?.m_ObjectId);
    if (id) props.set(id, strOf(o?.m_Name) ?? id);
  }
  const groups = new Map<string, string>();
  for (const g of (head.m_Groups as unknown[] | undefined) ?? []) {
    const o = byId.get(refId(g) ?? "");
    if (o) groups.set(strOf(o.m_ObjectId) ?? "", strOf(o.m_Title) ?? "");
  }

  const addNode = (o: Obj, id: string, slots: Obj[]) => {
    const cls = strOf(o.m_Type) ?? strOf(o.typeInfo) ?? "Node";
    const desc = strOf(o.m_SerializedDescriptor);
    const prop = props.get(refId(o.m_Property) ?? "");
    const title = prop ?? strOf(o.m_Name) ?? (desc ? desc.replace(/^.*\./, "") : words(short(cls)));
    const pos = isObj(o.m_DrawState) && isObj(o.m_DrawState.m_Position) ? o.m_DrawState.m_Position : {};
    const grp = groups.get(refId(o.m_Group) ?? "");
    const n: VsNode = { id, title, class: short(cls), x: num(pos.x), y: num(pos.y), pins: [], ...(grp ? { comment: grp } : {}) };
    for (const s of slots) {
      const sid = String(num(s.m_Id, NaN));
      if (sid === "NaN") continue;
      const dir = num(s.m_SlotType) === 1 ? "out" : "in";
      const dv = dir === "in" ? slotDefault(s.m_Value) : undefined;
      n.pins.push({ name: sid, label: strOf(s.m_DisplayName) ?? strOf(s.m_ShaderOutputName) ?? sid, dir, type: short(strOf(s.m_Type) ?? "any") || "any", ...(dv !== undefined ? { default: dv } : {}) });
    }
    if (nodes.length < MAX_NODES) {
      nodes.push(n);
      index.set(id, n);
    }
  };

  if (Array.isArray(head.m_Nodes)) {
    for (const ref of head.m_Nodes) {
      const o = isObj(ref) && typeof ref.m_Type === "string" ? ref : byId.get(refId(ref) ?? "");
      const id = strOf(o?.m_ObjectId) ?? refId(ref);
      if (!o || !id) continue;
      const slots = ((o.m_Slots as unknown[] | undefined) ?? []).map((s) => (isObj(s) && s.m_Type ? s : byId.get(refId(s) ?? ""))).filter(isObj);
      addNode(o, id, slots);
    }
    for (const e of (head.m_Edges as unknown[] | undefined) ?? []) {
      if (!isObj(e) || !isObj(e.m_OutputSlot) || !isObj(e.m_InputSlot)) continue;
      const a = index.get(refId(e.m_OutputSlot.m_Node) ?? "");
      const b = index.get(refId(e.m_InputSlot.m_Node) ?? "");
      if (!a || !b) continue;
      const ap = String(num(e.m_OutputSlot.m_SlotId));
      const bp = String(num(e.m_InputSlot.m_SlotId));
      link(pinOf(a, ap, "out"), key(a.id, ap), pinOf(b, bp, "in"), key(b.id, bp));
    }
  } else {
    // Older files: each node is { typeInfo, JSONnodeData: "<json text>" }, edges name the nodes by guid.
    for (const w of head.m_SerializableNodes as unknown[]) {
      const data = isObj(w) && typeof w.JSONnodeData === "string" ? jsonObjects(w.JSONnodeData)[0] : undefined;
      const id = strOf(data?.m_GuidSerialized);
      if (!data || !id) continue;
      const slots: Obj[] = [];
      for (const sl of (data.m_SerializableSlots as unknown[] | undefined) ?? []) {
        const sd = isObj(sl) && typeof sl.JSONnodeData === "string" ? jsonObjects(sl.JSONnodeData)[0] : undefined;
        if (sd) slots.push({ ...sd, m_Type: typeName((sl as Obj).typeInfo) });
      }
      const pos = isObj(data.m_Position) ? data.m_Position : {};
      addNode({ ...data, m_Type: typeName((w as Obj).typeInfo) ?? "Node", m_DrawState: { m_Position: pos } }, id, slots);
    }
    for (const e of (head.m_SerializableEdges as unknown[] | undefined) ?? []) {
      const d = isObj(e) && typeof e.JSONnodeData === "string" ? jsonObjects(e.JSONnodeData)[0] : undefined;
      if (!d || !isObj(d.m_OutputSlot) || !isObj(d.m_InputSlot)) continue;
      const a = index.get(strOf((d.m_OutputSlot.m_Node as Obj | undefined)?.m_GuidSerialized) ?? "");
      const b = index.get(strOf((d.m_InputSlot.m_Node as Obj | undefined)?.m_GuidSerialized) ?? "");
      if (!a || !b) continue;
      const ap = String(num(d.m_OutputSlot.m_SlotId));
      const bp = String(num(d.m_InputSlot.m_SlotId));
      link(pinOf(a, ap, "out"), key(a.id, ap), pinOf(b, bp, "in"), key(b.id, bp));
    }
  }
  if (!nodes.length) return undefined;
  return { path, name: baseName(path), variables: [], graphs: [{ name: "Shader Graph", kind: "event", nodes }] };
}

// ---------------------------------------------------------------- Godot

/** The text of a Godot value inside `Vector2(1, 2)` as numbers. */
const vec = (v: string | undefined): [number, number] => {
  const m = /\(\s*(-?[\d.eE+-]+)\s*,\s*(-?[\d.eE+-]+)/.exec(v ?? "");
  return m ? [Number(m[1]), Number(m[2])] : [0, 0];
};

/** The properties of a Godot node resource worth showing next to its title, as one short text. */
function godotNote(props: Map<string, string>): string | undefined {
  const keep = ["input_name", "constant", "expression", "uniform_name", "function", "operator", "op_type", "texture_type", "varying_name"];
  const parts = keep.filter((k) => props.has(k)).map((k) => `${k} = ${props.get(k)}`);
  return parts.length ? parts.join(", ").slice(0, 200) : undefined;
}

/**
 * Reads a Godot 4 VisualShader text resource.
 *
 * @param text - The `.tres` file's text.
 * @param path - Its path (the document's path and name).
 * @returns One graph per shader function (vertex, fragment, light, ...) that has nodes; the output node is "Output" (id 0). Pins are the ports the connections use. Undefined when the file is not a VisualShader.
 */
export function parseGodotVisualShader(text: string, path = "shader.tres"): BpDoc | undefined {
  if (!/^\[gd_resource[^\]]*type="VisualShader"/m.test(text)) return undefined;
  const subs = new Map<string, { type: string; props: Map<string, string> }>();
  const main = new Map<string, string>();
  let props: Map<string, string> | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const sub = /^\[sub_resource type="([^"]+)" id="([^"]+)"\]$/.exec(line);
    if (sub) {
      props = new Map();
      subs.set(sub[2]!, { type: sub[1]!, props });
    } else if (line.startsWith("[")) props = line.startsWith("[resource") ? main : undefined;
    else if (props) {
      const eq = line.indexOf(" = ");
      if (eq > 0) props.set(line.slice(0, eq), line.slice(eq + 3));
    }
  }
  const functions = new Map<string, Map<string, { node?: string; pos?: string }>>();
  const conns = new Map<string, number[]>();
  for (const [k, v] of main) {
    const m = /^nodes\/([^/]+)\/(?:(\d+)\/(node|position)|connections)$/.exec(k);
    if (!m) continue;
    const fn = m[1]!;
    if (m[2] === undefined) {
      conns.set(fn, [...v.slice(v.indexOf("(") + 1).matchAll(/-?\d+/g)].map((x) => Number(x[0])));
      continue;
    }
    const nodes = functions.get(fn) ?? new Map();
    const cur = nodes.get(m[2]) ?? {};
    if (m[3] === "node") cur.node = /SubResource\("([^"]+)"\)/.exec(v)?.[1];
    else cur.pos = v;
    nodes.set(m[2], cur);
    functions.set(fn, nodes);
  }
  const graphs: BpDoc["graphs"] = [];
  for (const [fn, nodes] of functions) {
    const list: VsNode[] = [];
    const index = new Map<string, VsNode>();
    for (const [id, d] of [...nodes].slice(0, MAX_NODES)) {
      const sub = d.node ? subs.get(d.node) : undefined;
      const [x, y] = vec(d.pos);
      const cls = sub?.type ?? (id === "0" ? "VisualShaderNodeOutput" : "VisualShaderNode");
      const type = cls.replace(/^VisualShaderNode/, "") || "Node";
      const input = sub?.props.get("input_name")?.replace(/"/g, "");
      const title = id === "0" ? "Output" : input ? `${words(type)}: ${input}` : words(type);
      const note = sub ? godotNote(sub.props) : undefined;
      const n: VsNode = { id, title, class: cls, x, y, pins: [], ...(note ? { comment: note } : {}) };
      list.push(n);
      index.set(id, n);
    }
    const c = conns.get(fn) ?? [];
    for (let i = 0; i + 3 < c.length; i += 4) {
      const a = index.get(String(c[i]));
      const b = index.get(String(c[i + 2]));
      if (!a || !b) continue;
      const ap = String(c[i + 1]);
      const bp = String(c[i + 3]);
      link(pinOf(a, ap, "out"), key(a.id, ap), pinOf(b, bp, "in"), key(b.id, bp));
    }
    for (const n of list) for (const p of n.pins) p.label = `${p.dir === "in" ? "in" : "out"} ${p.name}`;
    if (list.length) graphs.push({ name: fn, kind: "function", nodes: list });
  }
  return graphs.length ? { path, name: baseName(path), variables: [], graphs } : undefined;
}

/** An exported Blueprint (`.blueprint`), or undefined for text that is not one or has no graph. */
function parseBlueprintExport(text: string): BpDoc | undefined {
  try {
    const doc = parseBpDoc(text.replace(/^\uFEFF/, ""));
    return doc.graphs.length ? doc : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Reads a graph file by its name.
 *
 * @param path - The file's path (`.shadergraph`, `.tres`, or an exported `.blueprint`).
 * @param text - Its text.
 * @returns The graph model, or undefined (another type, or a file that is not a graph).
 */
export function parseGraphFile(path: string, text: string): BpDoc | undefined {
  if (/\.shadergraph$/i.test(path)) return parseShaderGraph(text, path);
  if (/\.tres$/i.test(path)) return parseGodotVisualShader(text, path);
  if (/\.blueprint$/i.test(path)) return parseBlueprintExport(text);
  return undefined;
}
