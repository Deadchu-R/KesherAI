/**
 * Round trips of the data stores against a built kesherd (KESHERD_BIN=<path to the program>; skipped without it): the
 * app writes made-up data, kesherd takes the store and writes it, and the app takes it back. Nothing is lost or changed.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { KesherdPortOptions } from "./kesherd-port.js";
import { kesherdKeeps, kesherdStoresChanged, startKesherdStores } from "./kesherd-stores.js";
import { OwnedFile, type OwnedName } from "./owned-file.js";
import { StudyPlans } from "./study-plans.js";
import { Study } from "./study.js";
import { kesherdData } from "./test-utils.js";
import { rmRetry } from "./test-util.js";

const TOKEN = "test-token-0123456789";
const skip = !process.env.KESHERD_BIN;

/** A data folder, and a way to start a kesherd that the settings give one store. */
async function setup(t: TestContext, store: string) {
  const dir = await mkdtemp(join(tmpdir(), "kesherd round trip "));
  const probe = createServer();
  await new Promise<void>((done) => probe.listen(0, "127.0.0.1", done));
  const { port } = probe.address() as { port: number };
  probe.close();
  const options = (): KesherdPortOptions => ({ enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN } });
  let owners: Record<string, string> = {};
  let child: ReturnType<typeof spawn> | undefined;
  t.after(async () => {
    child?.kill();
    await rmRetry(dir);
  });
  const settings = () => ({ enabled: true, owners });
  return {
    dir,
    options,
    /** The switch on, as at an app start. */
    async give() {
      owners = { [store]: "kesherd" };
      await writeFile(join(dir, "config.json"), JSON.stringify({ kesherd: settings() }));
      child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir)) }, stdio: "ignore" });
      await startKesherdStores({ settings, kesherd: options, dataDir: dir, waitMs: 1000 });
    },
    /** The switch off, as at the next save. */
    async takeBack() {
      owners = {};
      await writeFile(join(dir, "config.json"), JSON.stringify({ kesherd: settings() }));
      await kesherdStoresChanged(dir);
    },
  };
}

/** Every file under `folder`, by its path with forward slashes. */
async function files(dir: string, folder: string): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const name of (await readdir(join(dir, folder), { recursive: true, withFileTypes: true })).filter((e) => e.isFile())) {
    const path = join(name.parentPath, name.name);
    found[path.slice(dir.length + 1).replaceAll("\\", "/")] = await readFile(path, "utf8");
  }
  return found;
}

test("study: app to kesherd and back loses and changes nothing", { skip, timeout: 120_000 }, async (t) => {
  const k = await setup(t, "sd-study");
  const folder = join(k.dir, "study");
  const open = (kesherd?: () => KesherdPortOptions) => {
    const study = new Study(folder, () => undefined as never);
    if (kesherd) study.kesherd = kesherd;
    return { study, plans: new StudyPlans(join(folder, "plans.json"), kesherd) };
  };
  const all = async (o: ReturnType<typeof open>) => ({
    courses: await Promise.all((await o.study.list()).map((c) => o.study.get(c.id))),
    goal: await o.study.goal(),
    grades: await o.study.grades(),
    timetable: await o.study.timetable(),
    energy: await o.study.energy(),
    activity: await o.study.activity(),
    plans: await o.plans.list(),
  });

  const app = open();
  const course = await app.study.addCourse("פרמקולוגיה 😀");
  await app.study.addLecture(course.id, { title: "אינסולין", text: "אינסולין מוריד סוכר בדם. Odd: \uFFFD \u2028 \"quoted\"", date: "2026-03-01" });
  await app.study.addFocus(course.id, 25);
  const gone = await app.study.addCourse("Made up, removed");
  await app.study.removeCourse(gone.id);
  await app.study.setGoal({ on: true, targets: { minutes: 30 }, remind: "18:30" });
  await app.study.setGrades({ courses: [] });
  await app.study.setTimetable({ classes: [] });
  await app.study.setEnergy("ok", Date.parse("2026-03-01T10:00:00Z"));
  await app.plans.put({ id: "made-up", title: "עבודה", course: "Made up", due: Date.now() + 86_400_000, createdAt: 1, steps: [{ date: "2026-03-01", minutes: 20, text: "read", done: false }] });
  const before = { files: await files(k.dir, "study"), data: await all(app) };

  await k.give();
  const theirs = open(k.options);
  assert.equal(await kesherdKeeps(k.dir, `course/${course.id}`), true);
  assert.deepEqual(await all(theirs), before.data);
  // Every file written by kesherd, with the same content: the same bytes.
  for (const path of Object.keys(before.files)) {
    const name = path.slice("study/".length, -".json".length);
    const owned = new OwnedFile(join(k.dir, path), (name.startsWith("_") ? `study-${name.slice(1)}` : name === "plans" ? "study-plans" : `course/${name}`) as OwnedName, k.options, k.dir, undefined, true);
    await owned.update((text) => ({ text: text!.replaceAll("\uFFFD", "\\ufffd"), result: undefined }));
  }
  const rewritten = await files(k.dir, "study");
  assert.deepEqual(Object.keys(rewritten), Object.keys(before.files));
  assert.deepEqual(await all(theirs), before.data);
  // Without the switch's own write, kesherd takes the app's writes: a course over the usual 1 MB, a new one, a removal.
  for (let i = 0; i < 3; i++) await theirs.study.addLecture(course.id, { title: `big ${i}`, text: "א".repeat(300_000) });
  const added = await theirs.study.addCourse("made by kesherd");
  await theirs.study.setGoal({ phone: true });
  await theirs.plans.remove("made-up");
  await theirs.study.removeCourse(added.id);
  const after = await all(theirs);
  assert.equal(after.courses[0]!.lectures.length, 4);
  assert.deepEqual(after.plans, []);

  await k.takeBack();
  assert.equal(await kesherdKeeps(k.dir, `course/${course.id}`), false);
  assert.deepEqual(await all(open()), after);
  await open().study.addFocus(course.id, 10);
  assert.equal((await open().study.get(course.id)).focus!.length, 2);
});
