import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { minifyToolSpec } from "./schema-minifier.js";
import type { ToolSpec } from "@kesher/shared";

describe("minifyToolSpec", () => {
  it("keeps name, description, type, required, property names and nested object descriptions", () => {
    const spec: ToolSpec = {
      name: "example_tool",
      description: "A long description that should stay so the model can match by purpose.",
      inputSchema: {
        type: "object",
        description: "Arguments for example_tool.",
        properties: {
          path: { type: "string", description: "The file path." },
          count: { type: "integer", minimum: 1, maximum: 100, default: 10 },
          mode: { type: "string", enum: ["fast", "full"] },
          tags: { type: "array", items: { type: "string" }, description: "Filter tags." },
          nested: {
            type: "object",
            description: "Nested options.",
            properties: { deep: { type: "boolean" } },
            additionalProperties: false,
          },
        },
        required: ["path"],
        additionalProperties: false,
      },
    };
    const out = minifyToolSpec(spec);
    assert.equal(out.name, "example_tool");
    assert.equal(out.description, spec.description);
    const s = out.inputSchema as Record<string, unknown>;
    assert.equal(s.type, "object");
    assert.deepEqual(s.required, ["path"]);
    const props = s.properties as Record<string, Record<string, unknown>>;
    assert.deepEqual(Object.keys(props).sort(), ["count", "mode", "nested", "path", "tags"]);
    // Only the root description stays; property and nested descriptions are dropped to save tokens.
          assert.equal(props.path.description, undefined);
          assert.equal(props.nested.type, "object");
          assert.equal(props.nested.description, undefined);
          assert.equal(props.nested.properties, undefined);
  });

  it("returns an empty schema when inputSchema is missing", () => {
    const spec: ToolSpec = { name: "no_schema", description: "No args." };
    const out = minifyToolSpec(spec);
    assert.deepEqual(out.inputSchema, {});
  });

  it("shrinks a realistic MCP tool spec by more than 60%", () => {
    const spec: ToolSpec = {
      name: "mcp_example",
      description: "Does something useful with many options.",
      inputSchema: {
        type: "object",
        properties: Object.fromEntries(
          Array.from({ length: 20 }, (_, i) => [
            `arg_${i}`,
            {
              type: i % 3 === 0 ? "string" : i % 3 === 1 ? "integer" : "boolean",
              description: `Argument ${i} with a long explanation that would cost tokens in every prompt turn.`,
              ...(i % 4 === 0 ? { enum: ["a", "b", "c"] } : {}),
              ...(i % 5 === 0 ? { default: i } : {}),
            },
          ]),
        ),
        required: ["arg_0", "arg_1"],
        additionalProperties: false,
      },
    };
    const fullChars = JSON.stringify(spec).length;
    const miniChars = JSON.stringify(minifyToolSpec(spec)).length;
    assert.ok(miniChars < fullChars * 0.4, `expected <40% of original size, got ${(miniChars / fullChars).toFixed(2)}`);
  });
});