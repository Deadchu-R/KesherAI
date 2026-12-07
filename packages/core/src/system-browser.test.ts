import { test } from "node:test";
import assert from "node:assert/strict";
import { lockedPage } from "@kesher/shared";
import { browserArgs, browserCandidates, findSystemBrowser, systemBrowserShooter } from "./system-browser.js";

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

test("systemBrowserShooter: no browser → no-browser", async () => {
  await assert.rejects(systemBrowserShooter(() => undefined)("<p>x</p>", 390), /no-browser/);
});

// A real picture when this machine has a browser: the full page height, scripts off, no request reaches the network.
const exe = findSystemBrowser({ home: process.env.HOME });
test("systemBrowserShooter: a real browser draws the whole page with scripts off", { skip: !exe && "no browser here" }, async () => {
  const shoot = systemBrowserShooter(() => exe);
  const html = lockedPage(`<body style="margin:0;background:#123"><div style="height:1700px">שלום</div><img src="http://127.0.0.1:1/x.png"><script>document.body.style.background="#f00"</script></body>`);
  const png = await shoot(html, 390);
  assert.equal(png.readUInt32BE(16), 390);
  assert.ok(png.readUInt32BE(20) >= 1700, "full height");
  const sharp = (await import("sharp")).default;
  const px = await sharp(png).extract({ left: 5, top: 1000, width: 1, height: 1 }).raw().toBuffer();
  assert.deepEqual([...px].slice(0, 3), [0x11, 0x22, 0x33], "the script did not run");
});
