import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore } from "./memory-store.js";

test("recall tracks included facts and guards edits to older memory files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-memory-"));
  try {
    const file = join(dir, "memory.json");
    const at = "2026-01-01T00:00:00.000Z";
    await writeFile(file, JSON.stringify({ topics: [{
      id: "general", title: "Preferences", updatedAt: at,
      facts: [
        { text: "Prefers short answers", at, source: "you" },
        { text: "Likes examples", at, source: "you" },
      ],
    }] }));
    const m = new MemoryStore(file);
    const project = await m.add({ topic: "Project", text: "Use tabs for indentation", project: "one", source: "you" });
    const ids: string[] = [];
    const otherPrompt = await m.promptFor("two", ids);
    assert.match(otherPrompt, /Prefers short answers/);
    assert.doesNotMatch(otherPrompt, /Use tabs/);
    const [first, second] = (await m.data()).topics[0]!.facts;
    assert.deepEqual(ids, [first!.id, second!.id]);
    await m.settings({ isolate: { project: "one", on: true } });
    ids.length = 0;
    assert.match(await m.promptFor("one", ids), /Use tabs/);
    assert.deepEqual(ids, [project.facts[0]!.id]);
    await m.settings({ paused: true });
    ids.length = 0;
    assert.equal(await m.promptFor("one", ids), "");
    assert.deepEqual(ids, []);

    const reopened = new MemoryStore(file);
    await reopened.editFact("general", 0, "");
    await assert.rejects(reopened.editFact("general", 0, "Prefers detailed answers", first), /changed/);
    await reopened.editFact("general", 0, "Likes concise examples", second);
    assert.deepEqual((await reopened.data()).topics[0]!.facts.map((f) => [f.id, f.text]), [[second!.id, "Likes concise examples"]]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the monthly recap is opt-in, hides while paused and after this month's dismiss; merge and move save", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-memory-"));
  try {
    const m = new MemoryStore(join(dir, "memory.json"));
    await m.add({ topic: "Work", text: "Makes games in Unreal", source: "you" });
    await m.add({ topic: "Job", text: "Looking for a Unity role", source: "auto" });
    assert.deepEqual(await m.recap(), []);
    await m.settings({ recap: true });
    assert.equal((await m.recap()).length, 2);
    await m.settings({ paused: true });
    assert.deepEqual(await m.recap(), []);
    await m.settings({ paused: false });
    await m.dismissRecap();
    assert.deepEqual(await m.recap(), []);
    // Next month's card shows again (a day ahead stays inside the 30 days when it is still this month's last day).
    const tomorrow = new Date(Date.now() + 86_400_000);
    assert.equal((await m.recap(tomorrow)).length, tomorrow.getMonth() === new Date().getMonth() ? 0 : 2);
    const d = await m.data();
    const [work, job] = [d.topics.find((t) => t.title === "Work")!, d.topics.find((t) => t.title === "Job")!];
    await m.moveFact(job.id, 0, { title: "Career" });
    assert.ok((await m.data()).topics.some((t) => t.title === "Career"));
    const career = (await m.data()).topics.find((t) => t.title === "Career")!;
    await m.mergeTopic(career.id, work.id);
    const again = await new MemoryStore(join(dir, "memory.json")).data();
    assert.deepEqual(again.topics.map((t) => [t.title, t.facts.length]), [["Work", 2]]);
    assert.equal(again.recap, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
