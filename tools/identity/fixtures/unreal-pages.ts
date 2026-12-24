/** Golden fixtures of the Blueprint page's side of the bridge, for tests/games_unreal_pages.rs (K141). */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UnrealBridge } from "../../../packages/core/src/unreal-bridge.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const root = realpathSync(mkdtempSync(join(tmpdir(), "pages-")));
writeFileSync(join(root, "Game.uproject"), "{}");
const bridge = new UnrealBridge(join(root, "unreal"));
bridge.scheduleSync = () => undefined;
const mask = (s: string) => s.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "ID").replace(/new-[0-9a-f]{8}/g, "new-ID").replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "NOW");

const answers: Record<string, unknown> = {
  list: { blueprints: [{ path: "/Game/b_two.b_two", name: "b_two", parent: "Actor" }, { path: "/Game/BP_One.BP_One", name: "BP_One" }, { path: "/Game/Apple.Apple", name: "Apple", parent: "Pawn" }] },
  graph: { path: "/Game/BP_One.BP_One", name: "BP_One", graphs: [] },
  create: {},
};
let refuse = "";
const on: Record<string, (x?: unknown) => void> = {};
const socket = {
  readyState: 1,
  on: (event: string, fn: (x?: unknown) => void) => void (on[event] = fn),
  close: () => undefined,
  send: (text: string) => {
    const m = JSON.parse(text) as { id: string; cmd: string };
    queueMicrotask(() => on.message!(JSON.stringify(refuse === m.cmd ? { id: m.id, ok: false, error: "Unknown command" } : { id: m.id, ok: true, result: answers[m.cmd] ?? {} })));
  },
};
const step = async (name: string, fn: () => unknown) => {
  let said: unknown;
  try {
    said = (await fn()) ?? null;
  } catch (e) {
    said = `error: ${(e as Error).message}`;
  }
  cases.push({ name, said: mask(JSON.stringify(said)) });
};
await step("list unknown", () => bridge.list());
await step("graph unknown", () => bridge.graph("/Game/X.X"));
await step("close closed", () => bridge.closeEditor(true));
await step("hello", async () => {
  bridge.attach(socket as never);
  on.message!(JSON.stringify({ event: "hello", project: "Game", engine: "5.8", bridge: "0.1.33", projectFile: join(root, "Game.uproject") }));
  await new Promise((r) => setTimeout(r, 200));
  return bridge.connected;
});
await step("list live", () => bridge.list());
await step("graph live", () => bridge.graph("/Game/BP_One.BP_One"));
await step("create live", () => bridge.createBlueprint("BP_New", "Game/Things/", "Actor"));
for (const [name, folder, parent] of [["x", "/Game", "Actor"], ["1ab", "/Game", "Actor"], ["BP_A", "/Other", "Actor"], ["BP_A", "/Game/a b", "Actor"], ["BP_A", "/Game", "A B"]]) await step("create bad", () => bridge.createBlueprint(name!, folder!, parent!));
await step("close unknown", () => ((refuse = "close_editor"), bridge.closeEditor(false)));
refuse = "";
await step("disconnect", () => (on.close!(), bridge.connected));
await step("list closed", () => bridge.list());
await step("create closed", () => bridge.createBlueprint("BP_Later", "\\Game\\Later", "UserWidget"));
await step("create again", () => bridge.createBlueprint("BP_Later", "/Game/Later", "UserWidget"));
await step("list pending", () => bridge.list());
await step("graph made", () => bridge.graph("/Game/Later/BP_Later.BP_Later"));
await step("graph saved", () => bridge.graph("/Game/BP_One.BP_One"));
await step("saved only", () => bridge.savedGraph("/Game/BP_One.BP_One"));
await step("saved none", () => bridge.savedGraph("/Game/None.None"));
await step("graph none", () => bridge.graph("/Game/None.None"));
// The page's changes with Unreal closed, on the Blueprint that waits to be made.
const later = "/Game/Later/BP_Later.BP_Later";
const ops = [
  { op: "add_variable", name: "Health", type: "float" },
  { op: "add", type: "event", event: "BeginPlay", ref: "begin" },
  { op: "add", type: "call", function: "PrintString", ref: "say", x: 300 },
  { op: "connect", from: { node: "begin", pin: "then" }, to: { node: "say", pin: "execute" } },
  { op: "delete", node: "nothing" },
];
await step("edit unsaved", () => bridge.enqueueEdit("/Game/None.None", "EventGraph", []));
await step("edit", () => bridge.enqueueEdit(later, "EventGraph", ops as never));
cases.push({ ...(cases.pop() as object), ops });
await step("graph edited", () => bridge.graph(later));
await step("redo", () => bridge.undoQueued(later, true));
await step("undo", () => bridge.undoQueued(later));
await step("graph undone", () => bridge.graph(later));
await step("redo again", () => bridge.undoQueued(later, true));
await step("undo again", () => bridge.undoQueued(later));
writeFileSync(join(root, "unreal", "queue.json"), JSON.stringify([]));
await step("graph gone", () => bridge.graph("/Game/Later/BP_Later.BP_Later"));
rmSync(root, { recursive: true, force: true });
writeGolden("games-unreal-pages", cases);
console.log(cases.length);
process.exit(0);
