/**
 * Godot text scenes and resources (.tscn / .tres, format 3) as a tree of sections, read and written back
 * byte for byte (research GE-15, c-30 §2). `tscn.ts` reads nodes and moves transforms with regexes; this module is the
 * full writer: `[ext_resource]`, `[sub_resource]`, `[node]`, `[connection]`, `load_steps`, base-36 `uid://` ids and
 * the `.uid` sidecars Godot 4.4+ keeps next to scripts and shaders.
 *
 * Values stay as Godot's own text (`Vector3(0, 1, 0)`, `ExtResource("1_ab12c")`, multi-line strings and arrays);
 * {@link quote} and {@link unquote} turn strings to and from that text.
 */

/** One `key=value` of a section header, the value as written (`"Node3D"`, `11`, `ExtResource("1_x")`). */
export interface TscnAttr {
  key: string;
  value: string;
}

/** One `key = value` property line (the value may span lines), or a line that is not one (a `;` comment). */
export interface TscnProp {
  key: string;
  value: string;
  /** The text between key and value: " = " as Godot writes it. */
  eq?: string;
  /** A line kept as it was (comment, or something not understood). */
  raw?: string;
}

/** One `[tag …]` section with its properties. */
export interface TscnSection {
  tag: string;
  attrs: TscnAttr[];
  props: TscnProp[];
  /** Blank lines and comments after the properties, up to the next section ("\n" between Godot's sections). */
  tail: string;
}

/** A whole .tscn / .tres file. */
export interface TscnDoc {
  /** Text before the first section (normally empty). */
  head: string;
  sections: TscnSection[];
  /** The file had Windows line ends ("\r\n"). */
  crlf?: boolean;
  /** The file had no line end after its last line. */
  noEol?: boolean;
}

/** Godot's own value scanner: brackets and strings balanced, so `[a, "]"]` and multi-line strings stay whole. */
function scanValue(text: string, from: number, stop: (ch: string) => boolean): number {
  let depth = 0;
  let i = from;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '"') {
      i++;
      while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
      i++;
      continue;
    }
    if (depth === 0 && stop(ch)) return i;
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    i++;
  }
  return i;
}

function parseHeader(text: string, start: number): { section: TscnSection; end: number } {
  let i = start + 1;
  const tagEnd = scanValue(text, i, (c) => c === " " || c === "]");
  const tag = text.slice(i, tagEnd);
  i = tagEnd;
  const attrs: TscnAttr[] = [];
  while (i < text.length && text[i] !== "]") {
    if (text[i] === " " || text[i] === "\t") { i++; continue; }
    const eq = text.indexOf("=", i);
    if (eq < 0) throw new Error(`Bad section header at ${start}.`);
    const key = text.slice(i, eq);
    const end = scanValue(text, eq + 1, (c) => c === " " || c === "]");
    attrs.push({ key, value: text.slice(eq + 1, end) });
    i = end;
  }
  if (text[i] !== "]") throw new Error(`Unclosed section header at ${start}.`);
  i++;
  if (text[i] === "\n") i++;
  return { section: { tag, attrs, props: [], tail: "" }, end: i };
}

const lineEnd = (text: string, i: number) => {
  const n = text.indexOf("\n", i);
  return n < 0 ? text.length : n + 1;
};

/**
 * Reads a .tscn or .tres file into sections.
 *
 * @param text - The file as Godot wrote it.
 * @returns The document; {@link printTscn} gives the same text back.
 */
export function parseTscn(source: string): TscnDoc {
  // Windows line ends are read as "\n" and put back by printTscn; so is a missing last line end.
  const crlf = source.includes("\r\n");
  let text = crlf ? source.replace(/\r\n/g, "\n") : source;
  const noEol = text.length > 0 && !text.endsWith("\n");
  if (noEol) text += "\n";
  let i = 0;
  let head = "";
  while (i < text.length && text[i] !== "[") {
    const e = lineEnd(text, i);
    head += text.slice(i, e);
    i = e;
  }
  const sections: TscnSection[] = [];
  while (i < text.length) {
    const { section, end } = parseHeader(text, i);
    i = end;
    let tail = "";
    while (i < text.length && text[i] !== "[") {
      const e = lineEnd(text, i);
      const line = text.slice(i, e);
      const eq = line.indexOf("=");
      if (!line.trim() || line.trimStart().startsWith(";") || eq < 0) {
        tail += line;
        i = e;
        continue;
      }
      // Lines before this property (blank/comments) stay with it, in order.
      if (tail) { section.props.push({ key: "", value: "", raw: tail }); tail = ""; }
      const key = line.slice(0, eq).trimEnd();
      let v = i + eq + 1;
      while (text[v] === " " || text[v] === "\t") v++;
      const end = scanValue(text, v, (c) => c === "\n");
      section.props.push({ key, value: text.slice(v, end), eq: text.slice(i + key.length, v) });
      i = Math.min(end + 1, text.length);
    }
    section.tail = tail;
    sections.push(section);
  }
  return { head, sections, ...(crlf ? { crlf } : {}), ...(noEol ? { noEol } : {}) };
}

/** The file text: what {@link parseTscn} read, with any changes. Godot's own files come back byte for byte. */
export function printTscn(doc: TscnDoc): string {
  let out = doc.head;
  for (const s of doc.sections) {
    out += `[${s.tag}${s.attrs.map((a) => ` ${a.key}=${a.value}`).join("")}]\n`;
    for (const p of s.props) out += p.raw ?? `${p.key}${p.eq ?? " = "}${p.value}\n`;
    out += s.tail;
  }
  if (doc.noEol) out = out.replace(/\n$/, "");
  return doc.crlf ? out.replace(/\n/g, "\r\n") : out;
}

/** A Godot string literal for `value`. */
export function quote(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** The text of a Godot string literal (`"a\"b"` → `a"b`); other values come back unchanged. */
export function unquote(value: string): string {
  const m = /^[&^]?"([\s\S]*)"$/.exec(value);
  if (!m) return value;
  return m[1]!.replace(/\\(.)/g, (_, c: string) => (c === "n" ? "\n" : c === "t" ? "\t" : c));
}

/** A header attribute's value as written, or undefined. */
export function getAttr(s: TscnSection, key: string): string | undefined {
  return s.attrs.find((a) => a.key === key)?.value;
}

/** Sets a header attribute (value as Godot text), appended if new. */
export function setAttr(s: TscnSection, key: string, value: string): void {
  const a = s.attrs.find((x) => x.key === key);
  if (a) a.value = value;
  else s.attrs.push({ key, value });
}

/** A property's value as written, or undefined. */
export function getProp(s: TscnSection, key: string): string | undefined {
  return s.props.find((p) => p.raw === undefined && p.key === key)?.value;
}

/** Sets a property (value as Godot text), appended if new; `undefined` removes it. */
export function setProp(s: TscnSection, key: string, value: string | undefined): void {
  const i = s.props.findIndex((p) => p.raw === undefined && p.key === key);
  if (value === undefined) { if (i >= 0) s.props.splice(i, 1); return; }
  if (i >= 0) s.props[i]!.value = value;
  else s.props.push({ key, value });
}

/** A node section's path from the root, as Godot writes `parent=` ("." for the root). */
export function nodePath(s: TscnSection): string {
  const parent = getAttr(s, "parent");
  const name = unquote(getAttr(s, "name") ?? "");
  if (parent === undefined) return ".";
  const p = unquote(parent);
  return p === "." ? name : `${p}/${name}`;
}

/** The node at `path` ("." is the root), or undefined. */
export function findNode(doc: TscnDoc, path: string): TscnSection | undefined {
  return doc.sections.find((s) => s.tag === "node" && nodePath(s) === path);
}

const ID_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";
const randomId = (rand: () => number) => Array.from({ length: 5 }, () => ID_CHARS[Math.floor(rand() * 36)]).join("");

/** Places a new section after the last one of `after` tags, else before the first of `before` tags, else at the end. */
function insertSection(doc: TscnDoc, s: TscnSection, after: string[], before: string[]): void {
  let at = -1;
  doc.sections.forEach((x, i) => { if (after.includes(x.tag)) at = i + 1; });
  if (at < 0) at = doc.sections.findIndex((x) => before.includes(x.tag));
  if (at < 0) at = doc.sections.length;
  // Godot keeps one blank line between sections (none between ext_resources) and none after the last one: the new
  // section takes over the gap that followed the one before it.
  const prev = doc.sections[at - 1];
  if (prev) {
    s.tail = prev.tail;
    prev.tail = prev.tag === "ext_resource" && s.tag === "ext_resource" ? "" : "\n";
  } else s.tail = "\n";
  doc.sections.splice(at, 0, s);
}

/**
 * `load_steps` in the `[gd_scene]` / `[gd_resource]` header: resources + 1, as Godot counts. Godot 4.4+ no longer
 * writes it, so a file without it stays without it; with one resource-less step it is dropped, as Godot does.
 */
export function updateLoadSteps(doc: TscnDoc): void {
  const top = doc.sections[0];
  if (!top || getAttr(top, "load_steps") === undefined) return;
  const n = doc.sections.filter((s) => s.tag === "ext_resource" || s.tag === "sub_resource").length + 1;
  if (n > 1) setAttr(top, "load_steps", String(n));
  else top.attrs = top.attrs.filter((a) => a.key !== "load_steps");
}

/**
 * Adds an `[ext_resource]` (or returns the id of the one with the same path).
 *
 * @param doc - The scene.
 * @param res - Its type (`PackedScene`, `Script`, `Texture2D`…), `res://` path and `uid://` if known.
 * @param rand - Random numbers for the id (tests pass a fixed one).
 * @returns The id to use in `ExtResource("…")`.
 */
export function addExtResource(doc: TscnDoc, res: { type: string; path: string; uid?: string }, rand: () => number = Math.random): string {
  const ext = doc.sections.filter((s) => s.tag === "ext_resource");
  const same = ext.find((s) => unquote(getAttr(s, "path") ?? "") === res.path);
  if (same) return unquote(getAttr(same, "id") ?? "");
  const id = `${ext.length + 1}_${randomId(rand)}`;
  const attrs: TscnAttr[] = [{ key: "type", value: quote(res.type) }];
  if (res.uid) attrs.push({ key: "uid", value: quote(res.uid) });
  attrs.push({ key: "path", value: quote(res.path) }, { key: "id", value: quote(id) });
  insertSection(doc, { tag: "ext_resource", attrs, props: [], tail: "" }, ["gd_scene", "gd_resource", "ext_resource"], []);
  updateLoadSteps(doc);
  return id;
}

/**
 * Adds a `[sub_resource]` before the nodes (after the other resources).
 *
 * @param props - Its properties as Godot text (`{ size: "Vector3(2, 1, 2)" }`).
 * @returns The id to use in `SubResource("…")` (`BoxMesh_ab12c`, as Godot names them).
 */
export function addSubResource(doc: TscnDoc, type: string, props: Record<string, string> = {}, rand: () => number = Math.random): string {
  const id = `${type}_${randomId(rand)}`;
  const s: TscnSection = {
    tag: "sub_resource",
    attrs: [{ key: "type", value: quote(type) }, { key: "id", value: quote(id) }],
    props: Object.entries(props).map(([key, value]) => ({ key, value })),
    tail: "",
  };
  insertSection(doc, s, ["gd_scene", "gd_resource", "ext_resource", "sub_resource"], []);
  updateLoadSteps(doc);
  return id;
}

/**
 * Adds a node under `parent` (before the `[connection]`s).
 *
 * @param node - Its name, type (or `instance`, an ExtResource id) and properties as Godot text.
 * @returns The new section.
 */
export function addNode(doc: TscnDoc, node: { name: string; parent: string; type?: string; instance?: string; props?: Record<string, string> }): TscnSection {
  if (!findNode(doc, node.parent)) throw new Error(`No node "${node.parent}" in the scene.`);
  const path = node.parent === "." ? node.name : `${node.parent}/${node.name}`;
  if (findNode(doc, path)) throw new Error(`The scene already has a node "${path}".`);
  const attrs: TscnAttr[] = [{ key: "name", value: quote(node.name) }];
  if (node.type) attrs.push({ key: "type", value: quote(node.type) });
  attrs.push({ key: "parent", value: quote(node.parent) });
  if (node.instance) attrs.push({ key: "instance", value: `ExtResource(${quote(node.instance)})` });
  const s: TscnSection = { tag: "node", attrs, props: Object.entries(node.props ?? {}).map(([key, value]) => ({ key, value })), tail: "" };
  insertSection(doc, s, ["gd_scene", "ext_resource", "sub_resource", "node"], ["connection", "editable"]);
  return s;
}

/** Removes a node, the nodes below it and the connections to or from them. Returns how many nodes went. */
export function removeNode(doc: TscnDoc, path: string): number {
  if (path === ".") throw new Error("The root node cannot be removed.");
  const under = (p: string) => p === path || p.startsWith(`${path}/`);
  const lastTail = doc.sections[doc.sections.length - 1]?.tail ?? "";
  const gone = doc.sections.filter((s) => s.tag === "node" && under(nodePath(s))).length;
  const keep = doc.sections.filter((s) => {
    if (s.tag === "node") return !under(nodePath(s));
    if (s.tag === "connection") return !under(unquote(getAttr(s, "from") ?? "")) && !under(unquote(getAttr(s, "to") ?? ""));
    if (s.tag === "editable") return !under(unquote(getAttr(s, "path") ?? ""));
    return true;
  });
  const last = keep[keep.length - 1];
  if (last && last !== doc.sections[doc.sections.length - 1]) last.tail = lastTail;
  doc.sections = keep;
  return gone;
}

const UID_BASE = 36n;

/**
 * Godot's `ResourceUID::id_to_text`: a 63-bit id as `uid://` + base 36 (`a`-`z` are 0-25, `0`-`9` are 26-35).
 */
export function idToUid(id: bigint): string {
  if (id < 0n) return "uid://<invalid>";
  let s = "";
  let n = id;
  do {
    const c = Number(n % UID_BASE);
    s = ID_CHARS[c] + s;
    n /= UID_BASE;
  } while (n > 0n);
  return `uid://${s}`;
}

/** Godot's `ResourceUID::text_to_id` (64-bit wrap, then 63 bits): the id of a `uid://…` text, or -1 when not one. */
export function uidToId(uid: string): bigint {
  const m = /^uid:\/\/([a-z0-9]+)$/.exec(uid.trim());
  if (!m) return -1n;
  let n = 0n;
  for (const ch of m[1]!) n = (n * UID_BASE + BigInt(ID_CHARS.indexOf(ch))) & 0xffffffffffffffffn;
  return n & 0x7fffffffffffffffn;
}

/** A new random `uid://` (63-bit, as Godot makes them). */
export function newUid(rand: () => number = Math.random): string {
  let n = 0n;
  for (let i = 0; i < 4; i++) n = (n << 16n) | BigInt(Math.floor(rand() * 65536));
  return idToUid(n & 0x7fffffffffffffffn);
}

/** The `.uid` sidecar's path for a file (`res://player.gd` → `res://player.gd.uid`). */
export const uidSidecarPath = (file: string) => `${file}.uid`;

/** A `.uid` sidecar's text, as Godot 4.4+ writes it. */
export const uidSidecar = (uid: string) => `${uid}\n`;

/** The `uid://` in a `.uid` sidecar, or undefined. */
export function readUidSidecar(text: string): string | undefined {
  const t = text.trim();
  return uidToId(t) >= 0n ? t : undefined;
}
