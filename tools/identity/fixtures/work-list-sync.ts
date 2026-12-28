/** Golden fixtures of the work list's sync, for tests/work_list_sync.rs (UA3.3). Everything is made up. */
import { syncWorkList, WORK_LIST_EVERY_MS, type WorkListSentMap } from "../../../packages/core/src/work-list-sync.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [{ fn: "constants", o: WORK_LIST_EVERY_MS }];
let seed = 7;
const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
const one = <T>(a: readonly T[]): T => a[rand(a.length)]!;

const TITLES = ["Fix the list", "", 'a "quoted" title\\', "שלום עולם", "line\nbreak\ttab\u0001\u2028", `${"t".repeat(199)}😀end`, `${"t".repeat(198)}😀end`, "u".repeat(300), "secretword here"];
const scrub = (s: string) => s.replaceAll("secretword", "<home>");
for (let walk = 0; walk < 120; walk++) {
  const heads = new Map<string, { kind: string; id: string; deleted: boolean }>();
  const sent: WorkListSentMap = {};
  const steps: unknown[] = [];
  let now = 1_800_000_000_000;
  for (let n = 0; n < 8; n++) {
    now += 1 + rand(1e7);
    // What happened in Drive since: another computer deleted or added records.
    const changes = Array.from({ length: rand(3) }, () => ({ kind: rand(5) ? "task" : "note", id: `w-${rand(5)}${one(["", "", "-r2", "-r3"])}`, deleted: !!rand(3) }));
    for (const c of changes) heads.set(`${c.kind} ${c.id}`, c);
    const ids = [...new Set(Array.from({ length: rand(5) }, () => `w-${rand(5)}`))];
    const items = rand(9) ? ids.map((id, order) => ({ id, section: one(TITLES), status: one(["todo", "done", "doing"] as const), title: one(TITLES), text: rand(80) ? one(TITLES) : "x".repeat(7999) + "😀tail", order })) : ("off" as const);
    const refused = [...new Set(Array.from({ length: rand(3) }, () => `w-${rand(5)}${one(["", "-r2"])}`))];
    const writes: unknown[] = [];
    const log: string[] = [];
    const sync = {
      records: () => [...heads.values()].map((head) => ({ head })),
      write: async (_kind: string, rid: string, body: unknown) => {
        if (refused.includes(rid)) throw new Error(`refused ${rid} ${"e".repeat(90)}`);
        heads.set(`task ${rid}`, { kind: "task", id: rid, deleted: body === null });
        writes.push([rid, body === null ? null : JSON.stringify(body)]);
      },
    };
    const result = await syncWorkList(sync as never, sent, items, { now, scrub, log: (m) => log.push(m) });
    steps.push({ now, changes, items, refused, o: { result, writes, log, sent: Object.entries(sent) } });
  }
  cases.push({ fn: "walk", o: steps });
}
writeGolden("work-list-sync", cases);
