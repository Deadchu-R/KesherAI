import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDesignSubmission, type DesignSubmission } from "@kesher/shared";
import { DesignProposals } from "./design-proposals.js";

// The list is polled every 20 s by the Designs canvas (200+ designs): each proposal.json is read once, then kept.

let n = 0;
function sub(screen: string): DesignSubmission {
  n++;
  const r = parseDesignSubmission({ title: `KesherAI-D#r-20261208-${n} ${screen}`, screen, kind: "change", html: `<main>${screen} ${n}</main>`, notes: "x", task_id: `r-20261208-${n}` });
  assert.ok(r.ok);
  return r.value;
}

test("the list reads each proposal.json once, follows the store's own writes and drops removed folders", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-dcache-"));
  try {
    let t = Date.parse("2026-12-08T09:00:00Z");
    const store = new DesignProposals({ dir, now: () => (t += 60_000), defaultPublishDir: join(dir, "publish") });
    const [a] = await store.add(sub("Usage"));
    const [b] = await store.add(sub("Models"));
    await store.idle();
    assert.equal((await store.list()).length, 2);

    // A second list does not open the files again: a file broken on disk after the first read changes nothing.
    const file = join(dir, a!, "proposal.json");
    const saved = await readFile(file, "utf8");
    await writeFile(file, "not json");
    assert.equal((await store.list()).find((p) => p.id === a)?.state, "new");
    await writeFile(file, saved);

    // The store's own write is seen at once.
    await store.decide(a!, "rejected");
    assert.equal((await store.list()).find((p) => p.id === a)?.state, "rejected");
    assert.equal(JSON.parse(await readFile(file, "utf8")).state, "rejected");

    // Each reader gets its own object.
    const one = (await store.list())[0]!;
    one.title = "changed by a caller";
    assert.notEqual((await store.list())[0]!.title, "changed by a caller");

    // A folder removed from outside leaves the list (and the cache).
    await rm(join(dir, b!), { recursive: true, force: true });
    assert.deepEqual((await store.list()).map((p) => p.id), [a]);
    assert.equal(await store.read(b!), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
