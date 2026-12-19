import assert from "node:assert/strict";
import { test } from "node:test";
import { TOOLSET_MIN, catalogueText, listToolset, shortDescription, toolsetOf } from "./toolset-navigator.js";

const engine = Array.from({ length: 40 }, (_, i) => ({ name: `mcp_unreal_tool_${i}`, description: `[Unreal] Does engine thing ${i}${i === 7 ? " with Niagara" : ""}. More text here.` }));
const small = [{ name: "mcp_notion_search", description: "[Notion] Search pages. Long." }];
const own = [{ name: "read_file", description: "Read a file. Long." }];

test("toolset navigator: the toolset comes from the [Name] prefix", () => {
  assert.equal(toolsetOf("[Unreal] Spawn an actor."), "Unreal");
  assert.equal(toolsetOf("Read a file."), undefined);
  assert.equal(shortDescription("[Unreal] Spawn an actor. Then more."), "Spawn an actor.");
});

test("toolset navigator: a big server is one line in the catalogue, small ones keep their tools", () => {
  const text = catalogueText([...own, ...small, ...engine]);
  assert.match(text, /read_file \(Read a file\.\)/);
  assert.match(text, /mcp_notion_search/);
  assert.match(text, /\[Unreal\] 40 tools: call more_tools with toolset "Unreal"/);
  assert.doesNotMatch(text, /mcp_unreal_tool_/);
  assert.match(catalogueText(engine.slice(0, TOOLSET_MIN)), /mcp_unreal_tool_0/);
});

test("toolset navigator: listing gives names without schemas, filtered by words, any case", () => {
  const all = listToolset(engine, "unreal")!;
  assert.match(all, /40 of 40 tools/);
  assert.match(all, /mcp_unreal_tool_39: Does engine thing 39\./);
  const niagara = listToolset(engine, "Unreal", "niagara")!;
  assert.match(niagara, /1 of 40 tools/);
  assert.match(niagara, /mcp_unreal_tool_7:/);
  assert.equal(listToolset(engine, "Godot"), undefined);
});
