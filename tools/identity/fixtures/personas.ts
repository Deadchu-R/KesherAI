/** Golden cases for personas.rs (SD2.4): personas.ts and persona-import.ts. Made-up data only. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { characterCard, findPersonas, fromLmStudioPreset, fromOllamaLayers, personasFromFile } from "../../../packages/core/src/persona-import.js";
import { cleanParams, cleanSources, PERSONA_TEMPLATES, personaPrompt, Personas } from "../../../packages/core/src/personas.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

add("templates", null, PERSONA_TEMPLATES);
const params = [null, 5, "x", [], {}, { temperature: 0, topP: 1, stop: ["a"] }, { temperature: 2.01, topP: -1 }, { temperature: "1", topP: 0.5, stop: ["", "x".repeat(40), "y".repeat(41), 5, "b", "c", "d", "e"] }, { stop: "a" }];
for (const p of params) add("params", p, cleanParams(p));
const link = (url: unknown, title?: unknown) => ({ url, title });
const links = ["https://Example.com/a b/{x}^|`\"<>?q='{}^`|#f g'`<>{}", "HTTP://example.com:80/./a/../b/%2e%2E/c/.", " https://example.com ", "https://example.com?x#", "https://example.com/שלום?ש=א#ג", "https://example.com/a?", "https://ex\tample.com:443/\n", "https://example.com:8080/x\\y", "https://127.1/", "https://[::1]:9/p", "ftp://example.com/", "javascript:alert(1)", "not a url", "https://", "https://example.com:99999/", ""];
for (const l of links) add("sources", [link(l)], cleanSources([link(l)]));
for (const input of [null, "x", [null, 4, link(5), link("https://example.com/", "  T  "), link("https://EXAMPLE.com", "again"), link("https://example.com/2", "  "), link("https://example.com/3", "x".repeat(200)), link(`https://example.com/${"a".repeat(600)}`, 7)], Array.from({ length: 12 }, (_, i) => link(`https://example.com/${i}`))]) add("sources", input, cleanSources(input));
for (const p of [{ name: "N", instructions: "I" }, { name: "N", instructions: "I", knowledge: "kb" }, { name: "N", instructions: "I", knowledge: "" }]) add("prompt", p, personaPrompt(p as never));

const dir = mkdtempSync(join(tmpdir(), "personas-"));
const file = join(dir, "personas.json");
const start = JSON.stringify([{ id: "a", name: "beta", instructions: "i", extra: 1 }, null, { id: "", name: "no id" }, { id: "b", name: "Alpha", instructions: "i" }, { id: "c", name: "אבג" }, { id: "d", name: "alpha" }, { id: "e", name: "2nd" }, { id: "f", name: "מלך" }, { id: "g", name: "מלכה" }, 7]);
writeFileSync(file, start);
add("start", null, start);
const store = new Personas(file);
const ids: string[] = [];
/** Random ids become "new-id-1", "new-id-2"... in the order they are made. */
const fixed = (p: unknown) => JSON.parse(JSON.stringify(p).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, (u) => `new-id-${(ids.includes(u) ? ids.indexOf(u) : ids.push(u) - 1) + 1}`).replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "2026-01-01T00:00:00.000Z")) as unknown;
const step = async (op: string, input: unknown) => {
  let out: unknown;
  try {
    if (op === "list") out = await store.list();
    else if (op === "get") out = (await store.list(), store.get(input as string)) ?? null;
    else if (op === "save") out = await store.save(input as never);
    else out = (await store.remove(input as string), null);
  } catch (e) {
    out = { error: (e as Error).message };
  }
  add("store", { op, input }, { out: fixed(out), file: fixed(readFileSync(file, "utf8")) });
};
await step("list", null);
for (const id of ["a", "zz", ""]) await step("get", id);
await step("save", { name: "  New one  ", instructions: " do ", icon: " 🧑‍🏫 ", modelId: " m ", knowledge: "  ", params: { temperature: 1 }, starters: ["  s ", "", 4, "t".repeat(400), "3", "4", "5", "6", "7"], sources: [link("https://example.com/")], agentWhen: " w ", agentWrite: true, other: 1 });
await step("save", { id: "a", name: "Beta 2", instructions: "j", agentWrite: true });
await step("save", { id: "gone", name: "x".repeat(80), instructions: "y".repeat(30), agentWhen: "z".repeat(600), agentWrite: "yes" });
await step("save", { name: "  ", instructions: "i" });
await step("save", { name: "n", instructions: "" });
await step("remove", "b");
await step("remove", "nothing");
await step("list", null);
writeFileSync(file, "not json");
await step("save", { name: "Fresh", instructions: "i" });

const field = (key: string, value: unknown) => ({ key: `llm.prediction.${key}`, value });
const preset = (fields: unknown[], name: unknown = "P") => ({ name, operation: { fields } });
const presets = [preset([field("systemPrompt", "  be brief "), field("temperature", 0.4), field("topPSampling", { checked: true, value: 0.9 }), field("stopStrings", ["END"])]), preset([field("systemPrompt", "a"), field("systemPrompt", "b"), field("topPSampling", 0.2), field("temperature", { value: 1 }), null, { key: 5 }], "x".repeat(80)), preset([field("systemPrompt", "  ")]), preset([field("systemPrompt", "s")], 5), {}, preset([]), { name: "P", operation: { fields: 5 } }, null];
for (const p of presets) add("preset", p, fromLmStudioPreset(p));
const layers = [{ system: " s ", params: '{"temperature":0.1,"top_p":0.5,"stop":["x"]}', messages: JSON.stringify([{ role: "user", content: " hi " }, { role: "assistant", content: "no" }, { role: "user", content: "  " }, 5, ...Array.from({ length: 8 }, (_, i) => ({ role: "user", content: `${i}${"m".repeat(400)}` }))]) }, { system: "s", params: "{bad", messages: "{}" }, { system: "s", messages: '[{"role":"user","content":"a"},null]' }, { system: "  " }, {}, { system: "s", params: "null" }];
for (const l of layers) add("ollama", l, fromOllamaLayers("m:latest", l));

const card = { spec: "chara_card_v2", data: { name: " Ada ", description: "{{char}} helps {{USER}} <bot>", personality: "kind", scenario: "lab", mes_example: "<User>: hi", first_mes: "Hello", system_prompt: "sys", post_history_instructions: "after" } };
const v1 = { char_name: "Bo", char_persona: "quiet", char_greeting: "hey", world_scenario: "w", example_dialogue: "e" };
const cards = [card, v1, { name: "$& $$ $` $'", personality: "p {{char}}" }, { name: "n", description: "d" }, { spec: "chara_card_v3", name: "top", description: "d" }, { spec: "other", name: "o", system_prompt: "s" }, { name: "n", first_mes: "only greeting" }, { description: "no name", first_mes: "x" }, { spec: "chara_card_v2", data: null, name: "d", description: "d" }, { name: "x".repeat(80), personality: "y".repeat(30000) }];
for (const c of cards) add("card", c, characterCard(c as never));
const lobe = { meta: { title: " T ", avatar: "🤖" }, config: { systemRole: " role ", params: { temperature: 1, top_p: 0.5, stop: ["no"] } } };
const owui = { name: "W", params: { system: "sys", temperature: 3, top_p: 0.1, stop: ["s"] }, meta: { suggestion_prompts: [{ content: " a " }, "b", 5, {}, "c", "d", "e", "f", "g"] } };
const files = [card, [card, v1], presets[0], [presets[0], lobe], lobe, [lobe, { identifier: "id", config: { systemRole: "r" }, meta: { avatar: "long one" } }, { config: { systemRole: " " } }, { config: 5 }], { config: { systemRole: "" } }, owui, [owui, { id: "i", params: { system: "s" } }, { params: { system: "" } }, {}], [], [5, "x", []], {}, 7, null];
for (const f of files) add("file", f, personasFromFile(f));

const home = join(dir, "home");
const put = (path: string, text: string) => {
  mkdirSync(dirname(join(home, path)), { recursive: true });
  writeFileSync(join(home, path), text);
};
const layer = (kind: string, digest: string) => ({ mediaType: `application/vnd.ollama.image.${kind}`, digest });
const made: Array<[string, string]> = [
  [".lmstudio/config-presets/b.preset.json", JSON.stringify(presets[0])],
  [".lmstudio/config-presets/a.preset.json", JSON.stringify(preset([field("systemPrompt", "first")], "A"))],
  [".lmstudio/config-presets/c.preset.json", '{"name":"C","operation":{"fields":{}}}'],
  [".lmstudio/config-presets/d.preset.json", "{"],
  [".ollama/models/outside", "not a blob"],
  [".ollama/models/manifests/registry.example/library/out/latest", JSON.stringify({ layers: [layer("system", "../outside")] })],
  [".ollama/models/manifests/registry.example/library/odd/a", JSON.stringify({ layers: 5 })],
  [".ollama/models/manifests/registry.example/library/odd/b", JSON.stringify({ layers: [null, { mediaType: "application/vnd.ollama.image.system", digest: 5 }] })],
  [".lmstudio/config-presets/no.json", JSON.stringify(presets[0])],
  [".ollama/models/blobs/sha256-s", "You are terse."],
  [".ollama/models/blobs/sha256-p", '{"temperature":0.2}'],
  [".ollama/models/blobs/sha256-empty", ""],
  [".ollama/models/manifests/registry.example/library/coder/latest", JSON.stringify({ layers: [layer("system", "sha256:s"), layer("params", "sha256:p"), layer("messages", "sha256:missing")] })],
  [".ollama/models/manifests/registry.example/someone/coder/7b", JSON.stringify({ layers: [layer("system", "sha256:s")] })],
  [".ollama/models/manifests/registry.example/library/plain/latest", JSON.stringify({ layers: [layer("model", "sha256:s")] })],
  [".ollama/models/manifests/registry.example/library/empty/latest", JSON.stringify({ layers: [layer("system", "sha256:empty")] })],
  [".ollama/models/manifests/a/b/c/d/kept", JSON.stringify({ layers: [layer("system", "sha256:s")] })],
  [".ollama/models/manifests/a/b/c/d/e/too-deep", JSON.stringify({ layers: [layer("system", "sha256:s")] })],
  [".ollama/models/manifests/top", JSON.stringify({ layers: [layer("system", "sha256:s")] })],
];
for (const [path, text] of made) put(path, text);
add("find", made, await findPersonas(home, {}));
rmSync(dir, { recursive: true, force: true });
writeGolden("personas", cases);
