import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { graphName, loadMaterialDoc, materialGraphTool } from "./material-graph-tool.js";
import { canSymlink, NO_SYMLINK } from "./test-utils.js";

const api = await loadMaterialDoc(join(import.meta.dirname, "../../../plugins/model-editor/ui/material-doc.js"));
const out = (r: unknown) => (r as { output: string; isError?: boolean });

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "kesher-matgraph-"));
  const project = join(dir, "Game");
  await mkdir(join(project, "Assets"), { recursive: true });
  const tool = materialGraphTool({ load: async () => api, dir: join(dir, "graphs"), unityProject: () => project });
  return { dir, project, tool, done: () => rm(dir, { recursive: true, force: true }) };
}

test("names are cleaned to letters, digits, - and _", () => {
  assert.equal(graphName("../../evil name"), "evilname");
  assert.equal(graphName("Rock_01-b"), "Rock_01-b");
  assert.equal(graphName(""), "Material");
});

test("a graph is kept under its name and a later call continues it", async () => {
  const t = await setup();
  try {
    const a = out(await t.tool.run({ name: "Rock", ops: [{ op: "add", cls: "Float", id: "r", x: 0, y: 200, props: { value: 0.9 } }, { op: "connect", from: "r", to: "out", in: "Roughness" }] }, {} as never));
    assert.match(a.output, /2 of 2 operations applied/);
    assert.match(a.output, /No problems/);
    const b = out(await t.tool.run({ name: "Rock", ops: [{ op: "add", cls: "Nope" }] }, {} as never));
    assert.match(b.output, /0 of 1 operations applied.*Unknown node "Nope"/);
    const saved = JSON.parse(await readFile(join(t.dir, "graphs", "Rock.material-graph.json"), "utf8")) as { nodes: Array<{ id: string }> };
    assert.ok(saved.nodes.some((n) => n.id === "r"), "the first call's node is still there");
    const c = out(await t.tool.run({ name: "Rock", reset: true }, {} as never));
    assert.match(c.output, /Graph Rock: 2 nodes/);
  } finally { await t.done(); }
});

test("export unity writes the shader graph inside the project; unreal returns the command", async () => {
  const t = await setup();
  try {
    const u = out(await t.tool.run({ name: "../Escape", export: "unity" }, {} as never));
    assert.match(u.output, /Wrote Assets\/KesherAI\/Shaders\/Escape\.shadergraph/);
    assert.ok(existsSync(join(t.project, "Assets", "KesherAI", "Shaders", "Escape.shadergraph")));
    assert.ok(!existsSync(join(t.dir, "Escape.shadergraph")));
    const r = out(await t.tool.run({ name: "Escape", export: "unreal" }, {} as never));
    assert.match(r.output, /Unreal command/);
    const none = materialGraphTool({ load: async () => api, dir: join(t.dir, "g2"), unityProject: () => undefined });
    assert.match(out(await none.run({ name: "X", export: "unity" }, {} as never)).output, /No Unity project is in use/);
  } finally { await t.done(); }
});

test("it needs approval (it writes), and says what it will write", async () => {
  const t = await setup();
  try {
    assert.equal(t.tool.risk, "write");
    assert.match(await t.tool.preview!({ name: "A b", export: "unity" }), /KesherAI\/Shaders\/Ab\.shadergraph/);
  } finally { await t.done(); }
});

test("a Windows device name is never a file name, and a linked export folder is refused", { skip: !(await canSymlink()) && NO_SYMLINK }, async () => {
  assert.equal(graphName("NUL"), "NUL_");
  assert.equal(graphName("com1"), "com1_");
  assert.equal(graphName("Console"), "Console");
  const t = await setup();
  try {
    const { symlink } = await import("node:fs/promises");
    const elsewhere = join(t.dir, "elsewhere");
    await mkdir(elsewhere);
    await symlink(elsewhere, join(t.project, "Assets", "KesherAI"), "dir");
    const r = out(await t.tool.run({ name: "Link", export: "unity" }, {} as never));
    assert.match(r.output, /leaves the project/);
    assert.ok(!existsSync(join(elsewhere, "Shaders", "Link.shadergraph")));
  } finally { await t.done(); }
});
