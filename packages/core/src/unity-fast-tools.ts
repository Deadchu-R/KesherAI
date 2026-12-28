import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentTool } from "@kesher/agent";
import { checkedSceneActions, formatErrors, type UnityFast } from "./unity-fast.js";

/**
 * The chat's tools for Unity's fast path (unity-fast.ts): make a project, wait for the editor, add a package, and
 * the one-call "scripts → compile → scene → save → picture". They replace the hand-made run_command lines and the
 * unity_status / computer_wait polling of the 29.11 PC run (WORK_LIST E1–E4).
 */

/** What the tools need from the chat. */
export interface FastToolDeps {
  fast: UnityFast;
  /** The project the chat works on (the Unity page's active one). */
  project: () => string | undefined;
  /** Adds a new project to the user's list and makes it the active one. */
  addProject: (folder: string) => Promise<void>;
  /** Where pictures are saved for the user. */
  outputsDir: string;
  /** Keeps a picture in the library; returns its id. */
  saveAsset: (data: Uint8Array, mimeType: string) => Promise<string>;
}

/** The names, for tool search and the Unity tool list. */
export const UNITY_FAST_TOOL_NAMES = ["unity_add_package", "unity_build_and_preview", "unity_create_project", "unity_wait_ready"] as const;

/** For the model: when to use these instead of commands. */
export const UNITY_FAST_NOTE =
  "Fast path (prefer it; never run_command, cmd or PowerShell for Unity): unity_create_project makes a new project (URP by default) in seconds and opens it here; unity_build_and_preview writes your scripts, compiles, sets up and saves the scene and returns the compile errors and a picture in ONE call (fix errors and call it again); unity_wait_ready waits for Unity to finish compiling (one call, never poll unity_status); unity_add_package adds a package and waits for the reload.";

/**
 * @param d - The fast-path service and the chat's project, library and folders.
 * @returns unity_create_project, unity_wait_ready, unity_add_package and unity_build_and_preview.
 */
export function unityFastTools(d: FastToolDeps): AgentTool[] {
  const projectOf = (input: Record<string, unknown>) => {
    const p = typeof input.projectPath === "string" && input.projectPath.trim() ? input.projectPath.trim() : d.project();
    if (!p) throw new Error("No Unity project is chosen: make one with unity_create_project, or ask the user to pick one.");
    return p;
  };
  return [
    {
      risk: "write",
      spec: {
        name: "unity_create_project",
        description: "Make a new Unity project from a template in one quick background run (no window) with the editor Unity Hub installed, ready for KesherAI; it becomes the project the Unity tools work on. URP (urp-blank) by default, so no render pipeline setup is needed.",
        inputSchema: {
          type: "object",
          properties: {
            name: { type: "string", description: "Letters, numbers, spaces, - or _." },
            parent: { type: "string", description: "Full path of an existing folder; empty = Unity Projects in the home folder." },
            template: { type: "string", description: "urp (default, 3D), 2d, 3d (Built-in) or a template id like com.unity.template.urp-blank." },
            editor: { type: "string", description: "An installed Unity version (default the newest)." },
          },
          required: ["name"],
        },
      },
      run: async (input) => {
        const made = await d.fast.createProject({ name: String(input.name ?? ""), ...(typeof input.parent === "string" ? { parent: input.parent } : {}), ...(typeof input.template === "string" ? { template: input.template } : {}), ...(typeof input.editor === "string" ? { editor: input.editor } : {}) });
        await d.addProject(made.path);
        return { output: `Made ${made.path} with Unity ${made.version} (${made.template}) in ${made.seconds} s, with KesherLink in Assets/Editor. It is now the active project: next, unity_build_and_preview.` };
      },
    },
    {
      risk: "read",
      spec: {
        name: "unity_wait_ready",
        description: "Wait (one call, no polling) until Unity has the project open and finished compiling; starts a background editor when none is open. Returns the compile errors, if any.",
        inputSchema: { type: "object", properties: { projectPath: { type: "string", description: "Default: the active project." }, timeoutSeconds: { type: "number", description: "Default 600." } } },
      },
      run: async (input) => {
        const p = projectOf(input);
        const t = typeof input.timeoutSeconds === "number" ? Math.min(Math.max(input.timeoutSeconds, 5), 1800) : 600;
        const { how, ready } = await d.fast.ensure(p, t * 1000);
        const who = how === "started" ? "a background editor KesherAI started" : how === "open-editor" ? "your open Unity Editor" : "the connected editor";
        if (ready.state !== "ready") return { output: `Unity (${who}) did not become ready within ${t} s (state: ${ready.state}).${ready.errors.length ? `\n${formatErrors(ready.errors)}` : ""}` };
        return { output: `Unity is ready (${who}).${ready.errors.length ? ` Compile errors:\n${formatErrors(ready.errors)}` : " No compile errors."}` };
      },
    },
    {
      risk: "write",
      spec: {
        name: "unity_add_package",
        description: "Add a Unity package (e.g. com.unity.cinemachine, or with a version com.unity.cinemachine@3.1.2) and wait until Unity has compiled and reloaded.",
        inputSchema: { type: "object", properties: { package: { type: "string" }, projectPath: { type: "string" } }, required: ["package"] },
      },
      run: async (input) => ({ output: await d.fast.addPackage(projectOf(input), String(input.package ?? "")) }),
    },
    {
      risk: "write",
      spec: {
        name: "unity_build_and_preview",
        description: "ONE call for: write scripts into Assets/, compile, (if no errors) set up the scene (create primitives with your components), save it, and take a picture. Returns success, the compile errors (file, line, message) and the picture. Use it instead of separate write/compile/save/screenshot steps.",
        inputSchema: {
          type: "object",
          properties: {
            projectPath: { type: "string", description: "Default: the active project." },
            scripts: {
              type: "array",
              description: "Whole files to write.",
              items: { type: "object", properties: { path: { type: "string", description: "Inside Assets/, e.g. Assets/Scripts/RotateCube.cs" }, code: { type: "string" } }, required: ["path", "code"] },
            },
            sceneSetup: {
              type: "array",
              description: "Actions after a clean compile: {type:'open_scene', path}, {type:'create_primitive', primitive:'Cube', name, components:['RotateCube'], position:[x,y,z]}, {type:'save_scene', path?}. The scene is saved after primitives even without save_scene.",
              items: { type: "object" },
            },
            screenshot: { type: "boolean", description: "Take a picture (default true)." },
          },
        },
      },
      run: async (input) => {
        const p = projectOf(input);
        const scripts = Array.isArray(input.scripts) ? (input.scripts as Array<Record<string, unknown>>).map((s) => ({ path: String(s?.path ?? ""), code: String(s?.code ?? "") })) : [];
        const r = await d.fast.buildAndPreview({ project: p, scripts, scene: await checkedSceneActions(input.sceneSetup), screenshot: input.screenshot !== false });
        const text = [`${r.success ? "Success" : "Failed"} in ${r.seconds} s.`, ...r.steps.map((s) => `- ${s}`), ...(r.errors.length ? ["Compile errors (fix and call again):", formatErrors(r.errors)] : [])].join("\n");
        if (!r.screenshot) return { output: text };
        await mkdir(d.outputsDir, { recursive: true });
        await writeFile(join(d.outputsDir, `unity-preview-${Date.now()}.png`), r.screenshot);
        const id = await d.saveAsset(r.screenshot, "image/png");
        return { output: text, assetIds: [id], images: [{ mimeType: "image/png", data: r.screenshot.toString("base64") }] };
      },
    },
  ];
}
