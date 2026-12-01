import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureGodotFrame, createGodotProject, formatGodotRun, parseGodotErrors, projectGodotText, runGodotScript, type GodotExec } from "./godot-fast.js";

const scratch = () => mkdtemp(join(tmpdir(), "kesher-godot-fast-"));

test("parseGodotErrors: script, parse, check-only and plain errors with file and line", () => {
  const text = [
    "SCRIPT ERROR: Parse Error: Identifier \"foo\" not declared in the current scope.",
    "          at: GDScript::reload (res://a.gd:12)",
    "res://b.gd:3 - Parse Error: Unexpected \"}\" in class body.",
    "ERROR: Failed to load script \"res://a.gd\" with error \"Parse error\".",
    "SCRIPT ERROR: Invalid call. Nonexistent function 'x' in base 'Node'.",
    "   at: _init (res://c.gd:5)",
    "Godot Engine v4.3.stable",
  ].join("\n");
  const e = parseGodotErrors(text);
  assert.deepEqual(e[0], { file: "res://a.gd", line: 12, message: "Identifier \"foo\" not declared in the current scope.", kind: "parse" });
  assert.deepEqual(e[1], { file: "res://b.gd", line: 3, message: "Unexpected \"}\" in class body.", kind: "parse" });
  assert.equal(e[2]?.kind, "error");
  assert.deepEqual([e[3]?.file, e[3]?.line, e[3]?.kind], ["res://c.gd", 5, "script"]);
  assert.equal(e.length, 4);
});

test("createGodotProject writes a config_version=5 project, .gitignore and imports; an existing project is refused", async () => {
  const dir = join(await scratch(), "game");
  const calls: string[][] = [];
  const exec: GodotExec = async (_exe, args) => (calls.push(args), { code: 0, out: "", timedOut: false });
  const r = await createGodotProject("godot", dir, 'My "Game"', { exec });
  assert.equal(r.ok, true);
  assert.deepEqual(calls[0], ["--headless", "--path", dir, "--import"]);
  const text = await readFile(join(dir, "project.godot"), "utf8");
  assert.match(text, /config_version=5/);
  assert.match(text, /config\/name="My Game"/);
  assert.match(await readFile(join(dir, ".gitignore"), "utf8"), /\.godot\//);
  await assert.rejects(createGodotProject("godot", dir, "x", { exec }), /already has a project\.godot/);
  await assert.rejects(createGodotProject("godot", "relative/dir", "x", { exec }), /absolute/);
  assert.match(projectGodotText("a\nb"), /config\/name="ab"/);
});

test("runGodotScript: errors found even with exit code 0; check-only flag; path confinement", async () => {
  const dir = await scratch();
  await writeFile(join(dir, "project.godot"), "config_version=5\n");
  await mkdir(join(dir, "s"), { recursive: true });
  let seen: string[] = [];
  const bad: GodotExec = async (_e, args) => ((seen = args), { code: 0, out: "SCRIPT ERROR: Parse Error: oops\n at: GDScript::reload (res://s/a.gd:2)", timedOut: false });
  const r = await runGodotScript("godot", dir, "res://s/a.gd", { checkOnly: true, exec: bad });
  assert.equal(r.ok, false);
  assert.deepEqual(seen, ["--headless", "--path", dir, "--check-only", "-s", "res://s/a.gd"]);
  assert.equal(formatGodotRun(r), "res://s/a.gd:2: oops");
  const good: GodotExec = async () => ({ code: 0, out: "hello", timedOut: false });
  assert.equal((await runGodotScript("godot", dir, "res://s/a.gd", { exec: good })).ok, true);
  await assert.rejects(runGodotScript("godot", dir, "res://../x.gd", { exec: good }), /res:\/\//);
  await assert.rejects(runGodotScript("godot", dir, "C:/x.gd", { exec: good }), /res:\/\//);
  const slow: GodotExec = async () => ({ code: 1, out: "", timedOut: true });
  assert.match(formatGodotRun(await runGodotScript("godot", dir, "res://s/a.gd", { exec: slow })), /did not finish/);
});

test("captureGodotFrame: Movie Maker args (no --headless), the last frame is returned, bad paths are refused", async () => {
  const dir = await scratch();
  await writeFile(join(dir, "project.godot"), "config_version=5\n");
  let seen: string[] = [];
  const exec: GodotExec = async (_exe, args) => {
    seen = args;
    await writeFile(join(dir, "shot00000000.png"), "a");
    await writeFile(join(dir, "shot00000001.png"), "b");
    return { code: 0, out: "", timedOut: false };
  };
  const r = await captureGodotFrame("godot", dir, "res://main.tscn", join(dir, "shot.png"), { exec });
  assert.equal(r.ok, true);
  assert.equal(r.png, join(dir, "shot00000001.png"));
  assert.ok(!seen.includes("--headless") && seen.includes("--write-movie") && seen.includes("--quit-after") && seen.at(-1) === "res://main.tscn");
  const none = await captureGodotFrame("godot", dir, "res://main.tscn", join(dir, "nope.png"), { exec: async () => ({ code: 0, out: "", timedOut: false }) });
  assert.equal(none.ok, false);
  await assert.rejects(captureGodotFrame("godot", dir, "res://../x.tscn", join(dir, "a.png"), { exec }));
  await assert.rejects(captureGodotFrame("godot", dir, "res://a.tscn", "rel.png", { exec }));
});
