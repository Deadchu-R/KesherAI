/** Golden fixtures of the game checkpoints store, for tests/games_checkpoints.rs (K146). */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { GameCheckpoints, pruneList } from "../../../packages/core/src/game-checkpoints.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const at = (days: number) => new Date(Date.UTC(2026, 0, 30) - days * 86_400_000).toISOString();
const file = (blob: string | undefined, size: number) => ({ rel: "a", size, ...(blob ? { blob } : {}) });
const list = [
  { id: "1", at: at(40), files: [file("x", 10)] },
  { id: "2", at: at(5), files: [file("y", 700_000), file("z", 500_000)] },
  { id: "3", at: at(4), files: [file("y", 700_000), file(undefined, 0)] },
  { id: "4", at: at(1), files: [file("w", 2_000_000)] },
  { id: "5", at: "broken", files: [] },
];
for (const limits of [{ days: 30, maxMB: 4096 }, { days: 30, maxMB: 1 }, { days: 30, maxMB: 3 }, { days: 0, maxMB: 0 }, { days: 100, maxMB: 3 }])
  cases.push({ fn: "prune", limits, list, now: Date.UTC(2026, 0, 30), out: pruneList(list as never, limits, Date.UTC(2026, 0, 30)).map((c) => c.id) });

const root = realpathSync(mkdtempSync(join(tmpdir(), "checkpoints-")));
const project = join(root, "game");
const put = (rel: string, body: string) => {
  mkdirSync(dirname(join(project, rel)), { recursive: true });
  writeFileSync(join(project, rel), body);
};
put("a.cs", "one\n");
put("b/c.bin", "x\0y");
const store = new GameCheckpoints(() => join(root, "store"));
const meta = { engine: "unity" as const, project, name: "game", source: "chat" as const, label: "Add jump " + "x".repeat(250), group: "g1", chatId: "c1" };
const mask = (s: string) => s.split(root).join("ROOT").replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "ID").replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "NOW");
const step = (name: string, out: unknown) => cases.push({ fn: "step", name, out: mask(JSON.stringify(out)) });
const first = (await store.capture(meta, ["a.cs", "new.txt", "../out", "a.cs", "b/c.bin"]))!;
step("capture", [first.created, first.checkpoint]);
put("a.cs", "two\n");
put("new.txt", "made");
const again = (await store.capture(meta, ["a.cs"]))!;
step("again", [again.created, again.checkpoint]);
step("index", readFileSync(join(root, "store", "index.json"), "utf8"));
for (const rel of ["a.cs", "new.txt", "b/c.bin", "none"]) step(`compare ${rel}`, await store.compare(first.checkpoint.id, rel).catch((e: Error) => e.message));
step("usage", [(await store.usage()).checkpoints, (await store.usage()).bytes]);
const r = await store.restore(first.checkpoint.id);
step("restore", [r.restored, r.skipped, r.before]);
step("files", [readFileSync(join(project, "a.cs"), "utf8"), await store.compare(first.checkpoint.id, "new.txt")]);
step("list", [(await store.list(project)).map((c) => c.source), (await store.list(join(root, "other"))).length]);
rmSync(root, { recursive: true, force: true });
writeGolden("games-checkpoints", cases);
console.log(cases.length);
