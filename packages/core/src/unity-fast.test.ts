import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UnityFast, sceneActions, type ChildLike, type FastDeps } from "./unity-fast.js";
import type { ReadyResult } from "./unity-link.js";

/** A fake KesherLink: connects when the warm editor "starts", answers commands, reports set compile errors. */
function fakeLink(opts: { errors?: ReadyResult["errors"] } = {}) {
  let connected = false;
  let readies = 0;
  const sent: Array<{ cmd: string; args: Record<string, unknown> }> = [];
  const link: FastDeps["link"] = {
    token: "t0k",
    port: 4242,
    start: async () => 4242,
    connected: () => connected,
    status: () => ({ connected, errors: [], readies }),
    waitReady: async () => (readies++, { state: "ready", errors: opts.errors ?? [], via: "link" }),
    send: async <T>(project: string, cmd: string, args: Record<string, unknown> = {}) => {
      sent.push({ cmd, args });
      if (cmd === "screenshot") {
        await mkdir(join(project, "Temp"), { recursive: true });
        await writeFile(join(project, String(args.path)), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      }
      return `${cmd} done` as T;
    },
  };
  return { link, sent, connect: () => (connected = true) };
}

const exited = (code: number, before?: () => Promise<void>): ChildLike => ({
  on: (_e, f) => void (before ? before() : Promise.resolve()).then(() => f(code)),
  kill: () => undefined,
});

test("create project: Hub editor, URP template, argument list, KesherLink copied", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-fast-"));
  const spawns: Array<{ exe: string; args: string[] }> = [];
  const { link } = fakeLink();
  const fast = new UnityFast({
    link,
    editors: () => [{ version: "6000.6.8f1", exePath: "/u/Unity", templates: [{ id: "com.unity.template.urp-blank", version: "17.0.3", file: "/t/urp.tgz", kind: "urp" }] }],
    spawn: (exe, args) => {
      spawns.push({ exe, args });
      return exited(0, async () => void (await mkdir(join(args[4]!, "Assets"), { recursive: true })));
    },
    bridgeSource: async () => "// KesherLink",
    allowed: () => true,
  });
  await assert.rejects(fast.createProject({ name: "../evil", parent: root }), /name/);
  await assert.rejects(fast.createProject({ name: "G", parent: "relative" }), /folder/);
  await assert.rejects(fast.createProject({ name: "G", parent: root, template: "2d" }), /no 2d template/);
  const made = await fast.createProject({ name: "Kesher Test", parent: root });
  assert.equal(made.path, join(root, "Kesher Test"));
  assert.equal(made.template, "com.unity.template.urp-blank");
  assert.equal(spawns[0]!.exe, "/u/Unity");
  assert.deepEqual(spawns[0]!.args.slice(0, 7), ["-batchmode", "-nographics", "-quit", "-createProject", made.path, "-cloneFromTemplate", "/t/urp.tgz"]);
  assert.equal(await readFile(join(made.path, "Assets", "Editor", "KesherLink.cs"), "utf8"), "// KesherLink");
  await assert.rejects(fast.createProject({ name: "Kesher Test", parent: root }), /already/);
});

test("build and preview: one call writes, starts a warm editor, sets up, saves and takes a picture", async () => {
  const project = await mkdtemp(join(tmpdir(), "kesher-proj-"));
  await mkdir(join(project, "Assets"), { recursive: true });
  const f = fakeLink();
  const spawns: string[][] = [];
  const fast = new UnityFast({
    link: f.link,
    editors: () => [{ version: "6000.6.8f1", exePath: "/u/Unity", templates: [] }],
    spawn: (_exe, args) => (spawns.push(args), f.connect(), { on: () => undefined, kill: () => undefined }),
    bridgeSource: async () => "// KesherLink",
    allowed: (p) => p === project,
  });
  await assert.rejects(fast.buildAndPreview({ project: "/somewhere/else" }), /not one of your Unity projects/);
  await assert.rejects(fast.buildAndPreview({ project, scripts: [{ path: "../outside.cs", code: "" }] }), /outside/);
  await assert.rejects(fast.buildAndPreview({ project, scripts: [{ path: "Assets/a.exe", code: "" }] }), /code files/);
  const code = "using UnityEngine; public class RotateCube : MonoBehaviour { void Update() { transform.Rotate(0, 90 * Time.deltaTime, 0); } }";
  const r = await fast.buildAndPreview({ project, scripts: [{ path: "Assets/Scripts/RotateCube.cs", code }], scene: sceneActions([{ type: "create_primitive", primitive: "Cube", components: ["RotateCube"] }]) });
  assert.equal(r.success, true, r.steps.join("\n"));
  assert.equal(await readFile(join(project, "Assets", "Scripts", "RotateCube.cs"), "utf8"), code);
  assert.ok(existsSync(join(project, "Assets", "Editor", "KesherLink.cs")));
  assert.equal(spawns.length, 1);
  assert.ok(spawns[0]!.includes("--kesher-token=t0k") && spawns[0]!.includes("--kesher-port=4242"));
  // Fresh editor: no extra refresh; then scene, primitive, save (added), picture.
  assert.deepEqual(f.sent.map((s) => s.cmd), ["ensure_scene", "create_primitive", "save_scene", "screenshot"]);
  assert.deepEqual(f.sent[1]!.args.components, ["RotateCube"]);
  assert.ok(r.screenshot && r.screenshot[0] === 0x89);
  // Second call: the editor is connected, so it refreshes and starts nothing new.
  const again = await fast.buildAndPreview({ project, scripts: [{ path: "Assets/Scripts/RotateCube.cs", code }], screenshot: false });
  assert.equal(again.success, true);
  assert.equal(spawns.length, 1);
  assert.equal(f.sent.at(-1)!.cmd, "refresh");
});

test("build and preview stops on compile errors and returns them", async () => {
  const project = await mkdtemp(join(tmpdir(), "kesher-proj-"));
  await mkdir(join(project, "Assets"), { recursive: true });
  const f = fakeLink({ errors: [{ file: "Assets/A.cs", line: 3, column: 9, severity: "error", code: "CS1002", message: "; expected" }] });
  const fast = new UnityFast({ link: f.link, editors: () => [{ version: "6000.6.8f1", exePath: "/u/Unity", templates: [] }], spawn: () => (f.connect(), { on: () => undefined, kill: () => undefined }), bridgeSource: async () => "//", allowed: () => true });
  const r = await fast.buildAndPreview({ project, scripts: [{ path: "Assets/A.cs", code: "class A { int x }" }], scene: [{ type: "create_primitive" }] });
  assert.equal(r.success, false);
  assert.equal(r.errors[0]!.code, "CS1002");
  assert.equal(f.sent.length, 0, "nothing in the scene after a failed compile");
});

test("scene actions from the model are checked", () => {
  assert.throws(() => sceneActions([{ type: "rm" }]), /type is/);
  assert.throws(() => sceneActions([{ type: "open_scene", path: "../x.unity" }]), /open_scene/);
  assert.throws(() => sceneActions([{ type: "create_primitive", primitive: "Teapot" }]), /primitive/);
  assert.throws(() => sceneActions([{ type: "create_primitive", components: ["Bad;Type"] }]), /components/);
  assert.deepEqual(sceneActions([{ type: "create_primitive", position: [0, 1, "x"] }]), [{ type: "create_primitive", primitive: "Cube", components: [] }]);
});

test("add package: manifest edit with no editor connected", async () => {
  const project = await mkdtemp(join(tmpdir(), "kesher-proj-"));
  await mkdir(join(project, "Assets"), { recursive: true });
  await mkdir(join(project, "Packages"), { recursive: true });
  await writeFile(join(project, "Packages", "manifest.json"), JSON.stringify({ dependencies: {} }));
  const f = fakeLink();
  const fast = new UnityFast({ link: f.link, editors: () => [], spawn: () => exited(0), bridgeSource: async () => "//", allowed: () => true });
  assert.match(await fast.addPackage(project, "com.unity.cinemachine@3.1.2"), /manifest/);
  assert.equal((JSON.parse(await readFile(join(project, "Packages", "manifest.json"), "utf8")) as { dependencies: Record<string, string> }).dependencies["com.unity.cinemachine"], "3.1.2");
  await assert.rejects(fast.addPackage(project, "bad id;"), /not a package/);
});

test("add package: kesherd's manifest text is written; declined or odd falls back; a refusal throws its text", async () => {
  const project = await mkdtemp(join(tmpdir(), "kesher-proj-"));
  await mkdir(join(project, "Assets"), { recursive: true });
  await mkdir(join(project, "Packages"), { recursive: true });
  const file = join(project, "Packages", "manifest.json");
  await writeFile(file, JSON.stringify({ dependencies: {} }));
  const asked: Array<Record<string, unknown>> = [];
  let answer: () => { value: unknown } | undefined = () => ({ value: { id: "com.unity.k", version: "9.9.9", manifest: "KESHERD-TEXT\n" } });
  const fast = new UnityFast({ link: fakeLink().link, editors: () => [], spawn: () => exited(0), bridgeSource: async () => "//", allowed: () => true, ask: async (_op, a) => (asked.push(a), answer()) });
  assert.match(await fast.addPackage(project, "com.unity.k@9.9.9"), /Added com\.unity\.k@9\.9\.9/);
  assert.equal(await readFile(file, "utf8"), "KESHERD-TEXT\n");
  assert.equal(asked[0]!.ref, "com.unity.k@9.9.9");
  // Declined, and an odd answer: the app's own edit.
  await writeFile(file, JSON.stringify({ dependencies: {} }));
  answer = () => undefined;
  await fast.addPackage(project, "com.unity.cinemachine@3.1.2");
  answer = () => ({ value: { id: 1 } });
  await fast.addPackage(project, "com.unity.other@1.0.0");
  const deps = (JSON.parse(await readFile(file, "utf8")) as { dependencies: Record<string, string> }).dependencies;
  assert.deepEqual(deps, { "com.unity.cinemachine": "3.1.2", "com.unity.other": "1.0.0" });
  answer = () => {
    throw new Error("Give a version for com.unity.x");
  };
  await assert.rejects(fast.addPackage(project, "com.unity.x"), /Give a version/);
});

test("kesherd plans a new project and checks scripts and scene actions; a refusal throws its text; declined falls back", async () => {
  const project = await mkdtemp(join(tmpdir(), "kesher-proj-"));
  await mkdir(join(project, "Assets"), { recursive: true });
  const f = fakeLink();
  const spawns: Array<{ exe: string; args: string[] }> = [];
  const asked: string[] = [];
  let answer: (op: string, ask: Record<string, unknown>) => { value: unknown } | undefined = () => undefined;
  const fast = new UnityFast({
    link: f.link,
    editors: () => [],
    spawn: (exe, args) => (spawns.push({ exe, args }), f.connect(), exited(0, async () => void (await mkdir(join(args[4] ?? project, "Assets"), { recursive: true })))),
    bridgeSource: async () => "KesherLink",
    allowed: (p) => p === project,
    ask: async (op, ask) => (asked.push(op), answer(op, ask)),
  });
  // Declined: the app's own checks run (no editor installed here).
  await assert.rejects(fast.createProject({ name: "G", parent: tmpdir() }), /No Unity editor/);
  assert.deepEqual(sceneActions([{ type: "save_scene" }]), await fast.checkedSceneActions([{ type: "save_scene" }]));
  // kesherd's plan is started as given.
  const target = join(await mkdtemp(join(tmpdir(), "kesher-fast-")), "K");
  answer = () => ({ value: { path: target, exe: "/k/Unity", args: ["a", "b", "c", "d", target], version: "1.0", template: "t" } });
  const made = await fast.createProject({ name: "K" });
  assert.deepEqual({ path: made.path, version: made.version, template: made.template }, { path: target, version: "1.0", template: "t" });
  assert.deepEqual(spawns[0], { exe: "/k/Unity", args: ["a", "b", "c", "d", target] });
  // Scripts: kesherd's paths are used with the code the model sent.
  answer = () => ({ value: [{ abs: join(project, "Assets", "K.cs"), rel: "Assets/K.cs" }] });
  const r = await fast.buildAndPreview({ project, scripts: [{ path: "Assets/K.cs", code: "class K {}" }], screenshot: false });
  assert.match(r.steps[0]!, /Wrote Assets\/K\.cs/);
  assert.equal(await readFile(join(project, "Assets", "K.cs"), "utf8"), "class K {}");
  // An odd answer is not taken; a refusal's text is thrown.
  answer = () => ({ value: [] });
  await assert.rejects(fast.buildAndPreview({ project, scripts: [{ path: "Assets/a.exe", code: "" }] }), /code files/);
  answer = () => {
    throw new Error("Action 1: nope");
  };
  await assert.rejects(fast.checkedSceneActions([{ type: "x" }]), /Action 1: nope/);
  assert.ok(asked.includes("scene-actions") && asked.includes("scripts") && asked.includes("new-project"));
});
