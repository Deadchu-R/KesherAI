import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { autostartEntry, autostartOn, desktopExecArg, parsePids, pickAppPids, setAutostart } from "./platform.js";

const EXE = "/Applications/KesherAI.app/Contents/MacOS/KesherAI";

test("pickAppPids keeps only KesherAI's own main processes from ps", () => {
  const out = [
    `  101 ${EXE}`,
    `  102 ${EXE} --headless`,
    `  103 ${EXE} --type=renderer --lang=he`,
    `  104 ${EXE} /Applications/KesherAI.app/Contents/Resources/companion/main.js`,
    `  105 ${EXE}Helper`,
    "  106 /Applications/Other.app/Contents/MacOS/Other",
    `  107 /usr/bin/grep ${EXE}`,
    `  999 ${EXE}`,
    "garbage line",
    "",
  ].join("\n");
  assert.deepEqual(pickAppPids(out, EXE, 999), [101, 102]);
});

test("pickAppPids works with a Linux path and nothing to find", () => {
  assert.deepEqual(pickAppPids("  7 /opt/KesherAI/kesherai --no-sandbox\n", "/opt/KesherAI/kesherai", 1), [7]);
  assert.deepEqual(pickAppPids("", "/opt/KesherAI/kesherai", 1), []);
});

test("parsePids reads one id per line and drops the rest", () => {
  assert.deepEqual(parsePids("12\r\n 0\nx\n34\n"), [12, 34]);
});

test("autostartEntry writes a per-user launch agent on macOS", () => {
  const e = autostartEntry({ platform: "darwin", home: "/Users/u", exe: EXE, script: "/Applications/KesherAI.app/Contents/Resources/companion/main.js" });
  assert.ok(e);
  assert.equal(e.file, "/Users/u/Library/LaunchAgents/com.kesherai.companion.plist");
  assert.match(e.text, /<key>Label<\/key><string>com\.kesherai\.companion<\/string>/);
  assert.match(e.text, /<array><string>\/Applications\/KesherAI\.app\/Contents\/MacOS\/KesherAI<\/string><string>[^<]*main\.js<\/string><\/array>/);
  assert.match(e.text, /<key>ELECTRON_RUN_AS_NODE<\/key><string>1<\/string>/);
  assert.match(e.text, /<key>RunAtLoad<\/key><true\/>/);
});

test("autostartEntry escapes XML in macOS paths", () => {
  const e = autostartEntry({ platform: "darwin", home: "/Users/u", exe: "/A & B/<x>", script: "/s" });
  assert.ok(e?.text.includes("<string>/A &amp; B/&lt;x&gt;</string>"));
});

test("autostartEntry writes a freedesktop autostart file on Linux", () => {
  const e = autostartEntry({ platform: "linux", home: "/home/u", exe: "/opt/KesherAI/kesherai", script: "/opt/KesherAI/resources/companion/main.js" });
  assert.ok(e);
  assert.equal(e.file, "/home/u/.config/autostart/kesher-companion.desktop");
  assert.match(e.text, /^\[Desktop Entry\]\n/);
  assert.ok(e.text.includes('\nExec=env ELECTRON_RUN_AS_NODE=1 "/opt/KesherAI/kesherai" "/opt/KesherAI/resources/companion/main.js"\n'));
  assert.ok(e.text.includes("\nType=Application\n"));
});

test("autostartEntry follows an absolute XDG_CONFIG_HOME and ignores a relative one", () => {
  assert.equal(autostartEntry({ platform: "linux", home: "/home/u", xdgConfig: "/cfg", exe: "/e", script: "/s" })?.file, "/cfg/autostart/kesher-companion.desktop");
  assert.equal(autostartEntry({ platform: "linux", home: "/home/u", xdgConfig: "cfg", exe: "/e", script: "/s" })?.file, "/home/u/.config/autostart/kesher-companion.desktop");
});

test("autostartEntry has nothing for Windows or other systems", () => {
  assert.equal(autostartEntry({ platform: "win32", home: "C:\\Users\\u", exe: "x", script: "y" }), undefined);
  assert.equal(autostartEntry({ platform: "freebsd", home: "/home/u", exe: "x", script: "y" }), undefined);
});

test("desktopExecArg quotes, escapes and doubles percent signs", () => {
  assert.equal(desktopExecArg("/opt/a b/k"), '"/opt/a b/k"');
  assert.equal(desktopExecArg('/x"$`'), '"/x\\\\"\\\\$\\\\`"');
  assert.equal(desktopExecArg("/x\\y"), '"/x\\\\\\\\y"');
  assert.equal(desktopExecArg("/50%"), '"/50%%"');
});

test("setAutostart writes and removes this user's sign-in entry off Windows", { skip: process.platform === "win32" }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-autostart-"));
  const keep = { HOME: process.env.HOME, XDG: process.env.XDG_CONFIG_HOME };
  process.env.HOME = dir;
  process.env.XDG_CONFIG_HOME = join(dir, "cfg");
  try {
    assert.equal(await autostartOn(), false);
    await setAutostart(true, "unused.vbs");
    assert.equal(await autostartOn(), true);
    await setAutostart(false, "unused.vbs");
    assert.equal(await autostartOn(), false);
    await setAutostart(false, "unused.vbs"); // already off: no error
  } finally {
    if (keep.HOME === undefined) delete process.env.HOME;
    else process.env.HOME = keep.HOME;
    if (keep.XDG === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = keep.XDG;
    await rm(dir, { recursive: true, force: true });
  }
});
