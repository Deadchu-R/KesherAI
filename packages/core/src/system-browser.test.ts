import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { lockedPage } from "@kesher/shared";
import { browserArgs, browserEnv, browserCandidates, findSystemBrowser, systemBrowserShooter } from "./system-browser.js";

test("browserCandidates: Edge first on Windows (always installed), Chrome first on macOS, PATH on Linux; KESHER_CHROME before all", () => {
  const win = browserCandidates({ platform: "win32", env: { "ProgramFiles(x86)": "C:\\PF86", ProgramFiles: "C:\\PF", LOCALAPPDATA: "C:\\L" } });
  assert.equal(win[0], "C:\\PF86\\Microsoft\\Edge\\Application\\msedge.exe");
  assert.ok(win.includes("C:\\L\\Google\\Chrome\\Application\\chrome.exe"));
  const mac = browserCandidates({ platform: "darwin", env: {}, home: "/Users/x" });
  assert.equal(mac[0], "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
  assert.ok(mac.some((p) => p.startsWith("/Users/x/Applications/")));
  const linux = browserCandidates({ platform: "linux", env: { PATH: "/usr/bin:/opt/b", KESHER_CHROME: "/own/chrome" } });
  assert.deepEqual(linux.slice(0, 3), ["/own/chrome", "/usr/bin/google-chrome", "/opt/b/google-chrome"]);
});

test("findSystemBrowser: the first that exists, or undefined", () => {
  const env = { ProgramFiles: "C:\\PF" };
  assert.equal(findSystemBrowser({ platform: "win32", env, exists: (p) => p.endsWith("chrome.exe") }), "C:\\PF\\Google\\Chrome\\Application\\chrome.exe");
  assert.equal(findSystemBrowser({ platform: "win32", env, exists: () => false }), undefined);
  assert.equal(findSystemBrowser({ platform: "win32", env, exists: () => { throw new Error("denied"); } }), undefined);
});

test("browserArgs: headless over a pipe, own profile, no network way out, no GPU; --no-sandbox only as root", () => {
  const a = browserArgs("/tmp/p");
  for (const x of ["--headless=new", "--remote-debugging-pipe", "--user-data-dir=/tmp/p", "--disable-gpu", "--proxy-bypass-list=<-loopback>", "--host-resolver-rules=MAP * ~NOTFOUND"]) assert.ok(a.includes(x), x);
  assert.ok(!a.includes("--no-sandbox"));
  assert.ok(browserArgs("/tmp/p", true).includes("--no-sandbox"));
});

test("browserEnv: a temp folder too long for Chromium's lock socket is swapped for /tmp, only then", () => {
  const long = `/var/tmp/${"x".repeat(60)}`;
  assert.equal(browserEnv(long, "linux").TMPDIR, "/tmp");
  assert.equal(browserEnv(long, "darwin").TMPDIR, "/tmp");
  assert.equal(browserEnv(long, "win32"), process.env);
  assert.equal(browserEnv("/var/folders/ab/cdefghijklmnopqrstuvwxyz0123456/T", "darwin"), process.env);
});

test("systemBrowserShooter: a pipe the dying browser resets fails that picture, not the process", async () => {
  const shoot = systemBrowserShooter(() => "fake-browser", {
    startMs: 5_000,
    launch: () => {
      const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
      setImmediate(() => (child.stdio[4] as import("node:stream").Readable).destroy(new Error("read ECONNRESET")));
      return child;
    },
  });
  await assert.rejects(shoot("<p>x</p>", 390), /ECONNRESET/);
});

test("systemBrowserShooter: no browser → no-browser", async () => {
  await assert.rejects(systemBrowserShooter(() => undefined)("<p>x</p>", 390), /no-browser/);
});

// A real picture when this machine has a browser: the full page height, scripts off, no request reaches the network.
const exe = findSystemBrowser({ home: process.env.HOME });
test("systemBrowserShooter: a real browser draws the whole page with scripts off", { skip: !exe && "no browser here" }, async (t) => {
  // A real browser can start slowly while ~9000 tests run in parallel: wait longer, and retry once on a startup timeout.
  const shoot = systemBrowserShooter(() => exe, { startMs: 60_000 });
  const html = lockedPage(`<body style="margin:0;background:#123"><div style="height:1700px">שלום</div><img src="http://127.0.0.1:1/x.png"><script>document.body.style.background="#f00"</script></body>`);
  const startupTimeout = (e: unknown) => /Browser\.getVersion timed out/.test(String((e as Error)?.message ?? e));
  let png: Buffer;
  try {
    png = await shoot(html, 390);
  } catch (e) {
    if (!startupTimeout(e)) throw e;
    try {
      png = await shoot(html, 390);
    } catch (e2) {
      // Only on CI, and only when the browser never started twice; any other failure stays a failure.
      if (process.env.CI && startupTimeout(e2)) {
        t.skip("the browser did not start twice in a row (Browser.getVersion timed out) on this loaded CI machine");
        return;
      }
      throw e2;
    }
  }
  assert.equal(png.readUInt32BE(16), 390);
  assert.ok(png.readUInt32BE(20) >= 1700, "full height");
  const sharp = (await import("sharp")).default;
  const px = await sharp(png).extract({ left: 5, top: 1000, width: 1, height: 1 }).raw().toBuffer();
  assert.deepEqual([...px].slice(0, 3), [0x11, 0x22, 0x33], "the script did not run");
});

test("systemBrowserShooter: a browser that never answers is killed and its profile folder removed", async () => {
  let child: ReturnType<typeof spawn> | undefined;
  let profile = "";
  const shoot = systemBrowserShooter(() => "fake-browser", {
    startMs: 200,
    launch: (_exe, args) => {
      profile = args.find((a) => a.startsWith("--user-data-dir="))?.slice("--user-data-dir=".length) ?? "";
      child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
      return child;
    },
  });
  await assert.rejects(shoot("<p>x</p>", 390), /Browser\.getVersion timed out/);
  assert.ok(profile, "profile dir was passed to the browser");
  assert.ok(!existsSync(profile), "profile dir removed");
  assert.ok(child && (child.exitCode !== null || child.signalCode !== null), "process killed");
});
