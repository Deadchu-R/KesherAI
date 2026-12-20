import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildFromCode, encodePng, exportGlb, exportStl, makeApi, measureMesh, renderSheet, runChecks } from "./model-code.js";
import { modelCodeTool, parseObj } from "./model-code-tool.js";
import { geomeshySideApp, GEOMESHY_PIN, type RunCmd } from "./model-code-geomeshy.js";
import { groupOfTool } from "./chat-tool-groups.js";

const TABLE = `function build(api) {
  const top = api.translate(api.box(1.2, 0.05, 0.6), 0, 0.75, 0);
  const leg = (x, z) => api.translate(api.box(0.05, 0.75, 0.05), x, 0.375, z);
  return api.merge(top, leg(-0.55, -0.25), leg(0.55, -0.25), leg(-0.55, 0.25), leg(0.55, 0.25));
}`;

const ctxOf = (workspace: string) => ({ workspace }) as never;
const out = (r: unknown) => (r as { output: string }).output;

test("a sample table is built, measured and its checks pass", () => {
  const r = buildFromCode(TABLE);
  assert.ok("mesh" in r);
  const m = measureMesh(r.mesh);
  assert.ok(Math.abs(m.size[0] - 1.2) < 1e-6 && Math.abs(m.size[1] - 0.775) < 1e-6);
  const res = runChecks(m, [{ metric: "size.x", equals: 1.2 }, { metric: "size.y", max: 0.7 }, { metric: "nope", min: 0 }]);
  assert.deepEqual(res.map((c) => c.ok), [true, false, false]);
});

test("every primitive is watertight with a positive volume", () => {
  const a = makeApi();
  for (const m of [a.box(1, 1, 1), a.cylinder(0.5, 1, 12), a.cylinder(0.5, 1, 12, 0), a.sphere(0.5, 16)]) {
    const me = measureMesh(m);
    assert.ok(me.watertight, "watertight");
    assert.ok(me.volume > 0, `volume ${me.volume}`);
  }
  assert.ok(Math.abs(measureMesh(a.box(1, 2, 3)).volume - 6) < 1e-9);
});

test("bad code and bad meshes come back as messages", () => {
  assert.match((buildFromCode("var x = 1;") as { error: string }).error, /build/);
  assert.match((buildFromCode("function build(api){ return api.box(-1,1,1); }") as { error: string }).error, /sx/);
  assert.match((buildFromCode("function build(api){ while(true){} }") as { error: string }).error, /failed/);
  assert.match((buildFromCode("function build(api){ return process.exit(1); }") as { error: string }).error, /failed/);
});

test("the sheet is a PNG with the model drawn in it, and the GLB and STL have the right headers", () => {
  const { mesh } = buildFromCode(TABLE) as { mesh: never };
  const s = renderSheet(mesh, 64);
  const dark = Array.from({ length: s.width * s.height }, (_, i) => s.rgb[i * 3]!).filter((v) => v < 230).length;
  assert.ok(dark > 400, `drawn pixels ${dark}`);
  const png = encodePng(s.width, s.height, s.rgb);
  assert.deepEqual(Array.from(png.slice(1, 4)), [80, 78, 71]);
  const glb = exportGlb(mesh);
  assert.equal(Buffer.from(glb).readUInt32LE(0), 0x46546c67);
  assert.equal(Buffer.from(glb).readUInt32LE(8), glb.length);
  assert.equal(Buffer.from(exportStl(mesh)).readUInt32LE(80), measureMesh(mesh).triangles);
});

test("model_code builds a prop, saves sheet, GLB and OBJ, returns the picture; the OBJ reads back", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mc-"));
  try {
    const tool = modelCodeTool({});
    const r = (await tool.run({ code: TABLE, name: "table", checks: [{ name: "length", metric: "size.x", equals: 1.2 }] }, ctxOf(dir))) as { output: string; images?: unknown[] };
    assert.match(r.output, /Checks: 1\/1 passed/);
    assert.equal(r.images?.length, 1);
    for (const f of ["sheet.png", "table.glb", "table.obj", "table.model.js"]) assert.ok(existsSync(join(dir, "models", "table", f)), f);
    const back = parseObj(await readFile(join(dir, "models", "table", "table.obj"), "utf8"));
    assert.ok(typeof back !== "string" && measureMesh(back).triangles === 60);
    const bad = out(await tool.run({ code: TABLE, name: "../x", checks: [{ metric: "size.y", max: 0.1 }] }, ctxOf(dir)));
    assert.match(bad, /FAIL/);
    assert.ok(existsSync(join(dir, "models", "x")));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("GeoMeshy is installed only on the first use, asks first, and waits while a game runs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mc-geo-"));
  try {
    const calls: string[] = [];
    const fake: RunCmd = async (file, args, o) => {
      calls.push(`${file} ${args.join(" ")}`);
      if (args.includes("venv")) { const { mkdirSync, writeFileSync } = await import("node:fs"); const bin = join(dir, "venv", process.platform === "win32" ? "Scripts" : "bin"); mkdirSync(bin, { recursive: true }); writeFileSync(join(bin, process.platform === "win32" ? "python.exe" : "python"), ""); }
      if (o.env?.KESHER_OUT_OBJ) { const { writeFileSync } = await import("node:fs"); writeFileSync(o.env.KESHER_OUT_OBJ, "v 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 0 1\nf 1 3 2\nf 1 2 4\nf 1 4 3\nf 2 3 4\n"); }
      return { code: 0, out: "" };
    };
    const app = geomeshySideApp(dir, fake);
    let game = true;
    const tool = modelCodeTool({ geomeshy: app, gameRunning: () => game });
    assert.equal(calls.length, 0, "nothing installed at creation");
    assert.match(tool.askFirst!({ engine: "geomeshy" })!, new RegExp(GEOMESHY_PIN));
    assert.equal(tool.askFirst!({ code: "x" }), undefined);
    assert.match(out(await tool.run({ code: "pass", engine: "geomeshy" }, ctxOf(dir))), /game is running/);
    assert.equal(calls.length, 0, "a running game blocks the install too");
    game = false;
    // The built-in engine never touches the side app.
    await tool.run({ code: TABLE, name: "t" }, ctxOf(dir));
    assert.equal(calls.length, 0);
    const r = out(await tool.run({ code: "pass", engine: "geomeshy", name: "tet" }, ctxOf(dir)));
    assert.match(r, /4 triangles/);
    assert.ok(calls.some((c) => c.includes(`install`) && c.includes(GEOMESHY_PIN)));
    const installs = calls.filter((c) => c.includes("pip install")).length;
    await tool.run({ code: "pass", engine: "geomeshy", name: "tet" }, ctxOf(dir));
    assert.equal(calls.filter((c) => c.includes("pip install")).length, installs, "installed once");
    assert.equal(tool.askFirst!({ engine: "geomeshy" }), undefined, "no second question once installed");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("model_code is in the bones group", () => {
  assert.equal(groupOfTool("model_code"), "bones");
});
