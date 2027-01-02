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
import { kesherdKeeps, kesherdSaved, kesherdStoresChanged, startKesherdStores } from "./kesherd-stores.js";
import { OwnedFile, type OwnedName } from "./owned-file.js";
import { StudyPlans } from "./study-plans.js";
import { Study } from "./study.js";
import { kesherdData } from "./test-utils.js";
import { rmRetry } from "./test-util.js";
import { SavedPlaces } from "./travel/places.js";
import { SavedTravel } from "./travel/saved.js";
import { TravelWatches } from "./travel/watches.js";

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
    /** kesherd stops while the store is its own. */
    async stop() {
      const gone = new Promise((done) => child!.once("exit", done));
      child!.kill();
      await gone;
    },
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

/** Every JSON file under `folder`, by its path with forward slashes. */
async function files(dir: string, folder: string): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const name of (await readdir(join(dir, folder), { recursive: true, withFileTypes: true })).filter((e) => e.isFile() && e.name.endsWith(".json"))) {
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
  // Binary files, which only the app writes under either owner.
  const lecture = (await app.study.get(course.id)).lectures[0]!;
  await app.study.saveRecording(course.id, lecture.id, Buffer.alloc(2000, 7), "audio/webm");
  const recording = join(folder, "recordings", course.id, `${lecture.id}.audio`);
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
  assert.deepEqual(await readFile(recording), Buffer.alloc(2000, 7));
  const extra = await theirs.study.addLecture(course.id, { title: "with a recording", text: "made up" });
  await theirs.study.saveRecording(course.id, extra.id, Buffer.alloc(1500, 3), "audio/webm");
  const extraAudio = join(folder, "recordings", course.id, `${extra.id}.audio`);
  // While kesherd does not answer, a removal is refused and takes no recording with it.
  await k.stop();
  await assert.rejects(theirs.study.removeRecording(course.id, extra.id), /nothing was saved/);
  await assert.rejects(theirs.study.removeLecture(course.id, extra.id), /nothing was saved/);
  await assert.rejects(theirs.study.removeCourse(course.id), /nothing was saved/);
  assert.deepEqual(await readFile(extraAudio), Buffer.alloc(1500, 3));
  assert.deepEqual(await readFile(recording), Buffer.alloc(2000, 7));
  await k.give();
  await theirs.study.removeLecture(course.id, extra.id);
  await assert.rejects(readFile(extraAudio), /ENOENT/);
  const after = await all(theirs);
  assert.equal(after.courses[0]!.lectures.length, 4);
  assert.deepEqual(after.plans, []);

  await k.takeBack();
  assert.equal(await kesherdKeeps(k.dir, `course/${course.id}`), false);
  assert.deepEqual(await all(open()), after);
  assert.deepEqual(await readFile(recording), Buffer.alloc(2000, 7));
  // On again, and off: still nothing lost.
  await k.stop();
  await k.give();
  assert.deepEqual(await all(open(k.options)), after);
  await k.takeBack();
  await open().study.addFocus(course.id, 10);
  assert.equal((await open().study.get(course.id)).focus!.length, 2);
});

test("travel: app to kesherd and back loses and changes nothing", { skip, timeout: 120_000 }, async (t) => {
  const k = await setup(t, "sd-travel");
  const at = (name: string) => join(k.dir, `${name}.json`);
  const open = () => ({
    saved: new SavedTravel(at("travel-saved")),
    places: new SavedPlaces(at("travel-places")),
    watches: new TravelWatches(at("travel-watches"), { price: async () => ({ ils: 100, who: "made up" }), notify: async () => undefined, rule: () => ({ percent: 8, shekel: 150, everyHours: 6 }) }),
  });
  const all = async (o: ReturnType<typeof open>) => ({ saved: await o.saved.all(), places: await o.places.all(), watches: await o.watches.all() });
  const card = (name: string) => ({ kind: "flight", query: { from: "TLV", to: "ATH", depart: "2030-05-01" }, card: { name, price: 120, currency: "USD", out: { depart: "08:00", stops: 0 } } });
  const names = ["travel-saved", "travel-places", "travel-geocode", "travel-watches", "travel-rates", "travel-ecb-rates", "travel-flight-prices"] as const;

  const app = open();
  await app.saved.add(card("חברה 😀 \uFFFD"));
  await app.places.add([{ name: "Made-up café", city: "אתונה", note: "line\u2028two", lat: 37.9, lon: 23.7 }]);
  await app.watches.add("flight", { from: "TLV", to: "ATH", depart: "2030-05-01", adults: 1, cabin: "economy" } as never);
  // The caches are filled by searches that go out: made-up contents here, in their own shapes.
  await writeFile(at("travel-geocode"), JSON.stringify({ "a|b": { lat: 1.5, lon: -2 }, "c|d": null }));
  await writeFile(at("travel-rates"), JSON.stringify({ fetchedAt: 1, date: "2030-01-01", rates: { USD: 3.5 } }));
  await writeFile(at("travel-ecb-rates"), JSON.stringify({ fetchedAt: 1, date: "2030-01-01", rates: { USD: 1.1 } }));
  await writeFile(at("travel-flight-prices"), JSON.stringify({ v: 1, entries: { "TLV|ATH": { at: 1, options: [] } } }));
  const texts = async () => Promise.all(names.map((n) => readFile(at(n), "utf8")));
  const before = { files: await texts(), data: await all(app) };

  await k.give();
  for (const name of names) assert.equal(await kesherdKeeps(k.dir, name), true, name);
  const theirs = open();
  assert.deepEqual(await all(theirs), before.data);
  for (const [i, name] of names.entries()) assert.equal(await kesherdSaved(at(name), name, before.files[i]!), true);
  // The same bytes, but for U+FFFD, which kesherd is sent escaped: the same JSON.
  const rewritten = await texts();
  assert.deepEqual(rewritten, before.files.map((f) => f.replaceAll("\uFFFD", "\\ufffd")));
  assert.deepEqual(rewritten.map((f) => JSON.parse(f) as unknown), before.files.map((f) => JSON.parse(f) as unknown));
  // The app's own changes, now written by kesherd; two at once arrive in order; a cache over the usual 1 MB.
  await Promise.all([theirs.saved.add(card("second")), theirs.saved.add(card("third"))]);
  await theirs.places.add([{ name: "Another made-up place", city: "Rome" }]);
  await theirs.watches.setPaused((await theirs.watches.all())[0]!.id, true);
  const big = JSON.stringify({ big: "a".repeat(3_000_000) });
  assert.equal(await kesherdSaved(at("travel-geocode"), "travel-geocode", big), true);
  assert.equal(await readFile(at("travel-geocode"), "utf8"), big);
  const after = await all(theirs);
  assert.equal(after.saved.length, 3);

  await k.takeBack();
  assert.equal(await kesherdSaved(at("travel-saved"), "travel-saved", "{}"), false);
  assert.deepEqual(await all(open()), after);
  const back = open();
  await back.saved.add(card("fourth"));
  assert.equal((await open().saved.all()).length, 4);
  // Nothing else was left beside the files.
  assert.deepEqual((await readdir(k.dir)).filter((n) => n.startsWith("travel-")).sort(), names.map((n) => `${n}.json`).sort());
});

test("travel: kesherd refusing a save leaves the file as it is", { skip, timeout: 120_000 }, async (t) => {
  const k = await setup(t, "sd-travel");
  const file = join(k.dir, "travel-saved.json");
  await writeFile(file, "not json");
  await k.give();
  await assert.rejects(kesherdSaved(file, "travel-saved", "{}"), /nothing was saved/);
  assert.equal(await readFile(file, "utf8"), "not json");
});
