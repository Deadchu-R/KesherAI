/** Golden fixtures of the Unreal editor bridge against a fake editor, for tests/games_unreal_bridge.rs (K141). */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { UnrealBridge } from "../../../packages/core/src/unreal-bridge.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const root = realpathSync(mkdtempSync(join(tmpdir(), "bridge-")));
const project = join(root, "Game.uproject");
writeFileSync(project, "{}");
const dir = join(root, "unreal");
const log: string[] = [];
const mask = (s: string) => s.split(root).join("ROOT").replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "ID").replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "NOW");

// The fake editor: the answer of each command; "fail" commands refuse.
const answers: Record<string, unknown> = { list: { blueprints: [] }, level: { path: "/Game/L", actors: [] }, levels: { levels: [] }, level_material: { actor: "A", component: "M", slot: 0, from: "", to: "/Game/M", saved: false }, level_move: { moved: 1 } };
let fail: string | undefined;
const on: Record<string, (x?: unknown) => void> = {};
const socket = {
  readyState: 1,
  on: (event: string, fn: (x?: unknown) => void) => void (on[event] = fn),
  close: () => undefined,
  send: (text: string) => {
    log.push(`send ${mask(text)}`);
    const m = JSON.parse(text) as { id: string; cmd: string };
    queueMicrotask(() => on.message!(JSON.stringify(fail === m.cmd ? { id: m.id, ok: false, error: "no such actor" } : { id: m.id, ok: true, result: answers[m.cmd] ?? {} })));
  },
};
const bridge = new UnrealBridge(dir);
bridge.setHeadless(async (file, commands) => {
  log.push(`headless ${mask(file)} ${mask(JSON.stringify(commands))}`);
  return commands.map((c) => (fail === c.cmd ? { ok: false } : { ok: true, result: answers[String(c.cmd)] ?? {} }));
});
bridge.scheduleSync = () => undefined;

const files = () => {
  const out: Array<[string, string]> = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else out.push([relative(dir, p).replace(/\\/g, "/"), mask(readFileSync(p, "utf8"))]);
    }
  };
  walk(dir);
  return out;
};
const step = async (name: string, fn: () => unknown) => {
  log.length = 0;
  let said: unknown;
  try {
    said = (await fn()) ?? null;
  } catch (e) {
    said = `error: ${(e as Error).message}`;
  }
  cases.push({ fn: "step", name, said: mask(JSON.stringify(said)), log: [...log] });
};
await step("closed", () => bridge.request("level_material", { path: "/Game/L" }));
await step("hello", async () => {
  bridge.attach(socket as never);
  on.message!(JSON.stringify({ event: "hello", project: "Game", engine: "5.8", bridge: "0.1.33", projectFile: project, pid: 42 }));
  await new Promise((r) => setTimeout(r, 200));
  log.length = 0;
  return bridge.connected;
});
await step("level", () => bridge.standIn("level", "/Game/L"));
await step("levels empty", () => bridge.standIn("levels"));
await step("kept", () => bridge.keptStandIn("level", "/Game/L"));
await step("kept none", () => bridge.keptStandIn("levels"));
await step("live fails, kept answers", () => ((fail = "level"), bridge.standIn("level", "/Game/L")));
await step("fails", () => ((fail = "level"), bridge.standIn("level", "/Game/Other")));
fail = undefined;
await step("material", () => bridge.applyMaterial("/Game/L", { actor: "A", component: "", slot: "0", material: "/Game/M" }));
await step("material forgot", () => bridge.keptStandIn("level", "/Game/L"));
await step("material refused", () => ((fail = "level_material"), bridge.applyMaterial("/Game/L", { actor: "B", component: "", slot: "0", material: "/Game/M" })));
fail = undefined;
await step("move", () => bridge.moveActors("/Game/L", [{ id: "a" }]));
await step("disconnect", () => (on.close!(), bridge.connected));
await step("headless level", () => bridge.standIn("level", "/Game/L"));
await step("headless kept", () => bridge.standIn("level", "/Game/L"));
await step("headless material", () => bridge.applyMaterial("/Game/L", { actor: "A", component: "M", slot: "1", material: "/Game/M" }));
await step("headless refused", () => ((fail = "level_move"), bridge.moveActors("/Game/L", [])));
fail = undefined;
mkdirSync(join(dir, "Game", "graphs"), { recursive: true });
const { createHash } = await import("node:crypto");
writeFileSync(join(dir, "Game", "graphs", `${createHash("sha256").update("/Game/BP").digest("hex").slice(0, 24)}.json`), JSON.stringify({ graph: { graphs: [{ nodes: [{ id: "n1", title: "Begin " + "x".repeat(90) }, { id: "n2", class: "K2" }, { id: "n3" }] }] }, savedAt: "then" }));
let first = "";
await step("enqueue graph", async () => {
  const q = await bridge.enqueue({ project: "Game", path: "/Game/BP", graph: "EventGraph", ops: [{ op: "add" }] });
  first = q.id;
  return q;
});
await step("enqueue material", () => bridge.enqueue({ project: "Game", path: "/Game/L", graph: "", kind: "material", ops: [], baseAt: "x" }));
await step("files", files);
await step("unqueue", async () => [await bridge.unqueue(first), await bridge.unqueue("none"), (await bridge.queue()).length]);
rmSync(root, { recursive: true, force: true });
writeGolden("games-unreal-bridge", cases);
console.log(cases.length);
process.exit(0);
