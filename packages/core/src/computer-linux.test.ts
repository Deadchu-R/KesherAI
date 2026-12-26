import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import type { ComputerSupport } from "@kesher/shared";
import { linuxBackend, xdotoolCombo } from "./computer-linux.js";
import { ComputerControl, appKind } from "./computer.js";
import { isSecureWindow, isSystemSettings } from "./computer-safety.js";

/** The start of a PNG with this size (all the backend reads of it). */
function png(width: number, height: number): Buffer {
  const b = Buffer.alloc(24);
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

/** A fake X11 computer: records every command. */
function fake(opts: { support?: Partial<ComputerSupport>; comm?: string; noImport?: boolean } = {}) {
  const ran: string[] = [];
  const front = { comm: opts.comm ?? "gedit", title: "notes" };
  const be = linuxBackend({
    probe: async () => ({ platform: "linux", ok: true, problems: [], ...opts.support }),
    run: async (cmd, args) => {
      ran.push([cmd, ...args].join(" "));
      if (cmd === "import") {
        if (opts.noImport) throw new Error("no import");
        await writeFile(args.at(-1)!, png(1280, 720));
      }
      if (cmd === "scrot") await writeFile(args.at(-1)!, png(2560, 1440));
      if (args[0] === "getdisplaygeometry") return "2560 1440\n";
      if (args[0] === "getactivewindow" && args.length === 1) return "42\n";
      if (args[0] === "getwindowname") return `${front.title}\n`;
      if (args[0] === "getwindowpid") return "777\n";
      return "";
    },
    read: async (p) => (p === "/proc/777/comm" ? Buffer.from(`${front.comm}\n`) : readFile(p)),
  });
  return { be, ran, front, inputs: () => ran.filter((l) => /^xdotool (mousemove|type|key|mousedown|mouseup)/.test(l)) };
}

test("X11 screenshot: the scale comes from the written picture, shrunk (import) or not (scrot)", async () => {
  const a = await fake().be.screenshot(1280);
  assert.deepEqual([a.scale, a.width, a.height], [0.5, 1280, 720]);
  const b = await fake({ noImport: true }).be.screenshot(1280);
  assert.deepEqual([b.scale, b.width, b.height], [1, 2560, 1440]);
});

test("X11 click, type and keys run xdotool with the text after --", async () => {
  const f = fake();
  await f.be.click(10.4, 20, "right", false);
  await f.be.type("-rf x");
  await f.be.key("ctrl+Enter");
  assert.deepEqual(f.inputs(), ["xdotool mousemove 10 20 click 3", "xdotool type --delay 20 -- -rf x", "xdotool key -- ctrl+Return"]);
  assert.equal(xdotoolCombo("Cmd+pagedown"), "super+Next");
  assert.equal(xdotoolCombo("alt+f4"), "alt+F4");
});

test("without xdotool or under Wayland nothing is pictured or sent, and the reason is said", async () => {
  for (const [problem, re] of [["no-xdotool", /xdotool is missing/], ["wayland", /Wayland/]] as const) {
    const f = fake({ support: { ok: false, problems: [problem] } });
    await assert.rejects(f.be.screenshot(800), re);
    await assert.rejects(f.be.click(1, 1, "left", false), re);
    await assert.rejects(f.be.type("x"), re);
    await assert.rejects(f.be.key("Enter"), re);
    await assert.rejects(f.be.activate!("gedit"), re);
    assert.deepEqual(f.ran, [], "nothing ran");
  }
});

test("Linux gets the same approvals and tiers as Windows", async () => {
  const f = fake();
  const cc = new ComputerControl(() => true, () => undefined, f.be, { uia: null });
  const tool = (name: string) => cc.tools("c1").find((t) => t.spec.name === name)!;
  const ctx = { signal: new AbortController().signal, recordChange: () => undefined };
  await assert.rejects(tool("computer_click").run({ x: 1, y: 1 }, ctx), /computer_use_app/);
  await tool("computer_use_app").run({ app: "gedit" }, ctx);
  await tool("computer_screenshot").run({}, ctx);
  await tool("computer_click").run({ x: 100, y: 50 }, ctx);
  assert.ok(f.inputs().includes("xdotool mousemove 200 100 click 1"), "screenshot pixels become screen pixels");
  f.front.comm = "firefox-esr";
  await assert.rejects(tool("computer_click").run({ x: 1, y: 1 }, ctx), /browser/);
  f.front.comm = "gnome-terminal-";
  await assert.rejects(tool("computer_type").run({ text: "rm" }, ctx), /terminal/);
  f.front.comm = "";
  await assert.rejects(tool("computer_click").run({ x: 1, y: 1 }, ctx), /not allowed/, "an unknown window is refused");
});

test("Linux process names (cut at 15 characters) are tiered", () => {
  for (const b of ["chromium-browse", "firefox-bin", "brave", "epiphany"]) assert.equal(appKind(b), "view-only", b);
  for (const t of ["gnome-terminal-", "konsole", "kgx", "ptyxis", "xfce4-terminal", "nemo", "x-terminal-emul"]) assert.equal(appKind(t), "click-only", t);
  for (const s of ["gnome-control-c", "systemsettings5", "xfce4-settings-"]) assert.ok(isSystemSettings(s, ""), s);
  for (const s of ["polkit-kde-auth", "pinentry-gtk-2", "lxpolkit"]) assert.ok(isSecureWindow(s, ""), s);
});

test("shortcuts that lock, log out, switch consoles or open the run box are never pressed", async () => {
  const f = fake();
  for (const combo of ["ctrl+alt+Delete", "Control_L+Alt_L+del", "super+l", "win+L", "Super_L+l", "ctrl+alt+l", "ctrl+alt+F3", "ctrl+alt+backspace", "alt+F2", "XF86Switch_VT_1", "alt+68", "alt+0xffbf", "ctrl+alt+U0046"])
    await assert.rejects(f.be.key(combo), /never pressed|run_command|not by its number/, combo);
  assert.deepEqual(f.inputs(), []);
  for (const combo of ["ctrl+l", "alt+F4", "F2", "shift+Delete", "ctrl+alt+t", "ctrl+1"]) await f.be.key(combo);
  assert.equal(f.inputs().length, 6);
});

test("Linux process names (cut to 15 letters): more terminals, launchers, browsers and password prompts are held back", () => {
  for (const app of ["wezterm-gui", "deepin-terminal", "io.elementary.t", "cosmic-term", "sakura", "uxterm", "cool-retro-term", "krunner", "rofi", "gmrun", "xfce4-appfinder"]) assert.equal(appKind(app), "click-only", app);
  for (const app of ["firefox.real", "qutebrowser", "falkon", "konqueror"]) assert.equal(appKind(app), "view-only", app);
  for (const app of ["gcr-prompter", "ksshaskpass", "gnome-ssh-askpa", "x11-ssh-askpass", "lxqt-openssh-as", "lxqt-policykit-", "xfce-polkit", "kscreenlocker_g", "i3lock"]) assert.equal(isSecureWindow(app, "Unlock"), true, app);
});
