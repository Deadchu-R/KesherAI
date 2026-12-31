/**
 * The identity cases of the `TravelWatches` class for the Rust port (travel_watches.rs): after every step of one script,
 * the answer and the whole file, written with KESHER_GOLDEN_WRITE=1 and compared on every run.
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { TravelWatches, type Watch } from "./travel/watches.js";

// The days in the file are local ones; the fixture is UTC's.
process.env.TZ = "UTC";

const NOON = Date.UTC(2026, 10, 28, 12);
const HOUR = 3_600_000;

test("travel watches: the store's cases match the golden file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-watches-"));
  const file = join(dir, "travel-watches.json");
  const old = { id: "old", kind: "stay", query: { city: "חיפה", checkin: "2026-11-01", checkout: "2026-11-03" }, extra: { kept: [] }, paused: false, createdAt: 1, pollsToday: 0, history: [] };
  const seed = JSON.stringify({ watches: [old, { id: 5 }, { id: "nohistory" }] });
  await writeFile(file, seed);
  let now = NOON;
  const prices: Array<{ ils: number; who: string } | { error: string }> = [{ ils: 2000, who: "אל על" }, { error: "x".repeat(250) }, { ils: 1500.5, who: "w" }, { ils: 1400, who: "" }];
  const sent: string[][] = [];
  const watches = new TravelWatches(file, {
    price: async () => prices.shift() ?? { error: "no more" },
    notify: async (title, body) => void sent.push([title, body]),
    rule: () => ({ percent: 8, shekel: 150, everyHours: 6 }),
    now: () => now,
  });
  const flight = { from: "TLV", to: "ATH", depart: "2026-12-20", return: "2026-12-27" };
  const ids: string[] = [];
  const cases: unknown[] = [{ seed }];
  /** Records one step: the answer and the file, with the random ids named by their order. */
  const step = async (answer: unknown): Promise<void> => {
    let text = JSON.stringify({ answer: answer ?? null, sent: sent.splice(0), file: await readFile(file, "utf8") });
    ids.forEach((id, i) => (text = text.replaceAll(id, `id${i + 1}`)));
    cases.push(JSON.parse(text));
  };
  const add = async (w: Promise<Watch | string>): Promise<string> => {
    const made = await w;
    if (typeof made !== "string") ids.push(made.id);
    await step(made);
    return typeof made === "string" ? "" : made.id;
  };
  try {
    const a = await add(watches.add("flight", flight, 1600.5));
    const b = await add(watches.track({ kind: "flight", query: flight, when: "every 2 hours", until: "2026-12-01", dropPercent: 2.5, savedId: "s", title: "  טיסה  ".repeat(20) }));
    await add(watches.track({ kind: "flight", query: flight, when: "every 2 hours", until: "2026-01-01" }));
    await step(await watches.pollDue());
    now += 7 * HOUR;
    await step(await watches.pollDue());
    await step(await watches.runNow(a));
    await step(await watches.runNow("none"));
    await step(await watches.setTitle(a, "  שם  "));
    await step(await watches.setTitle(a, " "));
    await step(await watches.setPaused(b, true));
    await step(await watches.reschedule(b, "every 3 hours", ""));
    await step(await watches.reschedule(b, "every 3 hours", "bad"));
    await step(await watches.reschedule("none", "every 3 hours"));
    await step(await watches.remove(b));
    await step(await watches.remove(b));
    for (let i = 0; i < 8; i++) await watches.add("flight", flight);
    await step(await watches.add("flight", flight));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  // The ids of the eight watches that fill the list are random too.
  let next = ids.length;
  let all = cases.map((c) => JSON.stringify(c)).join("\n");
  for (const id of new Set(all.match(/(?<=\\"id\\": \\")[0-9a-f]{8}(?=\\")/g) ?? [])) all = all.replaceAll(id, `id${++next}`);
  const made = all.split("\n").map((l) => JSON.parse(l) as unknown);
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("travel_watches_store", made);
  assert.deepEqual(readGolden("travel_watches_store").map((c) => JSON.stringify(c)), made.map((c) => JSON.stringify(c)));
});
