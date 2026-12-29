import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { KesherdPortOptions } from "./kesherd-port.js";
import { MemoryStore } from "./memory-store.js";
import { OwnedFile, type OwnedName } from "./owned-file.js";
import { Personas } from "./personas.js";
import { StudyPlans } from "./study-plans.js";
import { Study } from "./study.js";
import { kesherdData, kesherdChild, removeAfterKesherd, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

async function folder(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "kesherd owned "));
  t.after(() => removeAfterKesherd(dir));
  return dir;
}

const options = (port: number, more: Partial<KesherdPortOptions> = {}): (() => KesherdPortOptions) => () => ({ enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN }, ...more });

/** Adds a name to a list kept in the file. */
const add = (f: OwnedFile, name: string) => f.update((text) => ({ text: JSON.stringify([...(JSON.parse(text ?? "[]") as string[]), name]), result: undefined }));
const listed = async (f: OwnedFile) => (JSON.parse((await f.read()) ?? "[]") as string[]).sort();
const names = Array.from({ length: 30 }, (_, i) => `n${String(i).padStart(2, "0")}`);

test("an owned file: changes at once all stay, and a damaged file is kept aside", async (t) => {
  const dir = await folder(t);
  const file = join(dir, "personas.json");
  await writeFile(file, "[1,");
  const owned = new OwnedFile(file, "personas");
  await Promise.all(names.map((n) => add(owned, n)));
  assert.deepEqual(await listed(owned), names);
  const aside = (await readdir(dir)).find((n) => n.startsWith("personas.json.damaged-"))!;
  assert.equal(await readFile(join(dir, aside), "utf8"), "[1,");
  assert.equal((await readdir(dir)).length, 2, "no lock or temporary file left");
});

test("an owned file: the app writes only when kesherd surely did not", async (t) => {
  const file = join(await folder(t), "personas.json");
  await writeFile(file, '["kept"]');
  const answering = (post: () => Promise<Response>) =>
    new OwnedFile(file, "personas", options(1, { fetch: async (_url, init) => (init?.method === "POST" ? post() : new Response(JSON.stringify({ text: '["kept"]' }))) }));
  const silent = answering(async () => {
    throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
  });
  await assert.rejects(add(silent, "other"), /not known/);
  assert.equal(await readFile(file, "utf8"), '["kept"]');

  // Declined, or always "changed": nothing was written by kesherd, so the app writes it, once.
  await add(answering(async () => new Response("{}", { status: 503 })), "declined");
  await add(answering(async () => new Response("{}", { status: 409 })), "changed");
  assert.deepEqual(await listed(new OwnedFile(file, "personas")), ["changed", "declined", "kept"]);
});

test("courses: a change made during a model call stays, and a removed course stays removed", async (t) => {
  const dir = join(await folder(t), "study");
  let release: (text: string) => void = () => undefined;
  let asked: () => void = () => undefined;
  const slow = () => ({
    turn: () => {
      asked();
      return new Promise<{ text: string }>((done) => (release = (text) => done({ text })));
    },
  });
  const study = new Study(dir, slow as never);
  const course = await study.addCourse("Biology");
  const lecture = await study.addLecture(course.id, { title: "Cells", text: "A cell makes ATP in its mitochondria." });
  const begun = () => new Promise<void>((done) => (asked = done));

  let at = begun();
  const overview = study.audioOverview(course.id, lecture.id);
  await at;
  await study.renameCourse(course.id, "Cell biology");
  await study.updateLecture(course.id, lecture.id, { notes: "mine" });
  release("A talk.");
  assert.equal((await overview).notes, "mine");
  const kept = await new Study(dir, () => undefined).get(course.id);
  assert.deepEqual([kept.course.name, kept.lectures[0]!.notes, kept.lectures[0]!.audio], ["Cell biology", "mine", "A talk."]);

  at = begun();
  const late = study.audioOverview(course.id, lecture.id);
  await at;
  await study.removeCourse(course.id);
  release("Too late.");
  await assert.rejects(late, /No such course/);
  assert.deepEqual((await readdir(dir)).sort(), ["_activity.json", "_removed.json"]);

  // A damaged course file is not written over.
  const damaged = "0f8fad5b-d9cb-469f-a165-70867728950e";
  await writeFile(join(dir, `${damaged}.json`), "{\"course");
  await assert.rejects(study.renameCourse(damaged, "x"), /No such course/);
  await study.sync([{ course: { id: damaged, name: "phone", createdAt: 1 } }], []);
  assert.equal(await readFile(join(dir, `${damaged}.json`), "utf8"), "{\"course");
});

// Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it).
test("owned files: kesherd and the app write one file at once and lose nothing", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const dir = await folder(t);
  await mkdir(join(dir, "study"));
  const port = await freePort();
  const child = kesherdChild(spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir)) }, stdio: "ignore" }));
  t.after(() => stopChild(child));
  let wrote = 0;
  const counted: typeof fetch = async (url, init) => {
    const r = await fetch(url, init);
    if (r.status === 200 && init?.method === "POST") wrote++;
    return r;
  };
  const make = (name: OwnedName, path: string, through: boolean, mode?: number) => new OwnedFile(join(dir, path), name, through ? options(port, { fetch: counted }) : undefined, dir, mode);
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://127.0.0.1:${port}/`).catch(() => undefined)) break;
    await new Promise((r) => setTimeout(r, 50));
  }

  const theirs = make("personas", "personas.json", true);
  const ours = make("personas", "personas.json", false);
  await Promise.all(names.map((n, i) => add(i % 2 ? theirs : ours, n)));
  assert.ok(wrote > 0, "kesherd did its part");
  assert.deepEqual(await listed(theirs), names);
  assert.deepEqual(await listed(ours), names);

  // A file in a subfolder, private.
  await add(make("study-grades", "study/_grades.json", true, 0o600), "a");
  if (process.platform !== "win32") assert.equal((await stat(join(dir, "study", "_grades.json"))).mode & 0o777, 0o600);
  assert.deepEqual(await readdir(join(dir, "study")), ["_grades.json"]);

  // The memory, through both.
  const file = join(dir, "memory.json");
  const memory = new MemoryStore(file);
  memory.useKesherd(options(port, { fetch: counted }));
  wrote = 0;
  const topic = await memory.add({ topic: "עבודה", text: "אני בונה משחקים 😀", source: "you" });
  await memory.add({ topic: "Work", text: "uses Unity", source: "auto" });
  await memory.settings({ paused: true });
  await memory.editFact(topic.id, 0, "");
  assert.equal(wrote, 4, "kesherd wrote each change");
  assert.deepEqual(await new MemoryStore(file).data(), await memory.data());
  assert.equal((await memory.data()).topics.length, 1);
  assert.deepEqual((await readdir(dir)).sort(), ["kesherd", "memory.json", "personas.json", "study"]); // "kesherd" is its own folder

  // Personas: one saved through kesherd and one by the app alone, both stay.
  const personas = new Personas(join(dir, "people.json"));
  assert.equal((await personas.list()).length, 0);
  const through = new Personas(join(dir, "personas.json"));
  await writeFile(join(dir, "personas.json"), "[]");
  through.useKesherd(options(port, { fetch: counted }));
  wrote = 0;
  const first = await through.save({ name: "אלף", instructions: "x" });
  await new Personas(join(dir, "personas.json")).save({ name: "bet", instructions: "y" });
  await through.save({ id: first.id, name: "gimel", instructions: "z", params: { temperature: 0.7 } });
  assert.equal(wrote, 2);
  assert.deepEqual((await through.list()).map((p) => p.name), ["bet", "gimel"]);
  assert.equal(through.get(first.id)?.name, "gimel");
  await through.remove(first.id);
  assert.deepEqual((await through.list()).map((p) => p.name), ["bet"]);
  await writeFile(join(dir, "personas.json"), JSON.stringify(names));

  // Courses: kesherd writes each change, and a second copy of the app sees it.
  const courses = new Study(join(dir, "study"), () => undefined);
  courses.kesherd = options(port, { fetch: counted });
  const other = new Study(join(dir, "study"), () => undefined);
  wrote = 0;
  const course = await courses.addCourse("אנטומיה 😀");
  await Promise.all([courses.addCard(course.id, { front: "a", back: "b" }), other.addCard(course.id, { front: "c", back: "d" }), courses.addFocus(course.id, 5)]);
  assert.ok(wrote >= 2, `kesherd wrote ${wrote}`);
  assert.equal((await courses.get(course.id)).cards.length, 2);
  assert.equal((await other.get(course.id)).focus?.length, 1);
  await courses.removeCourse(course.id);
  await assert.rejects(other.get(course.id), /No such course/);
  await rm(join(dir, "study", "_removed.json"));

  // The study plan files: kesherd writes, the app alone reads the same.
  const study = new Study(join(dir, "study"), () => undefined);
  study.kesherd = options(port, { fetch: counted });
  wrote = 0;
  await Promise.all([study.logActivity("quizzes", 1), study.logActivity("videos", 2)]);
  await study.setGoal({ on: true, remind: "18:00" });
  await study.setPrefs({});
  await study.setEnergy("low");
  await study.setGrades({});
  await study.setRecordingSettings({ keep: false });
  await new StudyPlans(join(dir, "study", "plans.json"), study.kesherd).put({ id: "p", title: "t", course: "c", due: Date.now() + 1000, steps: [], createdAt: 1 });
  assert.ok(wrote >= 8, `kesherd wrote ${wrote}`);
  const alone = new Study(join(dir, "study"), () => undefined);
  assert.equal((await alone.activity()).length, 2);
  assert.deepEqual([(await alone.goal()).remind, (await alone.recordingSettings()).keep, (await alone.energy()) !== undefined], ["18:00", false, true]);
  assert.equal((await new StudyPlans(join(dir, "study", "plans.json")).list()).length, 1);
  if (process.platform !== "win32") assert.equal((await stat(join(dir, "study", "_grades.json"))).mode & 0o777, 0o600);

  // kesherd stops: the app carries on.
  child.kill();
  await new Promise((done) => child.once("exit", done));
  await add(theirs, "after");
  assert.equal((await listed(ours)).length, 31);
});
