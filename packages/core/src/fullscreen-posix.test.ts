import { test } from "node:test";
import assert from "node:assert/strict";
import { fullscreenPlatformOf, parseActiveWindowId, parseMacFront, parseXpropFullscreen, readLinuxFullscreen, readMacFullscreen, type RunTool } from "./fullscreen-posix.js";
import { mergeLightSettings, LIGHT_DEFAULTS, readFullscreen } from "./heavy-app.js";

test("macOS: a window that covers the desktop names the app; a smaller one, or bad output, does not", () => {
  assert.equal(parseMacFront("Cyberpunk 2077|0,0,2560,1440|0,0,2560,1440\n"), "Cyberpunk 2077");
  assert.equal(parseMacFront("Game|-1,0,2562,1440|0,0,2560,1440"), "Game");
  assert.equal(parseMacFront("Safari|100,80,1200,800|0,0,2560,1440"), undefined);
  assert.equal(parseMacFront("A|B Game|0,0,1920,1080|0,0,1920,1080"), "A|B Game");
  assert.equal(parseMacFront(""), undefined);
  assert.equal(parseMacFront("Game|0,0,x,1080|0,0,1920,1080"), undefined);
  assert.equal(parseMacFront("Game|0,0,0,0|0,0,1920,1080"), undefined);
});

test("Linux: the active window id, and the class of a full-screen window", () => {
  assert.equal(parseActiveWindowId("_NET_ACTIVE_WINDOW(WINDOW): window id # 0x3a00007\n"), "0x3a00007");
  assert.equal(parseActiveWindowId("_NET_ACTIVE_WINDOW(WINDOW): window id # 0x0"), undefined);
  assert.equal(parseActiveWindowId("xprop: error: Can't open display"), undefined);
  const full = `_NET_WM_STATE(ATOM) = _NET_WM_STATE_FULLSCREEN, _NET_WM_STATE_FOCUSED\nWM_CLASS(STRING) = "steam_app_1245620", "Steam_App_1245620"\n`;
  assert.equal(parseXpropFullscreen(full), "steam_app_1245620");
  assert.equal(parseXpropFullscreen(`_NET_WM_STATE(ATOM) = _NET_WM_STATE_FOCUSED\nWM_CLASS(STRING) = "firefox", "Firefox"`), undefined);
  assert.equal(parseXpropFullscreen(`_NET_WM_STATE(ATOM) = _NET_WM_STATE_FULLSCREEN\n`), undefined);
});

test("the readers ask the tools in order, and answer undefined when a tool says nothing", async () => {
  const calls: string[] = [];
  const run: RunTool = async (cmd, args) => {
    calls.push(`${cmd} ${args.join(" ")}`);
    return args.includes("-root") ? "_NET_ACTIVE_WINDOW(WINDOW): window id # 0x1c00004" : `_NET_WM_STATE(ATOM) = _NET_WM_STATE_FULLSCREEN\nWM_CLASS(STRING) = "blender", "Blender"`;
  };
  assert.equal(await readLinuxFullscreen(run), "blender");
  assert.deepEqual(calls, ["xprop -root _NET_ACTIVE_WINDOW", "xprop -id 0x1c00004 _NET_WM_STATE WM_CLASS"]);
  assert.equal(await readLinuxFullscreen(async () => ""), undefined);
  assert.equal(await readMacFullscreen(async () => "Game|0,0,100,100|0,0,100,100"), "Game");
  assert.equal(await readMacFullscreen(async () => ""), undefined);
});

test("platform names and the per-platform switch", async () => {
  assert.equal(fullscreenPlatformOf("win32"), "windows");
  assert.equal(fullscreenPlatformOf("darwin"), "macos");
  assert.equal(fullscreenPlatformOf("linux"), "linux");
  assert.equal(fullscreenPlatformOf("freebsd"), undefined);
  // This machine's reader switched off answers undefined without running anything.
  const here = fullscreenPlatformOf(process.platform);
  if (here) assert.equal(await readFullscreen([here]), undefined);
  const merged = mergeLightSettings(LIGHT_DEFAULTS, { fullscreenOff: ["linux", "plan9", "macos"] });
  assert.deepEqual(merged.fullscreenOff, ["macos", "linux"]);
  assert.equal(mergeLightSettings(merged, { enabled: false }).fullscreenOff?.length, 2);
});
