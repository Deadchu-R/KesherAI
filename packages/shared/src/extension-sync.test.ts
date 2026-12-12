import { test } from "node:test";
import assert from "node:assert/strict";
import { buildExtensionSnapshot, parseExtensionSnapshot, PATH_PLACEHOLDER, shareableGitAddress, stripMachinePaths, type ExtensionSyncInput } from "./extension-sync.js";

const P = PATH_PLACEHOLDER;

test("stripMachinePaths removes drive, UNC, file://, home and ~ paths and keeps portable ones", () => {
  assert.equal(stripMachinePaths("Read C:\\Users\\roee\\notes.md now"), `Read ${P} now`);
  assert.equal(stripMachinePaths("open D:/Games/proj/a.uproject"), `open ${P}`);
  assert.equal(stripMachinePaths("share \\\\nas\\media\\x.mp4"), `share ${P}`);
  assert.equal(stripMachinePaths("see file:///home/me/a.txt"), `see ${P}`);
  assert.equal(stripMachinePaths("cat /Users/roee/.ssh/config and /home/me/x"), `cat ${P} and ${P}`);
  assert.equal(stripMachinePaths("edit ~/dev/app.ts"), `edit ${P}`);
  assert.equal(stripMachinePaths('cfg="/tmp/kesher/a.json"'), `cfg="${P}"`);
  const keep = "Run ${CLAUDE_PLUGIN_ROOT}/scripts/x.sh on src/index.ts, see https://example.com/docs/a and a/b ratio 3/4.";
  assert.equal(stripMachinePaths(keep), keep);
});

test("shareableGitAddress drops credentials and refuses local addresses", () => {
  assert.equal(shareableGitAddress("https://user:secret@github.com/o/r.git?x=1"), "https://github.com/o/r.git");
  assert.equal(shareableGitAddress("git@github.com:o/r.git"), "git@github.com:o/r.git");
  assert.equal(shareableGitAddress("o/r"), "o/r");
  assert.equal(shareableGitAddress("file:///C:/repos/plugin"), undefined);
  assert.equal(shareableGitAddress("C:\\repos\\plugin"), undefined);
});

const input: ExtensionSyncInput = {
  extensions: [
    {
      id: "files",
      name: "files",
      displayName: "Files",
      version: "1.0.0",
      description: "Reads C:\\Users\\roee\\Documents",
      tools: [{ name: "read", description: "Read a file" }],
      fields: [{ key: "root", title: "Folder", has: true }],
      approved: true,
      // Machine-specific: must not come through.
      runs: { command: "C:\\Program Files\\node.exe", args: ["C:\\ext\\files\\server.js"] },
      ...({ value: "C:\\secret" } as object),
    } as ExtensionSyncInput["extensions"][number],
  ],
  plugins: [
    { name: "local-one", enabled: true, source: { kind: "folder", where: "C:\\dev\\my-plugin" }, adds: { commands: [{ command: "local-one:go" }] } },
    { name: "gh", version: "2.0.0", enabled: false, source: { kind: "git", where: "https://tok:x@github.com/o/gh.git", ref: "main" }, commit: "abcdef1234", homepage: "javascript:alert(1)", adds: { skills: [{ name: "review" }], agents: [{ name: "fixer" }] } },
    { name: "mk", enabled: true, source: { kind: "marketplace", where: "mk@market", marketplace: "market" } },
  ],
  commands: [
    { command: "summary", title: "Summary", text: "Summarise {{input}}" },
    { command: "local-one:go", title: "Go", text: "Open /home/roee/work/x.md and $ARGUMENTS", plugin: "local-one", hint: "[file]" },
    { command: "summary", title: "dupe", text: "x" },
  ],
};

test("the snapshot keeps manifests and commands and leaves out every machine-specific part", () => {
  const snap = buildExtensionSnapshot(input, 1234);
  const json = JSON.stringify(snap);
  for (const bad of ["C:\\\\", "Program Files", "server.js", "tok:x", "/home/roee", "my-plugin", "javascript:"]) assert.ok(!json.includes(bad), `leaked ${bad}`);
  assert.equal(snap.at, 1234);
  assert.deepEqual(snap.extensions[0], { id: "files", name: "Files", version: "1.0.0", description: `Reads ${P}`, tools: [{ name: "read", description: "Read a file" }], settings: [{ key: "root", title: "Folder", has: true }], approved: true });
  assert.deepEqual(snap.plugins[0]!.source, { kind: "folder" });
  assert.deepEqual(snap.plugins[0]!.commands, ["local-one:go"]);
  assert.deepEqual(snap.plugins[1]!.source, { kind: "git", where: "https://github.com/o/gh.git", ref: "main" });
  assert.equal(snap.plugins[1]!.commit, "abcdef1234");
  assert.equal(snap.plugins[1]!.homepage, undefined);
  assert.deepEqual(snap.plugins[2]!.source, { kind: "marketplace", where: "mk@market", marketplace: "market" });
  assert.deepEqual(snap.commands.map((c) => [c.command, c.from]), [["summary", "saved"], ["local-one:go", "plugin"]]);
  assert.equal(snap.commands[1]!.text, `Open ${P} and $ARGUMENTS`);
  assert.equal(snap.commands[1]!.hint, "[file]");
});

test("parseExtensionSnapshot round-trips a good snapshot and drops what does not fit", () => {
  const snap = buildExtensionSnapshot(input, 99);
  assert.deepEqual(parseExtensionSnapshot(JSON.parse(JSON.stringify(snap))), snap);
  assert.equal(parseExtensionSnapshot(null), undefined);
  assert.equal(parseExtensionSnapshot({ ...snap, v: 2 }), undefined);
  assert.equal(parseExtensionSnapshot({ ...snap, commands: "no" }), undefined);
  const dirty = parseExtensionSnapshot({
    ...snap,
    plugins: [{ name: "x", enabled: true, source: { kind: "git", where: "https://a:b@h.com/r" } }, { name: "y", source: { kind: "weird" } }],
    commands: [{ command: "c", title: "t", text: "use C:\\Users\\a\\b", from: "saved" }, { command: "", text: "x", from: "saved" }, { command: "d", text: "x", from: "other" }],
  })!;
  assert.deepEqual(dirty.plugins.map((p) => [p.name, p.source.where]), [["x", "https://h.com/r"]]);
  assert.deepEqual(dirty.commands, [{ command: "c", title: "t", text: `use ${P}`, from: "saved" }]);
});
