import { test } from "node:test";
import assert from "node:assert/strict";
import { linuxSession, probeComputer, type ProbeHost } from "./computer-probe.js";

/** A fake computer: `answers` maps "cmd firstArg" (or the whole line) to what it prints; anything else fails. */
function host(platform: NodeJS.Platform, env: Record<string, string>, answers: Record<string, string> = {}): ProbeHost & { asked: string[] } {
  const asked: string[] = [];
  return {
    platform,
    env,
    asked,
    run: async (cmd, args) => {
      const line = [cmd, ...args].join(" ");
      asked.push(line);
      const key = Object.keys(answers).find((k) => line.startsWith(k));
      return { ok: key !== undefined, out: key === undefined ? "not found" : answers[key]! };
    },
  };
}

test("linux session: Wayland wins over XWayland's DISPLAY", () => {
  assert.equal(linuxSession({ DISPLAY: ":0" }), "x11");
  assert.equal(linuxSession({ DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0" }), "wayland");
  assert.equal(linuxSession({ XDG_SESSION_TYPE: "wayland" }), "wayland");
  assert.equal(linuxSession({ XDG_SESSION_TYPE: "tty" }), "none");
});

test("probe: X11 with the tools is fine; missing tools, Wayland and no display are named", async () => {
  const good = await probeComputer(host("linux", { DISPLAY: ":0" }, { "xdotool version": "xdotool version 3", "import -version": "ImageMagick", "busctl --user get-property org.freedesktop.portal.Desktop /org/freedesktop/portal/desktop org.freedesktop.portal.ScreenCast": "u 5\n" }));
  assert.equal(good.ok, true);
  assert.deepEqual(good.linux, { atspi: false, screenCastPortal: 5 });
  assert.deepEqual((await probeComputer(host("linux", { DISPLAY: ":0" }))).problems, ["no-xdotool", "no-screenshot-tool"]);
  assert.equal((await probeComputer(host("linux", { DISPLAY: ":0" }, { "xdotool version": "3", "scrot --version": "1" }))).ok, true);
  const wl = host("linux", { WAYLAND_DISPLAY: "wayland-0" }, { "busctl --user status": "" });
  const w = await probeComputer(wl);
  assert.deepEqual([w.session, w.problems, w.linux?.atspi], ["wayland", ["wayland"], true]);
  assert.ok(!wl.asked.some((l) => l.startsWith("xdotool")), "no input tool is tried on Wayland");
  assert.deepEqual((await probeComputer(host("linux", {}))).problems, ["no-display"]);
});

test("probe: the Mac's two permissions; an unreadable answer is not a problem; Windows runs nothing", async () => {
  const mac = async (out: string) => (await probeComputer(host("darwin", {}, { "osascript -l JavaScript": out }))).problems;
  assert.deepEqual(await mac('{"accessibility":false,"screen":false}\n'), ["mac-accessibility", "mac-screen"]);
  assert.deepEqual(await mac('{"accessibility":true,"screen":true}'), []);
  assert.deepEqual(await mac("execution error"), []);
  const win = host("win32", {});
  assert.equal((await probeComputer(win)).ok, true);
  assert.deepEqual(win.asked, []);
});

test("probe: only reading commands run", async () => {
  const h = host("linux", { DISPLAY: ":0" });
  await probeComputer(h);
  for (const line of h.asked) assert.match(line, /^(busctl --user (get-property|status) |xdotool version$|import -version$|scrot --version$)/);
});
