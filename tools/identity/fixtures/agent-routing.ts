/** Golden cases for agent/routing.rs (K112). Made-up data only. */
import { AgentSession } from "../../../packages/agent/src/session.js";
import { offersTodo } from "../../../packages/agent/src/tools.js";
import { searchQueryFor, searchQueryOf } from "../../../packages/agent/src/search-query.js";
import { writeGolden } from "../golden.mjs";

/* eslint-disable @typescript-eslint/no-explicit-any */
async function main(): Promise<void> {
  const proto = AgentSession.prototype as any;
  const cases: unknown[] = [];
  const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });
  const names = ["read_file", "write_file", "weather_now", "gmail_search", "unity_build", "calc", "make_music", "zeta", "alpha", "browser_open", "stock_quote", "translate_text", "run_command", "maps_route"];
  const spec = (name: string) => ({ name, description: `${name} does a thing. And more ${"x".repeat(name.length * 9)}`, inputSchema: { type: "object" } });
  const registry = names.map(spec);
  const session = (over: object) => Object.assign(Object.create(proto), {
    tools: new Map(registry.map((s) => [s.name, { spec: s }])), events: [], loadedTools: new Set<string>(), toolRank: new Map(), rankTick: 0, rankSince: 0, hidden: new Set<string>(),
    toolSearch: () => undefined, toolCap: () => undefined, stablePrefix: () => false, toolsUnsupported: false, mode: "ask", messages: [], pruned: () => ({ ids: [] }), masking: () => false, ...over,
  });
  // The session's own specs are inputs: the Rust port takes them from its caller.
  const core = ["read_file", "write_file", "calc", "run_command"];
  for (const [useCore, cap, stable, hidden, text, more] of [
    [false, 24, false, [], "what is the weather", []], [true, 24, false, [], "check my gmail and the weather", []], [true, 6, false, ["calc"], "weather gmail unity music stock translate maps", []],
    [true, 5, true, ["calc"], "weather gmail unity music stock translate maps browser_open", ["zeta", "alpha"]], [true, 7, false, [], "nothing here", ["zeta", "alpha", "gmail_search", "maps_route", "stock_quote"]], [true, 100, false, [], "", names],
    // More loaded tools than the cap: the file and command tools stay (capTools FILE_TOOLS).
    [true, 9, false, [], "weather gmail unity music stock translate maps browser_open zeta alpha", []],
  ] as const) {
    const s = session({ toolSearch: () => (useCore ? core : undefined), toolCap: () => cap, stablePrefix: () => stable, hidden: new Set(hidden), events: [{ type: "tool_call", name: "translate_text" }] });
    for (const n of more) s.loadTool(n);
    s.rankSince = s.rankTick;
    s.loadToolsFor(text);
    const all = s.specs() as Array<{ name: string }>;
    const own = (n: string) => !names.includes(n) && n !== "more_tools";
    const always = all.filter((t) => t.name === "ask_user" || t.name === "request_access");
    const extra = all.filter((t) => own(t.name) && !always.includes(t));
    add("specs", { core: useCore ? core : [], cap, stable, hidden, text, more, always, extra }, [all, s.lastCappedChars ?? 0]);
  }
  for (const [list, open] of [[["read_file"], false], [["read_file"], true], [["document"], false], [["documents"], false], [["browser_open"], false], [["delegate"], false], [["write_files"], false]] as const) add("todo", [list, open], offersTodo(list, open));

  for (const [text, r] of [
    ["שלום", { tools: ["zeta", "nope", "alpha"], note: "NOTE", input: "hello" }], ["hi", { tools: [], small: { modelId: "s" }, hide: ["calc"] }], ["other", { tools: [], input: "x", note: "" }],
  ] as Array<[string, any]>) {
    const events: unknown[] = [];
    const s = session({ messages: [{ role: "user", content: "שלום\n\ncontext" }], routeText: text, route: async () => r, push: (e: unknown) => events.push(e) });
    await s.routeMessage(new AbortController().signal);
    add("route", { text, tools: r.tools, note: r.note ?? "", input: r.input ?? "", small: r.small?.modelId ?? "" }, { content: s.messages[0].content, event: (events[0] as any)?.text ?? null, small: s.smallTurn?.modelId ?? null, loaded: [...s.loadedTools] });
  }

  for (const t of [
    "what is the weather in Haifa tomorrow?", "מה מזג האוויר בחיפה מחר?", "תחפש לי טיסות ללונדון ב-28/11 בשעה 18:30", "see https://example.com/x and tell me: version 3.5 - of e-mail -x y-", "?!", "  ", "what is it", "a b c d e f g h i j k l m n o p q r s t",
    "מסעדות בתל אביב, בהרצליה; let’s go",
  ]) {
    add("query", t, searchQueryOf(t));
    for (const raw of ['"short model query"\nsecond', "one two three four five six seven eight nine ten", "  "]) add("model", [t, raw], Object.values(await searchQueryFor(t, async () => raw)));
  }
  writeGolden("agent-routing", cases);
}
void main();
