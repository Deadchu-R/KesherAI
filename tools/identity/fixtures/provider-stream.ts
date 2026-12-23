/** Golden fixtures of the providers' stream readers for tests/provider_stream.rs (K153). Made up. */
import { readSSE } from "../../../packages/providers/src/sse.js";
import { ThinkSplitter } from "../../../packages/providers/src/think-split.js";
import { textToolCalls } from "../../../packages/providers/src/text-tool-calls.js";
import { parseToolArguments } from "../../../packages/providers/src/tool-args.js";
import { sortKeysDeep, stableTools } from "../../../packages/providers/src/stable-tools.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const streams = ['data: {"a":1}\n\ndata:[DONE]\n\n', "﻿: ping\r\nevent: x\r\ndata: שלום 😀\r\ndata:  two\r\nid: 3\r\n\r\n\r\ndata: last\n", "data: cut with no end", "data\n\ndata:\n\n"];
for (const text of streams) for (const size of [1, 3, 7, 1000]) {
  const bytes = new TextEncoder().encode(text);
  const chunks: Uint8Array[] = [];
  for (let i = 0; i < bytes.length; i += size) chunks.push(bytes.slice(i, i + size));
  const out: string[] = [];
  for await (const data of readSSE((async function* () { yield* chunks; })() as never)) out.push(data);
  add("sse", { text, size }, out);
}
for (const text of ["a<think>b</think>c", "<think>ש<thin</think> x </think>", "<<think>>y</thin", "no tags <th"]) for (const size of [1, 4, 100]) for (const inside of [false, true]) {
  const s = new ThinkSplitter(inside);
  const out: unknown[] = [];
  const chars = [...text];
  for (let i = 0; i < chars.length; i += size) {
    const r = s.push(chars.slice(i, i + size).join(""));
    out.push([r.text, r.reasoning]);
  }
  const f = s.flush();
  out.push([f.text, f.reasoning]);
  add("think", { text, size, inside }, out);
}
for (const text of [
  "plain <function= x",
  "Sure.\n<tool_call>\n<function=read_file>\n<parameter=path>\nsrc/a.ts\n</parameter>\n<parameter=limit>40</parameter>\n</function>\n</tool_call>",
  "<function=a.b-c><parameter=x>{\"b\":1,\"2\":1.50}</parameter><parameter=x>[1, 2]</parameter><parameter=y>{bad}</parameter><parameter=z> true </parameter><parameter=w>-007</parameter><parameter=open>no end</function> tail",
  "<function=one><parameter=p>v</parameter>\n\n\n\nnever closed",
  "a\n\n\n\n<tool_call> {\"name\":\"n\",\"arguments\":{\"k\":\"}\"}} </tool_call>\n\n\n\nb",
  '<tool_call>{"name":"n","arguments":"{\\"q\\":1}"}</tool_call><tool_call>{"name":"m","parameters":[1]}</tool_call><tool_call>{"name":"o","arguments":5}</tool_call>',
  '<tool_call>{"arguments":{}}</tool_call>', "<tool_call>{not json}</tool_call>", "<tool_call>words</tool_call>", "<function=> <function=ok></function><function=two></function>",
]) {
  const r = textToolCalls(text);
  add("textCalls", { text }, [r.calls.map((c) => [c.name, c.arguments]), r.text]);
}
for (const raw of ["", "  ", '{"b":1,"a":{"10":1,"9":2},"b":2.0}', "[1]", "5", "null", '"s"', "{bad"]) add("args", { raw }, parseToolArguments(raw));
const schema = { type: "object", properties: { b: { enum: ["z", "a"] }, a: { type: "string" }, "10": 1, "2": 2, "שם": 1, "😀": 1, "￿": 1 }, required: ["b", "a"] };
add("sortKeys", { value: schema }, sortKeysDeep(schema));
const names = ["b", "a", "B", "a_1", "😀", "￿"];
add("toolOrder", { names }, stableTools(names.map((name) => ({ name, inputSchema: {} }))).map((t) => t.name));
writeGolden("provider-stream", cases);
