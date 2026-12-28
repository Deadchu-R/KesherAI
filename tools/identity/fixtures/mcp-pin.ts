/**
 * Golden fixtures of MCP tool-list pinning, for tests/mcp_pin.rs (CX1.2). Everything is made up. Invisible characters
 * are written as `⟂hex;` (the test turns them back), so the fixture file hides nothing.
 */
import { checkPin, cleanSchema, hasTagChars, makePin, stripInvisible, stripTagChars, toolsSha256 } from "../../../packages/core/src/mcp-pin.js";
import { writeGolden } from "../golden.mjs";

const HIDDEN = /(?![\t\n\r])[\p{Cc}\p{Cf}\p{Cs}\u{E0000}-\u{E007F}]|[\u{FE00}-\u{FE0F}]|[\u{E0100}-\u{E01EF}]/gu;
const show = (s: string) => s.replace(HIDDEN, (c) => `⟂${c.codePointAt(0)!.toString(16)};`);
const cases: unknown[] = [];
const add = (fn: string, i: string, o: unknown) => cases.push(JSON.parse(JSON.stringify({ fn, i, o }), (_k, v) => (typeof v === "string" ? show(v) : v)));

// Every code point at the edges of the invisible ranges, and their neighbours.
const edges = [0x0, 0x8, 0x9, 0xa, 0xb, 0xd, 0x1f, 0x20, 0x7e, 0x7f, 0x85, 0x9f, 0xa0, 0xac, 0xad, 0xae, 0x180d, 0x180e, 0x180f, 0x200a, 0x200b, 0x200f, 0x2010, 0x2029, 0x202a, 0x202e, 0x202f, 0x205f, 0x2060, 0x2064, 0x2065, 0x2066, 0x2069, 0x206a, 0xfdff, 0xfe00, 0xfe0f, 0xfe10, 0xfefe, 0xfeff, 0xff00, 0xdffff, 0xe0000, 0xe0041, 0xe007f, 0xe0080, 0xe00ff, 0xe0100, 0xe01ef, 0xe01f0, 0x1f642];
for (const cp of edges) {
  const s = `a${String.fromCodePoint(cp)}b`;
  add("strip", s, [stripInvisible(s), stripTagChars(s), hasTagChars(s)]);
}
for (const s of ["", "שלום\tworld\nline 🙂", "\u{1F468}\u200D\u{1F469}"]) add("strip", s, [stripInvisible(s), stripTagChars(s), hasTagChars(s)]);

// Lists and schemas as JSON text: key order, array-index keys, repeated keys, number forms, depth.
let seed = 7;
const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
const one = <T>(a: readonly T[]): T => a[rand(a.length)]!;
const KEYS = ["type", "description", "title", "properties", "a", "B", "_x", "é", "שם", "\uFFFF", "\u{10000}", "10", "2", "0", "01", "-1", "4294967294", "4294967295", "__proto__", "constructor", "d\u200Be"];
const STRINGS = ['"x"', '""', '"Reads.\\udb40\\udc41"', '"a\\u200bb"', '"\\u0007\\n\\t\\"\\\\/"', '"שלום 🙂"', '"\u2028"'];
const NUMBERS = ["0", "-0", "1.0", "1e3", "1E+2", "0.1000", "1e21", "1e-7", "123456789012345678901", "1e400", "-2.5"];
const value = (depth: number): string => {
  const k = rand(depth > 3 ? 4 : 7);
  if (k === 0) return one(STRINGS);
  if (k === 1) return one(NUMBERS);
  if (k === 2) return one(["true", "false", "null"]);
  if (k === 3) return one(STRINGS);
  if (k === 4) return `[${Array.from({ length: rand(3) }, () => value(depth + 1)).join(",")}]`;
  return `{${Array.from({ length: rand(6) }, () => `${JSON.stringify(one(KEYS))}:${value(depth + 1)}`).join(",")}}`;
};
const tool = (): string => {
  const m = [`"name":${JSON.stringify(one(["read", "write", "Write", "a", "א", "\uFFFF", "\u{10000}", "10", "2", ""]))}`];
  if (rand(3)) m.push(`"description":${rand(8) ? one(STRINGS) : "null"}`);
  if (rand(2)) m.push(`"inputSchema":${rand(8) ? value(0) : one(["null", "1e400"])}`);
  if (rand(3) === 0) m.push(`"annotations":${one(['{"title":"T\\u200b"}', '{"title":null}', "{}", "null", '"text"', '{"readOnlyHint":true}'])}`);
  if (rand(3) === 0) m.push(`"_meta":${one(['{"ui":{"visibility":["model","app"]}}', '{"ui":{}}', "{}", "null", '{"ui":{"visibility":null,"resourceUri":"ui://x"}}'])}`);
  if (rand(5) === 0) m.push(`"extra":${value(1)}`, `"description":"again"`);
  return `{${m.join(",")}}`;
};
const lists = ["[]", ...Array.from({ length: 150 }, () => `[${Array.from({ length: 1 + rand(3) }, tool).join(",")}]`)];
const deep = (n: number, open: string, close: string) => open.repeat(n) + '{"b":1,"a":2,"title":"t\u200b"}' + close.repeat(n);
for (const n of [28, 29, 30, 31, 32, 33, 34, 59, 60, 61, 62, 63, 64, 70]) {
  lists.push(`[{"name":"deep","inputSchema":${deep(n, '{"z":0,"description":', "}")}}]`, `[{"name":"deep","inputSchema":${deep(n, "[", "]")}}]`);
}
for (const list of lists) {
  const tools = JSON.parse(list);
  add("sha", list, toolsSha256(tools));
  add("clean", list, JSON.stringify(cleanSchema(tools)));
}

// Pins: the same list, another order, a changed text, added and removed names, repeated names.
const t = (name: string, description = "d") => ({ name, description });
const pairs: [object[], object[]][] = [
  [[t("read"), t("write")], [t("write"), t("read")]],
  [[t("read"), t("write")], [t("read"), t("write", "d\u200B")]],
  [[t("read"), t("write")], [t("read"), t("exec"), t("run")]],
  [[t("a"), t("a")], [t("a"), t("b"), t("b")]],
  [[], [t("a")]],
  [[t("a")], []],
  [Array.from({ length: 502 }, (_, i) => t(`n${i}`)), Array.from({ length: 501 }, (_, i) => t(`n${i}`))],
];
for (const [before, after] of pairs) {
  const [a, b] = [JSON.stringify(before), JSON.stringify(after)];
  const pin = makePin(before as never, 1727000000000);
  add("pin", a, pin);
  add("check", JSON.stringify([a, b]), checkPin(pin, after as never));
  add("new", b, checkPin(undefined, after as never));
}
writeGolden("mcp-pin", cases);
