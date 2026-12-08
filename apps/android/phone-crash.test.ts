import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

/**
 * The phone app closed by itself when its own screen (www/local.html) opened, 0.6.606: the Translate block asks
 * KesherNotify.otherAccess() on load, which read the WebView's address on Capacitor's plugin thread; Android throws
 * there and Capacitor rethrows, which ends the app. These guard the fix (no JVM/Android test setup for the plugin) and
 * test the crash breadcrumb (www/crash-note.js) that Settings shows.
 */
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const notify = read("./plugins/notify/android/src/main/java/dev/kesherai/notify/NotifyPlugin.java");
const crashes = read("./plugins/notify/android/src/main/java/dev/kesherai/notify/Crashes.java");
const source = read("./www/crash-note.js");

/** Loads crash-note.js in a sandbox with no window (only its factory), over a map-backed storage. */
function load(start = 1000) {
  const sandbox: Record<string, unknown> = {};
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox);
  const api = sandbox.kesherCrashNote as { create: (s: unknown, now: () => number) => Crumb; install: (w: unknown, c: Crumb) => void };
  const data = new Map<string, string>();
  const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  let t = start;
  const crumb = api.create(store, () => t++);
  return { api, crumb, data };
}
type Entry = { at: number; page: string; message: string; stack: string };
type Crumb = {
  record: (m: unknown, s: unknown, p: unknown) => Entry | null;
  last: () => Entry | null;
  dismiss: (...ids: unknown[]) => void;
  pending: (n: unknown) => { js: Entry | null; native: { name: string } | null };
};

test("the WebView is read only on the main thread in KesherNotify's own-screen methods", () => {
  for (const m of ["otherAccess", "openOtherAccess", "otherList", "otherClear"]) {
    const body = notify.slice(notify.indexOf(`public void ${m}(`), notify.indexOf("@PluginMethod", notify.indexOf(`public void ${m}(`)));
    assert.match(body, /onOwnPage\(call, \(\) -> \{/, `${m} does not go through onOwnPage`);
  }
  // ownPage() itself is called only from onOwnPage (which posts to the main looper).
  assert.equal((notify.match(/ownPage\(\)/g) ?? []).length - (notify.match(/boolean ownPage\(\)/g) ?? []).length, 1);
  assert.match(notify, /private void onOwnPage[\s\S]{0,200}Looper\.getMainLooper\(\)\)\.post/);
  // Every other read of the address stays inside runOnUiThread.
  for (const at of [...notify.matchAll(/getWebView\(\)\.getUrl\(\)/g)].map((m) => m.index ?? 0)) {
    const before = notify.slice(Math.max(0, at - 400), at);
    assert.ok(/runOnUiThread\(\(\) -> \{|private boolean ownPage\(\) \{/.test(before), "getUrl() off the main thread");
  }
});

test("a plugin-thread error starts the screen again (at most twice in five minutes) and is written to a file", () => {
  assert.match(crashes, /PLUGIN_THREAD = "CapacitorPlugins"/);
  assert.match(crashes, /PLUGIN_THREAD\.equals\(thread\.getName\(\)\) && recover\(app\)\) return;/);
  assert.match(crashes, /CrashFiles\.write\(new java\.io\.File\(c\.getFilesDir\(\), DIR\)/);
});

test("every phone page loads the breadcrumb before its own scripts", () => {
  for (const page of ["local.html", "index.html", "cloud.html"]) {
    const html = read(`./www/${page}`);
    const crumb = html.indexOf('<script src="crash-note.js"></script>');
    assert.ok(crumb > 0, `${page} has no crash-note.js`);
    assert.ok(crumb < html.indexOf("<script", html.indexOf("<script") + 1) || html.indexOf("<script") === crumb, `${page} loads it late`);
  }
  assert.match(read("./www/local.html"), /function drawSettings\(\) \{\n {4}void drawLastError\(\);/);
});

test("the breadcrumb keeps the last error with its page (no query) and time", () => {
  const { crumb } = load();
  crumb.record("boom", "at x (local.html:5)", "local.html?c=secret-id");
  const e = crumb.last();
  assert.ok(e);
  assert.equal(e.message, "boom");
  assert.equal(e.page, "local.html");
  assert.equal(e.at, 1000);
  crumb.record("second", "", "index.html");
  assert.equal(crumb.last()?.message, "second");
});

test("noise is not kept and long text is cut", () => {
  const { crumb } = load();
  assert.equal(crumb.record("ResizeObserver loop limit exceeded", "", "local.html"), null);
  assert.equal(crumb.record("Script error.", "", "local.html"), null);
  assert.equal(crumb.record("", "", "local.html"), null);
  const e = crumb.record("x".repeat(900), "y".repeat(5000), "local.html");
  assert.equal(e?.message.length, 300);
  assert.equal(e?.stack.length, 1500);
});

test("Settings shows what was not dismissed, the JS error and the native crash file apart", () => {
  const { crumb } = load();
  crumb.record("boom", "", "local.html");
  const nat = { name: "crash-5.txt", at: 5, text: "java.lang.RuntimeException" };
  let p = crumb.pending(nat);
  assert.equal(p.js?.message, "boom");
  assert.equal(p.native?.name, "crash-5.txt");
  crumb.dismiss(p.js?.at);
  p = crumb.pending(nat);
  assert.equal(p.js, null);
  assert.equal(p.native?.name, "crash-5.txt");
  crumb.dismiss("crash-5.txt");
  p = crumb.pending(nat);
  assert.equal(p.js, null);
  assert.equal(p.native, null);
  // an empty answer from an older app
  assert.equal(crumb.pending({}).native, null);
});

test("install() records uncaught errors and rejections, once per page", () => {
  const { api, crumb } = load();
  const handlers: Record<string, ((e: unknown) => void)[]> = {};
  const win = { location: { pathname: "/local.html" }, addEventListener: (t: string, f: (e: unknown) => void) => (handlers[t] ??= []).push(f) };
  api.install(win, crumb);
  api.install(win, crumb);
  assert.equal(handlers.error.length, 1);
  handlers.error[0]({ message: "", filename: "img.png" }); // a failed image load: not kept
  assert.equal(crumb.last(), null);
  handlers.error[0]({ message: "x is not a function", error: { stack: "TypeError: x" } });
  assert.equal(crumb.last()?.page, "local.html");
  handlers.unhandledrejection[0]({ reason: new Error("rejected") });
  assert.equal(crumb.last()?.message, "rejected");
});
