import type { BpNode, BpPin } from "./unreal-bp.js";

/** A drawable node with the original Unreal object text for lossless export. */
export interface BpClipboardNode extends BpNode {
  text: string;
}

/** Clipboard objects and the original text between them, in source order. */
export type BpClipboard = Array<BpClipboardNode | string>;

const QUOTED = /"(?:\\.|[^"\\])*"/;

function unquote(value: string | undefined): string | undefined {
  return value?.startsWith('"') ? value.slice(1, -1).replace(/\\(["\\])/g, "$1") : value;
}

function field(text: string, name: string, prefix: string): string | undefined {
  return unquote(new RegExp(`${prefix}${name}=(${QUOTED.source}|[^\\s,()]+)`, "m").exec(text)?.[1]);
}

/** Reads fields in an Unreal tuple, including quoted values and nested tuples. */
function tupleFields(text: string): Map<string, string> {
  const fields = new Map<string, string>();
  let depth = 0;
  let start = 0;
  for (const token of text.matchAll(/"(?:\\.|[^"\\])*"|[(),]/g)) {
    if (token[0] === "(" && ++depth === 1) start = token.index + 1;
    if (depth === 1 && (token[0] === "," || token[0] === ")")) {
      const entry = text.slice(start, token.index);
      const equals = entry.indexOf("=");
      if (equals > 0) fields.set(entry.slice(0, equals).trim(), entry.slice(equals + 1).trim());
      start = token.index + 1;
    }
    if (token[0] === ")" && --depth === 0) break;
  }
  return fields;
}

function titleFor(className: string, body: string): string {
  const prop = (name: string) => field(body, name, "^");
  switch (className) {
    case "K2Node_Select": return "Select";
    case "K2Node_SwitchEnum": {
      const enumName = prop("Enum")?.match(/\.(\w+)'?$/)?.[1];
      return enumName ? `Switch on ${enumName}` : "Switch on Enum";
    }
    case "K2Node_SwitchString": return "Switch on String";
    case "K2Node_MacroInstance": {
      const reference = /^MacroGraphReference=(.*)$/m.exec(body)?.[1] ?? "";
      const macro = unquote(tupleFields(reference).get("MacroGraph"));
      const name = macro?.match(/[:.](\w+)'?$/)?.[1];
      return name?.replace(/([a-z])([A-Z])/g, "$1 $2") ?? "Macro";
    }
    case "K2Node_Timeline": return prop("TimelineName") ?? "Timeline";
    case "K2Node_CustomEvent": return prop("CustomFunctionName") ?? "Custom Event";
    default: return className;
  }
}

/** Reads Unreal Blueprint clipboard text into drawable nodes and preserves every source character.
 * @param text - Clipboard text exported by Unreal.
 */
export function parseBpClipboard(text: string): BpClipboard {
  const parts: BpClipboard = [];
  const pinsByNode = new Map<string, Map<string, string>>();
  const links: Array<{ pin: BpPin; targets: string }> = [];
  let cursor = 0;
  let depth = 0;
  let start = 0;
  let id: string | undefined;
  let className: string | undefined;
  let body: string[] = [];
  for (const match of text.matchAll(/^[^\r\n]+/gm)) {
    const line = match[0].trim();
    if (/^Begin Object(?:\s|$)/.test(line)) {
      if (depth++ === 0) {
        start = match.index;
        id = field(line, "Name", "\\s");
        className = field(line, "Class", "\\s")?.split(/[./]/).pop();
        body = [];
      }
    } else if (line === "End Object" && depth > 0) {
      if (--depth !== 0 || !id || !className) continue;
      const end = match.index + match[0].length;
      const properties = body.join("\n");
      const pinNames = new Map<string, string>();
      const pins: BpPin[] = [];
      for (const row of body) {
        if (!row.startsWith("CustomProperties Pin (")) continue;
        const fields = tupleFields(row);
        const get = (name: string) => unquote(fields.get(name));
        const pinId = get("PinId");
        const name = get("PinName");
        if (!pinId || !name) continue;
        const category = get("PinType.PinCategory") ?? "wildcard";
        const subtype = get("PinType.PinSubCategoryObject")?.match(/\.(\w+)'?$/)?.[1];
        const type = `${category}${subtype ? `:${subtype}` : ""}${get("PinType.ContainerType") === "Array" ? "[]" : ""}`;
        const pin: BpPin = { name, dir: get("Direction") === "EGPD_Output" ? "out" : "in", type };
        const value = get("DefaultValue");
        if (value !== undefined) pin.default = value;
        const targets = get("LinkedTo")?.slice(1, -1);
        if (targets) links.push({ pin, targets });
        pinNames.set(pinId, name);
        pins.push(pin);
      }
      pinsByNode.set(id, pinNames);
      if (cursor < start) parts.push(text.slice(cursor, start));
      parts.push({
        id, class: className, title: titleFor(className, properties), pins,
        x: Number(field(properties, "NodePosX", "^")) || 0,
        y: Number(field(properties, "NodePosY", "^")) || 0,
        text: text.slice(start, end),
      });
      cursor = end;
    } else if (depth === 1) {
      body.push(line);
    }
  }
  if (cursor < text.length) parts.push(text.slice(cursor));

  for (const { pin, targets } of links) {
    for (const target of targets.split(",")) {
      const [nodeId, pinId] = target.trim().split(/\s+/);
      if (!nodeId || !pinId) continue;
      const name = pinsByNode.get(nodeId)?.get(pinId);
      if (name) (pin.links ??= []).push(`${nodeId}:${name}`);
    }
  }
  return parts;
}

/** Writes the original Unreal object records, including unfamiliar properties and classes.
 * @param clipboard - The ordered parts returned by {@link parseBpClipboard}.
 */
export function serializeBpClipboard(clipboard: BpClipboard): string {
  return clipboard.map((part) => typeof part === "string" ? part : part.text).join("");
}
