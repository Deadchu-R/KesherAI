/**
 * The chat's `model_code` tool (Roee, 20.12): model a 3D prop as code, look at the render sheet, measure, iterate, export.
 * One call = one turn of the loop: the agent sends `build(api)` code (and JSON checks), the tool builds the mesh, renders
 * the fixed views into one PNG (given back as an image so the agent can critique it, and saved so the user sees it on the
 * phone too), measures it, and writes GLB / OBJ / STL beside it. The GLB opens in the 3D editor (UV tools included).
 * The built-in runtime is plain JavaScript (model-code.ts); GeoMeshy (Python, MIT) is an optional side app that is
 * installed only the first time the agent asks for it (model-code-geomeshy.ts).
 */
import { mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { AgentTool } from "@kesher/agent";
import { resolveInWorkspace } from "@kesher/agent";
import { buildFromCode, encodePng, exportGlb, exportObj, exportStl, measureMesh, meshProblem, renderSheet, runChecks, type CodeMesh, type MeasureCheck } from "./model-code.js";
import { GEOMESHY_PIN, type GeomeshySideApp } from "./model-code-geomeshy.js";

/** The one line the model gets when the tool is offered. */
export const MODEL_CODE_NOTE = "model_code builds a 3D prop from code: you write `function build(api) { return api.merge(api.box(1,0.1,1), api.translate(api.cylinder(0.05,0.7,16),0.4,-0.4,0.4)) }` (api: box, cylinder, sphere, translate, scale, rotate, merge; Y up, metres), it renders a 2x2 sheet (front, side, top, iso, same scale) that you see as a picture, measures the mesh against your JSON `checks` (size.x|y|z, triangles, volume, area, watertight, min.y, max.y with min/max/equals), and writes .glb/.obj/.stl into models/<name>/. Look at the sheet, compare with the checks, fix the code and call again until it is right; the user can open the .glb in the 3D editor. engine \"geomeshy\" runs Python with the optional GeoMeshy package instead (installed on first use, asks the user first).";

/** What the tool needs. */
export interface ModelCodeDeps {
  /** True while a game runs (the heavy Python engine then waits). */
  gameRunning?: () => boolean | Promise<boolean>;
  /** The optional GeoMeshy side app; absent when the app cannot offer it. */
  geomeshy?: GeomeshySideApp;
}

/**
 * Reads the triangles out of an OBJ (vertices and faces; faces with more than 3 corners are fanned).
 *
 * @param text - The file's text.
 * @returns The mesh, or a reason it is not usable.
 */
export function parseObj(text: string): CodeMesh | string {
  const m: CodeMesh = { positions: [], index: [] };
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("v ")) m.positions.push(...line.slice(2).trim().split(/\s+/).slice(0, 3).map(Number));
    else if (line.startsWith("f ")) {
      const ids = line.slice(2).trim().split(/\s+/).map((s) => { const n = parseInt(s.split("/")[0]!, 10); return n < 0 ? m.positions.length / 3 + n : n - 1; });
      for (let k = 1; k + 1 < ids.length; k++) m.index.push(ids[0]!, ids[k]!, ids[k + 1]!);
    }
  }
  return meshProblem(m) ?? m;
}

/** @param s - A model name. @returns A safe folder and file name (letters, digits, `_`, `-`). */
export function safeModelName(s: unknown): string {
  const n = typeof s === "string" ? basename(s).replace(/[^\w-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48) : "";
  return n || "model";
}

/**
 * The tool.
 *
 * @param d - The side app and the game check.
 * @returns `model_code`.
 */
export function modelCodeTool(d: ModelCodeDeps): AgentTool {
  return {
    risk: "write",
    spec: {
      name: "model_code",
      description: "Model a 3D prop as code and check it: runs your `function build(api) { return mesh }` (api: box(sx,sy,sz), cylinder(r,h,seg,rTop), sphere(r,seg), translate, scale, rotate(axis,deg), merge; Y up, metres), renders a 2x2 sheet (front, side, top, iso at one scale) that you get back as a picture, measures the mesh against `checks` and exports it. Call again with fixed code until the sheet looks right and every check passes. Files go to models/<name>/ in this chat's folder (sheet.png, <name>.glb, .obj, .stl, <name>.model.js); calling again with the same name replaces them. engine \"geomeshy\" instead runs Python (the optional GeoMeshy package, installed the first time it is used) that must write an OBJ to the path in the environment variable KESHER_OUT_OBJ.",
      inputSchema: {
        type: "object",
        properties: {
          code: { type: "string", description: "JavaScript defining build(api) (engine js), or Python (engine geomeshy)." },
          name: { type: "string", description: "The model's name (a folder under models/). Default \"model\"." },
          checks: { type: "array", description: "JSON measurement checks, e.g. [{\"name\":\"height\",\"metric\":\"size.y\",\"equals\":0.8,\"tol\":0.02},{\"metric\":\"triangles\",\"max\":5000},{\"metric\":\"watertight\",\"equals\":1}].", items: { type: "object" } },
          formats: { type: "array", items: { type: "string", enum: ["glb", "obj", "stl"] }, description: "Files to write (default glb and obj)." },
          engine: { type: "string", enum: ["js", "geomeshy"], description: "js (default, built in, no install) or geomeshy (Python side app)." },
        },
        required: ["code"],
      },
    },
    askFirst: (input) => input.engine === "geomeshy" && d.geomeshy && !d.geomeshy.installed() ? `Install the optional GeoMeshy side app (Python environment, ${GEOMESHY_PIN}) so this model can be built.` : undefined,
    preview: async (input) => `Build the 3D model "${safeModelName(input.name)}" from code (${input.engine === "geomeshy" ? "GeoMeshy" : "built-in"}), render the views and measure it.`,
    async run(input, ctx) {
      if (!ctx.workspace) return { output: "model_code needs this chat's folder." };
      if (typeof input.code !== "string" || !input.code.trim()) return { output: "model_code needs `code`." };
      const name = safeModelName(input.name);
      let mesh: CodeMesh;
      if (input.engine === "geomeshy") {
        if (!d.geomeshy) return { output: "GeoMeshy is not available in this app. Use the built-in engine (leave engine out)." };
        if (await d.gameRunning?.()) return { output: "A game is running, and GeoMeshy uses a lot of the processor. Use the built-in engine now, or ask the user to close the game." };
        if (!d.geomeshy.installed()) {
          const err = await d.geomeshy.install();
          if (err) return { output: `Could not install GeoMeshy: ${err} The built-in engine still works.` };
        }
        const r = await d.geomeshy.run(input.code);
        if ("error" in r) return { output: `GeoMeshy failed: ${r.error}` };
        const parsed = parseObj(r.obj);
        if (typeof parsed === "string") return { output: `GeoMeshy wrote an OBJ that cannot be used: ${parsed}` };
        mesh = parsed;
      } else {
        const r = buildFromCode(input.code);
        if ("error" in r) return { output: r.error };
        mesh = r.mesh;
      }
      const me = measureMesh(mesh);
      const checks = Array.isArray(input.checks) ? (input.checks.filter((c) => c && typeof c === "object") as MeasureCheck[]) : [];
      const results = runChecks(me, checks);
      const folder = await resolveInWorkspace(ctx.workspace, join("models", name)).catch(() => undefined);
      if (!folder) return { output: "Could not use that name inside this chat's folder." };
      await mkdir(folder, { recursive: true });
      const sheet = renderSheet(mesh), png = encodePng(sheet.width, sheet.height, sheet.rgb);
      const wanted = Array.isArray(input.formats) ? (input.formats as unknown[]).filter((f): f is "glb" | "obj" | "stl" => f === "glb" || f === "obj" || f === "stl") : [];
      const formats = wanted.length ? [...new Set(wanted)] : (["glb", "obj"] as const);
      const files = ["sheet.png"];
      await writeFile(join(folder, "sheet.png"), png);
      await writeFile(join(folder, `${name}.model.${input.engine === "geomeshy" ? "py" : "js"}`), input.code);
      for (const f of formats) {
        await writeFile(join(folder, `${name}.${f}`), f === "glb" ? exportGlb(mesh, name) : f === "obj" ? exportObj(mesh, name) : exportStl(mesh));
        files.push(`${name}.${f}`);
      }
      const r3 = (v: number) => Math.round(v * 1000) / 1000;
      const failed = results.filter((c) => !c.ok);
      const lines = [
        `Built "${name}": ${me.triangles} triangles, ${me.vertices} vertices; size ${me.size.map(r3).join(" x ")} m (x y z); lowest y ${r3(me.min[1])}; area ${r3(me.area)} m²${me.watertight ? `; volume ${r3(me.volume)} m³` : "; NOT watertight (volume is not meaningful)"}.`,
        results.length ? `Checks: ${results.length - failed.length}/${results.length} passed.${failed.map((c) => `\n  FAIL ${c.name}: value ${c.value ?? "?"}, ${c.why}`).join("")}` : "No checks given (add `checks` to measure against what was asked).",
        `Files in models/${name}/: ${files.join(", ")}. The sheet (attached) shows front, side (top row), top, iso (bottom row). ${failed.length ? "Fix the failed checks and call again." : "Look at the sheet; if something is off, change the code and call again; if it is right, tell the user the .glb can be opened in the 3D editor."}`,
      ];
      return { output: lines.join("\n"), images: [{ mimeType: "image/png", data: Buffer.from(png).toString("base64") }] };
    },
  };
}
