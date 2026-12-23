/** Golden fixtures of the Unreal queue's sync, open and closed, for tests/games_unreal_sync.rs (K141). */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { UnrealBridge } from "../../../packages/core/src/unreal-bridge.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const root = realpathSync(mkdtempSync(join(tmpdir(), "sync-")));
const project = join(root, "Game.uproject");
writeFileSync(project, "{}");
const dir = join(root, "unreal");
const put = (file: string, body: string) => (mkdirSync(dirname(file), { recursive: true }), writeFileSync(file, body));
put(join(dir, "last.json"), JSON.stringify({ last: "Game", projectFile: project }));
// An asset saved in Unreal long after the change was read: a clash.
put(join(root, "Content", "Clash.uasset"), "x");
utimesSync(join(root, "Content", "Clash.uasset"), 1_800_000_000, 1_800_000_000);
const edit = (id: string, extra: Record<string, unknown>) => ({ project: "Game", path: "/Game/BP", graph: "EventGraph", ops: [{ op: "add", id }], ...extra, id, at: "2026-01-01T00:00:00.000Z" });
const queue = [
  edit("a", {}),
  edit("b", {}),
  edit("c", { kind: "create", path: "/Game/New", ops: [], parent: "Pawn" }),
  edit("d", { kind: "material", path: "/Game/L", graph: "", ops: [{ op: "material", actor: "A", slot: 1, material: "/Game/M" }] }),
  edit("e", { path: "/Game/Clash", baseAt: "2026-01-01T00:00:00.000Z" }),
  edit("f", { path: "/Game/Held", ops: [{ op: "collapse" }] }),
  edit("g", { path: "/Game/Held" }),
  edit("h", { path: "/Game/Skip", decision: "skip" }),
  edit("i", { project: "Other" }),
  edit("j", { path: "/Game/Bad" }),
  edit("k", { kind: "vfx", path: "/Game/Fx", ops: [{ name: "boom" }] }),
];
put(join(dir, "queue.json"), JSON.stringify(queue));
const graph = { graphs: [{ name: "EventGraph", nodes: [{ id: "n1", class: "K", title: "Print String\nTarget" }, { id: "n2", class: "K", title: "Delay" }, { id: "n3", class: "EdGraphNode_Comment", title: "Print String comment" }] }] };
const compiled = { ok: true, nodes: [{ node: "n2", severity: "warning", text: "slow" }, { graph: "x" }], messages: [{ severity: "error", text: "Print String has no input" }, { severity: "note", text: "very slow now" }, { text: "" }] };
const log: string[] = [];
const mask = (s: string) => s.split(root).join("ROOT").replace(/"(at|savedAt)":"(?!2026-01-01)[^"]+"/g, '"$1":"NOW"');
const bridge = new UnrealBridge(dir);
bridge.scheduleSync = () => undefined;
bridge.setHeadless(async (_file, commands) => {
  log.push(mask(JSON.stringify(commands)));
  return commands.map((c) => (c.path === "/Game/Bad" && c.cmd === "apply" ? { ok: false } : { ok: true, result: c.cmd === "graph" ? graph : c.cmd === "compile" ? compiled : {} }));
});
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
const done = await bridge.syncNow();
cases.push({ fn: "headless", queue, compiled, graph, done: [done.applied, done.failed], log: [...log], files: files() });
const decided = [await bridge.decide("e", "mine"), await bridge.decide("j", "engine"), await bridge.decide("none", "mine")];
cases.push({ fn: "decide", decided, files: files() });
rmSync(root, { recursive: true, force: true });
writeGolden("games-unreal-sync", cases);
console.log(cases.length);
process.exit(0);
