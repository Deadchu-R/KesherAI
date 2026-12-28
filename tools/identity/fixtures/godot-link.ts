/**
 * GE3.1 (docs/RUST_TASKS.md): a recording of the messages between KesherAI and the Godot editor and of its pictures,
 * as the TypeScript does them today: a real WebSocket on 127.0.0.1 with a fake editor, and a fake in the place of the
 * engine. Made-up projects in temporary folders; no program runs.
 *
 * Writes `godot-link.jsonl`; `packages/core/src/godot-link.scenarios.test.ts` holds it to the TypeScript. One line per
 * part: `link` (hello, answers, errors, a second editor, a disconnect), `connect` (adding the addon to a project) and
 * `pictures` (screenshots from the editor and a scene drawn without it). Message ids read as `ID1`, `ID2` in the order
 * first seen, the temporary folder as `ROOT`, the addon's files as their SHA-256 (of the text with `\n` ends). The
 * tools' other words are in `godot.ts`.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/godot-link.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - The editor's WebSocket (this computer only): text messages in and out, close, request time limits.
 * - Random ids, the clock.
 * - Files: `project.godot`, `addons/kesher_bridge/`, the frames a drawing leaves; a temporary folder for them.
 * - Running the Godot editor for a drawing; keeping a picture as a chat asset.
 */
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import Fastify from "../../../packages/core/node_modules/fastify/fastify.js";
import WebSocket, { WebSocketServer } from "../../../packages/core/node_modules/ws/wrapper.mjs";
import { GodotBridge } from "../../../packages/core/src/godot-bridge.js";
import { captureGodotFrame, type GodotExec } from "../../../packages/core/src/godot-fast.js";
import { godotTools } from "../../../packages/core/src/godot-tools.js";
import { godotRoutes } from "../../../packages/core/src/routes/godot.js";
import type { KesherServices } from "../../../packages/core/src/services.js";
import { writeGolden } from "../golden.mjs";

type Obj = Record<string, unknown>;

const root = await mkdtemp(join(tmpdir(), "godot-link-"));
const project = join(root, "Example");
await mkdir(project);
await writeFile(join(project, "project.godot"), 'config_version=5\n\n[application]\n\nconfig/name="Example"\n');

const ids = new Map<string, string>();
const mask = (s: string) => {
  let out = s.replaceAll(root, "ROOT").replaceAll(root.replaceAll("\\", "/"), "ROOT");
  if (out.includes("ROOT")) out = out.replaceAll("\\", "/");
  return out.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => ids.get(id) ?? (ids.set(id, `ID${ids.size + 1}`), ids.get(id)!));
};
const clean = (v: unknown): unknown => (typeof v === "string" ? mask(v) : Array.isArray(v) ? v.map(clean) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "connectedAt" ? "NOW" : clean(x)])) : v);
const wait = (ms = 80) => new Promise((r) => setTimeout(r, ms));

const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
await once(server, "listening");
const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;

let log: unknown[] = [];
const step = async (into: Obj, name: string, fn: () => unknown) => {
  log = [];
  let said: unknown;
  try {
    said = (await fn()) ?? null;
  } catch (e) {
    said = { refused: (e as Error).message };
  }
  await wait();
  into[name] = clean({ said, log });
};

/** A fake editor on its own connection, given to the bridge. An answer: a result, `{ refuse }`, `"silent"` or `"close"`. */
async function editor(bridge: GodotBridge, label: string) {
  const answers: Obj = {};
  const accepted = once(server, "connection") as Promise<[WebSocket]>;
  const socket = new WebSocket(url);
  const [theirs] = await accepted;
  bridge.attach(theirs as never);
  await once(socket, "open").catch(() => undefined);
  socket.on("message", (data) => {
    const m = JSON.parse(String(data)) as { id: string; cmd: string };
    log.push({ [`to ${label}`]: m });
    const a = m.cmd in answers ? answers[m.cmd] : {};
    if (a === "silent") return;
    if (a === "close") return socket.close();
    const refuse = (a as { refuse?: string }).refuse;
    socket.send(JSON.stringify(refuse === undefined ? { id: m.id, ok: true, result: a } : { id: m.id, ok: false, ...(refuse ? { error: refuse } : {}) }));
  });
  socket.on("close", () => log.push({ [`closed ${label}`]: true }));
  const say = async (v: unknown) => {
    socket.send(typeof v === "string" ? v : JSON.stringify(v));
    await wait();
  };
  return { socket, say, answers };
}
const hello = (over: Obj = {}) => ({ event: "hello", project: "Example", engine: "4.4.1", bridge: "0.1.4", projectFile: join(project, "project.godot"), pid: 42, ...over });

// --- the link -------------------------------------------------------------------------------------------------------

const link: Obj = { t: "link" };
const bridge = new GodotBridge(join(root, "engines"));
let second!: Awaited<ReturnType<typeof editor>>;
{
  await step(link, "notConnected", () => bridge.request("tree"));
  let first!: Awaited<ReturnType<typeof editor>>;
  await step(link, "attachedWithoutHello", async () => {
    first = await editor(bridge, "first");
    await first.say("not json");
    await first.say({ id: "nobody", ok: true });
    return { status: bridge.status(), request: await bridge.request("tree").catch((e: Error) => e.message) };
  });
  await step(link, "helloWithBadParts", async () => (await first.say(hello({ project: "p".repeat(130), engine: "e".repeat(70), bridge: undefined, projectFile: join(root, "no", "project.godot"), pid: 1.5, csharp: "yes" })), bridge.status()));
  await step(link, "hello", async () => (await first.say(hello({ csharp: true })), bridge.status()));
  await step(link, "answer", async () => ((first.answers.get = { value: 1 }), bridge.request("get", { path: "A" })));
  await step(link, "refusedWithWords", async () => ((first.answers.get = { refuse: "no node" }), bridge.request("get")));
  await step(link, "refusedWithout", async () => ((first.answers.get = { refuse: "" }), bridge.request("get")));
  await step(link, "noAnswerInTime", async () => ((first.answers.get = "silent"), bridge.request("get", {}, 100)));
  await step(link, "secondEditorReplaces", async () => {
    const waiting = bridge.request("get").catch((e: Error) => e.message);
    await wait();
    second = await editor(bridge, "second");
    const status = bridge.status();
    await second.say(hello({ project: "Other", pid: undefined }));
    return { before: status, after: bridge.status(), waiting: await Promise.race([waiting, new Promise((r) => setTimeout(() => r("still waiting"), 100))]) };
  });
  await step(link, "disconnectWhileWaiting", async () => ((second.answers.get = "close"), bridge.request("get")));
  await step(link, "afterDisconnect", () => bridge.status());
}

// --- adding the addon -----------------------------------------------------------------------------------------------

const connecting: Obj = { t: "connect" };
const file = join(project, "project.godot");
const sha = (s: string) => createHash("sha256").update(s.replaceAll("\r\n", "\n")).digest("hex");
const addon = async () => {
  const dir = join(project, "addons", "kesher_bridge");
  return Object.fromEntries(await Promise.all((await readdir(dir)).sort().map(async (n) => [n, sha(await readFile(join(dir, n), "utf8"))])));
};
await step(connecting, "first", async () => ({ result: await bridge.connectProject(project), project: await readFile(file, "utf8"), addon: await addon() }));
await step(connecting, "again", async () => ({ result: await bridge.connectProject(project), project: await readFile(file, "utf8") }));
await step(connecting, "besideAnotherPlugin", async () => {
  await writeFile(file, '[editor_plugins]\n\nenabled=PackedStringArray("res://addons/other/plugin.cfg")\n');
  return { result: await bridge.connectProject(project), project: await readFile(file, "utf8") };
});
await step(connecting, "noProject", () => bridge.connectProject(root));

// --- pictures -------------------------------------------------------------------------------------------------------

const pictures: Obj = { t: "pictures" };
const saved: string[] = [];
const tool = godotTools(bridge, async (png) => (saved.push(png.toString("base64")), `asset-${saved.length}`)).find((t) => t.spec.name === "godot_screenshot")!;
const app = Fastify();
await app.register((await import("../../../packages/core/node_modules/@fastify/websocket/index.js")).default as never);
await app.register(async (a: unknown) => godotRoutes(a as never, { godot: bridge } as unknown as KesherServices));
const route = async () => {
  const r = await app.inject({ method: "GET", url: "/api/godot/screenshot" });
  return { status: r.statusCode, type: r.headers["content-type"], ...(r.statusCode === 200 ? { base64: r.rawPayload.toString("base64") } : { body: r.json() as unknown }) };
};
await step(pictures, "toolNotConnected", () => tool.run({}, {} as never));
await step(pictures, "routeNotConnected", route);
{
  const e = await editor(bridge, "editor");
  await e.say(hello());
  e.answers.screenshot = { png: Buffer.from("made-up picture").toString("base64") };
  await step(pictures, "tool", async () => ({ result: await tool.run({}, {} as never), kept: saved.splice(0) }));
  await step(pictures, "tool3d", async () => ({ result: await tool.run({ view: "3d" }, {} as never), kept: saved.splice(0) }));
  await step(pictures, "toolOtherView", async () => ({ result: await tool.run({ view: "side" }, {} as never), kept: saved.splice(0) }));
  await step(pictures, "route", route);
  e.answers.screenshot = { refuse: "no view" };
  await step(pictures, "toolRefused", () => tool.run({}, {} as never));
  await step(pictures, "routeRefused", route);
  e.socket.close();
  await wait();
}
/** Draws with an engine that leaves the given frames. */
const draw = async (name: string, scene: string, frames: number[], o: { code?: number; out?: string; timedOut?: boolean; png?: string; dir?: string } = {}) => {
  const tmp = await mkdtemp(join(root, "shot-"));
  const exec: GodotExec = async (exe, args, timeoutMs) => {
    log.push({ run: exe, args: args.map((a) => (a.startsWith(tmp) ? `<out>${a.slice(tmp.length).replaceAll("\\", "/")}` : a)), timeoutMs });
    for (const n of frames) await writeFile(join(tmp, `shot${String(n).padStart(8, "0")}.png`), `frame ${n}`);
    return { code: o.code ?? 0, out: o.out ?? "", timedOut: o.timedOut ?? false };
  };
  await step(pictures, name, async () => {
    const r = await captureGodotFrame("godot", o.dir ?? project, scene, o.png ?? join(tmp, "shot.png"), { exec });
    return { ok: r.ok, ...(r.png ? { frame: await readFile(r.png, "utf8") } : {}), run: r.run };
  });
};
await draw("drawn", "res://a.tscn", [0, 1]);
await draw("oneFrame", "res://scenes/a b.tscn", [0]);
await draw("noFrame", "res://a.tscn", [], { code: 1, out: "ERROR: made-up" });
await draw("drawnWithErrors", "res://a.tscn", [1], { out: "SCRIPT ERROR: Parse Error: made-up" });
await draw("tooSlow", "res://a.tscn", [], { timedOut: true, code: 1 });
await draw("outsideScene", "res://../a.tscn", [0]);
await draw("notAScene", "res://a.gd", [0]);
await draw("relativeOut", "res://a.tscn", [0], { png: "shot.png" });
await draw("noProject", "res://a.tscn", [0], { dir: root });

await app.close();
server.close();
writeGolden("godot-link", [link, connecting, pictures]);
await rm(root, { recursive: true, force: true, maxRetries: 5 });
process.exit(0);
